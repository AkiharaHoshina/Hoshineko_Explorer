#!/usr/bin/env node
/**
 * 安装后清理 `usocket`（dbus-next 的 optional dependency）。
 *
 * 为什么必须清理：
 * - `usocket` 是 2016 年的包，内部调用 Node 24 已移除的 `util.isError`；
 *   Electron 43（Node 24）下只要 dbus-next 连 D-Bus 就会抛
 *   `TypeError: util.isError is not a function`（主进程未捕获异常）。
 * - 它还有 libuv use-after-free / 退出挂起 / 泄漏总线 FD 的问题。
 * - dbus-next 在 `usocket` 缺失时会自动回退到 `net.Socket`（unix:path
 *   总线地址不受影响），这是 AGENTS.md 规定的状态。
 *
 * 由 package.json 的 `postinstall` 自动执行；npm/pnpm install 后都会跑。
 * 幂等。
 *
 * pnpm 布局（`node-linker=hoisted`）下 `node_modules/<名字>` 可能是**符号链接**
 * （指向 pnpm 的内容寻址存储），`rmSync` 对链接只删链接本身、对目录才递归——
 * 但 `readdirSync(withFileTypes)` 的 `isDirectory()` 对链接返回 false，
 * 旧实现会直接跳过。这里统一用 `lstat`：链接 → `unlink`，真目录 → 递归删。
 *
 * 删完再扫一遍：仍有残留则以非零退出码报错（否则安装成功、运行时才炸）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const NODE_MODULES = path.join(ROOT, 'node_modules');

/**
 * 定位所有 `usocket`（含嵌套副本）。
 * @returns {Set<string>} 绝对路径集合
 */
function collectTargets() {
  const targets = new Set();
  const known = [
    path.join(NODE_MODULES, 'usocket'),
    path.join(NODE_MODULES, 'dbus-next', 'node_modules', 'usocket'),
  ];
  for (const p of known) {
    try {
      fs.lstatSync(p);
      targets.add(p);
    } catch { /* 不存在 */ }
  }

  /**
   * 递归查找嵌套的 usocket（如 dbus-next/node_modules/usocket）。
   * @param {string} dir 当前目录
   * @param {number} depth 剩余深度
   */
  function scan(dir, depth) {
    if (depth < 0) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === '.bin' || entry.name === '.cache') continue;
      const full = path.join(dir, entry.name);
      if (entry.name === 'usocket' && (entry.isDirectory() || entry.isSymbolicLink())) {
        targets.add(full);
        continue;
      }
      // 链接不跟随（pnpm 的存储由 pnpm 管理），只递归真目录
      if (!entry.isDirectory()) continue;
      scan(full, depth - 1);
    }
  }

  scan(NODE_MODULES, 4);
  return targets;
}

let removed = 0;
for (const target of collectTargets()) {
  try {
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink() || st.isFile()) {
      fs.unlinkSync(target);
    } else {
      fs.rmSync(target, { recursive: true, force: true });
    }
    removed += 1;
    console.log(`[postinstall] removed ${path.relative(ROOT, target)}`);
  } catch (err) {
    console.warn(`[postinstall] 无法删除 ${target}: ${err.message}`);
  }
}

if (removed === 0) {
  console.log('[postinstall] usocket not present');
}

const residual = [...collectTargets()];
if (residual.length > 0) {
  console.error('[postinstall] usocket 残留，请手动删除后重试：');
  for (const p of residual) console.error(`  rm -rf ${p}`);
  process.exit(1);
}
