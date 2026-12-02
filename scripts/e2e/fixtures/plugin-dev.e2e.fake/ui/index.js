/**
 * e2e 129 假插件的 UI（插件 v1 ABI：`export function mount(container, api)`）。
 *
 * 运行在宿主渲染进程的 Shadow DOM 里，**不带自己的 React/@material/web**
 * （双实例会白屏）——React 与 UI 组件都从 `api` 取（这里只用全局注册好的
 * `md-filled-button` 与原生 DOM，足够验证挂载与后端桥）。
 *
 * 元素类名是 e2e 断言的锚点：`.fake-plugin-title` / `.fake-plugin-result`。
 */

/**
 * 挂载插件 UI。
 * @param {HTMLElement} container - 宿主提供的挂载点（shadow 内）
 * @param {{config: {get: (key: string) => Promise<unknown>},
 *          backend: {call: (method: string, params?: unknown) => Promise<unknown>}}} api
 *   宿主注入的插件 API
 * @returns {() => void} 清理函数（视图卸载时调用）
 */
export function mount(container, api) {
  const title = document.createElement('h2');
  title.className = 'fake-plugin-title';
  title.textContent = 'Fake Plugin UI';
  container.appendChild(title);

  const result = document.createElement('pre');
  result.className = 'fake-plugin-result';
  container.appendChild(result);

  const button = document.createElement('md-filled-button');
  button.textContent = 'Echo';
  button.addEventListener('click', () => {
    void (async () => {
      try {
        const greeting = await api.config.get('greeting');
        const echoed = await api.backend.call('echo', { value: 'ping' });
        result.textContent = JSON.stringify({ greeting, echo: echoed ? echoed.echo : null });
      } catch (error) {
        result.textContent = `error: ${error && error.message ? error.message : String(error)}`;
      }
    })();
  });
  container.appendChild(button);

  return () => {
    container.innerHTML = '';
  };
}
