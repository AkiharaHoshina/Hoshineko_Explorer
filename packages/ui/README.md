# @akiharahoshina/hoshineko-explorer-ui

Hoshineko Explorer 的 React + `@material/web` 组件库，以及插件 UI 在 Shadow DOM 里
挂载时需要的**基础样式层**。

宿主与插件共用同一份实例：`react` / `react-dom` / `@lit/react` / `@material/web`
都是 `peerDependencies`——插件如果自己打包一份，`customElements.define` 会抛
`already defined`（表现为白屏）。

## 安装

```bash
pnpm add -D @akiharahoshina/hoshineko-explorer-ui
```

（GitHub Packages 需要 `read:packages` 权限的 token，见宿主的 README。）

## 用法

```tsx
import { Button, Dialog, Icon, MarqueeText } from '@akiharahoshina/hoshineko-explorer-ui';
```

按需子路径（避免整包进 chunk）：

```ts
import { OutlinedTextField } from '@akiharahoshina/hoshineko-explorer-ui/md';
import { ContextMenu } from '@akiharahoshina/hoshineko-explorer-ui/context-menu';
```

## 插件 UI：Shadow DOM 挂载

```ts
import {
  uiBaseStyles,
  typescaleStyleSheet,
} from '@akiharahoshina/hoshineko-explorer-ui/shadow';

const shadow = host.attachShadow({ mode: 'open' });
shadow.adoptedStyleSheets = [
  themeSheet,           // 宿主解析好的变量表（必须；见下）
  ...(uiBaseStyles ? [uiBaseStyles] : []),
  ...(typescaleStyleSheet ? [typescaleStyleSheet] : []),
  pluginSheet,
];
```

**三件必须一起给，缺一就会「样式丢了」**：

| 产物 | 少了会怎样 |
| --- | --- |
| `theme.css` / 宿主注入的变量表 | `:root` 在 shadow 树里不匹配任何元素 → 主题整份失效 → 组件透明/黑块 |
| `uiBaseStyles` | `md-icon` 变成 `folder` 字面文字；滚动条回退系统默认 |
| `typescaleStyleSheet` | 文档级 adopted sheet 不进 shadow → 字号体系与宿主不一致 |

`theme.css` 的选择器是 `:root, :host`（不是 `:root`），因此同目录的
`…/theme.css` 既可以给文档用，也可以直接塞进 shadow root。

## 约束

- **只在浏览器/DOM 环境使用**：模块顶层注册自定义元素，Node/SSR 不可 import。
- **类名与 DOM 结构不要改**：宿主 110+ 套 e2e 依赖它们。
- 组件 CSS 对 `--md-sys-color-*` **零 fallback**，主题变量必须存在。
