import { useEffect, useRef, useState, useCallback } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { t } from '../i18n';
import { showToast } from '../utils/toast';
import { ContextMenu } from '@akiharahoshina/hoshineko-explorer-ui/context-menu';
import type { ContextMenuItem } from '@akiharahoshina/hoshineko-explorer-ui/context-menu';
import { useDrag } from '../contexts/DragContext';
import { extractDropPaths } from '../utils/dragDrop';
import { shouldSuppressDrop } from '../utils/nativeDragTracker';
import { isPinReorderDragActive } from '../utils/pinReorderDrag';
import { readObjectDrag, type ObjectDragPayload } from '../utils/objectDrag';
import { parseObjectsPath } from '../utils/objectsPath';
import './TerminalPane.css';

/** 右键菜单位置（null 表示关闭） */
interface TerminalMenuPos {
    x: number;
    y: number;
}

interface TerminalPaneProps {
    /** 终端初始工作目录（仅挂载时用于 ptySpawn，此后不再跟随变化） */
    cwd?: string;
    /** 图形界面当前浏览的目录：右键菜单「切换到图形界面目录」的目标 */
    currentDir?: string;
    /** 显式 cd 请求（含递增 nonce）：「在此打开终端」等显式动作触发 */
    cdRequest?: { path: string; nonce: number } | null;
    /**
     * 显式聚焦请求（含递增 nonce）： Shift+Tab / Ctrl+` 从图形界面侧
     * 切回终端时由 App 递增，本组件收到变化后聚焦 xterm 输入域。
     */
    focusRequest?: { nonce: number } | null;
    /**
     * 焦点状态上报：xterm 输入域聚焦/失焦时通知 App（App 据此维护
     * terminalFocused，供 Ctrl+` 的「已聚焦则切回图形界面」判定）。
     */
    onFocusChange?: (focused: boolean) => void;
    /**
     * 焦点逃逸请求：终端内按 Shift+Tab / Ctrl+` 时上报 App，
     * 由 App 把焦点移回图形界面（键盘分区框架）。
     */
    onFocusEscape?: () => void;
    onClose?: () => void;
}

/**
 * 去除终端输出中的 ANSI 转义序列（颜色 / 光标 / OSC 等），
 * 让导出的 txt 日志可读。依次处理：
 * - OSC 序列（ESC ] … BEL 或 ST）
 * - CSI 序列（ESC [ 参数 终字节）
 * - 字符集指定（ESC ( / ESC ) 单字节）
 * 最后兜底删除所有残留裸 ESC。
 */
/* eslint-disable no-control-regex -- 剥离 ANSI 转义必须匹配 ESC/BEL 控制字符 */
function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;:?]*[a-zA-Z]/g, '')
    .replace(/\x1b[()][0-9A-Za-z]/g, '')
    .replace(/\x1b/g, '');
}
/* eslint-enable no-control-regex */

/**
 * 路径含空白字符或单引号时用单引号包裹并转义内部单引号（shell 安全），
 * 供文件区域拖放到终端时在光标位置粘贴完整路径使用。
 * 无特殊字符的路径原样返回，保持粘贴内容简洁。
 *
 * @param path - 要粘贴的绝对路径
 */
function shellQuotePath(path: string): string {
  if (!/[\s']/.test(path)) return path;
  return `'${path.replace(/'/g, "'\\''")}'`;
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({ cwd, currentDir, cdRequest, focusRequest, onFocusChange, onFocusEscape }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const pidRef = useRef<number | null>(null);
  const ptyCleanupRef = useRef<(() => void) | null>(null);
  /** 组件卸载标志：spawnPty 的异步回调据此跳过已卸载窗口的写入 */
  const disposedRef = useRef(false);

  /**
   * 最新回调引用：快捷键拦截器在挂载 effect 中一次性注册（attachCustomKeyEventHandler），
   * 闭包捕获首渲染的 props——经 ref 每轮 effect 同步取最新值，避免过期闭包。
   */
  const onFocusChangeRef = useRef(onFocusChange);
  const onFocusEscapeRef = useRef(onFocusEscape);
  useEffect(() => {
    onFocusChangeRef.current = onFocusChange;
    onFocusEscapeRef.current = onFocusEscape;
  }, [onFocusChange, onFocusEscape]);

  /** 本窗口内部拖拽状态（文件区域 → 终端的路径粘贴来源） */
  const { getDragState } = useDrag();

  /** 当前是否有选区（决定右键菜单是否显示「复制」） */
  const [hasSelection, setHasSelection] = useState(false);
  /** 右键菜单位置 */
  const [menuPos, setMenuPos] = useState<TerminalMenuPos | null>(null);
  /**
   * xterm 输入域是否持有焦点（决定聚焦视觉状态与 App 侧
   * terminalFocused——快捷键域跟随 DOM 焦点，见 App 全局 keydown）。
   */
  const [focused, setFocused] = useState(false);

  /**
   * 对象投影拖放（Object Panel 实例行）：仅存储类有路径语义——已挂载
   * 则 cd 到挂载点（sendCd：PTY 存活发 cd、已退出则于该目录重启）；
   * 未挂载 toast 提示；其他类（进程/传感器等）无路径语义，静默忽略。
   * 定义在 sendCd 之后（依赖它）；handleTerminalDrop 经 ref 调用（防
   * 前向引用 TDZ——deps 数组在渲染期求值）。
   */
  const handleObjectDropRef = useRef<((obj: ObjectDragPayload) => void) | null>(null);

  /**
   * 拖放目标：把文件区域（或其他窗口/应用）拖入的条目完整路径粘贴到
   * 终端**光标位置**。与文件列表落点同一套判定管线：
   * - 幻影 drop-back（本窗口发起拖拽会话期间的真实 drop）静默忽略；
   * - 路径优先取本窗口 DragContext（同窗口内部拖拽），否则从
   *   dataTransfer 提取（跨窗口/外部应用）；
   * - 含空格/引号的路径单引号包裹转义，多路径空格分隔一次粘贴。
   * 对象投影拖拽（自定义 MIME）分流到 handleObjectDrop（cd 语义）。
   */
  const handleTerminalDrop = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (shouldSuppressDrop()) return;

    // 对象投影拖拽（MIME 优先；原生拖出回落 DragContext 登记——对象行
    // 与文件 DnD 同款架构）分流到 handleObjectDrop（cd 语义）
    const obj = readObjectDrag(e) ?? getDragState()?.object ?? null;
    if (obj) {
      handleObjectDropRef.current?.(obj);
      return;
    }

    const dragState = getDragState();
    let paths: string[];
    if (dragState && dragState.files.length > 0) {
      paths = dragState.files.map((f) => f.path);
    } else {
      paths = extractDropPaths(e.dataTransfer);
    }
    if (paths.length === 0) return;

    const text = paths.map(shellQuotePath).join(' ');
    terminalRef.current?.paste(text);
    terminalRef.current?.focus();
  }, [getDragState]);

  /**
   * 完整日志缓冲：自本终端会话启动以来收到的全部 PTY 输出。
   * 用于右键菜单「导出完整日志」；面板关闭即随组件卸载丢弃。
   */
  const logBufferRef = useRef('');

  /**
   * 启动/重启 PTY 进程（xterm 实例复用，仅重建后端进程）。
   * 已有存活进程时先清理旧订阅并 kill；完整日志缓冲与屏幕随重启清空。
   * 初始目录非法（如回收站/仪表盘虚拟路径）导致 shell 立即退出后，
   * 可经此函数以真实目录重启——「切换到图形界面目录」依赖该能力。
   *
   * @param dir - 新进程工作目录（真实目录绝对路径）
   */
  const spawnPty = useCallback((dir: string) => {
    const term = terminalRef.current;
    if (!term || disposedRef.current) return;

    // 清理旧进程与订阅（进程已退出时 pid 为空，仅清理残留订阅）
    if (pidRef.current) {
      window.electron.ptyKill(pidRef.current);
      pidRef.current = null;
    }
    ptyCleanupRef.current?.();
    ptyCleanupRef.current = null;
    logBufferRef.current = '';
    term.clear();

    window.electron.ptySpawn(dir).then((pid) => {
      if (disposedRef.current) {
        window.electron.ptyKill(pid);
        return;
      }

      pidRef.current = pid;
      term.focus();

      const cleanupData = window.electron.ptyOnData(pid, (data: string) => {
        // 累积完整日志（供导出），同时写入终端显示
        logBufferRef.current += data;
        term.write(data);
      });

      window.electron.ptyOnExit(pid, () => {
        term.write(t('terminal.process_exited'));
        cleanupData();
        pidRef.current = null;
      });

      const disposeOnData = term.onData((data: string) => {
        if (pidRef.current) {
          window.electron.ptyWrite(pidRef.current, data);
        }
      });

      const disposeOnResize = term.onResize((size: { cols: number; rows: number }) => {
        if (pidRef.current) {
          window.electron.ptyResize(pidRef.current, size.cols, size.rows);
        }
      });

      // Re-fit in case RAF hasn't fired yet, then sync PTY
      fitAddonRef.current?.fit();
      if (pidRef.current) {
        window.electron.ptyResize(pidRef.current, term.cols, term.rows);
      }

      ptyCleanupRef.current = () => {
        disposeOnData.dispose();
        disposeOnResize.dispose();
        cleanupData();
      };
    });
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // StrictMode 下 effect 会在同一实例上 setup→cleanup→setup：
    // 上次 cleanup 置位的卸载标志必须复位，否则第二次 setup 的
    // spawnPty 会误判为已卸载而跳过，终端只剩光标
    disposedRef.current = false;

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'Consolas, monospace',
      fontSize: 14,
      scrollback: 10000,
      theme: {
        background: '#1e1e1e',
        foreground: '#ffffff'
      }
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);

    terminalRef.current = term;
    fitAddonRef.current = fitAddon;

    // 跟踪选区变化，控制右键菜单「复制」项显隐
    const disposeSelection = term.onSelectionChange(() => {
      setHasSelection(!!term.getSelection());
    });

    /**
     * 终端快捷键（仅在 xterm 输入域持有焦点时触发——快捷键域跟随 DOM
     * 焦点，见 App 全局 keydown 的说明）。返回 false = 拦截（不发给
     * PTY 也不走 xterm 默认处理）：
     * - Shift+Tab / Ctrl+`：焦点逃逸回图形界面；
     * - Ctrl+Shift+C：复制选区——无选区时静默吞掉（否则会被 xterm 按
     *   Ctrl+C 把 ^C/SIGINT 发给 shell，按复制会杀掉正在跑的命令）；
     * - Ctrl+Shift+V：粘贴系统剪贴板（term.paste 自带 bracketed-paste）；
     * - Ctrl+Shift+A：全选（含回滚缓冲）；
     * - Ctrl+Shift+K：清屏（含回滚缓冲，与右键菜单同语义）；
     * - Ctrl+Shift+↑/↓：滚动回滚缓冲（不进 shell）；
     * - Ctrl+Insert / Shift+Insert：经典终端复制/粘贴。
     */
    term.attachCustomKeyEventHandler((event: KeyboardEvent) => {
      if (event.type !== 'keydown') return true;
      const ctrl = event.ctrlKey && !event.metaKey && !event.altKey;
      const ctrlShift = ctrl && event.shiftKey;
      const key = event.key;

      // 焦点逃逸：Shift+Tab / Ctrl+` → 交还图形界面
      if (
        (event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && key === 'Tab') ||
        (ctrl && !event.shiftKey && key === '`')
      ) {
        event.preventDefault();
        onFocusEscapeRef.current?.();
        return false;
      }

      // Ctrl+Shift+C：复制选区（无选区静默吞掉，不发 ^C）
      if (ctrlShift && (key === 'c' || key === 'C')) {
        event.preventDefault();
        const sel = term.getSelection();
        if (sel) void window.electron.ptyClipboardWrite(sel);
        return false;
      }

      // Ctrl+Shift+V：粘贴系统剪贴板
      if (ctrlShift && (key === 'v' || key === 'V')) {
        event.preventDefault();
        void window.electron.ptyClipboardRead().then((text) => {
          if (text) term.paste(text);
        });
        return false;
      }

      // Ctrl+Shift+A：全选（含回滚缓冲）
      if (ctrlShift && (key === 'a' || key === 'A')) {
        event.preventDefault();
        term.selectAll();
        return false;
      }

      // Ctrl+Shift+K：清屏（含回滚缓冲）
      if (ctrlShift && (key === 'k' || key === 'K')) {
        event.preventDefault();
        term.clear();
        return false;
      }

      // Ctrl+Shift+↑/↓：滚动回滚缓冲（不进 shell）
      if (ctrlShift && (key === 'ArrowUp' || key === 'ArrowDown')) {
        event.preventDefault();
        term.scrollLines(key === 'ArrowUp' ? -1 : 1);
        return false;
      }

      // Ctrl+Insert 复制选区
      if (ctrl && !event.shiftKey && key === 'Insert') {
        event.preventDefault();
        const sel = term.getSelection();
        if (sel) void window.electron.ptyClipboardWrite(sel);
        return false;
      }

      // Shift+Insert 粘贴系统剪贴板
      if (!ctrl && !event.metaKey && !event.altKey && event.shiftKey && key === 'Insert') {
        event.preventDefault();
        void window.electron.ptyClipboardRead().then((text) => {
          if (text) term.paste(text);
        });
        return false;
      }

      return true;
    });

    const doFit = () => {
      if (disposedRef.current) return;
      fitAddon.fit();
      if (pidRef.current) {
        window.electron.ptyResize(pidRef.current, term.cols, term.rows);
      }
    };

    // Wait until the browser has fully laid out the container before fit()
    requestAnimationFrame(doFit);

    // ResizeObserver — handles any parent resize (split pane drag, etc.)
    const ro = new ResizeObserver(() => {
      requestAnimationFrame(doFit);
    });
    ro.observe(container);

    // Spawn PTY
    spawnPty(cwd || '');

    return () => {
      disposedRef.current = true;
      ro.disconnect();
      disposeSelection.dispose();
      ptyCleanupRef.current?.();
      ptyCleanupRef.current = null;
      if (pidRef.current) {
        window.electron.ptyKill(pidRef.current);
        pidRef.current = null;
      }
      term.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
    };
  }, [spawnPty]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 让终端切换到目标目录：
   * - 进程存活时发送 cd 命令（路径含单引号时转义，防止命令注入/语法错误）；
   * - 进程已退出（如初始目录为回收站/仪表盘等虚拟路径导致 shell
   *   立即退出）时，以目标目录重启 PTY 进程——实现「重启终端并切换到该目录」。
   *
   * @param path - 目标目录绝对路径
   */
  const sendCd = useCallback((path: string) => {
    if (pidRef.current) {
      const safePath = path.replace(/'/g, "'\\''");
      window.electron.ptyWrite(pidRef.current, `cd '${safePath}'\r`);
    } else {
      spawnPty(path);
    }
  }, [spawnPty]);

  /** 对象投影拖放执行体（定义在 sendCd 之后；经 handleObjectDropRef 调用） */
  const handleObjectDrop = useCallback((obj: ObjectDragPayload) => {
    const parsed = parseObjectsPath(obj.objectPath);
    if (!parsed || parsed.className !== 'storage' || parsed.instanceId === null) return;
    void window.electron.readObject('storage', parsed.instanceId).then((r) => {
      if (r?.kind === 'storage' && r.mounted && r.mountpoint) {
        sendCd(r.mountpoint);
      } else {
        showToast(t('objects.not_mounted'), 'info');
      }
    });
  }, [sendCd]);
  useEffect(() => {
    handleObjectDropRef.current = handleObjectDrop;
  }, [handleObjectDrop]);

  /**
   * 显式 cd 请求（「在此打开终端」等显式动作）：
   * 仅当 nonce 变化且 PTY 已就绪时向终端发送 cd。
   * 终端刚挂载时由 ptySpawn 直接以 cwd 启动，lastCdNonceRef 初值
   * 即首个 nonce，跳过首轮避免重复 cd。
   * 图形界面浏览目录变化不再自动切换终端目录（用户要求取消自动切换）。
   */
  const lastCdNonceRef = useRef(cdRequest?.nonce ?? null);
  useEffect(() => {
    if (!cdRequest || lastCdNonceRef.current === cdRequest.nonce) return;
    lastCdNonceRef.current = cdRequest.nonce;
    sendCd(cdRequest.path);
  }, [cdRequest, sendCd]);

  /**
   * 显式聚焦请求（ Shift+Tab / Ctrl+` 从图形界面侧切回终端）：
   * 仅当 nonce 变化时聚焦 xterm 输入域。挂载时 ptySpawn 已自动聚焦，
   * lastFocusNonceRef 初值即首个 nonce，跳过首轮避免重复聚焦。
   */
  const lastFocusNonceRef = useRef(focusRequest?.nonce ?? null);
  useEffect(() => {
    if (!focusRequest || lastFocusNonceRef.current === focusRequest.nonce) return;
    lastFocusNonceRef.current = focusRequest.nonce;
    terminalRef.current?.focus();
  }, [focusRequest]);

  // ── 右键菜单动作 ──

  /** 复制当前选区到系统剪贴板 */
  const handleCopy = () => {
    const sel = terminalRef.current?.getSelection();
    if (sel) void window.electron.ptyClipboardWrite(sel);
  };

  /** 从系统剪贴板粘贴到终端 */
  const handlePaste = () => {
    void window.electron.ptyClipboardRead().then((text) => {
      if (text) terminalRef.current?.paste(text);
    });
  };

  /**
   * 导出完整日志到 txt：剥离 ANSI 转义后交给主进程
   * （保存对话框 + 写文件）；日志为空时提示；导出成功 toast 确认。
   */
  const handleExportLog = () => {
    const content = stripAnsi(logBufferRef.current);
    if (!content.trim()) {
      showToast(t('terminal.log_empty'), 'info');
      return;
    }
    void window.electron.ptyExportLog(content).then((res) => {
      if (res.ok) showToast(t('terminal.log_exported'), 'success');
    });
  };

  /** 清除屏幕（含回滚缓冲） */
  const handleClear = () => {
    terminalRef.current?.clear();
  };

  /** 图形界面目录是否为真实路径（仪表盘/回收站等虚拟目录不可作为 cd 目标） */
  const isRealDir = Boolean(currentDir) && !currentDir!.startsWith('app://') && currentDir !== 'trash://';

  const menuItems: ContextMenuItem[] = [
    ...(hasSelection
      ? [{
        label: t('terminal.menu.copy'),
        icon: 'content_copy',
        action: handleCopy,
      }]
      : []),
    {
      label: t('terminal.menu.paste'),
      icon: 'content_paste',
      action: handlePaste,
    },
    {
      label: t('terminal.menu.export_log'),
      icon: 'save',
      action: handleExportLog,
    },
    { divider: true, label: '', action: () => {} },
    // 切换到图形界面上的目录：显式动作，仅真实路径时提供
    ...(isRealDir
      ? [{
        label: t('terminal.menu.switch_dir'),
        icon: 'folder_open',
        action: () => sendCd(currentDir!),
      }]
      : []),
    {
      label: t('terminal.menu.clear'),
      icon: 'clear_all',
      action: handleClear,
    },
  ];

  return (
    <div 
      className={`terminal-pane${focused ? ' terminal-pane--focused' : ''}`}
      style={{ 
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: '#1e1e1e', 
        overflow: 'hidden',
        zIndex: 10 // 提高层级，防止点击事件穿透到下方的文件列表背景上
      }} 
      ref={containerRef} 
      // 焦点状态：focusin/focusout 冒泡（React onFocus/onBlur 委托），
      // xterm 隐藏输入域的焦点进出都会经过本容器——据此驱动聚焦视觉
      // 状态并上报 App（terminalFocused）。卸载时不派发 blur，App 侧
      // 关闭面板时自行复位。
      onFocus={() => {
        setFocused(true);
        onFocusChangeRef.current?.(true);
      }}
      onBlur={() => {
        setFocused(false);
        onFocusChangeRef.current?.(false);
      }}
      // 拖放目标标记：nativeDragTracker 兜底判定（Wayland 落回源窗口
      // 不派发 drop）据此把终端识别为可放置目标，合成 drop 交回本组件
      data-drop-target="terminal"
      // 允许放置：原生拖拽期间 dragover 到达时声明 copy 语义
      onDragOver={(e) => {
        // 侧边栏固定区排序拖拽：非文件拖放，不接收也不给光标提示
        if (isPinReorderDragActive()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={handleTerminalDrop}
      // 在鼠标按下阶段截击，阻止事件向上传播给文件浏览器背景，从而保住焦点
      onMouseDown={(e) => {
        e.stopPropagation();
      }}
      // 点击黑框的任意地方时，强制让 xterm.js 内部的隐藏输入域重新获取焦点
      onClick={(e) => {
        e.stopPropagation();
        // 本容器 stopPropagation 会阻断 document 级 click 监听
        // （ContextMenu 的外部点击关闭依赖它），因此在此直接关闭右键菜单
        setMenuPos(null);
        if (terminalRef.current) {
          terminalRef.current.focus();
        }
      }}
      // 右键打开终端菜单（复制/粘贴/导出完整日志/清除屏幕）
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
      // 阻止键盘输入事件向外泄露，防止触发文件浏览器的全局快捷键
      onKeyDown={(e) => {
        e.stopPropagation();
      }}
    >
      {menuPos && (
        <ContextMenu
          x={menuPos.x}
          y={menuPos.y}
          items={menuItems}
          onClose={() => setMenuPos(null)}
        />
      )}
    </div>
  );
};
