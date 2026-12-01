import { useState, useEffect, useRef } from 'react';
import { clearRuntimeValue, setRuntimeValue, syncGet } from '../config/bootstrap';
import { persistConfig } from '../config/write';

/**
 * 偏好读取 hook：**配置优先、旧 localStorage 兜底**（配置存储 v0 步 4/5）。
 *
 * 读：首帧初值走 `syncGet()`——主进程配置文件里有这个键就用它；配置文件
 * 不存在（`fresh`）/非 Electron 环境才回落到旧 localStorage，那里也没有则用
 * 调用方默认值。服务模式（`restricted`，v0 步 6b）只拿到白名单子集：命中的
 * 键读配置，其余仍读自己的旧存储（选择器的会话级覆盖）。
 *
 * 写：v0 步 5 起交给 `persistConfig()`——主进程是唯一写者（`config:set`，
 * 200 ms 合并）。v0 步 6e 起 GUI 模式不再写旧 localStorage（影子副本已
 * 退休）；服务模式 / 非 Electron / 迁移失败时才退回只写旧存储。
 *
 * 两个变更通道：
 * - `config:changed`：主进程写入成功后广播（**GUI 模式的唯一实时通道**，
 *   同窗口重复实例也能同步）；
 * - `storage` 事件：服务模式 / 非 Electron 下旧存储仍是落点，其他窗口写入
 *   时用它同步——**只更新本地状态、不回写配置**（见下方注释：回写会让旧回声
 *   覆盖新值）。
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

  /** 最新默认值（key 不变但调用方可能换默认值；广播回落时要用最新那份） */
  const defaultRef = useRef(defaultValue);
  // eslint-disable-next-line react-hooks/refs -- 渲染期同步 ref，供 IPC 订阅回调读取最新默认值
  defaultRef.current = defaultValue;

  /** 当前值（用于判断广播来的值是否真的不同，避免无意义 setState） */
  const valueRef = useRef(value);
  // eslint-disable-next-line react-hooks/refs -- 渲染期同步 ref，供 IPC 订阅回调比较
  valueRef.current = value;

  /**
   * 本次状态变化来自主进程广播：**不要再写回配置**。
   *
   * 否则对象/数组值会形成回声环：写 → 广播 → setState（新引用）→ 又写。
   */
  const fromRemoteRef = useRef(false);

  useEffect(() => {
    if (firstRenderRef.current) {
      firstRenderRef.current = false;
      return;
    }
    if (fromRemoteRef.current) {
      fromRemoteRef.current = false;
      return;
    }
    persistConfig(key, value);
  }, [key, value]);

  // 多窗口同步（服务模式 / 非 Electron：旧存储是落点）。
  //
  // GUI 模式（配置可写）不经过这里：写入只走 config:set，主进程广播
  // `config:changed` 覆盖所有窗口。
  //
  // 关键：storage 事件也不能写回配置。旧存储只在配置未接管时才是数据源，
  // 若把它当成用户改动再 `config:set` 回去，一条晚到的**旧回声**就能把刚
  // 写入的新值覆盖掉（e2e 94d 实测：刚固定的搜索项在点它之前就消失）。
  //
  // 同值直接跳过：否则「状态没变也置 fromRemoteRef」会把下一次真正的本地写入吞掉。
  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key !== key || e.newValue === null) return;
      try {
        const next = JSON.parse(e.newValue) as T;
        if (Object.is(next, valueRef.current)) return;
        fromRemoteRef.current = true;
        setValue(next);
      } catch {
        // 解析失败时保持当前值
      }
    };
    window.addEventListener('storage', handler);
    return () => window.removeEventListener('storage', handler);
  }, [key]);

  // 运行期配置变更：主进程写入成功后广播给所有窗口。
  useEffect(() => {
    const subscribe = window.electron?.configOnChanged;
    if (!subscribe) return;
    return subscribe((change) => {
      if (change.key !== key) return;
      // 恢复默认：回到自己声明的默认值（而不是把 undefined 当值）
      const next = (change.removed ? defaultRef.current : change.value) as T;
      if (change.removed) clearRuntimeValue(key);
      else setRuntimeValue(key, next);
      if (Object.is(next, valueRef.current)) return;
      fromRemoteRef.current = true;
      setValue(next);
    });
  }, [key]);

  return [value, setValue];
};
