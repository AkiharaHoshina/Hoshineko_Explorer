/**
 * 测试用插件后端：只用 SDK，写「方法表 + 生命周期」。
 *
 * 覆盖握手、激活、RPC、错误码、配置读写、通知、fs.watch → fileChanged、
 * UI 直连方法与 `emitDirect` 推送、shutdown。
 */
import fs from 'node:fs';
import { createServer, RpcError } from '../../src/index.js';

const server = createServer({
  methods: {
    /** 回声，验证 UI → 宿主 → 后端的完整链路。 */
    echo: (params) => ({
      echo: params?.value ?? null,
      pluginId: server.api.pluginId,
      node: process.version,
    }),
    /** 故意抛带 code/data 的错误，验证错误透传。 */
    boom: () => {
      throw new RpcError(-32603, '故意失败', { hint: 'test' });
    },
    /** 返回运行时上下文。 */
    info: () => ({
      locale: server.api.locale,
      dataDir: server.api.dataDir,
      instanceId: server.api.instanceId,
      permissions: server.api.permissions,
      config: server.api.config,
    }),
    /** 返回 undefined，应被规范化为 null。 */
    nothing: () => undefined,
    /** 读配置。 */
    configGet: (params) => server.api.getConfig(params.key),
    /** 写配置。 */
    configSet: (params) => server.api.setConfig(params.key, params.value),
    /** 宿主通知。 */
    notify: (params) => server.api.notify({ title: 'T', message: params.message }),
    /** 向已认证的 UI 直连客户端广播，返回连接数。 */
    broadcast: (params, ctx) => ctx.emitDirect('ui/beat', { at: Date.now() }),
  },
  uiMethods: {
    /** 直连回声。 */
    echo: (params) => ({ direct: params?.value ?? null }),
    /** 订阅后立刻推送一条 `ui/event`（验证 emitDirect）。 */
    subscribe: (params, ctx) => {
      ctx.emitDirect('ui/event', { streamed: true, at: new Date().toISOString() });
      return null;
    },
  },
  onActivate(ctx) {
    ctx.log(`activated:${ctx.locale}`);
    ctx.emit({ type: 'ready', locale: ctx.locale, uiDirect: Boolean(process.env.HOSHINEKO_PLUGIN_UI_SOCKET) });
    // 数据目录不存在时忽略（宿主通常会创建）
    void ctx.watch(ctx.dataDir).catch((error) => ctx.log(`watch 失败：${error.message}`));
  },
  onFileChanged(event, ctx) {
    ctx.emit({ type: 'fileChanged', ...event });
  },
  onConfigChanged(event, ctx) {
    ctx.emit({ type: 'configChanged', key: event.key ?? null, value: event.value ?? null });
  },
  onShutdown() {
    // 宿主断连/停机时也必须执行（测试用外部 marker 文件断言）
    const marker = process.env.SHUTDOWN_MARKER;
    if (marker) {
      try {
        fs.writeFileSync(marker, 'shutdown');
      } catch { /* 忽略 */ }
    }
  },
});

server.start().catch((error) => {
  console.error(`启动失败：${error.message}`);
  process.exit(1);
});
