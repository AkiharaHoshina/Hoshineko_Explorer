/**
 * e2e 121：配置存储 v0 步 2 的 IPC 接线（只读）。
 *
 * 覆盖：
 * - 121a preload 顶层 `sendSync('config:snapshot')` 拿到的快照 = 磁盘上的配置
 *   （稀疏：只含显式键，不含默认值）；
 * - 121b `config:diagnostics()` 的目录 / 状态 / 修订号 / 键计数；
 * - 121c 已有配置时 `config:migrate()` 返回 `ALREADY_MIGRATED` 且不改文件；
 * - 121d 第二个窗口拿到同一份快照（store 在进程内共享，只加载一次）。
 *
 * 本套不改变任何设置行为：渲染层拿到 `window.electron.configSnapshot`
 * 但**没有任何代码读它**（读路径在步 3 才切）。
 *
 * 沙箱：`HOSHINEKO_E2E_CONFIG_DIR` + 沙箱 `HOME`，绝不碰真实 `~/.config`。
 */
const h = require('./harness.cjs');
const fs = require('fs');
const path = require('path');
const os = require('os');

(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-121-home-'));
  process.env.HOME = home;
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-121-config-'));
  process.env.HOSHINEKO_E2E_CONFIG_DIR = configDir;

  await h.setupApp();

  // 预置配置文件：harness 里的 store 是懒加载的，窗口创建前写入即可生效
  const { createConfigStore } = require(path.join(__dirname, '../../dist-electron/configStore.js'));
  createConfigStore({ dir: configDir }).set({
    'settings.iconSize': 64,
    'settings.locale': 'zh-CN',
  });

  await h.run('121a 启动快照 = 磁盘配置（稀疏，不含默认值）', async () => {
    const win = await h.createTestWindow();
    const snap = await h.js(win, 'window.electron.configSnapshot ?? null');
    h.assert.ok(snap.ok, `读取快照失败：${snap.error ?? ''}`);
    const value = snap.value;
    h.assert.ok(value, 'preload 应暴露 configSnapshot');
    h.assert.strictEqual(value.status, 'ok');
    h.assert.strictEqual(value.revision, 1);
    h.assert.deepStrictEqual(value.values, {
      'settings.iconSize': 64,
      'settings.locale': 'zh-CN',
    }, '快照只能含显式设置过的键');
    h.assert.strictEqual(value.restricted, undefined, 'GUI 模式不是 restricted');
    h.assert.strictEqual(value.migratedFrom, undefined);
  });

  await h.run('121b config:diagnostics 指向沙箱目录', async () => {
    const win = await h.createTestWindow();
    const result = await h.js(win, 'window.electron.configDiagnostics()');
    h.assert.ok(result.ok, `调用诊断失败：${result.error ?? ''}`);
    const diagnostic = result.value;
    h.assert.strictEqual(diagnostic.dir, configDir);
    h.assert.strictEqual(diagnostic.status, 'ok');
    // 窗口启动后应用会写数据键（最近访问/固定项），revision 会增长——
    // 不锁死具体数字，只断言「已经写过」与设置键计数。
    h.assert.ok(diagnostic.revision >= 1, `revision 应 ≥ 1，实际 ${diagnostic.revision}`);
    h.assert.strictEqual(diagnostic.keys.settings, 2);
    h.assert.ok(diagnostic.keys.state >= 1, `应含运行时写入的数据键，实际 ${diagnostic.keys.state}`);
    h.assert.deepStrictEqual(diagnostic.rejectedKeys, []);
    h.assert.deepStrictEqual(diagnostic.badFiles, []);
  });

  await h.run('121c 已有配置时迁移被拒（ALREADY_MIGRATED）且文件不变', async () => {
    const before = fs.readFileSync(path.join(configDir, 'config.json'), 'utf8');
    const win = await h.createTestWindow();
    const result = await h.js(
      win,
      `window.electron.configMigrate({ 'settings.iconSize': 999 })`,
    );
    h.assert.ok(result.ok, `调用迁移失败：${result.error ?? ''}`);
    h.assert.strictEqual(result.value.ok, false);
    h.assert.strictEqual(result.value.code, 'ALREADY_MIGRATED');
    h.assert.strictEqual(
      fs.readFileSync(path.join(configDir, 'config.json'), 'utf8'),
      before,
      '迁移被拒时不得改动已存在的配置',
    );
  });

  await h.run('121d 第二个窗口拿到同一份配置（进程内共享 store）', async () => {
    const win = await h.createTestWindow();
    const snap = await h.js(win, 'window.electron.configSnapshot ?? null');
    h.assert.ok(snap.ok, `读取快照失败：${snap.error ?? ''}`);
    // 运行期写入会让 revision 增长：比对「同一时刻」的诊断读数而不是固定值
    const diag = await h.js(win, 'window.electron.configDiagnostics()');
    h.assert.ok(diag.ok, `诊断失败：${diag.error ?? ''}`);
    h.assert.strictEqual(snap.value.revision, diag.value.revision, '两个窗口共享同一修订号');
    h.assert.strictEqual(snap.value.values['settings.iconSize'], 64);
    h.assert.strictEqual(snap.value.values['settings.locale'], 'zh-CN');
    h.assert.strictEqual(snap.value.settingsExists, true, '快照应标明设置文件已存在');
  });

  h.finish();
})();
