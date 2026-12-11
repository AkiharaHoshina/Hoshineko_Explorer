#!/usr/bin/env bash
# 无头 e2e runner（Wayland-only，带会话环境守卫）
#
# 用法：
#   scripts/e2e/run-headless.sh [日志] [测试文件 ...]
#   scripts/e2e/run-headless.sh /tmp/opencode/e2e.log scripts/e2e/18-system-integration.test.cjs
#
# 环境变量：
#   HOSHINEKO_E2E_WS       覆盖 display 名（默认 hoshineko-e2e-$$，每次唯一）
#   HOSHINEKO_E2E_TIMEOUT  单个用例超时秒数（默认 240）
#   HOSHINEKO_E2E_WORKDIR  mutter 日志与默认 e2e 日志目录（默认 /tmp/opencode）
#
# 定位：这是「泄漏后止损」，不是隔离。
#   - 根因：mutter --headless 创建 socket 后会调用 set_gnome_env()，把
#     --wayland-display 的值写进真实会话（无 gnome-session 时回退到
#     D-Bus UpdateActivationEnvironment；本机 dbus-broker 会同步到 systemd --user）。
#     所以每次无头 e2e 启动 mutter 都会污染一次会话，必须在就绪后立刻写回快照。
#   - 能防/补：本次运行期间，会话的 WAYLAND_DISPLAY/DISPLAY/NIRI_SOCKET 被改成
#     测试 display 时，mutter 就绪后、每个用例后、退出时都会写回启动时的快照；
#   - 做不到：阻止 mutter 自己写那一次；D-Bus 激活环境没有公开 getter，
#     只能「写入正确值」，不能断言已复原；
#   - 真正的隔离见 docs/e2e无头运行与可靠性方案.md §2.5：只渲染的用例可加
#     `dbus-run-session`，桌面集成类用例必须用独立用户/完整隔离会话。
set -u
# 防止从 Electron 宿主/工具链继承的 ELECTRON_RUN_AS_NODE=1：否则
# `pnpm exec electron` 会以纯 Node 运行测试文件，harness 里的
# protocol.registerSchemesAsPrivileged 直接 undefined。
unset ELECTRON_RUN_AS_NODE

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd -- "$SCRIPT_DIR/../.." && pwd)
RUNTIME=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
WS=${HOSHINEKO_E2E_WS:-hoshineko-e2e-$$}
SOCK="$RUNTIME/$WS"
TIMEOUT=${HOSHINEKO_E2E_TIMEOUT:-240}

WORK=${HOSHINEKO_E2E_WORKDIR:-/tmp/opencode}
mkdir -p "$WORK" 2>/dev/null || WORK=$(mktemp -d "${TMPDIR:-/tmp}/hoshineko-e2e.XXXXXX")
LOG=${1:-$WORK/e2e-headless.log}
[ $# -gt 0 ] && shift
if [ $# -gt 0 ]; then TESTS=("$@"); else TESTS=("$ROOT"/scripts/e2e/*.test.cjs); fi

TRACKED=(WAYLAND_DISPLAY DISPLAY NIRI_SOCKET)
declare -A SAVED=()

session_env() { systemctl --user show-environment 2>/dev/null | sed -n "s/^$1=//p"; }

cd "$ROOT" || { echo "仓库不存在: $ROOT" >&2; exit 1; }
command -v mutter >/dev/null 2>&1 || { echo "缺少 mutter（GNOME 的 headless 合成器）" >&2; exit 1; }
command -v pnpm >/dev/null 2>&1 || { echo "缺少 pnpm" >&2; exit 1; }

for v in "${TRACKED[@]}"; do SAVED[$v]=$(session_env "$v"); done

if [ -z "${SAVED[WAYLAND_DISPLAY]}" ]; then
  echo "[guard] 读不到会话 WAYLAND_DISPLAY，拒绝运行（泄漏后无法恢复）" >&2
  exit 2
fi
case "${SAVED[WAYLAND_DISPLAY]}" in
  hoshineko-e2e*)
    echo "[guard] 会话环境已经指向测试 display '${SAVED[WAYLAND_DISPLAY]}'，先修复再跑：" >&2
    echo "        systemctl --user set-environment WAYLAND_DISPLAY=<真实 display>" >&2
    echo "        dbus-update-activation-environment --systemd WAYLAND_DISPLAY=<真实 display>" >&2
    exit 2 ;;
esac
[ -S "$RUNTIME/${SAVED[WAYLAND_DISPLAY]}" ] || \
  echo "[guard] 警告：$RUNTIME/${SAVED[WAYLAND_DISPLAY]} 不是 socket，恢复目标本身可能有问题" >&2

# 只处理「会话被测试 display 污染」的情况，避免覆盖会话管理器在测试期间的合法更新。
restore_session_env() {
  local v cur
  cur=$(session_env WAYLAND_DISPLAY)
  case "$cur" in
    "$WS"|hoshineko-e2e*) ;;
    *) return 0 ;;
  esac
  for v in "${TRACKED[@]}"; do
    cur=$(session_env "$v")
    [ "$cur" = "${SAVED[$v]}" ] && continue
    if [ -n "${SAVED[$v]}" ]; then
      systemctl --user set-environment "$v=${SAVED[$v]}" 2>/dev/null || true
      # 显式写法同时更新 D-Bus 激活环境（--systemd 会一并同步 systemd）
      dbus-update-activation-environment --systemd "$v=${SAVED[$v]}" 2>/dev/null || true
      echo "[guard] $v: $cur → ${SAVED[$v]}（systemd+D-Bus 已写入）" >&2
    else
      systemctl --user unset-environment "$v" 2>/dev/null || true
      echo "[guard] $v: $cur → <unset>（仅 systemd；D-Bus 激活环境无 unset 接口，未验证）" >&2
    fi
  done
}

MUTTER_PID=
stop_mutter() {
  [ -n "$MUTTER_PID" ] || return 0
  kill -TERM -- "-$MUTTER_PID" 2>/dev/null || kill -TERM "$MUTTER_PID" 2>/dev/null
  for _ in $(seq 1 20); do kill -0 "$MUTTER_PID" 2>/dev/null || break; sleep 0.1; done
  kill -KILL -- "-$MUTTER_PID" 2>/dev/null || kill -KILL "$MUTTER_PID" 2>/dev/null
  wait "$MUTTER_PID" 2>/dev/null
  MUTTER_PID=
}

cleanup() {
  rc=$?
  trap - EXIT
  stop_mutter
  rm -f "$SOCK" "$SOCK.lock"
  restore_session_env
  local stale
  stale=$(pgrep -af '/tmp/hoshineko-e2e-' 2>/dev/null | head -5)
  if [ -n "$stale" ]; then
    echo "[guard] 仍有 e2e 进程残留（仅提示，不代杀）：" >&2
    echo "$stale" >&2
  fi
  exit "$rc"
}
on_signal() { trap - INT TERM; exit $((128 + $1)); }
trap cleanup EXIT
trap 'on_signal 2' INT
trap 'on_signal 15' TERM

# ── 起无头合成器（本次运行唯一 socket）──
setsid mutter --headless --wayland --no-x11 --wayland-display "$WS" \
       --virtual-monitor 1920x1080 >"$WORK/mutter.log" 2>&1 &
MUTTER_PID=$!
for _ in $(seq 1 60); do [ -S "$SOCK" ] && break; sleep 0.2; done
if [ ! -S "$SOCK" ]; then
  echo "mutter 未就绪（见 $WORK/mutter.log）" >&2
  exit 1
fi
# mutter 在创建 socket 之后才 set_gnome_env("WAYLAND_DISPLAY", ...)，稍等再写回，
# 把污染窗口压到 1 秒内。
sleep 0.5
restore_session_env

: > "$LOG"
pass=0; fail=0; retried=""; failed=""

for f in "${TESTS[@]}"; do
  ok=0
  # 子 shell 内 export：脚本自身环境始终干净
  if ( export WAYLAND_DISPLAY="$WS"; timeout "$TIMEOUT" pnpm exec electron "$f" >>"$LOG" 2>&1 ); then
    ok=1
  elif ( export WAYLAND_DISPLAY="$WS"; timeout "$TIMEOUT" pnpm exec electron "$f" >>"$LOG" 2>&1 ); then
    retried="$retried $f"; ok=1
  fi
  if [ "$ok" = 1 ]; then
    pass=$((pass+1)); echo "PASS $f"
  else
    fail=$((fail+1)); failed="$failed $f"; echo "FAIL $f"
  fi
  # 每个用例后立刻校验一次，把污染窗口压到一个用例
  restore_session_env
done

echo "===== HEADLESS pass=$pass fail=$fail  (log: $LOG)"
[ -n "$retried" ] && { echo "RETRIED（flake，需排查）:"; for f in $retried; do echo "  $f"; done; }
[ -n "$failed" ] && { echo "FAILED:"; for f in $failed; do echo "  $f"; done; }

final=$(session_env WAYLAND_DISPLAY)
echo "[guard] 结束时会话 WAYLAND_DISPLAY=$final（期望 ${SAVED[WAYLAND_DISPLAY]}）" >&2
[ "$final" = "${SAVED[WAYLAND_DISPLAY]}" ] || { echo "[guard] 会话变量仍未复原，请手动修复" >&2; exit 2; }

[ "$fail" -eq 0 ] || exit 1
exit 0
