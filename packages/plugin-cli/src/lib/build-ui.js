/**
 * UI 构建：把作者的 UI 入口打成 ESM（带 code splitting），并注入运行时包装。
 *
 * 包装模块是入口，只做两件事：
 * 1. 调用 `setRuntime(api)`（宿主注入的 React/createRoot/UI 都从这里取）；
 * 2. **动态** import 作者模块——保证作者模块与 `react` 垫片在 runtime 就绪后才求值，
 *    因此 `createContext` / `memo` / `forwardRef` 等模块级初始化是安全的。
 *
 * 产物 ABI 与宿主一致：`export async function mount(container, api)`。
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
import { getRuntime, setRuntime } from '@hoshineko/plugin-runtime';

export async function mount(container, api) {
  setRuntime(api);
  // 必须在 setRuntime 之后求值：垫片模块顶层会读取宿主 React
  const app = await import(${JSON.stringify(sourceAbs)});
  if (typeof app.mount === 'function') return await app.mount(container, api);
  // memo/forwardRef/lazy 的返回值是对象，不是函数；交给 React 判断类型是否合法
  if (app.default && (typeof app.default === 'function' || typeof app.default === 'object')) {
    const runtime = getRuntime();
    const root = runtime.createRoot(container);
    root.render(runtime.React.createElement(app.default, { api }));
    return () => root.unmount();
  }
  throw new Error('插件 UI 入口缺少 mount(container, api) 或默认导出组件');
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
 *   outDir: string,
 *   minify?: boolean,
 *   sourcemap?: boolean,
 * }} options - 源入口与产物目录。
 * @returns {Promise<string>} 视图入口相对 `outDir` 的路径（`index.js`）。
 * @throws {Error} 源入口不存在或 esbuild 构建失败。
 */
export async function buildUi(options) {
  const sourceAbs = path.resolve(options.root, options.source);
  if (!fs.existsSync(sourceAbs)) throw new Error(`UI 入口不存在：${options.source}`);
  fs.mkdirSync(options.outDir, { recursive: true });
  try {
    await build({
      stdin: {
        contents: wrapperSource(sourceAbs),
        resolveDir: options.root,
        sourcefile: `hoshineko-ui-${options.viewId}.js`,
        loader: 'js',
      },
      bundle: true,
      outdir: options.outDir,
      entryNames: 'index',
      chunkNames: 'chunks/[name]-[hash]',
      splitting: true,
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
  const entry = path.join(options.outDir, 'index.js');
  if (!fs.existsSync(entry)) throw new Error(`构建 UI（${options.viewId}）没有产出 index.js`);
  return 'index.js';
}
