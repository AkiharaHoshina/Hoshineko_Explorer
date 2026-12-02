/**
 * 官方 UI 运行时 shim（esbuild 插件）。
 *
 * 插件 UI 与宿主同 realm，**不能自带 React / Material**：
 * - `react`、`react-dom/client`、`react/jsx-runtime` 被 alias 到延迟读取宿主实例的垫片；
 *   宿主实例由生成的 `mount()` 包装在调用前注入。
 * - `@material/web`、`lit`、UI 包被直接拒绝，组件从 `api.ui` 取。
 *
 * 限制：`import { Fragment } from 'react'` 的显式 Fragment 不是宿主 Fragment 本体
 * （自动 JSX 转型使用本文件里的哨兵，正常工作）；类组件继承 `React.Component` 不可用。
 */

/** 虚拟模块命名空间。 */
const NS = 'hoshineko-runtime';

/** 运行时上下文模块：保存宿主注入的 api。 */
const RUNTIME_MODULE = `
let runtime = null;
export function setRuntime(api) {
  runtime = api;
}
export function getRuntime() {
  if (!runtime) {
    throw new Error('插件运行时尚未初始化：请在 mount(container, api) 内调用 React / api.ui');
  }
  return runtime;
}
`;

/** 供 `react` 默认导入使用：属性访问与调用都延迟到渲染时。 */
const REACT_MODULE = `
import { getRuntime } from '@hoshineko/plugin-runtime';

const react = () => getRuntime().React;

export default new Proxy(function reactProxy() {}, {
  get(_target, prop) {
    return react()[prop];
  },
  apply(_target, _thisArg, args) {
    return react()(...args);
  },
});

const wrap = (name) => (...args) => react()[name](...args);

export const Children = wrap('Children');
export const Component = wrap('Component');
export const Fragment = wrap('Fragment');
export const PureComponent = wrap('PureComponent');
export const StrictMode = wrap('StrictMode');
export const Suspense = wrap('Suspense');
export const cloneElement = wrap('cloneElement');
export const createContext = wrap('createContext');
export const createElement = wrap('createElement');
export const createRef = wrap('createRef');
export const forwardRef = wrap('forwardRef');
export const isValidElement = wrap('isValidElement');
export const lazy = wrap('lazy');
export const memo = wrap('memo');
export const startTransition = wrap('startTransition');
export const use = wrap('use');
export const useCallback = wrap('useCallback');
export const useContext = wrap('useContext');
export const useDebugValue = wrap('useDebugValue');
export const useDeferredValue = wrap('useDeferredValue');
export const useEffect = wrap('useEffect');
export const useId = wrap('useId');
export const useImperativeHandle = wrap('useImperativeHandle');
export const useInsertionEffect = wrap('useInsertionEffect');
export const useLayoutEffect = wrap('useLayoutEffect');
export const useMemo = wrap('useMemo');
export const useOptimistic = wrap('useOptimistic');
export const useReducer = wrap('useReducer');
export const useRef = wrap('useRef');
export const useState = wrap('useState');
export const useSyncExternalStore = wrap('useSyncExternalStore');
export const useTransition = wrap('useTransition');
export const version = wrap('version');
`;

/** `react/jsx-runtime`：自动 JSX 转型；Fragment 用哨兵再换成宿主 Fragment。 */
const JSX_RUNTIME_MODULE = `
import { getRuntime } from '@hoshineko/plugin-runtime';

export const Fragment = Symbol.for('hoshineko.react.fragment');

function create(type, props, key) {
  const React = getRuntime().React;
  const realType = type === Fragment ? React.Fragment : type;
  const finalProps = key === undefined ? props : { ...props, key };
  return React.createElement(realType, finalProps);
}

export function jsx(type, props, key) { return create(type, props, key); }
export function jsxs(type, props, key) { return create(type, props, key); }
export function jsxDEV(type, props, key) { return create(type, props, key); }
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

      build.onLoad({ filter: /.*/, namespace: NS }, (args) => ({
        contents: MODULES[args.path] ?? '',
        loader: 'js',
      }));
    },
  };
}
