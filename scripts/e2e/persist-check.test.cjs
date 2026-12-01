/**
 * 持久化回归测试（两段式）：write 阶段写配置后干净退出；read 阶段用同一
 * 配置目录校验重启后数据仍在。
 *
 * 套件直接运行（无 PERSIST_PHASE）时自包含：先 spawn 子进程执行
 * write 阶段（共享 HOSHINEKO_E2E_USER_DATA → 共享 `<userData>/config`），
 * 再在本进程执行 read 阶段；也支持手动分阶段运行（PERSIST_PHASE=write/read
 * + 同一 HOSHINEKO_E2E_USER_DATA）。
 *
 * 背景：v0 步 6e 起设置/places 固定项/仪表盘固定项/最近文件**只存
 * `config.json` / `state.json`**（主进程 `configStore`，原子写 + `.bak`）。
 * 回归两类风险——(1) 写入是同步原子写，干净退出时不能丢最后一次写入；
 * (2) 多进程共享同一 userData 时 LevelDB 锁互斥/旧快照覆盖（服务模式已
 * 隔离 userData，见 electron/main.ts）。旧 localStorage 影子副本已退休，
 * 不再参与持久化。
 */
const h = require('./harness.cjs');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PHASE = process.env.PERSIST_PHASE;

(async () => {
  // 套件直接运行时：先 spawn 子进程跑 write 阶段（子进程干净退出后
  // 落盘），再于本进程读同一 userData 校验。子进程 D-Bus 后端总线名
  // 按 pid 随机，不会与父进程冲突。
  if (!PHASE) {
    const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-persist-'));
    const res = spawnSync(process.execPath, [__filename], {
      env: { ...process.env, PERSIST_PHASE: 'write', HOSHINEKO_E2E_USER_DATA: sharedDir },
      stdio: 'inherit',
      timeout: 120_000,
    });
    h.assert.strictEqual(res.status, 0, `write 阶段退出码应为 0：${res.status}`);
    process.env.HOSHINEKO_E2E_USER_DATA = sharedDir;
  }

  await h.setupApp();

  await h.run(`persist-${PHASE || 'restart'}`, async () => {
    const dir = h.tempDir();
    fs.writeFileSync(`${dir}/a.txt`, 'x');

    if (PHASE === 'write') {
      // 走真实写入口写配置（等价于「用户上次会话改过这些键」），然后立即
      // 干净退出（无额外等待）——验证原子写本身不依赖退出前的合并定时器
      h.setConfig({
        'settings.viewMode': 'grid',
        'settings.groupingEnabled': false,
        'dashboard.pinned': [{ name: 'pinme', path: `${dir}/a.txt`, isDir: false }],
        'dashboard.recent': [{
          name: 'a.txt',
          path: `${dir}/a.txt`,
          isDirectory: false,
          size: 0,
          mtime: new Date().toISOString(),
        }],
      });
      const { app } = require('electron');
      app.once('will-quit', () => {
        setTimeout(() => process.exit(0), 400);
      });
      app.quit();
      await new Promise(() => { /* 进程在 quit 后退出 */ });
      return;
    }

    // 新进程：`h.setupApp()` 里的 configStore 首次读取时才从磁盘加载。
    // 先读配置再建窗口，避免新窗口的「最近访问」写入干扰断言。
    const stored = {
      viewMode: h.getConfig('settings.viewMode'),
      grouping: h.getConfig('settings.groupingEnabled'),
      pinned: h.getConfig('dashboard.pinned'),
      recent: h.getConfig('dashboard.recent'),
    };
    console.log('PERSIST_READ:', JSON.stringify(stored));
    h.assert.strictEqual(stored.viewMode, 'grid', `viewMode 应持久化：${stored.viewMode}`);
    h.assert.strictEqual(stored.grouping, false, `grouping 应持久化：${stored.grouping}`);
    h.assert.ok(
      Array.isArray(stored.pinned) && stored.pinned.some((p) => p.name === 'pinme'),
      `pinned 应持久化：${JSON.stringify(stored.pinned)}`,
    );
    h.assert.ok(
      Array.isArray(stored.recent) && stored.recent.some((p) => p.name === 'a.txt'),
      `recent 应持久化：${JSON.stringify(stored.recent)}`,
    );

    // 真实窗口也能按持久化的配置渲染（网格模式）
    const win = await h.createTestWindow({ argv: ['electron', dir] });
    await h.waitFor(win, `document.querySelectorAll('.file-grid-item').length >= 1`, 15000);
  });

  h.finish();
})();
