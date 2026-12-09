/**
 * 进程存活判定单测（`electron/procAlive.ts`）。
 *
 * 用伪造的 procRoot 覆盖三态：进程不存在 / 正常存活 / 僵尸（`State: Z`）。
 * 僵尸必须按已死亡处理——否则单实例预检会白等 SIGTERM+SIGKILL 后判定
 * 「无法终止旧实例」并退出（用户侧表现是「新版本起不来」）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isProcessAlive } from '../../dist-electron/procAlive.js';

/**
 * 在伪造 procRoot 里写一个 pid 的 status 文件。
 *
 * @param root - 伪造的 /proc 根
 * @param pid - 进程号
 * @param state - `/proc/<pid>/status` 的 State 字段（如 `S` / `Z`）
 * @returns 写入的 pid
 */
function writeProc(root, pid, state) {
  const dir = path.join(root, String(pid));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'status'),
    `Name:\thoshineko\nState:\t${state} (sleeping)\nPid:\t${pid}\n`,
  );
  return pid;
}

test('不存在的进程判定为已退出', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-proc-alive-'));
  try {
    // 取 pid_max 之外的值：内核不会分配，kill 必返 ESRCH（早于 status 读取）
    let pidMax = 4194304;
    try {
      pidMax = Number(fs.readFileSync('/proc/sys/kernel/pid_max', 'utf-8').trim()) || pidMax;
    } catch { /* 非 Linux：保留默认值 */ }
    assert.equal(isProcessAlive(pidMax + 1, root), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('自身进程存活（真实 /proc）', () => {
  assert.equal(isProcessAlive(process.pid), true);
});

test('僵尸进程按已死亡处理', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-proc-alive-'));
  try {
    const pid = writeProc(root, process.pid, 'Z');
    assert.equal(isProcessAlive(pid, root), false, 'State: Z 必须判死');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('正常进程按存活处理', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-proc-alive-'));
  try {
    const pid = writeProc(root, process.pid, 'S');
    assert.equal(isProcessAlive(pid, root), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('status 读不到时保守判活（proc 未挂载/权限不足）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-proc-alive-'));
  try {
    // 存在进程（自身）但没有 status 文件：回落「活」，不误杀
    assert.equal(isProcessAlive(process.pid, root), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
