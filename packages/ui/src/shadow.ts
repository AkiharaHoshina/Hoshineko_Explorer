import { styles as typescaleStyles } from '@material/web/typography/md-typescale-styles.js';

/**
 * Shadow DOM 基础层（ui 包产物之一）。
 *
 * 为什么需要它：**普通 CSS 规则不穿 shadow 边界**。插件 UI 在
 * `shadow.adoptedStyleSheets` 里渲染宿主组件时，`src/index.css` 里那些
 * 文档级规则一条都不会生效，于是出现两类静默故障：
 *
 * 1. `md-icon` 显示成字面文字（`--md-icon-font` 没赋值 → 回落到未加载的
 *    默认字体族，`folder` / `account_tree` 被当文字画出来）；
 * 2. 滚动条变回系统默认样式（`::-webkit-scrollbar` 规则不匹配 shadow 内元素）。
 *
 * 用法（宿主挂载插件 UI 时）：
 * ```ts
 * const ui = '@akiharahoshina/hoshineko-explorer-ui';
 * shadow.adoptedStyleSheets = [
 *   themeSheet,        // 由 theme.css 文本构造，或挂载时把宿主 :root 变量写进 shadow
 *   uiBaseStyles,      // 本模块
 *   typescaleStyleSheet, // 本模块（document 级 adopted sheet 不进 shadow 树）
 *   pluginSheet,
 * ];
 * ```
 *
 * 注意：
 * - `@font-face` **不用**放进来——字体声明是 document 级的，shadow 内可直接引用。
 * - `color-scheme` 是继承属性，会自动穿进来，不必重复声明。
 * - `--md-sys-color-*` 是自定义属性、会继承，插件同 document 时天然可用；
 *   但跨 document（WebContentsView）时必须由 `mount()` 显式注入。
 */

/**
 * shadow 根的基础样式文本。宿主可直接构造成 `CSSStyleSheet` 复用
 * （多个插件 root 共享同一份构造样式表，解析一次、内存开销可忽略）。
 */
export const uiBaseCssText = `
/* shadow 宿主自身的基础排版：文档级 body/:root 规则不穿 shadow 边界 */
:host {
  display: block;
  font-family: 'Google Sans VF', 'Noto Sans SC', 'Inter', system-ui, Avenir, Helvetica, Arial, sans-serif;
  line-height: 1.5;
  font-weight: 400;
  color: var(--md-sys-color-on-background, #e6e0e9);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

/* 图标字体：这两条是元素选择器，不写进 shadow 就会显示图标名字面文字 */
md-icon {
  --md-icon-font: 'Material Symbols Rounded Variable';
  vertical-align: middle;
}

/* 实心图标：字体是可变轴字体（FILL 0-1，默认 0），md-icon 不处理 filled 属性 */
md-icon[filled] {
  font-variation-settings: 'FILL' 1;
}

/* 表单控件不继承字体（UA 样式），需要显式 inherit */
button,
input,
select,
textarea {
  font-family: inherit;
  font-size: inherit;
}

/* 滚动条统一 M3 化（与 src/index.css 的文档级规则保持一致） */
::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

::-webkit-scrollbar-track {
  background: transparent;
}

::-webkit-scrollbar-thumb {
  background: var(--md-sys-color-outline-variant, #49454f);
  border-radius: 4px;
}

::-webkit-scrollbar-thumb:hover {
  background: var(--md-sys-color-outline, #938f99);
}

::-webkit-scrollbar-corner {
  background: transparent;
}

/* Dashboard 等处的入场动画（原在 src/index.css，随基础层一并提供） */
@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(10px);
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.fade-in {
  animation: fadeIn 0.3s cubic-bezier(0.2, 0, 0, 1);
}
`;

/**
 * 已构造的 shadow 基础样式表（构造型样式表可在任意多个 shadow root 间共享）。
 *
 * 运行环境不支持 `CSSStyleSheet` 构造器时返回 `null`——调用方应改用
 * `shadow.innerHTML = '<style>' + uiBaseCssText + '</style>'` 之类的兜底。
 */
export const uiBaseStyles: CSSStyleSheet | null = (() => {
  if (typeof CSSStyleSheet === 'undefined' || !('replaceSync' in CSSStyleSheet.prototype)) {
    return null;
  }
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(uiBaseCssText);
    return sheet;
  } catch {
    return null;
  }
})();

/**
 * `@material/web` 的排版样式表。
 *
 * `src/material-web.ts` 在宿主里把它 push 到 `document.adoptedStyleSheets`，
 * 但**文档级 adopted sheet 不作用于 shadow 树**——插件 shadow 里的
 * `md-*` 宿主元素需要自己 adopt 一份，否则字号体系与宿主不一致。
 */
export { typescaleStyles };

/** `@material/web` 排版样式表（构造型）。取不到时为 `null`。 */
export const typescaleStyleSheet: CSSStyleSheet | null =
  (typescaleStyles as { styleSheet?: CSSStyleSheet }).styleSheet ?? null;
