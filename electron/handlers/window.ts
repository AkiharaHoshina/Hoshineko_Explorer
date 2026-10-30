import { ipcMain, BrowserWindow, dialog, nativeImage, app, webContents, clipboard } from 'electron';
import path from 'path';
import { promises as fs, writeFileSync, existsSync, readFileSync } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { pathToFileURL } from 'url';
import { getCachedDragIconPath } from '../fsUtils';
import { detectWindowManager } from './system';

/**
 * 活跃拖拽登记。
 * 跨窗口拖放时（Chromium↔Chromium）目标窗口收到的 DataTransfer
 * 经常拿不到文件路径；源窗口发起拖拽时把路径登记到主进程，
 * 目标窗口 drop 数据为空时回退到这里取路径，保证窗口间拖放可靠。
 */
/**
 * 被拖拽文件的元数据（随活跃拖拽登记跨窗口传递）。
 * 目标窗口据此构建 IFile，保留回收站原始位置等仅源窗口知道的信息。
 */
export interface DragFileMeta {
  /** 绝对路径 */
  path: string;
  /** 文件名 */
  name: string;
  /** 是否为目录 */
  isDirectory: boolean;
  /** 回收站条目：原始绝对路径（仅回收站拖出时存在） */
  trashOriginalPath?: string;
}

/**
 * 活跃拖拽登记。
 * 跨窗口拖放时（Chromium↔Chromium）目标窗口收到的 DataTransfer
 * 经常拿不到文件路径；源窗口发起拖拽时把路径登记到主进程，
 * 目标窗口 drop 数据为空时回退到这里取路径，保证窗口间拖放可靠。
 */
interface ActiveDrag {
  /** 被拖拽的文件绝对路径 */
  paths: string[];
  /** 被拖拽文件的元数据（跨窗口保留回收站信息等） */
  files: DragFileMeta[];
  /** 源 webContents id */
  sourceId: number;
  /** 发起时间戳，用于超时清理 */
  startedAt: number;
  /**
   * 对象面板拖出标记（对象行原生拖出，非文件拖拽）：登记只用于让
   * claim 返回 'object' 哨兵——对象拖拽绝不走文件移动/复制管线
   * （跨窗口把对象行拖到文件区时按此拒绝），本应用内投影落点由
   * 渲染层 DragContext 解析，不经过本登记。
   */
  objectDrag?: boolean;
}

let activeDrag: ActiveDrag | null = null;

/** 拖拽会话超时（毫秒），超过视为失效（防止源窗口崩溃后残留） */
const ACTIVE_DRAG_TTL = 30_000;

/**
 * 活跃拖拽 claim 的判别结果：
 * - granted：本窗口获得处理权（数据已随返回移交，登记立即清空）
 * - consumed：登记已被其他窗口拿走 → 本次 drop 是幻影 drop-back/重复处理
 * - none：没有活跃拖拽（外部应用拖入）
 * - object：活跃拖拽是对象面板拖出（非文件）——文件落点管线收到此
 *   哨兵必须静默放弃，绝不把对象路径当文件移动/复制
 */
export type DragClaimResult =
  | { status: 'granted'; files: DragFileMeta[] }
  | { status: 'consumed' }
  | { status: 'none' }
  | { status: 'object' };

/**
 * 拖拽登记仲裁：同一次跨窗口拖放会在落点窗口与源窗口各触发一次
 * drop 事件（Wayland 自客户端拖放特性）。登记只授予一个窗口：
 * - 非源窗口（落点）claim：立即授予并消费，通知源窗口取消兜底；
 * - 源窗口自己 claim（幻影 drop-back）：延迟 500ms 让位，期间被落点
 *   窗口消费则返回 consumed（源窗口静默放弃），否则授予（极端情况）。
 *
 * 重复处理由"单次消费 + 渲染端幻影抑制"保证，不做时间窗限制——
 * 时间窗会把快速连续的第二次合法拖放误判为重复而静默丢弃。
 */
async function claimActiveDrag(senderId: number): Promise<DragClaimResult> {
  const drag = activeDrag;
  if (!drag || Date.now() - drag.startedAt >= ACTIVE_DRAG_TTL) {
    activeDrag = null;
    return { status: 'none' };
  }

  // 对象面板拖出：任何窗口 claim 都只拿到 object 哨兵（登记清空）——
  // 对象拖拽没有文件落点语义，防跨窗口/幻影 drop 把对象路径当文件处理
  if (drag.objectDrag) {
    activeDrag = null;
    return { status: 'object' };
  }

  if (senderId !== drag.sourceId) {
    activeDrag = null;
    const source = webContents.fromId(drag.sourceId);
    if (source && !source.isDestroyed()) {
      source.send('dnd:externally-consumed');
    }
    return { status: 'granted', files: drag.files };
  }

  // 源窗口自身 claim：延迟让位，等待落点窗口先消费
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (activeDrag !== drag) {
    return { status: 'consumed' };
  }
  activeDrag = null;
  return { status: 'granted', files: drag.files };
}

ipcMain.handle('dnd:claim-files', async (event) => {
  return claimActiveDrag(event.sender.id);
});

/**
 * 渲染进程已消费本次拖拽（DOM drop 或兜底判定后），清除登记。
 */
ipcMain.handle('dnd:consume', () => {
  activeDrag = null;
});

/** 跨窗口剪贴板数据 */
interface ClipboardData {
  files: {
    name: string; path: string; isDirectory: boolean; size: number;
    mtime: Date; mime: string | null;
  }[];
  operation: 'copy' | 'cut';
}

let clipboardData: ClipboardData | null = null;
let clipboardLoaded = false;

/** 剪贴板持久化文件路径（重启后仍可粘贴上次复制的内容） */
const clipboardFilePath = (): string =>
  path.join(app.getPath('userData'), 'clipboard.json');

/**
 * 首次访问时从磁盘恢复剪贴板。延迟到首次读取，避免在 app ready
 * 之前调用 app.getPath 导致时序问题。mtime 在 JSON 里是字符串，
 * 恢复时转换回 Date。
 */
function ensureClipboardLoaded() {
  if (clipboardLoaded) return;
  clipboardLoaded = true;
  try {
    const p = clipboardFilePath();
    if (!existsSync(p)) return;
    const raw = JSON.parse(readFileSync(p, 'utf-8')) as ClipboardData | null;
    if (raw && Array.isArray(raw.files) && (raw.operation === 'copy' || raw.operation === 'cut')) {
      clipboardData = {
        ...raw,
        files: raw.files.map((f) => ({ ...f, mtime: new Date(f.mtime) })),
      };
    }
  } catch { /* 损坏或不可读时按空剪贴板处理 */ }
}

/** 把剪贴板变更广播给所有窗口 */
function broadcastClipboard() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('clipboard:changed', clipboardData);
    }
  }
}

ipcMain.handle('clipboard:set', (_, data: ClipboardData) => {
  clipboardLoaded = true;
  clipboardData = data;
  try {
    writeFileSync(clipboardFilePath(), JSON.stringify(data));
  } catch { /* 磁盘不可写时仅内存态 */ }
  broadcastClipboard();
});

ipcMain.handle('clipboard:get', () => {
  ensureClipboardLoaded();
  return clipboardData;
});

ipcMain.handle('clipboard:clear', () => {
  clipboardData = null;
  try {
    const p = clipboardFilePath();
    if (existsSync(p)) fs.unlink(p).catch(() => { /* ignore */ });
  } catch { /* ignore */ }
  broadcastClipboard();
});

const execFileAsync = promisify(execFile);

/**
 * 解析系统剪贴板的 `text/uri-list`：只接受本地 `file://` URL。
 * 跳过注释行（`#`）与重复项；远端主机（file://host/...）不支持。
 */
function parseClipboardUriList(raw: string): string[] {
  if (!raw) return [];
  const paths: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    let url: URL;
    try {
      url = new URL(text);
    } catch { continue; }
    if (url.protocol !== 'file:') continue;
    if (url.host && url.host !== 'localhost') continue;
    let filePath: string;
    try {
      filePath = decodeURIComponent(url.pathname);
    } catch { continue; }
    if (!filePath.startsWith('/') || paths.includes(filePath)) continue;
    paths.push(filePath);
  }
  return paths;
}

/**
 * 读取系统剪贴板里的文件 URI 列表。优先 Electron clipboard（Wayland/X11
 * 由 Chromium 直接对接），读不到自定义 MIME 时用 wl-paste/xclip 兜底。
 */
async function readSystemUriList(): Promise<string> {
  for (const format of ['text/uri-list', 'text/plain']) {
    try {
      const text = clipboard.read(format);
      if (text && text.includes('file://')) return text;
    } catch { /* 格式不支持 */ }
    try {
      const text = clipboard.readBuffer(format).toString('utf-8');
      if (text && text.includes('file://')) return text;
    } catch { /* 格式不支持 */ }
  }
  const commands: Array<[string, string[]]> = [
    ['wl-paste', ['--no-newline', '--type', 'text/uri-list']],
    ['xclip', ['-selection', 'clipboard', '-t', 'text/uri-list', '-o']],
  ];
  for (const [cmd, args] of commands) {
    try {
      const { stdout } = await execFileAsync(cmd, args, { timeout: 1500, maxBuffer: 1024 * 1024 });
      if (stdout && stdout.includes('file://')) return stdout;
    } catch { /* 工具缺失/超时/剪贴板无此格式 */ }
  }
  return '';
}

/**
 * 把系统剪贴板里的图片（浏览器「复制图片」、截图工具等，MIME `image/png`
 * 等）落地为临时 PNG 文件，返回与内部剪贴板同构的条目。
 *
 * 文件写入 `app.getPath('temp')/hoshineko-clipboard/`，每次顺手清理 24h
 * 前的旧文件；写入失败按「无图片」处理，不影响文件 URI 路径。
 */
async function materializeClipboardImage(): Promise<ClipboardData | null> {
  let image: Electron.NativeImage;
  try {
    image = clipboard.readImage();
  } catch {
    return null;
  }
  if (!image || image.isEmpty()) return null;
  try {
    const dir = path.join(app.getPath('temp'), 'hoshineko-clipboard');
    await fs.mkdir(dir, { recursive: true });
    // 清理旧临时图（失败不影响本次粘贴）
    try {
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const entries = await fs.readdir(dir);
      await Promise.all(entries.map(async (name) => {
        const p = path.join(dir, name);
        try {
          const st = await fs.stat(p);
          if (st.mtimeMs < cutoff) await fs.unlink(p);
        } catch { /* 并发删除/不可读 */ }
      }));
    } catch { /* 目录不可读 */ }

    const name = `clipboard-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    const filePath = path.join(dir, name);
    const png = image.toPNG();
    await fs.writeFile(filePath, png);
    const st = await fs.stat(filePath);
    return {
      files: [{
        name,
        path: filePath,
        isDirectory: false,
        size: st.size,
        mtime: st.mtime,
        mime: 'image/png',
      }],
      operation: 'copy',
    };
  } catch {
    return null;
  }
}

/**
 * 读取外部应用复制到系统剪贴板的内容：
 * - 优先 `text/uri-list`（GTK/Qt 文件管理器复制的文件）；
 * - 没有文件 URI 时回退剪贴板图片，落地为临时 PNG；
 * - 纯文本/空返回 null。
 * 返回与内部剪贴板同构的 {@link ClipboardData}（operation 恒 copy）；
 * 陈旧路径（已删除）直接跳过。
 */
ipcMain.handle('clipboard:read-external', async (): Promise<ClipboardData | null> => {
  const uris = parseClipboardUriList(await readSystemUriList());
  if (uris.length === 0) return materializeClipboardImage();
  const files: ClipboardData['files'] = [];
  for (const p of uris) {
    try {
      const st = await fs.stat(p);
      files.push({
        name: path.basename(p),
        path: p,
        isDirectory: st.isDirectory(),
        size: st.isDirectory() ? 0 : st.size,
        mtime: st.mtime,
        mime: null,
      });
    } catch { /* 剪贴板中的陈旧路径 */ }
  }
  return files.length > 0 ? { files, operation: 'copy' } : null;
});

/**
 * 把应用内复制的文件写入系统剪贴板（`text/uri-list`），让外部文件管理器/
 * 聊天应用能收到真实文件。Electron 的 writeBuffer 每次写入会替换整个
 * 剪贴板（实测无法同时保留 text/plain 与 uri-list），因此只写标准
 * `text/uri-list`；剪切对外表现为复制（内部剪切语义仍由 ClipboardContext
 * 的 operation='cut' 决定）。
 */
ipcMain.handle('clipboard:write-files', (_event, paths: unknown) => {
  if (!Array.isArray(paths)) return;
  const files = paths.filter((p): p is string => typeof p === 'string' && p.startsWith('/'));
  if (files.length === 0) return;
  const uris = files.map((p) => pathToFileURL(p).toString());
  try {
    clipboard.writeBuffer('text/uri-list', Buffer.from(`${uris.join('\r\n')}\r\n`));
  } catch { /* 平台不支持自定义 MIME：内部剪贴板仍可用 */ }
});

/**
 * 窗口级处理器：窗口图标等设置会应用到所有窗口（多窗口共享一个后端）。
 *
 * @param getWindows - 返回当前全部窗口集合的工厂
 * @param createNewWindow - 新建窗口工厂（标题栏菜单「新建窗口」用）。
 *   createWindow 定义在 main.ts（此处无法直接引用），由 main.ts 注入；
 *   e2e harness 不传（其测试不触发 window:new，处理器不注册）。
 */
export function registerWindowHandlers(
  getWindows: () => BrowserWindow[],
  createNewWindow?: (targetPath?: string) => void,
) {
  /**
   * 界面缩放（整页缩放，Electron zoom factor）。
   *
   * 由请求窗口的渲染进程发起，只作用于该窗口自己的 webContents——
   * 多窗口同步靠渲染端的 storage 事件（每个窗口各自重设自己的缩放）。
   * preload 在页面加载前用 webFrame 同步应用初始缩放，避免首帧闪烁；
   * 此 handler 用于设置变更后的实时应用。
   *
   * 缩放范围限制在 0.5–2.0（对应设置条 50%–200%），
   * 超出范围的值直接拒绝，防止异常状态。
   */
  ipcMain.handle('window:set-zoom', (_event, factor: number) => {
    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0.5 || factor > 2) {
      return;
    }
    // 幂等：当前已是目标缩放时跳过。重复调用 setZoomFactor（即使同值）
    // 会触发一次多余的 zoom 变更，破坏 react-window/AutoSizer 的初始测量
    if (Math.abs(_event.sender.getZoomFactor() - factor) < 1e-6) return;
    _event.sender.setZoomFactor(factor);
  });

  ipcMain.handle('dialog:open-file', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'CSS Files', extensions: ['css'] }]
    });
    if (canceled) return null;
    return filePaths[0];
  });

  /**
   * Pick a single file (no extension filter). Used by the dashboard
   * "pin file" action. Separate from the directory picker because on
   * Linux the GTK file chooser treats `openFile` and `openDirectory`
   * as mutually exclusive.
   */
  ipcMain.handle('dialog:pick-file', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile'],
    });
    if (canceled) return null;
    return filePaths[0];
  });

  /**
   * Pick a single directory. Used by the dashboard "pin folder" action.
   */
  ipcMain.handle('dialog:pick-directory', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openDirectory'],
    });
    if (canceled) return null;
    return filePaths[0];
  });

  ipcMain.on('cache:drag-icon', (_event, iconName: string, pngBase64: string) => {
    const target = getCachedDragIconPath(iconName);
    try {
      const buf = Buffer.from(pngBase64, 'base64');
      writeFileSync(target, buf);
    } catch {
      // Silently skip — fallback will be used
    }
  });

  ipcMain.on('dnd:start', (event, payload: string | string[] | { paths: string[]; files: DragFileMeta[]; object?: boolean }) => {
    const paths = Array.isArray(payload) || typeof payload === 'string' ? (Array.isArray(payload) ? payload : [payload]) : payload.paths;
    const files = Array.isArray(payload) || typeof payload === 'string' ? [] : (payload.files ?? []);
    // 登记活跃拖拽（路径 + 元数据），供同应用其他窗口的 drop 回退取用。
    // 登记依赖 TTL 与新拖拽覆盖清理。
    activeDrag = {
      paths,
      files,
      sourceId: event.sender.id,
      startedAt: Date.now(),
      objectDrag: typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? payload.object === true : false,
    };
    const cachedPath = getCachedDragIconPath('insert_drive_file');
    if (!existsSync(cachedPath)) {
      try {
        const img = nativeImage.createFromDataURL(
          'data:image/svg+xml;base64,' +
          Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="16" fill="#4285F4"/></svg>').toString('base64')
        );
        writeFileSync(cachedPath, img.toPNG());
      } catch { /* continue */ }
    }
    event.sender.startDrag({
      file: paths[0],
      files: paths,
      icon: cachedPath,
    });
  });

  /**
   * 自定义标题栏的窗口控制（frameless 窗口）：
   * - minimize / toggle-maximize / close 作用于发起请求的窗口；
   * - is-maximized 查询当前最大化状态（标题栏按钮图标随状态切换，
   *   状态变化经 maximize/unmaximize 事件由 main.ts 广播）。
   *
   * 最小化在平铺 WM（i3/sway/hyprland/niri 等）下 no-op：这些 WM
   * 不实现 iconify（_NET_WM_STATE_HIDDEN），窗口被隐藏后无从恢复，
   * 表现为「最小化卡死」。UI 入口已按检测结果隐藏最小化按钮
   * （TitleBar hideMinimize），此处为主进程兜底——绕过 UI 的直接
   * IPC 调用也不会把窗口送进无法恢复的状态。
   */
  ipcMain.handle('window:minimize', (event) => {
    if (detectWindowManager().kind === 'tiling') return;
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipcMain.handle('window:toggle-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });

  ipcMain.handle('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.handle('window:is-maximized', (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false;
  });

  // 标题栏 v 菜单「新建窗口」：与 second-instance 路径同源的
  // createWindow 工厂（共享同一主进程后端，无单实例锁语义——
  // 锁只拦截第二次进程启动，这里始终在同一进程内开窗）
  if (createNewWindow) {
    // v3.0.1040：「在新窗口打开」可携带目标目录（绝对路径）——
    // 新窗口以该目录为启动路径，浏览历史自然为空。
    // v4.0.1000：白名单虚拟根页（settings:// / objects://）同样可作为
    // 启动路径，由 resolveStartupPath 原样交给渲染端导航。
    ipcMain.handle('window:new', (_event, targetPath?: unknown) => {
      const isVirtualRoot = targetPath === 'settings://' || targetPath === 'objects://';
      const target = typeof targetPath === 'string' && (path.isAbsolute(targetPath) || isVirtualRoot)
        ? targetPath
        : undefined;
      createNewWindow(target);
    });
  }

  ipcMain.handle('window:set-icon', async (_, iconType: 'light' | 'dark' | string) => {
    const apply = (iconPath: string) => {
      for (const win of getWindows()) {
        if (win && !win.isDestroyed()) {
          win.setIcon(iconPath);
        }
      }
    };

    if (path.isAbsolute(iconType)) {
      apply(iconType);
    } else {
      const possiblePaths = [
        path.join(__dirname, `../assets/icon-${iconType}.png`),
        path.join(process.resourcesPath, `assets/icon-${iconType}.png`)
      ];
      for (const p of possiblePaths) {
        try {
          await fs.access(p);
          apply(p);
          return;
        } catch { /* continue */ }
      }
    }
  });
}
