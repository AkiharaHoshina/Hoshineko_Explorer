# AGENTS.md — Hoshineko File Manager

## Commands
| Command                  | What it does                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------- |
| `pnpm run dev`            | Start Vite dev server (port 5173)                                                             |
| `pnpm run electron:dev`   | Start Vite + wait-on port 5173 + build electron CJS + launch Electron with devtools           |
| `pnpm run build`          | `tsc -b && vite build && tsc -p electron/tsconfig.json`                                       |
| `pnpm run electron:build` | `pnpm run build` → `scripts/set-cjs.cjs` → `electron-builder` (outputs AppImage to `release/`) |
| `pnpm run lint`           | `eslint .` (flat config, ESLint v9)                                                           |
| `pnpm run e2e`            | `pnpm run build` → run every `scripts/e2e/*.test.cjs` via `pnpm exec electron` (needs a display) |
| `pnpm run test:plugins`   | `node --test`：插件 SDK 与 CLI 的单测/集成测试（不启 Electron）                              |

No `typecheck` script — run `pnpm exec tsc -b` or `pnpm exec tsc --noEmit` for type-checking.
E2E tests live in `scripts/e2e/`；插件 SDK/CLI 另有 `node --test`（`pnpm run test:plugins`，见「插件 SDK」条）。

- **版本号规则（2026-12 起）**：每个功能/修复改动完成后、**提交前**把 `package.json` 的 patch
  版本 +1（例：`5.2.1000` → `5.2.1001`），并在 `docs/latest-updates.md` 顶部加同版本条目；
  AppImage 产物名随版本变化。同一提交只升一次；多个小修合并进同一条目，不要连跳多版。
- **测试阶段与关于页展示（2026-12 起，v5.2.1029）**：测试阶段代号为 `rebasic`；关于页
  「测试阶段」显示 `rebasic`，「版本」显示 `rebasic(<package patch>)`（例：`5.2.1029` →
  `rebasic(1029)`）。包版本、AppImage 名、单实例预检与更新比较仍使用数字版本，展示转换只在
  `AboutSettings`。

- **包管理器是 pnpm（v4.0.1000 起）**：`pnpm-lock.yaml` 是唯一锁文件，`package.json` 带
  `packageManager` 固定 pnpm（当前 12.24.0，`corepack up` 升级会连 `+sha512` 一起写）。
  不要再生成 `package-lock.json`、也不要用 `npm install` / `npx`——
  两种布局混用会让 `node_modules` 半坏（本轮迁移前正是该状态）。
- **pnpm 12 构建脚本审批**：`pnpm-workspace.yaml` 的 `allowBuilds` 必须保留 `esbuild: true`、
  `node-pty: true`（否则 Vite 构建缺 esbuild 二进制、终端原生模块不编译）、`electron: true`；
  `electron-winstaller: false`、`usocket: false` 为显式拒绝。**pnpm 12 起非 registry 类配置
  （含 `nodeLinker`）不再读 `.npmrc`**，必须写进 `pnpm-workspace.yaml`
  （`pnpm config get node-linker` 应回显 `hoisted`；改完看不到就是写错位置）。
- **镜像配置只走环境变量**：`.npmrc` 的自定义键会告警/废弃——`ELECTRON_MIRROR`、
  `ELECTRON_BUILDER_BINARIES_MIRROR` 通过环境变量传入（见 `.npmrc` 注释），不要再写回配置文件。
- **Electron 二进制懒下载**：`pnpm install` 后 `node_modules/electron/dist` 可能还不存在
  （electron 43 没有 postinstall 阶段），先跑一次 `pnpm exec electron --version` 预热再跑 e2e。
  `node-pty` 1.2 用 N-API 预编译产物，Electron 进程内可直接 require
  （验证：`ELECTRON_RUN_AS_NODE=1 pnpm exec electron -e "require('node-pty')"`）。

## e2e 测试（scripts/e2e/）

- **跑全量 e2e 必须同时开一个看护定时任务**（`automation.create`，每 3 分钟检查进程与 summary 日志，跑完自动汇总/提交并自删）——不要在会话里 sleep 轮询，也不要等用户来问进度。
- 运行：`pnpm run e2e`（先 build 保证测最新产物）；单跑：`pnpm exec electron scripts/e2e/<name>.test.cjs`。
- 单条迭代：`pnpm exec electron scripts/e2e/<file>.test.cjs --only <子串>`（也支持 `HOSHINEKO_E2E_ONLY`）——未命中的 `h.run` 直接跳过。
- 用例失败会**自动留证据**：截图写到 `${HOSHINEKO_E2E_ARTIFACTS:-/tmp/opencode/artifacts}/`，并按「屏幕状态」快照输出视图/列表条数/AutoSizer/对话框/焦点/路径/rAF 是否流动——先看这两样再决定要不要复现。
- **服务模式真实建窗不用 root 也能测**（e2e `127-service-picker-injection`）：沙箱 `XDG_CONFIG_HOME` 起真实 `electron . --portal`，直接调 impl 后端（`org.freedesktop.impl.portal.desktop.hoshineko`）的 `FileChooser.OpenFile`，CDP 查选择器渲染——不经过 xdg-desktop-portal 前端、不写系统文件、不需要 pkexec。注意开发模式 app name 来自 package.json `name`（userData = `$XDG_CONFIG_HOME/hoshineko-fm`），配置目录仍是 `HoshinekoFM`，快照要写到真实 userData。
- **无头跑法（不占桌面、不依赖 Xorg、不需 root）**：
  ```bash
  pnpm run e2e:headless                            # 全量（先 build）
  bash scripts/e2e/run-headless.sh /tmp/opencode/e2e.log scripts/e2e/<name>.test.cjs  # 指定用例
  ```
  runner 负责：每次唯一的 display 名、起停 mutter、单用例超时/重试、会话环境快照与恢复、按失败数返回退出码。
  **无头 mutter 本身会污染会话**：它启动时调用 `set_gnome_env("WAYLAND_DISPLAY", ...)`，没有 gnome-session 时经 D-Bus 写进真实 `systemd --user`，导致所有 `DBusActivatable=true` 的应用（Telegram 等）启动即崩。所以必须走 runner（mutter 就绪后立即写回快照），不要自己在交互 shell 里裸 `export WAYLAND_DISPLAY=...` 跑测试；全量环境导入（`--all`、不带变量名的 `import-environment`）同样禁止。
  **不要用 Xvfb**（要装包、本质是 X11）与 Electron 自带 `--ozone-platform=headless`（本机 SIGSEGV）。细节与实测证据见 `docs/e2e无头运行与可靠性方案.md`。
- 无头三坑（`mutter --headless` 实测）：
  - **虚拟显示器尺寸必须大于窗口默认尺寸**（用 `1920x1080`）：与窗口同为 1400×900 时窗口启动即被判「已最大化」。
  - **`minimize()`/`restore()` 之后该窗口 compositor 停止出帧**（`setTimeout` 正常、rAF/ResizeObserver 静默 → AutoSizer 测 0 → 列表空白）。harness 建窗与每次 `did-finish-load` 自动 `pumpFrames`；被最小化过的窗口靠「换窗口」而不是指望踢帧（先建后关，否则进程静默退出）。
  - **新窗口首屏是「空壳 → 再建标签页」**（约 1.5s），建窗后立即断言会踩空。
- 架构：`harness.cjs` 加载真实 `dist/index.html` + 真实 `dist-electron/preload.js`，用 `sendInputEvent` 模拟输入、`executeJavaScript` 断言；**不 import `electron/main.ts`**——harness 里的 scheme 注册、preview 协议、`app:get-startup-path`/`picker:get-config`/`fs:watch-dir` 等是 main.ts 顶层注册的**手工副本**，改 main.ts 时必须同步更新 harness（注释已互相指向）。**例外**：D-Bus 服务后端（portal FileChooser / FileManager1）已抽成 `electron/backends.ts` 共享模块（`registerServiceBackends`）、启动器条目创建抽成 `electron/launcherEntry.ts` 共享模块——main.ts 与 harness 走同一条接线，无手工副本，改坏注册接线 e2e 直接失败（harness 侧仅环境路径不同：沙箱目录 + `HOSHINEKO_E2E_DESKTOP_DIR`/`HOSHINEKO_E2E_APPMENU_DIR`/`HOSHINEKO_E2E_LAUNCHER_EXEC`/`HOSHINEKO_E2E_LAUNCHER_APPIMAGE` 环境变量覆盖）。
- 最常踩的十条（完整 119 条见 `docs/e2e坑点手册.md`，写新用例前先搜一遍）：
  - **不要用「某个类不存在」当视图信号**（v4.0.1000 设置页面化踩中）：设置页不渲染
    `.file-preview-panel`，`!document.querySelector('.file-preview-panel')` 在设置页上恒为真；
    点 Places 之后要等 `[data-kb-zone="files"]` **且** `!document.querySelector('.settings-page')`。
  - **同名类名多实例**：`.settings-titlebar-switch-area` 同时用于「黑暗主题」与「显示标题栏」
    两个三态开关 → 用 `[data-settings-row="display-show-title-bar"]` 限定；同理设置控件优先按
    `data-settings-row` 定位，别用 `.settings-select--compact` 这类通用类。
  - **`topbar-up` 分区 ≠ 返回上级按钮**：v3.0.1040 起「撤回」按钮占用同一分区；断言
    「不能返回上级」要看 `arrow_upward` 按钮的 `disabled`，不能断言分区不存在。
  - **回收站空词搜索**：结果行直接持焦，`zoneOf` 返回 `file-item` 而不是 `files`——
    「文件区/结果区」判定用集合，别只认 `files`。
  - **焦点跟踪可能差一拍**：`focusNextKeyboardZone` 的「先落到当前分区」分支会把焦点放回原处；
    键盘用例允许一次自愈，但必须断言「最终没有停在原地」。
  - **对话框列表条目高度可变**（长应用名换行 48→56px）：滚动增量按**聚焦条目实际高度**断言，
    不要用首行步距；采样前等滚动落定（平滑滚动期间固定 sleep 会读到动画中间值）。
  - **无 matugen 的机器**：壁纸取色走位图回落，透明 1×1 PNG 的像素全被 `alpha < 128` 跳过
    → 取色失败；用 `harness.PNG_1PX_OPAQUE_BASE64`。
  - **React 受控输入**：直接 `el.value =` 不触发 onChange，须用 prototype value setter + `input` 事件（`setReactInput`；md-* 文本域穿透 shadow root 找 input）。
  - **真实坐标点击 / 地址栏提交 / 子进程 stdout 都是异步的**：点击类偶发失手要重试
    （软件渲染下 `elementFromPoint` 也不可靠）；管道日志断言前要轮询等待（e2e 14/58/113）。
  - **设置分类会随版本合并**：对象面板设置已并入 `settings://navigation`（v3.0.1007）；
    改设置页布局/分类时同步搜索索引与这些 e2e。

## Architecture
- **Frontend**: `src/main.tsx` → `App.tsx`, React 19 + Vite, ESM
- **UI package**: `packages/ui` = `@akiharahoshina/hoshineko-explorer-ui`（工作区包，`workspace:*` 装到 devDependencies）。A0 基础组件（`md/` 38 个 @material/web 包装 + Button/IconButton/Icon/Dialog/ContextMenu/MarqueeText/Sparkline/FileListSkeleton）与其 CSS、主题默认值、Shadow DOM 基础层都在这里；宿主只 import、**不复制**。exports 同时给根 barrel 与子路径（`…/md`、`…/dialog`、`…/shadow`、`…/theme.css`）。改这个包必须跑 `pnpm run build` + `pnpm run lint` + e2e（类名被 110+ 套断言锁定）。
- **UI framework**: `@material/web` (Lit-based Material 3 web components) — all web components registered in `src/material-web.ts` (imported before App)
- **Backend**: `electron/main.ts`, `electron/preload.ts`, `electron/pty.ts`, `electron/handlers/{fs,system,window}.ts` — compiled to `dist-electron/` as **CommonJS** (`electron/tsconfig.json` sets `"module": "commonjs"`)
- **后端总线名冲突诊断**: 两个 D-Bus 后端对象暴露只读 `Version` 属性（`electron/handlers/backendInfo.ts` 定义常量与探测函数）；注册名失败时 main.ts 经 `startBackendConflictQuery` 探测占名者版本（旧版常驻/僵尸占名/无版本），渲染进程经 `system:get-backend-conflicts` 取报告在设置页与启动弹窗（带遮罩 AlertDialog）提示。
- **portal 版本检查**: `system:get-portal-runtime-info`（system.ts）聚合版本文件对比、集成状态、后端注册结果（backends.ts `getLastBackendRegistration`）与冲突报告——启动版本弹窗与开发详情共用（见「已知坑点」）。
- **IPC bridge**: `preload.ts` exposes `window.electron` via `contextBridge`; types in `src/types/electron.d.ts`
- **Services**: `FileSystemService`, `ThemeService` live in `src/services/`
- **Terminal**: `node-pty` spawned via `electron/pty.ts`; frontend communicates via `window.electron.ptySpawn/ptyWrite/ptyOnData/ptyOnExit`
- **No routing**: Tab/explorer state managed in `App.tsx` via `useState`; no React Router

## Commands order for production build
`pnpm run build` runs: `tsc -b` (frontend, project references) → `vite build` → `tsc -p electron/tsconfig.json` (electron CJS).
`electron:build` additionally runs `scripts/set-cjs.cjs` (writes `dist-electron/package.json` with `{"type":"commonjs"}`) then `electron-builder`.

## Key quirks
- **Electron tsconfig is separate**: `electron/tsconfig.json` uses CommonJS, outputs to `dist-electron/`. Do not use `verbatimModuleSyntax` there.
- **`scripts/set-cjs.cjs` is required**: Without it, Electron errors on `import` statements because the compiled electron JS uses `import` syntax but Electron's main process needs CJS.
- **Custom `media://` protocol**: Registered in `electron/main.ts` for serving file thumbnails (including generated thumbnails) via `net.fetch`. Paths are served as `media://<absolute-path>`.
- **`vite.config.ts` uses `base: './'`**: Required for Electron `file://` loading of production builds (otherwise asset paths break).
- **`vite.config.ts` excludes `react-window` and `react-virtualized-auto-sizer`** from dependency optimization.
- **File operations use Linux system commands**: `du -sb`, `find`, `unzip`, `tar`, `lsblk`, `df`, `xdg-mime`, `grep`. Not portable to macOS/Windows.
- **UDISKS2 device monitoring**: `setupUdisks2Monitor` in `electron/handlers/system.ts` listens for device add/remove via D-Bus; only works on Linux.
- **Dynamic theming**: reads `~/.config/matugen/theme.css` at startup via `theme:get-css` IPC.
- **Product name**: "HoshinekoFM" (`productName` in `package.json`); the npm package `name` is `hoshineko-fm`, overridden at runtime via `app.setName('HoshinekoFM')` (userData old path is written back first, see `electron/main.ts`).
- **Single-instance lock**: GUI mode holds it (second launch opens a new window). Service mode (`--portal` / `--filemanager1`) skips it — arbitration is purely D-Bus name based; registration failure exits non-zero (so dbus activation reports failure instead of hijacking via an old resident).
- **Service-mode userData isolation**: `--portal`/`--filemanager1` residents redirect `userData` to `<userData>-service` (see `electron/main.ts`). Rationale: if a resident shares the GUI profile, its picker windows open the GUI's Local Storage LevelDB and hold the lock — the GUI's storage commits then fail silently and the resident's stale snapshot can overwrite the DB on exit, wiping settings/pins/recent files after a restart. Therefore picker windows in service mode use default settings (no shared prefs/clipboard). Never remove the isolation.
- **System integration scripts** (`scripts/system-integration/install.sh` / `uninstall.sh`) kill stale service-mode residents: preferred path resolves the session-bus name owner PID via `busctl --user status` (works for renamed AppImages / non-standard paths) and kills TERM → 5s wait → KILL with exit verification; owner that is NOT service-form (no `--portal`/`--filemanager1` in `/proc/<pid>/cmdline`, e.g. a running GUI) is never killed — only a warning is printed; cmdline `pkill -f 'HoshinekoFM.*--portal'` pattern remains as fallback (covers other-session strays / no-busctl envs) with the same escalation. **busctl 对无主名字以非零退出**（dbus-broker 报 Failed to get credentials: No such device or address）——`bus_owner_pid` 末行必须 `|| true` 吞掉（set -o pipefail + 命令替换 `pid="$(bus_owner_pid …)"` + set -e 会把整个安装流程炸掉：曾致「版本更新后一键重装失败、重试永远停在 [user] 清理 portal/FileManager1 常驻进程」）；`kill_pid_escalate` 用 `proc_dead`（kill -0 失败**或** /proc/pid/status State=Z 僵尸）判死——僵尸 SIGKILL 无效，父进程未收割时会误报「仍存活」导致安装失败。e2e/sandbox runs must set `HOSHINEKO_SKIP_SERVICE_KILL=1` or they would kill real session services；**例外**：e2e 48 不设跳过，改为 PATH 影子化假 busctl/systemctl/pkill/pgrep/xdg-mime + 沙箱 HOME/USER_BIN 测真实 kill 路径（无主名字回归 + 假常驻 `bash -c "exec -a 'HoshinekoFM --portal' sleep 300"` 击杀验证——spawnSync 阻塞期父进程不收割、被杀进程成僵尸，断言按 State=Z 判死）。
- **Integration change re-registration**: `registerSystemHandlers` takes a second optional callback `onIntegrationChanged` — main.ts passes `reRegisterBackends` (same as session-bus-restart path: reset conflict cache + re-register) so after install/uninstall/reinstall success the running window immediately takes over the D-Bus names (no restart needed). The re-register path relies on `setupPortalFileChooser`/`setupFileManager1` treating "name owned by this process's other connection" (EXISTS reply + GetConnectionUnixProcessID == process.pid) as success, avoiding spurious conflict reports. e2e harness calls `registerSystemHandlers()` without callbacks — unaffected.
- **CSS only**: no CSS-in-JS or CSS modules — plain `.css` files in same directory as component, imported in component file.
- **Monorepo workspace**: 仓库根即宿主（`package.json` `"private": true`），内部包放 `packages/*`；`pnpm-workspace.yaml` 同时承载 `packages`、`nodeLinker: hoisted` 与 `allowBuilds`。唯一锁文件是 `pnpm-lock.yaml`。
- **高 OS 缩放下 1px 边框宽度（上游 Chromium，已知问题不修复）**：Chromium 自己处理 hidpi/分数缩放，但边框宽度按缩放 float **取整**——scale 1.75/1.98（<2）时 1px 边框仍按 1.0 渲染同宽，不随缩放变粗（用户已实测证实；Electron 42/43 均复现，非本项目代码问题）。勿再为「高缩放下边框偏细」降级 Electron 或尝试修复，维持最新版，见 `docs/进度.md` §二。

## UI 包（packages/ui）
- **发布物是源码**：`exports` 直接指向 `src/*.tsx|ts`（Vite 消费，宿主与自己都按源码编译）。
  将来要发 npm 时再加构建产物与 `.d.ts`；当前 `pnpm-lock` 依赖不随包版本走。
- **三件样式产物必须一起给，缺一就「样式丢了」**：
  1. `theme.css`（选择器是 `:root, :host`）——`:root` 在 shadow 树里不匹配任何元素，
     只用 `:root` 会让整份主题静默失效（组件 CSS 对 `--md-sys-color-*` 零 fallback）。
  2. `uiBaseStyles` / `uiBaseCssText`（`shadow.ts`）——含 `md-icon { --md-icon-font }`、
     `md-icon[filled]`、`::-webkit-scrollbar`、`@keyframes fadeIn`、`:host` 基础排版。
     **少了 md-icon 两条，图标会显示成 `folder` / `account_tree` 字面文字**。
  3. `typescaleStyleSheet`——`document.adoptedStyleSheets` 不进 shadow 树，
     插件 shadow 里的 `md-*` 宿主元素要自己 adopt 一份。
- 挂载顺序：`shadow.adoptedStyleSheets = [themeSheet, uiBaseStyles, typescaleStyleSheet, pluginSheet]`。
- `@font-face` 是 document 级，shadow 内可直接引用，不用重复放。
- `color-scheme` / `--md-sys-color-*` 是继承，会穿 shadow；但跨 document（WebContentsView）
  不继承——插件 `mount()` 必须恒注入 tokens（见 `docs/插件体系可行性报告.md` §5.2）。
- **图标字体是子集**（`src/index.css` 的 `@font-face` + `scripts/subset-icons.py`，约 200 个）；
  插件写未收录图标名会显示字面文字，且字体 fallback 救不了（子集含字母但缺连字）。
  插件 `manifest.contributes.*.icon` 需在允许表内（安装期校验待实现；方案见 `docs/插件工具链设计.md` §7.4/§九）。
- **不要给插件容器加 `transform` / `filter` / `backdrop-filter` / `contain: paint|layout`**：
  `ContextMenu` 是 `position: fixed` 内联渲染，会被改变包含块或裁剪。
- 模块顶层即注册自定义元素（`@material/web` 的 `@customElement`）→ **import 就需要 DOM**，Node/SSR 不可；
  `@material/web` 的 `customElements.define` 无 get 守卫，**插件自己打包一份 = 白屏**。
- 主题默认值与 `--hoshineko-*`（places/content/tabstrip）都定义在包内 `theme.css`，
  宿主 `src/index.css` 只 `@import`，**不要再在宿主里重复定义**（单源）。

- **关于页横幅按主题切换（v5.2.1015）**：`SettingsCategoryPages` 用 `<picture>` + `<source media="(prefers-color-scheme: dark)">` 选择 `assets/banner_dark.png` / `banner_light.png`；`prefers-color-scheme` 由 `nativeTheme.themeSource` 驱动，跟随系统/强制明暗都会即时切换，不要改成 JS 读 `settings.darkMode`（null=跟随系统时还要重复检测）。横幅真实尺寸 1063×250，`width/height` 必须同步以防 CLS；e2e 04 守护。

## Style conventions
- **Indentation**: ESLint enforces 2-space indent (`indent: ['error', 2]`)
- **Imports**: React imports use `import { ... } from 'react'` pattern.
- **TypeScript frontend**: `verbatimModuleSyntax: true` in `tsconfig.app.json` — use `import type` for type-only imports.
- **`noUnusedLocals` / `noUnusedParameters`**: both enabled in frontend tsconfig — unused vars/params cause compile errors.
- **CSS**: flat `.css` files in same directory as component, imported in component file.
- **Web Components**: Material 3 UI uses `@material/web` custom elements (e.g., `<md-filled-button>`, `<md-dialog>`). Import any new component in `src/material-web.ts`.

## 主题 / 标签页 / Portal / Places（摘要，细节见文档）

- **主题与标签页配色（v3.0.1003 / v3.0.1015+）**：内容区与选中标签页共用 `--hoshineko-content-bg`（`surface-container-low`），标签条与 Places 共用 `--hoshineko-tabstrip-bg`（`surface-container-high`）；圆角统一 `--tab-radius: 12px`；标签条无分割线、未选中态无轮廓、滚动条隐藏但滚轮横向滚动。主题改版后 `settings://display/theme` 子页已删除，主题并入显示页。骄傲主题是**侧边栏旗标 + 随机容器色**（不是整页主题）。
  → 完整规则（含旗标几何、遮罩白名单、取色时机、三条硬教训）见 `docs/实现约定与历史坑点.md` §Chrome 风格标签页。
- **Portal 选路（v3.0.1004+）**：xdg-desktop-portal 对每个桌面名先读 `~/.config/xdg-desktop-portal/<desktop>-portals.conf`，只写通用 `portals.conf` 会失效；安装脚本需复制系统级配置到用户级再插 preferred；`.portal` 不写 `UseIn`；状态检测必须扫所有 `*-portals.conf`；重启前 `reset-failed`；覆盖安装必须原子替换（O_TRUNC 会 SIGBUS）；冷激活靠 `portal-bridge.cjs` 持名破环（`.service` 不要直接 Exec Electron）。
  → 诊断口诀、启动期环实测、拖拽文件行为设置、光滑滚轮翻页、D-Bus 注册顺序见 `docs/实现约定与历史坑点.md` §Portal 选路。
- **FileManager1 归属（v3.0.1007+）**：装 Dux Files 等同类应用后会被抢走冷激活——一键安装额外写**用户级** `~/.local/share/dbus-1/services/org.freedesktop.FileManager1.service`（`XDG_DATA_HOME` 优先）。现任持有者未请求 `ALLOW_REPLACEMENT` 时无法抢走。
  → 诊断命令见 `docs/实现约定与历史坑点.md` §FileManager1 归属。
- **Places 分页 / 收起态 / 主题色标签**：展开态按高度分页（常量 `ROW_H/COLLAPSED_ROW_H/ROW_GAP/SECTION_TITLE_H/DEVICE_HEADER_H`，改 CSS 行高必须同步）；全部页常驻 DOM（非当前页 `display:none`，坐标点击前先切页）；收起态只显示图标轨道且恢复纵向滚动；头部按钮是**原生 `<button>`**（md 组件的焦点环会被裁）；拖放高亮语义三档（文件/文件夹/固定项排序）。
  → 分页常量、翻页手势阈值、Tab 序列、自动翻页、圆点交互见 `docs/实现约定与历史坑点.md` §Places 分页与图标轨道 / §Places 收起态滚动与焦点框。
- **设置分类导航合并（v3.0.1007+）**：`dashboard` → `navigation`，对象面板与内建终端两个分类并入；旧路径经 `LEGACY_CAT_ALIASES` 自动归一；新增/改名设置项必须同步 `settingsSearchIndex`（卡片计数由索引派生）。
  → 见 `docs/实现约定与历史坑点.md` §设置分类：导航合并。
- **选择器/保存器同步规则（服务模式）**：主窗口的个性化设置写配置（`config.json` / `state.json`）→ 常驻进程配置监听重载 → `derivePickerInjection` 派生注入 + 广播 `picker:*-changed`（v0 步 6d 起 4 份快照已删除）；harness 注入/广播直接调用编译产物 `config/pickerInjection.js`，**不再有手工副本**。
- **配置 checksum 必须覆盖写入文件后的 JSON 形态（v5.1.1001 修复）**：旧 `computeChecksum` 直接对内存值 `canonicalize`，`Date` 被当成 `{}`；而落盘后变成 ISO 字符串 → 下次启动 checksum 永远不一致，`state.json` 被隔离、回落备份，`dashboard.recent` 等重启丢失。现先做 `JSON.parse(JSON.stringify(values))` 再规范化，并在信封写 `checksumVersion: 2`；加载时兼容无该字段的旧文件（legacy 计算把 `mtime` 字符串还原为 `{}`）。**新增含 Date/非 JSON 值的配置键时优先转成字符串再写入**；e2e 120 TC-34/35 守护。
- **插件工具链 P0-A（契约+接线+门控已完成；生成器待做）**：公开契约在 `contracts/`（`manifest.schema.json`、`protocol.json`、`methods.json`、`fixtures/`，标 DRAFT），类型包在 `packages/plugin-api`（`manifest`/`protocol`/`ui` 子路径，`private`、源码消费）。`PluginView` 已改用公开 `PluginUiApi`（边界 `unknown`→`Json` 窄化）。门控：`electron/plugins/compat.ts` 轻量 semver（无依赖）校验 `apiVersion` 与 `engines.hoshineko`；**安装不兼容直接拒绝**，启用/启动不兼容置 `status: 'incompatible'` 且不 spawn，`engines` 缺失放行（仅警告）；e2e 132 守护。生成器、跨语言 fixtures 测试仍属后续。详见 `docs/插件工具链设计.md`。
- **插件 SDK（P0-B，`packages/plugin-sdk-node`）**：后端 SDK 把 UDS/4B 帧/token 握手/心跳/`host/*`/UI 直连封装成 `createServer({ methods, uiMethods, onActivate, onFileChanged })`；`@hoshineko/plugin-sdk-node/testing` 提供不启 Electron 的假宿主（`createTestHost`，含启动失败限时收尾与 `dropConnection()`）。**后端入口必须自包含**（安装包不带 `node_modules`）——用 esbuild/CLI 打包 SDK，不要依赖宿主仓库的 `node_modules`。生命周期：`plugin/shutdown` / SIGTERM / 宿主断连共用一条**有界停机路径**（`shutdownTimeoutMs` 默认 2s），启动失败会结算 `ready`/`closed` 且实例不可重启；UI 直连只有认证成功后才进入 `emitDirect` 广播集合（未认证连接有 10s 期限）。测试用 `node --test`（`pnpm run test:plugins`，其中 `test:plugins-host` 会先编译 Electron 侧再跑 `scripts/tests/*.test.mjs` 的归档/安装单测）。
- **插件 CLI（P0-B，`packages/plugin-cli`）**：`hoshineko-plugin create/build/pack/doctor`；入口映射在 `hoshineko.config.mjs`（纯 JS 对象），构建后改写 manifest 入口为 `ui/<view>/index.js`（可带 `chunks/`）与 `backend/index.mjs`。UI 用 esbuild **code splitting + 动态 import 作者模块**：`react`/`react-dom/client`/`react/jsx-runtime` 绑定到宿主 `api.React`/`api.createRoot`，作者模块在 runtime 注入后才求值（模块级 `createContext`/`memo` 可用；`mount` 与 default 组件两种 ABI 都支持）；`@material/web`/`lit`/UI 包/CSS import 直接构建失败。**输出安全**：`--out` 不能是项目根/祖先，覆盖需空目录或带 `.hoshineko-build.json` marker，临时目录唯一 + 旧产物备份/回滚，产物禁止符号链接；`pack` 归一权限（644/755）+ 固定 mtime + `zip -X` + 条目集合精确校验 + `integrity.json`/`.sha256`（marker 不进包），同一工具链内 hash 可复现。已用「空目录 create → build → 真实宿主（模块级 React API + default-only + 后端 RPC）」验证。
- **插件 v1.5（v5.2.1000+，e2e 131）**：`manifest.backend.kind` 支持 `native`（直接 spawn，安装/启动校验 X_OK）；`host/fs.watch|fs.unwatch` 需 `fs.read`（代码同时接受 `fs.watch`，文档口径以 `fs.read` 为准），非递归，变更以 `event/fileChanged` 下发；`plugin/ui.message` → `plugin:ui-message` → `api.backend.onMessage`；插件可自行监听 `HOSHINEKO_PLUGIN_UI_SOCKET`（token=`HOSHINEKO_PLUGIN_UI_TOKEN`），preload `pluginsOpenDirect(id)` 经 UDS 直连并暴露 `api.backend.openDirect()`（不走主进程 RPC，未监听则 reject）。直连/原生均为插件可选能力，停止时宿主清理残留 socket 与 watcher。
- **插件 P0-C 严格安装（v5.2.1005+，e2e 133）**：安装（目录与 zip）由 `electron/plugins/{archive,install}.ts` 统一处理，**不再调用 `unzip`**——自研解析中央目录，写盘前校验路径/类型/大小/数量（限额：包 50 MiB、总量 200 MiB、单文件 100 MiB、10000 条目、深度 32、manifest 256 KiB、120s 超时），解压按真实写出字节计数并校验 CRC32/SHA-256。拒绝 zip64/加密/分卷/符号链接/特殊文件/setuid/`..`/绝对路径/反斜杠/控制字符/重复路径/文件目录同名；`integrity.json` 存在时校验哈希、权限与文件集合（缺失只告警）。manifest 安装期严格校验（贡献点 id 唯一、图标格式、入口存在），未知图标用 `electron/plugins/iconAllowlist.ts`（`scripts/subset-icons.py` 生成）告警不阻断。安装全程 `AbortSignal`（IPC `plugins:install-cancel`，requestId 绑定窗口、重复拒绝、窗口销毁自动中止；zip 120s / 目录 300s），先落 `.staging-*`（`list()` 跳过点目录）再 `rename` 原子提升，失败清理 staging；**staging 内的 manifest 是最终权威**（源目录预检只用于快速失败），目录复制用 `copyPluginTree` 边复制边计量/哈希/响应取消。`commitStage` 明确区分「提交」与「刷新」：rename 失败保留 staging，提交后刷新失败不再伪装成未安装。另有文件系统节点预算（20000，含隐式目录）与文件/目录冲突逐级祖先检查；`permissions` >64/空串/重复、`engines.hoshineko` 空串、`contributes:null` 安装期拒绝，未知权限只告警。安装前先把 zip 复制成 `os.tmpdir()` 私有快照（0600，结束即删），后续只读快照（防安装期间源包被替换）。安装失败统一 `{ ok:false, code, error }`（`aborted`/`timeout`/`incompatible`/`exists`/…），渲染层按 `code` 选 i18n 文案、`error` 只作细节；取消提示为 info，不再显示成失败。签名/市场信任链仍属 v2。**工具链进度**：P0-A（契约/类型/门控）、P0-B（SDK/CLI/UI 预设）、P0-C（严格 zip 安装）与 P0-D（Python 参考实现/跨语言 fixtures/作者指南）已完成，路线图见 `docs/插件工具链设计.md`；实现状态只以本文件与 `docs/插件体系可行性报告.md` 为准。
- **单实例启动前版本预检（v5.2.1016）**：新进程在 `requestSingleInstanceLock` **之前**调用 `runInstancePreflight()`（`electron/instancePreflight.ts`）：从 userData 的 `SingletonLock` 取旧 PID → `/proc/<pid>/exe` → `resources/app.asar/package.json`（Electron fs 可直接读 asar；开发态回落 `/proc/<pid>/cwd/package.json`）比较版本。不同则用 zenity/kdialog/yad 同步系统对话框（`spawnSync`，此时没有窗口/后端），文案在 `instancePreflightText.ts`（12 语言，不能复用渲染层 `import.meta.glob` i18n）；确认杀死则 SIGTERM→5s→SIGKILL，再继续正常启动。**不依赖旧实例带新代码**，但启动方若是不含本功能的旧二进制仍无法拦截。e2e 137 用 `HOSHINEKO_E2E_INSTANCE_DIALOG_RESPONSE=kill|cancel` 绕过无头环境无法点击的系统弹窗。
- **单实例预检语言（v5.2.1018）**：预检在 `app ready` 之前，`app.getLocale()` 可能恒为 `en-US`；`settings.locale=auto` 时必须先读 `LANGUAGE`/`LC_ALL`/`LC_MESSAGES`/`LANG`（GNU gettext 顺序，去 `.UTF-8`、`_`→`-`）再回落 `app.getLocale()`。`instancePreflightText.ts` 的 `resolveSystemLocale` 有单测。
- **插件权限 broker（v5.2.1022）**：`electron/plugins/permissions.ts`。manifest **显式**给 `permissions` → 严格检查（`fs.watch` 接受 `fs.read`/`fs.watch`，通知需 `notifications`）；**省略** permissions 的旧 manifest 兼容放行并审计；显式 `[]` 视为无权限。拒绝抛 `PermissionDeniedError(-32001)`，`onPermissionAudit` 由 main 记录。新能力先加到这里，不要继续散落 if 判断。UI 隔离/签名/市场仍是 v2 待办。
- **插件同 id 原子更新（v5.2.1021）**：`commitStage` 不再拒绝已存在的 target：旧目录 rename 到 `.old-<id>-<uuid>` → staging rename 到 target → 成功后删备份；第二步失败恢复旧目录。保留 `plugins-data`/配置不变。已启用插件更新后调用 `restartRuntime`；`PluginInfo.revision` 每次 +1，PluginView URL 带 `v`/`rev` 绕过 import 缓存。更新仍先完成全面 staging 校验，失败保留旧版。e2e 140/133、归档单测守护。
- **插件 dev 注册表 / generation 热重载（v5.2.1020）**：CLI `link/dev/unlink/test` 写 `$XDG_CONFIG_HOME/HoshinekoFM/plugins-dev.json`（`HOSHINEKO_DEV_REGISTRY` 可覆盖）；宿主 GUI 读取（service 不加载），`PluginInfo.dev/devGeneration` 下发，`fs.watchFile` 变化后 list + 广播。UI URL 必须带 `?dev=<generation>` 绕过 import 缓存；generation 变化时 `restartRuntime` 停旧后端、等 exit 后启动新进程。MVP：dev 覆盖同 id 安装目录；仍是整页 remount + 后端重启，不是 HMR；`dev` 日志聚合/独立宿主/更新事务未做。e2e 139 守护。
- **宿主 RPC 协议正确性（v5.2.1019）**：`electron/plugins/rpc.ts` 导出的 `RpcError` 会保留 `code`/`data`；普通异常统一 `-32603`；pending 的 key 必须区分数字/字符串 id（禁止 `Number()`）；响应必须恰好包含 result 或 error（反之按协议错误拒绝）；`undefined` result 编码为 null；`send` 写失败立即 close 并拒绝 pending。`onPluginUiMessage` 在 preload 中改成单 `ipcRenderer` 监听 + 按 pluginId 分发，禁止每次订阅新增监听。单测 `scripts/tests/plugin-rpc.test.mjs`（42 项含其他 host tests）。
- **系统集成「杀死当前实例并退出」（v5.2.1017）**：`electron/portalProcesses.ts` 按 `/proc/<pid>/cmdline` + 同 UID 扫描 Hoshineko 的 `portal-bridge.cjs`、`--portal-service`/`--portal`、`--filemanager1`，SIGTERM→SIGKILL（2s）后由 `system:kill-instance-and-portals` 延迟 200ms 让 IPC 回包，再 `app.quit()`（2s 后 `app.exit`）。**不要杀掉系统共享的 xdg-desktop-portal/gnome/gtk 后端**；按钮只用于清理 Hoshineko 自己的常驻。e2e 138 只验证按钮/确认框（确认会结束测试实例），进程匹配由 `scripts/tests/portal-processes.test.mjs` 用伪造 procRoot 覆盖。
- **插件版本范围与揭示接管（v5.2.1014）**：`compat.ts` 中单独 `*`/`x` 必须是无约束（`wildcardUpperBound([])` 返回 `[Infinity]`，不能是 `[1,0,0]`）；比较符与版本间的空格要先压缩再按空白切 token。`FileList` 的“揭示目标”清除监听必须挂 `window` 捕获：键盘焦点在 `[data-kb-zone="files"]` 祖先、预览分隔条在列表容器外，挂列表容器收不到；帧内重试每帧读 `revealTargetRef`，用户接管即停。
- **插件停机兜底（v5.2.1013）**：Python SDK 的 SIGTERM/SIGINT 处理器**禁止**直接调用 `Event.set()`（主线程可能正 `wait()`，会自死锁）；现只写自管道，由独立线程停机。宿主 `stopPlugin` 发 SIGTERM 后 3s 未退出则 SIGKILL，否则 `runtime.child` 不清空、插件无法重新启用；e2e 135 守护。CLI `build --out` 对已存在的普通文件/非目录必须拒绝（`canOverwrite` 只允许 `ENOENT` 新建），不能把 `ENOTDIR` 当可覆盖。
- **插件 P0-D（v5.2.1009+，v5.2.1010 加固）**：`packages/plugin-sdk-python/` 是协议**标准库参考实现**（UDS/4B 帧/token 握手/ping/activate/shutdown/事件/host 方法/`plugin/ui.message`），不含 UI 直连与原生线程模型。RPC 用非阻塞 socket + `select`（请求 deadline 覆盖写锁/发送/响应、pending 必清理、拒绝 NaN/Infinity、envelope/id/error 形状校验），通知走单一 FIFO 线程、业务请求限 64 并发；`connecting→initialized` 状态门禁（初始化前拒绝业务/事件、拒绝重复初始化、token/pluginId/协议版本严格），SIGTERM/SIGINT 与 shutdown 共用停机路径，单键 `event/configChanged` 同步进 `ctx.config`。测试与 Node SDK 共用 `contracts/fixtures/*.json`，`tests/fake_host.py` 跑真实 UDS 集成；`scripts/tests/plugin-python-interop.test.mjs` 用**真实 Node `RpcPeer`** 连 Python 后端（初始化/激活/echo/配置同步/shutdown 全链路）。`docs/插件作者指南.md` 是最小作者文档。根脚本 `test:plugins-python` 纳入 `test:plugins`；修改协议/方法表时必须同步 Python 侧。
- **插件 v1（v5.x，e2e 129）**：主进程 `electron/plugins/{manifest,rpc,host,protocol}.ts` + `handlers/plugins.ts`；插件目录 `$XDG_DATA_HOME/HoshinekoFM/plugins`，启用状态 `configDir/plugins-state.json`；JS 后端用 `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 启动，宿主做 UDS server（token + 首帧 initialize + 心跳 + 崩溃退避）。渲染层 `PluginView` 用 Shadow DOM：模块 ABI 为 `export function mount(container, api)` 或默认 React 组件；**插件不要自带 React/@material/web**，从 `api.React/api.ui/api.createRoot` 取。宿主注入主题变量 + `uiBaseStyles`/`typescaleStyleSheet`（缺 md-icon 两条会显示图标字面文字）。`plugin://<id>/<view>` 已接入标签页/地址栏/面包屑/`plugin` 键盘区；侧边栏入口来自 `contributes.sidebar`；`settings://plugins_legacy`（隐藏分类，仅地址栏进入；旧 `settings://plugins` 已移除并回落设置根页）负责启停/视图/命令/设置/安装/卸载。**PluginView 的 effect 会因插件列表/状态变化重跑**：shadow root 必须复用（`host.shadowRoot ?? attachShadow`）并清空内容，二次 `attachShadow` 会抛 NotSupportedError。`host/config.set` 的 `event/configChanged` 只发给目标插件（短键 `{key,value}` 无 pluginId，广播会污染别的插件快照）；`host/config.get` 缺失键返回 `null`（`undefined` 会丢 result 导致对端按非法响应拒绝）。配置动态键 `plugins.<id>.<setting>` 由 schema 放行，插件只能读写自己的前缀。**变体限制**：权限表只强制配置命名空间（其余是审计约定）；市场/UI 隔离/主题事件属 v2，前置项与工具链建议见 `docs/插件工具链设计.md`。harness 用 `HOSHINEKO_PLUGINS_DIR` 等沙箱目录并注册同一套 handler/protocol。
- **选择器显示偏好会话覆盖（v4.0.1001）**：服务模式下 `viewPrefs` 注入优先，任何「本地可调」的显示项都必须同时有会话覆盖并在广播到达时清除——已覆盖 viewMode / iconSize / sortControlsCollapsed / 排序字段 / 排序方向 / 分组。只写本地配置会让按钮点击「无反应」（排序/分组曾如此）；e2e 33 覆盖。
- **文件区挂载点角标（v4.0.1002）**：`FileList/Row.tsx` 的 `hard_drive` 角标跟随 `filledIcons`；偏移/字号按 iconSize 等比缩放（非负，避免 grid item 的 `overflow:hidden` 裁切），CSS 用 `-webkit-text-stroke` + `paint-order: stroke fill` 在实心父图标上勾边；e2e 128。
  → 立即组/变更组字段清单、GUI 回落、sanitize 规则、测试覆盖见 `docs/选择器同步规则.md`。
- **配置与主题的存储现状**：偏好**权威在主进程 `configStore`**（见下条「配置存储 v0」：`config.json` 设置 + `state.json` 数据）；渲染层读走 `src/config/bootstrap.ts` 的 `syncGet()`、写走 `src/config/write.ts` → `config:set`，legacy localStorage 只在 `fresh`/服务模式回落、GUI 不再写，退出前仍 `flushStorageData()` 兜底未提交的 DOM Storage。主题解析仍在渲染层，注入 `<style id="app-theme">`（`:root` + `@media (prefers-color-scheme)`），明暗是**全局** `nativeTheme.themeSource`。
  → 键清单/默认值与读出点见 `electron/config/schema.ts` 与 `docs/配置存储v0设计.md`；`docs/配置与主题存储现状.md` 是 v4.0.1000 的**历史快照**（迁移前状态），只用于理解迁移背景，不要当现行契约。
- **配置存储 v0（步 1–5 + 6a–6e 已全部落地，权威在主进程；6e 退休影子副本）**：目标是权威移到主进程 `configStore`（`XDG_CONFIG_HOME/HoshinekoFM/` 下 `config.json` 设置 + `state.json` 数据，**稀疏 values**、默认值留 schema）；渲染层经 preload `sendSync('config:snapshot')` 拿首帧值、运行期写走 `config:set`（主进程唯一写者），picker 只拿主进程按 allowlist 构造的子集。当前已有 `electron/configStore.ts` / `electron/config/schema.ts`（加载阶梯 主 → `.bak` → `.bak2`、逐键校验、checksum、原子写 0600/0700）、IPC（`config:snapshot` sync / `config:diagnostics` / `config:migrate` / `config:set` + `config:changed` 单键广播）与 19+7 例测试；渲染层读取已**全部**切到 `src/config/bootstrap.ts` 的 `syncGet()`（非 hook 三处 + `useLocalStorage` 的 61 个 hook 实例；`config.json` 不存在时仍回落 localStorage），`useLocalStorage` 同时订阅 `config:changed`（preload 每窗口只挂一个 `ipcRenderer` 监听再分发，否则撞 EventEmitter 10 个上限），**写已切到主进程**（`src/config/write.ts` → `config:set`，200 ms 合并 + 退出 flush + 建窗/快照前 flush；**6e 起 GUI 模式彻底停写旧 localStorage**，只有服务模式 / 非 Electron / 迁移失败才写旧存储，读取只在 `fresh` 时回落它；`storage` 事件只更新本地状态、不回写配置）。迁移在 **preload 顶层、取快照之前**同步执行（`config:migrate-sync`，只补缺失键、不覆盖），渲染层 `ensureLegacyMigrated()` 兜底「窗口起来后旧存储才有值」；迁移完成判定看 `settingsExists` / 是否真的迁过 `settings.*`（`state.json` 被最近访问列表先建出来不算）。恢复默认是 `config:reset-settings` → `unset`（删键不写默认值）+ `config:changed { removed }` 广播；hook 收到 removed 回落默认值（6e 起不写回配置、也不写影子副本）。服务模式返回空占位 `restricted`；**6a** 起服务模式还会用 `electron/config/watcher.ts`（目录 + 父目录双监听、原子写合并）调 `configStore.reloadIfChanged()` **只读**重载（不修复、不隔离、解析失败保持现状），跟随 GUI 的 `config.json`/`state.json`；**6b** 起服务模式 `config:snapshot` 只下发 `electron/config/pickerAllowlist.ts` 的 16 键白名单子集（`restricted: true`，绝不透传全量 values），`bootstrap.syncGet()` 对 restricted 快照「命中键用配置、未命中回落旧存储」；**6c** 起服务模式选择器的 `pickerConfig.*` 注入由 `electron/config/pickerInjection.ts` 从配置派生（缺键回 schema 默认值）；**6d** 删除了 4 份快照 / 4 个 `app:set-*` IPC / preload 上报方法 / `App.tsx` 上报 effect / `startSnapshotWatcher`——注入与打开中窗口的实时跟随（配置监听重载后广播 `picker:*-changed`）**唯一来源都是配置**；**6e** 停写旧存储影子副本，e2e 持久化断言改用 `h.getConfig` / `h.waitForConfig*`（25 个文件 71 处），`persist-check` 重写为配置两阶段。
  → 数据模型/IPC 契约/写入时序/六步迁移顺序见 `docs/配置存储v0设计.md`；新增配置键必须同时改 `electron/config/schema.ts`（TC-14 会对比 `src/**` 的 `useLocalStorage` 键集合）。**harness 必须同步注册 `config:snapshot`**，否则 preload 的 `sendSync` 会让窗口创建挂死；`config:set` 的广播也要在 harness 里同步（e2e 123 靠它证明广播通道）。
- **v3.0.1002 那批约定**（粘贴优先级、外部剪贴板 uri-list/图片回落、AppImage store 重打包、AMD GPU sysfs 兜底、Material Symbols 子集需 `pnpm run icons:subset`、懒加载边界、MIME 批探测并发、对象实例页轮询 `isActive` 门控、拆分约定）：
  → 见 `docs/实现约定与历史坑点.md` §v3.0.1002 约定。

## 注意事项
一定要写jsdoc！写字段说明！！！写i18n！！

先检查会不会破坏别的代码逻辑和功能。会的话跟我说！！
