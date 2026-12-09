import type { IFile, AllDevice, GvfsVolume } from './files';
import type { PickerConfig, PinnedDirEntry, PickerViewPrefs, PickerThemeSnapshot, PickerSettings } from './picker';
import type { PluginInfo, PluginCallResult, PluginConfigResult, PluginInstallResult, PluginInstallErrorCode } from './plugin';

export interface IDrive {
    name: string;
    label: string;
    mountpoint: string;
    size: string;
    type: string;
    removable: boolean;
    usb: boolean;
}

/**
 * 系统注册文件格式条目（主进程 mimeRegistry.ts 生成，按格式筛选的
 * 「添加」描述查表与「快捷添加」对话框数据源）：
 * - description：本地化描述（如「Word 97-2003 文档」），无 <comment>
 *   时为 null；
 * - hasHandler：是否有注册的打开程序（mimeinfo.cache 缺失时为 null）；
 * - complete：描述 + 扩展名 + 打开程序三样齐全（完整注册）。
 */
export interface RegisteredMimeEntry {
    mime: string;
    description: string | null;
    extensions: string[];
    hasHandler: boolean | null;
    complete: boolean;
}

/**
 * Object Panel（objects://）对象实例。
 * kind 决定行为：disk/partition/mount 双击进目录（已挂载），
 * cpu/memory/tty/process/thermal/backlight/network/power 双击进详情页。
 */
export interface ObjectInstance {
    /** 类内唯一 id：存储类=设备路径或挂载点，cpu/memory 固定，tty=tty 名，
     * 进程类=pid、thermal=hwmon 目录名、backlight/network/power=sysfs 目录名 */
    id: string;
    name: string;
    subtitle: string | null;
    kind: 'disk' | 'partition' | 'mount' | 'cpu' | 'memory' | 'tty' | 'process' | 'thermal' | 'backlight' | 'network' | 'power' | 'gpu';
    icon: string;
    /** 进程类列表指标（枚举时一并算出，其他类不传） */
    metrics?: { cpuPct: number; rssBytes: number; state: string; ppid?: number };
    /** 访问受限标记（tty 类：/dev/ttyN 不可读——非本会话控制台；管理员模式运行自然通过） */
    restricted?: boolean;
    /** 原生拖出路径（对象行拖到其他应用等价拖该路径；存储类 = 挂载点
     *  （已挂载）或块设备节点（未挂载）、tty = /dev/ttyN、power/thermal/
     *  backlight/network = sysfs 类目录、process = /proc/<pid>、
     *  cpu = /proc/stat、memory = /proc/meminfo、gpu = /dev/dri 设备节点；
     *  无路径语义的类不传） */
    nativePath?: string;
    /** 原生拖出路径是否为目录（挂载点/sysfs/proc 目录 = true；设备节点/
     *  统计文件 = false；无 nativePath 时不传） */
    nativeIsDir?: boolean;
    /** 存储类显式分类（D8 定案：后端明确传、前端不猜；仅 disk/partition/
     *  mount 传）：'mounted' = 已挂载；'device' = 未挂载块设备；'other' =
     *  swaplike/无文件系统（fstype 为 swap 或缺失的未挂载分区）。可选
     *  字段——旧快照/假数据可不带（前端按 nativeIsDir 回落） */
    storageKind?: 'mounted' | 'device' | 'other';
    /** 充电阈值支持标记（power 类电池；检测到才显示） */
    chargeControl?: boolean;
}

/** 对象位置解析结果（system:resolve-object-location） */
export interface ObjectLocationResult {
  ok: boolean;
  /** 定位目标绝对路径（ok 时存在） */
  path?: string;
  /** 目标是否为目录（ok 时存在） */
  isDir?: boolean;
  /** 可执行文件已被删除（exe 带 " (deleted)" 后缀；路径已剥离——
   *  渲染层提示后仍导航，loadPath 最近可用父级回落兜底） */
  deleted?: boolean;
  /** 失败原因：INVALID（入参形态非法）/NO_EXE（进程无可执行文件）/
   *  NO_PATH（无原生路径语义） */
  reason?: 'INVALID' | 'NO_EXE' | 'NO_PATH';
}

/** Object Panel 类信息（渲染层按 id 翻译显示名） */
export interface ObjectClassInfo {    id: 'storage' | 'processor' | 'tty' | 'process' | 'thermal' | 'backlight' | 'network' | 'power' | 'gpu';
    icon: string;
    instances: ObjectInstance[];
}

/** Object Panel 实时读数（按 kind 判别） */
export type ObjectReading =
    | { kind: 'cpu'; model: string | null; totalPct: number; cores: { id: string; pct: number }[] }
    | { kind: 'memory'; totalBytes: number; usedBytes: number; availableBytes: number; percent: number }
    | { kind: 'storage'; name: string; mounted: boolean; mountpoint: string | null; sizeLabel: string | null; usedBytes: number | null; totalBytes: number | null; percent: number | null; fstype: string | null }
    | { kind: 'process'; pid: number; name: string; user: string | null; state: string; cpuPct: number; rssBytes: number; threads: number; nice: number; ppid: number; startedAt: number | null; exe: string | null; cwd: string | null; isSelf: boolean; ownUser: boolean }
    | { kind: 'thermal'; name: string; temps: { id: string; label: string | null; valueC: number }[]; fans: { id: string; label: string | null; rpm: number }[]; currs?: { id: string; label: string | null; mA: number }[]; voltages?: { id: string; label: string | null; mV: number }[] }
    | { kind: 'backlight'; brightness: number; maxBrightness: number; actualBrightness: number; writable: boolean }
    | { kind: 'network'; operstate: string; speedMbps: number | null; addresses: string[]; rxBytesPerSec: number; txBytesPerSec: number; isLoopback: boolean }
    | { kind: 'power'; capacity: number | null; status: string; energyNow: number | null; energyFull: number | null; cycleCount: number | null; type: string; chargeThreshold?: number | null }
    | { kind: 'gpu'; vendor: 'nvidia' | 'amd' | 'intel'; utilizationPct: number | null; memUsedBytes: number | null; memTotalBytes: number | null; tempC: number | null };

/** SMART 健康读数（smartctl 一次性静态信息；失败走 reason） */
export type SmartInfo =
    | { ok: true; model: string | null; tempC: number | null; powerOnHours: number | null; attributes: { name: string; raw: string; value: number | null; worst: number | null; threshold: number | null }[] }
    | { ok: false; reason: 'NO_TOOL' | 'NEED_ROOT' | 'NOT_SUPPORTED' | 'NO_DEVICE' };

/**
 * 对象写成功广播载荷（review 25 ④：system:object-write-applied 事件，
 * 跨窗口/标签页滑条进度即时同步——排除源窗口，源窗口本地乐观更新
 * 已生效；轮询仍为最终真相源）。
 * - write：背光亮度 / 充电阈值写入成功；
 * - nice：单进程 renice 成功；
 * - nice-batch：批量 nice 的成功 pids（批量滑条与其他窗口实例读数同步）。
 */
export type ObjectWriteEvent =
    | { kind: 'write'; classId: string; instanceId: string; key: string; value: number }
    | { kind: 'nice'; pid: number; nice: number }
    | { kind: 'nice-batch'; pids: number[]; nice: number };

/**
 * 后端总线名冲突诊断（portal / FileManager1 注册失败时的探测结果，
 * 主进程 backendInfo.ts 生成）：
 * - state 'outdated'：占名者版本与本进程不同（旧版常驻，建议卸载重装）；
 * - state 'noVersion'：占名者无版本属性（更旧的构建，或他应用占 fm1 名）；
 * - state 'unresponsive'：占名者无响应（僵尸占名，建议重装/重启会话总线）；
 * - state 'sameVersion'：同版本另一实例（正常常驻，无需处理）。
 */
export interface BackendConflictInfo {
  backend: 'portal' | 'fileManager1';
  busName: string;
  state: 'sameVersion' | 'outdated' | 'noVersion' | 'unresponsive';
  /** 占名者版本号（state 为 sameVersion/outdated 时有值） */
  remoteVersion?: string;
  /** 本进程版本号 */
  appVersion: string;
}

/**
 * portal 运行时诊断信息（主进程 system:get-portal-runtime-info 生成）：
 * 启动版本检查（版本不一致弹窗）与开发模式详情弹窗共用。
 * versionMismatch 仅当版本号文件存在且与当前版本不同才为 true——
 * 版本文件缺失视为「portal 未被新版安装流程安装过」（旧流程残留/
 * 不完整安装），不弹版本弹窗。
 */
export interface PortalRuntimeInfo {
  /** 是否打包版运行（开发模式时前端弹「开发者详情」单按钮弹窗） */
  isPackaged: boolean;
  /** 当前应用版本（package.json 的 version） */
  appVersion: string;
  /** portal 配置是否已安装（未安装时前端不弹版本弹窗） */
  portalInstalled: boolean;
  /** 安装脚本写入的版本号（hoshineko.version 内容；缺失为 null） */
  installedVersion: string | null;
  /** 已安装 portal 版本与当前应用版本是否不一致 */
  versionMismatch: boolean;
  /** portal 配置目录（HOSHINEKO_PORTALS_DIR 覆盖后的实际路径） */
  portalsDir: string;
  /** 版本号文件路径 */
  versionFilePath: string;
  /** 系统集成安装状态（各文件存在性） */
  integration: {
    portalConfig: boolean;
    fileManager1Service: boolean;
    portalService: boolean;
    portalsConf: boolean;
  };
  /** 本进程最近一次 D-Bus 后端注册结果；null = 尚未注册 */
  registration: { portal: boolean; fileManager1: boolean } | null;
  /** 后端总线名冲突诊断（缓存报告，未探测返回空数组） */
  conflicts: BackendConflictInfo[];
}

/** Parameters for starting a batch job on the main process. */
export interface StartJobParams {
  type: 'trash' | 'copy' | 'move' | 'delete';
  items: { src?: string; dest?: string; path?: string }[];
}

/** Progress data pushed from the main process during job execution. */
export interface JobProgress {
  jobId: string;
  /** Number of items completed so far */
  current: number;
  /** Total number of items */
  total: number;
  /** Paths that have failed so far */
  errors: string[];
}

/** Completion data pushed from the main process when a job finishes. */
export interface JobComplete {
  jobId: string;
  /** Number of items successfully processed */
  success: number;
  /** Number of items that failed */
  fail: number;
  /** All error paths collected during processing */
  errors: string[];
  /** Whether the job was cancelled by the user */
  cancelled: boolean;
}

/** Cross-window clipboard contents (held by the main process). */
export interface ClipboardData {
  files: IFile[];
  operation: 'copy' | 'cut';
}

/** 拖拽文件元数据（随活跃拖拽登记跨窗口传递） */
export interface DragFileMeta {
  path: string;
  name: string;
  isDirectory: boolean;
  trashOriginalPath?: string;
}

/** 拖拽登记 claim 结果（主进程仲裁跨窗口拖放只授予一个窗口） */
export type DragClaimResult =
  | { status: 'granted'; files: DragFileMeta[] }
  | { status: 'consumed' }
  | { status: 'none' }
  | { status: 'object' };

/** 配置加载诊断（与 electron/configStore.ts 的 ConfigStatus 同构） */
export type ConfigStatus = 'ok' | 'repaired' | 'fresh';

/** 启动配置快照（preload 顶层同步取得；服务模式 values 为空且 restricted=true） */
export interface ConfigSnapshot {
    /** 加载诊断 */
    status: ConfigStatus;
    /** 单调递增修订号（两个配置文件取最大值） */
    revision: number;
    /** 只含用户显式设置过的键（稀疏，不含默认值） */
    values: Record<string, unknown>;
    /** 非空表示由旧 localStorage 迁移而来 */
    migratedFrom?: 'localstorage';
    /** `settings` 文件是否已存在（设置已迁移/写过；`state` 先建不算） */
    settingsExists?: boolean;
    /** 服务模式占位：不可写、不下发全量键 */
    restricted?: boolean;
}

/** 单键变更广播（`config:changed` 的载荷，与 electron/configStore.ts 的 ConfigChange 同构） */
export interface ConfigChange {
    /** 被写入 / 被删除的键 */
    key: string;
    /** 写入后的值（已通过 schema 校验）；`removed` 为 true 时缺省 */
    value?: unknown;
    /** 该键已被删除（恢复默认）：订阅方应回落到自己声明的默认值 */
    removed?: boolean;
    /** 本次写入后的全局修订号（可用于丢弃乱序的旧消息） */
    revision: number;
}

/** 配置写入 / 迁移结果（与 electron/configStore.ts 的 ConfigSetResult 同构） */
export type ConfigSetResult =
    | { ok: true; revision: number }
    | {
        ok: false;
        /** 失败类别：校验拒绝 / 版本冲突 / 落盘失败 / 已迁移 / 服务模式只读 / 载荷非法 */
        code: 'INVALID_KEY' | 'INVALID_VALUE' | 'REVISION_CONFLICT' | 'WRITE_FAILED'
          | 'ALREADY_MIGRATED' | 'READ_ONLY' | 'INVALID_PAYLOAD';
        /** 出错的键（校验类错误才有） */
        key?: string;
        /** 错误描述 */
        message?: string;
        /** 当前快照（REVISION_CONFLICT 时供重读） */
        current?: ConfigSnapshot;
    };

/** 配置诊断（不含配置值） */
export interface ConfigDiagnostics {
    /** 配置目录绝对路径 */
    dir: string;
    /** 加载诊断 */
    status: ConfigStatus;
    /** 当前修订号 */
    revision: number;
    /** 各文件的显式键数量 */
    keys: { settings: number; state: number };
    /** 存在的备份文件（新→旧） */
    backups: string[];
    /** 解析/校验失败被跳过的文件 */
    badFiles: string[];
    /** 加载时被丢弃的键 */
    rejectedKeys: string[];
    /** 缺少 checksum 的文件（人工编辑过） */
    checksumMissing: string[];
    /** 上次落盘失败信息 */
    lastError?: string;
}

export interface IElectronAPI {
    /** 启动时的配置快照（只读；运行期变更订阅见 configOnChanged） */
    configSnapshot?: ConfigSnapshot;
    /** 建窗时同步迁移旧存储的结果（null/undefined = 没有可迁移的键；诊断用） */
    configLegacyMigration?: ConfigSetResult | null;
    /** 配置诊断（目录/状态/修订号/坏文件；不含配置值） */
    configDiagnostics: () => Promise<ConfigDiagnostics>;
    /** 首次升级迁移（服务模式返回 READ_ONLY） */
    configMigrate: (legacy: Record<string, unknown>) => Promise<ConfigSetResult>;
    /** 写入一个键值批次（主进程是唯一写者；服务模式返回 READ_ONLY） */
    configSet: (patch: Record<string, unknown>, expectedRevision?: number) => Promise<ConfigSetResult>;
    /** 恢复默认设置：删除所有设置类配置键（服务模式返回 READ_ONLY） */
    configResetSettings: () => Promise<ConfigSetResult>;
    // ── 插件 v1（v5.x）────────────────────────────────────────────────────
    /** 扫描插件目录并返回启停/运行状态 */
    pluginsList: () => Promise<PluginInfo[]>;
    /** 启用/停用一个插件（返回更新后的信息或错误） */
    pluginsSetEnabled: (id: string, enabled: boolean) => Promise<PluginInfo | { ok: false; error: string; code: PluginInstallErrorCode }>;
    /** 调用插件后端方法（JSON-RPC） */
    pluginsCall: (id: string, method: string, params?: unknown) => Promise<PluginCallResult>;
    /** 从目录安装插件（v1 手动安装；zip 属 v1.5） */
    pluginsInstall: (dir: string) => Promise<PluginInstallResult>;
    /** 从 zip 安装插件（P0-C 严格校验；可传 requestId 配合取消） */
    pluginsInstallZip: (zipPath: string, requestId?: string) => Promise<PluginInstallResult>;
    /** 取消进行中的 zip 安装（requestId 与安装时一致） */
    pluginsInstallCancel: (requestId: string) => Promise<{ ok: true } | { ok: false; error: string; code: PluginInstallErrorCode }>;
    /**
     * 打开插件 UI 直连通道（v1.5）：preload 经 UDS 直连插件后端自行监听的
     * `HOSHINEKO_PLUGIN_UI_SOCKET`，不经过主进程 RPC 中继。插件未实现时 reject。
     */
    pluginsOpenDirect: (id: string) => Promise<{
      call: (method: string, params?: unknown) => Promise<unknown>;
      notify: (method: string, params?: unknown) => void;
      onMessage: (callback: (method: string, params: unknown) => void) => () => void;
      close: () => void;
    }>;
    /** 订阅插件后端主动消息（plugin/ui.message） */
    onPluginUiMessage: (pluginId: string, callback: (payload: unknown) => void) => () => void;
    /** 卸载插件（删安装目录，数据目录保留） */
    pluginsUninstall: (id: string) => Promise<{ ok: boolean; error?: string }>;
    /** 读取插件自己的配置键（缺省回落 manifest 默认值） */
    pluginsConfigGet: (id: string, key: string) => Promise<PluginConfigResult>;
    /** 写插件自己的配置键（只允许 `plugins.<id>.*`） */
    pluginsConfigSet: (id: string, key: string, value: unknown) => Promise<PluginConfigResult>;
    /** 订阅插件列表/运行状态变化 */
    onPluginsChanged: (callback: (list: PluginInfo[]) => void) => () => void;
    /**
     * 订阅运行期配置变更（主进程写入成功后广播到所有窗口）。
     *
     * @returns 取消订阅函数
     */
    configOnChanged: (listener: (change: ConfigChange) => void) => () => void;
    getThemeCss: (customPath?: string) => Promise<string | null>;
    /**
     * 加载用户选择的 Matugen 主题（选择器 items 模式可选目录）：文件须为
     * 含 `--md-sys-color-*` 的 .css；选目录时只在该目录查找 `theme.css`。
     * 失败 success=false 并带 reason。
     */
    loadMatugen: (pickedPath: string) => Promise<{
      success: boolean;
      css?: string;
      path?: string;
      /** 失败原因（not-found = 目录里没有 theme.css；empty = 空文件；invalid = 无 --md-sys-color-* 颜色） */
      reason?: 'not-found' | 'empty' | 'invalid';
      error?: string;
    }>;
    /** DMS 系统主题信息（scheme / contrast / dark+light 全套角色） */
    readDmsTheme: () => Promise<{ available: boolean; scheme?: string; contrast?: number; colors?: { dark: Record<string, string>; light: Record<string, string> } }>;
    /**
     * 检测系统明暗偏好：DMS(门户) → GNOME → KDE → fallback 暗色。
     * 返回生效模式与检测来源（供「跟随系统（GNOME）」副标题显示）。
     * niri 不负责明暗主题，不参与检测链。
     */
    detectColorScheme: () => Promise<{ mode: 'dark' | 'light'; source: 'dms' | 'gnome' | 'kde' | 'fallback' }>;
    /**
     * 设置应用级明暗来源（Electron nativeTheme.themeSource，全局立即生效）：
     * 'dark'/'light' 强制模式（prefers-color-scheme 随之变化，现有主题
     * CSS 无需改动即切换）；'system' 保留兼容但渲染侧不再使用——
     * 「跟随系统」改由 detectColorScheme 检测链显式落 dark/light
     * （Chromium 在 Linux 上不读 appearance portal 的 color-scheme，
     * 'system' 会把 DMS 暗色环境判成亮色）。
     */
    setThemeSource: (source: 'dark' | 'light' | 'system') => Promise<void>;
    /**
     * 订阅系统明暗变化（跟随系统模式下主进程广播：gsettings monitor
     * 即时 + 定时兜底重检）。返回取消订阅函数。
     */
    onSystemSchemeChanged: (callback: (mode: 'dark' | 'light') => void) => () => void;
    /**
     * 订阅固定项快照变化（服务模式常驻进程监听 GUI 快照文件后广播，
     * 打开中的选择器/保存器实时跟随）。返回取消订阅函数。
     */
    onPickerPinnedDirsChanged: (callback: (dirs: PinnedDirEntry[]) => void) => () => void;
    /**
     * 订阅选择器显示偏好变化（服务模式常驻进程广播；
     * null = 快照被清，回落注入值/本地默认）。返回取消订阅函数。
     */
    onPickerViewPrefsChanged: (callback: (prefs: PickerViewPrefs | null) => void) => () => void;
    /**
     * 订阅主题快照变化（服务模式常驻进程广播，打开中的选择器/保存器
     * 实时跟随 GUI 主题；null = 快照被清/无主题，回落注入值/默认）。
     * 返回取消订阅函数。
     */
    onPickerThemeChanged: (callback: (theme: PickerThemeSnapshot | null) => void) => () => void;
    /**
     * 订阅选择器设置快照变化（确认时同步组；服务模式常驻进程广播，
     * 打开中的选择器/保存器实时跟随；null = 快照被清，回落注入值/
     * 默认）。返回取消订阅函数。
     */
    onPickerSettingsChanged: (callback: (settings: PickerSettings | null) => void) => () => void;
    /** 探测当前壁纸图片路径，失败返回 null */
    findWallpaper: () => Promise<string | null>;
    /** 用 matugen 从壁纸图片生成 M3 颜色方案 CSS；matugen 缺失时 fallback=true 且只返回种子色 */
    genWallpaperTheme: (imagePath: string, type: string, contrast: number) => Promise<{ success: boolean; css?: string; sourceColor?: string; fallback?: boolean; error?: string }>;
    listDir: (path: string) => Promise<{ data: IFile[]; actualPath: string; error?: { code: string; originalPath: string } }>;
    getParentPath: (path: string) => Promise<string>;
    getHomePath: () => Promise<string>;
    getHomeMap: () => Promise<Record<string, { username: string; uid: number }>>;
    getPlaces: () => Promise<Array<{ name: string; path: string; icon: string }>>;
    listTrash: () => Promise<IFile[]>;
    removeFromTrash: (names: string[]) => Promise<number>;
    removeTrashInfo: (names: string[]) => Promise<void>;
    emptyTrash: () => Promise<number>;
    getTrashDir: () => Promise<string>;
    copyFile: (source: string, dest: string) => Promise<boolean>;
    moveFile: (source: string, dest: string) => Promise<boolean>;
    /**
     * 修改文件/目录权限。mode 为 3 位八进制字符串（如 '755'）。
     * 失败返回结构化错误码：INVALID_PATH / INVALID_MODE。
     */
    chmodFile: (path: string, mode: string) => Promise<{ success: boolean; code?: string; error?: string }>;
    trashFile: (path: string) => Promise<boolean>;
    renameFile: (oldPath: string, newPath: string) => Promise<boolean>;
    createDirectory: (path: string) => Promise<boolean>;
    /**
     * 用系统默认程序打开文件。返回空串 = 已发起打开；'NO_HANDLER' =
     * 系统未注册该文件类型默认程序（xdg-open 会回退浏览器弹「是否保
     * 存」，调用方应弹出「打开方式」对话框）；其他非空 = 错误信息。
     */
    openPath: (path: string) => Promise<string>;
    extractFile: (path: string) => Promise<boolean>;
    /**
     * 压缩一组同目录条目为归档（zip 走 `zip -r`，tar.gz 走 `tar -czf`）。
     * 失败时返回结构化错误码：NO_TOOL（zip 未安装）/ INVALID_ARGS。
     */
    compress: (params: { paths: string[]; destPath: string; format: 'zip' | 'tar.gz' }) => Promise<{ success: boolean; code?: string; error?: string }>;
    getApps: () => Promise<{ name: string; icon: string; exec: string; desktopFile: string; }[]>;
    openWith: (exec: string, path: string, desktopFile?: string) => Promise<true | string>;
    /**
     * 手动默认打开方式规则（DefaultOpenRule 目录，按 MIME 键）。
     * get/set/delete 都以文件路径为参数，MIME 由主进程检测。
     * set/delete 返回是否成功（检测失败/参数非法返回 false）。
     */
    getOpenRule: (path: string) => Promise<{ mime: string; exec: string; desktopFile?: string; name?: string } | null>;
    setOpenRule: (path: string, exec: string, desktopFile?: string, name?: string) => Promise<boolean>;
    deleteOpenRule: (path: string) => Promise<boolean>;
    /**
     * 打开方式配置管理（按 MIME 键操作，无需文件路径）。
     * listOpenRules 返回全部用户规则（含 extensions 常见扩展名）；
     * listSystemDefaultHandlers 返回各层 mimeapps.list 合并的系统默认
     * （inode//x-scheme-handler//x-content/ 已过滤）；clearAllOpenRules
     * 返回删除条数。
     */
    listOpenRules: () => Promise<{ mime: string; exec: string; desktopFile?: string; name?: string; extensions: string[] }[]>;
    listSystemDefaultHandlers: () => Promise<{
      mime: string; desktopId: string; name: string; desktopFile: string | null; exec: string; extensions: string[];
    }[]>;
    setOpenRuleMime: (mime: string, exec: string, desktopFile?: string, name?: string) => Promise<boolean>;
    deleteOpenRuleMime: (mime: string) => Promise<boolean>;
    clearAllOpenRules: () => Promise<number>;
    /** 按 MIME 查询推荐程序（打开方式配置管理快速导入；返回空数组 = 无/非法） */
    getRecommendedAppsMime: (mime: string) => Promise<{ name: string; icon: string | null; exec: string; path: string }[]>;
    openFileDialog: () => Promise<string | null>;
    pickFile: () => Promise<string | null>;
    pickDirectory: () => Promise<string | null>;
    /**
     * 打开内置文件选择器窗口；返回选中路径数组，取消/关窗返回 null。
     * mode 为第三方程序接入时声明可选条目类型的接口：
     * - 'file'：仅文件可选
     * - 'folder'：仅文件夹可选
     * - 'files'：仅文件可选（多选语义别名，与 file 行为一致）
     * - 'items'：全部可选——文件与文件夹皆可选
     * 四种模式均支持多选（框选），调用方按需取结果。
     */
    /**
     * 打开内置文件选择器窗口；返回选中路径数组，取消/关窗返回 null。
     * 选项（mode 必填，其余可选）：filters 类型过滤器（底部下拉，
     * 缺省仅「所有文件」）、initialPath 初始目录、defaultFilterId 默认过滤。
     * 协议详见 docs/picker-api.md 与 src/types/picker.ts。
     */
    openPicker: (options: PickerConfig) => Promise<string[] | null>;
    /** 选择器窗口读取自身配置（完整 PickerConfig；普通窗口返回 null） */
    getPickerConfig: () => Promise<PickerConfig | null>;
    /** 选择器窗口回传选中结果（null = 取消），主进程随后关闭该窗口 */
    resolvePicker: (paths: string[] | null) => Promise<void>;
    readFile: (path: string) => Promise<string | null>;
    /**
     * 读取文本预览内容（预览面板用）。大小上限 512 KiB：
     * 超限返回 `{ success: false, code: 'TOO_LARGE', size }`；
     * 其他错误码：INVALID_PATH / NOT_FILE / READ_FAILED。
     */
    readPreviewText: (path: string) => Promise<{
      success: boolean;
      content?: string;
      code?: 'INVALID_PATH' | 'NOT_FILE' | 'TOO_LARGE' | 'READ_FAILED';
      size?: number;
    }>;
    /**
     * 列出归档文件内容条目（预览面板归档视图用）。
     * entries 上限 5000（超出 truncated=true）；
     * requestId 供切文件时经 cancelArchiveList 定向取消；
     * 收集满上限后主进程会提前终止列表进程——此时 total 为 null
     * （未提前终止且截断时 total 为完整总数）。
     * 错误码：INVALID_PATH / NOT_FILE / UNSUPPORTED / NO_TOOL /
     * READ_FAILED / TIMEOUT / KILLED（切换文件或取消时旧请求被终止）。
     */
    listArchive: (path: string, requestId?: string) => Promise<{
      success: boolean;
      entries?: string[];
      truncated?: boolean;
      /** 完整条目总数（截断时用；提前终止时为 null） */
      total?: number | null;
      code?: 'INVALID_PATH' | 'NOT_FILE' | 'UNSUPPORTED' | 'NO_TOOL' | 'READ_FAILED' | 'TIMEOUT' | 'KILLED';
      error?: string;
    }>;
    /** 取消指定 requestId 的归档列表（切文件时调用，杀掉后台 unzip/tar 进程组） */
    cancelArchiveList: (requestId: string) => void;
    /**
     * 读取目录属性信息（预览面板「未选中条目」时的目录属性视图，
     * **轻量**：不含 du，大小由前端另走 getDirectorySize）。
     * trash:// 映射到真实回收站 files 目录，path 返回真实路径；
     * 错误码：INVALID_PATH / NOT_DIR / READ_FAILED。
     */
    getDirInfo: (path: string) => Promise<{
      success: boolean;
      path?: string;
      mtime?: string;
      mode?: number;
      uid?: number;
      gid?: number;
      userName?: string;
      groupName?: string;
      code?: 'INVALID_PATH' | 'NOT_DIR' | 'READ_FAILED';
    }>;
    /**
     * 窗口管理器类型检测（自定义标题栏「跟随系统」模式）。
     * kind: tiling（平铺 WM：niri/hyprland/i3 等）→ 隐藏标题栏；
     * stacking（常规 DE）→ 显示；检测不到 fallback stacking。
     */
    detectWindowManager: () => Promise<{
      kind: 'tiling' | 'stacking';
      source: 'xdg_current_desktop' | 'xdg_session_desktop' | 'fallback';
      name?: string;
    }>;
    /** 默认文件管理器：查询 inode/directory 的当前默认处理程序（如 'org.gnome.Nautilus.desktop'） */
    getDirMimeHandler: () => Promise<{ success: boolean; handler: string | null }>;
    /** 设置 inode/directory 默认处理程序（'*.desktop' 白名单；设为
     *  HoshinekoFM.desktop 时先安装用户级桌面入口） */
    setDirMimeHandler: (handler: string) => Promise<{ success: boolean; error?: string }>;
    /** 清除本应用 inode/directory 默认关联（无恢复记录时的兜底）：
     *  从用户级 mimeapps.list 移除关联行，回落系统级默认 */
    clearDirMimeHandler: () => Promise<{ success: boolean; changed?: boolean; error?: string }>;
    /**
     * 一键安装系统集成（幂等脚本）：root 级经 pkexec（portal 配置 +
     * D-Bus 激活文件），用户级写实际生效的 portal 配置 preferred 项
     * （桌面专属 `<desktop>-portals.conf` 优先，其次通用 portals.conf）
     * + 重启 portal 服务。userOnly=true 仅执行用户级。
     * 错误码：NO_SCRIPT / SCRIPT_FAILED。
     */
    installSystemIntegration: (userOnly?: boolean) => Promise<{
      success: boolean;
      code?: 'NO_SCRIPT' | 'SCRIPT_FAILED';
      output: string;
      error: string;
    }>;
    /**
     * 一键卸载系统集成（幂等脚本，安装的逆操作）：root 级经 pkexec
     * 移除 portal 配置 + D-Bus 激活文件，用户级从通用/桌面专属配置
     * 移除 preferred 项（新建副本整份删除）+ 重启 portal 服务。错误码同安装。
     */
    uninstallSystemIntegration: (userOnly?: boolean) => Promise<{
      success: boolean;
      code?: 'NO_SCRIPT' | 'SCRIPT_FAILED';
      output: string;
      error: string;
    }>;
    /**
     * 一键重装系统集成（版本不一致弹窗「一键重装」按钮）：reinstall.sh
     * 把卸载 + 安装合并为单次 pkexec 授权。错误码同安装。
     */
    reinstallSystemIntegration: (userOnly?: boolean) => Promise<{
      success: boolean;
      code?: 'NO_SCRIPT' | 'SCRIPT_FAILED';
      output: string;
      error: string;
    }>;
    /**
     * portal 运行时诊断信息：启动时检查已安装 portal 版本号与当前
     * 版本是否一致（不一致弹「一键重装」弹窗），并聚合安装状态、
     * 后端注册结果与冲突报告供开发模式详情弹窗展示。
     */
    getPortalRuntimeInfo: () => Promise<PortalRuntimeInfo>;
    /**
     * 系统集成安装状态（各文件存在性；portalsConf 为内容检测：
     * 通用 portals.conf 或任一 `<desktop>-portals.conf` 是否含
     * preferred=hoshineko 项）
     */
    getSystemIntegrationStatus: () => Promise<{
      portalConfig: boolean;
      fileManager1Service: boolean;
      portalService: boolean;
      portalsConf: boolean;
    }>;
    /**
     * 后端总线名冲突报告（注册失败诊断）。无冲突（或尚未发起探测）
     * 返回空数组；设置页「系统集成」据此提示「旧版常驻/无响应」。
     */
    getBackendConflicts: () => Promise<BackendConflictInfo[]>;
    /**
     * 重启会话总线（清除僵尸占名：已死进程泄漏的总线连接随总线重建
     * 释放）。成功后主进程延迟重新注册 D-Bus 后端并作废冲突报告。
     * service = 实际重启的服务名（dbus-broker.service / dbus.service）。
     */
    restartSessionBus: () => Promise<{
      success: boolean;
      service?: string;
      output?: string;
      error?: string;
    }>;
    /**
     * 结束当前实例与所有 Hoshineko portal 常驻进程（名字桥 / 选择器 /
     * FileManager1），返回后当前实例退出。系统共享的 xdg-desktop-portal
     * 后端不受影响。
     */
    killInstanceAndPortals: () => Promise<{
      ok: boolean;
      killed: number[];
      failed: number[];
    }>;
    /** 自定义标题栏窗口控制（frameless 窗口） */
    minimizeWindow: () => Promise<void>;
    toggleMaximizeWindow: () => Promise<boolean>;
    closeWindow: () => Promise<void>;
    isWindowMaximized: () => Promise<boolean>;
    /** 新建窗口（标题栏 v 菜单项；共享同一主进程后端） */
    /** 新窗口；targetPath 为绝对目录时以其为启动路径（浏览历史为空） */
    newWindow: (targetPath?: string) => Promise<void>;
    /** 订阅最大化状态变化（标题栏 最大化/还原 图标切换） */
    onWindowMaximizeChange: (callback: (maximized: boolean) => void) => () => void;
    startDrag: (paths: string | string[], files?: DragFileMeta[], object?: boolean) => void;
    claimDragFiles: () => Promise<DragClaimResult>;
    consumeDrag: () => Promise<void>;
    onDragConsumedExternally: (callback: () => void) => () => void;
    cacheDragIcon: (name: string, pngBase64: string) => void;

    // 跨窗口剪贴板
    clipboardSet: (data: ClipboardData) => Promise<void>;
    clipboardGet: () => Promise<ClipboardData | null>;
    clipboardClear: () => Promise<void>;
    /** 读取系统剪贴板中的本地文件（text/uri-list）或图片；无内容返回 null */
    clipboardReadExternal: () => Promise<ClipboardData | null>;
    /** 把文件路径写入系统剪贴板（text/uri-list），供外部应用粘贴 */
    clipboardWriteFiles: (paths: string[]) => Promise<void>;
    onClipboardChange: (callback: (data: ClipboardData | null) => void) => () => void;
    getStartupPath: () => Promise<string | null>;
    /**
     * 确保启动器条目存在（桌面快捷方式 / 应用程序菜单条目）。
     * 主进程经 marker 实现「创建一次，删掉不补」，已存在绝不覆盖；
     * 返回 created 指示本次是否真正创建，code 为失败原因码。
     */
    ensureLauncherEntry: (kind: 'desktop' | 'appmenu') => Promise<{
      success: boolean;
      created: boolean;
      entryPath?: string;
      code?: 'WRITE_FAILED' | 'INVALID_KIND';
    }>;
    /**
     * 删除启动器条目（开关关闭并确定时调用）：删除 .desktop 并清除
     * marker（开关重新打开并确定时可再次创建）；removed 指示本次是否
     * 真正删除了文件（不存在视为成功）。
     */
    /** 启动器条目存在性查询（review 29：快捷方式设置页「创建/移除」按钮显隐） */
    getLauncherEntryStatus: () => Promise<{ desktop: boolean; appmenu: boolean }>;
    removeLauncherEntry: (kind: 'desktop' | 'appmenu') => Promise<{
      success: boolean;
      removed: boolean;
      entryPath?: string;
      code?: 'INVALID_KIND';
    }>;
    /**
     * 启动请求（路径 + 定位/属性提示）：FileManager1 ShowItems/
     * ShowItemProperties 经此让窗口打开目录后选中条目（必要时弹属性）。
     * selectFileName 为 undefined 表示无定位提示。
     */
    getStartupRequest: () => Promise<{
      startPath: string | null;
      selectFileName?: string;
      openProperties: boolean;
    }>;
    /** 应用版本号（package.json 的 version） */
    getVersion: () => Promise<string>;
    /** 用系统默认浏览器打开外部 http/https 链接 */
    openExternal: (url: string) => Promise<boolean>;
    search: (directory: string, query: string, options?: { type?: 'f' | 'd', minSize?: string, maxSize?: string, extensions?: string[], limit?: number | null, timeoutMs?: number | null }) => Promise<{
      results: IFile[];
      partial: boolean;
      cancelled: boolean;
      reason?: 'timeout' | 'cancelled';
      error?: string;
    }>;
    /** 取消当前窗口正在进行的搜索（搜索页「取消搜索」按钮） */
    cancelSearch: () => Promise<boolean>;
    /** Object Panel：枚举全部对象（按类分组，主进程短 TTL 缓存） */
    listObjects: (force?: boolean) => Promise<ObjectClassInfo[] | { timeout: true }>;
    /** Object Panel：读取对象实时读数（cpu/memory/storage；tty 走流式通道） */
    readObject: (classId: string, instanceId: string) => Promise<ObjectReading | null>;
    /** Object Panel：解析对象在文件系统中的位置（右键菜单「定位至对象位置」；
     *  传入点击时的实例快照——进程读 /proc/<pid>/exe、磁盘/分区回块设备
     *  节点、其余回枚举的 nativePath；失败按 reason 翻译提示） */
    resolveObjectLocation: (inst: ObjectInstance) => Promise<ObjectLocationResult>;
    /** Object Panel：开始读取 tty 输出流（v1 只读） */
    ttyStart: (ttyId: string) => Promise<{ ok: boolean; streamId?: number; error?: string }>;
    /** Object Panel：停止 tty 输出流 */
    ttyStop: (streamId: number) => Promise<boolean>;
    ttyOnData: (streamId: number, callback: (chunk: string) => void) => () => void;
    ttyOnError: (streamId: number, callback: (message: string) => void) => () => void;
    ttyOnClose: (streamId: number, callback: () => void) => () => void;
    /** Object Panel：终止进程（TERM/KILL 白名单；SELF/EPERM/GONE 结构化错误） */
    processSignal: (pid: number, signal: 'TERM' | 'KILL') => Promise<{ ok: boolean; error?: string }>;
    /** Object Panel：调整进程 nice（-20..19，renice） */
    processNice: (pid: number, nice: number) => Promise<{ ok: boolean; error?: string }>;
    /** Object Panel：提前授权全部特权滑条写入（任一「解锁」按钮——一次 pkexec，本会话有效，review 22 全局化） */
    privilegedAuth: () => Promise<{ ok: boolean; error?: string }>;
    /** Object Panel：撤销全部特权授权（任一「锁定」按钮——kill 通用特权助手） */
    privilegedLock: () => Promise<{ ok: boolean; error?: string }>;
    /**
     * 特权解锁态查询（review 25：主进程为唯一真相源——通用助手存活 =
     * 已解锁；新窗口/标签页挂载时拉取，跨窗口继承解锁态）
     */
    getPrivilegedState: () => Promise<{ active: boolean }>;
    /** 特权解锁态变化订阅（跨窗口解锁/锁定/助手自然退出广播，review 25） */
    onPrivilegedStateChanged: (callback: (state: { active: boolean }) => void) => () => void;
    /** 对象写成功广播订阅（跨窗口滑条进度即时同步，review 25 ④；排除源窗口） */
    onObjectWriteApplied: (callback: (event: ObjectWriteEvent) => void) => () => void;
    /** Object Panel：批量终止进程（多选；逐项聚合结果） */
    processSignalBatch: (pids: number[], signal: 'TERM' | 'KILL') => Promise<{ ok: boolean; error?: string; results?: { pid: unknown; ok: boolean; error?: string }[] }>;
    /** Object Panel：批量调整进程 nice（多选预设档；逐项聚合结果） */
    processNiceBatch: (pids: number[], nice: number) => Promise<{ ok: boolean; error?: string; results?: { pid: unknown; ok: boolean; error?: string }[] }>;
    /** Object Panel：读取性能模式（power-profiles-daemon；检测到才显示） */
    powerProfileInfo: () => Promise<{ ok: boolean; reason?: string; available?: string[]; active?: string }>;
    /** Object Panel：设置性能模式（白名单档位；EPERM 经 pkexec 回落） */
    powerProfileSet: (mode: string) => Promise<{ ok: boolean; error?: string; escalated?: boolean }>;
    /** 读取搜索历史（'file' | 'object'；~/.config/HoshinekoFM 落盘） */
    loadSearchHistory: (kind: 'file' | 'object' | 'settings') => Promise<unknown[]>;
    /** 保存搜索历史（原子写；逐条校验 + 上限 100） */
    saveSearchHistory: (kind: 'file' | 'object' | 'settings', entries: unknown[]) => Promise<{ ok: boolean; error?: string }>;
    /** Object Panel：读取块设备 SMART 健康（smartctl 一次性静态信息） */
    smartInfo: (devicePath: string) => Promise<SmartInfo>;
    /** Object Panel：白名单写（v2 仅 backlight/brightness）；EACCES 经 pkexec 回落；回传旧值供「恢复原值」 */
    writeObject: (classId: string, instanceId: string, key: string, value: number) => Promise<{ ok: boolean; error?: string; previous?: number | null; escalated?: boolean }>;
    /** Object Panel：网络接口 up/down（普通用户直接尝试，EPERM 回落 pkexec） */
    networkSet: (iface: string, up: boolean) => Promise<{ ok: boolean; error?: string; escalated?: boolean }>;
    /**
     * 系统注册文件格式枚举（按格式筛选的「添加」描述查表与「快捷添加」
     * 对话框数据源）：complete = 描述 + 扩展名 + 打开程序三样齐全。
     */
    listRegisteredMime: () => Promise<RegisteredMimeEntry[]>;
    /**
     * 计算目录总大小（后端 `du -sb`）。
     * 并发策略：同一时刻只允许一个 du——新请求到达（目录切换）会杀掉旧
     * du（旧请求以 KILLED 返回）；单次超过 10s 杀掉并返回 TIMEOUT。
     * 失败返回 `{ success: false, code }`，调用方显示「无法获取」。
     * requestId 可选：团体属性对话框生成并透传，供关闭时定向取消。
     */
    getDirectorySize: (path: string, requestId?: string) => Promise<
      | { success: true; size: number }
      | { success: false; code: 'TIMEOUT' | 'KILLED' | 'FAILED' }
    >;
    /**
     * 取消目录大小统计：杀掉仍在跑的 du（团体属性对话框关闭时调用，
     * 防止残留统计进程继续占用 CPU/IO）。requestId 定向匹配活跃 du。
     */
    cancelDirectorySize: (requestId?: string) => void;
    setIcon: (iconType: string) => Promise<void>;
    /**
     * 界面缩放：设置本窗口的整页缩放（zoom factor，范围 0.5–2.0）。
     * 对应设置「界面缩放」滑条（50%–200%）；各窗口经 config:changed
     * 同步后自行调用；初始缩放在 main.tsx 于首帧绘制前应用。
     */
    setUiZoom: (factor: number) => Promise<void>;
    exists: (path: string) => Promise<boolean>;
    existsBatch: (paths: string[]) => Promise<Record<string, boolean>>;
    getStorageUsage: () => Promise<{ total: number; used: number; free: number } | null>;
    /**
     * 批量查询路径所属文件系统的存储占用（statfs，按查询路径逐条返回；
     * 单条失败跳过）。
     */
    getStorageUsages: (paths: string[]) => Promise<Array<{ path: string; total: number; used: number; free: number }>>;
    /** 缩略图缓存占用统计（设置页「缩略图缓存」行显示；空缓存返回全 0） */
    getThumbnailCacheInfo: () => Promise<{ fileCount: number; totalBytes: number }>;
    /** 清空缩略图缓存（整目录删除后重建），返回清除前文件数与释放字节数 */
    clearThumbnailCache: () => Promise<{ removedCount: number; freedBytes: number }>;
    getDrives: () => Promise<IDrive[]>;
    getAllDevices: () => Promise<AllDevice[]>;
    /** GVfs 会话设备列表（MTP 手机 / PTP 相机，含未挂载卷） */
    getGvfsVolumes: () => Promise<GvfsVolume[]>;
    /**
     * 挂载一个未挂载的 GVfs 卷（gio mount -d），成功时返回挂载点。
     * name 用于失败后按显示名匹配新 USB 地址重试。
     * 结构化错误码：TIMEOUT / NO_SUCH_DEVICE / INVALID_DEVICE。
     */
    mountGvfs: (deviceId: string, name: string) => Promise<{ success: boolean; mountpoint?: string; code?: string; error?: string }>;
    /** 卸载一个 GVfs 会话挂载（gio mount -u） */
    unmountGvfs: (mountpoint: string) => Promise<{ success: boolean; error?: string }>;
    getMountMap: () => Promise<Record<string, { source: string; fstype: string }>>;
    mountDevice: (devicePath: string) => Promise<{ success: boolean; mountpoint?: string; error?: string; code?: string }>;
    unmountDevice: (devicePath: string) => Promise<{ success: boolean; error?: string; code?: string }>;
    ejectDevice: (devicePath: string) => Promise<{ success: boolean; error?: string; code?: string }>;
    getSymlinkTarget: (path: string) => Promise<{ isSymlink: boolean; target?: string; targetExists: boolean }>;
    checkSymlinks: (paths: string[]) => Promise<{ path: string; isSymlink: boolean; target?: string }[]>;
    realpath: (path: string) => Promise<string>;
    /**
     * 单路径 stat：大小/时间 + 权限位（mode）与属主（uid/gid + 用户名/组名）。
     * 后者供属性对话框补全侧边栏位置等最小 IFile（无 mode 时权限/所有者
     * 行显示 '-'）；虚拟路径/不存在返回 null。
     */
    stat: (path: string) => Promise<{
      isDirectory: boolean;
      size: number;
      mtime: Date;
      mode?: number;
      uid?: number;
      gid?: number;
      userName?: string;
      groupName?: string;
    } | null>;
    getRecommendedApps: (path: string) => Promise<{ name: string; icon: string | null; exec: string; path: string; }[]>;

    // 默认终端
    /** 在系统默认终端中打开目录 */
    openTerminal: (dir: string) => Promise<{ success: boolean; code?: string; error?: string }>;

    // PTY
    ptySpawn: (cwd: string) => Promise<number>;
    ptyWrite: (pid: number, data: string) => void;
    ptyResize: (pid: number, cols: number, rows: number) => void;
    ptyKill: (pid: number) => void;
    createFile: (path: string) => Promise<boolean>;
    ptyOnData: (pid: number, callback: (data: string) => void) => () => void;
    ptyOnExit: (pid: number, callback: () => void) => () => void;

    // 终端右键菜单辅助
    /** 写入系统剪贴板文本（终端「复制」） */
    ptyClipboardWrite: (text: string) => Promise<void>;
    /** 读取系统剪贴板文本（终端「粘贴」） */
    ptyClipboardRead: () => Promise<string>;
    /**
     * 导出完整终端日志到 txt（保存对话框 + 写文件）。
     * 返回 ok = 已写入成功；canceled = 用户在对话框中取消。
     */
    ptyExportLog: (content: string) => Promise<{ ok: boolean; canceled: boolean; path?: string }>;

    // File watching
    watchDirectory: (dir: string) => Promise<void>;
    unwatchDirectory: (dir: string) => Promise<void>;
    onDirChanged: (callback: (dir: string) => void) => () => void;

    // Device event push
    onDeviceChange: (callback: (devices: AllDevice[]) => void) => () => void;
    hasDeviceWatcher: () => Promise<boolean>;
    // GVfs session devices (MTP phones / PTP cameras) event push
    onGvfsChange: (callback: (volumes: GvfsVolume[]) => void) => () => void;

    // Job system (batch file operations with progress + cancel)
    startJob: (params: StartJobParams) => Promise<string>;
    cancelJob: (jobId: string) => Promise<void>;
    onJobProgress: (jobId: string, callback: (data: JobProgress) => void) => () => void;
    onJobComplete: (jobId: string, callback: (data: JobComplete) => void) => () => void;
}

declare global {
    interface Window {
        electron: IElectronAPI;
    }
}
