/**
 * `hoshineko-plugin://<pluginId>/<relative-path>` 协议。
 *
 * 插件 UI 是宿主动态 import 的 ESM；协议只读插件自己的目录，拒绝
 * `..`/绝对路径/符号链接逃逸。设计见 `docs/插件体系可行性报告.md` §五。
 */
import { protocol } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PluginHost } from './host';

/** 协议名（main.ts 在 ready 前注册为 standard/secure） */
export const PLUGIN_SCHEME = 'hoshineko-plugin';

/** 扩展名 → Content-Type（插件 UI 常见资源；未知按二进制） */
const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
};

/**
 * 注册协议 handler（app ready 后调用一次）。
 *
 * @param host - 插件宿主（校验插件存在并定位目录）
 */
export function registerPluginProtocol(host: PluginHost): void {
  protocol.handle(PLUGIN_SCHEME, async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('bad url', { status: 400 });
    }
    const pluginId = url.hostname;
    const dir = host.getPluginDir(pluginId);
    if (!dir) return new Response('plugin not found', { status: 404 });

    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    } catch {
      return new Response('bad path', { status: 400 });
    }
    if (!rel || rel.includes('\\') || rel.includes('\0')) {
      return new Response('bad path', { status: 400 });
    }
    const target = path.resolve(dir, rel);
    const root = path.resolve(dir);
    if (target !== root && !target.startsWith(root + path.sep)) {
      return new Response('forbidden', { status: 403 });
    }
    try {
      // 用 realpath 再校验一次，防目录内符号链接逃逸
      const real = fs.realpathSync(target);
      const realRoot = fs.realpathSync(root);
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
        return new Response('forbidden', { status: 403 });
      }
      const stat = fs.statSync(real);
      if (!stat.isFile()) return new Response('not found', { status: 404 });
      const body = fs.readFileSync(real);
      const mime = MIME[path.extname(real).toLowerCase()] ?? 'application/octet-stream';
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Cache-Control': 'no-cache',
          // 协议来源与宿主页面不同源：动态 import 需要 CORS 放行
          'Access-Control-Allow-Origin': '*',
        },
      });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
}
