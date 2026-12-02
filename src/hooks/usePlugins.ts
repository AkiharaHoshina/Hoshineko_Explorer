/**
 * 插件列表与运行状态（渲染层）。
 *
 * 主进程是唯一来源：打开窗口时拉一次，运行状态/启停变化由
 * `plugins:changed` 广播刷新。
 */
import { useCallback, useEffect, useState } from 'react';
import type {
  PluginInfo,
  PluginCallResult,
  PluginConfigResult,
  PluginInstallErrorCode,
} from '../types/plugin';

/** 安装结果（失败带分类，供设置页做本地化提示） */
export interface PluginInstallOutcome {
  ok: boolean;
  error?: string;
  code?: PluginInstallErrorCode;
}

/**
 * 进行中的 zip 安装（窗口级，跨设置页挂载/卸载共享）。
 *
 * 只放在组件 state 里的话，安装过程中切走设置页再回来就丢掉了 requestId，
 * 「取消安装」按钮会消失而后台仍在安装。
 */
let activeZipInstall: string | null = null;
const zipInstallListeners = new Set<(requestId: string | null) => void>();

/** 更新窗口级安装状态并通知所有订阅者 */
function setActiveZipInstall(requestId: string | null): void {
  activeZipInstall = requestId;
  for (const listener of zipInstallListeners) listener(requestId);
}

export interface UsePluginsResult {
  plugins: PluginInfo[];
  /** 进行中的 zip 安装 requestId（null 表示没有） */
  installingZip: string | null;
  loading: boolean;
  reload: () => Promise<void>;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  install: (dir: string) => Promise<PluginInstallOutcome>;
  installZip: (zipPath: string, requestId?: string) => Promise<PluginInstallOutcome>;
  /** 取消进行中的 zip 安装（P0-C；requestId 与 installZip 时一致） */
  cancelInstallZip: (requestId: string) => Promise<void>;
  uninstall: (id: string) => Promise<{ ok: boolean; error?: string }>;
  call: (id: string, method: string, params?: unknown) => Promise<PluginCallResult>;
  getConfig: (id: string, key: string) => Promise<PluginConfigResult>;
  setConfig: (id: string, key: string, value: unknown) => Promise<PluginConfigResult>;
}

export function usePlugins(): UsePluginsResult {
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [installingZip, setInstallingZipState] = useState<string | null>(activeZipInstall);

  // 订阅窗口级安装状态：设置页重新挂载后仍能显示「取消安装」
  // （初始值由 useState 的惰性初始化取当前模块状态，effect 里只订阅后续变化）
  useEffect(() => {
    zipInstallListeners.add(setInstallingZipState);
    return () => { zipInstallListeners.delete(setInstallingZipState); };
  }, []);

  const reload = useCallback(async () => {
    try {
      const list = await window.electron?.pluginsList?.();
      if (Array.isArray(list)) setPlugins(list);
    } catch {
      /* 主进程未接线（旧版/测试环境）：保持空列表 */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => { void reload(); });
    const off = window.electron?.onPluginsChanged?.((list) => {
      if (Array.isArray(list)) setPlugins(list);
    });
    return () => { off?.(); };
  }, [reload]);

  const setEnabled = useCallback(async (id: string, enabled: boolean) => {
    try {
      await window.electron?.pluginsSetEnabled?.(id, enabled);
      await reload();
    } catch {
      /* 状态广播会兜底刷新 */
    }
  }, [reload]);

  const install = useCallback(async (dir: string): Promise<PluginInstallOutcome> => {
    try {
      const res = await window.electron?.pluginsInstall?.(dir);
      await reload();
      if (!res) return { ok: false, code: 'unknown', error: '主进程未返回安装结果' };
      if ('ok' in res && res.ok === false) return { ok: false, error: res.error, code: res.code };
      if ('error' in res && res.error) return { ok: false, code: 'unknown', error: res.error };
      return { ok: true };
    } catch (error) {
      return { ok: false, code: 'unknown', error: (error as Error)?.message ?? String(error) };
    }
  }, [reload]);

  const installZip = useCallback(async (zipPath: string, requestId?: string): Promise<PluginInstallOutcome> => {
    if (requestId) setActiveZipInstall(requestId);
    try {
      const res = await window.electron?.pluginsInstallZip?.(zipPath, requestId);
      await reload();
      if (!res) return { ok: false, code: 'unknown', error: '主进程未返回安装结果' };
      if ('ok' in res && res.ok === false) return { ok: false, error: res.error, code: res.code };
      if ('error' in res && res.error) return { ok: false, code: 'unknown', error: res.error };
      return { ok: true };
    } catch (error) {
      return { ok: false, code: 'unknown', error: (error as Error)?.message ?? String(error) };
    } finally {
      if (requestId && activeZipInstall === requestId) setActiveZipInstall(null);
    }
  }, [reload]);

  const cancelInstallZip = useCallback(async (requestId: string) => {
    try {
      await window.electron?.pluginsInstallCancel?.(requestId);
    } catch {
      /* 安装已经结束时忽略 */
    }
  }, []);

  const uninstall = useCallback(async (id: string) => {
    try {
      const res = await window.electron?.pluginsUninstall?.(id);
      await reload();
      return res ?? { ok: false, error: '主进程未返回结果' };
    } catch (error) {
      return { ok: false, error: (error as Error)?.message ?? String(error) };
    }
  }, [reload]);

  const call = useCallback(async (id: string, method: string, params?: unknown): Promise<PluginCallResult> => {
    try {
      const result = await window.electron?.pluginsCall?.(id, method, params);
      return result && typeof result === 'object' && 'ok' in result
        ? result as PluginCallResult
        : { ok: false, error: '主进程未返回结果' };
    } catch (error) {
      return { ok: false, error: (error as Error)?.message ?? String(error) };
    }
  }, []);

  const getConfig = useCallback(async (id: string, key: string): Promise<PluginConfigResult> => {
    try {
      const result = await window.electron?.pluginsConfigGet?.(id, key);
      return result && typeof result === 'object' && 'ok' in result
        ? result as PluginConfigResult
        : { ok: false, error: '主进程未返回结果' };
    } catch (error) {
      return { ok: false, error: (error as Error)?.message ?? String(error) };
    }
  }, []);

  const setConfig = useCallback(async (id: string, key: string, value: unknown): Promise<PluginConfigResult> => {
    try {
      const result = await window.electron?.pluginsConfigSet?.(id, key, value);
      return result && typeof result === 'object' && 'ok' in result
        ? result as PluginConfigResult
        : { ok: false, error: '主进程未返回结果' };
    } catch (error) {
      return { ok: false, error: (error as Error)?.message ?? String(error) };
    }
  }, []);

  return { plugins, installingZip, loading, reload, setEnabled, install, installZip, cancelInstallZip, uninstall, call, getConfig, setConfig };
}
