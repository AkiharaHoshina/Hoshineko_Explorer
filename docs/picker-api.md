# 内置文件选择器接口（Picker API）

内置文件选择器是一个独立的 Electron 窗口，第三方程序（主进程侧或渲染进程侧）可通过 IPC 打开它，并在打开时**声明可选条目类型与文件类型过滤器**——全部可选、仅文件可选、仅文件夹可选，以及按扩展名/MIME 过滤。

## 前端 API（渲染进程）

通过 `window.electron`（preload 注入的 `contextBridge` 桥）调用：

```ts
/** 打开内置文件选择器窗口；返回选中路径数组，取消/关窗返回 null */
openPicker: (options: PickerConfig) => Promise<string[] | null>;

/** 选择器窗口读取自身配置（完整 PickerConfig；普通窗口返回 null） */
getPickerConfig: () => Promise<PickerConfig | null>;

/** 选择器窗口回传选中结果（null = 取消），主进程随后关闭该窗口 */
resolvePicker: (paths: string[] | null) => Promise<void>;
```

类型定义见 `src/types/picker.ts`（主进程/渲染进程/docs 同源引用）。

## 配置（PickerConfig）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `mode` | `'file' \| 'folder' \| 'files' \| 'items' \| 'save'` | 可选条目类型声明（见下表；`save` 为保存模式） |
| `filters` | `PickerFilter[]`? | 文件类型过滤器；缺失/空数组 = 仅「所有文件」（保存模式忽略） |
| `initialPath` | `string`? | 初始目录（绝对路径；缺省从家目录开始） |
| `defaultFilterId` | `string`? | 默认选中的过滤器 id（缺省「所有文件」；id 不在 filters 中时回退所有文件） |
| `defaultFileName` | `string`? | 保存模式默认文件名（portal `current_name`/`current_file`；纯文件名，主进程已剔除路径分隔符与控制字符） |
| `acceptLabel` | `string`? | 保存模式确定按钮文案覆盖（portal `accept_label`；缺省用 i18n「确定」） |
| `pinnedDirs` | `PinnedDirEntry[]`? | **仅主进程注入**：侧边栏固定目录（`{ name, path, isDir }`）。服务模式（`--portal`/`--filemanager1` 常驻进程）的 userData 与 GUI 隔离、读不到 GUI 的 localStorage，主进程从配置 `state.json` 的 `sidebar.pinned` 派生此字段（v0 步 6d 起快照文件已删除）；调用方经 `picker:open` 传入的该字段被白名单校验忽略（不可伪造固定项） |
| `viewPrefs` | `PickerViewPrefs`? | **仅主进程注入**：选择器显示偏好（`viewMode` 网格/列表、`iconSize`、`showHiddenFiles`、`filledIcons`、`marqueeEnabled`、**sortBy / sortOrder / groupingEnabled / sortControlsCollapsed / sortControlsAutoCollapse**）。服务模式从 `config.json` 的 10 个视图/排序键派生（缺键回 schema 默认值）；调用方传入一律丢弃。**立即同步组**：主窗口变化即经 `onPickerViewPrefsChanged` 广播，打开中的选择器即时跟随（主窗口为权威——选择器内对分类/排序的本地调整写入常驻进程自己的 localStorage，下一次主窗口变化即覆盖；控件组折叠走会话覆盖同语义；GUI 模式无注入，选择器回落共享 session 的 localStorage，storage 事件实时同步） |
| `theme` | `PickerThemeSnapshot`? | **仅主进程注入**：主题快照（颜色主题 `config` + 明暗 `darkMode`）。服务模式从 `config.json` 的 `settings.theme` / `settings.darkMode` 派生（否则选择器/保存器永远显示默认主题）；调用方传入一律丢弃。变化经 `onPickerThemeChanged` 广播实时跟随；明暗跟随系统走与主窗口同一条后端检测链 |
| `settings` | `PickerSettings`? | **仅主进程注入**：选择器设置快照（**变更即同步组**——原「确认时同步组」；设置页面化后无确定/取消，主窗口一变即上报——含 `searchGroupByDir` 搜索结果按所在目录分组、`showFullPathTitle` 标题栏显示完整路径、`locale` 语言）。服务模式从 `config.json` 派生；调用方传入一律丢弃。经 `onPickerSettingsChanged` 广播实时跟随；GUI 模式回落共享 localStorage（`localSearchGroupByDir`/`localShowFullPathTitle`，语言走 i18n 模块自身的 storage 事件）。规则详见 `选择器同步规则.md` |

```ts
interface PickerFilter {
  id: string;          // 标识（defaultFilterId 引用；同一请求内须唯一）
  label?: string;      // 显示名；缺省由描述体系生成 i18n 名
  extensions: string[]; // '.ext' 形态（如 ['.docx', '.doc']）
  mimes?: string[];     // MIME（支持 'type/*' 通配；与 extensions 或关系）
  patterns?: string[];  // 文件名正则源（锚定整文件名、大小写不敏感；portal 后端 glob 过滤器转来，内部 IPC 不使用）
  resolvedMime?: string; // 主进程解析出的首扩展名 MIME（仅用于缺省 label，不参与匹配）
}
```

## 可选条目类型声明（mode）

| mode     | 语义                               | 典型用途                   |
| -------- | ---------------------------------- | -------------------------- |
| `file`   | 仅文件可选                         | 选择壁纸图片等单文件场景   |
| `folder` | 仅文件夹可选                       | 选择目录（如固定目录）     |
| `files`  | 仅文件可选（`file` 的多选语义别名） | 与 `file` 行为一致         |
| `items`  | **全部可选**——文件与文件夹皆可选   | 固定任意条目（文件或目录） |
| `save`   | **保存模式**：显示全部文件与目录，底部类型下拉换成文件名输入框（初值 = `defaultFileName`），确定返回「当前目录 + 文件名」的完整路径 | portal SaveFile 保存对话框 |

说明：

- 前四种模式均支持多选（点击 + 框选）。`file` 与 `files` 在当前实现中行为一致，二者并存是为了第三方程序语义表达清晰。
- 保存模式无选择语义：点击文件 = 把文件名填入输入框，双击文件 = 填名并立即确定，双击目录 = 进入；侧边栏隐藏回收站（回收站不可作保存目标）。
- `mode` 之外的未知字段一律忽略（向前兼容）；已知字段非法时忽略该字段（`mode` 非法抛错）。

## 文件类型过滤器（filters）

- **底部 UI**：声明 filters 时，选择器底部出现类型下拉（与设置里语言选择同款 `OutlinedSelect`）——「所有文件」常驻 + 每个 filter 一项；未声明时不渲染。
- **过滤语义**：只约束**文件**的可选中性（扩展名后缀匹配或 MIME 匹配，或关系）；**目录永远不受过滤器约束**（folder/items 模式目录始终可选，目录导航不受影响）。
- **切换过滤器**：不再命中新过滤器的已选中项被自动清除。
- **显示名生成**：filter 缺省 `label` 时——`extensions[0]` 经主进程 EXT_TO_MIME 解析 mime（`resolvedMime`），前端按 mime 描述体系取 i18n 名（如 `.docx` →「Microsoft Office Word 文档」）；解析失败显示 `*.ext`。第三方可显式提供 `label`（自行负责语言）。

## 并发语义

`picker:open` 每次调用创建**独立窗口**并登记独立待决项（按窗口 `webContents.id` 隔离）——**同时打开多个选择器互不影响**：各自配置独立、各自回传、关闭其一不影响其余。

## 用法示例

```ts
// 渲染进程内：选择任意条目（文件或文件夹皆可）
const paths = await window.electron.openPicker({ mode: 'items' });

// 仅选文件，且限定 Word 文档与图片（底部下拉出现两个类型 + 所有文件）
const picked = await window.electron.openPicker({
  mode: 'file',
  filters: [
    { id: 'doc', extensions: ['.docx', '.doc'] },
    { id: 'img', extensions: ['.png', '.jpg'], mimes: ['image/*'] },
  ],
  defaultFilterId: 'img',
  initialPath: '/home/user/Pictures',
});
// picked: string[] | null（取消/关窗为 null）
```

## IPC 协议（主进程侧）

| 通道               | 方向       | 载荷                                                             | 返回                                   |
| ------------------ | ---------- | ---------------------------------------------------------------- | -------------------------------------- |
| `picker:open`      | 渲染 → 主 | `PickerConfig`（mode 必填，其余字段可选） | `Promise<string[] \| null>`            |
| `picker:get-config`| 渲染 → 主 | 无（按窗口区分）                                                 | 该窗口的 `PickerConfig`；普通窗口为 `null` |
| `picker:resolve`   | 渲染 → 主 | `string[]`（选中路径）或 `null`（取消）                           | 无；主进程 resolve 请求方并关窗        |

实现：`electron/handlers/picker.ts`（校验/归一化 + 状态）、`electron/preload.ts`（桥）、`electron/main.ts`（`pickerConfigByWindow` 按窗口保存配置、创建选择器窗口）。

行为约定：

- `picker:open` 返回的 Promise 在选择器回传结果时 resolve；用户取消或直接关闭窗口时 resolve `null`。
- 一次 `picker:open` 对应一个待决请求（按选择器窗口的 `webContents.id` 登记），窗口关闭视为取消；并发请求互不影响。
- 请求方可为任意窗口；选择器窗口以请求方为父窗口创建。
- 主进程校验：filters ≤ 20 项、每项 extensions ≤ 30（`^\.[A-Za-z0-9_+-]+$` 形态，统一转小写）、mimes ≤ 30（`type/type` 或 `type/*` 形态）；`initialPath` 须绝对路径；非法项被忽略。

## 选择器窗口的共享行为

选择器窗口与主窗口共享同一套偏好（GUI 模式同 session 的 `localStorage` +
跨窗口 `storage` 事件；服务模式经快照注入 + 广播，见「选择器同步规则.md」）：

- 排序 / 分组设置（`settings.sortBy`、`settings.sortOrder`、`settings.groupingEnabled`）——立即同步组，读写双向同步（服务模式注入值优先、主窗口为权威）；
- 右上角控件组折叠（`settings.sortControlsCollapsed`）——立即同步组，主窗口/选择器/保存器同步（选择器内切换为会话覆盖，下一次主窗口变化清除）；
- 地址栏按钮自动收缩（`settings.sortControlsAutoCollapse`）——立即同步组，只读继承（选择器无写入口，无会话覆盖）；
- 视图模式、图标大小、隐藏文件、实心图标、跑马灯——立即同步组，只读跟随主窗口；
- 搜索分类（`searchGroupByDir`）、标题栏完整路径（`showFullPathTitle`）、语言（`locale`）——确认时同步组（主窗口设置按下确定/退出才生效并同步）；
- 主题颜色（`settings.theme`）与明暗实时同步，且主窗口主题设置预览时经主进程广播即时变色；
- 语言切换实时跟随：选择器标题文本渲染期派生（不存 state），服务模式经注入/广播应用 GUI 语言。

## 变更记录

- v0.11.15：`picker:open` 的 mode 声明补全 `items` 类型与文档；`PickerConfig` 注释明确"第三方接入时声明可选条目类型"的接口语义；新增本文档。
- v0.11.19：`PickerConfig` 扩展 `filters` / `initialPath` / `defaultFilterId`；主进程白名单校验与 `resolvedMime` 解析；底部类型下拉（所有文件常驻 + 各类型，切换清除失效选中）；并发语义文档化；类型抽至 `src/types/picker.ts` 三端同源。
- v0.11.24/25：`save` 保存模式（portal SaveFile：`defaultFileName`/`acceptLabel`，文件名输入框取代类型下拉、隐藏回收站）与 `patterns`（portal glob 转大小写不敏感正则，内部 IPC 不使用）。
- v0.11.31：`PickerConfig` 增加主进程注入的 `pinnedDirs`（固定项快照，服务模式选择器/保存器显示侧边栏固定目录；调用方传入一律忽略）与 `viewPrefs`（只读显示偏好快照，服务模式选择器/保存器跟随主窗口视图模式等）。
- v0.11.33：保存模式重名冲突——确认（页脚按钮/文件名输入框 Enter/双击文件）先经 `existsBatch` 检测目标是否存在，重名弹与复制/移动同款冲突对话框（覆盖 = 原名回传；自动重命名 = 安全名回传并显示「原名 → 新名」预览；手动重命名 = 编辑名回传，留空不解析）；`picker:resolve` 只回传最终落盘路径。
- v0.11.34：同步规则（见 `选择器同步规则.md`）——`viewPrefs` 扩展 sortBy/sortOrder/groupingEnabled（立即同步组）；新增 `settings` 注入（确认时同步组：`searchGroupByDir`/`showFullPathTitle`，后增 `locale`）；新增 `theme` 注入（主题快照）；选择器搜索对齐主窗口（结果计数/清除/类型/大小筛选器，同一条 `system:search`，结果按搜索分类分组）；GUI 模式回落共享 localStorage（打开时同步 + storage 事件实时跟随）；标题文本渲染期派生实时跟随语言。
- v0.11.36：搜索分类聚簇修复——选择器 `sortedFiles` 补 `sortFilesByDir` 分支（与主窗口一致），搜索结果按目录聚簇后组头不再重复；搜索失败复位搜索态并重载当前目录（不再锁定分类开关停留在旧内容）。
- v0.11.38：平铺 WM（i3/sway/hyprland/niri 等）下选择器/保存器标题栏隐藏最小化入口（`TitleBar hideMinimize`，与主窗口一致；主进程 `window:minimize` 同条件 no-op 兜底）；侧边栏 位置/固定文件夹/设备 区块标题上方增加间隔（与主窗口一致）。
- v0.11.39：侧边栏固定目录顺序——选择器/保存器固定区**只读**（条目不可拖拽、无移除按钮，不允许改变顺序）；主窗口排序后写配置 `sidebar.pinned`，服务模式经 `picker:pinned-dirs-changed` 广播，**打开中的选择器/保存器实时跟随新顺序**（GUI 模式选择器经 `config:changed` / storage 同步）。
- v0.11.41：选择器/保存器内 **Ctrl+滚轮图标缩放**与**右上角视图模式切换按钮**——与主窗口同款手势（范围/步进与设置滑条同源 16–128±8）；GUI 模式写共享 localStorage（`settings.iconSize`/`settings.viewMode`）经 storage 事件与主窗口**双向**同步；服务模式（userData 隔离、注入 viewPrefs 优先）经 `iconSizeOverride`/`viewModeOverride` **会话覆盖**立即生效，收到 `picker:view-prefs-changed` 广播即清除覆盖（主窗口为权威，「选择器内调整被下一次主窗口变化覆盖」语义）。
- v0.11.43：`viewPrefs` 扩展 **sortControlsCollapsed**（右上角控件组折叠，立即同步组）——选择器/保存器经快照注入继承 + 广播跟随；选择器内切换（收起把手/「展开控件」项）走 `sortControlsCollapsedOverride` 会话覆盖（同 viewModeOverride 语义）；GUI 模式写共享 localStorage 双向同步；sanitize 可选向后兼容旧快照（缺省展开）。顶栏同款行为：地址栏压缩过度（<240px）时右上角控件组自动换到第二行（flex-wrap 纯布局），换行时底部分界线着色。
- v0.11.42：**选择器/保存器不接收任何拖放**——拖动任何可拖动控件（固定项/文件条目/外部文件）经过窗口时不再出现误导性高亮或光标提示：FileList 文件夹落点按 `onDropOnFolder` 门控（选择器不传）、Omnibar/Breadcrumbs 落点回调改为可选（选择器不传 → 落点管线为 null → dragover/dragenter/drop 全早退不 preventDefault）；主窗口行为不变。
