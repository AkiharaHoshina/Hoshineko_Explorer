/**
 * 官方 UI 运行时 shim（esbuild 插件）。
 *
 * 插件 UI 与宿主同 realm，**不能自带 React / Material**：
 * - `react`、`react-dom/client`、`react/jsx-runtime` 被 alias 到宿主实例的薄绑定；
 * - 作者模块由入口用**动态 import** 加载（见 `build-ui.js`），保证本文件与作者模块
 *   在 `setRuntime(api)` 之后才求值，因此模块级 `createContext` / `memo` 可用；
 * - `@material/web`、`lit`、UI 包、CSS 直接拒绝（组件从 `api.ui` 取）。
 *
 * 仍然不支持：`import './x.css'`（样式请用内联 style 或 `<style>`），
 * 以及在真正挂载前就调用 React API 的副作用代码。
 */
const NS = 'hoshineko-runtime';

/** 运行时上下文模块：保存宿主注入的 api。 */
const RUNTIME_MODULE = `
let runtime = null;
export function setRuntime(api) {
  runtime = api;
}
export function getRuntime() {
  if (!runtime) {
    throw new Error('插件运行时尚未初始化：请在 mount(container, api) 内使用 React / api.ui');
  }
  return runtime;
}
`;

/**
 * `react`：在模块求值时就取宿主实例（此时 runtime 已注入）。
 *
 * 导出的是真实值，不是函数包装：`Children` 是对象、`version` 是字符串、
 * `StrictMode`/`Suspense`/`Fragment` 是 React 本体，可作为 JSX 类型使用。
 */
const REACT_MODULE = `
import { getRuntime } from '@hoshineko/plugin-runtime';

const React = getRuntime().React;

export default React;
export const Children = React.Children;
export const Component = React.Component;
export const Fragment = React.Fragment;
export const Profiler = React.Profiler;
export const PureComponent = React.PureComponent;
export const StrictMode = React.StrictMode;
export const Suspense = React.Suspense;
export const cloneElement = React.cloneElement;
export const createContext = React.createContext;
export const createElement = React.createElement;
export const createRef = React.createRef;
export const forwardRef = React.forwardRef;
export const isValidElement = React.isValidElement;
export const lazy = React.lazy;
export const memo = React.memo;
export const startTransition = React.startTransition;
export const use = React.use;
export const useCallback = React.useCallback;
export const useContext = React.useContext;
export const useDebugValue = React.useDebugValue;
export const useDeferredValue = React.useDeferredValue;
export const useEffect = React.useEffect;
export const useId = React.useId;
export const useImperativeHandle = React.useImperativeHandle;
export const useInsertionEffect = React.useInsertionEffect;
export const useLayoutEffect = React.useLayoutEffect;
export const useMemo = React.useMemo;
export const useOptimistic = React.useOptimistic;
export const useReducer = React.useReducer;
export const useRef = React.useRef;
export const useState = React.useState;
export const useSyncExternalStore = React.useSyncExternalStore;
export const useTransition = React.useTransition;
export const version = React.version;
`;

/** `react/jsx-runtime`：自动 JSX 转型（真实 Fragment 身份）。 */
const JSX_RUNTIME_MODULE = `
import { getRuntime } from '@hoshineko/plugin-runtime';

const React = getRuntime().React;

export const Fragment = React.Fragment;

export function jsx(type, props, key) {
  return React.createElement(type, key === undefined ? props : { ...props, key });
}
export const jsxs = jsx;
export const jsxDEV = jsx;
`;

/** `react-dom/client`：只代理宿主提供的 createRoot。 */
const REACT_DOM_CLIENT_MODULE = `
import { getRuntime } from '@hoshineko/plugin-runtime';

export function createRoot(...args) {
  return getRuntime().createRoot(...args);
}

export function hydrateRoot() {
  throw new Error('hydrateRoot 不可用：插件挂载点是新的 shadow DOM');
}

export default { createRoot, hydrateRoot };
`;

/** 虚拟模块名 → 源码。 */
const MODULES = {
  runtime: RUNTIME_MODULE,
  react: REACT_MODULE,
  'jsx-runtime': JSX_RUNTIME_MODULE,
  'react-dom-client': REACT_DOM_CLIENT_MODULE,
};

/**
 * 创建 esbuild 插件：拦截 React 与宿主 UI 相关 import。
 *
 * @returns {import('esbuild').Plugin} esbuild 插件。
 */
export function runtimeShimPlugin() {
  return {
    name: 'hoshineko-runtime-shim',
    setup(build) {
      build.onResolve({ filter: /^@hoshineko\/plugin-runtime$/ }, () => ({ path: 'runtime', namespace: NS }));
      build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: NS }));
      build.onResolve({ filter: /^react-dom\/client$/ }, () => ({ path: 'react-dom-client', namespace: NS }));
      build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: 'jsx-runtime', namespace: NS }));
      build.onResolve({ filter: /^react\/jsx-dev-runtime$/ }, () => ({ path: 'jsx-runtime', namespace: NS }));

      build.onResolve({ filter: /^@material\/web(\/.*)?$/ }, (args) => ({
        errors: [{ text: `禁止打包 ${args.path}：Material Web 由宿主提供，请从 api.ui 取组件。` }],
      }));
      build.onResolve({ filter: /^(lit|lit-html|lit\/.*|@lit\/.*)$/ }, (args) => ({
        errors: [{ text: `禁止打包 ${args.path}：Lit 由宿主提供。` }],
      }));
      build.onResolve({ filter: /^@akiharahoshina\/hoshineko-explorer-ui(\/.*)?$/ }, (args) => ({
        errors: [{ text: `禁止打包 ${args.path}：宿主 UI 包请从 api.ui 取（const { Button } = api.ui）。` }],
      }));
      build.onResolve({ filter: /\.(css|scss|sass|less)$/ }, (args) => ({
        errors: [{
          text: `暂不支持 import 样式文件（${args.path}）：插件样式请用内联 style 或自建 <style>（Shadow DOM 内），`
            + '避免样式泄漏到宿主。',
        }],
      }));

      build.onLoad({ filter: /.*/, namespace: NS }, (args) => ({
        contents: MODULES[args.path] ?? '',
        loader: 'js',
      }));
    },
  };
}
