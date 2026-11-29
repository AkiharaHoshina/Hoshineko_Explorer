import { useState, useEffect, useRef } from 'react';
import { syncGet } from '../config/bootstrap';

/**
 * 偏好读取 hook：**配置优先、旧 localStorage 兜底**（配置存储 v0 步 4）。
 *
 * 读：首帧初值走 `syncGet()`——主进程配置文件里有这个键就用它；配置文件
 * 不存在（`fresh`）/服务模式（`restricted`）/非 Electron 环境才回落到旧
 * localStorage，那里也没有则用调用方默认值。语义与 `src/config/bootstrap.ts`
 * 完全一致，避免「首帧读配置、挂载后又被 hook 拉回旧值」的两套真相。
 *
 * 写：**仍写 localStorage**（步 5 才切到 `config:set`）。也就是说本步之后
 * 旧存储仍是唯一写入目标，只是不再享有读取优先权——配置文件尚未迁移时
 * （生产现状：`config.json` 不存在）行为与改动前完全一致。
 *
 * 两个变更通道：
 * - `storage` 事件：其他窗口写 localStorage（步 4 期间仍是主要通道）；
 * - `config:changed`：主进程写入成功后广播（步 5 起的主要通道，
 *   同窗口内的重复实例也能收到，不再依赖跨窗口 storage 事件）。
 *
 * @param key - 配置键（同时是旧 localStorage 的键名）
 * @param defaultValue - 键未设置时的默认值（须与 `electron/config/schema.ts` 一致）
 * @returns `[当前值, setter]`——setter 与 `useState` 同构
 */
export const useLocalStorage = <T>(key: string, defaultValue: T): [T, (value: T | ((val: T) => T)) => void] => {
  const [value, setValue] = useState<T>(() => {
    return syncGet(key, defaultValue);
  });

  /**
   * 首次挂载跳过写入：保持"键不存在 = 用户从未修改过"的语义。
   * 若首次挂载就把默认值写入，就无法区分"从未选择"与"手动选择了默认值"
   * （如设置里的语言跟随系统）。
   */
  const firstRenderRef = useRef(true);

  useEffect(() => {
    if (firstRenderRef.current) {
      firstRenderRef.current = false;
      return;
    }
    // storing input name
    localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);

  // 多窗口同步：同 session 的其他窗口写入 localStorage 时，
  // 浏览器会派发 storage 事件（Electron 多窗口共享同一分区）。
  // 订阅它让仪表板固定项、最近文件、设置等状态跨窗口保持一致。
  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key !== key || e.newValue === null) return;
      try {
        setValue(JSON.parse(e.newValue) as T);
      } catch {
        // 解析失败时保持当前值
      }
    };
    window.addEventListener('storage', handler);
    return () => window.removeEventListener('storage', handler);
  }, [key]);

  // 运行期配置变更：主进程写入成功后广播给所有窗口。
  // 收到时直接覆盖本地状态（写入已过 schema 校验，比本地更可信）；
  // 随后的持久化 effect 会把它镜像回 localStorage——步 5 起 localStorage
  // 不再写入，这条镜像自然消失。
  useEffect(() => {
    const subscribe = window.electron?.configOnChanged;
    if (!subscribe) return;
    return subscribe((change) => {
      if (change.key !== key) return;
      setValue(change.value as T);
    });
  }, [key]);

  return [value, setValue];
};
