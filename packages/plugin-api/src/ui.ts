/**
 * 插件 UI 的公开 ABI（P0-A）。
 *
 * 宿主在 `mount(container, api)` 时注入。插件**不得自带** React /
 * react-dom / @material/web / 本 UI 包副本；一旦打入第二份会白屏或 hook 失效。
 * 宿主侧对齐点：`src/components/PluginView.tsx` 的 `PluginUiApi`。
 */
import type { Json } from './protocol';

/** 重新导出 JSON 值类型，UI 侧只需依赖 `/ui` 子路径。 */
export type { Json };

/** 调用选项（本地控制，不跨进程序列化）。 */
export interface CallOptions {
  /** 单次请求超时；受宿主上限约束。 */
  timeoutMs?: number;
  /** 本地取消信号；不代表远端副作用已回滚。 */
  signal?: AbortSignal;
}

/** UI↔后端直连通道（v1.5；插件未监听时 `openDirect` 会 reject）。 */
export interface PluginDirectChannel {
  /** 调用后端方法并等待结果。 */
  call: (method: string, params?: unknown, options?: CallOptions) => Promise<unknown>;
  /** 单向通知，不等待响应。 */
  notify: (method: string, params?: unknown) => void;
  /** 订阅后端推送；返回取消函数。 */
  onMessage: (callback: (method: string, params: unknown) => void) => () => void;
  /** 关闭通道；之后的调用会 reject。 */
  close: () => void;
}

/** 插件视图 API。 */
export interface PluginUiApi {
  /** 插件 id（来自 manifest）。 */
  pluginId: string;
  /** 当前视图 id（来自 contributes.views）。 */
  viewId: string;
  /** 宿主 React 实例；与宿主共用同一份。 */
  React: unknown;
  /** 宿主 ReactDOM createRoot。 */
  createRoot: unknown;
  /** 宿主 UI 组件包（@akiharahoshina/hoshineko-explorer-ui）。 */
  ui: Record<string, unknown>;
  /** 宿主翻译函数（当前语言）。 */
  t: (key: string, params?: Record<string, unknown>) => string;
  /** 订阅当前语言；返回 `{ locale, setLocale }`。 */
  useLocale: () => { locale: string; setLocale: (locale: string) => void };
  /** 当前标签页是否可见；隐藏时插件应暂停轮询/定时器。 */
  useHostActive: () => boolean;
  config: {
    /** 读取本插件配置键；缺省值来自 manifest。 */
    get: (key: string) => Promise<Json>;
    /** 写回本插件配置键。 */
    set: (key: string, value: Json) => Promise<void>;
  };
  backend: {
    /** 经主进程中继调用后端方法。 */
    call: (method: string, params?: unknown, options?: CallOptions) => Promise<unknown>;
    /** 订阅后端 `plugin/ui.message`；返回取消函数。 */
    onMessage: (callback: (payload: Json) => void) => () => void;
    /** 打开 UI↔后端 UDS 直连通道。 */
    openDirect: () => Promise<PluginDirectChannel>;
  };
  /** 显示宿主通知。 */
  notify: (message: string) => void;
}

/** 插件 UI 模块 ABI：具名 `mount` 或默认 React 组件二选一。 */
export interface PluginUiModule {
  /** 命令式挂载；可返回（异步）清理函数。 */
  mount?: (
    container: HTMLElement,
    api: PluginUiApi,
  ) => void | (() => void) | Promise<void | (() => void)>;
  /** React 组件形态；宿主以 `{ api }` 作为 props 渲染。 */
  default?: unknown;
}
