/**
 * 插件虚拟路径：`plugin://<pluginId>/<viewId>`。
 *
 * 与其它虚拟路径一样，整串是标签页身份；解析失败视为普通路径报错。
 */
export const PLUGIN_PATH_PREFIX = 'plugin://';

/** 构造插件视图路径 */
export function buildPluginPath(pluginId: string, viewId: string): string {
  return `${PLUGIN_PATH_PREFIX}${encodeURIComponent(pluginId)}/${encodeURIComponent(viewId)}`;
}

/** 是否为插件虚拟路径 */
export function isPluginPath(path: string | null | undefined): boolean {
  return typeof path === 'string' && path.startsWith(PLUGIN_PATH_PREFIX);
}

/** 解析插件路径；非法形态返回 null */
export function parsePluginPath(path: string): { pluginId: string; viewId: string } | null {
  if (!isPluginPath(path)) return null;
  const rest = path.slice(PLUGIN_PATH_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return null;
  try {
    const pluginId = decodeURIComponent(rest.slice(0, slash));
    const viewId = decodeURIComponent(rest.slice(slash + 1));
    if (!pluginId || !viewId) return null;
    return { pluginId, viewId };
  } catch {
    return null;
  }
}
