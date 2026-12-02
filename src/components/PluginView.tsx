/**
 * 插件视图宿主（v5.x 插件 v1）。
 *
 * 插件 UI 是同 realm 的 ESM 模块，在**Shadow DOM** 里挂载：
 * - 宿主注入主题变量（自定义属性会跨 shadow 继承，但跨 document 不继承，
 *   因此 v1 就把当前解析结果写进 shadow host，未来换 WebContentsView
 *   零改动）；
 * - adopt `uiBaseStyles` + `typescaleStyleSheet`（文档级规则不进 shadow）；
 * - 模块 ABI：`export function mount(container, api)` 或默认导出 React 组件
 *   （`props.api`）。插件不自行打包 React / @material/web（双实例白屏）。
 *
 * 设计见 `docs/插件体系可行性报告.md` §五。
 */
import React, { useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  uiBaseStyles,
  typescaleStyleSheet,
} from '@akiharahoshina/hoshineko-explorer-ui';
import * as UI from '@akiharahoshina/hoshineko-explorer-ui';
import { t, useLocale } from '../i18n';
import { showToast } from '../utils/toast';
import { registerKeyboardZone } from '../utils/focusZones';
import { parsePluginPath } from '../utils/pluginPath';
import type { PluginInfo } from '../types/plugin';

/** 注入给插件 UI 的 API（v1 ABI） */
export interface PluginUiApi {
  pluginId: string;
  viewId: string;
  React: typeof React;
  createRoot: typeof createRoot;
  ui: typeof UI;
  t: typeof t;
  useLocale: typeof useLocale;
  /** 当前标签页是否可见（隐藏标签页常驻 DOM，插件轮询/定时器应门控） */
  useHostActive: () => boolean;
  config: {
    get: (key: string) => Promise<unknown>;
    set: (key: string, value: unknown) => Promise<void>;
  };
  backend: {
    call: (method: string, params?: unknown) => Promise<unknown>;
    /** 订阅插件后端 `plugin/ui.message`（v1.5 事件通道） */
    onMessage: (callback: (payload: unknown) => void) => () => void;
    /**
     * 打开 UI↔后端直连通道（v1.5）：UDS 直连插件进程，绕过主进程 RPC。
     * 插件未实现 `HOSHINEKO_PLUGIN_UI_SOCKET` 时 reject。
     */
    openDirect: () => Promise<{
      call: (method: string, params?: unknown) => Promise<unknown>;
      notify: (method: string, params?: unknown) => void;
      onMessage: (callback: (method: string, params: unknown) => void) => () => void;
      close: () => void;
    }>;
  };
  notify: (message: string) => void;
}

/** 插件 UI 模块约定 */
interface PluginUiModule {
  mount?: (container: HTMLElement, api: PluginUiApi) => void | (() => void) | Promise<void | (() => void)>;
  default?: React.ComponentType<{ api: PluginUiApi }>;
}

/**
 * 插件「宿主标签页是否可见」订阅器：工厂返回的 `useHostActive` 本身是
 * 模块级自定义 Hook（不能把 useState/useEffect 塞进 useCallback）。
 */
function createHostActiveStore(): { set: (active: boolean) => void; useHostActive: () => boolean } {
  let active = true;
  const listeners = new Set<() => void>();
  function useHostActive(): boolean {
    const [, force] = React.useState(0);
    React.useEffect(() => {
      const fn = () => force((v) => v + 1);
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    }, []);
    return active;
  }
  return {
    set(next) {
      if (active === next) return;
      active = next;
      for (const fn of listeners) fn();
    },
    useHostActive,
  };
}

/** 把当前文档上的主题变量复制到 shadow host（跨边界继承的兜底） */
function applyThemeTokens(host: HTMLElement): void {
  const computed = getComputedStyle(document.documentElement);
  for (let i = 0; i < computed.length; i += 1) {
    const name = computed[i];
    if (!name.startsWith('--md-sys-color-') && !name.startsWith('--hoshineko-')) continue;
    host.style.setProperty(name, computed.getPropertyValue(name));
  }
  // 暗色/亮色原生控件跟随
  host.style.colorScheme = getComputedStyle(document.documentElement).colorScheme;
}

export interface PluginViewProps {
  /** `plugin://<id>/<view>` */
  path: string;
  isActive: boolean;
  /** 当前插件列表（由 App 传入；缺失时组件自行拉取） */
  plugins?: PluginInfo[];
}

/**
 * 插件视图容器：负责加载 ESM、建 shadow、注入 API 与清理。
 */
export const PluginView: React.FC<PluginViewProps> = ({ path, isActive, plugins }) => {
  const parsed = parsePluginPath(path);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  /** 插件 UI 的「宿主标签页是否可见」订阅（隐藏标签页常驻 DOM） */
  const [hostActive] = useState(createHostActiveStore);
  useEffect(() => { hostActive.set(isActive); }, [hostActive, isActive]);

  // 插件页键盘站：Tab 循环落在插件容器；插件内部自己管理焦点
  useEffect(() => {
    if (!isActive) return;
    return registerKeyboardZone({
      id: 'plugin',
      focus: () => hostRef.current?.focus(),
    });
  }, [isActive]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !parsed) return;
    let cancelled = false;
    cleanupRef.current?.();
    cleanupRef.current = null;
    host.innerHTML = '';
    queueMicrotask(() => { if (!cancelled) setError(null); });

    const info = plugins?.find((p) => p.manifest.id === parsed.pluginId);
    if (!info) {
      queueMicrotask(() => setError('插件未安装或已停用'));
      return () => { cancelled = true; };
    }
    if (!info.enabled) {
      queueMicrotask(() => setError('插件已停用'));
      return () => { cancelled = true; };
    }
    const view = info.manifest.contributes.views.find((v) => v.id === parsed.viewId);
    if (!view) {
      queueMicrotask(() => setError('插件视图不存在'));
      return () => { cancelled = true; };
    }

    // shadow root + 基础样式
    const shadow = host.attachShadow({ mode: 'open' });
    applyThemeTokens(host);
    // 主题变量在 <style id="app-theme"> / 根元素上变化时重算一次
    const themeObserver = new MutationObserver(() => applyThemeTokens(host));
    themeObserver.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'media'] });
    const sheets: CSSStyleSheet[] = [];
    if (uiBaseStyles) sheets.push(uiBaseStyles);
    if (typescaleStyleSheet) sheets.push(typescaleStyleSheet);
    shadow.adoptedStyleSheets = sheets;
    const mountPoint = document.createElement('div');
    mountPoint.style.cssText = 'display:block;min-height:100%;padding:16px;box-sizing:border-box;';
    shadow.appendChild(mountPoint);

    const api: PluginUiApi = {
      pluginId: parsed.pluginId,
      viewId: parsed.viewId,
      React,
      createRoot,
      ui: UI,
      t,
      useLocale,
      useHostActive: hostActive.useHostActive,
      config: {
        get: async (key) => {
          const res = await window.electron?.pluginsConfigGet?.(parsed.pluginId, key);
          return res && res.ok ? res.value : undefined;
        },
        set: async (key, value) => {
          await window.electron?.pluginsConfigSet?.(parsed.pluginId, key, value);
        },
      },
      backend: {
        call: async (method, params) => {
          const res = await window.electron?.pluginsCall?.(parsed.pluginId, method, params);
          if (!res || !res.ok) throw new Error(res && 'error' in res ? res.error : '插件后端不可用');
          return res.result;
        },
        onMessage: (callback) => window.electron?.onPluginUiMessage?.(parsed.pluginId, callback) ?? (() => {}),
        openDirect: async () => {
          if (!window.electron?.pluginsOpenDirect) throw new Error('直连通道不可用');
          return window.electron.pluginsOpenDirect(parsed.pluginId);
        },
      },
      notify: (message) => showToast(message, 'info'),
    };

    const url = `hoshineko-plugin://${encodeURIComponent(parsed.pluginId)}/${view.entry.split('/').map(encodeURIComponent).join('/')}`;
    let root: Root | null = null;
    void (async () => {
      try {
        const mod = (await import(/* @vite-ignore */ url)) as PluginUiModule;
        if (cancelled) return;
        if (typeof mod.mount === 'function') {
          const cleanup = await mod.mount(mountPoint, api);
          if (!cancelled && typeof cleanup === 'function') cleanupRef.current = cleanup;
        } else if (typeof mod.default === 'function') {
          root = createRoot(mountPoint);
          root.render(React.createElement(mod.default, { api }));
          cleanupRef.current = () => root?.unmount();
        } else {
          throw new Error('插件 UI 未导出 mount() 或默认组件');
        }
      } catch (e) {
        if (!cancelled) setError((e as Error)?.message ?? String(e));
      }
    })();

    return () => {
      cancelled = true;
      cleanupRef.current?.();
      cleanupRef.current = null;
      themeObserver.disconnect();
      root?.unmount();
      host.innerHTML = '';
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- parsed 每次渲染新对象；按 id/view 变化重建
  }, [parsed?.pluginId, parsed?.viewId, plugins, tick]);

  return (
    <div
      className="plugin-view-wrapper"
      style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'auto', minHeight: 0 }}
    >
      {error ? (
        <div className="plugin-view-error" style={{ padding: 24 }}>
          <div style={{ marginBottom: 8 }}>插件加载失败：{error}</div>
          <button type="button" onClick={() => setTick((v) => v + 1)}>重试</button>
        </div>
      ) : null}
      <div
        ref={hostRef}
        className="plugin-view-host"
        data-kb-zone="plugin"
        tabIndex={0}
        style={{ display: error ? 'none' : 'block', flex: 1, minHeight: 0 }}
      />
    </div>
  );
};
