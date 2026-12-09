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
const { copyPluginTree, prepareArchiveToStage, scanPluginTree } = require('../../dist-electron/plugins/install.js');
const { PluginHost } = require('../../dist-electron/plugins/host.js');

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
function buildZip(entries, options = {}) {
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
    // 可单独伪造本地头 CRC（中央目录仍用真实值）
    if (entry.localCrc !== undefined) header.writeUInt32LE(entry.localCrc, 14);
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

  const comment = options.comment ?? Buffer.alloc(0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(offset - cdStart, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...local, ...cd, eocd, comment]);
}

/** 写一个 zip 到临时目录 */
function writeZip(name, entries, options = {}) {
  const file = path.join(tempDir(), name);
  fs.writeFileSync(file, buildZip(entries, options));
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

test('extract：零压缩数据不能绕过大小/CRC 校验', async () => {
  const lying = writeZip('zero-csize.zip', [
    { name: 'manifest.json', data: '{}' },
    { name: 'empty-but-not.bin', data: '', declaredSize: 10 },
  ]);
  await rejectsWith(() => inspectArchive(lying), /缺少压缩数据|大小与声明不符/);
});

test('extract：本地头 CRC 与中央目录不一致时拒绝', async () => {
  const zip = writeZip('local-crc.zip', pluginFiles().map((entry) => ({ ...entry, localCrc: 0 })));
  const inspection = await inspectArchive(zip);
  await rejectsWith(() => extractArchive(zip, inspection, tempDir()), /本地文件头的 CRC\/大小与中央目录不一致/);
});

test('inspect：祖先为文件时拒绝（相邻排序不够）', async () => {
  const zip = writeZip('ancestor.zip', pluginFiles().concat([
    { name: 'a', data: 'file' },
    { name: 'a-', data: 'file' },
    { name: 'a/b', data: 'nested' },
  ]));
  await rejectsWith(() => inspectArchive(zip), /文件与目录同名/);
});

test('inspect：隐式目录计入节点预算', async () => {
  const entries = [{ name: 'manifest.json', data: '{}' }];
  for (let i = 0; i < 6; i += 1) entries.push({ name: `d${i}/e${i}/f.bin`, data: 'x' });
  await rejectsWith(() => inspectArchive(writeZip('nodes.zip', entries), { nodeBudget: 10 }), /文件系统节点超过 10 个/);
});

test('inspect：注释里的伪 EOCD 不会遮蔽真实 EOCD', async () => {
  // 注释最后 22 字节是一个「自洽」的伪 EOCD（条目数 0、目录偏移 0）
  const fake = Buffer.alloc(22);
  fake.writeUInt32LE(0x06054b50, 0);
  const zip = writeZip('fake-eocd.zip', pluginFiles(), { comment: fake });
  const inspection = await inspectArchive(zip);
  assert.equal(inspection.manifestEntry.path, 'manifest.json');
});

test('extract：进行中取消会终止并保留部分文件由调用方清理', async () => {
  const zip = writeZip('abort-mid.zip', pluginFiles().concat(
    Array.from({ length: 8 }, (_, i) => ({ name: `ui/extra-${i}.js`, data: `export const x${i} = ${i};\n` })),
  ));
  const inspection = await inspectArchive(zip);
  const dest = tempDir();
  const controller = new AbortController();
  let seen = 0;
  await rejectsWith(
    () => extractArchive(zip, inspection, dest, {
      signal: controller.signal,
      onProgress: () => {
        seen += 1;
        if (seen === 2) controller.abort();
      },
    }),
    /安装已取消/,
  );
  assert.ok(fs.readdirSync(dest).length > 0, '取消前已写出的文件应留在 staging 由调用方清理');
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

test('prepareArchiveToStage：使用私有快照，安装中删除源包不影响结果且快照会清理', async () => {
  const zip = writeZip('snapshot.zip', pluginFiles());
  const stage = tempDir();
  const countSnapshots = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('hoshineko-plugin-snapshot-')).length;
  const before = countSnapshots();
  let removed = false;
  const prepared = await prepareArchiveToStage({
    zipPath: zip,
    stageDir: stage,
    checkCompatibility: () => ({ ok: true }),
    onProgress: () => {
      if (removed) return;
      removed = true;
      fs.rmSync(zip);
    },
  });
  assert.equal(removed, true);
  assert.equal(fs.existsSync(zip), false);
  assert.equal(prepared.manifest.id, 'dev.test.hello');
  assert.equal(fs.readFileSync(path.join(stage, 'ui/index.js'), 'utf-8'), 'export function mount() {}\n');
  assert.equal(countSnapshots(), before);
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

test('prepareArchiveToStage：integrity 不能记录目录/结尾斜杠', async () => {
  const files = pluginFiles();
  const integrity = {
    algorithm: 'sha256',
    files: [{ path: 'ui/', size: 0, mode: '0644', sha256: '0'.repeat(64) }],
  };
  await rejectsWith(
    () => prepareArchiveToStage({
      zipPath: writeZip('integrity-dir.zip', files.concat([{ name: 'integrity.json', data: JSON.stringify(integrity) }])),
      stageDir: tempDir(),
      checkCompatibility: () => ({ ok: true }),
    }),
    /只能记录文件/,
  );
});

test('严格 manifest：权限表/engines 空值/contributes:null', async () => {
  const tooMany = manifest();
  tooMany.permissions = Array.from({ length: 65 }, (_, i) => `p${i}`);
  await rejectsWith(
    () => prepareArchiveToStage({ zipPath: writeZip('perm-many.zip', pluginFiles(tooMany)), stageDir: tempDir(), checkCompatibility: () => ({ ok: true }) }),
    /permissions 最多 64 项/,
  );

  const duplicate = manifest();
  duplicate.permissions = ['fs.read', 'fs.read'];
  await rejectsWith(
    () => prepareArchiveToStage({ zipPath: writeZip('perm-dup.zip', pluginFiles(duplicate)), stageDir: tempDir(), checkCompatibility: () => ({ ok: true }) }),
    /permissions 重复/,
  );

  const emptyEngine = manifest({ engines: { hoshineko: '   ' } });
  await rejectsWith(
    () => prepareArchiveToStage({ zipPath: writeZip('engine-empty.zip', pluginFiles(emptyEngine)), stageDir: tempDir(), checkCompatibility: () => ({ ok: true }) }),
    /engines\.hoshineko 必须是非空字符串/,
  );

  const nullContributes = manifest({ contributes: null });
  await rejectsWith(
    () => prepareArchiveToStage({ zipPath: writeZip('contributes-null.zip', pluginFiles(nullContributes)), stageDir: tempDir(), checkCompatibility: () => ({ ok: true }) }),
    /contributes 必须是对象/,
  );

  const unknownPermission = manifest();
  unknownPermission.permissions = ['fs.read', 'quantum.teleport'];
  const prepared = await prepareArchiveToStage({
    zipPath: writeZip('perm-unknown.zip', pluginFiles(unknownPermission)),
    stageDir: tempDir(),
    checkCompatibility: () => ({ ok: true }),
  });
  assert.ok(prepared.warnings.some((w) => /quantum\.teleport/.test(w)));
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


test('copyPluginTree：复制时计量并拒绝超限/符号链接/取消', async () => {
  const source = tempDir();
  fs.mkdirSync(path.join(source, 'sub'));
  fs.writeFileSync(path.join(source, 'sub/a.bin'), Buffer.alloc(32, 1));
  const target = tempDir();
  const files = await copyPluginTree(source, target, {});
  assert.deepEqual(files.map((file) => file.path), ['sub/a.bin']);
  assert.equal(files[0].sha256, sha256(Buffer.alloc(32, 1)));

  const tooBigTarget = tempDir();
  await rejectsWith(() => copyPluginTree(source, tooBigTarget, { limits: { fileBytes: 8 } }), /单个文件超过/);

  fs.symlinkSync('/etc/passwd', path.join(source, 'link'));
  await rejectsWith(() => copyPluginTree(source, tempDir(), {}), /符号链接/);

  const controller = new AbortController();
  controller.abort();
  await rejectsWith(() => copyPluginTree(source, tempDir(), { signal: controller.signal }), /安装已取消/);
});


/** 创建只用于安装测试的宿主（不启动任何插件） */
function makeHost(overrides = {}) {
  const root = tempDir('hoshineko-p0c-host-');
  return {
    host: new PluginHost({
      getConfigValue: () => undefined,
      setConfigValue: () => null,
      notify: () => {},
      onChange: () => {},
      pluginsDir: path.join(root, 'plugins'),
      dataDir: path.join(root, 'data'),
      stateFile: path.join(root, 'state.json'),
      locale: () => 'zh-CN',
      hostVersion: () => '5.2.1007',
      ...overrides,
    }),
    root,
  };
}

test('安装失败带稳定错误码：not-found / unsafe-path / limit / unsupported / integrity / manifest / incompatible', async () => {
  const { host } = makeHost();

  assert.equal((await host.installFromArchive(path.join(os.tmpdir(), 'no-such-plugin.zip'))).code, 'not-found');
  assert.equal((await host.installFromDirectory(path.join(os.tmpdir(), 'no-such-plugin-dir'))).code, 'not-found');

  const unsafe = writeZip('code-unsafe.zip', pluginFiles().concat([{ name: '../evil', data: 'x' }]));
  assert.equal((await host.installFromArchive(unsafe)).code, 'unsafe-path');

  const limited = writeZip('code-limit.zip', pluginFiles().concat([{ name: 'big.bin', data: 'x', declaredSize: 101 * 1024 * 1024 }]));
  assert.equal((await host.installFromArchive(limited)).code, 'limit');

  const unsupported = writeZip('code-method.zip', pluginFiles().concat([{ name: 'x.bin', data: 'x', method: 12 }]));
  assert.equal((await host.installFromArchive(unsupported)).code, 'unsupported');

  const badCrc = writeZip('code-crc.zip', pluginFiles().map((entry) => ({ ...entry, declaredCrc: 0 })));
  assert.equal((await host.installFromArchive(badCrc)).code, 'integrity');

  const badManifest = writeZip('code-manifest.zip', [{ name: 'manifest.json', data: '{ not json' }]);
  assert.equal((await host.installFromArchive(badManifest)).code, 'manifest');

  const incompatible = manifest({ apiVersion: '^2.0.0', contributes: { views: [], commands: [], sidebar: [], settings: [] } });
  const incompatibleZip = writeZip('code-incompatible.zip', pluginFiles(incompatible));
  assert.equal((await host.installFromArchive(incompatibleZip)).code, 'incompatible');
});

test('同 id 安装执行原子更新，失败码 aborted / timeout 保留', async () => {
  const { host, root } = makeHost();
  const zip = writeZip('code-ok.zip', pluginFiles());

  const first = await host.installFromArchive(zip);
  assert.equal(first.manifest?.id, 'dev.test.hello');
  assert.equal(fs.existsSync(path.join(root, 'plugins', 'dev.test.hello', 'manifest.json')), true);

  const v2Zip = writeZip('code-v2.zip', pluginFiles(manifest({ version: '2.0.0' })));
  const second = await host.installFromArchive(v2Zip);
  assert.equal(second.manifest?.id, 'dev.test.hello');
  assert.equal(second.manifest?.version, '2.0.0');
  const installed = JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'dev.test.hello', 'manifest.json'), 'utf-8'));
  assert.equal(installed.version, '2.0.0');
  assert.equal(fs.readdirSync(path.join(root, 'plugins')).some((name) => name.startsWith('.old-')), false);

  const aborted = new AbortController();
  aborted.abort();
  const cancelled = await host.installFromArchive(writeZip('code-cancel.zip', pluginFiles().map((entry) => ({ ...entry, name: `other/${entry.name}` }))), {
    signal: aborted.signal,
  });
  assert.equal(cancelled.code, 'aborted');

  const timeoutSignal = AbortSignal.timeout(1);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const timedOut = await host.installFromArchive(zip, { signal: timeoutSignal });
  assert.equal(timedOut.code, 'timeout');
});


test('提交后刷新失败仍保留已安装目录，并返回 refresh', async () => {
  const { host, root } = makeHost();
  const refreshManifest = manifest({ id: 'dev.test.refresh', name: 'Refresh' });
  const zip = writeZip('refresh.zip', pluginFiles(refreshManifest));
  // 模拟 rename 之后 list() 抛错
  host.list = () => { throw new Error('scan failed'); };
  const result = await host.installFromArchive(zip);
  assert.equal(result.code, 'refresh');
  assert.equal(fs.existsSync(path.join(root, 'plugins', 'dev.test.refresh', 'manifest.json')), true);
});

test('安装成功但 toast 通知失败不影响结果', async () => {
  const { host, root } = makeHost({ notify: () => { throw new Error('toast failed'); } });
  const result = await host.installFromArchive(writeZip('notify.zip', pluginFiles()));
  assert.equal(result.manifest?.id, 'dev.test.hello');
  assert.equal(fs.existsSync(path.join(root, 'plugins', 'dev.test.hello', 'manifest.json')), true);
});

test('prepareArchiveToStage：取消信号在快照阶段生效且不残留快照', async () => {
  const zip = writeZip('cancel-snapshot.zip', pluginFiles());
  const countSnapshots = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('hoshineko-plugin-snapshot-')).length;
  const before = countSnapshots();
  const controller = new AbortController();
  controller.abort();
  await rejectsWith(
    () => prepareArchiveToStage({
      zipPath: zip,
      stageDir: tempDir(),
      signal: controller.signal,
      checkCompatibility: () => ({ ok: true }),
    }),
    /安装已取消/,
  );
  assert.equal(countSnapshots(), before);
});
