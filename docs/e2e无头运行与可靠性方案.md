# e2e 无头运行与可靠性方案

> 目标：e2e 全量（124 套）**不占用户桌面**、**不依赖 Xorg**、不需要 root，
> 并且失败时**一次就能定位**，而不是靠多写 sleep / 多重试硬扛。
>
> 本文记录 2026-11-29 实测得到的可行方案、已验证的坑，以及后续改进路线。
> 标「**待复验**」的条目是尚未跑够次数确认的结论。

## 一、结论摘要

| 项 | 结论 |
| --- | --- |
| 真无头怎么做 | `mutter --headless --wayland --no-x11` + `WAYLAND_DISPLAY=<私有名>`，桌面 **0 窗口**，无需 root、无需 Xorg |
| 虚拟显示器尺寸 | **必须大于窗口尺寸**（建议 `1920x1080`）——尺寸相同会被判「已最大化」 |
| 每轮全量 | **新起一个 mutter 实例**（同一实例连跑多轮后出现用例连挂，怀疑状态累积，待复验） |
| 已知不兼容 | `minimize()` / `restore()` 之后该窗口 compositor 停止出帧（本机 headless 限定）；需 `capturePage()` 踢帧 |
| 禁止依赖 | Xvfb（需装包 + 实质是 X11）、Electron 自带 `--ozone-platform=headless`（本机 SIGSEGV） |

## 二、无头跑法（Wayland-only，不碰 Xorg）

### 2.1 起合成器

```bash
# 私有显示名 + 虚拟显示器（无需 root、无需 Xorg；--no-x11 明确不启 Xwayland）
mutter --headless --wayland --no-x11 \
       --wayland-display hoshineko-e2e \
       --virtual-monitor 1920x1080 \
       >/tmp/opencode/mutter.log 2>&1 &

# 等到 socket 就绪（/run/user/<uid>/hoshineko-e2e）
while [ ! -e "/run/user/$(id -u)/hoshineko-e2e" ]; do sleep 0.2; done
```

要点：

- `--headless`：无外设显示服务器，不抢占真实输出；
- `--virtual-monitor WxH`：必须显式给，否则没有输出、窗口无处可映射；
- **尺寸要大于被测窗口默认尺寸**（1400×900）。虚拟显示器与窗口同尺寸时，
  合成器直接判定窗口「已最大化」——`win.isMaximized()` 初始即为 `true`，
  「点最大化」实际变成「还原」（e2e 15 踩中，见 §3 K1）；
- 不要传 `DISPLAY`，不要安装/启动任何 X server。

> ⚠️ 手工这样起 mutter 会立刻把真实会话的 `WAYLAND_DISPLAY` 改成测试值
> （mutter 的 `set_gnome_env()`，见 §2.5）。日常请直接用 §2.2 的 runner；
> 这一节只用于理解/排查。

### 2.2 跑用例

```bash
pnpm run e2e:headless                         # 全量（先 build）
bash scripts/e2e/run-headless.sh /tmp/opencode/e2e.log \
     scripts/e2e/01-file-list.test.cjs        # 单跑
```

runner（`scripts/e2e/run-headless.sh`）自带：每次唯一的 display 名、起停 mutter、
单用例超时/重试、会话环境快照与恢复、按失败数返回退出码。**不要再手工
`export WAYLAND_DISPLAY=...` 跑用例**，原因见 §2.5。

### 2.3 全量循环

```bash
pnpm run e2e:headless
```

`RETRIED` 列表是重点关注对象：它不是「通过」，而是**还没定性的 flake**（P1-4）。

> 历史版本在文档里内联过一份等价脚本（固定 display 名 + 裸 `export`），
> 已删除。手工裸 `export` 还会把测试环境留在自己的 shell 里，配合 mutter 的
> 导入更容易踩 §2.5，日常统一走 runner。

### 2.4 为什么不用另外两条路

| 方案 | 状态 | 原因 |
| --- | --- | --- |
| `xvfb-run -a` | 放弃 | 需 `xorg-x11-server-Xvfb`（本机未装、装它还要 root）；本质是 X11，与「不要依赖 xorg」冲突 |
| `electron --ozone-platform=headless` | 放弃 | 本机实测 `SIGSEGV`（`--disable-gpu` 亦然），Electron 43 不可用 |
| niri「隐藏工作区」 | 保底 | 需 `HOSHINEKO_E2E_HIDDEN_WS=1`；窗口仍会在真实会话里创建/映射，**会闪一下焦点**，只在 headless 不可用时启用 |

### 2.5 会话环境不能导入（2026-12 事故）

根因在 **mutter 自己**：`mutter --headless --wayland-display X` 创建 socket 后会调用
`set_gnome_env ("WAYLAND_DISPLAY", X)`（`src/wayland/meta-wayland.c`）。没有
gnome-session 时它回退到 `org.freedesktop.DBus.UpdateActivationEnvironment`，而本机
dbus-broker 会把这个变量同步进 `systemd --user`。所以**每次无头 e2e 启动 mutter 都会
把真实会话的 `WAYLAND_DISPLAY` 改成测试值**，与是否有人手动导入无关。之后所有
D-Bus 激活的应用（`.desktop` 里 `DBusActivatable=true`，如 Telegram / Nautilus）
由 `systemd --user` 拉起，拿到不存在的 socket → `Failed to create wl_display` /
core dump；而 wofi 直接 exec 的应用不受影响，所以现象是「启动器打不开，终端能开」。

另外，手动在 e2e shell 里做全量导入（`dbus-update-activation-environment --all`、
不带变量名的 `systemctl --user import-environment`）仍然要禁止——它会把 PATH、
`PWD` 等整套环境一起灌进会话，问题同类且更难排查。

注意 systemd 用户管理器环境和 D-Bus 激活环境是两份状态：

- `systemctl --user show-environment` 只能确认前者；
- 修复/导入一律显式列变量名：`dbus-update-activation-environment --systemd VAR=val`
  会同时写 D-Bus 激活环境与 systemd；只跑 `systemctl --user set-environment`
  修不到 D-Bus 那份；
- 不要用重启 `dbus-broker` 来「清环境」（影响面大，且 systemd 那份污染还在）。

发生后的止损：

```bash
systemctl --user set-environment WAYLAND_DISPLAY=<真实 display>
dbus-update-activation-environment --systemd WAYLAND_DISPLAY=<真实 display>
# 可选：重启继承旧环境的常驻服务（不是修复环境源头的必需步骤）
systemctl --user restart xdg-desktop-portal xdg-desktop-portal-gtk xdg-desktop-portal-gnome
```

runner 在 mutter 就绪后立即写回快照（把污染窗口压到 1 秒内），之后每个用例再校验一次；
但它**不是隔离**：D-Bus 激活环境没有公开 getter，只能「写入正确值」；要彻底隔离，
只渲染的用例可以加 `dbus-run-session`，桌面集成类用例必须用独立用户 / 完整隔离会话
（私有 bus + 真实 `systemctl --user` 是混合状态，行为会变）。

## 三、无头环境实测坑点

> 前提：下面 K2 的「帧停摆」是本轮最花时间的坑，**根因是 headless mutter
> 在窗口被最小化后不再为该窗口合成帧**（真实桌面会恢复，产品无缺陷）。

### K1 虚拟显示器尺寸 = 窗口尺寸 → 窗口「天生最大化」

- 现象：`15-title-bar` 点最大化后 `isMaximized()` 反而变 `false`，菜单不切「还原」。
- 证据：`mutter --headless --virtual-monitor 1400x900` + 1400×900 窗口，
  启动后 `win.isMaximized() === true`、`getBounds()` 已是整屏。
- 修法：虚拟显示器改 `1920x1080`；用例侧再加一道防御——最大化前若已最大化，
  先 `unmaximize()` 并等图标回到 `crop_square`。

### K2 `minimize()` / `restore()` 之后 compositor 停止出帧

- 现象：真实 `minimize()` → `restore()` 之后，**下一次 reload 的文档里**
  `requestAnimationFrame` 与 `ResizeObserver` 永不回调（`setTimeout` 正常）。
  于是 `react-virtualized-auto-sizer` 永远测到 0 尺寸
  （`<div data-auto-sizer>` 无子节点），文件列表空白，窗口 resize 也不自愈。
- 影响面：`15-title-bar`（GNOME 模拟段真的最小化过一次）以及任何
  「minimize 后还要继续断言渲染」的用例。
- 已验证无效：`webContents.setBackgroundThrottling(false)`、
  `disable-backgrounding-occluded-windows` + `disable-renderer-backgrounding`。
- 修法分两层：
  1. **harness 统一兜底**：`createTestWindow()` 建窗后 + 每次 `did-finish-load`
     自动调 `pumpFrames(win)`（内部 `webContents.capturePage()`，轮询到 rAF
     真的回调为止）。这样「新窗口第一次渲染」不再随机把列表渲染成空白
     （实测第二个窗口 rAF 静止的概率很高，105b 的偶发失败即此）。
  2. **用例侧不要指望「踢活」能治好被最小化过的窗口**：capturePage 对该场景
     只是**偶发**有效（实测 4 连跑反复挂、`屏幕状态` 里 `rafFlowing:false`）。
     可靠做法是**换窗口**——新窗口一定拿帧。`15-title-bar` 的最小化段结束后
     关旧窗、开新窗继续断言（关窗顺序必须「先建后关」，否则 Electron
     默认「最后一个窗口关闭即退出」会让测试进程静默死亡、无任何输出）。
- 产品影响：**无**。真实桌面上窗口重新可见会自动恢复；这里只是合成器不产帧。

### K3 多窗口：后开的窗口会「遮挡降级」先开的窗口

- 现象：`105-dashboard-off-startup` 的 105b 偶发失败——旧窗口（仪表盘）还在，
  reload 后的新文档里 `AutoSizer` 测到 0，列表空白。
- 已做：harness 追加 `--disable-backgrounding-occluded-windows`、
  `--disable-renderer-backgrounding`（对 K2 的 minimize 无效，对遮挡是否有效**待复验**）。
- 兜底：仍然用 `pumpFrames()`。

### K4 新窗口首屏是「空壳 → 再建标签页」

- 现象：`createTestWindow()` 之后的第一帧，DOM 里可能只有侧边栏/标题栏，
  标签页文本为空、`.tab-title` 一个都没有，约 1.5s 后才出现真实标签页与文件列表。
- 含义：**窗口刚建好就立即断言**会踩空；`waitFor` 轮询本身没问题，
  但「失败时只吐 `waitFor timeout: <expr>`」会让人误以为是产品坏了。
- 处置：慢机/无头下把「首屏就绪」超时放宽到 20s；并把诊断信息补进失败消息（§4 P0-2）。

### K5 同一 mutter 实例连跑多轮会劣化（待复验）

- 现象：同一 `WAYLAND_DISPLAY` 连续跑多轮 105/15 后，失败面变大
  （同一用例前一轮过、后一轮挂）。
- 处置建议：每轮全量**新起 mutter**，跑完 `kill`；单条用例调试可复用。

## 四、可靠性改进路线

> 判据：**失败必须能自解释**；flake 必须作为指标暴露，不能被重试掩盖。

### P0（最高性价比，先做）

1. **失败自动留证据**——**已落地**：`h.run` 捕获异常时自动
   - `capturePage()` 截图 → `${HOSHINEKO_E2E_ARTIFACTS:-/tmp/opencode/artifacts}/<用例名>-<时间戳>.png`
   - `failureSnapshot()` 屏幕状态（视图 / 列表条数 / AutoSizer / 对话框 /
     右键菜单 / 焦点 / 路径 / rAF 是否流动 / 正文前 200 字）
   - 两者都直接拼进失败输出（不再需要手写调试脚本复现）
   - 未做：渲染进程 console 尾 / 主进程日志尾（下一轮补）
2. **`waitFor` 自诊断**：超时不再只吐表达式，而是「我看到了什么」
   ——**已落地**（`failureSnapshot`，见 §五）。
3. **帧看门狗**：建窗 / `did-finish-load` 自动 `pumpFrames`——**已落地**；
   被最小化过的窗口改用「换窗口」（见 K2）。
4. **`--only <子串>` 过滤**——**已落地**：`pnpm exec electron scripts/e2e/105-*.test.cjs --only 105c`
   （也支持 `HOSHINEKO_E2E_ONLY=105c`），未命中的用例直接跳过，单条迭代 5s 级。

### P1（确定性规则，改测试习惯）

1. 测试模式注入 `*{transition:none!important;animation:none!important;scroll-behavior:auto!important}`，
   消灭「等动画落定」这一类问题（27c、15、62 等）。
2. **真实坐标点击只留给命中测试本身**（约 10 个用例），其余改 DOM `el.click()` /
   合成事件——软件渲染下 `elementFromPoint` 与坐标点击都不稳。
3. `waitStable(expr, quietMs)`：值连续 N ms 不变才算落定，替换「sleep 后采样」。
4. **重试不许掩盖问题**：汇总里统计「需要重试才通过」的用例，strict 模式下非 0 即失败。

### P2（用例隔离）

现状：同一 suite 内多个 case 共享 localStorage、主进程模块级单例
（特权助手、对象枚举 3s 缓存）、窗口集合——已出现 86c→86e 的 localStorage 泄漏、
83/99 的助手跨用例存活。做法：harness 提供 `resetAppState()`
（清 localStorage + 关闭遗留窗口 + 复位模块级 store），`h.run` 前后自动调用。

### P3（分层，长期最省时间）

目前**没有任何单元测试**，路径解析、排序/分组、`focusZones` 序列、
`searchLimit` 解析等纯函数全靠 e2e 覆盖——慢且脆。

- 加 Vitest（不碰 Electron）：`src/utils/*` 纯函数 + 少量 `testing-library` 组件测试；
- e2e 只保留「跨进程 / 真实文件系统 / 真实 D-Bus / 键盘焦点链」；
- 目标：e2e 从 124 套降到 ~70 套，全量 25 分钟降到 12 分钟以内。

### 备选：Playwright Electron

`_electron.launch()` + locator 自动等待 + trace viewer（失败自动录 trace 可回放）
是业界最可靠的 E2E 形态，但对 124 套自研 harness 是全量重写。
**不建议现在做**；新写的用例可用它起步，老用例按 P0→P3 渐进。

## 五、本次已落地的改动

| 文件 | 改动 |
| --- | --- |
| `scripts/e2e/harness.cjs` | ① `pumpFrames(win)`（踢帧，轮询到 rAF 回调）② 建窗后 + 每次 `did-finish-load` 自动踢帧 ③ `failureSnapshot(win)` + `waitFor` 超时 / `h.run` 失败自动附「屏幕状态」④ 失败自动截图（`saveFailureArtifact`）⑤ `--only <子串>` 用例过滤 ⑥ `disable-backgrounding-occluded-windows` / `disable-renderer-backgrounding` ⑦ 保留 `parkE2EWindows()`（`HOSHINEKO_E2E_HIDDEN_WS=1` 的隐藏工作区兜底） |
| `scripts/e2e/15-title-bar.test.cjs` | 最大化前先 `unmaximize()` + 等图标回 `crop_square`；最小化段结束后**换窗口**继续（不依赖帧恢复） |
| `scripts/e2e/105-dashboard-off-startup.test.cjs` | 「首屏就绪」等待放宽到 20s（无头软件渲染下建窗更慢） |

验证记录（`mutter --headless`，虚拟显示器 1400×900 与 1920×1080 各跑过）：

**单套连跑**

- `15-title-bar`：1400×900 连跑 4 次、1920×1080 连跑 2 次，全绿；
- `105-dashboard-off-startup`：1400×900 连跑 3 次（每次 4 例）+ 1920×1080 1 次，全绿。

**全量 124 套（2026-11-29，`mutter --headless --virtual-monitor 1920x1080`，失败重试 1 次）**

```
===== HEADLESS pass=121 fail=3
FAILED: 21-keyboard-nav / 22-dir-size / 69-settings-appearance-preview
```

- **重试后通过的 flake：0 例**——`RETRIED` 列表恰好等于 `FAILED` 列表（这 3 套两次都没过），
  说明本轮没有「靠重试蒙过去」的用例，剩下的 3 套是**确定性失败**，需单独定位。
- 桌面侧：niri 窗口数跑前/跑后不变，全程无测试窗口出现在真实会话。

**这 3 套已定位并修复**（都不是产品缺陷，全部是「用例假设随实现/仓库状态漂移」；
修复后各套在本机 `mutter --headless` 上连跑验证：21 ×3 轮（11 例全绿）、22 ×2 轮、
69 ×2 轮）：

| 套件 | 根因 | 修法 |
| --- | --- | --- |
| `21-keyboard-nav` | ① **21d** 只造 30 个文件，但目标条目算作 `f{3*cols}`——网格列数由窗口宽度决定，本机 11 列 → 需要 33 项，目标根本不存在（`elementCenter not found`）② **21f/21h** 用「渲染条数 ≥ 10」当「列表就绪」信号，而 react-window 只渲染视口内的行：前置用例把 `settings.iconSize` 留成 128px 后行高达 80px，13 项里只放得下 9 行 → 条件永远不成立 | ① 文件数 30 → 60（覆盖到 20 列）② 就绪判定改成「首项 `data-path` 已渲染」；21f 列表段显式写 `iconSize: 48` 消除对前置用例的依赖 |
| `22-dir-size` | **22b/22c** 直接对 `node_modules` 行右键，但该行在仓库顶层目录里排第 10+ 位：react-window 的 overscan 让它**存在于 DOM 却在容器外**（实测 `el.top=958` vs 容器底 `838`），注入的右键落在列表外被丢弃 → `.context-menu` 永不出现 | 右键前 `h.scrollIntoView(win, sel)`（该 helper 会滚动 shadow 内 scroller 并校验元素真进了视口） |
| `69-settings-appearance-preview` | 断言「滚动 600px 后预览吸顶」，但 sticky 受包含块 `.settings-section`（约 768px 高）约束，滚到 section 末尾附近预览会随内容移出——原值 600 正好压在边界上（`gap=-21`），图标放大到 96px 后边界前移就必挂 | 滚动量 600 → 300（已越过预览自然位置约 107px，且留足余量），并在用例里写明这个区间限制 |

**修复后复跑全量（同日，`mutter --headless --virtual-monitor 1920x1080`，失败重试 1 次）**

```
===== HEADLESS pass=124 fail=0
RETRIED（flake，需排查）:
  scripts/e2e/107-gpu-multi-vendor.test.cjs
```

- **124/124 全绿**，21 / 22 / 69 三套均通过（修复生效）。
- `107-gpu-multi-vendor` 首次失败、重试通过。**已定位并修复**（见下），
  修复后 `--only 107f` 连跑 8 次全绿、整套 107 连跑 2 次全绿（6 例）。

**107f 的根因**：地址栏手输不存在的实例（`objects://gpu/intel-999`）后，应用是
**异步**把路径归一为 `objects://gpu`（实测 Enter 后 ~100ms）。用例拿
`object-row 数量 === 1` 当「导航完成」信号——但这个条件在**上一页就已成立**，
于是过早点击 `.omnibar-trigger` 进编辑态，`enterEdit` 抓到的 `currentPath` 还没修正，
读到的地址是 `objects://gpu/intel-999`（或归一过程中的空串）。6 次单跑复现 3 次。
修法：等**面包屑**丢掉无效实例段（面包屑与地址栏同源于当前路径）再读，属「换一个
真正随状态更新的信号」而非加 sleep。
- 桌面侧：跑前/跑后 niri 窗口数不变，全程 0 个测试窗口出现在真实会话。

## 六、已知限制（不做的事）

- 不支持 Xorg / Xvfb：需要额外装包，且属于「依赖 xorg」，与目标冲突。
- 不模拟窗口管理器语义（平铺 vs 堆叠、最大化动画）：headless mutter 的 WM 行为
  与 niri 不同，`15` 这类用例保留「真实 niri 会话单跑复核」的通道。
- 不用重试掩盖 flake：重试只用于已归类的环境性时序问题，并在汇总里显式计数。
