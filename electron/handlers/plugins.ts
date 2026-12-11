/**
 * 插件 v1 IPC。
 *
 * - `plugins:list`：扫描目录并返回 manifest + 运行状态；
 * - `plugins:set-enabled`：启停插件（启停结果由 `plugins:changed` 广播）；
 * - `plugins:call`：渲染层 → 主进程 → 插件后端（JSON-RPC）；
 * - `plugins:config-get/set`：插件自己的 `plugins.<id>.*` 配置命名空间；
 * - `plugins:install-zip` + `plugins:install-cancel`：带取消的严格 zip 安装（P0-C）。
 *
 * 设计见 `docs/插件体系可行性报告.md` §四/§六/§七。
 */
import { ipcMain } from 'electron';
import type { PluginHost, PluginInfo } from '../plugins/host';
import type { InstallErrorCode } from '../plugins/archive';

/** IPC 层错误（`code` 供渲染层 i18n，`error` 保留细节） */
function fail(message: string, code: InstallErrorCode = 'invalid-argument'): { ok: false; error: string; code: InstallErrorCode } {
  return { ok: false, error: message, code };
}

export function registerPluginHandlers(host: PluginHost): void {
  /** requestId → 取消句柄（仅覆盖进行中的 zip 安装） */
  const installs = new Map<string, AbortController>();

  ipcMain.handle('plugins:list', (): PluginInfo[] => host.list());

  ipcMain.handle('plugins:set-enabled', (_event, id: unknown, enabled: unknown) => {
    if (typeof id !== 'string' || typeof enabled !== 'boolean') return fail('参数非法');
    const info = host.setEnabled(id, enabled);
    return info ?? fail('插件不存在');
  });

  ipcMain.handle('plugins:call', async (_event, id: unknown, method: unknown, params: unknown) => {
    if (typeof id !== 'string' || typeof method !== 'string' || !method) return fail('参数非法');
    try {
      const result = await host.call(id, method, params);
      return { ok: true, result };
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      // 插件后端的 JSON-RPC 错误码原样透传：权限拒绝（-32001）与插件内部
      // 错误（-32603）在渲染层必须可区分，不能一律折叠成安装错误分类。
      const rpcCode = (error as { code?: unknown }).code;
      if (typeof rpcCode !== 'number') return fail(message);
      const data = (error as { data?: unknown }).data;
      return data === undefined
        ? { ok: false as const, error: message, rpcCode }
        : { ok: false as const, error: message, rpcCode, data };
    }
  });

  ipcMain.handle('plugins:install', async (_event, dir: unknown) => {
    if (typeof dir !== 'string' || !dir) return fail('参数非法');
    const result = await host.installFromDirectory(dir);
    return 'code' in result ? fail(result.error, result.code) : result;
  });

  ipcMain.handle('plugins:install-zip', async (event, zipPath: unknown, requestId: unknown) => {
    if (typeof zipPath !== 'string' || !zipPath) return fail('参数非法');
    const rawId = typeof requestId === 'string' ? requestId : '';
    if (rawId.length > 200) return fail('requestId 过长');
    // 取消句柄绑定到发起窗口：不同窗口用同一个 id 也不会互相取消/覆盖
    const key = rawId ? `${event.sender.id}\u0000${rawId}` : '';
    if (key && installs.has(key)) return fail('该安装请求已在进行中', 'busy');
    const controller = new AbortController();
    /** 窗口关闭时终止安装，避免后台继续读写 staging */
    const onDestroyed = (): void => controller.abort();
    if (key) {
      installs.set(key, controller);
      event.sender.once('destroyed', onDestroyed);
    }
    try {
      const result = await host.installFromArchive(zipPath, { signal: controller.signal });
      return 'code' in result ? fail(result.error, result.code) : result;
    } finally {
      if (key) {
        event.sender.off('destroyed', onDestroyed);
        if (installs.get(key) === controller) installs.delete(key);
      }
    }
  });

  ipcMain.handle('plugins:install-cancel', (event, requestId: unknown) => {
    if (typeof requestId !== 'string' || !requestId) return fail('参数非法');
    const controller = installs.get(`${event.sender.id}\u0000${requestId}`);
    if (!controller) return fail('没有正在进行的安装', 'not-found');
    controller.abort();
    return { ok: true };
  });

  ipcMain.handle('plugins:uninstall', (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) return fail('参数非法');
    return host.uninstall(id);
  });

  ipcMain.handle('plugins:direct-channel', (_event, id: unknown) => {
    if (typeof id !== 'string') return fail('参数非法');
    const info = host.getDirectChannel(id);
    return info ? { ok: true, ...info } : fail('插件未提供直连通道');
  });

  ipcMain.handle('plugins:config-get', (_event, id: unknown, key: unknown) => {
    if (typeof id !== 'string' || typeof key !== 'string') return fail('参数非法');
    return { ok: true, value: host.getConfig(id, key) };
  });

  ipcMain.handle('plugins:config-set', (_event, id: unknown, key: unknown, value: unknown) => {
    if (typeof id !== 'string' || typeof key !== 'string') return fail('参数非法');
    const error = host.setConfig(id, key, value);
    return error ? fail(error) : { ok: true };
  });
}
