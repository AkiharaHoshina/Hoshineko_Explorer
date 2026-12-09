# @hoshineko/plugin-cli

HoshinekoFM 插件开发 CLI（P0-B）：`create` / `build` / `pack` / `doctor` / `link` / `unlink` / `dev` / `test`。

- 构建器：esbuild（UI 走运行时 shim，后端内联 SDK）
- 产物：`dist/` 是**可直接安装的插件目录**；`pack` 额外产出 zip + SHA-256 旁车
- 包状态：私有工作区包，未发布 npm（`private: true`）

## 命令

| 命令 | 说明 |
| --- | --- |
| `create <dir>` | 生成工程，模板 `ui-backend`（默认）/ `ui-only` / `backend-only`；目录非空拒绝 |
| `build` | 构建到 `dist/`（唯一临时目录 → 备份旧产物 → 提升；失败不丢旧产物） |
| `pack` | 干净构建 + 规范权限/时间戳/顺序 → `<id>-<version>.zip` + `.sha256` + `integrity.json` |
| `doctor` | 只读诊断：Node、esbuild、manifest、源入口、`zip`/`unzip`、既有 dist 一致性 |
| `link` | 构建并登记 dev 注册表（`plugins-dev.json`）；宿主按 `generation` 重载 |
| `unlink` | 从 dev 注册表移除（`--id` 或 `--root`） |
| `dev` | 构建/登记后监听源码，debounce 重建并递增 generation；Ctrl+C 移除登记 |
| `test` | `doctor` + 构建 |

选项：`--root <dir>`（build/pack/doctor/link/dev/test）、`--out <dir>`（build/link/dev）、
`--out-file <zip>`（pack）、`--registry <file>`（link/unlink/dev）、`--id <id>`（unlink）、
`create --template/--id/--name`。

## 工程结构（create 生成）

```text
manifest.json          # id / apiVersion / 贡献点，唯一权威
hoshineko.config.mjs   # 构建入口映射（纯 JS 对象，不依赖 CLI 已安装）
src/ui/main.jsx        # UI（React；react 由构建器 alias 到宿主实例）
src/backend/index.mjs  # 后端（@hoshineko/plugin-sdk-node）
package.json           # scripts: build / pack / doctor
```

```js
// hoshineko.config.mjs
export default {
  manifest: 'manifest.json',
  ui: { main: 'src/ui/main.jsx' },   // 键 = manifest view.id
  backend: 'src/backend/index.mjs',
  files: ['README.md'],              // 额外原样复制
  minify: false,
  sourcemap: false,
};
```

构建后 `manifest.json` 的入口会被改写为 `ui/<viewId>/index.js`（可带 `chunks/`）与
`backend/index.mjs`，因此安装目录里只有运行所需文件。

### 输出安全

- 输出目录**不能**是项目根或祖先；`--out .` / `--out ..` 会被拒绝。
- 覆盖已存在目录时，目录必须为空或带 `.hoshineko-build.json`（本 CLI 写出的 marker），
  否则拒绝——不会删除无法识别的目录。
- 产物里不允许符号链接/特殊文件（宿主安装器同样拒绝）；`files` 不能覆盖 `ui/`、`backend/`、`manifest.json`。
- 构建先落到唯一临时目录；提升时把旧 `dist/` 改名为备份，失败会回滚。
  这是「编译失败保留旧产物 + 换目录失败可回滚」，不是跨文件系统的绝对原子替换。

## UI 运行时约束（为什么不重复 React/Material）

插件 UI 与宿主同 realm。构建器把 `react`、`react-dom/client`、`react/jsx-runtime`
alias 到宿主 `api.React` / `api.createRoot` 的绑定；**作者模块由入口动态 import**，
所以 `createContext` / `memo` / `forwardRef` 等模块级初始化在 runtime 注入之后执行，可正常使用。

- `import { useState } from 'react'`、自动 JSX、`Fragment` / `StrictMode` / `Suspense` 均为宿主真实值。
- 支持两种入口：`export function mount(container, api)` 或 `export default` 组件
  （`memo()` 包装的对象也算）。
- `import '@material/web/...'`、`lit`、`@akiharahoshina/hoshineko-explorer-ui` 会**构建失败**：
  组件从 `api.ui` 取（`const { Button } = api.ui`）。
- `import './x.css'` 会**构建失败**（样式请用内联 style 或自建 `<style>`，避免泄漏到宿主）。
- 在 `mount()` 之前创建 JSX 元素/调用 hook 仍会抛「运行时尚未初始化」；模块级
  `createContext`/`memo` 等配置调用是安全的（入口会在 runtime 注入后才 import 作者模块）。

## 后端约束

- 后端入口必须自包含；构建器把 `@hoshineko/plugin-sdk-node` 内联进产物。
- 原生后端（`backend.kind = "native"`）原样复制并恢复 `0755`。
- 运行期只依赖 Node 标准库（宿主用 `ELECTRON_RUN_AS_NODE=1` 启动）。

## 可复现打包（当前范围）

- `dist/` 里会带 `.hoshineko-build.json`（覆盖保护的 marker）；`pack` 不会把它打进安装包。
- 文件按路径排序、权限归一（普通文件 0644，native 后端 0755）、固定 mtime（2000-01-01Z）、
  `zip -X`，调用 zip 时只保留 PATH/TZ/LANG 环境。
- `integrity.json` 记录每个文件的 `size/mode/sha256`（不含自身与 marker）。
- 归档条目必须与预期文件集合完全一致；根目录必须有 `manifest.json`。
- **同一工具链、同一平台**下同输入应得到相同 SHA-256（测试守护）；不承诺不同 `zip`
  版本之间字节一致。

**不等于安装器校验**：用户可以手工造 zip；严格解压、限额、路径/链接检查属 P0-C。
签名与市场信任链不在本阶段。

## 当前限制

- `dev` 是 generation 重载（UI 重挂载 + 后端重启），不是 HMR；暂无聚合日志/独立 dev 宿主。
- dev 条目当前覆盖同 id 安装目录（MVP），不是设计稿里的「正式插件不被遮蔽」。
- 配置只支持 JS 对象（不执行 TS 配置）；没有跨语言 adapter。
- 未发布 npm：在宿主仓库内用 `node packages/plugin-cli/src/cli.js …` 或
  `pnpm --filter @hoshineko/plugin-cli exec hoshineko-plugin …`。
