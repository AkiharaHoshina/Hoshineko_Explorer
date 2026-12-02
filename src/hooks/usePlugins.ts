/**
 * 插件列表与运行状态（渲染层）。
 *
 * 主进程是唯一来源：打开窗口时拉一次，运行状态/启停变化由
 * `plugins:changed` 广播刷新。
 */
import { useCallback, useEffect, useState } from 'react';
import type { PluginInfo, PluginCallResult, PluginConfigResult } from '../types/plugin';

export interface UsePluginsResult {
  plugins: PluginInfo[];
  loading: boolean;
  reload: () => Promise<void>;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  install: (dir: string) => Promise<{ ok: boolean; error?: string }>;
  installZip: (zipPath: string, requestId?: string) => Promise<{ ok: boolean; error?: string }>;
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

  const install = useCallback(async (dir: string) => {
    try {
      const res = await window.electron?.pluginsInstall?.(dir);
      await reload();
      if (res && 'ok' in res && res.ok === false) return { ok: false, error: res.error };
      if (res && 'error' in res) return { ok: false, error: (res as { error: string }).error };
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error)?.message ?? String(error) };
    }
  }, [reload]);

  const installZip = useCallback(async (zipPath: string, requestId?: string) => {
    try {
      const res = await window.electron?.pluginsInstallZip?.(zipPath, requestId);
      await reload();
      if (res && 'ok' in res && res.ok === false) return { ok: false, error: res.error };
      if (res && 'error' in res) return { ok: false, error: (res as { error: string }).error };
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error)?.message ?? String(error) };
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

  return { plugins, loading, reload, setEnabled, install, installZip, cancelInstallZip, uninstall, call, getConfig, setConfig };
}
