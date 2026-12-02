import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileList } from './FileList';
import { Omnibar } from './Omnibar';
import { SortControls, OMNIBAR_MIN_WIDTH_EXPANDED } from './SortControls';
import { useTopBarWrap } from '../hooks/useTopBarWrap';
import { useAutoSortCollapse } from '../hooks/useAutoSortCollapse';
import { Sidebar, type SidebarPinnedItem } from './Sidebar';
import { ContextMenu } from '@akiharahoshina/hoshineko-explorer-ui/context-menu';
import type { ContextMenuItem } from '@akiharahoshina/hoshineko-explorer-ui/context-menu';
import { Icon } from '@akiharahoshina/hoshineko-explorer-ui/icon';
import { FileSystemService } from '../services/FileSystemService';
import { ThemeService } from '../services/ThemeService';
import { createDirectory } from '../utils/fileOperations';
import { NameInputDialog } from './NameInputDialog';
import { useDeviceActions } from '../hooks/useDeviceActions';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { parseSearchLimitStr } from '../utils/searchLimit';
import { useTitleBar } from '../hooks/useTitleBar';
import { TitleBar } from './TitleBar';
import { showToast } from '../utils/toast';
import { sortFiles, sortFilesByDir } from '../utils/fileSort';
import { zoomIconSize } from '../utils/iconZoom';
import { ConflictDialog } from './ConflictDialog';
import type { ConflictResult } from '../utils/fileConflict';
import { t, useLocale, getLocale, setLocale, getLanguageOptions, type Locale } from '../i18n';
import { registerKeyboardZone, focusNextKeyboardZone, trackKeyboardZoneFocus, setKeyboardCycleMode } from '../utils/focusZones';
import { computeArrowTarget, computeShiftRange, computeAnchorRowSpan, computeShiftArrowRange, type ListItem } from './FileList/utils';
import type { IFile, AllDevice, GvfsVolume } from '../types/files';
import type { ThemeConfig } from '../types/theme';
import type { PickerConfig, PickerFilter, PickerViewPrefs, PickerThemeSnapshot, PickerSettings } from '../types/picker';
import { getMimeDisplayName } from '../utils/mimeTypes';
import { isSearchPath, parseSearchPath, SEARCH_DEFAULT_LIMIT, SEARCH_DEFAULT_TIMEOUT, type SearchPathFilter } from '../utils/searchPath';
import { SearchFilterBar } from './SearchFilterBar';
import { SearchPendingOverlay } from './SearchPendingOverlay';
import { PickerFooter } from './picker/PickerFooter';
import './FilePicker.css';

/**
 * 选择器搜索选项（与主窗口 SearchOptions 同形；limit/timeout 为临时值，
 * 不入 search:// 虚拟路径——选择器无标签页，search:// 仅作输入语法）
 */
interface PickerSearchOptions extends SearchPathFilter {
  /** 结果上限（undefined = 设置默认值；null = 无限制） */
  limit?: number | null;
  /** 超时毫秒（undefined = 设置默认值；null = 本次搜索不限时） */
  timeout?: number | null;
}

/**
 * 内置文件选择器（独立窗口）：
 * - 左：侧边栏（Places + 固定目录 + 设备；无仪表盘入口、无固定按钮）
 * - 中：Omnibar + 文件浏览区（单选/框选）
 * - 底：「取消」「选择」按钮；选择后经 resolvePicker 回传并关窗
 */
export const FilePicker: React.FC = () => {
  useLocale();

  const [config, setConfig] = useState<PickerConfig | null>(null);
  const [currentPath, setCurrentPath] = useState('');
  const [files, setFiles] = useState<IFile[]>([]);
  /**
   * 保存器禁用搜索（D4 + review 10 #2 定案，X8-B）：**单一 flag**——
   * 同一条件门控 Omnibar 搜索入口（`searchDisabled` prop：不渲染
   * 「进入搜索」按钮 + 编辑态拒绝 search://objectsearch:// url 输入）
   * 与 handleSearch 防御守卫。语义将来可能改变（如仅禁按钮不禁 url
   * 或放开搜索）——届时只需调整这几处分支的取值/条件，勿另立第二开关。
   */
  const searchDisabled = config?.mode === 'save';
  /** 搜索态：搜索结果显示时按目录分组（settings.searchGroupByDir） */
  const [searchActive, setSearchActive] = useState(false);
  /** 搜索词与高级过滤（类型/最小/最大大小/扩展名/临时上限，与主窗口
   *  同款搜索筛选器；limit 为临时上限不入 search://） */
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOptions, setSearchOptions] = useState<PickerSearchOptions>({});
  const searchQueryRef = useRef('');
  const searchOptionsRef = useRef<PickerSearchOptions>({});
  // eslint-disable-next-line react-hooks/refs -- 渲染期间同步 ref 供稳定回调读取
  searchQueryRef.current = searchQuery;
  // eslint-disable-next-line react-hooks/refs -- 渲染期间同步 ref 供稳定回调读取
  searchOptionsRef.current = searchOptions;
  /** 搜索默认上限设置（settings.searchLimit，与主窗口同键共享——
   *  review 29 #6 起为原始输入字符串，空/无效 = 无限制，解析同主窗口） */
  const [localSearchLimit] = useLocalStorage<string>('settings.searchLimit', String(SEARCH_DEFAULT_LIMIT));
  /** 净化后的设置默认上限（null = 无限制）——handleSearch 透传后端 */
  const pickerBaseSearchLimit = useMemo<number | null>(() => {
    return parseSearchLimitStr(localSearchLimit);
  }, [localSearchLimit]);
  /** 生效结果上限：搜索页临时上限优先，否则设置项默认值（null = 无限制） */
  const pickerEffectiveSearchLimit = useMemo<number | null>(() => {
    if (searchOptions.limit === null) return null;
    return searchOptions.limit ?? pickerBaseSearchLimit;
  }, [searchOptions.limit, pickerBaseSearchLimit]);
  /** 搜索超时设置（settings.searchTimeout，与主窗口同键共享——
   *  review 29 #6 起为原始输入字符串，空/无效 = 不限时） */
  const [localSearchTimeout] = useLocalStorage<string>('settings.searchTimeout', String(SEARCH_DEFAULT_TIMEOUT));
  /** 净化后的设置超时时长（秒；null = 不限时）——handleSearch 透传后端 */
  const pickerBaseSearchTimeoutSec = useMemo<number | null>(() => {
    return parseSearchLimitStr(localSearchTimeout);
  }, [localSearchTimeout]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [lastSelectedPath, setLastSelectedPath] = useState<string | null>(null);
  /** 键盘游标（focus）：与主窗口同语义——Shift+方向键游标前进锚点固定 */
  const [cursorPath, setCursorPath] = useState<string | null>(null);
  /** type-ahead 键入定位缓冲（与主窗口同语义） */
  const typeAheadRef = useRef<{ buffer: string; lastTime: number }>({ buffer: '', lastTime: 0 });
  /** FileList 渲染期回传的布局（方向键/矩形范围计算用） */
  const fileListLayoutRef = useRef<{ columns: number; items: ListItem[] } | null>(null);
  /** 方向键导航滚动目标 */
  const [keyboardScrollPath, setKeyboardScrollPath] = useState<string | null>(null);
  /** 文件区键盘分区容器 */
  const fileZoneRef = useRef<HTMLDivElement | null>(null);
  /** 顶栏两个分区容器（地址栏内 / 分类排序） */
  const omnibarZoneRef = useRef<HTMLDivElement | null>(null);
  const sortZoneRef = useRef<HTMLDivElement | null>(null);
  /** 顶栏分区通用按钮选择器（含活动态 filled 变体） */
  const TOP_BAR_BTN_SELECTOR =
    'md-icon-button, md-filled-icon-button, md-tonal-icon-button, md-outlined-icon-button';
  /** 保存模式：文件名输入框（初值 = 保存请求方声明的默认文件名） */
  const [fileName, setFileName] = useState('');
  /** 保存模式：目标名与当前目录现有条目重名 → 弹冲突重命名对话框
   *  （null = 无冲突；isDir = 重名对象是否为目录，影响安全名生成） */
  const [saveConflict, setSaveConflict] = useState<{ name: string; isDir: boolean } | null>(null);
  /** 选择器窗口标题文本（渲染期派生：语言切换经 useLocale 订阅实时
   *  重新求值——此前在挂载时 t() 一次存入 state，语言切换后标题栏
   *  停留在旧语言） */
  const pickerTitle = !config
    ? ''
    : t(
      config.mode === 'folder' ? 'picker.title_folder'
        : config.mode === 'files' ? 'picker.title_files'
          : config.mode === 'items' ? 'picker.title_items'
            : config.mode === 'save' ? 'picker.title_save'
              : 'picker.title_file',
    );
  /** 标题栏可见性 + 窗口管理器检测（与主窗口同键/同逻辑；
   *  平铺 WM 下隐藏最小化入口） */
  const { visible: titleBarVisible, detectedWm } = useTitleBar();

  /** 设备 / GVfs 右键菜单（本地状态，菜单项与 App 一致） */
  const [deviceMenu, setDeviceMenu] = useState<{ x: number; y: number; device: AllDevice } | null>(null);
  const [gvfsMenu, setGvfsMenu] = useState<{ x: number; y: number; volume: GvfsVolume } | null>(null);
  /** 保存模式背景右键菜单位置（仅「新建文件夹」一项；null = 未打开）。
   *  仅保存器提供——选择模式无新建语义（与「保存器不接收拖放」同源） */
  const [bgMenu, setBgMenu] = useState<{ x: number; y: number } | null>(null);
  /** 新建文件夹对话框状态（复用主窗口的 NameInputDialog；null = 未打开） */
  const [createFolderDialog, setCreateFolderDialog] = useState<{
    defaultName: string;
    existingNames: string[];
  } | null>(null);

  // 与主界面共享同一批设置键（排序/分组为读写：选择器内可调节并双向同步）
  const [localShowHiddenFiles] = useLocalStorage<boolean>('settings.showHiddenFiles', true);
  const [localIconSize, setLocalIconSize] = useLocalStorage<number>('settings.iconSize', 48);
  const [localViewMode, setLocalViewMode] = useLocalStorage<'grid' | 'list'>('settings.viewMode', 'list');
  const [localFilledIcons] = useLocalStorage<boolean>('settings.filledIcons', false);
  const [localMarqueeEnabled] = useLocalStorage<boolean>('settings.marqueeEnabled', false);
  const [localPinnedDirs] = useLocalStorage<SidebarPinnedItem[]>('sidebar.pinned', []);
  /**
   * GUI 模式回落：确认时同步组设置（searchGroupByDir /
   * showFullPathTitle / locale）与主窗口共享同一份配置——新窗口创建时
   * 挂载即取当前值（打开时同步），主窗口改设置后经 `config:changed`
   * 实时跟随；服务模式注入值优先于本地（见 pickerSettings）。
   * 默认值与主窗口一致（搜索分类 true / 完整路径 false / 语言跟随系统）。
   */
  const [localSearchGroupByDir] = useLocalStorage<boolean>('settings.searchGroupByDir', true);
  const [localShowFullPathTitle] = useLocalStorage<boolean>('settings.showFullPathTitle', false);
  const [localLocale] = useLocalStorage<Locale>('settings.locale', 'auto');
  /**
   * 服务模式实时广播状态（undefined = 尚无广播）：
   * 常驻进程监听配置变化，变化即经
   * onPickerViewPrefsChanged / onPickerPinnedDirsChanged /
   * onPickerThemeChanged 推送——打开中的选择器/保存器实时跟随 GUI，
   * 不再只在创建时继承。
   */
  const [liveViewPrefs, setLiveViewPrefs] = useState<PickerViewPrefs | null | undefined>(undefined);
  const [livePinnedDirs, setLivePinnedDirs] = useState<SidebarPinnedItem[] | undefined>(undefined);
  const [liveTheme, setLiveTheme] = useState<PickerThemeSnapshot | null | undefined>(undefined);
  const [liveSettings, setLiveSettings] = useState<PickerSettings | null | undefined>(undefined);
  /**
   * Ctrl+滚轮缩放会话覆盖：服务模式下注入的 viewPrefs 优先于本地
   * localStorage（userData 隔离，写本地不会改变显示），缩放时写入
   * 覆盖值让当前窗口立即响应；GUI 模式无注入（viewPrefs 为 undefined），
   * 只写本地 settings.iconSize（配置），经 config:changed 与主窗口
   * 双向同步。语义与「选择器内调整会被下一次主窗口变化覆盖」一致：
   * 收到新广播（onPickerViewPrefsChanged）即清除覆盖，主窗口重新权威。
   */
  const [iconSizeOverride, setIconSizeOverride] = useState<number | null>(null);
  /**
   * 视图模式切换会话覆盖：与 iconSizeOverride 同款语义——服务模式下
   * 注入的 viewPrefs 优先，切换按钮点击时经覆盖值让当前窗口立即生效；
   * 收到新广播即清除（主窗口重新权威）。GUI 模式无注入，只写本地
   * settings.viewMode，经 config:changed 与主窗口双向同步。
   */
  const [viewModeOverride, setViewModeOverride] = useState<'grid' | 'list' | null>(null);
  /**
   * 控件组折叠会话覆盖：与 iconSizeOverride 同款语义——服务模式下
   * 注入的 viewPrefs 优先，折叠把手/「展开控件」切换时经覆盖值让
   * 当前窗口立即生效；收到新广播即清除（主窗口重新权威）。GUI 模式
   * 无注入，只写本地 settings.sortControlsCollapsed，经 config:changed
   * 与主窗口双向同步。
   */
  const [sortControlsCollapsedOverride, setSortControlsCollapsedOverride] = useState<boolean | null>(null);
  /**
   * 排序/分组会话覆盖：服务模式下注入的 viewPrefs 优先于本地
   * localStorage（写本地不会改变显示）。排序字段/方向/分组任何一项
   * 调整时写入覆盖值让当前窗口立即生效；收到新广播即清除（主窗口
   * 重新权威）。GUI 模式无注入，只写共享配置。
   */
  const [sortByOverride, setSortByOverride] = useState<'name' | 'size' | 'date' | null>(null);
  const [sortOrderOverride, setSortOrderOverride] = useState<'asc' | 'desc' | null>(null);
  const [groupingOverride, setGroupingOverride] = useState<boolean | null>(null);

  useEffect(() => {
    const offPrefs = window.electron?.onPickerViewPrefsChanged?.((prefs) => {
      // 主窗口变化重新权威：清除本窗口的 Ctrl+滚轮缩放覆盖
      setIconSizeOverride(null);
      setViewModeOverride(null);
      setSortControlsCollapsedOverride(null);
      setSortByOverride(null);
      setSortOrderOverride(null);
      setGroupingOverride(null);
      setLiveViewPrefs(prefs);
    });
    const offPinned = window.electron?.onPickerPinnedDirsChanged?.((dirs) => {
      setLivePinnedDirs(dirs);
    });
    const offTheme = window.electron?.onPickerThemeChanged?.((theme) => {
      setLiveTheme(theme);
    });
    const offSettings = window.electron?.onPickerSettingsChanged?.((settings) => {
      setLiveSettings(settings);
    });
    return () => {
      offPrefs?.();
      offPinned?.();
      offTheme?.();
      offSettings?.();
    };
  }, []);

  /**
   * 只读显示偏好数据源：优先取实时广播（服务模式）与主进程注入的
   * config.viewPrefs（服务模式建窗时从配置派生——否则视图模式永远
   * 停在默认网格）；GUI 模式两者皆无，回落同一份配置（config:changed
   * 实时同步）。分类/排序随主窗口立即同步（立即
   * 同步组，见 docs/选择器同步规则.md）：注入值存在时优先生效——选择器内的
   * 排序/分组调整同时写会话覆盖，当前窗口立即重排；下一次主窗口
   * 变化（广播）即清除覆盖。
   */
  const viewPrefs: PickerViewPrefs | undefined = liveViewPrefs === undefined
    ? config?.viewPrefs
    : (liveViewPrefs ?? undefined);
  const showHiddenFiles = viewPrefs?.showHiddenFiles ?? localShowHiddenFiles;
  const iconSize = iconSizeOverride ?? viewPrefs?.iconSize ?? localIconSize;
  const viewMode = viewModeOverride ?? viewPrefs?.viewMode ?? localViewMode;
  const filledIcons = viewPrefs?.filledIcons ?? localFilledIcons;
  const marqueeEnabled = viewPrefs?.marqueeEnabled ?? localMarqueeEnabled;
  const [localSortBy, setLocalSortBy] = useLocalStorage<'name' | 'size' | 'date'>('settings.sortBy', 'name');
  const [localSortOrder, setLocalSortOrder] = useLocalStorage<'asc' | 'desc'>('settings.sortOrder', 'asc');
  const [localGroupingEnabled, setLocalGroupingEnabled] = useLocalStorage<boolean>('settings.groupingEnabled', true);
  /** 有效分类/排序：会话覆盖 > 注入（配置派生）> 本地配置 */
  const sortBy = sortByOverride ?? viewPrefs?.sortBy ?? localSortBy;
  const sortOrder = sortOrderOverride ?? viewPrefs?.sortOrder ?? localSortOrder;
  const groupingEnabled = groupingOverride ?? viewPrefs?.groupingEnabled ?? localGroupingEnabled;
  /** 控件组折叠：会话覆盖 > 注入值 > 本地 localStorage（GUI 模式共享） */
  const [localSortControlsCollapsed, setLocalSortControlsCollapsed] = useLocalStorage<boolean>('settings.sortControlsCollapsed', false);
  const sortControlsCollapsed = sortControlsCollapsedOverride ?? viewPrefs?.sortControlsCollapsed ?? localSortControlsCollapsed;
  /**
   * 地址栏按钮自动收缩（设置 → 外观，立即同步组）：注入值优先
   * （主窗口为权威），GUI 模式回落共享配置——选择器无该
   * 设置的写入口，无会话覆盖（与 sortControlsCollapsed 不同）。
   */
  const [localSortControlsAutoCollapse] = useLocalStorage<boolean>('settings.sortControlsAutoCollapse', false);
  const sortControlsAutoCollapse = viewPrefs?.sortControlsAutoCollapse ?? localSortControlsAutoCollapse;
  /** 顶栏容器（picker-topbar flex-wrap 行）：换行后底部分界线装饰用 */
  const topBarRef = useRef<HTMLDivElement | null>(null);
  /** 地址栏按钮自动收缩：窗口过窄自动折叠控件组、宽度正常自动展开
   *  （判定与展开态自动换行同条件，见 useAutoSortCollapse） */
  const autoSortCollapsed = useAutoSortCollapse(topBarRef, omnibarZoneRef, sortZoneRef, sortControlsAutoCollapse, Boolean(config));
  /** 生效折叠态：自动收缩开启时按窗口宽度推导，否则取手动值 */
  const effectiveSortControlsCollapsed = sortControlsAutoCollapse ? autoSortCollapsed : sortControlsCollapsed;
  /** 顶栏是否已换行（地址栏压缩过度、控件组落到第二行）——
   *  仅驱动底部分界线样式，布局为纯 CSS 换行（见 useTopBarWrap）。
   *  自动收缩模式下换行不是稳定态，抑制分界线装饰 */
  const topBarWrapped = useTopBarWrap(topBarRef, omnibarZoneRef, sortZoneRef, effectiveSortControlsCollapsed, Boolean(config)) && !sortControlsAutoCollapse;

  /**
   * Ctrl+滚轮缩放：在文件区（.file-list-container）上按 Ctrl+滚轮
   * 调整图标大小（与设置滑条同范围/步进，见 utils/iconZoom）。
   * 主窗口同款手势（App.tsx 的滚轮 handler）——选择器内缩放写本地
   * settings.iconSize：GUI 模式与主窗口共享同一份配置，config:changed
   * 双向同步；服务模式经 iconSizeOverride 会话覆盖立即生效（下次
   * 主窗口变化即清除）。对话框/右键菜单打开时不响应；窗口级非被动
   * 监听以阻止默认滚动。
   */
  const iconZoomRef = useRef({ iconSize, hasViewPrefs: Boolean(viewPrefs) });
  // eslint-disable-next-line react-hooks/refs -- 渲染期间同步 ref 供稳定回调读取
  iconZoomRef.current = { iconSize, hasViewPrefs: Boolean(viewPrefs) };
  const applyIconZoom = useCallback((next: number) => {
    setLocalIconSize(next);
    if (iconZoomRef.current.hasViewPrefs) setIconSizeOverride(next);
  }, [setLocalIconSize]);

  /**
   * 视图模式切换（顶栏切换按钮）：写本地 settings.viewMode（GUI 模式
   * 经 config:changed 与主窗口双向同步）；服务模式注入 viewPrefs 优先，
   * 同时写会话覆盖让当前窗口立即生效（下一次主窗口变化即清除）。
   */
  const handleViewModeChange = useCallback((mode: 'grid' | 'list') => {
    setLocalViewMode(mode);
    if (viewPrefs) setViewModeOverride(mode);
  }, [setLocalViewMode, viewPrefs]);

  /**
   * 控件组折叠切换（顶栏收起把手 / 溢出菜单「展开控件」项）：写本地
   * settings.sortControlsCollapsed（GUI 模式经 config:changed 与主窗口
   * 双向同步）；服务模式注入 viewPrefs 优先，同时写会话覆盖让当前
   * 窗口立即生效（下一次主窗口变化即清除）。
   */
  const handleSortControlsCollapsedChange = useCallback((collapsed: boolean) => {
    setLocalSortControlsCollapsed(collapsed);
    if (viewPrefs) setSortControlsCollapsedOverride(collapsed);
  }, [setLocalSortControlsCollapsed, viewPrefs]);

  /**
   * 排序字段/方向切换：写本地 settings.sortBy/sortOrder（GUI 模式经
   * config:changed 与主窗口双向同步）；服务模式注入 viewPrefs 优先，
   * 同时写会话覆盖让当前窗口立即生效（下一次主窗口变化即清除）。
   */
  const handleSortByChange = useCallback((by: 'name' | 'size' | 'date') => {
    setLocalSortBy(by);
    if (viewPrefs) setSortByOverride(by);
  }, [setLocalSortBy, viewPrefs]);

  const handleSortOrderChange = useCallback((order: 'asc' | 'desc') => {
    setLocalSortOrder(order);
    if (viewPrefs) setSortOrderOverride(order);
  }, [setLocalSortOrder, viewPrefs]);

  /** 分组开关：同排序字段的会话覆盖语义 */
  const handleGroupingToggle = useCallback(() => {
    const next = !groupingEnabled;
    setLocalGroupingEnabled(next);
    if (viewPrefs) setGroupingOverride(next);
  }, [groupingEnabled, setLocalGroupingEnabled, viewPrefs]);

  useEffect(() => {
    const handler = (e: WheelEvent) => {
      if (!e.ctrlKey || e.deltaY === 0) return;
      const target = e.target as Element;
      if (!target.closest?.('.file-list-container')) return;
      if (document.querySelector('md-dialog[open], .context-menu')) return;
      e.preventDefault();
      const next = zoomIconSize(iconZoomRef.current.iconSize, e.deltaY);
      if (next !== iconZoomRef.current.iconSize) applyIconZoom(next);
    };
    window.addEventListener('wheel', handler, { passive: false });
    return () => window.removeEventListener('wheel', handler);
  }, [applyIconZoom]);
  /**
   * 选择器设置（确认时同步组）：优先取实时广播与主进程注入的
   * config.settings（服务模式从配置派生）；GUI 模式两者皆无，回落
   * 同一份配置（config:changed 实时同步——主窗口改设置即生效，
   * 新建窗口打开时亦取当前值）。
   */
  const pickerSettings: PickerSettings | undefined = liveSettings === undefined
    ? config?.settings
    : (liveSettings ?? undefined);
  const searchGroupByDir = pickerSettings?.searchGroupByDir ?? localSearchGroupByDir;
  /** 标题栏显示完整路径（确认时同步组） */
  const showFullPathTitle = pickerSettings?.showFullPathTitle ?? localShowFullPathTitle;
  /**
   * 语言同步（变更即同步组 locale）：常驻进程选择器窗口 userData 隔离，
   * i18n 语言默认跟随系统，GUI 改语言后经配置注入 + `picker:settings-changed`
   * 到达；GUI 模式无注入，`localLocale` 从配置读（`config:changed` 实时跟随）。
   * 应用到 i18n 模块前做白名单校验：未知代码忽略、回落自身语言。
   */
  useEffect(() => {
    const loc = pickerSettings?.locale ?? localLocale;
    if (typeof loc !== 'string') return;
    const known = getLanguageOptions().map((o) => o.value as string);
    if (!known.includes(loc)) return;
    if (getLocale() !== loc) setLocale(loc as Locale);
  }, [pickerSettings?.locale, localLocale]);
  /**
   * 标题栏显示完整路径（确认时同步组 settings.showFullPathTitle）：
   * 开启时标题 = 「选择文件夹：完整目录」/「保存文件：完整目录」等；
   * 关闭时仅模式标题（与原行为一致）。document.title 自动同步至
   * 窗口标题（任务栏等 DE 区域显示用）。
   */
  const displayTitle = showFullPathTitle && currentPath
    ? `${pickerTitle}：${currentPath}`
    : pickerTitle;
  useEffect(() => {
    if (document.title !== displayTitle) document.title = displayTitle;
  }, [displayTitle]);
  /**
   * 侧边栏固定目录数据源：优先取实时广播与主进程注入的
   * config.pinnedDirs（服务模式从配置派生）；GUI 模式回落共享
   * 同一份配置（config:changed 实时同步）。
   */
  const pinnedDirs: SidebarPinnedItem[] = livePinnedDirs ?? config?.pinnedDirs ?? localPinnedDirs;
  // 与主窗口同键订阅：主题设置保存后经 config:changed 到达，选择器窗口立即重应用
  const [localThemeConfig] = useLocalStorage<ThemeConfig | null>('settings.theme', null);
  /**
   * 主题数据源：优先取实时广播（服务模式）与主进程注入的
   * config.theme（服务模式建窗时从配置派生——常驻进程 userData 隔离
   * 读不到 GUI 的 settings.theme，选择器/保存器会永远显示默认主题）；
   * GUI 模式两者皆无，回落同一份配置（config:changed 实时同步）。
   */
  const injectedTheme: PickerThemeSnapshot | undefined = liveTheme === undefined
    ? config?.theme
    : (liveTheme ?? undefined);
  const themeConfig: ThemeConfig | null = injectedTheme ? injectedTheme.config : localThemeConfig;

  const { handleDeviceMount, handleDeviceUnmount, handleDeviceEject, handleGvfsMount, handleGvfsUnmount } = useDeviceActions();

  /** 主题配置变化（含首次挂载）时应用主题颜色——与 App 同构，跟随设置同步 */
  useEffect(() => {
    void ThemeService.applyTheme(themeConfig);
  }, [themeConfig]);

  /**
   * 明暗模式（服务模式注入/广播时）：nativeTheme 是进程级全局状态——
   * 常驻进程只服务选择器/保存器窗口，直接按其注入值设置即可让所有
   * 打开中的选择器跟随 GUI 明暗。GUI 模式无注入，跳过（主窗口已全局
   * 设置）。
   * null（跟随系统）与主窗口同一条后端检测链显式落值（v0.11.31 的
   * 修复路径）——不能走 nativeTheme 的 'system'：Chromium 在 Linux 上
   * 不读 XDG appearance portal 的 color-scheme（DMS 暗色环境会误判为
   * 亮色，保存器与主窗口明暗不一致），并订阅系统明暗变化广播
   * （onSystemSchemeChanged）实时跟随。
   */
  const injectedDarkMode: boolean | null | undefined = injectedTheme?.darkMode;
  useEffect(() => {
    if (injectedDarkMode === undefined) return;
    if (injectedDarkMode !== null) {
      void window.electron?.setThemeSource(injectedDarkMode ? 'dark' : 'light');
      return;
    }
    let disposed = false;
    const apply = (mode: 'dark' | 'light') => {
      if (!disposed) void window.electron?.setThemeSource(mode);
    };
    void window.electron?.detectColorScheme()
      .then((r) => apply(r.mode === 'dark' ? 'dark' : 'light'))
      .catch(() => apply('dark'));
    const off = window.electron?.onSystemSchemeChanged?.(apply);
    return () => {
      disposed = true;
      off?.();
    };
  }, [injectedDarkMode]);

  /**
   * 条目是否命中过滤器：文件名正则（portal glob 转来，大小写不敏感）、
   * 扩展名后缀匹配或 MIME 匹配（支持 `type/*` 通配），或关系。
   * resolvedMime 仅用于缺省 label 生成，不参与匹配。
   */
  const matchesFilter = useCallback((file: IFile, filter: PickerFilter): boolean => {
    if (filter.patterns && filter.patterns.length > 0) {
      for (const source of filter.patterns) {
        try {
          if (new RegExp(source, 'i').test(file.name)) return true;
        } catch {
          /* 非法正则源：跳过 */
        }
      }
    }
    const lower = file.name.toLowerCase();
    if (filter.extensions.some((ext) => lower.endsWith(ext))) return true;
    const mime = file.mime;
    if (mime && filter.mimes) {
      return filter.mimes.some(
        (m) => m === mime || (m.endsWith('/*') && mime.startsWith(m.slice(0, -1))),
      );
    }
    return false;
  }, []);

  /**
   * 可选性判定（纯函数：mode + 过滤器一处收敛）：
   * - folder 模式只选目录（过滤器不约束目录）；
   * - items 模式目录永远可选，文件受过滤器约束；
   * - file/files 模式只选命中过滤器的文件；
   * - 无过滤器（activeFilterId = null）时回到纯 mode 判定。
   */
  const isSelectableFor = useCallback(
    (file: IFile, filterId: string | null, cfg: PickerConfig | null): boolean => {
      if (!cfg) return false;
      if (cfg.mode === 'folder') return file.isDirectory;
      if (cfg.mode === 'items') {
        if (file.isDirectory) return true;
        if (!filterId) return true;
        const filter = cfg.filters?.find((f) => f.id === filterId);
        return filter ? matchesFilter(file, filter) : true;
      }
      if (file.isDirectory) return false;
      if (!filterId) return true;
      const filter = cfg.filters?.find((f) => f.id === filterId);
      return filter ? matchesFilter(file, filter) : true;
    },
    [matchesFilter],
  );

  /** 当前生效的过滤器 id（null = 所有文件） */
  const [activeFilterId, setActiveFilterId] = useState<string | null>(null);

  /** 当前模式 + 过滤器是否允许选中该条目（列表/框选用） */
  const isSelectable = useCallback(
    (file: IFile): boolean => isSelectableFor(file, activeFilterId, config),
    [isSelectableFor, activeFilterId, config],
  );

  /** 过滤器显示名：显式 label 优先，其次 mime 描述体系，最后 `*.ext` 形态 */
  const filterLabel = useCallback((filter: PickerFilter): string => {
    if (filter.label) return filter.label;
    const mimeName = getMimeDisplayName(filter.resolvedMime);
    if (mimeName) return mimeName;
    return filter.extensions.length > 0 ? `*${filter.extensions[0]}` : filter.id;
  }, []);

  /**
   * 过滤 + 分组 + 排序（与主窗口共享同一份逻辑与偏好键，完全同步）。
   * 搜索分类生效（搜索中 + searchGroupByDir 开启）时按同目录聚簇排序
   * （sortFilesByDir），保证 FileList 的 groupByDir 组头按相邻条目正确
   * 切分——否则同目录条目被全局排序打散、组头重复出现。
   */
  const sortedFiles = useMemo(() => {
    if (searchActive && searchGroupByDir) {
      return sortFilesByDir(files, { showHiddenFiles, sortBy, sortOrder, groupingEnabled });
    }
    return sortFiles(files, { showHiddenFiles, sortBy, sortOrder, groupingEnabled });
  }, [files, showHiddenFiles, sortBy, sortOrder, groupingEnabled, searchActive, searchGroupByDir]);

  /**
   * 展示列表：选中具体过滤类型时**只显示**该类型的文件与全部目录
   * （可选性约束之外再收缩可见性；「所有文件」时显示全部）。
   * 保存模式显示全部（无过滤器——控件已被文件名输入框取代）。
   */
  const displayFiles = useMemo(() => {
    if (config?.mode === 'save') return sortedFiles;
    if (!config || !activeFilterId) return sortedFiles;
    const filter = config.filters?.find((f) => f.id === activeFilterId);
    if (!filter) return sortedFiles;
    return sortedFiles.filter((f) => f.isDirectory || matchesFilter(f, filter));
  }, [sortedFiles, config, activeFilterId, matchesFilter]);

  /** 过滤器下拉变化：切换生效过滤器并清除不再可选的选中项 */
  const handleFilterChange = useCallback(
    (id: string) => {
      const nextId = id || null;
      setActiveFilterId(nextId);
      setSelected((prev) => {
        const next = new Set<string>();
        for (const p of prev) {
          const f = sortedFiles.find((x) => x.path === p);
          if (f && isSelectableFor(f, nextId, config)) next.add(p);
        }
        return next;
      });
    },
    [sortedFiles, isSelectableFor, config],
  );

  /** handleSearch 最新值引用：loadPath（useCallback 依赖 []）解析
   *  search://… 时经此调用，打破 loadPath ↔ handleSearch 互引用环 */
  const handleSearchRef = useRef<((query: string, options: PickerSearchOptions) => Promise<void>) | null>(null);

  /** loadPath 依赖的配置/过滤器快照（loadPath 保持 [] 依赖——init effect 依赖它） */
  const configRef = useRef<PickerConfig | null>(null);
  const activeFilterIdRef = useRef<string | null>(null);
  useEffect(() => {
    configRef.current = config;
    activeFilterIdRef.current = activeFilterId;
  }, [config, activeFilterId]);

  /**
   * 目录加载序号（并发守卫）：只有**最后一次发起**的加载结果能落地。
   *
   * 列目录是异步的：慢盘 / 大目录 / 冷缓存时，先发起的一次加载可能后返回，
   * 把后一次导航的结果覆盖掉（e2e 32 无头实测：点击侧边栏固定项 37ms 后
   * 已正确进入目标目录，1097ms 时被初始家目录列表顶了回去）。搜索侧
   * 已有同款守卫（`pickerSearchSeqRef`），这里补齐目录侧的。
   */
  const loadSeqRef = useRef(0);

  /**
   * 搜索序号（并发守卫，见 `handleSearch`）。
   *
   * 声明在 `loadPath` 上方：目录加载发起时也要作废在途搜索，否则慢目录
   * 的结果回来会把刚发起的搜索结果顶掉（同一类迟到覆盖）。
   */
  const pickerSearchSeqRef = useRef(0);

  /**
   * 是否已经发生过「主动发起」的加载（导航 / 搜索 / 取消搜索等）。
   *
   * 初始默认目录（家目录或请求方 initialPath）要等 `getPickerConfig` →
   * `getHomePath` → `stat` 之后才**发起**，因此可能晚于用户的第一次点击
   * ——这种情况下序号守卫会反过来判用户的加载过期（序号更大的是初始
   * 加载），只能按「已经有人先发起过」整体放弃初始加载（见 init effect）。
   */
  const userLoadStartedRef = useRef(false);

  /** 进入目录：清空选中与搜索状态；回收站虚拟目录走 listTrash。
   *  选择器无标签页、不支持 search:// 持久化——地址栏输入 search://…
   *  按普通搜索处理（解析后发起搜索，见 handleSearchRef）。
   *  地址栏粘贴的是**文件**完整路径时：进入其父目录，并按模式定位——
   *  选择器选中该文件，保存器把它填进文件名输入框（v3.0.1036）。
   *
   *  @param path - 目标目录（也支持 `trash://` / `search://…` 虚拟形态）
   *  @param opts.initial - 初始化默认目录（家目录/请求方 initialPath）：
   *    不算「用户主动加载」——`userLoadStartedRef` 只由非初始加载置位，
   *    init effect 在发起前据此判断是否整体让位（用户已经自己导航/搜索）
   */
  const loadPath = useCallback(async (path: string, opts?: { initial?: boolean }) => {
    // 并发守卫：本次加载成为「最新一次」，此前未落地的结果全部作废
    const seq = ++loadSeqRef.current;
    /** 本次结果是否已被后发起的加载取代（迟到结果一律丢弃） */
    const isStale = () => loadSeqRef.current !== seq;
    if (!opts?.initial) userLoadStartedRef.current = true;
    // 反方向同理：在途搜索的结果也已过期——目录加载的结果才该落地
    pickerSearchSeqRef.current++;
    try {
      setSearchActive(false);
      if (isSearchPath(path)) {
        const parsed = parseSearchPath(path);
        if (parsed) {
          void handleSearchRef.current?.(parsed.query, {
            type: parsed.filter.type,
            minSize: parsed.filter.minSize,
            maxSize: parsed.filter.maxSize,
            extensions: parsed.filter.extensions,
          });
          return;
        }
        // 解析失败按普通路径加载（必然报错提示）
      }
      if (path === 'trash://') {
        const data = await FileSystemService.listTrash();
        if (isStale()) return;
        setFiles(data);
        setCurrentPath(path);
        setSelected(new Set());
        setLastSelectedPath(null);
        return;
      }

      // 文件路径（而非目录）：进入父目录并按模式定位，绝不 listDir 文件本身。
      // 保存模式允许目标文件尚不存在（保存就是要新建），只要父目录可用即可。
      const st = await window.electron.stat(path).catch(() => null);
      if (isStale()) return;
      const cfg = configRef.current;
      const sep = path.lastIndexOf('/');
      const isFileLike = !(st && st.isDirectory) && sep > 0;
      if (isFileLike && (cfg?.mode === 'save' || (st && !st.isDirectory))) {
        const parent = path.slice(0, sep);
        const name = path.slice(sep + 1);
        let listing: Awaited<ReturnType<typeof FileSystemService.listDir>> | null = null;
        try {
          listing = await FileSystemService.listDir(parent);
        } catch {
          listing = null;
        }
        if (isStale()) return;
        if (listing) {
          setFiles(listing.data);
          setCurrentPath(listing.actualPath);
          setSelected(new Set());
          setLastSelectedPath(null);
          if (cfg?.mode === 'save') {
            if (name) setFileName(name);
          } else {
            const target = listing.data.find((f) => f.path === path);
            if (target && isSelectableFor(target, activeFilterIdRef.current, cfg)) {
              setSelected(new Set([path]));
              setLastSelectedPath(path);
            }
          }
          return;
        }
        // 父目录也不可用：落到下面的普通路径加载，由 listDir 报错
      }

      const { data, actualPath, error } = await FileSystemService.listDir(path);
      if (isStale()) return;
      setFiles(data);
      setCurrentPath(actualPath);
      setSelected(new Set());
      setLastSelectedPath(null);
      // 只有真正的权限错误才提示「权限不足」（ENOTDIR 等由上面的文件分支消化）
      if (error && actualPath !== path && (error.code === 'EACCES' || error.code === 'EPERM')) {
        showToast(t('error.permission_denied'), 'error');
      }
    } catch {
      if (isStale()) return;
      showToast(t('error.cannot_access'), 'error');
    }
  }, [isSelectableFor]);

  /** 读取选择器配置，设置窗口标题，并从家目录开始浏览 */
  useEffect(() => {
    const init = async () => {
      const cfg = await window.electron.getPickerConfig();
      if (!cfg) return;
      setConfig(cfg);
      // 默认过滤器：声明且存在于 filters 时生效，否则「所有文件」
      if (cfg.defaultFilterId && cfg.filters?.some((f) => f.id === cfg.defaultFilterId)) {
        setActiveFilterId(cfg.defaultFilterId);
      }
      // 保存模式：默认文件名（保存请求方声明）
      if (cfg.mode === 'save') setFileName(cfg.defaultFileName ?? '');
      const home = await window.electron.getHomePath();
      // 初始目录：声明且为有效目录时优先，否则从家目录开始浏览
      let start = home;
      if (typeof cfg.initialPath === 'string' && cfg.initialPath.startsWith('/')) {
        const st = await window.electron.stat(cfg.initialPath).catch(() => null);
        if (st && st.isDirectory) start = cfg.initialPath;
      }
      // 用户/其他代码此间已经自己导航或搜索：初始默认目录必须让位——
      // 否则这条迟到的默认加载会把用户的导航顶回默认目录（慢盘上必现）
      if (userLoadStartedRef.current) return;
      void loadPath(start, { initial: true });
    };
    void init();
  }, [loadPath]);

  /** Omnibar 搜索（与主界面一致的搜索筛选器；searchActive 驱动搜索
   *  结果按目录分组——确认时同步组 settings.searchGroupByDir）。
   *  回收站视图无 system:search，与主窗口同款按名称过滤。
   *  乐观切换：发起即清空文件区并显示「搜索中 + 取消」覆盖层（选择器
   *  无虚拟路径，currentPath 保持发起目录）。
   *  并发守卫：序号比对丢弃过期请求的迟到结果（同主窗口 runSearch；
   *  序号 ref 声明在 loadPath 上方——目录加载发起时也会作废在途搜索）。
   *  搜索进行中（`searchPending`）时文件区显示覆盖层。 */
  const [searchPending, setSearchPending] = useState(false);
  const handleSearch = useCallback(async (
    query: string,
    options: PickerSearchOptions = {},
  ) => {
    // 保存器禁用搜索（D4/review 10 #2，X8-B）：防御守卫——入口已在
    // Omnibar 禁用（searchDisabled prop），此处兜底任何路径的搜索发起
    if (searchDisabled) return;
    // 用户主动操作：初始默认目录加载据此让位（见 userLoadStartedRef）；
    // 在途目录加载的结果同样过期，不能把搜索结果顶掉（见 loadSeqRef）
    userLoadStartedRef.current = true;
    loadSeqRef.current++;
    if (!query.trim()) {
      // X8-A 选择器升级（review 3 同款语义）：空词 = 进入空搜索视图——
      // 不跑后端 find、文件区清空 + 「输入关键词开始检索」提示；Esc/取消
      // 退出回浏览视图。选择器无 search:// 虚拟路径，currentPath 保持
      // 发起目录（此前空词 = 退出搜索，与状态机「进入搜索即空词」冲突）
      setSearchActive(true);
      setSearchQuery('');
      setFiles([]);
      setSelected(new Set());
      return;
    }
    const seq = ++pickerSearchSeqRef.current;
    setSearchActive(true);
    setSearchQuery(query);
    setSearchOptions(options);
    try {
      if (currentPath === 'trash://') {
        const q = query.trim().toLowerCase();
        const trash = await FileSystemService.listTrash();
        if (pickerSearchSeqRef.current !== seq) return;
        setFiles(q === '' ? trash : trash.filter((f) => f.name.toLowerCase().includes(q)));
        setSelected(new Set());
        return;
      }
      // 乐观切换：文件区清空 + 搜索中覆盖层
      setFiles([]);
      setSearchPending(true);
      // 临时上限未指定时透传设置默认上限；超时 null = 本次搜索不限时
      const sendOptions: PickerSearchOptions = options.limit === undefined
        ? { ...options, limit: pickerBaseSearchLimit }
        : options;
      const timeoutMs = options.timeout === null
        ? null
        : (options.timeout !== undefined
          ? options.timeout
          : (pickerBaseSearchTimeoutSec === null ? null : pickerBaseSearchTimeoutSec * 1000));
      const { results, partial, cancelled, reason, error } = await window.electron.search(currentPath, query, { ...sendOptions, timeoutMs });
      if (pickerSearchSeqRef.current !== seq) return;
      if (cancelled) {
        setSearchPending(false);
        if (reason === 'timeout') {
          showToast(t('search.timeout_notice'), 'warning');
          void loadPath(currentPath);
        }
        return;
      }
      if (error) {
        setSearchPending(false);
        showToast(t('error.search_failed', error), 'error');
        setSearchActive(false);
        setSearchQuery('');
        void loadPath(currentPath);
        return;
      }
      setSearchPending(false);
      setFiles(results);
      setSelected(new Set());
      // 部分内容缺失（权限不足等）：通知提示
      if (partial) {
        showToast(t('search.partial_notice'), 'warning');
      }
      // review 19 P4 决策 4（选择器同步）：回车执行搜索后焦点落结果第一项
      if (query.trim() !== '') {
        setTimeout(() => { fileZoneRef.current?.focus(); }, 0);
      }
    } catch (e) {
      if (pickerSearchSeqRef.current !== seq) return;
      setSearchPending(false);
      showToast(
        t('error.search_failed', (e as Error)?.message || String(e) || t('error.unknown')),
        'error',
      );
      // 搜索失败：复位搜索态并重载当前目录，恢复到普通浏览视图——
      // 否则文件区仍是旧内容，右上角分类开关却被搜索态锁定
      setSearchActive(false);
      setSearchQuery('');
      void loadPath(currentPath);
    }
  }, [currentPath, loadPath, pickerBaseSearchLimit, pickerBaseSearchTimeoutSec, searchDisabled]);

  /** 取消进行中的搜索（覆盖层按钮）：后端 kill + 丢弃结果 + 复原目录 */
  const handleCancelSearch = useCallback(() => {
    pickerSearchSeqRef.current++; // 丢弃迟到结果
    void window.electron.cancelSearch?.();
    setSearchPending(false);
    void loadPath(currentPath);
  }, [currentPath, loadPath]);

  // eslint-disable-next-line react-hooks/refs -- 渲染期间同步 ref 供稳定回调读取
  handleSearchRef.current = handleSearch;

  /**
   * 提交筛选变化并重搜（文件类型/二级筛选/临时上限三路共用）：
   * 合并进已生效选项（未被本次提交覆盖的字段保留）。
   */
  const commitSearchOptions = useCallback((next: Partial<PickerSearchOptions>) => {
    void handleSearch(searchQueryRef.current, { ...searchOptionsRef.current, ...next });
  }, [handleSearch]);

  /** 目录 + 文件名拼接（根目录边界：dir 为 '/' 时不重复斜杠） */
  const joinPath = useCallback(
    (dir: string, name: string) => (dir.endsWith('/') ? dir + name : `${dir}/${name}`),
    [],
  );

  /** 单选/ctrl 多选/shift 范围选择（各模式均支持多选；folder 模式只选目录，
   *  file/files 只选文件，items 两者皆可选）。
   *  保存模式无选择语义：点击文件 = 把文件名填入输入框。
   *  键盘语义与主窗口统一：锚点（lastSelectedPath）与游标（cursorPath）
   *  分离——Shift 范围时锚点固定游标前进；网格 Shift 为矩形（跨分类，
   *  游标行较短时以锚点行为准取全部）。 */
  const handleSelect = useCallback(
    (file: IFile, toggle: boolean, range: boolean) => {
      if (config?.mode === 'save') {
        if (!file.isDirectory) setFileName(file.name);
        return;
      }
      if (!isSelectable(file)) return;
      if (range && lastSelectedPath) {
        const layout = fileListLayoutRef.current;
        let paths: Set<string>;
        if (layout && layout.items.length > 0) {
          const anchorSpan = viewMode === 'grid'
            ? computeAnchorRowSpan(layout.items, lastSelectedPath, selected)
            : null;
          paths = computeShiftRange(layout.items, lastSelectedPath, file.path, viewMode, anchorSpan);
        } else {
          const start = displayFiles.findIndex((f) => f.path === lastSelectedPath);
          const end = displayFiles.findIndex((f) => f.path === file.path);
          paths = new Set<string>();
          if (start !== -1 && end !== -1) {
            const lo = Math.min(start, end);
            const hi = Math.max(start, end);
            for (let i = lo; i <= hi; i++) {
              if (isSelectable(displayFiles[i])) paths.add(displayFiles[i].path);
            }
          }
        }
        const next = new Set<string>();
        for (const p of paths) {
          const f = displayFiles.find((x) => x.path === p);
          if (f && isSelectable(f)) next.add(p);
        }
        if (next.size > 0) setSelected(next);
        setCursorPath(file.path);
        return;
      }
      setSelected((prev) => {
        const next = new Set(prev);
        if (toggle) {
          if (next.has(file.path)) next.delete(file.path);
          else next.add(file.path);
        } else {
          next.clear();
          next.add(file.path);
        }
        return next;
      });
      setLastSelectedPath(file.path);
      setCursorPath(file.path);
    },
    [isSelectable, lastSelectedPath, displayFiles, config, viewMode, selected],
  );

  /** 橡皮筋框选：过滤掉不可选类型，其余全部选中（folder 模式此前强制单选，现与其余模式一致支持多选）。
   *  保存模式无框选语义：直接忽略。覆盖框选（replace）后锚点 = 拖拽起点、
   *  游标 = 拖拽终点（起终点重合/缺失时退化为框选集首个，显示序）——
   *  后续 Shift+方向键从框选包围盒整体扩/缩，与主窗口同语义。 */
  const handleSetSelected = useCallback(
    (
      paths: Set<string>,
      mode?: "replace" | "union" | "intersection" | "difference",
      corners?: { startPath: string | null; endPath: string | null },
    ) => {
      if (config?.mode === 'save') return;
      const valid = displayFiles.filter((f) => paths.has(f.path) && isSelectable(f));
      setSelected(new Set(valid.map((f) => f.path)));
      if (mode === 'replace') {
        const startItem =
          corners && corners.startPath && corners.startPath !== corners.endPath
            ? (valid.find((f) => f.path === corners.startPath) ?? null)
            : null;
        const endItem = startItem && corners?.endPath
          ? (valid.find((f) => f.path === corners.endPath) ?? null)
          : null;
        const anchor = startItem ?? valid[0] ?? null;
        const cursor = endItem ?? anchor;
        setLastSelectedPath(anchor?.path ?? null);
        setCursorPath(cursor?.path ?? null);
      }
    },
    [displayFiles, isSelectable, config],
  );

  /**
   * 保存模式确认：目标路径存在性检查（existsBatch 以真实文件系统为准，
   * 列表可能处于搜索/过滤态）。存在 → 弹冲突重命名对话框（覆盖/自动/
   * 手动重命名三选）；不存在或检查失败 → 直接回传（不阻塞保存流程）。
   */
  const checkSaveConflict = useCallback(
    async (name: string) => {
      const target = joinPath(currentPath, name);
      try {
        const existsMap = await window.electron.existsBatch([target]);
        if (!existsMap[target]) {
          void window.electron.resolvePicker([target]);
          return;
        }
        // isDir 从当前列表补全（搜索态下找不到按文件处理，安全名后缀行为一致）
        const existing = files.find((f) => f.name === name);
        setSaveConflict({ name, isDir: existing?.isDirectory ?? false });
      } catch {
        void window.electron.resolvePicker([target]);
      }
    },
    [currentPath, joinPath, files],
  );

  /** 回传选中路径并关窗（窗口由主进程关闭）。
   *  保存模式：目标名与现有条目重名时先弹冲突重命名对话框，
   *  否则回传「当前目录 + 文件名」（文件名为空时不可确定）。 */
  const confirm = useCallback(() => {
    if (!config) return;
    if (config.mode === 'save') {
      const name = fileName.trim();
      if (!name) return;
      void checkSaveConflict(name);
      return;
    }
    if (selected.size === 0) return;
    const paths = displayFiles
      .filter((f) => selected.has(f.path) && isSelectable(f))
      .map((f) => f.path);
    if (paths.length === 0) return;
    void window.electron.resolvePicker(paths);
  }, [config, fileName, checkSaveConflict, selected, displayFiles, isSelectable]);

  const cancel = useCallback(() => {
    void window.electron.resolvePicker(null);
  }, []);

  /** 双击/回车：目录进入；可选中的文件 = 选中并立即确定。
   *  保存模式：目录进入；文件 = 填名并立即确定（对齐 GTK 保存对话框，
   *  重名同样先过冲突检查）。 */
  const handleNavigate = useCallback(
    (file: IFile) => {
      if (config?.mode === 'save') {
        if (file.isDirectory) {
          void loadPath(file.path);
          return;
        }
        setFileName(file.name);
        void checkSaveConflict(file.name);
        return;
      }
      if (file.isDirectory) {
        void loadPath(file.path);
        return;
      }
      if (isSelectable(file)) {
        setSelected(new Set([file.path]));
        // 直接确认：标准选择器双击文件即选定
        const paths = [file.path];
        void window.electron.resolvePicker(paths);
      }
    },
    [config, isSelectable, loadPath, checkSaveConflict],
  );

  /**
   * 选择器键盘语义（与主窗口统一，三期）：
   * - Tab 在「顶栏 → 侧边栏 → 文件区」分区间循环（Shift+Tab 反向）；
   * - 文件区：方向键选择（跳过不可选条目）、Shift 范围（网格矩形）、
   *   Home/End 首末项、Space 切换选中、type-ahead 键入定位；
   * - Enter 确认 / Esc 取消沿用既有语义（Omnibar 编辑输入框内不拦截）。
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // md-* 文本域宿主也须拦截：shadow 内部输入框的按键到 window 时
      // e.target 已重定向为宿主（tag 非 INPUT），否则筛选输入框键入会
      // 触发文件区快捷键/type-ahead 打乱所选条目
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'MD-OUTLINED-TEXT-FIELD' || target.tagName === 'MD-FILLED-TEXT-FIELD')) return;

      if (e.key === 'Tab') {
        if (document.querySelector('md-dialog[open], .context-menu, [role="dialog"]')) return;
        e.preventDefault();
        focusNextKeyboardZone(e.shiftKey ? -1 : 1);
        return;
      }

      // Ctrl+A 全选：位于键盘分区守卫之前（与主窗口同语义）——焦点不在
      // 输入框内时全选文件区可选条目，避免浏览器默认全选整个窗口文字。
      // 保存模式无选择语义，仅阻止默认行为。
      if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
        e.preventDefault();
        if (config?.mode !== 'save') {
          const selectableFiles = displayFiles.filter((f) => isSelectable(f));
          if (selectableFiles.length > 0) {
            setSelected(new Set(selectableFiles.map((f) => f.path)));
            setLastSelectedPath(selectableFiles[0].path);
            setCursorPath(selectableFiles[selectableFiles.length - 1].path);
          }
        }
        return;
      }

      // 键盘分区守卫：侧边栏/顶栏分区内由分区自身处理（方向键移动/Enter 激活）。
      // 双重判定：e.target 可能因变体切换脱离 DOM，以当前焦点元素兜底
      const zoneEl = target?.closest?.('[data-kb-zone]');
      const activeZone = (document.activeElement as HTMLElement | null)?.closest?.('[data-kb-zone]');
      if (
        (zoneEl && zoneEl.getAttribute('data-kb-zone') !== 'files') ||
        (activeZone && activeZone.getAttribute('data-kb-zone') !== 'files')
      ) {
        return;
      }

      if (e.key === 'Enter') {
        if (config?.mode === 'save') {
          if (fileName.trim()) confirm();
        } else if (selected.size > 0) {
          confirm();
        }
        return;
      }
      if (e.key === 'Escape') {
        // X8-A Esc 合并语义（用户定案）：有搜索退搜索、没搜索取消。
        // review 25：编辑/搜索态的退出改由地址栏（StateMachineOmnibar）
        // 窗口级监听统一接管——任何焦点位置都有效，此前仅输入框/文件区
        // 焦点有效；本分支只在浏览态取消（`.omnibar.editing` = 编辑/搜索
        // 态，与 Omnibar 状态机同源类标记，避免两处同时退出/取消）。
        if (document.querySelector('.omnibar.editing')) return;
        cancel();
        return;
      }

      // 保存模式无文件选择语义（Enter 确定已处理，方向键交给滚动默认行为）
      if (config?.mode === 'save') return;

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const layout = fileListLayoutRef.current;
        if (!layout || displayFiles.length === 0) return;
        e.preventDefault();
        let targetFile = computeArrowTarget(layout.items, cursorPath ?? lastSelectedPath, e.key, viewMode);
        // 跳过不可选条目（folder 模式的文件等）——沿同方向继续走
        let guard = 0;
        while (targetFile && !isSelectable(targetFile) && guard < layout.items.length) {
          targetFile = computeArrowTarget(layout.items, targetFile.path, e.key, viewMode);
          guard++;
        }
        if (targetFile) {
          if (e.shiftKey && lastSelectedPath) {
            // Shift+方向键与主窗口同语义：选区边缘随游标移动（向外扩、往回缩，
            // 每次按键必有变化），结果过滤掉不可选条目（folder 模式的文件等）
            const range = computeShiftArrowRange(
              layout.items,
              selected,
              lastSelectedPath,
              targetFile.path,
              e.key,
              viewMode,
            );
            if (range) {
              const next = new Set<string>();
              for (const p of range) {
                const f = displayFiles.find((x) => x.path === p);
                if (f && isSelectable(f)) next.add(p);
              }
              if (next.size > 0) setSelected(next);
              setCursorPath(targetFile.path);
            }
          } else {
            handleSelect(targetFile, false, e.shiftKey);
          }
          setKeyboardScrollPath(targetFile.path);
        }
        // review 24：任何换选手段白框消失——方向键移动后焦点回容器
        fileZoneRef.current?.focus();
        return;
      }

      if (e.key === 'Home' || e.key === 'End') {
        if (displayFiles.length === 0) return;
        e.preventDefault();
        const idx = e.key === 'Home' ? 0 : displayFiles.length - 1;
        const targetFile = displayFiles[idx];
        if (targetFile && isSelectable(targetFile)) {
          handleSelect(targetFile, false, e.shiftKey);
          setKeyboardScrollPath(targetFile.path);
        }
        fileZoneRef.current?.focus();
        return;
      }

      if (e.key === ' ') {
        if (cursorPath) {
          const f = displayFiles.find((x) => x.path === cursorPath);
          if (f && isSelectable(f)) {
            e.preventDefault();
            setSelected((prev) => {
              const next = new Set(prev);
              if (next.has(cursorPath)) next.delete(cursorPath);
              else next.add(cursorPath);
              return next;
            });
            setLastSelectedPath(cursorPath);
            // review 24：Space 切换选中 = 换选——白框消失（焦点回容器）
            fileZoneRef.current?.focus();
          }
        }
        return;
      }

      // type-ahead 键入定位（与主窗口同语义，仅可选条目参与匹配）
      if (
        e.key.length === 1 &&
        e.key !== ' ' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        displayFiles.length > 0
      ) {
        const ta = typeAheadRef.current;
        const now = Date.now();
        if (now - ta.lastTime > 1500) ta.buffer = '';
        ta.lastTime = now;
        ta.buffer += e.key.toLowerCase();
        let targetFile = displayFiles.find((f) => isSelectable(f) && f.name.toLowerCase().startsWith(ta.buffer));
        if (!targetFile) {
          ta.buffer = e.key.toLowerCase();
          targetFile = displayFiles.find((f) => isSelectable(f) && f.name.toLowerCase().startsWith(ta.buffer));
        }
        if (targetFile) {
          e.preventDefault();
          handleSelect(targetFile, false, false);
          setKeyboardScrollPath(targetFile.path);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirm, cancel, selected, config, fileName, displayFiles, cursorPath, lastSelectedPath, viewMode, isSelectable, handleSelect, searchActive, searchPending, handleCancelSearch]);

  /** review 24：任何换选手段白框消失——文件区 mousedown（背景按下发起
   *  框选/点击背景取消选择/点击条目）把焦点移回容器（进站白框在选中行
   *  上、随失焦消失；鼠标点击不触发 :focus-visible，被点行重新聚焦也不
   *  会重新出现白框）。重命名输入框/预览不抢焦点 */
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const zone = fileZoneRef.current;
      const target = e.target as HTMLElement | null;
      if (!zone || !target || !zone.contains(target)) return;
      if (target.closest('.file-list-item, .file-rename-input, .file-preview-panel, .file-preview-divider')) return;
      // review 24：背景按下（框选/点击背景）焦点回容器；条目按下由
      // click 监听处理（浏览器默认焦点 + :focus-visible 继承启发式会让
      // 白框跟随到被点行——mousedown 抢焦点会早于默认焦点失效）
      zone.focus();
    };
    const onClickCapture = () => {
      const zone = fileZoneRef.current;
      if (!zone) return;
      if (document.activeElement?.classList?.contains('file-list-item')) {
        zone.focus();
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('click', onClickCapture);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('click', onClickCapture);
    };
  }, []);

  /** focusin 跟踪当前分区（Tab 循环从最近聚焦的分区继续） */
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      trackKeyboardZoneFocus(e.target as Element | null);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  /** 键盘分区（files）：Tab 分区循环聚焦落点。
   *  review 24：与主窗口同款进站白框语义——无选中选视口第一个可见
   *  可选项、有选中保持；焦点落选中行（白框只框选中单项），任何换选
   *  手段（方向键/鼠标点击/框选/背景点击）白框消失（各处焦点回容器） */
  const filesZoneFocusRef = useRef<() => void>(() => {});
  // eslint-disable-next-line react-hooks/refs -- 渲染期同步命令式回调
  filesZoneFocusRef.current = () => {
    const container = fileZoneRef.current;
    if (!container) return;
    if (selected.size > 0) {
      const targetPath = cursorPath ?? lastSelectedPath ?? Array.from(selected)[0] ?? null;
      const rowEl = targetPath !== null
        ? container.querySelector<HTMLElement>(`.file-list-item[data-path="${CSS.escape(targetPath)}"]`)
        : null;
      (rowEl ?? container).focus();
      return;
    }
    // 视口内第一个可见可选项（folder 模式跳过文件）
    const v = container.getBoundingClientRect();
    let first: IFile | null = null;
    for (const el of Array.from(container.querySelectorAll<HTMLElement>('.file-list-item'))) {
      const r = el.getBoundingClientRect();
      if (r.bottom <= v.top + 1 || r.top >= v.bottom - 1) continue;
      const path = el.dataset.path;
      if (!path) continue;
      const f = displayFiles.find((x) => x.path === path) ?? null;
      if (f && isSelectable(f)) { first = f; break; }
    }
    if (first) {
      handleSelect(first, false, false);
      const rowEl = container.querySelector<HTMLElement>(`.file-list-item[data-path="${CSS.escape(first.path)}"]`);
      (rowEl ?? container).focus();
      return;
    }
    container.focus();
  };

  useEffect(() => {
    return registerKeyboardZone({
      id: 'files',
      focus: () => filesZoneFocusRef.current(),
    });
  }, []);

  /** 搜索态第二循环（review 19 P4 选择器同步，决策 1）：模式切换 +
   *  search-results 站（回切/回车由 Omnibar 注册、筛选器由
   *  SearchFilterBar keyboardCycle 注册；选择器无虚拟路径——searchActive
   *  即搜索态） */
  useEffect(() => {
    setKeyboardCycleMode(searchActive ? 'search' : 'browse');
    return () => setKeyboardCycleMode('browse');
  }, [searchActive]);

  useEffect(() => {
    if (!searchActive) return;
    return registerKeyboardZone({
      id: 'search-results',
      focus: () => {
        filesZoneFocusRef.current();
      },
    });
  }, [searchActive]);

  /** 键盘分区（topbar-omnibar / topbar-sort）：选择器顶栏两站（无返回上级键） */
  useEffect(() => {
    const cleanups: Array<() => void> = [];
    cleanups.push(registerKeyboardZone({
      id: 'topbar-omnibar',
      focus: () => {
        omnibarZoneRef.current?.querySelector<HTMLElement>(TOP_BAR_BTN_SELECTOR)?.focus();
      },
    }));
    cleanups.push(registerKeyboardZone({
      id: 'topbar-sort',
      focus: () => {
        sortZoneRef.current?.querySelector<HTMLElement>(TOP_BAR_BTN_SELECTOR)?.focus();
      },
    }));
    return () => {
      for (const fn of cleanups) fn();
    };
  }, []);

  /** 顶栏分区通用键盘（←/→ 移动 + Enter/Space 激活 + 焦点恢复），与主窗口同构 */
  const handleTopBarKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const container = e.currentTarget;
    const btns = Array.from(container.querySelectorAll<HTMLElement>(TOP_BAR_BTN_SELECTOR));
    if (btns.length === 0) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      const cur = document.activeElement as HTMLElement | null;
      const idx = cur ? btns.indexOf(cur) : -1;
      const next = e.key === 'ArrowRight'
        ? (idx + 1) % btns.length
        : (idx <= 0 ? btns.length - 1 : idx - 1);
      btns[next]?.focus();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      const el = document.activeElement as HTMLElement | null;
      if (!el || !container.contains(el) || !btns.includes(el)) return;
      e.preventDefault();
      e.stopPropagation();
      const idx = btns.indexOf(el);
      el.click();
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        const fresh = Array.from(container.querySelectorAll<HTMLElement>(TOP_BAR_BTN_SELECTOR));
        (fresh[idx] ?? fresh[0])?.focus();
      });
    }
  };

  /** 文件名输入变化：剔除路径分隔符与控制字符（防路径注入），限长 255 */
  const handleFileNameChange = useCallback((e: Event) => {
    const raw = (e.target as HTMLInputElement).value;
    const v = Array.from(raw)
      .filter((ch) => {
        const c = ch.codePointAt(0) ?? 0;
        return ch !== '/' && c > 31 && c !== 127;
      })
      .join('')
      .slice(0, 255);
    setFileName(v);
  }, []);

  /** 文件名输入框内回车 = 确定 */
  const handleFileNameKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        confirm();
      }
    },
    [confirm],
  );

  /** 设备右键菜单项（与主界面一致：挂载/卸载/弹出） */
  const deviceMenuItems: ContextMenuItem[] = deviceMenu
    ? (() => {
      const d = deviceMenu.device;
      const items: ContextMenuItem[] = [];
      if (d.mounted) {
        items.push({
          label: t('device.unmount'),
          icon: 'eject',
          action: () => {
            handleDeviceUnmount(d.devicePath);
            setDeviceMenu(null);
          },
        });
        if (d.type !== 'part' && (d.hotplug || d.rm || d.tran === 'usb')) {
          items.push({
            label: t('device.eject'),
            icon: 'power_settings_new',
            action: () => {
              handleDeviceEject(d.devicePath);
              setDeviceMenu(null);
            },
          });
        }
      } else {
        items.push({
          label: t('device.mount'),
          icon: 'hard_drive',
          action: () => {
            void handleDeviceMount(d.devicePath);
            setDeviceMenu(null);
          },
        });
      }
      return items;
    })()
    : [];

  /** GVfs 右键菜单项（挂载/卸载） */
  const gvfsMenuItems: ContextMenuItem[] = gvfsMenu
    ? (() => {
      const v = gvfsMenu.volume;
      const items: ContextMenuItem[] = [];
      if (v.mounted) {
        items.push({
          label: t('device.unmount'),
          icon: 'eject',
          action: () => {
            handleGvfsUnmount(v);
            setGvfsMenu(null);
          },
        });
      } else if (v.deviceId) {
        items.push({
          label: t('device.mount'),
          icon: 'hard_drive',
          action: () => {
            void handleGvfsMount(v);
            setGvfsMenu(null);
          },
        });
      }
      return items;
    })()
    : [];

  /** 保存模式（portal SaveFile）：底部过滤器控件换成文件名输入框。
   *  与 searchDisabled 同源单 flag（见其 jsdoc） */
  const isSave = searchDisabled;

  /**
   * 保存模式背景右键菜单：只提供「新建文件夹」——保存器无新建文件
   * 语义（文件名走底部输入框），也不提供粘贴/属性等主窗口菜单项。
   * 选择模式不提供任何背景菜单（保持原行为）。
   */
  const handleBackgroundContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (!isSave) return;
      e.preventDefault();
      e.stopPropagation();
      setBgMenu({ x: e.clientX, y: e.clientY });
    },
    [isSave],
  );

  /** 保存模式背景菜单项：仅「新建文件夹」 */
  const bgMenuItems: ContextMenuItem[] = bgMenu
    ? [{
      label: t('context_menu.new_folder'),
      icon: 'create_new_folder',
      action: () => {
        setBgMenu(null);
        setCreateFolderDialog({
          defaultName: t('dialog.create.default_folder'),
          existingNames: files.map((f) => f.name),
        });
      },
    }]
    : [];

  /** 新建文件夹确认：mkdir 成功后刷新当前目录（列表出现新文件夹） */
  const handleCreateFolderConfirm = useCallback(
    (name: string) => {
      setCreateFolderDialog(null);
      void createDirectory(joinPath(currentPath, name), () => {
        void loadPath(currentPath);
      });
    },
    [currentPath, joinPath, loadPath],
  );

  if (!config) {
    return <div className="picker-shell" />;
  }

  return (
    <div className="picker-shell">
      {titleBarVisible && (
        <TitleBar
          title={displayTitle}
          marqueeEnabled={marqueeEnabled}
          hideMinimize={detectedWm?.kind === 'tiling'}
        />
      )}
      <div className="picker-body">
        <Sidebar
          variant="picker"
          hideTrash={isSave}
          currentPath={currentPath}
          onNavigate={(p) => { void loadPath(p); }}
          onDeviceMount={handleDeviceMount}
          onDeviceUnmount={handleDeviceUnmount}
          onDeviceEject={handleDeviceEject}
          onGvfsMount={handleGvfsMount}
          onGvfsUnmount={handleGvfsUnmount}
          onDeviceContextMenu={(e, device) => {
            e.preventDefault();
            e.stopPropagation();
            setDeviceMenu({ x: e.clientX, y: e.clientY, device });
          }}
          onGvfsContextMenu={(e, volume) => {
            e.preventDefault();
            e.stopPropagation();
            setGvfsMenu({ x: e.clientX, y: e.clientY, volume });
          }}
          marqueeEnabled={marqueeEnabled}
          pinnedDirs={pinnedDirs}
          onPinPath={() => {}}
          onUnpinPath={() => {}}
        />

        <main className="picker-main">
          <div
            className="picker-topbar"
            ref={topBarRef}
            style={{
              /* 换行时底部分界线着色，未换行透明（常驻 1px 占位防跳动）；
                 换行时分界线下移 8px（padding-bottom 8）与控件行留间距 */
              borderBottom: '1px solid',
              borderBottomColor: topBarWrapped ? 'var(--md-sys-color-outline-variant)' : 'transparent',
              paddingBottom: topBarWrapped ? 8 : 0,
            }}
          >
            <div
              ref={omnibarZoneRef}
              data-kb-zone="topbar-omnibar"
              onKeyDown={handleTopBarKeyDown}
              style={{ flex: 1, overflow: 'hidden', minWidth: effectiveSortControlsCollapsed ? 0 : OMNIBAR_MIN_WIDTH_EXPANDED }}
            >
              <Omnibar
                currentPath={currentPath}
                onNavigate={(p) => { void loadPath(p); }}
                onSearch={(q) => { void handleSearch(q); }}
                searchStateEnabled
                searchDisabled={searchDisabled}
                allowMissingPath={isSave}
                externalSearchActive={searchActive}
                onCloseSearch={() => { void handleCancelSearch(); }}
              />
            </div>
            <div
              ref={sortZoneRef}
              data-kb-zone="topbar-sort"
              onKeyDown={handleTopBarKeyDown}
              style={{ flexShrink: 0, marginLeft: 'auto' }}
            >
              <SortControls
                sortBy={sortBy}
                sortOrder={sortOrder}
                groupingEnabled={groupingEnabled}
                groupingForced={searchActive && searchGroupByDir}
                viewMode={viewMode}
                collapsed={effectiveSortControlsCollapsed}
                autoCollapse={sortControlsAutoCollapse}
                onCollapsedChange={handleSortControlsCollapsedChange}
                onSortByChange={handleSortByChange}
                onSortOrderChange={handleSortOrderChange}
                onGroupingToggle={handleGroupingToggle}
                onViewModeChange={handleViewModeChange}
              />
            </div>
          </div>
          {/* 搜索筛选条（与主窗口共用 SearchFilterBar：两选框 + 条件式
              二级 UI）——搜索态显示；类型选择即重搜，大小/格式确认生效 */}
          {searchActive && (
            <SearchFilterBar
              keyboardCycle={currentPath !== 'trash://'}
              query={searchQuery}
              options={{
                type: searchOptions.type,
                minSize: searchOptions.minSize,
                maxSize: searchOptions.maxSize,
                extensions: searchOptions.extensions,
              }}
              resultCount={files.length}
              limit={pickerEffectiveSearchLimit}
              resultsCapped={pickerEffectiveSearchLimit !== null && files.length >= pickerEffectiveSearchLimit}
              marqueeEnabled={marqueeEnabled}
              nameFilterOnly={currentPath === 'trash://'}
              onTypeChange={(type) => commitSearchOptions({ type })}
              onFilterCommit={(f) => commitSearchOptions({
                type: f.type,
                minSize: f.minSize,
                maxSize: f.maxSize,
                extensions: f.extensions,
              })}
              onClear={() => { void loadPath(currentPath); }}
              onLimitChange={(n) => commitSearchOptions({ limit: n })}
              onLimitRemoved={() => {
                commitSearchOptions({ limit: null });
                showToast(t('search.limit_removed'), 'info');
              }}
              onTimeoutRemoved={() => {
                commitSearchOptions({ timeout: null });
                showToast(t('search.timeout_removed'), 'info');
              }}
            />
          )}
          <div
            ref={fileZoneRef}
            className="picker-filelist"
            data-kb-zone="files"
            tabIndex={-1}
            style={{ outline: 'none' }}
          >
            {/* 搜索态空关键词提示（X8-A 选择器升级：review 3 同款语义——
                进入搜索态即搜索视图，空词不跑后端 find） */}
            {searchActive && searchQuery.trim() === '' && !searchPending && (
              <div
                className="search-enter-hint"
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--md-sys-color-on-surface-variant)',
                  pointerEvents: 'none',
                }}
              >
                <div style={{ textAlign: 'center' }}>
                  <Icon name="search" size={48} />
                  <p style={{ marginTop: '12px', fontSize: '14px' }}>{t('search.enter_query_hint')}</p>
                </div>
              </div>
            )}
            {/* 搜索中覆盖层：大搜索期间文件区清空、中央显示取消入口 */}
            {searchPending && (
              <SearchPendingOverlay onCancel={handleCancelSearch} />
            )}
            <FileList
              files={displayFiles}
              selectedFiles={selected}
              onSelect={handleSelect}
              onNavigate={handleNavigate}
              onSetSelected={handleSetSelected}
              onBackgroundContextMenu={handleBackgroundContextMenu}
              onDeselectAll={() => {
                setSelected(new Set());
                setLastSelectedPath(null);
                setCursorPath(null);
              }}
              viewMode={viewMode}
              iconSize={iconSize}
              filledIcons={filledIcons}
              marqueeEnabled={marqueeEnabled}
              groupingEnabled={groupingEnabled}
              currentPath={currentPath}
              allowBoxFromItems
              disableNativeDrag
              scrollToPath={keyboardScrollPath}
              layoutRef={fileListLayoutRef}
              showPathTitle={searchActive}
              groupByDir={searchActive && searchGroupByDir}
            />
          </div>
        </main>
      </div>

      <PickerFooter
        isSave={isSave}
        selectedCount={selected.size}
        fileName={fileName}
        onFileNameChange={handleFileNameChange}
        onFileNameKeyDown={handleFileNameKeyDown}
        activeFilterId={activeFilterId}
        onFilterChange={handleFilterChange}
        filterLabel={filterLabel}
        filters={config?.filters}
        acceptLabel={config?.acceptLabel}
        canConfirm={isSave ? fileName.trim().length > 0 : selected.size > 0}
        onCancel={cancel}
        onConfirm={confirm}
      />

      {deviceMenu && (
        <ContextMenu
          x={deviceMenu.x}
          y={deviceMenu.y}
          items={deviceMenuItems}
          onClose={() => setDeviceMenu(null)}
        />
      )}
      {gvfsMenu && (
        <ContextMenu
          x={gvfsMenu.x}
          y={gvfsMenu.y}
          items={gvfsMenuItems}
          onClose={() => setGvfsMenu(null)}
        />
      )}
      {/* 保存模式背景右键菜单：仅「新建文件夹」 */}
      {bgMenu && (
        <ContextMenu
          x={bgMenu.x}
          y={bgMenu.y}
          items={bgMenuItems}
          onClose={() => setBgMenu(null)}
        />
      )}
      {/* 保存模式重名冲突：与主窗口复制/移动同款 ConflictDialog
          （operation="save" 时 skip 模式改标「覆盖」）。确认后
          resolvePicker 只回传最终路径：覆盖 = 原名；自动/手动重命名 =
          安全名/编辑名。取消/手动重命名留空 → 只关弹窗留在选择器 */}
      {isSave && saveConflict && (
        <ConflictDialog
          conflicts={[
            {
              entry: {
                path: joinPath(currentPath, saveConflict.name),
                name: saveConflict.name,
              },
              destPath: joinPath(currentPath, saveConflict.name),
              isDir: saveConflict.isDir,
            },
          ]}
          destDir={currentPath}
          existingNames={files.map((f) => f.name)}
          operation="save"
          sourcePath={currentPath}
          onConfirm={(result: ConflictResult) => {
            const conflictName = saveConflict.name;
            if (result.action === 'skip') {
              // 覆盖：按原文件名回传（portal 应用自行处理覆盖写入）
              setSaveConflict(null);
              void window.electron.resolvePicker([joinPath(currentPath, conflictName)]);
              return;
            }
            const renamed = result.renames?.get(conflictName);
            if (!renamed) return; // 手动重命名留空（= 取消此项）：弹窗保持等待输入
            setSaveConflict(null);
            void window.electron.resolvePicker([joinPath(currentPath, renamed)]);
          }}
          onCancel={() => setSaveConflict(null)}
        />
      )}
      {/* 保存模式「新建文件夹」对话框（复用主窗口创建对话框：
          isDir 确认后补尾斜杠，NameInputDialog 冲突校验同主窗口） */}
      {createFolderDialog && (
        <NameInputDialog
          title={t('dialog.create.folder')}
          defaultName={createFolderDialog.defaultName}
          isDir
          existingNames={createFolderDialog.existingNames}
          onConfirm={handleCreateFolderConfirm}
          onCancel={() => setCreateFolderDialog(null)}
        />
      )}
    </div>
  );
};
