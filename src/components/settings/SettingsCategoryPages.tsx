import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@akiharahoshina/hoshineko-explorer-ui/button';
import { Icon } from '@akiharahoshina/hoshineko-explorer-ui/icon';
import { Slider, OutlinedSelect, SelectOption, OutlinedTextField } from '@akiharahoshina/hoshineko-explorer-ui/md';
import { ConfirmDialog } from '../ConfirmDialog';
import { NewTabPathDialog } from '../NewTabPathDialog';
import { OpenRuleManagerDialog } from '../OpenRuleManagerDialog';
import { ColorPickerDialog } from '../ColorPickerDialog';
import { SettingsPreview } from '../SettingsPreview';
import { t, getLanguageOptions, type Locale } from '../../i18n';
import { ICON_SIZE_MIN, ICON_SIZE_MAX, ICON_SIZE_STEP } from '../../utils/iconZoom';
import { formatNewTabPath } from '../../utils/newTabPath';
import { THEME_PRESETS, type ThemeConfig } from '../../types/theme';
import { parseThemeCssToVars } from '../../services/themeEngine';
import { PRIDE_FLAGS } from '../../types/pride';
import { showToast } from '../../utils/toast';
import { useSettings, BACK_HISTORY_LIMIT_MAX, BACK_HISTORY_LIMIT_MIN, type BackButtonKind } from '../../contexts/SettingsContext';
import { SettingsSection, SettingsRow, SettingsSelectRow, SettingsSwitchRow, SettingsCheckboxGroupRow, ThreeStateSwitchRow } from './SettingsShared';
/** 贡献者头像（仓库根 assets/ 资源经 Vite 导入；关于页圆形按钮内铺满显示） */
import hoshinaAvatar from '../../../assets/hoshina.jpg';
import sbchildAvatar from '../../../assets/sbchild.jpg';
import bhimio1Avatar from '../../../assets/bhimio1.jpg';
import saoriAvatar from '../../../assets/saori.jpg';
import bannerDark from '../../../assets/banner_dark.png';
import bannerLight from '../../../assets/banner_light.png';

// ══════════════════════════════════════════════════════════════════════
// review 26 设置页面化：各分类页（settings://<cat>）。全部设置立即生效。
// 二级对话框（新建标签目录/搜索上限/超时/打开方式管理/调色盘/恢复默认）
// 由页面组件本地持有开关状态——不再经过 App 或外层对话框。
// ══════════════════════════════════════════════════════════════════════

// ── 仪表盘（settings://dashboard） ──

export const DashboardSettings: React.FC = () => {
  const s = useSettings();
  return (
    <SettingsSection title={t('settings.cat_dashboard')}>
      <SettingsSwitchRow
        icon="dashboard"
        label={t('settings.show_dashboard')}
        rowId="dashboard-show-dashboard"
        value={s.showDashboard}
        onChange={s.setShowDashboard}
      />
      <SettingsSwitchRow
        icon="home"
        label={t('settings.show_home_storage')}
        rowId="dashboard-show-home-storage"
        value={s.showHomeStorageUsage}
        onChange={s.setShowHomeStorageUsage}
      />
    </SettingsSection>
  );
};

// ── 导航（settings://navigation，v3.0.1007） ──
// 原「仪表盘」分类改名为导航；内建终端、对象面板两个分类的设置项移入
// 本页作为分区（旧路径 settings://objects、settings://built-in-terminal
// 经 settingsPath 的 LEGACY_CAT_ALIASES 重定向到这里）。

export const NavigationSettings: React.FC = () => (
  <>
    <DashboardSettings />
    {/* 导航栏：滚轮灵敏度 + 内建终端入口开关（v3.0.1007 起合并） */}
    <SettingsSection title={t('settings.nav_section')}>
      <WheelSensitivityRow />
      <BuiltInTerminalSettings />
    </SettingsSection>
    <SettingsSection title={t('settings.cat_objects')}>
      <ObjectsSettings />
    </SettingsSection>
  </>
);

/** 导航栏滚轮翻页灵敏度（松手生效；拖动中命令式更新数值标签——
 *  与图标大小/界面缩放行同款，避免受控重渲染造成滑块抖动） */
const WheelSensitivityRow: React.FC = () => {
  const s = useSettings();
  const valueRef = useRef<HTMLSpanElement | null>(null);
  const fmt = (v: number) => `${(v / 100).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}×`;
  return (
    <div className="settings-icon-size settings-nav-sensitivity" data-settings-row="navigation-wheel-sensitivity">
      <div className="settings-icon-size__header">
        <span>{t('settings.nav_wheel_sensitivity')}</span>
        <span ref={valueRef} className="settings-icon-size__value">
          {fmt(s.sidebarWheelSensitivity)}
        </span>
      </div>
      <div className="settings-row__sub settings-row__sub--wrap">
        {t('settings.nav_wheel_sensitivity_desc')}
      </div>
      <Slider
        min={50}
        max={500}
        step={10}
        value={s.sidebarWheelSensitivity}
        onInput={(e) => {
          if (valueRef.current) {
            valueRef.current.textContent = fmt(Number((e.target as HTMLInputElement).value));
          }
        }}
        onChange={(e) => {
          s.setSidebarWheelSensitivity(Number((e.target as HTMLInputElement).value));
        }}
        style={{ width: '100%' }}
      />
    </div>
  );
};

// ── 文件（settings://files） ──

/**
 * 「浏览记录保存上限」输入行（v3.0.1040）：只接受 5–30 的整数。
 * 输入即过滤（非数字不写入草稿的提交路径），合法值立即生效；
 * 非法/越界值在失焦或回车（change）时回退到上一个有效值。
 */
const BackHistoryLimitRow: React.FC = () => {
  const s = useSettings();
  const [draft, setDraft] = useState(String(s.backHistoryLimit));
  // 外部值变化（恢复默认/跨窗口同步）时同步草稿
  useEffect(() => {
    setDraft(String(s.backHistoryLimit)); // eslint-disable-line react-hooks/set-state-in-effect -- 外部设置同步
  }, [s.backHistoryLimit]);

  /** 提交合法值；返回是否合法 */
  const commit = (raw: string): boolean => {
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || n < BACK_HISTORY_LIMIT_MIN || n > BACK_HISTORY_LIMIT_MAX) return false;
    if (n !== s.backHistoryLimit) s.setBackHistoryLimit(n);
    return true;
  };

  return (
    <SettingsRow
      icon="history"
      label={t('settings.back_history_limit')}
      rowId="files-back-history-limit"
      sub={t('settings.back_history_limit_desc')}
    >
      <OutlinedTextField
        className="settings-input-num settings-input-num--match-select"
        value={draft}
        aria-label={t('settings.back_history_limit')}
        onInput={(e) => {
          const cleaned = (e.target as HTMLInputElement).value.replace(/[^\d]/g, '');
          setDraft(cleaned);
          commit(cleaned); // 合法立即生效；非法只保留草稿，等待失焦回退
        }}
        onBlur={() => {
          if (!commit(draft)) setDraft(String(s.backHistoryLimit));
        }}
        onChange={() => {
          if (!commit(draft)) setDraft(String(s.backHistoryLimit));
        }}
      />
    </SettingsRow>
  );
};

export const FilesSettings: React.FC = () => {
  const s = useSettings();
  const [newTabDialogOpen, setNewTabDialogOpen] = useState(false);
  const [openRuleManagerOpen, setOpenRuleManagerOpen] = useState(false);
  /**
   * review 29.3：预览挂顶时底部分割线——监听滚动容器，预览顶边贴到
   * 容器上沿（吸顶生效）时点亮 `.settings-preview-fixed--stuck`
   * （分割线着色；回顶/未吸顶时透明）。同值 setState React 自动跳过。
   */
  const previewFixedRef = useRef<HTMLDivElement | null>(null);
  const [previewStuck, setPreviewStuck] = useState(false);
  useEffect(() => {
    const el = previewFixedRef.current;
    const sc = el?.closest('.settings-page-scroll');
    if (!el || !sc) return;
    const onScroll = () => {
      const stuck = el.getBoundingClientRect().top <= sc.getBoundingClientRect().top + 1;
      setPreviewStuck(stuck);
    };
    onScroll();
    sc.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      sc.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  /** 字节数 → 人类可读大小（缩略图缓存副标题用） */
  const formatBytes = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = bytes;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  };

  return (
    <>
      <SettingsSection title={t('settings.appearance')}>
        {/* 外观预览（sticky）：真实文件区样例随**应用值**即时变化——立即
            生效语义下应用值 = 当前值，预览随开关实时刷新（旧对话框的草稿
            语义已废弃，SettingsPreview 直接吃应用值） */}
        <div
          ref={previewFixedRef}
          className={`settings-preview-fixed${previewStuck ? ' settings-preview-fixed--stuck' : ''}`}
        >
          <button
            type="button"
            className="settings-preview-toggle"
            onClick={() => s.setPreviewCollapsed(!s.previewCollapsed)}
          >
            <span>
              {t(s.previewCollapsed ? 'settings.preview_expand' : 'settings.preview_collapse')}
            </span>
            <Icon name={s.previewCollapsed ? 'expand_more' : 'expand_less'} style={{ fontSize: '20px' }} />
          </button>
          {!s.previewCollapsed && (
            <SettingsPreview
              showHiddenFiles={s.showHiddenFiles}
              viewMode={s.viewMode}
              iconSize={s.iconSize}
              filledIcons={s.filledIcons}
              marqueeEnabled={s.marqueeEnabled}
              groupingEnabled={s.groupingEnabled}
            />
          )}
        </div>

        <SettingsSwitchRow
          icon="visibility"
          label={t('settings.show_hidden')}
          rowId="files-show-hidden"
          value={s.showHiddenFiles}
          onChange={s.setShowHiddenFiles}
        />

        <div className="settings-view-mode" data-settings-row="files-view-mode">
          <div className="settings-view-mode__label">
            {t('settings.view_mode')}
          </div>
          <div className="settings-view-mode__buttons">
            <Button
              variant={s.viewMode === 'grid' ? 'filled' : 'outlined'}
              onClick={() => s.setViewMode('grid')}
            >
              <Icon name="grid_view" /> {t('settings.grid')}
            </Button>
            <Button
              variant={s.viewMode === 'list' ? 'filled' : 'outlined'}
              onClick={() => s.setViewMode('list')}
            >
              <Icon name="view_list" /> {t('settings.list')}
            </Button>
          </div>
        </div>

        {/* review 29 #3：图标大小松手生效（onInput 只更新数值标签、
            onChange 提交时才写 settings.iconSize——与界面缩放同款） */}
        <IconSizeRow />

        <SettingsSwitchRow
          icon="favorite"
          label={t('settings.filled_icons')}
          rowId="files-filled-icons"
          value={s.filledIcons}
          onChange={s.setFilledIcons}
        />

        <SettingsSwitchRow
          icon="play_arrow"
          label={t('settings.marquee_text')}
          rowId="files-marquee-text"
          value={s.marqueeEnabled}
          onChange={s.setMarqueeEnabled}
        />

        <SettingsSwitchRow
          icon="compress"
          label={t('settings.sort_auto_collapse')}
          rowId="files-sort-auto-collapse"
          value={s.sortControlsAutoCollapse}
          onChange={s.setSortControlsAutoCollapse}
        />

        {/* v3.0.1040：返回按钮显示项（多选，默认仅「返回上级」） */}
        <SettingsCheckboxGroupRow
          icon="arrow_upward"
          label={t('settings.back_buttons')}
          sub={t('settings.back_buttons_desc')}
          rowId="files-back-buttons"
          value={s.backButtons}
          onChange={(v) => s.setBackButtons(v as BackButtonKind[])}
          options={[
            { value: 'up', label: t('settings.back_button_up') },
            { value: 'undo', label: t('settings.back_button_undo') },
          ]}
        />
      </SettingsSection>

      <SettingsSection title={t('settings.behavior')}>
        <SettingsSelectRow
          icon="drag_pan"
          label={t('settings.drag_action')}
          sub={t('settings.drag_action_desc')}
          rowId="files-drag-action"
          value={s.dragFileAction}
          onChange={(v) => s.setDragFileAction(v as 'ask' | 'copy' | 'move')}
          options={[
            { value: 'ask', label: t('settings.drag_action_ask') },
            { value: 'copy', label: t('settings.drag_action_copy') },
            { value: 'move', label: t('settings.drag_action_move') },
          ]}
        />

        {/* v3.0.1040：每标签页浏览记录上限（仅内存，关标签页即清） */}
        <BackHistoryLimitRow />

        <SettingsRow
          icon="tab"
          label={t('settings.new_tab_path')}
          rowId="files-new-tab-path"
          sub={formatNewTabPath(s.newTabPath)}
        >
          <Button variant="outlined" onClick={() => setNewTabDialogOpen(true)}>
            {t('settings.new_tab_path_edit')}
          </Button>
        </SettingsRow>

        <SettingsRow
          icon="open_with"
          label={t('settings.open_rule_manager')}
          rowId="files-open-rule-manager"
          sub={t('settings.open_rule_manager_desc')}
        >
          <Button variant="outlined" onClick={() => setOpenRuleManagerOpen(true)}>
            {t('settings.open_rule_manager_enter')}
          </Button>
        </SettingsRow>

        <SettingsRow
          icon="image"
          label={t('settings.thumb_cache')}
          rowId="files-thumb-cache"
          sub={
            s.thumbCacheInfo && s.thumbCacheInfo.totalBytes > 0
              ? t('settings.thumb_cache_info', s.thumbCacheInfo.fileCount, formatBytes(s.thumbCacheInfo.totalBytes))
              : t('settings.thumb_cache_empty')
          }
        >
          <Button
            variant="outlined"
            disabled={s.thumbCacheBusy || !s.thumbCacheInfo || s.thumbCacheInfo.totalBytes === 0}
            onClick={s.clearThumbCache}
          >
            {t('settings.clear_thumb_cache')}
          </Button>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t('settings.section_file_preview')}>
        <SettingsSwitchRow
          icon="preview"
          label={t('settings.file_preview')}
          rowId="files-file-preview"
          value={s.filePreviewEnabled}
          onChange={s.setFilePreviewEnabled}
        />
        <SettingsSwitchRow
          icon="calculate"
          label={t('settings.calculate_dir_size')}
          rowId="files-calculate-dir-size"
          sub={t('settings.calculate_dir_size_desc')}
          value={s.calculateDirSize}
          onChange={s.setCalculateDirSize}
        />
      </SettingsSection>

      {newTabDialogOpen && (
        <NewTabPathDialog
          currentPath={s.newTabPath}
          onConfirm={(path) => {
            setNewTabDialogOpen(false);
            s.setNewTabPath(path);
          }}
          onCancel={() => setNewTabDialogOpen(false)}
        />
      )}
      {openRuleManagerOpen && (
        <OpenRuleManagerDialog
          open={openRuleManagerOpen}
          onClose={() => setOpenRuleManagerOpen(false)}
        />
      )}
    </>
  );
};

// ── 主题和显示（settings://display） ──

export const DisplaySettings: React.FC = () => {
  const s = useSettings();
  const effectiveTitleBar = s.titleBarMode === null
    ? (s.detectedWm ? s.detectedWm.kind !== 'tiling' : true)
    : s.titleBarMode;
  return (
    <>
      {/* 主题（v3.0.1015 起并入本页，原 settings://display/theme 二级页已移除） */}
      <SettingsSection title={t('settings.cat_theme')} rowId="display-theme">
        <ThemeSettings />
      </SettingsSection>

      <SettingsSection title={t('settings.title_bar')}>
        <ThreeStateSwitchRow
          icon="web_asset"
          label={t('settings.show_title_bar')}
          rowId="display-show-title-bar"
          value={s.titleBarMode}
          effective={effectiveTitleBar}
          followSub={s.detectedWm
            ? `${t('theme.follow_system')}（${s.detectedWm.name || t(`theme.source_${s.detectedWm.source}`)}）`
            : undefined}
          onChange={s.setTitleBarMode}
        />
        <SettingsSwitchRow
          icon="subdirectory_arrow_right"
          label={t('settings.show_full_path_title')}
          rowId="display-show-full-path-title"
          value={s.showFullPathTitle}
          onChange={s.setShowFullPathTitle}
        />
      </SettingsSection>

      {/* 界面缩放：整页缩放（50%–200%）——**松手生效**（md-slider 的
          change 事件在提交时派发）：拖动中只更新数值标签（dragScale），
          松手经 onChange 应用（setUiScale 持久化 + 本窗口 zoom factor） */}
      <div className="settings-section">
        <UiScaleRow />
      </div>
    </>
  );
};

/** 图标大小行（review 29 #3：松手生效；review 29.2：拖动中不 setState
 *  ——onInput 经 ref 命令式更新数值标签文本，零重渲染，避免受控
 *  value 重渲染把已提交旧值回写 md-slider 导致滑块抖动） */
const IconSizeRow: React.FC = () => {
  const s = useSettings();
  const valueRef = useRef<HTMLSpanElement | null>(null);
  return (
    <div className="settings-icon-size" data-settings-row="files-icon-size">
      <div className="settings-icon-size__header">
        <span>{t('settings.icon_size')}</span>
        <span ref={valueRef} className="settings-icon-size__value">{s.iconSize}px</span>
      </div>
      <Slider
        min={ICON_SIZE_MIN}
        max={ICON_SIZE_MAX}
        step={ICON_SIZE_STEP}
        value={s.iconSize}
        onInput={(e) => {
          if (valueRef.current) {
            valueRef.current.textContent = `${Number((e.target as HTMLInputElement).value)}px`;
          }
        }}
        onChange={(e) => {
          s.setIconSize(Number((e.target as HTMLInputElement).value));
        }}
        style={{ width: '100%' }}
      />
    </div>
  );
};

/** 界面缩放行（松手生效；review 29.2：拖动中经 ref 命令式更新标签，
 *  零重渲染——与图标大小行同款抖动修复） */
const UiScaleRow: React.FC = () => {
  const s = useSettings();
  const valueRef = useRef<HTMLSpanElement | null>(null);
  return (
    <div className="settings-icon-size" data-settings-row="display-ui-scale">
      <div className="settings-icon-size__header">
        <span>{t('settings.ui_scale')}</span>
        <span ref={valueRef} className="settings-icon-size__value">{s.uiScale}%</span>
      </div>
      <Slider
        min={50}
        max={200}
        step={5}
        value={s.uiScale}
        onInput={(e) => {
          if (valueRef.current) {
            valueRef.current.textContent = `${Number((e.target as HTMLInputElement).value)}%`;
          }
        }}
        onChange={(e) => {
          s.setUiScale(Number((e.target as HTMLInputElement).value));
        }}
        style={{ width: '100%' }}
      />
    </div>
  );
};

// ── 主题（并入 settings://display，v3.0.1015） ──

export const ThemeSettings: React.FC = () => {
  const s = useSettings();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [wallpaperBusy, setWallpaperBusy] = useState(false);
  const [dmsInfo, setDmsInfo] = useState<{ available: boolean; scheme?: string; contrast?: number }>({ available: false });
  const [detectedScheme, setDetectedScheme] = useState<{ mode: 'dark' | 'light'; source: 'dms' | 'gnome' | 'kde' | 'fallback' } | null>(null);

  useEffect(() => {
    if (window.electron?.readDmsTheme) {
      void window.electron.readDmsTheme().then((info) => {
        setDmsInfo({ available: info.available, scheme: info.scheme, contrast: info.contrast });
      });
    }
    if (window.electron?.detectColorScheme) {
      void window.electron.detectColorScheme().then(setDetectedScheme).catch(() => setDetectedScheme(null));
    }
  }, []);

  const effectiveDark = s.darkMode === null
    ? detectedScheme?.mode === 'dark'
    : s.darkMode;

  /** 选择预设：立即保存（App 侧持久化 + 全窗口应用——应用即预览） */
  const selectPreset = useCallback((seed: string, presetId: string) => {
    s.setThemeConfig({ kind: 'preset', seed, presetId, scheme: 'scheme-tonal-spot', contrast: 0 });
  }, [s.setThemeConfig]); // eslint-disable-line react-hooks/exhaustive-deps -- setThemeConfig 为稳定 setter // eslint-disable-line react-hooks/exhaustive-deps -- setThemeConfig 为稳定 setter // eslint-disable-line react-hooks/exhaustive-deps -- setThemeConfig 为 useLocalStorage 稳定 setter

  /** 壁纸取色：生成后立即保存（source 区分「自动探测」与「手动选图」） */
  const applyWallpaper = useCallback(async (path: string, source: 'auto' | 'pick') => {
    if (!window.electron?.genWallpaperTheme) return;
    const baseCfg: ThemeConfig = {
      kind: 'wallpaper',
      wallpaperPath: path,
      wallpaperSource: source,
      scheme: dmsInfo.scheme ?? 'scheme-tonal-spot',
      contrast: dmsInfo.contrast ?? 0,
    };
    setWallpaperBusy(true);
    try {
      const res = await window.electron.genWallpaperTheme(
        path,
        baseCfg.scheme ?? 'scheme-tonal-spot',
        baseCfg.contrast ?? 0,
      );
      if (res.success && (res.css || res.sourceColor)) {
        s.setThemeConfig(res.sourceColor ? { ...baseCfg, seed: res.sourceColor } : baseCfg);
      } else {
        showToast(t('theme.generate_failed'), 'error');
      }
    } finally {
      setWallpaperBusy(false);
    }
  }, [dmsInfo, s.setThemeConfig]); // eslint-disable-line react-hooks/exhaustive-deps -- setThemeConfig 为稳定 setter

  const selectWallpaper = useCallback(async () => {
    if (!window.electron || wallpaperBusy) return;
    setWallpaperBusy(true);
    try {
      const path = await window.electron.findWallpaper();
      if (!path) {
        showToast(t('theme.wallpaper_not_found'), 'info');
        return;
      }
      await applyWallpaper(path, 'auto');
    } finally {
      setWallpaperBusy(false);
    }
  }, [applyWallpaper, wallpaperBusy]);

  const pickWallpaper = useCallback(async () => {
    if (!window.electron || wallpaperBusy) return;
    const picked = await window.electron.openPicker({ mode: 'file' });
    const path = picked?.[0];
    if (!path) return;
    await applyWallpaper(path, 'pick');
  }, [applyWallpaper, wallpaperBusy]);

  /**
   * Matugen 主题：选择器（items 模式）选 `theme.css` 或包含 `theme.css` 的目录。
   * 只接受含 `--md-sys-color-*` 的颜色 CSS；单模式（仅 dark）也接受——
   * light 模式沿用主题默认变量。失败（找不到/为空/无有效颜色）→ 按原因
   * 报错并恢复预设紫色。
   */
  const importMatugen = useCallback(async () => {
    if (!window.electron?.loadMatugen || !window.electron?.openPicker) return;
    const picked = await window.electron.openPicker({ mode: 'items' });
    const pickedPath = picked?.[0];
    if (!pickedPath) return;
    const res = await window.electron.loadMatugen(pickedPath);
    const vars = res.success && res.css ? parseThemeCssToVars(res.css) : { dark: {}, light: {} };
    /** dark 至少要有三件核心角色才算可用（light 缺省视为单模式 CSS） */
    const hasCoreRoles = (table: Record<string, string>) =>
      !!table['--md-sys-color-primary'] && !!table['--md-sys-color-surface'] && !!table['--md-sys-color-on-surface'];
    if (!res.success || !res.path || !hasCoreRoles(vars.dark)) {
      const reasonKey = res.reason === 'not-found'
        ? 'theme.matugen_not_found'
        : res.reason === 'empty'
          ? 'theme.matugen_empty'
          : 'theme.matugen_invalid';
      showToast(t(reasonKey), 'error');
      const purple = THEME_PRESETS.find((p) => p.id === 'purple')?.seed ?? '#6750A4';
      s.setThemeConfig({ kind: 'preset', seed: purple, presetId: 'purple', scheme: 'scheme-tonal-spot', contrast: 0 });
      return;
    }
    s.setThemeConfig({ kind: 'matugen', matugenPath: res.path });
  }, [s.setThemeConfig]); // eslint-disable-line react-hooks/exhaustive-deps -- setThemeConfig 为稳定 setter

  const handlePickerClose = useCallback((color: string | null) => {
    setPickerOpen(false);
    if (!color) return;
    s.setThemeConfig({ kind: 'custom', seed: color, scheme: 'scheme-tonal-spot', contrast: 0 });
  }, [s.setThemeConfig]); // eslint-disable-line react-hooks/exhaustive-deps -- setThemeConfig 为稳定 setter

  const selectedKind = s.themeConfig?.kind;
  /** 壁纸来源（旧配置无该字段 → 视为自动探测） */
  const wallpaperSource = s.themeConfig?.wallpaperSource ?? 'auto';
  const isAutoWallpaper = selectedKind === 'wallpaper' && wallpaperSource === 'auto';
  const isPickedWallpaper = selectedKind === 'wallpaper' && wallpaperSource === 'pick';

  return (
    <>
      <div className="theme-page-dark-row" data-settings-row="display-dark-mode">
        <ThreeStateSwitchRow
          icon="dark_mode"
          label={t('theme.dark_mode')}
          value={s.darkMode}
          effective={effectiveDark}
          followSub={detectedScheme
            ? `${t('theme.follow_system')}（${t(`theme.source_${detectedScheme.source}`)}）`
            : undefined}
          onChange={s.setDarkMode}
        />
      </div>

      {/* 预设颜色盘（立即生效——应用即预览，旧对话框预览卡已删） */}
      <div className="theme-color-section">
        <div className="theme-color-section-header">{t('theme.presets')}</div>
        <div className="theme-color-preset-grid">
          {THEME_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              title={t(`theme.preset.${p.id}`)}
              className={`theme-color-preset${s.themeConfig?.kind === 'preset' && s.themeConfig.presetId === p.id ? ' theme-color-preset--selected' : ''}`}
              style={{ backgroundColor: p.seed }}
              onClick={() => selectPreset(p.seed, p.id)}
            />
          ))}
        </div>
      </div>

      {/* 特殊颜色卡片组 */}
      <div className="theme-color-section">
        <div className="theme-color-section-header">{t('theme.special')}</div>
        <div className="theme-color-specials">
          <button
            type="button"
            className={`theme-color-special${isAutoWallpaper ? ' theme-color-special--selected' : ''}`}
            data-theme-special="wallpaper-auto"
            title={t('theme.wallpaper_pick')}
            onClick={() => { void selectWallpaper(); }}
          >
            <Icon name={wallpaperBusy ? 'progress_activity' : 'wallpaper'} className="theme-color-special-icon" />
            <span className="theme-color-special-title">{t('theme.wallpaper')}</span>
            <span className="theme-color-special-desc">
              {/* 路径只显示在生效的那张卡上；其余情况回到介绍文案 */}
              {isAutoWallpaper && s.themeConfig?.wallpaperPath
                ? s.themeConfig.wallpaperPath
                : t('theme.wallpaper_desc')}
            </span>
          </button>
          <button
            type="button"
            className={`theme-color-special${isPickedWallpaper ? ' theme-color-special--selected' : ''}`}
            data-theme-special="wallpaper-pick"
            title={t('theme.pick_wallpaper')}
            onClick={() => { void pickWallpaper(); }}
          >
            <Icon name="image" className="theme-color-special-icon" />
            <span className="theme-color-special-title">{t('theme.pick_wallpaper')}</span>
            <span className="theme-color-special-desc">
              {isPickedWallpaper && s.themeConfig?.wallpaperPath
                ? s.themeConfig.wallpaperPath
                : t('theme.pick_wallpaper_desc')}
            </span>
          </button>
          <button
            type="button"
            className={`theme-color-special${selectedKind === 'matugen' ? ' theme-color-special--selected' : ''}`}
            data-theme-special="matugen"
            title={t('theme.import_matugen')}
            onClick={() => { void importMatugen(); }}
          >
            <Icon name="file_open" className="theme-color-special-icon" />
            <span className="theme-color-special-title">{t('theme.import_matugen')}</span>
            <span className="theme-color-special-desc">
              {selectedKind === 'matugen' && s.themeConfig?.matugenPath
                ? s.themeConfig.matugenPath
                : t('theme.import_matugen_desc')}
            </span>
          </button>
          <button
            type="button"
            className={`theme-color-special${selectedKind === 'custom' ? ' theme-color-special--selected' : ''}`}
            data-theme-special="custom"
            onClick={() => setPickerOpen(true)}
          >
            <Icon name="colorize" className="theme-color-special-icon" />
            <span className="theme-color-special-title">{t('theme.custom')}</span>
            <span className="theme-color-special-desc">{t('theme.custom_desc')}</span>
          </button>
        </div>
      </div>

      <ColorPickerDialog
        open={pickerOpen}
        initialColor={s.themeConfig?.seed ?? '#6750A4'}
        onClose={handlePickerClose}
      />
    </>
  );
};

// ── 实验设置（settings://experimental，v3.0.1039） ──
// 无常规入口：设置根页不显示卡片，只能经地址栏/固定项进入。
// 目前收纳骄傲主题（只影响左侧栏按钮着色的实验功能）。
export const ExperimentalSettings: React.FC = () => {
  const s = useSettings();
  return (
    <div className="theme-color-section">
      <div className="theme-color-section-header">{t('settings.pride_section')}</div>
      <SettingsSelectRow
        icon="diversity_3"
        label={t('settings.pride_theme')}
        sub={t('settings.pride_theme_desc')}
        rowId="display-pride-theme"
        value={s.prideAccent ?? ''}
        onChange={(v) => s.setPrideAccent(v ? v : null)}
        options={[
          { value: '', label: t('pride.none') },
          ...PRIDE_FLAGS.map((f) => ({ value: f.id, label: t(`pride.flag.${f.id}`) })),
        ]}
      />
    </div>
  );
};

// ── 搜索（settings://search） ──

export const SearchSettings: React.FC = () => {
  const s = useSettings();
  return (
    <>
      <SettingsSwitchRow
        icon="account_tree"
        label={t('settings.search_group_by_dir')}
        rowId="search-group-by-dir"
        sub={t('settings.search_group_by_dir_desc')}
        value={s.searchGroupByDir}
        onChange={s.setSearchGroupByDir}
      />

      {/* review 29 #6/7：上限/超时改页内输入框（原文保存字符串，输入
          即生效）——空/无效输入视为无限制（解析见 utils/searchLimit.ts） */}
      <SettingsRow
        icon="filter_list"
        label={t('settings.search_limit')}
        rowId="search-limit"
        sub={t('settings.search_invalid_hint')}
      >
        <OutlinedTextField
          className="settings-input-num"
          value={s.searchLimit}
          onInput={(e) => s.setSearchLimit((e.target as HTMLInputElement).value)}
        />
      </SettingsRow>

      <SettingsRow
        icon="timer"
        label={t('settings.search_timeout')}
        rowId="search-timeout"
        sub={t('settings.search_invalid_hint')}
      >
        <OutlinedTextField
          className="settings-input-num"
          value={s.searchTimeout}
          onInput={(e) => s.setSearchTimeout((e.target as HTMLInputElement).value)}
        />
      </SettingsRow>

      <SettingsRow
        icon="history"
        label={t('settings.search_recent_count')}
        rowId="search-recent-count"
      >
        <OutlinedSelect
          className="settings-select settings-select--compact"
          value={String(s.searchRecentCount)}
          onInput={(e) => {
            const val = Number((e.target as HTMLSelectElement).value);
            if (val !== s.searchRecentCount) s.setSearchRecentCount(val);
          }}
        >
          {[0, 3, 5, 8, 10].map((v) => (
            <SelectOption key={v} value={String(v)}>
              <div slot="headline">{v === 0 ? t('settings.search_recent_off') : String(v)}</div>
            </SelectOption>
          ))}
        </OutlinedSelect>
      </SettingsRow>
    </>
  );
};

// ── 对象面板（settings://objects） ──

export const ObjectsSettings: React.FC = () => {
  const s = useSettings();
  return (
    <>
      {/* review 29 #11：显示对象面板开关（置于首位，控制 Places 入口） */}
      <SettingsSwitchRow
        icon="widgets"
        label={t('settings.show_objects')}
        rowId="objects-show-objects"
        value={s.showObjects}
        onChange={s.setShowObjects}
      />
      <SettingsRow icon="show_chart" label={t('settings.sparkline_window')} rowId="objects-sparkline-window">
        <OutlinedSelect
          className="settings-select settings-select--compact"
          value={String(s.sparklineWindowSeconds)}
          onInput={(e) => {
            const val = Number((e.target as HTMLSelectElement).value);
            if (val && val !== s.sparklineWindowSeconds) s.setSparklineWindowSeconds(val);
          }}
        >
          <SelectOption value="30"><div slot="headline">{t('settings.sparkline_30s')}</div></SelectOption>
          <SelectOption value="60"><div slot="headline">{t('settings.sparkline_1m')}</div></SelectOption>
          <SelectOption value="120"><div slot="headline">{t('settings.sparkline_2m')}</div></SelectOption>
          <SelectOption value="300"><div slot="headline">{t('settings.sparkline_5m')}</div></SelectOption>
        </OutlinedSelect>
      </SettingsRow>

      <SettingsRow icon="thermostat" label={t('settings.object_alert_temp')} rowId="objects-alert-temp">
        <OutlinedSelect
          className="settings-select settings-select--compact"
          value={String(s.alertTempC)}
          onInput={(e) => {
            const val = Number((e.target as HTMLSelectElement).value);
            if (val && val !== s.alertTempC) s.setAlertTempC(val);
          }}
        >
          {[75, 80, 85, 90, 95].map((v) => (
            <SelectOption key={v} value={String(v)}><div slot="headline">{v}°C</div></SelectOption>
          ))}
        </OutlinedSelect>
      </SettingsRow>

      <SettingsRow icon="hard_drive" label={t('settings.object_alert_disk')} rowId="objects-alert-disk">
        <OutlinedSelect
          className="settings-select settings-select--compact"
          value={String(s.alertDiskPct)}
          onInput={(e) => {
            const val = Number((e.target as HTMLSelectElement).value);
            if (val && val !== s.alertDiskPct) s.setAlertDiskPct(val);
          }}
        >
          {[80, 85, 90, 95, 99].map((v) => (
            <SelectOption key={v} value={String(v)}><div slot="headline">{v}%</div></SelectOption>
          ))}
        </OutlinedSelect>
      </SettingsRow>
    </>
  );
};

// ── 系统集成（settings://portal） ──

export const PortalSettings: React.FC = () => {
  const s = useSettings();
  const [killConfirmOpen, setKillConfirmOpen] = useState(false);
  const [killBusy, setKillBusy] = useState(false);
  const isIntegrationInstalled = Boolean(
    s.integrationStatus &&
      s.integrationStatus.portalConfig &&
      s.integrationStatus.fileManager1Service &&
      s.integrationStatus.portalService &&
      s.integrationStatus.portalsConf,
  );
  const portalConflict = s.backendConflicts?.find(
    (c) => c.backend === 'portal' && c.state !== 'sameVersion',
  ) ?? null;
  const portalConflictText = portalConflict
    ? portalConflict.state === 'outdated'
      ? t('settings.backend_conflict_outdated', portalConflict.remoteVersion ?? '')
      : portalConflict.state === 'noVersion'
        ? t('settings.backend_conflict_no_version')
        : t('settings.backend_conflict_unresponsive')
    : null;

  return (
    <>
      {/* review 29 #8：默认文件管理器改为开关（on = 设为默认、off = 恢复
          系统默认；fmBusy 时禁用） */}
      <SettingsSwitchRow
        icon="folder_shared"
        label={t('settings.default_file_manager')}
        rowId="portal-default-file-manager"
        sub={s.isDefaultFileManager
          ? t('settings.is_default_file_manager')
          : t('settings.default_file_manager_desc')}
        value={s.isDefaultFileManager}
        onChange={(v) => {
          if (s.fmBusy) return;
          if (v) s.setDefaultFm();
          else s.restoreDefaultFm();
        }}
      />

      {/* review 29 #8：系统集成——未安装单按钮「安装 Portal 集成」；
          已安装双按钮「卸载 Portal 集成」「重装 Portal 集成」
          （重装 = 复用版本弹窗 runReinstall 链路，busy 共享） */}
      <SettingsRow
        icon="widgets"
        label={t('settings.system_integration')}
        rowId="portal-system-integration"
        sub={portalConflictText
          ?? (isIntegrationInstalled
            ? t('settings.system_integration_done')
            : t('settings.system_integration_desc'))}
      >
        {isIntegrationInstalled ? (
          <>
            <Button variant="outlined" disabled={s.integrationBusy || s.reinstallBusy} onClick={s.uninstallIntegration}>
              {t('settings.uninstall_integration')}
            </Button>
            <Button variant="outlined" disabled={s.integrationBusy || s.reinstallBusy} onClick={s.reinstallIntegration}>
              {t('settings.reinstall_integration')}
            </Button>
          </>
        ) : (
          <Button variant="outlined" disabled={s.integrationBusy} onClick={s.installIntegration}>
            {t('settings.install_integration')}
          </Button>
        )}
      </SettingsRow>

      <SettingsRow
        icon="sync"
        label={t('settings.restart_session_bus')}
        rowId="portal-restart-session-bus"
        sub={t('settings.restart_session_bus_desc')}
      >
        <Button variant="outlined" disabled={s.sessionBusBusy} onClick={s.restartSessionBus}>
          {t('settings.restart_session_bus')}
        </Button>
      </SettingsRow>

      <SettingsRow
        icon="power_settings_new"
        label={t('settings.kill_instance')}
        rowId="portal-kill-instance"
        sub={t('settings.kill_instance_desc')}
      >
        <Button variant="outlined" disabled={killBusy} onClick={() => setKillConfirmOpen(true)}>
          {t('settings.kill_instance')}
        </Button>
      </SettingsRow>
      <ConfirmDialog
        open={killConfirmOpen}
        title={t('settings.kill_instance')}
        message={t('settings.kill_instance_confirm')}
        onConfirm={() => {
          setKillConfirmOpen(false);
          setKillBusy(true);
          const pending = window.electron?.killInstanceAndPortals?.();
          if (!pending) {
            setKillBusy(false);
            showToast(t('settings.kill_instance_failed'), 'error');
            return;
          }
          void pending.catch((error: unknown) => {
            setKillBusy(false);
            showToast(`${t('settings.kill_instance_failed')}: ${(error as Error)?.message ?? String(error)}`, 'error');
          });
        }}
        onCancel={() => setKillConfirmOpen(false)}
      />
    </>
  );
};

// ── 快捷方式（settings://shortcut） ──

export const ShortcutSettings: React.FC = () => {
  const s = useSettings();
  /** 单行条目：存在 → 「移除」；不存在 → 「创建」（review 29 #9） */
  const renderEntryRow = (kind: 'desktop' | 'appmenu', icon: string, label: string, sub: string, rowId: string) => {
    const exists = s.launcherStatus?.[kind] ?? false;
    return (
      <SettingsRow icon={icon} label={label} sub={sub} rowId={rowId}>
        {exists ? (
          <Button variant="outlined" onClick={() => s.removeEntry(kind)}>
            {t('settings.remove_entry')}
          </Button>
        ) : (
          <Button variant="outlined" onClick={() => s.createEntry(kind)}>
            {t('settings.create_entry')}
          </Button>
        )}
      </SettingsRow>
    );
  };
  return (
    <>
      {renderEntryRow('desktop', 'desktop_windows', t('settings.desktop_entry'), t('settings.desktop_entry_desc'), 'shortcut-desktop-entry')}
      {renderEntryRow('appmenu', 'apps', t('settings.app_menu_entry'), t('settings.app_menu_entry_desc'), 'shortcut-app-menu-entry')}
    </>
  );
};

// ── 语言（settings://i18n） ──

export const I18nSettings: React.FC = () => {
  const s = useSettings();
  const langOptions = getLanguageOptions();
  const measurerRef = useRef<HTMLSpanElement | null>(null);
  const selectRef = useRef<HTMLElement | null>(null);
  /**
   * review 29 #10：收起态字段宽度 = 展开菜单宽度（最长选项）——
   * 隐藏 measurer span 渲染全部语言名，layout effect 取最大文本宽 +
   * 下拉箭头/内边距余量（48px）设到 select 宿主行内宽度（上限 320px）。
   */
  useLayoutEffect(() => {
    const m = measurerRef.current;
    const sel = selectRef.current;
    if (!m || !sel) return;
    const children = Array.from(m.children) as HTMLElement[];
    let max = 0;
    for (const c of children) max = Math.max(max, c.offsetWidth);
    sel.style.width = `${Math.min(320, max + 48)}px`;
  }, [langOptions]);
  return (
    <SettingsRow icon="translate" label={t('settings.language')} rowId="i18n-language">
      <span
        ref={measurerRef}
        aria-hidden="true"
        style={{ position: 'absolute', visibility: 'hidden', whiteSpace: 'nowrap' }}
      >
        {langOptions.map((opt) => <span key={opt.value}>{opt.name}</span>)}
      </span>
      <OutlinedSelect
        ref={(el: unknown) => { selectRef.current = el as HTMLElement | null; }}
        value={s.locale}
        onInput={(e) => {
          const val = (e.target as HTMLSelectElement).value as Locale;
          if (val) s.setLocale(val);
        }}
      >
        {langOptions.map((opt) => (
          <SelectOption key={opt.value} value={opt.value}>
            <div slot="headline">{opt.name}</div>
          </SelectOption>
        ))}
      </OutlinedSelect>
    </SettingsRow>
  );
};

// ── 默认设置（settings://defaultrecovery） ──

export const DefaultsSettings: React.FC = () => {
  const s = useSettings();
  const [confirmOpen, setConfirmOpen] = useState(false);
  return (
    <>
      <SettingsRow
        icon="restart_alt"
        label={t('settings.restore_defaults')}
        rowId="defaults-restore"
        sub={t('settings.restore_defaults_desc')}
      >
        <Button variant="outlined" onClick={() => setConfirmOpen(true)}>
          {t('settings.restore_defaults')}
        </Button>
      </SettingsRow>
      <ConfirmDialog
        open={confirmOpen}
        title={t('settings.restore_defaults')}
        message={t('settings.restore_defaults_confirm')}
        onConfirm={() => {
          setConfirmOpen(false);
          s.restoreDefaults();
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
};

// ── 内建终端（settings://built-in-terminal，review 29 #15） ──

export const BuiltInTerminalSettings: React.FC = () => {
  const s = useSettings();
  return (
    <SettingsSwitchRow
      icon="terminal"
      label={t('settings.show_terminal_place')}
      rowId="terminal-show-place"
      value={s.showTerminalPlace}
      onChange={s.setShowTerminalPlace}
    />
  );
};

// ── 关于（settings://about） ──

/** GitHub 项目仓库地址 */
const GITHUB_REPO_URL = 'https://github.com/AkiharaHoshina/Hoshineko_Explorer';

/** 贡献者条目：头像资源 + 个人主页地址（点击打开） */
const CONTRIBUTORS: ReadonlyArray<{ name: string; avatar: string; url: string }> = [
  { name: 'AkiharaHoshina', avatar: hoshinaAvatar, url: 'https://github.com/AkiharaHoshina' },
  { name: 'Akihara Saori', avatar: saoriAvatar, url: 'https://www.baidu.com/s?wd=800CNY%E5%8F%AF%E4%BB%A5%E5%96%82%E5%A4%A7%E8%82%A5%E9%B1%BC%E5%90%83%E5%A4%9A%E5%B0%91%E7%9B%86%E7%99%BD%E7%B1%B3%E9%A5%AD' },
  { name: 'sb-child', avatar: sbchildAvatar, url: 'https://github.com/sb-child' },
  { name: 'bhimio1', avatar: bhimio1Avatar, url: 'https://github.com/bhimio1' },
];

export const AboutSettings: React.FC = () => {
  const [version, setVersion] = useState<string>('-');
  useEffect(() => {
    if (window.electron) {
      void window.electron.getVersion().then(setVersion).catch(() => setVersion('-'));
    }
  }, []);
  return (
    <>
      {/* 关于页横幅：位于页面标题（关于）与测试阶段行之间。
          width/height 属性值 = 图片真实像素尺寸（assets/banner_dark.png / banner_light.png 1063×250）：
          浏览器据此在**图片加载完成前**就按比例预留高度，避免解码后内容突然
          变高导致的布局位移（CLS）。注意焦点滚动「宿主底部被裁」是另一件事
          （Chromium 只滚内层 focusable），由 SettingsPage 的
          handlePageFocusFollow 统一兜底，与本属性无关。 */}
      <picture className="settings-about-banner-picture">
        <source media="(prefers-color-scheme: dark)" srcSet={bannerDark} width={1063} height={250} />
        <img
          className="settings-about-banner"
          src={bannerLight}
          alt="Hoshineko"
          width={1063}
          height={250}
          draggable={false}
        />
      </picture>
      {/* review 29.2：测试阶段（Anyneko (Modular Experimental)）行位于版本之前，UI 与版本号行一致 */}
      <div className="settings-about-row">
        <span className="settings-row__label">{t('settings.beta_stage')}</span>
        <span className="settings-about-version">Anyneko (Modular Experimental)</span>
      </div>
      <div className="settings-about-row">
        <span className="settings-row__label">{t('settings.version')}</span>
        <span className="settings-about-version">{version}</span>
      </div>
      {/* 贡献者：行标签 + 行下圆形头像按钮（图片铺满、可 Tab 聚焦，
          点击打开贡献者 GitHub 主页） */}
      <div className="settings-about-row">
        <span className="settings-row__label">{t('settings.contributors')}</span>
      </div>
      <div className="settings-about-contributors">
        {CONTRIBUTORS.map((c) => (
          <button
            key={c.name}
            type="button"
            className="settings-about-avatar"
            title={c.name}
            aria-label={c.name}
            onClick={() => { void window.electron.openExternal(c.url); }}
          >
            <img src={c.avatar} alt={c.name} draggable={false} />
          </button>
        ))}
      </div>
      {/* 项目地址：行标签 + 行下 GitHub 按钮 */}
      <div className="settings-about-row">
        <span className="settings-row__label">{t('settings.project_url')}</span>
      </div>
      <div className="settings-about-row">
        <Button
          variant="outlined"
          onClick={() => { void window.electron.openExternal(GITHUB_REPO_URL); }}
        >
          GitHub
        </Button>
      </div>
    </>
  );
};
