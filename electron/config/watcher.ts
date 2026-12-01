/**
 * 配置目录监听（配置存储 v0 步 6a）。
 *
 * 为什么单独成模块：服务模式（`--portal` / `--filemanager1`）常驻进程需要在
 * GUI 写入后重载配置，但**绝不能写盘**。监听逻辑有两个容易写错的地方：
 *
 * 1. **inotify 不递归**：配置目录被删掉再建出来时，旧句柄指向已删除的 inode，
 *    再也收不到事件。所以同时监听父目录，负责「目录重建」这一种情况。
 * 2. **原子写会产生多次事件**：`writeJsonAtomic` 先写 `config.json.tmp-*` 再
 *    rename，直接回调会连环触发。这里用合并窗口把一次写入聚成一次回调。
 *
 * 抽出来后是纯 Node 模块（不依赖 Electron），可以直接在 e2e 里用临时目录跑。
 *
 * @module electron/config/watcher
 */

import { existsSync, watch, type FSWatcher } from 'node:fs';
import * as path from 'node:path';

/** `startConfigWatch` 的参数 */
export interface ConfigWatcherOptions {
  /** 要监听的配置目录（如 `$XDG_CONFIG_HOME/HoshinekoFM`），允许尚不存在 */
  dir: string;
  /** 合并窗口结束后的回调（一次原子写只回调一次） */
  onChange: () => void;
  /** 合并窗口（ms），默认 150 */
  debounceMs?: number;
  /** 错误日志出口，默认 `console.error` */
  onError?: (message: string, error: unknown) => void;
}

/** 监听句柄 */
export interface ConfigWatcherHandle {
  /** 停止监听并清掉定时器（幂等） */
  stop(): void;
}

/** 默认合并窗口：足以跨过一次「tmp 写 + rename」，又远小于人感知延迟 */
const DEFAULT_DEBOUNCE_MS = 150;

/** 目录句柄失效后的重试间隔（ms） */
const REARM_RETRY_MS = 2000;

/**
 * 开始监听配置目录。
 *
 * @param options - 目录、回调、合并窗口与错误出口
 * @returns 句柄；调用 `stop()` 后不再有任何回调
 */
export function startConfigWatch(options: ConfigWatcherOptions): ConfigWatcherHandle {
  const { dir } = options;
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const onError = options.onError ?? ((message: string, error: unknown) => console.error(message, error));

  /** 配置目录监听（目录存在时） */
  let dirWatcher: FSWatcher | null = null;
  /** 父目录监听（等目录被创建，或目录被删后重建） */
  let parentWatcher: FSWatcher | null = null;
  /** 合并定时器 */
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 重试定时器（句柄失效后重新挂载） */
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** 已停止：所有回调入口先看它，避免 stop 之后仍有事件回调 */
  let stopped = false;

  /**
   * 合并一段时间内的文件事件，只回调一次。
   */
  function schedule(): void {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (stopped) return;
      try {
        options.onChange();
      } catch (error) {
        onError('[config] 配置变化回调失败：', error);
      }
    }, debounceMs);
  }

  /** 给配置目录挂监听（目录不存在时静默跳过） */
  function armDir(): void {
    if (stopped || dirWatcher || !existsSync(dir)) return;
    try {
      dirWatcher = watch(dir, { persistent: true }, () => schedule());
    } catch (error) {
      onError('[config] 监听配置目录失败：', error);
      return;
    }
    dirWatcher.on('error', () => {
      // 目录被删除/替换后句柄失效：关掉并稍后重试（父目录监听也会兜底）
      dirWatcher?.close();
      dirWatcher = null;
      if (stopped || retryTimer) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        armDir();
      }, REARM_RETRY_MS);
    });
  }

  /** 配置目录存在性变化：重建/关闭目录句柄，并触发一次重载 */
  function reconcile(): void {
    if (!existsSync(dir)) {
      // 目录被删（用户手动回滚）：关掉旧句柄，内存态由回调转 fresh
      dirWatcher?.close();
      dirWatcher = null;
    } else {
      armDir();
    }
    schedule();
  }

  armDir();
  const parent = path.dirname(dir);
  const base = path.basename(dir);
  try {
    parentWatcher = watch(parent, { persistent: true }, (_event, filename) => {
      // 部分平台/文件系统不给文件名（null）：此时按「可能就是它」处理
      if (filename !== null && String(filename) !== base) return;
      reconcile();
    });
  } catch (error) {
    onError('[config] 监听配置目录父级失败：', error);
  }

  return {
    stop(): void {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      dirWatcher?.close();
      dirWatcher = null;
      parentWatcher?.close();
      parentWatcher = null;
    },
  };
}
