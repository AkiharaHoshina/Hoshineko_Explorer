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
  assert.equal(result.manifest.contributes.views[0].entry, 'ui/main.js');
  assert.equal(result.manifest.backend.entry, 'backend/index.mjs');
  for (const rel of ['manifest.json', 'ui/main.js', 'backend/index.mjs']) {
    assert.ok(fs.existsSync(path.join(project.root, 'dist', rel)), `缺少产物 ${rel}`);
  }
  const ui = fs.readFileSync(path.join(project.root, 'dist/ui/main.js'), 'utf-8');
  // 运行时 shim：JSX Fragment 哨兵；不应打入 React 实现
  assert.ok(ui.includes('hoshineko.react.fragment'));
  assert.equal(/react\.development|__SECRET_INTERNALS/.test(ui), false);
  const backend = fs.readFileSync(path.join(project.root, 'dist/backend/index.mjs'), 'utf-8');
  assert.ok(/createServer|host\/log/.test(backend), '后端应内联 SDK');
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
