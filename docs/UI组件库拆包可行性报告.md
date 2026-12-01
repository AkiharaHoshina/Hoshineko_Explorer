# UI 组件库拆包可行性报告

> 状态：**A0 第一批已实施**（2026-11-29）：`packages/ui` 已建、宿主已改为从包 import、
> `theme.css`（`:root, :host`）/ `uiBaseStyles` / `typescaleStyleSheet` 已产出。A-/B 层待排期。
> 目标包：`@akiharahoshina/hoshineko-explorer-ui`（React 19 + `@material/web`）。
> 用途：① 宿主与插件共用同一批组件实例；② 插件 UI 在 Shadow DOM 里渲染宿主组件。

## 一、组件分层

### A0 基础层（0 改造即可搬）

| 文件 | 行 | 依赖 | 说明 |
| --- | ---: | --- | --- |
| `src/components/md/index.ts` | 482 | @lit/react、@material/web、lit | 38 个 React 包装 + 1 个子类化自定义元素 |
| `src/components/Button.tsx` | 83 | ./md | variant → md-* 映射 |
| `src/components/IconButton.tsx` | 96 | ./md | softDisabled 透传 |
| `src/components/Icon.tsx` | 58 | react | `createElement('md-icon')`，依赖全局 `--md-icon-font` |
| `src/components/Dialog.tsx` | 418 | ./md | 串行化 + 焦点滚动校正 + 注入 md-dialog shadow 滚动条样式 |
| `src/components/ContextMenu.tsx` | 215 | ./md ./Icon | `position: fixed` 内联渲染 |
| `src/components/MarqueeText.tsx` | 106 | react | rAF 批量测量 |
| `src/components/Sparkline.tsx` | 75 | react | 纯 SVG |
| `src/components/FileListSkeleton.tsx` | 22 | react | + `Skeleton.css` |

合计 **1,555 行 / 10 文件**，全部只依赖 `react` + `@material/web` + 自身 CSS。

### A- 层（几乎纯，各有 1 处宿主假设）

- `src/components/FileList/Row.tsx`（613）—— 硬编码 `media://${file.path}`（`Row.tsx:150`）、`react-window` 类型
- `src/hooks/useRubberBandSelection.ts`（366）—— 从 `components/FileList/utils` 取常量（目录反向依赖）
- 纯工具：`useTopBarWrap`(54)、`gridNav`(94)、`iconZoom`(27)、`fileUtils`(162)、`fileSort`(127)、`objectDrag`(58)、`pinReorderDrag`(27)、`dragDrop`(50)、`searchPath`(139)、`objectsPath`(75)、`trashPath`(68)、`addressPath`(116)、`searchLimit`(22)

### B 层（i18n / 设置 / 键盘框架，可用 props 或 context 注入）

`StatusBar`、`AlertDialog`、`ConfirmDialog`、`DragActionDialog`、`SearchPendingOverlay`、`ErrorBoundary`、`CompressDialog`、`ConflictDialog`、`NameInputDialog`、`PropertiesDialog`、`PortalVersionDialog`、`picker/PickerFooter`、`SortControls`、`settings/SettingsShared`、`settings/SettingsPage`、`ObjectSearchFilterBar`、`SidebarPartitionItem`、`TerminalPanel`、`SettingsPreview`、`components/FileList/utils.ts`。

合计 **20 文件 / 3,631 行**；`t()` 调用点 **112 处**。

### C 层（强耦合，永久留宿主）

`ExplorerTab`、`ObjectPanel`、`Sidebar`、`FilePicker`、`SettingsCategoryPages`、`Breadcrumbs`、`FilePreviewPanel`、`SearchFilterBar`、`Dashboard`、`Omnibar`、`FileList`、`TerminalPane`、`TabBar`、`PropertiesGrid`、`OpenRuleManagerDialog`、`OpenWithDialog`、`BatchRenameDialog`、`ColorPickerDialog`、`TitleBar`、`HoshinekoNyaDialog`、`NewTabPathDialog`、`picker/FilePickerRoot`。

合计 **22 文件 / 19,413 行**（占组件层 64%）。

## 二、耦合点实测

- `window.electron`：**32 文件 / 345 处**（App 51、fileOperations 40、ObjectPanel 29、ExplorerTab 25、FilePicker 22、FileSystemService 21、TerminalPane 19、Sidebar 19）
- `src/contexts/*`：3 个（Clipboard / Drag / Settings），被 12 文件 import
- i18n：45 文件 import，`t(` 926 处，zh-CN 928 键 / 12 语言；实现是**模块级函数** + `useLocale()` 订阅（`src/i18n/index.ts:102-113`）
- CSS：37 个 `.css`、475 个唯一类名；组件 CSS 内**无裸元素选择器**（不泄露），但存在跨文件复用
- **类名被 110+ 套 e2e 断言** → 拆包时类名与 DOM 结构一律不改

## 三、`src/components/md/` 是什么

- 对 `@material/web` 的 React 包装：`createComponent({ react, tagName, elementClass, events })`（`@lit/react` v1.0.8），**38 个导出**。
- 自定义事件必须显式声明：Menu 的 `opened/closed`、MenuItem 的 `close-menu`、SegmentedButtonSet 的 `segmented-button-set-selection`、Chip 的 `remove`。
- 自定义元素注册来自 `@material/web/*.js` 模块顶层的 `@customElement`，**不是** `createComponent` 做的（`createComponent` 完全不碰 `customElements`）。
- 唯一自建元素：`HoshinekoOutlinedSegmentedButton`（`md/index.ts:428-436`），override `renderOutline()` 注入 `inset: 0 0 !important`，带 `customElements.get()` 守卫。
- `src/material-web.ts` 是第二层：批量 `import '@material/web/...'` + `document.adoptedStyleSheets.push(typescaleStyles.styleSheet)`（`:44-46`，**全局副作用，需要 document**）。

结论：md 层可直接成为 ui 包内容。两个硬约束——① 模块顶层即注册，**import 就需要 DOM**（Node/SSR 不可）；② `@material/web` 必须 peerDependency，重复副本会在 `customElements.define` 抛 `already defined` → 白屏。

## 四、CSS / 主题模型与 Shadow 基础层

### 4.1 现状

- 主题注入：`ThemeService.injectCss()` 向 `document.head` 写 `<style id="app-theme">`，内容为 `:root { --md-sys-color-* }` + `@media (prefers-color-scheme: light) { :root { … } }`（`themeEngine.ts:145-171`）；默认值在 `src/theme/fallback.css`。
- 组件颜色：**334 处 `var(--md-sys-color-*)`、仅 25 处硬编码**；而 `@material/web` 自带 fallback、**本仓库组件 CSS 不带 fallback** → 漏挂主题就是透明/黑块。
- 私有变量：`--hoshineko-places-bg` / `--hoshineko-content-bg` / `--hoshineko-tabstrip-bg` 只在 `src/index.css:144-154` 定义为 `:root` 自定义属性。

### 4.2 P0：直接塞进 shadow root 会失效的四条

| # | 现状 | 在 Shadow DOM 里的后果 | 修法 |
| --- | --- | --- | --- |
| 1 | `theme.css` 全是 `:root { … }` | `:root` 在 shadow 树里**不匹配任何元素** → 整份主题等于没注入 | 全部改为 `:root, :host` |
| 2 | `md-icon { --md-icon-font: … }`、`md-icon[filled] { font-variation-settings }`（`index.css:44-53`）是**元素选择器** | 插件 shadow 内 `md-icon` 拿不到字体变量 → 回落未加载的默认族 → **显示 `folder` / `account_tree` 字面文字** | 两条规则进 `uiBaseStyles` |
| 3 | `typescaleStyles` 只在 `document.adoptedStyleSheets`（`material-web.ts:44-46`） | 文档级 adopted sheet **不进 shadow 树** → 宿主组件字号体系缺失 | 导出 `typescaleStyleSheet`，与 `uiBaseStyles` 一起 adopt |
| 4 | 图标字体是**约 200 个图标的子集**（`index.css:5-16`） | 插件用未收录图标 = 字面文字 | 安装期校验图标名（允许表由 `subset-icons.py` 导出）或带全量字体 |

> 注意：第 4 条**字体 fallback 救不了**。子集保留了构成图标名的拉丁字母（否则连字也不成立），
> 浏览器认为字符已被覆盖、不会切到下一个字体，结果是「有字母、没连字」→ 仍然显示文字。

### 4.3 「shadow 基础层」清单（ui 包产物）

| 全局规则 | 位置 | 是否必须进 shadow |
| --- | --- | --- |
| `md-icon { --md-icon-font }` / `md-icon[filled]` | `index.css:44-53` | ✅ 必须 |
| `::-webkit-scrollbar` 全家 | `index.css:113-140` | ✅ 必须（文档级规则不匹配 shadow 内滚动条） |
| `@font-face` × 2 | `index.css:10-26` | ⛔ 不用（`@font-face` 是 document 级，shadow 内可直接用） |
| `--md-ref-typeface-*` / `font-family` / `line-height` | `index.css:55-70` | ⭕ 继承可穿，建议 `:host` 兜底 |
| `--hoshineko-*` 三变量 | `index.css:144-154` | ⭕ `:root` 自定义属性会继承；建议包内给默认值 |
| `.fade-in` / `@keyframes fadeIn` | `index.css:28-42` | ✅ 包内组件用到就进 |
| `color-scheme` | `index.css:98-106` | ⭕ 继承属性，可穿；原生控件/滚动条自动跟随 |

**ui 包 0.1.0 的产物定为三件**：`theme.css`（`:root, :host`）、`typescaleStyleSheet`、`uiBaseStyles`（含上表 ✅ 项 + `:host` 基础排版）。

### 4.4 其它环境差异

- **同一 document 内的 React 子树**：主题变量沿 DOM 树继承，天然可用。
- **WebContentsView / 独立窗口**：**不会继承**，需要在插件页面重放同一份变量 + 单独 `adoptedStyleSheets.push(typescale)` + 注册图标字体。插件 SDK 的 `mount()` 恒注入 tokens 就是为了让这两种承载方式零改动。
- 跨组件 CSS 复用需显式化：`SettingsPage.tsx:35` 直接 `import '../ObjectPanel.css'`；`SearchBand.css` 已被两个筛选条共用（正向示范）。
- **不要给插件 root 加 `transform` / `filter` / `backdrop-filter` / `contain: paint` / `contain: layout`**：`ContextMenu` 是 `position: fixed` 内联渲染，这些属性会改变其包含块或被裁剪。隔离靠 shadow 本身即可。

## 五、拆包结论

入口分层导出：

| 入口 | 内容 |
| --- | --- |
| `./md` | 38 个 @material/web 包装 |
| `./primitives` | Button / IconButton / Icon / Dialog / ContextMenu / MarqueeText / Sparkline / FileListSkeleton |
| `./filelist` | FileList + Row + utils + useRubberBandSelection |
| `./dialogs` | B 层对话框 + AlertDialog / ConfirmDialog |
| `./controls` | SortControls |
| `./status` | StatusBar |
| `./theme.css` | `:root, :host` 版主题 |
| `./shadow` | `uiBaseStyles` / `uiBaseCssText` / `typescaleStyleSheet` |

必须留宿主：`App.tsx`、`ExplorerTab`、`ObjectPanel`、`Sidebar`、`Omnibar`、`Breadcrumbs`、`TabBar`、`TitleBar`、`TerminalPane`、`FilePicker(+Root)`、`FilePreviewPanel`、`Settings*`、`PropertiesGrid`、`OpenWith/OpenRuleManager`、`services/*`、`utils/{fileOperations,nativeDragTracker,addressBarDrop,focusZones}`、`electron/*`、`types/electron.d.ts`。

## 六、真坑（按严重度）

1. `@material/web` 必须 peer；重复副本 = 启动白屏（`customElements.define` 抛错）。
2. md 包 import 即注册 → 需要 DOM，SSR/Node 不可 import。
3. 组件 CSS 无 `--md-sys-color-*` fallback → 必须随包发主题 CSS（且必须是 `:root, :host`）。
4. `--hoshineko-*` 变量散落在 `index.css`。
5. `Row.tsx` 硬编码 `media://` 协议（缩略图 URL 需可注入）。
6. `FileList.tsx:449` `window.electron.startDrag(...)` + `nativeDragTracker`（拖拽需 adapter）。
7. `focusZones.ts` 是模块级单例（259 行），多实例 / 多插件共享会互相踩 → 需 context 或注入式实例。
8. `ContextMenu` 用 `position: fixed` → 祖先有 `transform`/`contain` 时错位（插件容器常见）。
9. `useRubberBandSelection` ↔ `components/FileList/utils` 目录反向依赖，需先抽 `constants.ts`。
10. `FileList` 运行时依赖 `react-window` v2 + `react-virtualized-auto-sizer`（Row 仅类型依赖）。
11. `SettingsPreview` 里 `import previewSvg from '../icon.svg'`（Vite 资产导入）→ 库构建需处理。
12. i18n 是模块级函数 + `useLocale()` 订阅，`t()` 本身**不订阅** → 插件只调 `t()` 不会随语言切换重渲染。
13. `src/utils/toast.tsx` 依赖 `react-toastify` + 全局 `ToastContainer`；B 层若引用 toast 需宿主提供。
14. `utils/fileConflict`、`mimeTypes`、`settingsPath`、`searchSchema` 都 import i18n → B 层级联。

## 七、工作量

| 档 | 文件数 | 行数 | 改造点 |
| --- | ---: | ---: | --- |
| A0 | 10 | 1,555 | 0（搬运 + 三件样式产物 + peerDeps） |
| A- | 15 | ~1,900 | 3 处：Row 缩略图 URL 注入、RubberBand 常量抽离、FileList 拖拽 adapter |
| B | 20 | 3,631 | 112 处 `t()` → i18n context/props；4 个文件依赖 focusZones；SettingsPage 去 ObjectPanel.css 隐式依赖 |
| C-lite | 6 | 2,622 | 各 1–7 处 electron 调用抽成 data-source props（可降到 B） |
| C | 16 | 16,791 | 不建议搬；如需搬 = 重写编排层 |

## 八、实施顺序与验收

1. **Shadow PoC（先做，半天）**：宿主页面手写 `div.attachShadow()`，注入
   `[uiBaseSheet, typescaleSheet, themeSheet]`，`createRoot` 渲染 `Button` / `Icon` / `Dialog`（打开态）/
   `ContextMenu`，与宿主同组件截图对比。这一步能一次暴露 §4.2 的四条。
2. **建包 + 搬 A0**：`packages/ui`，宿主改为从包 import；**类名/DOM 一律不改**。
3. **验收**：`pnpm run build` + `pnpm run lint` + e2e 全量（类名未变，理论上零断言改动）。
4. B 层 / A- 层按批次推进，每批独立提交。
