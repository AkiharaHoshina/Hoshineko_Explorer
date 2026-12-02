/**
 * 契约漂移检查：SDK 常量与方法名必须与 `contracts/` 一致。
 *
 * 这里只做轻量断言（不解析完整 JSON Schema），防止「实现改了契约没改」。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PLUGIN_API_VERSION, PLUGIN_PROTOCOL_VERSION } from '../src/constants.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const contracts = path.join(ROOT, 'contracts');
const methods = JSON.parse(fs.readFileSync(path.join(contracts, 'methods.json'), 'utf-8'));

test('protocolVersion 与契约一致', () => {
  assert.equal(PLUGIN_PROTOCOL_VERSION, methods.protocolVersion);
});

test('宿主实现的 API 版本与宿主源码一致', () => {
  const hostSource = fs.readFileSync(path.join(ROOT, 'electron/plugins/host.ts'), 'utf-8');
  const match = /PLUGIN_API_VERSION\s*=\s*'([^']+)'/.exec(hostSource);
  assert.ok(match, 'host.ts 应声明 PLUGIN_API_VERSION');
  assert.equal(PLUGIN_API_VERSION, match[1]);
});

test('宿主 → 插件方法都在方法表里', () => {
  const names = new Set(methods.hostToPlugin.map((entry) => entry.name));
  for (const name of ['plugin/initialize', 'plugin/activate', 'plugin/ping', 'plugin/shutdown', 'event/fileChanged', 'event/configChanged']) {
    assert.ok(names.has(name), `methods.json 缺少 ${name}`);
  }
});

test('插件 → 宿主方法都在方法表里', () => {
  const names = new Set(methods.pluginToHost.map((entry) => entry.name));
  for (const name of ['host/log', 'host/config.get', 'host/config.set', 'host/notification.show', 'host/fs.watch', 'host/fs.unwatch', 'plugin/ui.message']) {
    assert.ok(names.has(name), `methods.json 缺少 ${name}`);
  }
});
