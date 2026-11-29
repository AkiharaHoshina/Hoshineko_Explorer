/**
 * e2e 125：配置目录监听（配置存储 v0 步 6a）。
 *
 * 纯逻辑测试：不建窗口、不需要显示器，直接 require 构建产物
 * `dist-electron/config/watcher.js` 与 `configStore.js`，在临时目录里跑。
 *
 * 覆盖的是服务模式最关键的假设——**GUI 写盘后常驻进程能自己跟上**：
 * 1. 目录已存在：写入 → 回调 → `reloadIfChanged()` 读到新值；
 * 2. 目录尚不存在（全新安装）：父目录监听等它被创建后仍能跟上；
 * 3. 一次原子写只回调一次（tmp + rename 的多次事件被合并）；
 * 4. `stop()` 之后不再有任何回调（退出/重载监听不残留）。
 *
 * 跑法：`pnpm run build && pnpm exec electron scripts/e2e/125-service-config-watch.test.cjs`
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '../..');
const distDir = path.join(repoRoot, 'dist-electron');

if (!fs.existsSync(path.join(distDir, 'package.json'))) {
  console.error(
    '✗ dist-electron/package.json 缺失：请先跑 `pnpm run build`（build 脚本会调用 scripts/set-cjs.cjs）',
  );
  process.exit(1);
}

const { createConfigStore } = require(path.join(distDir, 'configStore.js'));
const { startConfigWatch } = require(path.join(distDir, 'config/watcher.js'));

/** 建一个隔离的临时目录 */
function tempDir(prefix = 'hoshineko-e2e-watch-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 等待条件成立（轮询 25 ms，超时返回 false） */
async function waitFor(predicate, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

/** 用例队列 */
const cases = [];
/**
 * 注册一条用例。
 *
 * @param {string} name - 用例名
 * @param {() => Promise<void>} fn - 用例体
 */
function test(name, fn) {
  cases.push([name, fn]);
}

test('125a 目录已存在：外部写入触发回调且重载读到新值', async () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });

  let calls = 0;
  const handle = startConfigWatch({
    dir,
    debounceMs: 50,
    onChange: () => {
      calls += 1;
      store.reloadIfChanged();
    },
  });

  try {
    createConfigStore({ dir }).set({ 'settings.iconSize': 96 });
    const seen = await waitFor(() => store.get('settings.iconSize') === 96);
    assert.ok(seen, '重载后应读到外部写入的新值');
    assert.ok(calls >= 1, '应至少触发一次变更回调');
  } finally {
    handle.stop();
  }
});

test('125b 目录尚不存在（全新安装）：目录被创建后仍能跟上', async () => {
  const parent = tempDir();
  // 模拟 $XDG_CONFIG_HOME/HoshinekoFM 还没被 GUI 创建出来
  const dir = path.join(parent, 'HoshinekoFM');
  assert.strictEqual(fs.existsSync(dir), false, '前置条件：目录不存在');

  const store = createConfigStore({ dir });
  const handle = startConfigWatch({
    dir,
    debounceMs: 50,
    onChange: () => {
      store.reloadIfChanged();
    },
  });

  try {
    // GUI 首次写入会创建目录 + 文件
    createConfigStore({ dir }).set({ 'settings.viewMode': 'grid' });
    const seen = await waitFor(() => store.get('settings.viewMode') === 'grid');
    assert.ok(seen, '目录创建后监听应自动挂上并读到新值');
  } finally {
    handle.stop();
  }
});

test('125c 一次原子写只回调一次（tmp + rename 事件被合并）', async () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });

  let calls = 0;
  const handle = startConfigWatch({
    dir,
    debounceMs: 200,
    onChange: () => {
      calls += 1;
      store.reloadIfChanged();
    },
  });

  try {
    createConfigStore({ dir }).set({ 'settings.iconSize': 96 });
    const seen = await waitFor(() => calls > 0);
    assert.ok(seen, '应收到变更回调');
    // 等过合并窗口，确认没有后续重复回调
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.strictEqual(calls, 1, `一次写入应只回调一次，实际 ${calls} 次`);
    assert.strictEqual(store.get('settings.iconSize'), 96);
  } finally {
    handle.stop();
  }
});

test('125d stop() 之后不再回调', async () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });

  let calls = 0;
  const handle = startConfigWatch({
    dir,
    debounceMs: 50,
    onChange: () => {
      calls += 1;
      store.reloadIfChanged();
    },
  });
  handle.stop();

  createConfigStore({ dir }).set({ 'settings.iconSize': 96 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.strictEqual(calls, 0, 'stop 之后不得再回调');
  assert.strictEqual(store.get('settings.iconSize'), 64, '也不应再重载内存态');
});

// ── 运行 ────────────────────────────────────────────────────────────────────

(async () => {
  let failed = 0;
  for (const [name, fn] of cases) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  ✗ ${name}`);
      console.error(`    ${error && error.message ? error.message : String(error)}`);
    }
  }
  console.log(`\nservice-config-watch: ${cases.length - failed}/${cases.length} 通过`);
  process.exit(failed === 0 ? 0 : 1);
})();
