/**
 * 配置写入出口（v0 步 5）。
 *
 * 职责只有三件：
 * 1. 把最新值记到 `bootstrap` 的运行期覆盖层（`syncGet` 立刻能读到）；
 * 2. 写旧 localStorage **影子副本**（配置仍是唯一权威，读取不看它；保留它是
 *    为了「这一步可回滚」以及既有 e2e 的持久化断言——步 6 一并退休）；
 * 3. 把写入交给主进程（唯一写者），并保证在**首次迁移完成之后**才发出去。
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

/** 旧写入通道：服务模式 / 非 Electron / 迁移失败时的回落 */
function writeLegacy(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.error(`[config] 写旧存储失败（${key}）：`, error);
  }
}

/**
 * 只更新旧存储影子副本（不写配置）。
 *
 * 主进程广播来的值（含「恢复默认删除键」）要同步到影子副本——它是回滚与
 * 既有持久化断言的依据——但**不能再写回配置**，否则恢复默认会把默认值
 * 重新写进文件，稀疏契约当场失效。
 *
 * @param key - 配置键
 * @param value - 广播后的值（`removed` 时为该键的默认值）
 */
export function mirrorConfigValue(key: string, value: unknown): void {
  writeLegacy(key, value);
}

/** 串行化 IPC：保证主进程按调用顺序收到同一键的多次写入 */
let queue: Promise<void> = Promise.resolve();

/**
 * 持久化一个配置键。
 *
 * @param key - 配置键（同时是旧 localStorage 的键名）
 * @param value - 新值
 */
export function persistConfig(key: string, value: unknown): void {
  setRuntimeValue(key, value);
  writeLegacy(key, value);

  const api = window.electron;
  if (!api?.configSet || !isConfigWritable()) return;

  /** 发出一次写入（结果只记日志：调用方不等它） */
  const send = async (): Promise<void> => {
    // 迁移失败：不要创建 config.json，否则下次启动其余设置会回默认值
    if (hasMigrationFailed()) return;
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
 * 主进程成功后会给每个被删除的键广播 `removed`，各 hook 自行回落默认值
 * 并（经本模块）把默认值写进影子副本。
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
