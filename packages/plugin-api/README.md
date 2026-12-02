# @hoshineko/plugin-api

插件公开契约的类型包（P0-A，`private: true`，以源码形式被消费）。

- `manifest.ts`：`PluginManifest` 与贡献点类型（对应 `contracts/manifest.schema.json`）
- `protocol.ts`：wire 协议常量与消息类型（对应 `contracts/protocol.json` / `methods.json`）
- `ui.ts`：`mount(container, api)` 的 UI ABI

## 状态

- 类型已落地，但**尚未接线**：`src/components/PluginView.tsx` 仍用自己的
  `PluginUiApi`；下一步应改为 `implements`/类型断言本包，防止漂移。
- 暂无构建产物与 `.d.ts`（沿用 UI 包「发布源码」的约定）；发布前再补 declaration build。
- 生成器尚未实现：当前类型是手写，后续目标是从 `contracts/` 生成 DTO，
  生成物有 diff 则 CI 失败。

## 使用（将来）

```ts
import type { PluginManifest } from '@hoshineko/plugin-api/manifest';
import type { PluginUiApi } from '@hoshineko/plugin-api/ui';
```
