import { useSyncExternalStore } from "react";
import { vi } from "vite-plus/test";

import { useLocalStorage } from "../src/hooks/useLocalStorage";

/**
 * 让 `useLocalStorage` 对给定的键只读写内存，其余键交给真实实现。浏览器测试文件并行跑在同源的
 * iframe 里，共用一份 localStorage；`useLocalStorage` 又监听 storage 事件，真写会改掉并行文件
 * 正在读的侧栏选项。调用方的测试文件须先
 * `vi.mock(".../hooks/useLocalStorage", { spy: true })`，再用 `vi.importActual` 取真实实现传进来。
 */
export function memoryLocalStorage(
  actual: typeof useLocalStorage,
  initial: Record<string, unknown>,
) {
  const values = new Map(Object.entries(initial));
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  function useMemoryLocalStorage<T, E>(
    ...args: Parameters<typeof useLocalStorage<T, E>>
  ): ReturnType<typeof useLocalStorage<T, E>> {
    const [key] = args;
    if (!values.has(key)) return actual(...args);
    const value = useSyncExternalStore(subscribe, () => values.get(key) as T);
    const setValue = (next: T | ((current: T) => T)) => {
      const current = values.get(key) as T;
      values.set(key, typeof next === "function" ? (next as (current: T) => T)(current) : next);
      for (const listener of listeners) listener();
    };
    return [value, setValue];
  }
  vi.mocked(useLocalStorage).mockImplementation(useMemoryLocalStorage);
  return {
    get: (key: string) => values.get(key),
    [Symbol.dispose]: () => void vi.mocked(useLocalStorage).mockImplementation(actual),
  };
}
