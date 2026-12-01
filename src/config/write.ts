/**
 * 配置写入出口（v0 步 5；步 6e 退休影子副本）。
 *
 * 职责只有两件：
 * 1. 把最新值记到 `bootstrap` 的运行期覆盖层（`syncGet` 立刻能读到）；
 * 2. 把写入交给主进程（唯一写者），并保证在**首次迁移完成之后**才发出去。
 *
 * 旧 localStorage 在**配置可写**（GUI 模式）时不再写：v0 步 6e 起它只是
 * 遗留数据源，继续写会形成第二份数据。仅下面三种场景仍写旧存储（此时它
 * 是唯一落点，不写就丢数据）：
 * - 服务模式（`restricted`）：选择器的会话级覆盖不入配置；
 * - 非 Electron（浏览器开发态）：没有主进程可写；
 * - 旧存储迁移失败：保守回退到旧行为。
 *
 * 写入按顺序串行（`queue`）：IPC 不保证到达顺序，而主进程的 200 ms 合并队列
 * 是「后写覆盖前写」，乱序会让旧值赢。串行的代价只是延迟，调用方不等结果。
 */

import {
  ensureLegacyMigrated,
  hasMigrationFailed,
  isConfigWritable,
  isSettingsMigrated,
  setRuntimeValue,
} from './bootstrap';

/**
 * 写旧 localStorage（仅配置不可写时使用）。
 *
 * @param key - 存储键（与配置键同名）
 * @param value - 新值（JSON 序列化后写入）
 */
function writeLegacy(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.error(`[config] 写旧存储失败（${key}）：`, error);
  }
}

/** 串行化 IPC：保证主进程按调用顺序收到同一键的多次写入 */
let queue: Promise<void> = Promise.resolve();

/**
 * 持久化一个配置键。
 *
 * @param key - 配置键（旧 localStorage 未退休前曾与它同名）
 * @param value - 新值
 */
export function persistConfig(key: string, value: unknown): void {
  setRuntimeValue(key, value);

  const api = window.electron;
  // 配置不可写（服务模式 / 非 Electron）：旧存储是唯一数据源
  if (!api?.configSet || !isConfigWritable()) {
    writeLegacy(key, value);
    return;
  }
  // 本次会话已经确认迁移失败：不再创建 config.json，退回旧存储
  if (hasMigrationFailed()) {
    writeLegacy(key, value);
    return;
  }

  /** 发出一次写入（结果只记日志：调用方不等它） */
  const send = async (): Promise<void> => {
    // 迁移失败：不要创建 config.json，否则下次启动其余设置会回默认值；
    // 这次写入退回旧存储（那是此刻唯一还能保存它的地方）
    if (hasMigrationFailed()) {
      writeLegacy(key, value);
      return;
    }
    const result = await api.configSet({ [key]: value });
    if (!result.ok && result.code !== 'READ_ONLY') {
      console.error(`[config] 写入失败（${key}）：`, result);
    }
  };

  // 已经迁移齐（常态）：**同步发出** IPC。除省掉一次微任务外，更重要的是
  // 保序——同一窗口里「改完设置立刻打开选择器」时，config:set 必须排在
  // picker:open 之前，主进程才能把未落盘的写并进新窗口的启动快照。
  if (isSettingsMigrated()) {
    void send().catch((error) => {
      console.error(`[config] 写入异常（${key}）：`, error);
    });
    return;
  }

  queue = queue
    .then(() => ensureLegacyMigrated())
    .then(send)
    .catch((error) => {
      console.error(`[config] 写入异常（${key}）：`, error);
    });
}

/**
 * 恢复默认设置：删除所有设置类配置键。
 *
 * 主进程成功后会给每个被删除的键广播 `removed`，各 hook 自行回落默认值。
 * v0 步 6e 起不再把默认值写进旧存储（影子副本已退休）。
 *
 * @returns 主进程的写入结果；服务模式为 `READ_ONLY`
 */
export async function resetSettingsToDefaults(): Promise<void> {
  const api = window.electron;
  if (!api?.configResetSettings) return;
  await ensureLegacyMigrated();
  if (hasMigrationFailed()) return;
  const result = await api.configResetSettings();
  if (!result.ok && result.code !== 'READ_ONLY') {
    console.error('[config] 恢复默认失败：', result);
  }
}
