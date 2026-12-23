# 更新日志

## v5.2.1029 — rebasic 版本展示 / 移除关于页横幅 / 插件设置移至隐藏地址

- 版本号升至 `5.2.1029`；AppImage 产物名变为
  `HoshinekoFM-5.2.1029.AppImage` / `HoshinekoFM-5.2.1029-size.AppImage`。
- **测试阶段改为 `rebasic`**：关于页「测试阶段」显示 `rebasic`，「版本」显示
  `rebasic(1029)`（取 `package.json` 版本最后一段）；包版本仍按 5.2.x 每次修改 +1，
  AppImage 文件名、单实例预检与更新比较继续使用数字版本。规则已写入 `AGENTS.md`。
- **移除关于页横幅**：`AboutSettings` 删除 `<picture>` 节点，`assets/banner_dark.png`
  与 `assets/banner_light.png` 源文件及 `.settings-about-banner*` 样式保留并在代码旁注释说明。
- **插件设置入口隐藏**：从 `SETTINGS_CATEGORIES` 移除 `plugins` 卡片，新增隐藏分类
  `settings://plugins_legacy`（`EXTRA_SETTINGS_CATEGORIES`）；旧地址 `settings://plugins`
  不再接受，解析回落设置根页。面包屑与页面标题图标改用 `findSettingsCategory` 识别隐藏分类。
- e2e：`04`（版本/rebasic/无横幅）、`129`（隐藏入口/旧地址回落/新地址进入）、
  `103`（主页 9 张卡片）同步更新。

## v5.2.1028 — 点击分类标题清空选中

- 版本号升至 `5.2.1028`；AppImage 产物名变为
  `HoshinekoFM-5.2.1028.AppImage` / `HoshinekoFM-5.2.1028-size.AppImage`。
- 修复 `FileList.tsx` 的 `onClick` 仍把 `.file-group-header` 排除在“空白点击”
  之外的问题：有选中项时点击分类标题无反应。现在 `onClick` 只排除
  `.file-list-item`，点击分类标题与点击空白处一致清空选中；右键仍走背景菜单。
- e2e `141-group-header-boxselect.test.cjs` 的标题单击断言改为清空选中。

## v5.2.1027 — 分类标题区域可发起框选

- 版本号升至 `5.2.1027`；AppImage 产物名变为
  `HoshinekoFM-5.2.1027.AppImage` / `HoshinekoFM-5.2.1027-size.AppImage`。
- 修复 `FileList.tsx` 的 `onMouseDown` 误排除 `.file-group-header`：开启文件分类后，
  在主窗口按住分类标题拖动不会出现选框。现在只排除 `.file-list-item`，保留
  `onClick` 对分组标题的排除（单击标题不清空选中）。新增 e2e
  `141-group-header-boxselect.test.cjs`。

## v5.2.1026 — 无头 e2e runner 清理宿主环境变量

- 版本号升至 `5.2.1026`；AppImage 产物名变为
  `HoshinekoFM-5.2.1026.AppImage` / `HoshinekoFM-5.2.1026-size.AppImage`。
- `scripts/e2e/run-headless.sh` 开头 `unset ELECTRON_RUN_AS_NODE`：
  从 Electron 宿主/工具链继承 `ELECTRON_RUN_AS_NODE=1` 时，`pnpm exec electron`
  会以纯 Node 运行测试文件，harness 报
  `protocol.registerSchemesAsPrivileged` undefined，全部用例假失败。
- 已在继承该变量的真实环境验证：修复后 `129`、`134` 均通过。

## v5.2.1025 — e2e 会话环境守卫：禁止测试 display 污染真实会话

- 版本号升至 `5.2.1025`；AppImage 产物名变为
  `HoshinekoFM-5.2.1025.AppImage` / `HoshinekoFM-5.2.1025-size.AppImage`。
- **新增 `scripts/e2e/run-headless.sh`**：每次运行唯一 display 名、起停 mutter、
  单用例超时/重试、会话环境快照与恢复（退出/每个用例后校验）、按失败数返回退出码。
  `pnpm run e2e:headless` 先 build 再跑全量。
- **事故背景**：无头 mutter 创建 socket 后会调用 `set_gnome_env("WAYLAND_DISPLAY", ...)`
  （`src/wayland/meta-wayland.c`）；没有 gnome-session 时回退到 D-Bus
  `UpdateActivationEnvironment`，dbus-broker 又同步进 `systemd --user`。于是每次
  无头 e2e 都把真实会话的 `WAYLAND_DISPLAY` 改成测试值，所有 D-Bus 激活的应用
  （Telegram/Nautilus 等 `DBusActivatable=true`）从启动器打开即崩，终端启动正常。
  runner 在 mutter 就绪后立即写回快照；文档与 AGENTS 同时禁止全量环境导入。
- **install.sh**：`apply_gtk_portal_env_now` 在 `HOSHINEKO_E2E` 下直接早退，
  避免沙箱/e2e 调用在 HOME 判断失效时碰到真实 `systemd --user` 环境。

## v5.2.1024 — 评审修复：僵尸进程判死 / 权限表收口 / 插件错误码透传

- 版本号升至 `5.2.1024`；AppImage 产物名变为
  `HoshinekoFM-5.2.1024.AppImage` / `HoshinekoFM-5.2.1024-size.AppImage`。
- **僵尸进程判死**：新增 `electron/procAlive.ts`（`/proc/<pid>/status` 的 `State: Z`
  按已死亡处理），`instancePreflight.ts` 与 `portalProcesses.ts` 共用。此前启动前
  版本预检只看 `kill(pid, 0)`，旧实例已成僵尸时会白等 SIGTERM 5s + SIGKILL 2s，
  然后判定「无法终止旧实例」直接退出——用户侧表现是「新版本起不来」。
  新增单测 `scripts/tests/proc-alive.test.mjs`（伪造 procRoot 覆盖三态）。
- **权限表收口**：`KNOWN_PERMISSIONS` / `KNOWN_PERMISSION_PREFIXES` 只在
  `electron/plugins/permissions.ts` 定义，`manifest.ts` 的安装期未知权限告警改为 import。
  修复两份表漂移导致的「声明 `network`/`clipboard.read` 不告警但没人检查」与
  「声明 `dialog`/`theme` 反被当未知权限告警」；新增守护测试（两个集合必须一致）。
- **插件错误码透传**：`plugins:call` 不再把所有失败折叠成安装错误分类，插件后端返回的
  JSON-RPC `code`/`data` 原样带给渲染层（`PluginCallResult.rpcCode`/`data`），
  权限拒绝（-32001）、方法不存在（-32601）、内部错误（-32603）可区分。e2e 129 增加断言。
- **e2e 134 去盲等**：`Home` 之后的断言改为条件等待；窗口缩放段先等布局宽度真的变化
  （证明 ResizeObserver 已触发），再在覆盖「揭示重试窗口（≤4 帧）」的观察期内连续采样，
  不再依赖固定 sleep。


## v5.2.1023 — 关于页横幅更新

- 版本号升至 `5.2.1023`；AppImage 产物名变为
  `HoshinekoFM-5.2.1023.AppImage` / `HoshinekoFM-5.2.1023-size.AppImage`。
- 更新暗色/亮色关于页横幅 `assets/banner_dark.png`、`assets/banner_light.png`
  （尺寸保持 1063×250）。

## v5.2.1022 — 插件权限 broker（v2 前置）

- 版本号升至 `5.2.1022`；AppImage 产物名变为
  `HoshinekoFM-5.2.1022.AppImage` / `HoshinekoFM-5.2.1022-size.AppImage`。
- 新增 `electron/plugins/permissions.ts`：集中能力检查、审计事件、
  `PermissionDeniedError`（JSON-RPC `-32001`）。
- 策略：
  - manifest **显式声明** `permissions` 时按能力检查；`fs.watch` 接受
    `fs.read`（旧名 `fs.watch` 也可）；`host/notification.show` 需要 `notifications`。
  - 完全省略 `permissions` 的旧 manifest 仍兼容放行，并记录审计事件。
  - manifest 显式写 `permissions: []` 视为“声明无权限”，不是省略。
- 主进程默认记录拒绝日志；新增单测覆盖显式/省略/空数组、别名和错误码。
- **v2 仍未完成**：UI 隔离（WebContentsView/sandbox iframe）原型、签名/市场索引；
  本次只落地权限 broker 这一层。

## v5.2.1021 — 同 id 插件原子更新

- 版本号升至 `5.2.1021`；AppImage 产物名变为
  `HoshinekoFM-5.2.1021.AppImage` / `HoshinekoFM-5.2.1021-size.AppImage`。
- **同 id 安装改为原子更新**：staging 全部校验通过后，旧目录先 rename 为
  `.old-<id>-<uuid>`，再提升新目录；提升失败恢复旧目录，成功后清理备份。
  不会出现半更新，也不会碰 `plugins-data/<id>` 与插件配置。
- 已启用插件更新成功后自动重启后端；`PluginInfo.revision` 每次更新 +1，
  插件 UI URL 带 `v` / `rev` 参数，绕过 dynamic import 缓存并重新挂载。
- 更新失败（限额/哈希/manifest/路径等）仍保留旧版本；`exists` 不再作为
  同 id 安装的失败码（保留类型兼容旧数据）。
- 测试：归档单测改为验证 v2 更新与无 `.old-*` 残留；e2e 133 改为更新成功
  并重启 native 后端；新增 e2e 140（UI v1→v2 缓存失效 + 目录替换）。

## v5.2.1020 — 插件 dev 注册表 / 生成式热重载

- 版本号升至 `5.2.1020`；AppImage 产物名变为
  `HoshinekoFM-5.2.1020.AppImage` / `HoshinekoFM-5.2.1020-size.AppImage`。
- **CLI 新增 `link` / `unlink` / `dev` / `test`**：
  - `link` 构建并登记到 `$XDG_CONFIG_HOME/HoshinekoFM/plugins-dev.json`（可用 `--registry` 覆盖）；
  - `dev` 初始构建后监听项目源码，debounce 重建并递增 generation，Ctrl+C 移除登记；
  - `unlink` 按 id/root 移除；`test` = doctor + 构建。
- **宿主 dev 加载**：GUI 读取 dev 注册表（service 模式不加载），dev 条目按构建产物目录加载，
  带 `dev` / `devGeneration` 字段；注册表变化（watchFile）后重扫并广播。
- **热重载**：
  - UI 的模块 URL 追加 `?dev=<generation>`，绕过 dynamic import 缓存；PluginView 按新的
    `plugins` 广播重挂载。
  - generation 变化时后端停旧进程，退出后启动新进程（含 SIGKILL 兜底）。
- 新增 e2e 139（UI + 后端 generation 热重载）与 CLI link/dev、宿主 dev 注册表单测。
- **当前 MVP 语义**：dev 条目覆盖同 id 安装目录；dev 仍是完整重挂载/重启，不是 HMR；
  dev 日志聚合、dev 独立宿主、同 id 更新事务仍待后续。

## v5.2.1019 — 插件 RPC 协议正确性 / UI 消息单监听

- 版本号升至 `5.2.1019`；AppImage 产物名变为
  `HoshinekoFM-5.2.1019.AppImage` / `HoshinekoFM-5.2.1019-size.AppImage`。
- **RPC 错误语义**：新增 `RpcError`；插件方法抛出的 `code`/`data` 原样跨
  JSON-RPC 传递；普通异常归为 `-32603`，不再一律 `-32000` 且只留 message。
- **响应信封**：同时含 `result`/`error`、两者都没有的响应按协议错误拒绝；
  `undefined` result 编码为 `null`，不再产生缺 result 的非法响应。
- **id 严格性**：pending 按「数字/字符串」分键，取消 `Number()` 强转。
- **发送失败**：编码/写入失败立即 close 并拒绝 pending，不再静默等到超时。
- **preload 插件 UI 消息**：`onPluginUiMessage` 改为单 `ipcRenderer` 监听 +
  按 pluginId 分发，修复重复订阅的 MaxListeners/泄漏风险。
- 新增 `scripts/tests/plugin-rpc.test.mjs`（错误码/data、undefined result、
  字符串 id 不匹配、非法响应、断线 pending）；`test:plugins-host` 42 项通过。
- `contracts/README.md` 的 4 条已知 RPC 缺陷标记为已修复；e2e 129/131/132/133 回归通过。

## v5.2.1018 — 单实例版本弹窗本地化修复

- 版本号升至 `5.2.1018`；AppImage 产物名变为
  `HoshinekoFM-5.2.1018.AppImage` / `HoshinekoFM-5.2.1018-size.AppImage`。
- **修复预检弹窗固定显示英文**：预检在 Electron `ready` 之前执行，
  `app.getLocale()` 此时可能只返回 `en-US`。现在 `settings.locale` 为
  `auto`/缺失时，先按 GNU gettext 顺序读取 `LANGUAGE` → `LC_ALL` →
  `LC_MESSAGES` → `LANG`，再回落 `app.getLocale()`。
- 已实测系统 `LANGUAGE=zh_CN:zh` / `LC_ALL=zh_CN.UTF-8` 下，zenity 文案为
  「另一个 Hoshineko 实例仍在运行……杀死旧实例/取消」。
- 单测补充 `resolveSystemLocale` 的优先级、地区分隔符与 `C`/`POSIX` 回落。

## v5.2.1017 — 系统集成：杀死当前实例并退出

- 版本号升至 `5.2.1017`；AppImage 产物名变为
  `HoshinekoFM-5.2.1017.AppImage` / `HoshinekoFM-5.2.1017-size.AppImage`。
- 设置 → 系统集成新增「杀死当前实例并退出」按钮（带确认框）。确认后：
  - 按 `/proc` 扫描并结束本用户的 Hoshineko portal 常驻：名字桥、
    `--portal-service` / `--portal` 选择器、`--filemanager1`；
  - 不碰系统共享的 xdg-desktop-portal / gnome / gtk 后端；
  - 返回结果后当前实例走 `app.quit()` 正常落盘退出，2 秒未退则强制退出。
- 按钮用于清理卡死 portal / 残留常驻进程后重新启动应用；portal 集成配置
  本身保留，下次 FileChooser 请求会重新由 D-Bus 激活。
- 12 语言文案、设置搜索索引登记与分类计数更新；新增 e2e 138（按钮/确认框）
  与 portal 进程扫描单测。

## v5.2.1016 — 启动前单实例版本预检

- 版本号升至 `5.2.1016`；AppImage 产物名变为
  `HoshinekoFM-5.2.1016.AppImage` / `HoshinekoFM-5.2.1016-size.AppImage`。
- **新实例在请求单实例锁之前自检旧实例版本**：读 userData 下 `SingletonLock`
  得到旧 PID，再读 `/proc/<pid>/exe` 旁的 `resources/app.asar/package.json`
  （开发/解包形态回落 `/proc/<pid>/cwd/package.json`），与 `app.getVersion()` 比较。
- 版本不同时用 **zenity / kdialog / yad 系统对话框**询问（不创建窗口/后端）：
  「另一个 Hoshineko 实例仍在运行。新实例 X，旧实例 Y。」
  按钮「杀死旧实例」/「取消」。12 种语言；语言取 `settings.locale`，auto 回落系统。
- 选择杀死：SIGTERM 旧 PID，5s 后仍存活则 SIGKILL，随后新实例继续正常启动；
  选择取消：新进程直接退出，旧实例保留。
- 旧实例无需携带任何新代码即可被识别，因此解决了「旧版在跑，启动新版却在旧版上
  开窗」的首次升级场景。仍有限制：启动**更旧的二进制**时，它自身没有预检代码，
  无法拦截。
- 测试：纯文本单测（12 语言/归一化）与 e2e 137（真实主进程 + 模拟旧版本
  实例，覆盖杀死后接管与取消保留）。

## v5.2.1015 — 关于页横幅按明暗主题切换

- 版本号升至 `5.2.1015`；AppImage 产物名变为
  `HoshinekoFM-5.2.1015.AppImage` / `HoshinekoFM-5.2.1015-size.AppImage`。
- 设置 → 关于页横幅改为 `assets/banner_dark.png`（暗色）/ `assets/banner_light.png`
  （亮色），用 `<picture>` + `prefers-color-scheme` 由浏览器按当前主题选择，
  主题切换（含跟随系统）即时生效，不需要 React 重渲染。
- 图片固有尺寸更新为 1063×250，预留高度避免加载位移；e2e 04 增加暗/亮两种
  `currentSrc` 与真实宽度断言。

## v5.2.1014 — 插件版本范围通配修复 / 文件揭示用户接管

- 版本号升至 `5.2.1014`；AppImage 产物名变为
  `HoshinekoFM-5.2.1014.AppImage` / `HoshinekoFM-5.2.1014-size.AppImage`。
- **版本范围 `*` / `x`**：`wildcardUpperBound([])` 不再返回 `[1,0,0]`，单独的
  `*`/`x` 改为无上界；否则宿主 5.x 与 API 1.0.0 都会被误判不兼容。
- **比较符空格**：`>= 1.0.0` / `^ 1.0.0` / `~ 5.2` 在切 token 前压缩比较符后的
  空白，不再因为把 `>=` 单独当版本解析而拒绝。新增 `scripts/tests/plugin-compat.test.mjs`
  （`*`/`x`、带空格范围、`checkCompatibility`）。
- **文件揭示用户接管**：`FileList` 的清除监听从列表容器改挂 `window` 捕获阶段——
  键盘焦点在祖先分区、方向键/Home 由 ExplorerTab 在 window 处理，原监听收不到；
  预览分隔条也在容器外。帧内 4 次重试改为每帧读取 `revealTargetRef`，用户接管后
  立即停止补滚。e2e 134 补上选中断言，并新增「Home 后改窗口尺寸不得跳回旧目标」。
- 单测：`test:plugins-host` 32 项通过（新增 3 项兼容性测试）。

## v5.2.1013 — 插件停机兜底 / CLI 输出目录安全修复

- 版本号升至 `5.2.1013`；AppImage 产物名变为
  `HoshinekoFM-5.2.1013.AppImage` / `HoshinekoFM-5.2.1013-size.AppImage`。
- **Python SDK 信号停机死锁**：`SIGTERM`/`SIGINT` 处理器此前在主线程直接调用
  `_shutdown()` → `Event.set()`，而主线程可能正阻塞在 `_done.wait()`；Python 在
  该等待点处理信号时持有 Event 条件锁，重入 `set()` 会永久死锁。现信号处理器
  只向自管道写 1 字节，由独立线程执行唯一一次停机；新增 10 次连续 SIGTERM 回归测试。
- **宿主停用兜底**：`stopPlugin` 发送 SIGTERM 后新增 3s 宽限，仍存活则 SIGKILL 并
  记录错误，避免卡死进程导致插件无法重新启用。新增 e2e 135（忽略 shutdown/SIGTERM
  的后端 → 强制终止 → 重新启用成功）。
- **CLI `build --out` 安全**：`canOverwrite` 不再把 `readdirSync` 的 `ENOTDIR` 当成
  “可覆盖”；`--out` 指向已存在的普通文件时直接拒绝，原文件不再被重命名/删除后
  替换成构建目录。CLI 测试补充“普通文件不被覆盖”断言。

## v5.2.1012 — issue #31 修复的评审加固（揭示重试有界化 / 不再误清目标）

- 版本号升至 `5.2.1012`；AppImage 产物名变为
  `HoshinekoFM-5.2.1012.AppImage` / `HoshinekoFM-5.2.1012-size.AppImage`。
- 揭示定位的帧内补滚与尺寸变化补滚都改为**有界重试（≤4 帧）**：不再假设
  「隔两帧 AutoSizer 一定已提交新布局」，每帧从最新布局快照重新换算行号，
  命中才滚、越界一律不滚。
- 布局里暂时找不到目标（还没轮到 / 被筛掉）不再清除揭示目标——那不代表
  目标消失；只在换目录或用户自己操作（指针/滚轮/按键）时清除。
- 兜底行号只在「布局快照存在」时计算，并钳制到快照长度：不给 List 任何
  超出它 `rowCount` 的行号；快照缺失（List 未渲染）干脆不猜。
- 注释澄清 `align: 'smart'` 的真实语义：目标行完全可见时等价 `auto`
  （不滚），否则居中——即保证完整进视口，不存在「部分可见就跳过」。
- e2e 134 增加「预览确实挤压文件区」的前提自证（面板宽度 + 文件区宽度
  不超过窗口宽度、面板宽度 > 100px），并把「关掉补滚则目标完全不在视口」
  的实测结论写进用例头注释。


## v5.2.1011 — 修复「在文件管理器中显示」在网格视图 + 预览下的崩溃与错位（issue #31）

- 版本号升至 `5.2.1011`；AppImage 产物名变为
  `HoshinekoFM-5.2.1011.AppImage` / `HoshinekoFM-5.2.1011-size.AppImage`。
- **崩溃**：外部程序经 FileManager1 `ShowItems`（如 Firefox「在文件夹中显示」）打开窗口时，
  若视图为网格且文件预览开启，揭示滚动用「按 DOM 宽度重算的列数」换算行号，而列表的
  `rowCount` 仍是上一帧（宽宽度）的数量——选中条目让预览面板出现、文件区变窄，列数变多，
  重算出的行号越界，react-window 抛 `RangeError: Invalid index specified: N`，整个窗口被
  错误边界接管显示「出了点问题。」。现在行号一律取自**渲染期布局快照**（与 `rowCount`
  同源，必定在界内），两帧后的补滚也重新按最新快照换算并校验。
- **错位**：即便不抛错，列数变化后目标行位置改变，视图停在旧位置（「预览区挤压文件区，
  导致切换到了错误的位置」）。现在记住揭示目标，容器尺寸变化（预览面板出现 / 分隔条拖动 /
  窗口缩放）后按最新布局再滚一次；`align: 'smart'` 在目标已完整可见时不滚动，用户自己
  操作（指针 / 滚轮 / 按键）后立即停止跟随。
- 新增 e2e `134-showitems-grid-preview`（真实 D-Bus `ShowItems` + 网格 + 预览，300 条目；
  修复前稳定复现错误边界，修复后连续 6 次通过）。


## v5.2.1010 — 插件第二轮评审加固（提交语义 / 快照取消 / Python RPC 与认证）

- 版本号升至 `5.2.1010`；AppImage 产物名变为
  `HoshinekoFM-5.2.1010.AppImage` / `HoshinekoFM-5.2.1010-size.AppImage`。
- **提交语义**：`commitStage()` 在 `rename` 成功后即视为已提交；此后 `list()` 抛错返回 `refresh`（并保留已安装目录），toast 通知失败不再影响安装结果。补了两个故障注入测试。
- **zip 快照**：改为受控流式复制（1 MiB 块、真实字节限额、可取消），源文件用 `O_NOFOLLOW` 打开并基于句柄读取；取消发生在快照阶段也会清理临时目录。新增「取消发生在快照阶段」测试。
- **Python RPC**：非阻塞 socket + `select`，请求 deadline 覆盖「等写锁 + 发送 + 等响应」；pending 在 `finally` 清理；响应 envelope/id/error 形状校验；拒绝 NaN/Infinity；响应编码失败时回固定错误；通知改为**单一 FIFO 线程**，业务请求限 64 并发。
- **Python 认证/生命周期**：`connecting → initialized` 状态门禁（初始化前拒绝业务/事件、拒绝重复初始化、token/pluginId/协议版本严格校验）；SIGTERM/SIGINT 与 `plugin/shutdown` 共用停机路径；单键 `event/configChanged` 同步进 `ctx.config`。
- **跨语言互操作**：新增 Node `RpcPeer` ↔ Python 后端的真实 UDS 测试（初始化、激活、echo、配置单键同步、shutdown/marker）；Python 假宿主补齐「未知 host 方法报错、config.set 返回 true」。
- **错误分类**：缺失/非法 manifest 统一为 `manifest`，zlib 解压失败归为 `integrity`。
- **测试**：Node 宿主 28 + 互操作 1、Python 19、SDK 36、CLI 10；e2e 129/131/132/133 全绿。

## v5.2.1009 — 插件 P0-D：Python 参考实现 + 跨语言 fixtures + 作者指南

- 版本号升至 `5.2.1009`；AppImage 产物名变为
  `HoshinekoFM-5.2.1009.AppImage` / `HoshinekoFM-5.2.1009-size.AppImage`。
- 新增 `packages/plugin-sdk-python/`（**标准库参考实现**）：UDS + 4 字节大端帧、token 握手、
  `plugin/ping|activate|shutdown`、`event/fileChanged|configChanged`、`host/log|config|notification|fs.watch`
  与 `plugin/ui.message`；`create_server()` 返回可阻塞的 `Server`，`PluginContext` 提供与 Node SDK
  对应的上下文方法；支持有界停机与宿主断连。**不含** UI 直连与原生线程模型（文档已注明）。
- **跨语言 fixtures**：Python 测试读取与 Node SDK 相同的 `contracts/fixtures/*.json`，验证帧
  编解码、协议版本、方法表；另有一致性测试「真实 UDS + 假宿主」覆盖握手、心跳、业务方法、
  错误透传、事件、`host/*` 调用、正常停机、宿主断连、错误 token（12 例）。
- **作者文档**：新增 `docs/插件作者指南.md`（五分钟 create/build/pack/install、manifest 字段、
  Node/Python 后端、UI 约束、限额与错误码、调试与发布清单）。
- `pnpm run test:plugins` 现在同时执行 Node（36 + 10）、宿主（25）与 Python（12）测试；
  `test:plugins-python` 可单独运行（需要系统 `python3`）。

## v5.2.1008 — 插件 zip 安装使用私有快照（读取期间防替换）

- 版本号升至 `5.2.1008`；AppImage 产物名变为
  `HoshinekoFM-5.2.1008.AppImage` / `HoshinekoFM-5.2.1008-size.AppImage`。
- 安装前把 zip 复制到 `os.tmpdir()` 下的私有快照（目录 0700、文件 0600，安装结束即删）：
  中央目录解析、manifest 读取与解压都只读快照，避免安装期间源包被同步工具/用户替换导致
  「目录来自 A、数据来自 B」。复制前先做存在性/类型/大小（50 MiB）检查，失败不复制。
- 单测增至 25 例：在 `onProgress` 中直接删除源包，仍能完成安装且快照目录会被清理。

## v5.2.1007 — 插件安装错误分类（IPC `code` + 本地化提示）

- 版本号升至 `5.2.1007`；AppImage 产物名变为
  `HoshinekoFM-5.2.1007.AppImage` / `HoshinekoFM-5.2.1007-size.AppImage`。

- **安装结果带稳定错误码**：`plugins:install` / `plugins:install-zip` / `plugins:install-cancel` 失败时返回 `{ ok: false, code, error }`；`code` 覆盖 `aborted` / `timeout` / `incompatible` / `exists` / `unsafe-path` / `limit` / `integrity` / `unsupported` / `manifest` / `not-found` / `busy` / `refresh` / `io` 等，`error` 继续保留文件名/原因等细节。
- **UI 区分取消与失败**：取消安装提示「安装已取消」（info），超时/不兼容/已安装/刷新失败各有专门文案，其余走「安装失败：细节」；不再把主动取消显示成安装失败。
- **语言文件补齐**：12 个语言文件新增 5 条安装提示；顺带补上之前缺失的 `plugins_install_cancel`（zh-CT / zh-HK / zh-TW）并统一 zh-AC 的简体文案。
- **测试**：归档/安装单测 24 例（新增宿主级错误码断言：not-found / unsafe-path / limit / unsupported / integrity / manifest / incompatible / exists / aborted / timeout）；e2e 133 断言取消与未知 requestId 的 `code`；129/131/132/133 全绿。

## v5.2.1006 — 插件 P0-C 评审加固（真实字节预算 / 提交语义 / 取消与畸形归档）

- 版本号升至 `5.2.1006`；AppImage 产物名变为
  `HoshinekoFM-5.2.1006.AppImage` / `HoshinekoFM-5.2.1006-size.AppImage`。

- **目录安装改为受控异步复制**：新增 `copyPluginTree`，边读边按真实字节计数（单文件/总量/节点预算）、边算 SHA-256、逐文件响应取消；不再「先扫描再 `cpSync`」——否则扫描后文件变大可绕过限额、复制期间也无法取消。
- **staging 内 manifest 为最终权威**：目录安装复制完成后、zip 解压完成后都重新读取并严格校验 staging 的 manifest；源目录预检只用于快速失败，避免「预检 A、实际装 B」。
- **统一安装 deadline + 提交前检查取消**：zip 120 秒、目录 300 秒，覆盖复制/解压/finalize；`rename` 前再检查一次，取消后不会再提交。
- **提交与刷新分离**：`commitStage` 只有 `rename` 成功才算 committed；rename 失败保留 staging 交调用方清理，提交后刷新失败返回「已安装但刷新失败」而不是伪装成未安装。
- **畸形归档加固**：零压缩数据但声明有内容的条目写盘前拒绝；本地头 CRC/大小与中央目录不一致拒绝；数据区不得越过中央目录且不得互相重叠；中央目录/本地头出现 zip64 extra 明确拒绝；EOCD 注释里的伪签名会先做中央目录结构校验再回退到真实 EOCD；文件/目录冲突改为**逐级祖先检查**；新增文件系统节点预算（20000，含隐式目录），防止大量隐式目录放大。
- **取消 IPC 绑定窗口**：`requestId` 按窗口 + 完整 id 定位（不截断），重复 id 直接拒绝，窗口销毁时自动中止；UI 的安装状态改为窗口级，切走设置页再回来仍能取消。
- **严格 manifest 一致性**：`permissions` 超过 64 项/空串/重复、`engines.hoshineko` 空串、`contributes:null` 安装期直接拒绝；未知权限与未知图标一样只告警（审计约定）；`integrity.json` 不再接受目录路径（结尾 `/`），体积上限从 1 MiB 放宽到 4 MiB（10,000 条记录也能装下）。
- **测试**：归档/安装单测扩到 22 例（零压缩数据、本地头 CRC、祖先冲突、节点预算、伪 EOCD、进行中取消、integrity 目录路径、权限表、`copyPluginTree`）；e2e 133 增加「进行中安装可被取消」实测；129/131/132/133 全绿。

## v5.2.1005 — 插件 P0-C：严格 zip 安装（限额 / 路径 / 哈希 / 原子提升）

- 版本号升至 `5.2.1005`；AppImage 产物名变为
  `HoshinekoFM-5.2.1005.AppImage` / `HoshinekoFM-5.2.1005-size.AppImage`。

- **自研 zip 解析（新 `electron/plugins/archive.ts`）**：直接读中央目录，**写盘前**校验条目路径/类型/大小/数量；不再用 `unzip -Z1` + `unzip -d`（旧流程会在解压后才查链接）。只支持 store/deflate；明确拒绝 zip64、加密、分卷、符号链接、特殊文件、setuid/setgid、`..`/绝对路径/反斜杠/控制字符/重复规范化路径/文件与目录同名。
- **限额落地**（设计文档 §7.3）：压缩包 50 MiB、解压总量 200 MiB、单文件 100 MiB、条目 10000、路径深度 32、manifest 256 KiB、总超时 120 秒；解压按**实际写出字节**统计（声明值不可信），边写边算 CRC32 与 SHA-256。
- **integrity.json**：校验算法/路径/大小/哈希/权限与文件集合（拒绝未列出文件与缺失文件，自身不参与）；缺失时只提示「旧包未校验哈希」，不阻断旧包安装。
- **入口与权限**：manifest 引用的后端/视图入口必须存在；权限归一为普通文件 `0644`、仅声明过的 native 入口 `0755`；native 入口缺失执行位会被补上。
- **安装期严格 manifest**：贡献点 id 唯一、图标/入口格式合法、侧边栏引用有效；坏条目不再静默裁剪（目录与 zip 安装一致）。未知图标只告警（附宿主图标子集候选表，`scripts/subset-icons.py` 生成 `electron/plugins/iconAllowlist.ts`）。
- **原子提升**：先解压/复制到插件目录下的 `.staging-*`（`list()` 跳过点目录），全部校验通过后 `rename`；失败/取消删除 staging，超 1 小时的残留会在下次安装时清理。目录安装也改为同一套 staging + 校验（此前直接 `cpSync` 到正式目录）。
- **可取消**：安装链路全程 `AbortSignal`；新增 IPC `plugins:install-cancel` 与 preload `pluginsInstallCancel`，插件页 zip 安装期间按钮变为「取消安装」。
- **测试**：新增 `scripts/tests/plugin-archive.test.mjs`（13 例，`pnpm run test:plugins-host`，随 `test:plugins` 执行）与 e2e 133（正常/legacy/符号链接/坏哈希/缺入口/native 执行位/重复安装/取消通道）；e2e 129/131/132 回归通过。

## v5.2.1004 — 插件 P0-B 评审加固（SDK 生命周期 / CLI 输出安全 / UI 预设）

- 版本号升至 `5.2.1004`；AppImage 产物名变为
  `HoshinekoFM-5.2.1004.AppImage` / `HoshinekoFM-5.2.1004-size.AppImage`。

- **CLI 输出安全**：`build --out` 拒绝项目根/祖先；覆盖已有目录要求空目录或 `.hoshineko-build.json` marker（不再无条件 `rm -rf`）；唯一临时目录 + 旧产物备份/回滚；拒绝符号链接/特殊文件；`files` 不能覆盖 `ui/`、`backend/`、`manifest.json`。
- **UI 预设修正**：入口改为**动态 import 作者模块**（runtime 注入后才求值），`createContext`/`memo`/`forwardRef` 等模块级调用可用；`react` 导出改为宿主真实值（`Fragment`/`StrictMode`/`Suspense`/`Children`/`version` 不再是函数包装）；支持 `export default` 组件（含 `memo()` 返回值）；`import './x.css'` 明确构建失败。
- **SDK 生命周期/并发**：RPC dispatch 增加最终错误边界（处理完成前断连不再产生未处理拒绝）；`error.data` 不可序列化时自动丢弃；数字 id 与字符串 id 严格区分；UI 直连未认证连接不进入 `emitDirect` 广播集合且有 10s 期限；`plugin/shutdown` / SIGTERM / 宿主断连共用有界停机路径（默认 2s）且宿主断连也执行 `onShutdown`；启动失败结算 `ready`/`closed`，停止期间取消连接重试；文件/配置回调支持 async 并捕获拒绝；假宿主在「连接前崩溃/不连接」时限时失败并带输出。
- **宿主修复**：`host/config.set` 的 `event/configChanged` 只发给目标插件（此前广播会让其他插件写入错误快照）；`host/config.get` 缺失键返回 `null`（`undefined` 会丢 result）；`PluginView` 复用已有 shadow root（插件列表/状态变化导致 effect 重跑时二次 `attachShadow` 会崩）。
- **契约**：`initializeParams.config` 标明为设置项短键；`configChangedEvent` 增加 `anyOf`；`host/config.get` 缺失值为 `null`。
- **测试**：SDK 36 例、CLI 10 例；真实宿主回归 129/131/132 + CLI 产物（模块级 React API / default-only / 后端 RPC）全绿；`pack` 两次 SHA-256 仍一致。

## v5.2.1003 — 插件 P0-B：CLI 与官方 UI 运行时预设

- 版本号升至 `5.2.1003`；AppImage 产物名变为
  `HoshinekoFM-5.2.1003.AppImage` / `HoshinekoFM-5.2.1003-size.AppImage`。

- **`@hoshineko/plugin-cli`**（`packages/plugin-cli`，私有工作区包）：`hoshineko-plugin create/build/pack/doctor`。
  - `create`：`ui-backend` / `ui-only` / `backend-only` 模板；目录非空拒绝。
  - `build`：按 `hoshineko.config.mjs` 的入口映射构建 UI/后端，改写 manifest 入口，先写临时目录、全成功才提升 `dist/`。
  - `pack`：排序 + 固定 mtime + `zip -X`，产出 `integrity.json`（size/mode/sha256）、zip 与 `.sha256` 旁车；同输入 hash 可复现。
  - `doctor`：Node/esbuild/manifest/源入口/zip 工具/既有 dist 一致性。
- **官方 UI 预设（esbuild 运行时 shim）**：`react` / `react-dom/client` / `react/jsx-runtime` alias 到延迟读取宿主 `api.React`/`api.createRoot` 的垫片，自动 JSX 可用；直接打包 `@material/web`/`lit`/UI 包会构建失败（改从 `api.ui` 取），避免双实例白屏。
- 后端构建内联 `@hoshineko/plugin-sdk-node`，安装包自包含。
- 测试：CLI 6 例（create/build/pack 可复现/material-web 拒绝/doctor）；真实宿主 smoke：空目录 `create` → `build` → 启用 → React shim 挂载 → 后端 RPC 通过。

## v5.2.1002 — 插件 P0-B：后端 SDK 与假宿主

- 版本号升至 `5.2.1002`；AppImage 产物名变为
  `HoshinekoFM-5.2.1002.AppImage` / `HoshinekoFM-5.2.1002-size.AppImage`。

- **`@hoshineko/plugin-sdk-node`**（`packages/plugin-sdk-node`，私有工作区包）：`createServer({ methods, uiMethods, onActivate, onFileChanged, onConfigChanged })
  封装 UDS 连接、4 字节大端帧、token 握手、`plugin/ping` 心跳应答、`plugin/shutdown`、`host/*` 调用与 UI 直连监听；错误用 `RpcError(code,message,data)` 保留 code/data（修复宿主侧同类缺陷的对照实现）。
- **假宿主 `@hoshineko/plugin-sdk-node/testing`**：`createTestHost()` 不启 Electron 即可驱动后端（握手/激活/RPC/配置/通知/`fs.watch` → `event/fileChanged`/UI 直连/停机），样例与单元测试共用。
- **契约补齐**：`contracts/methods.json` / `protocol.json` 新增宿主实际会发的 `event/configChanged`（单键 `{key,value}` 与激活后快照 `{config}`）。
- **测试**：`node --test` 30 例（帧边界、双向 RPC、错误码/字符串 id/断线、SDK 端到端、契约漂移检查）。
- 样例 `plugin-helloworld` 后端从手写协议改为 SDK，fake-host 改为 `createTestHost`；真实宿主 smoke（启用/侧边栏/中继 RPC/直连/fileChanged）通过。

## v5.2.1001 — 插件 P0-A：公开契约 / 类型接线 / 版本门控

- 版本号升至 `5.2.1001`；AppImage 产物名变为
  `HoshinekoFM-5.2.1001.AppImage` / `HoshinekoFM-5.2.1001-size.AppImage`。

- **公开契约**：新增 `contracts/`（manifest schema、wire 协议与方法表、fixtures；标 DRAFT，已知实现差异逐条记录）。
- **类型接线**：新增 `packages/plugin-api`（`manifest`/`protocol`/`ui` 公开类型）；`PluginView` 改用公开 `PluginUiApi`，在 IPC 边界把 `unknown` 窄化为 `Json`。
- **版本门控**：新增 `electron/plugins/compat.ts`（无依赖轻量 semver）校验 `apiVersion` 与 `engines.hoshineko`；安装不兼容直接拒绝，启用/启动置 `status: 'incompatible'` 且不 spawn，`engines` 缺失放行（仅警告）；设置页新增「不兼容」状态（12 个语言文件）。
- e2e 新增 132（apiVersion/engines 不兼容、安装拒绝、缺失 engines 放行）。

## v5.2.1000 — 插件体系 v1.5

- 版本号升至 `5.2.1000`；AppImage 产物名变为
  `HoshinekoFM-5.2.1000.AppImage` / `HoshinekoFM-5.2.1000-size.AppImage`。

- **原生后端**：`manifest.backend.kind` 新增 `native`，直接启动可执行文件（同一 UDS/JSON-RPC 协议、token、心跳与崩溃退避）；启动前校验可执行位。
- **`event/fileChanged`**：后端可 `host/fs.watch` / `host/fs.unwatch`（需 `fs.read`，绝对路径 + realpath 校验，非递归）；文件变化推送给插件后端，再经 `plugin/ui.message` 到达插件 UI。
- **UI↔后端直连**：插件可选监听 `HOSHINEKO_PLUGIN_UI_SOCKET`；preload `pluginsOpenDirect` 直接连入 UDS（首帧 token），`api.backend.openDirect()` 提供 `call/notify/onMessage/close`，不经过主进程 RPC 中继。
- **zip 安装**：设置页新增「从 zip 安装」；`unzip -Z1` 校验条目，拒绝 zip-slip（绝对路径、`..`、反斜杠），支持 manifest 在根或单一顶层目录。
- e2e 新增 131（原生后端、fileChanged→UI、UI 直连 echo/推送、zip 安装与 zip-slip 拒绝）。

## v5.1.1003 — 选择器初始加载竞态修复 / 设置页焦点滚动底部裁剪

- 版本号升至 `5.1.1003`；AppImage 产物名变为
  `HoshinekoFM-5.1.1003.AppImage` / `HoshinekoFM-5.1.1003-size.AppImage`。
- **修复选择器初始目录加载覆盖用户导航**：慢盘/大目录下，默认目录的迟到
  `listDir` 结果会把用户刚点击的固定项/目录顶回默认目录。现增加目录加载
  序号守卫，用户已主动导航/搜索时初始加载整体让位，目录与搜索互相作废在途
  结果；新增 e2e 130。
- **修复设置页焦点滚动底部裁剪**：Chromium 只保证内层 focusable 可见，
  关于页 GitHub 按钮底部描边被滚动容器裁掉；focusin 后按宿主底与容器底的
  差额做最小滚动补量。关于页 banner 增加固有 width/height，减少图片解码时
  的布局位移。
- e2e 32 改为等待翻页动画结束而非固定 220ms；e2e 129 插件夹具移入仓库。

## v5.1.1002 — 关于页横幅更新

- 版本号升至 `5.1.1002`；AppImage 产物名变为
  `HoshinekoFM-5.1.1002.AppImage` / `HoshinekoFM-5.1.1002-size.AppImage`。
- 更新关于页横幅 `assets/banner.png`。

## v5.1.1001 — 配置 checksum 修复（最近访问重启丢失）

- 版本号升至 `5.1.1001`；AppImage 产物名变为
  `HoshinekoFM-5.1.1001.AppImage` / `HoshinekoFM-5.1.1001-size.AppImage`。
- **修复配置写入后重启丢失（典型为最近访问）**：checksum 直接对内存值计算，
  `Date` 被当成 `{}`，落盘却变成 ISO 字符串 → 下次启动 checksum 不匹配，
  `state.json` 被隔离并从旧备份回退。
- 现改为先做 JSON 往返再计算 checksum，信封写 `checksumVersion: 2`；
  加载兼容无该字段的旧文件（`mtime` 按旧算法还原），现有配置不会被判损坏。
- e2e 120 新增 TC-34/35；config-store 35/35 通过。

## v5.1.1000 — 关于页横幅

- 版本号升至 `5.1.1000`；AppImage 产物名变为
  `HoshinekoFM-5.1.1000.AppImage` / `HoshinekoFM-5.1.1000-size.AppImage`。
- 设置 → 关于：在页面标题与测试阶段之间新增 `assets/banner.png` 横幅（整宽、自适应、圆角）。

## v5.0.1003 — 插件体系 v1

- 版本号升至 `5.0.1003`；AppImage 产物名变为
  `HoshinekoFM-5.0.1003.AppImage` / `HoshinekoFM-5.0.1003-size.AppImage`。
- **插件 v1**：目录扫描 + manifest 校验、启用状态、JS 后端（`ELECTRON_RUN_AS_NODE` + UDS + JSON-RPC + token 握手 + 心跳 + 崩溃退避）、插件 UI 在 Shadow DOM 动态挂载。
- 贡献点：侧边栏入口、`plugin://<id>/<view>` 视图（标签页/地址栏/面包屑/键盘分区）、命令、插件设置；新增 `settings://plugins` 管理页（启停/视图/命令/设置/目录安装/卸载）。
- 配置：新增动态键 `plugins.<id>.<setting>`，插件只能读写自己的命名空间；恢复默认不受影响。
- e2e 129（新增）；全量无头 e2e 342 个检查点通过。

## v5.0.1002 — 贡献者顺序调整

- 版本号升至 `5.0.1002`；AppImage 产物名变为
  `HoshinekoFM-5.0.1002.AppImage` / `HoshinekoFM-5.0.1002-size.AppImage`。
- 关于页贡献者顺序调整为：AkiharaHoshina → Akihara Saori → sb-child → bhimio1。

## v5.0.1001 — 新增贡献者 Akihara Saori

- 版本号升至 `5.0.1001`；AppImage 产物名变为
  `HoshinekoFM-5.0.1001.AppImage` / `HoshinekoFM-5.0.1001-size.AppImage`。
- 设置 → 关于 → 贡献者新增 **Akihara Saori**（头像 `assets/saori.jpg`，
  交互与其余贡献者一致，点击打开其指定链接）。

## v5.0.1000 — 测试阶段 Anyneko (Modular Experimental)

- 版本号升至 `5.0.1000`；AppImage 产物名变为
  `HoshinekoFM-5.0.1000.AppImage` / `HoshinekoFM-5.0.1000-size.AppImage`。
- 测试阶段名称改为 **Anyneko (Modular Experimental)**（设置 → 关于 → 测试阶段）。
- 本版起代码基线为配置存储 v0 + pnpm workspace + `packages/ui` 拆包后的主线。

## v4.0.1002 — 挂载点角标跟随实心图标并做边缘适配

- 版本号升至 `4.0.1002`；AppImage 产物名变为
  `HoshinekoFM-4.0.1002.AppImage` / `HoshinekoFM-4.0.1002-size.AppImage`。
- 文件区挂载点目录右下角的 `hard_drive` 角标此前恒为描边，与实心父图标
  风格不一致；现跟随「实心图标」设置（`filled={filledIcons}`）。
- 角标**边缘适配**：偏移与字号按图标尺寸等比缩放并收在图标盒内
  （原先固定 `bottom:-1px/right:-2px`，大图标下会被 grid item 的
  `overflow:hidden` 裁切）；新增 surface 色描边
  （`paint-order: stroke fill`），与实心父图标重叠处仍可分辨。
- e2e 128（新增）：根目录真实挂载点角标在实心开关下的 filled 状态、
  非负偏移、字号下限与描边（种子走配置存储）。

## v4.0.1001 — Portal 选择器排序/分组修复

- 版本号升至 `4.0.1001`；AppImage 产物名变为
  `HoshinekoFM-4.0.1001.AppImage` / `HoshinekoFM-4.0.1001-size.AppImage`。
- **修复 Portal 选择器/保存器无法调整排序与分组**：服务模式下显示偏好由配置派生注入（`viewPrefs`），排序/分组按钮只写本地配置，显示值仍被注入值覆盖，表现为点击无反应。现与视图模式/图标大小一致增加会话覆盖（`sortBy/sortOrder/groupingOverride`），当前窗口立即重排；主窗口下次变更广播到达即清除覆盖。e2e 33 补断言。
- **Portal 选择/保存链路复核**：经真实 xdg-desktop-portal → 桥 → `--portal-service` 全链路手动验证，OpenFile 返回 `file://` URI、SaveFile 返回目标 URI（含重名冲突覆盖/自动重命名）均正常；一键重装会重启 xdg-desktop-portal 与选择器服务，重启窗口期（约数秒）内的请求会失败，属预期。

## v4.0.1000 — 侧边栏「设置 / 对象」右键菜单

- 版本号升至 `4.0.1000`；AppImage 产物名变为
  `HoshinekoFM-4.0.1000.AppImage` / `HoshinekoFM-4.0.1000-size.AppImage`。
- 侧边栏的**设置**与**对象面板**入口此前右键无反应；现与普通位置一致弹出菜单：
  **打开 / 在新标签页打开 / 在新窗口打开 / 固定到侧边栏 / 固定到仪表盘 / 属性**。
  两者为虚拟根页，无终端语义，故不提供两个「在终端中打开」条目。
- **在新标签页打开**以虚拟路径 `settings://` / `objects://` 建标签页并导航。
- **在新窗口打开**：`window:new` 与主进程 `resolveStartupPath` 增加白名单虚拟根路径，
  新窗口据此直接落到设置页/对象页（其余非绝对路径仍被拒绝）。
- **固定到侧边栏/仪表盘**：固定项写入可读名称与图标（`settings` / `widgets`），
  不再出现 `settings:` 之类的路径尾段名；已固定时菜单项切换为取消固定。
- **属性新增「作为程序执行」开关**（普通文件）：打开 = `chmod +x`（三类用户都置 x 位），关闭 = 清除三类 x 位；权限行同步更新，失败 toast 并保持原状态。目录、回收站/虚拟路径与只读预览不显示该开关。文件行右键属性改为先经 `fs:stat` 补全，外部 chmod 后重新打开属性可立即读到最新权限位；开关行文本与开关垂直居中对齐。i18n `properties.executable`（12 语言）。
- **双击可执行文件直接运行（适用于所有带执行位的文件）**：此前仅无扩展名文件与 MIME 为 ELF 的映像直接执行，`.sh` 等带扩展名的脚本即使 `chmod +x` 仍弹「打开方式」。现 `fs:open` 对任何带 X_OK 位的普通文件直接 spawn（不再看扩展名/MIME）；编辑或指定程序仍走右键「打开方式」。内核拒绝执行（ENOEXEC，如无 shebang 的文本）时回退默认打开。
- **修复侧边栏真实目录属性的权限/所有者显示 `-`**：位置菜单构造的最小 IFile 只有路径与名称，`fs:stat` 也只返回大小/时间。现 `fs:stat` 一并返回 `mode/uid/gid/userName/groupName`（passwd/group 缓存解析），属性对话框补全后正常显示权限串与「用户 : 组」。
- **属性**：虚拟路径无文件系统 stat；设置/对象面板的属性对话框改用**精简模式**——
  只显示「位置」与「类型」（类型恒为「文件夹」），不再出现大小/修改时间/权限/所有者，
  也不触发目录大小的 du 统计。
- e2e 122（新增）：两种入口的菜单结构/顺序/无终端条目、新标签页导航、
  `window:new` 参数、侧边栏固定与取消、仪表盘固定、属性对话框、
  以 `settings://` 为启动参数的新窗口落点；65/120/121 回归通过。

## v3.0.1040 — 返回按钮设置、每标签页浏览历史、新窗口/新标签页

- 版本号升至 `3.0.1040`；AppImage 产物名变为
  `HoshinekoFM-3.0.1040.AppImage` / `HoshinekoFM-3.0.1040-size.AppImage`。
- **返回按钮设置**（设置 → 文件 → 外观，多选）：`返回上级` / `撤回`，
  默认只勾选「返回上级」。**撤回按钮位于返回上级按钮左侧**；无历史时撤回置灰，
  根目录/虚拟根时返回上级置灰；隐藏的按钮仍持续记录历史。
- **每标签页浏览历史**（仅内存，关闭标签页即清空）：记录本标签页的浏览顺序，
  撤回依次返回上一页（A→B→C：撤回回 B，再回 A），虚拟页（搜索/设置/对象等）
  同样入栈，同一路径连续访问不重复入栈；新建标签页/新窗口历史为空。
- **浏览记录保存上限**（设置 → 文件 → 行为）：5–30 整数，默认 10；
  只接受合法值，非法输入不写入并在失焦/提交时回退上一个有效值；调小立即截断。
- **文件夹右键菜单**新增「在新标签页打开」「在新窗口打开」（真实目录；
  虚拟路径与仪表盘固定项不出现）：新标签页历史为空；新窗口以该目录启动。
- **修复「在新窗口打开」时标签页已建但不激活/内容空白**：
  ① `useTabs` 曾在 `setTabs` 的 updater 内调用 `setActiveTabId`（创建首标签页、
  关闭标签页两处），React 19 并发渲染下该嵌套更新可能丢失——改为用
  `tabsRef` 在 updater 外决定激活 id；
  ② 主进程启动路径解析原为异步且渲染进程可能抢先读取，现保存其 Promise，
  `get-startup-path` / `get-startup-request` 在解析完成前等待，不再返回 null。
- **撤回图标**为 Material Symbols `undo`；浏览记录上限输入框与上方下拉框同宽（210px）。
- e2e 121（新增）：多选默认值与持久化、上限校验/回退、撤回顺序与置灰、
  新标签页空历史、菜单两项与新窗口参数、上限截断、带启动路径的新窗口
  必须有激活标签页且内容可见；103/120/119/77/55/01/26/29/63/68/80/27/
  115/117/118 回归通过（顺带修正 04 中过期的分类卡数量与测试阶段名断言；
  15 标题栏用例在本次改动前后均失败，属既有环境问题）。

## v3.0.1039 — 骄傲主题迁至实验设置页；面包屑跳转菜单补设置

- 版本号升至 `3.0.1039`；AppImage 产物名变为
  `HoshinekoFM-3.0.1039.AppImage` / `HoshinekoFM-3.0.1039-size.AppImage`。
- **新增实验设置页 `settings://experimental`**：**无常规入口**——设置主页不渲染
  卡片、不登记设置搜索索引，只能经地址栏（或跳转菜单/固定项）进入。
  「骄傲主题」板块从「主题和显示」页迁到此处（选择行与文案不变）。
  因分类计数由搜索索引派生，「主题和显示」计数随之 6 → 5。
- i18n：新增 `settings.cat_experimental`（实验设置，12 语言）。
- **面包屑**：设置胶囊补右键菜单（此前右键无反应）；通用跳转菜单在
  「转到对象面板」下方新增「**转到设置**」（`breadcrumbs.go_to_settings`，
  12 语言），点击回设置根页。
- e2e 120 扩展（主页无实验卡片、地址栏进实验页、菜单顺序与跳转）、
  e2e 115 改为经地址栏进入实验页、e2e 27 断言显示页不再有骄傲行；
  103/05 回归通过。

## v3.0.1038 — 设置主页分类计数改为自动派生

- 版本号升至 `3.0.1038`；AppImage 产物名变为
  `HoshinekoFM-3.0.1038.AppImage` / `HoshinekoFM-3.0.1038-size.AppImage`。
- **缺陷**：设置主页卡片的「N 个项目」硬编码在 `SETTINGS_CATEGORIES`（注释写着
  「新增设置项时同步更新」，实际早已漂移）——「文件」显示 10（实际 12）、
  「主题和显示」显示 3（实际 6）。
- **修复**：新增 `settingsCategoryCount(catId)`，按设置搜索索引
  `SETTINGS_SEARCH_INDEX` 的行数统计，登记/删除索引即同步；非设置项分类走覆盖表
  （「关于」为信息展示页固定 2）；`SETTINGS_CATEGORIES` 删除 `count` 字段。
- **补登记「黑暗主题」到搜索索引**（`display-dark-mode`，关键词含 深色/暗色/
  亮色/明暗/跟随系统）：此前设置搜索「深色」找不到该项；行上补
  `data-settings-row` 支持深链接定位。
- 分类卡片加 `data-settings-cat` 供 e2e 定位。
- e2e 120（新增）：逐分类断言计数（导航 8 / 文件 12 / 主题和显示 6 / 搜索 4 /
  系统集成 3 / 快捷方式 2 / 语言 1 / 默认设置 1 / 关于 2）+ 搜索「深色」命中；
  103/27/05 回归通过。

## v3.0.1037 — 仪表盘固定项/最近访问图标跟随「实心图标」

- 版本号升至 `3.0.1037`；AppImage 产物名变为
  `HoshinekoFM-3.0.1037.AppImage` / `HoshinekoFM-3.0.1037-size.AppImage`。
- **缺陷**：`filledIcons` 只传给了 ExplorerTab，Dashboard 未接收——开启
  「设置 → 文件 → 外观 → 实心图标」后，仪表盘的固定项与最近访问图标仍是描边；
  标题旁的 `push_pin`/`hard_drive`/`history` 本来就写死实心，容易误以为已生效。
- **修复**：Dashboard 新增 `filledIcons` prop（ExplorerTab 透传），固定项与
  最近访问的 `<Icon>` 传 `filled={filledIcons}`；「添加」瓦片不参与。
  存储子区域的设备图标（`hard_drive`/`usb`/`smartphone`…）故意不跟随——
  它们不是文件/文件夹图标。
- e2e 119（新增）：开/关实心图标两态下，固定项与最近访问的 `md-icon[filled]`
  数量分别为全部 / 0，存储图标始终不带 filled。

## v3.0.1036 — 地址栏粘贴文件路径 + Matugen 只认 theme.css + 放宽校验

- 版本号升至 `3.0.1036`；AppImage 产物名变为
  `HoshinekoFM-3.0.1036.AppImage` / `HoshinekoFM-3.0.1036-size.AppImage`。
- **选择器/保存器地址栏粘贴完整文件路径**：此前提交文件路径会走 `listDir(文件)`,
  抛 ENOTDIR 后被兜底成父目录 + error，选择器一律提示「权限不足」且不选中文件。
  现在先 `stat`——文件则进入父目录并按模式定位：选择器选中该文件；保存器把文件名
  填入文件名输入框（**允许目标文件尚不存在**，保存本就要新建）。只有
  EACCES/EPERM 才提示权限不足。Omnibar 新增 `allowMissingPath`（保存器启用）
  跳过编辑态的存在性校验。
- **Matugen 卡语义收敛**：选文件只接受 `.css`；选目录**只找该目录下的
  `theme.css`**（不再接受 colors.json / dms-colors.json 等 JSON 转换）。
- **修复「选中正常的 theme.css 也报没找到」**：
  - 校验只要求 dark 的 `primary / surface / on-surface` 三件核心角色——单模式
    （仅 dark）theme.css 也接受，light 沿用主题默认变量；此前强制 dark+light
    都要齐全，常见 matugen 产物直接被判无效；
  - 失败原因细分并分别提示：找不到 theme.css / 文件为空 / 无 `--md-sys-color-*`
    颜色（12 语言新增 `theme.matugen_empty`，重写 `theme.matugen_not_found`
    与 `theme.matugen_invalid` 文案）；
  - 空文件不再被当成「找不到」（本机 `~/.config/matugen/theme.css` 实际就是
    0 字节，此前报错文案误导）。
- e2e 117 更新（目录只认 theme.css、empty/invalid/not-found 三种原因、单模式可接受）；
  新增 e2e 118（粘贴文件路径→父目录+选中、粘贴目录、保存器粘不存在路径→填文件名）。
  06/93/05 回归通过。

## v3.0.1035 — 壁纸卡副标题对称 + Matugen 卡改为选择配置文件

- 版本号升至 `3.0.1035`；AppImage 产物名变为
  `HoshinekoFM-3.0.1035.AppImage` / `HoshinekoFM-3.0.1035-size.AppImage`。
- **壁纸卡副标题对称**：此前只有「壁纸取色」卡在生效时显示图片路径；现在
  **谁生效谁显示路径**——自动探测生效时自动卡显示路径、图片卡恢复介绍；
  手动选图生效时图片卡显示路径、自动卡恢复介绍；切到其他主题两张都恢复介绍。
- **Matugen 卡改为选择配置文件**：介绍改为「使用 Matugen 配置文件」；点击打开
  内置选择器（`items` 模式，文件与目录都可选）。选目录时后端按
  `theme.css → colors.json → dms-colors.json → 任一可解析 *.json` 查找；
  `.css` 直接使用，颜色 `.json` 自动转成 M3 角色 CSS（兼容
  `{colors:{dark,light}}` 与 `{dark,light}`、snake_case/camelCase）。
  成功后副标题显示**实际命中的文件路径**，`ThemeConfig.matugenPath` 贯穿
  `ThemeService` 与 `theme:get-css`（缺省仍回落 `~/.config/matugen/theme.css`）。
- **失败兜底**：文件/目录里找不到可用配置、或解析后缺少 dark/light 核心角色 →
  toast「未找到可用的 Matugen 配置文件，已恢复默认主题」并把主题恢复为**预设紫色**。
- i18n：`theme.import_matugen_desc` 更新为新文案（12 语言），新增
  `theme.matugen_invalid`（12 语言）。
- e2e 117 扩展：两张壁纸卡的副标题对称、Matugen 生效显示路径/换主题恢复、
  `theme:load-matugen` 的目录命中顺序、颜色 JSON 转换、空目录/不存在/无效 JSON
  失败；并断言 Matugen 主题真实生效（`--md-sys-color-primary` 取自所选文件）。
  （测试中发现 harness 的 `theme:get-css` 手工副本未同步 customPath 参数，
  一并修复。）

## v3.0.1034 — 修复壁纸取色成功后「自定义图片取色」误亮

- 版本号升至 `3.0.1034`；AppImage 产物名变为
  `HoshinekoFM-3.0.1034.AppImage` / `HoshinekoFM-3.0.1034-size.AppImage`。
- **缺陷**：两张壁纸类大卡片（壁纸取色=自动探测 / 自定义图片取色=手动选图）
  保存的都是 `kind: 'wallpaper'`，设置页又都按 `kind === 'wallpaper'` 判定选中，
  于是任一壁纸主题生效时两张卡同时高亮。
- **修复**：`ThemeConfig` 新增 `wallpaperSource: 'auto' | 'pick'`，
  自动探测写入 `'auto'`、手动选图写入 `'pick'`；两张卡分别按来源高亮，
  旧配置无该字段视为 `'auto'`。快照白名单（main.ts sanitize / harness 副本 /
  picker 类型 / preload 内联类型）同步新增字段并校验取值，顺带删除 sanitize 中
  已废弃的 `'system'` kind。
- 特殊颜色卡新增 `data-theme-special` 标识（wallpaper-auto / wallpaper-pick /
  matugen / custom），供 e2e 定位。
- e2e 117（新增）：旧配置→自动卡、手动选图→图片卡、预设不亮特殊卡、
  matugen 只亮 Matugen 卡；并用伪造 DMS 会话壁纸跑真实「壁纸取色」流程，
  断言只亮自动卡且 `wallpaperSource=auto`。

## v3.0.1033 — 修复 Niri + DMS2 壁纸识别不到

- 版本号升至 `3.0.1033`；AppImage 产物名变为
  `HoshinekoFM-3.0.1033.AppImage` / `HoshinekoFM-3.0.1033-size.AppImage`。
- **根因**：DMS2 把壁纸从 `~/.config/DankMaterialShell/settings.json`
  （`greeterWallpaperPath`，DMS2 已删除该键）挪到了**状态目录**
  `$XDG_STATE_HOME/dms/session.json` 的 `wallpaperPath` / `monitorWallpapers`；
  DMS 又自己用 Quickshell 画壁纸，niri 配置里没有壁纸守护进程的
  `spawn-at-startup` 行。旧探测链（settings.json → niri → gsettings → 常见目录）
  在 Niri + DMS 下全部落空，`findWallpaper()` 返回 `null`。
- **修复**：探测链改为 **DMS 会话状态 → niri spawn → gsettings → 常见目录 →
  DMS 锁屏兜底**；新增 `wallpaperFromDmsSession()`，按 DMS 的
  `getMonitorWallpaper` 语义解析：`perModeWallpaper` 取当前明暗的
  `wallpaperPathLight/Dark`、`perMonitorWallpaper` 取 `monitorWallpapers[输出名]`
  （回退 `wallpaperPath`），纯色（`#RRGGBB`）/空值/失效路径自动跳过。
- **路径改为按调用读取 XDG 目录**（`XDG_CONFIG_HOME`/`XDG_STATE_HOME`/`XDG_CACHE_HOME`），
  DMS 新目录名 `dms` 优先、旧名 `DankMaterialShell` 兜底；`readDmsTheme`
  的 settings/colors 读取同步走候选链。
- **`isImageFile` 支持无扩展名图片**：扩展名不在白名单时嗅探文件头魔数
  （PNG/JPEG/GIF/WEBP/BMP/AVIF）——GNOME 的 `~/.config/background` 这类无后缀壁纸
  不再被误拒。
- e2e 116（新增）：伪造临时 XDG 状态目录覆盖共享壁纸、纯色跳过、明暗分套、
  无扩展名魔数识别、每屏壁纸失效路径回退、不存在路径不返回。
  实机验证：`findWallpaper()` 返回 DMS 当前壁纸，
  `genWallpaperTheme` 由 matugen 生成主题（seed `#383e58`）。

## v3.0.1032 — 浅色模式侧边栏选中按钮底色加深一级（通用）

- 版本号升至 `3.0.1032`；AppImage 产物名变为
  `HoshinekoFM-3.0.1032.AppImage` / `HoshinekoFM-3.0.1032-size.AppImage`。
- **问题重述**：v3.0.1031 只处理了骄傲主题的容器色；实际反馈是**浅色模式下所有
  侧边栏选中按钮**与侧边栏背景（`surface`）对比过低（截图：选中的「视频」与背景
  几乎同色），与特殊主题无关。
- **通用修复**：`.sidebar-item` 新增变量 `--sidebar-active-bg`——深色模式仍是
  `--md-sys-color-secondary-container`（不变），浅色模式为
  `color-mix(in srgb, var(--md-sys-color-on-secondary-container) 10%, var(--md-sys-color-secondary-container))`
  （加深一级）；`.sidebar-item.active` 改用它。
- 骄傲容器色复用同一变量（`--pride-mix-base: var(--sidebar-active-bg)`），
  删掉 v3.0.1031 的骄傲专属浅色覆盖，规则收敛为一处。
- e2e 115 新增：浅色模式下普通（非骄傲）选中条目底色必须比 raw
  `secondary-container` 更深（按亮度断言）。

## v3.0.1031 — 浅色模式骄傲按钮底色加深一级

- 版本号升至 `3.0.1031`；AppImage 产物名变为
  `HoshinekoFM-3.0.1031.AppImage` / `HoshinekoFM-3.0.1031-size.AppImage`。
- **浅色模式对比度修复**：骄傲容器色此前固定 24% 旗色混 `secondary-container`，
  浅色模式下与页面背景（`surface`）过近。现在混色基底改为 CSS 变量
  `--pride-mix-base`：深色模式仍是 `secondary-container`（视觉不变），浅色模式下
  改用 `color-mix(in srgb, on-secondary-container 14%, secondary-container)`
  （加深一级）。
- `buildPrideContainer` 不再写死主题色——混色基底由 CSS 按
  `prefers-color-scheme` 求值，遮罩底色与描边（都从 `--pride-container` 派生）
  自动跟随；切主题即时重算。
- e2e 115 增补：深色基底不含 `color-mix`（直取 `secondary-container`）、
  浅色基底为加深混色且与深色不同；顺手把悬停判定改成「先移开再移回」的
  重试写法（指针停在原地时 `sendInputEvent` 不产生 hover，曾偶发失败）。

## v3.0.1030 — 撤回骄傲遮罩/旗条上移

- 版本号升至 `3.0.1030`；AppImage 产物名变为
  `HoshinekoFM-3.0.1030.AppImage` / `HoshinekoFM-3.0.1030-size.AppImage`。
- 撤回 v3.0.1029 的 2px 视觉居中补偿：遮罩恢复 `top: 12px`、旗条锚点恢复
  `top: 28px`，圆形遮罩与 24px 图标盒重新同心（用户定案）。
- v3.0.1029 的设置项改名与焦点框修复保留不变。
- e2e 115 断言改回遮罩 `top: 12px`。

## v3.0.1029 — 骄傲遮罩/旗条视觉上移、设置项改名、焦点框修复

- 版本号升至 `3.0.1029`；AppImage 产物名变为
  `HoshinekoFM-3.0.1029.AppImage` / `HoshinekoFM-3.0.1029-size.AppImage`。
- **视觉居中补偿**：圆形遮罩与旗条一起上移 2px（遮罩 `top: 12px → 10px`，
  旗条锚点 `top: 28px → 26px`）——字形视觉重心偏下，几何居中看起来偏低。
- **设置项更名**：设置项「骄傲主题」→「骄傲侧边栏按钮（实验性）」，介绍改为
  「每次点击左侧栏按钮时，用所选旗帜着色当前按钮」；**分区标题保持「骄傲主题」**
  （新增独立 i18n 键 `settings.pride_section`，12 语言同步；搜索索引 section 同步）。
- **修复侧边栏 Tab 焦点框显示不全**：`.sidebar-item:focus-visible` 增加
  `outline-offset: -2px` 改为内缩绘制——骄傲条目 `overflow: hidden` 与列表容器
  裁切会把外扩描边吃掉，导致焦点框缺边。
- e2e 115 增补：设置页新名称/介绍文案、分区标题不变、遮罩 `top: 10px` 断言。

## v3.0.1028 — 骄傲遮罩描边改为「胶囊底色加深色」+ 跨性别白名单

- 版本号升至 `3.0.1028`；AppImage 产物名变为
  `HoshinekoFM-3.0.1028.AppImage` / `HoshinekoFM-3.0.1028-size.AppImage`。
- **描边规则（用户定案）**：默认取**当前胶囊底色加深一级**
  （`color-mix(in srgb, #000 14%, var(--pride-container))`，随主题/随机容器色即时重算），
  不再用旗条首色；**白名单**跨性别旗用白色
  （`.sidebar-item[data-pride-flag="transgender"]::after { border-color: #fff }`）。
- 内联变量 `--pride-ring` 与 `pridePick.ring` 随之删除——描边色完全由 CSS
  从 `--pride-container` 派生，JS 不再需要知道描边规则。
- e2e 115：跨性别描边为白、换骄傲旗后非白且 ≠ 容器底色、切主题后仍为实色。

## v3.0.1027 — 骄傲遮罩描边改回旗色 + 特殊主题代码清理

- 版本号升至 `3.0.1027`；AppImage 产物名变为
  `HoshinekoFM-3.0.1027.AppImage` / `HoshinekoFM-3.0.1027-size.AppImage`。
- **描边改回动态旗色**：撤回 v3.0.1026 的「深白浅黑」，恢复
  `2px solid var(--pride-ring)`，`--pride-ring = flag.stripes[0]`（旗条最外侧色），
  随换旗即时更新、随主题保持旗色本色。
- **特殊主题代码审查清理**（无行为变化）：
  - 删除 v3.0.1015 旗帜主题遗留的 12 语言 i18n 键 `theme.flag.transgender` /
    `theme.flag.pride`（代码中已无引用）；
  - 删除废弃样式 `.theme-color-preset--flag`；
  - `PrideFlag.accent`（代表色）字段自「随机容器色」改版后已无消费者，连同 18 条
    数据一并删除；
  - 设置搜索索引：骄傲主题行图标 `flag`（图标子集里没有，搜索结果显示方框）
    改为 `diversity_3`；主题入口行的搜索关键词去掉 `旗帜/骄傲/pride/transgender`
    等旗帜主题遗留词；
  - `Sidebar` 内骄傲样式判定抽成 `prideApplied(key)`（`prideAttrs` 与补掷 effect
    共用一份条件）；`pridePick.accent` 收紧为非空字符串；补掷 effect 的 DOM 选择器
    简化为 `[data-pride-key]`；
  - 更新过时注释（18px 方块 / 两个自定义属性 → 旗条 + 遮罩 + 描边）。
- e2e 115 断言改为：描边 ≥2px 且为当前旗最外侧色（跨性别 #5BCEFA、换骄傲旗后
  #E40303）、随明暗主题不变；27/103/05 回归通过。

## v3.0.1026 — 骄傲圆形遮罩描边加粗并跟随明暗主题

- 版本号升至 `3.0.1026`；AppImage 产物名变为
  `HoshinekoFM-3.0.1026.AppImage` / `HoshinekoFM-3.0.1026-size.AppImage`。
- 描边由 1.5px 加粗到 **2px**；颜色改为跟随主题明暗：**深色主题白色、浅色主题黑色**
  （默认 `#fff`，`@media (prefers-color-scheme: light)` 覆盖为 `#000`，与主题 CSS
  的明暗约定一致；内联变量 `--pride-ring` 与 `pridePick.ring` 一并删除）。
- e2e 115 断言改为：描边 ≥ 2px、深色下为白、切浅色后为黑。

## v3.0.1025 — 骄傲圆形遮罩固定单一状态 + 旗色细描边

- 版本号升至 `3.0.1025`；AppImage 产物名变为
  `HoshinekoFM-3.0.1025.AppImage` / `HoshinekoFM-3.0.1025-size.AppImage`。
- **遮罩只有一种状态**：删除 `:hover::after` 规则——此前悬停时遮罩改用
  `surface-container-highest` 提亮，与常态形成两种颜色；现在无论鼠标是否悬停，
  遮罩始终是按钮底色浅一级（`color-mix(in srgb, #fff 14%, var(--pride-container))`）。
- **遮罩加 1.5px 细描边**（v3.0.1026 改为 2px 明暗黑白）：颜色取旗条最上方（最外侧）那条旗色，
  `prideAttrs` 新增内联变量 `--pride-ring`（= `flag.stripes[0]`），
  `::after` 用 `border: 1.5px solid var(--pride-ring)` + `box-sizing: border-box`
  （不改变 32px 外径；设备像素比 1 下渲染为 1px）。
- e2e 115 增补：描边宽度 > 0 且颜色为实色、`matches(':hover')` 成立时遮罩底色不变。

## v3.0.1024 — 骄傲旗条对准圆心 + 冷启动/新窗口自动着色

- 版本号升至 `3.0.1024`；AppImage 产物名变为
  `HoshinekoFM-3.0.1024.AppImage` / `HoshinekoFM-3.0.1024-size.AppImage`。
- **旗条中线精确穿过圆形遮罩中心**：`::before` 改为以图标圆心为锚点
  （`left/top: 28px` + `transform: translate(-50%, -50%) rotate(45deg)`，
  `transform-origin: center`）。之前用 `rotate(45deg) translateY(-50%)` 的写法，
  transform 先平移后旋转，位移实际变成垂直偏移，旗条整体偏到圆盘下方。
- **冷启动 / 新窗口 / 任意导航都会自动着色**：此前只有点击侧边栏条目才掷色，
  开机、新建窗口、地址栏/后退/标签切换后激活条目没有骄傲样式。现在
  `prideAttrs` 给激活条目始终挂 `data-pride-key`，一个 `[currentPath, prideAccent]`
  effect 在路径或旗帜变化后从 DOM 找到激活条目，若尚未掷色或旗已更换就补掷一次；
  点击条目时 `goWithPride` 已同步掷色，effect 检测到 key/旗一致直接跳过，不会双掷。
- e2e 115 增补：新建窗口（落点主页）不点侧边栏即应有骄傲样式。

## v3.0.1023 — 骄傲旗标加图标圆形遮罩 + 旗条居中于图标

- 版本号升至 `3.0.1023`；AppImage 产物名变为
  `HoshinekoFM-3.0.1023.AppImage` / `HoshinekoFM-3.0.1023-size.AppImage`。
- **图标不再被旗标穿过**：新增 `::after` 32px 圆形遮罩（居中于 24px 图标，
  `left/top: 12px` 对应条目 `padding-left: 16px`，圆心 (28,28) 与图标盒中心重合），
  层级为 **图标(2) > 遮罩(1) > 旗标(0) > 胶囊底色**
  （`.sidebar-item[data-pride-flag] > *` 由 z-index 1 提到 2）。
- 遮罩色 = 当前按钮底色**浅一级**：`color-mix(in srgb, #fff 14%, var(--pride-container))`；
  悬停时条目底色被 `surface-container-highest` 覆盖，遮罩同步改用该色提亮
  （`:hover::after` 规则）。
- **旗条改为穿过图标圆心**：`::before` 去掉 `translateY(-50%)`（意图是让中线过圆心，
  但 transform 先平移后旋转使位移变成垂直偏移，实际仍偏心——v3.0.1024 改为锚定
  圆心后修正）。
- 收起（图标轨道）态与旗标一起隐藏遮罩——没有条纹穿过图标，无需遮罩，容器色保留。
- e2e 115 增补：遮罩存在且 `z-index=1`、颜色与容器色不同、收起态隐藏。

## v3.0.1022 — 骄傲旗标改为斜向长条延伸到边界

- 版本号升至 `3.0.1022`；AppImage 产物名变为
  `HoshinekoFM-3.0.1022.AppImage` / `HoshinekoFM-3.0.1022-size.AppImage`。
- **旗标不再是左上角小方块**：`::before` 从 22×22 旋转方块改为 96×22 的斜向长条
  （`transform-origin: 0 0` + `rotate(45deg)`），从左上角发出沿 45° 向右下延伸，
  被胶囊的 `overflow: hidden` + 28px 圆角裁切到边界为止——形成「从左上角斜切到
  底边」的彩带；文字区仍保持干净，色带只从图标下方掠过。
- **条纹方向随之旋转 90°**：`buildPrideBand` 渐变改为 `to bottom`，每条旗色沿长条
  短轴排列——旋转 45° 后每条旗色成为一条**平行于斜向延伸方向**的长斜纹（上一版
  是垂直于延伸方向的横纹，视觉上"旗条方向反了"）。
- e2e 115 不变：仍断言硬边色标数 ≥ 10（5 条纹 ×2）、随机/不重复、换旗即时刷新、
  明暗切换只重算容器色。

## v3.0.1021 — 骄傲主题：随机容器色 + 左上角斜向旗标

- 版本号升至 `3.0.1021`；AppImage 产物名变为
  `HoshinekoFM-3.0.1021.AppImage` / `HoshinekoFM-3.0.1021-size.AppImage`。
- **容器色改为每次切换随机**：激活左侧栏条目时从该旗色库随机取一色（相邻两次
  不同色，换旗后重置基准），24% 混进 `secondary-container`；文字仍用
  `on-secondary-container`，随机不影响对比度。
- **左上角斜向旗标**：22px 小方块旋转 45°，内部全饱和**硬边**条纹（不插值、
  不模糊），随胶囊圆角裁切；收起（图标轨道）态不显示旗标，只保留容器色。
- **设置更改即时刷新**：换旗后就地给当前着色条目重掷一次，不必再点侧边栏。
- 颜色仍由 CSS 变量求值：切明暗主题时容器色即时重算，旗标保持旗色本色。
- e2e 115 重写：随机色取自色库、相邻两次不同色、换旗即时刷新、切主题容器色
  重算且旗标不变、收起态旗标隐藏、设为「无」、旧子页归一。

## v3.0.1020 — 骄傲主题改为「容器色 + 左侧旗条」（方案 A+C）

- 版本号升至 `3.0.1020`；AppImage 产物名变为
  `HoshinekoFM-3.0.1020.AppImage` / `HoshinekoFM-3.0.1020-size.AppImage`。
- **底色不再整条染色**：当前激活条目用旗的**代表色**按 24% 混进 M3 的
  `secondary-container`（容器语义 + `on-secondary-container` 文字，对比度安全），
  不再有斜向渐变那种油污感。
- **左侧悬浮圆角旗条**：4px 宽、上下各内缩 8px 的竖向全饱和硬边条纹，完整呈现
  整面旗；收起（图标轨道）态不显示旗条，只保留容器色。
- 每面旗新增 `accent` 代表色字段（避免用旗首色时骄傲旗把条目染成红色错误态）。
- 所有颜色仍由 CSS 变量求值 → 明暗主题切换即时刷新。
- e2e 115 更新：旗条色带数量、重复/跨条目一致、切主题后容器色重算且旗条不变、
  收起态旗条隐藏、设为「无」、旧子页归一。

## v3.0.1019 — 骄傲主题：取消随机强调，改为确定的硬边条纹

- 版本号升至 `3.0.1019`；AppImage 产物名变为
  `HoshinekoFM-3.0.1019.AppImage` / `HoshinekoFM-3.0.1019-size.AppImage`。
- **删除随机强调色**：不再随机抽一条旗色加亮，当前条目固定渲染整面旗的
  等高条纹（每条约 16% 混 surface-container）。同一旗帜下任何条目、任何
  次数点击，底纹完全一致（渲染确定）。
- 条纹改为**硬边**（相邻色标取相同百分比），不再有插值出来的模糊过渡。
- 条目标记由 `data-pride-color`（随机色）改为 `data-pride-flag`（旗帜 id）。
- e2e 115 重写：硬边色带数量、重复点击底纹一致、不同条目底纹一致、
  切明暗主题后底纹与文字色必须重算、收起态、设为「无」、旧子页归一。

## v3.0.1018 — 骄傲主题改用整面旗条纹；修复切主题不刷新；补亮色回退

- 版本号升至 `3.0.1018`；AppImage 产物名变为
  `HoshinekoFM-3.0.1018.AppImage` / `HoshinekoFM-3.0.1018-size.AppImage`。
- **骄傲底色改为「整面旗条纹」**：当前激活条目用 `::before` 铺满旗帜全部条纹
  （每条 16% `color-mix` 进 `surface-container`，随机选中的那条 32%），多色
  同时出现，暗色下也能认出是旗帜；随机强调规则不变（相邻两次不同色）。
- **修复切明暗主题时骄傲按钮不刷新**：旧实现把混色后的 rgb 内联写死，主题
  切换后不变；现在颜色全部由 CSS 变量 + `color-mix` 求值，明暗切换即时重算，
  文字色也回归主题的 `on-secondary-container`（不再需要 JS 算黑/白）。
- **补齐亮色回退**：`fallback.css` 此前只有暗色一套，未设置主题且无 matugen
  配置时切换亮色整体无变化；现补 M3 基线亮色（与暗色一一对应）。
- e2e 115 增加：整面旗 5 条色带、切亮/切暗后底纹必须重算、文字色随主题变化。

## v3.0.1017 — 骄傲主题：相邻两次不得同色 + 图标修正

- 版本号升至 `3.0.1017`；AppImage 产物名变为
  `HoshinekoFM-3.0.1017.AppImage` / `HoshinekoFM-3.0.1017-size.AppImage`。
- **去重规则**：不再纯随机——新颜色必须与**上一次**用过的旗色不同（重复点同
  一条目、或切到另一条目都适用）；换一面旗后重置去重基准。单色库除外。
- **图标**：设置行图标由 `flag` 改为 `diversity_3`（Material Symbols 无
  `rainbow`；`diversity_3` 是社区通用的多元/骄傲语义图标），并重新生成图标
  子集。

## v3.0.1016 — 骄傲主题改为侧边栏随机旗色

- 版本号升至 `3.0.1016`；AppImage 产物名变为
  `HoshinekoFM-3.0.1016.AppImage` / `HoshinekoFM-3.0.1016-size.AppImage`。
- **推翻 v3.0.1015 的整页旗帜主题**：旗帜不再出现在「预设颜色」里，`kind:'flag'`
  主题连同 `flagToCss` / `THEME_FLAGS` 一并删除。
- **新增「骄傲主题」设置**（主题和显示页，特殊颜色下方）：下拉选择
  `无 / 跨性别者骄傲 / 骄傲 / 女同性恋 / 双性恋 / 泛性恋 / 无性恋 / 无浪漫 /
  非二元 / 性别流动 / 性别酷儿 / 无性别 / 间性 / 全性恋 / 多性恋 / 半男孩 /
  半女孩 / 双性别 / 多爱`，共 18 面旗。
- **效果**：每次激活左侧栏条目（点击/键盘，含重复点当前项），把该旗色库中的
  颜色**随机**混入当前条目底色（26% 混 surface，明暗主题自适应弱化），并按
  混色后的相对亮度自动选黑/白文字；**只有当前条目带色，切走即复原**；
  颜色仅会话内有效，设置项持久化；收起（图标轨道）态同样生效。
  侧边栏以外的界面完全按用户主题渲染。
- **特殊颜色卡片**改为与设置主页分类卡一致的尺寸（`auto-fill minmax(180px)`、
  16px 内边距/圆角、统一最小高度）。
- e2e 115 重写（旗帜选项、随机色取自色库、切走复原、收起态、设为「无」、
  旧子页链接归一）；27/103/05 回归通过。

## v3.0.1015 — 主题改版：合并显示页、Pride 旗帜、特殊颜色重做

- 版本号升至 `3.0.1015`；AppImage 产物名变为
  `HoshinekoFM-3.0.1015.AppImage` / `HoshinekoFM-3.0.1015-size.AppImage`。
- **主题并入显示页**：删除 `settings://display/theme` 二级页，主题内容放到
  `settings://display` 最上方（带「主题」分区标题）。旧链接自动归一为
  `settings://display`，固定项/搜索历史继续可用。
- **新增两面旗帜主题**：跨性别者骄傲（`#5BCEFA` / `#F5A9B8`，白色走中性色）、
  骄傲（六色旗，取紫 / 绿 / 红作强调色）。预设网格用横向条纹完整展示旗帜；
  主题由三色色调梯 + 白色中性色生成，对比度沿用 M3。
- **特殊颜色重做**：删除「系统主题」（含 `ThemeKind` / 相关 IPC 分支 / DMS
  兜底），改为 4 张大卡片：壁纸取色、自定义图片取色、Matugen 主题、
  自定义颜色。「选择壁纸」→「自定义图片取色」（选择自定义图片文件取色生成
  主题）；「导入 Matugen 主题」→「Matugen 主题」（使用 Matugen 默认目录下的
  配置文件）；原按钮行移除。
- e2e 115 新增（旗帜应用/持久化、4 卡、系统主题已移除、旧子页归一）；
  05/27/103 按同页语义更新。

## v3.0.1014 — 修复「拖拽文件行为」图标异常

- 版本号升至 `3.0.1014`；AppImage 产物名变为
  `HoshinekoFM-3.0.1014.AppImage` / `HoshinekoFM-3.0.1014-size.AppImage`。
- **根因**：新设置行使用的 `drag_pan` 图标不在打包时的图标子集字体里
  （子集靠扫描源码生成，新增图标必须重跑 `npm run icons:subset`），
  页面上把连字名当普通文字渲染，显示成 `drag_pan` 字样。
- **修复**：重新生成图标子集（5227 KB → 189 KB，命中连字 211，含 `drag_pan`），
  重新打包。

## v3.0.1013 — 新增设置「拖拽文件行为」

- 版本号升至 `3.0.1013`；AppImage 产物名变为
  `HoshinekoFM-3.0.1013.AppImage` / `HoshinekoFM-3.0.1013-size.AppImage`。
- **设置 → 文件 → 行为**新增「拖拽文件行为」（右侧下拉）：每次询问（默认）/
  复制 / 移动。管应用内拖动文件到文件夹时执行什么操作，**跨应用拖放不受影响**。
- 「复制」「移动」下不再弹「移动/复制」询问，直接执行；**Shift 不再改变动作**
  （可预测优先）。
- 回收站条目拖出仍是「还原」，保留独立确认框，不受此设置影响。
- 已登记设置搜索索引（`files-drag-action`），恢复默认设置会回到「每次询问」。
- e2e 114：复制（源保留）/ 移动（源消失）/ 每次询问（弹窗）+ 设置页下拉 UI 校验。

## v3.0.1012 — Places 滚轮翻页不再区分设备（修复光滑滚轮一格不翻页）

- 版本号升至 `3.0.1012`；AppImage 产物名变为
  `HoshinekoFM-3.0.1012.AppImage` / `HoshinekoFM-3.0.1012-size.AppImage`。
- **根因**：旧判定要求 `deltaY` 是 100/120 的整数倍才算鼠标滚轮，其余按触控板
  处理并只读 `deltaX`。光滑滚轮（罗技 M720 等）把一格拆成多帧 15/30（整格
  合计 120），于是被判成触控板 → 取 `deltaX = 0` → 事件在进入累积器前被丢弃，
  单格永不翻页。
- **实测数据**（M720）：一格 = 5～13 帧、每帧 15/30、合计 120，起手 33ms；
  格间静默 ~327ms；单格后有一段 41ms 处开始的「滑行尾」（再 ~120）；快滚是
  一整条 30→330→30 的连续流（8ms/帧）。
- **修复**（用户定案 A：竖向滚动一律翻页，鼠标/触控板一致）：
  - 取消设备判定，取事件主轴（`|dy| >= |dx|` 为竖向），对角手势不双计；
  - 竖向按 100px/格累积、横向按 48px 累积，翻页后清零并进入 `300/sens` ms
    冷却——冷却正好吸收单格的滑行尾，保证一格只翻一页；
  - 主轴切换或空档 > 800ms 时清零累积，避免零散小滚动凑成一格。
- e2e 111 新增：一格拆成 4×30 必须翻一页；单格 + 滑行尾只翻一页。

## v3.0.1011 — 修复首次激活时选择器窗口不出现

- 版本号升至 `3.0.1011`；AppImage 产物名变为
  `HoshinekoFM-3.0.1011.AppImage` / `HoshinekoFM-3.0.1011-size.AppImage`。
- **根因一（导出晚于抢名）**：后端先 `requestName` 再 `bus.export`——dbus-daemon
  在名字出现的那一刻就把排队的调用投递过来，此时对象还没导出，调用方拿到
  `UnknownMethod`（日志 `Backend call failed: ... does not exist`），表现为
  「第一次弹不出来，第二次正常」。改为**先导出、再抢名字**（portal 与
  FileManager1 两处）。
- **根因二（ready 之前建窗）**：服务模式在 `app.whenReady()` 之前就注册后端，
  首个请求可能在 ready 前到达，Electron 此时 `new BrowserWindow` 会抛——被
  picker 层当成「用户取消」。窗口工厂现在先 `await app.whenReady()` 再建窗；
  FileManager1 的 `openWindowRef` 补 `.catch()`，不再产生未处理拒绝。
- **桥侧兜底**：转发遇到 `UnknownMethod` / `UnknownObject` / `ServiceUnknown` /
  `NameHasNoOwner` 等瞬时错误时重试（20 × 50ms），覆盖后端冷启动（AppImage
  挂载 + Electron 起来）的窗口。

## v3.0.1010 — Portal 名字持有桥（根治冷激活卡死）

- 版本号升至 `3.0.1010`；AppImage 产物名变为
  `HoshinekoFM-3.0.1010.AppImage` / `HoshinekoFM-3.0.1010-size.AppImage`。
- **根因**（实测）：宿主 portal 冷激活 `--portal` 进程时，Electron 启动期的
  Chromium 会**同步**查询门户 Settings（明暗），而宿主又在等本进程持有
  FileChooser 实现者名字——三方互等 25 秒（GLib 默认 D-Bus 调用超时），
  随后 xdg-desktop-portal 丢弃 FileChooser 接口且**不再重建**，本次会话内
  所有应用的文件对话框失效。最小 Electron 主进程实测：JS 143ms 启动、
  `READY` 25328ms；期间 `dbus-next` 的连接与 `requestName` 回包全部冻结，
  所以「提前到 ready 之前注册」并不能解环（v3.0.1009 的方案只对门户已在线
  的情形有效）。
- **修复**：新增 `hoshineko-portal-bridge`——由 `.service` 以
  `ELECTRON_RUN_AS_NODE=1` 运行的纯 Node 桥（不启动 Chromium）持有对外总线名
  `org.freedesktop.impl.portal.desktop.hoshineko`，真正的选择器后端退到内部
  名字 `org.hoshineko.portal.picker`（`--portal-service`），桥把
  OpenFile/SaveFile/SaveFiles 原样转发。桥 60ms 抢到名字，实测门户重启后
  FileChooser **9ms** 就绪。
- 桥空闲 60 秒（无在途请求）自行退出并释放名字，下次调用由 D-Bus 按需再
  激活；安装/卸载脚本会一并清理旧常驻（含 `portal-bridge.cjs`）。
- 桥为单文件构建产物（esbuild 打包，含 `dbus-next`），运行不依赖系统 node
  或 node_modules。

## v3.0.1009 — 修复安装导致 Portal 完全失效（SIGBUS）

- 版本号升至 `3.0.1009`；AppImage 产物名变为
  `HoshinekoFM-3.0.1009.AppImage` / `HoshinekoFM-3.0.1009-size.AppImage`。
- **根因**：安装脚本用 `install`/`cp` 直接覆盖 `/usr/local/bin/HoshinekoFM`
  会截断原 inode；正在运行的 AppImage 进程或安装瞬间被 D-Bus 激活的
  portal 后端 mmap 到被截断的文件立刻 **SIGBUS**，xdg-desktop-portal 日志
  报 `Activated service ... received signal 7`，随后 FileChooser 接口整体
  消失——所有应用的文件选择器失效。
- **修复**：全部安装改为同目录临时文件 + rename 的原子替换（源与目标相同
  时跳过重写）；portal 重启后主动检查 `FileChooser` 接口，失败时给出
  `reset-failed` + `restart` 的修复命令。
- **修复启动期环（portal 卡死）**：宿主 portal 激活 `--portal` 服务时在等
  本进程持有 impl 总线名，而注册点原在 `app.whenReady()` 里——ready 又要等
  Chromium 启动期向同一个宿主 portal 发出的 Settings 查询，三方互等，25 秒
  后 `Failed to create file chooser proxy`，FileChooser 接口整体消失。
  现在服务模式（`--portal` / `--filemanager1`）在 `app.whenReady()` **之前**
  完成 D-Bus 后端注册（`dbus-next` 不依赖 Electron ready）。**加超时不能解决
  这类问题**，只会把「卡死」变成「更快失败」。
- **注意（2026-10-28 实测补充）**：提前注册只在门户已在线时有效（424ms）；
  **冷激活**仍会卡满 25 秒——Chromium 启动期那次门户查询会阻塞主线程，JS 的
  `dbus-next` 连接/`requestName` 回包在此期间冻结（实测最小 Electron 主进程
  `MAIN_JS_START` 143ms、`READY` 25328ms；`--portal` 进程直到超时那一刻才
  打印注册成功）。根治需让持有 D-Bus 名的进程不启动 Chromium（详见
  `AGENTS.md`「启动期环」）。

## v3.0.1008 — Places 交互细节

- 版本号升至 `3.0.1008`；AppImage 产物名变为
  `HoshinekoFM-3.0.1008.AppImage` / `HoshinekoFM-3.0.1008-size.AppImage`。
- **修复**头部折叠/终端按钮的 Tab 焦点框左右被裁切：改用原生 `<button>`
  （`md-icon-button` 的焦点环在 shadow 内 40px 盒外绘制，必然被裁），
  焦点环内嵌绘制（`outline-offset: -2px`）。
- **圆点分页切换器**：命中区域 18×20（视觉圆点 6px），鼠标进入命中区
  即整体放大到 2.2×（当前页 2.6×），离开复原。
- **拖放高亮语义**：文件/文件夹拖到位置/设备等落点用**实心**边框（移动/
  复制）；文件夹拖到「固定文件夹」按钮用**虚线**边框（固定语义）；文件
  拖到「固定文件夹」不高亮也不接受；固定项排序插入占位保持虚线。
- **选择器/保存器**侧边栏新增收起/展开按钮（此前仅主窗口有）。

## v3.0.1007 — 设置「导航」合并 + Places 增强

- 版本号升至 `3.0.1007`；AppImage 产物名变为
  `HoshinekoFM-3.0.1007.AppImage` / `HoshinekoFM-3.0.1007-size.AppImage`。
- **设置分类重组**：第一类「仪表盘」改为「导航」（图标 `explore`，路径
  `settings://navigation`）；「对象面板」「内建终端」两个分类删除，设置项
  移入导航页作为分区：仪表盘 → 导航栏（灵敏度滑条 + 内建终端开关）→ 对象面板。
  旧路径 `settings://dashboard` / `settings://objects` /
  `settings://built-in-terminal` 自动重定向到 `settings://navigation`，
  旧固定项与搜索深链接继续可用。
- **新增设置**「导航栏翻页灵敏度」（50%–500%，默认 100%）：同时缩放 Places
  滚轮翻页的阈值与冷却。鼠标以「一格一页」为 100% 基准，50% 需两格、
  高灵敏度缩短冷却；触控板按横向位移累计。灵敏度上限提升到 500%。
  已更新设置搜索索引。
- **循环翻页**：末页继续向前回到首页、首页反向回到末页（滚轮 / 触控板 /
  触摸滑动 / 键盘越界翻页一致；拖拽边缘自动翻页不循环）。收起态滚轮与
  触摸都不再改变当前页。
- **修复**：对话框遮罩下标签栏背景不随遮罩变暗（去掉 `.tab-header-bar` 的
  z-index 提层）；Places 触控滑动翻页（`touch-action: pan-y` + 指针捕获 +
  pointercancel 复位，滑动后吞掉误触点击）。

- **收起态窗口太矮可滚动**：图标轨道改为单页 + 容器滚动，滚轮、触控板上下、
  触摸拖动、键盘焦点跟随均可用（不再分页）。
- **头部按钮焦点框显示不全**：改为内嵌描边（`outline-offset: -2px`）。
- **Firefox「在文件夹中显示」被 Dux Files 抢走**：安装写入用户级
  `~/.local/share/dbus-1/services/org.freedesktop.FileManager1.service`，
  冷激活优先本应用；本应用是默认文件管理器时还会尝试 D-Bus 接管（对方未
  `ALLOW_REPLACEMENT` 时按规范只能排队，无法抢走正在运行的实例）。
- 卸载时一并删除安装新建的用户级激活文件。

## v3.0.1006 — GTK 应用走门户 + 缩略图比例

- 版本号升至 `3.0.1006`；AppImage 产物名变为
  `HoshinekoFM-3.0.1006.AppImage` / `HoshinekoFM-3.0.1006-size.AppImage`。
- **缩略图保持原比例**：`.file-thumbnail` 的 `object-fit` 由 `cover` 改为
  `contain`（`FileList/Row.tsx` 与 `FileList.css` 同步），不再被裁成 1:1。
- **根因**：GTK 的 `GtkFileChooserNative` 只有 `GTK_USE_PORTAL=1` 时才请求
  xdg-desktop-portal。LocalSend 等 GTK/Flutter 程序默认直接弹自带对话框，
  从不经过门户，改 `portals.conf` 也不会生效。
- 一键安装写入 `~/.config/environment.d/60-hoshineko-portal.conf`
  （`GTK_USE_PORTAL=1`，重新登录生效），并对当前会话尝试
  `systemctl --user set-environment` / `dbus-update-activation-environment`；
  卸载只删除安装时新建的文件。
- **另一成因**：反复安装触发 systemd `start-limit-hit`，portal 单元进入
  failed 后 FileChooser 接口整体消失。安装/卸载重启前现在会先
  `systemctl --user reset-failed xdg-desktop-portal.service`。

## v3.0.1005 — Places 分页与图标轨道

- 版本号升至 `3.0.1005`；AppImage 产物名变为
  `HoshinekoFM-3.0.1005.AppImage` / `HoshinekoFM-3.0.1005-size.AppImage`。
- **顶部操作栏**：Places 标题行改为「折叠/展开 + 内建终端 + 圆点切换器」。
  两个按钮统一使用 `menu` 图标，图标列与条目图标列对齐；终端按钮受设置
  「显示内建终端」控制。
- **去掉滚动条，改为分页**：第一部分（仪表盘 → 文件位置 → 设置 → 对象 →
  回收站）与第二部分（已固定 → 添加固定 → 设备）各自分页、互不混页；
  每页按可用高度整条容纳，圆点数量等于页数，点击跳转。
- **翻页手势**：鼠标滚轮用垂直滚动翻页，触控板用横向滑动翻页；触摸拖动
  跟手位移并带动画（`display:none → flex` 重新触发滑入，方向由翻页方向
  决定）。
- **收起态（图标轨道）**：宽度 232 → 88px，只显示图标、条目高度收紧到
  44px、圆点隐藏、恒定显示第一部分；再点恢复展开（状态持久化
  `sidebar.collapsed`）。
- **Tab 循环**：进入 Places 分区先落折叠按钮 → 终端按钮 → 当前页条目；
  标题条绘制在侧边栏之上，标签焦点框不再被遮挡。
- **拖放**：原边缘自动滚动改为边缘自动翻页（停留 450ms 翻一页），
  排序拖拽与对象投影落点跨页可用。
- e2e：新增 111（页数/不混页/圆点/滚轮/触控板/收起/对齐/Tab 序列），
  harness 增加 `activateSidebarPageFor`，坐标点击自动切到目标页。

## v3.0.1004 — Portal 选路修复

- 版本号升至 `3.0.1004`；AppImage 产物名变为
  `HoshinekoFM-3.0.1004.AppImage` / `HoshinekoFM-3.0.1004-size.AppImage`。
- **根因**：xdg-desktop-portal 在 `XDG_CURRENT_DESKTOP` 下优先读取
  `~/.config/xdg-desktop-portal/<desktop>-portals.conf`，找到后不再读
  通用 `portals.conf`。安装脚本只写后者，niri/GNOME/KDE 等带系统桌面
  配置的环境里 `preferred=hoshineko` 从未生效，请求落到 GNOME/GTK
  后端。
- **修复**：`hoshineko.portal` 删除非法 `UseIn`（原值是接口名，不是
  桌面名）；`install.sh` 按 xdg 的查找顺序确定实际生效配置，用户级
  不存在而系统级存在时生成用户级副本并保留 `default=...` 等键；
  同时写入通用配置和已存在的其他桌面配置。新建文件登记到
  `.hoshineko-portals-created`，卸载时整份删除。
- **状态检测**：设置页的 `portalsConf` 改为扫描通用文件 + 所有
  `<desktop>-portals.conf`，避免修复后仍显示未安装。
- e2e 18 增加桌面专属配置与“仅系统级配置”场景。

## v3.0.1003 — Chrome 风格标签页

- 版本号升至 `3.0.1003`。
- **标签条与文件区去分割线**：`.tab-header-bar` 删除 `border-bottom`；
  标签条与 Places 共用 `--hoshineko-places-bg`（`surface-container-high`），
  文件区与选中标签共用 `--hoshineko-content-bg`（`surface-container-low`），
  两者色差明显并直接相接（不再有 1px 分割线，内容区上移 1px 为预期）。
- **选中标签**：本体用文件区内容色，底部左右各一个 12px 补角伪元素，
  用 `mask` 只保留与侧边/底边相切的圆弧片，形成 Chrome 式向外凹角；
  顶部圆角与补角共用 `--tab-radius: 12px`。首个标签选中时只不生成
  左补角，左上圆角保留。背景/文字/透明度过渡 0.18s。
- **未选中标签**：无胶囊轮廓、背景透明，只留弱化文字；悬停时才出现
  `on-surface` 6% 淡状态层。相邻未选中标签之间保留 1px
  `outline-variant` 分隔线（不透明），悬停时任一侧淡出。
- 标签宽度规则不变（`min-width:120 / max-width:240 / flex:1`）；
  DOM/类名不变，拖放与 e2e 选择器不受影响；横向滚动条隐藏但可滚动。
- **滚轮横向滚动**：标签溢出时，鼠标纵向滚轮可左右移动标签栏，
  触控板横向滑动直接生效（`deltaMode` 行/页已换算）；Ctrl+滚轮
  保留给缩放。新增 e2e `110-tab-wheel-scroll` 固化行为。
- **新建标签自动可见**：标签溢出时，新建标签后标签栏自动滚到末尾，
  新标签紧邻新建按钮；关闭标签不移动视口。
- 设计报告：`docs/Chrome风格标签页可行性报告.md`（已更新为已实施）。

## v3.0.1002

- 版本号升至 `3.0.1002`。
- 包含本分支已落地的修复：Ctrl+C/X/V 全局粘贴、外部文件/图片剪贴板、
  AMD GPU sysfs 兜底、Ctrl 角标复位、图标字体子集化、重型组件懒加载、
  20k 目录 MIME 探测提速、`usocket` postinstall 清理、npm 12
  `allowScripts` 适配、设置页懒加载 CSS 修复（详见下方 v3.0.1001 条目）。
- AppImage 产物名随版本变为 `HoshinekoFM-3.0.1002.AppImage` /
  `HoshinekoFM-3.0.1002-size.AppImage`（需重新构建）。

## v3.0.1001 — 粘贴 / GPU / Ctrl 角标修复 + 性能与拆分第一批

- **npm 12 安装策略适配**：`package.json` 增加 `allowScripts`
  （放行 esbuild/node-pty，拒绝 electron-winstaller/usocket），避免
  `npm i` 后 esbuild 二进制与 node-pty 原生模块缺失；`.npmrc` 移除
  npm 12 已废弃的 `electron_builder_binaries_mirror` 键，镜像改由
  `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` 环境变量传递。
  非破坏性 `npm audit fix` 已应用（Vite 等），剩余 dbus-next 传递依赖
  需 `--force` 降级，未执行。
- **修复主进程 `util.isError is not a function` 崩溃**：`npm install` 会把
  `usocket`（dbus-next 的 optional dependency）装回来；它是 2016 年的包，
  在 Node 24（Electron 43）下 D-Bus 握手即抛异常，表现为主进程 JS 错误
  弹窗、D-Bus 接线中断、快捷键失效。新增
  `scripts/remove-usocket.cjs` 并挂到 `postinstall`，安装后自动删除顶层与
  嵌套 `usocket`；dbus-next 回退 `net.Socket`。已重建两个 AppImage，
  `app.asar` 内不再包含 `usocket`。
- **Ctrl+V 粘贴修复**：`Ctrl+C/X/V` 从「文件区分区守卫之后」移到之前——
  复制后经侧边栏/标签页/返回上级导航（焦点不在文件区）再粘贴不再静默失效；
  输入框/对话框守卫保留（地址栏文本粘贴不受影响）。
- **外部剪贴板粘贴**：应用内剪贴板为空时读取系统剪贴板 `text/uri-list`
  （Electron clipboard 优先，`wl-paste`/`xclip` 兜底），把 GTK/Qt 文件
  管理器复制的本地文件复制进当前目录；首次粘贴后写入内部剪贴板，
  右键菜单/其他窗口可继续粘贴。新 IPC `clipboard:read-external`。
  **图片数据回退**：无文件 URI 时读 `clipboard.readImage()`，落地为
  `app.getPath('temp')/hoshineko-clipboard/clipboard-<ISO>.png` 后按文件
  粘贴——浏览器「复制图片」/截图可直接得到 PNG 文件（24h 旧文件自动清理）。
- **应用 → 外部剪贴板**：Ctrl+C/X 同时经 `clipboard:write-files` 写系统
  `text/uri-list`，外部文件管理器/聊天应用可粘贴真实文件。Electron 每次
  `writeBuffer` 会替换整个剪贴板（实测无法同时保留 text/plain），故只写
  uri-list；剪切对外表现为复制，内部仍按 cut 移动。
- **AMD GPU 无 rocm-smi 兜底**：`listGpuObjects` 在 AMD 工具缺失/无输出时
  改用 `/sys/class/drm` 枚举（lspci 命名），读数走 `gpu_busy_percent` +
  `hwmon/temp1_input` + `mem_info_vram_*`；本机 Strix APU（Radeon 880M/890M）
  实测显示「利用率 6% · 显存 2.0/8.0 GB · 37°C」。各厂商分支独立容错，
  单个工具失败不再清空整类。
- **Ctrl 序号角标残留**：keyup 改捕获阶段（穿过终端/对话框的
  stopPropagation），并补 `window blur` / `visibilitychange` 兜底复位。
- **性能第一批**：
  - Material Symbols 图标字体按实际使用图标子集化：5.23 MB → 185 KB
    （`scripts/subset-icons.py`，`npm run icons:subset`；新增图标须重跑）。
  - `TerminalPanel` / `ObjectPanel` / `FilePreviewPanel` 懒加载：主 chunk
    2.16 MB → 1.76 MB，xterm 338 KB 只在首次打开终端时加载。
  - 目录 MIME 批量探测：magic-byte 探测 32 路并发、`file` 批大小 200 → 1000；
    20k 文件目录导航实测 2.4 s → 1.26 s。
  - 对象面板实例页轮询加 `isActive` 守卫（隐藏标签页不再 1–2 s 轮询）。
  - 新增 `DEFAULT_TERMINAL_HEIGHT` 独立模块（从懒加载组件导入常量会把
    整个终端模块拉回首屏）。
  - **AppImage 双版本**：electron-builder 的 `compression: "store"` 对
    AppImage 目标不生效；`npm run electron:build` 先出 gzip 包，再由
    `scripts/repack-appimage-store.cjs`（unsquashfs + mksquashfs）
    重打包为无压缩 store 版 → `release/`（约 550 MB，窗口出现 ~0.9s），
    原 gzip 版保留到 `release-size/HoshinekoFM-<版本>-size.AppImage`
    （约 266 MB，1.9–3.7s）。实测解包/无压缩 ~0.9s；1 MB gzip 块反而
    6.5s（已排除）。store 包的 `unsquashfs -s` 仍标 gzip，以
    `Data is uncompressed` 判断。
- **拆分第一批**（详见 `docs/代码拆分可行性报告.md`）：`FilePickerRoot`、
  `PickerFooter` 抽出；后续按 P2–P6 分阶段拆 App / ExplorerTab / FilePicker。
- **验证**：`npm run build` 通过；e2e 06/08/13/23/72/93/107 全绿；
  临时用例覆盖「复制/剪切后经上级导航粘贴」「外部 text/uri-list 粘贴」
  「Ctrl keyup/blur 角标复位」「本机真实 AMD GPU 枚举与读数」。

## v0.11.50-dev — review 29：设置精修（15 项）

- 预览吸顶贴地址栏（滚动容器/顶栏上边距归 0）；图标大小滑条松手生效；
  主题色盘固定 40px + 动态排列、移除「调色盘」按钮（自定义色卡保留）
- 搜索上限/超时改页内输入框：原始字符串保存（空/无效 = 无限制，有效钳
  100000），解析统一走 parseSearchLimitStr；删两个二级对话框组件；提示
  小字补「空/无效视为无限制」
- 系统集成：默认文件管理器改开关；已安装时双按钮（卸载 + 重装，重装
  复用版本弹窗 runReinstall 链路）
- 快捷方式改「创建/移除」按钮（文件存在性驱动显隐，新 IPC
  app:get-launcher-entry-status），废除首启自动创建
- 语言下拉宽度 = 展开菜单宽度（隐藏 measurer 量最长项）
- 新开关：显示对象面板（Places 对象入口）
- 设置主页：标题「[图标]设置」+「选择一类设置以查看与操作」；卡片对象
  面板同款三行布局（图标 24px 修复裁切 +「N 个项目」静态计数）
- 新类 内建终端（settings://built-in-terminal）：Places 入口（设置下方、
  点击 toggle 终端、开启态 color-mix primary 18% 加深高亮）
- 「打开方式配置管理」按钮文案「进入」→「自定义」
- e2e：103g 新增、04/16/27/44/56/69/74 改写；全套回归绿

## v0.11.50-dev — review 26：设置重构（settings:// 页面化 + 立即生效）

- **设置页化**：设置从对话框改为页面，虚拟路径 settings://（根 = 分类卡片
  页、settings://<cat> 分类页、settings://display/theme 主题二级页）——
  类卡片对象面板同款视觉（独立类名防 e2e 污染）、面包屑 设置/类/子页、
  标签页/窗口标题「设置 · 类名」；Places 设置入口（对象下方）+ 导航栏
  设置按钮最小改线（导航到 settings://）
- **全部设置立即生效**：v0.11.48 的 pending/取消/应用/确定机制与主题预览卡
  一并废弃（主题选择即全局应用）；新建标签页目录二级确认直接落盘；
  界面缩放松手生效；快捷方式开关立即创建/删除启动器条目；picker 快照
  每次变更即上报
- **新开关**：「显示仪表盘」（settings.showDashboard，控制 Places 仪表盘
  入口）；主题页收纳原 ThemeColorDialog（明暗三态开关 + 预设色盘 + 特殊
  颜色卡 + 调色盘/壁纸/Matugen）
- **数据中枢**：SettingsContext（App 持有、页面消费——同窗口写入不触发
  storage 事件，页面不自建 useLocalStorage）
- **守卫**：settings:// 与 objects:// 同款逐项过（终端 cwd 回落家目录/
  拒绝拖放/搜索 toast 拒绝/无状态栏/隐藏标签页不渲染内容防预览污染）；
  newTabPath 允许 settings://；彩蛋 Ctrl+PgDn/PgUp 仅关于页前台触发
- e2e 103 新增（路径层级/Places 入口/终端回落/newTabPath/搜索拒绝/键盘）；
  04/05/15/16/19/27/42/44/49/56/57/64/68/69/70/74/76/82 改写；全套回归绿

## v0.11.50-dev — review 25：Esc 全局退出 / 解锁助手全局化 / 跨窗口滑条同步 / Tab 组内逐键

- **编辑/搜索态 Esc 全局退出（任何焦点）**：StateMachineOmnibar 新
  `active` prop（主窗口传 isActive）+ window 级 Esc 监听（编辑 → 面包屑、
  搜索 → closeSearch 回进入搜索前 url；对话框/右键菜单/打开中的下拉
  md-select/md-menu 不劫持）；FilePicker 的 Esc 合并语义同步改（搜索/编辑
  态退出统一由地址栏监听接管，浏览态 Esc = 取消不变）
- **解锁助手全局唯一 + 跨窗口共享（主进程真相源）**：`system:get-privileged-state`
  查询 + `system:privileged-state-changed` 广播（auth 成功/lock/助手 exit
  三处）——新窗口挂载继承解锁态、任一窗口锁定全部复锁；本地 setter 保留
  为发起窗口乐观快路径
- **退出杀助手**：`killAllPrivilegedHelpers()`（module 级 ref）在 before-quit
  + will-quit 双处调用（管道 EOF 自然退出之外的双保险）
- **跨窗口/标签页滑条进度即时同步**：写成功广播 `system:object-write-applied`
  （write/nice/nice-batch 三形态，排除源窗口）——其他窗口的实例读数与批量
  nice 滑条即时跟随；轮询仍为最终真相源
- **详情页 Tab 组内逐键停靠**：「恢复原值」排在锁定按钮后、此前 Tab 跳组
  键盘不可达——泛化为组内第 i → i+1 可用控件（Shift+Tab 对称），按钮不存在
  时行为不变；process-actions 组顺带逐键
- **快捷添加对话框选中项圆角高亮**：secondary-container 背景 + 12px 圆角
  （文件区选中同款）
- e2e 102 新增（Esc 全局退出/跨窗口解锁与同步/Tab 组内逐键/选中高亮）；
  97e 改写（组内逐键两跳）、85c 起手复位、79b 恢复按钮选择器修复（review
  22 wrapper 拆分遗留，clean HEAD 已挂）；回归 88/96/93/99/85/97/100/101 等全绿

## v0.11.50-dev — 版本升版（0.11.49 → 0.11.50）

- `package.json` / `package-lock.json` 版本 0.11.49 → 0.11.50。
- 本版本线收纳 review 19–24 全部键盘导航与解锁体系工作（Tab 键盘循环重构、键盘导航网格化与焦点框、键盘导航精修、解锁全局化与滑条精修、搜索页键盘循环重构、文件区白框与对话框精修），详见各可行性报告与 AGENTS.md 对应条目。

## v0.11.49-dev — review 5：文件筛选条件保持补测 + 新建文件/文件夹选中滚动

- **文件侧筛选条件保持补测**（review 4 复现）：e2e 88k（空词态按大小
  筛选确认后输词——模式/大小值/结果过滤全保持）、88l（按格式筛选同款）
  ——空词态改筛选只重写 search:// url 不跑后端 find，输词沿用已提交条件
- **新建文件/文件夹 → 选中并滚动到可见**（review 5 不相关问题）：新建
  成功回调复用「定位到所在文件夹」管线（onRevealFile → pendingSelectFile
  → FileList scrollToRow + 选中）——虚拟列表下自动滚动到目标行；
  NameInputDialog 对目录名补的尾斜杠在入管线前剥离（否则按名匹配不上）；
  e2e 90 四种组合（分组开/关 × 列表/网格）各建文件+文件夹断言 selected
  且在视口内——90 坑点：背景右键三种入口（分组头 / 底部空白 / 网格行
  间 gap）、「新建文件」正则被「新建文件夹」前缀命中须排除、右下角
  toast 遮住底部空白（改左下侧点）、reload 预置视图须双重 stringify
  （useLocalStorage 存 JSON）、重试式菜单打开兜底软件渲染输入失手
- 回归 03/20/42/63/74/84/88/89/90 全绿

## v0.11.49-dev — 搜索筛选条件保持（review 4）

- **空词搜索态先改条件再输词**：条件**应用到 url 但不开始搜索**——对象
  chips 勾选态编码进 objectsearch:// 的 `nc`（取消勾选的类）/`nk`（取消
  勾选的存储分类）段（chips 由 url 驱动而非本地状态，输词重搜条件保持、
  手输 url 可恢复条件）；文件区 type/min/max/ext 本就编码在 search://
  （空词态改筛选只重写 url 不跑后端 find）
- SearchFilterBar 关键词变化复位由「清空草稿」改「按已生效 options
  重建」——已提交的类型/大小/格式条件输词后沿用（原「新搜索清空条件」
  行为取消）
- e2e 89a/89e（chips 条件保持 + nc 解析往返）、88j（文件类型条件保持）；
  回归 20/42/63/74/75/76/78/84/85/88/89 全绿

## v0.11.49-dev — 进入搜索态立即搜索视图（review 3 问题 1）

- 点「进入搜索」按钮立即以**空词**执行搜索——tab 身份立即落定为
  `search://<dir>`（无 q 段）/`objectsearch://?q=`，状态不再卡在浏览/
  搜索之间的中间态；空词**不跑后端 find**（文件区不应 "find *"，trash
  名称过滤同理），文件区显示「输入关键词开始检索」提示
  （`.search-enter-hint`），对象根/类页经 `inSearchState` prop 渲染搜索
  视图（chips + 头部提示；空词态树模式同样禁用、不显示 no-match 空态）；
  空词不记录搜索历史
- e2e 88h/88i（文件区/对象视图立即搜索视图 + 提示 + 输词检索 + Esc 回
  浏览）；回归 20/42/63/74/75/76/78/84/85/88/89 全绿（42 批量下偶发
  flake，单独 4 连稳定）；i18n search.enter_query_hint × 12
- 遗留：进程排序条下拉布局（问题 2）待讨论定案

## v0.11.49-dev — Object Panel 上下文筛选器（FM 搜索重构阶段 2）

- **根页全类 Filter Chips**：跨类搜索态出现（默认全勾选），取消勾选即
  排除该类命中（纯前端后过滤），改词重搜重置全勾选——md-filter-chip
  受控模式（onClick preventDefault 阻止组件内部 toggle，React 全权管理
  selected，三态开关同款时序坑）
- **存储类 挂载/未挂载/其他 chips**：按后端显式 `storageKind` 字段分组
  （D8 定案前端不猜）——mounted = 挂载点分区/mount 实例、device =
  未挂载块设备（磁盘/带文件系统分区）、other = swap/无文件系统分区；
  旧快照/假数据缺字段按 nativeIsDir 回落
- **进程类筛选/排序下拉**：排序条第一行改「筛选方式（按名称/按 PID
  **完全匹配**，非法 pid 空态）+ 排序方式（名称/CPU/内存）+ 正反序键
  + 树模式」；**搜索中树模式禁用 + 强制平铺**（设计定案：搜索中树状
  显示无效）；tty/传感器/背光/网络/电源类搜索不显示筛选器
- i18n 5 键 × 12；e2e 89 专项（根页 chips/存储 chips/进程筛选排序/
  树禁用/白名单）+ 78 排序条断言改下拉；回归 76/78/82/83/84/85/86/
  87/88 全绿（87d 批量下偶发 flake，单独 3 连稳定）

## v0.11.49-dev — 地址栏显式状态机（FM 搜索重构阶段 1 + 评审 UI 定案）

- **三态状态机**（主窗口）：面包屑（只读）→ 编辑（仅路径/schema；虚拟
  地址白名单直通、真实路径严格校验存在性，失败 toast「地址不存在」；
  「进入搜索」按钮）→ 搜索（任何输入都当关键词；「返回地址栏」close
  图标 +「开始搜索」keyboard_return 与回车等效；**无关闭按钮**）——
  Esc/退出只靠显式动作，**不靠焦点判断**（下拉弹层/切标签/开对话框都
  不退出）
- **「返回地址栏」= 关闭搜索 + 恢复原路径 + 保持编辑态**（review 2
  定案）：点击即退出搜索导航回进入搜索前的 url，输入框停在编辑态显示
  恢复后的路径；完整 search url 不再有可视入口（复制 url 能力待定）
- **搜索是独立状态**：选项全编码 search:// url（唯一真相源、标签页内
  保持）；退出时 url 清除、导航回**进入搜索会话前的 url**（回退记录只在
  非搜索 schema 时更新——多次改词重搜不覆盖；锁死回落家目录）；
  objectsearch:// 与 search:// 同权走同一状态机
- **搜索态编辑框**：显示 query 文本、不解析 search://（可搜 `search://`
  字面量）；`~file.txt` 编辑态 toast「地址不存在」（行为变更）；搜索基准
  目录常驻结果行上方（`.search-filter-path`，回收站显示「回收站」；未来
  对象搜索显示搜索条件时与结果行文案去重只留其一）
- **评审 UI 定案**：`.omnibar.editing` 右 padding 去掉（按钮组贴右缘）、
  输入框与按钮组间只留一个 gap；「更多」按钮（SortControls tune）恒
  standard 不 filled（搜索强制分组也不再高亮）；**icon-button 禁用一律
  `soft-disabled`**（禁用但可聚焦/tooltip 可见，IconButton 包装器补
  softDisabled 转发）
- 选择器/保存器先别动（LegacyOmnibar 旧入口保留）；IconButton 补
  onMouseDown 转发（进入搜索不抢输入框焦点）；顶栏分区键盘处理对输入框
  早退（方向键不再被分区按钮循环劫走）
- e2e 88 专项（三态按钮组/校验 toast/路径行/回退栈/search:// 字面量/
  objectsearch 同权/tune 不 filled/回收站名称过滤）+ 63d 行为变更回归 +
  20/42/63/74/75/76/78/84/85 入口步骤改造；UTF-8 往返断言改搜索态输入框
  （完整 url 无 UI 入口）
- 设计决策见 `docs/FM搜索重构可行性报告.md`（feedback.txt 全量定案）

## v0.11.49-dev — 虚拟路径 schema 对齐 URL query 规范（D1/D2 二轮验收）

- **最小转义定案**：只转义 `%`（→%25）与结构字符（`?`/`#`/`&`/`=`）——
  Unicode/斜杠/冒号/空格/竖线原样，内部串即人可读形态：
  `search:///home/hoshina/文档?q=啊啊啊`、`objectsearch://process?q=喵`（此前
  全量 encodeURIComponent 的 `%2F`/`%E6%96%87` 不可读写）
- **含 `%` 的关键词**：build 转义 `%25`、手输未转义 `q=100%` 容错原样——
  两种写法都工作；含 `&` 的关键词须写 `%26`（标准 query 分隔符语义）
- e2e 63e 覆盖：中文关键词原样可读断言、`中文 测试&%` 最小转义断言、
  `%` 两种写法命中、非法编码段容错；63/74/84 断言同步新形态
- 保存器按钮：accept_label 除 GTK 助记符下划线外，再剥离尾部单字母括号
  快捷键提示（「保存(_S)」→「保存」，不再残留「保存(S)」）；e2e 14 同步
- 回归 20/42/63/74/75/84/14 全绿

## v0.11.49-dev — tty 读流线程泄漏修复（e2e 87e）

用户实测复现的「突然什么都读不了、只剩最后的缓存值、无任何报错」根因
（排查报告见 `docs/ObjectPanel进程类加载阻塞排查报告.md`）：

- **根因**：tty 实例页读流 = `createReadStream('/dev/ttyN')` 阻塞读——每条
  流占死一个 libuv 线程池线程，`destroy()` 打不断已阻塞的 read(2)；加上
  渲染层「离开页面即回收」的 start/stop 竞态（ttyStart IPC 飞出后 cleanup
  读不到 streamId）——反复进出 tty 页永久泄漏线程，4 条耗尽默认 4 线程
  线程池 = 全应用文件 I/O 冻结（排队既不 resolve 也不 reject → 无报错、
  只剩旧缓存值）
- **修复四件套**：① 前端 cancelled 分支对已返回 streamId 显式 ttyStop 回收；
  ② tty 流改 **O_NONBLOCK + 500ms 轮询**（线程只在 syscall 瞬间被占用，
  流关闭即释放；上限 16 条 + `TOO_MANY` 提示）；③ `UV_THREADPOOL_SIZE` 4→8；
  ④ list-objects 12s / read-object 5s **整体截止超时**——永久挂起变成
  可见报错（加载失败/无法读取）
- e2e 87e（线程级泄漏断言：/proc/self/task wchan 无 n_tty_read + 每轮回收
  语义 + 枚举不挂起）+ 回归 76/81/82/84/86/87 全绿

## v0.11.49-dev — 对象右键「定位至对象位置 / 挂载点」（e2e 87d）

- **定位至对象位置**：对象行右键菜单新增——导航到对象在文件系统中的
  位置并自动选中对应条目（进程 = 可执行文件、磁盘/未挂载分区 = 块
  设备节点、sysfs 类 = 类目录、cpu/memory = /proc 统计文件、gpu =
  /dev/dri 节点）；已挂载分区/mount 实例另有「定位至挂载点」，各司其职
- 进程 exe 按需解析（2s 超时防 D 状态进程阻塞）：内核线程/僵尸 toast
  「无可执行文件」；exe 已删除 → toast 说明后仍导航（最近可用父级回落）
- 导航复用搜索「定位到所在文件夹」管线（滚动 + 自动选中）
- 修复 FileList 滚动定位的 element 未就绪竞态：从对象面板换到文件视图
  时定位滚动静默失效（挂载期 handle 的 element 为 null 被提前消费）
- i18n 5 键 × 12；e2e 87d + 17/20/63/74 回归全绿

## v0.11.49-dev — 对象拖出全类覆盖（e2e 87b 扩展）

用户反馈修复（真机 niri Wayland + 落点记录窗口实测）：此前无原生路径
语义的对象行（cpu/memory/GPU/未挂载磁盘分区）拖到其他应用是「空 drop」
（对方收到 drop 但拿不到任何东西）。

- **nativePath 全类覆盖**：未挂载磁盘/分区 = 块设备节点（/dev/…）、
  cpu = /proc/stat、memory = /proc/meminfo、gpu = /dev/dri 设备节点
  （card* 优先回落 renderD*）——**每个对象行拖出都给对方真实路径**，
  与文件 DnD 完全一致
- **`nativeIsDir` 显式目录标记**：挂载点/sysfs/proc 目录 = true；
  设备节点/统计文件 = false（不能从 kind 推导——未挂载分区是设备、
  cpu 是文件）
- 真机实测确认：sysfs/proc/dev 路径全部可经 portal 投递到其他应用；
  接收侧 `File.path` 在 Electron 43 已移除（路径经 webUtils 取，
  本应用接收侧走 text/uri-list + claim 登记不受影响）
- e2e 87b 扩展（挂载分区/未挂载磁盘 isDirectory 区分/cpu 行/无路径
  防御分支）+ 回归 76/78/80/82/84/85/86 全绿

## v0.11.49-dev — 对象拖出改为文件 DnD 同款架构（e2e 87 更新）

用户反馈修复：从对象详情页拖不出任何对象、BAT0 看不见充电滑条。

- **充电阈值不支持提示**：内核未暴露 charge_control_end_threshold 的
  电池实例页（实测 HP OmniBook X Flip 无该 sysfs 接口）现在显示
  「该设备不支持调整充电上限」提示行——静默缺失不再像功能坏了；
  滑条仍在检测到接口时显示（先解锁再拖语义不变）
- **OS 级拖出对齐文件 DnD**：有原生路径语义的对象行（存储挂载点/tty/
  power·thermal·backlight·network 的 sysfs 目录/进程 /proc/<pid>）
  **普通拖拽即原生拖出**（不再需要 Ctrl）——其他应用直接收到真实路径；
  内部投影落点（侧边栏添加固定/仪表盘/标签页/终端）改经 DragContext
  与文件拖拽共用同一套登记（files 恒空 + object 载荷），主进程 claim
  回 object 哨兵防把对象路径当文件移动/复制；实例详情页头部现在也可拖
- e2e 87 更新（87b 载荷 + dnd:start object 标记断言、87c 不支持提示行）
  + 回归 76–86 全绿

## v0.11.49-dev — Object Panel 第四阶段 4C 完成（e2e 87）

设计见 `docs/ObjectPanel第四阶段可行性报告.md`。

- **充电阈值**：电池实例页「充电上限」滑条（charge_control_end_threshold
  检测到才显示）——先解锁再拖（一次 pkexec 授权）、恢复原值、锁定；
  写后读回校验兜底厂商差异（读回 ≠ 写入 → 提示设备不支持）
- **OS 级拖出**：Ctrl+拖存储/分区/挂载点/tty 对象行 = 拖出真实路径到
  其他应用（text/uri-list 原生拖拽）；普通拖动仍是投影固定
- 锁定 IPC 泛化（背光/充电阈值共用）；e2e 87 新增 + 回归 81–86 全绿

## v0.11.49-dev — 性能模式写入修复（D-Bus）

- **根因**：新版 power-profiles-daemon 的 D-Bus 接口已移除
  SetActiveProfile 方法（introspect 只见 HoldProfile/ReleaseProfile 且
  属性块为空），dbus-next 代理自然没有该方法 → 切换报
  「SetActiveProfile is not a function」
- **修复**：档位写入改为 `Properties.Set(ActiveProfile)`（实测可写）；
  旧版仍有 SetActiveProfile 方法的优先调用；读取（Properties.Get）不变
- 已对真实服务验证（设 balanced → 恢复 performance）；e2e 86 回归全绿

## v0.11.49-dev — 搜索历史落盘与展示设置（e2e 74/84 更新）

- **落盘 ~/.config/HoshinekoFM**：文件/对象搜索历史改为主进程原子写
  JSON（`search-history-file.json` / `search-history-object.json`，各上限
  **100 条**、逐条校验；`HOSHINEKO_E2E_CONFIG_DIR` 沙箱覆盖防 e2e
  写真实配置）
- **展示条数设置**：设置 → 外观新增「最近搜索展示条数」（0=不显示 /
  3/5/8/10，默认 5，确定时生效、恢复默认重置）——词条行按该值截断
  显示、超出一行自动换行
- 回归 74/84/20/85/86/44/04 全绿

## v0.11.49-dev — Object Panel 第四阶段 4C-1 搜索历史（e2e 84h）

取舍拍板（见第四阶段报告 §十）：不做迷你悬浮窗/全局唤起/自动锁定；
4C 顺序 = 搜索历史 → 充电阈值 → OS 级拖出。

- **对象搜索历史**：根页无搜索时显示「最近搜索」词条行（最多 8 条、
  去重、最近在前），点击词条恢复搜索（objectsearch:// 虚拟路径），
  删除按钮清空历史；数据非设置——恢复默认设置不清空
- **文件搜索历史**：搜索态显示「最近搜索」词条行（按**目录+关键词**成对
  去重，悬停显示目录），点击在记录目录重搜该词，删除按钮清空；仅记录
  用户发起的搜索（筛选变化/路径恢复不记录）
- e2e 84h/74c 新增 + 回归 85/86/78/20/74 全绿

## v0.11.49-dev — Object Panel 第四阶段 4B（e2e 86）

设计见 `docs/ObjectPanel第四阶段可行性报告.md`（4C 未动）。

- **阈值告警**：设置新增温度（默认 85°C）/磁盘（默认 90%）告警阈值
  （外观区下拉、确定时生效）——实例页读数超阈值显示警示行 + 节流
  toast（每实例 5 分钟一次、迟滞 3 度防抖），主页类卡片显示告警徽标
- **性能模式**：power-profiles-daemon 检测到才显示（电源实例页三态
  切换：性能/平衡/节能），切换失败权限错误自动经 pkexec 回落
- **投影闭环**：投影右键「重命名」（只改显示名、路径不变）；Ctrl+数字
  快捷跳转固定项（按住 Ctrl 显示序号角标）；侧边栏固定区与仪表盘
  固定网格**互拖移动**
- i18n 13 键 × 12 语言；e2e 86 全链路 + 回归 82/52/65/84/85/44/04 全绿

## v0.11.49-dev — Object Panel 第四阶段 4A（e2e 85）

设计见 `docs/ObjectPanel第四阶段可行性报告.md`（4B/4C 未动，OS 级拖出
单独立项）。

- **解锁撤销**：进程优先级/背光解锁后新增「锁定」按钮——kill 持久特权
  助手并复位解锁态（滑条回禁用），再次拖动重新弹 pkexec 授权
  （`system:process-nice-lock`/`system:backlight-lock`）
- **进程树视图**：进程类页排序条「树模式」切换——按父进程层级展开
  （DFS 行序 + 缩进 + 折叠箭头，子树内沿用当前排序键；筛选时命中节点
  连同祖先链保留可见）
- **批量进程操作**：**多选重构为文件区同款模型**（初版 Ctrl/Shift 点击
  语义 bug 多）——鼠标框选（空白处按下拖框、Ctrl 并集/Shift 交集、
  边缘自动滚动，复用文件区框选钩子）+ 快捷键（方向键移动/Shift 扩展/
  Ctrl+A 全选/Esc 清除）；**选中 1 个即亮起**批量操作栏（恒常占位三行
  竖排：排序键平铺 / 多选提示 / 终止+强制结束+**nice 滑条**——滑条带
  解锁按钮，先解锁再拖）；一次确认 + 成功/失败汇总 toast；后端逐项
  执行聚合结果（单次上限 50 防误伤）。**本地筛选输入移除**：筛选规则
  （名称/PID/命令行）并入类页地址栏搜索
- **搜索命中分组与加亮**：根页跨类搜索按类别分组（组头 + 计数）、
  关键词片段加亮
- **类别排序**：主页类卡片拖拽换序（拖出网格仍是投影固定），顺序
  持久化、恢复默认设置重置；不做隐藏
- i18n 10 键 × 12 语言；e2e 85 全链路 + 回归 78–84 全绿

## v0.11.49-dev — Object Panel 搜索与拖拽扩展轮（e2e 84）

- **对象面板内地址栏搜索（B 方案）**：objects:// 视图下地址栏搜索不再
  发起文件搜索——**根页跨类搜**（名称/副标题/PID 匹配，命中行带类名
  徽标，点击直达实例页）、**类页类内搜**（进程类与本地筛选叠加）、
  **实例页提示「无法在对象详情页中搜索」**。纯客户端即时过滤（面板
  内存已有全量实例，零 IPC），搜索头显示关键词与命中数 + 清除按钮，
  导航即退出搜索态。**虚拟路径形态**（search:// 同款）：
  `objectsearch://<类名>:<关键词>`（根页类名为空）——搜索时地址栏/
  面包屑（「对象搜索 · 关键词」胶囊）/标签标题均呈搜索形态，手输该
  路径可恢复搜索，向上/清除按钮回落基准对象页
- **拖拽扩展（对象投影，全部只导航不操作）**：
  - **拖到标签页栏** → 目标标签页打开对象页并激活（HTML5 会话内
    drop 用事件路径定位标签，修复激活补刷新回滚新路径的竞态）
  - **拖到终端** → 存储类对象 cd 到挂载点（PTY 存活发 cd、已退出则
    于该目录重启；未挂载提示）
  - **类卡片可拖** → 钉类页到固定区
- **右键固定菜单**：对象实例行/类卡片/实例页头右键 →「打开 / 固定到
  侧边栏 / 固定到仪表盘」（与拖拽投影同一落点管线，去重幂等）
- **对象拖拽高亮精修**：固定区/仪表盘网格由整块容器高亮改为**具体
  落点高亮**（与文件夹拖放同款——悬停哪个固定项/添加按钮就只点亮
  哪个；事件路径定位，拖拽结束清高亮）。**二次精修**：间隙/空白处
  不再出现容器级全选框（固定项间隙处事件目标是列表容器，容器兜底
  高亮会在条目间往返拖拽时闪烁成「旧的全选框」——兜底高亮全部移除，
  松手落点不受影响）。**三次精修**：侧边栏对象落点**收窄为只有
  「添加固定」按钮**——已固定条目对文件夹拖放是移动/复制进去语义，
  对象无此语义：悬停/松手已固定条目与间隙一律无反应，只有添加按钮
  高亮并接受固定；仪表盘网格维持整格可落（无文件夹语义冲突）
- **对象拖拽边缘自动滚动**：对象拖进侧边栏即驱动边缘滚动（固定项多
  时「添加固定」按钮被推到折叠线下方，拖到上下边缘滚动露出落点）；
  触发区从 64px 放宽到 **96px**（原触发区过小、需贴边才滚动）
- **面包屑共用跳转菜单**新增「转到对象面板」，**底置**：第一组分界线
  移到回收站下方（主页/根目录/回收站 | /dev/特殊挂载 | 对象面板）
- i18n 6 键 × 12 语言；e2e 84 全链路（搜索三态/拖拽三落点/右键固定/
  具体落点高亮/菜单跳转与顺序）+ 回归 20/44/52/57/59/65/66/72/78–83
  全绿

## v0.11.49-dev — Object Panel 进程优先级修复轮（e2e 83 更新 + 78/81/82 回归）

- **减小 nice 提权报「权限不够」修复**：renice 对同用户进程只允许
  **增大** nice（降低优先级）——减小 nice（提高优先级，含「恢复原值」）
  需 CAP_SYS_NICE，直跑 EPERM；而 EPERM 的 stderr 是 glibc strerror
  译文——zh_CN glibc ≥2.41 译「权限不够」（旧译「不允许的操作」），
  此前判定正则不覆盖，跨用户持久助手回落不触发、raw 报错直接弹给
  用户。修复：`PERMISSION_DENIED_RE` 跨 locale 判定（12 语言 glibc
  译文 + 英文原样，`system:process-nice` 与 `system:network-set` 共用）
- **所有进程优先级滑条默认锁定、先解锁再拖**：拖动方向不可预判
  （增大 nice 无需授权、减小 nice 需授权），改为统一锁定 + 「解锁」
  按钮（与背光同款模型）——解锁经新 IPC `system:process-nice-auth`
  提前拉起持久特权助手：**一次 pkexec 授权、本会话有效**（助手常驻
  到应用退出，与 polkit 5 分钟临时授权缓存无关），解锁后任意方向
  调整零弹框；解锁状态在对象面板会话内跨进程复用（授权一次覆盖
  任意进程）。**提示行独立第二行**：锁定 = 授权与有效期说明
  （`objects.process_nice_lock_hint`），解锁后 = 常驻「已解锁」状态
  （`objects.process_nice_unlocked`，与解锁 toast 同文案）；背光同步
  同款（锁定 `objects.backlight_lock_hint` / 解锁后常驻
  `objects.backlight_unlocked` + 解锁成功 toast；原生可写设备无锁定
  概念不显示提示行）——此前「自身进程恒灰无解锁」与「本用户进程
  免解锁直调」两个行为一并统一
- **调整成功反馈**：nice 调整此前成功静默（「首次修改不报错但不知
  是否生效」）——成功 toast 报新值（`objects.process_nice_ok` × 12）
  + 滑条乐观回写（受控滑条不再等 1s 轮询回跳再跳回）
- e2e 78 更新（自身进程「锁定 + 解锁按钮」断言；78b 假
  process-nice-auth 解锁→拖动）+ e2e 83 假 renice 改中文 EPERM
  逼真复刻 + 解锁经 auth IPC（授权不写载荷）+ 解锁后常驻「已解锁」
  提示断言（nice/背光双覆盖）+ 会话级解锁复用断言；81 背光锁定态
  提示断言改按类定位（提示移出滑条行）；回归 78/79/81/82/83 全绿

## v0.11.49-dev — Object Panel 问题修复轮

- **进程优先级报错 `[object Object]` 修复**：`getExecError` 返回
  `{stderr, message}` 对象，process-nice / write-object / network-set 把
  整包对象塞进 `error` 字段，toast 拼成 `[object Object]` 吞掉真实原因——
  一律取 `.message`；process-nice 失败码结构化（renice 缺失 `NO_TOOL` /
  跨用户 `EPERM`），前端按码给出清晰文案（新增
  `objects.process_nice_eperm`/`objects.process_nice_no_tool`）
- **走势图加高**：主图 96 → **144px**（1.5 倍）、子图 48 → **96px**
  （2 倍）
- **ucsi 等电源芯片 hwmon「无法加载对象」修复**：这类传感器（如
  `ucsi_source_psy_USBC000:002`）只有电流/电压输入、没有温度/风扇——后端
  补读 `curr/in` 输入，前端新增电流/电压行 + 行下走势图；四类输入全空
  时显示「无可读输入」解释文案（不再误报「无法加载对象」）
- **背光解锁后每松手弹 pkexec + 写入失败修复**：polkit 授权缓存按
  「动作 + 命令行细节」键控，命令行带不同亮度值 = 每次都是新授权请求。
  改为**持久特权助手**：解锁时一次 pkexec 拉起常驻 sh，后续亮度经
  stdin 行协议写入（`值` → `ok`/`err` 确认）——一次授权、拖动零弹框、
  写入必达；授权取消/超时干净失败（新增 `objects.write_auth_failed` 文案）
- **WiFi 网络速率恒「—」修复**：多数无线驱动 sysfs 不暴露 `speed` 文件
  ——回落 `iw dev <iface> link` 解析协商速率（10s 缓存）
- e2e 81 更新（假 pkexec 持久助手契约、图表高度断言、ucsi hwmon 真实读通）
  + 76/77/78/79/80/82 回归全绿

## v0.11.49-dev — Object Panel 第二阶段 + 第三阶段 + /dev 特殊分类

- **Object Panel（objects://）第三阶段（e2e 82）**：设计见
  `docs/ObjectPanel第三阶段可行性报告.md`。
  - **轻量修轮**：power 读数并行化（单 tick 最坏 12s → 2s）；走势图时间
    范围设置（设置 → 外观下拉 30 秒/1 分钟/2 分钟/5 分钟，确定时生效，
    点数按采样间隔派生）；背光实际亮度未跟随提示（多背光设备仲裁）
  - **进程类体验轮**：类页筛选输入（名称/命令/PID 本地匹配 + 空态）；
    进程类页 react-window 虚拟化（数百行只渲染视口，滚动不卡）
  - **GPU 类**：检测到 vendor 工具（nvidia-smi/rocm-smi/intel_gpu_top）
    才显示（SMART 同款哲学）；利用率走势图/显存/温度，工具调用全部
    超时防护
  - **阴影投影**：把对象（实例行）拖到侧边栏固定区/仪表盘固定区生成
    「投影」快捷方式（导航别名）——点击直达对象页、重复拖入幂等、
    右键打开/取消固定
  - i18n 9 新键 × 12 语言；回归 76–81 全绿

- **Object Panel（objects://）第二阶段（e2e 78/79/80/81）**：进程/传感器/
  背光/网络/电源五新类 + SVG 走势图 + 白名单写通道 + 存储 SMART 健康——
  设计见 `docs/ObjectPanel第二阶段可行性报告.md` / `详细设计.md`。
  - **进程类**：/proc 枚举（CPU% 差值采样、RSS、用户名），类页指标列 +
    排序条 + 3s 轮询，实例页终止（TERM 确认 / KILL 更严厉确认、自身进程
    保护）/nice 滑条 L1 + 恢复
  - **传感器**：hwmon 温度/风扇只读；**背光**：亮度滑条（三层校验写通道 +
    恢复原值；只读实例「先解锁再拖」——EACCES 自动 pkexec 回落）；
    **网络**：下行/上行速率、地址、状态 + 断开/连接开关（down 强警告确认、
    EPERM 自动 pkexec、lo 禁止）；**电源**：电量/状态/能量/循环次数 +
    类型行 + 空信息提示
  - **走势图**：主图 96px/子图 48px（后增为 144px/96px，见上）、圆角方形边框、位于文字行正下方，
    采样并入轮询（暂停即停采）
  - **SMART**：smartctl 一次性静态信息（检测到才显示、未检测到提示安装）；
  - **健壮性**：全部 sysfs/proc 读超时（读数 2s/枚举 1s）、实例 id 校验放宽
    （冒号/点实例修复）、读数连续失败「无法读取」占位、tty 权限预检（受限
    徽标、不开流）、设备热插拔事件订阅、根页空类隐藏
  - i18n 约 80 新键 × 12 语言；e2e 76–81 全套

- **/dev 特殊分类（v0.11.49-dev）**：分组开启时 `/dev` 根目录按设备
  类型分组（替代无意义的语义分组——设备文件 MIME 全落「其他」），
  组头序固定：文件夹 → **可挂载块设备** → **其他块设备** →
  **电传打字机(tty)** → **其他字符设备** → **链接** → **管道** →
  **套接字** → 其他。**仅 `/dev` 根生效**，子目录（/dev/disk、/dev/shm、
  /dev/pts 等挂载点内容）保持通用语义分组；分组关闭时仍平铺（目录
  优先）；搜索态（按目录聚簇）不经过。判定全部复用渲染层既有字段
  （零后端改动）：`mime`（inode/blockdevice/chardevice/fifo/socket/
  symlink）+ `isMountable`（分区/DM——块设备拆分依据）+ **symlinkTarget
  优先**（后端把可解析链接按目标分类——/dev/stdin → /proc/self/fd/0
  归字符设备、/dev/fd 归目录——但 /dev 下条目本质是链接，按
  symlinkTarget 存在性归链接组）；tty 判定 = 名字 console/ptmx/^tty/
  ^rfcomm（vcs/fb 等不在列）。实现：`fileUtils.ts` 的 `getDeviceGroup`/
  `DEV_GROUP_ORDER`/`groupingDirOf`（从首条目推断父目录）/
  `isDevGroupingList`；`sortFiles` 与 `flattenItems` 同源切换（排序与
  组头渲染一致）；主窗口/选择器/保存器自动同享；外观设置预览（假路径）
  不受影响。i18n 新增 7 键 × 12 语言。e2e 71 覆盖：组头序、目录/tty/
  字符设备/链接归组、块设备归两个块设备组之一（isMountable 拆分依赖
  /sys 状态不硬编码）、分组关闭平铺、普通目录语义分组回归——**虚拟
  列表滚动收集**（querySelectorAll 只见视口内行，页面内异步 IIFE 分步
  滚动；滚动元素是 react-window List 外层 div，非 .file-list-container）。

- **桌面条目 Exec 条件引号**：修复「设为默认文件
  管理器后，第三方应用『在文件管理器中显示』仍打开 Nautilus」——
  HoshinekoFM.desktop 此前无条件写 `Exec="<路径>" %U`（桌面条目规范
  允许引号，但 xdg-utils 的 Exec 解析 `desktop_file_to_binary`
  （`first_word` + `command -v`，**不剥引号**）把带引号的默认程序
  判定「不存在」→ 静默回落到系统级 `/usr/share/applications/
  mimeapps.list`（shared-mime-info 包自带
  `inode/directory=org.gnome.Nautilus.desktop`）→ 启动 Nautilus。
  GLib 系（`gio mime`/`gio open`）能正确解析引号，故 `gio mime`
  显示 HoshinekoFM 而 `xdg-mime` 显示 Nautilus 的错位。影响面：
  niri/Hyprland 等未注册桌面上所有走 xdg-open generic 分支的应用
  （Qt/Electron/Python「在文件管理器中显示」）都忽略用户默认。
  修复：**仅路径含保留字符（空格/引号/反斜杠等）时加引号转义，
  简单路径裸写**——`electron/launcherEntry.ts` 新增 `quoteExecArg`
  （launcherEntry 与 system.ts `buildDesktopEntry` 共用）；
  `scripts/system-integration/install.sh`/`uninstall.sh` 新增同语义
  `desktop_exec_arg` + `set_desktop_exec`（awk ENVIRON 透传字面值，
  sed 替换串会解释反斜杠）——安装统一 Exec、卸载恢复 APPIMAGE 路径
  均走条件引号，卸载检测兼容带/不带引号两种形态；根目录 install.sh
  同款。e2e 56 补「简单路径裸写不带引号」断言（含空格/引号路径仍
  引号转义，三种形态齐备）；e2e 18 断言更新为裸写形态。已装机器的
  条目在下次系统集成/默认文件管理器操作时自动重写。

## v0.11.48 — 已固定文件夹右键菜单 + Places 位置区右键菜单 + 回收站背景右键「属性」

- **已固定文件夹右键菜单（v0.11.48）**：右键侧边栏已固定
  文件夹按钮打开右键菜单，内容分两组（组间分界线隔开）：**第一组
  = 文件区文件夹右键菜单原样复用**，去掉「固定到侧边栏」「解压到
  当前文件夹」「压缩」三项、其余条目与分界线位置不变——App 把原
  menuItems IIFE 的 item 分支抽为 `buildItemContextMenu(item,
  selectedFiles, opts)`（文件区调用行为不变；固定项菜单传
  `hidePinSidebar/hideExtract/hideCompress` 三裁剪 + `onDeleted`
  回调），固定项构造最小 IFile（菜单动作只依赖路径/名称/目录标记，
  symlink/挂载点特殊项不出现）；**第二组 = 上移/下移/取消固定**
  （复用 `reorderPinnedDir` 越界 no-op 与 `unpinSidebarDir`；新 i18n
  键 `sidebar.pin_move_up/pin_move_down`，12 语言，「取消固定」复用
  `sidebar.unpin`）。**联动**：重命名成功（`useRenameDialog` 新增
  可选 `onRenamed` 回调，仅成功分支触发）→ 固定项名称/路径同步
  （旧按钮消失）；删除/永久删除成功（`onDeleted` 回调，失败不误毁
   按钮）→ 固定项按钮销毁。e2e 65 覆盖：菜单结构（含分界线数量与
   组序）、上移/下移换序、取消固定、重命名同步、删除进沙箱回收站
   + 永久删除后按钮销毁。
- **Places 位置区右键菜单（v0.11.48）**：右键侧边栏位置区
  条目（仪表盘/主页/下载/…/回收站）打开右键菜单——**仪表盘** =
  仅「打开」；**回收站** = 手写「打开 + 属性」两项（其余目录菜单
  条目对 `trash://` 虚拟路径无语义：终端 spawn 失败、固定生成
  `trash://` 字面条目、压缩/解压必然失败）；**其余位置** =
  `buildItemContextMenu` 最小 IFile 复用，裁剪 `hideCopy/hideCut/
  hideDelete/hideDeletePermanent/hideRename/hideExtract/hideCompress`
  （新增 BuildItemMenuOptions 裁剪项，文件区/固定项菜单不传 opts
  行为不变）——删空中段条目后两条相邻 divider 由新增
  `collapseMenuDividers` 折叠。「属性」经新增 `onProperties` 覆盖
  动作：先 `fs:stat` 补真实 mtime/size 再开对话框（最小 IFile 会
  显示 1970 时间戳；trash:// stat 无映射返回 null，改经
  `fs:get-dir-info` 取回收站 files 目录真实 mtime）。**后端
  get-directory-size trash 映射**：`fs.ts` 抽 `trashVirtualToReal`
  共享给 `fs:get-dir-info` 与 `system:get-directory-size`——回收站
  属性大小行对真实 files 目录跑 du（此前显示「无法获取」）。Sidebar
  经新可选 prop `onPlaceContextMenu(e, place)` 上报（仅 default
  变体——picker 不传无菜单），App `placeMenu` 状态渲染 ContextMenu。
  e2e 66 覆盖：仪表盘菜单唯一项「打开」+ 点击导航仪表盘；标准位置
  菜单 6 项 1 分界线（结构断言 + 打开导航 + 属性对话框位置/非 1970
  修改时间）；回收站菜单 2 项 0 分界线（打开导航 trash:// 视图 +
  属性位置行 `trash://` + 大小行非「无法获取」+ 修改时间非 1970）。
  无新 i18n 键（打开/属性均复用既有键）。
- **回收站背景右键菜单「属性」（v0.11.48）**：文件区回收站
   （trash://）空白处右键菜单此前只有「清空回收站/刷新」，现补
   「属性」第三项（两组分界线）——与普通目录背景菜单「属性」同款
   语义（回收站自身属性）：ExplorerTab `handleBackgroundContextMenu`
   的 trash:// 分支构造最小 IFile（名称 = `trash.title`、路径 =
   `trash://`）经 `onPropertiesFile` 上报。**App 属性补全链路统一**：
   原 `handlePropertiesFile`（直接开对话框）与位置菜单
   `openPlaceProperties` 合并为共享 `openPropertiesWithStat(file)`
   ——先 `fs:stat` 补全真实 mtime/size（背景菜单/搜索菜单/回收站
   背景菜单构造的最小 IFile 无真实元数据会显示 1970 时间戳），
   `trash://` stat 返回 null 改经 `fs:get-dir-info` 取回收站 files
   目录真实 mtime，都拿不到时保留传入值；大小行仍由 PropertiesGrid
   经 get-directory-size（含 trash 映射）异步计算。副作用改进：普通
   目录背景菜单「属性」此前 `mtime: new Date()` 假值，现为真实 stat
   mtime。e2e 67 覆盖：菜单结构（3 项 2 分界线）+ 属性对话框（位置
   行 `trash://`、修改时间非 1970、大小行非「无法获取」）。无新
   i18n 键。
- **对话框内拖选误关防护（v0.11.48 补充，e2e 70）**：带输入框的
   对话框里按住左键拖动选择、拖太快 mouseup 落在背景遮罩区时，浏览器
   在两端点的最近公共祖先（原生 `<dialog>` 元素）上合成 click——事件
   路径不经过 `.container`，md-dialog 的 `nextClickIsFromContent` 标志
   不会被置位，该 click 被 `handleDialogClick` 误判为遮罩点击 → 派发
   cancel → 关闭对话框（选择本身照常完成；真实遮罩点击的 mousedown
   起点在内容区外，标志不受影响照常关闭）。修复（`Dialog.tsx`
   useLayoutEffect）：window 捕获 mousedown 记录起点是否在 `.container`
   内（slotted 节点不在 container 子树内，contains 判不出——按
   composedPath 是否经过 container 判定）；host 捕获 click——起点在内、
   落点在外（composedPath 不含 container）时 `stopPropagation()` 吞掉，
   捕获阶段阻止事件深入 shadow 树、`<dialog>` 的 handleDialogClick
   不触发。e2e 70 覆盖：新建标签页目录二级对话框（带 backdrop）内
   拖选后对话框仍开 + 内部 input 选择非折叠（selectionStart<
   selectionEnd），回归同点真实遮罩点击（clickAt）照常关闭；
   验证方式：去掉 stopPropagation 后用例必挂于「不应关闭对话框」。
   无新 i18n 键。
- **地址栏按钮自动收缩（v0.11.48 补充）**：设置 → 外观新增「地址栏
   按钮自动收缩」开关（默认关闭，**确定时生效**——与全部设置项统一
   pending 草稿机制）——`settings.
   sortControlsAutoCollapse` 持久化（恢复默认设置重置）。
   **关（默认）= 现状**：右上角控件组收起把手与溢出菜单「展开控件」
   项都在、可手动切换，窄窗口自动换行（e2e 55 行为不变）；**开 =
   隐藏手动切换入口**（SortControls 新增 `autoCollapse` prop：展开态
   不渲染收起把手、折叠态溢出菜单不渲染「展开控件」项及其上方
   分界线——自动模式
   菜单 5 项、尾部无悬空分界线），控件组状态**自动推导**：窗口过窄自动切折叠菜单、
   宽度正常自动展开，判定条件与既有「展开态自动换行」相同（地址栏
   低于 240px）。**防振荡单向状态机**（`useAutoSortCollapse` hooks/）
   ——「换行即折叠、不换行即展开」会死循环（折叠后控件组 ~40px vs
   展开 ~286px，行能放下 → 解除换行 → 自动展开 → 又换行）：收缩 =
   展开态下 `wrapped === true`（与换行严格同源）；展开 = 折叠态下
   改测容器宽度 `clientWidth ≥ up(实测) + 8 + 240 + 8 + 展开态控件宽
   (实测，首启即折叠回落 286) + padding(实测——主窗口 16、选择器
   32) + 4(回差)`——两条件互斥无振荡。自动模式折叠态地址栏 min-width
   0（「更多」按钮与地址栏同行挤压、永不换行）；换行装饰线在自动
   模式抑制（换行只存在折叠前 1 帧）；SortControls 菜单残留守卫
   （折叠→展开切换时 menuOpen 渲染期归零，防止下次折叠凭空弹菜单）。
   选择器/保存器经 viewPrefs 快照注入继承（主窗口为权威，无会话
   覆盖——选择器无该设置的写入口）；自动模式开时手动折叠值被忽略、
   关闭自动恢复手动值。i18n 新增 `settings.sort_auto_collapse`
   （12 语言文件）。e2e 68 覆盖：默认关回归、设置开启立即生效（行
   click 即写 localStorage）、窄折叠/宽展开实时往返、折叠态地址栏
   低于 240px 压缩、溢出菜单 5 项无「展开控件」、选择器继承、恢复
   默认设置重置回手动模式。**e2e 55 宽度注入改为显式 `width`**：
   maxWidth 在窗口被 WM 固定窄于目标宽时完全失效（曾两度环境变化后
   整段失败），显式宽度使顶栏容器独立于窗口宽度。
- **全部设置项应用/确定时生效（v0.11.48 补充）**：设置对话框**全部**
   设置项统一 pending 草稿机制——对话框内更改（开关/视图模式按钮/
   图标大小滑条/下拉）只更新本地预览，底部三按钮（与主题颜色对话框
   同款）**取消**（text，丢弃草稿直接关闭）/ **应用**（tonal，保存
   不关闭，应用值变化经 props 同步 effect 把草稿重置为已应用值）/
   **确定**（filled，应用并关闭——原「完成」改名，`settings.done`
   × 12 语言 + 新键 `settings.apply` × 12）才写 localStorage（storage
   事件同步其余窗口）并经快照广播（选择器/保存器跟随）；**Escape/
   遮罩关闭 = 取消**（丢弃草稿不保存，「退出 = 确定」旧语义废弃）。
   覆盖此前立即生效的显示隐藏文件/视图模式/图标大小/实心图标/主页
   存储占用/计算目录大小/地址栏按钮自动收缩，以及二级对话框「新建
   标签页目录」（二级确认只写草稿，副标题展示草稿，外层应用/确定才
   应用）。打开对话框重置全部草稿 + 应用值外部变化时重置草稿（恢复
   默认设置/其他窗口变化后「确定」不把旧预览盖回）。**顶栏直接控件**
   （视图模式切换按钮/Ctrl+滚轮缩放/控件组收起把手/排序分组按钮）
   不在设置对话框内、无确定步骤，保持立即生效与立即同步。e2e
   04/57/68 补草稿断言（确定前不写持久化键）；04 补 Escape=取消回归
   （关闭 + 草稿丢弃、持久化键不变）；15/42/44/56/57/68/69 的
   「Escape = 确定」改走 harness `clickSettingsConfirm`（js 点击 open
   且含 `.settings-content` 的 md-dialog 的 `[slot="actions"]
   md-filled-button`——限定 actions 槽，内容区有视图模式等 filled
   按钮）；e2e 15/27 的 `.settings-row` 绝对下标定位改标签文本精确
   匹配（外观区新增行会移动下标，「标题栏」须精确匹配避免命中
   「标题栏显示完整路径」行）。
- **打开方式对话框确认即关窗（v0.11.48 补充）**：`OpenWithDialog
  handleConfirm` 原为等启动 IPC 完成（`await onSelect`）后才关窗——
  启动挂起/被拒时文件已打开但对话框残留不关。改为**先 `onClose()`
  再 `await onSelect`**（启动与关闭解耦）：确认即关闭（与 GNOME 等
  文件管理器同款语义），启动失败只经 toast 呈现；打开方式配置管理
  「快速导入」同链路不受影响。e2e 62/64 通过 + 挂起探针验证。
- **外观设置预览（v0.11.48 补充）**：设置对话框外观区顶部新增
  sticky 不可滚动预览区——文件区样例（隐藏 `.example.txt` / 长名
  `a_looooong_filename_picture.png`（缩略图 = 应用图标 `src/icon.svg`，
  Vite 资产导入）/ 文件夹 `folder`）随外观**草稿**即时变化：显示
  隐藏文件（关闭后隐藏条目消失）、视图样式（网格三列/列表行）、
  图标大小（图标/缩略图尺寸）、实心图标（filled 变体）、滚动文本
  （长名跑马灯容器出现）；分组开启时显示语义分组头（文件夹/图片/
  文档，与真实文件区分组同源）。滚动区离开顶部时预览区底部分界线
  着色（`--scrolled` 由 scroller 监听驱动）；sticky 与分界线机制
  复用主题颜色对话框同款（content slot padding 归零 + `.settings-
  content` 自管 + `:has() !important` 加高）。对话框高度 560→680→
  710（用户要求再增 30px）、
  宽度 560→640（长语言按钮不再被挤压截断，行内按钮 flex-shrink 0；
  **截断二次修复**——content-box 下 min-width 640 + padding 48 =
  688 超出对话框 640 上限被边缘裁剪，补 `box-sizing: border-box` +
  窄窗口上限 `min(640px, 100vw - 48px)`）。
  「滚动文本」设置行自行为区移入外观区（实心图标之后）。**精修**：
  预览背景卡（圆角 16px + `color-mix` 加深，明暗通用）；条目/组头/
  网格容器全面复用真实文件区类（`.file-list-container`/`.file-group-
  header`/`.grid-row-container`/`.file-grid-item`）；固定区 z-index 2
  （界面缩放滑杆内部 z-index 1 不得穿透覆盖）；预览高度 `45vh` 封顶
  （uiScale 放大时自适应预览曾高过整个 scroller 视口、遮住全部设置
  行）。e2e 69 覆盖：初始三条目+分组头+svg 缩略图、草稿五联动
  （确定前不写 localStorage）、吸顶与分界线显隐、分组关闭后无组头、
  背景卡/z-index 断言、预览卡 200px 二级滚动、「展开/收起预览」
  开关往返。**v0.11.48 再精修**：对话框高度 740px（两度 +30px）；
  sticky 固定区顶部「展开/收起预览」开关（三角指向切换目标，收起
  后固定区只剩开关细条、展开入口始终可达；状态持久化
  `settings.previewCollapsed` 默认展开、跨窗口同步、恢复默认设置
  重置）；
  预览卡固定 max-height 200px + 卡内二级滚动（替换 45vh 封顶，
  滚动条为 Dialog 注入的 M3 样式；用户再调低 240 → 210 → 200）。**v0.11.48 再精修（二）**：
  「显示隐藏文件」行移入外观区预览区下方（语言区下方独立行移除）；
  设置打开期间 **Ctrl+PgUp** 打开 portal 运行信息（PortalVersionDialog
  开发详情视图，标题「Portal 运行时状态」，现拉 getPortalRuntimeInfo，
  失败也打开）；**开发模式（未打包）下 .desktop 自动操作无效化**——
  `launcherOpsDisabled()`（`!app.isPackaged && !HOSHINEKO_E2E_
  LAUNCHER_EXEC`）使 ensure/remove 直接 no-op（不创建/删除 .desktop、
  不写 marker，开关值照常持久化），e2e 56 经该 env 显式启用覆盖链路。
  **预览区 previewMounted 守卫（e2e 42 回归暴露）**：预览样例复用
  `.file-list-item` 等真实文件区类，而关闭的设置对话框常驻 DOM——
  关闭后仍渲染会污染全局 `.file-list-item` 查询（e2e 全套「文件区
  已加载」信号首命中预览样例、真实顶栏未挂载时点击落空）——
   SettingsDialog 打开立即挂载、关闭延迟 300ms 卸载（覆盖关闭动画
    收尾期）；e2e 64 底部按钮断言随 settings.done 改名 完成|Done →
    确定|OK。


## v0.11.47 — 打开方式配置管理 + 对话框 Tab 滚动闪烁修复

- **打开方式配置管理（设置 → 行为）**：新增「打开方式配置管理」行
  （副标题常驻）→「进入」按钮打开二级对话框 `OpenRuleManagerDialog`
  （与设置同宽 512px、固定高 480px、带遮罩；列表区内部滚动，
  **底部提示在 actions 行与「完成」按钮同行、常驻不滚动**）。内容
  两段**用户配置先系统配置后**：
  - **用户配置**：列出全部 DefaultOpenRule 规则——标题 = 文件类型
    （`getMimeDisplayName`，附**常见文件后缀**如 `.txt, .log`，最多 6
    个加 …，主进程 `getExtensionsForMime` 由 EXT_TO_MIME 反向映射）、
    副标题 = `打开方式：exec`；悬停/聚焦显示编辑图标，点击进内联
    编辑——「编辑」+ 路径输入 + 清除配置/快速导入/取消/确认；
    **清除配置** = 草稿清空（含快速导入带入的 desktopFile/name 隐藏
    字段）；**快速导入** = 复用打开方式对话框（导入模式：`mime` prop
    直传按 MIME 查推荐程序——无文件路径场景；按钮文案「确认/OK」、
    隐藏设为默认行，确认把所选应用写入草稿不启动）；**输入为空确认
    = 删除配置回归系统默认**；`~`/`~/…` 展开家目录、`~file` 波浪号
    开头文件名保持字面量（组件内 `expandTilde` 只做前缀展开，不用
    expandAddressPath——它折叠整条 `..`/重复斜杠会破坏 exec 命令行
    参数）。段头「清除全部用户配置」按钮（遮罩确认 → 批量删除）。
  - **系统配置（只读）**：各层 mimeapps.list `[Default Applications]`
    合并（过滤 `inode/`/`x-scheme-handler/`/`x-content/`——fs:open 规则
    应用有 `stats.isFile()` 守卫，这些条目写用户规则永不生效；目录
    默认程序由「默认文件管理器」行独立管理）——标题 = 文件类型 +
    后缀、副标题 = 应用名（exec 为绝对路径时 `名称 · 路径`），悬停
    复制图标，**点击把配置按 DefaultOpenRule 格式写入用户配置目录**；
    被用户配置覆盖的条目显示 X（title「已被用户配置覆盖」）且点击
    无效；**无法解析 Exec 的条目**（桌面文件缺失——多为 mimeapps.list
    残留已卸载应用/未找到 snap 目录，或无 Exec 行）无图标、点击无效
    （title「无法复制」解释）——桌面文件搜索目录含 snap
    （`/var/lib/snapd/desktop/applications`）。
  - **恢复默认设置不清空用户规则**（规则是数据非设置，与固定项/
    最近文件同类——批量清空走对话框内「清除全部」）。
  - 后端：`openRules.ts` 加 `listOpenRules`/`clearAllOpenRules`；
    system.ts 加 `system:list-open-rules`（附 extensions）/
    `list-system-defaults`/`set-open-rule-mime`/`delete-open-rule-mime`/
    `clear-all-open-rules`/`get-recommended-apps-mime`（mime 入参校验
    合法形态防 shell 注入；推荐程序按 MIME 直查从 get-recommended-apps
    抽出共享 `getRecommendedAppsForMime`）。
- **对话框 Tab 遍历滚动闪烁修复（Dialog 焦点滚动校正）**：Chromium
  对移出视口的焦点目标默认居中滚动，旧实现 fixed 20ms 只校正一次——
  校正发生在首帧绘制之后 → 居中位置先绘制一帧再跳回（打开方式/
  打开方式管理对话框 Tab 遍历可见闪烁）。新实现：focusin 登记待校正
  目标 → 每个 scroll 事件 0ms 尾部 debounce 校正（滚动落定后、渲染前
  校正，只绘制终态）→ 校正后保持武装 400ms（浏览器焦点滚动会迟到
  回放——首段滚动后立即校正，约 50–100ms 后浏览器按原居中量再次
  滚动把校正顶掉；回放滚动事件再次触发校正，幂等）→ 滚轮/触摸/
  键盘（keydown 挂 window 捕获）立即放弃待校正，不与用户主动滚动
  争夺位置（彩蛋对话框 PgDn/PgUp 翻页不受干扰；Tab 引发的 keydown
  后紧跟 focusin 会重新登记）。校正语义不变（视口外贴顶/贴底、
  已完整可见且刚被焦点滚动时按方向回滚最小滚动）。
- **e2e 64**：设置入口 → 管理对话框打开（两段顺序/actions 行提示/
  后缀展示/复制图标/无 Exec 条目不可复制 + 悬停标题）→ 复制系统配置
  落盘 DefaultOpenRule + X 标记覆盖无效化 → 编辑（清除配置/`~` 展开/
  `~file` 字面量/空 = 删除恢复可复制）→ 快速导入（导入模式确定按钮/
  无设为默认行/草稿回写）→ 清除全部（遮罩确认）→「完成」返回设置。
  隔离：list-system-defaults/get-apps/get-recommended-apps-mime 换假
  handler；规则落盘断言主进程侧 waitRule 轮询。**回归**：27c 最小滚动
  校正、49 彩蛋翻页、62 打开规则、04/44 设置对话框全通过。
- **i18n**：新增 `settings.open_rule_manager`/`_desc`/`_enter` 与
  `openrule.title`/`user_section`/`system_section`/`user_empty`/
  `system_empty`/`user_subtitle`/`edit_title`/`exec_label`/`clear`/
  `quick_import`/`clear_all`/`clear_all_confirm`/`overridden`/
  `copy_unavailable`/`hint`（12 语言文件）。
- **自定义新标签页目录 `~` 支持与提示修正（v0.11.47 补充）**：二级
  对话框提示与错误文案中 `dashboard://` 改为 `app://dashboard`（12
  语言文件，含 `~` 支持说明；`dashboard://` 仍可作为旧别名输入并
  归一化，展示形态同样统一为 `app://dashboard`）。输入框新增接受
  `~` / `~/…`：确认时经 `getHomePath` 展开为家目录下绝对路径存储
  （词法折叠与地址栏 `expandAddressPath` 同源；取不到家目录时保持
  原样、打开时由 loadPath 报错，与不存在的目录同语义）；中文/日文
  IME 输入的全角 `～`（U+FF5E）前缀归一为 `~` 后被接受。校验
  `src/utils/newTabPath.ts`（`normalizeTildePrefix`/
  `expandNewTabPathTilde`），e2e 57 补 `~`/`~/xxx` 全链路断言（合法
  态 → 确认展开落盘 → 新标签页打开该目录）与全角 `～` 合法态；并以
  真实键盘事件注入（sendInputEvent char）额外验证非程序化输入路径。


## v0.11.46 — 打开方式默认规则 + 无默认处理程序跳转 + 地址栏路径语法

- **无默认处理程序打开 → 「打开方式」对话框（A 组）**：文件 MIME 未注册
  系统默认应用时，双击/右键「打开」不再经 xdg-open 按 octet-stream 交给
  浏览器弹「是否保存」——`fs:open` 先用 `detectMime` 取 MIME、经
  `xdg-mime query default` 查询默认处理程序（3s 超时；工具缺失/检测失败
  fail-open 按原行为），确无默认时返回哨兵 `OPEN_NO_HANDLER`
  （electron/handlers/fs.ts 与 src/utils/fileOperations.ts 同值），渲染层
  四处打开入口（App 右键菜单 / ExplorerTab 双击与 Enter / 搜索态菜单 /
  仪表盘最近访问）收到哨兵后直接弹出「打开方式」对话框。可执行文件
  直接执行路径不受影响（含 ENOEXEC 回退——回退也走同款检测）。
- **「以此应用作为默认打开方式」（B 组）**：打开方式对话框底部固定
  操作区（与取消/打开按钮同排、左对齐，不随程序列表滚动）新增勾选行
  （md-checkbox 纯展示化 + 外层 role=checkbox 接管交互，与三态开关
  同款防受控竞争模式）——勾选并打开成功后按 **MIME 键**写入
  `~/.config/HoshinekoFM/DefaultOpenRule/<mime转义>.json`
  （`electron/openRules.ts`：原子写 + 读取字段校验，损坏视为无规则）。
  `fs:open` 打开文件时**规则优先于系统默认**（也优先于无 handler 检测：
  有规则不弹对话框）——规则应用与「打开方式」共用同一条启动链路
  （`electron/openLaunch.ts` 抽出的 `launchWithApp`：gio launch 优先 +
  Exec 字段码回退，system:open-with 同源）。所选程序已是手动默认时
  勾选行换「还原默认打开方式」链接（无图标）——点击删除规则文件、
  关闭打开方式对话框并弹带遮罩 AlertDialog（标题「已还原」、正文
  「已还原为默认打开方式」）。新增 IPC：system:get/set/delete-open-rule
  （按文件路径参数，主进程检测 MIME）。
- **地址栏路径语法（C 组）**：`~` / `~/…` 展开家目录（经 fs:get-home）、
  `.` / `..` / `./x` / `../x` 相对地址栏当前显示路径做 POSIX 词法折叠、
  绝对路径同样折叠 `.`/`..`/重复斜杠——`src/utils/addressPath.ts`
  （normalizePosixPath / resolveRelativePath / expandAddressPath /
  looksLikePathInput，Omnibar handleSubmit 改 async 先取 home；编辑图标
  判定同源）。语义：软链接按词法父级（地址栏惯例，与 shell 逻辑 PWD
  不同）；`trash://…` 与仪表盘视为根级虚拟目录，`..` 越过根回落 `/`
  （仪表盘不渲染地址栏，无 UI 入口）；**波浪号开头的文件名**（如
  `~file.txt`）不算 `~` 语法，按搜索处理——修复输入文件名被误判为
  目录并弹「目录不存在」。
- **e2e 61/62/63**：61（无默认处理程序双击/右键弹打开方式对话框 + 有
  默认仍走 xdg-open 回归——PATH 假 xdg-mime/xdg-open）；62（勾选设为
  默认 → 规则落盘 + 双击走规则覆盖系统默认 / 还原链接删除规则 + 关闭
  对话框 + 提示弹窗 + 双击回落系统默认 / 规则优先于无系统默认——
  system:get-apps 换假应用 + 规则目录在沙箱 userData）；63（真实目录
  相对解析、`~` 家目录、trash:// 上 `..` 回落 `/`、无斜杠与带 `~` 文件
  名走搜索回归）。**e2e 55 修复**：主窗口换行断言从侧边栏显隐驱动改
  为顶栏容器 maxWidth 注入（窗口未被平铺 WM 固定为窄宽时侧边栏驱动
  永不触发换行，环境无关化）。e2e 27a 更新 Tab 序（勾选行停靠）。
- **i18n**：新增 `open_with.set_default` / `open_with.restore_default` /
  `open_with.restored_notice` / `open_with.restored_title`（12 语言文件）。

## v0.11.45.14 — 自定义新标签页目录 + 回收站子目录虚拟路径地址栏

- **自定义新标签页目录（设置 → 行为）**：新增「新建标签页目录」行
  （副标题常驻展示当前值）→「自定义」按钮打开二级对话框
  （`NewTabPathDialog`，样式与重命名对话框一致：OutlinedTextField +
  提示行，**带背景遮罩**——Dialog `backdrop` prop，叠在设置对话框
  之上）——支持绝对路径（如 `/home/user/Downloads`）、`dashboard://`
  （打开仪表盘，归一化为内部形态 `app://dashboard`）与 `trash://`
  （回收站本身，合法）/ `trash://文件夹名`（打开回收站或回收站中的
  目录）。校验规则在 `src/utils/newTabPath.ts`：绝对路径 / dashboard
  别名 / trash 前缀 + 相对段拒绝 `.`/`..`/空段（防止路径逃逸）；
  非法输入显示错误态 + 确认禁用；不校验目录存在性（不存在由新标签页
  loadPath 报错，与地址栏输入同语义）。确认即生效（对话框本身即
  草稿机制，无 pending 开关），持久化 `settings.newTabPath`（默认 `/`，
  恢复默认设置重置）。新建标签页三入口（TabBar + 按钮 / Ctrl+T /
  空状态按钮）统一从该键取初值。
- **回收站子目录虚拟路径地址栏（混合路径模型）**：打开回收站中的
  文件夹后，地址栏不再显示真实 `Trash/files` 绝对路径——不编辑时
  面包屑显示「回收站胶囊 / 文件夹名」，点击编辑按钮时输入框显示
  `trash://文件夹名` 虚拟路径。实现：currentPath 仍保持真实路径
  （文件操作/搜索/监听全部照常工作），仅显示层换算虚拟——
  `src/utils/trashPath.ts` 提供虚拟↔真实互转（非法段剔除防逃逸）；
  ExplorerTab `displayPath` 换算喂给 Omnibar/Breadcrumbs；`loadPath`
  解析 `trash://…` 虚拟路径（trashRoot 异步兜底重拉）、把回收站
  files 根归一化为 trash:// 视图（从子目录返回上级时清空/还原等
  回收站语义不丢）、支持 `dashboard://` 别名（地址栏手输同支持）；
  Breadcrumbs 回收站分支渲染「回收站胶囊 + 相对段」（胶囊/段的拖放
  落点经 ExplorerTab `resolveDropTarget` 换算真实路径）；Omnibar
  跳过虚拟路径的软链接检测（渲染期复位检测结果，避免 effect 内
  同步 setState 级联渲染）。
- **保存器背景右键「新建文件夹」**：仅保存模式（`config.mode ===
  'save'`）文件区空白处右键弹背景菜单，**只含「新建文件夹」一项**
  （无新建文件/粘贴/属性——文件名走底部输入框，其余无语义）；选择
  模式背景右键无任何菜单（handler 内 `isSave` 守卫早退，与「选择器
  不接收拖放」同源）。点击菜单项 → 复用主窗口的 `NameInputDialog`
  （`isDir` 确认补尾斜杠、同名冲突校验/安全名同源）；确认后
  `createDirectory` mkdir + 重载当前目录（列表出现新文件夹）。
  FileList 的 `onBackgroundContextMenu` 是可选 prop——选择器此前不传
  （无背景菜单），现在保存模式传入该 handler。
- **i18n**：新增 `settings.new_tab_path` / `settings.new_tab_path_edit` /
  `newtab.title` / `newtab.hint` / `newtab.invalid`（12 语言文件）。
- **e2e 57**：绝对路径 / dashboard 归一 / trash 根 / trash 子目录四类
  新标签页初值 + 设置对话框 UI 链路（背景遮罩注入 + 非法输入错误态
  与确认禁用 + trash:// 本身合法 + dashboard:// 归一化为
  app://dashboard）+ 回收站子目录面包屑「回收站胶囊 + 文件夹名」/
  编辑框 trash:// 虚拟路径 / 返回上级归一——坑：多标签页时隐藏标签页
  DOM 常驻，地址栏/文件区选择器必须限定在活动标签页 wrapper
  （`.content-area` 下 `display !== 'none'` 的子 div）内。e2e 44 补
  `settings.newTabPath` 恢复默认断言；回归 04/06/15/20/26/31/41/42/
  43/44/45/52/53/55 通过。**e2e 58**：保存模式背景右键菜单只含
  「新建文件夹」一项 + 点击 → NameInputDialog → 确认 mkdir（磁盘
  断言）+ 列表刷新 + 同名冲突错误态取消不创建 + 选择模式背景右键
  无菜单回归——菜单项是 `md-list-item` 不是 `.context-menu-item`；
  回归 06/38/41/43 通过。
- **回收站子目录预览虚拟路径**：预览面板预览回收站内目录时不再暴露
  真实 `Trash/files` 路径——ExplorerTab `previewState` 对 files 目录
  下的路径经 `realToTrashVirtual` 换算为 `trash://…`（与地址栏同款，
  trashRoot 依赖）；后端 `fs:get-dir-info` 接受 `trash://…` 虚拟路径
  （含子目录）映射到真实 files 子目录（相对段剔除 `.`/`..`/空段防
  逃逸，与前端 trashPath 同语义）——面板名称仍为文件夹名，悬停标题/
  属性网格位置行为虚拟路径（预览面板全文不得含 `.local/share/Trash`）。
- **终端虚拟目录回落家目录**：App 派生 `isVirtualTerminalDir`
  （`app://dashboard` / `dashboard://` / `trash://`）——左侧功能栏
  打开终端时 cwd 传 undefined（主进程 `cwd || os.homedir()` 回落 ~），
  此前虚拟路径当 cwd 传 node-pty spawn 失败、shell 立即退出；
  「在此打开终端」（terminalCwd）优先不受影响。
- **e2e 59**：回收站子目录预览标题/位置行虚拟断言 + 面板全文无
  `.local/share/Trash` + 记录型 terminal:spawn handler 断言三次 cwd
  （真实目录 = 该目录 / 仪表盘 = 空串 / 回收站根 = 空串——虚拟目录
  传空串由后端回落 ~）；回归 12/23/24/45/57 通过。
- **应用图标改用 SVG（.desktop 等位置）**：图标源从 `assets/icon.png`
  （实为 JPEG 内容）改为 `src/icon.svg`（SVG 矢量）——启动器条目复制
  落点随之从 `~/.local/share/icons/hicolor/512x512/hoshineko-fm.png` 改为
  `hicolor/scalable/hoshineko-fm.svg`（freedesktop 图标主题规范，SVG 归
  scalable 目录；launcherEntry.ts / main.ts / e2e harness 环境同源三处），
  `src/icon.svg` 经 extraResources 进打包产物（`resourcesPath/src/icon.svg`，
  dev 回落仓库文件）；系统集成 .desktop 开发分支（system.ts
  buildDesktopEntry）Icon= 同步改指 `<appPath>/src/icon.svg`；AppImage
  打包图标（electron-builder `linux.icon`，仅支持 PNG）仍用
  `assets/icon.png` 不变。e2e 56 更新（图标落点 scalable/hoshineko-fm.svg
  + 复制内容以 `<svg` 开头断言）。
- **缩略图缓存失效与重新缓存**：图片被改动（重命名/复制/移动/就地
  覆盖替换/删除后重建）后不再显示陈旧缩略图——`electron/fsUtils.ts`
  生成成功时记录**源内容戳**（mtimeMs+size）到点号前缀 sidecar
  （`~/.cache/hoshineko-fm/thumbnails/.{hash}.stamp`，e2e 计数与
  `getThumbnailCacheInfo` 统计均排除）。命中校验：内存 LRU 条目带
  `{cachePath, stamp, epoch}`——**同世代请求零 stat 快路径直返**
  （滚动风暴性能不回归），世代变化（FileList 在文件操作/目录刷新后
  bump thumbEpoch，经 `media://…?v=` 传入）时异步 stat 源文件比对戳——
  一致刷新 LRU 世代直返；不一致（覆盖/替换/编辑器保存）作废旧缓存
  文件+戳并重新生成；源已删除返回旧缓存（条目随刷新移除）；无戳
  （旧版本缓存）按当前源补录视为新鲜；内存命中但磁盘缓存消失（外部
  删除/清缓存竞争）作废条目走生成。e2e 60 覆盖（覆盖后缓存字节变化 +
  sidecar 戳更新 / 重命名新 key 生成 + 旧孤儿保留 / 旧路径重建重新
  生成 / 删除回退不崩溃）；e2e 30/34/35 回归通过（35 滚动风暴为
  环境性 flake，stash 对照与改动无关）。
- **外部应用「在文件管理器中显示」大目录定位（FileList scrollToRow
  冷缓存竞态修复）**：FileManager1 ShowItems 打开新窗口时文件区定位
  到目标文件（夹）——本仓库的 react-window 是定制版（rowHeight 可传
  函数），`scrollToRow` 按「最后已测量行」外推总高度：列表刚挂载时
  边界缓存只有已渲染行（容器未测量时仅 48px 分组头），外推总高严重
  偏小（48×301 ≈ 真实 60%）——滚动落点错且被过矮的 spacer 钳制，
  目标行不在视口内（此前 ShowItems/「定位到所在文件夹」对大目录停在
  半途、目标选不中）。修复：第一次 `scrollToRow` 同步把边界缓存扩展
  到目标行（行高按 rowHeight 精确计算），下一次渲染按扩展后的缓存
  重建 spacer 高度，**双 rAF 后再滚一次**按正确总高落位——两次调用
  必须隔一次渲染（实测双同步调用无效，第二次仍被旧 spacer 钳制）。
  e2e 17 补大目录 ShowItems 断言（300 文件目标第 250 个 → 选中 +
  条目在文件区视口内）；回归 01/21/25/42/57 通过。
- **UI 字体改用 Google Sans**：`src/index.css` 新增 `@font-face`
  （`'Google Sans VF'`，可变字体 wght 400–700，`font-display: swap`），
  `:root font-family` 与 `--md-ref-typeface-plain/brand` 首位换为
  Google Sans——中文/日文/韩文无 Google Sans 字形自动回落
  `Noto Sans SC`（与以往 Roboto 行为一致）；Roboto 20 个 @fontsource
  import 移除（bundle 减小约 1MB）。字体文件
  `src/assets/fonts/GoogleSans-Var.woff2` 由仓库根
  `fonts/GoogleSans-Var.ttf` 经 fonttools（`flavor='woff2'`，需
  brotli）转换（4.8MB → 1.5MB）——更新字体须重新转 woff2；图标字体
  （Material Symbols）与终端/预览等宽字体不受影响。回归 04/15/57
  通过。

## v0.11.45 — 标题栏 v 菜单「新建窗口」

- **菜单项**：标题栏左侧 v 菜单顶部新增「新建窗口」（`open_in_new` 图标）——
  点击后菜单由 ContextMenu 统一关闭，主进程创建新窗口（与
  second-instance「再次启动开新窗口」共用同一 `createWindow` 工厂，
  同一主进程共享后端；新窗口无启动路径，打开于仪表盘）。
- **菜单结构**：新建窗口 /（分隔线）/ 最大化（最大化时切「还原」）/
  最小化（平铺 WM 下隐藏）/（分隔线）/ 退出——平铺三条目（图标字号
  18/18/22）、堆叠四条目（18/18/22/22），与右侧按钮图标字号同源。
- **IPC 接线**：`registerWindowHandlers` 新增第二个可选参数
  `createNewWindow` 工厂（`createWindow` 定义在 main.ts，无法在
  window.ts 直接引用）——main.ts 注入 `() => void createWindow()`；
  工厂未注入时不注册 `window:new` 处理器（e2e harness 不触发时不受影响）。
  preload 暴露 `newWindow()`（`window:new`），`electron.d.ts` 同步声明。
- **i18n**：新增 `window.new` 键（12 语言文件）。
- **e2e 15 更新**：菜单条目数/图标字号断言按新结构更新（平铺三条目
  18/18/22、堆叠四条目，「还原」断言改按第二项），并新增「新建窗口」
  点击回归——点击后菜单关闭 + 创建第二窗口（打开于仪表盘标题
  「Hoshineko Nya~」）。

## v0.11.44 — 自动创建启动器条目（桌面快捷方式 / 应用程序菜单）

- **两个独立开关（设置 → 行为，默认开启，确定时生效）**：`settings.autoCreateDesktopEntry`
  （桌面快捷方式）与 `settings.autoCreateAppMenuEntry`（应用程序菜单条目）——
  **打开并确定 → 创建**（首次挂载按当前开关值创建，默认开 → 首启即建；主进程
  marker（userData 的 `launcher-entries.json`）保证**创建一次，删掉不补**——
  手动删文件不重建，已存在（用户自建/系统集成装过）绝不覆盖只补 marker）；
  **关闭并确定 → 删除条目并清 marker**（重新打开并确定 = 新的创建意图，可再建）；
  恢复默认设置补一次创建意图。删除只发生在确定操作的窗口（其他窗口经 storage
  同步后只走 ensure 幂等路径）。
- **条目内容**：`Type=Application / Name=HoshinekoFM / Exec="<路径>" %U /
  Terminal=false / Categories=Utility;FileTools;FileManager; /
  StartupWMClass=HoshinekoFM`——Exec 优先 `APPIMAGE` 环境变量（AppImage 形态
  稳定入口），回落进程路径；路径经桌面条目规范转义（反斜杠/引号）——
  **v0.11.49-dev 改为条件引号**：仅路径含保留字符（空格/引号/反斜杠等）时
  加引号转义、简单路径裸写（无条件加引号会被 xdg-utils 判定不存在而
  静默回落系统级默认，见顶部 v0.11.49-dev 条目）；
  `chmod 755` + `gio set metadata::trusted true`（GNOME 双击信任，best-effort）。
- **图标**：`src/icon.svg`（SVG 矢量）经 extraResources 进打包产物，启动时
  复制到 `~/.local/share/icons/hicolor/scalable/hoshineko-fm.svg` 稳定落点
  （AppImage 挂载路径每次随机，Icon= 必须引用不随版本变化的路径）；
  复制失败/源缺失省略 Icon 行（通用图标兜底）。
- **目录解析**：桌面目录走 Electron XDG 解析（中文「桌面」等本地化目录可用，
  回落 `~/Desktop`）；菜单目录走 `XDG_DATA_HOME`/`~/.local/share/applications`。
- **共享模块**：核心逻辑抽成 `electron/launcherEntry.ts`（同 backends.ts 模式，
  main.ts 与 e2e harness 同一代码路径，无手工副本）——`ensureLauncherEntry`
  （创建）与 `removeLauncherEntry`（删除 + 清 marker）两个入口；**marker
  读-改-写竞态**修复——desktop/appmenu 两路调用并行时后写者用旧快照整体
  替换会丢另一 kind 的标志，全部 ensure/remove 调用经进程内串行链排队执行。
- e2e 56 覆盖：默认开启创建两份条目（Exec 转义/图标复制/chmod/内容断言）、
  marker 幂等（手动删除后重载不重建）、确定时生效开关往返（关闭并确定 →
  实际删除文件并清 marker、重新打开并确定 → 再次创建）、APPIMAGE 优先、
  非法 kind 拒绝（ensure/remove 两通道）。
  i18n 新增 4 键 × 12 语言文件。

## v0.11.43 — 顶栏布局调整 + 右上角控件组折叠 + 地址栏压缩自动换行

- **顶栏布局调整**：左右 padding 统一 8px——返回上级键距左侧分界线与距
  地址栏间隙（gap 8px）一致；排序控件组/收起把手贴紧右边界（与标签页栏
  新建标签按钮 8px 同款，左右对称）。
- **SortControls 控件组折叠（A1 方案）**：主窗口/选择器/保存器三处共用的
  右上角排序/分组控件组支持收起与展开——展开态五按钮右端加「收起」把手
  （chevron_right 指向折叠方向，与排序键之间加分隔线）；折叠态仅剩「更多」
  按钮（tune，**仅搜索强制分组时 filled**——分组开关自身状态不改变按钮
  高亮，避免「更多」被误读为激活态），点击弹出 `md-menu` 溢出菜单
  （`positioning="popover"` 锚定「更多」按钮），6 个条目：分组（勾选标记，
  搜索强制分组时禁用）、视图切换、三项排序（当前项勾选 + 升/降箭头，
  点当前项翻转方向）、「展开控件」——折叠后无需展开即可完成全部操作，
  展开只是让常用操作少一次点击。
- **持久化与同步**：新键 `settings.sortControlsCollapsed`（默认展开，
  恢复默认设置重置）属**立即同步组**——`PickerViewPrefs` 扩展
  `sortControlsCollapsed`（sanitize 可选向后兼容旧快照，缺省 false；
  main.ts / harness 手工副本 / electron/handlers/picker.ts 同源类型三处
  同步），主窗口一变即广播；选择器/保存器经快照注入继承 + 实时跟随，
  选择器内切换走 `sortControlsCollapsedOverride` 会话覆盖（与
  viewModeOverride 同款语义：GUI 模式只写共享 localStorage 双向同步，
  服务模式注入优先时写覆盖、收到广播即清除，主窗口为权威）。
- **顶栏控件组自动换行**：地址栏压缩过度（低于
  `OMNIBAR_MIN_WIDTH_EXPANDED`=240px）且控件组为展开态时，右上角按钮
  自动换到第二行（`margin-left: auto` 右对齐）、地址栏独占第一行；
  折叠态地址栏 min-width 0 可无限收缩、永不换行。纯 flex 实现（顶栏
  容器 `flex-wrap: wrap` + 地址栏分区条件 min-width），窗口/内容区宽度
  变化实时往返，无 JS 状态、无振荡风险；主窗口顶栏与选择器/保存器
  `picker-topbar` 同款。**换行底部分界线**：`useTopBarWrap`（hooks/）
  ResizeObserver 实时检测换行（排序分区顶边 ≥ 地址栏分区底边），
  换行时顶栏底部画 outline-variant 分界线（常驻 1px 占位、未换行
  透明防跳动；换行时 padding-bottom 8px 让分界线下移 8px）；检测仅
  驱动装饰样式不参与布局，无反馈回路；选择器 config 异步到达时经
  `active` 依赖重挂观察器。
- **技术细节**：`md/index.ts` 的 Menu 包装补 events（`onOpened`/`onClosed`
  ——lit-react 不会自动映射自定义事件，不声明则 TS 直接拒绝）；open 受控
  时菜单项 onClick 内先同步关菜单（md-menu 内部关闭经动画异步派发
  closed）；键盘分区 TOP_BAR_BTN_SELECTOR 通用选择器自动纳入把手/更多
  按钮，折叠态分区 ←/→ 退化为自循环（无害）。溢出菜单条目紧凑化
  （`SortControls.css`：`--md-menu-item-one-line-container-height` 40px
  与右键菜单同款，缺省 56px 太宽松）；「更多」按钮仅搜索强制分组时
  filled（分组开关自身状态不改变按钮高亮，避免被误读为激活态），
  菜单分组项文案用 `sort.grouping`（「分组」，按钮 tooltip 仍是
  「切换分组」）。**菜单项键盘激活修复**：md-menu-item 键盘 Enter/Space
  只派发 `close-menu`、不合成 click（@material/web
  MenuItemController.onKeydown）——动作另挂 `onCloseMenu`
  （md/index.ts 的 MenuItem 包装显式声明事件），按
  `detail.reason.kind === 'keydown'` + `reason.key` 过滤执行（Escape
  同样派发 close-menu 必须忽略），鼠标点击仍走 onClick（click 也派发
  close-menu reason='click-selection'，不重复执行）。
- i18n：新增 `sort.collapse` / `sort.more` / `sort.expand` /
  `sort.grouping`（12 语言文件）。
- e2e 54（`54-sort-controls-collapse.test.cjs`）：主窗口折叠/菜单执行
  分组与排序/「展开控件」恢复/重载保持 + 选择器继承与广播实时跟随 +
  选择器内折叠会话覆盖与权威恢复 + GUI 模式（关闭注入）storage 双向
  同步 + 保存器同款折叠按钮（按钮/菜单项按图标 ligature 定位 locale
  无关）；e2e 55（`55-topbar-wrap.test.cjs`）：内容区变窄换行/变宽回
  单行实时往返 + 折叠态不换行（地址栏压缩低于 240px 断言）+ 回收站
  视图 + 选择器/保存器同款（宽度驱动经侧边栏隐藏与顶栏 maxWidth 注入
  ——平铺 WM 下 `win.setSize` 无效）。e2e 25/26/41/42/51 回归通过。

## v0.11.42 — 固定项排序拖拽误导高亮修复 + 选择器/保存器拒绝拖放

- **固定项排序拖拽不触发文件落点误导高亮**：侧边栏固定区排序拖拽是
  仅排序语义的纯 HTML5 会话（dataTransfer 只有 text/plain 源索引，不设
  DragContext、不发起原生 OS 拖拽），而文件落点目标此前不区分拖拽
  类型——拖动固定项经过文件区文件夹条目、地址栏面包屑胶囊时出现
  「可放置」的误导性高亮，地址栏背景/文件区背景/终端给 copy/move
  光标提示（标签页有 dragState 守卫，但残留陈旧 dragState 时仍会
  误高亮）。修复：`src/utils/pinReorderDrag.ts` 全局标志（dragstart
  置 true、dragend 置 false——HTML5 规范保证 dragend 必派发），六个
  文件落点处理器（FileList 文件夹 dragover/drop、Breadcrumbs 胶囊
  dragenter、地址栏背景、文件区背景、TabBar、终端）守卫早退（不
  preventDefault → 浏览器默认不接受，无高亮无光标提示）；排序拖拽
  自身链路不受影响。
- **选择器/保存器不接收任何拖放**：拖动任何可拖动控件（侧边栏固定项、
  文件条目、外部文件）经过选择器/保存器窗口时，文件区文件夹条目与
  地址栏胶囊此前同样显示误导高亮、地址栏背景给光标提示。修复：
  FileList 文件夹落点按 `onDropOnFolder` 是否存在门控（选择器不传）；
  Omnibar/Breadcrumbs 的 `onDropFiles`/`onDropExternalFiles` 改为可选
  （选择器不传 → 落点管线为 null → dragover/dragenter/drop 全部早退）；
  选择器/保存器窗口内不再有任何拖放接收点。
- e2e 52（`52-pin-drag-no-highlight.test.cjs`）：合成 DragEvent——
  拖拽期间对标签页/面包屑胶囊/文件夹条目派发 dragover/dragenter
  断言无 `.drag-over` 类 + dragstart→dragover→drop 完整换序回归；
  e2e 53（`53-picker-no-drop.test.cjs`）：选择器内胶囊/文件夹条目
  无高亮且 defaultPrevented=false、地址栏背景不被接受 + 主窗口同款
  合成事件仍高亮/接受（回归）。全套 e2e 53 套通过。

## v0.11.41 — Ctrl+滚轮图标缩放 + 右上角视图模式切换按钮

- **Ctrl+滚轮图标缩放**（主窗口/选择器/保存器同款手势）：光标在文件区
  （`.file-list-container`）上按 Ctrl+滚轮按设置滑条同范围/步进
  （16–128px±8）调整图标大小——与设置对话框的「图标大小」滑条完全同源
  （范围/步进常量抽到 `src/utils/iconZoom.ts`，滑条与快捷键共用）。
  主窗口缩放即写 `settings.iconSize`（立即同步组）：GUI 模式选择器经
  共享 session 的 storage 事件实时跟随，服务模式选择器/保存器经
  viewPrefs 快照广播实时跟随；选择器/保存器内缩放同样生效——GUI 模式
  写共享 localStorage 双向同步，服务模式（userData 隔离、注入值优先）
  经 `iconSizeOverride` **会话覆盖**立即生效，收到下一次主窗口广播即
  清除覆盖（主窗口为权威）。对话框/右键菜单打开时不响应；窗口级
  非被动监听阻止默认滚动（React 受控 onWheel 是 passive 的、无效）。
- **右上角视图模式切换按钮**（主窗口/选择器/保存器共用 SortControls）：
  分类开关右侧新增**单个切换按钮**，图标/tooltip 显示切换目标（列表
  模式显示网格图标），点击翻转网格/列表——与设置对话框同键
  `settings.viewMode`（立即同步组，跨窗口/快照广播自动生效）；选择器内
  切换走 `viewModeOverride` 会话覆盖（与图标缩放同款语义：GUI 模式只写
  共享 localStorage 双向同步，服务模式注入优先时写覆盖、收到广播即
  清除）。
- i18n：新增 `sort.switch_to_grid` / `sort.switch_to_list`（12 语言文件）。
- e2e 50（`50-ctrl-wheel-zoom.test.cjs`）：主窗口缩放持久化键与图标
  宽度断言 + 打开中的选择器实时跟随 + 选择器内缩放会话覆盖 + 主窗口
  变化覆盖 + GUI 模式（关闭注入）双向同步；e2e 51
  （`51-view-mode-toggle.test.cjs`）：主窗口/选择器切换按钮翻转断言 +
  注入继承与实时跟随 + 会话覆盖与权威恢复 + GUI 模式双向同步（按钮按
  图标 ligature 定位，locale 无关）。全套 e2e 51 套通过。

## v0.11.40 — 加入彩蛋

- **加入彩蛋**：设置对话框打开期间按 **Ctrl+PgDn** 弹出「Hoshineko
  Nya~」对话框（M3 样式 + 叠层遮罩，与设置对话框同宽 560px）——
  标题固定不随语言，内容为 HoshinekoAkihara.png 与 Transgender Pride
  旗纵向排列（固定 293px 宽锁定渲染尺寸，不随对话框宽度/窗口高度
  缩放）；底部为分割线 + 贡献声明 + 「一些链接」outlined 按钮横向
  排列（HoshinekoFM讨论群 / 星奈的频道 / Project Trans，经
  `shell:open-external` 用系统浏览器打开，按钮文案为专有名词不随
  语言）；确定按钮关闭。
- 交互细节：内容溢出时 PgDn/PgUp 翻页滚动（内容无焦点元素，打开时
  焦点在 scroller 外的确定按钮上——拦截按键手动滚动 shadow
  scroller，焦点在 scroller 内时交还默认行为）；打开时**无任何高亮
  且滚动置顶**（原生 `showModal()` 强制聚焦首个按钮会出现
  `:focus-visible` 高亮环——autofocus 目标改为内容顶部 0×0 焦点锚点，
  承接初始焦点、不进 Tab 序，Tab 后才选中首个按钮显示边框；高内容
  容器的聚焦滚动校正不再滚到底部）；普通 PgDn（无 Ctrl）不触发，
  portal 版本弹窗打开期间不生效（其 PgDn 有独立语义）。
- i18n：新增 `dialog.button.ok` / `nya.contribution` / `nya.links`
  键（12 语言文件）。
- e2e 49（`49-nya-dialog.test.cjs`）：触发守卫（未开设置不弹/普通
  PgDn 不弹）、同宽与图片固定尺寸断言、底部区块与三链接按钮
  openExternal 地址精确断言（测试内替换 `shell:open-external`
  handler 录制）、打开时焦点锚点无高亮 + 滚动置顶、Tab 选中首按钮、
  矮窗口 PgDn/PgUp 翻页回归。e2e 04/27/39 回归通过。

## v0.11.39 修复 — 一键重装失败（busctl 无主总线名炸掉安装流程）

- **问题**：版本更新后「一键重装」失败——第一次执行击杀旧常驻
  进程后中断，重试永远停在「[user] 清理 portal/FileManager1
  常驻进程」，实际被报安装失败。
- **根因**：`bus_owner_pid` 里 `timeout 5 busctl --user status <名字> |
  awk` 在 `set -o pipefail` 下，busctl 对**无主总线名**以非零退出
  （dbus-broker：`Failed to get credentials: No such device or
  address`）——管线失败经命令替换 `pid="$(bus_owner_pid …)"` 在
  `set -e` 下当场终止整个安装脚本。重装流程第一次「清理」击杀旧常驻
  成功后，第二次「清理」时名字已无主 → 脚本死；重试时第一次「清理」
  即死。这是 v0.11.33 引入重装路径时就存在的潜伏缺陷——此前从未
  触发过真实重装，e2e 39 又全程 `HOSHINEKO_SKIP_SERVICE_KILL=1`
  跳过 kill 路径，一直未暴露。
- **修复**：`bus_owner_pid` 末行加 `|| true` 吞掉非零退出码（名字
  无主是正常状态，输出空 → 调用方 continue）；`kill_pid_escalate`
  加固——新增 `proc_dead`（kill -0 失败**或** `/proc/<pid>/status`
  State=Z 僵尸）判死（僵尸对 SIGKILL 无效、父进程未收割时曾误报
  「仍存活」导致失败），TERM 送达失败时区分 ESRCH 竞态（进程已在
  解析与击杀之间自行退出，视为已清理）与 EPERM（真失败）。
- e2e 48（`48-integration-kill-path.test.cjs`）：PATH 影子化假
  busctl/systemctl/pkill/pgrep/xdg-mime + 沙箱 HOME/USER_BIN，
  不设跳过实测 kill 路径——总线名无主重装成功回归 + 假常驻
  （`exec -a 'HoshinekoFM --portal' sleep 300`）击杀与僵尸判定。
  e2e 39/18/37 回归通过。

## v0.11.39 — 侧边栏固定文件夹拖拽排序

- **固定文件夹拖拽排序（places 栏固定区）**：固定区条目可拖拽
  （HTML5 DnD，仅排序语义）——拖起后**源条目隐藏本体**（只显示跟随
  鼠标的拖拽图像），拖到目标条目时按其**上/下半区**在对应位置生成
  **空占位按钮（虚线边界）**：上半区 = 插到该项前面、下半区 = 插到
  后面（悬停最后一项下半区即放到末尾），松手确认落位。此拖拽仅用于
  调整顺序：位置/设备/添加按钮/文件列表等其他区域一律不接收（落下
  即回弹复原）。
- **防抖与稳定性**：静态列表 + 占位槽模型（列表本身不随拖拽移位，
  反馈只有占位一个元素——相比早期「实时重排」版本彻底消除反馈回路
  振荡）；上/下半区分界 ±4px 死区（光标在中线附近微抖不翻转插入
  位置），drop 时在死区内提交**当前显示的占位间隙**（所见即所得）。
- **拖拽图像时序**：源条目隐藏延迟到 `requestAnimationFrame`——先让
  浏览器截取拖拽图像再隐藏本体（否则截到空白拖影），`ref` 守卫
  「起拖瞬间松手」竞态；源条目仍保留在 DOM（display:none，挂列表
  末尾）保证 ESC 取消时 dragend 正常派发、状态清理。
- **持久化与同步**：顺序经 `sidebar.pinned`（localStorage）持久化，
  复用既有同步通道——主窗口之间 storage 事件实时同步；主窗口
  `app:set-pinned-dirs` 上报快照 → watcher 广播，**打开中的选择器/
  保存器实时跟随新顺序**（含连续多次排序）。选择器/保存器固定区
  **只读**：条目不可拖拽（draggable 关闭）、无移除按钮，不允许改变
  顺序。
- e2e 47（`47-pinned-reorder-sync.test.cjs`）：跨窗口 localStorage 写入
  （等价于另一主窗口完成排序）→ 主窗口实时变序断言 + 打开中的选择器
  实时跟随两次连续排序断言 + 主窗口条目 draggable=true / 选择器
  draggable=false 断言。e2e 25/32/46 回归通过。

## v0.11.38 — 平铺 WM 最小化修复 / 回收站目录预览 / 标题栏与侧边栏细节

- **问题**：平铺窗口管理器（i3/sway/hyprland/niri 等）不实现
  iconify（`_NET_WM_STATE_HIDDEN`）语义——用户手动开启自定义标题栏
  后点击最小化，窗口被 WM 隐藏后无从恢复，表现为「卡死」。
- **隐藏入口**：`TitleBar` 新增 `hideMinimize` prop（JSDoc 说明平铺
  WM 语义）——检测到平铺 WM（`detectedWm.kind === 'tiling'`）时，
  右侧最小化按钮与 v 菜单「最小化」项一并隐藏（保留最大化/关闭）；
  App 与 FilePicker 两处渲染点同步传入。检测失败/fallback 常规桌面
  时按钮照常显示（安全默认）。
- **根因兜底**：`window:minimize` handler 在平铺 WM 下 no-op——
  `detectWindowManager` 从 system.ts 导出（原为模块私有），window.ts
  复用同一探测链；绕过 UI 的直接 IPC 调用也不会把窗口送进无法恢复
  的状态（v 菜单/按钮隐藏只是入口层，主进程层兜底根治）。
- e2e 15 改造：平铺分支断言控制区仅剩 最大化/关闭（字号 18/22）、
  无 `.title-bar-btn-min`、v 菜单两条目、`minimizeWindow()` 直接调用
  不进入最小化态；临时置 `process.env.XDG_CURRENT_DESKTOP=GNOME`
  （detect 在 invoke 时读环境变量，测试进程即主进程）覆盖堆叠分支
  断言三按钮（22/18/22）、v 菜单三条目与最小化/恢复全链路，测后
  恢复环境再断言跟随系统隐藏分支。
- **回收站目录属性预览修复**：开启预览切到回收站（trash://）且未选中
  条目时，预览面板此前显示「无法预览」——`fs:get-dir-info` 的路径校验
  （`startsWith('/')`）先于 trash:// 映射执行，虚拟路径被 INVALID_PATH
  拦下，映射成为死代码。校验现放行 `trash://`（映射到真实回收站
  files 目录后再 stat），面板正常展示真实目录的属性（位置行显示虚拟
  名 trash://，大小经解析出的真实路径 du）；e2e 45 覆盖（面板标题
  trash:// + 属性网格出现 + 无「无法预览」占位）。
- **v 菜单最大化项随状态切换**：标题栏 v 菜单首项在窗口最大化时显示
  「还原」（图标同步切换为还原图标），未最大化时显示「最大化」——
  与右侧按钮的 title/图标语义一致（复用 `window.restore` 键）；
  e2e 15 补断言（最大化后重开菜单按 /还原|Restore/ 匹配）。
- **侧边栏区块间隔**：Places 栏的 位置/固定文件夹/设备 区块标题与
  上一区块内容此前无缝衔接——非首区块（`.sidebar-section:not(:first-
  child):not(.sidebar-pin-section)`）标题上方新增 16px 间隔；首区块
  贴顶与「添加固定」按钮区（保持与列表条目一致的 4px 间距）不受影响。
- **标题栏开关三态逻辑修正（跟随系统 / 开 / 关）**：设置页标题栏开关
  此前直接把 `onClick` 挂在受控 `md-switch` 上——md-switch 内部有独立
  checkbox 状态机，与 React 受控赋值存在时序竞争，跟随系统模式下
  「点两次才生效」。现与主题明暗开关同构：md-switch 纯展示化
  （`pointer-events: none` + 内部 input 移出 Tab 序），交互由外层
  `role=switch` 容器接管（键盘 Enter/Space 显式激活），草稿只经
  **函数式更新**计算——语义：按下「跟随系统」→ 切换为跟随模式
  （null）；手动模式点开关 → 普通取反；**跟随模式点开关 → 退出跟随
  + 切换模式（新值 = 生效值的反）**。统一逻辑写入
  `docs/跟随系统设置项目逻辑.md`（新增同款开关必须遵循）；
  e2e 15 补真实指针点击回归（跟随模式下点一次即退出跟随并切为开）。
- **可执行文件打开修复（.AppImage 等）**：带扩展名的可执行映像
  （`.AppImage`/`.bin` 等，X_OK 位 + MIME ∈ x-elf/x-executable/
  x-pie-executable/x-sharedlib）双击/右键「打开」此前经 xdg-open 处理——
  系统无注册 handler 时按 octet-stream 交给浏览器弹「是否保存此文件」。
  `fs:open` 现与无扩展名可执行文件同语义**直接执行**（spawn，cwd =
  文件所在目录，ENOEXEC 回退 xdg-open）；非可执行 MIME（如 .sh
  脚本仍交编辑器）与无 X_OK 位的文件行为不变；e2e 03d 覆盖
  （双击 + 右键两条链路，脚本落标记文件断言）。
- **固定目录嵌套高亮修复**：A 与嵌套的 A/B 同时固定、打开 B 时，
  A 的图标也变实心——固定项图标此前用 `currentPath.startsWith(path)`
  前缀判定（高亮 pill 已是精确匹配，图标与之不一致）。现与高亮一致
  改为精确匹配（`currentPath === item.path`）：仅当前打开的固定项
  实心；e2e 46 覆盖（A/B 双固定互斥实心断言 + 反向验证）。
- 验证：`npx tsc -b`、`npm run lint` 通过；e2e 03/15/24/27/32/44/45/46 通过。

## v0.11.36 — 搜索分类抑制逻辑修正

- **搜索失败复位**：主窗口与选择器/保存器搜索失败（或后端不可用）时
  不再停留在搜索态——复位搜索状态并重载当前目录，恢复到普通浏览视图。
  此前失败后文件区仍是旧目录内容、右上角分类开关却被搜索态锁定，
  点击无效且无任何反馈。
- **回收站搜索不参与搜索分类**：回收站内搜索是按名称过滤虚拟目录，
  条目所在目录统一为 Trash/files，无按目录分类语义——不再锁定分类
  开关、不再按目录聚簇分组（回落普通语义分组，组头不再误导）。
- **选择器/保存器搜索分类聚簇修复**：`sortedFiles` 补上与主窗口一致的
  `sortFilesByDir` 分支——此前搜索结果按名称/大小/日期全局排序，同
  目录条目被打散、同一目录组头重复出现（分类开关高亮宣称已按目录
  分组，实际显示错误）。
- 主窗口新增派生状态 `searchGroupActive`（搜索中 + 搜索分类开启 +
  非回收站），分类开关强制锁定、按目录聚簇排序、分组渲染三处同源。
- **目录切换滚动回顶**：FileList 在 `currentPath` 变化时 `scrollToRow(0)`——
  react-window 复用滚动容器、条目数变化不自动复位，此前进入新目录
  停留在旧目录滚动位置（主窗口/选择器/保存器同源修复）；同一路径
  刷新（fs 事件/重命名/粘贴等）不触发，保持位置不跳动；效果声明在
  scrollToFileName 之前，定位/揭示流程先回顶再滚到目标行。

## v0.11.35 — 重装后旧 portal 仍在应答根治：总线名精确击杀 + 安装后立即接管

- **根因**：旧常驻清理（`kill_stale_services`）此前只按 cmdline 模式
  `pkill -f 'HoshinekoFM.*--portal'` 发一次 SIGTERM——AppImage 被改名/
  非标准路径启动的常驻匹配不到，挂死/忙死的常驻 TERM 无效，导致重装后
  旧 portal 仍持总线名应答。
- **脚本增强**（install.sh / uninstall.sh 的 `kill_stale_services`）：
  - 首选 `busctl --user status <总线名>` 解析拥有者 PID 精确击杀（不依赖
    cmdline 长相），`timeout 5` 防挂起；
  - 拥有者非服务形态（cmdline 无 `--portal`/`--filemanager1`，如正在
    运行的 GUI）时**不杀**，仅输出警告提示重启应用（安装脚本由 GUI
    调用，杀 GUI 等于自杀且丢未落盘数据）；
  - TERM → 最多 5 秒等待 → 仍存活升级 KILL → 再验证退出；
  - pkill 模式匹配降级为兜底（覆盖其他会话总线残留/无 busctl 环境），
    同样带升级与验证；`HOSHINEKO_SKIP_SERVICE_KILL=1` 守卫不变。
- **安装/卸载/重装成功后立即重新注册后端**：`registerSystemHandlers`
  新增 `onIntegrationChanged` 回调（main.ts 注入 `reRegisterBackends`，
  与会话总线重启同链路），脚本已验证击杀后本窗口直接以新代码接管
  总线名——无需重启应用即由新版本应答；`setupPortalFileChooser` /
  `setupFileManager1` 注册名时若名字被**本进程既有连接**持有
  （GetConnectionUnixProcessID 比对 PID）视为注册成功，避免重注册
  误报冲突。
- **文案**：重装/安装/卸载结果提示改为「已立即接管，无需重启」
  （12 语言），版本弹窗提示改为前置说明；新增
  `settings.portal_version_reinstalled_hint` 键。

## v0.11.34 — 默认配置 + 恢复默认设置 + 选择器本地化 + 滚动文本确认生效

- **默认配置（首次使用，无保存设置时）**：语言跟随系统、显示隐藏文件
  开、**列表模式**（原网格）、**图标 48px**（原 64）、UI 100%、实心图标
  关、主题颜色与明暗跟随系统、标题栏跟随系统、完整路径关、**滚动文本
  关**（原开）、搜索分类开、home 存储占用关、文件预览关、计算目录大小
  开——App.tsx 与 FilePicker 回落默认值同步修改（`settings.viewMode` =
  `'list'`、`settings.iconSize` = 48、`settings.marqueeEnabled` = false）。
- **恢复默认设置**（`src/components/SettingsDialog.tsx` + App.tsx
  `handleRestoreDefaults`）：设置底部「默认配置」区域（行为设置底部新增
  分界线 + 关于分界线上方区域）内按钮 → 带背景遮罩 ConfirmDialog
  （确认/取消）→ 确认后全部个性化设置重置为上述默认值（语言回
  'auto'、主题/明暗/标题栏回 null），setter 写 localStorage 触发跨窗口
  storage 同步、快照上报 effect 自动落盘；对话框内旧预览经 props 同步
  effect 重置，确定（退出）不会把旧预览盖回。
- **滚动文本/文件预览开关确认时生效**：与语言/完整路径同款 pending 机制——对话框
  内切换只改预览，确定/退出才应用（此前开关即改）。
- **选择器/保存器本地化**：
  - 标题文本改为渲染期派生（此前挂载时 t() 一次存入 state，语言切换后
    标题栏停留在旧语言）；
  - `pickerSettings` 新增 `locale`（确认时同步组，sanitize：'auto' 或
    `xx-XX`，可选字段向后兼容旧快照）——服务模式选择器经快照注入 +
    `picker:settings-changed` 广播应用与 GUI 相同语言（标题、按钮、
    筛选器等全部文本），GUI 模式走共享 localStorage 的 storage 事件；
    全部 12 个语言文件补齐新增键并核对 308 个源码用键无缺失。
- e2e 44 新增：恢复默认设置（取消不变/确认全量断言/旧预览不盖回）、
  滚动文本确认生效、选择器语言注入 + 广播标题实时切换；e2e 15/20/29
  适配跑马灯新默认（显式开启）。

## v0.11.34 — 选择器/保存器 GUI 模式设置回落（标题栏完整路径失效修复）

- **根因**：真实 `createWindow` 只在服务模式（`SERVICE_ONLY_MODE`）注入
  快照（`electron/main.ts`），GUI 模式选择器（侧边栏固定目录、壁纸选择、
  仪表盘打开等）与主窗口共享 session 却无人传递
  `searchGroupByDir` / `showFullPathTitle`——FilePicker 此前对这两个键
  **没有 localStorage 回落**，恒为默认 false：标题栏完整路径在 GUI 模式
  选择器/保存器里完全不显示（用户报告的「标题栏同步没生效」），搜索分类
  同样失效。
- **修复**（`src/components/FilePicker.tsx`）：新增
  `localSearchGroupByDir` / `localShowFullPathTitle`（`useLocalStorage`
  读与主窗口同一组键，默认值一致 true/false），`pickerSettings` 注入/
  广播值优先、否则回落本地——**新窗口创建时挂载即取当前设置（打开时
  同步）**，主窗口设置确定后经 storage 事件实时跟随；服务模式注入路径
  不受影响。
- **harness 对齐 main.ts**（`scripts/e2e/harness.cjs`）：快照注入加开关
  `h.setPickerSnapshotInjection(false)`（默认 true = 服务模式语义，
  e2e 32/33/40/41 不变）；`pickerConfigByWindow.set` 移出注入块无条件
  登记（与 main.ts 一致——此前 GUI 模式模拟下 get-config 为 null，
  选择器白屏）。e2e 43 新增：关闭注入后选择器打开即显示完整路径标题、
  主窗口写入后标题回落、搜索分类默认分组 + 关闭实时生效。

## v0.11.34 — 搜索分类确定时生效 + 搜索态强制分组按钮

- **设置项改名**：`settings.search_group_by_dir` 文本改为
  「搜索结果按所在目录分类」（全部语言同步更新：en-US 为
  「Group search results by directory」等）。
- **确定时生效**（`src/components/SettingsDialog.tsx`）：搜索分类开关与
  标题栏完整路径同款 pending 机制——对话框内切换只改预览，按下确定/
  退出（退出 = 确定）才真正应用（此前开关即改）。App.tsx 的
  `app:set-picker-settings` 上报随确认后的状态变化走同一条链路同步到
  服务模式选择器/保存器（`picker:settings-changed` 广播实时跟随）。
- **搜索态强制分组按钮**（`src/components/SortControls.tsx` 新增
  `groupingForced`）：搜索分类开启且搜索页面打开时，右上角分类按钮
  强制高亮（filled 变体）且点击无效（onClick 置空），退出搜索后恢复
  可点——主窗口（ExplorerTab）与选择器/保存器（FilePicker）一致
  （`groupingForced={searchActive && searchGroupByDir}`）。按钮不用
  `disabled` 属性：禁用态会置灰，与「强制高亮」矛盾。
- 同步规则文档（`同步规则.md`）更新：确认时同步组两项设置主窗口内部
  亦确认时生效（三方同拍），并补充强制分组按钮行为。
- e2e 42（新增）：改名文本定位 + 对话框内切换不生效 + Escape 确定生效
  + 搜索态强制高亮/点击无效 + 退出搜索恢复可点；e2e 41 扩展：选择器
  搜索态强制高亮/点击无效/退出恢复断言。

## v0.11.33 — 选择器搜索对齐主窗口 + 标题栏完整路径同步

- **选择器搜索升级**（`src/components/FilePicker.tsx`）：与主窗口同款——
  搜索态显示结果计数 + 清除按钮 + 类型（文件/文件夹）/最小/最大大小
  筛选器（同一条 `system:search` IPC，类型选择即重搜、大小输入 Enter
  提交），搜索结果按注入的 `searchGroupByDir` 分组（组头 = 目录路径）。
- **标题栏完整路径同步**（确认时同步组新增 `showFullPathTitle`）：
  设置里启用「标题栏显示完整路径」并确定后，portal 窗口标题显示为
  「选择文件夹：完整目录」/「保存文件：完整目录」等（`pickerTitle` +
  `：` + `currentPath`），关闭时回落仅模式标题；经 `app:set-picker-settings`
  快照 + `picker:settings-changed` 广播，打开中的选择器/保存器实时跟随。
- e2e 41 扩展：settings 注入双字段断言 + 标题完整路径开启/广播回落断言
  + 选择器搜索筛选器与分组头断言。

## v0.11.33 — 选择器同步规则（立即同步组 + 确认时同步组）

- **规则**（新增 `同步规则.md`，项目根目录）：
  - **立即同步组**：视图模式（网格/列表，设置内但例外立即）、图标大小、
    隐藏文件、实心图标、跑马灯、**分类与否、排序方式**——主窗口一变即
    经快照 + 广播同步到服务模式选择器/保存器；
  - **确认时同步组**：设置对话框里开关的个性化设置（如搜索分类），
    主窗口设置按下确定/退出时才同步。
- **实现**：
  - `picker-prefs.json`（viewPrefs）扩展 sortBy/sortOrder/groupingEnabled
    ——App.tsx 立即上报；FilePicker 注入值优先（主窗口为权威，选择器内
    本地调整在下一次主窗口变化时被覆盖；GUI 模式回落共享 localStorage）；
  - 新增 `picker-settings.json` 快照 + `app:set-picker-settings` IPC +
    `pickerConfig.settings` 注入 + `picker:settings-changed` 广播——
    App.tsx 在设置关闭（退出=确定）与挂载时上报；
  - FilePicker 搜索态新增 `searchActive`，搜索结果按注入的
    searchGroupByDir 分组（`groupByDir`，组头 = 目录路径）；
  - sanitize 扩展与 harness 手工副本同步。
- e2e 41：立即组（分类/排序注入 + 实时广播出现分组头）+ 确认时组
  （settings 注入 + 搜索分类渲染）；e2e 26/33 同步改为全字段上报
  （真实 App 挂载即上报默认 viewPrefs，localStorage 预置已失效）。

## v0.11.33 — 预览区/统计区/终端层级调整

- **调整**（`src/components/FilePreviewPanel.css`、
  `src/components/TerminalPanel.css`、`src/components/ExplorerTab.tsx`）：
  层级定为 **文件区（静态）< 统计区（z 101）< 预览区（z 200）<
  内置终端（z 300）**——预览区压过统计区（终端打开时预览底延伸贴紧
  终端标题栏，其底部叠在统计区上方）；统计区此前 z 101 压过了静态的
  终端，给终端补 `position: relative; z-index: 300`、预览补 z 200，
  三者均位于内置终端下层。

## v0.11.33 — 状态栏不透明化并压过文件区

- **现象**：文件区底部统计区（底线 + 「N 个项目」）背景透明——内置
  终端打开时文件区经负外边距延伸到状态栏下方（贴紧终端标题栏的既有
  设计），文件（夹）、选区与框选器透过状态栏可见，鼠标亦可能穿透到
  文件区。
- **修复**（`src/components/StatusBar.tsx`）：背景改不透明的
  `--md-sys-color-surface-container-low`（与文件区同色无缝衔接）；
  底线改 `--md-sys-color-outline-variant`（原 `--border-color` 仅在生成
  主题中存在，fallback 下底线不渲染）；文字改
  `--md-sys-color-on-surface-variant`；`position: relative; z-index: 101`
  ——压过 `.selection-box`（z-index 100），状态栏盖在文件内容与鼠标
  框选器上方，鼠标不再穿透。

## v0.11.33 — 标签页栏分界线 + 整体下移

- **调整**（`src/index.css`、`src/components/TabBar.css`、
  `src/components/Sidebar.css`）：文件区与标签页栏区之间加分界线
  （`.tab-header-bar` 底部 1px outline-variant）；标签页栏整体略微下移
  ——`.tab-bar` 上 padding 8 → 12px（胶囊与分界线随之下移 4px，
  胶囊底边 52 → 56）；侧边栏首节标题下边距同步 +4（9.5 → 13.5），
  保持列表起点与标签胶囊底边平齐（实测 56 = 56）。

## v0.11.33 — 标签页栏背景还原（仅配色撤回）

- **调整**（`src/index.css`、`src/components/TabBar.css`）：撤回标签页栏
  并入 Places 配色的部分——`.tab-header-bar` 背景还原为文件区同色
  （surface-container-low）；高度对齐（颜色区底线 = 标签胶囊底线）、
  底部分界线取消、首标签左缘对齐均保留。

## v0.11.33 — 标签页栏并入 Places 配色区域（取消分界线）

- **调整**（`src/index.css`、`src/components/TabBar.css`）：取消标签页栏
  下方横向分界线；标签页栏区域改用与 Places 相同的配色——公共色抽成
  `:root` 的 `--hoshineko-places-bg`（color-mix 对半混合功能栏与文件区
  两色，随 M3 取色重解），`.tab-header-bar` 着此色、内部 `.tab-bar`
  背景透明透出；**颜色区底线与标签胶囊底线对齐**——`.tab-bar` 高度
  48→44（content-box 总高 52）+ `align-items: flex-end`，标签胶囊位置
  不变（上 12/下 52），原来胶囊下方 4px 空余去除，区域底边即胶囊底边。

## v0.11.33 — Places 单独配色区域（取消竖向分界线）

- **调整**（`src/index.css`、`src/components/Sidebar.css`）：取消 Places
  与文件区之间的竖向分界线；Places 改为单独颜色区域——深度介于左侧
  功能栏（surface-container）与文件区（surface-container-low）之间：
  M3 高程阶梯上两者相邻无现成 token，用 `color-mix` 对半混合两者；
  两色均取自主题变量，设置里的 M3 取色变化时自动跟随重解。标签页栏
  下方横向分界线保留。

## v0.11.33 — 侧边栏/标签页栏分界线

- **新增**（`src/index.css`）：
  - Places 与文件区之间的竖向分界线：`.main-content` 左边缘 1px
    `--md-sys-color-outline-variant`（自上而下贯穿整个内容区高度）；
  - 标签页栏下方的横向分界线：`.tab-header-bar` 底部同色 1px（从
    Places 分界线处延伸至窗口最右）。

## v0.11.33 — 侧边栏设备胶囊统一高度

- **现象**：places 栏设备条目（U 盘分区等）胶囊高 48px，与其他胶囊
  条目（固定文件夹、仪表盘等）56px 不一致。
- **修复**（`src/components/Sidebar.css`）：`.sidebar-partition` 高度
  48px → 56px，与 `.sidebar-item` 统一（分区条目虽为两行布局——名称 +
  挂载点副标题，M3 Navigation Drawer 带副文本条目同为 56px）；
  GVfs 卷条目复用同一类，一并统一。

## v0.11.33 — 保存器跟随系统明暗修复（与主窗口同一条检测链）

- **现象**（DMS 暗色环境实测）：明暗主题选「跟随系统」时主窗口正确
  跟随暗色，但保存器/选择器变成亮色——保存器注入 `darkMode=null` 时走
  `nativeTheme.themeSource='system'`，正是主窗口 v0.11.31 修过的坑：
  Chromium 在 Linux 上不读 XDG appearance portal 的 color-scheme（DMS
  只写 gsettings，Chromium 看不见），暗色环境被判成亮色。
- **修复**（`src/components/FilePicker.tsx`、`electron/main.ts`）：
  - 保存器的「跟随系统」改与主窗口同一条路径：经 `theme:detect-color-scheme`
    后端检测链（DMS→GNOME→KDE→fallback 暗色）显式落 dark/light，
    并订阅 `theme:system-scheme-changed` 广播实时跟随系统明暗切换；
  - `startColorSchemeWatcher`（gsettings monitor + 30s 定时兜底）改为
    **服务模式也启动**——常驻进程的保存器/选择器注入 darkMode=null 时
    需要系统明暗变化的实时广播（此前只在 GUI 模式启动；无窗口时广播
    为空转，无副作用）。

## v0.11.33 — 确认主题后颜色同步到选择器/保存器（theme 快照注入）

- **现象**：主题设置确认后，颜色没有同步到选择器和保存器——服务模式
  常驻进程（`--portal`/`--filemanager1`）的选择器/保存器窗口 userData
  与 GUI 隔离，读不到 GUI 的 `settings.theme`/`settings.darkMode`，
  永远显示默认主题（GUI 会话内的选择器经 storage 事件同步正常，实测
  不受影响——此前 `theme:preview` 广播移除后服务模式选择器连预览期
  的颜色跟随也失去了）。
- **修复**（`electron/main.ts`、`electron/handlers/picker.ts`、
  `electron/preload.ts`、`src/App.tsx`、`src/components/FilePicker.tsx`）：
  - GUI 经新 IPC `app:set-theme-snapshot` 上报 `settings.theme` +
    `settings.darkMode`（App.tsx 在两者变化时调用），主进程 sanitize 后
    原子落盘 `theme-snapshot.json`（与固定项/选择器偏好快照同一机制）；
  - 服务模式创建选择器/保存器窗口时从快照注入 `pickerConfig.theme`
    （每次现读，GUI 改动下次弹窗即生效）；FilePicker 优先取注入值、
    GUI 模式回落共享 session 的 localStorage；
  - **实时继承**：常驻进程快照监听（startSnapshotWatcher）扩展第三文件，
    变化广播 `picker:theme-changed`——打开中的选择器/保存器不重开窗口
    即切换主题；明暗经注入的 darkMode 调 `theme:set-source`（nativeTheme
    进程级，常驻进程只服务选择器/保存器窗口）；
  - 注入快照经 sanitize（kind 白名单 + 字段类型校验），非法整体丢弃；
    调用方经 picker:open 传入的 theme 字段被白名单忽略（不可伪造）。
- e2e 40：注入断言（getPickerConfig 含 theme + #app-theme 生成整套变量）、
  颜色通道实时广播断言（换种子 primary 变化）、非法快照丢弃断言
  （第二个选择器不注入）；明暗通道不在 harness 断言——主窗口 App 的
  跟随系统检测会与选择器竞争 themeSource，服务模式下无 GUI 窗口无此竞争。

## v0.11.33 — 主题设置固定预览区（预览卡 + 明暗开关 sticky）

- **现象**：主题设置内容较长（预览卡 + 明暗开关 + 预设色盘 + 特殊颜色 +
  调色盘行），滚动到底部调颜色/壁纸时预览卡已滚出视口，看不到调整效果。
- **修复**（`src/components/ThemeColorDialog.{tsx,css}`）：预览卡与明暗开关
  包进 `.theme-color-fixed` 固定区——`position: sticky; top: 0` 钉在
  md-dialog shadow 内 `.scroller` 顶部（headline 之下），其余设置照常在其
  下方滚动，滚动全程预览始终可见；不透明背景（对话框表面同色）遮住从
  下方滚过的内容。纯 CSS 方案，不动 Dialog 组件与键盘焦点滚动校正；
  sticky 保留布局占位，未滚动时外观与原布局一致。
- **迭代（滚动区空间）**：明暗开关与预览卡间距收紧 20px → 10px
  （固定区更矮）；对话框整体加高 560px → 640px——md-dialog 的
  max-height 在 shadow `:host` 上，文档级普通规则压不过 shadow 规则，
  用 `md-dialog:has(.theme-color-fixed) { max-height: ... !important }`
  覆盖（`:has()` 限定仅主题颜色对话框），滚动区获得更多垂直空间。
- **迭代（间距对齐设置主页 + 条件分隔线）**：固定区标题间距与设置主页
  实测对齐——标题文字距上边 24px（同 headline 槽 padding-top）、标题文字
  底到预览 24px（标题 margin-bottom 14 + 固定区 gap 10，同设置主页标题底
  到首个控件 16 底垫 + 8 顶垫）；对话框加高至 670px，滚动区可见高度不变
  （实测 scroller 590 - 固定区 281 = 309，与原 560 - 251 一致）。分隔线改
  **仅滚动后显示**（有内容被固定区遮住时）：透明 1px 常驻占位、滚动时
  着色（无布局位移）——滚动状态经 Dialog 新增 `onScrollerReady` 回调拿
  到**当前打开周期**的 shadow `.scroller`（md-dialog 每次打开重挂载全新
   元素，自行定位会拿到已替换的旧元素），组件挂 scroll 监听写入
   `--scrolled` 类。
- **迭代（滚到底隐藏底部横线）**：md-dialog 内置底部分隔线的
  isAtScrollBottom 判定在本对话框失效——内容高度带亚像素（圆形色盘
  aspect-ratio 产生 0.125px 小数），滚到底时 bottom anchor 仍在视口外
  亚像素距离、IntersectionObserver 恒不判相交，底线恒显示。修复：内置
  线经 `--md-divider-color: transparent`（自定义属性继承穿透 shadow）
  透明化，改为自绘——`md-dialog:has(.theme-color-fixed--show-bottom)
  > div[slot="actions"] { border-top: 1px }`，非底部显示、滚到底隐藏
  （--show-bottom 类由组件按 scrollTop 判定写入，1px 容差吸收取整误差）。
- **迭代（sticky 位移与分隔线）**：实测定位两个问题——
  - **固定区随滚动先微动一次**：md-dialog shadow 给内容槽包装层
    （Dialog 组件的 `div[slot=content]`）加 `padding-top: 8px`
    （`.scrollable.has-headline` 规则），它是 sticky 固定区的直接父级
    padding——固定区自然位置在滚动口下方 8px，滚动前 8px 先位移再吸附。
    修复：`md-dialog:has(.theme-color-fixed) > div[slot="content"]
    { padding: 0 !important }` 归零，间距改由内容层自管（固定区
    `margin: 0 -24px` 扩进侧 padding 保证背景横向铺满遮住滚过内容）。
  - **滚动后标题下出现横线但位置不对**：md-dialog 对带 headline 的
    对话框滚动时在标题下画内置分隔线（show-top-divider，shadow 内部
    无法定位/移除）——主题对话框改 `noHeadline`（Dialog 新增可选 prop，
    标题移入固定区 `.theme-color-title`，M3 headline-small 样式），内置
    线随 headline 消失，固定区底部自绘 1px 分隔线（outline-variant）
    标出固定区/滚动区边界；标题随固定区始终可见。

## v0.11.33 — 主题颜色调整改为仅预览卡变色（确定才全局应用）

- **现象**：主题设置里选择预设/壁纸取色/自定义颜色时**全局立即变色**并
  广播到所有窗口（含选择器），取消才回退——调整过程本身就在扰动整个
  应用，不符合「调整只改预览、确定才应用」的预期。
- **修复**（`src/components/ThemeColorDialog.tsx`、`src/services/ThemeService.ts`、
  `electron/main.ts`、`electron/preload.ts`、`src/components/FilePicker.tsx`）：
  - 颜色选择（预设/壁纸/DMS/matugen/自定义）改为经
    `ThemeService.resolveThemeVars` 解析出明暗变量表（生成 CSS 但**不注入**），
    仅以内联样式覆盖预览卡（与明暗草稿同一机制）——应用其余部分与所有
    窗口保持已保存主题；
  - 「应用」/「确定」才保存配置并经 `useLocalStorage` storage 事件跨窗口
    同步全局应用（明暗草稿语义不变：开关同样只改预览卡）；
  - 取消仅丢弃草稿——调整期间无任何全局改动，不再需要快照回滚；
  - **移除 `theme:preview` / `theme:preview-end` 预览广播 IPC**（仅服务于
    旧的即时全局预览；preload/electron.d.ts/App/FilePicker 订阅与 main.ts
    + e2e harness 手工副本同步删除）。
- e2e 05 重写：选择预设后本窗口与 B 的 `#app-theme` 均不变 + 预览卡出现
  内联变量覆盖；点「确定」后本窗口更新为所选预设且 A/B 注入 CSS 一致。

## v0.11.33 — portal 版本不一致检测 + 一键重装（版本号文件 / 启动弹窗 / reinstall.sh）

- **背景**：升级 AppImage 后，portal 目录里的 `hoshineko.portal` 与
  `/usr/local/bin/HoshinekoFM` 仍是旧版安装时写入的——D-Bus 激活拿到的
  还是旧代码（旧版保存对话框等行为差异静默生效），此前只能靠文档提醒
  手动重装，无任何应用内提示。
- **版本号文件**（`install.sh` root 级）：安装 portal 时把当前版本写入
  `<portal目录>/hoshineko.version`（值 = `app.getVersion()`，经
  `runIntegrationScript` 注入 `HOSHINEKO_VERSION` 并显式透传 pkexec）；
  卸载时一并移除。`HOSHINEKO_PORTALS_DIR` 可覆盖 portal 目录（沙箱/e2e 用）。
- **启动版本检查**（`electron/handlers/system.ts` `system:get-portal-runtime-info`
  + `src/components/PortalVersionDialog.tsx`）：
  - portal 已安装（`hoshineko.portal` 存在）且版本号文件与当前版本不一致
    → 弹 `PortalVersionDialog`（每次会话一次，取消不记忆、每次启动弹）；
  - **版本号文件缺失不弹**（视为旧流程残留/不完整安装——曾有用户部分
    安装后误弹）；
  - 打包版弹窗双按钮：**取消**（什么都不做）/ **一键重装**（卸载 + 安装
    新版 portal，正文含重启生效提示）；开发版弹窗仅取消 + **portal 运行时
    诊断详情**（版本对比/安装状态/后端注册结果/冲突报告）；打包版弹窗内
    按 **PgDn** 切换开发详情（调试入口）。
- **reinstall.sh**（新增，`scripts/system-integration/`）：一键重装执行体——
  source install.sh/uninstall.sh 复用函数（两脚本主入口加 `BASH_SOURCE`
  守卫可被 source），卸载 + 安装合并为**单次 pkexec 授权**（分别跑两脚本
  会弹两次密码框）；root 级先卸载后安装原子完成；遵守全部沙箱环境变量。
  `runIntegrationScript` 跑 reinstall.sh 时把两个依赖脚本一并复制到临时
  目录（此前只复制目标脚本 → source 行「没有那个文件或目录」失败）。
- **portal 相关操作结果 toast → 带遮罩 AlertDialog**（`portalNotice`）：
  系统集成安装/卸载、一键重装、会话总线重启的成功与失败都弹对话框
  （错误细节截尾 400 字符进正文）——portal 故障属需用户明确知晓级别，
  toast 易被忽略；默认文件管理器/缩略图缓存等非 portal 项仍走 toast。
- **冲突弹窗抑制**：版本不一致时只弹版本弹窗（`portalVersionMismatchRef`
  抑制冲突弹窗——重装一并解决旧版占名冲突，两个遮罩弹窗不叠层）。
- e2e 39：版本检查链路（未安装不弹 / 版本文件缺失不弹 / 不一致弹开发
  详情 + 取消关闭 / PgDn 无副作用）+ reinstall IPC（回归 source 依赖复制
  bug）+ reinstall.sh 脚本形态（--user-only 幂等 / 假 pkexec EXIT trap 回归）。

## v0.11.33 — 保存器重名冲突弹窗（覆盖/自动重命名/手动重命名）

- **现象**：保存器（portal SaveFile）保存到已存在同名的目录条目时**直接
  静默回传路径**——调用方覆盖写入，用户没有选择机会；即使弹冲突提示，
  列表也只显示原名（如 `A`），实际落盘却是自动重命名结果（`A_2`），误导。
- **修复**（`src/components/FilePicker.tsx`、`src/components/ConflictDialog.tsx`）：
  - 保存模式确认（页脚按钮 / 文件名输入框 Enter / 双击文件）统一先
    `checkSaveConflict`——`existsBatch` 以真实文件系统为准（列表可能处于
    搜索/过滤态），目标存在则弹与复制/移动同款 `ConflictDialog`：
    - **覆盖**：skip 模式改标「覆盖（替换现有文件）」，按原名回传；
    - **自动重命名**：回传安全名（`A_2` 等，`generateSafeName`）；
    - **手动重命名**：逐项编辑 + 实时冲突校验，留空 = 取消此项（弹窗
      保持等待输入）；「取消」只关弹窗留在选择器。
  - **自动重命名预览**：skip/自动重命名模式的文件列表由「仅显示原名」
    改为「原名 → 新名」，新名高亮（`conflict-rename-result`），不再误导。
  - 附带修复：`dialog.conflict.skip` 文案此前未传条目数（英文/俄文
    显示 `undefined`）；自动重命名现在附带 `renames` 映射（复制/移动
    流程行为不变，保存器直接取安全名回传）。
- e2e 38：portal SaveFile 重名链路三条路径——自动重命名（含列表预览
  断言）、覆盖（skip radio）、冲突弹窗取消后选择器保留；均不依赖真实
  覆盖写入（只断言 resolvePicker 回传的 URI）。

## v0.11.33 — portal 冲突警告弹窗 + 重启会话总线按钮常驻

- **现象**：portal 后端被旧版常驻/僵尸占名时只有一条 warning toast——
  易被忽略；「重启会话总线」（僵尸占名唯一有效的清除手段）按钮仅在
  unresponsive 冲突态出现，无冲突时想手动恢复总线没有入口。
- **修复**（`src/App.tsx`、`src/components/SettingsDialog.tsx`、
  `src/components/AlertDialog.tsx`）：
  - 新增 `AlertDialog`（backdrop 遮罩、单按钮）：portal 冲突
    （outdated/noVersion/unresponsive）启动查询与设置打开刷新都经
    `maybeAlertPortalConflict` **弹一次**带遮罩的警告对话框（ref 守卫
    防重复），详情仍常驻设置页「系统集成」行副标题。
  - 设置页「重启会话总线」行移除 unresponsive 条件，**常驻显示**
    （无冲突时作为总线异常的手动恢复手段）。
- i18n 12 语言补齐 `settings.backend_conflict_alert_title`。

## v0.11.33 — 会话总线重启（僵尸占名一键清除，移除 usocket）

- **背景**：后端进程异常崩溃会泄漏会话总线连接——总线名被「僵尸」占
  有且无进程可杀（`unresponsive` 冲突态），此前只能注销重登或等总线
  随会话结束，期间 portal 文件对话框完全不可用。
- **修复**（`electron/handlers/system.ts`、`electron/main.ts`、
  `electron/handlers/{portalFileChooser,fileManager1}.ts`）：
  - `system:restart-session-bus` 依次尝试 `systemctl --user restart
    dbus-broker.service` / `dbus.service`（30s 超时）；成功后经
    `registerSystemHandlers(onSessionBusRestarted)` 回调延迟 2.5s
    **重新注册 D-Bus 后端**并作废冲突探测缓存（`resetBackendConflictCache`）。
  - portal/fm1 后端挂 `bus.on('error')` 空监听：总线重启断开连接时
    dbus-next 的 error 事件无监听会直接抛出导致主进程崩溃——旧连接作废、
    新连接重取名字。
  - **移除 `usocket` 依赖**（dbus-next optional 依赖，FD 传递/abstract
    套接字）：其原生 addon（2016 年代）在 Electron 43 下有 libuv 句柄
    use-after-free——`bus.disconnect()` 偶发 SIGSEGV 或退出时主线程死循环
    挂起，且泄漏总线连接 FD（**僵尸占名根因之一**）。移除后 dbus-next
    回退 `net.Socket`（`unix:path=` 地址不受影响；abstract 地址的旧 X11
    会话注册失败属已知取舍）。
  - 集成脚本 systemctl restart 改 `--no-block` + `timeout 20` 双保险：
    portal 单元卡在 activating（总线被僵尸占名拖死）时阻塞式 restart
    永久挂起，安装/卸载流程永不返回、按钮一直忙碌禁用。
- e2e 37：PATH 前置假 systemctl 测 IPC 契约（成败两条路径），**绝不
  重启真实总线**。

## v0.11.33 — 后端总线名冲突运行时版本探测（方案 B）

- **现象**：portal/FileManager1 后端注册名失败（旧版常驻占名）时只有
  一条 console 日志——GUI 用户看不到任何提示，portal 请求仍被旧版后端
  应答（旧版行为差异静默生效）。
- **修复**（`electron/handlers/backendInfo.ts`、`system.ts`、
  `main.ts`）：
  - 两个后端对象暴露只读 `Version` 属性；注册失败时
    `startBackendConflictQuery` 探测占名者版本（方法调用 5s 超时）：
    - `outdated`：版本不同 → 建议卸载重装系统集成；
    - `noVersion`：无版本属性（更旧构建）→ 同上；
    - `unresponsive`：无响应（僵尸占名）→ 建议重启会话总线（v0.11.33
      的会话总线重启按钮）；
    - `sameVersion`：同版本另一实例 → 正常常驻不提示。
  - 渲染进程经 `system:get-backend-conflicts` 取报告在设置页与启动
    toast 展示（v0.11.33 起 toast 改为带遮罩弹窗）。
- e2e 36：假后端（同版本/旧版本/无版本/无主）四态探测断言；unresponsive
  依赖不回复对端无法稳定伪造（超时路径本机人工验证）。

## v0.11.33 — 团体属性/终端 DnD 路径粘贴/右键菜单关闭修复

- **多选属性对话框**：标题与头部显示团体摘要（「N 个项目」+ 文件/文件夹/
  文件和文件夹构成）+ 位置 + 大小总和（仅含已完成 du 的目录）；关闭时经
  `cancelDirectorySize` 定向杀掉残留的目录大小计算，不再串到别的窗口。
- **内置终端拖放粘贴**：把文件拖进终端在光标处粘贴**完整路径**（含空格/
  引号路径自动单引号转义）；`nativeDragTracker` 识别终端为落点目标
  （不再误判为文件区拖拽）。
- **右键菜单关闭**：ContextMenu 的外部关闭监听改捕获阶段——终端
  `stopPropagation` 不再阻止关闭旧的右键菜单。

## v0.11.31 — 缩略图生成队列化 + 顺序与提速

- **现象**：大图片文件夹**无缓存首次打开**时卡顿很久甚至崩溃（OOM），
  第二次打开正常；且缩略图**从底部开始加载**，顶部十几秒空白。
- **根因**：
  - 每个可见图片条目经 `media://` 协议逐个请求缩略图，缓存未命中即
    spawn 一个 ImageMagick `convert`（完整解码、峰值内存数百 MB），
    **无并发限制、无 in-flight 去重**——冷缓存首开时可见区同时发起
    几十上百个请求，瞬间 fork 风暴导致系统卡顿/OOM；
  - 首版队列用 LIFO（「最新优先」）——首开爆发按 DOM 顺序（上→下）
    到达，LIFO 把顺序反转，底部先生成、顶部最后（视觉上最差）；
  - 每张耗时大头是**全尺寸解码**（4000×3000 只为缩到 256px），
    其次是 PNG 编码与 spawn 开销。
- **修复**（`electron/fsUtils.ts` `getThumbnail`）：
  - 未命中缓存的生成走**全局队列**：并发上限 3（`HOSHINEKO_THUMB_CONCURRENCY`
    可覆盖）；in-flight 去重；**世代优先 + 世代内 FIFO**——渲染侧在排序/
    目录变化时给 URL 加 `?v=<世代>`（FileList `thumbEpoch`），新世代整体
    压过旧视口的陈旧排队任务（排序切换后从视觉第一个缩略图重新开始加载），
    同世代内按到达序 = DOM 序 = 上→下；去重命中的重叠文件随更高世代提升
    优先级；队列上限 256，超出淘汰最陈旧（回退原文件服务）。缓存 key 不含
    世代，命中缓存/缓存目录直通的请求不进队列。
  - **提速（关键修复：`-define jpeg:size` 参数位置）**：该提示必须放在
    **输入文件之前**才生效——此前放在输入之后，IM7 完全忽略，24MP 照片
    每张完整解码（实测 160ms/297MB）；移到输入前实测 **40ms/20MB**
    （4 倍速度、15 倍内存）。内存骤降后并发上限由 3 提高到 **6**
    （解码并行度是几百张照片冷缓存的主要瓶颈）——端到端实测
    **101 张 24MP 照片 516ms（约 196 张/秒）**，几百张照片从几十秒
    降到约 1–3 秒。JPEG 输出 `-quality 80` .jpg；非 JPEG 源保持 PNG
    （透明无黑底）编码级别降 1；**生成尺寸随文件区图标大小动态调整**
    ——`media://<path>?v=<世代>&s=<尺寸>`，s = 图标大小 × 2（HiDPI
    预留）分桶钳制 [64, 96, 128, 192, 256]（默认 64px 图标 → 128px，
    替代原先固定 256px；桶化避免滑条每动一格重生成整目录），各尺寸
    独立缓存（旧尺寸残留经设置「清除缩略图缓存」清理）。
  - 预期：首屏顶部缩略图 1 秒内逐行出现，几百张照片的整目录冷缓存
    数秒内完成。
  - **崩溃防护（宁慢不崩）**：`-limit memory/map 128MiB` 硬内存护栏
    （超限巨图改走 ImageMagick 磁盘缓存，防 OOM）；GIF 只解码第一帧
    （动画帧全量解码内存是单帧数十倍）；convert 30 秒超时（防挂死占
    队列槽）；nativeImage 兜底限 25MB（主进程同步全尺寸解码，巨图
    直接退回原文件服务）。实测 ~/下载（156 张魔数识别图片 + 4.5GB
    ISO 等混杂内容）冷缓存全量生成无崩溃、主进程内存约 74MB。
- e2e 34：沙箱 HOME + 并发 1 + `HOSHINEKO_THUMB_STALL_MS` 人工减速——
  30 张图片冷缓存全量同时请求：FIFO 顺序断言（最先落盘的前 10 个缓存应
  来自前 20 个文件）、**世代优先断言**（旧世代 ?v=1 请求压入后新世代
  ?v=2 整体优先）、队列全量排空、二次同批请求走缓存快路径；两类断言均
  已实测在对应回归下失败。

## v0.11.31 — 缩略图巨图卡顿修复（磁盘像素缓存 + 主进程护栏）

- **现象**：含**巨图**（450MP 级 PNG，28179×15996）的目录里滚到中部
  时程序整体卡住数秒、鼠标指针停在手形（渲染进程帧停摆）、缩略图
  很久才加载完；不动鼠标时正常。
- **根因**（日志实测）：
  - `-limit memory/map 128MiB` 强制巨图（像素缓存 1–2GB/张）写
    **磁盘像素缓存**，而目标 /tmp 是 tmpfs——6 并发时配额耗尽，
    convert 报「超出磁盘配额」失败（日志 14 次 convert-FAILED）；
  - 失败回退 `nativeImage.createFromPath` 是**主进程同步全尺寸解码**，
    每张 450MP 卡主进程事件循环 1.8–7 秒（`EVENT-LOOP-LAG` 实测
    957–2547ms）——所有 IPC/协议响应停摆，渲染进程 `frame-gap`
    达 2800ms（rAF 停摆 = UI 冻结），队列积压 27+ 可见行被巨图
    排队任务拖住。
- **修复**（`electron/fsUtils.ts`）：
  - **像素缓存改写真实磁盘**：convert 子进程注入 `TMPDIR`/`MAGICK_TMPDIR`
    指向 `~/.cache/hoshineko-fm/im-tmp`（懒创建；清缓存一并清理）——
    不再占 tmpfs 配额，巨图 convert 正常生成（实测 450MP 图 10.5s，
    异步子进程不阻塞 UI）；convert 超时 30s→90s（磁盘缓存更慢）。
  - **nativeImage 回退加像素数护栏**：从文件头（不解码）解析像素
    尺寸（PNG/JPEG/GIF/WebP/BMP），>36MP 直接返回占位图哨兵——
    **文件字节数不可信**（450MP PNG 压缩后仅 6MB，25MB 大小护栏
    拦不住），只有像素数能挡住主进程同步解码巨图；尺寸未知的罕见
    格式保持旧行为。
- e2e 35：滚动风暴防护——400 张图片冷缓存突发请求队列淘汰回退占位图
  （width 1，绝不回退原图）+ abort 撤出排队项不生成 + 300 张目录真实
  窗口滚动扫掠风暴（滚动期间零请求、窗口存活、停下后可见行正常生成）。

## v0.11.31 — 选择器/保存器视图模式跟随主窗口（注入 + 实时继承）

- **现象**：服务模式（`--portal`/`--filemanager1` 常驻进程）弹出的选择器/
  保存器永远显示网格视图，主窗口切到列表也不跟随；且只在创建时读一次
  快照，窗口打开后 GUI 改动不再生效。
- **根因**：常驻进程的 userData 与 GUI 隔离，选择器读不到 GUI 的
  localStorage，视图模式停留在默认值 `grid`（与固定项同源的隔离问题）；
  两个进程之间没有通信信道。
- **修复**（`electron/main.ts`、`src/App.tsx`、`src/components/FilePicker.tsx`）：
  - **创建时注入**：GUI 渲染进程经 `app:set-picker-view-prefs` 上报只读
    显示偏好（视图模式/图标大小/隐藏文件/实心图标/跑马灯），主进程原子
    落盘快照 `picker-prefs.json`（与 `sidebar-pinned.json` 同一机制）；
    服务模式创建选择器/保存器窗口时注入 `viewPrefs`，前端优先取注入值、
    GUI 模式回落共享 session 的 localStorage。排序/分组不在快照内——
    选择器内可调并自行持久。调用方传入的 `viewPrefs` 被白名单忽略。
  - **实时继承**：常驻进程 `fs.watch` 监听 GUI userData 目录（目录级——
    tmp+rename 原子写会让文件级 watch 失联；300ms 防抖 + 内容对比过滤
    LevelDB 噪声），快照变化即广播 `picker:view-prefs-changed` /
    `picker:pinned-dirs-changed` 到所有打开中的选择器/保存器窗口——
    打开中即可实时切换视图模式、固定目录即时增删，无需重开窗口。
    独立生命周期（服务模式窗口全关后进程常驻、监听存活），退出时清理。
- e2e 33：选择器（picker:open）与保存器（portal SaveFile）两条链路
  注入断言 + 列表/网格 DOM 渲染断言 + **打开中实时切换断言**（切网格、
  新增固定目录，不重开窗口即生效）；e2e 26 设置段同步改为经
  `setPickerViewPrefs` 上报列表模式（GUI 等价行为）。

## v0.11.31 — 主题「跟随系统」明暗检测与选择器/保存器固定目录

- **主题「跟随系统」修复**：跟随系统此前把 `nativeTheme.themeSource`
  设为 `'system'` 交给 Chromium 判定——它在 Linux 上不读 XDG appearance
  portal 的 `color-scheme`（DMS 只写 gsettings，Chromium 看不见），
  DMS 暗色环境下应用被判成亮色，与主题对话框预览（走后端检测链）不一致。
  修复（`electron/handlers/theme.ts`、`src/App.tsx`）：跟随系统统一走
  后端检测链（DMS→gsettings→KDE→fallback 暗色）并把结果显式落
  `dark`/`light`；主进程新增系统明暗监听（`gsettings monitor
  color-scheme` 即时 + 30s 定时兜底重检），变化时广播
  `theme:system-scheme-changed`，跟随系统模式下所有窗口实时同步
- **选择器/保存器侧边栏固定目录**：GUI 渲染进程经 `app:set-pinned-dirs`
  上报固定项，主进程原子落盘快照到 GUI userData 的 `sidebar-pinned.json`
  （服务模式 userData 隔离读不到 GUI localStorage），服务模式
  （`--portal`/`--filemanager1`）常驻进程创建选择器/保存器窗口时从快照
  注入 `pinnedDirs`；`picker:open` 调用方传入该字段被白名单忽略（不可
  伪造固定项）。e2e 32 覆盖选择器与 portal SaveFile 两条链路

## v0.11.30 — 无后缀可执行文件的打开修复

- **现象**：双击/右键打开无后缀的可执行文件（ELF/脚本）不执行，而是
  xdg-open 按 octet-stream 交给浏览器弹出「是否保存此文件」
- **修复**（`electron/handlers/fs.ts` `fs:open`）：stat 判定「普通文件 +
  无扩展名 + X_OK 位」→ 直接 spawn 执行（detached + unref，cwd = 文件
  所在目录）；内核拒绝执行（ENOEXEC，无 shebang 的文本等）回退
  xdg-open；其余文件（含带后缀可执行文件）保持原默认打开语义
- e2e 03c：无后缀 +x 脚本双击与右键「打开」均直接执行（落地标记
  文件验证）；已验证去掉执行分支时测试失败

## v0.11.30 — ESC 层级关闭与键盘 Enter 进入语义

- **ESC 关闭右键菜单**：ContextMenu 注册 keydown 监听（立即注册——
  ESC 是键盘事件，无打开手势冒泡误关的竞态，mousedown/contextmenu
  仍延迟注册），所有右键菜单（文件/背景/仪表盘/面包屑等）ESC 即关
- **ESC 取消文件选择**：菜单/对话框打开时 ExplorerTab 全局快捷键早退
  （上层组件先消费），关闭后再按 ESC 清空选中集与锚点/游标——
  「先关上层组件，再取消选择」的层级语义
- **键盘 Enter 进入目录后自动选中首个条目**：Enter 进入时记录目标
  目录，加载完成后选中排序后的首项（空目录无可选直接消费标记）——
  连续 Enter 逐层进入；修复前第二次 Enter 空选择走 handleUp 跳回
  上级/家目录
- e2e 31：ESC 关菜单 + 清多选、Enter 逐层进入（已验证禁用首项选中
  时测试失败）

## v0.11.30 — 搜索分类（按目录分组）

- **新设置「搜索分类」**（设置 → 行为，默认开启，描述「将同目录的项目
  分为一类」）：搜索结果按所在目录分组，组头 = 完整父目录路径——
  路径过长截断加省略号，开启滚动文本时跑马灯滚动（组头复用
  MarqueeText，悬停 title 显示完整路径）；组内文件与目录混合、
  目录优先，按配置的排序字段/方向排序；组间按目录路径自然序
- 实现：
  - `fileSort.sortFilesByDir`：按父目录聚簇排序（隐藏文件过滤与
    sortFiles 一致）
  - `FileList` 新增 `groupByDir` prop：flattenItems 支持自定义分组
    函数（header 带 marquee 标记），渲染/滚动定位/布局快照三处同源
  - `ExplorerTab`：搜索态 + 设置开启时走聚簇排序并传 groupByDir；
    设置键 `settings.searchGroupByDir` 持久化跨窗口同步
- i18n 2 键 × 13 语言；e2e 20 增补：组头完整目录路径 + title、
  组内按名称排序、关闭设置后回语义分组（已验证禁用分组时测试失败）

## v0.11.30 — 搜索结果的路径可见性、定位与图标修复

- **悬停标题 = 完整路径**：搜索结果跨目录展示，仅文件名无法定位来源——
  FileList 新增 `showPathTitle`（搜索模式开启），行标题由文件名改为
  文件完整路径（普通浏览保持既有标题语义：符号链接/挂载点信息等）
- **「定位到所在文件夹」在目标位于被搜索目录内时失效**：父目录 =
  currentPath 时不触发目录重载，搜索不退出、看似无反应——修复为先
  `loadPath(父目录)` 退出搜索并加载目录，再走定位提示选中目标
- **搜索结果图标错误**：`system:search` 结果不含 mime，前端按 mime 判定
  图标/缩略图——所有结果显示为通用文件图标。修复：结果附 mime
  （目录 inode/directory，文件 detectMime），图片结果恢复缩略图
- e2e 20 增补：标题完整路径、图片结果 mime + 缩略图、被搜索目录内
  目标的定位（搜索退出 + 选中）；已验证分别回退三项修复时测试失败

## v0.11.30 — 缩略图缓存递归雪球修复与缓存清理入口

- **递归雪球**：浏览 `~/.cache/hoshineko-fm/thumbnails` 时，文件列表会为
  每个缩略图再生成一份缩略图——文件数从个位数滚雪球到数千并卡顿
- **修复**（`electron/fsUtils.ts`）：`getThumbnail` 对位于应用缓存目录
  （`~/.cache/hoshineko-fm`，含 thumbnails/drag-icons）内的源文件**直接
  返回原文件路径服务，不生成新缓存**——递归操作终止
- **设置 → 行为新增「缩略图缓存」行**：副标题显示占用（N 个文件 · 大小，
  打开设置时异步刷新），「清除缓存」按钮一键清空（toast 报告释放空间）；
  IPC：`system:get-thumbnail-cache-info` / `system:clear-thumbnail-cache`
  （清空 = 整目录删除后重建空目录，后续写入不受影响）
- i18n 6 键 × 13 语言；e2e 30（沙箱 HOME：正常生成、缓存目录内不再生成、
  统计/清除/重建可用；已验证移除防护时测试失败）

## v0.11.30 — 「在默认终端中运行」功能移除

- **背景**：默认终端生态参数规格五花八门（`-e` 语义在各终端间不一致、
  client-server 架构丢弃参数等），逐终端适配不可持续——按二选一方案
  的另一项执行：**移除该功能**（可执行文件右键的「在默认终端中运行」）
- **移除范围**：
  - `src/App.tsx`：可执行文件右键菜单「在默认终端中运行」入口
    （`context_menu.run_in_terminal`，含 `(mode & 0o111)` 判定）
  - `src/utils/fileOperations.ts`：`runInDefaultTerminal` 封装
  - `electron/handlers/system.ts`：`system:run-in-terminal` IPC handler
  - `electron/preload.ts` / `src/types/electron.d.ts`：`runInTerminal` 桥
  - i18n 13 种语言：`context_menu.run_in_terminal` 键
- 保留：「在默认终端中打开」目录项（`system:open-terminal` 经
  `sh -c 'cd "$1" && exec "$SHELL"'` 包装，参数以 argv 传递，
  ghostty 等单实例终端可靠生效）不受影响

## v0.11.30 — portal 后端冲突可观测性、升级接管与 e2e 盲区修复

### 背景（9 月 2 日实录：e2e 全绿但功能完全无效）

- 运行中的打包版 portal 常驻服务持单实例锁 + 总线名——升级后新版本进程
  要么被 D-Bus 拒于门外（名字被占，永不激活）、要么被 second-instance
  转发给旧进程（GUI 启动跑旧代码）；注册失败还完全静默（无日志、无
  退出码、无 UI 状态），只能 `busctl --user list` 手动排查
- e2e 14 用 `GetNameOwner` 轮询判「就绪」——只证明名字有主、不证明主是
  本进程；harness 里后端接线是 main.ts 的手工副本，改坏 main.ts 的
  注册逻辑 e2e 依然全绿（结构性盲区）

### 可观测性（冲突/失败 5 秒内定位）

- `setupPortalFileChooser` / `setupFileManager1` 失败路径全部输出
  `console.error`：区分「会话总线不可用」与「总线名被占用」（后者查询
  `GetNameOwner` 打印占名者唯一连接名 + 提示旧常驻可能持锁劫持）
- `main.ts` 不再吞返回值：后端注册经共享模块 `electron/backends.ts`
  上浮结果——**服务模式（--portal / --filemanager1）注册失败即
  `app.exit(1)`**（dbus-daemon 把激活失败报告给调用方），杜绝
  「无窗口、无服务、永不退出」的空转常驻

### 服务模式跳过单实例锁（根治劫持）

- `--portal` / `--filemanager1` 服务形态**不请求单实例锁**，只靠 D-Bus
  名字仲裁（DO_NOT_QUEUE，失败即非零退出）；GUI 模式保持单实例锁
  （多窗口共享后端语义不变）

### 安装/卸载清理旧常驻（升级后新版能接管）

- `install.sh` / `uninstall.sh` 用户级流程新增旧常驻清理：精确匹配
  `--portal` / `--filemanager1` 服务形态（`pkill -f 'HoshinekoFM.*--portal'`
  等，不杀 GUI 窗口）；固定路径 Exec 已更新 → 杀掉后下次 D-Bus 激活
  即 spawn 新版；卸载后常驻不再持名应答
- e2e/沙箱环境经 `HOSHINEKO_SKIP_SERVICE_KILL=1` 跳过真实 kill
  （输出保留清理标记行可断言代码路径）
- UI 层安装成功后追加提示 toast：「旧的 portal/FileManager1 常驻进程
  已清理；本窗口的后端在应用重启后更新」（GUI 自身也占名）

### e2e 盲区修复

- **后端接线抽成共享模块** `electron/backends.ts`（`registerServiceBackends`）：
  main.ts 与 harness 同一条代码路径，改坏注册接线 e2e 直接失败
- **总线名进程级随机隔离**：`…hoshineko.e2e.p<pid>.r<随机>`——残留
  e2e 进程（watchdog kill / Ctrl-C 遗留）持旧名不串扰、不误判
- **e2e 14/17 只断言本进程注册状态**：await `registerServiceBackends`
  返回值（portal/fileManager1 布尔），不再 GetNameOwner 轮询；
  e2e 17 不再因真实应用占标准 FileManager1 名而跳过
- e2e 18 增补：安装/卸载输出含常驻清理标记且沙箱跳过真实 kill

## v0.11.27 — 方向键选择导航、目录大小计算并发控制与文件预览修复

### 方向键选择导航（文件浏览区上下左右 = 选择而非滚动）

- **需求**：文件浏览页方向键改为移动选择——列表视图沿显示序（Up/Left 上一个、Down/Right 下一个，跳过分组头）；网格视图二维移动（左右同行、上下跨行且列位钳制到目标行长度，行首行尾不环绕）；目标超出视野时列表自动滚动过去
- **实现**：布局计算与渲染完全同源——FileList 渲染期把 `columns/items`（`flattenItems` 产物，含分组头与网格行分组）写回 `layoutRef` 供 ExplorerTab 全局快捷键 handler 计算目标（`computeArrowTarget`，`FileList/utils.ts`）；选择经既有 `handleSelect`（Shift+方向键 = 范围选择）；滚动经新增 `scrollToPath` prop——FileList 用渲染期布局快照 `scrollToRow(align smart)`，不在视野内才滚
- **关键坑**（e2e 排查实录）：`sendInputEvent` 的 keyCode 用 `'ArrowDown'` 会得到空 `e.key`（keyCode=0）——必须用 Electron 加速键风格 `'Down'/'Up'/'Left'/'Right'`；因此 e2e 统一用短形式发送
- e2e 21：网格二维移动（跨分组头、同列换行、行首行尾不环绕）+ 200 条目一路 Down/Right 到底并断言滚动到位（react-window 只渲染可见行，选中元素存在即证明已滚入视野）；e2e 21b：列表视图显示序移动

### 迭代修复（框选/取消选中后方向键锚点丢失）

- **根因**：橡皮筋框选经 `onSetSelected` 直写 `setSelectedFiles`，点击空白取消选中（`handleDeselectAll`）也只清选中——两条路径都不更新 `lastSelectedPath`（方向键导航与 Shift 范围选择的锚点），框选后按方向键会以旧锚点/首项为基准折叠多选，行为与预期不符
- **修复**：`useRubberBandSelection` 的 `onSetSelected` 回调增传组合模式（replace/union/intersection/difference）；ExplorerTab 新增 `handleBoxSelect`——replace（覆盖框选）把锚点设为框选集在显示序中的首个文件（与单击选中语义一致），union/intersection/difference 保留原锚点；`handleDeselectAll` 清空锚点
- e2e 21c：框选 30 条 → Down 以首项为锚点折叠为单选并移到下一行同列（期望值取 DOM 与渲染同源）；空白点击取消选中 → Down 回到首项

### 迭代修复（目录大小计算 du 进程堆积）

- **根因**：`system:get-directory-size` 用 `execAsync('du -sb …')` 无超时无取消——打开预览/属性时对大目录（家目录/根目录）发起 du，切换目录后旧 du 不被杀，反复进出会堆积多个 du 长时间占用 CPU 与磁盘 IO
- **修复**（electron/handlers/fs.ts）：
  - 全局同一时刻只允许一个 du——新请求到达（目录已切换）杀掉旧 du，旧请求以 `{success:false, code:'KILLED'}` 返回
  - 单次超过 10s 杀掉并以 `TIMEOUT` 返回；IPC 返回结构由裸数字改为 `{success, size|code}`（前端两处调用方同步更新）
  - 测试缝隙（环境变量，缺省无影响）：`HOSHINEKO_DU_TIMEOUT_MS` 覆盖超时阈值、`HOSHINEKO_DU_STALL_MS` 在 du 前 sleep（快速磁盘无法确定性制造「仍在运行」状态，e2e 22 用）
- **前端**：PropertiesGrid 大小行新增「无法获取」（被杀/超时/失败）与「已禁用」两个状态；`computeDeleteTotalSize`（删除确认总大小）失败时返回 null 不阻塞删除
- **设置开关**：新增「计算目录大小」（`settings.calculateDirSize`，默认开，设置 → 行为，说明小字换行完整显示）——关闭后属性网格与删除确认都不再发起 du 遍历（频繁遍历大目录对磁盘不好）
- e2e 22：成功/切换杀死/超时/失败四条 IPC 路径 + 设置关闭（不发起 du）+ 超时后「无法获取」展示；e2e 16/16b 定位设置行改为按文案匹配（新增开关会改变行下标）

### 迭代修复（Markdown 预览本地相对图片不显示）

- **根因**：Markdown 渲染后相对图片路径（`img/pic.png`）直接作为 img src 使用，浏览器按页面 origin 解析必然 404——外链（https://）不受影响，本地图全灭
- **修复**（FilePreviewPanel）：DOMPurify 消毒后把 `img[src]` 中的本地路径按 Markdown 文件所在目录解析（`normalizePosixPath` 折叠 `./`/`../`，`/` 开头按文件系统根解析），改写为 `preview://localhost<绝对路径>`（原图协议）；外链/显式协议（http/https/data 等）与锚点不动；路径经 DOM API 写回无注入风险、`#`/`?` 编码防截断
- e2e 23：相对图改写加载成功（naturalWidth > 0）、外链与 data: 协议 src 保持原样

### 迭代修复（PDF 预览第一页黑屏/上下翻转）

- **根因**：面板宽度经 ResizeObserver 连续变化（初次测量/窗口缩放/分隔条拖动）触发 PdfPage 多次重渲染，而上一轮仍在进行的 pdf.js render 任务未被取消——旧任务在 canvas 位图被重置（`canvas.width` 赋值清空并复位 context 变换）后继续绘制，产生黑底/上下翻转的坏页；第一页最先开始渲染，命中宽度收敛窗口的概率最高
- **修复**（FilePreviewPanel `PdfPage`）：render 任务存入 ref——重渲染前与卸载清理时 `cancel()` 进行中的任务（pdf.js 同一 canvas 并发 render 不安全），新任务重新设置画布尺寸后完整重绘
- 验证：真实应用 CDP 驱动打开 5 页 PDF → 6 次窗口缩放 + 重开预览 + 20 次快速随机缩放（150ms 间隔）压力测试，逐页采样像素无非黑帧

### 迭代修复（文件预览内容变化不刷新）

- **根因**：各预览加载 effect 只依赖 `file.path`——外部编辑保存后父级重列目录产生新 IFile（路径不变，只有 size/mtime 变），内容加载不会重跑；图片/视频/PDF 的 `preview://` URL 也不带缓存戳，浏览器直接命中缓存
- **修复**（FilePreviewPanel）：
  - 新增 `mtimeMs`（file.mtime 毫秒值）作为内容变更信号——文本/Markdown/PDF/归档加载 effect 的依赖，渲染期重置 key 也并入 mtime（状态复位 + mediaError 清除）
  - 媒体（img/video/audio）与 PDF 的 URL 追加 `?v=${mtimeMs}` 缓存戳，媒体元素 key 并入 mtime 强制重建
- e2e 24：外部改写 Markdown → 预览自动刷新（rev1→rev2→rev3 免重新选择）；外部替换图片 → src 缓存戳变化并重新加载

- 版本号升至 `0.11.27`

## v0.11.28 — 全键盘导航框架与文件区交互修复（分区 Tab 循环、Shift 范围基准行、对话框键盘语义）

### 迭代修复（文件预览面板底部陷入状态栏）

- **根因**：`.file-preview-panel` 的 `height: 100%` 在 content-box 下与上下 `padding: 12px` 叠加——面板实际高度 = 行高 + 24px，底部越过 `.file-preview-row` 溢出到状态栏区域（面板底与窗口底重合）
- **修复**（FilePreviewPanel.css）：面板补 `box-sizing: border-box`（高度含 padding，与行高严格一致）；CDP 实测面板 bottom 与状态栏顶部对齐

### 预览区与内置终端的联动（终端打开时预览底贴紧终端标题栏）

- **需求**：内置终端打开时，预览区底部贴紧终端标题栏；「N 个项目」状态栏不消失，而是叠在预览底部边缘之上、**实时贴紧终端标题栏**（终端标题正上方）；终端关闭时保持原布局（预览底 = 状态栏顶部、状态栏原位）
- **实现**：App 把 `terminalOpen` 传入 ExplorerTab——终端打开且预览面板可见时，内容行负下外边距 24px（状态栏高度）向下延伸，状态栏仍在根布局原位（DOM 后序自然覆盖预览底边）；终端高度拖动时状态栏随根布局实时跟随
- 验证：CDP 实测终端关闭 panel.bottom=995=状态栏顶；终端打开 panel.bottom=598=终端标题栏顶、状态栏 574–598 贴于标题栏正上方

### Shift+方向键范围选择（一期：锚点/游标分离 + 网格矩形）

- **需求**：Shift+方向键多选——列表沿显示序连续区间；网格以开始项与游标为对角线选矩形；UI 键盘导航另行评估（docs/可行性报告.md 第十八节，二期）
- **修复核心缺陷（锚点/游标合一）**：`lastSelectedPath` 同时当锚点与游标导致按住 Shift 连按方向键范围不扩展——新增 `cursorPath` 状态分离游标：Shift+方向键游标前进、锚点固定，范围随之扩展/收缩；普通方向键单选并同步两者
- **网格矩形**：`FileList/utils.ts` 新增 `computeShiftRange`——列表 = 扁平序 anchor↔cursor 连续区间；网格 = (row, col) 对角线的矩形（每行取列区间、按行长度钳制），分组头跳过（矩形**跨分类连续**，后续迭代修订）；鼠标 Shift+点击共用同一函数（顺带修复网格 Shift 点击的扁平锯齿语义）
- **同步面**：点击/Ctrl 点击/框选（replace）/取消选中/换目录全部同步锚点与游标；无锚点时 Shift 退化单选
- e2e 21d（网格矩形扩展两次/加列/收缩/组内截断/鼠标 Shift 点击矩形）+ 21e（列表 Shift 连续扩展/收缩）

### 键盘分区与 Tab 循环（二期：UI 键盘导航框架）

- **需求**：Tab 不应用于选择文件（修复 Tab 聚焦条目 + Shift 方向键的崩溃场景）；Tab 在「导航栏 → 侧边栏 → 文件区」分区间循环切换焦点（Shift+Tab 反向），分区内方向键移动、Enter 激活
- **崩溃根因实录**：Enter 激活导航栏活动项时，活动态切换把 `md-icon-button` 换成 `md-filled-icon-button`（元素被替换、焦点丢失）——同一 keydown 继续冒泡到文件区全局 handler，分区守卫读到脱离 DOM 的事件目标失效；Enter 分支走 `handleUp` → `getParentPath('trash://')` = `dirname('trash://')` = **'.'** → 加载 '.'（应用 cwd）——表现即 Tab+方向键/Enter 组合后视图乱跳（用户报「崩溃」）
- **修复**：
  - NavigationRail 活动项**统一用同一 `md-icon-button` 标签**（`selected` 切换 filled 视觉）——活动态切换不再替换元素、焦点保持
  - ExplorerTab `handleUp`/Enter 分支对虚拟目录（仪表盘/回收站）早退（虚拟目录无上级）
  - 文件条目 `tabIndex=-1` 移出 Tab 序（Tab 不再选择文件）
- **键盘分区框架**（`src/utils/focusZones.ts`）：分区注册/注销 + focusin 跟踪当前分区 + Tab 循环（焦点不在当前分区时先落入当前分区）；App 全局拦截 Tab（输入框/终端/对话框不拦）——拦截链：对话框 guard → INPUT/TEXTAREA guard → 分区循环
- **分区内导航**：导航栏 ↑/↓ roving tabindex + Enter/Space 显式 click（**注入键盘事件的 Enter 不合成原生按钮点击**——实测 Space keyup 可以、Enter keydown 不行）；侧边栏 ↑/↓ 按可视顺序循环 + Enter 显式点击原生按钮（div 条目自带 onKeyDown 不双重激活）；文件区 Enter 打开游标/单选条目、空选择回上级（虚拟目录除外）、Space 切换选中、Home/End 首末项、PageUp/PageDown 翻页估算、Ctrl+方向键网格跳行首行尾/首末行
- **标签页快捷键**（App 级）：Ctrl+Tab/Ctrl+Shift+Tab 切换、Ctrl+W 关闭、Ctrl+T 新建
- **IconButton**：补 `ariaLabel` 转发（此前导航栏 aria-label 从未渲染——顺手修复）
- e2e 25（分区循环/焦点不落条目/导航栏 Enter 激活/侧边栏方向键+Enter/文件区 Enter+Space/崩溃场景压测）；e2e 15 导航栏下标随统一标签修正

### 键盘分区扩充（标签栏/顶栏）+ 三期（type-ahead 与选择器统一）

- **需求**：标签页（TabBar）、Omnibar 与分类开关/排序方式也应能 Tab 轮流选中；执行三期（type-ahead 键入定位 + 选择器窗口键盘语义统一）
- **分区扩充**：新增 `tabbar`（标签条目 + 新标签按钮，←/→ + Enter 激活，roving tabindex）与 `topbar`（向上/Omnibar/排序分组控件组，←/→ + Enter/Space 显式点击）；Tab 循环顺序固定为 **tabbar → topbar → nav → sidebar → files**（`ZONE_ORDER`，未注册分区自动跳过）；SortControls 活动态改单标签 `selected`（variant 切换替换元素会丢焦点）
- **type-ahead 键入定位**（主窗口 + 选择器）：文件区/空白焦点下键入字符累积前缀（1.5s 空闲重置），跳转到名称匹配的首个条目并选中滚动；无匹配回退仅本次按键
- **选择器窗口键盘语义统一**（三期）：FilePicker 引入同一套分区框架（Tab 拦截 + focusin 跟踪 + files/topbar 分区注册，Sidebar 分区不再区分窗口）；方向键选择（**跳过不可选条目**——folder 模式的普通文件沿同方向继续走）、Shift 范围（网格矩形，锚点游标分离）、Home/End、Space 切换、type-ahead；Enter 确认/Esc 取消沿用既有语义；FileList 接入 layoutRef/scrollToPath（与主窗口同源布局）
- e2e 25 重写（新分区循环全链路 + type-ahead + 顶栏 Enter 进入 Omnibar 编辑态）；e2e 26（选择器 Tab 循环/方向键/Shift 扩展/Space/type-ahead/Enter 确认回传）

### 迭代修复（功能栏高亮失效 + 仪表盘 Tab 失效 + 分区顺序调整）

- **功能栏高亮失效根因**：为修焦点丢失曾把活动项统一为 `md-icon-button` + `selected`——MD web 的 `selected` 视觉要求 `toggle` 属性（内部 `.selected` 类仅在 `this.toggle && this.selected` 时挂载），标准变体下高亮完全不显示。**修复**：恢复 `filled` 变体切换（原高亮视觉）；键盘激活后变体替换元素丢焦点的问题改为 **rAF 后按同下标恢复焦点**（仅当焦点回落到 body 时——Omnibar 编辑输入框等焦点仍在容器内的场景不抢焦点）。SortControls 同步恢复
- **仪表盘 Tab 失效根因**：仪表盘视图下 `files` 分区仍注册（聚焦落点容器不存在 → Tab 落到空处）、顶栏分区也未按视图跳过——分区循环在仪表盘几乎不可用
- **分区顺序调整**（用户约定）：`ZONE_ORDER` = nav（功能栏）→ sidebar（places）→ tabbar（标签页）→ topbar-up（返回上级键，回收站无此键自动跳过）→ topbar-omnibar（地址栏内）→ topbar-sort（分类开关和排序方式）→ **dashboard-storage → dashboard-pinned → dashboard-recent**（仪表盘三子区）→ files；未注册分区自动跳过——文件页顺序即 功能栏-places-标签页-返回上级键-地址栏内-分类排序-文件区，仪表盘顺序即 功能栏-places-标签页-存储-固定项-最近访问
- **顶栏拆分**：原单一 topbar 分区拆为三站（各自独立 Tab 停靠 + 区内 ←/→ + Enter/Space 激活）；仪表盘新增三子区（Dashboard 组件注册，存储卡自带 Enter/Space、固定项/最近访问容器级 Enter 点击，↑/↓ 条目间移动，条目 tabIndex=-1）
- e2e 25 按新顺序重写（含仪表盘三子区循环与激活、顶栏三站循环）；e2e 26 选择器循环改为 sidebar → topbar-omnibar → topbar-sort → files

### 迭代修复（分类开关激活后 Tab 失效）

- **根因**：顶栏分区内 Enter 激活「分类开关/排序按钮」时变体切换（standard↔filled）替换元素、事件目标脱离 DOM——文件区全局 handler 的分区守卫失效，Enter 分支误触发 `handleUp`（跳到上级目录）；焦点也被带回 files 分区，Tab 循环看似中断（后续 Tab 从 files 继续而非排序分区）
- **修复**：
  - 所有分区级键盘处理（导航栏/顶栏/侧边栏/标签栏/仪表盘子区）在消费方向键与 Enter/Space 时补 `e.stopPropagation()`——事件不再冒泡到文件区全局 handler
  - 文件区全局 handler 的分区守卫改**双重判定**：e.target 之外再以 `document.activeElement` 兜底（目标脱离 DOM 时仍能识别分区）
- 验证：CDP 实测 分类开关 Enter 后焦点保持 topbar-sort（新按钮）、Tab 正常前进 files 再循环回 nav，标题不再误跳上级目录；全套 36 项 e2e 全绿

### 迭代修复（Shift 范围选择 + 键盘选择滚动量）

- **修饰键点击污染双击检测**（FileList handleItemClick）：Shift/Ctrl 点击把 lastClickRef 记为目标项，「Shift+点击后快速再点同项」被误判为双击（触发打开/导航而非单选）——修饰键点击改为清空 lastClickRef，双击/慢双击（重命名）配对仅由普通点击建立
- **键盘选择滚动量**（FileList scrollToPath）：react-window v2 的 `scrollToRow align "smart"` 在目标行不可见时退化为**居中**（实测选中视口最后一项按 Down 滚动 475px ≈ 5 行，视觉误导）——改为 `align "auto"`：目标行完整可见不滚，否则只滚动到恰好完整显示（同场景实测 85px ≈ 1 行）
- e2e 21d 鼠标 Shift+点击补 shift 预置 mouseMove（注入事件修饰键以最新输入为准，避免偶发丢 shift）+ 失败信息带实际值；新增 e2e 21f：列表/网格 Down 越出视口滚动量 ≤ 一行高度

### 迭代修复（对话框键盘导航：打开方式弹窗 Tab 顺序 + 设置主题入口）

- **打开方式弹窗**（OpenWithDialog）：程序列表改为 `role="listbox"` 的 roving tabindex 条目——Tab 顺序 = 搜索框 → 程序列表第一项 → 取消 → 打开（可用时）→ 循环；停靠/方向键移动即选中（「打开」同步启用），↑/↓ 循环细选、Home/End 跳首尾、Enter 打开；搜索变化/重开时焦点重置首项、选中项被过滤则清除；新增 OpenWithDialog.css 焦点环
- **设置弹窗**（SettingsDialog）：主题颜色入口行无原生控件（色点 span 不可聚焦），补 `role="button"` + `tabIndex=0` + Enter/Space 显式激活（注入键盘事件不合成原生点击），Tab 可停靠并打开二级主题颜色对话框；焦点环向外偏移 3px 不遮挡行内图标与文字
- e2e 27：27a 打开方式弹窗 Tab 全链路（首停靠/细选/取消/打开/循环回搜索框）；27b 设置 Tab 聚焦主题入口 + Enter 打开二级对话框

### 迭代修复（对话框焦点滚动校正 + 网格 Shift 跨分类 + files 分区 Tab 选择）

- **对话框焦点滚动校正**（Dialog）：Chromium 对移出视口的焦点目标默认**居中滚动**（Tab 与 `focus()` 均如此）——打开方式列表 ↓ 细选一次跳 ~242px、设置弹窗 Tab 遍历一次跳 ~250px，视觉误导。focusin 后延迟校正（焦点滚动的 scroll 事件比 focusin 晚约 2ms 派发）：把目标所在的滚动容器（对话框 shadow `.scroller` + 嵌套 light-DOM 滚动 div）逐一校正为最小滚动——目标在视口外只滚到恰好完整显示，已可见但本次聚焦刚引发滚动（居中跳屏）则按焦点移动方向贴底/贴顶回滚。实现要点：shadow scroller 的 scroll 事件不穿透 shadow 边界到 window 捕获（实测），且 Lit 首帧渲染异步——`.scroller` 需 rAF 重试后直接挂监听；slotted 内容对 `scroller.contains` 返回 false，须沿光 DOM 上溯 `assignedSlot` 判定归属
- **网格 Shift 跨分类**（FileList/utils `computeShiftRange`）：开启分类后网格矩形遇分组头由 `break` 改为跳过——Shift 范围选择（方向键/鼠标 Shift+点击）可跨分类连续（中间组行按列区间钳制纳入）
- **files 分区 Tab 选择首可见文件**（ExplorerTab）：Tab 循环落到文件区时，用文件区选择机制（`handleSelect`，锚点/游标同步）选中视口内第一个可见文件再聚焦分区容器——不直接聚焦条目元素（避免 Tab 聚焦条目引发的键盘崩溃场景）；下一 Tab 照旧循环回功能栏
- e2e 27c（对话框滚动量：打开方式 ↓ 增量 ≤ 条目高度、设置聚焦底部控件贴底最小滚动）；21d 组内截断改跨分类断言；25 补 files 分区选中首可见文件断言

### 迭代修复（网格 Shift 短行/跨分类：锚点行为基准）

- **场景**：第一行 5 个、第二行 3 个，先选中第一行全部再 Shift 选第二行——原实现以游标列为准收缩列区间，变成「每行 3 个」（锚点行丢掉后两列）；跨分类时同样复现（从短行继续 Shift+Down 到满行，游标行「够长」后游标重新控制区间，把已建立的 5 列缩回 3 列）
- **修复**（`FileList/utils.ts`）：新增 `computeAnchorRowSpan`——取锚点行当前选中的列区间（含锚点列）传入 `computeShiftRange`；列区间规则以**锚点行（基准行）**为准——游标在锚点行内时游标完全控制（行内收缩/扩展不变）；游标在其他行（含跨分类）时锚点行选区**不收缩**、游标只能在基准两侧扩展，短行按列区间钳制取全部（第一行 5 个、第二行 3 个时两行分别选 5/3；继续 Down 到满行也不缩回 3 个）
- **同步面**：主窗口 handleSelect 与选择器窗口（FilePicker）统一传入锚点行列区间（Shift 更新前的选中集计算）
- e2e 21g（动态构造「满列行 + 3 项短行」鼠标/键盘两条路径）；21h（跨分类三组 5/3/5：Folders 满行 → Media 短行 → Documents 满行，键盘 Shift+Down 与鼠标 Shift+点击均保持 5/3/5）；21d 收缩断言随基准语义更新（游标在其他行 Left 只左扩不收缩）；harness 新增 `shiftClickEl`（mouseMove 预置 shift 修饰防注入事件丢修饰键）

- 版本号升至 `0.11.28`

## v0.11.26 — 项目重命名彻底收尾（material-3 遗留清理）

- **npm 包名**：package.json `name` 由 `material-3-file-manager` 改为 **`hoshineko-fm`**（v0.11.20 仅 `app.setName` 修正运行时前缀，包名一直是旧名，DMS 前缀已不出现但包身份未改）；`appId` 由 `com.material3.filemanager` 改为 `com.hoshineko.fm`
- **PKGBUILD 删除**：旧上游（bhimio1/material-3-file-explorer）AUR 打包脚本，指向旧仓库与 Materials AppImage 名，已废弃
- **electron/main.ts**：setName 注释不再提旧包名——name 现为 hoshineko-fm，setName 目的改为「npm 包名 → 品牌名 HoshinekoFM」（userData 旧路径写回逻辑不变）
- **缓存/临时目录**：`~/.cache/material3/*` → `~/.cache/hoshineko-fm/*`（缩略图/拖拽图标，旧缓存废弃后自然重建）；tmp 下 generic/fallback 图标文件名同理
- **文档**：AGENTS.md 产品名说明、docs/可行性报告.md 第十四节（撤销「不修改 name」决策点，补彻底改名实施记录）同步更新
- package-lock.json 经 npm i 刷新同步 name/version

### 迭代修复（搜索：部分目录无访问权限导致零结果）
- **根因**：`system:search` 用 `execFileAsync('find', …)`——目录树中个别子目录无访问权限（如 /tmp 下 systemd 私有目录）时 find 仍输出可访问部分的匹配结果、但以退出码 1 结束，execFile 非零退出码整体抛错 → 已拿到的结果被丢弃返回空数组
- **修复**：改用 `spawn` 手动收集 stdout（stderr 权限提示静默忽略、退出码不判失败），可访问部分的结果正常返回；新增 e2e 20：含 000 权限子目录的目录树，UI 搜索与 IPC 均返回可访问匹配项、权限目录内条目不出现

### 迭代修复（已是默认且无恢复记录时「恢复」按钮消失）

- **根因**：系统集成安装脚本直接写 `xdg-mime default HoshinekoFM.desktop inode/directory`，不经过设置按钮 → `prevDefaultFileManager`（localStorage）无记录；设置行渲染 `isDefault && !canRestore` 时返回 null——按钮整体消失；卸载系统集成同样不动 xdg-mime 关联，用户无法取消
- **修复**：已是默认时「恢复为系统默认」按钮常驻——有记录还原原处理程序；无记录走新增 IPC `system:clear-dir-mime-handler`（用户级 mimeapps.list 两处（XDG 配置/本地数据）移除 [Default Applications] 的 HoshinekoFM.desktop 行与 [Added Associations] 对应项，回落系统级默认）；恢复后重新查询生效处理程序刷新状态（仍为本应用时保持已默认态并提示失败，避免误报成功）
- e2e 16 增补：无记录状态按钮可见性与文案、清除关联生效、mimeapps.list 关联行移除（结束时还原原文件，净效果为零）

- 版本号升至 `0.11.26`

## v0.11.25 — portal SaveFile 保存对话框与服务模式激活修复

### 保存对话框（portal SaveFile）

- **可行性分析**：docs/可行性报告.md 第十七节（复用 openPickerWindow/picker:resolve 管线、SaveFile 签名已预声明、决策点 A/B——不创建文件/不做覆盖确认，仅返回 URI）
- **后端**：`SaveFile` 实现——`current_name`→默认文件名、`current_file`（ay 字节数组，优先级更高）→编辑已有文件、`current_folder`（ay）→初始目录、`accept_label`→确定按钮文案；文件名清洗（basename + 剔控制字符 + 限长 255，防路径逃逸）；`SaveFiles` 保持 NotSupported
- **保存模式 UI**（FilePicker `mode: 'save'`）：显示全部文件与目录（不套过滤器）；底部「文件类型」下拉换成等宽的 `md-outlined-text-field` 文件名输入框（预填 current_name）；按钮「取消/确定」（accept_label 可覆盖，空名禁用）；点文件填名、双击文件填名并确定、目录双击进入、输入框回车确定；结果 = 当前目录 + 文件名（根目录不重复斜杠）
- **保存器细节**：侧边栏 Places 隐藏回收站（`Sidebar.hideTrash`，仅保存模式；选择模式保留——回收站不可作保存目标）
- i18n 新增 3 键 × 12（`picker.title_save`/`picker.file_name`/`picker.confirm`）；e2e 14 扩展 SaveFile 全链路（选项翻译、预填断言、改名确定返回 `file://<dir>/x.txt`、取消 [1,{}]、回收站可见性双向断言）；harness `setReactInput` 补 `composed: true`（md-* 内部 input 事件穿透 shadow root）；e2e 13 旧断言同步「过滤只显示匹配文件」现行语义
- docs/portal-filechooser.md：SaveFile 选项表、限制更新（不创建文件、无覆盖确认、忽略 filters、SaveFiles 不支持）

### 迭代修复（安装偶发误报失败）

- **根因**：`install.sh` 主入口的 EXIT trap `cleanup_stage() { [ -n "$stage" ] && rm -f "$stage"; }` 在 `set -e` 下，stage 为空时（开发模式 / 非 AppImage 运行）trap 以 1 结束——bash 的 EXIT trap 返回值成为脚本最终退出码 → **安装实际成功却被报「安装失败」**（root 级照常执行、用户级照常执行，仅退出码错了）
- 修复：trap 改用 `if` 形式保证空 stage 时返回 0；失败 toast 附带脚本错误细节（stderr/输出最后一行，截尾 160 字符，安装/卸载同改），便于定位偶发失败
- e2e 18 增补回归：完整模式 + 假 pkexec、无 APPIMAGE 时退出码必须为 0

### 迭代修复（应用从已删除副本运行时安装失败）

- **根因**（journal 抓 pkexec 命令行定位）：应用从固定副本（`/usr/local/bin/HoshinekoFM`）启动后若该副本被卸载删除，运行中实例的 `APPIMAGE` 指向已不存在的文件 → 安装脚本无暂存源，二进制从未恢复（「事实失败」），叠加上述 trap 退出码问题提示失败
- 修复：暂存源回退链 APPIMAGE → 用户级副本 → 系统级副本；全部缺失时在弹提权**之前**明确报错「请从原始 AppImage 启动应用后重试」（失败 toast 直接显示原因）；用户级副本复制源同样回退到系统级副本；固定路径支持 `HOSHINEKO_SYSTEM_BIN`/`HOSHINEKO_USER_BIN` 环境变量覆盖（测试沙箱/定制安装）
- e2e 18 增补：APPIMAGE 失效无副本 → 明确报错；APPIMAGE 失效但用户级副本存在 → 回退成功

### 服务模式 D-Bus 激活修复（Firefox「另存为」首次点不开）

- **根因**（journal + dbus-monitor 抓包定位）：`--portal` 服务模式启动时无窗口，`window-all-closed` 立即触发 `app.quit()`——被激活的后端注册总线名后瞬间自杀，前端调用收到 `UnknownMethod`（journal：`Backend call failed: Method 'SaveFile' does not exist`）。Firefox 每次「另存为」都触发一次激活，进程起了又死，只有恰好赶上存活窗口的点击才成功——**表现为要点好几次**
- **修复**：服务模式（`SERVICE_ONLY_MODE`）不再因窗口全关退出——与 gtk/gnome 的 portal 后端同为常驻服务（冷激活一次后请求直接命中常驻进程，窗口关闭后留存，会话结束回收）
- **配套**：升级 AppImage 后须重跑「安装 Portal 集成」更新 `/usr/local/bin/HoshinekoFM`（激活执行体；文档已注明——旧副本带着旧功能，曾导致保存对话框 NotSupported）
- 验证：新 AppImage `--portal` 启动 40s+ 存活、introspection 含 OpenFile/SaveFile/SaveFiles、前端 SaveFile 无 `Backend call failed`、安装版激活后常驻

- 版本号升至 `0.11.25`

## v0.11.24 补 — 系统集成完善（卸载、统一安装路径、安装前确认）

### 卸载与状态切换

- 设置「系统集成」行显示安装状态；已安装时按钮变「卸载 Portal 集成」（此前重复安装会误报安装失败）
- 新脚本 `scripts/system-integration/uninstall.sh`（install.sh 逆操作，幂等）：root 级移除 portal 配置 + D-Bus 激活文件（FileManager1.service 仅当内容属于本应用）；用户级移除 portals.conf preferred 行（无剩余内容删文件、保留其他 portal 项）、AppImage 魔数校验后移除固定副本、桌面入口 Exec 恢复为当前 AppImage 路径
- 状态检测 `portalsConf` 改为内容检测（含 preferred=hoshineko 才算已配置）

### 打包版提权链路修复（三连坑，均为实测定位）

- **spawn 不能执行 asar 内文件**（ENOTDIR 立即失败、不弹提权窗口）：`asarUnpack` 解包 `packaging` 与 `scripts/system-integration`，打包版路径改指向 `resources/app.asar.unpacked`
- **AppImage FUSE 挂载点 root 不可见**（提权验证成功但执行失败）：spawn 前把脚本与 packaging 复制到真实文件系统临时目录（/tmp，root 可读），结束后清理
- **`fs.cp` 的 `mode: 0o755` 在 Node 22 抛「mode out of range」**（复制失败即报错、不弹窗）：去掉 mode 选项（cp 默认保留源执行位）；复制失败早退路径也清理临时目录；清理完成后才返回 IPC
- e2e 18 扩展：IPC 全链路（沙箱 HOME 安装→portals.conf→卸载→无临时目录残留）、固定副本/桌面 Exec 统一与恢复、AppImage 魔数保护

### 统一安装路径

- install.sh root 级把当前 AppImage 安装到 **`/usr/local/bin/HoshinekoFM`**（D-Bus 激活的实际执行体；AppImage 经 FUSE 挂载 root 读不到，先以用户身份暂存 /tmp 再经 pkexec 透传复制）；D-Bus 激活文件安装时把 Exec 改写为 `/usr/local/bin/HoshinekoFM`（模板保留 `/usr/bin` 供发行版覆写）
- 用户级固定副本 `~/.local/bin/HoshinekoFM`（防原始 AppImage 被删）；已有桌面入口 Exec 统一到固定路径（系统级优先）；`buildDesktopEntry` 优先固定路径（/usr/local/bin → ~/.local/bin → APPIMAGE → dev）
- 卸载侧：AppImage 魔数校验后移除两处副本（不误删发行版 ELF）

### 安装前确认

- 点「安装 Portal 集成」**始终**弹确认框（需 pkexec 授权）；点击时实时查询默认文件管理器状态，文案自适应：未设默认 → 提醒先完成「设为默认文件管理器」；已设默认 → 说明安装内容（portal 配置、D-Bus 激活文件、/usr/local/bin/HoshinekoFM）
- 确认框叠层遮罩：md-dialog 自带 .scrim 是普通 z-index 元素，被下层 modal 的 **top layer** 压住（实测下层对话框表面不被压暗、两层同色面板融为一体）——Dialog 新增 `backdrop` 选项（ConfirmDialog 启用），注入原生 `dialog::backdrop`（渲染在 top layer 内、两层之间，32% 黑与单层遮罩一致）
- e2e 19：沙箱 HOME 两种文案断言、取消不执行安装、::backdrop 注入断言；i18n 新增 3 键 × 12

## v0.11.24 — portal FileChooser 新协议（xdg-desktop-portal ≥ 1.19）与过滤显示

### 根因与修复（journal + 全量抓包定位）

- **OpenFile 返回类型错误**：本机 xdg-desktop-portal 1.22 为新协议——impl 的 OpenFile 直接返回 `(u, a{sv})`（响应码 + 结果字典，无 Request 对象往返、无 Response 信号）。旧实现返回 `(o)` 请求路径 → 前端报「返回类型 (o)，但预期的是 (ua{sv})」→ 对应用发 Response 码 2（错误）→ 网站收不到文件。修复：OpenFile 等待选择器结果后直接返回 `[0, { uris, choices }]` 或取消 `[1, {}]`；移除 Request 对象导出与 Response 信号
- **过滤显示语义**：选中具体过滤类型时文件列表**只显示**匹配该类型的文件 + 全部目录（「所有文件」显示全部）——新增 `displayFiles` 派生列表驱动 FileList/范围选择/回传过滤
- e2e 14 重写为新协议 + Firefox 真实过滤形态（字符类 glob、匹配全部跳过、名称作 id/label、取消路径），含过滤不可见断言

- 版本号升至 `0.11.24`

## v0.11.23 — portal FileChooser 兼容真实 Firefox 请求（过滤器与请求路径修复）

### 根因与修复（经 dbus-monitor 抓包定位）

- **过滤器只有「所有文件」**：Firefox 的过滤器是带字符类的 glob（`*.[jJ][pP][gG]`）与匹配全部的 `*`——旧实现把 glob 去前缀后直接转扩展名，字符类被校验正则拒绝、`*` 被丢弃 → 过滤器全空。修复：glob 转成**后缀匹配**的大小写不敏感正则（`*.[jJ][pP][gG]` → `\.[jJ][pP][gG]$`，仅锚定结尾）；纯 `*`（匹配全部）跳过；**名称直接作过滤器 id 与显示名**（Firefox 发送本地化名称）；`PickerFilter` 新增 `patterns` 字段，FilePicker 匹配支持
- **选择后 Firefox 不认可**：portal 前端在它传入的 **handle 路径本身**监听 `impl.Request` 的 Response（抓包 AddMatch 证实）——旧实现把请求对象导出在 `handle/1` 子路径并在那里发信号，前端永远收不到 → 请求悬置。修复：请求对象导出与 Response 发送均使用 portal 传入的 handle 路径原值
- e2e 14 重写为 Firefox 真实请求形态回归：字符类 glob 过滤器映射 + 大小写不敏感可选性断言（大写 .JPG 可选、.txt 不可选）、匹配全部过滤跳过、handle 路径原值断言

- 版本号升至 `0.11.23`

## v0.11.22 — 系统集成一键安装（设置说明 + 脚本）

### 系统集成

- 设置 → 行为新增「系统集成」行：副标题说明覆盖范围与**做不到的部分**（Firefox 需手动 `about:config` 开启 portal 开关，无法自动化）与安装状态；「安装 Portal 集成」按钮经 pkexec 授权一键完成
- 新脚本 `scripts/system-integration/install.sh`（幂等，`--root`/`--user-only` 分支）：
  - root 级：安装 `hoshineko.portal` + 两个 D-Bus 激活文件到 `/usr/share`（pkexec 重入自身）；
  - 用户级：写 `portals.conf` `[preferred] org.freedesktop.impl.portal.FileChooser=hoshineko`（压过 gtk.portal）、xdg-mime 关联、`systemctl --user restart xdg-desktop-portal`；
  - 无 pkexec 环境降级：跳过 root 级并告警
- 后端 IPC：`system:get-system-integration-status`（四份文件存在性）与 `system:install-system-integration`（spawn 脚本，打包/开发路径自适应，`NO_SCRIPT`/`SCRIPT_FAILED` 结构化错误）
- 打包：`build.files` 加入 `packaging/**/*` 与 `scripts/system-integration/**/*`
- i18n 新增 6 键 × 12；e2e 18（状态/脚本沙箱运行/幂等断言）；README 双语与 docs/portal-filechooser.md 更新

- 版本号升至 `0.11.22`

## v0.11.21 — 默认文件管理器（一期）与 org.freedesktop.FileManager1 接口（二期）

### 默认文件管理器（MIME 关联）

- 设置 → 行为「默认文件管理器」：状态副标题 + 「设为默认」/「恢复为系统默认」（设置前记录原处理程序并持久化，恢复用）
- 后端 IPC：`system:set-dir-mime-handler`（`*.desktop` 白名单；设为 HoshinekoFM 时先安装用户级桌面入口——Exec 按环境自适应：AppImage 用 APPIMAGE 路径、开发环境 = `<electron> "<app路径>" %U`）、`system:get-dir-mime-handler`（优先解析 mimeapps.list 的 [Default Applications]——实测 `xdg-mime query` 在此环境存在读值怪癖而 GIO 正确）
- 桌面入口：`MimeType=inode/directory;` + `StartupWMClass=HoshinekoFM` + `%U`；只关联目录、不抢占任何文件类型；启动链路复用既有单实例锁 + 启动路径解析（xdg-open 传目录即开新窗口导航，零新增）
- e2e 16：设置→关联生效（gio/mimeapps.list/桌面入口断言）→恢复，净效果为零

### org.freedesktop.FileManager1 D-Bus 接口（第三方程序调用）

- 新增 `electron/handlers/fileManager1.ts`：注册标准名 `org.freedesktop.FileManager1`（DO_NOT_QUEUE，被其他文件管理器占用时静默降级）；OpenFolders / ShowFolders（每目录开窗口）、ShowItems（打开目录并定位/选中条目）、ShowItemProperties（打开目录 + 选中 + 属性对话框）；URI 仅接受 file:// 或绝对路径
- 启动定位提示机制：`app:get-startup-request`（startPath + selectFileName + openProperties），渲染进程 init 经 handleSidebarNavigate 消费；`--filemanager1` 服务模式参数（与 `--portal` 统一为 SERVICE_ONLY_MODE）；D-Bus 激活文件 packaging/dbus/org.freedesktop.FileManager1.service
- **顺带修复 FileList 滚动定位竞态**（搜索「定位到所在文件夹」同一隐患）：react-window 列表首次渲染的后续提交才挂载，滚动效果在 listEl 为空时已消费了防重复标志导致永不重试——改用 `useListCallbackRef`（稳定 ref 回调，避免内联回调导致 React #185 无限循环）持有列表实例作为效果重试依赖，挂载后才消费目标
- e2e 17：OpenFolders/ShowItems（选中断言）/ShowItemProperties（属性对话框断言）/非法 URI 忽略；全部 17 套回归通过

- 版本号升至 `0.11.21`

## v0.11.20 — 自定义 M3 标题栏（frameless + 窗口控制 + 标题规则）

### 自定义标题栏

- **frameless 窗口**：`frame: false` 彻底隐藏原生标题栏；`Menu.setApplicationMenu(null)` 屏蔽 Alt 唤出顶栏；F12 开发人员工具经 `before-input-event` 手动补回（菜单移除后 Chromium 快捷键失效）
- **M3 标题栏组件**（`TitleBar`）：整条 `-webkit-app-region: drag` 可拖动（按钮 no-drag）；左侧「v」菜单按钮（最大化/最小化/退出，复用 ContextMenu）；右侧 最小化 / 最大化（最大化时显示还原图标，经 `window:maximized-changed` 事件推送切换）/ 关闭 三按钮；标题超长截断尾部 `…`，开启滚动文本时经 MarqueeText 滚动显示
- **三态开关**（与明暗主题开关同构）：`settings.titleBar: boolean | null`（默认 null=跟随系统）——跟随系统时经新增 `system:detect-window-manager`（XDG_CURRENT_DESKTOP → XDG_SESSION_DESKTOP 探测链 + 平铺/常规白名单归类）判定：**平铺 WM（niri/hyprland/i3/sway 等）隐藏、常规 DE（xfce/gnome/kde_plasma 等）显示，fallback 显示**；手动开/关持久化 + 跨窗口同步；设置放「外观」区（开关 + 「跟随系统」复位 + 检测来源副标题）
- **窗口标题规则**（标题栏与 Electron 窗口标题实时同步，document.title 自动同步至任务栏等 DE 区域）：仪表盘 →「Hoshineko Nya~」；回收站 →「回收站」（nav.trash）；目录 → 目录名；「标题栏显示完整路径」开关开启时显示完整路径
- 窗口控制 IPC：`window:minimize` / `window:toggle-maximize` / `window:close` / `window:is-maximized` + `maximize/unmaximize` 状态推送；选择器窗口同样挂载标题栏（标题为选择器标题）
- portal 后端 `setupPortalFileChooser` 支持 `busName` 覆盖（e2e 用独立名称避免与运行中实例抢名）
- i18n 新增 7 键 × 12：`settings.title_bar`、`settings.show_full_path_title`、`window.minimize/maximize/restore/quit/title_bar_menu`

### 迭代修复（标题栏与界面）

- **标题栏设置确定时生效**：开关与「显示完整路径」改为设置对话框内本地预览（pending），点「完成」/关闭（退出 = 确定）时才应用——与语言、界面缩放一致；修复此前「更改即生效」（根因：App 与 useTitleBar 各持同键 useLocalStorage 实例不同步，状态改由 hook 独占持有）
- **v 菜单对齐与图标等大**：`ContextMenuItem` 新增 `iconSize`，v 菜单三项字号与右侧按钮一致（18/22/22）；前导图标槽定宽 22px 居中（`span[slot="start"]`），不同字号下文字（headline）左对齐
- **仪表盘滚动条贴边**：移除 `.dashboard-container` 的 `margin-right: 18px`（历史「滚动条间距」导致滚动条偏离边缘）——现在紧贴窗口右缘，预览面板开启时即预览区左缘
- **应用名全面修正为 HoshinekoFM**：`productName`（构建产物 AppImage/可执行名/.desktop 命名）、`app.setDesktopName('HoshinekoFM.desktop')`（Wayland app_id，此前指向 materials.desktop 导致 DMS 显示 materials）、`index.html` 初始标题、packaging D-Bus 服务 Exec 路径、AGENTS/docs/进度.md/docs/可行性报告.md 文档——DMS 任务栏前缀不再出现 material-3-file-manager 或 materials（npm 包名/appId/缓存目录等遗留项于 v0.11.26 收尾）

### e2e

- 新增 15-title-bar 用例：标题规则（目录名/回收站/仪表盘/完整路径开关）、document.title 与 Electron 窗口标题同步、v 菜单（图标字号 18/22/22 + 文字对齐断言）、设置确定时生效（切换不立即变、关闭后生效）、最大化/还原（主进程状态 + 图标切换）、最小化、跟随系统在本机 niri 隐藏标题栏、detect-window-manager 结构化结果
- 坑点记录：标题断言读 `.title-bar-title .marquee-container` 的 title 属性（跑马灯把文本复制多份，textContent 不可靠）；重载后启动路径异步解析须 waitFor 目标标题

- 版本号升至 `0.11.20`

## v0.11.19 — 选择器通信层扩展：类型过滤器、初始目录与并发独立

### 选择器通信层（picker:open 扩展）

- `PickerConfig` 扩展（类型抽至 `src/types/picker.ts`，主进程/渲染进程/docs 三端同源）：
  - `filters`：文件类型过滤器数组——`{ id, label?, extensions[], mimes?, resolvedMime? }`；主进程白名单校验（≤ 20 项、extensions ≤ 30 且 `.ext` 形态统一小写、mimes ≤ 30 且 `type/type`/`type/*` 形态）；未知字段忽略（向前兼容）、非法字段忽略（mode 非法抛错）
  - `initialPath`：初始目录（绝对路径，缺省家目录；无效时回退家目录）
  - `defaultFilterId`：默认过滤器（不在 filters 中时回退「所有文件」）
- **底部类型下拉**（与设置语言选择同款 `OutlinedSelect`）：「所有文件」常驻 + 每个 filter 一项；**常驻显示**（无声明时仅「所有文件」一项）、位于路径提示右侧；**高度与设置语言选择一致（56px）**；**撑满「路径提示 → 取消/选择按钮」之间的全部剩余空间**（`flex: 1 1 auto`，随窗口大小自动伸缩，下限 170px）
- **过滤语义**：只约束文件可选中性（扩展名后缀或 MIME 匹配，或关系）；目录永远不受约束、目录导航不受影响；切换过滤器自动清除失效选中
- **显示名生成**：缺省 label 时——`extensions[0]` 经主进程 EXT_TO_MIME 解析 mime（`resolvedMime`）→ 前端 mime 描述体系取 i18n 名（`.docx` →「Microsoft Office Word 文档」）；解析失败显示 `*.ext`；第三方可显式 label
- **并发独立**：每次 `picker:open` 创建独立窗口 + 按 `webContents.id` 隔离的待决项——多选择器同时打开互不影响（各自配置/回传/关闭独立），并发语义文档化于 docs/picker-api.md
- mime 文案扩充 × 12 语言：docx/xlsx/pptx/doc/xls/ppt 改为「Microsoft Office Word 文档」等描述性名称；新增 `picker.all_files`（所有文件）× 12

### e2e

- 新增 13-picker-filters 用例：配置完整回传（filters/defaultFilterId/initialPath/resolvedMime）、底部下拉选项与默认值、过滤器约束可选中性、切换过滤清除失效选中、双选择器并发独立（回传其一不影响另一）、无声明时下拉常驻仅「所有文件」
- harness 新增 `selectOption` 辅助（md-select 的 `select()` 是静默的，需补派发 input 事件才触发 React onInput）；该坑点已记入 AGENTS.md

### 二期：xdg-desktop-portal FileChooser 后端（外部程序标准入口）

- 新增 `electron/handlers/portalFileChooser.ts`：注册总线名 `org.freedesktop.impl.portal.desktop.hoshineko`（DO_NOT_QUEUE，多实例/无会话总线时静默跳过）并实现 `org.freedesktop.impl.portal.FileChooser`（dbus-next 类式 Interface + configureMembers）
- **OpenFile** → 翻译成与内部 `picker:open` 完全相同的 PickerConfig（一条实现两条入口）：`directory` → folder、`multiple` → files、`filters a(sa(us))` → 名称作 filter id + glob/MIME 拆分、`current_filter (sa(us))` 按名称匹配 defaultFilterId；服务端须 unwrap `dbus.Variant`（dbus-next 不自动解包）
- **Request 对象**：在 portal 传入的 handle 路径导出（Close → 关闭选择器窗口 = 取消）；结果经 `Response` 信号（`ua{sv}`）回传 `file://` URI；signals 需在 configureMembers 中声明（否则客户端无法订阅）
- 限制（v1）：SaveFile/SaveFiles 返回 NotSupported；`--portal` 启动参数仅服务不建主窗口（D-Bus 激活用）
- packaging：`portals/hoshineko.portal` + `dbus/…service` 安装文件；`docs/portal-filechooser.md`（安装、验证 gdbus 命令、限制说明）
- e2e 14：以 dbus-next 客户端模拟 portal 全链路（filters/current_filter 翻译、Response 回传 file:// URI、Close 取消路径）；无会话总线时 SKIP

- 版本号升至 `0.11.19`

## v0.11.18 — 批量重命名菜单/顺序修正、文案调整与 e2e 测试套件固化

### 批量重命名：多选菜单精简与对话框顺序修正

- **多选右键菜单只显示「批量重命名...」**：单项「重命名」改为仅单选（`selectedFiles.length < 2`）时出现；右键未选中文件时选择集已先重置为单文件（既有行为），单项重命名不受影响
- **对话框文件顺序跟随显示顺序**：根因是 `handleFileContextMenu` 用原始目录列表（`filesForFileListRef`）过滤选中集，而界面渲染的是 `sortedFiles`——新增 `sortedFilesForFileListRef`，选中集改由排序后的显示序列过滤：列表视图从上到下、网格视图行主序（左→右、上→下）、分组开启时与视觉分组一致；复制/剪切/删除等其余批量操作是集合语义，不受影响
- i18n：`preview.multiple` × 12 语言「多个文件无法预览」→「多个项目无法预览」（Multiple items cannot be previewed）

### e2e 测试套件固化（scripts/e2e/）

- 新增公共 harness（`scripts/e2e/harness.cjs`）：加载真实 `dist` + 真实 preload；临时 userData 隔离；注册全部 IPC handler 与 media/preview 协议（main.ts 顶层注册的 handler 为手工副本，注释互指防漂移）；窗口工厂（启动路径解析 + picker 变体）；`sendInputEvent` 封装（zoom 感知坐标换算、双击=两次独立 click、右键）、`executeJavaScript`/`waitFor`、React 受控输入 setter（prototype value setter + md-* shadow 穿透）、`scrollIntoView`、fixtures（文件树/zip/最小 PDF/PNG）、120s 全局看门狗
- 12 套用例（本机 DISPLAY=:0 全绿）：01 列表导航、02 行内重命名、03 右键菜单、04 设置对话框、05 主题跨窗口同步、06 内置文件选择器、07 界面缩放、08 剪贴板跨窗口、09 media/preview 协议（Range/206/416 回归）、10 归档列表、11 批量重命名（含本次菜单/顺序断言）、12 终端 PTY
- 实施中实证并固化的新坑点（写入 AGENTS.md）：双击 = 两次独立 click（应用手动检测）；**缩放因子会话级共享**；同窗口 `localStorage.setItem` 不触发 storage 事件（跨窗口同步必须另一窗口写）；`picker:resolvePicker` 立即关窗致其 IPC 响应丢失（fire-and-forget）；Dialog 250ms 串行化延迟须断言 `md-dialog.open === true`；菜单/按钮文案中英文双匹配
- `package.json` 新增 `"e2e": "npm run build && for f in scripts/e2e/*.test.cjs; do npx electron \"$f\" || exit 1; done"`；README 双语新增 Testing/测试 节（无头 CI 用 `xvfb-run -a`）

### 待办决策（用户确认有意不做）

- 收藏夹/书签：与仪表盘/侧边栏固定功能重合，不实施
- 格式化无文件系统设备：高危操作交给专业磁盘工具，不实施
- README「尚未实现」与 docs/进度.md 相应收敛（含 e2e 从待办移除）

- 版本号升至 `0.11.18`

## v0.11.17 — 文件预览面板（设置开关 + 挤压式预览区）

### 预览面板

- 设置 → 行为新增「文件预览」开关（`settings.filePreview`，**默认关闭**，跨窗口同步）
- 开启后单选文件时，文件浏览区右侧「挤压」出预览区：顶端与文件区平齐（不碰地址栏/搜索条），与文件区一起随内置终端挤压（终端在 content-area 下方，flex 列自动生效）
- **分隔条拖动**：Pointer Capture（照搬终端面板标题栏拖动），按行宽换算百分比、钳制 20%–60%；`settings.previewWidth` 持久化 + 跨窗口同步；拖动期间兄弟节点屏蔽指针（防 react-window 悬停/框选与视频控制条抢指针）
- 显示条件：**面板常驻**——开启预览后文件区右侧始终有面板；未选中条目时显示**当前浏览目录的只读属性**；**单选目录时显示该选中目录的只读属性**（回收站目录经 trashOriginalPath 显示原位置）；多选 → 「多个文件无法预览」占位；单选文件 → 预览；仪表盘视图隐藏；回收站条目（path 为 Trash/files 真实文件，只读）与搜索结果均可预览
- **目录属性数据**：新增 `fs:get-dir-info` **轻量** IPC——只做 `stat` + 属主富化（passwd/group 解析 + getent 回退），**不含 du**；大小由前端复用 `system:get-directory-size`（与右键属性对话框同一条 du 路径），仅大小行「计算中」、其余字段秒回——消除「整块加载陪跑最慢大小计算」的感知差异；`trash://` 映射到真实回收站 files 目录并返回真实路径（供大小计算）
- **共享属性网格**：抽取 `PropertiesGrid` 组件（位置/大小/修改时间/权限/属主/类型 + formatMode/formatOwner/大小计算中状态），右键属性对话框（`canEditPermissions=true`，权限编辑原样保留）与预览面板目录视图（`false` 只读，无「修改权限」按钮）共用；调用方以 React `key`（条目/真实路径）控制按条目重建，状态自然重置
- 渲染类型：图片 / 音频 / 视频 / PDF / 归档内容列表 / Markdown / 文本（见「渲染类型扩展」）；媒体加载失败显示错误占位；无法预览的类型显示「不支持的格式」占位
- 标题栏：文件名 + 大小；媒体元素以 file.path 为 key，切换选中项整体重建；文本状态经「渲染期间重置」模式（React 官方 pattern，避免 effect 内 setState）

### 后端：preview:// 协议与文本护栏

- 新增 `preview://` 协议（与 `media://` 并存）：只允许绝对路径普通文件；**Range/206 分段支持**（单段 `bytes=a-b` / `a-` / `-b`，无效范围 416 + `Content-Range: bytes */size`）——视频 seek 依赖；`createReadStream` + `Readable.toWeb` 流式返回，大视频不整体缓冲；自动检测 MIME 填 Content-Type
- **scheme 注册为 standard + corsEnabled**：pdf.js 经 fetch() 拉取预览文件，缺 corsEnabled 时跨源 fetch 直接失败（「Unexpected server response (0)」→ 一直加载失败）；URL 形态 `preview://localhost<路径>`（主机固定 localhost、路径在 pathname），pdf.js 的 URL 往返序列化不会吃掉首斜杠（`preview:///path` 空主机形态会被序列化成 `preview://path` 导致 400）
- 与 `media://` 刻意分离：`media://` 对图片优先返回 ≤256px 缩略图（文件列表图标用），预览面板需要原图
- 新增 `fs:read-preview-text`：stat 校验普通文件 + **512 KiB 上限**，超限返回 `TOO_LARGE`（含实际大小），其余 `INVALID_PATH` / `NOT_FILE` / `READ_FAILED` 结构化错误码，前端翻译提示（原 `fs:read-file` 不动）

### 渲染类型扩展（音频 / PDF / 归档 / Markdown）

- **音频**：`<audio controls>`（Chromium 原生解码）——`audio/*` mime + .mp3/.wav/.ogg/.flac/.m4a/.aac/.opus 扩展名兜底
- **PDF**：pdfjs-dist 惰性加载（动态 import 独立 chunk + worker `?url`，主包体积不受影响）；逐页 canvas 渲染**前 5 页**，超过 5 页时尾部显示「全文共 N 页」说明；页面宽度随预览区宽度自适应缩放（ResizeObserver 测宽，观察挂在容器 ready 后挂载、拖动分隔条/窗口缩放实时重排，dpr 上限 2，宽度未测量前跳过渲染）；文档实例经 effect 作用域持有、cleanup 走 `loadingTask.destroy()`（pdf.js v6 API）
- **归档内容列表**：新增 `fs:list-archive` IPC——zip 系（.zip/.jar/.apk）`unzip -Z1`、tar/压缩流系 `tar -tf`、.7z 优先 `bsdtar -tf` 再退 `7z l -slt` 解析 `Path = ` 行（空格文件名稳健）；扩展名优先 + mime 兜底判定；条目上限 5000（超出截断，返回 total，前端显示隐藏条数提示）；结构化错误码 INVALID_PATH / NOT_FILE / UNSUPPORTED / NO_TOOL / READ_FAILED
- **Markdown**：marked 渲染 + DOMPurify 消毒（脚本/事件属性/危险协议全部移除后安全注入）；.md/.markdown 与 text/markdown mime；512 KiB 上限与文本同护栏
- **MKV**：视频容器白名单加 `video/x-matroska`（与 WebM 同容器族，编码不支持时落到「加载失败」占位）；视频/音频扩展名兜底白名单（mime 缺失时也能识别）
- **更多文本扩展名**：less/scss/sass/vue/svelte/tex/rst/swift/kt/pl/cs/dockerfile/properties/env 等；图片白名单加 .ico
- 新依赖：`pdfjs-dist`、`marked`、`dompurify`（全部动态 import 代码分割，主 chunk 不受影响）
- i18n 新增 3 键 × 12 语言：`preview.entries`（归档条目数）、`preview.archive_truncated`（截断隐藏条数）、`preview.pdf_more_pages`（PDF 超出 5 页说明）

### i18n

- 新增 7 键 × 12 语言：`settings.file_preview`、`preview.multiple`、`preview.too_large`、`preview.load_failed`、`preview.unsupported_format`、`preview.loading`、`preview.drag_hint`

- 版本号升至 `0.11.17`

## v0.11.16 — 搜索定位与高级过滤、批量重命名、压缩、权限编辑与主题明暗

### 搜索：结果定位与高级过滤

- 「定位到所在文件夹」：搜索模式下右键菜单改为本地菜单（打开 / 定位到所在文件夹 / 复制 / 剪切 / 删除 / 属性，删除后带当前过滤重跑搜索刷新结果）——定位跳转到条目父目录并滚动定位 + 选中目标条目；搜索结果与目录同名条目的竞态已处理（按名称匹配时校验父路径与当前目录一致）
- 搜索高级过滤：类型（文件/文件夹）、最小/最大大小，与后端 `system:search` 参数一一对应；maxSize 处理 `find -size` 向上取整陷阱（数值翻倍——取整后 `-size -2M` 恰等价于「≤ 1M」），大小字符串解析失败时跳过该过滤而非生成错误参数
- 过滤控件挂在 Omnibar 搜索结果下方（类型下拉 + 两个大小输入框），实时带过滤重跑搜索

### 批量重命名

- 右键菜单新增「批量重命名...」（选中 ≥ 2 项时可用）→ `BatchRenameDialog`
- 四种模式：查找替换 / 添加前缀 / 添加后缀 / 序号重命名（基础名 + 起始序号 + 位数）
- 实时预览：每条旧名 → 新名映射列表，逐条冲突检测（与现有条目重名 / 名称无效），确认时校验通过才执行
- `executeBatchRename` 逐条重命名（与单条重命名同一错误提示链路），完成后刷新当前目录

### 压缩归档

- 右键菜单新增「压缩...」（除块设备外）→ `CompressDialog`：归档名 + 格式选择（zip / tar.gz）；默认名单条目取条目名（去后缀）、多条目取当前目录名（根目录为 Archive）；已存在文件名异步补齐做前端冲突校验
- 后端 `fs:compress`：`zip -r` / `tar -czf` 以 argv 数组 spawn（路径含空格/引号安全），cwd 为归档所在目录、条目以 basename 传入（归档内不含源路径层级）；源路径必须绝对路径；**归档已存在返回 EXISTS 绝不覆盖**（zip/tar 默认会覆盖）；zip 缺失返回 `NO_TOOL` 结构化提示由前端翻译
- 完成后刷新当前目录

### 属性对话框：权限编辑（chmod）

- 新增「修改权限」入口：3 位八进制输入 + 实时校验（示例提示 755），应用成功后更新权限显示并刷新目录
- 后端 `fs:chmod`：只接受绝对路径与 3 位八进制（`/^[0-7]{3}$/`）——拒绝符号模式与 4 位特殊位（setuid/setgid/sticky），从源头杜绝意外设置特权位；返回结构化结果（`INVALID_PATH` / `INVALID_MODE` / chmod 系统错误）由前端翻译

### 主题：系统主题（DMS）与黑暗主题开关

- 系统主题卡启用：此前写死「尚未支持」，现在后端读 DMS 配置与生成的颜色方案（`dms-colors.json`），`ThemeService` 的 `system` 分支注入整套 dark/light M3 角色——直接继承桌面环境配色；未安装 DMS / 文件缺失时卡保持禁用并提示
- 黑暗主题开关（主题颜色对话框内）：跟随系统（默认）/ 强制暗色 / 强制亮色
  - 跟随系统检测链：DMS（`settings.json` 存在时经门户后端 gsettings color-scheme）→ GNOME（gsettings）→ KDE（kreadconfig6/5 读 kdeglobals ColorScheme）→ fallback 暗色；niri 不负责明暗主题（其 preferred-color-scheme 仅告知合成器偏好），不参与检测
  - 经 `nativeTheme.themeSource`（`theme:set-source` IPC）全局即时同步所有窗口（含文件选择器），现有全部主题 CSS（暗 `:root` + 亮 `@media`）无需改动即正确切换
  - 草稿机制：开关只改本地预览不立即生效，「应用/确定」时经 `onDarkModeChange` 持久化（`settings.darkMode`）并由 App 全局应用；取消回滚快照
  - **明暗草稿即时预览（仅预览卡）**：切换/复位时解析注入 CSS（`parseThemeCssToVars`，MutationObserver 订阅 `#app-theme`）得到明暗两套变量表，把目标模式对应的整套变量以内联样式盖在预览卡容器上（自定义属性向下继承）——预览卡组件随草稿即时切换明暗，应用其余部分仍在确定/应用后才全局切换；跟随系统草稿在系统偏好检测返回前不覆盖（保持应用实际模式）
- md-switch 纯展示化（`pointer-events: none` + 内部 input 移出 Tab 序，交互由外层容器接管）：规避 md-switch 内部 checkbox 状态机与 React 受控赋值的时序竞争（「跟随模式点两次才生效」的根因）

### 界面缩放

- 设置 → 外观新增「界面缩放」滑条（50%–200%）：整页缩放（含文件图标），与语言同款「拖动只更新本地预览，确定/关闭设置（退出 = 确定）时一次性应用」
- `useUiZoom` hook：持久化 `settings.uiScale`（百分比），变更经 `window:set-zoom` IPC 应用本窗口 zoom factor，跨窗口 storage 事件同步（选择器窗口挂同一 hook 同步跟随）；主进程 handler 幂等（同值不重设）
- 初始缩放在 `main.tsx` 首帧绘制前应用（preload 阶段应用会破坏 react-window/AutoSizer 初始测量），挂载后由 hook 校正

### 拖拽到地址栏

- 地址栏背景成为拖放落点：拖到 Omnibar = 复制/移动到当前目录（新抽 `utils/addressBarDrop.ts` 的 `createAddressBarDropHandler`，复用完整落点管线：冲突处理 + 批量任务 + 回收站语义 + Wayland 兜底）

### 自定义终端（程序外配置）

- 读取 `~/.config/HoshinekoFM/terminal.conf`（`command = <终端>` 或裸命令，`#` 注释）覆盖默认终端——优先级高于 `$TERMINAL` / xdg-terminal-exec 等全部检测链（docs/bugs.md 遗留项「在自定义终端中打开」的落地方式）
- 参数风格按命令 basename 查 `TERMINAL_SPECS`，未知终端回退通用 `-e`；文件缺失/解析失败/命令不存在时回退系统检测链

### 仪表盘固定项拖拽排序

- 固定项卡支持 HTML5 DnD 排序（`effectAllowed='move'`，仅排序不经过文件拖拽系统），拖拽经过项显示虚线高亮（`pinned-item--drag-over`），排序结果持久化 `dashboard.pinned`

### 对话框修复与样式

- 「关闭→快速重开」竞态修复：md-dialog 的 open/close 是异步状态机，快速重开时 open=true 赋值可能在收尾前被内部 close() 反写回 false（隐藏窗口/后台节流下关闭动画拖到数百毫秒时竞态必现），对话框间歇性打不开——打开周期计数 `cycle` 作为 md-dialog 的 key，**每次打开挂载全新元素**以干净状态重走 show()；代价是关闭无退出动画（可接受损失）
- 串行化最小延迟收紧：`Math.max(DIALOG_GAP_MS, ...)` 强制不与上一对话框关闭动画同帧出现
- 对话框 content slot 嵌套滚动容器（批量重命名预览、冲突列表等）滚动条 M3 化：文档级 `::-webkit-scrollbar` 不匹配 slotted 内容伪元素，改在 shadow root 内 `::slotted(*)` 显式声明

### 其他

- i18n 新增约 50 个键 × 12 语言（批量重命名、压缩、权限编辑、界面缩放、搜索过滤、结果定位等）
- 版本号升至 `0.11.16`

## v0.11.15 — 内置终端目录切换重构、功能栏与主题原子色修复

### 内置终端：取消自动切换 + 右键切换目录

- 取消自动跟随：终端此前订阅 `cwd` 变化并自动发送 `cd`——浏览图形界面时终端目录被隐式切换。现在 `cwd` 仅作为挂载时的初始工作目录，浏览目录不再影响已打开的终端
- 「在此打开终端」保留：显式动作改为 `cdRequest`（nonce 递增）机制，只有该动作会让已打开的终端执行 `cd`；关闭终端时清空 `terminalCwd`，下次呼出以当前标签页目录启动
- 右键菜单新增「切换到图形界面目录」：终端右键菜单（清除屏幕同组）新增条目，把图形界面当前浏览的目录作为 `cd` 目标；处于仪表盘/回收站等虚拟目录时条目自动隐藏
- 进程重启兜底：在回收站/仪表盘打开终端时 shell 因初始目录非法立即退出（「进程已退出」），此后右键切换目录不再失效——`sendCd` 检测到进程已退出时以目标目录**重启 PTY 进程并切换**（`spawnPty` 复用 xterm 实例、清理旧订阅、清空日志缓冲与屏幕）
- 修复终端只显示光标的回归：`spawnPty` 重构引入 `disposedRef` 卸载标志，StrictMode 下 effect 在同一实例 setup→cleanup→setup，第二次 setup 误判为已卸载而跳过 spawn——挂载 effect 开头复位该标志
- i18n：新增 `terminal.menu.switch_dir` × 12 语言

### 功能栏（最左侧导航栏）重构

- 按钮布局：顶部新增「仪表盘」，文件按钮下方新增「回收站」；仪表盘/主页入口不再由 Places 栏独占
- 高亮逻辑：浏览仪表盘（`app://dashboard`）时仪表盘高亮；浏览回收站（`trash://`）时回收站高亮；浏览其余任何路径时文件高亮；内置终端打开时终端同时高亮（不影响其他按钮）；设置对话框打开时设置高亮并抑制其他全部
- i18n：新增 `nav.trash` × 12 语言

### 面包屑

- 根目录胶囊化：浏览根目录下子目录时，地址栏左侧的 `#` 图标按钮改为根目录胶囊（tag 图标 +「根目录」标签），外观与处于根目录时一致（软链接斜体、末尾加粗、右键跳转菜单、拖放支持），与其他胶囊下的目录表现统一；`renderRootChip` 统一根目录胶囊的两种渲染分支
- 移除 `breadcrumb-root` 图标按钮及对应 CSS 规则
- zh-CT 面包屑跳转菜单前缀统一：`去主頁/去垃圾桶/去裝置目錄…` → `轉到主頁/轉到垃圾桶/轉到裝置目錄…`（与其余 11 语言「转到/前往/へ移動」前缀语义一致）

### 主题颜色：预设未选与原子色修复

- 预设未选：壁纸测算（`wallpaper`）与调色盘（`custom`）模式下 `kind` 非 `preset`，预设色盘全部显示未选中（此前已正确，本次随原子色一起校验）
- 壁纸测算失败回滚：取色整体失败（matugen 与 nativeImage 直方图兜底均失败）时草稿回滚到失败前的最近有效配置——壁纸卡不再显示选中态，「确定」也不会保存无种子的坏配置（此前会保存 seedless 配置导致色点回退紫色）
- 种子色解析加固：主进程从 matugen 输出模板首行的 `/* seed: … */` 注释精确提取种子色（兼容不带 `#` 前缀的 hex），不再用「全文第一个 #RRGGBB」——防止 CSS 变量颜色被误认成原子色
- 旧配置回填：`ThemeService.applyTheme` 返回生效种子色；App 应用主题后对旧版本保存的无 seed 壁纸配置自动回填 seed——设置主页的预览色点立即显示测算出的原子色而不是回退色

### 文件选择器接口（第三方接入声明）

- `picker:open` 的 `mode` 是第三方程序声明可选条目类型的接口：`file` 仅文件、`folder` 仅文件夹、`files` 仅文件（多选语义别名）、`items` 全部可选（文件与文件夹皆可）；四种模式均支持多选（框选）
- preload 桥补全此前遗漏的 `'items'` 类型；`electron.d.ts` 与 `PickerConfig` 补充 JSDoc 语义说明
- 新增 `docs/picker-api.md`：前端 API、mode 语义表、IPC 协议、用法示例与共享行为说明

## v0.11.2

> 基于提交 `4789fc7`（main 分支）实际变更整理。类型检查（`npx tsc -b`）与 ESLint 均通过。

## 多窗口支持

- 主进程由单窗口重构为多窗口模式：所有窗口共享同一后端，窗口实例存于 `windows` 集合
- 单实例锁：应用二次启动时不再拒绝，而是打开新窗口并聚焦
- 启动路径按窗口独立解析（`startupPathByWindow`），`app:get-startup-path` 按发起请求的窗口返回
- 目录监听按窗口注册：同一目录只创建一个 inotify watcher，各窗口通过独立回调接收变更通知（`electron/fsWatcher.ts`）
- udisks2 设备热插拔事件广播到所有窗口
- 内置终端（PTY）会话按窗口路由数据；窗口关闭时自动杀掉属于它的终端，避免孤儿进程
- 窗口图标设置（`window:set-icon`）应用到所有窗口

## 跨窗口剪贴板

- 剪贴板由主进程持有，复制/剪切后广播到所有窗口
- 剪贴板持久化到 `userData/clipboard.json`：应用重启后仍可粘贴上次复制的内容
- 损坏或不可读时按空剪贴板处理，不影响启动

## 回收站（`trash://`）

- 新增回收站虚拟目录视图，入口位于侧边栏 Places 与面包屑
- 按 freedesktop 规范解析 `~/.local/share/Trash`：`.trashinfo` 的 `Path=`（percent-decoded）与 `DeletionDate=` 字段
- 回收站列表按删除时间倒序排列（最近删除在前）
- 支持还原、移除条目、清空回收站（含进度提示）
- 回收站内右键菜单：还原 / 永久删除 / 属性
- 回收站内按 `Delete` 键即为永久删除（弹出确认框）
- 拖放语义：拖入回收站视图 = 移入回收站；从回收站拖出 = 还原到目标位置（需确认）
- 还原成功后自动清理残留的 `.trashinfo` 元数据
- 监听回收站 `files` 目录，外部应用改动回收站时视图自动刷新
- 属性对话框对回收站条目显示原始位置
- 空回收站时显示空状态提示

## 永久删除

- 作业系统新增 `delete` 类型（`fs.rm` 递归删除），走批量任务管线：进度条 + 可取消
- 右键菜单与 `Shift+Delete` 触发永久删除；确认框显示条目数与总大小（目录用 `du` 统计）
- 用 Material 3 `ConfirmDialog` 替代系统 `window.confirm` 对话框
- 普通删除不再弹确认（可进回收站还原），失败时提示权限问题

## 拖放系统重构

- 原生 OS 拖拽改为在 `dragstart` 内同步调用 `startDrag`（Electron 官方模式），外部应用（LocalSend 等）可收到真实文件
- 主进程新增活跃拖拽登记与 claim 仲裁：同一次跨窗口拖放只授予一个窗口处理权，杜绝重复处理
- Wayland 落回源窗口不派发 drop 的兜底判定（`nativeDragTracker`），合成 drop 完成操作
- 幻影 drop-back 抑制：本窗口刚发起拖拽、真实落点在别处时静默忽略
- 支持把文件拖到标签页（TabBar 接收 → App 转发 → 目标 ExplorerTab 消费）
- 拖放落点统一弹出 Material 3 移动/复制/取消选择对话框
- 移除旧的双段式拖拽（`_pendingNativeDragPaths` 延迟机制）与调试日志

## 冲突处理增强

- 冲突对话框新增「取消」选项：取消整个操作并明确提示，绝不静默
- 全部条目被跳过时提示「未执行任何操作」，部分跳过时提示跳过数量
- 对话框串行化：连续弹出多个对话框时等待上一个关闭动画结束（250ms），避免动画重叠

## 文件移动增强

- 跨设备移动（`EXDEV`）自动回退为复制 + 删除
- 移动/复制目标父目录不存在时自动创建（如从回收站还原到已删除的目录）

## 「打开方式」改进

- 优先通过 `gio launch` 启动 `.desktop` 文件，与桌面环境双击行为一致（避免丢失会话环境变量）
- 正确替换 Desktop Entry 字段码：`%f/%F/%u/%U` 变为文件路径，其余（`%d/%n/%i` 等）移除，`%%` 转义为字面量
- `.desktop` 中 `Path=` 的 `~` 展开为家目录

## 属性对话框

- 新增权限位显示（`drwxr-xr-x` 格式）
- 新增属主显示（`用户名 : 组名`），来自 `/etc/passwd` 与 `/etc/group` 解析（`getent` 回退）；解析失败回退为数字 UID/GID
- 文件列表 IPC 返回 `mode`/`uid`/`gid`/`userName`/`groupName` 字段

## Dashboard 仪表盘

- 修复默认固定项硬编码 `/home/bhimio` 的问题：首次启动按真实家目录播种，且不覆盖用户已有存储
- 固定项支持文件与目录两种类型：文件点击后用系统默认程序打开，目录点击后导航进入
- 「添加固定项」菜单拆分文件/目录两个独立入口（Linux GTK 文件选择器限制）

## 面包屑

- 所有胶囊（主页/根目录/回收站/特殊挂载点/普通路径段）统一右键菜单：可互相跳转（回收站、主页、根目录、设备目录）
- 菜单动态列出深度 ≤ 2 的特殊挂载点（`/run`、`/tmp` 等），过滤 `/dev/lock` 类噪音
- 回收站虚拟目录渲染为单胶囊，样式与主页/根目录一致

## 设备管理

- 弹出设备失败时返回结构化错误码 `PARTITIONS_MOUNTED`（仍有分区挂载），由前端翻译，替代硬编码中文消息
- 无文件系统（未格式化）的设备点击时明确提示「无法挂载」
- 侧边栏分区项补上挂载入口

## 文件列表与交互

- 右键命中已选中文件时，批量操作作用于完整选中集（此前只作用于单个文件）
- 新增按大小排序按钮
- 标签页重新激活时自动刷新：离开期间 watcher 被摘除，期间发生的变更（拖放移动、外部操作）不再残留虚影文件
- 文件列表订阅语言变更，切换语言后分组标题等文本即时更新

## 回收站内搜索

- Omnibar 在回收站视图下按名称过滤当前列表（回收站为虚拟目录，无法走 `system:search`）

## 国际化

- 全部 9 种语言（zh-CN/HK/CT/TW/AC、en-US、ja-JP、ko-KR/KP/CN）补齐本次新增的全部键：
  - 回收站（还原、清空、空状态、提示语）
  - 拖拽（移动/复制对话框、回收站还原确认）
  - 永久删除（确认文案、总大小）
  - 冲突（取消、跳过提示）
  - 属性（权限、属主）
  - Dashboard（固定文件夹/文件）
  - 设备（弹出失败提示、无法挂载）
- 统一「未知错误」文案（`error.unknown`）

## 其他

- 版本号升至 `0.11.2`
- 删除 FileList / Breadcrumbs 中遗留的调试日志（`console.warn`）
- 错误提示统一走 i18n（`error.search_failed`、`error.cannot_open_dir` 等）

## v0.11.3 — 系统默认终端集成

> 基于提交 `3112838`（main 分支）实际变更整理。类型检查（`npx tsc -b`、`npx tsc -p electron/tsconfig.json`）与 ESLint 均通过。

### 新增功能

#### 在默认终端中打开（目录）

- 目录右键菜单与背景右键菜单新增「在默认终端中打开」入口，与「在内置终端打开」并列；内置终端未做任何改动
- 读取系统默认终端模拟器，调用其打开目标目录
- 后端校验目录有效性，失败返回错误码由前端翻译提示

#### 在默认终端中运行（文件）

- 右键菜单新增「在默认终端中运行」入口，仅对含可执行位（`mode & 0o111`）的**文件**显示，目录不显示
- 调用系统默认终端运行该可执行文件（脚本类含 shebang 亦可）
- 后端防御性复核：目录（虽有 X_OK 位）与不可执行文件一律拒绝（`code: 'NOT_EXECUTABLE'`）

### 默认终端检测链（`electron/handlers/system.ts`）

按优先级依次尝试，命中即返回命令与参数风格；Promise 级缓存，未找到时不缓存（下次重试，用户可能刚安装终端）：

1. `$TERMINAL` 环境变量
2. `xdg-terminal-exec`（freedesktop 新标准，存在则整包委托）
3. `gsettings`（GNOME / Cinnamon / MATE / Budgie）
4. `exo-open --launch TerminalEmulator`（XFCE）
5. `kreadconfig6` / `kreadconfig`（KDE Plasma 6/5）
6. 常见终端二进制扫描（ghostty、kitty、alacritty、wezterm、foot、gnome-terminal、kgx、konsole、xfce4-terminal、tilix、xterm）
7. `x-terminal-emulator`（Debian alternatives）

### 终端参数风格表

不同终端执行命令的参数风格差异大，内置按 basename 匹配的规格表：

| 终端 | 命令参数风格 |
| --- | --- |
| ghostty | `-e <argv...>` |
| gnome-terminal | `-- <argv...>` |
| kgx / konsole / alacritty / tilix / xterm | `-e <argv...>` |
| xfce4-terminal | `-x <argv...>` |
| kitty / foot | 尾随 `<argv...>` |
| wezterm | `start -- <argv...>` |

### ghostty 工作目录问题的分析与修复

- **问题现象**：ghostty 有窗口时打开在已有窗口所在目录，无窗口时打开在 `~`，目标目录不生效
- **根因**：ghostty 为 client-server / GTK 单实例架构，`ghostty` 命令仅是客户端，新窗口由 server 进程创建。不带 `-e` 时 `--working-directory` 标志在单实例转发中被丢弃，spawn 的 `cwd` 也不生效，新窗口继承 server 进程的 cwd（无 server 时 ghostty 启动即切到 `~`）；用户配置 `working-directory = inherit` 加剧此问题
- **修复**：不再使用 `--working-directory` 类标志，打开目录统一走「在终端里执行命令」包装：`sh -c 'cd "$1" && exec "${SHELL:-bash}"' sh <目录>`，目录以 argv 传入（空格/引号安全）；命令会被单实例转发可靠送达，`spawn cwd` 仍一并设置作兜底。已在真机验证（含 server 运行中、含空格与中文路径场景）

### 实现位置

- `electron/handlers/system.ts`：终端检测链、参数规格表、`spawnDetached`、两个 IPC handler（`system:open-terminal` / `system:run-in-terminal`）
- `electron/preload.ts`：暴露 `openTerminal` / `runInTerminal`
- `src/types/electron.d.ts`：类型声明（含错误码字段）
- `src/utils/fileOperations.ts`：`openInDefaultTerminal` / `runInDefaultTerminal` 封装，按错误码弹 toast（未找到终端 / 启动失败）
- `src/App.tsx`：目录/文件右键菜单入口（运行项限定 `!isDirectory` 且含可执行位）
- `src/components/ExplorerTab.tsx`：背景右键菜单入口
- 启动参数以数组传递（非 shell 字符串），路径含空格/引号安全；进程以 `detached + unref` 方式启动，与窗口生命周期解耦

### 国际化

- 全部 10 种语言（zh-CN/HK/CT/TW/AC、en-US、ja-JP、ko-KR/KP/CN）新增 4 个键：
  - `context_menu.open_in_terminal`（在默认终端中打开）
  - `context_menu.run_in_terminal`（在默认终端中运行）
  - `toast.no_terminal_found`（未找到默认终端模拟器）
  - `toast.terminal_launch_failed`（启动终端失败）

### 其他

- 版本号升至 `0.11.3`

## v0.11.4 — 多窗口语言同步与 niri 工作区修复

### 语言设置：跨窗口同步

- **修复语言修改只影响当前窗口**：根因是 `settings.locale` 存在两个写入者且格式不一致——`useLocalStorage` 写 JSON 字符串（`"zh-CN"`），i18n 模块写裸字符串（`zh-CN`），导致其他窗口收到 storage 事件后 `JSON.parse` 失败被静默吞掉
- 统一存储格式为 JSON：`i18n.setLocale` 改用 `JSON.stringify` 写入；新增 `parseStoredLocale` 兼容两种历史格式（旧数据无缝迁移）
- `i18n` 模块新增 `storage` 事件监听：其他窗口修改语言时直接更新本窗口语言并通知所有 `t()` 订阅者，跨窗口即时生效
- `useLocalStorage` 首次挂载跳过写默认值，保持"键不存在 = 用户从未修改"的语义

### 语言设置：确定时应用

- 设置弹窗中选择语言不再立即生效，仅更新本地预览（`pendingLocale`）
- 点击「确定」或关闭弹窗（退出 = 确定）时才真正应用并同步到所有窗口
- `App.tsx` 新增 `handleLocaleChange`：先同步更新 i18n 模块再更新持久化状态，修复"当前窗口晚一个渲染周期才显示新语言"的问题（此前设置窗口需点击确定/退出才响应的原因）

### niri 工作区回跳修复

- **修复在 niri 下从其他工作区启动新窗口时，窗口开在旧窗口的工作区并回跳**：根因是 `second-instance` 处理器中的异步竞态——`createWindow` 先 await 解析启动路径再构造窗口，处理器同步取"最后一个窗口"时新窗口尚未入集合，`focus()` 落到了旧窗口上，niri 视口先跳回旧窗口工作区，新窗口随后映射到"当前活动工作区"（已是旧窗口所在工作区）
- `createWindow` 改为同步构造 BrowserWindow 并立即加入窗口集合，启动路径解析后置；函数返回窗口实例
- `second-instance` 处理器 await 新窗口后仅对新窗口操作（restore/已显示时补 focus），绝不触碰旧窗口；新窗口按 niri 规则开在当前工作区，无回跳
- 已用 `niri msg` 实机验证：新窗口落在当前工作区、视口不回跳、单实例共享后端保留

### 其他

- 版本号升至 `0.11.4`
- 变更全部通过 `tsc -b`、`tsc -p electron/tsconfig.json` 与 ESLint 验证；语言同步与确定时应用逻辑经双窗口 Electron 测试骨架（加载真实构建产物）端到端验证

## v0.11.5 — 设置弹窗新增关于区

### 关于区

- 设置弹窗底部新增「关于」区：显示应用版本号与 GitHub 项目链接
- 版本号来自主进程新增的 `app:get-version` IPC（`app.getVersion()`），加载失败时显示 `-`
- 新增 `shell:open-external` IPC：用系统默认浏览器打开外部链接，仅允许 http/https，防止任意 scheme 被打开
- 相关文案覆盖全部 12 种语言

### 其他

- 版本号升至 `0.11.5`

## v0.11.6 — MTP 手机 / PTP 相机支持（GVfs 会话设备）

### GVfs 会话设备枚举

- 手机（MTP/AFC）与相机（PTP）不走内核块设备层（`lsblk` / UDisks2 看不到），由 gvfs 栈在用户会话中管理，需要单独枚举
- 已挂载设备：枚举 gvfs FUSE 根目录（`/run/user/<uid>/gvfs`），用 `gvfs-info` 查显示名（手机/相机型号，失败回退解码后的 URI），从 URI 推导 USB 设备标识
- 未挂载卷：解析 `LC_ALL=C gio mount -l -i` 输出，按卷监视器类型归类（`GProxyVolumeMonitorMTP`/`Afc` → 手机，`GPhoto2` → 相机）
- 双源合并：gio 的 Mount 条目与 FUSE 条目按 URI 候选形式关联、互相补齐显示名与 deviceId——MTP 挂载点 URI 不含 USB 地址（如 `mtp:host=SAMSUNG_...`），必须靠 gio 关联补齐
- 陈旧条目剔除：deviceId 与已挂载卷重复的 gio 卷（Mount 行尚未更新）不再重复显示

### 挂载 / 卸载

- 新增 IPC：`system:get-gvfs-volumes` / `system:mount-gvfs`（`gio mount -d`）/ `system:unmount-gvfs`（`gio mount -u`）
- 挂载设备标识强制校验 `/dev/bus` 前缀（`INVALID_DEVICE`），结构化错误码：`TIMEOUT` / `NO_SUCH_DEVICE` / `INVALID_DEVICE`
- `mountGvfsRobust` 稳健挂载：处理 USB 总线地址漂移与自动挂载竞态——观察循环最多 3 次重试、超时后间隔拉长、同名卷换新地址重试、旧地址消失且仅剩一个同类卷时兜底直用
- 前端兜底：后端报失败后再轮询确认 gvfsd 后台是否实际已完成挂载，避免「实际成功但提示失败」

### 侧边栏集成

- 设备区与块设备合并展示：手机（`smartphone`）/ 相机（`photo_camera`）图标区分，已挂载显示挂载点，未挂载显示类别文案与挂载按钮
- 点击：已挂载直接进入目录；未挂载先刷新最新卷列表（处理总线地址漂移，侧边栏快照最长滞后约 3 秒），挂载成功后自动跳转挂载点
- 右键菜单：未挂载 → 挂载；已挂载 → 卸载
- 卸载时若当前标签页正停留于该挂载点（含子目录），自动跳回仪表盘，避免停留在已失效的 FUSE 目录
- 事件推送 `system:gvfs-changed` 广播所有窗口；inotify 监听 gvfs 根目录（即时感知挂载/卸载）+ 3 秒轮询兜底（未挂载卷插拔与根目录探测）

### 修复

- 虚拟路径（`app://dashboard`、`trash://`）导航时补记 `loadingPathRef`：修复从虚拟页导航回上次真实路径被导航守卫错误跳过的问题（例如从回收站点击设备回跳挂载点，视图停留在回收站）

### 其他

- 设备挂载/卸载相关提示文案覆盖全部 12 种语言
- 版本号升至 `0.11.6`

## v0.11.7 — 侧边栏拖放、固定目录与仪表盘固定

### 侧边栏拖放（移动/复制对话框）

- 同窗口把文件（夹）拖到侧边栏条目（位置/设备分区/MTP-PTP 卷）→ M3 移动/复制/取消对话框 → 复用完整落点管线（冲突处理 + 批量任务 + 回收站语义）
- 未挂载的设备/卷先挂载再落点（复用既有稳健挂载与进度 toast）；拖到回收站条目 = 移入回收站；同目录拦截提示
- 路由复用 TabBar 的文档级捕获监听 + `elementFromPoint` 模式（`data-sidebar-target`）；Wayland 合成 drop 兜底已接入 `nativeDragTracker`

### 侧边栏滚动

- 修复设备多时按钮溢出屏幕无滚动条：`.sidebar` 增 `min-height: 0`（flex `min-height: auto` 陷阱），原有 `overflow-y: auto` 生效
- 拖拽边缘自动滚动：光标贴近侧边栏上下边缘（64px）时 rAF 循环滚动，离边缘越近越快

### 侧边栏固定目录（Pin）

- 竖向顺序：位置 → 已固定目录（空时隐藏）→ 固定按钮 → 设备；`sidebar.pinned` 独立存储键 + 跨窗口同步
- 固定按钮：点击进入 armed 高亮状态，拖入恰好一个文件夹即固定；右键菜单「使用文件管理器选择」保留原选择器流程
- 文件/文件夹右键菜单新增「固定到侧边栏 / 从侧边栏取消固定」（目录）；固定项与 Place 路径相同时高亮让位固定项
- 修复：固定按钮与位置条目间距不一致；取消固定（×）按钮随名称漂移（label 增 `flex:1; min-width:0`，作用域限定）

### 仪表盘固定（右键菜单）

- 文件与文件夹右键菜单新增「固定到仪表盘 / 从仪表盘取消固定」（块设备除外），复用既有 `context_menu.pin/unpin` 文案
- `dashboard.pinned` 状态上提 App（同窗口 useLocalStorage 同键实例不同步），Dashboard 受控化；原「添加固定项」文件管理器选择流程与首次启动默认项播种不变

### 其他

- 新增 i18n 键（×12 语言）：`sidebar.pinned`、`sidebar.add_pin`、`sidebar.unpin`、`sidebar.already_pinned`、`sidebar.pin_via_file_manager`、`sidebar.pin_single_folder`、`context_menu.pin_sidebar`、`context_menu.unpin_sidebar`、`drop.target_unreadable`
- 版本号升至 `0.11.7`

## v0.11.8 — 仪表盘存储区重构与长名称溢出修复

### 仪表盘存储区重构

- 存储占用合并为单一「存储」区域（卡片），内部为**列表子区域**（M3 列表项），顺序固定：系统（/）→ 主页 → 已挂载外接设备（识别到追加尾部，拔出自动消失）
- 子区域显示：图标 + 标签 + 用量条 + used/total（设备含挂载点副标题，超长省略）；hover/焦点 M3 状态层，**点击跳转**到对应目录或设备挂载点（键盘可操作）
- 后端新增 `system:get-storage-usages(paths[])`：主进程 `fs.promises.statfs` 批量查询（单条失败跳过，无 shell 解析）；原 `getStorageUsage` 保留
- 外接设备枚举复用块设备树（递归收集已挂载分区）+ gvfs 卷；订阅 `devices-changed`/`gvfs-changed` 事件刷新，无 watcher 时 5 秒轮询兜底

### 主页存储占用设置

- 设置 → 行为新增「显示主页存储占用」开关（`settings.showHomeStorageUsage`），**默认关闭**：主页子区域仅作导航入口；开启后显示用量条与数字
- 持久化 + 跨窗口同步（与其他设置一致）；系统与设备子区域始终显示占用，不受影响

### 名称溢出修复（最近访问 / 固定项）

- 「最近访问」超长名称：UI 范围内截断结尾 `…`；开启滚动文本时自动滚动显示；路径列与图标不再被挤压
- 「固定项」名称：滚动文本关闭时保留换行、最多 3 行截断 `…`；开启时单行滚动显示

### 其他

- 主页卡片命名与各语言侧栏「主页」按钮一致（zh-CN 主页 / zh-TW 首頁 / ja ホーム / ru Главная 等）
- 新增 i18n 键（×12 语言）：`dashboard.storage`、`dashboard.home_storage`、`settings.show_home_storage`
- 版本号升至 `0.11.8`

## v0.11.9 — 终端面板重构与主题颜色系统

### 仪表盘存储区 i18n 修复

- 存储子区域标签（系统 / 主页）改为在状态中存 i18n 键、渲染时翻译，切换语言即时生效（此前文案固化在首屏语言）

### 内置终端面板重构（半自由窗口 + M3 标题栏）

- 面板抽取为 `TerminalPanel` 组件：左右撑满、底边固定，拖动标题栏调整高度（120px ~ 85% 视口，Pointer Capture），双击标题栏或重置按钮恢复默认 420px
- 每次呼出恢复默认高度；窗口缩放时自动钳制高度
- 标题栏 M3 化：surface-container 底色 + 阴影 + label-large 标题 + primary 图标，新增「重置大小」按钮
- 面板左上 24px 圆角：圆角露出的角落与文件浏览区同色，弱化深色终端与 Places 的直角衔接
- 新增 i18n 键（×12 语言）：`terminal.close`、`terminal.reset_size`、`terminal.drag_hint`

### 主题颜色系统（设置 → 外观 → 主题颜色）

- 一级入口：设置外观区「主题颜色」行（种子色圆点）→ 打开二级颜色设置对话框（内容宽度大于设置主对话框）
- 二级 `ThemeColorDialog`：M3 预览卡（随选择全局即时预览）+ 12 个 M3 预设色盘 + 三个特殊颜色卡；底部 取消（回滚快照）/ 应用（保存不关闭）/ 确定（保存并关闭）
- 特殊颜色卡：
  - 系统主题：读取 DMS `dms-colors.json` 全套 M3 角色生成；**暂禁用（显示「尚未支持」）**，结构保留待后续实现 DMS 对接
  - 壁纸取色：matugen 生成；探测链 DMS 配置 → niri config → gsettings → 用户壁纸目录，刻意排除 /usr/share 发行版默认壁纸
  - 自定义：三级对话框内置色盘
- 三级 `ColorPickerDialog`：自绘 M3 色盘（色相滑条 + 饱和度/明度方块 + hex 输入 + 预设种子色），Pointer Capture 拖拽
- 生成引擎（混合）：预设/自定义用 `@material/material-color-utilities`（HCT，支持 tonal-spot/vibrant/rainbow 等 9 种 scheme）；壁纸用 matugen CLI（临时模板目录输出深色/浅色全套 CSS 变量，无 TTY 环境补 `--source-color-index 0`）
- 输出统一注入 `<style id="app-theme">`：深色 `:root` + 浅色 `@media (prefers-color-scheme: light)`，并补 `--border-color` 别名
- 持久化 `settings.theme` 跨窗口同步；未配置时保留传统 matugen theme.css 加载
- 新 IPC：`theme:read-dms` / `theme:find-wallpaper` / `theme:gen-wallpaper`（路径白名单 + scheme 白名单校验）
- 新增 i18n 键约 30 个（×12 语言）

### 主题迭代修复

- 壁纸取色：探测失败 toast 引导手动选择；matugen 生成失败 toast 报错（不再静默回退）；「选择壁纸」独立按钮与「调色盘」并列
- 多对话框滚轮失效修复：全局 wheel 处理器改为放行「任一」打开的 md-dialog 内滚动（此前只检查 DOM 中第一个，二级/三级对话框滚轮被 preventDefault）
- 确定/应用后颜色回退修复：md-dialog 程序化关闭（open=false）会派发 close 事件、二次触发取消回滚，用 `confirmedRef` 区分「确定关闭」与「取消」，快照不再顶掉已应用颜色

### 背景统一

- 文件浏览区背景改用 `surface-container-low`，与 Places 同一原子色
- 标签条与文件浏览区同色，补上两者之间的接缝（标签页未下移）；未激活标签改为浅一级的 `surface-container` 保持胶囊轮廓
- `.main-content` 移除左上 24px 圆角：标签页顶部与 Places 顶部平齐
- `.sidebar` 移除 16px 圆角与上下 12px 留白：Places 背景贴边延伸到窗口顶部，圆角处漏出的旧深色（`--md-sys-color-background`）消失

### 其他

- 版本号升至 `0.11.9`

## v0.11.10 — 主题导入、右键菜单分组与多项修复

### 颜色设置迭代

- 新增「导入 matugen 主题」按钮（与调色盘/选择壁纸并列）：读取 `~/.config/matugen/theme.css` 即时预览，可经应用/确定持久化（`kind:'matugen'`）；文件缺失或为空时 toast 报错
- 删除一级设置中「个性化 → 导入 CSS」旧功能（无效功能下线）：SettingsDialog 移除该区块与 props，App 移除 customCssPath 状态、handleLoadCustomCss/handleImportCss 及启动时旧 CSS 注入
- i18n：删除 `settings.customization`/`custom_css`/`import_css` ×12，新增 `theme.import_matugen`/`theme.matugen_not_found` ×12

### 地址栏胶囊右键菜单分组

- 重新分组：第一组 = 主页 + 根目录 + 回收站；第二组 = 其他特殊目录（/dev、挂载设备）
- 软链接胶囊的「转到软链接目标」置于第一组组首；第二组为空时不渲染多余分隔线

### 实心图标修复

- `Icon` 的 `filled` 属性此前无效：@material/web 2.4.1 的 md-icon 不处理 filled 属性，可变字体 FILL 轴始终为 0
- `index.css` 新增 `md-icon[filled] { font-variation-settings: 'FILL' 1; }`，文件列表/设置/仪表盘等所有实心图标用法一并生效

### 双击重复打开修复

- 文件项同时存在两条打开路径：onClick 内的手动双击检测（500ms 阈值）与 onDoubleClick 事件，一次物理双击触发两次导航
- 移除 onDoubleClick 打开路径（Row.tsx 双行组件 + RowData 字段 + handleItemDoubleClick），保留 onClick 手动检测为唯一入口；慢速双击重命名、拖拽取消、框选逻辑不变

### fs:open 挂起修复（reply was never sent）

- 根因：`shell.openPath` 在 Linux/Wayland 上为 xdg-activation 令牌跑嵌套消息循环，合成器未及时应答（打开文件后立刻切换目录、焦点变化）时 promise 永不落定；ipcMain.handle 的回复通道（cppgc ReplyChannel）被 GC 兜底后以「reply was never sent」拒绝
- 修复：`fs:open` 改为直接 spawn `xdg-open`（detached + MM_NOTTTY），spawn/error 事件保证 promise 必落定，不再经 xdg-activation 嵌套循环

### 其他

- 版本号升至 `0.11.10`

## v0.11.12 — 仪表盘存储区设备子区域扩展（手动挂载分区）

### 设备子区域判定重构

- 收集规则从「已挂载外接设备」（`hotplug || rm || tran === 'usb'` 标志）改为「已挂载块设备分区 − 系统挂载点排除」：
  - 手动挂载的内部分区（如 Windows NTFS 分区挂到 `/mnt/windows`）此前因无外接标志被排除，现在正常显示占用信息并追加在 /home 之后
  - 外接 USB/SD 磁盘行为不变（已挂载即显示，拔出自动消失）
- 排除清单：系统挂载点（`/`、`/home`、`/boot`、`/efi`、`/usr`、`/var`、`/tmp`、`/opt`、`/srv`、`/etc`，含子路径前缀匹配）与 loop 设备（AppImage/snap 挂载噪音）；swap 本就不计入已挂载
- 设备图标按设备类型区分（USB `usb` / 可移动 `sd_card` / 加密 `encrypted` / 其余 `hard_drive`），不再一律 USB 图标
- 设备标签单行化（`label · fstype · size`）：不再复用侧边栏 tooltip 的多行 `getDeviceTitle`（含换行，列表显示错乱）

### 刷新兜底

- 仪表盘存储区**常开 5 秒轮询**（与 UDisks2 / GVfs 事件订阅并存，`refreshing` 标志去重）：手动 `mount` 命令不产生 UDisks2 接口增删事件，此前有 watcher 时仪表盘永远感知不到手动挂载，轮询兜底后最长 5 秒内出现
- MTP / PTP 手机相机链路不变（gvfs 卷挂载后照常追加）

### 仪表盘右键刷新菜单

- 仪表盘背景右键弹出 M3 菜单，内容只有「刷新」（复用 `context_menu.refresh` 文案，无新增 i18n）：立即重拉存储子区域（手动挂载后无需等 5 秒轮询）
- 实现：`.dashboard-container` 上 `onContextMenu`（preventDefault + 记录坐标）→ 复用 `ContextMenu` 组件；effect 内经 `refreshRef` 暴露 `refresh` 给菜单 action（不重建订阅）；与固定按钮菜单互斥（打开一个关闭另一个）
- 此前仪表盘页没有任何背景右键菜单（ExplorerTab 的背景菜单只挂在文件列表分支），无菜单冲突

### 设备弹出误报修复（分区已卸载仍提示「需要先卸载所有挂载的项目」）

- 根因：`system:eject-device` 弹出前预检读 `/proc/mounts`，但经 `getMountMap()` 走了 30 秒 TTL 缓存（供文件列表挂载富化复用）——卸载分区后立即弹出，缓存仍是卸载前的旧挂载表，随机误判 `PARTITIONS_MOUNTED`（是否复现取决于缓存最后填充时序）
- 修复：
  - `getMountMap(force = false)` 新增 force 参数：eject 预检用 `getMountMap(true)` 直读实时挂载表，绕过缓存
  - 新增 `invalidateMountMapCache()`：挂载/卸载/弹出成功后清空缓存，文件列表挂载徽标不再最长 30 秒显示陈旧挂载点
  - 分区归属匹配从 `source.startsWith(devicePath)` 收紧为「后缀 `p?`+数字」正则（覆盖 `sda1`/`nvme0n1p1`/`mmcblk0p1`，排除 `/dev/sdab` 对 `/dev/sda` 的误配）
  - 兜底：`udisksctl power-off` 失败且 stderr 命中 mount/busy 时同样归类 `PARTITIONS_MOUNTED`（预检通过但真实占用的竞态）
- 前端零改动，其余 `getMountMap` 调用者（fs.ts 挂载富化、get-mount-map IPC）行为不变

### 右键菜单关闭逻辑修复（面包屑/omnibar 菜单需点击两次才能关掉）

- 根因 1：`ContextMenu` 外部关闭只监听 document `click`（气泡）——右键与拖拽不产生 click 事件，旧菜单不关闭反而与文件右键菜单并存
- 根因 2：监听器注册依赖 `[onClose]`，而所有调用方传内联箭头函数（每次父组件重渲染身份变化）→ 离散事件（mousedown/click）中 React 同步重渲染赶在事件冒泡到 document 前摘掉监听器，本次点击/拖拽扑空，下一次不触发同步重渲染时才生效——表现为「要两次才能关掉」
- 修复：改监听 `mousedown` + `contextmenu`（任何鼠标按下立即关闭，右键先关旧菜单再开新菜单）；监听器一次性注册（deps `[]`），`onClose` 经 `onCloseRef` 取最新值；删除 `setTimeout(0)` 延迟注册（打开手势的 mousedown 先于组件挂载，无自关风险）
- 受益范围：文件/面包屑/omnibar/设备/仪表盘所有右键菜单统一生效

### 重命名输入框字体修复

- 根因：`FileList.css` 末尾第二个 `.file-rename-input` 块（网格视图重构时追加的极简下划线样式）用 `font: inherit` 简写，连带把 font-size 重置为继承值——父级链无显式字号，落到根默认 16px，而文件名标签 `.file-name` 是 14px，进入重命名时字体明显变大
- 修复：`font: inherit` 后补显式 `font-size: 14px`（保留家族/字重/行高继承），与标签一致

### 损坏图片显示 broken_image 图标

- 根因：缩略图 `<img>` 一直没有 `onError` 处理，`failedImages` 从未被填充，损坏图片一直显示浏览器原生的破图样式，回落分支永远不触发
- 修复：`<img>` 加 `onError` 上报路径 → 记入 `failedImages` → 重渲染后显示 Material Symbols `broken_image` 图标（列表/网格视图一致）；颜色用 `--md-sys-color-outline` 灰调（适配深浅主题，比硬编码 #e3e3e3 更合理）

### 右键菜单「缩成一团」修复（底部右键时高度减少、上方有空间）

- 根因：定位只采样一次——`useEffect` 读一次 `scrollHeight` 计算翻转与 `maxHeight`（依赖仅 `[x, y]`），且 `maxHeight` 从最终 `top` 反推；菜单内容在打开后异步增长（面包屑 symlinkInfo / 挂载表补条目等）后限高停留在旧值，底部右键时表现为小可滚动条（滚动本身正常）
- 修复：
  - `useEffect` → `useLayoutEffect`：绘制前完成测量定位，消除底部右键的首帧压缩闪现
  - `ResizeObserver` 监听菜单容器与内容列表：内容增删、字体加载、web component 布局变化触发重新测量（同值 bailout 防反馈环）
  - `maxHeight` 改为与定位同源计算（`min(内容高度, 视口剩余空间)`），不再从最终 `top` 反推
- 经 Electron 离屏测试复现并验证修复（真实 md-list-item，内容增长场景菜单完整展开）

- 版本号升至 `0.11.12`

## v0.11.13 — 无 matugen 环境的壁纸取色兜底

### 壁纸 / 自选图片取色 fallback

- 问题：壁纸取色与「选择壁纸」完全依赖 matugen CLI——未安装 matugen 的机器上 `theme:gen-wallpaper` spawn 失败（ENOENT），前端直接报 `theme.generate_failed`，无任何回退
- 约束：`@material/material-color-utilities` 是 ESM-only，主进程为 CJS（实测 TS 把动态 `import()` 编译成 `require()`，运行时 ERR_REQUIRE_ESM）；渲染进程 canvas 取色会因 `media://` 非标准协议而污染。因此把「图片 → 种子色」与「种子色 → CSS」拆到两侧
- 后端兜底：matugen 失败时用 `nativeImage` 解码图片 → 缩到 64×64 → `toBitmap()`（Electron 43 起 getBitmap 废弃）→ 16 级/通道直方图取色（跳过透明/近黑/近白/低饱和桶，频次×饱和度加权，全过滤退回频次最高桶），返回 `{ success: true, sourceColor, fallback: true }`；nativeImage 只可靠支持 PNG/JPEG，其余格式解码失败仍报错
- 前端两处（`ThemeColorDialog.applyWallpaper` 与 `ThemeService` case `'wallpaper'`）：`res.css` 存在照旧注入；否则用 `seedToCss(sourceColor, {scheme, contrast})` 生成整套 CSS（与预设/自定义同一 HCT 引擎）；`scheme-smart` 无 JS 对应，自动回退 tonal-spot
- 验证：`npx tsc -b`、`npm run lint`、`npm run build` 全部通过；Electron 实测解码+直方图取色（图标 → `#19b7f4`）

### A-Z 排序自然数修复

- 问题：名称排序用逐字符 `localeCompare`，多位数被拆开比较——`3` 排在 `23` 后面（正序应为 2 < 3 < 10 < 23）
- 修复：文件列表名称排序改用惰性单例 `Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })`（数字段按数值比较，大小写不敏感）；面包屑特殊挂载菜单的挂载点排序同样加 `{ numeric: true }`（`sda2` 正确排在 `sda10` 前）

- 版本号升至 `0.11.13`

## v0.11.14 — 仪表盘右键刷新菜单失效修复

### 右键菜单打开即被自己关闭的竞态

- 现象：仪表盘背景右键「刷新」菜单一闪即没，手动刷新功能失效
- 根因：上一轮 ContextMenu 重构移除了外部关闭监听器的 `setTimeout(0)` 延迟注册。打开手势（contextmenu）是离散事件，React 会在事件分发中途同步 flush 重渲染与被动 effect——监听器在同一个事件里挂上后，该事件继续冒泡到 document 时被自家监听器判为「点击外部」，菜单打开瞬间被关闭。其他右键入口（文件/面包屑/omnibar）都有 `e.stopPropagation()` 幸免，唯独仪表盘背景右键只调了 `preventDefault`
- 修复：
  - `ContextMenu`：外部关闭监听恢复延迟到下一次宏任务注册（cleanup 中 clearTimeout），打开手势不会自关
  - `Dashboard`：背景右键补 `e.stopPropagation()`，与其他右键入口保持一致（双保险）

### 列表模式 16px 重命名提示线被裁修复

- 现象：列表模式最小图标（16px）时，编辑文件名输入框底部的提示线（border-bottom）被行容器裁掉一半
- 根因：行高 `LIST_ROW_HEIGHT(16)=28px`（行内 24px），输入框 `font: inherit` 继承根行高 1.5 → 文字 21px + padding 4px + border 2px ≈ 27px > 24px，被 `.file-list-item` 的 `overflow: hidden` 裁掉底部
- 修复：`FileNameDisplay` 新增 `noHint` 属性（仅 `viewMode === 'list' && iconSize === 16` 时为 true），编辑框追加 `file-rename-input--no-hint` 类；CSS 加 `.file-rename-input--no-hint { border-bottom: none; }`——仅该组合隐藏提示线，其余尺寸/网格模式/其他样式不变

### 内置文件选择器（独立窗口）

- 程序内选择文件/文件夹不再依赖外部文件管理器：需要选择时由主进程开启独立选择器窗口（900×620 普通小窗，`parent` 关联发起窗口），选完把路径数组回传请求方并关窗
- 布局：左侧栏（Places + 固定目录 + 设备；无仪表盘入口、无固定按钮、无移除按钮、无拖放落点——`Sidebar` 新增 `variant='picker'` 变体）+ 主区（Omnibar + 文件浏览区）+ 底栏（取消 / 选择按钮，无有效选中时禁用）
- 选中语义：`file` 单选文件、`folder` 单选目录（双击进入目录）、`files` 框选/多选回传数组；双击文件 = 选中并立即确定；Enter 确定 / Esc 取消
- IPC：`picker:open`（invoke，返回 `Promise<string[] | null>`，窗口直接关闭视为取消）、`picker:get-config`（选择器窗口读自身配置）、`picker:resolve`（回传并关窗）；选择器窗口以 `index.html?mode=picker` 加载，`main.tsx` 据此渲染 `FilePickerRoot`（自带 DragProvider + ToastContainer + 应用已保存主题）
- 内部调用替换：仪表盘「固定文件/文件夹」与主题「选择壁纸」改走内置选择器；侧边栏「使用默认文件管理器选择」保留 GTK 对话框（用户显式选择了走系统文件管理器，语义如此）
- i18n：新增 `picker.title_file / title_folder / title_files / select / cancel / selected_count` × 12 语言
- 验证：`npx tsc -b`、`npm run lint`、`npm run build` 全部通过；Electron 端到端测试通过（真实构建 + 真实 preload：选择器 UI 渲染完整、resolvePicker 回传路径数组、直接关窗返回 null、标题 i18n 生效）
- 远期（未实施）：外部程序调用选择器、设为默认文件管理器——`picker:open` 已按「独立请求方」设计，届时加无请求者的入口即可

### 选择器迭代修复（主题同步、多选、固定按钮左键）

- 主题即时同步：选择器窗口此前只在挂载时读一次 `settings.theme`——改用 `useLocalStorage('settings.theme')` 订阅 storage 事件，主题设置保存后选择器立即重应用（与主窗口同构）
- 多选：`file` 模式此前强制单选且没有任何入口使用 `files` 模式——现在 `file`/`files` 都支持 ctrl 加选、shift 范围、框选多选并回传数组（`folder` 保持单选目录），调用方取首元素；Electron 端到端测试验证 ctrl+click 两个文件后点「选择」正确回传两条路径
- 固定按钮左键：由「armed 高亮（提示拖文件夹固定）」改为**打开内置选择器（文件夹模式）→ 选中即固定**；右键菜单保留「使用默认文件管理器选择」（GTK）；armed 状态机与 `.pin-armed` 样式移除（拖文件夹到按钮固定不受影响，`handleSidebarDrop` 的 pin 分支独立）

### 面包屑菜单统一、选择器回收站与框选修复

- 面包屑右键跳转菜单统一：所有胶囊（含回收站/特殊挂载胶囊）现在显示与「主页胶囊在主页时」完全一致的菜单——第一组 = 主页 + 根目录 + 回收站，第二组 = 设备目录（/dev）+ 特殊挂载；不再按当前胶囊动态增删条目（统一语义下「转到软链接目标」条目被移除，主页条目常驻第一组）
- 选择器回收站：选择器窗口「转到回收站」（面包屑菜单/Places）此前走 `listDir('trash://')` 报权限不足——`loadPath` 增加 `trash://` 分支走 `listTrash()`，回收站内容正常浏览
- 选择器框选修复：此前框选必须从空白处按下（网格/列表铺满时几乎没有起点，从条目按下只会选中第一个文件）——`FileList` 新增 `allowBoxFromItems`（条目上按下也能框选，单击/双击不受影响）与 `disableNativeDrag`（拦截 dragstart，条目上的拖动交还给框选，选择器不向外部拖文件）；框选起点判定移出 `useRubberBandSelection`（主窗口行为不变）
- 验证：Electron 端到端测试通过（从条目行上框选选中 18 个文件并回传、回收站导航正常、面包屑菜单各胶囊内容一致）

### 选择器列表模式垂直框选修复

- 现象：选择器窗口列表模式下框选无效——拖动橡皮筋框覆盖多行，只有第一个文件被选中（网格模式正常）
- 根因：`useRubberBandSelection` 的框选生效条件此前要求「水平与垂直跨度都 > 2px」（`cw > 2 && ch > 2`），而列表模式的拖动方向以垂直为主，水平跨度可始终为 0——垂直拖拽永远无法触发框选，松开后落回普通单击只选中按下处第一个文件；网格模式因需斜向覆盖多列，天然满足双轴条件，故表现正常
- 修复：条件改为「任一方向跨度 > 2px」即视为拖拽（`cw > 2 || ch > 2`），单击抖动（两轴均 ≤ 2px）仍不触发；橡皮筋框渲染条件同步放宽（`w > 0 || h > 0`）并给最小可见尺寸（4px），纯垂直拖动时框选反馈不再消失
- 验证：Electron 端到端测试通过（列表模式纯垂直拖动选中 6 个文件、网格/斜向框选、单击单选与空处取消均无回归）

### 固定功能二合一与多选

- 侧边栏固定按钮支持多选：内置选择器 `folder` 模式由强制单选放开为多选（此前 `handleSetSelected` 只取首个有效条目）；固定按钮一次框选/ctrl 多选多个目录，逐条 stat 校验后交给 App 去重 + 提示；右键 GTK 兜底仍为单目录（系统对话框限制，语义不变）
- 仪表盘「添加固定项」二合一：原来「固定文件 / 固定文件夹」两个菜单入口（GTK 选择器 openFile/openDirectory 互斥的遗留）合并为单一入口——点击「添加」直接打开内置选择器新 **`items` 混合模式**（文件与目录皆可选、支持框选多选、双击目录仍进入），选完批量固定
- `items` 模式：`FilePicker` 的 `isSelectable` 对混合模式放行文件与目录；主进程白名单 `VALID_MODES` 与 `electron.d.ts` 类型同步新增；标题新增 `picker.title_items`（12 语言）
- 仪表盘固定去重：`pinDashboardItem` 增加按路径去重，重复时 toast `dashboard.already_pinned`（12 语言）；移除废弃的 `dashboard.pin_folder / dashboard.pin_file` 键
- 验证：`npx tsc -b`、`npm run lint` 通过；Electron 端到端测试通过（侧边栏固定按钮多选固定 2 个目录、仪表盘单入口混合多选固定文件+目录、重复固定提示、右键固定到仪表盘去重）

### 第一批交互修复（功能栏精简、面包屑菜单、仪表盘本地化）

- 功能栏（NavigationRail）精简：移除与 Places 栏功能重合的「仪表盘」「主页」按钮（入口仍由侧边栏/面包屑/启动兜底承担）；「文件」按钮改为常亮（无论当前浏览路径）；「终端」在终端打开时与「文件」同时高亮；「设置」不做高亮；`labelToKey` 清理死映射
- 面包屑右键菜单：移除普通路径段胶囊的右键跳转菜单（`renderSegments` 普通分支不再挂 `onContextMenu`），仅特殊目录胶囊（主页/根目录/回收站/设备目录/特殊挂载）保留互相跳转菜单
- 特殊目录胶囊菜单统一「转到」前缀：`MountDisplayConfig` 新增 `goToKey`，特殊挂载菜单项（虚拟终端/内核信息/内核对象/临时目录）改用 `breadcrumbs.go_to_devpts/proc/sysfs/tmpfs` 新键（12 语言），与固定入口（转到主页/根/回收站/设备目录）语义一致
- 仪表盘本地化补全：`Storage/used/total/Loading stats.../Pinned/Recent/No recent files yet./Welcome back to your command center.` 8 处裸英文文案改用现有 `dashboard.*` 键；历史英文文案映射（`labelToKey`）收敛为仅固定项名称/问候语，其余文本直接作为 i18n 键解析
- 验证：`npx tsc -b`、`npm run lint` 通过；Electron 端到端测试通过（功能栏仅剩文件/终端/设置且文件常亮、普通路径段右键无菜单、特殊胶囊菜单全量「转到」前缀、仪表盘各文案按 zh-CN 正确显示）

### 主题实时同步、选择器排序控件与功能栏设置高亮

- 主题跨窗口实时同步：新增 `theme:preview` / `theme:preview-end` 广播 IPC（主进程循环 `getWindows()` 广播，preload 暴露 `previewTheme/endThemePreview/onThemePreview/onThemePreviewEnd`）；主题设置里选择预设/壁纸取色/调色盘确定/导入 matugen 后立即广播预览 CSS，所有窗口（含文件选择器）注入同一份 CSS——选择颜色后立刻同步，不再等到按「确定」；取消/关闭时广播 `theme:preview-end`，各窗口重新应用已保存主题回退
- 选择器排序/分组控件：排序逻辑抽为共享 `utils/fileSort.ts`（`sortFiles` + 自然排序 collator），按钮组抽为共享 `SortControls` 组件（主窗口 ExplorerTab 与选择器 picker-topbar 复用）；排序/分组偏好新增 `settings.sortBy / settings.sortOrder / settings.groupingEnabled` 持久化键并上提到 App（原来 ExplorerTab 私有 state 不持久化），选择器读写同一组键——任一侧调节，另一侧经 storage 事件立即跟随，与主窗口完全互相同步
- 功能栏高亮：设置对话框打开时「设置」高亮、文件/终端抑制高亮；关闭后恢复（文件常亮、终端打开时同时高亮）
- 验证：`npx tsc -b`、`npm run lint` 通过；Electron 端到端测试通过（选择预设后主窗口与选择器 CSS 即时一致、取消后双双回退已保存主题；主窗口按大小排序后选择器键值与列表顺序即时跟随、选择器切换分组主窗口即时跟随；设置打开/关闭时功能栏高亮切换正确）

### 主题预设选中状态与原子色显示修复

- 壁纸取色保存原子色：`ThemeColorDialog.applyWallpaper` 此前丢弃后端返回的 `sourceColor`——现在取色成功时把种子色存进草稿（`{ ...cfg, seed }`），「应用/确定」保存后 `settings.theme` 携带壁纸测算出的原子色；`ThemeConfig.seed` 字段说明同步更新
- 壁纸主题兜底：`ThemeService.applyTheme` 的 wallpaper 分支在重新取色整体失败（壁纸文件被移动/删除等）时，改用存储的种子色经 JS HCT 引擎生成主题，而非直接回退内置紫色
- 预设选中状态修正：调色盘（`ColorPickerDialog`）的预设 chip 此前按颜色相等高亮（自定义颜色恰好等于某预设种子时误显示选中）——移除该 `--selected` 逻辑与 CSS 规则；主题设置主网格保持按 `kind + presetId` 判定（壁纸/自定义时预设全不选中）
- 设置主页原子色显示：主题颜色入口行的色点默认背景由灰色 `outline-variant` 改为 `var(--md-sys-color-primary)`（无种子色的 matugen/system 来源跟随实际主题主色）；左侧调色盘图标保持原色不变，仅右侧色点显示种子色
- 验证：`npx tsc -b`、`npm run lint` 通过；Electron 端到端测试通过（壁纸取色保存 seed=#ff5500、设置页色点与图标显示该原子色、调色盘选 #6750A4 时主网格预设选中数为 0、保存的预设打开时正常选中、取消不影响已保存主题）

- 版本号升至 `0.11.14`


