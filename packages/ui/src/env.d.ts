/**
 * 让包内 `import './X.css'` 在独立 typecheck（`tsc -p packages/ui/tsconfig.json`）
 * 下也有类型。消费方（Vite）本来就会处理 CSS 导入，这里只是补齐声明。
 */
declare module '*.css';
