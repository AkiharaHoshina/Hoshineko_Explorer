/**
 * 插件管理页（settings://plugins_legacy，v5.x 插件 v1；旧地址 settings://plugins 已移除）。
 *
 * 列出插件、启停、打开视图、运行命令、编辑 `contributes.settings`
 * （写 `plugins.<id>.*`，主进程是唯一写者）。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@akiharahoshina/hoshineko-explorer-ui/button';
import { Icon } from '@akiharahoshina/hoshineko-explorer-ui/icon';
import { OutlinedTextField, Switch } from '@akiharahoshina/hoshineko-explorer-ui/md';
import { usePlugins, type PluginInstallOutcome } from '../../hooks/usePlugins';
import { useLocale } from '../../i18n';
import { t } from '../../i18n';
import { buildPluginPath } from '../../utils/pluginPath';
import { showToast } from '../../utils/toast';
import { SettingsRow, SettingsSection } from './SettingsShared';
import type { PluginInfo, PluginInstallErrorCode } from '../../types/plugin';

interface PluginsSettingsProps {
  onNavigate: (path: string) => void;
}

/** 有专门文案的安装错误（其余走通用「安装失败」+ 细节） */
const INSTALL_ERROR_KEYS: Partial<Record<PluginInstallErrorCode, string>> = {
  timeout: 'settings.plugins_install_timeout',
  incompatible: 'settings.plugins_install_incompatible',
  exists: 'settings.plugins_install_exists',
  refresh: 'settings.plugins_install_refresh_failed',
};

/**
 * 安装失败 → toast 文案与类型。
 *
 * 取消不算错误（info）；超时/不兼容/已安装有专门文案；其余统一「安装失败：细节」。
 *
 * @param res - `install` / `installZip` 的结果。
 * @returns toast 参数。
 */
function installFailureToast(res: PluginInstallOutcome): {
  message: string;
  type: 'info' | 'error' | 'warning';
} {
  if (res.code === 'aborted') {
    return { message: t('settings.plugins_install_cancelled'), type: 'info' };
  }
  const key = res.code ? INSTALL_ERROR_KEYS[res.code] : undefined;
  if (!key) {
    return { message: `${t('settings.plugins_install_failed')}: ${res.error ?? ''}`, type: 'error' };
  }
  const detail = res.code === 'refresh' || !res.error ? '' : `：${res.error}`;
  return { message: `${t(key)}${detail}`, type: res.code === 'refresh' ? 'warning' : 'error' };
}

const STATUS_KEY: Record<string, string> = {
  running: 'settings.plugins_status_running',
  starting: 'settings.plugins_status_starting',
  stopped: 'settings.plugins_status_stopped',
  crashed: 'settings.plugins_status_crashed',
  'ui-only': 'settings.plugins_status_ui_only',
  incompatible: 'settings.plugins_status_incompatible',
};

export const PluginsSettings: React.FC<PluginsSettingsProps> = ({ onNavigate }) => {
  const { plugins, installingZip, setEnabled, install, installZip, cancelInstallZip, uninstall, call, getConfig, setConfig } = usePlugins();
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  useLocale(); // 语言切换时重渲染标签

  // 拉取所有插件的设置值（缺省由主进程回落 manifest 默认值）
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next: Record<string, unknown> = {};
      for (const plugin of plugins) {
        for (const setting of plugin.manifest.contributes.settings) {
          const key = `${plugin.manifest.id}\u0000${setting.id}`;
          const res = await getConfig(plugin.manifest.id, setting.id);
          next[key] = res.ok ? res.value : setting.default;
        }
      }
      if (!cancelled) setValues(next);
    })();
    return () => { cancelled = true; };
  }, [plugins, getConfig]);

  const valueOf = useCallback((plugin: PluginInfo, settingId: string): unknown => {
    const key = `${plugin.manifest.id}\u0000${settingId}`;
    if (key in values) return values[key];
    return plugin.manifest.contributes.settings.find((s) => s.id === settingId)?.default;
  }, [values]);

  const persist = useCallback(async (plugin: PluginInfo, settingId: string, value: unknown) => {
    const key = `${plugin.manifest.id}\u0000${settingId}`;
    setValues((prev) => ({ ...prev, [key]: value }));
    setSaving((prev) => ({ ...prev, [key]: true }));
    const res = await setConfig(plugin.manifest.id, settingId, value);
    setSaving((prev) => ({ ...prev, [key]: false }));
    if (!res.ok) {
      showToast(`${t('settings.plugins_save_failed')}: ${res.error}`, 'error');
    }
  }, [setConfig]);

  const runCommand = useCallback(async (plugin: PluginInfo, commandId: string) => {
    const res = await call(plugin.manifest.id, 'plugin/command.execute', { command: commandId });
    if (!res.ok) showToast(`插件命令失败：${res.error}`, 'error');
  }, [call]);

  return (
    <SettingsSection title={t('settings.cat_plugins')} rowId="plugins-section">
      <SettingsRow icon="add" label={t('settings.plugins_install')} rowId="plugins-install">
        <Button
          variant="tonal"
          onClick={() => {
            void (async () => {
              const picked = await window.electron.openPicker({ mode: 'folder' });
              const dir = picked?.[0];
              if (!dir) return;
              const res = await install(dir);
              if (!res.ok) {
                const toast = installFailureToast(res);
                showToast(toast.message, toast.type);
              }
            })();
          }}
        >
          {t('settings.plugins_install')}
        </Button>
        {installingZip ? (
          <Button
            variant="text"
            onClick={() => { void cancelInstallZip(installingZip); }}
          >
            {t('settings.plugins_install_cancel')}
          </Button>
        ) : (
          <Button
            variant="text"
            onClick={() => {
              void (async () => {
                const picked = await window.electron.openPicker({ mode: 'file' });
                const zipPath = picked?.[0];
                if (!zipPath) return;
                // 每次安装一个 requestId：安装期间按钮变成「取消安装」（状态在 hook 里跨挂载保留）
                const requestId = crypto.randomUUID();
                const res = await installZip(zipPath, requestId);
                if (!res.ok) {
                  const toast = installFailureToast(res);
                  showToast(toast.message, toast.type);
                }
              })();
            }}
          >
            {t('settings.plugins_install_zip')}
          </Button>
        )}
      </SettingsRow>
      {plugins.length === 0 ? (
        <SettingsRow icon="extension" label={t('settings.plugins_empty')} sub={t('settings.plugins_empty_sub')} />
      ) : null}
      {plugins.map((plugin) => {
        const m = plugin.manifest;
        const statusLabel = t(STATUS_KEY[plugin.status] ?? 'settings.plugins_status_stopped');
        return (
          <div key={m.id} className="settings-plugin" data-plugin-id={m.id}>
            <SettingsRow
              icon="extension"
              label={m.name}
              sub={`${m.id} · v${m.version} · ${statusLabel}${plugin.error ? ` · ${plugin.error}` : ''}`}
              rowId={`plugin-${m.id}`}
              onClick={() => { void setEnabled(m.id, !plugin.enabled); }}
            >
              <Switch selected={plugin.enabled} onClick={() => { void setEnabled(m.id, !plugin.enabled); }} />
            </SettingsRow>

            {plugin.enabled && m.contributes.views.length > 0 && (
              <SettingsRow icon="visibility" label={t('settings.plugins_views')} sub={m.contributes.views.map((v) => v.title).join(' · ')}>
                <span style={{ display: 'flex', gap: 4 }}>
                  {m.contributes.views.map((v) => (
                    <Button
                      key={v.id}
                      variant="text"
                      onClick={() => onNavigate(buildPluginPath(m.id, v.id))}
                    >
                      {v.title}
                    </Button>
                  ))}
                </span>
              </SettingsRow>
            )}

            {plugin.enabled && m.contributes.commands.length > 0 && (
              <SettingsRow icon="bolt" label={t('settings.plugins_commands')} sub={m.contributes.commands.map((c) => c.title).join(' · ')}>
                <span style={{ display: 'flex', gap: 4 }}>
                  {m.contributes.commands.map((c) => (
                    <Button
                      key={c.id}
                      variant="text"
                      onClick={() => { void runCommand(plugin, c.id); }}
                    >
                      {t('settings.plugins_run')} {c.title}
                    </Button>
                  ))}
                </span>
              </SettingsRow>
            )}

            {plugin.enabled && m.contributes.settings.map((setting) => {
              const value = valueOf(plugin, setting.id);
              const busy = saving[`${m.id}\u0000${setting.id}`] ?? false;
              return (
                <SettingsRow
                  key={setting.id}
                  icon="tune"
                  label={setting.title}
                  sub={setting.description}
                  rowId={`plugin-${m.id}-${setting.id}`}
                >
                  {setting.type === 'boolean' ? (
                    <Switch selected={value === true} onClick={() => { void persist(plugin, setting.id, !(value === true)); }} />
                  ) : (
                    <OutlinedTextField
                      value={String(value ?? '')}
                      disabled={busy}
                      onInput={(e) => {
                        const raw = (e.target as HTMLInputElement).value;
                        if (setting.type === 'number') {
                          const n = Number(raw);
                          if (raw === '' || !Number.isFinite(n)) return;
                          setValues((prev) => ({ ...prev, [`${m.id}\u0000${setting.id}`]: n }));
                        } else {
                          setValues((prev) => ({ ...prev, [`${m.id}\u0000${setting.id}`]: raw }));
                        }
                      }}
                      onChange={() => {
                        const current = valueOf(plugin, setting.id);
                        void persist(plugin, setting.id, current);
                      }}
                      style={{ width: 180 }}
                    />
                  )}
                </SettingsRow>
              );
            })}

            <SettingsRow icon="delete" label={t('settings.plugins_uninstall')} sub={m.id}>
              <Button
                variant="text"
                onClick={() => {
                  void (async () => {
                    const res = await uninstall(m.id);
                    if (!res.ok) showToast(`${t('settings.plugins_uninstall_failed')}: ${res.error ?? ''}`, 'error');
                  })();
                }}
              >
                <Icon name="delete" />
              </Button>
            </SettingsRow>
          </div>
        );
      })}
      <SettingsRow
        icon="folder_open"
        label={t('settings.plugins_dir')}
        sub={t('settings.plugins_dir_sub')}
        rowId="plugins-dir"
      >
        <Button
          variant="text"
          onClick={() => {
            void window.electron?.pluginsList?.();
          }}
        >
          <Icon name="refresh" />
        </Button>
      </SettingsRow>
    </SettingsSection>
  );
};
