/**
 * UI 构建：把作者的 UI 入口打成单文件 ESM，并注入运行时 shim 包装。
 *
 * 产物 ABI 与宿主一致：`export function mount(container, api)` 或默认 React 组件。
 * 包装模块负责在调用前把宿主 `api` 注入 shim（`react` 等延迟读取）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { runtimeShimPlugin } from './runtime-shim.js';

/**
 * 生成包装入口源码。
 *
 * @param {string} sourceAbs - 作者 UI 入口的绝对路径。
 * @returns {string} 包装模块源码。
 */
function wrapperSource(sourceAbs) {
  return `
import { setRuntime } from '@hoshineko/plugin-runtime';
import * as app from ${JSON.stringify(sourceAbs)};
import React from 'react';

export async function mount(container, api) {
  setRuntime(api);
  if (typeof app.mount !== 'function') {
    throw new Error('插件 UI 入口缺少 mount(container, api)');
  }
  return app.mount(container, api);
}

export default function HoshinekoPluginRoot(props) {
  setRuntime(props.api);
  if (typeof app.default !== 'function') return null;
  return React.createElement(app.default, props);
}
`;
}

/**
 * 构建单个视图的 UI。
 *
 * @param {{
 *   root: string,
 *   viewId: string,
 *   source: string,
 *   outfile: string,
 *   minify?: boolean,
 *   sourcemap?: boolean,
 * }} options - 源入口与产物路径。
 * @returns {Promise<void>} 完成。
 * @throws {Error} 源入口不存在或 esbuild 构建失败。
 */
export async function buildUi(options) {
  const sourceAbs = path.resolve(options.root, options.source);
  if (!fs.existsSync(sourceAbs)) throw new Error(`UI 入口不存在：${options.source}`);
  fs.mkdirSync(path.dirname(options.outfile), { recursive: true });
  try {
    await build({
      stdin: {
        contents: wrapperSource(sourceAbs),
        resolveDir: options.root,
        sourcefile: `hoshineko-ui-${options.viewId}.js`,
        loader: 'js',
      },
      bundle: true,
      write: true,
      outfile: options.outfile,
      format: 'esm',
      platform: 'browser',
      target: ['chrome120'],
      jsx: 'automatic',
      jsxImportSource: 'react',
      minify: options.minify ?? false,
      sourcemap: options.sourcemap ?? false,
      plugins: [runtimeShimPlugin()],
      logLevel: 'silent',
      legalComments: 'none',
    });
  } catch (error) {
    throw new Error(`构建 UI（${options.viewId}）失败：${error.message}`);
  }
}
