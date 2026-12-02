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
}

/** 插件后端调用结果（IPC 包装，避免把异常序列化成字符串） */
export type PluginCallResult =
  | { ok: true; result: unknown }
  | { ok: false; error: string };

export type PluginConfigResult =
  | { ok: true; value?: unknown }
  | { ok: false; error: string };
