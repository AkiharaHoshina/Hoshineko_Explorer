import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { showToast, showProgressToast, updateProgress, finishToast, dismissToast, shortPath } from '../utils/toast';
import { useClipboard } from '../contexts/ClipboardContext';
import { StatusBar } from './StatusBar';
import { FileList } from './FileList';
import { IconButton } from '@akiharahoshina/hoshineko-explorer-ui/icon-button';
import { Icon } from '@akiharahoshina/hoshineko-explorer-ui/icon';
import { Button } from '@akiharahoshina/hoshineko-explorer-ui/button';
import { FileSystemService } from '../services/FileSystemService';
import type { IFile } from '../types/files';
import type { DragClaimResult } from '../types/electron.d';
import type { ObjectDragPayload } from '../utils/objectDrag';
import {
  renameFile,
  trashFiles,
  deleteFilesPermanently,
  buildPermanentDeleteMessage,
  removeTrashItems,
  emptyTrash,
  pasteFiles,
  createDirectory,
  createFile,
  openInDefaultTerminal,
  importFiles,
  openFile,
  OPEN_NO_HANDLER,
  copyToClipboard,
  cutToClipboard,
} from '../utils/fileOperations';

import { Omnibar } from './Omnibar';
import { Dashboard, type PinnedItem } from './Dashboard';
import { SortControls, OMNIBAR_MIN_WIDTH_EXPANDED } from './SortControls';
import { useTopBarWrap } from '../hooks/useTopBarWrap';
import { useAutoSortCollapse } from '../hooks/useAutoSortCollapse';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { useDrag } from '../contexts/DragContext';
import { BACK_HISTORY_LIMIT_MAX, BACK_HISTORY_LIMIT_MIN, type BackButtonKind } from '../contexts/SettingsContext';
import { canNavigateUp } from '../utils/navUp';
import { t } from '../i18n';
import { extractDropPaths, samePathSet } from '../utils/dragDrop';
import { shouldSuppressDrop } from '../utils/nativeDragTracker';
import { isPinReorderDragActive } from '../utils/pinReorderDrag';
import { sortFiles, sortFilesByDir, type SortBy, type SortOrder } from '../utils/fileSort';
import type { ContextMenuItem } from '@akiharahoshina/hoshineko-explorer-ui/context-menu';
import {
  checkConflicts,
  generateSafeName,
  splitNameExt,
  prepareDestParent,
  type ConflictEntry,
  type ConflictResult,
} from '../utils/fileConflict';
import { registerKeyboardZone, setKeyboardCycleMode } from '../utils/focusZones';
import { computeArrowTarget, computeShiftRange, computeAnchorRowSpan, computeCtrlArrowTarget, computeShiftArrowRange, type ListItem } from './FileList/utils';
import {
  trashVirtualToReal,
  realToTrashVirtual,
} from '../utils/trashPath';
import {
  isSearchPath,
  parseSearchPath,
  buildSearchPath,
  type SearchPathFilter,
} from '../utils/searchPath';
import {
  isObjectsPath,
  parseObjectsPath,
  objectsParentPath,
} from '../utils/objectsPath';
import {
  isObjectSearchPath,
  parseObjectSearchPath,
  buildObjectSearchPath,
  objectSearchBasePath,
  type ProcessFilterMode,
  type PidCond,
} from '../utils/objectSearchPath';
import {
  isSettingsPath,
  parseSettingsPath,
  normalizeSettingsPath,
  settingsParentPath,
  type SettingsPinPayload,
} from '../utils/settingsPath';
import { isSettingsSearchPath, parseSettingsSearchPath, buildSettingsSearchPath, settingsSearchBasePath } from '../utils/settingsSearchPath';
import { isSearchSchemaPath } from '../utils/searchSchema';
import { parseSearchLimitStr } from '../utils/searchLimit';
import { SettingsPage } from './settings/SettingsPage';
import { PluginView } from './PluginView';
import { isPluginPath, parsePluginPath } from '../utils/pluginPath';
import type { PluginInfo } from '../types/plugin';
import { SearchFilterBar } from './SearchFilterBar';
import { SearchPendingOverlay } from './SearchPendingOverlay';
import type { ObjectSearchViewInfo } from './ObjectPanel';
import { ObjectSearchFilterBar } from './ObjectSearchFilterBar';

/**
 * 重型视图按需加载（Vite 动态 chunk）：对象面板（3k+ 行 + Sparkline）与
 * 文件预览面板只在对应视图/开关打开时才进入初始 bundle 与运行时。二者
 * 原本 eager import，使每次启动都解析对象面板全部代码；懒加载后首屏只
 * 保留文件浏览必需模块。首次打开对象页/预览会有一次极短的 chunk 加载。
 */
const ObjectPanel = lazy(() => import('./ObjectPanel').then((m) => ({ default: m.ObjectPanel })));
const FilePreviewPanel = lazy(() => import('./FilePreviewPanel').then((m) => ({ default: m.FilePreviewPanel })));

/** 搜索选项（后端 system:search 参数；limit/timeout 为临时值，不入
 *  search:// 虚拟路径——新关键词搜索时随 options 整体重置回默认） */
interface SearchOptions extends SearchPathFilter {
  /** 结果上限（undefined = 设置默认值；null = 无限制） */
  limit?: number | null;
  /** 超时毫秒（undefined = 设置默认值；null = 本次搜索不限时） */
  timeout?: number | null;
}

interface ExplorerTabProps {
    tabId: string;
    isActive: boolean;
    initialPath: string;
    onPathChange: (id: string, path: string) => void;
    onContextMenu: (e: React.MouseEvent, file: IFile | null, selectedFiles?: IFile[]) => void;
    onBgMenuItems: (items: ContextMenuItem[]) => void;
    onOpenWithFile: (file: IFile) => void;
    onPropertiesFile: (file: IFile) => void;
    onOpenTerminalAt: (path: string) => void;
    /**
     * 「定位到所在文件夹」：导航到 file 所在目录并选中该条目。
     * path = 条目绝对路径，name = 条目名（用于滚动定位 + 选中）。
     */
    onRevealFile: (path: string, name: string) => void;
    onCreateDialog: (type: 'file' | 'folder', defaultName: string, existingNames: string[]) => Promise<string | null>;
    onConflictDialog: (conflicts: ConflictEntry[], destDir: string, existingNames: string[], sourcePath?: string, operation?: "move" | "copy") => Promise<ConflictResult>;
    /** M3 确认对话框（替代 window.confirm 系统对话框） */
    onConfirmDialog: (title: string, message: string) => Promise<boolean>;
    /** M3 拖拽动作选择对话框（移动/复制/取消）：仅 dragFileAction === 'ask' 时使用 */
    onDragAction: (title: string, message: string) => Promise<'move' | 'copy' | null>;
    /**
     * 应用内拖拽文件行为（设置 → 文件 → 行为）：
     * `'ask'` 弹移动/复制询问（默认）、`'copy'` 直接复制、`'move'` 直接移动。
     * 忽略 Shift 修饰键；跨应用拖放不走此设置。
     */
    dragFileAction: 'ask' | 'copy' | 'move';
    /** 返回按钮显示项（多选：'up' 返回上级 / 'undo' 撤回） */
    backButtons: BackButtonKind[];
    /** 每标签页浏览记录上限（5–30，仅内存） */
    backHistoryLimit: number;
    showHiddenFiles: boolean;
    iconSize: number;
    viewMode: 'grid' | 'list';
    filledIcons: boolean;
    /** 排序字段（受控：状态由 App 持有，settings.sortBy 持久化，与选择器同步） */
    sortBy: SortBy;
    /** 排序方向（受控：settings.sortOrder 持久化，与选择器同步） */
    sortOrder: SortOrder;
    /** 分组开关（受控：settings.groupingEnabled 持久化，与选择器同步） */
    groupingEnabled: boolean;
    /** 搜索分类开关（受控：settings.searchGroupByDir 持久化）——搜索结果
     *  按同目录分组，组头显示完整目录路径（截断/跑马灯） */
    searchGroupByDir: boolean;
    /** 搜索结果上限（review 29 #6：原始输入字符串，空/无效 = 无限制，
     *  解析见 utils/searchLimit.ts；搜索页内「调整上限」为会话级临时覆盖） */
    searchLimit: string;
    /** 搜索超时时长（秒；同上限，原文字符串） */
    searchTimeout: string;
    /** 修改排序字段（App 写入持久化键，跨窗口同步） */
    onSortByChange: (by: SortBy) => void;
    /** 修改排序方向（App 写入持久化键，跨窗口同步） */
    onSortOrderChange: (order: SortOrder) => void;
    /** 切换分组开关（App 写入持久化键，跨窗口同步） */
    onGroupingToggle: () => void;
    /** 切换视图模式（App 写入持久化键 settings.viewMode，跨窗口同步；
     *  与设置对话框的网格/列表按钮同源） */
    onViewModeChange: (mode: 'grid' | 'list') => void;
    /** 右上角排序/分组控件组是否折叠（受控：App 持有
     *  settings.sortControlsCollapsed，与选择器/保存器同步） */
    sortControlsCollapsed: boolean;
    /**
     * 地址栏按钮自动收缩（受控：App 持有 settings.sortControlsAutoCollapse，
     * 与选择器/保存器同步）——开启时隐藏手动切换入口，控件组按窗口
     * 宽度自动折叠/展开（useAutoSortCollapse），手动折叠值被忽略。
     */
    sortControlsAutoCollapse: boolean;
    /** 切换控件组折叠（App 写入持久化键，跨窗口同步） */
    onSortControlsCollapsedChange: (collapsed: boolean) => void;
    /** 走势图时间范围（秒，App 持 settings.sparklineWindowSeconds）——
     *  Object Panel 实例页走势图历史窗口，点数按采样间隔派生 */
    sparklineWindowSeconds: number;
    refreshSignal: number;
    scrollToFileName?: string;
    onScrollToComplete?: () => void;
    onMountDevice?: (devicePath: string) => Promise<{ success: boolean; mountpoint?: string; error?: string }>;
    /** 卸载块设备（Object Panel 存储类动作，App useDeviceActions） */
    onUnmountDevice?: (devicePath: string) => Promise<unknown>;
    /** 弹出磁盘（Object Panel 存储类动作，App useDeviceActions） */
    onEjectDevice?: (devicePath: string) => Promise<unknown>;
    /** 终止进程（Object Panel 进程类，App useProcessActions；L2 确认） */
    onTerminateProcess?: (pid: number, name: string, signal: 'TERM' | 'KILL') => void;
    /** 调整进程 nice（Object Panel 进程类，App useProcessActions；L1；
     *  onDone 回报结果——跨用户进程「解锁」写入后经它置解锁态） */
    onNiceProcess?: (pid: number, name: string, nice: number, onDone?: (ok: boolean) => void) => void;
    onUnlockPrivileged?: (onDone?: (ok: boolean) => void) => void;
    /** 右键菜单固定对象投影（host = Places / 仪表盘；App pinObjectProjection 接线） */
    onPinObject?: (host: 'sidebar' | 'dashboard', obj: ObjectDragPayload) => void;
    /** 设置根页卡片右键菜单固定分类（host = Places / 仪表盘；
     *  App pinSettingsItem 接线——与对象投影同款导航别名） */
    onPinSettings?: (host: 'sidebar' | 'dashboard', payload: SettingsPinPayload) => void;
    /**
     * 搜索态地址栏右键菜单回调（review 18 定案）：经 Omnibar 搜索态
     * onContextMenu 上报（App 按 isSearchSchemaPath 守卫后弹「复制地址/
     * 固定到侧边栏」菜单）。可选——未提供时无菜单。
     */
    onSearchContextMenu?: (e: React.MouseEvent) => void;
    /** 批量终止进程（多选；App useProcessActions 承担确认与汇总） */
    onBatchTerminate?: (pids: number[], example: string, signal: 'TERM' | 'KILL') => void;
    /** 批量调整进程 nice（多选预设档；App 承担汇总 toast） */
    onBatchNice?: (pids: number[], nice: number) => void;
    /** 主页类卡片顺序（类 id 数组） */
    objectClassOrder: string[];
    /** 类卡片拖拽换序后的新顺序 */
    onObjectClassOrderChange: (order: string[]) => void;
    /** 对象面板温度告警阈值（°C） */
    alertTempC: number;
    /** 对象面板磁盘使用告警阈值（%） */
    alertDiskPct: number;
    /** 对象面板搜索历史（最近搜索词；App 持久化） */
    objectSearchHistory: string[];
    /** 记录对象搜索词（App 去重 + 上限） */
    onObjectSearchRecord?: (query: string) => void;
    /** 清空对象搜索历史 */
    onObjectSearchHistoryClear: () => void;
    /** 文件搜索历史（{dir, query}；App 持久化） */
    fileSearchHistory: { dir: string; query: string }[];
    /** 记录文件搜索（App 去重 + 上限） */
    onFileSearchRecord?: (dir: string, query: string) => void;
    /** 清空文件搜索历史 */
    onFileSearchHistoryClear: () => void;
    /** 设置搜索历史（最近搜索词；App 持久化——与文件/对象历史分离，
     *  设置主页根页浏览态显示词条行，对象面板同款样式） */
    settingsSearchHistory: string[];
    /** 记录设置搜索词（App 去重 + 上限） */
    onSettingsSearchRecord?: (query: string) => void;
    /** 清空设置搜索历史 */
    onSettingsSearchHistoryClear: () => void;
    /** 最近搜索 UI 展示条数（0 = 不显示；设置 → 外观） */
    searchRecentCount: number;
    /** 插件列表（路由 `plugin://` 用） */
    plugins: PluginInfo[];
    /** 网络接口 up/down（Object Panel 网络类，App useProcessActions；down L2 确认） */
    onNetworkToggle?: (iface: string, up: boolean) => void;
    marqueeEnabled: boolean;
    /** 拖到本标签页的内部文件请求（来自 TabBar），消费后需回调 onPendingDropHandled */
    /**
     * 待执行的内部拖放请求（拖到标签页或侧边栏条目）。
     * targetPath 仅侧边栏落点携带：目标不是当前目录，
     * 消费时需先拉取目标目录列表；不带时目标 = 当前目录（标签页落点）。
     */
    pendingDrop?: {
      files: IFile[];
      operation: "move" | "copy";
      sourcePath: string;
      targetPath?: string;
    } | null;
    onPendingDropHandled?: () => void;
    /**
     * 仪表盘固定项列表（受控：状态由 App 持有，与右键菜单「固定到仪表盘」
     * 共享，透传给 Dashboard）。
     */
    dashboardPinned: PinnedItem[];
    /** 追加仪表盘固定项（Dashboard 的文件管理器选择流程使用） */
    onDashboardPinItem: (name: string, path: string, isDir: boolean) => void;
    /** 按索引移除仪表盘固定项（Dashboard 悬停关闭按钮使用） */
    onDashboardRemovePin: (index: number) => void;
    /** 仪表盘固定项拖拽排序（把 from 位置的条目移到 to 位置） */
    onDashboardReorderPin: (fromIndex: number, toIndex: number) => void;
    /** 对象投影落点（阴影投影：Object Panel 实例行 → 仪表盘固定网格） */
    onDashboardPinObject?: (obj: ObjectDragPayload) => void;
    /** 固定区互拖（侧边栏 ⇄ 仪表盘；App movePinnedAcross 接线） */
    onMovePinAcross?: (from: 'sidebar' | 'dashboard', index: number, to: 'sidebar' | 'dashboard', insertAt?: number) => void;
    /** 是否显示主页（/home）子区域的存储占用（设置项，默认关闭） */
    showHomeStorageUsage: boolean;
    /** 文件预览开关（设置项 settings.filePreview，默认关闭） */
    filePreviewEnabled: boolean;
    /** 预览区宽度（百分比，settings.previewWidth 持久化，跨窗口同步） */
    previewWidth: number;
    /** 修改预览区宽度（拖动分隔条时由 App 写入持久化键） */
    onPreviewWidthChange: (width: number) => void;
    /** 启动定位提示要弹属性对话框的条目路径（FileManager1 ShowItemProperties） */
    pendingPropertiesPath?: string;
    /** 属性对话框已弹出（消费提示） */
    onPropertiesComplete?: () => void;
    /** 内置终端是否打开：打开且预览面板可见时，内容行向下延伸 24px 越过
     *  状态栏——预览/文件区底贴紧终端标题栏，状态栏（「N 个项目」）
     *  叠在预览底部边缘之上、终端标题栏正上方；终端关闭时布局不变 */
    terminalOpen?: boolean;
}

export function ExplorerTab({ tabId, isActive, initialPath, onPathChange, onContextMenu, onBgMenuItems, onOpenWithFile, onPropertiesFile, onOpenTerminalAt, onRevealFile, onCreateDialog, onConflictDialog, onConfirmDialog, onDragAction, dragFileAction, backButtons, backHistoryLimit, showHiddenFiles, iconSize, viewMode, filledIcons, sortBy, sortOrder, groupingEnabled, searchGroupByDir, searchLimit, searchTimeout, onSortByChange, onSortOrderChange, onGroupingToggle, onViewModeChange, sortControlsCollapsed, sortControlsAutoCollapse, onSortControlsCollapsedChange, sparklineWindowSeconds, refreshSignal, scrollToFileName, onScrollToComplete, onMountDevice, onUnmountDevice, onEjectDevice, onTerminateProcess, onNiceProcess, onUnlockPrivileged, onPinObject, onPinSettings, onSearchContextMenu, onBatchTerminate, onBatchNice, objectClassOrder, onObjectClassOrderChange, alertTempC, alertDiskPct, objectSearchHistory, onObjectSearchRecord, onObjectSearchHistoryClear, fileSearchHistory, onFileSearchRecord, onFileSearchHistoryClear, settingsSearchHistory, onSettingsSearchRecord, onSettingsSearchHistoryClear, searchRecentCount, plugins, onNetworkToggle, marqueeEnabled, pendingDrop, onPendingDropHandled, dashboardPinned, onDashboardPinItem, onDashboardRemovePin, onDashboardReorderPin, onDashboardPinObject, onMovePinAcross, showHomeStorageUsage, filePreviewEnabled, previewWidth, onPreviewWidthChange, pendingPropertiesPath, onPropertiesComplete, terminalOpen = false }: ExplorerTabProps) {
  const [currentPath, setCurrentPath] = useState(initialPath);
  /**
   * 本标签页的浏览历史（v3.0.1040）：仅内存，关闭标签页即销毁（不持久化）。
   * `index` 指向当前页在栈中的位置；撤回 = 后退到 index-1 并导航，
   * 导航后下方的 currentPath effect 发现栈顶已是该路径 → 不重复入栈。
   */
  const [tabHistory, setTabHistory] = useState<{ stack: string[]; index: number }>({
    stack: [],
    index: -1,
  });
  /** 浏览记录上限（设置值夹取到 5–30；非法值回落默认 10） */
  const historyLimit = Math.min(
    BACK_HISTORY_LIMIT_MAX,
    Math.max(BACK_HISTORY_LIMIT_MIN, Math.round(backHistoryLimit) || 10),
  );

  // 所有导航（地址栏/侧边栏/双击/面包屑/外部 initialPath）最终都会更新
  // currentPath——在此统一入栈；同路径连续不入栈（撤回/上级跳转后回落到
  // 栈顶时同样命中该判断，不会把跳转当成新记录）。
  useEffect(() => {
    if (!currentPath) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 导航历史的同步入口
    setTabHistory((h) => {
      if (h.stack[h.index] === currentPath) return h;
      const stack = h.stack.slice(0, h.index + 1);
      stack.push(currentPath);
      while (stack.length > historyLimit) stack.shift();
      return { stack, index: stack.length - 1 };
    });
  }, [currentPath, historyLimit]);

  // 上限调小时立即截断现有历史（保留最近 historyLimit 条）
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 同步设置变更
    setTabHistory((h) => {
      if (h.stack.length <= historyLimit) return h;
      const drop = h.stack.length - historyLimit;
      return { stack: h.stack.slice(drop), index: Math.max(0, h.index - drop) };
    });
  }, [historyLimit]);

  const [files, setFiles] = useState<IFile[]>([]);
  const [hoveredFile, setHoveredFile] = useState<IFile | null>(null);
  /** 回收站 files 目录真实路径（异步获取；混合路径模型下地址栏虚拟显示、
   *  内部仍用真实路径做文件操作——见 loadPath 与 displayPath） */
  const [trashRoot, setTrashRoot] = useState<string | null>(null);
  /** trashRoot 最新值引用：loadPath 可能在 trashRoot 异步到达前被调用 */
  const trashRootRef = useRef<string | null>(null);
  // eslint-disable-next-line react-hooks/refs -- 渲染期同步 ref 供稳定回调读取
  trashRootRef.current = trashRoot;
  const suppressWatchRef = useRef(false);
  const loadPathTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 指向最新的 loadPath，避免在其自身的 setTimeout 回调中提前引用（react-hooks/immutability） */
  const loadPathRef = useRef<((path: string, showDelayedToast?: boolean) => Promise<void>) | null>(null);
  const pendingReloadRef = useRef(false);
  const mountMapVersionRef = useRef<string | null>(null);
  const loadingPathRef = useRef<string | null>(null);
  const lastNavRef = useRef<{ path: string; time: number } | null>(null);
  const { copy, cut, clipboard, clear: clearClipboard } = useClipboard();
  const { getDragState } = useDrag();

  // Track recents
  const [, setRecentFiles] = useLocalStorage<IFile[]>('dashboard.recent', []);

  const addToRecents = useCallback((path: string) => {
    if (path === 'app://dashboard') return;

    const name = path.split('/').pop() || path;
    const newItem: IFile = {
      name,
      path,
      isDirectory: true,
      size: 0,
      mtime: new Date(),
      mime: null
    };

    setRecentFiles(prev => {
      const filtered = prev.filter(f => f.path !== path);
      return [newItem, ...filtered].slice(0, 20); // Keep last 20
    });
  }, [setRecentFiles]);

  // Search State
  const currentPathRef = useRef(currentPath);
  // eslint-disable-next-line react-hooks/refs -- keep ref in sync for stable callbacks during render
  currentPathRef.current = currentPath;

  /**
   * 进入搜索会话前的浏览 url（搜索状态显式退出的回退目标，B3/C7 定案）：
   * 只在 currentPath 为**非搜索 schema** 时更新——搜索态内改 query/筛选
   * 重搜（currentPath 仍为 search://）不覆盖本记录（边界 1 定案：修改
   * 状态前检查是否是 search schema，是就 no-op）。渲染期同步（官方
   * adjusting-state-during-render 模式，与 prevPathForReset 同款）。初始
   * 为空（如新标签页直接打开搜索路径）时退出回落家目录。
   */
  const [lastBrowsePath, setLastBrowsePath] = useState('');
  if (
    !isSearchSchemaPath(currentPath) &&
    lastBrowsePath !== currentPath
  ) {
    setLastBrowsePath(currentPath);
  }

  const lastToastKeyRef = useRef('');

  const [searchActive, setSearchActive] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  /** 对象面板内搜索关键词（'' = 无搜索；地址栏在 objects:// 根/类页
   *  发起，ObjectPanel 过滤渲染；实例页入口 toast 拦截不进词） */
  const [objectSearchQuery, setObjectSearchQuery] = useState('');
  /** 对象搜索视图信息（ObjectPanel 上报：计数 + 根页类表——review 7 #5
   *  布局抽离，ObjectSearchFilterBar 在面板外渲染需要这些数据） */
  const [objectSearchInfo, setObjectSearchInfo] = useState<ObjectSearchViewInfo | null>(null);
  /**
   * 搜索高级过滤（type/minSize/maxSize/extensions 与后端 system:search
   * 参数一一对应；limit 为临时上限——search:// 虚拟路径不携带 limit，
   * 仅在本搜索会话内生效，新关键词搜索重置回默认值）
   */
  const [searchOptions, setSearchOptions] = useState<SearchOptions>({});
  // 最新值引用：搜索过滤控件/右键菜单的稳定回调里读取，避免闭包陈旧
  const searchQueryRef = useRef('');
  const searchOptionsRef = useRef<SearchOptions>({});
  const searchActiveRef = useRef(false);
  /**
   * 回车执行搜索后的落点标记（review 19 决策 4）：handleSearch 文件分支
   * 置位，下方 effect 在搜索结果提交到 DOM 后消费（选中首结果 + 聚焦
   * 文件区容器）。ref 而非 state——消费不触发级联渲染（set-state-in-effect
   * 规则禁止 effect 内同步 setState），effect 靠 files/searchActive 变化触发。
   */
  const focusAfterSearchRef = useRef(false);
  // eslint-disable-next-line react-hooks/refs -- 渲染期间同步 ref 供稳定回调读取
  searchQueryRef.current = searchQuery;
  // eslint-disable-next-line react-hooks/refs -- 渲染期间同步 ref 供稳定回调读取
  searchOptionsRef.current = searchOptions;
  // eslint-disable-next-line react-hooks/refs -- 渲染期间同步 ref 供稳定回调读取（落点轮询重试期间检查「仍在搜索态」）
  searchActiveRef.current = searchActive;

  /**
   * 搜索分类生效态（三处同源：分类开关强制锁定、按目录聚簇排序、
   * 分组渲染）：搜索中 + 「搜索结果按所在目录分类」开启，且不在回收站
   * ——回收站搜索是按名称过滤虚拟目录，条目所在目录统一为 Trash/files，
   * 无按目录分类语义，不做分组锁定与聚簇（否则开关被锁且组头误导）。
   */
  const searchGroupActive = searchActive && searchGroupByDir && currentPath !== 'trash://';

  /**
   * 生效结果上限：搜索页「调整上限」的临时值优先，否则设置项默认值
   * （settings.searchLimit）；设置值越界/非法时回落内置默认。
   * baseSearchLimit 为净化后的设置默认值——runSearch 把它透传给后端
   * （后端 limit sanitize 兜底，但默认值不传后端就永远用 200）。
   */
  /**
   * 生效结果上限：搜索页「调整上限」的临时值优先，否则设置项默认值
   * （settings.searchLimit；null = 无限制）。baseSearchLimit 为净化后的
   * 设置默认值——runSearch 把它透传给后端（否则后端回落 200，设置不生效）。
   */
  const baseSearchLimit = useMemo<number | null>(() => {
    // review 29 #6：原始字符串解析（空/无效 = 无限制；有效钳到 100000）
    return parseSearchLimitStr(searchLimit);
  }, [searchLimit]);
  const effectiveSearchLimit = useMemo<number | null>(() => {
    if (searchOptions.limit === null) return null;
    return searchOptions.limit ?? baseSearchLimit;
  }, [searchOptions.limit, baseSearchLimit]);

  /** 净化后的搜索超时设置（秒；review 29 #6：原始字符串解析——
   *  空/无效 = 不限时；有效钳到 100000，与上限同语义） */
  const baseSearchTimeoutSec = useMemo<number | null>(() => {
    return parseSearchLimitStr(searchTimeout);
  }, [searchTimeout]);

  /** 搜索进行中（大搜索：文件区显示「搜索中 + 取消」覆盖层） */
  const [searchPending, setSearchPending] = useState(false);

  /**
   * 搜索执行体（handleSearch 与 search:// loadPath 分支共用）：
   * **乐观切换**——发起时立即把 currentPath 改写为 search:// 虚拟路径并
   * 上报标签页（搜索中地址栏/标签页即为搜索身份）、清空文件区并显示
   * 「搜索中 + 取消搜索」覆盖层；成功后填充结果。回收站是虚拟目录，
   * 无 system:search，仅按名称过滤（即时完成，不走乐观/覆盖层）。
   * 取消（用户按钮）→ 取消后端 + 丢弃结果 + 复原发起目录；
   * 超时 → 后端自动取消 + 弹通知 + 复原发起目录；
   * 硬错误 → 弹失败通知 + 复原发起目录。
   * 并发守卫：连续提交（快速点筛选/上限）时旧请求的迟到结果必须
   * 丢弃——按发起序号比对，非最新请求不回写状态（否则后提交的筛选
   * 被先发起但后返回的结果覆盖）。
   */
  const searchSeqRef = useRef(0);

  const runSearch = useCallback(async (
    dir: string,
    query: string,
    options: SearchOptions,
  ): Promise<void> => {
    const seq = ++searchSeqRef.current;
    setSearchActive(true);
    setSearchQuery(query);
    setSearchOptions(options);
    // 搜索中状态由文件区覆盖层呈现（无弹出通知——用户要求）
    try {
      if (dir === 'trash://') {
        // 回收站是虚拟目录，无法走 system:search；直接按名称过滤当前列表。
        // 空关键词（进入搜索态即触发）：与文件区同语义——空结果 + 提示
        const q = query.trim().toLowerCase();
        if (q === '') {
          setFiles([]);
          return;
        }
        const trashList = await FileSystemService.listTrash();
        if (searchSeqRef.current !== seq) return; // 过期请求：丢弃
        setFiles(trashList.filter((f) => f.name.toLowerCase().includes(q)));
        return;
      }
      if (window.electron && window.electron.search) {
        // ── 乐观切换：搜索身份立即写入标签页路径（不含临时 limit/timeout），
        //    文件区清空 + 搜索中覆盖层——地址栏/标签页不再停留在发起目录
        const searchPath = buildSearchPath(dir, query, {
          type: options.type,
          minSize: options.minSize,
          maxSize: options.maxSize,
          extensions: options.extensions,
        });
        loadingPathRef.current = searchPath;
        setCurrentPath(searchPath);
        onPathChange(tabId, searchPath);
        setFiles([]);
        setSearchPending(true);
        // 空关键词（进入搜索态即触发，review 3 定案）：不跑后端 find
        // （"find *" 无意义），直接空结果——搜索视图照常呈现（筛选条 +
        // 「输入关键词开始检索」提示），状态不卡在浏览/搜索之间
        if (query.trim() === '') {
          setSearchPending(false);
          return;
        }
        // 临时上限未指定时透传设置默认上限（null = 无限制）；
        // 超时 null = 本次搜索不限时（设置默认或临时移除均可为 null）
        const sendOptions: SearchOptions = options.limit === undefined
          ? { ...options, limit: baseSearchLimit }
          : options;
        const timeoutMs = options.timeout === null
          ? null
          : (options.timeout !== undefined
            ? options.timeout
            : (baseSearchTimeoutSec === null ? null : baseSearchTimeoutSec * 1000));
        const { results, partial, cancelled, reason, error } = await window.electron.search(dir, query, { ...sendOptions, timeoutMs });
        if (searchSeqRef.current !== seq) return; // 过期请求：丢弃
        if (cancelled) {
          setSearchPending(false);
          if (reason === 'timeout') {
            // 超时自动取消：通知并复原到发起搜索的目录
            showToast(t('search.timeout_notice'), 'warning');
            await loadPathRef.current?.(dir);
          }
          // reason 'cancelled'：取消按钮已复原视图，静默丢弃
          return;
        }
        if (error) {
          setSearchPending(false);
          showToast(t('error.search_failed', error), 'error');
          await loadPathRef.current?.(dir);
          return;
        }
        setSearchPending(false);
        setFiles(results);
        // 部分内容缺失（权限不足等）：通知提示（find 继续返回可访问部分）
        if (partial) {
          showToast(t('search.partial_notice'), 'warning');
        }
      } else {
        throw new Error(t('error.unknown'));
      }
    } catch (e) {
      if (searchSeqRef.current !== seq) return; // 过期请求：丢弃
      setSearchPending(false);
      console.error(e);
      showToast(t('error.search_failed', (e as Error)?.message || String(e) || t('error.unknown')), 'error');
      // 搜索失败/后端不可用：复位搜索态并重载基准目录，恢复到普通
      // 浏览视图——否则文件区仍是旧内容，右上角分类开关却被搜索态锁定
      await loadPathRef.current?.(dir);
    }
  }, [onPathChange, tabId, baseSearchLimit, baseSearchTimeoutSec]);

  /** 取消进行中的搜索（覆盖层按钮）：后端 kill + 丢弃结果 + 复原发起目录 */
  const handleCancelSearch = useCallback(() => {
    searchSeqRef.current++; // 丢弃迟到结果
    void window.electron.cancelSearch?.();
    setSearchPending(false);
    const parsed = isSearchPath(currentPath) ? parseSearchPath(currentPath) : null;
    const dir = parsed ? parsed.dir : currentPath;
    void loadPathRef.current?.(dir, true);
  }, [currentPath]);

  /**
   * 搜索状态显式退出（Omnibar 搜索态 Esc/关闭按钮，B3 定案）：
   * 取消在途搜索、导航回**进入搜索会话前的 url**（lastBrowsePath，
   * search url 一并清除，tab 标题/地址栏/文件区随 loadPath 同步还原）。
   * 回退记录仍是搜索 url（异常锁死）或从未有浏览路径 → 回落家目录
   * （C7）。未执行的搜索模式/回收站名称过滤：currentPath 本就不是
   * 搜索 schema，重载当前路径即复位搜索态回浏览视图。
   */
  const handleCloseSearch = useCallback(async () => {
    searchSeqRef.current++; // 丢弃迟到结果
    void window.electron.cancelSearch?.();
    setSearchPending(false);
    if (isSearchSchemaPath(currentPath)) {
      if (lastBrowsePath && !isSearchSchemaPath(lastBrowsePath)) {
        await loadPathRef.current?.(lastBrowsePath, true);
      } else {
        const home = await window.electron.getHomePath().catch(() => '/');
        await loadPathRef.current?.(home, true);
      }
      return;
    }
    await loadPathRef.current?.(currentPath, true);
  }, [currentPath, lastBrowsePath]);

  /**
   * 对象搜索筛选 chips 的 url 驱动切换（review 4 定案：筛选条件是
   * objectsearch:// url 的一部分——先改条件再输词、条件保持，chips
   * 勾选态由 nc/nk 段承载而非本地状态）。切换 = 重写当前 objectsearch
   * 路径（纯客户端过滤，不发起搜索）。
   */
  const handleToggleClassFilter = useCallback((id: string) => {
    const s = isObjectSearchPath(currentPathRef.current) ? parseObjectSearchPath(currentPathRef.current) : null;
    if (!s) return;
    const next = s.excludedClasses.includes(id)
      ? s.excludedClasses.filter((x) => x !== id)
      : [...s.excludedClasses, id];
    void loadPathRef.current?.(buildObjectSearchPath(s.className, s.query, {
      excludedClasses: next,
      excludedKinds: s.excludedKinds,
      filterMode: s.filterMode,
      pidConds: s.pidConds,
    }));
  }, []);

  /** 存储类状态分类 chip 切换（同 url 驱动语义，nk 段） */
  const handleToggleStorageKind = useCallback((kind: 'mounted' | 'device' | 'other') => {
    const s = isObjectSearchPath(currentPathRef.current) ? parseObjectSearchPath(currentPathRef.current) : null;
    if (!s) return;
    const next = s.excludedKinds.includes(kind)
      ? s.excludedKinds.filter((x) => x !== kind)
      : [...s.excludedKinds, kind];
    void loadPathRef.current?.(buildObjectSearchPath(s.className, s.query, {
      excludedClasses: s.excludedClasses,
      excludedKinds: next,
      filterMode: s.filterMode,
      pidConds: s.pidConds,
    }));
  }, []);

  /**
   * 进程类筛选组 1 模式切换（review 6/7 定案：fm 段，url 驱动）——
   * **互斥**：选组 1 清空组 2（pc 段）；单选组始终有一个模式（点击已
   * 选中项不派发事件——segmented 内部语义，见 md/index.ts 文档）。
   */
  const handleFilterModeChange = useCallback((mode: ProcessFilterMode) => {
    const s = isObjectSearchPath(currentPathRef.current) ? parseObjectSearchPath(currentPathRef.current) : null;
    if (!s) return;
    void loadPathRef.current?.(buildObjectSearchPath(s.className, s.query, {
      excludedClasses: s.excludedClasses,
      excludedKinds: s.excludedKinds,
      filterMode: mode,
      pidConds: [],
    }));
  }, []);

  /**
   * 进程类筛选组 2 PID 条件切换（review 6/7 定案：pc 段，多选 OR 组合，
   * url 驱动）——**互斥**：选组 2 清空组 1（fm 段）；组 2 全取消回落
   * 组 1 默认「cmdline 包含」（**始终有一个筛选条件**，review 7 #2——
   * url 不带 fm/pc 段即默认语义）。
   */
  const handlePidCondChange = useCallback((cond: PidCond, active: boolean) => {
    const s = isObjectSearchPath(currentPathRef.current) ? parseObjectSearchPath(currentPathRef.current) : null;
    if (!s) return;
    const next = active
      ? (s.pidConds.includes(cond) ? s.pidConds : [...s.pidConds, cond])
      : s.pidConds.filter((x) => x !== cond);
    void loadPathRef.current?.(buildObjectSearchPath(s.className, s.query, {
      excludedClasses: s.excludedClasses,
      excludedKinds: s.excludedKinds,
      filterMode: null,
      pidConds: next,
    }));
  }, []);

  /** 搜索结果站焦点（review 19 第二循环 search-results / 回车落点）：
   *  清掉浏览态残留选中后按文件区 Tab 停靠同款语义落焦点（无选中选
   *  第一个可见、有则保持）。声明提前于 handleSearch（回车落点回调经
   *  ref 读取，赋值在 filesZoneFocusRef 之后） */
  const searchResultsFocusRef = useRef<() => void>(() => {});

  /**
   * 发起搜索（地址栏搜索 / 右键菜单重搜）。对象面板内走 B 方案语义：
   * 根页跨类搜、类页类内搜（经 objectSearchQuery 交给 ObjectPanel 过滤，
   * 纯客户端即时完成）；实例页提示不可搜索、不发起任何搜索。文件搜索
   * 基准目录 = 当前真实目录，search:// 视图下取虚拟路径内记录的发起
   * 目录（连续搜索不叠加虚拟路径）。
   */
  const handleSearch = useCallback(async (query: string, options: SearchOptions = {}) => {
    // 设置页内搜索（与对象面板 B 方案同款）：根页跨类搜、分类页/子页
    // 类内搜（限定该分类）——导航到 settingssearch:// 虚拟路径，内容由
    // SettingsPage 搜索视图渲染（纯客户端即时完成）
    if (isSettingsPath(currentPath) || isSettingsSearchPath(currentPath)) {
      const cur = isSettingsSearchPath(currentPath) ? parseSettingsSearchPath(currentPath) : null;
      const from = isSettingsPath(currentPath) ? parseSettingsPath(currentPath) : null;
      const cat = (cur?.cat ?? from?.cat) ?? null;
      loadPathRef.current?.(buildSettingsSearchPath(cat, query));
      // 记录设置搜索历史（与对象/文件历史分离；空词进入搜索态不记录）
      if (query.trim() !== '') onSettingsSearchRecord?.(query);
      // review 19 决策 4 变体（review 3.30 修复）：回车执行搜索后焦点落
      // **结果容器**而非第一项命中行——聚焦命中行会因键盘模态触发
      // :focus-visible 白框（设置搜索视图同步渲染、150ms 落点必然命中
      // 第一行；对象面板因枚举异步落空回容器才无此现象）。首次方向键
      // 由容器 onKeyDown 落第一行；守卫仍在搜索态（Esc 退出后不再落点）
      if (query.trim() !== '') {
        setTimeout(() => {
          const results = document.querySelector<HTMLElement>('.settings-page .object-search-results');
          if (!results) return;
          results.focus();
        }, 150);
      }
      return;
    }
    if (isObjectsPath(currentPath) || isObjectSearchPath(currentPath)) {
      const op = isObjectsPath(currentPath)
        ? parseObjectsPath(currentPath)
        : (() => {
          const s = parseObjectSearchPath(currentPath);
          return s ? { className: s.className, instanceId: null } : null;
        })();
      if (op && op.instanceId !== null) {
        showToast(t('objects.search_in_object_denied'), 'info');
        return;
      }
      // 导航到 objectsearch:// 虚拟路径（地址栏/标签标题/面包屑获得
      // 搜索形态；loadPath 内解析并置搜索态——经 loadPathRef 防前向引用）。
      // 筛选条件由 url 承载（review 4/7）：沿用当前 objectsearch 的
      // nc/nk/fm/pc（先改条件再输词、条件保持）
      const cur = isObjectSearchPath(currentPath) ? parseObjectSearchPath(currentPath) : null;
      loadPathRef.current?.(buildObjectSearchPath(op?.className ?? null, query, {
        excludedClasses: cur?.excludedClasses ?? [],
        excludedKinds: cur?.excludedKinds ?? [],
        filterMode: cur?.filterMode ?? null,
        pidConds: cur?.pidConds ?? [],
      }));
      // 记录搜索历史（根页/类页搜索词共用一条历史；空词进入搜索态不记录）
      if (query.trim() !== '') onObjectSearchRecord?.(query);
      // review 19 决策 4：回车执行搜索后焦点落结果第一项（根页命中行 /
      // 类页列表容器——对象面板渲染为异步导航，延时聚焦；**守卫仍在
      // 搜索态**——若用户已退出搜索（Esc 等），不再落点（否则迟到
      // 落点会把焦点从地址栏等偷到卡片上，实测 95a 踩中））
      if (query.trim() !== '') {
        setTimeout(() => {
          if (!document.querySelector('.object-search-filter-bar')) return;
          const first = document.querySelector<HTMLElement>('.object-panel [data-obj-nav]');
          if (first) { first.focus(); return; }
          document.querySelector<HTMLElement>('.object-list-virtual, .object-list')?.focus();
        }, 150);
      }
      return;
    }
    const parsed = isSearchPath(currentPath) ? parseSearchPath(currentPath) : null;
    const dir = parsed ? parsed.dir : currentPath;
    // 记录文件搜索历史（按目录+关键词去重；仅记录用户发起的搜索——
    // 筛选变化/路径恢复不记录；空词进入搜索态不记录）
    if (query.trim() !== '') onFileSearchRecord?.(dir, query);
    await runSearch(dir, query, options);
    // review 19 决策 4：回车执行搜索后焦点落结果第一项（文件区）——
    // 置位落点标记，由下方 effect 在搜索结果**提交到 DOM 后**执行
    // （setTimeout 0 与 React 调度竞态——结果提交可能在计时器之后，
    // 落点回调先于渲染执行、无条目可选中，实测 96d 踩中）
    if (query.trim() !== '') {
      focusAfterSearchRef.current = true;
    }
  }, [currentPath, runSearch, onObjectSearchRecord, onFileSearchRecord, onSettingsSearchRecord]);

  /**
   * 提交筛选变化并重搜（文件类型/二级筛选/临时上限三路共用）：
   * 合并进已生效选项（limit 等未被本次提交覆盖的字段保留），
   * 基准目录同 handleSearch。
   */
  const commitSearchOptions = useCallback((next: Partial<SearchOptions>) => {
    const parsed = isSearchPath(currentPath) ? parseSearchPath(currentPath) : null;
    const dir = parsed ? parsed.dir : (isObjectsPath(currentPath) ? '/' : currentPath);
    void runSearch(dir, searchQueryRef.current, { ...searchOptionsRef.current, ...next });
  }, [currentPath, runSearch]);

  const loadPath = useCallback(async (path: string, showDelayedToast = false) => {
    setSearchActive(false); // Reset search
    setSearchQuery('');
    setObjectSearchQuery(''); // Reset object search（导航离开/进实例页即退出搜索态）

    // 仪表盘别名：地址栏/设置输入的 dashboard:// 与内部 app://dashboard 等价
    if (path === 'dashboard://') path = 'app://dashboard';

    // search:// 虚拟路径：解析并恢复搜索结果（切换标签页重激活/刷新/
    // 地址栏手输同语法均可进入）。解析失败视为非法路径，直接报错。
    if (isSearchPath(path)) {
      const parsed = parseSearchPath(path);
      if (!parsed) {
        showToast(t('error.cannot_open_dir', path), 'error');
        return;
      }
      await runSearch(parsed.dir, parsed.query, { ...parsed.filter });
      return;
    }

    // objects:// 虚拟路径（Object Panel）：内容由 ObjectPanel 组件渲染，
    // 这里只登记标签页身份/路径（面包屑/守卫同 search:// 语义）。
    if (isObjectsPath(path)) {
      loadingPathRef.current = path;
      setCurrentPath(path);
      onPathChange(tabId, path);
      return;
    }

    // settings:// 虚拟路径（review 26 设置页）：归一化后登记标签页身份
    // （未登记段回落根页），内容由 SettingsPage 渲染——与 objects://
    // 同语义，无文件系统操作。
    if (isSettingsPath(path)) {
      const normalized = normalizeSettingsPath(path);
      loadingPathRef.current = normalized;
      setCurrentPath(normalized);
      onPathChange(tabId, normalized);
      return;
    }

    // plugin:// 虚拟路径（插件视图）：与 objects:// 同语义，内容由
    // PluginView 渲染；非法形态报错。
    if (isPluginPath(path)) {
      if (!parsePluginPath(path)) {
        showToast(t('error.cannot_open_dir', path), 'error');
        return;
      }
      loadingPathRef.current = path;
      setCurrentPath(path);
      onPathChange(tabId, path);
      return;
    }

    // settingssearch:// 虚拟路径（设置搜索的地址栏形态）：解析后登记
    // 标签页身份，内容由 SettingsPage 搜索视图渲染；非法形态报错。
    // 刷新/标签页重激活/地址栏手输同语法均可恢复搜索（对象搜索同款）。
    if (isSettingsSearchPath(path)) {
      if (!parseSettingsSearchPath(path)) {
        showToast(t('error.cannot_open_dir', path), 'error');
        return;
      }
      loadingPathRef.current = path;
      setCurrentPath(path);
      onPathChange(tabId, path);
      return;
    }

    // objectsearch:// 虚拟路径（对象面板内搜索的地址栏形态）：解析并
    // 置搜索态——ObjectPanel 以基准对象页（根/类页）+ searchQuery 渲染；
    // 非法形态报错。刷新/标签页重激活/地址栏手输同语法均可恢复搜索。
    if (isObjectSearchPath(path)) {
      const parsed = parseObjectSearchPath(path);
      if (!parsed) {
        showToast(t('error.cannot_open_dir', path), 'error');
        return;
      }
      loadingPathRef.current = path;
      setCurrentPath(path);
      onPathChange(tabId, path);
      setObjectSearchQuery(parsed.query);
      return;
    }

    if (path === 'app://dashboard') {
      // 虚拟路径也要记录进 loadingPathRef：导航守卫按「上次加载的路径」
      // 判断是否跳过，不记录会导致从虚拟页导航回上次的真实路径时被
      // 错误跳过（例如从回收站点设备回跳挂载点，视图停留在回收站）
      loadingPathRef.current = path;
      setCurrentPath(path);
      onPathChange(tabId, path);
      return;
    }

    // 回收站是虚拟目录，直接读取 freedesktop 规范的 Trash 目录
    if (path === 'trash://') {
      loadingPathRef.current = path;
      setCurrentPath(path);
      onPathChange(tabId, path);
      const data = await FileSystemService.listTrash();
      setFiles(data);
      return;
    }

    // 回收站虚拟子目录（trash://文件夹名）：映射为真实 files 目录路径后
    // 走普通列目录（currentPath 保持真实路径，地址栏经 displayPath 换算
    // 回虚拟形态）。trashRoot 尚未到达时兜底拉取一次。
    if (path.startsWith('trash://') && path !== 'trash://') {
      const root = trashRootRef.current
        ?? await window.electron.getTrashDir().catch(() => null);
      if (!root) {
        showToast(t('error.cannot_open_dir', path), 'error');
        return;
      }
      path = trashVirtualToReal(path, root);
    }

    // 回收站 files 根目录（从子目录返回上级 / 手动输入真实路径）：
    // 归一化为 trash:// 视图，保证清空/还原等回收站语义不丢失
    if (trashRootRef.current && path === trashRootRef.current) {
      loadingPathRef.current = 'trash://';
      setCurrentPath('trash://');
      onPathChange(tabId, 'trash://');
      const data = await FileSystemService.listTrash();
      setFiles(data);
      return;
    }

    loadingPathRef.current = path;

    suppressWatchRef.current = true;
    if (loadPathTimeoutRef.current !== null) {
      clearTimeout(loadPathTimeoutRef.current);
    }
    loadPathTimeoutRef.current = setTimeout(() => {
      loadPathTimeoutRef.current = null;
      suppressWatchRef.current = false;
      if (pendingReloadRef.current) {
        pendingReloadRef.current = false;
        loadPathRef.current?.(currentPathRef.current);
      }
    }, 1000);

    let toastId: ReturnType<typeof showProgressToast> | null = null;
    let toastTimer: ReturnType<typeof setTimeout> | null = null;

    function clearToast() {
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
      if (toastId) { dismissToast(toastId); toastId = null; }
    }

    if (showDelayedToast) {
      toastTimer = setTimeout(() => {
        toastId = showProgressToast(t('toast.loading_dir', shortPath(path)));
      }, 500);
    }

    try {
      const { data, actualPath, error } = await FileSystemService.listDir(path);
      clearToast();
      setFiles(data);
      setCurrentPath(actualPath);
      onPathChange(tabId, actualPath);
      addToRecents(actualPath);

      if (error && actualPath !== path) {
        const toastKey = `${error.code}:${error.originalPath}`;
        if (lastToastKeyRef.current !== toastKey) {
          lastToastKeyRef.current = toastKey;
          const reason = error.code === 'EACCES' || error.code === 'EPERM'
            ? t('error.permission_denied')
            : error.code === 'ENOENT'
              ? t('error.not_found')
              : t('error.cannot_access');
          showToast(
            t('error.path_fallback', error.originalPath, reason, actualPath),
            'warning',
          );
        }
      }
    } catch (e) {
      clearToast();
      console.error('Failed to load path', path, e);
      showToast(t('error.cannot_open_dir', (e as Error)?.message || String(e) || t('error.unknown')), 'error');
    }
  }, [onPathChange, tabId, addToRecents, runSearch]);

  // eslint-disable-next-line react-hooks/refs -- keep ref in sync with latest handler
  loadPathRef.current = loadPath;

  /** 撤回：回到本标签页上一次浏览的页面（无历史时按钮置灰，不会触发） */
  const handleUndo = useCallback(() => {
    if (tabHistory.index <= 0) return;
    const target = tabHistory.stack[tabHistory.index - 1];
    // 先把游标退一格，再导航——导航引起的 currentPath 变化会命中
    // 「栈顶 == 当前路径」判断，不会把这次跳转记录成新页面
    setTabHistory({ stack: tabHistory.stack, index: tabHistory.index - 1 });
    void loadPath(target, true);
  }, [loadPath, tabHistory]);

  const showUpButton = backButtons.includes('up');
  const showUndoButton = backButtons.includes('undo');
  const canUndo = tabHistory.index > 0;

  // 挂载时获取回收站 files 目录真实路径（混合路径模型换算基准；
  // 虚拟子目录加载早于其到达时 loadPath 会兜底重拉一次）
  useEffect(() => {
    let cancelled = false;
    void window.electron.getTrashDir()
      .then((dir) => {
        if (!cancelled) setTrashRoot(dir);
      })
      .catch(() => { /* 获取失败保持 null，虚拟子目录加载会报错提示 */ });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * 地址栏显示路径（混合路径模型）：回收站 files 目录下的真实路径换算为
   * trash:// 虚拟形态（files 根 = trash://，子目录 = trash://文件夹名），
   * 普通路径与 trash:// 原样。仅用于 Omnibar 显示/编辑与面包屑渲染，
   * 内部状态与文件操作仍走真实路径。
   */
  const displayPath = useMemo(() => {
    if (currentPath === 'trash://' || currentPath.startsWith('trash://')) return currentPath;
    if (trashRoot && currentPath.startsWith(trashRoot)) {
      return realToTrashVirtual(currentPath, trashRoot);
    }
    return currentPath;
  }, [currentPath, trashRoot]);

  useEffect(() => {
    if (initialPath && loadingPathRef.current !== initialPath) {
      loadPath(initialPath, true);
    }
  }, [initialPath, loadPath]);

  // 重新激活本标签页时补一次刷新：离开期间 watcher 被摘除，
  // 期间发生的变更（拖放移动、其他窗口/应用的操作）感知不到，
  // 否则列表里会残留虚影文件（实际已被移走/删除）。
  // **外部导航在途**（initialPath 已被外部改向、尚未经 initialPath
  // effect 应用——如对象投影拖到本标签）：跳过本次刷新，让外部导航
  // 独占落位，否则 loadPath(旧路径) 会把新路径回滚掉。
  const firstActivationRef = useRef(true);
  useEffect(() => {
    if (!isActive) return;
    if (firstActivationRef.current) {
      firstActivationRef.current = false;
      return;
    }
    if (initialPath !== currentPathRef.current) return;
    loadPathRef.current?.(currentPathRef.current);
  }, [isActive, initialPath]);

  // Refresh when signal changes (dialog rename, paste, delete, extract)
  useEffect(() => {
    if (currentPath === 'app://dashboard') return;
    loadPathRef.current?.(currentPath);
  }, [refreshSignal]); // eslint-disable-line react-hooks/exhaustive-deps

  // Watch current directory for external filesystem changes
  useEffect(() => {
    // 虚拟路径（仪表盘/回收站/尚未解析的 trash://… 与 dashboard:// 初值/
    // search:// 搜索态/settings:// 设置页）无真实目录可监听——跳过
    // （loadPath 会立即换算）
    if (
      !isActive ||
      currentPath === 'app://dashboard' ||
      currentPath === 'dashboard://' ||
      currentPath === 'trash://' ||
      currentPath.startsWith('trash://') ||
      isSearchPath(currentPath) ||
      isObjectsPath(currentPath) ||
      isObjectSearchPath(currentPath) ||
      isSettingsPath(currentPath) ||
      isSettingsSearchPath(currentPath) ||
      isPluginPath(currentPath)
    ) return;
    let cancelled = false;

    // If the directory was deleted while tab was inactive,
    // the inotify watch was silently removed. Check existence first;
    // if gone, trigger the walk-up fallback immediately.
    FileSystemService.exists(currentPath).then((exists) => {
      if (cancelled) return;
      if (!exists) {
        loadPath(currentPath);
      }
    });

    window.electron?.watchDirectory?.(currentPath);
    const cleanup = window.electron?.onDirChanged?.((dir: string) => {
      if (suppressWatchRef.current) {
        pendingReloadRef.current = true;
        return;
      }
      if (dir === currentPathRef.current) {
        loadPath(currentPathRef.current);
      }
    });

    return () => {
      cancelled = true;
      cleanup?.();
      window.electron?.unwatchDirectory?.(currentPath);
    };
  }, [isActive, currentPath]); // eslint-disable-line react-hooks/exhaustive-deps

  // 回收站目录监听：外部应用改动回收站（files 目录）时自动刷新 trash:// 视图
  useEffect(() => {
    if (!isActive || currentPath !== 'trash://') return;

    let cancelled = false;
    let watchedDir: string | null = null;
    let cleanup: (() => void) | undefined;

    void (async () => {
      try {
        watchedDir = await window.electron.getTrashDir();
        if (cancelled || !watchedDir) return;
        window.electron.watchDirectory?.(watchedDir);
        cleanup = window.electron.onDirChanged?.((dir: string) => {
          if (suppressWatchRef.current) {
            pendingReloadRef.current = true;
            return;
          }
          if (dir === watchedDir) {
            loadPathRef.current?.('trash://');
          }
        });
      } catch { /* 监听失败时保持手动刷新 */ }
    })();

    return () => {
      cancelled = true;
      cleanup?.();
      if (watchedDir) window.electron?.unwatchDirectory?.(watchedDir);
    };
  }, [isActive, currentPath]);

  // Poll mount map to detect device mount/unmount changes
  useEffect(() => {
    if (
      !isActive ||
      currentPath === 'app://dashboard' ||
      currentPath === 'dashboard://' ||
      currentPath === 'trash://' ||
      currentPath.startsWith('trash://') ||
      isSearchPath(currentPath) ||
      isObjectsPath(currentPath) ||
      isObjectSearchPath(currentPath) ||
      isSettingsPath(currentPath) ||
      isSettingsSearchPath(currentPath) ||
      isPluginPath(currentPath)
    ) return;
    // Reset on path change so stale mount map from previous dir
    // doesn't trigger a spurious loadPath on the first poll
    mountMapVersionRef.current = null;
    let lastMountMapLoadPath = 0; // rate limit: 30s cooldown
    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (cancelled) return;
      try {
        const map = await FileSystemService.getMountMap();
        if (cancelled) return;
        // Filter to only block-device-backed mounts — ignoring virtual
        // filesystems (proc, sysfs, cgroup, tmpfs, snap squashfs overlays)
        // whose entries churn frequently and would trigger unnecessary reloads
        const relevantEntries = Object.entries(map).filter(([, info]) =>
          info.source.startsWith('/dev/')
        );
        // Sort by mount point for stable JSON comparison across polls
        relevantEntries.sort(([a], [b]) => a.localeCompare(b));
        const json = JSON.stringify(Object.fromEntries(relevantEntries));
        if (mountMapVersionRef.current !== null && mountMapVersionRef.current !== json) {
          const now = Date.now();
          if (now - lastMountMapLoadPath >= 30000) {
            lastMountMapLoadPath = now;
            loadPath(currentPathRef.current);
          }
        }
        mountMapVersionRef.current = json;
      } catch {
        // ignore
      }
      if (!cancelled) {
        pollTimer = setTimeout(poll, 2000);
      }
    };
    pollTimer = setTimeout(poll, 2000);
    return () => {
      cancelled = true;
      clearTimeout(pollTimer);
    };
  }, [isActive, currentPath, loadPath]);

  // Clean up loadPath timeout on unmount
  useEffect(() => {
    return () => {
      if (loadPathTimeoutRef.current !== null) {
        clearTimeout(loadPathTimeoutRef.current);
      }
    };
  }, []);

  const handleNavigate = useCallback(async (file: IFile) => {
    if (file.isDirectory) {
      const now = Date.now();
      const last = lastNavRef.current;
      if (last?.path === file.path && now - last.time < 300) return;
      lastNavRef.current = { path: file.path, time: now };
      loadPath(file.path, true);
    } else if (file.mime === 'inode/blockdevice' && file.isMountable) {
      const devPath = file.devicePath || file.path;
      if (file.mountedAt) {
        loadPath(file.mountedAt, true);
      } else if (file.canAutoMount && onMountDevice) {
        const result = await onMountDevice(devPath);
        if (result && 'success' in result && result.success && result.mountpoint) {
          loadPath(result.mountpoint, true);
        }
        // error toast handled by useDeviceActions
      } else {
        showToast(t('device.needs_auth'), 'warning');
      }
    } else if (file.mime === 'inode/blockdevice') {
      showToast(t('device.cannot_mount'), 'warning');
    } else {
      // 无默认处理程序（xdg-open 会回退浏览器弹「是否保存」）→ 改弹
      // 「打开方式」对话框（双击/回车打开同语义）
      void openFile(file.path).then((err) => {
        if (err === OPEN_NO_HANDLER) onOpenWithFile(file);
      });
    }
  }, [loadPath, onMountDevice, onOpenWithFile]);

  const handleRename = useCallback(async (file: IFile, newName: string) => {
    const lastSlash = file.path.lastIndexOf('/');
    const parentDir = file.path.substring(0, lastSlash);
    await renameFile(file.path, `${parentDir}/${newName}`, () => loadPath(currentPath));
  }, [loadPath, currentPath]);

  /**
   * Markdown 预览内链点击（路径已在预览面板解析为绝对路径）：
   * - 目标为目录 → 进入该目录（loadPath）；
   * - 目标为文件 → 「定位到所在文件夹」：导航到其父目录并选中该条目
   *   （onRevealFile，预览面板随选中自动切换到目标文件）；
   * - 目标不存在 → toast 提示。
   * 目录穿越（`../../etc/passwd` 等）经 normalizePosixPath 折叠后得到
   * 绝对路径，由文件管理器在文件区展示/预览——绝不在应用内直接加载
   * 目标内容（本地 HTML 等不会被当页面打开，无 XSS 面）。
   */
  const handleMarkdownLink = useCallback(async (targetPath: string) => {
    try {
      const st = await window.electron?.stat(targetPath);
      if (!st) {
        showToast(t('preview.md_target_not_found'), 'warning');
        return;
      }
      if (st.isDirectory) {
        loadPath(targetPath, true);
        return;
      }
      const name = targetPath.split('/').filter(Boolean).pop() ?? '';
      onRevealFile(targetPath, name);
    } catch {
      showToast(t('preview.md_target_not_found'), 'warning');
    }
  }, [loadPath, onRevealFile]);

  const handleUp = async () => {
    // 虚拟目录（仪表盘/回收站）无「上级」概念——直接返回，
    // 否则 getParentPath('trash://') 会得到 '.' 之类的意外路径
    if (!currentPath || currentPath === 'app://dashboard' || currentPath === 'trash://') return;
    // 搜索态虚拟路径：上级 = 回到发起搜索的目录（退出搜索）
    const parsed = isSearchPath(currentPath) ? parseSearchPath(currentPath) : null;
    if (parsed) {
      loadPath(parsed.dir, true);
      return;
    }
    // 对象搜索虚拟路径：上级 = 回到基准对象页（根/类页，退出搜索）
    const objSearchParsed = isObjectSearchPath(currentPath) ? parseObjectSearchPath(currentPath) : null;
    if (objSearchParsed) {
      loadPath(objectSearchBasePath(objSearchParsed), true);
      return;
    }
    // Object Panel：根无上级；类页 → 根；实例页 → 类页
    if (isObjectsPath(currentPath)) {
      const parent = objectsParentPath(currentPath);
      if (parent) loadPath(parent, true);
      return;
    }
    // 设置页（review 26）：子页 → 分类页 → 根无上级
    if (isSettingsPath(currentPath)) {
      const parent = settingsParentPath(currentPath);
      if (parent) loadPath(parent, true);
      return;
    }
    // 插件视图无上级：停在当前页
    if (isPluginPath(currentPath)) return;
    // 设置搜索：上级 = 回基准设置页（根/分类页，退出搜索——类搜索
    // 注册返回键、根搜索无返回键，与对象搜索同款）
    if (isSettingsSearchPath(currentPath)) {
      const parsed = parseSettingsSearchPath(currentPath);
      if (parsed && parsed.cat !== null) {
        loadPath(settingsSearchBasePath(parsed), true);
      }
      return;
    }
    if (window.electron && currentPath) {
      const parent = await window.electron.getParentPath(currentPath);
      loadPath(parent, true);
    }
  };

  const handleDropOnTarget = useCallback(
    async (draggedFiles: IFile[], targetPath: string, operation: "move" | "copy", targetDirFiles: IFile[], sourcePath: string) => {
      const entries = draggedFiles
        .filter((f) => f.path !== targetPath)
        .map((f) => ({ path: f.path, name: f.name, isDir: f.isDirectory }));
      if (entries.length === 0) return;

      // 回收站条目 = 还原语义：拖到任何位置都是"移动"（移出回收站到目标位置），
      // 且需要用户确认；普通条目弹移动/复制/取消选择对话框
      const trashNames = draggedFiles
        .filter((f) => f.trashOriginalPath)
        .map((f) => f.name);
      const isTrashDrag = trashNames.length > 0;

      if (isTrashDrag) {
        // 回收站拖出 = 还原：独立确认框，不受「拖拽文件行为」设置影响
        const ok = await onConfirmDialog(
          t('drag.trash_restore_title'),
          t('drag.trash_restore_message', targetPath),
        );
        if (!ok) return;
        operation = 'move';
      } else if (dragFileAction === 'ask') {
        const choice = await onDragAction(
          t('drag.action_title'),
          t('drag.action_message', entries.length, targetPath),
        );
        if (choice === null) return;
        operation = choice;
      } else {
        // 设置为固定动作：直接执行，不弹窗、不理会 Shift（用户定案：可预测）
        operation = dragFileAction;
      }

      const existingNames = targetDirFiles.map((f) => f.name);
      const conflictList = await checkConflicts(entries, targetPath);
      let renameMap: Map<string, string> | undefined;
      let conflictAction: 'skip' | 'auto-rename' | 'cancel' = 'skip';

      if (conflictList.length > 0) {
        const result = await onConflictDialog(conflictList, targetPath, existingNames, sourcePath, operation);
        conflictAction = result.action;
        if (result.renames) renameMap = result.renames;
        // 取消 = 取消整个操作，明确提示，绝不静默
        if (conflictAction === 'cancel') {
          showToast(t('dialog.conflict.cancelled'), 'info');
          return;
        }
      }

      const conflictNames = new Set(conflictList.map((c) => c.entry.name));
      const usedNames = new Set(existingNames);

      const toProcess: { src: string; dest: string }[] = [];
      let skippedCount = 0;

      for (const entry of entries) {
        let destName = entry.name;
        if (conflictNames.has(entry.name)) {
          if (conflictAction === 'skip') {
            skippedCount++;
            continue;
          }
          if (renameMap) {
            const renamed = renameMap.get(entry.name);
            if (!renamed || !renamed.trim()) {
              skippedCount++;
              continue;
            }
            destName = renamed.trim();
          } else {
            const { base, ext } = splitNameExt(entry.name, entry.isDir);
            destName = generateSafeName(base, ext, usedNames, entry.isDir);
            usedNames.add(destName);
          }
        }

        const destPath = (targetPath === "/" ? "" : targetPath) + '/' + destName;
        if (destName.includes('/') || destName.includes('..')) {
          const ok = await prepareDestParent(destPath);
          if (!ok) continue;
        }
        toProcess.push({ src: entry.path, dest: destPath });
      }

      if (toProcess.length === 0) {
        // 全部被跳过：明确告知，绝不静默失败
        showToast(t('dialog.conflict.all_skipped', skippedCount), 'warning');
        return;
      }
      if (skippedCount > 0) {
        showToast(t('dialog.conflict.skipped_items', skippedCount), 'info');
      }

      const jobId = await window.electron.startJob({
        type: operation,
        items: toProcess,
      });

      const toastId = showProgressToast(t('toast.pasting_items'), {
        total: toProcess.length,
        onCancel: () => { window.electron.cancelJob(jobId); },
      });

      const unsubProgress = window.electron.onJobProgress(jobId, (data) => {
        updateProgress(toastId, data.current);
      });

      window.electron.onJobComplete(jobId, (data) => {
        unsubProgress();

        if (data.cancelled) {
          finishToast(toastId, t('toast.operation_cancelled'), 'warning');
        } else if (data.success > 0) {
          finishToast(
            toastId,
            operation === 'copy' ? t('toast.copied_items', data.success) : t('toast.moved_items', data.success),
            'success',
          );
          if (data.fail > 0) {
            showToast(t('toast.failed_items', data.fail), 'error');
          }
          // 回收站条目全部还原成功后，清理残留的 .trashinfo 元数据
          if (isTrashDrag && data.fail === 0) {
            window.electron.removeTrashInfo(trashNames);
          }
        } else {
          finishToast(toastId, t('toast.failed_items', data.fail), 'error');
        }

        loadPath(currentPath);
      });
    },
    [onConflictDialog, onConfirmDialog, onDragAction, dragFileAction, loadPath, currentPath],
  );

  /**
   * 拖放落点路径解析：面包屑胶囊在回收站子目录视图下给出的是虚拟路径
   * （trash://文件夹名），落点管线/列表读取需要真实路径——此处换算
   * （trash:// 根由调用方走移入回收站语义，不经过本函数）。
   */
  const resolveDropTarget = useCallback((targetPath: string): string => {
    if (targetPath.startsWith('trash://') && targetPath !== 'trash://') {
      const root = trashRootRef.current;
      if (root) return trashVirtualToReal(targetPath, root);
    }
    return targetPath;
  }, []);

  const handleDropOnBreadcrumb = useCallback(
    async (targetPath: string, draggedFiles: IFile[], operation: "move" | "copy") => {
      // 拖到回收站 = 移入回收站
      if (targetPath === 'trash://') {
        await trashFiles(draggedFiles.map((f) => f.path), () => loadPath(currentPath));
        return;
      }
      const realTarget = resolveDropTarget(targetPath);
      const { data: targetFiles } = await FileSystemService.listDir(realTarget);
      const sourcePath = draggedFiles.length > 0
        ? draggedFiles[0].path.substring(0, draggedFiles[0].path.lastIndexOf('/'))
        : currentPath;
      handleDropOnTarget(draggedFiles, realTarget, operation, targetFiles, sourcePath);
    },
    [handleDropOnTarget, loadPath, currentPath, resolveDropTarget],
  );

  const handleExternalDropOnBreadcrumb = useCallback(
    async (targetPath: string, filePaths: string[]) => {
      // 拖到回收站 = 移入回收站
      if (targetPath === 'trash://') {
        await trashFiles(filePaths, () => loadPath(currentPath));
        return;
      }
      await importFiles(
        filePaths.map((p) => ({ path: p })),
        resolveDropTarget(targetPath),
      );
      loadPath(currentPath);
    },
    [loadPath, currentPath, resolveDropTarget],
  );

  // 过滤 + 分组 + 排序（共享逻辑：与文件选择器完全一致，
  // 偏好经 settings.sortBy / settings.sortOrder / settings.groupingEnabled 同步）
  // 搜索分类开启时按同目录聚簇排序（sortFilesByDir），组内仍按配置排序
  const sortedFiles = useMemo(() => {
    if (searchGroupActive) {
      return sortFilesByDir(files, { showHiddenFiles, sortBy, sortOrder, groupingEnabled });
    }
    return sortFiles(files, { showHiddenFiles, sortBy, sortOrder, groupingEnabled });
  }, [files, showHiddenFiles, sortBy, sortOrder, groupingEnabled, searchGroupActive]);
    // Selection State
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  /** Shift 范围选择的锚点（方向键/鼠标 Shift 范围从它起算，范围变化时不动） */
  const [lastSelectedPath, setLastSelectedPath] = useState<string | null>(null);
  /** 键盘游标（focus）：方向键移动的起点。与锚点分离——按住 Shift 连按
   *  方向键时游标前进、锚点固定，范围随之扩展/收缩（锚点游标合一模型下
   *  第二次按键会从锚点重算、范围不扩展） */
  const [cursorPath, setCursorPath] = useState<string | null>(null);
  /** 键盘 Enter 进入目录的目标路径：加载完成后选中新目录首个条目
   *  （连续 Enter 逐层进入；null = 无待选首项） */
  const selectFirstAfterEnterRef = useRef<string | null>(null);
  /** type-ahead 键入定位：连续键入累积的前缀与上次键入时间（1.5s 空闲重置） */
  const typeAheadRef = useRef<{ buffer: string; lastTime: number }>({ buffer: '', lastTime: 0 });
  const [selectionMode, setSelectionMode] = useState<string | null>(null);
  const [modifiers, setModifiers] = useState({ ctrl: false, shift: false });
  const [suppressClickHint, setSuppressClickHint] = useState(false);
  const mouseDownRef = useRef(false);

  /** FileList 渲染期回传的布局（columns/items 与渲染同源）：方向键导航计算用 */
  const fileListLayoutRef = useRef<{ columns: number; items: ListItem[] } | null>(null);
  /** 方向键导航滚动目标（FileList 据此 scrollToRow，超出视野时滚过去） */
  const [keyboardScrollPath, setKeyboardScrollPath] = useState<string | null>(null);
  /** 文件区键盘分区容器（Tab 分区循环聚焦落点，方向键/Enter/Space 在此生效） */
  const fileZoneRef = useRef<HTMLDivElement | null>(null);
  /** 顶栏三个分区容器：返回上级键 / 地址栏内（Omnibar）/ 分类开关和排序方式 */
  const upZoneRef = useRef<HTMLSpanElement | null>(null);
  const omnibarZoneRef = useRef<HTMLDivElement | null>(null);
  const sortZoneRef = useRef<HTMLDivElement | null>(null);
  /** 顶栏容器（flex-wrap 行）：换行后底部分界线装饰用 */
  const topBarRef = useRef<HTMLDivElement | null>(null);
  /** 地址栏按钮自动收缩（设置开关）：窗口过窄自动折叠控件组、
   *  宽度正常自动展开（判定与展开态自动换行同条件，见 hook） */
  const autoSortCollapsed = useAutoSortCollapse(topBarRef, omnibarZoneRef, sortZoneRef, sortControlsAutoCollapse, currentPath !== 'app://dashboard');
  /** 生效折叠态：自动收缩开启时按窗口宽度推导，否则取手动值 */
  const effectiveSortCollapsed = sortControlsAutoCollapse ? autoSortCollapsed : sortControlsCollapsed;
  /** 顶栏是否已换行（地址栏压缩过度、控件组落到第二行）——
   *  仅驱动底部分界线样式，布局为纯 CSS 换行（见 useTopBarWrap）。
   *  自动收缩模式下换行不是稳定态（过窄即折叠、折叠态 min-width 0
   *  永不换行），抑制分界线装饰避免折叠前 1 帧的闪动 */
  const topBarWrapped = useTopBarWrap(topBarRef, omnibarZoneRef, sortZoneRef, effectiveSortCollapsed, currentPath !== 'app://dashboard') && !sortControlsAutoCollapse;

  /** 顶栏分区通用按钮选择器（含活动态 filled 变体） */
  const TOP_BAR_BTN_SELECTOR =
    'md-icon-button, md-filled-icon-button, md-tonal-icon-button, md-outlined-icon-button';

  /**
   * files 分区 Tab 停靠回调（渲染期同步最新闭包，注册 effect 只经 ref 调用）：
   * Tab 循环落到文件区时，用**文件区的选择机制**（handleSelect）选中视口内
   * 第一个可见文件——锚点/游标同步、方向键/Enter 语义不变，且不直接聚焦
   * 条目元素（避免此前 Tab 聚焦条目引发的键盘崩溃场景）；选中后再把焦点
   * 放到分区容器上，方向键选择与下一 Tab（循环回 nav）继续生效。
   * review 19 定案：**已有选中保持不变**——仅当无任何选中时才选中视口
   * 第一个可见文件；已有选中只聚焦容器（方向键从既有游标继续）。
   */
  const filesZoneFocusRef = useRef<() => void>(() => {});
  // eslint-disable-next-line react-hooks/refs -- 渲染期同步命令式回调（稳定 effect 经 ref 读取最新闭包）
  filesZoneFocusRef.current = () => {
    const container = fileZoneRef.current;
    if (!container) return;
    // review 24：进站焦点落**选中行**（白框只框选中单项——.file-list-item
    // :focus-visible 既有焦点环）；任何换选手段（方向键/点击他项/框选/
    // 背景点击）白框消失（各处把焦点移回容器）。行未挂载（虚拟化滚出
    // 视口）时回落容器（白框无从显示）
    if (selectedFiles.size > 0) {
      const targetPath = cursorPath ?? lastSelectedPath ?? Array.from(selectedFiles)[0] ?? null;
      const rowEl = targetPath !== null
        ? container.querySelector<HTMLElement>(`.file-list-item[data-path="${CSS.escape(targetPath)}"]`)
        : null;
      (rowEl ?? container).focus();
      return;
    }
    // 视口内第一个可见文件：条目与分区容器矩形相交（部分可见也算），
    // DOM 序即显示序（react-window 按序渲染，含 overscan 之外的条目按矩形过滤）
    const v = container.getBoundingClientRect();
    let first: IFile | null = null;
    for (const el of Array.from(container.querySelectorAll<HTMLElement>('.file-list-item'))) {
      const r = el.getBoundingClientRect();
      if (r.bottom <= v.top + 1 || r.top >= v.bottom - 1) continue;
      const path = el.dataset.path;
      if (!path) continue;
      first = files.find((f) => f.path === path) ?? null;
      if (first) break;
    }
    if (first) {
      handleSelect(first, false, false);
      // 选中行已渲染（类名要等下一轮渲染更新）——按 data-path 直接聚焦
      const rowEl = container.querySelector<HTMLElement>(`.file-list-item[data-path="${CSS.escape(first.path)}"]`);
      (rowEl ?? container).focus();
      return;
    }
    container.focus();
  };

  // eslint-disable-next-line react-hooks/refs -- 渲染期同步命令式回调（声明提前于 handleSearch）
  searchResultsFocusRef.current = () => {
    if (selectedFiles.size > 0) setSelectedFiles(new Set());
    filesZoneFocusRef.current();
  };

  /**
   * 键盘分区（files）：Tab 分区循环聚焦进来时选中视口内第一个可见文件
   * 并聚焦文件区容器（文件条目 tabIndex=-1 不进 Tab 序，方向键选择由
   * 全局 handler 负责）。仅活动标签页且非仪表盘时注册（仪表盘无文件区）。
   */
  useEffect(() => {
    if (!isActive || currentPath === 'app://dashboard' || isObjectsPath(currentPath) || isObjectSearchPath(currentPath) || isSettingsPath(currentPath) || isSettingsSearchPath(currentPath) || isPluginPath(currentPath)) return;
    return registerKeyboardZone({
      id: 'files',
      focus: () => {
        filesZoneFocusRef.current();
      },
    });
  }, [isActive, currentPath]);

  /** 搜索态第二循环模式（review 19 决策 2：完全替换第一循环）——
   *  search:// / objectsearch:// 或回收站名称过滤态切 search 模式；
   *  活动标签页独占设置（cleanup 复位 browse——切标签时旧 cleanup 先跑、
   *  新 effect 再设置，顺序天然正确） */
  const searchCycleActive = isSearchPath(currentPath)
    || isObjectSearchPath(currentPath)
    || isSettingsSearchPath(currentPath)
    || (searchActive && currentPath === 'trash://');
  useEffect(() => {
    if (!isActive) return;
    setKeyboardCycleMode(searchCycleActive ? 'search' : 'browse');
    return () => setKeyboardCycleMode('browse');
  }, [isActive, searchCycleActive]);

  /** search-results 站（文件侧搜索；对象侧由 ObjectPanel、设置侧由
   *  SettingsPage 以同源焦点逻辑注册同名站——互斥：仅在文件侧搜索挂载） */
  useEffect(() => {
    if (!isActive || !searchCycleActive) return;
    if (isObjectsPath(currentPath) || isObjectSearchPath(currentPath) || isSettingsSearchPath(currentPath)) return;
    return registerKeyboardZone({ id: 'search-results', focus: () => searchResultsFocusRef.current() });
  }, [isActive, currentPath, searchCycleActive]);

  /** 回车执行搜索后的落点（review 19 决策 4）：handleSearch 文件分支
   *  置位 focusAfterSearchRef，本 effect 待搜索结果提交到 DOM 后把焦点
   *  落到结果第一项（选中首结果 + 聚焦文件区容器）。不能靠 setTimeout 0
   *  与 React 调度抢先后：结果提交与 FileList 行挂载都可能晚于计时器
   *  （AutoSizer 测量后第二次提交才挂行，实测 96d 踩中——落点回调先于
   *  渲染执行、无条目可选中）。文件区出现条目即落点；无结果（空搜索）
   *  超时后仍聚焦结果区容器（键盘循环可用）。消费经 ref 清位，不在
   *  effect 内 setState（set-state-in-effect 规则）。
   */
  useEffect(() => {
    if (!focusAfterSearchRef.current) return;
    // 已退出搜索（结果迟到/用户已 Esc）：不落点，避免从当前焦点偷焦点
    if (!searchActive) {
      focusAfterSearchRef.current = false;
      return;
    }
    const tryFocus = (): boolean => {
      const container = fileZoneRef.current;
      return container !== null && container.querySelector('.file-list-item') !== null;
    };
    if (tryFocus()) {
      focusAfterSearchRef.current = false;
      searchResultsFocusRef.current();
      return;
    }
    // 结果行尚未挂载（react-window 首帧测量/AutoSizer 二次提交）：
    // 短暂轮询直至出现条目；超时（约 2s，无结果或渲染异常）仍聚焦
    // 容器。每轮检查「仍在搜索态」——用户 Esc/取消即放弃；**用户已把
    // 焦点移走（点击词条行/其他控件）也放弃**——否则轮询落点会把焦点
    // 从用户当前位置偷回文件区（98b 实测踩中：回车后点词条 chip 被
    // 100ms 轮询抢焦）
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (!searchActiveRef.current) {
        window.clearInterval(timer);
        focusAfterSearchRef.current = false;
        return;
      }
      const activeEl = document.activeElement as HTMLElement | null;
      const container = fileZoneRef.current;
      // 用户已把焦点移到搜索 UI 之外（词条行/筛选控件等）：放弃落点，
      // 不抢焦点（98b 实测：回车后点词条 chip 被 100ms 轮询抢焦）——
      // body（焦点未落）/omnibar（回车后输入框持焦点 = 等待态）/
      // 文件区容器内（结果行/容器）视为等待态继续轮询
      const waiting = !activeEl
        || activeEl === document.body
        || !!activeEl.closest('.omnibar')
        || (container !== null && container.contains(activeEl));
      if (!waiting) {
        window.clearInterval(timer);
        focusAfterSearchRef.current = false;
        return;
      }
      if (tryFocus() || attempts >= 20) {
        window.clearInterval(timer);
        focusAfterSearchRef.current = false;
        searchResultsFocusRef.current();
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [files, searchActive]);

  /** 对象根页浏览态最近搜索词条（object-recent 站，review 19）：
   *  ←/→ 在词条间微调、Enter 原生激活；Tab 停靠聚焦当前（或第一个）词条。
   *  chip 元素经 DOM 查询（Button 包装不转发 ref） */
  const [objectRecentFocus, setObjectRecentFocus] = useState(0);
  const objectRecentZoneFocusRef = useRef<() => void>(() => {});
  // eslint-disable-next-line react-hooks/refs -- 渲染期同步命令式回调
  objectRecentZoneFocusRef.current = () => {
    const chips = Array.from(document.querySelectorAll<HTMLElement>('.search-recent-chip'));
    if (chips.length === 0) return;
    const idx = objectRecentFocus < chips.length ? objectRecentFocus : 0;
    chips[idx]?.focus();
  };
  /** 词条行显示条件（与渲染处同源——**含 isObjectsPath 守卫**：文件视图
   *  parseObjectsPath 返回 null 也会让 className == null 成立，漏掉会
   *  把 object-recent 注册进文件视图循环（词条行并不渲染）） */
  const showObjectRecent = isObjectsPath(currentPath)
    && parseObjectsPath(currentPath)?.className == null
    && objectSearchHistory.length > 0
    && searchRecentCount > 0;
  useEffect(() => {
    if (!isActive || !showObjectRecent) return;
    return registerKeyboardZone({ id: 'object-recent', focus: () => objectRecentZoneFocusRef.current() });
  }, [isActive, showObjectRecent]);

  /** 设置主页最近搜索词条（settings-recent 站，与 object-recent 同款）：
   *  ←/→ 在词条间微调、Enter 原生激活；Tab 停靠聚焦当前（或第一个）词条。
   *  渲染位置 = 地址栏与设置标题之间（设置内容分支、SettingsPage 之上——
   *  与对象面板布局一致）。chip 元素经 DOM 查询（Button 包装不转发 ref） */
  const [settingsRecentFocus, setSettingsRecentFocus] = useState(0);
  const settingsRecentZoneFocusRef = useRef<() => void>(() => {});
  // eslint-disable-next-line react-hooks/refs -- 渲染期同步命令式回调
  settingsRecentZoneFocusRef.current = () => {
    const chips = Array.from(document.querySelectorAll<HTMLElement>('[data-kb-zone="settings-recent"] .search-recent-chip'));
    if (chips.length === 0) return;
    const idx = settingsRecentFocus < chips.length ? settingsRecentFocus : 0;
    chips[idx]?.focus();
  };
  /** 词条行显示条件（与渲染处同源——含 isSettingsPath 守卫：设置搜索态/
   *  分类页/子页不渲染；仅 settings:// 根页浏览态） */
  const showSettingsRecent = isSettingsPath(currentPath)
    && parseSettingsPath(currentPath)?.cat === null
    && settingsSearchHistory.length > 0
    && searchRecentCount > 0;
  useEffect(() => {
    if (!isActive || !showSettingsRecent) return;
    return registerKeyboardZone({ id: 'settings-recent', focus: () => settingsRecentZoneFocusRef.current() });
  }, [isActive, showSettingsRecent]);

  /** search-recent 站（review 23）：文件搜索态词条行 Tab 停靠——仅词条
   *  行渲染时注册（历史非空且展示条数 > 0）；进站聚焦当前/首词条。
   *  行容器 data-kb-zone 标记 + ←/→ roving（review 21）在渲染处 */
  const fileSearchRecentRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!isActive || !searchActive) return;
    if (fileSearchHistory.length === 0 || searchRecentCount <= 0) return;
    return registerKeyboardZone({
      id: 'search-recent',
      focus: () => {
        fileSearchRecentRef.current?.querySelector<HTMLElement>('.search-recent-chip')?.focus();
      },
    });
  }, [isActive, searchActive, fileSearchHistory.length, searchRecentCount]);

  /**
   * 键盘分区（topbar-up / topbar-omnibar / topbar-sort）：顶栏三站
   * 独立 Tab 停靠——返回上级键（回收站视图无此键，不注册）、地址栏内
   * （Omnibar 触发钮）、分类开关和排序方式（首按钮）。仪表盘视图无顶栏，
   * 均不注册（分区循环自动跳过）。
   */
  useEffect(() => {
    if (!isActive || currentPath === 'app://dashboard') return;
    const cleanups: Array<() => void> = [];
    // Object Panel：根无上级不注册返回键；对象页无排序控件不注册 topbar-sort
    // （对象搜索虚拟路径同对象页语义——类搜索注册返回键、无排序控件）
    const objSearchParsed = isObjectSearchPath(currentPath) ? parseObjectSearchPath(currentPath) : null;
    const objectsParsed = isObjectsPath(currentPath)
      ? parseObjectsPath(currentPath)
      : (objSearchParsed ? { className: objSearchParsed.className, instanceId: null } : null);
    // 设置页（review 26）：根无返回键、子页注册；无排序控件。
    // 设置搜索同语义：类搜索注册返回键、根搜索无返回键
    const settingsSearchParsed = isSettingsSearchPath(currentPath) ? parseSettingsSearchPath(currentPath) : null;
    const settingsParsed = settingsSearchParsed
      ? { cat: settingsSearchParsed.cat, sub: null }
      : (isSettingsPath(currentPath) ? parseSettingsPath(currentPath) : null);
    // v3.0.1040：返回/撤回按钮由设置控制显隐。仅当**存在可用的**按钮时
    // 注册该站——置灰按钮不可聚焦，注册空站会让 Tab 循环卡在该站
    // （focus() 无效 → 焦点停在原地 → 永远「先落到当前分区」回跳）。
    if ((showUpButton && canNavigateUp(currentPath)) || (showUndoButton && tabHistory.index > 0)) {
      cleanups.push(registerKeyboardZone({
        id: 'topbar-up',
        focus: () => {
          // 跳过置灰按钮（无上级/无历史）：disabled 元素 focus() 无效，
          // 会让 Tab 循环卡在当前站
          const first = Array.from(upZoneRef.current?.querySelectorAll<HTMLElement>(TOP_BAR_BTN_SELECTOR) ?? [])
            .find((el) => !el.hasAttribute('disabled'));
          first?.focus();
        },
      }));
    }
    cleanups.push(registerKeyboardZone({
      id: 'topbar-omnibar',
      focus: () => {
        omnibarZoneRef.current?.querySelector<HTMLElement>(TOP_BAR_BTN_SELECTOR)?.focus();
      },
    }));
    if (!objectsParsed && !settingsParsed) {
      cleanups.push(registerKeyboardZone({
        id: 'topbar-sort',
        focus: () => {
          sortZoneRef.current?.querySelector<HTMLElement>(TOP_BAR_BTN_SELECTOR)?.focus();
        },
      }));
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, [isActive, currentPath, showUndoButton, showUpButton, tabHistory.index]);

  /**
   * 顶栏分区通用键盘处理（三个分区容器共用）：
   * - ←/→ 在本容器按钮间循环移动焦点；
   * - Enter/Space 显式点击焦点按钮（注入键盘事件不合成原生点击）；
   * - 激活后若焦点回落到 body（变体切换替换元素/视图切换），渲染落定后
   *   把焦点恢复到同一下标的新按钮；焦点仍在容器内（如 Omnibar 编辑
   *   输入框）则不动。
   */
  const handleTopBarKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const container = e.currentTarget;
    // 输入框（Omnibar 编辑/搜索态）内的方向键/Enter/Escape 归输入框自身
    // 处理——不拦截，否则编辑路径/关键词时方向键会被分区按钮循环劫走
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    // 置灰按钮不参与 ←/→ 循环（focus() 无效会卡住焦点）
    const btns = Array.from(container.querySelectorAll<HTMLElement>(TOP_BAR_BTN_SELECTOR))
      .filter((el) => !el.hasAttribute('disabled'));
    if (btns.length === 0) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      // 事件由本分区消费：阻止冒泡到文件区全局 handler（变体切换替换
      // 元素时 e.target 脱离 DOM，全局分区守卫会失效——见 18.9 记录）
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
        const fresh = Array.from(container.querySelectorAll<HTMLElement>(TOP_BAR_BTN_SELECTOR))
          .filter((el) => !el.hasAttribute('disabled'));
        (fresh[idx] ?? fresh[0])?.focus();
      });
    }
  };

  // ── 文件预览面板 ──
  /** 预览区宽度钳制范围（百分比） */
  const PREVIEW_MIN_PCT = 20;
  const PREVIEW_MAX_PCT = 60;

  /**
   * 预览面板显示状态（由设置开关 + 当前视图 + 选中集推导）：
   * - 开关关闭 / 仪表盘视图 → 隐藏；
   * - **无选中 → 显示当前浏览目录属性**（面板常驻）；
   * - **单选目录 → 显示该选中目录的属性**（非当前目录）；
   * - 多选 → 显示「多个文件无法预览」占位；
   * - 单选文件（非目录）→ 显示该文件的预览。
   * 回收站条目（path 为 Trash/files 内真实文件）与搜索结果（真实路径）
   * 均可正常预览；回收站目录携带 trashOriginalPath 供属性网格显示原位置。
   * **回收站目录虚拟显示（混合路径模型）**：预览的目录路径位于回收站
   * files 目录下时换算为 trash://… 虚拟形态（与地址栏同款）——属性网格
   * 位置行与悬停标题不再暴露真实 Trash/files 路径（后端 fs:get-dir-info
   * 会把 trash://… 映射回真实路径做 stat/大小计算）。
   */
  const previewState = useMemo<{ kind: 'hidden' } | { kind: 'directory'; path: string; trashOriginalPath?: string } | { kind: 'multiple' } | { kind: 'file'; file: IFile }>(() => {
    if (!filePreviewEnabled || currentPath === 'app://dashboard' || isObjectsPath(currentPath) || isObjectSearchPath(currentPath) || isSettingsPath(currentPath) || isSettingsSearchPath(currentPath) || isPluginPath(currentPath)) return { kind: 'hidden' };
    const virtualDir = (p: string): string =>
      (trashRoot && p.startsWith(trashRoot) ? realToTrashVirtual(p, trashRoot) : p);
    // 搜索态无选中：不显示预览（决策 D7——currentPath 为 search://
    // 虚拟路径，目录属性无从查询）
    if (selectedFiles.size === 0) {
      if (searchActive) return { kind: 'hidden' };
      return { kind: 'directory', path: virtualDir(currentPath) };
    }
    if (selectedFiles.size > 1) return { kind: 'multiple' };
    const path = Array.from(selectedFiles)[0];
    const f = files.find((x) => x.path === path);
    if (!f) return searchActive ? { kind: 'hidden' } : { kind: 'directory', path: virtualDir(currentPath) };
    if (f.isDirectory) return { kind: 'directory', path: virtualDir(f.path), trashOriginalPath: f.trashOriginalPath };
    return { kind: 'file', file: f };
  }, [filePreviewEnabled, currentPath, selectedFiles, files, trashRoot, searchActive]);

  /** 预览行容器引用（分隔条拖动时按行宽计算百分比） */
  const previewRowRef = useRef<HTMLDivElement | null>(null);

  /** 启动定位提示的属性对话框（FileManager1 ShowItemProperties）：
   *  目标条目出现在列表后弹出属性对话框并消费提示 */
  useEffect(() => {
    if (!pendingPropertiesPath || !isActive) return;
    const target = files.find((f) => f.path === pendingPropertiesPath);
    if (target) {
      onPropertiesFile(target);
      onPropertiesComplete?.();
    }
  }, [files, pendingPropertiesPath, isActive, onPropertiesFile, onPropertiesComplete]);  /** 分隔条拖动中：行加 --dragging 类（禁止选中、兄弟节点屏蔽指针） */
  const [previewDragging, setPreviewDragging] = useState(false);

  /**
   * 分隔条拖动：Pointer Capture 模式（照搬终端面板标题栏拖动）。
   * 按下时记录起始指针 X 与起始宽度百分比，move 中按「指针左移
   * = 预览区变宽」换算并钳制到 [20%, 60%]，经 onPreviewWidthChange
   * 写入持久化键；up 时移除监听并解除拖动态。
   */
  const handlePreviewDividerPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const row = previewRowRef.current;
    if (!row) return;
    setPreviewDragging(true);
    const totalWidth = row.getBoundingClientRect().width;
    const startX = e.clientX;
    const startPct = previewWidth;
    const onMove = (ev: PointerEvent) => {
      const pct = Math.min(
        PREVIEW_MAX_PCT,
        Math.max(PREVIEW_MIN_PCT, startPct + ((startX - ev.clientX) / totalWidth) * 100),
      );
      onPreviewWidthChange(pct);
    };
    const onUp = () => {
      setPreviewDragging(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };


  const handleSelectionModeChange = useCallback((mode: "replace" | "union" | "intersection" | "difference" | null) => {
    setSelectionMode(mode);
    if (mode !== null) {
      setSuppressClickHint(true);
    }
  }, []);

  /**
   * 悬停上报 rAF 合并：滚动时 Chromium 会合成 mouseenter/mouseleave
   *（元素从静止光标下滑过），每行穿过光标触发 2 次 setHoveredFile →
   * 2 次整个 ExplorerTab 重渲染（2000 行大组件 + 未 memo 的预览面板）。
   * 每帧只落最后一次悬停值（last-wins），滚动风暴下渲染次数从
   * 「2 × 行数」降为「每帧 1 次」。
   */
  const hoverRafRef = useRef<number | null>(null);
  const hoverTargetRef = useRef<IFile | null>(null);
  const handleHoverFile = useCallback((file: IFile | null) => {
    hoverTargetRef.current = file;
    if (hoverRafRef.current !== null) return;
    hoverRafRef.current = requestAnimationFrame(() => {
      hoverRafRef.current = null;
      setHoveredFile(hoverTargetRef.current);
    });
  }, []);
  useEffect(() => {
    return () => {
      if (hoverRafRef.current !== null) cancelAnimationFrame(hoverRafRef.current);
    };
  }, []);

  const selectionHint = useMemo(() => {
    if (selectionMode) {
      const labelMap: Record<string, string> = {
        replace: t('selection.box_replace'),
        union: t('selection.box_union'),
        intersection: t('selection.box_intersection'),
        difference: t('selection.box_difference'),
      };
      return labelMap[selectionMode] || selectionMode;
    }
    if (suppressClickHint) return null;
    if (!modifiers.ctrl && !modifiers.shift) return null;
    if (modifiers.ctrl && modifiers.shift) return t('selection.click_range_add');
    if (modifiers.ctrl) return t('selection.click_add_remove');
    return t('selection.click_range');
  }, [selectionMode, modifiers, suppressClickHint]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.key === "Control" || e.key === "Shift") {
        setModifiers((prev) => ({
          ctrl: e.key === "Control" ? true : prev.ctrl,
          shift: e.key === "Shift" ? true : prev.shift,
        }));
        if (mouseDownRef.current) {
          setSuppressClickHint(true);
        } else {
          setSuppressClickHint(false);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Shift") {
        setModifiers((prev) => {
          const next = {
            ctrl: e.key === "Control" ? false : prev.ctrl,
            shift: e.key === "Shift" ? false : prev.shift,
          };
          if (!next.ctrl && !next.shift) {
            setSuppressClickHint(false);
          }
          return next;
        });
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      mouseDownRef.current = true;
      // review 24：背景按下（发起框选/点击背景取消选择）把焦点移回容器
      // ——进站白框在选中行上、随失焦消失；条目按下由下方 click 监听
      // 处理（浏览器默认在监听器之后把焦点落到被点行，且 :focus-visible
      // 的「前一元素匹配即继承」启发式会让白框跟随到被点行——不能在
      // mousedown 里抢焦点，click 阶段再抢）
      const zone = fileZoneRef.current;
      const target = e.target as HTMLElement | null;
      if (!zone || !target || !zone.contains(target)) return;
      if (target.closest('.file-list-item, .file-rename-input, .file-preview-panel, .file-preview-divider')) return;
      zone.focus();
    };
    const onClickCapture = () => {
      // review 24：条目点击后把焦点抢回容器（白框消失，用户定案：任何
      // 鼠标点击白框都消失——含点击当前选中项本身）
      const zone = fileZoneRef.current;
      if (!zone) return;
      if (document.activeElement?.classList?.contains('file-list-item')) {
        zone.focus();
      }
    };
    const onMouseUp = () => {
      mouseDownRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("click", onClickCapture);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("click", onClickCapture);
    };
  }, []);

  // Clear selection on path change (unless scrollToFileName was just cleared after scroll-to)
  const prevScrollToRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!scrollToFileName && prevScrollToRef.current === undefined) {
      setSelectedFiles(new Set());
      setLastSelectedPath(null);
      setCursorPath(null);
    }
    prevScrollToRef.current = scrollToFileName;
  }, [currentPath, scrollToFileName]);

  /**
   * 选择核心逻辑（点击/方向键/Shift 范围共用）：
   * - range：Shift 范围选择——锚点（lastSelectedPath）固定，游标 = 目标项；
   *   列表 = 扁平序连续区间，网格 = 锚点↔游标为对角线的矩形（跨分类），
   *   布局取与渲染同源的 layoutRef（缺失时退化为扁平序区间）；
   *   游标行较短时以锚点行为准（anchorSpan 列区间不收缩，短行取全部）；
   * - toggle：Ctrl 点击加/减选中，锚点与游标同步到点击项；
   * - 普通选择：单选并同步锚点与游标。
   */
  const handleSelect = (file: IFile, toggle: boolean, range: boolean) => {
    const newSelection = new Set(toggle ? selectedFiles : []);

    if (range) {
      const layout = fileListLayoutRef.current;
      if (lastSelectedPath && layout && layout.items.length > 0) {
        const anchorSpan = viewMode === 'grid'
          ? computeAnchorRowSpan(layout.items, lastSelectedPath, selectedFiles)
          : null;
        for (const p of computeShiftRange(layout.items, lastSelectedPath, file.path, viewMode, anchorSpan)) {
          newSelection.add(p);
        }
        setCursorPath(file.path);
      } else if (lastSelectedPath) {
        // 布局未就绪：退化为扁平序连续区间
        const start = sortedFiles.findIndex((f) => f.path === lastSelectedPath);
        const end = sortedFiles.findIndex((f) => f.path === file.path);
        if (start !== -1 && end !== -1) {
          const low = Math.min(start, end);
          const high = Math.max(start, end);
          for (let i = low; i <= high; i++) {
            newSelection.add(sortedFiles[i].path);
          }
        } else {
          newSelection.add(file.path);
        }
        setCursorPath(file.path);
      } else {
        // 无锚点：Shift 从无选中开始 = 普通单选（锚点与游标 = 目标）
        newSelection.add(file.path);
        setLastSelectedPath(file.path);
        setCursorPath(file.path);
      }
    } else if (toggle) {
      if (selectedFiles.has(file.path)) {
        newSelection.delete(file.path);
      } else {
        newSelection.add(file.path);
      }
      setLastSelectedPath(file.path);
      setCursorPath(file.path);
    } else {
      newSelection.add(file.path);
      setLastSelectedPath(file.path);
      setCursorPath(file.path);
    }

    setSelectedFiles(newSelection);
  };

  /**
   * 键盘 Enter 进入目录后的「选中首项」落地：目标目录加载完成
   * （currentPath 与待选路径一致）时选中排序后的首个条目——连续
   * Enter 可以逐层进入/打开；空目录无可选则直接消费标记。声明在
   * 「路径变化清空选择」效果之后：先清空旧选择，再选中新目录首项。
   */
  useEffect(() => {
    const target = selectFirstAfterEnterRef.current;
    if (!target) return;
    if (currentPath !== target) {
      // 导航未达预期（回退/失败）：放弃待选首项，避免误选其他目录
      selectFirstAfterEnterRef.current = null;
      return;
    }
    selectFirstAfterEnterRef.current = null;
    if (sortedFiles.length === 0) return;
    handleSelect(sortedFiles[0], false, false);
  }, [currentPath, sortedFiles]); // eslint-disable-line react-hooks/exhaustive-deps -- handleSelect 为稳定逻辑（渲染期重建，无需列入）

  const executePasteAction = useCallback(async () => {
    // Object Panel / 设置页等虚拟页无粘贴语义（与仪表盘/回收站同源守卫）
    if (isObjectsPath(currentPath) || isObjectSearchPath(currentPath) || isSettingsPath(currentPath) || isSettingsSearchPath(currentPath) || isPluginPath(currentPath)) return;
    let source = clipboard;
    if (!source || source.files.length === 0) {
      // 应用内剪贴板为空 → 读取系统剪贴板（GTK/Qt 文件管理器复制的
      // text/uri-list）。仅取本地文件；无文件时静默（文本粘贴无语义）。
      try {
        const external = await window.electron?.clipboardReadExternal?.();
        if (external && external.files.length > 0) {
          source = external;
          // 记住外部内容：首次 Ctrl+V 后右键菜单与其他窗口也能继续粘贴
          void window.electron?.clipboardSet({ files: external.files, operation: 'copy' });
        }
      } catch { /* 平台不支持外部剪贴板读取：按无内容处理 */ }
    }
    if (source && source.files.length > 0) {
      // 搜索态粘贴目标 = 发起搜索的目录（与背景落点同语义——
      // search:// 虚拟路径不是真实目录）
      const target = isSearchPath(currentPath)
        ? (parseSearchPath(currentPath)?.dir ?? currentPath)
        : currentPath;
      const existingNames = files.map((f) => f.name);
      await pasteFiles(
        source.files,
        source.operation,
        target,
        existingNames,
        source.operation === 'cut' ? clearClipboard : undefined,
        () => loadPath(currentPath),
        (conflicts) => onConflictDialog(conflicts, target, existingNames),
      );
    }
  }, [clipboard, files, currentPath, clearClipboard, loadPath, onConflictDialog]);

  // Keyboard Shortcuts
  useEffect(() => {
    if (!isActive) return;

    const handleKeyDown = async (e: KeyboardEvent) => {
      // Don't handle shortcuts when focus is on an input/textarea, or when dialogs/context-menus are open
      // md-* 文本域宿主也须拦截：其内部输入框在 shadow root，事件到 window
      // 时 e.target 已重定向为宿主（tag 非 INPUT）——不拦截会在筛选输入框
      // 键入时触发文件区快捷键/type-ahead，打乱所选条目
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'MD-OUTLINED-TEXT-FIELD' || tag === 'MD-FILLED-TEXT-FIELD') return;
      if (document.querySelector('md-dialog[open], .context-menu, [role="dialog"]')) return;

      // Ctrl+A 全选：位于键盘分区守卫**之前**——焦点不在输入框/对话框内
      // 时（无论落在导航栏/侧边栏/标签栏/顶栏等哪个分区），都全选当前
      // 文件区的条目；否则浏览器默认行为会全选整个 Web UI 的文字。
      // 全选后锚点 = 首项、游标 = 末项（显示序）：后续 Shift+方向键
      // 从全选包围盒的整体边界扩/缩（与框选同语义），而非塌缩到单项
      if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
        e.preventDefault();
        const allPaths = new Set(sortedFiles.map(f => f.path));
        setSelectedFiles(allPaths);
        if (sortedFiles.length > 0) {
          setLastSelectedPath(sortedFiles[0].path);
          setCursorPath(sortedFiles[sortedFiles.length - 1].path);
        }
        // review 24：全选 = 换选——白框消失（焦点回容器）
        fileZoneRef.current?.focus();
        return;
      }

      // 剪贴板快捷键（Ctrl+C/X/V）与 Ctrl+A 同属**全局文件操作**：必须
      // 位于键盘分区守卫之前——从文件区复制后经侧边栏/标签页/面包屑
      // 导航（焦点停留在这些分区）再按 Ctrl+V 时，分区守卫会让粘贴
      // 静默失效（用户反馈「复制后 Ctrl+V 不能粘贴」的根因）。输入框/
      // 对话框守卫仍在上方，地址栏文本粘贴不受影响。
      if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
        if (selectedFiles.size > 0) {
          const filesToCopy = sortedFiles.filter(f => selectedFiles.has(f.path));
          copy(filesToCopy);
          copyToClipboard(selectedFiles.size);
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key === 'x') {
        if (selectedFiles.size > 0) {
          const filesToCut = sortedFiles.filter(f => selectedFiles.has(f.path));
          cut(filesToCut);
          cutToClipboard(selectedFiles.size);
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key === 'v') {
        e.preventDefault();
        void executePasteAction();
        return;
      }

      // 键盘分区守卫：焦点在导航栏/侧边栏/顶栏等分区内时，由分区自身的
      // onKeyDown 处理（方向键移动/Enter 激活），文件区快捷键不插手。
      // 双重判定：e.target 可能因分区激活的变体切换而脱离 DOM（closest 失效），
      // 此时再以当前焦点元素兜底（分区内已 stopPropagation，双保险）
      const zoneEl = (e.target as HTMLElement)?.closest?.('[data-kb-zone]');
      const activeZone = (document.activeElement as HTMLElement | null)?.closest?.('[data-kb-zone]');
      if (
        (zoneEl && zoneEl.getAttribute('data-kb-zone') !== 'files') ||
        (activeZone && activeZone.getAttribute('data-kb-zone') !== 'files')
      ) {
        return;
      }

      // 方向键：选择相邻文件（列表=显示序上下左右；网格=二维移动），
      // 阻止默认滚动行为；超出视野时经 scrollToPath 滚动过去。
      // Ctrl+方向键：网格跳行首/行尾列与首/末行；列表跳首/末项。
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const layout = fileListLayoutRef.current;
        if (!layout || sortedFiles.length === 0) return;
        e.preventDefault();
        let target: IFile | null;
        if (e.ctrlKey) {
          target = computeCtrlArrowTarget(layout.items, cursorPath ?? lastSelectedPath, e.key, viewMode);
        } else {
          // 从键盘游标起步（Shift 按住时游标前进、锚点固定，范围扩展/收缩）；
          // 游标缺失（从未选中）时退化为锚点/无锚点语义（取首末项）
          target = computeArrowTarget(layout.items, cursorPath ?? lastSelectedPath, e.key, viewMode);
        }
        if (target) {
          if (e.shiftKey) {
            // Shift+方向键：选区边缘随游标移动——向外扩、往回缩（矩形对角线
            // 语义，锚点固定；每次按键必有可见变化，见 computeShiftArrowRange）
            const range = computeShiftArrowRange(
              layout.items,
              selectedFiles,
              lastSelectedPath,
              target.path,
              e.key,
              viewMode,
            );
            if (range) {
              setSelectedFiles(range);
              setCursorPath(target.path);
              if (!lastSelectedPath) setLastSelectedPath(target.path);
            }
          } else {
            handleSelect(target, false, false);
          }
          setKeyboardScrollPath(target.path);
        }
        // review 24：任何换选手段白框消失——方向键移动后焦点回容器
        // （进站白框在选中行上、行焦点环随失焦消失）
        fileZoneRef.current?.focus();
        return;
      }

      // Home/End：跳首/末项；PageUp/PageDown：翻页（按显示序步进估算）
      if (e.key === 'Home' || e.key === 'End' || e.key === 'PageUp' || e.key === 'PageDown') {
        if (sortedFiles.length === 0) return;
        e.preventDefault();
        let idx = sortedFiles.findIndex((f) => f.path === (cursorPath ?? lastSelectedPath));
        if (e.key === 'Home') idx = 0;
        else if (e.key === 'End') idx = sortedFiles.length - 1;
        else {
          // 翻页步长：列表按 10 项估算；网格按 2 行 × 列数估算
          const layout = fileListLayoutRef.current;
          const cols = layout ? layout.columns : 1;
          const step = viewMode === 'grid' ? Math.max(cols * 2, 2) : 10;
          idx = e.key === 'PageDown'
            ? Math.min((idx === -1 ? 0 : idx) + step, sortedFiles.length - 1)
            : Math.max((idx === -1 ? sortedFiles.length - 1 : idx) - step, 0);
        }
        const target = sortedFiles[idx];
        if (target) {
          handleSelect(target, false, e.shiftKey);
          setKeyboardScrollPath(target.path);
        }
        // review 24：换选后白框消失——焦点回容器
        fileZoneRef.current?.focus();
        return;
      }

      // Enter：打开游标/单选条目（目录进入、文件打开）；空选择且为真实目录时返回上级
      if (e.key === 'Enter') {
        e.preventDefault();
        const path = cursorPath ?? (selectedFiles.size === 1 ? Array.from(selectedFiles)[0] : null);
        if (path) {
          const f = files.find((x) => x.path === path);
          if (f) {
            // 键盘 Enter 进入目录：加载完成后选中新目录首个条目——
            // 「继续按下回车，可以再进入一层/打开这个文件」
            if (f.isDirectory) selectFirstAfterEnterRef.current = f.path;
            void handleNavigate(f);
          }
        } else if (currentPath !== 'app://dashboard' && currentPath !== 'trash://') {
          void handleUp();
        }
        return;
      }

      // Escape：取消文件选择（右键菜单/对话框打开时本 handler 已早退，
      // 由各自组件先消费 ESC——「先关上层组件，再取消选择」的层级语义）
      if (e.key === 'Escape') {
        if (selectedFiles.size > 0 || lastSelectedPath || cursorPath) {
          e.preventDefault();
          // 与 handleDeselectAll 同语义（锚点/游标一并清空）
          setSelectedFiles(new Set());
          setLastSelectedPath(null);
          setCursorPath(null);
          // review 24：换选（清空）后白框消失——焦点回容器
          fileZoneRef.current?.focus();
        }
        return;
      }

      // Space：切换游标条目选中（不触发列表滚动）
      if (e.key === ' ') {
        if (cursorPath) {
          e.preventDefault();
          const next = new Set(selectedFiles);
          if (next.has(cursorPath)) next.delete(cursorPath);
          else next.add(cursorPath);
          setSelectedFiles(next);
          setLastSelectedPath(cursorPath);
          // review 24：Space 切换选中 = 换选——白框消失（焦点回容器）
          fileZoneRef.current?.focus();
        }
        return;
      }

      // Type-ahead 键入定位：文件区/空白焦点下键入字符 → 累积前缀并
      // 跳到名称匹配的首个条目（1.5s 空闲重置；无匹配时回退为仅本次按键）
      if (
        e.key.length === 1 &&
        e.key !== ' ' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        sortedFiles.length > 0
      ) {
        const ta = typeAheadRef.current;
        const now = Date.now();
        if (now - ta.lastTime > 1500) ta.buffer = '';
        ta.lastTime = now;
        ta.buffer += e.key.toLowerCase();
        let target = sortedFiles.find((f) => f.name.toLowerCase().startsWith(ta.buffer));
        if (!target) {
          ta.buffer = e.key.toLowerCase();
          target = sortedFiles.find((f) => f.name.toLowerCase().startsWith(ta.buffer));
        }
        if (target) {
          e.preventDefault();
          handleSelect(target, false, false);
          setKeyboardScrollPath(target.path);
        }
        return;
      }

      if (e.key === 'F5') {
        e.preventDefault();
        loadPath(currentPath);
        return;
      }

      if (e.key === 'Delete') {
        e.preventDefault();
        if (selectedFiles.size > 0) {
          const paths = Array.from(selectedFiles);
          // 回收站内 Delete 即为永久删除（已经进回收站，无法再进一次）
          if (currentPath === 'trash://') {
            const names = paths.map((p) => p.split('/').pop() || '');
            const message = await buildPermanentDeleteMessage(paths);
            const ok = await onConfirmDialog(
              t('context_menu.delete_permanent'),
              message,
            );
            if (ok) await removeTrashItems(names, () => loadPath(currentPath));
          } else if (e.shiftKey) {
            const message = await buildPermanentDeleteMessage(paths);
            const ok = await onConfirmDialog(
              t('context_menu.delete_permanent'),
              message,
            );
            if (ok) await deleteFilesPermanently(paths, () => loadPath(currentPath));
          } else {
            // 普通删除进回收站，无需确认（回收站可还原）
            await trashFiles(paths, () => loadPath(currentPath));
          }
        }
        return;
      }

    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, sortedFiles, selectedFiles, lastSelectedPath, cursorPath, currentPath, files, loadPath, clipboard, onConfirmDialog, viewMode, handleSelect]);

  const handleBackgroundContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();

    // Object Panel 背景菜单：仅刷新（对象页无新建/粘贴/属性语义）
    if (isObjectsPath(currentPath) || isObjectSearchPath(currentPath)) {
      onContextMenu(e, null);
      onBgMenuItems([
        {
          label: t('context_menu.refresh'),
          icon: 'refresh',
          action: () => loadPath(currentPath),
        },
      ]);
      return;
    }

    // 搜索态背景菜单：结果跨目录散落，新建/粘贴/属性均无语义——
    // 仅提供刷新（重跑搜索）与在此打开终端（回发起搜索的目录）。
    if (isSearchPath(currentPath)) {
      const parsed = parseSearchPath(currentPath);
      const baseDir = parsed?.dir ?? '/';
      onContextMenu(e, null);
      onBgMenuItems([
        {
          label: t('context_menu.refresh'),
          icon: 'refresh',
          action: () => loadPath(currentPath),
        },
        { label: '', divider: true, action: () => {} },
        {
          label: t('context_menu.open_terminal'),
          icon: 'terminal',
          action: () => onOpenTerminalAt(baseDir),
        },
        {
          label: t('context_menu.open_in_terminal'),
          icon: 'terminal',
          action: () => { void openInDefaultTerminal(baseDir); },
        },
      ]);
      return;
    }

    // 回收站背景菜单：清空 / 刷新 / 属性（回收站自身属性，与普通目录
    // 背景菜单「属性」同款语义——App 侧经 fs:stat / get-dir-info /
    // get-directory-size 的 trash 映射补全真实信息）
    if (currentPath === 'trash://') {
      onContextMenu(e, null);
      onBgMenuItems([
        {
          label: t('trash.empty_trash'),
          icon: 'delete_sweep',
          action: () => {
            void onConfirmDialog(t('trash.empty_trash'), t('trash.empty_confirm')).then((ok) => {
              if (ok) void emptyTrash(() => loadPath(currentPath));
            });
          },
        },
        { label: '', divider: true, action: () => {} },
        {
          label: t('context_menu.refresh'),
          icon: 'refresh',
          action: () => loadPath(currentPath),
        },
        { label: '', divider: true, action: () => {} },
        {
          label: t('context_menu.properties'),
          icon: 'info',
          action: () => {
            onPropertiesFile({
              name: t('trash.title'),
              path: 'trash://',
              isDirectory: true,
              size: 0,
              mtime: new Date(0),
              mime: 'inode/directory',
            });
          },
        },
      ]);
      return;
    }
        
    const currentFolderAsFile: IFile = {
      name: currentPath.split('/').pop() || currentPath,
      path: currentPath,
      isDirectory: true,
      size: 0,
      mtime: new Date(),
      mime: null
    };

    const customItems = [
      {
        label: t('context_menu.refresh'),
        icon: 'refresh',
        action: () => loadPath(currentPath)
      },
      { label: '', divider: true, action: () => {} },
      {
        label: t('context_menu.new_folder'),
        icon: 'create_new_folder',
        action: () => {
          const existingNames = files.map(f => f.name);
          void (async () => {
            const rawName = await onCreateDialog('folder', t('dialog.create.default_folder'), existingNames);
            if (rawName) {
              // NameInputDialog 对目录名补尾斜杠（isDir）——剥离后作为
              // 条目名（定位/选中按无斜杠名字匹配）
              const name = rawName.replace(/\/$/, '');
              const newPath = currentPath + '/' + name;
              await createDirectory(newPath, () => {
                void loadPath(currentPath);
                // 新建项选中并滚动到可见（review 5）——复用定位管线
                //（pendingSelectFile → FileList scrollToRow + 选中）
                onRevealFile(newPath, name);
              });
            }
          })();
        },
      },
      {
        label: t('context_menu.new_file'),
        icon: 'note_add',
        action: () => {
          const existingNames = files.map(f => f.name);
          void (async () => {
            const name = await onCreateDialog('file', t('dialog.create.default_file'), existingNames);
            if (name) {
              const newPath = currentPath + '/' + name;
              await createFile(newPath, () => {
                void loadPath(currentPath);
                // 新建项选中并滚动到可见（review 5）
                onRevealFile(newPath, name);
              });
            }
          })();
        },
      },
      ...(clipboard && clipboard.files.length > 0 ? [
        { label: '', divider: true, action: () => {} } as ContextMenuItem,
        {
          label: t('context_menu.paste'),
          icon: 'content_paste',
          action: () => executePasteAction(),
        } as ContextMenuItem,
        { label: '', divider: true, action: () => {} } as ContextMenuItem,
      ] : []),
      {
        label: t('context_menu.open_terminal'),
        icon: 'terminal',
        action: () => onOpenTerminalAt(currentPath)
      },
      {
        label: t('context_menu.open_in_terminal'),
        icon: 'terminal',
        action: () => { void openInDefaultTerminal(currentPath); }
      },
      { label: '', divider: true, action: () => {} },
      {
        label: t('context_menu.properties'),
        icon: 'info',
        action: () => {
          onPropertiesFile(currentFolderAsFile);
        }
      }
    ];

    onContextMenu(e, null);
    onBgMenuItems(customItems);
  }, [currentPath, files, clipboard, onCreateDialog, loadPath, executePasteAction, onOpenTerminalAt, onPropertiesFile, onContextMenu, onBgMenuItems, onConfirmDialog, onRevealFile]);

  // ── Stable callback wrappers for FileList (ref pattern to prevent unnecessary re-renders) ──
  const handleSelectRef = useRef(handleSelect);
  // eslint-disable-next-line react-hooks/refs -- keep ref in sync with latest handler
  handleSelectRef.current = handleSelect;
  const selectedFilesForFileListRef = useRef(selectedFiles);
  // eslint-disable-next-line react-hooks/refs -- keep ref in sync during render for stable callbacks
  selectedFilesForFileListRef.current = selectedFiles;
  const filesForFileListRef = useRef(files);
  // eslint-disable-next-line react-hooks/refs -- keep ref in sync during render for stable callbacks
  filesForFileListRef.current = files;
  /** 显示序列表引用（与 FileList 渲染同源）：批量重命名按当前排序/分组
   *  模式的视觉顺序取选中集——列表=从上到下，网格=行主序 */
  const sortedFilesForFileListRef = useRef(sortedFiles);
  // eslint-disable-next-line react-hooks/refs -- keep ref in sync during render for stable callbacks
  sortedFilesForFileListRef.current = sortedFiles;
  const handleDropOnTargetRef = useRef(handleDropOnTarget);
  // eslint-disable-next-line react-hooks/refs -- keep ref in sync with latest handler
  handleDropOnTargetRef.current = handleDropOnTarget;

  const handleFileContextMenu = useCallback((e: React.MouseEvent, file: IFile) => {
    const currentSelection = selectedFilesForFileListRef.current;
    if (file && !currentSelection.has(file.path)) {
      handleSelectRef.current(file, false, false);
    }
    // 右键命中已选中文件时，把完整选中集传给上层菜单，批量操作才会作用于全部选中项；
    // 按显示顺序（sortedFiles，与 FileList 渲染完全同序）过滤——
    // 批量重命名对话框的文件顺序 = 当前排序/分组模式下的视觉顺序
    const selected = currentSelection.has(file.path)
      ? sortedFilesForFileListRef.current.filter((f) => currentSelection.has(f.path))
      : [file];

    // 搜索模式：结果散落在多个子目录，App 的常规文件菜单（解压/固定到侧边栏等
    // 依赖同目录语义）不适用——改用本地菜单：打开 / 定位到所在文件夹 / 复制 /
    // 剪切 / 删除 / 属性。删除后重跑搜索刷新结果列表。
    // 回收站内的搜索是按名称过滤（虚拟目录），条目仍是回收站条目——
    // 必须走 App 的回收站菜单（还原/永久删除），不做拦截。
    if (searchActive && currentPath !== 'trash://') {
      const items: ContextMenuItem[] = [
        {
          label: t('context_menu.open'),
          icon: 'open_in_new',
          action: () => {
            if (file.isDirectory) {
              loadPath(file.path, true);
            } else {
              // 无默认处理程序 → 改弹「打开方式」对话框
              void openFile(file.path).then((err) => {
                if (err === OPEN_NO_HANDLER) onOpenWithFile(file);
              });
            }
          },
        },
        {
          label: t('search.locate'),
          icon: 'folder_open',
          action: () => {
            // 目标就在被搜索目录内时，父目录 = currentPath——直接
            // onRevealFile 不会触发目录重载（initialPath 不变），搜索
            // 结果列表保持原样、定位看似「没反应」。必须先 loadPath
            // 退出搜索并加载父目录，再走定位提示选中目标条目。
            const parent = file.path.substring(0, file.path.lastIndexOf('/')) || '/';
            void (async () => {
              await loadPath(parent);
              onRevealFile(file.path, file.name);
            })();
          },
        },
        { label: '', divider: true, action: () => {} },
        {
          label: t('context_menu.copy'),
          icon: 'content_copy',
          action: () => {
            copy(selected);
            copyToClipboard(selected.length);
          },
        },
        {
          label: t('context_menu.cut'),
          icon: 'content_cut',
          action: () => {
            cut(selected);
            cutToClipboard(selected.length);
          },
        },
        {
          label: t('context_menu.delete'),
          icon: 'delete',
          action: () => {
            void trashFiles(selected.map((f) => f.path), () => {
              // 删除后带当前过滤选项重跑搜索，刷新结果列表
              void handleSearch(searchQueryRef.current, searchOptionsRef.current);
            });
          },
        },
        { label: '', divider: true, action: () => {} },
        {
          label: t('context_menu.properties'),
          icon: 'info',
          action: () => {
            onPropertiesFile(file);
          },
        },
      ];
      onContextMenu(e, null);
      onBgMenuItems(items);
      return;
    }

    onContextMenu(e, file, selected);
  }, [onContextMenu, searchActive, currentPath, onRevealFile, onBgMenuItems, onPropertiesFile, copy, cut, loadPath, handleSearch, onOpenWithFile]);

  const handleDeselectAll = useCallback(() => {
    setSelectedFiles(new Set());
    // 清空锚点与游标：方向键导航与 Shift 范围选择都从 lastSelectedPath
    // 起步，取消选中后必须同步清除，否则会以旧锚点为基准跳到意料之外的位置
    setLastSelectedPath(null);
    setCursorPath(null);
  }, []);

  /**
   * 橡皮筋框选回传（FileList → useRubberBandSelection）：
   * - replace（无修饰键覆盖框选）：锚点 = 拖拽**起点**命中条目、游标 =
   *   拖拽**终点**命中条目（框选包围盒的对角两角，由 hook 按中心距离
   *   就近取；起终点重合的微小框退化为框选集首个文件）——后续
   *   Shift+方向键从框选整体向外扩/往回缩，而不是塌缩到单个文件；
   * - union/intersection/difference（Ctrl/Shift 组合）：保留现有锚点/游标
   *   不变，后续方向键/Shift 范围选择仍以最近一次单击的位置为基准。
   */
  const handleBoxSelect = useCallback(
    (
      paths: Set<string>,
      mode?: "replace" | "union" | "intersection" | "difference",
      corners?: { startPath: string | null; endPath: string | null },
    ) => {
      setSelectedFiles(paths);
      if (mode === "replace") {
        const startItem =
          corners && corners.startPath && corners.startPath !== corners.endPath
            ? (sortedFiles.find((f) => f.path === corners.startPath) ?? null)
            : null;
        const endItem = startItem && corners?.endPath
          ? (sortedFiles.find((f) => f.path === corners.endPath) ?? null)
          : null;
        const anchor = startItem ?? (sortedFiles.find((f) => paths.has(f.path)) ?? null);
        const cursor = endItem ?? anchor;
        setLastSelectedPath(anchor ? anchor.path : null);
        setCursorPath(cursor ? cursor.path : null);
      }
    },
    [sortedFiles],
  );

  const handleDropOnFolderCallback = useCallback(
    (draggedFiles: IFile[], targetPath: string, operation: "move" | "copy") =>
      handleDropOnTargetRef.current(draggedFiles, targetPath, operation, filesForFileListRef.current, currentPathRef.current),
    []
  );

  // ── 拖放到标签页/侧边栏条目的请求（由 TabBar/Sidebar 触发，App 转发到这里）──
  useEffect(() => {
    if (!pendingDrop) return;
    // Object Panel / 设置页虚拟页不是真实目录：不接收拖放
    if (isObjectsPath(currentPathRef.current) || isObjectSearchPath(currentPathRef.current) || isSettingsPath(currentPathRef.current) || isSettingsSearchPath(currentPathRef.current)) {
      onPendingDropHandled?.();
      return;
    }
    // 目标：侧边栏落点用显式 targetPath，标签页落点用当前目录；
    // 搜索态标签页落点 = 发起搜索的目录（决策 D6：搜索页背景语义）
    const searchBase = isSearchPath(currentPathRef.current)
      ? (parseSearchPath(currentPathRef.current)?.dir ?? currentPathRef.current)
      : currentPathRef.current;
    const targetPath = pendingDrop.targetPath ?? searchBase;
    if (targetPath === 'app://dashboard') {
      onPendingDropHandled?.();
      return;
    }
    // 拖到回收站（回收站标签页或侧边栏 Trash 条目）= 移入回收站
    if (targetPath === 'trash://') {
      void trashFiles(
        pendingDrop.files.map((f) => f.path),
        () => loadPathRef.current?.('trash://'),
      );
      onPendingDropHandled?.();
      return;
    }
    if (pendingDrop.targetPath) {
      // 侧边栏落点：目标不是当前目录，先拉目标目录列表（供冲突检测）
      // 再走完整落点管线（动作对话框 → 冲突 → 批量任务）
      void (async () => {
        try {
          const { data: targetFiles } = await FileSystemService.listDir(targetPath);
          void handleDropOnTargetRef.current(
            pendingDrop.files,
            targetPath,
            pendingDrop.operation,
            targetFiles,
            pendingDrop.sourcePath,
          );
        } catch {
          showToast(t('drop.target_unreadable'), 'error');
        } finally {
          onPendingDropHandled?.();
        }
      })();
      return;
    }
    void handleDropOnTargetRef.current(
      pendingDrop.files,
      currentPathRef.current,
      pendingDrop.operation,
      filesForFileListRef.current,
      pendingDrop.sourcePath,
    );
    onPendingDropHandled?.();
  }, [pendingDrop, onPendingDropHandled]);

  const stableHandleSelect = useCallback((file: IFile, toggle: boolean, range: boolean) => {
    handleSelectRef.current(file, toggle, range);
  }, []);

  return (
    <div style={{ display: isActive ? 'flex' : 'none', flexDirection: 'column', flex: 1, height: '100%', overflow: 'hidden' }}>
      {/* Top Bar（键盘分区三站：topbar-up 返回上级键 / topbar-omnibar 地址栏内 / topbar-sort 分类排序） */}
      {(currentPath !== 'app://dashboard') && (
        /* 左右 padding 8px：返回上级键距左侧分界线与距地址栏间隙（gap 8px）一致；
           右侧分类排序/收起把手贴紧右边界（与标签页栏新建标签按钮 8px 同款）。
           flex-wrap：展开态地址栏低于 OMNIBAR_MIN_WIDTH_EXPANDED 时右上角
           控件组自动换到第二行（地址栏独占第一行）；折叠态地址栏 min-width 0
           可无限收缩、永不换行——纯 flex 布局实时响应窗口宽度。
           底部分界线：换行时着色（outline-variant），未换行透明——常驻
           1px 占位避免着色切换引起内容行 1px 跳动；换行时分界线下移 8px
           （padding-bottom 8，与控件行留出呼吸间距） */
        <div
          ref={topBarRef}
          style={{
            flexShrink: 0,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px',
            marginBottom: (isSettingsPath(currentPath) || isSettingsSearchPath(currentPath) || isPluginPath(currentPath)) ? 0 : '16px',
            padding: '8px 8px 0',
            paddingBottom: topBarWrapped ? 8 : 0,
            borderBottom: '1px solid',
            borderBottomColor: topBarWrapped ? 'var(--md-sys-color-outline-variant)' : 'transparent',
          }}
        >
          {(showUndoButton || showUpButton) && (
            <span ref={upZoneRef} data-kb-zone="topbar-up" onKeyDown={handleTopBarKeyDown} style={{ display: 'inline-flex', flexShrink: 0, gap: 4 }}>
              {showUndoButton && (
                <IconButton
                  onClick={handleUndo}
                  disabled={!canUndo}
                  variant="standard"
                  title={t('settings.back_button_undo')}
                  ariaLabel={t('settings.back_button_undo')}
                >
                  {/* 撤回：Material Symbols 的 undo（带弧度的回退箭头） */}
                  <Icon name="undo" />
                </IconButton>
              )}
              {showUpButton && (
                <IconButton
                  onClick={handleUp}
                  disabled={!canNavigateUp(currentPath)}
                  variant="standard"
                  title={t('settings.back_button_up')}
                  ariaLabel={t('settings.back_button_up')}
                >
                  <Icon name="arrow_upward" />
                </IconButton>
              )}
            </span>
          )}
          <div ref={omnibarZoneRef} data-kb-zone="topbar-omnibar" onKeyDown={handleTopBarKeyDown} style={{ flex: 1, overflow: 'hidden', minWidth: effectiveSortCollapsed ? 0 : OMNIBAR_MIN_WIDTH_EXPANDED }}>
            <Omnibar
              currentPath={displayPath}
              searchStateEnabled
              active={isActive}
              onNavigate={(p: string) => loadPath(p, true)}
              onSearch={(q: string) => {
                // 搜索态重搜（标签页已在搜索状态）：沿用本次会话的筛选
                // 选项（「输入 + 下方选项一起拼接成 url」，feedback A1）
                const parsed = isSearchPath(currentPathRef.current)
                  ? parseSearchPath(currentPathRef.current)
                  : null;
                void handleSearch(q, parsed ? { ...searchOptionsRef.current } : undefined);
              }}
              onCloseSearch={() => {
                void handleCloseSearch();
              }}
              onSearchContextMenu={onSearchContextMenu}
              onDropFiles={handleDropOnBreadcrumb}
              onDropExternalFiles={handleExternalDropOnBreadcrumb}
            />
          </div>
          <div ref={sortZoneRef} data-kb-zone="topbar-sort" onKeyDown={handleTopBarKeyDown} style={{ flexShrink: 0, marginLeft: 'auto' }}>
            {/* Object Panel / 设置页无排序/视图语义：空占位（布局 hooks 依赖
                该 ref），topbar-sort 键盘分区已跳过注册 */}
            {!isObjectsPath(currentPath) && !isObjectSearchPath(currentPath) && !isSettingsPath(currentPath) && !isPluginPath(currentPath) && (
              <SortControls
                sortBy={sortBy}
                sortOrder={sortOrder}
                groupingEnabled={groupingEnabled}
                groupingForced={searchGroupActive}
                viewMode={viewMode}
                collapsed={effectiveSortCollapsed}
                autoCollapse={sortControlsAutoCollapse}
                onCollapsedChange={onSortControlsCollapsedChange}
                onSortByChange={onSortByChange}
                onSortOrderChange={onSortOrderChange}
                onGroupingToggle={onGroupingToggle}
                onViewModeChange={onViewModeChange}
              />
            )}
          </div>
        </div>
      )}

      {currentPath === 'app://dashboard' ? (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, height: '100%', overflow: 'hidden' }}>
          <Dashboard
            onNavigate={(p: string) => loadPath(p, true)}
            onOpenFile={(p: string) => {
              void openFile(p).then((err) => {
                // Dashboard 只给出路径串——无默认处理程序时构造最小
                // IFile 交给「打开方式」对话框（与右键/双击同语义）
                if (err === OPEN_NO_HANDLER) {
                  onOpenWithFile({
                    name: p.split('/').pop() || p,
                    path: p,
                    isDirectory: false,
                    size: 0,
                    mtime: new Date(),
                    mime: null,
                  });
                }
              });
            }}
            pinnedItems={dashboardPinned}
            onPinItem={onDashboardPinItem}
            onPinObject={onDashboardPinObject}
            onMovePinAcross={onMovePinAcross}
            onRemovePin={onDashboardRemovePin}
            onReorderPin={onDashboardReorderPin}
            marqueeEnabled={marqueeEnabled}
            showHomeStorageUsage={showHomeStorageUsage}
            filledIcons={filledIcons}
          />
        </div>
      ) : isObjectsPath(currentPath) || isObjectSearchPath(currentPath) ? (
        // Object Panel（objects:// 虚拟页集 + objectsearch:// 搜索形态）：
        // 独占内容区（与仪表盘同构）；对象搜索虚拟路径以基准对象页
        // （根/类页）+ searchQuery 渲染。review 7 #5 布局抽离：搜索态
        // 条件在 ObjectSearchFilterBar（面板上方 band，与文件搜索同构）、
        // 历史在 search-recent——ObjectPanel 只留内容
        <div
          className="object-view-wrapper"
          style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}
        >
          {(() => {
            const searchParsed = isObjectSearchPath(currentPath) ? parseObjectSearchPath(currentPath) : null;
            return (
              <>
                {searchParsed && (
                  <ObjectSearchFilterBar
                    keyboardCycle
                    page={searchParsed.className === null
                      ? 'root'
                      : (searchParsed.className === 'process'
                        ? 'process'
                        : (searchParsed.className === 'storage' ? 'storage' : 'other'))}
                    query={objectSearchQuery}
                    resultCount={objectSearchInfo?.count ?? 0}
                    classIds={objectSearchInfo?.classIds ?? []}
                    excludedClasses={searchParsed.excludedClasses}
                    excludedKinds={searchParsed.excludedKinds}
                    filterMode={searchParsed.filterMode}
                    pidConds={searchParsed.pidConds}
                    onToggleClassFilter={handleToggleClassFilter}
                    onToggleStorageKind={handleToggleStorageKind}
                    onFilterModeChange={handleFilterModeChange}
                    onPidCondChange={handlePidCondChange}
                    onClear={() => loadPath(objectSearchBasePath(searchParsed), true)}
                  />
                )}
                {/* 最近搜索词条（根页浏览态；点击词条恢复搜索——上移到
                    search-recent 区域，与文件搜索布局一致，review 7 #5） */}
                {!isObjectSearchPath(currentPath)
                  && parseObjectsPath(currentPath)?.className == null
                  && objectSearchHistory.length > 0
                  && searchRecentCount > 0 && (
                  <div
                    className="search-recent"
                    data-kb-zone="object-recent"
                    onKeyDown={(e) => {
                      // review 21：roving 覆盖词条 chip + 「删除最近搜索」
                      // 清除按钮（此前只覆盖 chips，清除按钮键盘不可达）
                      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                      const chips = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('.search-recent-chip'));
                      const clear = e.currentTarget.querySelector<HTMLElement>('.search-recent-clear');
                      const items = clear ? [...chips, clear] : chips;
                      if (items.length === 0) return;
                      e.preventDefault();
                      e.stopPropagation();
                      const cur = document.activeElement as HTMLElement | null;
                      const idx = cur ? items.indexOf(cur) : -1;
                      const base = idx < 0 ? Math.min(objectRecentFocus, items.length - 1) : idx;
                      const next = (base + (e.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length;
                      if (next < chips.length) setObjectRecentFocus(next);
                      items[next]?.focus();
                    }}
                  >
                    <span className="search-recent-label">{t('objects.search_recent')}</span>
                    {objectSearchHistory.slice(0, searchRecentCount).map((q, idx) => (
                      <Button
                        key={q}
                        variant="text"
                        className="search-recent-chip"
                        tabIndex={idx === objectRecentFocus ? 0 : -1}
                        onClick={() => loadPath(buildObjectSearchPath(null, q), true)}
                      >
                        {q}
                      </Button>
                    ))}
                    <Button
                      variant="text"
                      className="search-recent-clear"
                      title={t('objects.search_clear_history')}
                      onClick={onObjectSearchHistoryClear}
                    >
                      <Icon name="delete" />
                    </Button>
                  </div>
                )}
              </>
            );
          })()}
          <Suspense fallback={null}>
            <ObjectPanel
              path={isObjectSearchPath(currentPath) ? objectSearchBasePath(parseObjectSearchPath(currentPath)!) : currentPath}
              inSearchState={isObjectSearchPath(currentPath)}
              excludedClasses={parseObjectSearchPath(currentPath)?.excludedClasses ?? []}
              excludedKinds={parseObjectSearchPath(currentPath)?.excludedKinds ?? []}
              filterMode={parseObjectSearchPath(currentPath)?.filterMode ?? null}
              pidConds={parseObjectSearchPath(currentPath)?.pidConds ?? []}
              onSearchViewInfoChange={setObjectSearchInfo}
              marqueeEnabled={marqueeEnabled}
              isActive={isActive}
              sparklineWindowSeconds={sparklineWindowSeconds}
              onNavigate={(p: string) => loadPath(p, true)}
              onOpenLocation={(p: string) => loadPath(p, true)}
              onLocateObject={onRevealFile}
              onMountDevice={onMountDevice}
              onUnmountDevice={onUnmountDevice}
              onEjectDevice={onEjectDevice}
              onTerminateProcess={onTerminateProcess}
              onNiceProcess={onNiceProcess}
              onUnlockPrivileged={onUnlockPrivileged}
              onPinObject={onPinObject}
              onBatchTerminate={onBatchTerminate}
              onBatchNice={onBatchNice}
              objectClassOrder={objectClassOrder}
              onObjectClassOrderChange={onObjectClassOrderChange}
              alertTempC={alertTempC}
              alertDiskPct={alertDiskPct}
              onNetworkToggle={onNetworkToggle}
              searchQuery={objectSearchQuery}
            />
          </Suspense>
        </div>
      ) : isPluginPath(currentPath) ? (
        <PluginView path={currentPath} isActive={isActive} plugins={plugins} />
      ) : (isSettingsPath(currentPath) || isSettingsSearchPath(currentPath)) ? (
        // 设置页/设置搜索（review 26 / 设置搜索）：独占内容区（与仪表盘/
        // 对象面板同构）；隐藏标签页不渲染内容（外观预览复用 .file-list-item
        // 等全局选择器常客类，常驻 DOM 会污染文件区查询——SettingsPage
        // 内部按 isActive 门控）
        <div
          className="object-view-wrapper settings-view-wrapper"
          style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}
        >
          {/* 最近搜索词条（根页浏览态；点击词条恢复搜索——位于地址栏与
              设置标题之间，与对象面板布局一致；roving 覆盖词条 + 清除按钮） */}
          {showSettingsRecent && (
            <div
              className="search-recent"
              data-kb-zone="settings-recent"
              onKeyDown={(e) => {
                // review 21 同款：←/→ 在词条 + 「清除历史」按钮间 roving
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                const chips = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('.search-recent-chip'));
                const clear = e.currentTarget.querySelector<HTMLElement>('.search-recent-clear');
                const items = clear ? [...chips, clear] : chips;
                if (items.length === 0) return;
                e.preventDefault();
                e.stopPropagation();
                const cur = document.activeElement as HTMLElement | null;
                const idx = cur ? items.indexOf(cur) : -1;
                const base = idx < 0 ? Math.min(settingsRecentFocus, items.length - 1) : idx;
                const next = (base + (e.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length;
                if (next < chips.length) setSettingsRecentFocus(next);
                items[next]?.focus();
              }}
            >
              <span className="search-recent-label">{t('objects.search_recent')}</span>
              {settingsSearchHistory.slice(0, searchRecentCount).map((q, idx) => (
                <Button
                  key={q}
                  variant="text"
                  className="search-recent-chip"
                  tabIndex={idx === settingsRecentFocus ? 0 : -1}
                  onClick={() => loadPath(buildSettingsSearchPath(null, q), true)}
                >
                  {q}
                </Button>
              ))}
              <Button
                variant="text"
                className="search-recent-clear"
                title={t('objects.search_clear_history')}
                onClick={onSettingsSearchHistoryClear}
              >
                <Icon name="delete" />
              </Button>
            </div>
          )}
          <SettingsPage
            path={currentPath}
            isActive={isActive}
            onNavigate={(p: string) => loadPath(p, true)}
            onPinSettings={onPinSettings}
          />
        </div>
      ) : (
        // 内置终端打开且预览可见时：内容行向下负外边距 24px（状态栏高度），
        // 预览/文件区延伸贴紧终端标题栏。层级：文件区 < 统计区（z 101）
        // < 预览区（z 200）< 终端（z 300）——预览压过统计区，
        // 三者都在内置终端下层
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            overflow: 'hidden',
            marginBottom: terminalOpen && previewState.kind !== 'hidden' ? -24 : 0,
          }}
        >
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
              limit={effectiveSearchLimit}
              resultsCapped={effectiveSearchLimit !== null && files.length >= effectiveSearchLimit}
              marqueeEnabled={marqueeEnabled}
              nameFilterOnly={currentPath === 'trash://'}
              searchPath={
                isSearchPath(currentPath)
                  ? (parseSearchPath(currentPath)?.dir ?? '')
                  : currentPath === 'trash://'
                    ? t('trash.title')
                    : undefined
              }
              onTypeChange={(type) => commitSearchOptions({ type })}
              onFilterCommit={(f) => commitSearchOptions({
                type: f.type,
                minSize: f.minSize,
                maxSize: f.maxSize,
                extensions: f.extensions,
              })}
              onClear={() => {
                // 清除搜索 = 回到发起搜索的目录（currentPath 已是
                // search:// 虚拟路径，再 loadPath(currentPath) 会重搜死循环）
                const parsed = parseSearchPath(currentPath);
                void loadPath(parsed ? parsed.dir : currentPath, true);
              }}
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
          {/* 最近搜索词条（搜索态显示；点击在记录目录重搜该词）。
              review 21：←/→ 在词条 + 「删除最近搜索」清除按钮间 roving；
              review 23：成为 search-recent Tab 停靠（数据 data-kb-zone 挂
              行容器 + 站注册——进站聚焦当前/首词条） */}
          {searchActive && fileSearchHistory.length > 0 && searchRecentCount > 0 && (
            <div
              ref={fileSearchRecentRef}
              className="search-recent"
              data-kb-zone="search-recent"
              onKeyDown={(e) => {
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                const chips = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('.search-recent-chip'));
                const clear = e.currentTarget.querySelector<HTMLElement>('.search-recent-clear');
                const items = clear ? [...chips, clear] : chips;
                if (items.length === 0) return;
                e.preventDefault();
                e.stopPropagation();
                const cur = document.activeElement as HTMLElement | null;
                const idx = cur ? items.indexOf(cur) : -1;
                const next = ((idx < 0 ? 0 : idx) + (e.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length;
                items[next]?.focus();
              }}
            >
              <span className="search-recent-label">{t('search.recent')}</span>
              {fileSearchHistory.slice(0, searchRecentCount).map((entry) => (
                <Button
                  key={`${entry.dir}:${entry.query}`}
                  variant="text"
                  className="search-recent-chip"
                  title={entry.dir}
                  onClick={() => { void runSearch(entry.dir, entry.query, {}); }}
                >
                  {entry.query}
                </Button>
              ))}
              <Button
                variant="text"
                className="search-recent-clear"
                title={t('search.clear_history')}
                onClick={onFileSearchHistoryClear}
              >
                <Icon name="delete" />
              </Button>
            </div>
          )}
          {/* 文件列表 + 预览面板行容器：预览区在文件区右侧「挤压」出现，
              两者一起随内置终端挤压（终端在 content-area 下方，flex 列自动生效）。
              键盘分区（files）：Tab 分区循环的焦点落点 */}
          <div
            ref={fileZoneRef}
            data-kb-zone="files"
            tabIndex={-1}
            style={{ flex: 1, overflow: 'hidden', position: 'relative', outline: 'none' }}
          >
            <div
              ref={previewRowRef}
              className={previewDragging ? 'file-preview-row file-preview-row--dragging' : 'file-preview-row'}
              style={{ display: 'flex', height: '100%', width: '100%' }}
            >
              <div
                style={{ flex: 1, minWidth: 0, height: '100%' }}
                data-drop-target="filelist"
                onDragOver={(e) => {
                  // 侧边栏固定区排序拖拽：非文件拖放，不接收也不给光标提示
                  if (isPinReorderDragActive()) return;
                  // 对象投影拖拽：文件区无对象落点语义，不给可放置光标
                  if (getDragState()?.object) return;
                  // 搜索态背景不接收文件拖放（C7 定案：url 是 search://，
                  // 拖给背景无落点语义——目录结果行的条目级落点不受影响）
                  if (isSearchPath(currentPath)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                }}
                onDrop={async (e) => {
                  e.preventDefault();
                  if (!currentPath) return;
                  // 搜索态背景不接收文件拖放（C7 定案：url 是 search://，
                  // 无落点语义——目录结果行的条目级落点由 FileList 行
                  // 处理器承担，stopPropagation 后不会到达本容器）
                  if (isSearchPath(currentPath)) return;
                  // 幻影 drop-back（本窗口发起拖拽的会话期间，真实 drop 落在其他窗口）：
                  // 直接忽略，防止同一次拖放被重复处理
                  if (shouldSuppressDrop()) {
                    return;
                  }

                  // ── 0) 对象投影拖拽（DragContext files 恒空 + object 载荷）：
                  // 对象没有文件移动/复制语义——绝不把对象路径（X11 真实 drop
                  // 时 dataTransfer 还带 OS 文件数据）当文件处理 ──
                  const dragState = getDragState();
                  if (dragState?.object) {
                    return;
                  }

                  // ── 1) 同窗口内部拖拽（dragState 存活：Wayland 兜底合成 drop / X11 真实 drop）──
                  if (dragState && dragState.files.length > 0) {
                    if (currentPath === 'trash://') {
                      // 拖到回收站视图 = 移入回收站；已在回收站的条目无需再入
                      if (dragState.files[0]?.trashOriginalPath) return;
                      await trashFiles(dragState.files.map((f) => f.path), () => loadPath(currentPath));
                      return;
                    }
                    // 同窗口内部拖拽落点 = 当前目录（搜索态已在入口早退，C7）
                    const searchBase = currentPath;
                    const targetEl = document.elementFromPoint(e.clientX, e.clientY);
                    const itemEl = targetEl
                      ? (targetEl as HTMLElement).closest('.file-list-item')
                      : null;
                    const targetPath = itemEl?.getAttribute('data-path') ?? null;
                    if (targetPath) {
                      const targetFile = filesForFileListRef.current.find((f) => f.path === targetPath);
                      if (targetFile?.isDirectory && targetPath !== currentPath) {
                        const operation: "move" | "copy" = e.shiftKey ? 'copy' : 'move';
                        void handleDropOnTargetRef.current(
                          dragState.files,
                          targetFile.path,
                          operation,
                          filesForFileListRef.current,
                          currentPathRef.current,
                        );
                        return;
                      }
                    }
                    // 同目录背景放置：无意义，跳过
                    if (dragState.sourcePath === searchBase) return;
                    void handleDropOnTargetRef.current(
                      dragState.files,
                      searchBase,
                      'move',
                      filesForFileListRef.current,
                      currentPathRef.current,
                    );
                    return;
                  }

                  // ── 2) 跨窗口 / 外部应用：主进程登记仲裁 ──
                  const dtPaths = extractDropPaths(e.dataTransfer);
                  let claim: DragClaimResult;
                  try {
                    claim = await window.electron.claimDragFiles();
                  } catch {
                    claim = { status: 'none' };
                  }
                  if (claim.status === 'consumed') {
                    // 幻影 drop-back（同一次拖放已被另一窗口处理）：静默退出
                    return;
                  }
                  if (claim.status === 'object') {
                    // 对象面板拖出（本应用其他窗口发起）：对象无文件落点语义，
                    // 静默退出——绝不把对象路径当文件移动/复制
                    return;
                  }
                  if (claim.status === 'granted') {
                    const metas = claim.files;
                    const paths = metas.map((m) => m.path);
                    // 本应用窗口间拖放落点 = 当前目录（搜索态已在入口早退，C7）
                    const searchBase = currentPath;
                    if (dtPaths.length > 0 && !samePathSet(dtPaths, paths)) {
                      // 外部应用拖入（登记是陈旧的）：按外部复制处理
                      await importFiles(dtPaths.map((p) => ({ path: p })), searchBase, () => loadPath(currentPath));
                      return;
                    }
                    // 本应用窗口间拖放：用元数据走内部管线
                    if (currentPath === 'trash://') {
                      // 已在回收站的条目无需再入
                      if (metas.length > 0 && metas[0].trashOriginalPath) return;
                      await trashFiles(paths, () => loadPath(currentPath));
                      return;
                    }
                    const entries: IFile[] = metas.map((m) => ({
                      name: m.name,
                      path: m.path,
                      isDirectory: m.isDirectory,
                      size: 0,
                      mtime: new Date(),
                      mime: null,
                      trashOriginalPath: m.trashOriginalPath,
                    }));
                    const targetEl = document.elementFromPoint(e.clientX, e.clientY);
                    const itemEl = targetEl
                      ? (targetEl as HTMLElement).closest('.file-list-item')
                      : null;
                    const targetPath = itemEl?.getAttribute('data-path') ?? null;
                    if (targetPath) {
                      const targetFile = filesForFileListRef.current.find((f) => f.path === targetPath);
                      if (targetFile?.isDirectory && targetPath !== currentPath) {
                        const dropEffect = e.dataTransfer ? e.dataTransfer.dropEffect : null;
                        const operation: "move" | "copy" =
                      dropEffect === 'copy' ? 'copy'
                        : dropEffect === 'move' ? 'move'
                          : (e.shiftKey ? 'copy' : 'move');
                        void handleDropOnTargetRef.current(
                          entries,
                          targetFile.path,
                          operation,
                          filesForFileListRef.current,
                          currentPathRef.current,
                        );
                        return;
                      }
                    }
                    // 背景放置：同目录无意义
                    const sourceDir = paths.length > 0
                      ? paths[0].substring(0, paths[0].lastIndexOf('/'))
                      : null;
                    if (sourceDir === searchBase) return;
                    // 跨窗口拖到背景：统一走 handleDropOnTarget 管线
                    //（内部弹一次移动/复制/取消确认，绝不在此预先弹窗——
                    // 否则会与 handleDropOnTarget 的对话框重复弹出）
                    await handleDropOnTargetRef.current(
                      entries,
                      searchBase,
                      'move',
                      filesForFileListRef.current,
                      currentPathRef.current,
                    );
                    return;
                  }

                  // ── 3) 外部应用拖入：复制 ──
                  if (dtPaths.length > 0) {
                    await importFiles(
                      dtPaths.map((p) => ({ path: p })),
                      isSearchPath(currentPath)
                        ? (parseSearchPath(currentPath)?.dir ?? currentPath)
                        : currentPath,
                      () => loadPath(currentPath),
                    );
                  }
                }}
              >
                {currentPath === 'trash://' && files.length === 0 && !searchActive && (
                  <div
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
                      <Icon name="delete" size={48} />
                      <p style={{ marginTop: '12px', fontSize: '14px' }}>{t('trash.empty')}</p>
                    </div>
                  </div>
                )}
                {/* 搜索态空关键词提示（review 3 定案：进入搜索态即搜索视图，
                    空词不跑后端 find——显示「输入关键词开始检索」） */}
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
                  files={sortedFiles}
                  selectedFiles={selectedFiles}
                  onSelect={stableHandleSelect}
                  onNavigate={handleNavigate}
                  onRename={handleRename}
                  onContextMenu={handleFileContextMenu}
                  onBackgroundContextMenu={handleBackgroundContextMenu}
                  onDeselectAll={handleDeselectAll}
                  onSetSelected={handleBoxSelect}
                  onSelectionModeChange={handleSelectionModeChange}
                  onHoverFile={handleHoverFile}
                  onDropOnFolder={handleDropOnFolderCallback}
                  currentPath={currentPath}
                  iconSize={iconSize}
                  viewMode={viewMode}
                  filledIcons={filledIcons}
                  groupingEnabled={groupingEnabled}
                  scrollToFileName={scrollToFileName}
                  onScrollToComplete={onScrollToComplete}
                  marqueeEnabled={marqueeEnabled}
                  scrollToPath={keyboardScrollPath}
                  layoutRef={fileListLayoutRef}
                  showPathTitle={searchActive}
                  groupByDir={searchGroupActive}
                />
              </div>

              {previewState.kind !== 'hidden' && (
                <>
                  <div
                    className="file-preview-divider"
                    role="separator"
                    aria-orientation="vertical"
                    title={t('preview.drag_hint')}
                    onPointerDown={handlePreviewDividerPointerDown}
                  />
                  <Suspense fallback={null}>
                    <FilePreviewPanel
                      file={previewState.kind === 'file' ? previewState.file : undefined}
                      multiple={previewState.kind === 'multiple'}
                      dirPath={previewState.kind === 'directory' ? previewState.path : undefined}
                      dirTrashOriginalPath={
                        previewState.kind === 'directory' ? previewState.trashOriginalPath : undefined
                      }
                      width={previewWidth}
                      onMarkdownLink={handleMarkdownLink}
                    />
                  </Suspense>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {currentPath !== 'app://dashboard' && !isObjectsPath(currentPath) && !isObjectSearchPath(currentPath) && !isSettingsPath(currentPath) && !isPluginPath(currentPath) && (
        <StatusBar totalItems={files.length} selectedCount={selectedFiles.size} selectionHint={selectionHint} hoveredFile={hoveredFile} />
      )}
    </div>
  );
}
