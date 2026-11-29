/**
 * 配置的同步读取出口（v0 步 3）。
 *
 * 为什么需要这个模块：有三处读取发生在**模块求值或事件回调**里，没有
 * hook 生命周期——`main.tsx` 首帧前的缩放、`i18n` 模块加载时定语言、
 * `fileOperations` 调用时读「是否统计目录大小」。改成异步会直接改变启动
 * 行为（缩放晚一拍 → AutoSizer 初始测量为 0、文件列表不出行；语言晚一拍
 * → 首屏文案跳变）。
 *
 * 数据来源是 preload 顶层用 `sendSync('config:snapshot')` 拿到的
 * `window.electron.configSnapshot`（见 `electron/preload.ts`），**不是**
 * 再读一次磁盘——渲染层没有文件系统权限，这也正是「权威不在前端」的边界。
 *
 * 回退规则（顺序固定）：
 * 1. 没有快照（非 Electron 环境 / preload 读取异常）→ 旧 localStorage；
 * 2. 快照 `restricted`（服务模式）或 `status === 'fresh'`（还没有配置文件，
 *    尚未迁移）→ 旧 localStorage——此时它才是当前唯一的数据源；
 * 3. 快照 `ok` / `repaired`：键存在就用配置值，**不存在就返回调用方给的
 *    默认值**（`values` 是稀疏的：缺键 = 用户从未修改过）。
 *
 * 注意本模块**不能 import 任何有副作用的模块**：它必须能在 `i18n` 之前求值。
 */

import type { ConfigSnapshot } from '../types/electron';

/**
 * 取启动快照。
 *
 * @returns 快照；preload 未提供或格式异常时 `undefined`
 */
function snapshot(): ConfigSnapshot | undefined {
  const value = window.electron?.configSnapshot;
  return value && typeof value === 'object' ? value : undefined;
}

/**
 * 读旧 localStorage 值（仅用于「配置尚未接管」的场景）。
 *
 * @param key - 存储键（如 `settings.locale`）
 * @param fallback - 键缺失或解析失败时的返回值
 */
function readLegacy<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 同步读取一个配置键。
 *
 * @param key - 配置键（与 `electron/config/schema.ts` 的注册表同名）
 * @param fallback - 键未显式设置时的默认值（须与 schema 默认值一致）
 * @returns 配置值 / 旧存储值 / `fallback`
 */
export function syncGet<T>(key: string, fallback: T): T {
  const snap = snapshot();
  // 配置尚未接管：没有快照、服务模式占位、或磁盘上还没有配置文件
  if (!snap || snap.restricted || snap.status === 'fresh') {
    return readLegacy(key, fallback);
  }
  if (Object.prototype.hasOwnProperty.call(snap.values, key)) {
    return snap.values[key] as T;
  }
  // 稀疏存储：配置里没有这个键 = 用户从未改过 → 用调用方默认值，
  // 不再回看 localStorage（迁移后被冻结的旧值不许复活）。
  return fallback;
}

/**
 * 当前配置是否已接管读取（供诊断/测试判断走的是哪条路径）。
 *
 * @returns `true` 表示 `syncGet` 会以配置文件为准
 */
export function isConfigAuthoritative(): boolean {
  const snap = snapshot();
  return Boolean(snap && !snap.restricted && snap.status !== 'fresh');
}
