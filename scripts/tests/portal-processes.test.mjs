/**
 * Hoshineko portal 常驻进程扫描单测。
 *
 * 用伪造的 procRoot 验证 cmdline/UID/自身排除，不启动或不杀真实进程。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findPortalProcesses } from '../../dist-electron/portalProcesses.js';

function writeProc(root, pid, cmdline, uid = process.getuid?.() ?? 1000) {
  const dir = path.join(root, String(pid));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cmdline'), cmdline.split(' ').join('\0') + '\0');
  fs.writeFileSync(path.join(dir, 'status'), `Uid:\t${uid}\t${uid}\t${uid}\t${uid}\n`);
}

test('识别桥/选择器/FileManager1，排除无关进程与其它 UID', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-proc-'));
  const uid = process.getuid?.() ?? 1000;
  try {
    writeProc(root, 10, '/usr/local/bin/HoshinekoFM /usr/share/hoshineko/portal-bridge.cjs');
    writeProc(root, 11, '/usr/local/bin/HoshinekoFM --portal-service');
    writeProc(root, 12, '/usr/local/bin/HoshinekoFM --filemanager1');
    writeProc(root, 13, '/usr/local/bin/HoshinekoFM --portal');
    writeProc(root, 14, '/usr/bin/sleep 300');
    writeProc(root, 15, '/usr/local/bin/HoshinekoFM --portal-service', uid + 1);
    fs.writeFileSync(path.join(root, 'not-a-pid'), '');

    const found = findPortalProcesses({ procRoot: root, uid });
    assert.deepEqual(found, [
      { pid: 10, role: 'bridge' },
      { pid: 11, role: 'picker' },
      { pid: 12, role: 'filemanager1' },
      { pid: 13, role: 'picker' },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
