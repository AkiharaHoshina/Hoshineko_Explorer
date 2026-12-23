import { useState, useCallback, useRef, useEffect, useMemo, memo } from "react";
import type { MutableRefObject } from "react";
import type { IFile } from "../types/files";
import "./FileList.css";
import { AutoSizer } from "react-virtualized-auto-sizer";
import { List, useListRef, useListCallbackRef } from "react-window";
import { useDrag } from "../contexts/DragContext";
import {
  type ItemBox,
  type ListItem,
  DOUBLE_CLICK_THRESHOLD,
  flattenItems,
  findItemIndexOfPath,
  LIST_ROW_HEIGHT,
  GRID_ROW_HEIGHT,
  HEADER_HEIGHT,
  computeItemBoxes,
} from "./FileList/utils";
import { Row, type RowData } from "./FileList/Row";
import { useRubberBandSelection, isPointerOnScrollbar } from "../hooks/useRubberBandSelection";
import { useLocale } from "../i18n";
import { startNativeDragTracking, shouldSuppressDrop } from "../utils/nativeDragTracker";
import { isPinReorderDragActive } from "../utils/pinReorderDrag";

interface FileListProps {
  files: IFile[];
  selectedFiles: Set<string>;
  onSelect: (file: IFile, toggle: boolean, range: boolean) => void;
  onNavigate: (file: IFile) => void;
  onRename?: (file: IFile, newName: string) => void;
  onContextMenu?: (e: React.MouseEvent, file: IFile) => void;
  onBackgroundContextMenu?: (e: React.MouseEvent) => void;
  onDeselectAll?: () => void;
  onDropOnFolder?: (
    files: IFile[],
    targetPath: string,
    operation: "move" | "copy",
  ) => void;
  onSetSelected?: (
    paths: Set<string>,
    mode?: "replace" | "union" | "intersection" | "difference",
    corners?: { startPath: string | null; endPath: string | null },
  ) => void;
  onSelectionModeChange?: (
    mode: "replace" | "union" | "intersection" | "difference" | null,
  ) => void;
  onHoverFile?: (file: IFile | null) => void;
  viewMode: "grid" | "list";
  iconSize: number;
  filledIcons: boolean;
  groupingEnabled?: boolean;
  currentPath?: string;
  scrollToFileName?: string;
  onScrollToComplete?: () => void;
  marqueeEnabled: boolean;
  /**
   * 允许橡皮筋框选从条目上开始（默认 false：仅在空白处按下才开始框选）。
   * 选择器窗口铺满网格/列表时几乎没有空白起点，开启后从条目上按下
   * 也能框选（单击/双击语义不受影响——未移动时仍走普通点击）。
   */
  allowBoxFromItems?: boolean;
  /**
   * 禁用原生 OS 拖拽（默认 false）。选择器窗口不向外部拖出文件，
   * 开启后 dragstart 被拦截，条目上的按下+拖动交还给框选。
   */
  disableNativeDrag?: boolean;
  /**
   * 方向键导航滚动目标（ExplorerTab 在方向键选择后设置）：滚动到该
   * 路径所在行（align auto——最小滚动，已在视野内则不滚动）。
   */
  scrollToPath?: string | null;
  /**
   * 渲染布局回传 ref（方向键导航计算用）：FileList 渲染时写入
   * 与渲染完全同源的 columns/items（含分组头与网格行分组）。
   */
  layoutRef?: MutableRefObject<{ columns: number; items: ListItem[] } | null>;
  /**
   * 悬停标题显示完整路径（搜索结果跨目录展示，仅文件名无法定位
   * 来源目录；普通目录浏览保持文件名/符号链接等既有标题语义）。
   */
  showPathTitle?: boolean;
  /**
   * 按所在目录分组（搜索结果「搜索分类」设置）：组头显示完整父目录
   * 路径（长路径截断/跑马灯），组内文件与目录混合。开启时替代语义
   * 分组（groupingEnabled 不再生效）；依赖 files 已按
   * sortFilesByDir 聚簇排序（同目录条目相邻）。
   */
  groupByDir?: boolean;
}

// --- Main component ---

const FileListComponent: React.FC<FileListProps> = ({
  files,
  selectedFiles,
  onSelect,
  onNavigate,
  onRename,
  onContextMenu,
  onBackgroundContextMenu,
  onDeselectAll,
  onDropOnFolder,
  onSetSelected,
  onSelectionModeChange,
  onHoverFile,
  viewMode,
  iconSize,
  filledIcons,
  groupingEnabled = false,
  currentPath,
  scrollToFileName,
  onScrollToComplete,
  marqueeEnabled,
  allowBoxFromItems = false,
  disableNativeDrag = false,
  scrollToPath = null,
  layoutRef,
  showPathTitle = false,
  groupByDir = false,
}) => {
  const [failedImages, setFailedImages] = useState<Set<string>>(new Set());
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);

  /**
   * 缩略图世代：files 数组身份变化（目录切换/刷新/搜索/排序/分组——
   * 排序与分组在父组件产生新的 sortedFiles 数组）时 +1，随
   * `media://<path>?v=<世代>` 传给主进程缩略图队列——新世代的请求
   * 整体压过旧视口的陈旧排队任务（世代间优先级，世代内 FIFO 上→下），
   * 排序切换后从视觉第一个缩略图重新开始加载。缓存 key 不含世代，
   * 同一路径的并发请求仍共享同一生成任务（去重时提升优先级）。
   */
  const [thumbEpoch, setThumbEpoch] = useState(1);
  const lastFilesRef = useRef<IFile[] | null>(null);
  /** 是否已渲染过非空列表（首个非空列表不 bump——其请求本身就是最新视口） */
  const hasRenderedFilesRef = useRef(false);
  useEffect(() => {
    if (lastFilesRef.current === files) return;
    lastFilesRef.current = files;
    if (!hasRenderedFilesRef.current) {
      if (files.length === 0) return; // 首次挂载空列表：无行可渲染，不 bump
      hasRenderedFilesRef.current = true;
      return; // 首个非空列表：当前视口请求即最新世代，跳过无意义 bump
    }
    setThumbEpoch((e) => e + 1);
  }, [files]);

  /** 分组配置（渲染/滚动定位/布局快照三处同源）：
   *  groupByDir 时按父目录分组（组头 = 完整目录路径），否则语义分组 */
  const effectiveGrouping = groupByDir || groupingEnabled;
  const groupInfo = useMemo(
    () =>
      groupByDir
        ? (file: IFile) => {
          const parent = file.path.substring(0, file.path.lastIndexOf('/')) || '/';
          return { key: parent, label: parent };
        }
        : undefined,
    [groupByDir],
  );

  // 订阅语言变更：FileList 被 memo 包裹，语言切换后需要主动重渲染，
  // 分组标题等 t() 惰性求值的文本才能更新
  useLocale();

  const lastClickRef = useRef<{ path: string; time: number } | null>(null);
  const lastDragRef = useRef<{ path: string; time: number } | null>(null);
  const renameTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const listImperativeRef = useListRef(null);
  /** 列表实例（state 持有）：挂载就绪信号 + 滚动定位效果的重试依赖。
   *  setListEl 是稳定 setState，直接作 listRef——稳定身份避免 React
   *  每次渲染卸载/重挂 ref 回调（内联回调会触发无限循环 React #185）。 */
  const [listEl, setListEl] = useListCallbackRef();
  // eslint-disable-next-line react-hooks/refs -- 渲染期间同步命令式 ref（rubber-band 边界滚动经 .current 使用）
  listImperativeRef.current = listEl ?? null;
  const lastDragOverFolderRef = useRef<IFile | null>(null);
  const itemBoxesRef = useRef<ItemBox[]>([]);
  /** 渲染期布局快照（columns/items 与渲染同源）：方向键导航滚动效果用，
   *  避免效果内重算 columns 与渲染出现偏差 */
  const renderLayoutRef = useRef<{ columns: number; items: ListItem[] } | null>(null);
  /**
   * 「揭示并选中」的目标路径（启动定位 ShowItems / 定位到所在文件夹）。
   *
   * 揭示的滚动发生在选中**之前**的布局上：选中条目会让预览面板出现，
   * 文件区宽度当场变窄 → 网格列数变化 → 目标被挪到另一行，视图停在
   * 旧位置（issue #31 第 2 条）。这里记住目标，容器尺寸变化（ResizeObserver）
   * 后按最新布局再滚一次。
   *
   * `align: 'smart'` 的语义（react-window v2）：目标行完全可见时等价
   * `auto`（不滚动），否则居中——即**保证目标完整进视口**，不存在
   * 「部分可见就跳过」的情况。
   *
   * 清除时机：换目录、或用户自己操作（指针/滚轮/按键——此后不再跟随）。
   * 目标暂未出现在布局里（还没渲染到/被筛掉）不清除：后者无害（重试时
   * 找不到就跳过），前者正是需要后续帧继续纠正的情形。
   */
  const revealTargetRef = useRef<string | null>(null);

  const {
    isSelectingRef,
    didSelectRef,
    selectionBox,
    handleBackgroundMouseDown,
  } = useRubberBandSelection(
    containerRef,
    listImperativeRef,
    itemBoxesRef,
    selectedFiles,
    onSetSelected,
    onSelectionModeChange,
  );

  const {
    startDrag,
    endDrag,
    getDragState,
    getDraggedPaths,
  } = useDrag();

  useEffect(() => {
    return () => {
      if (renameTimeoutRef.current !== null) {
        clearTimeout(renameTimeoutRef.current);
      }
    };
  }, []);

  // Reset failed images when directory changes
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clearing stale failed images on dir change
    setFailedImages(new Set());
  }, [currentPath]);

  // 目录切换时回到顶部：react-window 复用滚动容器，条目数变化不会自动
  // 复位——不处理则进入新目录停留在旧目录的滚动位置（主窗口与选择器/
  // 保存器同源修复）。同一路径的刷新（fs 事件/重命名/粘贴等）不触发，
  // 保持当前滚动位置不跳动；首帧 List 未挂载时跳过（容器初始即在顶部）。
  // 必须声明在 scrollToFileName 效果之前：定位/揭示流程（路径变化 +
  // 滚动目标同一次提交）先回到顶部再滚到目标，最终位置才是目标行。
  const prevCurrentPathRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (prevCurrentPathRef.current === currentPath) return;
    prevCurrentPathRef.current = currentPath;
    // 换目录即放弃上一目录的揭示目标：否则之后容器尺寸变化（缩放窗口）
    // 可能把同名条目当成旧目标去滚动
    revealTargetRef.current = null;
    const listElNow = listImperativeRef.current;
    // 空目录无行可滚（scrollToRow 对 rowCount=0 抛 RangeError）
    if (!listElNow || files.length === 0) return;
    listElNow.scrollToRow({ index: 0, align: "start" });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- listImperativeRef 为稳定 ref 对象
  }, [currentPath, listEl, files]);

  // Scroll to file when scrollToFileName changes and files are loaded
  const prevScrollTargetRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!scrollToFileName) {
      prevScrollTargetRef.current = undefined;
      return;
    }

    // 目标条目尚未出现在当前目录列表中时不标记已处理——等 files
    // 更新后重试；找到后再用 scrollKey 防重复滚动/选中。
    // 必须校验条目是 currentPath 的直接子项：搜索结果列表（currentPath
    // 仍是搜索根目录）里可能出现同名条目，若此时就消费掉滚动目标，
    // 「定位到所在文件夹」导航完成后不会再次滚动/选中。
    const idx = files.findIndex((f) => {
      if (f.name !== scrollToFileName) return false;
      const parent = f.path.substring(0, f.path.lastIndexOf('/'));
      return (parent || '/') === (currentPath || '');
    });
    if (idx === -1) return;

    const scrollKey = scrollToFileName + "|" + (currentPath || "");
    if (scrollKey === prevScrollTargetRef.current) return;

    // 列表尚未挂载（首次渲染的后续提交才挂 List）：不消费目标，
    // 等 listEl 就绪（state 变化触发效果重试）后再滚动/选中。
    // 换视图（objects:// → 文件视图）重挂 List 时，首帧 imperative
    // handle 的 element getter 仍是 null（容器 DOM 在下一提交才挂上，
    // h 状态更新后 handle 重建、listEl 再次变化触发重试）——若此时
    // 消费目标，scrollToRow 对 null 容器静默 no-op，选中又立即
    // onScrollToComplete 清掉目标，定位永远停在半途（实测坑）。
    const listElNow = listImperativeRef.current;
    if (!listElNow || !listElNow.element) return; // 列表未挂载/容器未就绪：不消费目标，等挂载后重试

    const targetFile = files[idx];

    prevScrollTargetRef.current = scrollKey;

    /**
     * 目标行号（扁平条目的行索引）。
     *
     * **必须与渲染同源**：用渲染期布局快照换算，而不是按 DOM 宽度重算
     * 列数——`scrollToRow` 的行号是与 `rowCount`（= 渲染时的 items 长度）
     * 绑定的。揭示流程里选中条目会让预览面板出现，容器宽度当场变窄，
     * 但 AutoSizer 的测量经 ResizeObserver 晚一帧才生效：此刻 DOM 已经是
     * 窄宽度（重算列数变少 → 行数变多 → 行号更大），List 却还是宽宽度
     * 渲染的行数——行号越界，react-window 直接抛
     * `RangeError: Invalid index specified: N`，整个窗口被错误边界接管
     * （issue #31「在文件管理器中显示」偶发报错）。快照法保证行号一定
     * 落在当前 List 的 rowCount 内。
     */
    const layout = renderLayoutRef.current;
    let flattenedIdx = layout ? findItemIndexOfPath(layout.items, targetFile.path) : -1;
    if (flattenedIdx === -1 && layout) {
      // 快照在、但还没含目标（渲染与 files 提交的间隙）：只做**有界**兜底。
      // 兜底按快照长度钳制——绝不给 List 一个超出它 rowCount 的行号
      // （issue #31 的崩溃正是越界行号）。
      const items = flattenItems(
        files,
        effectiveGrouping,
        viewMode,
        layout.columns,
        groupInfo,
      );
      const i = findItemIndexOfPath(items, targetFile.path);
      if (i >= 0) flattenedIdx = Math.min(i, layout.items.length - 1);
    }
    // 快照缺失（List 未渲染，此时也拿不到 rowCount）不猜行号：跳过滚动，
    // 交给下面的帧内重试——List 一挂载布局快照就有了。

    // 迟到布局（预览面板/分隔条改变列数）会把目标挪到另一行：先记下目标，
    // 由下方 ResizeObserver 效果在容器尺寸变化后按最新布局快照补滚。
    revealTargetRef.current = targetFile.path;

    if (flattenedIdx >= 0) {
      listElNow.scrollToRow({ index: flattenedIdx, align: "smart" });
    }

    // 帧内重试（**有界**，最多 4 帧，不是盲等）：
    // 1. 冷缓存竞态（react-window v2 边界缓存 + 挂载期测量）——列表刚挂载
    //    时边界缓存只有已渲染行，scrollToRow 按「最后已测量行」外推总高度，
    //    spacer 与落点都严重偏小（48px 头 × 301 行 ≈ 只有真实总高的 60%），
    //    且滚到错误位置的 scrollTop 会被过矮的 spacer 钳制。第一次调用把
    //    边界缓存扩展到目标行，下一次渲染按新缓存重建 spacer 高度，再滚
    //    一次才落位（两次同步调用无效，必须隔一次渲染）。
    // 2. 布局快照可能还没含目标 / 还是旧列数：每帧重新从**最新快照**换算
    //    行号，越界一律不滚（不抛错），命中就再滚一次（`align: 'smart'`
    //    在目标已完整可见时是 no-op，多滚几帧没有副作用）。
    let frames = 0;
    const tick = () => {
      frames += 1;
      const el = listImperativeRef.current;
      const cur = renderLayoutRef.current;
      // 用户接管后 clearTarget 已把 ref 置空：立即停止剩余帧的重试，
      // 不再用闭包里的旧目标把视图拉回去。
      const targetPath = revealTargetRef.current;
      if (el && el.element?.isConnected && cur && targetPath) {
        const i = findItemIndexOfPath(cur.items, targetPath);
        if (i >= 0 && i < cur.items.length) {
          el.scrollToRow({ index: i, align: "smart" });
        }
      }
      if (frames < 4) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    if (targetFile && onSelect) {
      onSelect(targetFile, false, false);
      onScrollToComplete?.();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    scrollToFileName,
    files,
    viewMode,
    iconSize,
    groupingEnabled,
    effectiveGrouping,
    groupInfo,
    onSelect,
    currentPath,
    onScrollToComplete,
    listEl,
  ]);  

  // 揭示目标的迟到重滚：容器尺寸变化（预览面板出现/分隔条拖动/窗口缩放）
  // 会改变网格列数 → 目标行变化、旧滚动位置失效。等 AutoSizer 用新尺寸
  // 重渲染后按最新布局快照再滚一次；`align: 'smart'` 在目标已完整可见时
  // 是 no-op，不会在用户只是缩放窗口时把视图拽走。
  // 目标只在**换目录**或**用户自己操作**（指针/滚轮/按键，捕获阶段）时清除；
  // 布局里暂时找不到目标不算「没有目标」，留给后续帧/下次尺寸变化重试。
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastW = el.clientWidth;
    let lastH = el.clientHeight;
    let raf = 0;
    const clearTarget = () => {
      revealTargetRef.current = null;
    };
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w === lastW && h === lastH) return;
      lastW = w;
      lastH = h;
      if (!revealTargetRef.current) return;
      cancelAnimationFrame(raf);
      // AutoSizer 的 ResizeObserver 与本观察器在同一轮投递，重渲染在回调
      // 之后提交——从下一帧开始逐帧重试（最多 4 帧），命中新布局就滚。
      // 不用固定「隔两帧」：投递/提交顺序不保证，宁可多试几帧；`smart`
      // 对已完整可见的目标是 no-op，多滚没有副作用。快照尚未含目标时
      // **不清除**目标（那只是「还没轮到」，不是「目标没了」），留待后续
      // 尺寸变化或下一帧继续。
      let frames = 0;
      const tick = () => {
        frames += 1;
        const target = revealTargetRef.current;
        const el = listImperativeRef.current;
        const cur = renderLayoutRef.current;
        if (target && el && cur) {
          const i = findItemIndexOfPath(cur.items, target);
          if (i >= 0 && i < cur.items.length) {
            el.scrollToRow({ index: i, align: "smart" });
          }
        }
        if (frames < 4) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    });
    ro.observe(el);
    // 用户接管：任何主动操作后不再自动跟随。
    // 必须挂 window 捕获：键盘焦点在父级 [data-kb-zone="files"]、方向键/Home
    // 由 ExplorerTab 在 window 上处理，keydown 不会向下冒泡进列表容器；
    // 预览分隔条也在容器外，拖拽时不会触发列表的 pointerdown。
    window.addEventListener("pointerdown", clearTarget, true);
    window.addEventListener("wheel", clearTarget, { capture: true, passive: true });
    window.addEventListener("keydown", clearTarget, true);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("pointerdown", clearTarget, true);
      window.removeEventListener("wheel", clearTarget, true);
      window.removeEventListener("keydown", clearTarget, true);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- listImperativeRef 为稳定 ref 对象
  }, []);

  // 方向键导航滚动：scrollToPath 变化时滚动到该条目所在行。
  // 列表未挂载时不消费目标（等 listEl 就绪后效果重试再滚）。
  // align "auto"：最小滚动——目标行完整可见时不滚，否则只滚动到恰好
  // 完整显示（react-window v2 的 "smart" 在行不可见时退化为居中，
  // 一次方向键会跳半屏，视觉上误导）。
  const prevKeyboardScrollPathRef = useRef<string | null>(null);
  useEffect(() => {
    if (!scrollToPath || scrollToPath === prevKeyboardScrollPathRef.current) return;
    const listElNow = listImperativeRef.current;
    const layout = renderLayoutRef.current;
    if (!listElNow || !layout) return;
    prevKeyboardScrollPathRef.current = scrollToPath;
    const idx = findItemIndexOfPath(layout.items, scrollToPath);
    if (idx !== -1) {
      listElNow.scrollToRow({ index: idx, align: "auto" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- listImperativeRef 为稳定 ref 对象
  }, [scrollToPath, listEl]);

  const handleImageError = useCallback((path: string) => {
    setFailedImages((prev) => {
      if (prev.has(path)) return prev;
      const next = new Set(prev);
      next.add(path);
      return next;
    });
  }, []);

  // --- Item click ---
  const handleItemClick = useCallback(
    (e: React.MouseEvent, file: IFile) => {
      if (document.activeElement) (document.activeElement as HTMLElement).blur();
      if (renamingPath) return;
      if (isSelectingRef.current) return;
      if (didSelectRef.current) {
        didSelectRef.current = false;
        return;
      }

      const isModifier = e.ctrlKey || e.metaKey;
      const isRange = e.shiftKey;
      if (isModifier || isRange) {
        // 修饰键点击不参与双击检测：记录 lastClickRef 会让
        // 「Shift/Ctrl 点击后快速再点同项」被误判为双击（触发
        // 打开/导航而非单选）——清空并重建配对仅由普通点击负责
        lastClickRef.current = null;
        onSelect(file, isModifier, isRange);
        return;
      }

      const now = Date.now();

      if (
        lastDragRef.current?.path === file.path &&
        now - lastDragRef.current.time < 100
      ) {
        lastDragRef.current = null;
        return;
      }
      lastDragRef.current = null;
      const last = lastClickRef.current;

      if (last?.path === file.path) {
        if (now - last.time < DOUBLE_CLICK_THRESHOLD) {
          lastClickRef.current = null;
          onNavigate(file);
          return;
        }
        lastClickRef.current = null;
        renameTimeoutRef.current = setTimeout(() => {
          renameTimeoutRef.current = null;
          setRenamingPath(file.path);
          setRenameValue(file.name);
        }, 0);
        return;
      }

      onSelect(file, false, false);
      lastClickRef.current = { path: file.path, time: now };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onSelect, onNavigate, renamingPath],
  );

  // --- Drag start（同步原生 OS 拖拽：外部程序才能收到真实文件）---
  const handleFileDragStart = useCallback(
    (e: React.DragEvent, file: IFile) => {
      // 选择器窗口禁用拖出文件：拦截 dragstart，让按下+拖动交还给框选
      if (disableNativeDrag) {
        e.preventDefault();
        return;
      }
      lastDragRef.current = { path: file.path, time: Date.now() };
      lastClickRef.current = null;

      const filesToDrag = selectedFiles.has(file.path)
        ? files.filter((f) => selectedFiles.has(f.path))
        : [file];

      startDrag(filesToDrag, currentPath || "");
      lastDragOverFolderRef.current = null;

      // 原生拖拽：必须在 dragstart 内同步调用 webContents.startDrag
      //（Electron 官方模式），LocalSend / 其他文件管理器 / 另一个实例
      // 才能收到真实文件。HTML5 拖拽立即被系统拖拽替换。
      // 同窗口落回在 Wayland 上不派发 drop，由 nativeDragTracker 兜底。
      if (window.electron) {
        e.preventDefault();
        // 声明 copy+move 两种动作：部分文件管理器只接受 copy 动作的拖放
        e.dataTransfer.effectAllowed = 'copyMove';
        startNativeDragTracking();
        window.electron.startDrag(
          filesToDrag.map((f) => f.path),
          filesToDrag.map((f) => ({
            path: f.path,
            name: f.name,
            isDirectory: f.isDirectory,
            trashOriginalPath: f.trashOriginalPath,
          })),
        );
      }
    },
    [selectedFiles, files, currentPath, startDrag, disableNativeDrag],
  );

  // Cleanup drag state on dragend.
  useEffect(() => {
    const onDragEnd = () => {
      setDragOverPath(null);
      lastDragOverFolderRef.current = null;
      endDrag();
    };
    document.addEventListener("dragend", onDragEnd, true);
    return () => document.removeEventListener("dragend", onDragEnd, true);
  }, [endDrag]);

  const handleRenameInputChange = useCallback((value: string) => {
    setRenameValue(value);
  }, []);

  const handleRenameSubmit = useCallback(() => {
    if (!renamingPath) return;
    const file = files.find((f) => f.path === renamingPath);
    if (file && renameValue && renameValue !== file.name) {
      onRename?.(file, renameValue);
    }
    setRenamingPath(null);
    setRenameValue("");
  }, [renamingPath, renameValue, files, onRename]);

  const handleRenameCancel = useCallback(() => {
    setRenamingPath(null);
    setRenameValue("");
  }, []);

  // --- Folder drop handlers ---

  const handleFolderDragOver = useCallback(
    (e: React.DragEvent, file: IFile) => {
      // 侧边栏固定区排序拖拽：非文件拖放，不接收也不高亮
      if (isPinReorderDragActive()) return;
      // 对象投影拖拽（DragContext files 恒空 + object 载荷）：文件夹行
      // 无对象落点语义——不高亮、不给可放置光标
      if (getDragState()?.object) return;
      // 未提供文件夹落点回调（选择器/保存器）：不接收任何拖放也不高亮
      if (!onDropOnFolder) return;
      if (getDraggedPaths().has(file.path)) {
        e.dataTransfer.dropEffect = "none";
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = e.shiftKey ? "copy" : "move";
      setDragOverPath(file.path);
      // Track for internal drop (native drag kills HTML5 drop events)
      lastDragOverFolderRef.current = file;
    },
    [getDraggedPaths, getDragState, onDropOnFolder],
  );

  const handleFolderDragLeave = useCallback(() => {
    setDragOverPath(null);
  }, []);

  const handleFolderDrop = useCallback(
    (e: React.DragEvent, targetFile: IFile) => {
      // 侧边栏固定区排序拖拽：非文件拖放，不消费（兜底——dragover
      // 守卫下本不会派发到此处）
      if (isPinReorderDragActive()) return;
      // 未提供文件夹落点回调（选择器/保存器）：不消费任何拖放
      if (!onDropOnFolder) return;
      // 幻影 drop-back：本窗口刚发起过拖拽，真实 drop 落在其他窗口
      if (shouldSuppressDrop()) {
        return;
      }
      const dragState = getDragState();
      // 对象投影拖拽（files 恒空 + object 载荷）：文件夹行无对象落点
      // 语义——绝不把对象路径当文件移动/复制（X11 真实 drop 的
      // dataTransfer 还带 OS 文件数据），只做登记清理
      if (dragState?.object) {
        setDragOverPath(null);
        endDrag();
        return;
      }
      if (!dragState) {
        // 原生拖拽回落：内部 HTML5 拖拽已被系统拖拽替换，dragState 为空。
        // 不消费此事件，让其冒泡到上层容器的 onDrop 用 elementFromPoint 路由。
        setDragOverPath(null);
        return;
      }
      if (dragState.files.length === 0) {
        // 内部拖拽但无文件（理论不可达——对象拖拽已在上方守卫）：防御性早退
        setDragOverPath(null);
        endDrag();
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      setDragOverPath(null);

      if (!onDropOnFolder) {
        endDrag();
        return;
      }

      if (getDraggedPaths().has(targetFile.path)) {
        endDrag();
        return;
      }

      const operation: "move" | "copy" = e.shiftKey ? "copy" : "move";
      onDropOnFolder(dragState.files, targetFile.path, operation);
      endDrag();
    },
    [getDragState, getDraggedPaths, onDropOnFolder, endDrag],
  );

  // --- Rubber-band selection ---

  const rowHeight = useCallback((_index: number, rowProps: RowData) => {
    const item = rowProps.items[_index];
    if (!item) return 0;
    if (item.kind === "header") return HEADER_HEIGHT;
    if (item.kind === "file") return LIST_ROW_HEIGHT(rowProps.iconSize);
    return GRID_ROW_HEIGHT(rowProps.iconSize);
  }, []);

  return (
    <div
      ref={containerRef}
      className="file-list-container"
      style={{ width: "100%", height: "100%", position: "relative" }}
      onMouseDown={(e) => {
        // 选择器窗口允许从条目上开始框选；默认仍需空白处或分组标题上按下
        // （条目上按下保留给单击/拖拽；标题不是可选条目，允许从标题发起框选）
        if (
          allowBoxFromItems ||
          !(e.target as HTMLElement).closest?.(".file-list-item")
        ) {
          handleBackgroundMouseDown(e);
        }
      }}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest?.(".file-rename-input")) return;
        e.preventDefault();
        // 条目外（空白处与分组头）右键 = 背景菜单：分组头是「分类显示
        // 区域」，无独立条目语义，归入背景菜单（新建/粘贴/刷新等）
        if (
          !(e.target as HTMLElement).closest?.(".file-list-item")
        ) {
          onBackgroundContextMenu?.(e);
        }
      }}
      onClick={(e) => {
        const clickTarget = e.target as HTMLElement;
        // 条目外（空白处与分组头）点击 = 清空选中：分组头是分类显示
        // 区域、无独立条目语义；右键菜单语义见 onContextMenu
        if (!clickTarget.closest(".file-list-item")) {
          // 滚动条上的点击（含拖动滚动条后 mouseup 合成的 click）
          // 不视为空白处点击——滚动不应取消选中（与框选守卫同源：
          // 见 useRubberBandSelection.isPointerOnScrollbar）
          const scrollElForClick = listImperativeRef.current?.element;
          if (
            scrollElForClick &&
            e.target === scrollElForClick &&
            isPointerOnScrollbar(e, scrollElForClick)
          ) {
            return;
          }
          if (didSelectRef.current) {
            didSelectRef.current = false;
            return;
          }
          lastClickRef.current = null;
          lastDragRef.current = null;
          if (renameTimeoutRef.current !== null) {
            clearTimeout(renameTimeoutRef.current);
            renameTimeoutRef.current = null;
          }
          if (renamingPath) setRenamingPath(null);
          onDeselectAll?.();
          if (document.activeElement) (document.activeElement as HTMLElement).blur();
        }
      }}
    >
      <AutoSizer
        renderProp={({ height, width }) => {
          if (height == null || width == null) return null;
          const columns =
            viewMode === "grid"
              ? Math.max(1, Math.floor((width + 8) / (iconSize + 40)))
              : 0;

          const items = flattenItems(files, effectiveGrouping, viewMode, columns, groupInfo);

          // 渲染期布局快照：供方向键导航滚动与父组件导航计算（与渲染同源）
          renderLayoutRef.current = { columns, items };
          if (layoutRef) layoutRef.current = { columns, items };

          itemBoxesRef.current = computeItemBoxes(
            items,
            columns,
            width,
            iconSize,
          );

          const rowPropsData: RowData = {
            items,
            selectedFiles,
            failedImages,
            renamingPath,
            renameValue,
            onSelect,
            onNavigate,
            onRename,
            onContextMenu,
            onImageError: handleImageError,
            onItemClick: handleItemClick,
            onFileDragStart: handleFileDragStart,
            onRenameInputChange: handleRenameInputChange,
            onRenameSubmit: handleRenameSubmit,
            onRenameCancel: handleRenameCancel,
            onFolderDragOver: handleFolderDragOver,
            onFolderDragLeave: handleFolderDragLeave,
            onFolderDrop: handleFolderDrop,
            onHoverFile,
            dragOverPath,
            iconSize,
            filledIcons,
            viewMode,
            columns,
            marqueeEnabled,
            thumbEpoch,
            showPathTitle,
          };

          return (
            <List
              listRef={setListEl}
              style={{ height, width, maxHeight: height }}
              rowComponent={Row}
              rowProps={rowPropsData}
              rowCount={items.length}
              rowHeight={rowHeight}
              overscanCount={5}
            />
          );
        }}
      />
      {selectionBox && (selectionBox.w > 0 || selectionBox.h > 0) && (
        <div
          className="selection-box"
          style={{
            position: "absolute",
            left: selectionBox.x,
            top: selectionBox.y,
            // 纯垂直/水平拖动时对应跨度可能为 0（列表模式垂直框选很常见），
            // 给一个最小可见宽度/高度，框选反馈才不会消失
            width: Math.max(selectionBox.w, 4),
            height: Math.max(selectionBox.h, 4),
            pointerEvents: "none",
            zIndex: 9999,
          }}
        />
      )}
    </div>
  );
};

export const FileList = memo(FileListComponent);
