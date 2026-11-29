import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from "react";
import { showToast } from "./utils/toast";
import { t, setLocale, getLocale, type Locale } from "./i18n";
import { initDragIcons } from "./utils/dragIconRenderer";
import "./index.css";
import { ToastContainer } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import "./utils/toast.css";
import { ClipboardProvider, useClipboard } from "./contexts/ClipboardContext";
import { DragProvider } from "./contexts/DragContext";
import type { SortBy, SortOrder } from "./utils/fileSort";
import { ThemeService } from "./services/ThemeService";
import { FileSystemService } from "./services/FileSystemService";
import { Sidebar, type SidebarPinnedItem } from "./components/Sidebar";
import type { PinnedItem } from "./components/Dashboard";
import { Icon } from "@akiharahoshina/hoshineko-explorer-ui/icon";
/* eslint-disable react-hooks/preserve-manual-memoization -- React Compiler 对超大型组件（AppContent ~3300 行，review 26 设置页面化后再度越过阈值）bail out，依赖数组由源码人工维护（该规则仅在编译跳过时审计） */
import {
  SettingsContext,
  DEFAULT_BACK_BUTTONS,
  DEFAULT_BACK_HISTORY_LIMIT,
  type BackButtonKind,
  type DragFileAction,
} from "./contexts/SettingsContext";
import { ContextMenu } from "@akiharahoshina/hoshineko-explorer-ui/context-menu";
import type { ContextMenuItem } from "@akiharahoshina/hoshineko-explorer-ui/context-menu";
import { HoshinekoNyaDialog } from "./components/HoshinekoNyaDialog";
import { DEFAULT_TERMINAL_HEIGHT } from "./components/terminalConstants";

/**
 * 内建终端懒加载：xterm + node-pty 前端桥只在用户首次打开终端时加载，
 * 不进入首屏 chunk（终端默认关闭，绝大多数启动用不到）。
 */
const TerminalPanel = lazy(() =>
  import("./components/TerminalPanel").then((m) => ({ default: m.TerminalPanel })),
);
import { TitleBar } from "./components/TitleBar";
import type { IFile, GvfsVolume } from "./types/files";
import type { BackendConflictInfo, PortalRuntimeInfo } from "./types/electron";
import { Dialog } from "@akiharahoshina/hoshineko-explorer-ui/dialog";
import { Button } from "@akiharahoshina/hoshineko-explorer-ui/button";
import { OutlinedTextField } from "@akiharahoshina/hoshineko-explorer-ui/md";
import { TabBar } from "./components/TabBar";
import { ExplorerTab } from "./components/ExplorerTab";
import { OpenWithDialog } from "./components/OpenWithDialog";
import { PropertiesDialog } from "./components/PropertiesDialog";
import { useLocalStorage } from "./hooks/useLocalStorage";
import { useUiZoom } from "./hooks/useUiZoom";
import { zoomIconSize } from "./utils/iconZoom";
import { parseSearchPath, SEARCH_DEFAULT_LIMIT, SEARCH_DEFAULT_TIMEOUT } from "./utils/searchPath";
import { parseObjectsPath } from "./utils/objectsPath";
import { parseObjectSearchPath } from "./utils/objectSearchPath";
import { settingsPathTitle, isSettingsPath, type SettingsPinPayload } from "./utils/settingsPath";
import { parseSettingsSearchPath } from "./utils/settingsSearchPath";
import { isObjectProjectionPath, type ObjectDragPayload } from "./utils/objectDrag";
import { isSearchSchemaPath, searchSchemaDisplayName } from "./utils/searchSchema";
import type { ThemeConfig } from "./types/theme";
import {
  trashFiles,
  deleteFilesPermanently,
  restoreTrashItems,
  removeTrashItems,
  pasteFiles,
  extractFile,
  compressFiles,
  executeBatchRename,
  openFile,
  OPEN_NO_HANDLER,
  buildPermanentDeleteMessage,
  openInDefaultTerminal,
} from "./utils/fileOperations";
import { NameInputDialog } from "./components/NameInputDialog";
import { CompressDialog, type CompressFormat } from "./components/CompressDialog";
import { BatchRenameDialog } from "./components/BatchRenameDialog";
import { ConflictDialog } from "./components/ConflictDialog";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { AlertDialog } from "./components/AlertDialog";
import { PortalVersionDialog } from "./components/PortalVersionDialog";
import { DragActionDialog } from "./components/DragActionDialog";
import {
  generateSafeName,
  splitNameExt,
} from "./utils/fileConflict";
import { useTabs } from "./hooks/useTabs";
import { useContextMenu } from "./hooks/useContextMenu";
import { useRenameDialog } from "./hooks/useRenameDialog";
import { useConflictDialog } from "./hooks/useConflictDialog";
import { useConfirmDialog } from "./hooks/useConfirmDialog";
import { useDragActionDialog } from "./hooks/useDragActionDialog";
import { useCreateDialog } from "./hooks/useCreateDialog";
import { useDeviceActions } from "./hooks/useDeviceActions";
import { useProcessActions } from "./hooks/useProcessActions";
import { useTitleBar } from "./hooks/useTitleBar";
import { attachNativeDragTracker } from "./utils/nativeDragTracker";
import { focusNextKeyboardZone, trackKeyboardZoneFocus } from "./utils/focusZones";

/**
 * 折叠菜单条目中的连续/首尾分界线：位置区菜单裁剪掉复制/剪切/删除/
 * 永久删除/重命名/解压/压缩后，中段条目全部消失会留下两条相邻
 * divider（固定项菜单的「divider 原样保留」惯例在此失效），构建后
 * 统一清理——去掉首尾 divider、连续 divider 只保留第一条。
 */
function collapseMenuDividers(items: ContextMenuItem[]): ContextMenuItem[] {
  const result: ContextMenuItem[] = [];
  for (const item of items) {
    if (!item.divider) {
      result.push(item);
      continue;
    }
    const prev = result[result.length - 1];
    if (prev && !prev.divider) result.push(item);
  }
  return result;
}

/**
 * 无文件系统元数据的虚拟根页（设置 / 对象面板）。
 * 属性对话框对其使用精简模式：只显示位置与类型。
 */
function isVirtualRootPage(path: string): boolean {
  return path === "settings://" || path === "objects://";
}

function AppContent() {
  const {
    tabs,
    activeTabId,
    setActiveTabId,
    currentPath,
    handleAddTab,
    handleCloseTab,
    handleTabPathUpdate,
    handleSidebarNavigate,
    handleScrollToComplete,
    refreshActiveTab,
  } = useTabs();

  /** 活动标签页路径（前置定义——设置页状态刷新/彩蛋守卫等 effect 用） */
  const activeTabPath = tabs.find((t) => t.id === activeTabId)?.path ?? '';
  /** 活动标签页是否在设置页（review 26：设置页活动时刷新状态查询） */
  const settingsPageActive = activeTabPath.startsWith('settings://');

  const {
    contextMenu,
    bgMenuItems,
    deviceContextMenu,
    gvfsContextMenu,
    handleContextMenu,
    handleDeviceContextMenu,
    handleGvfsContextMenu,
    handleBgMenuItems,
    closeContextMenu,
    closeDeviceContextMenu,
    closeGvfsContextMenu,
  } = useContextMenu();

  const {
    singleConflict,
    setSingleConflict,
    multiConflict,
    setMultiConflict,
    handleConflictDialog,
  } = useConflictDialog();

  const {
    confirmDialog,
    confirm,
    handleConfirm,
    handleCancel,
  } = useConfirmDialog();

  const {
    dragAction,
    requestDragAction,
    handleMove: handleDragMove,
    handleCopy: handleDragCopy,
    handleCancel: handleDragActionCancel,
  } = useDragActionDialog();

  const {
    createDialog,
    setCreateDialog,
    handleCreateDialog,
  } = useCreateDialog();

  const {
    handleDeviceMount,
    handleDeviceUnmount,
    handleDeviceEject,
    handleGvfsUnmount,
    handleGvfsMount,
  } = useDeviceActions();

  /**
   * Object Panel 进程/网络动作（L2 确认走 App 级 ConfirmDialog；
   * 终止/nice/网络开关管线见 useProcessActions）
   */
  const { confirmTerminate, niceProcess, unlockPrivileged, batchTerminate, batchNice, toggleNetwork } = useProcessActions(confirm);

  /**
   * 卸载 gvfs 卷；若当前标签页正停留于该挂载点（含子目录），
   * 先跳回仪表盘，避免停留在已失效的 FUSE 目录页
   */
  const handleGvfsUnmountWithNav = useCallback((volume: GvfsVolume) => {
    if (volume.mountpoint && currentPath.startsWith(volume.mountpoint)) {
      handleSidebarNavigate("app://dashboard");
    }
    handleGvfsUnmount(volume);
  }, [currentPath, handleSidebarNavigate, handleGvfsUnmount]);

  /**
   * 卸载块设备；若活动标签页正停留于该设备挂载点（含子目录），先跳回
   * 仪表盘再卸载——目录 inotify 监听随导航释放，卸载不再被本应用自身
   * pin 报 busy（后端另有 onReleaseDevicePin 兜底清理监听与缩略图）。
   * 挂载点经 /proc/mounts 反查（getMountMap），查不到时直接卸载。
   */
  const handleDeviceUnmountWithNav = useCallback(async (devicePath: string) => {
    try {
      const map = await FileSystemService.getMountMap();
      const mountpoint = Object.entries(map).find(([, v]) => v.source === devicePath)?.[0];
      if (mountpoint && (currentPath === mountpoint || currentPath.startsWith(mountpoint + '/'))) {
        handleSidebarNavigate("app://dashboard");
      }
    } catch {
      // 反查失败不阻断卸载（后端释放 + busy 重试兜底）
    }
    void handleDeviceUnmount(devicePath);
  }, [currentPath, handleSidebarNavigate, handleDeviceUnmount]);

  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalCwd, setTerminalCwd] = useState<string | undefined>(undefined);
  /**
   * 显式「在此打开终端」请求：nonce 每次递增。
   * 终端已打开时 TerminalPane 据此执行 cd；终端关闭时 path 作为启动目录。
   * 图形界面浏览目录变化不再自动同步到终端（用户要求取消自动切换，
   * 切换图形界面目录改为终端右键菜单的显式动作）。
   */
  const [terminalCdRequest, setTerminalCdRequest] = useState<{ path: string; nonce: number } | null>(null);
  /**
   * 终端面板当前高度（px）。每次呼出时恢复默认高度，
   * 打开期间可由标题栏拖动调整（TerminalPanel 受控回调）。
   */
  const [terminalHeight, setTerminalHeight] = useState(DEFAULT_TERMINAL_HEIGHT);
  /**
   * xterm 输入域是否持有焦点（TerminalPane onFocusChange 上报）。
   * 快捷键域跟随 DOM 焦点：终端聚焦时终端快捷键生效、文件区快捷键
   * 静默；此处仅供 Ctrl+` 的「已聚焦则切回图形界面」判定。
   */
  const [terminalFocused, setTerminalFocused] = useState(false);
  /**
   * 显式聚焦终端面板请求：nonce 每次递增（Shift+Tab / Ctrl+` 从
   * 图形界面侧切回终端），TerminalPane 据此聚焦 xterm 输入域。
   */
  const [terminalFocusRequest, setTerminalFocusRequest] = useState<{ nonce: number } | null>(null);

  const openTerminalAt = useCallback((path: string) => {
    setTerminalCwd(path);
    setTerminalCdRequest((prev) => ({ path, nonce: (prev?.nonce ?? 0) + 1 }));
    setTerminalHeight(DEFAULT_TERMINAL_HEIGHT);
    setTerminalOpen(true);
  }, []);

  const [propertiesDialogOpen, setPropertiesDialogOpen] = useState(false);
  const [propertiesFile, setPropertiesFile] = useState<IFile | null>(null);
  /** 属性对话框精简模式（settings:// / objects:// 虚拟根页只显示位置+类型） */
  const [propertiesMinimal, setPropertiesMinimal] = useState(false);
  /** 团体属性模式：多选条目集合（长度 > 1 时展示团体摘要与大小总和） */
  const [propertiesGroup, setPropertiesGroup] = useState<IFile[] | null>(null);

  // ── 原生拖拽兜底判定：Wayland 落回源窗口不派发 drop，由 tracker 合成 ──
  useEffect(() => {
    attachNativeDragTracker();
  }, []);

  const [openWithFile, setOpenWithFile] = useState<IFile | null>(null);

  /**
   * 压缩对话框状态：右键菜单「压缩...」时打开。
   * paths = 待压缩条目（同目录），destDir = 归档输出目录（= 条目父目录），
   * defaultBaseName = 初始归档名（不含后缀，单条目取条目名、多条目取目录名）。
   */
  const [compressDialog, setCompressDialog] = useState<{
    paths: string[];
    destDir: string;
    defaultBaseName: string;
    existingNames: string[];
  } | null>(null);

  /**
   * 打开压缩对话框：单条目以条目名（去后缀）为默认名，
   * 多条目以当前目录名（根目录时为 Archive）为默认名。
   * 已存在文件名异步补齐（冲突校验用），期间先以空集打开。
   */
  const openCompressDialog = useCallback((files: IFile[]) => {
    const destDir = files.length > 0
      ? files[0].path.substring(0, files[0].path.lastIndexOf("/")) || "/"
      : currentPath;
    const defaultBaseName = files.length === 1
      ? splitNameExt(files[0].name, files[0].isDirectory).base
      : (destDir.split("/").filter(Boolean).pop() || "Archive");
    setCompressDialog({
      paths: files.map((f) => f.path),
      destDir,
      defaultBaseName,
      existingNames: [],
    });
    void FileSystemService.listDir(destDir)
      .then(({ data }) => {
        setCompressDialog((prev) =>
          prev && prev.destDir === destDir
            ? { ...prev, existingNames: data.map((f) => f.name) }
            : prev,
        );
      })
      .catch(() => { /* 目标目录不可读时无冲突校验，后端仍有 EXISTS 兜底 */ });
  }, [currentPath]);

  /**
   * 压缩确认：校验归档名可用后走批量压缩（zip / tar.gz），完成后刷新当前目录。
   */
  const handleCompressConfirm = useCallback((name: string, format: CompressFormat) => {
    if (!compressDialog) return;
    const destPath = compressDialog.destDir === "/"
      ? "/" + name
      : compressDialog.destDir + "/" + name;
    setCompressDialog(null);
    void compressFiles(compressDialog.paths, destPath, format, refreshActiveTab);
  }, [compressDialog, refreshActiveTab]);

  /**
   * 批量重命名的待处理条目（右键菜单「批量重命名...」，选中 ≥ 2 项时可用）。
   * null = 对话框关闭。
   */
  const [batchRenameFiles, setBatchRenameFiles] = useState<IFile[] | null>(null);

  /** 批量重命名确认：执行计划中的重命名并刷新当前目录 */
  const handleBatchRenameConfirm = useCallback((plans: { src: string; dest: string }[]) => {
    setBatchRenameFiles(null);
    void executeBatchRename(plans, refreshActiveTab);
  }, [refreshActiveTab]);

  /** 拖到标签页的内部拖放请求，由目标标签页的 ExplorerTab 消费 */
  const [pendingTabDrop, setPendingTabDrop] = useState<{
    tabId: string;
    files: IFile[];
    operation: "move" | "copy";
    sourcePath: string;
  } | null>(null);

  const handleDropOnTab = useCallback(
    (tabId: string, files: IFile[], operation: "move" | "copy", sourcePath: string) => {
      setPendingTabDrop({ tabId, files, operation, sourcePath });
      setActiveTabId(tabId);
    },
    [setActiveTabId],
  );

  /**
   * 拖到标签页的对象投影（对象拖拽只导航不操作）：目标标签页导航到
   * 对象页并激活——handleTabPathUpdate 更新 path/title（objects:// 整串
   * 标题由 TabBar getTabTitle 翻译），ExplorerTab initialPath effect 触发
   * loadPath。与文件落点不同：无 move/copy 语义、无需 pendingTabDrop。
   */
  const handleDropObjectOnTab = useCallback(
    (tabId: string, obj: ObjectDragPayload) => {
      handleTabPathUpdate(tabId, obj.objectPath);
      setActiveTabId(tabId);
    },
    [handleTabPathUpdate, setActiveTabId],
  );

  /**
   * 拖到侧边栏条目（位置/设备）的内部拖放请求，由当前活动标签页的
   * ExplorerTab 消费。与标签页落点的区别：带显式 targetPath（目标
   * 不是当前目录，ExplorerTab 需先拉取目标目录列表再执行）。
   */
  const [pendingSidebarDrop, setPendingSidebarDrop] = useState<{
    files: IFile[];
    operation: "move" | "copy";
    sourcePath: string;
    targetPath: string;
  } | null>(null);

  const handleSidebarDropFiles = useCallback(
    (targetPath: string, files: IFile[], operation: "move" | "copy", sourcePath: string) => {
      setPendingSidebarDrop({ targetPath, files, operation, sourcePath });
    },
    [],
  );

  /**
   * 侧边栏固定目录状态。上提到 App 而非留在 Sidebar 内：
   * 同窗口两个 useLocalStorage 同键实例不会互相同步（storage 事件
   * 只在跨窗口触发），文件右键菜单「固定到侧边栏」与侧边栏需要
   * 共享同一份状态，故由 App 持有并下发。
   */
  const [pinnedDirs, setPinnedDirs] = useLocalStorage<SidebarPinnedItem[]>(
    "sidebar.pinned",
    [],
  );

  /** 固定一个已校验的目录路径到侧边栏（去重，重复时提示） */
  const pinSidebarDir = useCallback(
    (path: string, displayName?: string, icon?: string) => {
      if (pinnedDirs.some((p) => p.path === path)) {
        showToast(t("sidebar.already_pinned"), "info");
        return;
      }
      // 虚拟位置（settings:// / objects://）路径无最后一段可读名，
      // 由调用方传入显示名与图标（v4.0.1000）
      const name = displayName ?? (path.split("/").pop() || path);
      setPinnedDirs((prev) => [...prev, { name, path, isDir: true, ...(icon ? { icon } : {}) }]);
    },
    [pinnedDirs, setPinnedDirs],
  );

  /** 从侧边栏移除固定目录 */
  const unpinSidebarDir = useCallback(
    (path: string) => {
      setPinnedDirs((prev) => prev.filter((p) => p.path !== path));
    },
    [setPinnedDirs],
  );

  /**
   * 侧边栏固定目录拖拽排序：把 from 位置的条目移动到 to 位置
   * （固定区条目 HTML5 DnD，仅排序，不经过文件拖拽系统；
   * 顺序变更自动经 setPinnedDirs 持久化 + 上报主进程快照）。
   */
  const reorderPinnedDir = useCallback(
    (from: number, to: number) => {
      setPinnedDirs((prev) => {
        if (from === to || from < 0 || to < 0 || from >= prev.length || to >= prev.length) return prev;
        const next = [...prev];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        return next;
      });
    },
    [setPinnedDirs],
  );

  /**
   * 重命名成功后的固定项同步：路径命中时更新名称与路径（固定项
   * 按钮显示新名称）。重命名对话框在固定项右键菜单与文件区共用，
   * 因此文件区重命名固定目录同样同步——行内重命名（ExplorerTab）
   * 不经此回调，不在同步范围。
   */
  const syncPinnedDirsAfterRename = useCallback(
    (oldPath: string, newPath: string) => {
      setPinnedDirs((prev) =>
        prev.map((p) =>
          p.path === oldPath
            ? { ...p, path: newPath, name: newPath.split("/").pop() || p.name }
            : p,
        ),
      );
    },
    [setPinnedDirs],
  );

  /**
   * 删除成功后的固定项销毁：被删路径命中即移除固定项（按钮随之
   * 销毁）。由固定项右键菜单第一组的删除动作经 onDeleted 回调触发。
   */
  const handlePinnedDirDeleted = useCallback(
    (paths: string[]) => {
      setPinnedDirs((prev) => prev.filter((p) => !paths.includes(p.path)));
    },
    [setPinnedDirs],
  );

  /** 固定项右键菜单位置与目标项（null = 关闭） */
  const [pinnedDirMenu, setPinnedDirMenu] = useState<{
    x: number;
    y: number;
    item: SidebarPinnedItem;
  } | null>(null);

  /** Sidebar 固定项右键：打开固定项菜单（坐标 + 目标项） */
  const handlePinnedDirContextMenu = useCallback(
    (e: React.MouseEvent, item: SidebarPinnedItem) => {
      setPinnedDirMenu({ x: e.clientX, y: e.clientY, item });
    },
    [],
  );

  /**
   * 搜索态地址栏右键菜单位置（null = 关闭）。review 18 定案：搜索态
   * 右键 = 「复制地址 + 固定到侧边栏」——与面包屑触发钮「展平软链接」
   * 菜单（Omnibar 内部持有）互不相干。
   */
  const [searchCtxMenu, setSearchCtxMenu] = useState<{ x: number; y: number } | null>(null);

  /**
   * 搜索态地址栏右键（review 18 定案，Omnibar 搜索态 onContextMenu 上报）：
   * 仅搜索 schema（isSearchSchemaPath 通用谓词——search:// /
   * objectsearch://，未来新增搜索 schema 自动支持）弹菜单；回收站名称
   * 过滤等非搜索 schema 的搜索态不弹。编辑态/面包屑态由 Omnibar 侧不
   * 上报（编辑路径不是搜索）。菜单动作的 url = tab 身份的 currentPath
   * （输入框草稿未回车时不跟随）。
   */
  const handleSearchContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (!isSearchSchemaPath(currentPath)) return;
      setSearchCtxMenu({ x: e.clientX, y: e.clientY });
    },
    [currentPath],
  );

  /**
   * 把搜索 url 固定到侧边栏固定区（review 18 定案；去重幂等，重复时
   * toast 提示）。条目 path = 完整搜索 url（点击经 handleSidebarNavigate
   * → loadPath 恢复搜索，与对象投影同款导航别名）；默认显示名与标签页
   * 标题同源（searchSchemaDisplayName）；isDir = false（虚拟 url 无目录
   * 语义）；Ctrl+1..9 数字跳转/固定区排序拖拽天然可用。
   */
  const pinSearchSidebar = useCallback(
    (path: string) => {
      if (pinnedDirs.some((p) => p.path === path)) {
        showToast(t("sidebar.already_pinned"), "info");
        return;
      }
      setPinnedDirs((prev) => [
        ...prev,
        { name: searchSchemaDisplayName(path), path, isDir: false, icon: "search" },
      ]);
    },
    [pinnedDirs, setPinnedDirs],
  );

  /**
   * 搜索态地址栏右键菜单项：复制地址（完整搜索 url 含筛选参数，写系统
   * 剪贴板）+ 固定到侧边栏（isSearchSchemaPath 守卫已在上层完成）。
   */
  const searchCtxMenuItems: ContextMenuItem[] = searchCtxMenu
    ? [
      {
        label: t("omnibar.copy_address"),
        icon: "content_copy",
        action: () => {
          void navigator.clipboard.writeText(currentPath).catch(() => {
            showToast(t("omnibar.copy_address_failed"), "error");
          });
        },
      },
      {
        label: t("context_menu.pin_sidebar"),
        icon: "push_pin",
        action: () => {
          pinSearchSidebar(currentPath);
        },
      },
    ]
    : [];

  /** Places 条目右键菜单位置与目标（null = 关闭；含仪表盘与位置区） */
  const [placeMenu, setPlaceMenu] = useState<{
    x: number;
    y: number;
    place: { name: string; path: string; icon: string };
  } | null>(null);

  /** Sidebar Places 条目右键：打开位置菜单（坐标 + 目标条目） */
  const handlePlaceContextMenu = useCallback(
    (e: React.MouseEvent, place: { name: string; path: string; icon: string }) => {
      setPlaceMenu({ x: e.clientX, y: e.clientY, place });
    },
    [],
  );

  /** 投影条目重命名：只改固定项显示名（objects:// 路径无文件系统语义） */
  const renameProjection = useCallback((path: string, newName: string) => {
    setPinnedDirs((prev) => prev.map((p) => (p.path === path ? { ...p, name: newName } : p)));
  }, [setPinnedDirs]);

  const {
    renameDialogOpen,
    setRenameDialogOpen,
    newName,
    setNewName,
    handleRename,
    openRenameDialog,
  } = useRenameDialog(refreshActiveTab, syncPinnedDirsAfterRename, renameProjection);

  /**
   * 固定项上报主进程（含首次挂载）：主进程原子落盘快照到 GUI 的
   * userData 目录，服务模式（--portal / --filemanager1）常驻进程的
   * 选择器/保存器窗口经快照读取固定目录——其 userData 与 GUI 隔离，
   * 读不到本窗口的 localStorage（详见 main.ts 的隔离注释）。
   */
  useEffect(() => {
    void window.electron.setPinnedDirs(pinnedDirs).catch(() => {
      /* 主进程无此 handler（旧版/测试环境）时静默忽略 */
    });
  }, [pinnedDirs]);

  /**
   * 仪表盘固定项状态。上提到 App 而非留在 Dashboard 内：
   * 同窗口两个 useLocalStorage 同键实例不会互相同步（storage 事件
   * 只在跨窗口触发），文件/文件夹右键菜单「固定到仪表盘」与仪表盘
   * 需要共享同一份状态，故由 App 持有并下发。
   */
  const [dashboardPinned, setDashboardPinned] = useLocalStorage<PinnedItem[]>(
    "dashboard.pinned",
    [],
  );

  /**
   * dashboard.pinned 键在挂载前是否已存在。用于首次启动播种默认
   * 固定项（主页/下载/文档），不覆盖用户自己的固定列表（或用户
   * 清空全部固定项的选择）。
   */
  const hasStoredDashboardPins = useRef<boolean>(
    localStorage.getItem("dashboard.pinned") !== null,
  );

  /**
   * 首次启动播种默认固定项（从真实 home 目录解析，而非硬编码）。
   * 逻辑自 Dashboard 上提，语义保持不变。
   */
  useEffect(() => {
    if (hasStoredDashboardPins.current) return;
    if (!window.electron.getHomePath) return;
    window.electron.getHomePath().then((home) => {
      setDashboardPinned([
        { name: "Home", path: home, isDir: true },
        { name: "Downloads", path: `${home}/Downloads`, isDir: true },
        { name: "Documents", path: `${home}/Documents`, isDir: true },
      ]);
    });
  }, [setDashboardPinned]);

  /** 追加仪表盘固定项（与仪表盘的选择器流程共用；去重，重复时提示） */
  const pinDashboardItem = useCallback(
    (name: string, path: string, isDir: boolean, icon?: string) => {
      if (dashboardPinned.some((p) => p.path === path)) {
        showToast(t("dashboard.already_pinned"), "info");
        return;
      }
      setDashboardPinned((prev) => [...prev, { name, path, isDir, ...(icon ? { icon } : {}) }]);
    },
    [dashboardPinned, setDashboardPinned],
  );

  /** 按路径移除仪表盘固定项（右键菜单，移除全部同路径条目） */
  const unpinDashboardItem = useCallback(
    (path: string) => {
      setDashboardPinned((prev) => prev.filter((p) => p.path !== path));
    },
    [setDashboardPinned],
  );

  /** 按索引移除仪表盘固定项（仪表盘悬停关闭按钮） */
  const removeDashboardPinAt = useCallback(
    (index: number) => {
      setDashboardPinned((prev) => prev.filter((_, i) => i !== index));
    },
    [setDashboardPinned],
  );

  /**
   * 仪表盘固定项拖拽排序：把 from 位置的条目移动到 to 位置
   * （Dashboard 固定项卡的 HTML5 DnD，仅排序，不经过文件拖拽系统）。
   */
  const reorderDashboardPin = useCallback(
    (from: number, to: number) => {
      setDashboardPinned((prev) => {
        if (from === to || from < 0 || to < 0 || from >= prev.length || to >= prev.length) return prev;
        const next = [...prev];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        return next;
      });
    },
    [setDashboardPinned],
  );

  /**
   * 对象投影落点（阴影投影）：Object Panel 实例行拖到侧边栏固定区/
   * 仪表盘固定区 → 写入投影条目（导航别名，非对象副本）。同对象
   * 重复拖入幂等（toast 提示，不重复添加）；条目 path = objects://
   * 对象页路径，点击 = 导航到对象页。
   */
  const pinObjectProjection = useCallback(
    (host: "sidebar" | "dashboard", obj: ObjectDragPayload) => {
      if (host === "sidebar") {
        if (pinnedDirs.some((p) => p.path === obj.objectPath)) {
          showToast(t("sidebar.already_pinned"), "info");
          return;
        }
        setPinnedDirs((prev) => [
          ...prev,
          { name: obj.name, path: obj.objectPath, isDir: false, icon: obj.icon },
        ]);
      } else {
        if (dashboardPinned.some((p) => p.path === obj.objectPath)) {
          showToast(t("sidebar.already_pinned"), "info");
          return;
        }
        setDashboardPinned((prev) => [
          ...prev,
          { name: obj.name, path: obj.objectPath, isDir: false, icon: obj.icon },
        ]);
      }
    },
    [pinnedDirs, setPinnedDirs, dashboardPinned, setDashboardPinned],
  );

  /**
   * 设置分类固定落点（设置根页卡片右键菜单「固定到侧边栏/固定到仪表盘」）：
   * 写入投影条目（导航别名，非设置副本），path = settings://<cat> 分类页
   * 路径——与对象投影/搜索 schema 固定项同款语义，点击 = 导航到分类页。
   * 重复固定幂等（toast 提示，不重复添加）。
   */
  const pinSettingsItem = useCallback(
    (host: "sidebar" | "dashboard", payload: SettingsPinPayload) => {
      if (host === "sidebar") {
        if (pinnedDirs.some((p) => p.path === payload.path)) {
          showToast(t("sidebar.already_pinned"), "info");
          return;
        }
        setPinnedDirs((prev) => [
          ...prev,
          { name: payload.name, path: payload.path, isDir: false, icon: payload.icon },
        ]);
      } else {
        if (dashboardPinned.some((p) => p.path === payload.path)) {
          showToast(t("dashboard.already_pinned"), "info");
          return;
        }
        setDashboardPinned((prev) => [
          ...prev,
          { name: payload.name, path: payload.path, isDir: false, icon: payload.icon },
        ]);
      }
    },
    [pinnedDirs, setPinnedDirs, dashboardPinned, setDashboardPinned],
  );

  /**
   * 固定区互拖（侧边栏固定区 ⇄ 仪表盘固定网格）：把源区第 index 项
   * 移动到目标区（insertAt 指定插入位置，缺省末尾追加）。同区不处理
   * （各自区内排序走 onReorderPin）。
   */
  const movePinnedAcross = useCallback(
    (from: "sidebar" | "dashboard", index: number, to: "sidebar" | "dashboard", insertAt = -1) => {
      if (from === to) return;
      if (from === "sidebar") {
        const item = pinnedDirs[index];
        if (!item) return;
        setPinnedDirs((prev) => prev.filter((_, i) => i !== index));
        setDashboardPinned((prev) => {
          const entry = { name: item.name, path: item.path, isDir: item.isDir, icon: item.icon };
          const next = [...prev];
          const at = insertAt >= 0 && insertAt <= next.length ? insertAt : next.length;
          next.splice(at, 0, entry);
          return next;
        });
      } else {
        const item = dashboardPinned[index];
        if (!item) return;
        setDashboardPinned((prev) => prev.filter((_, i) => i !== index));
        setPinnedDirs((prev) => {
          const entry = { name: item.name, path: item.path, isDir: item.isDir ?? false, icon: item.icon };
          const next = [...prev];
          const at = insertAt >= 0 && insertAt <= next.length ? insertAt : next.length;
          next.splice(at, 0, entry);
          return next;
        });
      }
    },
    [pinnedDirs, setPinnedDirs, dashboardPinned, setDashboardPinned],
  );

  const { clipboard, copy, cut, clear: clearClipboard } = useClipboard();

  /** 彩蛋对话框「Hoshineko Nya~」开关（关于页前台期间按 Ctrl+PgDn 触发） */
  const [nyaDialogOpen, setNyaDialogOpen] = useState(false);

  const [showHiddenFiles, setShowHiddenFiles] = useLocalStorage<boolean>(
    "settings.showHiddenFiles",
    true,
  );
  /**
   * 应用内拖拽文件行为（设置 → 文件 → 行为）：'ask' 每次询问（默认）、
   * 'copy' 复制、'move' 移动。跨应用拖放不受此设置影响。
   */
  const [dragFileAction, setDragFileAction] = useLocalStorage<DragFileAction>(
    "settings.dragFileAction",
    "ask",
  );
  /**
   * 骄傲主题（设置 → 主题和显示）：选择旗帜 id，null = 无。
   * 只决定侧边栏随机底色的色库，不影响主题颜色本身。
   */
  const [prideAccent, setPrideAccent] = useLocalStorage<string | null>(
    "settings.prideAccent",
    null,
  );
  const [iconSize, setIconSize] = useLocalStorage<number>(
    "settings.iconSize",
    48,
  );
  const [viewMode, setViewMode] = useLocalStorage<"grid" | "list">(
    "settings.viewMode",
    "list",
  );
  const [filledIcons, setFilledIcons] = useLocalStorage<boolean>(
    "settings.filledIcons",
    false,
  );
  /** 返回按钮显示项（多选；默认仅「返回上级」） */
  const [backButtons, setBackButtons] = useLocalStorage<BackButtonKind[]>(
    "settings.backButtons",
    DEFAULT_BACK_BUTTONS,
  );
  /** 每标签页浏览记录上限（5–30，仅内存） */
  const [backHistoryLimit, setBackHistoryLimit] = useLocalStorage<number>(
    "settings.backHistoryLimit",
    DEFAULT_BACK_HISTORY_LIMIT,
  );
  /**
   * 排序/分组偏好（持久化于 settings.*，跨窗口同步）：
   * 主窗口与文件选择器共用同一组键——任一侧调节，
   * 另一侧经 storage 事件立即跟随，实现完全互相同步。
   */
  const [sortBy, setSortBy] = useLocalStorage<SortBy>("settings.sortBy", "name");
  const [sortOrder, setSortOrder] = useLocalStorage<SortOrder>(
    "settings.sortOrder",
    "asc",
  );
  const [groupingEnabled, setGroupingEnabled] = useLocalStorage<boolean>(
    "settings.groupingEnabled",
    true,
  );
  /** 右上角排序/分组控件组折叠（仅「更多」按钮 + 溢出菜单）：
   *  settings.sortControlsCollapsed 持久化，与选择器/保存器同步
   *  （立即同步组，随 viewPrefs 快照注入继承） */
  const [sortControlsCollapsed, setSortControlsCollapsed] = useLocalStorage<boolean>(
    "settings.sortControlsCollapsed",
    false,
  );
  /**
   * 地址栏按钮自动收缩（设置 → 外观，默认关闭）：开启时隐藏控件组
   * 手动切换入口（收起把手 /「展开控件」项），窗口过窄自动折叠、
   * 宽度正常自动展开（判定与展开态自动换行同条件，见
   * useAutoSortCollapse）——settings.sortControlsAutoCollapsed 持久化，
   * 与选择器/保存器同步（立即同步组，随 viewPrefs 快照注入继承）。
   */
  const [sortControlsAutoCollapse, setSortControlsAutoCollapse] = useLocalStorage<boolean>(
    "settings.sortControlsAutoCollapse",
    false,
  );
  /**
   * 走势图时间范围（设置 → 外观，默认 60s；确定时生效——Object Panel
   * 实例页走势图的历史窗口，按「窗口时长 ÷ 采样间隔」派生点数：
   * 30/60/120/300 秒四档。仅主窗口 ObjectPanel 使用，选择器/保存器无
   * 对象面板，无快照联动）。
   */
  const [sparklineWindowSeconds, setSparklineWindowSeconds] = useLocalStorage<number>(
    "settings.sparklineWindowSeconds",
    60,
  );
  /** 对象面板温度告警阈值（°C；实例页读数超阈值警示 + toast） */
  const [alertTempC, setAlertTempC] = useLocalStorage<number>(
    "settings.objectAlertTempC",
    85,
  );
  /** 对象面板磁盘使用告警阈值（%；storage percent 超阈值警示） */
  const [alertDiskPct, setAlertDiskPct] = useLocalStorage<number>(
    "settings.objectAlertDiskPct",
    90,
  );
  /**
   * 对象面板主页类卡片顺序（类 id 数组，仅排序不含隐藏；缺省 = 默认
   * 枚举器序）。类卡片拖拽换序写回；恢复默认设置重置为空。
   */
  const [objectClassOrder, setObjectClassOrder] = useLocalStorage<string[]>(
    "settings.objectClassOrder",
    [],
  );
  /**
   * 对象面板搜索历史（最近搜索词，最多 100 条、去重、最近在前）。
   * 落盘 ~/.config/HoshinekoFM（数据非设置——恢复默认不清空）；挂载
   * 时经 IPC 加载、变更即原子写回。
   */
  const [objectSearchHistory, setObjectSearchHistory] = useState<string[]>([]);
  /**
   * 文件搜索历史（{dir, query} 对，最多 100 条、按目录+关键词去重）。
   * 落盘 ~/.config/HoshinekoFM；挂载加载、变更写回。
   */
  const [fileSearchHistory, setFileSearchHistory] = useState<{ dir: string; query: string }[]>([]);
  /**
   * 设置搜索历史（最近搜索词，最多 100 条、去重、最近在前）。与文件/
   * 对象搜索历史**分开存储**（search-history-settings.json——用户定案：
   * 三个区域的历史互不混入）。设置主页（settings:// 根）浏览态显示
   * 最近搜索词条行（对象面板同款样式）。
   */
  const [settingsSearchHistory, setSettingsSearchHistory] = useState<string[]>([]);
  useEffect(() => {
    void window.electron.loadSearchHistory('object').then((list) => {
      setObjectSearchHistory(list.filter((x): x is string => typeof x === 'string' && !!x).slice(0, 100));
    });
    void window.electron.loadSearchHistory('file').then((list) => {
      setFileSearchHistory(
        (list as Array<{ dir: string; query: string }>)
          .filter((x) => !!x && typeof x.dir === 'string' && typeof x.query === 'string' && !!x.query)
          .slice(0, 100),
      );
    });
    void window.electron.loadSearchHistory('settings').then((list) => {
      setSettingsSearchHistory(list.filter((x): x is string => typeof x === 'string' && !!x).slice(0, 100));
    });
  }, []);
  /** 记录对象搜索词（去重 + 上限 100 + 原子写回） */
  const recordObjectSearch = useCallback((query: string) => {
    const q = query.trim();
    if (!q) return;
    const next = [q, ...objectSearchHistory.filter((x) => x !== q)].slice(0, 100);
    setObjectSearchHistory(next);
    void window.electron.saveSearchHistory('object', next);
  }, [objectSearchHistory]);
  /** 清空对象搜索历史 */
  const clearObjectSearchHistory = useCallback(() => {
    setObjectSearchHistory([]);
    void window.electron.saveSearchHistory('object', []);
  }, []);
  /** 记录文件搜索（按目录+关键词去重 + 上限 100 + 原子写回） */
  const recordFileSearch = useCallback((dir: string, query: string) => {
    const q = query.trim();
    if (!q) return;
    const next = [
      { dir, query: q },
      ...fileSearchHistory.filter((x) => !(x.dir === dir && x.query === q)),
    ].slice(0, 100);
    setFileSearchHistory(next);
    void window.electron.saveSearchHistory('file', next);
  }, [fileSearchHistory]);
  /** 清空文件搜索历史 */
  const clearFileSearchHistory = useCallback(() => {
    setFileSearchHistory([]);
    void window.electron.saveSearchHistory('file', []);
  }, []);
  /** 记录设置搜索词（去重 + 上限 100 + 原子写回——与对象/文件历史分离） */
  const recordSettingsSearch = useCallback((query: string) => {
    const q = query.trim();
    if (!q) return;
    const next = [q, ...settingsSearchHistory.filter((x) => x !== q)].slice(0, 100);
    setSettingsSearchHistory(next);
    void window.electron.saveSearchHistory('settings', next);
  }, [settingsSearchHistory]);
  /** 清空设置搜索历史 */
  const clearSettingsSearchHistory = useCallback(() => {
    setSettingsSearchHistory([]);
    void window.electron.saveSearchHistory('settings', []);
  }, []);
  /** 最近搜索 UI 展示条数（默认 5；0 = 不显示） */
  const [searchRecentCount, setSearchRecentCount] = useLocalStorage<number>(
    "settings.searchRecentCount",
    5,
  );
  /**
   * 外观预览收起状态（设置对话框 sticky 预览区，默认展开 = false）：
   * 与其他设置同款持久化（useLocalStorage 跨窗口 storage 同步），
   * 恢复默认设置重置为展开。
   */
  const [previewCollapsed, setPreviewCollapsed] = useLocalStorage<boolean>(
    "settings.previewCollapsed",
    false,
  );
  /** 搜索分类：搜索结果按同目录分组（组头 = 完整目录路径；
   *  设置确定时生效——搜索态下强制右上角分类按钮高亮且点击无效） */
  const [searchGroupByDir, setSearchGroupByDir] = useLocalStorage<boolean>(
    "settings.searchGroupByDir",
    true,
  );
  /** 搜索结果上限（review 29 #6：页内输入框**原文保存字符串**——空/
   *  无效输入视为无限制，解析见 utils/searchLimit.ts；搜索页内
   *  「调整上限」为会话级临时覆盖，不写本键） */
  const [searchLimit, setSearchLimit] = useLocalStorage<string>(
    "settings.searchLimit",
    String(SEARCH_DEFAULT_LIMIT),
  );
  /** 搜索超时时长（秒；同上，原文字符串，空/无效 = 不限时） */
  const [searchTimeout, setSearchTimeout] = useLocalStorage<string>(
    "settings.searchTimeout",
    String(SEARCH_DEFAULT_TIMEOUT),
  );
  const [locale, setLocaleState] = useLocalStorage<Locale>(
    "settings.locale",
    getLocale(),
  );

  /**
   * 应用语言：先同步更新 i18n 模块（当前窗口所有订阅者立即重渲染），
   * 再更新持久化状态（useLocalStorage 写入 localStorage 并触发其他窗口
   * 的 storage 事件）。若顺序相反，App 的重渲染会发生在 _locale 更新之前，
   * 未订阅 useLocale 的组件（导航栏、标签栏等）会晚一个渲染周期才显示
   * 新语言——这正是此前"设置窗口点击确定/退出才响应"的原因。
   */
  const handleLocaleChange = useCallback((loc: Locale) => {
    setLocale(loc);
    setLocaleState(loc);
  }, [setLocaleState]);

  useEffect(() => {
    setLocale(locale);
  }, [locale]);

  const [marqueeEnabled, setMarqueeEnabled] = useLocalStorage<boolean>(
    "settings.marqueeEnabled",
    false,
  );

  /**
   * 选择器显示偏好上报主进程（含首次挂载）：与固定项同一快照机制，
   * 服务模式常驻进程的选择器/保存器窗口从快照注入视图模式（网格/
   * 列表）、图标大小、分类、排序等偏好——其 userData 隔离读不到
   * 本窗口的 localStorage。立即同步组：任何变化即刻上报并经快照
   * 监听广播到打开中的选择器/保存器（同步规则见 docs/选择器同步规则.md）。
   */
  useEffect(() => {
    void window.electron.setPickerViewPrefs({
      viewMode,
      iconSize,
      showHiddenFiles,
      filledIcons,
      marqueeEnabled,
      sortBy,
      sortOrder,
      groupingEnabled,
      sortControlsCollapsed,
      sortControlsAutoCollapse,
    }).catch(() => {
      /* 主进程无此 handler（旧版/测试环境）时静默忽略 */
    });
  }, [viewMode, iconSize, showHiddenFiles, filledIcons, marqueeEnabled, sortBy, sortOrder, groupingEnabled, sortControlsCollapsed, sortControlsAutoCollapse]);

  /**
   * 界面缩放（整页缩放，百分比）。持久化于 settings.uiScale，
   * 变更时经 IPC 应用本窗口 zoom factor，跨窗口 storage 同步。
   */
  const [uiScale, setUiScale] = useUiZoom();

  /** 是否显示主页（/home）子区域的存储占用（默认关闭 = 仅导航） */
  const [showHomeStorageUsage, setShowHomeStorageUsage] = useLocalStorage<boolean>(
    "settings.showHomeStorageUsage",
    false,
  );

  /** 仪表盘入口是否显示在 Places（review 26；默认开——设置页「显示仪表盘」
   *  开关立即生效，关闭即从侧边栏 Places 隐藏；导航栏不受影响） */
  const [showDashboard, setShowDashboard] = useLocalStorage<boolean>(
    "settings.showDashboard",
    true,
  );

  /** 对象面板入口是否显示在 Places（review 29 #11；默认开，同仪表盘语义） */
  const [showObjects, setShowObjects] = useLocalStorage<boolean>(
    "settings.showObjects",
    true,
  );

  /** 内建终端快捷方式是否显示在 Places（review 29 #15；默认开） */
  const [showTerminalPlace, setShowTerminalPlace] = useLocalStorage<boolean>(
    "settings.showTerminalPlace",
    true,
  );

  /** Places 滚轮翻页灵敏度（百分比 50–500，默认 100＝原有手感） */
  const [sidebarWheelSensitivity, setSidebarWheelSensitivity] = useLocalStorage<number>(
    "settings.sidebarWheelSensitivity",
    100,
  );

  /** 文件预览面板开关（默认关闭，设置 → 行为；确定时生效） */
  const [filePreviewEnabled, setFilePreviewEnabled] = useLocalStorage<boolean>(
    "settings.filePreview",
    false,
  );

  /** 目录大小计算开关（默认开启，设置 → 行为）。关闭后属性网格与
   *  删除确认不再发起 du 遍历（频繁遍历大目录对磁盘不好） */
  const [calculateDirSize, setCalculateDirSize] = useLocalStorage<boolean>(
    "settings.calculateDirSize",
    true,
  );

  /**
   * 启动器条目存在状态（review 29 #9：快捷方式设置页「创建/移除」按钮
   * 显隐由**文件真实存在性**驱动——废除旧「开关默认开 = 首启自动创建」
   * 语义；挂载与设置页活动时查询）。
   */
  const [launcherStatus, setLauncherStatus] = useState<{ desktop: boolean; appmenu: boolean } | null>(null);

  /**
   * 自定义新标签页目录（默认 `/`，与历史行为一致）：绝对路径、`~/…`
   * （设置对话框确认时展开为家目录下的绝对路径）、仪表盘（内部形态
   * app://dashboard，设置对话框输入 dashboard:// 旧别名时归一化）或
   * 回收站虚拟路径（trash:// / trash://文件夹名）。
   * 新建标签页（TabBar + 按钮 / Ctrl+T / 空状态按钮）统一从该键取初值；
   * 目录不存在时由 ExplorerTab 的 loadPath 报错提示（与地址栏输入同语义）。
   */
  const [newTabPath, setNewTabPath] = useLocalStorage<string>(
    "settings.newTabPath",
    "/",
  );

  /** 查询启动器条目存在状态（挂载 + 设置页活动时） */
  const refreshLauncherStatus = useCallback(() => {
    void window.electron.getLauncherEntryStatus().then((res) => {
      setLauncherStatus({ desktop: !!res?.desktop, appmenu: !!res?.appmenu });
    }).catch(() => {
      /* 主进程无此 handler（旧版/测试环境）时静默忽略 */
    });
  }, []);

  useEffect(() => {
    if (!settingsPageActive) return;
    refreshLauncherStatus();
  }, [settingsPageActive, refreshLauncherStatus]);

  /** 创建启动器条目（按钮语义：ensure 幂等；成功后刷新存在状态） */
  const createEntry = useCallback((kind: 'desktop' | 'appmenu') => {
    void window.electron.ensureLauncherEntry(kind).then(() => refreshLauncherStatus()).catch(() => {
      /* 主进程无此 handler（旧版/测试环境）时静默忽略 */
    });
  }, [refreshLauncherStatus]);

  /** 移除启动器条目（remove 幂等；成功后刷新存在状态） */
  const removeEntry = useCallback((kind: 'desktop' | 'appmenu') => {
    void window.electron.removeLauncherEntry(kind).then(() => refreshLauncherStatus()).catch(() => {
      /* 主进程无此 handler（旧版/测试环境）时静默忽略 */
    });
  }, [refreshLauncherStatus]);

  /** 标题栏可见性 + 模式 + 窗口管理器检测（状态由 useTitleBar 独占持有，
   *  同窗口多实例同键不同步——设置变更须经其 setter 立即生效） */
  const {
    visible: titleBarVisible,
    detectedWm,
    mode: titleBarMode,
    setMode: setTitleBarMode,
  } = useTitleBar();

  /** 标题栏显示完整路径（关闭时目录只显示目录名） */
  const [showFullPathTitle, setShowFullPathTitle] = useLocalStorage<boolean>(
    "settings.showFullPathTitle",
    false,
  );

  /**
   * 选择器设置快照上报（review 26 改为**每次变更即上报**）：设置页
   * 立即生效语义下不再有「确定时」——搜索分类、标题栏完整路径、语言
   * 任何变更即时同步到服务模式选择器/保存器（原子写开销小，频率上升
   * 可接受）；初始挂载也上报一次（种子值）。
   */
  useEffect(() => {
    void window.electron.setPickerSettings({
      searchGroupByDir,
      showFullPathTitle,
      locale,
    }).catch(() => {
      /* 主进程无此 handler（旧版/测试环境）时静默忽略 */
    });
  }, [searchGroupByDir, showFullPathTitle, locale]);

  /** 默认文件管理器：是否为 inode/directory 的默认处理程序（xdg-mime） */
  const [isDefaultFileManager, setIsDefaultFileManager] = useState(false);
  /** 启动定位提示要弹属性对话框的条目路径（FileManager1 ShowItemProperties） */
  const [startupPropertiesPath, setStartupPropertiesPath] = useState<string | null>(null);
  const [fmBusy, setFmBusy] = useState(false);
  /** 设为默认前的原处理程序（恢复系统默认用，持久化） */
  const [prevDefaultFm, setPrevDefaultFm] = useLocalStorage<string | null>(
    "settings.prevDefaultFileManager",
    null,
  );

  /** 系统集成安装状态（portal 配置 / D-Bus 激活文件 / portals.conf
   *  preferred 项；portalsConf 为内容检测） */
  const [integrationStatus, setIntegrationStatus] = useState<{
    portalConfig: boolean;
    fileManager1Service: boolean;
    portalService: boolean;
    portalsConf: boolean;
  } | null>(null);
  const [integrationBusy, setIntegrationBusy] = useState(false);

  /**
   * 后端总线名冲突报告（portal / FileManager1 注册失败诊断：
   * 旧版常驻 → 提示卸载重装；无响应 → 提示重装/重启会话总线；
   * null = 尚未查询）。
   */
  const [backendConflicts, setBackendConflicts] = useState<BackendConflictInfo[] | null>(null);
  /** portal 冲突警告弹窗只弹一次（后续详情常驻设置页「系统集成」行副标题） */
  const conflictAlertShownRef = useRef(false);
  /** portal 冲突警告弹窗（带遮罩强制用户知晓；null = 无弹窗） */
  const [conflictAlert, setConflictAlert] = useState<{
    state: 'outdated' | 'noVersion' | 'unresponsive';
    remoteVersion: string | null;
  } | null>(null);

  /**
   * portal 运行时诊断信息（启动版本检查结果；开发详情弹窗的数据源）。
   * ref 供稳定回调（maybeAlertPortalConflict）读取，state 供渲染。
   */
  const [portalRuntimeInfo, setPortalRuntimeInfo] = useState<PortalRuntimeInfo | null>(null);
  const portalRuntimeInfoRef = useRef<PortalRuntimeInfo | null>(null);
  /** 版本不一致标记：确认不一致后抑制冲突弹窗（重装一并解决冲突） */
  const portalVersionMismatchRef = useRef(false);
  /** 版本不一致弹窗（每次会话只弹一次；null = 无弹窗） */
  const [portalVersionDialog, setPortalVersionDialog] = useState<{ mode: 'user' | 'dev' } | null>(null);
  const versionDialogShownRef = useRef(false);
  /** 一键重装进行中（「一键重装」按钮禁用防重入） */
  const [reinstallBusy, setReinstallBusy] = useState(false);
  /**
   * portal 相关操作的带遮罩结果弹窗（toast 替代：安装/卸载/重装/
   * 会话总线重启的结果——portal 故障属需用户明确知晓级别，toast 易
   * 被忽略；null = 无弹窗）。
   */
  const [portalNotice, setPortalNotice] = useState<{ title: string; message: string } | null>(null);

  /**
   * 打开方式对话框「还原默认打开方式」成功后的提示弹窗（带遮罩
   * AlertDialog）：确认已还原为系统默认——用户显式操作的结果反馈。
   */
  const [openRuleNotice, setOpenRuleNotice] = useState(false);

  /**
   * portal 后端冲突 → 弹窗警告（每次会话只弹一次）：
   * 冲突意味着 portal 文件选择器/保存器被旧版或僵尸后端劫持，属
   * 「文件打开方式错乱」级别故障，toast 易被忽略——用带遮罩的对话框
   * 强制用户知晓；弹过一次后详情仍常驻设置页「系统集成」行副标题。
   * 启动查询与设置打开时的刷新共用此入口（守卫防重复弹窗）。
   */
  const maybeAlertPortalConflict = useCallback((conflicts: BackendConflictInfo[]) => {
    if (conflictAlertShownRef.current) return;
    // 版本不一致时抑制冲突弹窗：只弹版本弹窗（重装一并解决冲突，
    // 两个遮罩对话框叠层会打架）。版本弹窗每会话先于冲突弹窗触发。
    if (portalVersionMismatchRef.current) return;
    const portalConflict = conflicts.find(
      (c) => c.backend === "portal" &&
        (c.state === "outdated" || c.state === "noVersion" || c.state === "unresponsive"),
    );
    if (!portalConflict) return;
    conflictAlertShownRef.current = true;
    // find 回调的过滤条件不缩窄返回类型：手动断言弹窗所需的三态
    setConflictAlert({
      state: portalConflict.state as 'outdated' | 'noVersion' | 'unresponsive',
      remoteVersion: portalConflict.remoteVersion ?? null,
    });
  }, []);
  /** 重启会话总线进行中（设置页按钮禁用 + 防重入） */
  const [sessionBusBusy, setSessionBusBusy] = useState(false);

  /** 缩略图缓存占用（设置页「缩略图缓存」行副标题；null = 尚未查询） */
  const [thumbCacheInfo, setThumbCacheInfo] = useState<{
    fileCount: number;
    totalBytes: number;
  } | null>(null);
  const [thumbCacheBusy, setThumbCacheBusy] = useState(false);

  /** 字节数 → 人类可读大小（缩略图缓存 toast/副标题用） */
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

  /**
   * 打包版版本弹窗内按 PgDn → 切换为开发详情视图（portal 运行时诊断
   * 信息，调试入口）。开发版初始弹窗即为详情视图；PgDn 不反向切换。
   */
  useEffect(() => {
    if (!portalVersionDialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'PageDown') return;
      setPortalVersionDialog((d) => (d && d.mode === 'user' ? { mode: 'dev' } : d));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [portalVersionDialog]);

  /**
   * 彩蛋：**关于页处于前台时**（review 26 定案：仅 settings://about，
   * 其他页面不触发）按 Ctrl+PgDn → 打开「Hoshineko Nya~」对话框；
   * Ctrl+PgUp → 打开 portal 运行时信息（PortalVersionDialog 开发详情
   * 视图，标题「Portal 运行时状态」——运行时诊断调试入口，现拉现取）。
   * portal 版本弹窗打开期间不生效（其 PgDn 有独立的开发详情切换语义）。
   */
  useEffect(() => {
    if (activeTabPath !== 'settings://about' || portalVersionDialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return;
      if (e.key === 'PageDown') {
        setNyaDialogOpen(true);
      } else if (e.key === 'PageUp') {
        // 现拉 runtime 信息后打开开发详情视图；失败也打开（详情区空值）
        void window.electron
          .getPortalRuntimeInfo()
          .then((info) => {
            setPortalRuntimeInfo(info);
            setPortalVersionDialog({ mode: 'dev' });
          })
          .catch(() => {
            setPortalVersionDialog({ mode: 'dev' });
          });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabPath, portalVersionDialog]);

  /**
   * 版本不一致弹窗「一键重装」：reinstall.sh 卸载 + 安装合并为单次
   * pkexec 授权。成功后关闭版本弹窗并弹结果弹窗（含重启生效提示）；
   * 失败弹错误详情弹窗（版本弹窗保持打开，可重试）。
   */
  /**
   * 重装 Portal 集成（review 29 #8：版本弹窗与设置页「重装 Portal 集成」
   * 按钮共享链路——执行 reinstall.sh、busy 守卫、结果 AlertDialog）。
   * onSuccess 仅在成功时回调（版本弹窗借此关闭自身；设置页不传）。
   */
  const runReinstall = useCallback(async (onSuccess?: () => void) => {
    if (reinstallBusy) return;
    setReinstallBusy(true);
    try {
      const res = await window.electron?.reinstallSystemIntegration();
      if (res?.success) {
        onSuccess?.();
        setPortalNotice({
          title: t("settings.portal_version_reinstalled"),
          message: t("settings.portal_version_reinstalled_hint"),
        });
        // 版本号文件已更新为当前版本：作废不一致标记，后续冲突弹窗
        // 恢复可弹（当前会话仍残留旧常驻时设置页可见详情）
        portalVersionMismatchRef.current = false;
      } else {
        const detail = (res?.error || res?.output || '').trim().split('\n').pop() || '';
        setPortalNotice({
          title: t("settings.portal_version_reinstall_failed"),
          message: detail ? detail.slice(-400) : t("settings.portal_version_reinstall_failed"),
        });
      }
    } finally {
      setReinstallBusy(false);
    }
  }, [reinstallBusy]);

  /** 设置页活动时刷新默认文件管理器状态（异步回填——review 26：设置
   *  从对话框改为页面，refresh 门控从 settingsDialogOpen 改为设置页活动） */
  useEffect(() => {
    if (!settingsPageActive) return;
    let cancelled = false;
    void window.electron
      ?.getDirMimeHandler()
      .then((res) => {
        if (!cancelled) {
          setIsDefaultFileManager(res?.success === true && res.handler === "HoshinekoFM.desktop");
        }
      })
      .catch(() => { /* 查询失败保持现状 */ });
    return () => {
      cancelled = true;
    };
  }, [settingsPageActive]);

  /** 设置页活动时刷新系统集成安装状态（异步回填） */
  useEffect(() => {
    if (!settingsPageActive) return;
    let cancelled = false;
    void window.electron
      ?.getSystemIntegrationStatus()
      .then((res) => {
        if (!cancelled && res) setIntegrationStatus(res);
      })
      .catch(() => { /* 查询失败保持现状 */ });
    // 同步刷新后端总线名冲突报告（注册失败诊断，设置页展示）
    void window.electron
      ?.getBackendConflicts()
      .then((res) => {
        if (!cancelled || !Array.isArray(res)) return;
        setBackendConflicts(res);
        maybeAlertPortalConflict(res);
      })
      .catch(() => { /* 查询失败保持现状 */ });
    return () => {
      cancelled = true;
    };
  }, [settingsPageActive, maybeAlertPortalConflict]);

  /**
   * 启动时检查已安装 portal 版本 + 查询后端总线名冲突（顺序执行）：
   * 1. 版本号文件与当前版本不一致（或缺失）→ 弹「一键重装」版本弹窗
   *    （打包版双按钮；开发版仅取消 + 运行时诊断详情，见
   *    PortalVersionDialog）。仅 portal 配置已安装时才有此检查；
   *    取消后下次启动仍会弹（版本文件不变）。
   * 2. 冲突报告：版本不一致时抑制冲突弹窗（重装一并解决冲突，
   *    见 maybeAlertPortalConflict）；一致时才按冲突状态弹警告。
   *    报告同时供设置页「系统集成」行常驻展示。
   */
  useEffect(() => {
    let cancelled = false;
    void window.electron
      ?.getPortalRuntimeInfo()
      .then((info) => {
        if (cancelled || !info) return null;
        portalRuntimeInfoRef.current = info;
        setPortalRuntimeInfo(info);
        if (info.portalInstalled && info.versionMismatch) {
          portalVersionMismatchRef.current = true;
          if (!versionDialogShownRef.current) {
            versionDialogShownRef.current = true;
            setPortalVersionDialog({ mode: info.isPackaged ? 'user' : 'dev' });
          }
        }
        return window.electron?.getBackendConflicts();
      })
      .then((res) => {
        if (cancelled || !Array.isArray(res)) return;
        setBackendConflicts(res);
        maybeAlertPortalConflict(res);
      })
      .catch(() => { /* 查询失败静默：设置页仍可查看 */ });
    return () => {
      cancelled = true;
    };
  }, [maybeAlertPortalConflict]);

  /** 设置页活动时刷新缩略图缓存占用（异步回填） */
  useEffect(() => {
    if (!settingsPageActive) return;
    let cancelled = false;
    void window.electron
      ?.getThumbnailCacheInfo()
      .then((info) => {
        if (!cancelled && info) setThumbCacheInfo(info);
      })
      .catch(() => { /* 查询失败保持现状 */ });
    return () => {
      cancelled = true;
    };
  }, [settingsPageActive]);

  /** 清空缩略图缓存：toast 提示释放空间并刷新占用显示 */
  const handleClearThumbCache = useCallback(async () => {
    if (thumbCacheBusy) return;
    setThumbCacheBusy(true);
    try {
      const res = await window.electron?.clearThumbnailCache();
      if (res && res.freedBytes > 0) {
        showToast(t("settings.thumb_cache_cleared", formatBytes(res.freedBytes)), "success");
      } else {
        showToast(t("settings.thumb_cache_empty"), "info");
      }
      const info = await window.electron?.getThumbnailCacheInfo();
      if (info) setThumbCacheInfo(info);
    } catch {
      showToast(t("settings.clear_thumb_cache_failed"), "error");
    } finally {
      setThumbCacheBusy(false);
    }
  }, [thumbCacheBusy]);

  /** 一键安装系统集成（portal 配置 + D-Bus 激活文件，经 pkexec 授权） */
  const handleInstallIntegration = useCallback(async () => {
    if (integrationBusy) return;
    // 安装前始终确认（需 pkexec 授权）。点击时实时查询默认文件管理器
    // 状态：尚未设为默认时提醒先完成默认打开设置，否则安装后目录
    // 默认打开（xdg-mime 关联）可能指向不存在的桌面入口。
    const cur = await window.electron?.getDirMimeHandler();
    const isDefault = cur?.success === true && cur.handler === "HoshinekoFM.desktop";
    setIsDefaultFileManager(isDefault);
    const ok = await confirm(
      t("settings.integration_confirm_title"),
      isDefault
        ? t("settings.integration_confirm_ready_message")
        : t("settings.integration_confirm_message"),
    );
    if (!ok) return;
    setIntegrationBusy(true);
    try {
      const res = await window.electron?.installSystemIntegration();
      if (res?.success) {
        // 安装脚本已杀掉旧的服务模式常驻（--portal/--filemanager1），
        // 主进程经 onIntegrationChanged 回调立即重新注册后端——
        // 本窗口直接以新代码接管总线名，无需重启应用
        setPortalNotice({
          title: t("settings.integration_installed"),
          message: t("settings.integration_backend_restart_hint"),
        });
        const status = await window.electron?.getSystemIntegrationStatus();
        if (status) setIntegrationStatus(status);
      } else {
        // 附脚本错误细节（stderr 优先，截尾），便于定位偶发失败
        const detail = (res?.error || res?.output || '').trim().split('\n').pop() || '';
        setPortalNotice({
          title: t("settings.integration_failed"),
          message: detail ? detail.slice(-400) : t("settings.integration_failed"),
        });
      }
    } finally {
      setIntegrationBusy(false);
    }
  }, [integrationBusy, confirm]);

  /** 一键卸载系统集成（移除 portal 配置 + D-Bus 激活文件，经 pkexec 授权） */
  const handleUninstallIntegration = useCallback(async () => {
    if (integrationBusy) return;
    setIntegrationBusy(true);
    try {
      const res = await window.electron?.uninstallSystemIntegration();
      if (res?.success) {
        setPortalNotice({
          title: t("settings.integration_uninstalled"),
          message: t("settings.integration_backend_restart_hint"),
        });
        const status = await window.electron?.getSystemIntegrationStatus();
        if (status) setIntegrationStatus(status);
      } else {
        const detail = (res?.error || res?.output || '').trim().split('\n').pop() || '';
        setPortalNotice({
          title: t("settings.integration_uninstall_failed"),
          message: detail ? detail.slice(-400) : t("settings.integration_uninstall_failed"),
        });
      }
    } finally {
      setIntegrationBusy(false);
    }
  }, [integrationBusy]);

  /**
   * 重启会话总线（清除僵尸占名）：先确认（会断开所有应用的会话
   * D-Bus 连接，属破坏性操作），成功后主进程延迟重新注册后端——
   * 数秒后刷新冲突报告与安装状态，冲突提示随注册恢复自动消失。
   */
  const handleRestartSessionBus = useCallback(async () => {
    if (sessionBusBusy) return;
    const ok = await confirm(
      t("settings.session_bus_restart_confirm_title"),
      t("settings.session_bus_restart_confirm_message"),
    );
    if (!ok) return;
    setSessionBusBusy(true);
    try {
      const res = await window.electron?.restartSessionBus();
      if (res?.success) {
        // 会话总线重建后主进程自动重新注册后端（数秒），无需重启应用
        setPortalNotice({
          title: t("settings.session_bus_restarted"),
          message: "",
        });
        // 总线重建 + 后端重新注册需要数秒：延迟刷新冲突报告与状态
        setTimeout(() => {
          void window.electron?.getBackendConflicts()
            .then((conflicts) => {
              if (Array.isArray(conflicts)) setBackendConflicts(conflicts);
            })
            .catch(() => { /* 刷新失败保持现状 */ });
        }, 4000);
      } else {
        const detail = (res?.error || '').trim().split('\n').pop() || '';
        setPortalNotice({
          title: t("settings.session_bus_restart_failed"),
          message: detail ? detail.slice(-400) : t("settings.session_bus_restart_failed"),
        });
      }
    } finally {
      setSessionBusBusy(false);
    }
  }, [sessionBusBusy, confirm]);

  /** 设为默认文件管理器：记录原处理程序 → 安装桌面入口 + xdg-mime default */
  const handleSetDefaultFm = useCallback(async () => {
    if (fmBusy) return;
    setFmBusy(true);
    try {
      const cur = await window.electron?.getDirMimeHandler();
      if (cur?.success && cur.handler && cur.handler !== "HoshinekoFM.desktop") {
        setPrevDefaultFm(cur.handler);
      }
      const res = await window.electron?.setDirMimeHandler("HoshinekoFM.desktop");
      if (res?.success) {
        setIsDefaultFileManager(true);
        showToast(t("settings.default_fm_set"), "success");
      } else {
        showToast(t("settings.default_fm_failed"), "error");
      }
    } finally {
      setFmBusy(false);
    }
  }, [fmBusy, setPrevDefaultFm]);

  /** 恢复系统默认：有记录（设为默认前记录）还原原处理程序；无记录
   *  （如系统集成安装脚本直接写 xdg-mime 关联）清除本应用关联回落
   *  系统默认。完成后重新查询生效处理程序刷新状态。 */
  const handleRestoreDefaultFm = useCallback(async () => {
    if (fmBusy) return;
    setFmBusy(true);
    try {
      const res = prevDefaultFm
        ? await window.electron?.setDirMimeHandler(prevDefaultFm)
        : await window.electron?.clearDirMimeHandler();
      if (res?.success) {
        setPrevDefaultFm(null);
        const cur = await window.electron?.getDirMimeHandler();
        setIsDefaultFileManager(cur?.success === true && cur.handler === "HoshinekoFM.desktop");
        if (cur?.success === true && cur.handler === "HoshinekoFM.desktop") {
          // 用户级关联已移除但生效处理程序仍为本应用（存在其他来源覆盖）：
          // 保持已默认状态，按钮仍在，用户可再次尝试
          showToast(t("settings.default_fm_failed"), "error");
        } else {
          showToast(t("settings.default_fm_restored"), "success");
        }
      } else {
        showToast(t("settings.default_fm_failed"), "error");
      }
    } finally {
      setFmBusy(false);
    }
  }, [fmBusy, prevDefaultFm, setPrevDefaultFm]);

  /**
   * 窗口标题（标题栏 + Electron 窗口标题实时同步）：
   * - 仪表盘 → 「Hoshineko Nya~」（品牌串，不翻译）；
   * - 回收站 → 回收站（nav.trash）；
   * - 真实目录 → 目录名（根目录为 /）；「显示完整路径」开启时显示完整路径。
   */
  /**
   * 当前标签页是否为虚拟路径（仪表盘/回收站根/搜索态/设置页）：虚拟路径
   * 不可作为终端工作目录——左侧功能栏打开终端时回落主进程默认
   * （~ 家目录），否则 node-pty 以不存在的目录 spawn、shell 立即退出
   * （见 TerminalPane）。
   */
  const isVirtualTerminalDir =
    activeTabPath === 'app://dashboard' ||
    activeTabPath === 'dashboard://' ||
    activeTabPath === 'trash://' ||
    activeTabPath.startsWith('search://') ||
    activeTabPath.startsWith('objects://') ||
    activeTabPath.startsWith('objectsearch://') ||
    activeTabPath.startsWith('settings://') ||
    activeTabPath.startsWith('settingssearch://');
  const windowTitle = useMemo(() => {
    if (activeTabPath === 'app://dashboard') return 'Hoshineko Nya~';
    if (activeTabPath === 'trash://') return t('nav.trash');
    if (!activeTabPath) return 'Hoshineko Nya~';
    if (showFullPathTitle) return activeTabPath;
    // 搜索态虚拟路径：窗口标题显示「搜索: 关键词」；空词（进入搜索态）
    // 无悬空冒号——裸标签「搜索」（review 13 #1.1）
    if (activeTabPath.startsWith('search://')) {
      const parsedSearch = parseSearchPath(activeTabPath);
      if (parsedSearch) {
        return parsedSearch.query ? t('tab.search', parsedSearch.query) : t('tab.search_plain');
      }
    }
    // Object Panel 虚拟路径：窗口标题显示对象名/「对象」
    if (activeTabPath.startsWith('objects://')) {
      const parsedObjects = parseObjectsPath(activeTabPath);
      if (parsedObjects && parsedObjects.instanceId) {
        return parsedObjects.instanceId.split('/').pop() || t('objects.title');
      }
      return t('objects.title');
    }
    // 对象搜索虚拟路径：与标签页标题同源「对象搜索 · 关键词」（review 13
    // #1.2——此前无分支落入兜底截断，标题变成 "process?q=喵" 这类垃圾）；
    // 空词无悬空圆点（review 13 #1.1）
    if (activeTabPath.startsWith('objectsearch://')) {
      const parsedObjectSearch = parseObjectSearchPath(activeTabPath);
      if (parsedObjectSearch) {
        return parsedObjectSearch.query
          ? `${t('objects.object_search')} · ${parsedObjectSearch.query}`
          : t('objects.object_search');
      }
    }
    // 设置页虚拟路径（review 26）：与标签页标题同源（settingsPathTitle）
    if (activeTabPath.startsWith('settings://')) return settingsPathTitle(activeTabPath);
    // 设置搜索虚拟路径：与标签页标题同源「设置搜索 · 关键词」；空词无
    // 悬空圆点（review 13 #1.1 同款）
    if (activeTabPath.startsWith('settingssearch://')) {
      const parsedSettingsSearch = parseSettingsSearchPath(activeTabPath);
      if (parsedSettingsSearch) {
        return parsedSettingsSearch.query
          ? `${t('settings.search_title')} · ${parsedSettingsSearch.query}`
          : t('settings.search_title');
      }
    }
    return activeTabPath === '/'
      ? '/'
      : activeTabPath.split('/').filter(Boolean).pop() || '/';
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t 依赖语言切换
  }, [activeTabPath, showFullPathTitle, locale]);

  /** Electron 窗口标题同步（任务栏等 DE 区域显示用；document.title 自动同步至窗口标题） */
  useEffect(() => {
    if (document.title !== windowTitle) document.title = windowTitle;
  }, [windowTitle]);

  /**
   * 预览区宽度百分比（persisted settings.previewWidth，跨窗口同步）。
   * ExplorerTab 拖动分隔条时写入；钳制范围 [20, 60] 在拖动端保证。
   */
  const [previewWidth, setPreviewWidth] = useLocalStorage<number>(
    "settings.previewWidth",
    35,
  );

  /**
   * 主题颜色配置（持久化于 settings.theme，跨窗口同步）。
   * null = 未选择，走传统 matugen theme.css 加载。
   */
  const [themeConfig, setThemeConfig] = useLocalStorage<ThemeConfig | null>(
    "settings.theme",
    null,
  );

  /**
   * 明暗模式（持久化于 settings.darkMode，跨窗口同步）：
   * null = 跟随系统（默认，后端检测链 DMS/Niri/GNOME/KDE，fallback 暗色）；
   * true = 强制暗色；false = 强制亮色。
   * 变更时经 IPC 设置 nativeTheme.themeSource——主进程全局状态，
   * 所有窗口（含文件选择器）立即同步，现有主题 CSS 无需改动。
   */
  const [darkMode, setDarkMode] = useLocalStorage<boolean | null>(
    "settings.darkMode",
    null,
  );

  useEffect(() => {
    if (darkMode !== null) {
      void window.electron?.setThemeSource(darkMode ? "dark" : "light");
      return;
    }
    // 跟随系统：统一走后端检测链（DMS/gsettings/KDE → fallback 暗色），
    // 而不是 nativeTheme 的 'system'——Chromium 在 Linux 上不读 XDG
    // appearance portal 的 color-scheme（DMS 只写 gsettings，Chromium
    // 看不见），'system' 会把 DMS 暗色环境判成亮色，与主题对话框的
    // 预览（同一检测链）不一致。检测结果显式落 dark/light；
    // 系统明暗切换时主进程经 onSystemSchemeChanged 广播，这里订阅更新。
    let disposed = false;
    const apply = (mode: "dark" | "light") => {
      if (!disposed) void window.electron?.setThemeSource(mode);
    };
    void window.electron?.detectColorScheme()
      .then((r) => apply(r.mode === "dark" ? "dark" : "light"))
      .catch(() => apply("dark"));
    const off = window.electron?.onSystemSchemeChanged?.(apply);
    return () => {
      disposed = true;
      off?.();
    };
  }, [darkMode]);

  /** 主题配置变化时（含首次挂载）应用主题颜色 */
  useEffect(() => {
    void ThemeService.applyTheme(themeConfig).then((seed) => {
      // 旧版本保存的壁纸主题没有 seed：应用成功后把测算出的原子色
      // 回写进配置，设置主页的色点才能显示原子色而不是回退色
      if (seed && themeConfig?.kind === 'wallpaper' && !themeConfig.seed) {
        setThemeConfig({ ...themeConfig, seed });
      }
    });
  }, [themeConfig, setThemeConfig]);

  /**
   * 主题快照上报（服务模式选择器/保存器注入）：settings.theme 与
   * settings.darkMode 变化时经 app:set-theme-snapshot 原子落盘到
   * GUI userData，服务模式常驻进程（userData 隔离读不到 GUI 的
   * localStorage）创建选择器/保存器窗口时从快照注入颜色主题与明暗
   * ——否则确认主题后选择器/保存器仍显示默认主题。
   */
  useEffect(() => {
    void window.electron?.setThemeSnapshot(themeConfig, darkMode);
  }, [themeConfig, darkMode]);

  /**
   * 窗口默认启动页：仅当无显式启动路径（argv 目录/文件、FileManager1
   * ShowItems 定位提示）时经此落点。仪表盘入口被关闭（settings.showDashboard
   * =false）时落到自定义新标签页目录（settings.newTabPath，与 Ctrl+T 同
   * 语义——用户显式把新标签页目录配成仪表盘时仍进仪表盘）；否则进仪表盘。
   */
  const loadHome = () => {
    handleAddTab(showDashboard ? "app://dashboard" : newTabPath);
  };

  /**
   * 恢复默认设置（设置底部「恢复默认设置」确认后调用）：把全部
   * 个性化设置重置为首次使用时的默认值（与 useLocalStorage 各键的
   * 默认参数一致，见 docs/进度.md 默认配置表）——语言跟随系统、
   * 显示隐藏文件开、列表模式、图标 48px、UI 100%、实心图标关、
   * 主题颜色与明暗跟随系统、标题栏跟随系统、完整路径关、滚动文本
   * 关、搜索分类开、home 存储占用关、文件预览关、计算目录大小开、
   * 自动创建桌面图标与应用程序菜单条目开。
   * 各 setter 写 localStorage 触发跨窗口 storage 同步，快照上报
   * effect 随状态变化自动落盘（选择器/保存器同步跟随）。
   */
  const handleRestoreDefaults = useCallback(() => {
    handleLocaleChange("auto");
    setShowHiddenFiles(true);
    setDragFileAction("ask");
    setPrideAccent(null);
    setViewMode("list");
    setIconSize(48);
    setUiScale(100);
    setFilledIcons(false);
    setBackButtons(DEFAULT_BACK_BUTTONS);
    setBackHistoryLimit(DEFAULT_BACK_HISTORY_LIMIT);
    setThemeConfig(null);
    setDarkMode(null);
    setTitleBarMode(null);
    setShowFullPathTitle(false);
    setMarqueeEnabled(false);
    setSearchGroupByDir(true);
    setSearchLimit(String(SEARCH_DEFAULT_LIMIT));
    setSearchTimeout(String(SEARCH_DEFAULT_TIMEOUT));
    setShowHomeStorageUsage(false);
    setFilePreviewEnabled(false);
    setCalculateDirSize(true);
    setSortControlsCollapsed(false);
    setSortControlsAutoCollapse(false);
    setPreviewCollapsed(false);
    setSparklineWindowSeconds(60);
    setAlertTempC(85);
    setAlertDiskPct(90);
    setObjectClassOrder([]);
    setSearchRecentCount(5);
    setNewTabPath("/");
    setShowDashboard(true);
    setShowObjects(true);
    setShowTerminalPlace(true);
    setSidebarWheelSensitivity(100);
  }, [
    handleLocaleChange,
    setShowHiddenFiles,
    setDragFileAction,
    setPrideAccent,
    setViewMode,
    setIconSize,
    setUiScale,
    setFilledIcons,
    setBackButtons,
    setBackHistoryLimit,
    setThemeConfig,
    setDarkMode,
    setTitleBarMode,
    setShowFullPathTitle,
    setMarqueeEnabled,
    setSearchGroupByDir,
    setSearchLimit,
    setSearchTimeout,
    setShowHomeStorageUsage,
    setFilePreviewEnabled,
    setCalculateDirSize,
    setSortControlsCollapsed,
    setSortControlsAutoCollapse,
    setPreviewCollapsed,
    setSparklineWindowSeconds,
    setAlertTempC,
    setAlertDiskPct,
    setObjectClassOrder,
    setSearchRecentCount,
    setNewTabPath,
    setShowDashboard,
    setShowObjects,
    setShowTerminalPlace,
    setSidebarWheelSensitivity,
  ]);

  const hasInitialized = useRef(false);

  useEffect(() => {
    if (hasInitialized.current) return;
    hasInitialized.current = true;

    ThemeService.init();

    const init = async () => {
      if (window.electron) {
        initDragIcons();

        // 启动请求（含 FileManager1 ShowItems/ShowItemProperties 的定位提示）
        const startupReq = await window.electron.getStartupRequest();
        if (startupReq && startupReq.startPath) {
          handleSidebarNavigate(startupReq.startPath, startupReq.selectFileName);
          if (startupReq.selectFileName && startupReq.openProperties) {
            // 打开属性对话框：定位提示消费后由 ExplorerTab 找到条目并回调
            const sep = startupReq.startPath.endsWith('/') ? '' : '/';
            setStartupPropertiesPath(startupReq.startPath + sep + startupReq.selectFileName);
          }
        } else {
          loadHome();
        }
      }
    };
    init();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handler = (e: WheelEvent) => {
      const target = e.target as Node;
      const menu = document.querySelector('.context-menu');
      if (menu) {
        if (menu.contains(target)) return;
        e.preventDefault();
        return;
      }
      // 多对话框叠加时（设置 → 主题颜色 → 调色盘），必须允许滚轮在
      // 「任一」打开的对话框内滚动；只检查第一个 md-dialog[open] 会
      // 把其他对话框的原生滚动全部 preventDefault 掉
      const openDialogs = Array.from(document.querySelectorAll('md-dialog[open]'));
      if (openDialogs.length > 0 && !openDialogs.some((d) => d.contains(target))) {
        e.preventDefault();
        return;
      }
      // Ctrl+滚轮：文件区图标大小缩放（与设置滑条同范围/步进 16–128±8）。
      // 主窗口是权威来源：写 settings.iconSize → GUI 模式选择器经共享
      // session 的 storage 事件实时跟随；服务模式经 viewPrefs 快照广播
      // 到达打开中的选择器/保存器（立即同步组）。对话框打开时不缩放
      //（此时 target 必在对话框内，不可能命中文件区容器）。
      if (
        e.ctrlKey &&
        e.deltaY !== 0 &&
        (target as Element).closest?.('.file-list-container')
      ) {
        e.preventDefault();
        setIconSize((prev) => zoomIconSize(prev, e.deltaY));
      }
    };
    window.addEventListener('wheel', handler, { passive: false });
    return () => window.removeEventListener('wheel', handler);
  }, [setIconSize]);

  /**
   * 固定项数字快捷键：Ctrl+1..9 跳转侧边栏固定区第 N 项；按住 Ctrl
   * 时侧边栏显示序号角标（Ctrl 松开隐藏）。焦点在输入框/对话框内
   * 不拦截（与标签页快捷键同款守卫）。
   */
  const [showPinBadges, setShowPinBadges] = useState(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (document.querySelector('md-dialog[open], .context-menu, [role="dialog"]')) return;
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
      if (e.key === 'Control') {
        setShowPinBadges(true);
        return;
      }
      if (e.key >= '1' && e.key <= '9') {
        e.preventDefault();
        const idx = Number(e.key) - 1;
        const pin = pinnedDirs[idx];
        if (pin) {
          // 不隐藏角标：Ctrl 仍按住时应继续显示序号，松开（keyup）才收起
          handleSidebarNavigate(pin.path);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control') setShowPinBadges(false);
    };
    /**
     * 兜底复位：Ctrl 的 keyup 可能被 stopPropagation 吞掉（终端/对话框
     * 等子树），或按住 Ctrl 时窗口失焦（Alt+Tab/切换工作区）根本收不到
     * keyup——角标会永久残留。keyup 走捕获阶段穿过 stopPropagation，
     * 失焦/页面隐藏时无条件收起。
     */
    const resetBadges = () => setShowPinBadges(false);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') resetBadges();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', resetBadges);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', resetBadges);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [pinnedDirs, handleSidebarNavigate]);

  /**
   * 键盘分区框架（见 utils/focusZones）：
   * - Tab 在「导航栏 → 侧边栏 → 文件区」分区间循环切换焦点（Shift+Tab
   *   反向），文件条目不再进 Tab 序（tabIndex=-1，方向键负责选择）；
   * - 输入框/终端（INPUT/TEXTAREA）与打开的对话框保持浏览器默认 Tab
   *   行为（对话框内部焦点遍历、xterm 补全不被劫持）；
   * - document focusin 跟踪当前分区（点击导航栏/侧边栏后 Tab 从该
   *   分区继续循环）。
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const t = e.target as HTMLElement | null;
      if (!t) return;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
      if (document.querySelector('md-dialog[open], .context-menu, [role="dialog"]')) return;
      // review 19：编辑态迷你循环等上游处理器已消费（preventDefault）时不再接管
      if (e.defaultPrevented) return;
      e.preventDefault();
      focusNextKeyboardZone(e.shiftKey ? -1 : 1);
    };
    const onFocusIn = (e: FocusEvent) => {
      trackKeyboardZoneFocus(e.target as Element | null);
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, []);

  /**
   * 标签页快捷键：Ctrl+Tab / Ctrl+Shift+Tab 切换、Ctrl+W 关闭当前、
   * Ctrl+T 新建（焦点在输入框/对话框内时不拦截）。
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (document.querySelector('md-dialog[open], .context-menu, [role="dialog"]')) return;
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key === 'Tab') {
        e.preventDefault();
        if (tabs.length === 0) return;
        const idx = tabs.findIndex((tab) => tab.id === activeTabId);
        const next = (((idx + 1) % tabs.length) + tabs.length) % tabs.length;
        setActiveTabId(tabs[next].id);
      } else if (e.ctrlKey && e.shiftKey && !e.altKey && e.key === 'Tab') {
        e.preventDefault();
        if (tabs.length === 0) return;
        const idx = tabs.findIndex((tab) => tab.id === activeTabId);
        const next = (((idx - 1) % tabs.length) + tabs.length) % tabs.length;
        setActiveTabId(tabs[next].id);
      } else if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'w' || e.key === 'W')) {
        e.preventDefault();
        if (activeTabId) handleCloseTab(activeTabId);
      } else if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 't' || e.key === 'T')) {
        e.preventDefault();
        handleAddTab(newTabPath);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tabs, activeTabId, setActiveTabId, handleCloseTab, handleAddTab, newTabPath]);

  const toggleTerminal = () => {
    // 每次呼出恢复默认高度（关闭时重置无副作用）
    setTerminalHeight(DEFAULT_TERMINAL_HEIGHT);
    // 关闭面板时复位焦点状态（卸载不派发 blur，须显式复位——
    // 否则残留的 terminalFocused 会让 Ctrl+` 误判「已聚焦」）
    if (terminalOpen) setTerminalFocused(false);
    setTerminalOpen((prev) => !prev);
  };

  /**
   * 聚焦终端面板（Shift+Tab / Ctrl+` 从图形界面侧触发）：
   * 未打开则先打开（挂载后自动聚焦），已打开则递增 focusRequest
   * 让 TerminalPane 聚焦 xterm 输入域。
   */
  const focusTerminalPanel = useCallback(() => {
    setTerminalOpen(true);
    setTerminalFocusRequest((prev) => ({ nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  /**
   * 焦点逃逸：把焦点从终端移回图形界面。
   * 走键盘分区框架——终端不在分区循环内，focusNextKeyboardZone 检测到
   * 「焦点不在当前分区内」时落到上次跟踪的分区（通常是文件区）。
   */
  const escapeTerminalFocus = useCallback(() => {
    focusNextKeyboardZone(1);
  }, []);

  /**
   * 终端焦点切换快捷键（全局，**window 捕获阶段**——必须先于 Tab
   * 框架的冒泡监听执行并 stopPropagation，否则文件区 Shift+Tab 会
   * 同时被框架拿去反向循环分区）：
   * - Shift+Tab：双向焦点切换（图形界面 ↔ 内置终端）——终端内由
   *   TerminalPane 的 attachCustomKeyEventHandler 拦截并经
   *   onFocusEscape 上报，本监听只处理「图形界面 → 终端」方向
   *   （仅终端已打开时拦截；终端关闭时不 preventDefault，Shift+Tab
   *   回落 Tab 框架的反向分区循环/浏览器默认焦点遍历）；
   * - Ctrl+`：切换（VS Code 惯例）——终端已聚焦时切回图形界面，
   *   否则聚焦终端面板。
   * 终端内的按键被 TerminalPane 容器 stopPropagation 挡在冒泡途中，
   * 到不了这里（`.terminal-panel` 近距检查为双保险）；对话框/右键
   * 菜单打开时不劫持（与其余全局快捷键同款守卫）。焦点在输入框
   * （地址栏等）内也生效——全局焦点切换不应被编辑态拦截。
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('.terminal-panel')) return;
      if (document.querySelector('md-dialog[open], .context-menu, [role="dialog"]')) return;

      if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.key === 'Tab') {
        if (!terminalOpen) return;
        e.preventDefault();
        e.stopPropagation();
        focusTerminalPanel();
        return;
      }
      if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key === '`') {
        e.preventDefault();
        if (terminalOpen && terminalFocused) {
          escapeTerminalFocus();
        } else {
          focusTerminalPanel();
        }
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [terminalOpen, terminalFocused, focusTerminalPanel, escapeTerminalFocus]);

  const handleOpenWithFile = useCallback((file: IFile) => {
    setOpenWithFile(file);
  }, []);

  /** 打开属性对话框：单条（file + group=null）或团体（file=null + 多选集合） */
  const openPropertiesDialog = useCallback((file: IFile | null, group: IFile[] | null, minimal = false) => {
    setPropertiesFile(file);
    setPropertiesGroup(group);
    setPropertiesMinimal(minimal);
    setPropertiesDialogOpen(true);
  }, []);

  /**
   * 打开单条目属性对话框：先经 fs:stat 补全真实 mtime/size 再打开——
   * 文件区背景菜单/搜索菜单/回收站背景菜单构造的最小 IFile 没有真实
   * 元数据（会显示 1970 时间戳）。trash:// 虚拟路径 stat 返回 null
   * （fs:stat 无映射）——改经 fs:get-dir-info 取回收站 files 目录真实
   * mtime；两者都拿不到时保留传入值。目录大小行仍由 PropertiesGrid
   * 自身经 get-directory-size（含 trash 映射）异步计算，不受影响。
   */
  const openPropertiesWithStat = useCallback(
    async (file: IFile) => {
      const info = await window.electron.stat(file.path).catch(() => null);
      let mtime = info?.mtime ?? file.mtime;
      if (!info && file.path.startsWith("trash://")) {
        const dirInfo = await window.electron.getDirInfo(file.path).catch(() => null);
        if (dirInfo?.success && dirInfo.mtime) mtime = new Date(dirInfo.mtime);
      }
      openPropertiesDialog(
        {
          ...file,
          size: info?.size ?? file.size,
          mtime,
          // 补全权限位与属主：侧边栏位置菜单构造的最小 IFile 没有这些
          // 字段（v4.0.1000 起 fs:stat 一并返回）
          ...(info?.mode !== undefined ? { mode: info.mode } : {}),
          ...(info?.uid !== undefined ? { uid: info.uid } : {}),
          ...(info?.gid !== undefined ? { gid: info.gid } : {}),
          ...(info?.userName ? { userName: info.userName } : {}),
          ...(info?.groupName ? { groupName: info.groupName } : {}),
        },
        null,
        isVirtualRootPage(file.path),
      );
    },
    [openPropertiesDialog],
  );

  /** 打开属性对话框（文件区背景菜单/搜索菜单/回收站背景菜单的「属性」） */
  const handlePropertiesFile = useCallback(
    (file: IFile) => {
      void openPropertiesWithStat(file);
    },
    [openPropertiesWithStat],
  );

  /** 位置菜单「属性」：与 handlePropertiesFile 同一条补全链路 */
  const openPlaceProperties = useCallback(
    (place: { name: string; path: string }) => {
      void openPropertiesWithStat({
        name: place.name,
        path: place.path,
        isDirectory: true,
        size: 0,
        mtime: new Date(0),
        mime: "inode/directory",
      });
    },
    [openPropertiesWithStat],
  );

  const handleCopy = (files: IFile[]) => {
    copy(files);
    closeContextMenu();
  };

  const handleCut = (files: IFile[]) => {
    cut(files);
    closeContextMenu();
  };

  const handlePaste = async () => {
    if (!clipboard || clipboard.files.length === 0) return;

    await pasteFiles(
      clipboard.files,
      clipboard.operation,
      currentPath,
      [],
      clipboard.operation === "cut" ? clearClipboard : undefined,
      refreshActiveTab,
    );
    closeContextMenu();
  };

  /**
   * 单条目右键菜单的可选裁剪项：侧边栏固定项右键复用文件区文件夹
   * 菜单时去掉无语义/重复的条目；onDeleted 供固定项删除后销毁按钮。
   */
  interface BuildItemMenuOptions {
    /** 隐藏「固定到侧边栏/从侧边栏取消固定」（固定项自身菜单用第二组「取消固定」） */
    hidePinSidebar?: boolean;
    /** 隐藏「解压到当前文件夹」 */
    hideExtract?: boolean;
    /** 隐藏「压缩」 */
    hideCompress?: boolean;
    /** 隐藏「复制」（位置区菜单用——位置条目无复制到自身语义） */
    hideCopy?: boolean;
    /** 隐藏「剪切」（位置区菜单用——剪切位置目录极其危险） */
    hideCut?: boolean;
    /** 隐藏「删除」（位置区菜单用——不得删除标准目录） */
    hideDelete?: boolean;
    /** 隐藏「永久删除」（位置区菜单用——与删除同源） */
    hideDeletePermanent?: boolean;
    /** 隐藏「重命名/批量重命名」（位置区菜单用——不得重命名标准目录） */
    hideRename?: boolean;
    /** 覆盖「属性」动作（位置区菜单用：先 stat 补全真实 mtime/size 再开对话框） */
    onProperties?: () => void;
    /** 删除成功（进回收站/永久删除）后回调，参数为被删路径集合 */
    onDeleted?: (paths: string[]) => void;
  }

  /**
   * 构建单条目（文件/文件夹）右键菜单项。文件区右键与侧边栏固定项
   * 右键共用：条目与分界线位置完全一致，固定项菜单仅按 opts 裁剪
   * 条目（divider 对象原样保留不动）。项内动作调用的 closeContextMenu
   * 只作用于文件区菜单——固定项菜单自身由 ContextMenu 在条目点击后
   * 经 onClose 关闭，两者互不干扰。
   *
   * @param item - 右键命中的条目（固定项菜单为固定项构造的最小 IFile）
   * @param selectedFiles - 生效的选中集（多选批量操作；固定项恒为 [item]）
   * @param opts - 可选裁剪（固定项菜单用）
   */
  const buildItemContextMenu = (
    item: IFile,
    selectedFiles: IFile[],
    opts?: BuildItemMenuOptions,
  ): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        label: t("context_menu.open"),
        icon: "open_in_new",
        action: () => {
          // 目录内部打开（与双击同款导航）；文件走外部应用打开
          if (item.isDirectory) {
            handleSidebarNavigate(item.path);
          } else {
            // 无默认处理程序（xdg-open 会回退浏览器弹「是否保存」）
            // → 改弹「打开方式」对话框
            void openFile(item.path).then((err) => {
              if (err === OPEN_NO_HANDLER) setOpenWithFile(item);
            });
          }
          closeContextMenu();
        },
      },
      // v3.0.1040：真实目录额外提供「在新标签页/新窗口打开」。
      // 虚拟路径（objects:// 等）不提供——它们不是文件系统目录。
      ...(item.isDirectory && item.path.startsWith('/')
        ? [{
          label: t('context_menu.open_new_tab'),
          icon: 'tab',
          action: () => {
            handleAddTab(item.path);
            closeContextMenu();
          },
        }, {
          label: t('context_menu.open_new_window'),
          icon: 'open_in_new',
          action: () => {
            void window.electron.newWindow(item.path);
            closeContextMenu();
          },
        }]
        : []),
      // 内置终端以目录为 cwd 打开——文件无「终端目录」语义
      // （chdir(2) failed: Not a directory），仅目录显示此项
      ...(item.isDirectory
        ? [{
          label: t("context_menu.open_terminal"),
          icon: "terminal",
          action: () => openTerminalAt(item.path),
        }]
        : []),
      ...(item.isDirectory
        ? [{
          label: t("context_menu.open_in_terminal"),
          icon: "terminal",
          action: () => {
            void openInDefaultTerminal(item.path);
            closeContextMenu();
          },
        }]
        : []),
      ...(item.isDirectory && !opts?.hidePinSidebar
        ? [{
          label: pinnedDirs.some((p) => p.path === item.path)
            ? t("context_menu.unpin_sidebar")
            : t("context_menu.pin_sidebar"),
          icon: "push_pin",
          action: () => {
            if (pinnedDirs.some((p) => p.path === item.path)) {
              unpinSidebarDir(item.path);
            } else {
              pinSidebarDir(item.path);
            }
            closeContextMenu();
          },
        }]
        : []),
      ...(item.mime !== "inode/blockdevice"
        ? [{
          label: dashboardPinned.some((p) => p.path === item.path)
            ? t("context_menu.unpin")
            : t("context_menu.pin"),
          icon: "push_pin",
          action: () => {
            if (dashboardPinned.some((p) => p.path === item.path)) {
              unpinDashboardItem(item.path);
            } else {
              pinDashboardItem(item.name, item.path, item.isDirectory);
            }
            closeContextMenu();
          },
        }]
        : []),
      { divider: true, label: "", action: () => {} },
      ...(!opts?.hideCopy
        ? [{
          label: t("context_menu.copy"),
          icon: "content_copy",
          action: () => handleCopy(selectedFiles),
        }]
        : []),
      ...(!opts?.hideCut
        ? [{
          label: t("context_menu.cut"),
          icon: "content_cut",
          action: () => handleCut(selectedFiles),
        }]
        : []),
      ...(!opts?.hideDelete
        ? [{
          label: t("context_menu.delete"),
          icon: "delete",
          action: () => {
            const paths = selectedFiles.map((f) => f.path);
            trashFiles(paths, () => {
              refreshActiveTab();
              opts?.onDeleted?.(paths);
            });
          },
        }]
        : []),
      ...(!opts?.hideDeletePermanent
        ? [{
          label: t("context_menu.delete_permanent"),
          icon: "delete_forever",
          action: () => {
            const paths = selectedFiles.map((f) => f.path);
            void buildPermanentDeleteMessage(paths).then((message) =>
              confirm(t("context_menu.delete_permanent"), message).then((ok) => {
                if (ok) {
                  deleteFilesPermanently(paths, () => {
                    refreshActiveTab();
                    opts?.onDeleted?.(paths);
                  });
                }
              }),
            );
          },
        }]
        : []),
      ...(!opts?.hideExtract
        ? [{
          label: t("context_menu.extract_here"),
          icon: "unarchive",
          action: () => {
            extractFile(item.path, refreshActiveTab);
          },
        }]
        : []),
      ...(item.mime !== "inode/blockdevice" && !opts?.hideCompress
        ? [{
          label: t("context_menu.compress"),
          icon: "archive",
          action: () => {
            openCompressDialog(selectedFiles);
          },
        }]
        : []),
      ...(!opts?.hideRename && selectedFiles.length < 2
        ? [{
          label: t("context_menu.rename"),
          icon: "edit",
          action: () => {
            openRenameDialog(item);
            closeContextMenu();
          },
        }]
        : []),
      ...(!opts?.hideRename && selectedFiles.length >= 2
        ? [{
          label: t("context_menu.batch_rename"),
          icon: "drive_file_rename_outline",
          action: () => {
            setBatchRenameFiles(selectedFiles);
            closeContextMenu();
          },
        }]
        : []),
    ];

    const specialItems: ContextMenuItem[] = [];
    if (item.symlinkTarget && item.mime !== 'inode/symlink') {
      const targetFileName = item.isDirectory
        ? item.symlinkTarget.split("/").pop() || ""
        : "";
      specialItems.push({
        label: t("symlink.go_to_target"),
        icon: "arrow_forward",
        action: () => {
          if (item.isDirectory) {
            handleSidebarNavigate(item.symlinkTarget!, targetFileName);
          } else {
            const parent = item.symlinkTarget!.substring(0, item.symlinkTarget!.lastIndexOf("/"));
            const targetFileName = item.symlinkTarget!.split("/").pop() || "";
            handleSidebarNavigate(parent || "/", targetFileName);
          }
          closeContextMenu();
        },
      });
    }
    if (item.isMountpoint && item.mountSource) {
      const isRealDevice = item.mountSource.startsWith("/dev/") &&
          !["devtmpfs", "tmpfs", "sysfs", "proc", "hugetlbfs", "mqueue", "selinuxfs", "debugfs", "fusectl", "securityfs", "pstore", "bpf", "cgroup2", "configfs"].includes(
            item.mountSource.split("/").pop() || ""
          );
      if (isRealDevice) {
        const targetFileName = item.mountSource.split("/").pop() || "";
        specialItems.push({
          label: t("mountpoint.go_to_source"),
          icon: "hard_drive",
          action: () => {
            const parent = item.mountSource!.substring(0, item.mountSource!.lastIndexOf("/"));
            handleSidebarNavigate(parent || "/", targetFileName);
            closeContextMenu();
          },
        });
      }
    }
    if (item.mime === 'inode/blockdevice' && item.isExternal) {
      const devPath = item.devicePath || item.path;
      if (item.isMountable) {
        if (item.mountedAt) {
          specialItems.push({
            label: t("device.unmount"),
            icon: "eject",
            action: () => {
              void handleDeviceUnmountWithNav(devPath);
              closeContextMenu();
            },
          });
        } else {
          specialItems.push({
            label: t("device.mount"),
            icon: "hard_drive",
            action: () => {
              handleDeviceMount(devPath);
              closeContextMenu();
            },
          });
        }
      }
      if (!item.parentDisk && !item.isMountable) {
        specialItems.push({
          label: t("device.eject"),
          icon: "power_settings_new",
          action: () => {
            handleDeviceEject(devPath);
            closeContextMenu();
          },
        });
      }
    }
    if (specialItems.length > 0) {
      items.push({ divider: true, label: "", action: () => {} }, ...specialItems);
    }

    items.push(
      { divider: true, label: "", action: () => {} },
      // 「打开方式」作用于文件类型的默认程序——目录无此语义（目录
      // 默认程序由系统集成「默认文件管理器」独立管理），仅文件显示
      ...(item.isDirectory
        ? []
        : [{
          label: t("context_menu.open_with"),
          icon: "apps",
          action: () => {
            setOpenWithFile(item);
            closeContextMenu();
          },
        }]),
      {
        label: t("context_menu.properties"),
        icon: "info",
        action: () => {
          if (opts?.onProperties) {
            opts.onProperties();
          } else if (selectedFiles.length > 1) {
            // 多选（含右键命中已选中项时的完整选中集）→ 团体属性；
            // 单选 → 单条目属性
            openPropertiesDialog(null, selectedFiles);
          } else {
            // 单条目属性：经 stat 补全（行内 IFile 的 mode/大小可能已过期，
            // 例如外部 chmod 后直接看属性）
            handlePropertiesFile(item);
          }
          closeContextMenu();
        },
      },
    );

    return items;
  };

  const menuItems: ContextMenuItem[] = (() => {
    const item = contextMenu?.item;
    if (item) {
      // 回收站内：仅提供还原 / 永久删除 / 属性
      if (currentPath === "trash://") {
        const trashSelected =
          contextMenu.selected.length > 0 ? contextMenu.selected : [item];
        return [
          {
            label: t("trash.restore"),
            icon: "restore_from_trash",
            action: () => {
              restoreTrashItems(trashSelected, refreshActiveTab, handleConflictDialog);
              closeContextMenu();
            },
          },
          {
            label: t("context_menu.delete_permanent"),
            icon: "delete_forever",
            action: () => {
              const names = trashSelected.map((f) => f.name);
              const paths = trashSelected.map((f) => f.path);
              void buildPermanentDeleteMessage(paths).then((message) =>
                confirm(t("context_menu.delete_permanent"), message).then((ok) => {
                  if (ok) removeTrashItems(names, refreshActiveTab);
                }),
              );
              closeContextMenu();
            },
          },
          { divider: true, label: "", action: () => {} },
          {
            label: t("context_menu.properties"),
            icon: "info",
            action: () => {
              openPropertiesDialog(item, null);
              closeContextMenu();
            },
          },
        ];
      }

      // 右键命中已选中文件时，批量操作作用于整个选中集；否则只作用于命中的文件
      return buildItemContextMenu(
        item,
        contextMenu.selected.length > 0 ? contextMenu.selected : [item],
      );
    }
    return (
      bgMenuItems ??
      [{ label: t("context_menu.paste"), icon: "content_paste", action: handlePaste }].filter(
        (menuItem) => {
          if (
            menuItem.label === t("context_menu.paste") &&
            (!clipboard || clipboard.files.length === 0)
          )
            return false;
          return true;
        },
      )
    );
  })();

  /**
   * 固定项右键菜单：第一组 = 文件区文件夹右键菜单原样复用
   * （去掉「固定到侧边栏」「解压到当前文件夹」「压缩」三项，
   * 分界线位置不变）；第二组 = 上移/下移/取消固定，两组间以
   * 分界线隔开。
   */
  const pinnedDirMenuItems: ContextMenuItem[] = pinnedDirMenu
    ? (() => {
      const { item } = pinnedDirMenu;
      const index = pinnedDirs.findIndex((p) => p.path === item.path);
      // 投影条目（对象投影 objects:// + 搜索 schema search:// /
      // objectsearch:// + 设置分类 settings://，review 18 定案）：目录菜单
      // 条目对虚拟路径无语义（删除/永久删除/压缩等会把虚拟 url 当真实
      // 路径打到后端）——手写「打开 + 重命名 + 取消固定」三项；搜索
      // schema 判定走通用谓词 isSearchSchemaPath（未来新增搜索 schema
      // 自动同款，见 searchSchema.ts 文件头）。重命名经 useRenameDialog
      // 第三参只改显示名不动 url。
      if (isObjectProjectionPath(item.path) || isSearchSchemaPath(item.path) || isSettingsPath(item.path)) {
        return [
          {
            label: t("context_menu.open"),
            icon: "open_in_new",
            action: () => {
              handleSidebarNavigate(item.path);
            },
          },
          {
            label: t("context_menu.rename"),
            icon: "edit",
            action: () => {
              setPinnedDirMenu(null);
              openRenameDialog({
                name: item.name,
                path: item.path,
                isDirectory: false,
                size: 0,
                mtime: new Date(),
                mime: null,
              });
            },
          },
          {
            label: t("sidebar.unpin"),
            icon: "push_pin",
            action: () => {
              unpinSidebarDir(item.path);
            },
          },
        ];
      }
      // 固定项只存 name/path/isDir：构造最小 IFile 供菜单复用
      // （菜单动作仅依赖路径/名称/目录标记，缺失字段走各自默认分支）
      const file: IFile = {
        name: item.name,
        path: item.path,
        isDirectory: true,
        size: 0,
        mtime: new Date(0),
        mime: "inode/directory",
      };
      const items = buildItemContextMenu(file, [file], {
        hidePinSidebar: true,
        hideExtract: true,
        hideCompress: true,
        onDeleted: handlePinnedDirDeleted,
      });
      items.push(
        { divider: true, label: "", action: () => {} },
        {
          label: t("sidebar.pin_move_up"),
          icon: "arrow_upward",
          action: () => {
            if (index > 0) reorderPinnedDir(index, index - 1);
          },
        },
        {
          label: t("sidebar.pin_move_down"),
          icon: "arrow_downward",
          action: () => {
            if (index >= 0 && index < pinnedDirs.length - 1) {
              reorderPinnedDir(index, index + 1);
            }
          },
        },
        {
          label: t("sidebar.unpin"),
          icon: "push_pin",
          action: () => {
            unpinSidebarDir(item.path);
          },
        },
      );
      return items;
    })()
    : [];

  /**
   * Places 条目右键菜单：
   * - 仪表盘 = 仅「打开」；
   * - 回收站 = 「打开 + 属性」（其余目录菜单条目对 trash:// 虚拟路径
   *   无语义——终端 spawn 失败/固定生成 trash:// 字面条目/压缩解压
   *   必然失败，故手写两项）；
   * - 其余位置（Home/Desktop/…）= 文件区文件夹菜单裁剪掉复制/剪切/
   *   删除/永久删除/重命名/解压/压缩（删除中段条目后连续 divider 折叠）。
   */
  const placeMenuItems: ContextMenuItem[] = placeMenu
    ? (() => {
      const { place } = placeMenu;
      if (place.path === "app://dashboard") {
        return [
          {
            label: t("context_menu.open"),
            icon: "open_in_new",
            action: () => {
              handleSidebarNavigate("app://dashboard");
            },
          },
        ];
      }
      // 设置 / 对象面板（v4.0.1000）：虚拟位置支持打开、新标签页、
      // 新窗口、固定到侧边栏/仪表盘与属性；终端条目对虚拟路径无语义，
      // 不提供
      if (place.path === "settings://" || place.path === "objects://") {
        const pinnedSide = pinnedDirs.some((p) => p.path === place.path);
        const pinnedDash = dashboardPinned.some((p) => p.path === place.path);
        return [
          {
            label: t("context_menu.open"),
            icon: "open_in_new",
            action: () => {
              handleSidebarNavigate(place.path);
            },
          },
          {
            label: t("context_menu.open_new_tab"),
            icon: "tab",
            action: () => {
              handleAddTab(place.path);
            },
          },
          {
            label: t("context_menu.open_new_window"),
            icon: "open_in_new",
            action: () => {
              void window.electron.newWindow(place.path);
            },
          },
          {
            label: pinnedSide
              ? t("context_menu.unpin_sidebar")
              : t("context_menu.pin_sidebar"),
            icon: "push_pin",
            action: () => {
              if (pinnedSide) {
                unpinSidebarDir(place.path);
              } else {
                pinSidebarDir(place.path, place.name, place.icon);
              }
            },
          },
          {
            label: pinnedDash
              ? t("context_menu.unpin")
              : t("context_menu.pin"),
            icon: "push_pin",
            action: () => {
              if (pinnedDash) {
                unpinDashboardItem(place.path);
              } else {
                pinDashboardItem(place.name, place.path, true, place.icon);
              }
            },
          },
          { divider: true, label: "", action: () => {} },
          {
            label: t("context_menu.properties"),
            icon: "info",
            action: () => {
              void openPlaceProperties(place);
            },
          },
        ];
      }
      if (place.path === "trash://") {
        return [
          {
            label: t("context_menu.open"),
            icon: "open_in_new",
            action: () => {
              handleSidebarNavigate("trash://");
            },
          },
          {
            label: t("context_menu.properties"),
            icon: "info",
            action: () => {
              void openPlaceProperties({
                name: t("trash.title"),
                path: "trash://",
              });
            },
          },
        ];
      }
      // 位置区只存 name/path/icon：构造最小 IFile 供菜单复用
      // （与固定项菜单同款——动作仅依赖路径/名称/目录标记）
      const file: IFile = {
        name: place.name,
        path: place.path,
        isDirectory: true,
        size: 0,
        mtime: new Date(0),
        mime: "inode/directory",
      };
      return collapseMenuDividers(
        buildItemContextMenu(file, [file], {
          hideCopy: true,
          hideCut: true,
          hideDelete: true,
          hideDeletePermanent: true,
          hideRename: true,
          hideExtract: true,
          hideCompress: true,
          onProperties: () => {
            void openPlaceProperties(place);
          },
        }),
      );
    })()
    : [];

  return (
    <SettingsContext.Provider
      value={{
        showDashboard,
        setShowDashboard,
        showHomeStorageUsage,
        setShowHomeStorageUsage,
        viewMode,
        setViewMode,
        iconSize,
        setIconSize,
        filledIcons,
        setFilledIcons,
        backButtons,
        setBackButtons,
        backHistoryLimit,
        setBackHistoryLimit,
        marqueeEnabled,
        setMarqueeEnabled,
        sortControlsAutoCollapse,
        setSortControlsAutoCollapse,
        previewCollapsed,
        setPreviewCollapsed,
        groupingEnabled,
        dragFileAction,
        setDragFileAction,
        prideAccent,
        setPrideAccent,
        showHiddenFiles,
        setShowHiddenFiles,
        newTabPath,
        setNewTabPath,
        filePreviewEnabled,
        setFilePreviewEnabled,
        calculateDirSize,
        setCalculateDirSize,
        themeConfig,
        setThemeConfig,
        darkMode,
        setDarkMode,
        titleBarMode,
        setTitleBarMode,
        showFullPathTitle,
        setShowFullPathTitle,
        detectedWm,
        uiScale,
        setUiScale,
        searchGroupByDir,
        setSearchGroupByDir,
        searchLimit,
        setSearchLimit,
        searchTimeout,
        setSearchTimeout,
        searchRecentCount,
        setSearchRecentCount,
        showObjects,
        setShowObjects,
        sparklineWindowSeconds,
        setSparklineWindowSeconds,
        alertTempC,
        setAlertTempC,
        alertDiskPct,
        setAlertDiskPct,
        isDefaultFileManager,
        fmBusy,
        setDefaultFm: () => void handleSetDefaultFm(),
        restoreDefaultFm: () => void handleRestoreDefaultFm(),
        integrationStatus,
        integrationBusy,
        installIntegration: () => void handleInstallIntegration(),
        uninstallIntegration: () => void handleUninstallIntegration(),
        backendConflicts,
        sessionBusBusy,
        restartSessionBus: () => void handleRestartSessionBus(),
        reinstallIntegration: () => void runReinstall(),
        reinstallBusy,
        launcherStatus,
        createEntry,
        removeEntry,
        showTerminalPlace,
        setShowTerminalPlace,
        sidebarWheelSensitivity,
        setSidebarWheelSensitivity,
        locale,
        setLocale: handleLocaleChange,
        restoreDefaults: handleRestoreDefaults,
        thumbCacheInfo,
        thumbCacheBusy,
        clearThumbCache: () => void handleClearThumbCache(),
      }}
    >
      <div className="app-root">
        {titleBarVisible && (
          <TitleBar
            title={windowTitle}
            marqueeEnabled={marqueeEnabled}
            hideMinimize={detectedWm?.kind === 'tiling'}
          />
        )}
        <div className="app-shell" onClick={closeContextMenu}>

          <Sidebar
            onNavigate={handleSidebarNavigate}
            currentPath={currentPath}
            onDeviceContextMenu={handleDeviceContextMenu}
            onDeviceMount={handleDeviceMount}
            onDeviceUnmount={handleDeviceUnmountWithNav}
            onDeviceEject={handleDeviceEject}
            onGvfsMount={handleGvfsMount}
            onGvfsUnmount={handleGvfsUnmountWithNav}
            onGvfsContextMenu={handleGvfsContextMenu}
            marqueeEnabled={marqueeEnabled}
            onDropFiles={handleSidebarDropFiles}
            pinnedDirs={pinnedDirs}
            onPinPath={pinSidebarDir}
            onUnpinPath={unpinSidebarDir}
            onReorderPin={reorderPinnedDir}
            onPinObject={(obj) => pinObjectProjection("sidebar", obj)}
            onMovePinAcross={movePinnedAcross}
            showPinBadges={showPinBadges}
            onPinnedContextMenu={handlePinnedDirContextMenu}
            onPlaceContextMenu={handlePlaceContextMenu}
            showDashboardPlace={showDashboard}
            showObjectsPlace={showObjects}
            showTerminalPlace={showTerminalPlace}
            terminalOpen={terminalOpen}
            onToggleTerminal={toggleTerminal}
            wheelSensitivity={sidebarWheelSensitivity}
            prideAccent={prideAccent}
          />

          <main className="main-content">
            <header className="tab-header-bar">
              <TabBar
                tabs={tabs}
                activeTabId={activeTabId}
                onTabClick={setActiveTabId}
                onTabClose={handleCloseTab}
                onNewTab={() => handleAddTab(newTabPath)}
                onDropFiles={handleDropOnTab}
                onDropObject={handleDropObjectOnTab}
              />
            </header>

            <div className="content-area">
              {tabs.map((tab) => (
                <div
                  key={tab.id}
                  style={{
                    display: tab.id === activeTabId ? "block" : "none",
                    height: "100%",
                  }}
                >
                  <ExplorerTab
                    tabId={tab.id}
                    isActive={tab.id === activeTabId}
                    initialPath={tab.path}
                    onPathChange={handleTabPathUpdate}
                    onContextMenu={handleContextMenu}
                    onBgMenuItems={handleBgMenuItems}
                    onOpenWithFile={handleOpenWithFile}
                    onPropertiesFile={handlePropertiesFile}
                    onOpenTerminalAt={openTerminalAt}
                    onRevealFile={(path, name) => {
                      const parent = path.substring(0, path.lastIndexOf("/")) || "/";
                      handleSidebarNavigate(parent, name);
                    }}
                    onCreateDialog={handleCreateDialog}
                    onConflictDialog={handleConflictDialog}
                    onConfirmDialog={confirm}
                    onDragAction={requestDragAction}
                    showHiddenFiles={showHiddenFiles}
                    dragFileAction={dragFileAction}
                    iconSize={iconSize}
                    viewMode={viewMode}
                    filledIcons={filledIcons}
                    backButtons={backButtons}
                    backHistoryLimit={backHistoryLimit}
                    sortBy={sortBy}
                    sortOrder={sortOrder}
                    groupingEnabled={groupingEnabled}
                    searchGroupByDir={searchGroupByDir}
                    searchLimit={searchLimit}
                    searchTimeout={searchTimeout}
                    onUnmountDevice={handleDeviceUnmountWithNav}
                    onEjectDevice={handleDeviceEject}
                    onTerminateProcess={confirmTerminate}
                    onNiceProcess={niceProcess}
                    onUnlockPrivileged={unlockPrivileged}
                    onPinObject={(host, obj) => pinObjectProjection(host, obj)}
                    onPinSettings={(host, payload) => pinSettingsItem(host, payload)}
                    onSearchContextMenu={handleSearchContextMenu}
                    onBatchTerminate={batchTerminate}
                    onBatchNice={batchNice}
                    objectClassOrder={objectClassOrder}
                    onObjectClassOrderChange={setObjectClassOrder}
                    objectSearchHistory={objectSearchHistory}
                    onObjectSearchRecord={recordObjectSearch}
                    onObjectSearchHistoryClear={clearObjectSearchHistory}
                    fileSearchHistory={fileSearchHistory}
                    onFileSearchRecord={recordFileSearch}
                    onFileSearchHistoryClear={clearFileSearchHistory}
                    settingsSearchHistory={settingsSearchHistory}
                    onSettingsSearchRecord={recordSettingsSearch}
                    onSettingsSearchHistoryClear={clearSettingsSearchHistory}
                    searchRecentCount={searchRecentCount}
                    onNetworkToggle={toggleNetwork}
                    onSortByChange={setSortBy}
                    onSortOrderChange={setSortOrder}
                    onGroupingToggle={() => setGroupingEnabled(!groupingEnabled)}
                    onViewModeChange={setViewMode}
                    sortControlsCollapsed={sortControlsCollapsed}
                    sortControlsAutoCollapse={sortControlsAutoCollapse}
                    onSortControlsCollapsedChange={setSortControlsCollapsed}
                    sparklineWindowSeconds={sparklineWindowSeconds}
                    alertTempC={alertTempC}
                    alertDiskPct={alertDiskPct}
                    refreshSignal={tab.version}
                    scrollToFileName={tab.pendingSelectFile}
                    onScrollToComplete={handleScrollToComplete}
                    pendingPropertiesPath={
                      startupPropertiesPath && tab.id === activeTabId
                        ? startupPropertiesPath
                        : undefined
                    }
                    onPropertiesComplete={() => setStartupPropertiesPath(null)}
                    onMountDevice={handleDeviceMount}
                    marqueeEnabled={marqueeEnabled}
                    pendingDrop={
                      pendingTabDrop?.tabId === tab.id
                        ? pendingTabDrop
                        : tab.id === activeTabId
                          ? pendingSidebarDrop
                          : null
                    }
                    onPendingDropHandled={() => {
                      setPendingTabDrop(null);
                      setPendingSidebarDrop(null);
                    }}
                    dashboardPinned={dashboardPinned}
                    onDashboardPinItem={pinDashboardItem}
                    onDashboardRemovePin={removeDashboardPinAt}
                    onDashboardReorderPin={reorderDashboardPin}
                    onDashboardPinObject={(obj) => pinObjectProjection("dashboard", obj)}
                    onMovePinAcross={movePinnedAcross}
                    showHomeStorageUsage={showHomeStorageUsage}
                    filePreviewEnabled={filePreviewEnabled}
                    previewWidth={previewWidth}
                    onPreviewWidthChange={setPreviewWidth}
                    terminalOpen={terminalOpen}
                  />
                </div>
              ))}
              {tabs.length === 0 && (
                <div className="empty-state">
                  <div className="empty-state-content">
                    <Icon name="tab" size={48} />
                    <p>{t("empty.no_tabs")}</p>
                    <Button onClick={() => handleAddTab(newTabPath)}>{t("empty.open_new_tab")}</Button>
                  </div>
                </div>
              )}
            </div>

            {terminalOpen && (
              <Suspense fallback={null}>
                <TerminalPanel
                  cwd={
                    terminalCwd ||
                (isVirtualTerminalDir
                  ? undefined
                  : tabs.find((t) => t.id === activeTabId)?.path) ||
                undefined
                  }
                  currentDir={tabs.find((t) => t.id === activeTabId)?.path || undefined}
                  cdRequest={terminalCdRequest}
                  focusRequest={terminalFocusRequest}
                  onFocusChange={setTerminalFocused}
                  onFocusEscape={escapeTerminalFocus}
                  height={terminalHeight}
                  onHeightChange={setTerminalHeight}
                  onResetHeight={() => setTerminalHeight(DEFAULT_TERMINAL_HEIGHT)}
                  onClose={() => {
                    setTerminalOpen(false);
                    // 卸载不派发 blur，焦点状态须显式复位
                    setTerminalFocused(false);
                    // 关闭时清空显式启动目录，下次呼出以当前标签页目录启动
                    setTerminalCwd(undefined);
                  }}
                />
              </Suspense>
            )}

            {contextMenu && (
              <ContextMenu
                x={contextMenu.x}
                y={contextMenu.y}
                items={menuItems}
                onClose={closeContextMenu}
              />
            )}

            {deviceContextMenu && (
              <ContextMenu
                x={deviceContextMenu.x}
                y={deviceContextMenu.y}
                items={(() => {
                  const d = deviceContextMenu.device;
                  const items: ContextMenuItem[] = [];
                  items.push({
                    label: t("device.go_to_source"),
                    icon: "hard_drive",
                    action: () => {
                      handleSidebarNavigate("/dev", d.name);
                      closeDeviceContextMenu();
                    },
                  });
                  if (d.mounted) {
                    items.push({
                      label: t("device.unmount"),
                      icon: "eject",
                      action: () => {
                        void handleDeviceUnmountWithNav(d.devicePath);
                        closeDeviceContextMenu();
                      },
                    });
                    if (d.type !== 'part' && (d.hotplug || d.rm || d.tran === 'usb')) {
                      items.push({
                        label: t("device.eject"),
                        icon: "power_settings_new",
                        action: () => {
                          handleDeviceEject(d.devicePath);
                          closeDeviceContextMenu();
                        },
                      });
                    }
                  } else {
                    items.push({
                      label: t("device.mount"),
                      icon: "hard_drive",
                      action: () => {
                        handleDeviceMount(d.devicePath);
                        closeDeviceContextMenu();
                      },
                    });
                  }
                  return items;
                })()}
                onClose={closeDeviceContextMenu}
              />
            )}

            {gvfsContextMenu && (
              <ContextMenu
                x={gvfsContextMenu.x}
                y={gvfsContextMenu.y}
                items={(() => {
                  const v = gvfsContextMenu.volume;
                  const items: ContextMenuItem[] = [];
                  if (v.mounted) {
                    items.push({
                      label: t("device.unmount"),
                      icon: "eject",
                      action: () => {
                        handleGvfsUnmountWithNav(v);
                        closeGvfsContextMenu();
                      },
                    });
                  } else if (v.deviceId) {
                    items.push({
                      label: t("device.mount"),
                      icon: "hard_drive",
                      action: () => {
                        void handleGvfsMount(v);
                        closeGvfsContextMenu();
                      },
                    });
                  }
                  return items;
                })()}
                onClose={closeGvfsContextMenu}
              />
            )}

            {pinnedDirMenu && (
              <ContextMenu
                x={pinnedDirMenu.x}
                y={pinnedDirMenu.y}
                items={pinnedDirMenuItems}
                onClose={() => setPinnedDirMenu(null)}
              />
            )}

            {searchCtxMenu && (
              <ContextMenu
                x={searchCtxMenu.x}
                y={searchCtxMenu.y}
                items={searchCtxMenuItems}
                onClose={() => setSearchCtxMenu(null)}
              />
            )}

            {placeMenu && (
              <ContextMenu
                x={placeMenu.x}
                y={placeMenu.y}
                items={placeMenuItems}
                onClose={() => setPlaceMenu(null)}
              />
            )}

            <Dialog
              title={t("dialog.rename.title")}
              open={renameDialogOpen}
              onClose={() => setRenameDialogOpen(false)}
              actions={
                <>
                  <Button variant="text" onClick={() => setRenameDialogOpen(false)}>
                    {t("dialog.rename.cancel")}
                  </Button>
                  <Button onClick={handleRename}>{t("dialog.rename.confirm")}</Button>
                </>
              }
            >
              <OutlinedTextField
                label={t("dialog.rename.title")}
                value={newName}
                onInput={(e) => setNewName((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if ((e as React.KeyboardEvent).key === "Enter") handleRename();
                }}
                style={{ width: "100%" }}
              />
            </Dialog>

            {createDialog && (
              <NameInputDialog
                title={createDialog.type === "folder" ? t("dialog.create.folder") : t("dialog.create.file")}
                defaultName={createDialog.defaultName}
                isDir={createDialog.type === "folder"}
                existingNames={createDialog.existingNames}
                onConfirm={(name) => {
                  const r = createDialog.resolve;
                  setCreateDialog(null);
                  r(name);
                }}
                onCancel={() => {
                  const r = createDialog.resolve;
                  setCreateDialog(null);
                  r(null);
                }}
              />
            )}

            {compressDialog && (
              <CompressDialog
                paths={compressDialog.paths}
                destDir={compressDialog.destDir}
                defaultBaseName={compressDialog.defaultBaseName}
                existingNames={compressDialog.existingNames}
                onConfirm={handleCompressConfirm}
                onCancel={() => setCompressDialog(null)}
              />
            )}

            {batchRenameFiles && (
              <BatchRenameDialog
                files={batchRenameFiles}
                marqueeEnabled={marqueeEnabled}
                onConfirm={handleBatchRenameConfirm}
                onCancel={() => setBatchRenameFiles(null)}
              />
            )}

            {singleConflict &&
          (() => {
            const c = singleConflict;
            const { base, ext } = splitNameExt(
              c.conflict.entry.name,
              c.conflict.isDir,
            );
            const existingSet = new Set(c.existingNames);
            const safeName = generateSafeName(
              base,
              ext,
              existingSet,
              c.conflict.isDir,
            );
            return (
              <NameInputDialog
                title={t("dialog.conflict.single_title")}
                defaultName={safeName}
                isDir={c.conflict.isDir}
                existingNames={c.existingNames}
                sourcePath={c.sourcePath}
                operation={c.operation}
                destDir={c.destDir}
                onConfirm={(name) => {
                  const renames = new Map<string, string>();
                  renames.set(c.conflict.entry.name, name);
                  const resolve = c.resolve;
                  setSingleConflict(null);
                  resolve({ action: "auto-rename", renames });
                }}
                onCancel={() => {
                  const resolve = c.resolve;
                  setSingleConflict(null);
                  resolve({ action: "cancel" });
                }}
              />
            );
          })()}

            {multiConflict && (
              <ConflictDialog
                conflicts={multiConflict.conflicts}
                destDir={multiConflict.destDir}
                existingNames={multiConflict.existingNames}
                sourcePath={multiConflict.sourcePath}
                operation={multiConflict.operation}
                onConfirm={(result) => {
                  const resolve = multiConflict.resolve;
                  setMultiConflict(null);
                  resolve(result);
                }}
                onCancel={() => {
                  const resolve = multiConflict.resolve;
                  setMultiConflict(null);
                  resolve({ action: "cancel" });
                }}
              />
            )}

            <PropertiesDialog
              open={propertiesDialogOpen}
              onClose={() => setPropertiesDialogOpen(false)}
              file={propertiesFile}
              group={propertiesGroup ?? undefined}
              minimal={propertiesMinimal}
              onPermissionsChanged={refreshActiveTab}
            />

            <ConfirmDialog
              open={!!confirmDialog}
              title={confirmDialog?.title ?? ""}
              message={confirmDialog?.message ?? ""}
              onConfirm={handleConfirm}
              onCancel={handleCancel}
            />

            {/* portal 后端冲突警告弹窗（带遮罩）：toast 替代——冲突属
              「portal 文件选择器被劫持」级故障，需用户明确知晓；
              每次会话只弹一次，详情常驻设置页 */}
            <AlertDialog
              open={!!conflictAlert}
              title={t("settings.backend_conflict_alert_title")}
              message={
                conflictAlert
                  ? conflictAlert.state === "outdated"
                    ? t("settings.backend_conflict_outdated", conflictAlert.remoteVersion ?? "")
                    : conflictAlert.state === "noVersion"
                      ? t("settings.backend_conflict_no_version")
                      : t("settings.backend_conflict_unresponsive")
                  : ""
              }
              onClose={() => setConflictAlert(null)}
            />

            {/* portal 版本不一致弹窗：打包版取消/一键重装（PgDn 切换开发
              详情）；开发版取消/重新安装 Portal + 运行时诊断详情 */}
            <PortalVersionDialog
              open={!!portalVersionDialog}
              mode={portalVersionDialog?.mode ?? "user"}
              info={portalRuntimeInfo}
              busy={reinstallBusy}
              onReinstall={() => void runReinstall(() => setPortalVersionDialog(null))}
              onClose={() => setPortalVersionDialog(null)}
            />

            {/* portal 相关操作结果弹窗（toast 替代：安装/卸载/重装/会话
              总线重启的结果，带遮罩强制用户知晓） */}
            <AlertDialog
              open={!!portalNotice}
              title={portalNotice?.title ?? ""}
              message={portalNotice?.message ?? ""}
              onClose={() => setPortalNotice(null)}
            />

            {/* 打开方式「还原默认打开方式」成功提示（带遮罩：标题「已还原」
              正文「已还原为默认打开方式」） */}
            <AlertDialog
              open={openRuleNotice}
              title={t("open_with.restored_title")}
              message={t("open_with.restored_notice")}
              onClose={() => setOpenRuleNotice(false)}
            />

            <DragActionDialog
              open={!!dragAction}
              title={dragAction?.title ?? ""}
              message={dragAction?.message ?? ""}
              onMove={handleDragMove}
              onCopy={handleDragCopy}
              onCancel={handleDragActionCancel}
            />
            {openWithFile && (
              <OpenWithDialog
                open={!!openWithFile}
                path={openWithFile.path}
                onClose={() => setOpenWithFile(null)}
                onRestored={() => setOpenRuleNotice(true)}
                onSelect={async (exec, desktopFile) => {
                  if (openWithFile) {
                    const result = await window.electron.openWith(
                      exec,
                      openWithFile.path,
                      desktopFile,
                    );
                    if (result !== true) {
                      showToast(t("toast.launch_failed", exec, result), "error");
                    }
                  }
                  setOpenWithFile(null);
                }}
              />
            )}

            <HoshinekoNyaDialog
              open={nyaDialogOpen}
              onClose={() => setNyaDialogOpen(false)}
            />
          </main>
        </div>
      </div>
    </SettingsContext.Provider>
  );
}

function App() {
  return (
    <>
      <ClipboardProvider>
        <DragProvider>
          <AppContent />
        </DragProvider>
      </ClipboardProvider>
      <ToastContainer
        position="bottom-right"
        autoClose={5000}
        hideProgressBar={false}
        newestOnTop={false}
        closeOnClick
        pauseOnHover
        theme="dark"
        limit={5}
        style={{ zIndex: 2000 }}
      />
    </>
  );
}

export default App;
