/**
 * `create`：生成最小可运行的插件工程（UI + JS 后端 / 仅 UI / 仅后端）。
 *
 * 目标是「空目录 → 改代码 → build → 安装」，模板只依赖 SDK 的构建期内联，
 * 不要求作者先装依赖。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 支持的模板。 */
export const TEMPLATES = {
  'ui-backend': '界面 + JS 后端（默认）',
  'ui-only': '仅界面',
  'backend-only': '仅后端（无可视视图）',
};

/**
 * 把目录名规范成插件 id 的末段。
 *
 * @param {string} text - 原始文本。
 * @returns {string} 仅含 `[A-Za-z0-9._-]` 的片段。
 */
function slugify(text) {
  const slug = String(text).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'plugin';
}

/**
 * 生成 manifest。
 *
 * @param {{ id: string, title: string, template: string }} options - 基本信息。
 * @returns {Record<string, any>} manifest 对象。
 */
function manifestFor({ id, title, template }) {
  const manifest = {
    id,
    name: title,
    version: '0.1.0',
    apiVersion: '^1.0.0',
    engines: { hoshineko: '>=5.2.0' },
    permissions: [],
  };
  if (template !== 'ui-only') {
    manifest.backend = { kind: 'js', entry: 'backend/index.mjs', autoRestart: true };
  }
  if (template !== 'backend-only') {
    manifest.contributes = {
      views: [{ id: 'main', title, icon: 'extension', entry: 'ui/main.js' }],
      sidebar: [{ view: 'main', title, icon: 'extension', order: 90 }],
      settings: [
        { id: 'greeting', type: 'string', default: 'Hello', title: '问候语', description: '演示读写插件配置' },
      ],
    };
    manifest.permissions = [];
  }
  return manifest;
}

/** 生成 UI 入口（JSX；React 由宿主提供，构建时进 shim）。 */
const UI_ENTRY = `import { useEffect, useState } from 'react';

/**
 * 插件 UI 入口：宿主在 Shadow DOM 里调用。
 *
 * @param {HTMLElement} container - 挂载点。
 * @param {import('@hoshineko/plugin-api/ui').PluginUiApi} api - 宿主注入的 API。
 * @returns {() => void} 清理函数。
 */
export function mount(container, api) {
  const root = api.createRoot(container);
  root.render(<App api={api} />);
  return () => root.unmount();
}

/** 示例应用：读写配置 + 调后端 + 监听后端推送。 */
function App({ api }) {
  const [status, setStatus] = useState('准备就绪');
  const [greeting, setGreeting] = useState('');
  const active = api.useHostActive();

  useEffect(() => {
    void api.config.get('greeting').then((value) => setGreeting(String(value ?? '')));
    return api.backend.onMessage((message) => setStatus(\`收到后端事件：\${JSON.stringify(message)}\`));
  }, [api]);

  return (
    <div style={{ display: 'grid', gap: 12, fontFamily: 'system-ui, sans-serif' }}>
      <h2 style={{ margin: 0 }}>__TITLE__</h2>
      <p style={{ margin: 0, color: 'var(--md-sys-color-on-surface-variant)' }}>
        标签页状态：{active ? '可见' : '后台'}
      </p>
      <label style={{ display: 'grid', gap: 4 }}>
        问候语
        <input
          value={greeting}
          onChange={(event) => setGreeting(event.target.value)}
          style={{ padding: '6px 8px' }}
        />
      </label>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={() => void api.config.set('greeting', greeting)}>保存配置</button>
        <button
          type="button"
          onClick={async () => {
            try {
              const result = await api.backend.call('echo', { value: greeting });
              setStatus(\`后端回应：\${JSON.stringify(result)}\`);
            } catch (error) {
              setStatus(\`后端调用失败：\${error.message}\`);
            }
          }}
        >
          调后端
        </button>
      </div>
      <pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{status}</pre>
    </div>
  );
}
`;

/** 生成 JS 后端入口（SDK 版）。 */
const BACKEND_ENTRY = `import { createServer } from '@hoshineko/plugin-sdk-node';

const server = createServer({
  methods: {
    /** UI 经宿主 RPC 调用：回显参数 + 运行时信息。 */
    echo: (params, ctx) => ({
      echo: params?.value ?? null,
      pluginId: ctx.pluginId,
      node: process.version,
      at: new Date().toISOString(),
    }),
  },
  async onActivate(ctx) {
    ctx.log(\`已激活（locale=\${ctx.locale}）\`);
    ctx.emit({ type: 'ready', pluginId: ctx.pluginId });
  },
});

server.start().catch((error) => {
  console.error(\`启动失败：\${error.message}\`);
  process.exit(1);
});
`;

/** 构建配置模板（纯 JS 对象；不依赖 CLI 包已安装）。 */
const CONFIG_FILE = `/**
 * 构建配置：入口路径 + 额外复制项；manifest 是 id/贡献点的唯一权威。
 *
 * @type {import('@hoshineko/plugin-cli').PluginBuildConfig}
 */
export default {
  manifest: 'manifest.json',
  ui: { main: 'src/ui/main.jsx' },
  backend: 'src/backend/index.mjs',
  files: ['README.md'],
};
`;

/**
 * 写入模板文件。
 *
 * @param {string} root - 目标目录。
 * @param {{ id: string, title: string, template: string }} options - 基本信息。
 * @returns {string[]} 已写入的相对路径。
 */
function writeTemplate(root, options) {
  /** @type {Array<[string, string]>} */
  const files = [];
  const manifest = manifestFor(options);
  files.push(['manifest.json', `${JSON.stringify(manifest, null, 2)}\n`]);
  const config = CONFIG_FILE
    .replace("  ui: { main: 'src/ui/main.jsx' },\n", options.template === 'backend-only' ? '' : "  ui: { main: 'src/ui/main.jsx' },\n")
    .replace("  backend: 'src/backend/index.mjs',\n", options.template === 'ui-only' ? '' : "  backend: 'src/backend/index.mjs',\n");
  files.push(['hoshineko.config.mjs', config]);
  if (options.template !== 'backend-only') {
    files.push(['src/ui/main.jsx', UI_ENTRY.replaceAll('__TITLE__', options.title)]);
  }
  if (options.template !== 'ui-only') {
    files.push(['src/backend/index.mjs', BACKEND_ENTRY]);
  }
  const name = options.id.split('.').at(-1) ?? options.id;
  files.push(['package.json', `${JSON.stringify({
    name,
    private: true,
    version: '0.1.0',
    type: 'module',
    scripts: {
      build: 'hoshineko-plugin build',
      pack: 'hoshineko-plugin pack',
      doctor: 'hoshineko-plugin doctor',
    },
  }, null, 2)}\n`]);
  files.push(['.gitignore', 'dist/\n.hoshineko/\n*.zip\n*.sha256\n']);
  files.push(['README.md', readmeFor(options)]);
  for (const [rel, content] of files) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return files.map(([rel]) => rel);
}

/**
 * 生成 README。
 *
 * @param {{ id: string, title: string }} options - 基本信息。
 * @returns {string} Markdown。
 */
function readmeFor(options) {
  return `# ${options.title}

HoshinekoFM 插件（id：\`${options.id}\`）。

## 开发

\`\`\`bash
hoshineko-plugin doctor   # 检查环境与 manifest
hoshineko-plugin build    # 产出 dist/（可直接安装的目录）
hoshineko-plugin pack     # 产出 ${options.id}-<version>.zip + .sha256
\`\`\`

把 \`dist/\` 复制到 \`$XDG_DATA_HOME/HoshinekoFM/plugins/${options.id}/\`，或在设置 → 插件里
「从 zip 安装」生成的包；然后启用插件。

## 约束

- UI 与宿主同 realm：**不要**自带 React / \`@material/web\` / UI 包；构建器会把
  \`react\` 等 alias 到宿主实例，直接 import \`@material/web\` 会构建失败。
- 后端必须自包含：构建器会把 \`@hoshineko/plugin-sdk-node\` 内联进 \`backend/index.mjs\`。
- 版本语义：\`manifest.apiVersion\` 是宿主插件 API 范围，\`engines.hoshineko\` 是宿主应用版本。
`;
}

/**
 * 执行 `create`。
 *
 * @param {string} target - 目标目录。
 * @param {{ template?: string, id?: string, name?: string }} [options] - 模板与标识。
 * @returns {{ dir: string, id: string, files: string[] }} 结果。
 * @throws {Error} 目录非空或模板未知。
 */
export function createPlugin(target, options = {}) {
  const template = options.template ?? 'ui-backend';
  if (!TEMPLATES[template]) {
    throw new Error(`未知模板：${template}（可选：${Object.keys(TEMPLATES).join(' / ')}）`);
  }
  const dir = path.resolve(process.cwd(), target);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) {
    throw new Error(`目录非空，拒绝覆盖：${dir}`);
  }
  fs.mkdirSync(dir, { recursive: true });
  const title = options.name ?? 'Hello Plugin';
  const id = options.id ?? `dev.example.${slugify(path.basename(dir))}`;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new Error(`插件 id 非法：${id}`);
  const files = writeTemplate(dir, { id, title, template });
  return { dir, id, files };
}
