/**
 * P0-C 归档层单测：`electron/plugins/{archive,install}.ts` 的编译产物。
 *
 * 这些测试不启动 Electron：直接 `require('dist-electron/plugins/*.js')`，
 * 所以脚本会先跑 `tsc -p electron/tsconfig.json`（见根 `test:plugins-host`）。
 *
 * zip 由本文件的 `buildZip` 生成（store/deflate + 任意模式位/声明大小），
 * 不依赖系统 `zip`/`unzip`，也不依赖网络。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);
const { inspectArchive, extractArchive, normalizeArchivePath, ArchiveError } = require(
  '../../dist-electron/plugins/archive.js',
);
const { prepareArchiveToStage, scanPluginTree } = require('../../dist-electron/plugins/install.js');

/** 临时目录（测试结束删除） */
function tempDir(prefix = 'hoshineko-p0c-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * 生成 zip（store/deflate，可自定义模式位、声明大小与 CRC）。
 *
 * @param {Array<{ name: string, data?: Buffer | string, mode?: number, flags?: number, method?: number, declaredSize?: number, declaredCrc?: number }>} entries - 条目。
 * @returns {Buffer} 归档字节。
 */
function buildZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf-8');
    const method = entry.method ?? 0;
    const body = method === 8 ? zlib.deflateRawSync(data) : data;
    const name = Buffer.from(entry.name, 'utf-8');
    const flags = entry.flags ?? 0;
    const crc = entry.declaredCrc ?? zlib.crc32(data);
    const usize = entry.declaredSize ?? data.length;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(usize, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, body);
    central.push({
      name,
      flags,
      method,
      crc,
      csize: body.length,
      usize,
      mode: entry.mode ?? 0o100644,
      offset,
    });
    offset += header.length + name.length + body.length;
  }

  const cdStart = offset;
  const cd = [];
  for (const entry of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(0x031e, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(entry.flags, 8);
    header.writeUInt16LE(entry.method, 10);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.csize, 20);
    header.writeUInt32LE(entry.usize, 24);
    header.writeUInt16LE(entry.name.length, 28);
    header.writeUInt32LE(((entry.mode & 0xffff) << 16) >>> 0, 38);
    header.writeUInt32LE(entry.offset, 42);
    cd.push(header, entry.name);
    offset += header.length + entry.name.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(offset - cdStart, 12);
  eocd.writeUInt32LE(cdStart, 16);
  return Buffer.concat([...local, ...cd, eocd]);
}

/** 写一个 zip 到临时目录 */
function writeZip(name, entries) {
  const file = path.join(tempDir(), name);
  fs.writeFileSync(file, buildZip(entries));
  return file;
}

/** 标准 manifest 对象 */
function manifest(overrides = {}) {
  return {
    id: 'dev.test.hello',
    name: 'Hello',
    version: '1.0.0',
    apiVersion: '^1.0.0',
    backend: { kind: 'js', entry: 'backend.mjs' },
    contributes: {
      views: [{ id: 'main', title: 'Main', icon: 'extension', entry: 'ui/index.js' }],
      commands: [{ id: 'hi', title: 'Hi', icon: 'extension' }],
      sidebar: [{ view: 'main', title: 'Hello', icon: 'extension' }],
      settings: [{ id: 'greeting', type: 'string', default: 'hi', title: 'Greeting' }],
    },
    permissions: [],
    ...overrides,
  };
}

/** 标准插件文件集合 */
function pluginFiles(value = manifest()) {
  return [
    { name: 'manifest.json', data: `${JSON.stringify(value, null, 2)}\n` },
    { name: 'backend.mjs', data: '// backend\n' },
    { name: 'ui/index.js', data: 'export function mount() {}\n' },
  ];
}

/** 断言抛 ArchiveError 且消息匹配 */
async function rejectsWith(fn, pattern) {
  await assert.rejects(fn, (error) => {
    assert.ok(error instanceof ArchiveError, `期望 ArchiveError，实际 ${error?.constructor?.name}: ${error?.message}`);
    assert.match(error.message, pattern);
    return true;
  });
}

/** 计算 SHA-256 */
function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

test('路径规范化：拒绝绝对路径/反斜杠/越界/歧义结尾', () => {
  for (const bad of ['/etc/passwd', '..\\evil', '../evil', 'a/../../b', 'a//b', './a', 'a/b ', 'C:/x']) {
    assert.throws(() => normalizeArchivePath(bad), ArchiveError, bad);
  }
  assert.deepEqual(normalizeArchivePath('ui/index.js'), { path: 'ui/index.js', directory: false });
  assert.deepEqual(normalizeArchivePath('ui/'), { path: 'ui', directory: true });
  assert.throws(() => normalizeArchivePath('a/b/c', { pathDepth: 2 }), /层级超过 2 层/);
});

test('inspect：根布局与 legacy 顶层目录都会被规范化', async () => {
  const rootZip = writeZip('root.zip', pluginFiles());
  const root = await inspectArchive(rootZip);
  assert.equal(root.prefix, '');
  assert.equal(root.legacyLayout, false);
  assert.deepEqual(root.entries.filter((e) => !e.directory).map((e) => e.path).sort(), ['backend.mjs', 'manifest.json', 'ui/index.js']);

  const legacyZip = writeZip('legacy.zip', [
    { name: 'dev.test.hello/', mode: 0o040755 },
    ...pluginFiles().map((entry) => ({ ...entry, name: `dev.test.hello/${entry.name}` })),
  ]);
  const legacy = await inspectArchive(legacyZip);
  assert.equal(legacy.prefix, 'dev.test.hello/');
  assert.equal(legacy.legacyLayout, true);
  assert.ok(legacy.warnings.some((w) => /旧布局/.test(w)));
  assert.deepEqual(legacy.entries.filter((e) => !e.directory).map((e) => e.path).sort(), ['backend.mjs', 'manifest.json', 'ui/index.js']);
});

test('inspect：拒绝危险路径/重复条目/文件与目录冲突', async () => {
  await rejectsWith(() => inspectArchive(writeZip('abs.zip', pluginFiles().concat([{ name: '/etc/passwd' }]))), /绝对路径/);
  await rejectsWith(() => inspectArchive(writeZip('dotdot.zip', pluginFiles().concat([{ name: 'ui/../../evil' }]))), /越界路径段/);
  await rejectsWith(() => inspectArchive(writeZip('backslash.zip', pluginFiles().concat([{ name: 'ui\\evil.js' }]))), /反斜杠/);
  await rejectsWith(
    () => inspectArchive(writeZip('dup.zip', pluginFiles().concat([{ name: 'backend.mjs', data: 'other' }]))),
    /重复条目/,
  );
  await rejectsWith(
    () => inspectArchive(writeZip('clash.zip', pluginFiles().concat([{ name: 'ui/index.js/x', data: 'x' }]))),
    /文件与目录同名/,
  );
});

test('inspect：拒绝符号链接、特殊文件与 setuid 位', async () => {
  await rejectsWith(
    () => inspectArchive(writeZip('link.zip', pluginFiles().concat([{ name: 'evil', mode: 0o120777, data: '/etc/passwd' }]))),
    /符号链接/,
  );
  await rejectsWith(
    () => inspectArchive(writeZip('fifo.zip', pluginFiles().concat([{ name: 'fifo', mode: 0o010644 }]))),
    /特殊文件/,
  );
  await rejectsWith(
    () => inspectArchive(writeZip('setuid.zip', pluginFiles().concat([{ name: 'bin', mode: 0o104755 }]))),
    /setuid/,
  );
});

test('inspect：拒绝加密/不支持的压缩方式', async () => {
  await rejectsWith(
    () => inspectArchive(writeZip('enc.zip', pluginFiles().concat([{ name: 'secret', data: 'x', flags: 1 }]))),
    /加密/,
  );
  await rejectsWith(
    () => inspectArchive(writeZip('bzip2.zip', pluginFiles().concat([{ name: 'x', data: 'x', method: 12 }]))),
    /不支持的压缩方式/,
  );
});

test('inspect：限额（单文件/总量/条目数/manifest）', async () => {
  const bigFile = writeZip('big.zip', pluginFiles().concat([{ name: 'big.bin', data: 'x', declaredSize: 101 * 1024 * 1024 }]));
  await rejectsWith(() => inspectArchive(bigFile), /单个文件超过 100 MiB/);

  const manyZip = writeZip('many.zip', pluginFiles().concat([{ name: 'a', data: 'a' }, { name: 'b', data: 'b' }]));
  await rejectsWith(() => inspectArchive(manyZip, { fileCount: 2 }), /条目数超过 2 个/);

  const totalZip = writeZip('total.zip', pluginFiles().concat([{ name: 'big.bin', data: 'x', declaredSize: 60 }]));
  await rejectsWith(() => inspectArchive(totalZip, { totalBytes: 100 }), /总量超过/);

  const hugeManifest = writeZip('huge-manifest.zip', [
    { name: 'manifest.json', data: '{}', declaredSize: 300 * 1024 },
  ]);
  await rejectsWith(() => inspectArchive(hugeManifest), /manifest\.json 超过/);
});

test('inspect：缺根 manifest、legacy 目录外条目、空归档', async () => {
  await rejectsWith(
    () => inspectArchive(writeZip('nomanifest.zip', [{ name: 'ui/index.js', data: 'x' }])),
    /根目录缺少 manifest\.json/,
  );
  await rejectsWith(
    () =>
      inspectArchive(
        writeZip('outside.zip', [
          { name: 'dev.test.hello/manifest.json', data: '{}' },
          { name: 'other/file.js', data: 'x' },
        ]),
      ),
    /顶层目录之外的条目/,
  );
  await rejectsWith(() => inspectArchive(writeZip('empty.zip', [])), /没有任何文件/);
});

test('extract：内容/权限/哈希正确，CRC 与声明大小不信任', async () => {
  const zip = writeZip('ok.zip', pluginFiles());
  const inspection = await inspectArchive(zip);
  const dest = tempDir();
  const result = await extractArchive(zip, inspection, dest);
  assert.equal(fs.readFileSync(path.join(dest, 'ui/index.js'), 'utf-8'), 'export function mount() {}\n');
  assert.equal(fs.statSync(path.join(dest, 'ui/index.js')).mode & 0o777, 0o644);
  const backend = result.files.find((file) => file.path === 'backend.mjs');
  assert.equal(backend.sha256, sha256('// backend\n'));

  const badCrc = writeZip('bad-crc.zip', pluginFiles().map((entry) => ({ ...entry, declaredCrc: 0 })));
  const badCrcInspection = await inspectArchive(badCrc);
  await rejectsWith(() => extractArchive(badCrc, badCrcInspection, tempDir()), /CRC 校验失败/);

  const lying = writeZip('lying.zip', [
    { name: 'manifest.json', data: '{}' },
    { name: 'big.bin', data: Buffer.alloc(2000, 0x61), declaredSize: 100 },
  ]);
  const lyingInspection = await inspectArchive(lying);
  await rejectsWith(() => extractArchive(lying, lyingInspection, tempDir()), /超过声明|实际大小与声明不符/);
});

test('extract：已取消的信号立即失败且不写文件', async () => {
  const zip = writeZip('abort.zip', pluginFiles());
  const inspection = await inspectArchive(zip);
  const dest = tempDir();
  const controller = new AbortController();
  controller.abort();
  await rejectsWith(() => extractArchive(zip, inspection, dest, { signal: controller.signal }), /安装已取消/);
  assert.deepEqual(fs.readdirSync(dest), []);
});

test('prepareArchiveToStage：合格包落盘 + 缺 integrity 只给提示', async () => {
  const zip = writeZip('prep.zip', pluginFiles());
  const stage = tempDir();
  const prepared = await prepareArchiveToStage({ zipPath: zip, stageDir: stage, checkCompatibility: () => ({ ok: true }) });
  assert.equal(prepared.manifest.id, 'dev.test.hello');
  assert.ok(prepared.warnings.some((w) => /没有 integrity\.json/.test(w)));
  assert.equal(fs.existsSync(path.join(stage, 'ui/index.js')), true);
});

test('prepareArchiveToStage：入口缺失/图标未知/贡献点重复', async () => {
  const missingEntry = manifest();
  missingEntry.contributes.views = [{ id: 'main', title: 'Main', icon: 'extension', entry: 'ui/nope.js' }];
  missingEntry.contributes.sidebar = [{ view: 'main', title: 'Hello', icon: 'extension' }];
  await rejectsWith(
    () => prepareArchiveToStage({ zipPath: writeZip('missing.zip', pluginFiles(missingEntry)), stageDir: tempDir(), checkCompatibility: () => ({ ok: true }) }),
    /入口不存在/,
  );

  const duplicate = manifest();
  duplicate.contributes.views = [
    { id: 'main', title: 'Main', icon: 'extension', entry: 'ui/index.js' },
    { id: 'main', title: 'Main 2', icon: 'extension', entry: 'ui/index.js' },
  ];
  await rejectsWith(
    () => prepareArchiveToStage({ zipPath: writeZip('dup-view.zip', pluginFiles(duplicate)), stageDir: tempDir(), checkCompatibility: () => ({ ok: true }) }),
    /id 重复/,
  );

  const badIcon = manifest();
  badIcon.contributes.views = [{ id: 'main', title: 'Main', icon: 'definitely_not_an_icon', entry: 'ui/index.js' }];
  badIcon.contributes.sidebar = [{ view: 'main', title: 'Hello', icon: 'extension' }];
  const prepared = await prepareArchiveToStage({
    zipPath: writeZip('icon.zip', pluginFiles(badIcon)),
    stageDir: tempDir(),
    checkCompatibility: () => ({ ok: true }),
  });
  assert.ok(prepared.warnings.some((w) => /definitely_not_an_icon/.test(w)));
});

test('prepareArchiveToStage：integrity.json 校验哈希/集合/权限', async () => {
  /** 构造带 integrity 的条目 */
  const withIntegrity = (mutate) => {
    const files = pluginFiles();
    const records = files.map((entry) => {
      const data = Buffer.from(entry.data, 'utf-8');
      return {
        path: entry.name,
        size: data.length,
        mode: '0644',
        sha256: sha256(data),
      };
    });
    const integrity = { generatedBy: 'test', algorithm: 'sha256', files: mutate ? mutate(records) : records };
    return files.concat([{ name: 'integrity.json', data: `${JSON.stringify(integrity, null, 2)}\n` }]);
  };

  const ok = await prepareArchiveToStage({
    zipPath: writeZip('integrity-ok.zip', withIntegrity()),
    stageDir: tempDir(),
    checkCompatibility: () => ({ ok: true }),
  });
  assert.equal(ok.warnings.some((w) => /没有 integrity/.test(w)), false);

  await rejectsWith(
    () =>
      prepareArchiveToStage({
        zipPath: writeZip('integrity-sha.zip', withIntegrity((records) => {
          records[0].sha256 = '0'.repeat(64);
          return records;
        })),
        stageDir: tempDir(),
        checkCompatibility: () => ({ ok: true }),
      }),
    /哈希与 integrity\.json 不符/,
  );

  const files = pluginFiles();
  const manifestText = String(files[0].data);
  const unlisted = files.concat([
    {
      name: 'integrity.json',
      data: JSON.stringify({
        algorithm: 'sha256',
        files: [{ path: 'manifest.json', size: Buffer.byteLength(manifestText), mode: '0644', sha256: sha256(manifestText) }],
      }),
    },
  ]);
  await rejectsWith(
    () =>
      prepareArchiveToStage({
        zipPath: writeZip('integrity-unlisted.zip', unlisted),
        stageDir: tempDir(),
        checkCompatibility: () => ({ ok: true }),
      }),
    /未列出的文件/,
  );
});

test('scanPluginTree：拒绝符号链接并统计哈希', async () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub/a.txt'), 'a');
  const files = await scanPluginTree(dir);
  assert.deepEqual(files.map((file) => file.path), ['sub/a.txt']);
  assert.equal(files[0].sha256, sha256('a'));

  fs.symlinkSync('/etc/passwd', path.join(dir, 'link'));
  await rejectsWith(() => scanPluginTree(dir), /符号链接/);
});
