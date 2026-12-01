/**
 * `@akiharahoshina/hoshineko-explorer-ui` 入口。
 *
 * 两条使用路径：
 * 1. **宿主 / 插件 UI**：`import { Button, Dialog, Icon } from '@akiharahoshina/hoshineko-explorer-ui'`
 *    （插件由宿主注入同一份实例，见 `plugin-api` 的 shim）；
 * 2. **精细按需**：走子路径 `…/md`、`…/dialog`、`…/shadow`，避免把整包拉进 chunk。
 *
 * 注意（硬约束，改这里之前先看 `docs/UI组件库拆包可行性报告.md`）：
 * - 本包**只能有一个实例**：`@material/web` 的 `customElements.define` 没有 get 守卫，
 *   插件自己打包一份就会在 define 时抛错（表现为白屏）。`react` / `react-dom` /
 *   `@lit/react` / `@material/web` 都是 peerDependency。
 * - 模块顶层即注册自定义元素 → **import 就需要 DOM**（Node/SSR 环境不可 import）。
 * - 类名与 DOM 结构被 110+ 套 e2e 断言，**不要改**。
 */
export {
  FilledButton,
  OutlinedButton,
  TextButton,
  FilledTonalButton,
  ElevatedButton,
  FilledIconButton,
  TonalIconButton,
  OutlinedIconButton,
  Switch,
  Slider,
  OutlinedTextField,
  FilledTextField,
  Checkbox,
  Radio,
  Divider,
  CircularProgress,
  LinearProgress,
  Fab,
  List,
  ListItem,
  Menu,
  MenuItem,
  Tabs,
  PrimaryTab,
  SecondaryTab,
  Ripple,
  Chip,
  InputChip,
  FilterChip,
  SegmentedButtonSet,
  SegmentedButton,
  Elevation,
  FilledSelect,
  OutlinedSelect,
  SelectOption,
} from './md';
export type { MenuItemCloseMenuDetail, SegmentedButtonSetSelectionDetail } from './md';

/**
 * 面向应用的封装组件。
 *
 * `Dialog` / `Icon` / `IconButton` 与 `./md` 的同名原始包装**冲突**，因此
 * `md` 的原始包装不从这里导出——需要它们时走子路径 `…/md`
 * （如 `import { Icon as MdIcon } from '…/md'`）。
 */
export { Button } from './Button';
export { IconButton } from './IconButton';
export { Icon } from './Icon';
export { Dialog } from './Dialog';
export { ContextMenu } from './ContextMenu';
export type { ContextMenuItem } from './ContextMenu';
export { MarqueeText } from './MarqueeText';
export { Sparkline } from './Sparkline';
export { FileListSkeleton } from './FileListSkeleton';

/** Shadow DOM 基础层：插件 UI 挂载时必须 adopt（见 `shadow.ts` 顶部说明）。 */
export { uiBaseStyles, uiBaseCssText, typescaleStyles, typescaleStyleSheet } from './shadow';
