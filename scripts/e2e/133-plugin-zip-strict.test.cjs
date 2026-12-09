/**
 * e2e 133：插件 zip 严格安装（P0-C）
 *
 * 覆盖：
 * - 正常 zip（根布局 / legacy 顶层目录）安装成功；
 * - 恶意/损坏包在写出 staging 前被拒绝：符号链接、缺少入口、integrity 哈希不符；
 * - 失败后插件目录里不留下半装好的目录或 `.staging-*` 残留；
 * - native 后端 zip 安装后执行位被恢复（0755），启用后可正常 RPC；
 * - 同 id 重复安装被拒绝；取消通道对未知 requestId 返回明确错误；
 * - 进行中的安装可被取消；真实 CLI `create` → `pack` 产物可直接安装。
 */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./harness.cjs');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-zip-strict-'));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-zip-src-'));
process.env.HOSHINEKO_PLUGINS_DIR = ROOT;
process.env.HOSHINEKO_PLUGIN_DATA_DIR = `${ROOT}-data`;

/** 最小 JS/native 通用后端（initialize / ping / echo / shutdown） */
const BACKEND = `
const net = require('node:net');
const socket = net.connect(process.env.HOSHINEKO_PLUGIN_SOCKET);
const encode = (obj) => {
  const body = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
};
let buf = Buffer.alloc(0);
socket.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const length = buf.readUInt32BE(0);
    if (buf.length < 4 + length) break;
    const msg = JSON.parse(buf.subarray(4, 4 + length).toString());
    buf = buf.subarray(4 + length);
    if (msg.method === 'plugin/initialize') {
      socket.write(encode({ jsonrpc: '2.0', id: msg.id, result: { methods: ['echo'] } }));
    } else if (msg.method === 'plugin/ping' && msg.id !== undefined) {
      socket.write(encode({ jsonrpc: '2.0', id: msg.id, result: 'pong' }));
    } else if (msg.method === 'plugin/shutdown') {
      process.exit(0);
    } else if (msg.id !== undefined) {
      socket.write(encode({ jsonrpc: '2.0', id: msg.id, result: { echo: msg.params } }));
    }
  }
});
socket.on('close', () => process.exit(0));
socket.on('error', () => process.exit(1));
`;

/**
 * 构造插件目录。
 *
 * @param {string} id - 插件 id。
 * @param {{ native?: boolean, view?: boolean, mutate?: (dir: string) => void }} [options] - 变体。
 * @returns {string} 目录。
 */
function writePlugin(id, { native = false, view = false, mutate } = {}) {
  const dir = path.join(WORK, id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id,
    name: id,
    version: '1.0.0',
    apiVersion: '^1.0.0',
    backend: { kind: native ? 'native' : 'js', entry: native ? 'backend' : 'backend.cjs' },
    contributes: {
      views: view ? [{ id: 'main', title: 'Zip View', icon: 'extension', entry: 'ui/index.js' }] : [],
      sidebar: view ? [{ view: 'main', title: 'Zip', icon: 'extension' }] : [],
    },
    permissions: [],
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const entry = native ? 'backend' : 'backend.cjs';
  // native 入口由宿主直接执行，必须有 shebang
  fs.writeFileSync(path.join(dir, entry), native ? `#!/usr/bin/env node\n${BACKEND}` : BACKEND);
  if (native) fs.chmodSync(path.join(dir, entry), 0o755);
  if (view) {
    fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'ui/index.js'), 'export function mount() {}\n');
  }
  mutate?.(dir);
  return dir;
}

/**
 * 从目录压出 zip。
 *
 * @param {string} dir - 源目录。
 * @param {string} name - zip 文件名。
 * @param {{ legacy?: boolean }} [options] - legacy 表示从上级目录压（内容在单层目录内）。
 * @returns {string} zip 路径。
 */
function makeZip(dir, name, { legacy = false } = {}) {
  const zipPath = path.join(WORK, name);
  fs.rmSync(zipPath, { force: true });
  if (legacy) {
    execFileSync('zip', ['-qry', zipPath, path.basename(dir)], { cwd: path.dirname(dir) });
  } else {
    execFileSync('zip', ['-qry', zipPath, '.'], { cwd: dir });
  }
  return zipPath;
}

/** 计算文件 SHA-256 */
function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** 给目录补 integrity.json（可注入错误哈希） */
function writeIntegrity(dir, { badHash = false } = {}) {
  const files = [];
  const walk = (sub) => {
    for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(rel);
      else if (rel !== 'integrity.json') files.push(rel);
    }
  };
  walk('');
  const records = files.sort().map((rel) => {
    const abs = path.join(dir, rel);
    const stat = fs.statSync(abs);
    return {
      path: rel,
      size: stat.size,
      mode: (stat.mode & 0o777).toString(8).padStart(4, '0'),
      sha256: badHash && rel === 'manifest.json' ? '0'.repeat(64) : sha256(abs),
    };
  });
  fs.writeFileSync(
    path.join(dir, 'integrity.json'),
    `${JSON.stringify({ generatedBy: 'e2e', algorithm: 'sha256', files: records }, null, 2)}\n`,
  );
}

/** 插件目录里的非隐藏条目（staging 以 `.` 开头） */
function installedDirs() {
  return fs.readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
}

/** 断言没有 staging 残留 */
function assertNoStaging() {
  const staging = fs.readdirSync(ROOT).filter((name) => name.startsWith('.staging-'));
  h.assert.deepStrictEqual(staging, [], `不应残留 staging：${JSON.stringify(staging)}`);
}

(async () => {
  await h.setupApp();

  await h.run('133 插件 zip 严格安装（P0-C）', async () => {
    const win = await h.createTestWindow({ argv: ['electron', os.homedir()] });
    await h.waitFor(win, `!!document.querySelector('.file-list-item')`);

    // ── 1) 根布局 + integrity：正常安装 ──
    const okDir = writePlugin('dev.e2e.zip.ok', { view: true });
    writeIntegrity(okDir);
    const okZip = makeZip(okDir, 'ok.zip');
    const okResult = (await h.js(win, `window.electron.pluginsInstallZip(${JSON.stringify(okZip)})`)).value;
    h.assert.ok(okResult && okResult.manifest && okResult.manifest.id === 'dev.e2e.zip.ok', `根布局安装应成功（实际 ${JSON.stringify(okResult)}）`);
    h.assert.ok(fs.existsSync(path.join(ROOT, 'dev.e2e.zip.ok', 'ui/index.js')));
    assertNoStaging();

    // ── 2) legacy 顶层目录布局：自动规范化 ──
    const legacyDir = writePlugin('dev.e2e.zip.legacy');
    const legacyZip = makeZip(legacyDir, 'legacy.zip', { legacy: true });
    const legacyResult = (await h.js(win, `window.electron.pluginsInstallZip(${JSON.stringify(legacyZip)})`)).value;
    h.assert.ok(legacyResult && legacyResult.manifest && legacyResult.manifest.id === 'dev.e2e.zip.legacy', `legacy 布局应安装成功（实际 ${JSON.stringify(legacyResult)}）`);

    // ── 3) 符号链接：拒绝且不写 staging ──
    const linkDir = writePlugin('dev.e2e.zip.link');
    fs.symlinkSync('/etc/passwd', path.join(linkDir, 'leak'));
    const linkZip = makeZip(linkDir, 'link.zip');
    const linkResult = (await h.js(win, `window.electron.pluginsInstallZip(${JSON.stringify(linkZip)})`)).value;
    h.assert.ok(linkResult && linkResult.ok === false && /符号链接/.test(linkResult.error ?? ''), `符号链接应被拒绝（实际 ${JSON.stringify(linkResult)}）`);
    h.assert.equal(fs.existsSync(path.join(ROOT, 'dev.e2e.zip.link')), false, '被拒绝的插件不应落盘');
    assertNoStaging();

    // ── 4) integrity 哈希不符：拒绝 ──
    const badHashDir = writePlugin('dev.e2e.zip.badhash');
    writeIntegrity(badHashDir, { badHash: true });
    const badHashZip = makeZip(badHashDir, 'badhash.zip');
    const badHashResult = (await h.js(win, `window.electron.pluginsInstallZip(${JSON.stringify(badHashZip)})`)).value;
    h.assert.ok(badHashResult && badHashResult.ok === false && /哈希与 integrity\.json 不符/.test(badHashResult.error ?? ''), `坏哈希应被拒绝（实际 ${JSON.stringify(badHashResult)}）`);
    h.assert.equal(fs.existsSync(path.join(ROOT, 'dev.e2e.zip.badhash')), false);
    assertNoStaging();

    // ── 5) manifest 引用不存在的入口：拒绝 ──
    const missingDir = writePlugin('dev.e2e.zip.missing', {
      view: true,
      mutate: (dir) => fs.rmSync(path.join(dir, 'ui/index.js')),
    });
    const missingZip = makeZip(missingDir, 'missing.zip');
    const missingResult = (await h.js(win, `window.electron.pluginsInstallZip(${JSON.stringify(missingZip)})`)).value;
    h.assert.ok(missingResult && missingResult.ok === false && /入口不存在/.test(missingResult.error ?? ''), `缺入口应被拒绝（实际 ${JSON.stringify(missingResult)}）`);
    h.assert.equal(fs.existsSync(path.join(ROOT, 'dev.e2e.zip.missing')), false);
    assertNoStaging();

    // ── 6) native 后端 zip：安装后恢复执行位并可运行 ──
    const nativeDir = writePlugin('dev.e2e.zip.native', { native: true });
    const nativeZip = makeZip(nativeDir, 'native.zip');
    const nativeResult = (await h.js(win, `window.electron.pluginsInstallZip(${JSON.stringify(nativeZip)})`)).value;
    h.assert.ok(nativeResult && nativeResult.manifest && nativeResult.manifest.id === 'dev.e2e.zip.native', `native 安装应成功（实际 ${JSON.stringify(nativeResult)}）`);
    const mode = fs.statSync(path.join(ROOT, 'dev.e2e.zip.native', 'backend')).mode & 0o777;
    h.assert.equal(mode, 0o755, `native 入口应恢复 0755（实际 ${mode.toString(8)}）`);

    await h.js(win, `window.electron.pluginsSetEnabled('dev.e2e.zip.native', true)`, true);
    await h.waitFor(
      win,
      `window.electron.pluginsList().then((l) => l.some((p) => p.manifest.id === 'dev.e2e.zip.native' && p.status === 'running'))`,
      { timeout: 15000 },
    );
    const echo = (await h.js(
      win,
      `window.electron.pluginsCall('dev.e2e.zip.native', 'echo', { value: 7 })`,
    )).value;
    h.assert.ok(echo && echo.ok && echo.result && echo.result.echo && echo.result.echo.value === 7, `native 后端 RPC 应可用（实际 ${JSON.stringify(echo)}）`);

    // ── 7) 同 id 重复安装：原子更新并重启已启用后端 ──
    const again = (await h.js(win, `window.electron.pluginsInstallZip(${JSON.stringify(nativeZip)})`)).value;
    h.assert.ok(again && again.manifest?.id === 'dev.e2e.zip.native' && again.revision === 1, `同 id 重复安装应成功更新（实际 ${JSON.stringify(again)}）`);
    await h.waitFor(
      win,
      `window.electron.pluginsList().then((l) => l.some((p) => p.manifest.id === 'dev.e2e.zip.native' && p.status === 'running'))`,
      { timeout: 15000 },
    );
    const echoAgain = (await h.js(win, `window.electron.pluginsCall('dev.e2e.zip.native', 'echo', { value: 8 })`)).value;
    h.assert.ok(echoAgain && echoAgain.ok && echoAgain.result?.echo?.value === 8, `更新后后端应可用（实际 ${JSON.stringify(echoAgain)}）`);
    assertNoStaging();

    // ── 8) 取消通道：未知 requestId 返回明确错误 ──
    const cancel = (await h.js(win, `window.electron.pluginsInstallCancel('no-such-install')`)).value;
    h.assert.ok(cancel && cancel.ok === false && /没有正在进行的安装/.test(cancel.error ?? ''), `未知 requestId 应返回错误（实际 ${JSON.stringify(cancel)}）`);
    h.assert.equal(cancel.code, 'not-found', `未知 requestId 应带 not-found 分类（实际 ${JSON.stringify(cancel)}）`);

    // ── 9) 进行中的安装可被取消：大包 + 轮询取消直到命中 ──
    const bigDir = writePlugin('dev.e2e.zip.cancel');
    fs.mkdirSync(path.join(bigDir, 'ui'), { recursive: true });
    for (let i = 0; i < 2000; i += 1) {
      fs.writeFileSync(path.join(bigDir, 'ui', `chunk-${String(i).padStart(4, '0')}.js`), `export const n = ${i};\n`);
    }
    const cancelZip = makeZip(bigDir, 'cancel.zip');
    const cancelRun = (await h.js(win, `(async () => {
      const id = 'e2e-cancel-' + Date.now();
      const installing = window.electron.pluginsInstallZip(${JSON.stringify(cancelZip)}, id);
      let cancelled = false;
      for (let i = 0; i < 200 && !cancelled; i += 1) {
        const res = await window.electron.pluginsInstallCancel(id);
        if (res && res.ok) cancelled = true;
        else await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const result = await installing;
      return { cancelled, result };
    })()`, true)).value;
    h.assert.equal(cancelRun.cancelled, true, `应能命中进行中的安装（实际 ${JSON.stringify(cancelRun)}）`);
    h.assert.ok(cancelRun.result && cancelRun.result.ok === false && /已取消/.test(cancelRun.result.error ?? ''), `取消后应返回已取消（实际 ${JSON.stringify(cancelRun)}）`);
    h.assert.equal(cancelRun.result.code, 'aborted', `取消应带 aborted 分类（实际 ${JSON.stringify(cancelRun)}）`);
    h.assert.equal(fs.existsSync(path.join(ROOT, 'dev.e2e.zip.cancel')), false, '取消后不应落盘');
    assertNoStaging();

    // ── 10) 真实 CLI 产物（create → pack）能直接安装 ──
    const cli = path.join(__dirname, '..', '..', 'packages', 'plugin-cli', 'src', 'cli.js');
    const cliRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-cli-'));
    // e2e 跑在 Electron 主进程里：process.execPath 是 electron，必须用 RUN_AS_NODE 才当 node 用
    const cliEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    execFileSync(process.execPath, [cli, 'create', 'clihello'], { cwd: cliRoot, env: cliEnv, stdio: 'ignore' });
    const project = path.join(cliRoot, 'clihello');
    execFileSync(process.execPath, [cli, 'pack'], { cwd: project, env: cliEnv, stdio: 'ignore' });
    const packed = fs.readdirSync(project).find((name) => name.endsWith('.zip'));
    h.assert.ok(packed, 'CLI pack 应产出 zip');
    const cliResult = (await h.js(win, `window.electron.pluginsInstallZip(${JSON.stringify(path.join(project, packed))})`)).value;
    h.assert.ok(cliResult && cliResult.manifest && cliResult.manifest.id === 'dev.example.clihello', `CLI 产物应安装成功（实际 ${JSON.stringify(cliResult)}）`);
    h.assert.ok(fs.existsSync(path.join(ROOT, 'dev.example.clihello', 'integrity.json')), 'CLI 产物应带 integrity.json');

    // 安装失败的包不应出现在插件列表里
    const listed = (await h.js(win, `window.electron.pluginsList().then((l) => l.map((p) => p.manifest.id))`)).value;
    h.assert.equal(listed.includes('dev.e2e.zip.link'), false);
    h.assert.equal(listed.includes('dev.e2e.zip.badhash'), false);
  });

  h.finish();
})();
