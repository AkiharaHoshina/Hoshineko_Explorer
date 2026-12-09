/**
 * 插件版本门控单元测试（satisfiesRange / checkCompatibility）。
 *
 * 依赖 `tsc -p electron/tsconfig.json` 的编译产物；由 `pnpm run test:plugins-host`
 * 先编译再运行。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCompatibility, satisfiesRange } from '../../dist-electron/plugins/compat.js';

test('单独 * / x 是无约束通配', () => {
  assert.equal(satisfiesRange('5.2.1014', '*'), true);
  assert.equal(satisfiesRange('5.2.1014', 'x'), true);
  assert.equal(satisfiesRange('0.0.1', '*'), true);
  assert.equal(satisfiesRange('1.0.0', '1.x'), true);
  assert.equal(satisfiesRange('2.0.0', '1.x'), false);
});

test('比较符与版本之间允许空格', () => {
  assert.equal(satisfiesRange('5.2.1014', '>= 1.0.0'), true);
  assert.equal(satisfiesRange('5.2.1014', '^ 5.0.0'), true);
  assert.equal(satisfiesRange('5.2.1014', '~ 5.2'), true);
  assert.equal(satisfiesRange('5.2.1014', '< 1.0.0'), false);
  assert.equal(satisfiesRange('5.2.1014', '>= 1 < 6'), true);
});

test('checkCompatibility 接受 * 与带空格范围', () => {
  const host = { hostVersion: '5.2.1014', hostApiVersion: '1.0.0' };
  assert.equal(checkCompatibility({ apiVersion: '*' }, host).ok, true);
  assert.equal(checkCompatibility({ apiVersion: '>= 1.0.0' }, host).ok, true);
  assert.equal(checkCompatibility({ apiVersion: '^1.0.0', engines: { hoshineko: '*' } }, host).ok, true);
  assert.equal(checkCompatibility({ apiVersion: '^2.0.0' }, host).ok, false);
});
