/**
 * 选择器 / 保存器可读取的配置键白名单（配置存储 v0 步 6b）。
 *
 * 服务模式（`--portal` / `--filemanager1`）的选择器窗口跑在常驻进程里，
 * 与 GUI 共用同一份 `config.json` / `state.json`。它们是**只读消费者**：
 * 只能看到「画界面需要的那几项」，其余个性化设置（对象面板阈值、拖拽动作、
 * 预览宽度等）一律不下发。
 *
 * 为什么要白名单而不是黑名单：新加一个配置键时默认**不下发**是安全的方向；
 * 反过来（默认下发）会让每个新增键都悄悄扩大 picker 的可见范围。
 *
 * 本模块只依赖 schema 的类型（不 import `configStore`），避免环形依赖；
 * 任何带 `get(key)` 的读取器都能用（真实 store / 测试替身）。
 *
 * @module electron/config/pickerAllowlist
 */

import type { ConfigKey } from './schema';

/**
 * 白名单：16 个键，与 `docs/选择器同步规则.md` 的两组同步字段一一对应。
 *
 * - `sidebar.pinned`：选择器/保存器的侧边栏固定目录；
 * - 视图/排序 10 键：`PickerViewPrefs` 的全部字段；
 * - 搜索/语言 3 键：`PickerSettings` 的全部字段；
 * - 主题 2 键：`PickerThemeSnapshot` 的来源。
 */
export const PICKER_ALLOWLIST = [
  // ── 侧边栏固定目录 ──────────────────────────────────────────────────────
  'sidebar.pinned',
  // ── 视图 / 排序（立即同步组） ────────────────────────────────────────────
  'settings.viewMode',
  'settings.iconSize',
  'settings.showHiddenFiles',
  'settings.filledIcons',
  'settings.marqueeEnabled',
  'settings.sortBy',
  'settings.sortOrder',
  'settings.groupingEnabled',
  'settings.sortControlsCollapsed',
  'settings.sortControlsAutoCollapse',
  // ── 搜索 / 语言（变更即同步组） ──────────────────────────────────────────
  'settings.searchGroupByDir',
  'settings.showFullPathTitle',
  'settings.locale',
  // ── 主题 ─────────────────────────────────────────────────────────────────
  'settings.theme',
  'settings.darkMode',
] as const satisfies readonly ConfigKey[];

/** 白名单键的联合类型 */
export type PickerConfigKey = (typeof PICKER_ALLOWLIST)[number];

/**
 * 最小读取接口（真实 `ConfigStore` 满足；测试替身也能用）。
 */
export interface PickerConfigSource {
  /**
   * 读取某个键的显式值。
   *
   * @param key - 配置键
   * @returns 显式值；未设置时 `undefined`
   */
  get<T = unknown>(key: string): T | undefined;
}

/**
 * 按白名单构造选择器配置子集。
 *
 * **总是返回新对象**（绝不透传存储内部引用）：即使调用方把结果塞进 IPC，
 * 也不会把 `values` 整体带出去；稀疏存储下只包含「用户显式设置过」的键。
 *
 * @param source - 配置读取器
 * @returns 仅含白名单内已设置键的新对象
 */
export function buildPickerConfigValues(source: PickerConfigSource): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of PICKER_ALLOWLIST) {
    const value = source.get(key);
    if (value !== undefined) out[key] = value;
  }
  return out;
}
