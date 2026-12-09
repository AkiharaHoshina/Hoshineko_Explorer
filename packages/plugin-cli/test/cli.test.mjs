/**
 * CLI 测试：create / build / pack / doctor 与 UI 运行时约束。
 *
 * 不启动 Electron；真实宿主回归仍走 e2e。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPlugin } from '../src/commands/create.js';
import { doctor } from '../src/commands/doctor.js';
import { buildPlugin } from '../src/lib/build.js';
import { packPlugin, verifyZipEntries } from '../src/lib/pack.js';
import { devProject, linkProject, readRegistry, unlinkProject } from '../src/lib/dev.js';

/**
 * 在临时目录里创建工程。
 *
 * @param {string} template - 模板名。
 * @returns {{ root: string, id: string }} 工程信息。
 */
function makeProject(template = 'ui-backend') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-cli-'));
  const created = createPlugin(base, { template, id: 'dev.test.cli' });
  return { root: created.dir, id: created.id };
}

test('create 生成最小工程，拒绝非空目录', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-cli-create-'));
  const created = createPlugin(root, { id: 'dev.test.created' });
  assert.equal(created.id, 'dev.test.created');
  assert.ok(fs.existsSync(path.join(root, 'manifest.json')));
  assert.ok(fs.existsSync(path.join(root, 'src/ui/main.jsx')));
  assert.ok(fs.existsSync(path.join(root, 'src/backend/index.mjs')));
  assert.throws(() => createPlugin(root), /目录非空/);
});

test('create --template backend-only / ui-only 只生成对应入口', () => {
  const backendOnly = makeProject('backend-only');
  assert.ok(fs.existsSync(path.join(backendOnly.root, 'src/backend/index.mjs')));
  assert.equal(fs.existsSync(path.join(backendOnly.root, 'src/ui/main.jsx')), false);

  const uiOnly = makeProject('ui-only');
  assert.ok(fs.existsSync(path.join(uiOnly.root, 'src/ui/main.jsx')));
  assert.equal(fs.existsSync(path.join(uiOnly.root, 'src/backend/index.mjs')), false);
});

test('build 改写 manifest 入口并产出可安装目录', async () => {
  const project = makeProject();
  const result = await buildPlugin({ root: project.root });
  assert.equal(result.manifest.contributes.views[0].entry, 'ui/main/index.js');
  assert.equal(result.manifest.backend.entry, 'backend/index.mjs');
  for (const rel of ['manifest.json', 'ui/main/index.js', 'backend/index.mjs']) {
    assert.ok(fs.existsSync(path.join(project.root, 'dist', rel)), `缺少产物 ${rel}`);
  }
  const uiEntry = fs.readFileSync(path.join(project.root, 'dist/ui/main/index.js'), 'utf-8');
  const chunkDir = path.join(project.root, 'dist/ui/main');
  const ui = fs.readdirSync(chunkDir, { recursive: true })
    .filter((rel) => String(rel).endsWith('.js'))
    .map((rel) => fs.readFileSync(path.join(chunkDir, String(rel)), 'utf-8'))
    .join('\n') + uiEntry;
  // 运行时 shim：JSX Fragment 哨兵；不应打入 React 实现
  assert.ok(/hoshineko-plugin-runtime|setRuntime/.test(ui), 'UI 应包含运行时注入');
  assert.equal(/react\.development|__SECRET_INTERNALS/.test(ui), false);
  const backend = fs.readFileSync(path.join(project.root, 'dist/backend/index.mjs'), 'utf-8');
  assert.ok(/createServer|host\/log/.test(backend), '后端应内联 SDK');
});

test('危险的输出目录被拒绝，非 CLI 产物不覆盖', async () => {
  const project = makeProject();
  await assert.rejects(() => buildPlugin({ root: project.root, out: '.' }), /项目根/);
  await assert.rejects(() => buildPlugin({ root: project.root, out: '..' }), /项目根\/祖先目录/);
  const foreign = path.join(project.root, 'foreign');
  fs.mkdirSync(foreign, { recursive: true });
  fs.writeFileSync(path.join(foreign, 'keep.txt'), 'do not delete');
  await assert.rejects(() => buildPlugin({ root: project.root, out: 'foreign' }), /拒绝覆盖/);
  assert.equal(fs.readFileSync(path.join(foreign, 'keep.txt'), 'utf-8'), 'do not delete');
  // --out 指向普通文件：必须拒绝且原文件内容不变（不能 rename 后替换成目录）
  const regular = path.join(project.root, 'README.md');
  fs.writeFileSync(regular, 'keep me');
  await assert.rejects(() => buildPlugin({ root: project.root, out: 'README.md' }), /拒绝覆盖/);
  assert.ok(fs.lstatSync(regular).isFile());
  assert.equal(fs.readFileSync(regular, 'utf-8'), 'keep me');
  // 自己产出的 dist 允许重复构建
  await buildPlugin({ root: project.root });
  await buildPlugin({ root: project.root });
});

test('default-only UI 的构建产物包含组件渲染分支', async () => {
  const project = makeProject();
  fs.writeFileSync(
    path.join(project.root, 'src/ui/main.jsx'),
    'export default function App({ api }) { return <div>{String(api.pluginId)}</div>; }\n',
  );
  await buildPlugin({ root: project.root });
  const uiDir = path.join(project.root, 'dist/ui/main');
  const bundle = fs.readdirSync(uiDir, { recursive: true })
    .map((rel) => String(rel))
    .filter((rel) => rel.endsWith('.js'))
    .map((rel) => fs.readFileSync(path.join(uiDir, rel), 'utf-8'))
    .join('\n');
  assert.ok(/app\.default/.test(bundle), '入口应保留 default-only 分支');
  assert.ok(/createRoot/.test(bundle), 'default-only 应使用宿主 createRoot');
});

test('CSS import 与符号链接被拒绝', async () => {
  const cssProject = makeProject();
  fs.writeFileSync(path.join(cssProject.root, 'src/ui/main.jsx'), "import './x.css';\nexport function mount() {}\n");
  fs.writeFileSync(path.join(cssProject.root, 'src/ui/x.css'), '.a{color:red}\n');
  await assert.rejects(() => buildPlugin({ root: cssProject.root }), /暂不支持 import 样式文件/);

  const linkProject = makeProject();
  fs.mkdirSync(path.join(linkProject.root, 'assets'), { recursive: true });
  fs.symlinkSync('../README.md', path.join(linkProject.root, 'assets/link.md'));
  fs.writeFileSync(
    path.join(linkProject.root, 'hoshineko.config.mjs'),
    "export default { ui: { main: 'src/ui/main.jsx' }, backend: 'src/backend/index.mjs', files: ['assets'] };\n",
  );
  await assert.rejects(() => buildPlugin({ root: linkProject.root }), /符号链接/);
});

test('额外文件不能覆盖生成入口', async () => {
  const project = makeProject();
  fs.mkdirSync(path.join(project.root, 'ui'), { recursive: true });
  fs.writeFileSync(path.join(project.root, 'ui', 'index.js'), 'sneaky');
  fs.writeFileSync(
    path.join(project.root, 'hoshineko.config.mjs'),
    "export default { ui: { main: 'src/ui/main.jsx' }, backend: 'src/backend/index.mjs', files: ['ui'] };\n",
  );
  await assert.rejects(() => buildPlugin({ root: project.root }), /会覆盖生成的 manifest\/ui\/backend/);
});

test('UI 直接打包 Material Web 时构建失败并给出可读错误', async () => {
  const project = makeProject();
  fs.writeFileSync(
    path.join(project.root, 'src/ui/main.jsx'),
    "import '@material/web/button/filled-button.js';\nexport function mount() {}\n",
  );
  await assert.rejects(() => buildPlugin({ root: project.root }), /禁止打包 @material\/web/);
  assert.equal(fs.existsSync(path.join(project.root, 'dist')), false, '失败时不应留下 dist');
});

test('pack 可复现、条目安全、含 integrity 与旁车 hash', async () => {
  const project = makeProject();
  const first = await packPlugin({ root: project.root });
  const second = await packPlugin({ root: project.root });
  assert.equal(first.sha256, second.sha256, '同样输入应得到相同 hash');
  assert.deepEqual(verifyZipEntries(first.zipPath), first.entries);
  assert.ok(first.entries.includes('manifest.json'));
  assert.ok(first.entries.includes('integrity.json'));
  assert.equal(first.entries.includes('.hoshineko-build.json'), false, 'marker 不应进入安装包');
  assert.ok(fs.existsSync(`${first.zipPath}.sha256`));
  const sidecar = fs.readFileSync(`${first.zipPath}.sha256`, 'utf-8');
  assert.ok(sidecar.startsWith(first.sha256));
});

test('doctor 通过新建工程，缺少 manifest 时失败', async () => {
  const project = makeProject();
  const ok = await doctor({ root: project.root });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.ok(ok.info.plugin?.startsWith('dev.test.cli@'));

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-cli-bad-'));
  const bad = await doctor({ root: empty });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((line) => line.includes('缺少 manifest')));
});

test('link / unlink 维护 dev 注册表并递增 generation', async () => {
  const project = makeProject();
  const out = path.join(project.root, 'devdist');
  const registryFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-cli-reg-')), 'plugins-dev.json');
  const first = await linkProject({ root: project.root, out, registryFile });
  assert.equal(first.id, 'dev.test.cli');
  assert.equal(first.generation, 1);
  assert.deepEqual(readRegistry(registryFile).plugins[first.id], { out: path.resolve(out), generation: 1 });

  const second = await linkProject({ root: project.root, out, registryFile });
  assert.equal(second.generation, 2);
  const removed = unlinkProject({ id: first.id, registryFile });
  assert.equal(removed.removed, true);
  assert.equal(readRegistry(registryFile).plugins[first.id], undefined);
});

test('dev 监听源码重建并递增 generation，停止时移除登记', async () => {
  const project = makeProject();
  const registryFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-cli-devreg-')), 'plugins-dev.json');
  const handle = await devProject({ root: project.root, registryFile, log: () => {} });
  try {
    const first = readRegistry(registryFile).plugins['dev.test.cli'];
    assert.equal(first.generation, 1);
    fs.writeFileSync(
      path.join(project.root, 'src/ui/main.jsx'),
      'export default function App() { return <div>changed</div>; }\n',
    );
    const deadline = Date.now() + 5000;
    let generation = first.generation;
    while (Date.now() < deadline && generation <= 1) {
      await new Promise((r) => setTimeout(r, 100));
      generation = readRegistry(registryFile).plugins['dev.test.cli']?.generation ?? generation;
    }
    assert.ok(generation > 1, `源码变更后 generation 应递增（实际 ${generation}）`);
  } finally {
    handle.stop();
  }
  assert.equal(readRegistry(registryFile).plugins['dev.test.cli'], undefined);
});
