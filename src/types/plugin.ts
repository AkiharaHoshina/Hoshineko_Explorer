/**
 * 插件类型（渲染层）。
 *
 * 与 `electron/plugins/manifest.ts` 同构；主进程只下发校验后的副本。
 */

export interface PluginSettingContribution {
  id: string;
  type: 'boolean' | 'string' | 'number';
  default: boolean | string | number;
  title: string;
  description?: string;
}

export interface PluginViewContribution {
  id: string;
  title: string;
  icon: string;
  entry: string;
}

export interface PluginCommandContribution {
  id: string;
  title: string;
  icon?: string;
}

export interface PluginSidebarContribution {
  view: string;
  title: string;
  icon: string;
  order?: number;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: string;
  engines?: { hoshineko?: string };
  backend?: { kind: 'js' | 'native'; entry: string; autoRestart?: boolean };
  contributes: {
    views: PluginViewContribution[];
    commands: PluginCommandContribution[];
    sidebar: PluginSidebarContribution[];
    settings: PluginSettingContribution[];
  };
  permissions: string[];
}

export type PluginRuntimeStatus = 'stopped' | 'starting' | 'running' | 'crashed' | 'ui-only' | 'incompatible';

export interface PluginInfo {
  manifest: PluginManifest;
  enabled: boolean;
  status: PluginRuntimeStatus;
  error?: string;
  /** 来自 plugins-dev.json 的开发插件（GUI only） */
  dev?: boolean;
  /** 开发 generation：UI URL 缓存失效与后端重启 */
  devGeneration?: number;
  /** 安装/更新序号：同版本重装也会使 UI 缓存失效 */
  revision?: number;
}

/** 插件后端调用结果（IPC 包装，避免把异常序列化成字符串） */
export type PluginCallResult =
  | { ok: true; result: unknown }
  | {
    ok: false;
    error: string;
    /**
     * 插件返回的 JSON-RPC 错误码（原样透传）。
     *
     * 典型值：`-32001` 权限拒绝（`PermissionDeniedError`）、`-32603` 内部错误、
     * `-32601` 方法不存在、`-32602` 参数非法。调用方据此区分「权限不够」
     * 与「插件自己炸了」——此前 IPC 层一律折叠成 `invalid-argument`，渲染层
     * 无从判断。
     */
    rpcCode?: number;
    /** 插件返回的结构化错误细节（仅 JSON 值） */
    data?: unknown;
  };

export type PluginConfigResult =
  | { ok: true; value?: unknown }
  | { ok: false; error: string };

/**
 * 插件安装错误分类（与主进程 `electron/plugins/archive.ts` 的 `InstallErrorCode` 对应）。
 *
 * 渲染层按 `code` 选择本地化文案，`error` 只用于补充细节。
 */
export type PluginInstallErrorCode =
  | 'format'
  | 'limit'
  | 'unsafe-path'
  | 'unsupported'
  | 'integrity'
  | 'aborted'
  | 'timeout'
  | 'io'
  | 'manifest'
  | 'incompatible'
  | 'exists'
  | 'refresh'
  | 'invalid-argument'
  | 'not-found'
  | 'busy'
  | 'unknown';

/** 插件安装失败（IPC 返回；`ok` 恒为 false 便于与成功结果区分） */
export interface PluginInstallFailure {
  ok: false;
  code: PluginInstallErrorCode;
  error: string;
}

/** 插件安装结果：成功是 `PluginInfo`，失败带分类 */
export type PluginInstallResult = PluginInfo | PluginInstallFailure;
