/**
 * e2e 120：配置存储 v0 步 1（`electron/configStore.ts`）的纯逻辑测试。
 *
 * 不创建任何窗口、不需要显示器——直接 require 构建产物
 * `dist-electron/configStore.js`，在临时目录里跑完就退出。
 *
 * 覆盖：加载阶梯（主文件 → bak → bak2）、checksum、逐键校验、原子写权限、
 * 两代备份轮转、迁移幂等、settings/state 分文件、键集合与源码一致、
 * 临时文件清理、修订号冲突。
 *
 * 跑法：`pnpm run build && pnpm exec electron scripts/e2e/120-config-store.test.cjs`
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '../..');
const distDir = path.join(repoRoot, 'dist-electron');

// `dist-electron/config/*.js` 是 CommonJS 产物，需要同目录的
// {"type":"commonjs"} 才会按 CJS 解析（根 package.json 是 "type": "module"）。
// 该文件由 `pnpm run build` 末尾的 set-cjs 生成；缺失时直接失败并提示，
// 不在测试里补写——否则「build 完 → 直接 electron .」那条坏路径永远没人发现。
if (!fs.existsSync(path.join(distDir, 'package.json'))) {
  console.error(
    '✗ dist-electron/package.json 缺失：请先跑 `pnpm run build`（build 脚本会调用 scripts/set-cjs.cjs）',
  );
  process.exit(1);
}

const { createConfigStore, computeChecksum } = require(path.join(distDir, 'configStore.js'));
const schemaModule = require(path.join(distDir, 'config/schema.js'));
const { CONFIG_KEYS } = schemaModule;

/** 测试用例队列 */
const cases = [];
/**
 * 注册一条用例。
 *
 * @param {string} name - 用例名
 * @param {() => void} fn - 用例体（同步；抛错即失败）
 */
function test(name, fn) {
  cases.push([name, fn]);
}

/** 建一个隔离的临时配置目录 */
function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hoshineko-e2e-config-'));
}

/**
 * 读 JSON 文件（不存在时抛错）。
 *
 * @param {string} file - 文件路径
 */
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * 列出目录里匹配前缀的文件名。
 *
 * @param {string} dir - 目录
 * @param {string} needle - 文件名包含的子串
 */
function filesContaining(dir, needle) {
  return fs.readdirSync(dir).filter((name) => name.includes(needle));
}

/** 递归收集 src 下的 TS/TSX 文件 */
function walkSource(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSource(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

// ── 用例 ────────────────────────────────────────────────────────────────────

test('TC-01 空目录 → status fresh / revision 0 / 无值', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  const snap = store.snapshot();
  assert.strictEqual(snap.status, 'fresh');
  assert.strictEqual(snap.revision, 0);
  assert.deepStrictEqual(snap.values, {});
  assert.strictEqual(store.has('settings.iconSize'), false);
  assert.strictEqual(store.get('settings.iconSize'), undefined);
});

test('TC-02 写入 → 0600 / checksum 正确 / revision 1', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  const result = store.set({ 'settings.iconSize': 64 });
  assert.deepStrictEqual(result, { ok: true, revision: 1 });

  const file = path.join(dir, 'config.json');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600, '文件权限应为 0600');
  assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700, '目录权限应为 0700');

  const envelope = readJson(file);
  assert.strictEqual(envelope.schema, 1);
  assert.strictEqual(envelope.revision, 1);
  assert.deepStrictEqual(envelope.values, { 'settings.iconSize': 64 });
  assert.strictEqual(envelope.checksum, computeChecksum(envelope.values));
  assert.strictEqual(filesContaining(dir, '.tmp-').length, 0, '不得残留临时文件');
});

test('TC-03 重新打开 → 值一致 / status ok', () => {
  const dir = tempDir();
  createConfigStore({ dir }).set({ 'settings.showHiddenFiles': false });
  const store = createConfigStore({ dir });
  assert.strictEqual(store.get('settings.showHiddenFiles'), false);
  assert.strictEqual(store.snapshot().status, 'ok');
  assert.strictEqual(store.snapshot().revision, 1);
});

test('TC-04 半截 JSON → 从 bak 恢复 + 留 .bad 证据', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });
  store.set({ 'settings.sortBy': 'size' }); // 产生 .bak = 第 1 版

  fs.writeFileSync(path.join(dir, 'config.json'), '{"schema":1,');

  const recovered = createConfigStore({ dir });
  assert.strictEqual(recovered.snapshot().status, 'repaired');
  assert.deepStrictEqual(recovered.get('settings.iconSize'), 64, '应恢复到 bak 的值');
  assert.strictEqual(recovered.has('settings.sortBy'), false, 'bak 里没有第 2 版的键');
  assert.ok(filesContaining(dir, '.bad-').length >= 1, '损坏文件应另存为 .bad-<ts>');
  // 修复后主文件重新可读
  assert.deepStrictEqual(readJson(path.join(dir, 'config.json')).values, { 'settings.iconSize': 64 });
});

test('TC-05 合法 JSON 但 checksum 不符 → 视为损坏', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });
  store.set({ 'settings.sortBy': 'size' });

  const file = path.join(dir, 'config.json');
  const envelope = readJson(file);
  envelope.values['settings.iconSize'] = 9999; // 改内容、留旧 checksum
  fs.writeFileSync(file, JSON.stringify(envelope));

  const recovered = createConfigStore({ dir });
  assert.strictEqual(recovered.snapshot().status, 'repaired');
  assert.strictEqual(recovered.get('settings.iconSize'), 64);
});

test('TC-06 主文件删除、bak 在 → 恢复', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });
  store.set({ 'settings.sortBy': 'size' });
  fs.rmSync(path.join(dir, 'config.json'));

  const recovered = createConfigStore({ dir });
  assert.strictEqual(recovered.snapshot().status, 'repaired');
  assert.strictEqual(recovered.get('settings.iconSize'), 64);
  assert.ok(fs.existsSync(path.join(dir, 'config.json')), '恢复后应回写主文件');
});

test('TC-07 迁移只写显式键，不预填默认值', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  const result = store.migrate({ 'settings.iconSize': 64, 'settings.locale': 'zh-CN' });
  assert.ok(result.ok);
  const values = readJson(path.join(dir, 'config.json')).values;
  assert.deepStrictEqual(values, { 'settings.iconSize': 64, 'settings.locale': 'zh-CN' });
  assert.strictEqual(Object.keys(values).length, 2, '不得带入任何默认值');
  assert.strictEqual(store.snapshot().migratedFrom, 'localstorage');
});

test('TC-08 迁移幂等 → ALREADY_MIGRATED 且内容不变', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.migrate({ 'settings.iconSize': 64 });
  const before = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');

  const second = createConfigStore({ dir }).migrate({ 'settings.iconSize': 999 });
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.code, 'ALREADY_MIGRATED');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'), before);
});

test('TC-09 迁移里的未知键 / 非法值被丢弃并记账', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.migrate({
    'settings.iconSize': 'big',
    'bogus.key': 1,
    'settings.showHiddenFiles': false,
  });
  assert.deepStrictEqual(store.snapshot().values, { 'settings.showHiddenFiles': false });
  const rejected = store.diagnostics().rejectedKeys.sort();
  assert.deepStrictEqual(rejected, ['bogus.key', 'settings.iconSize']);
});

test('TC-10 未知键 → INVALID_KEY，且不落盘', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  const result = store.set({ 'settings.nope': 1 });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, 'INVALID_KEY');
  assert.strictEqual(fs.existsSync(path.join(dir, 'config.json')), false);
});

test('TC-11 类型错误 → INVALID_VALUE，且不落盘', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  const result = store.set({ 'settings.iconSize': 'big' });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, 'INVALID_VALUE');
  assert.strictEqual(result.key, 'settings.iconSize');
  assert.strictEqual(fs.existsSync(path.join(dir, 'config.json')), false);
});

test('TC-12 连续三次写入 → 修订号递增 + bak/bak2 轮转正确', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  assert.deepStrictEqual(store.set({ 'settings.iconSize': 64 }), { ok: true, revision: 1 });
  assert.deepStrictEqual(store.set({ 'settings.sortBy': 'size' }), { ok: true, revision: 2 });
  assert.deepStrictEqual(store.set({ 'settings.showHiddenFiles': false }), { ok: true, revision: 3 });

  const main = readJson(path.join(dir, 'config.json'));
  const bak = readJson(path.join(dir, 'config.json.bak'));
  const bak2 = readJson(path.join(dir, 'config.json.bak2'));
  assert.strictEqual(main.revision, 3);
  assert.strictEqual(bak.revision, 2);
  assert.strictEqual(bak2.revision, 1);
  assert.strictEqual(Object.keys(main.values).length, 3);
  assert.strictEqual(Object.keys(bak.values).length, 2);
  assert.strictEqual(Object.keys(bak2.values).length, 1);
});

test('TC-13 数据键落 state.json，设置键落 config.json', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'sidebar.pinned': [{ name: 'a', path: '/a', isDir: true }] });
  assert.ok(fs.existsSync(path.join(dir, 'state.json')));
  assert.strictEqual(fs.existsSync(path.join(dir, 'config.json')), false);

  store.set({ 'settings.iconSize': 64 });
  assert.ok(!('sidebar.pinned' in readJson(path.join(dir, 'config.json')).values));
  assert.deepStrictEqual(
    Object.keys(readJson(path.join(dir, 'state.json')).values),
    ['sidebar.pinned'],
  );
});

test('TC-14 键集合与源码一致（43 键 = 38 设置 + 5 状态）', () => {
  const keys = Object.keys(CONFIG_KEYS);
  assert.strictEqual(keys.length, 43, `CONFIG_KEYS 应有 43 键，实际 ${keys.length}`);
  assert.strictEqual(keys.filter((key) => CONFIG_KEYS[key].part === 'settings').length, 38);
  assert.strictEqual(keys.filter((key) => CONFIG_KEYS[key].part === 'state').length, 5);

  const fromSource = new Set();
  const pattern = /useLocalStorage\s*(?:<[^()]*>)?\s*\(\s*['"]([^'"]+)['"]/g;
  for (const file of walkSource(path.join(repoRoot, 'src'))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(pattern)) fromSource.add(match[1]);
  }
  const missing = [...fromSource].filter((key) => !(key in CONFIG_KEYS));
  const extra = keys.filter((key) => !fromSource.has(key));
  assert.deepStrictEqual(missing, [], `源码有、schema 没有的键：${missing.join(', ')}`);
  assert.deepStrictEqual(extra, [], `schema 有、源码没用的键：${extra.join(', ')}`);
  assert.strictEqual(schemaModule.isConfigKey('settings.iconSize'), true);
});

test('TC-15 嵌套目录自动创建并 0700', () => {
  const dir = path.join(tempDir(), 'nested', 'HoshinekoFM');
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });
  assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
});

test('TC-16 启动清理残留临时文件', () => {
  const dir = tempDir();
  createConfigStore({ dir }).set({ 'settings.iconSize': 64 });
  const leftover = path.join(dir, 'config.json.tmp-1-2');
  fs.writeFileSync(leftover, '{}');
  createConfigStore({ dir }).snapshot();
  assert.strictEqual(fs.existsSync(leftover), false);
});

test('TC-17 get() 返回深拷贝；has() 只认显式键', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.backButtons': ['up'] });
  const list = store.get('settings.backButtons');
  list.push('undo');
  assert.deepStrictEqual(store.get('settings.backButtons'), ['up'], '内部状态不应被外部修改');
  assert.strictEqual(store.has('settings.iconSize'), false, '默认值不算显式设置');
});

test('TC-19 只读访问不创建配置目录', () => {
  const dir = path.join(tempDir(), 'not-created');
  const store = createConfigStore({ dir });
  assert.strictEqual(store.snapshot().status, 'fresh');
  store.diagnostics();
  assert.strictEqual(fs.existsSync(dir), false, '只读不应在用户 config 下留空目录');
});

test('TC-18 expectedRevision 冲突 → 不写盘', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });
  const before = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
  const conflict = store.set({ 'settings.iconSize': 96 }, 99);
  assert.strictEqual(conflict.ok, false);
  assert.strictEqual(conflict.code, 'REVISION_CONFLICT');
  assert.strictEqual(conflict.current.revision, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'), before);
});

test('TC-20 unset 删除显式键：值回默认来源，文件保留为空 values', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64, 'settings.locale': 'en-US' });
  const result = store.unset(['settings.iconSize']);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(store.has('settings.iconSize'), false);
  assert.strictEqual(store.get('settings.iconSize'), undefined);
  assert.strictEqual(store.get('settings.locale'), 'en-US', '未删除的键不受影响');
  // 文件仍在（否则状态会退回 fresh，让旧 localStorage 复活）
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  assert.deepStrictEqual(onDisk.values, { 'settings.locale': 'en-US' });
  assert.strictEqual(store.snapshot().status, 'ok');
});

test('TC-21 unset 未知键整体拒绝，不改文件', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });
  const before = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
  const result = store.unset(['settings.iconSize', 'settings.bogus']);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, 'INVALID_KEY');
  assert.strictEqual(result.key, 'settings.bogus');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'), before);
});

test('TC-22 unset 没有显式键时不建文件、不动 revision', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  const result = store.unset(['settings.iconSize']);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.revision, 0);
  assert.strictEqual(fs.existsSync(path.join(dir, 'config.json')), false);
  assert.strictEqual(store.snapshot().status, 'fresh');
});

test('TC-23 unset 删除最后一个键后仍可再次写入（文件存在）', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });
  store.unset(['settings.iconSize']);
  assert.strictEqual(store.snapshot().status, 'ok');
  const again = store.set({ 'settings.iconSize': 96 });
  assert.strictEqual(again.ok, true);
  assert.strictEqual(store.get('settings.iconSize'), 96);
  // 重新加载仍能看到（文件内容一致）
  const reloaded = createConfigStore({ dir });
  assert.strictEqual(reloaded.get('settings.iconSize'), 96);
});

test('TC-24 reloadIfChanged 跟随外部写入：变化返回 true，再调返回 false', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });
  assert.strictEqual(store.reloadIfChanged(), false, '内容未变时应返回 false');

  // 同一目录的另一个实例 = 正在写配置的 GUI
  const gui = createConfigStore({ dir });
  gui.set({ 'settings.iconSize': 96, 'settings.locale': 'zh-CN' });

  assert.strictEqual(store.reloadIfChanged(), true);
  assert.strictEqual(store.get('settings.iconSize'), 96);
  assert.strictEqual(store.get('settings.locale'), 'zh-CN');
  assert.strictEqual(store.reloadIfChanged(), false, '重载后再次调用应无变化');
});

test('TC-25 reloadIfChanged 主文件被删 → fresh，不从 .bak 复活、不回写', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });
  store.set({ 'settings.sortBy': 'size' }); // 产生 .bak
  fs.rmSync(path.join(dir, 'config.json'));

  assert.strictEqual(store.reloadIfChanged(), true);
  assert.strictEqual(store.snapshot().status, 'fresh');
  assert.strictEqual(store.has('settings.iconSize'), false, '.bak 不得复活已删除的配置');
  assert.strictEqual(
    fs.existsSync(path.join(dir, 'config.json')),
    false,
    '只读观察者不得回写主文件',
  );
});

test('TC-26 reloadIfChanged 读到损坏文件 → 保持现状（不隔离、不回落 .bak）', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });
  store.set({ 'settings.sortBy': 'size' });

  fs.writeFileSync(path.join(dir, 'config.json'), '{"schema":1,');

  assert.strictEqual(store.reloadIfChanged(), false, '解析失败按「未知」处理');
  assert.strictEqual(store.get('settings.iconSize'), 64, '内存态应保持原值');
  assert.strictEqual(filesContaining(dir, '.bad-').length, 0, '重载不得隔离坏文件');
});

test('TC-27 reloadIfChanged 同时跟随 state.json（固定项/最近访问）', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({ 'settings.iconSize': 64 });

  const pins = [{ name: 'A', path: '/tmp/a', isDir: true }];
  createConfigStore({ dir }).set({ 'sidebar.pinned': pins });
  assert.strictEqual(store.reloadIfChanged(), true);
  assert.deepStrictEqual(store.get('sidebar.pinned'), pins);

  // unset 后（恢复默认不会动 state，但用户删除固定项会）也要跟随
  createConfigStore({ dir }).unset(['sidebar.pinned']);
  assert.strictEqual(store.reloadIfChanged(), true);
  assert.strictEqual(store.has('sidebar.pinned'), false);
});

test('TC-28 选择器白名单：只含白名单键、不泄漏其他键、每次返回新对象', () => {
  const { PICKER_ALLOWLIST, buildPickerConfigValues } = require(
    path.join(distDir, 'config/pickerAllowlist.js'),
  );
  assert.strictEqual(PICKER_ALLOWLIST.length, 16, '白名单大小应固定为 16（改动需同步文档）');
  for (const key of PICKER_ALLOWLIST) {
    assert.ok(CONFIG_KEYS[key], `${key} 必须仍是合法配置键`);
  }

  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({
    'settings.viewMode': 'grid',
    'settings.previewWidth': 55,
    'settings.calculateDirSize': false,
    'settings.newTabPath': '/tmp',
    'sidebar.pinned': [],
  });

  const values = buildPickerConfigValues(store);
  assert.deepStrictEqual(
    Object.keys(values).sort(),
    ['settings.viewMode', 'sidebar.pinned'],
    '只应包含白名单内且用户显式设置过的键',
  );
  assert.strictEqual(values['settings.previewWidth'], undefined);
  assert.strictEqual(values['settings.calculateDirSize'], undefined);
  assert.strictEqual(values['settings.newTabPath'], undefined);

  const again = buildPickerConfigValues(store);
  assert.notStrictEqual(again, values, '每次都应构造新对象（不透传内部引用）');
  assert.deepStrictEqual(again, values);
});

test('TC-29 选择器注入派生：fresh（无配置文件）→ 不注入任何字段', () => {
  const { derivePickerInjection } = require(path.join(distDir, 'config/pickerInjection.js'));
  const store = createConfigStore({ dir: tempDir() });
  const snap = store.snapshot();
  assert.strictEqual(snap.status, 'fresh');
  const fields = derivePickerInjection(snap, store);
  assert.deepStrictEqual(fields, {}, '没有配置时不应凭空给出默认值（那会盖掉选择器自己的会话值）');
});

test('TC-30 选择器注入派生：有配置 → 缺键回 schema 默认值、显式空固定项生效', () => {
  const { derivePickerInjection } = require(path.join(distDir, 'config/pickerInjection.js'));
  const store = createConfigStore({ dir: tempDir() });
  store.set({
    'settings.viewMode': 'grid',
    // schema 只要求有限数字；注入侧统一钳制到 [16,128]（与快照 sanitize 一致）
    'settings.iconSize': 5000,
    'sidebar.pinned': [],
  });
  const fields = derivePickerInjection(store.snapshot(), store);
  assert.deepStrictEqual(fields.viewPrefs, {
    viewMode: 'grid',
    iconSize: 128,
    showHiddenFiles: true,
    filledIcons: false,
    marqueeEnabled: false,
    sortBy: 'name',
    sortOrder: 'asc',
    groupingEnabled: true,
    sortControlsCollapsed: false,
    sortControlsAutoCollapse: false,
  });
  assert.deepStrictEqual(fields.theme, { config: null, darkMode: null });
  assert.deepStrictEqual(fields.settings, {
    searchGroupByDir: true,
    showFullPathTitle: false,
    locale: 'auto',
  });
  assert.deepStrictEqual(fields.pinnedDirs, [], '显式空数组 = 用户确实没有固定项（不是「未设置」）');
});

test('TC-31 选择器注入派生：只写了 state（settings 未迁移）→ 只注入固定项', () => {
  const { derivePickerInjection } = require(path.join(distDir, 'config/pickerInjection.js'));
  const store = createConfigStore({ dir: tempDir() });
  store.set({
    'sidebar.pinned': [
      { name: 'A', path: '/tmp/a', isDir: true },
      // 虚拟路径不进选择器固定区（与快照 sanitize 同一规则）
      { name: 'X', path: 'search://x', isDir: false },
    ],
  });
  const snap = store.snapshot();
  assert.strictEqual(snap.status, 'ok');
  assert.strictEqual(snap.settingsExists, false, '只有 state.json 时设置视为尚未迁移');
  const fields = derivePickerInjection(snap, store);
  assert.deepStrictEqual(fields, { pinnedDirs: [{ name: 'A', path: '/tmp/a', isDir: true }] });
});

test('TC-32 选择器注入派生：主题 / 明暗 / 语言按配置透传', () => {
  const { derivePickerInjection } = require(path.join(distDir, 'config/pickerInjection.js'));
  const store = createConfigStore({ dir: tempDir() });
  store.set({
    'settings.theme': { kind: 'preset', presetId: 'p1' },
    'settings.darkMode': true,
    'settings.locale': 'zh-CN',
  });
  const fields = derivePickerInjection(store.snapshot(), store);
  assert.deepStrictEqual(fields.theme, {
    config: { kind: 'preset', presetId: 'p1' },
    darkMode: true,
  });
  assert.strictEqual(fields.settings.locale, 'zh-CN');
  assert.strictEqual(fields.settings.searchGroupByDir, true);
});

test('TC-33 选择器注入 sanitize：非法整份丢弃（回 null，由调用方兜底）', () => {
  const {
    sanitizePickerViewPrefs,
    sanitizeThemeSnapshot,
    sanitizePinnedDirs,
  } = require(path.join(distDir, 'config/pickerInjection.js'));
  assert.strictEqual(sanitizePickerViewPrefs({ viewMode: 'tiles' }), null);
  assert.strictEqual(sanitizeThemeSnapshot({ config: { kind: 'nope' }, darkMode: null }), null);
  assert.deepStrictEqual(
    sanitizePinnedDirs([{ name: 'B', path: 'relative/x', isDir: true }, null, { path: '/tmp/ok' }]),
    [{ name: 'ok', path: '/tmp/ok', isDir: false }],
  );
});

test('TC-34 dashboard.recent 的 Date mtime 写入后可重开（checksum 覆盖 JSON 形态）', () => {
  const dir = tempDir();
  const store = createConfigStore({ dir });
  store.set({
    'dashboard.recent': [{
      name: 'a.txt', path: '/tmp/a.txt', isDirectory: false, size: 1,
      mtime: new Date('2026-12-01T12:00:00.000Z'), mime: null,
    }],
  });
  const envelope = readJson(path.join(dir, 'state.json'));
  assert.strictEqual(envelope.checksumVersion, 2);
  assert.strictEqual(envelope.checksum, computeChecksum(envelope.values), 'checksum 必须按写入文件后的形态计算');
  assert.strictEqual(envelope.values['dashboard.recent'][0].mtime, '2026-12-01T12:00:00.000Z');

  const reopened = createConfigStore({ dir });
  assert.strictEqual(reopened.snapshot().status, 'ok', '重开不应把文件判损坏');
  assert.strictEqual(reopened.get('dashboard.recent')[0].path, '/tmp/a.txt');
  assert.strictEqual(filesContaining(dir, 'state.json.bad-').length, 0, '不应产生 .bad 隔离文件');
});

test('TC-35 旧版 checksum（Date 当 {}）兼容：不隔离旧文件', () => {
  const dir = tempDir();
  createConfigStore({ dir }).set({
    'dashboard.recent': [{
      name: 'a.txt', path: '/tmp/a.txt', isDirectory: false, size: 1,
      mtime: '2026-12-01T12:00:00.000Z', mime: null,
    }],
  });
  const file = path.join(dir, 'state.json');
  const envelope = readJson(file);
  const legacy = (value) => {
    if (Array.isArray(value)) return value.map(legacy);
    if (value && typeof value === 'object') {
      const out = {};
      for (const [key, v] of Object.entries(value)) out[key] = key === 'mtime' ? {} : legacy(v);
      return out;
    }
    return value;
  };
  const canonical = (value) => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      const out = {};
      for (const key of Object.keys(value).sort()) out[key] = canonical(value[key]);
      return out;
    }
    return value;
  };
  envelope.checksum = `sha256:${require('node:crypto').createHash('sha256')
    .update(JSON.stringify(canonical(legacy(envelope.values)))).digest('hex')}`;
  delete envelope.checksumVersion;
  fs.writeFileSync(file, JSON.stringify(envelope));

  const reopened = createConfigStore({ dir });
  assert.strictEqual(reopened.snapshot().status, 'ok', '旧版 checksum 应被兼容接受');
  assert.strictEqual(reopened.get('dashboard.recent')[0].path, '/tmp/a.txt');
});

// ── 运行 ────────────────────────────────────────────────────────────────────
let failed = 0;
for (const [name, fn] of cases) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${error && error.message ? error.message : String(error)}`);
  }
}
console.log(`\nconfig-store: ${cases.length - failed}/${cases.length} 通过`);
process.exit(failed === 0 ? 0 : 1);
