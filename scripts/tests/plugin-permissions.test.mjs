/**
 * 权限 broker：声明策略、兼容旧 manifest、别名、审计与错误码。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PermissionBroker, PermissionDeniedError } from '../../dist-electron/plugins/permissions.js';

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
