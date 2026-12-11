/**
 * 权限 broker：声明策略、兼容旧 manifest、别名、审计与错误码。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PermissionBroker, PermissionDeniedError, KNOWN_PERMISSIONS } from '../../dist-electron/plugins/permissions.js';
import { unknownManifestPermissions } from '../../dist-electron/plugins/manifest.js';

test('显式 permissions 按能力拒绝，兼容别名生效', () => {
  const events = [];
  const broker = new PermissionBroker('dev.test', ['fs.read'], true, (event) => events.push(event));
  assert.equal(broker.check('fs.read', 'host/fs.watch'), true);
  assert.equal(broker.check('fs.read', 'host/fs.watch', ['fs.watch']), true);
  assert.equal(broker.check('notifications', 'host/notification.show'), false);
  assert.throws(
    () => broker.require('notifications', 'host/notification.show'),
    (error) => error instanceof PermissionDeniedError && error.code === -32001,
  );
  assert.ok(events.some((event) => event.permission === 'notifications' && !event.allowed));
});

test('旧 manifest 省略 permissions 时兼容放行并审计', () => {
  const events = [];
  const broker = new PermissionBroker('dev.legacy', [], false, (event) => events.push(event));
  assert.equal(broker.check('notifications', 'host/notification.show'), true);
  assert.equal(events[0]?.declared, false);
  assert.equal(events[0]?.allowed, true);
});

test('显式空 permissions 不等于省略', () => {
  const broker = new PermissionBroker('dev.empty', [], true);
  assert.equal(broker.check('notifications', 'host/notification.show'), false);
});

test('安装期「已知权限」与运行时 broker 共用同一张表（不得漂移）', () => {
  // 历史缺陷：manifest.ts 与 permissions.ts 各写一份 KNOWN_PERMISSIONS，
  // manifest 认 network/clipboard.read，broker 认 dialog/theme/裸 clipboard，
  // 结果「声明了不告警但永远没人检查」与「声明了却被当未知权限告警」并存。
  const manifest = { permissions: [...KNOWN_PERMISSIONS, 'config.read:settings', 'config.write:settings'] };
  assert.deepEqual(
    unknownManifestPermissions(manifest),
    [],
    'KNOWN_PERMISSIONS 里的每一项都必须被安装期校验认作已知',
  );
  // 反向：真正的未知能力仍要告警（避免为了对齐把校验放宽成空操作）
  assert.deepEqual(
    unknownManifestPermissions({ permissions: ['definitely.not.a.permission'] }),
    ['definitely.not.a.permission'],
  );
});

test('命名空间前缀后必须有内容', () => {
  assert.deepEqual(unknownManifestPermissions({ permissions: ['config.read:'] }), ['config.read:']);
  assert.deepEqual(unknownManifestPermissions({ permissions: ['config.write:plugins'] }), []);
});
