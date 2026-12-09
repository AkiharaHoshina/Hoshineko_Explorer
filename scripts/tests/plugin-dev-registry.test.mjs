/**
 * 开发插件注册表：宿主按 plugins-dev.json 加载 dev 目录与 generation。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PluginHost } from '../../dist-electron/plugins/host.js';

function writeManifest(dir, id) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id,
    name: id,
    version: '1.0.0',
    apiVersion: '^1.0.0',
    contributes: { views: [{ id: 'main', title: 'Dev', icon: 'extension', entry: 'ui/index.js' }], commands: [], sidebar: [], settings: [] },
    permissions: [],
  }));
  fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ui/index.js'), 'export function mount() {}');
}

test('dev 注册表覆盖安装目录并暴露 generation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-devreg-'));
  const pluginsDir = path.join(root, 'plugins');
  const devOut = path.join(root, 'dev-dist');
  const registryFile = path.join(root, 'plugins-dev.json');
  const id = 'dev.test.registry';
  try {
    writeManifest(devOut, id);
    fs.writeFileSync(registryFile, JSON.stringify({ version: 1, plugins: { [id]: { out: devOut, generation: 7 } } }));
    const host = new PluginHost({
      pluginsDir,
      dataDir: path.join(root, 'data'),
      stateFile: path.join(root, 'state.json'),
      devRegistryFile: registryFile,
      getConfigValue: () => undefined,
      setConfigValue: () => null,
      notify: () => {},
      onChange: () => {},
      locale: () => 'zh-CN',
      hostVersion: () => '5.2.1019',
    });
    const listed = host.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].dev, true);
    assert.equal(listed[0].devGeneration, 7);
    assert.equal(listed[0].manifest.id, id);

    fs.writeFileSync(registryFile, JSON.stringify({ version: 1, plugins: { [id]: { out: devOut, generation: 8 } } }));
    const updated = host.list();
    assert.equal(updated[0].devGeneration, 8);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
