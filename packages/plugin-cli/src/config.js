/**
 * 构建配置的类型与辅助函数（不执行 TS）。
 *
 * 作者在项目根目录写 `hoshineko.config.mjs`：
 * ```js
 * import { definePlugin } from '@hoshineko/plugin-cli/config';
 * export default definePlugin({
 *   manifest: 'manifest.json',
 *   ui: { main: 'src/ui/main.jsx' },
 *   backend: 'src/backend/index.mjs',
 *   files: ['locales', 'README.md', 'LICENSE'],
 * });
 * ```
 *
 * - `manifest`：源 manifest（唯一权威；`id`/`apiVersion`/贡献点都从这里读）
 * - `ui`：viewId → UI 源入口（构建后写成 `ui/<viewId>.js`，manifest 自动改写）
 * - `backend`：后端源入口（构建后写成 `backend/index.mjs`）；`null` 表示不构建
 * - `files`：额外原样复制的运行时目录/文件（默认 locales / README.md / LICENSE）
 * - `minify`：UI/后端是否压缩（默认 false，便于诊断）
 * - `sourcemap`：是否产出 sourcemap（默认 false；发布包不应包含源码映射）
 */

/**
 * @typedef {Object} PluginBuildConfig
 * @property {string} [manifest] - 源 manifest 相对路径，默认 `manifest.json`。
 * @property {Record<string, string>} [ui] - viewId → UI 源入口。
 * @property {string | null} [backend] - 后端源入口；`null` 关闭。
 * @property {string[]} [files] - 额外复制项（相对路径）。
 * @property {boolean} [minify] - 是否压缩产物。
 * @property {boolean} [sourcemap] - 是否产出 sourcemap。
 */

/** 默认额外复制的运行时项。 */
export const DEFAULT_EXTRA_FILES = ['locales', 'README.md', 'LICENSE'];

/**
 * 声明构建配置（只做类型提示与默认值，返回普通对象）。
 *
 * @param {PluginBuildConfig} config - 构建配置。
 * @returns {PluginBuildConfig} 补齐默认值后的配置。
 */
export function definePlugin(config) {
  return {
    manifest: config.manifest ?? 'manifest.json',
    ui: config.ui ?? {},
    backend: config.backend === undefined ? undefined : config.backend,
    files: config.files ?? DEFAULT_EXTRA_FILES,
    minify: config.minify ?? false,
    sourcemap: config.sourcemap ?? false,
  };
}
