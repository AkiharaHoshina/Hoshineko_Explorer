#!/usr/bin/env node
/**
 * `hoshineko-plugin` CLI 入口。
 *
 * 命令：create / build / pack / doctor（P0-B）。设计见 `docs/插件工具链设计.md` §6。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlugin, TEMPLATES } from './commands/create.js';
import { doctor } from './commands/doctor.js';
import { buildPlugin } from './lib/build.js';
import { packPlugin } from './lib/pack.js';
import { defaultRegistryPath, devProject, linkProject, unlinkProject } from './lib/dev.js';

/** CLI 版本（读自身 package.json）。 */
const VERSION = JSON.parse(
  fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf-8'),
).version;

const HELP = `hoshineko-plugin ${VERSION}

用法：hoshineko-plugin <命令> [选项]

命令：
  create <目录>        生成插件工程（默认模板 ui-backend）
      --template <t>   ${Object.entries(TEMPLATES).map(([key, label]) => `${key}（${label}）`).join(' / ')}
      --id <id>        指定插件 id（默认 dev.example.<目录名>）
      --name <名称>    显示名（默认 Hello Plugin）
  build                构建到 dist/（可直接安装的插件目录）
      --root <目录>    项目根目录（默认当前目录）
      --out <目录>     产物目录（默认 dist）
  pack                 干净构建 + 打包 zip + SHA-256 旁车
      --root <目录> / --out-file <文件>
  link                 构建并登记到 dev 注册表（宿主按 generation 重载）
      --root <目录> / --out <目录> / --registry <文件>
  unlink               从 dev 注册表移除
      --root <目录> / --id <插件 id> / --registry <文件>
  dev                  构建/登记后监听源码，变更自动重建（Ctrl+C 取消登记）
      --root <目录> / --out <目录> / --registry <文件>
  test                 运行 doctor + 构建检查
      --root <目录>
  doctor               环境与工程诊断（只读）

示例：
  hoshineko-plugin create my-plugin
  cd my-plugin && hoshineko-plugin build && hoshineko-plugin pack
`;

/**
 * 解析 `--key value` / `--key=value`。
 *
 * @param {string[]} argv - 参数（不含命令）。
 * @returns {{ positional: string[], flags: Record<string, string | boolean> }} 解析结果。
 * @throws {Error} 未知选项或缺少值。
 */
function parseArgs(argv) {
  /** @type {string[]} */
  const positional = [];
  /** @type {Record<string, string | boolean>} */
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const [rawKey, inline] = arg.slice(2).split('=', 2);
    if (inline !== undefined) {
      flags[rawKey] = inline;
      continue;
    }
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[rawKey] = next;
      i += 1;
    } else {
      flags[rawKey] = true;
    }
  }
  return { positional, flags };
}

/**
 * 打印诊断结果。
 *
 * @param {Awaited<ReturnType<typeof doctor>>} result - 诊断结果。
 * @param {boolean} json - 是否输出 JSON。
 */
function printDoctor(result, json) {
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  for (const [key, value] of Object.entries(result.info)) console.log(`  ${key}: ${value}`);
  for (const warning of result.warnings) console.log(`  ! ${warning}`);
  for (const error of result.errors) console.log(`  ✗ ${error}`);
  console.log(result.ok ? '\n✓ 诊断通过' : '\n✗ 诊断失败');
}

/**
 * CLI 主流程。
 *
 * @param {string[]} argv - 参数。
 * @returns {Promise<number>} 退出码。
 */
async function main(argv) {
  const [command, ...rest] = argv;
  const { positional, flags } = parseArgs(rest);
  const root = typeof flags.root === 'string' ? path.resolve(flags.root) : process.cwd();

  switch (command) {
  case undefined:
  case '-h':
  case '--help':
  case 'help':
    console.log(HELP);
    return 0;
  case '-v':
  case '--version':
    console.log(VERSION);
    return 0;
  case 'create': {
    const target = positional[0];
    if (!target) throw new Error('用法：hoshineko-plugin create <目录>');
    const result = createPlugin(target, {
      template: typeof flags.template === 'string' ? flags.template : undefined,
      id: typeof flags.id === 'string' ? flags.id : undefined,
      name: typeof flags.name === 'string' ? flags.name : undefined,
    });
    console.log(`✓ 已创建 ${result.id} → ${result.dir}`);
    for (const file of result.files) console.log(`  + ${file}`);
    console.log('\n下一步：');
    console.log(`  cd ${path.relative(process.cwd(), result.dir) || '.'}`);
    console.log('  hoshineko-plugin doctor');
    console.log('  hoshineko-plugin build');
    return 0;
  }
  case 'build': {
    const result = await buildPlugin({
      root,
      out: typeof flags.out === 'string' ? flags.out : undefined,
      log: (message) => console.log(`  ${message}`),
    });
    for (const warning of result.warnings) console.log(`  ! ${warning}`);
    console.log(`\n✓ 构建完成：${path.relative(root, result.outDir) || '.'}（${result.files.length} 个文件）`);
    return 0;
  }
  case 'pack': {
    const result = await packPlugin({
      root,
      outFile: typeof flags['out-file'] === 'string' ? flags['out-file'] : undefined,
      log: (message) => console.log(`  ${message}`),
    });
    for (const warning of result.warnings) console.log(`  ! ${warning}`);
    console.log(`\n✓ ${path.basename(result.zipPath)}（${(result.size / 1024).toFixed(1)} KiB，${result.entries.length} 项）`);
    console.log(`  sha256: ${result.sha256}`);
    return 0;
  }
  case 'link': {
    const result = await linkProject({
      root,
      out: typeof flags.out === 'string' ? flags.out : undefined,
      registryFile: typeof flags.registry === 'string' ? path.resolve(flags.registry) : defaultRegistryPath(),
      log: (message) => console.log(`  ${message}`),
    });
    console.log(`\n✓ dev 已登记：${result.id}（generation ${result.generation}）`);
    console.log(`  产物：${result.out}`);
    console.log(`  注册表：${result.registryFile}`);
    return 0;
  }
  case 'unlink': {
    const result = unlinkProject({
      root,
      id: typeof flags.id === 'string' ? flags.id : undefined,
      registryFile: typeof flags.registry === 'string' ? path.resolve(flags.registry) : defaultRegistryPath(),
    });
    console.log(result.removed ? `✓ 已移除 dev 登记：${result.id}` : '（没有对应的 dev 登记）');
    return 0;
  }
  case 'dev': {
    const handle = await devProject({
      root,
      out: typeof flags.out === 'string' ? flags.out : undefined,
      registryFile: typeof flags.registry === 'string' ? path.resolve(flags.registry) : defaultRegistryPath(),
      log: (message) => console.log(`  ${message}`),
    });
    const stop = () => {
      handle.stop();
      console.log('\n✓ dev 已结束，登记已移除');
      process.exit(0);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return 0;
  }
  case 'test': {
    const diag = await doctor({ root });
    printDoctor(diag, false);
    if (!diag.ok) return 1;
    const result = await buildPlugin({ root, log: (message) => console.log(`  ${message}`) });
    console.log(`\n✓ test 构建通过：${path.relative(root, result.outDir) || '.'}（${result.files.length} 个文件）`);
    return 0;
  }
  case 'doctor': {
    const result = await doctor({ root });
    printDoctor(result, flags.json === true);
    return result.ok ? 0 : 1;
  }
  default:
    console.error(`未知命令：${command}\n`);
    console.log(HELP);
    return 1;
  }
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
}).catch((error) => {
  console.error(`✗ ${error.message}`);
  process.exitCode = 1;
});
