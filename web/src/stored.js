// 브라우저에 남겨 두는 값: 쓰던 글, 고르던 답, 접은 패널. 화면을 옮기거나 새로고침해도 이어진다.
// 이름이 ~ 로 시작하면 새로고침할 때 사라진다.
import { useCallback, useSyncExternalStore } from 'react';

const PREFIX = 'pgah:';
const cache = new Map();
const listeners = new Map();

export function readStored(key, fallback) {
  if (!cache.has(key)) {
    let value;
    if (key[0] !== '~') try { value = JSON.parse(localStorage.getItem(PREFIX + key)) ?? undefined; } catch { value = undefined; }
    cache.set(key, value);
  }
  return cache.get(key) ?? fallback;
}
export function writeStored(key, value) {
  cache.set(key, value ?? undefined);
  if (key[0] !== '~') try { if (value === null || value === undefined) localStorage.removeItem(PREFIX + key); else localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* 저장 공간이 차도 지금 화면에서는 계속 쓴다 */ }
  for (const listener of listeners.get(key) ?? []) listener();
}
export function useStored(key, fallback) {
  // 그릴 때마다 새 함수를 주면 React 가 매번 끊었다 다시 건다
  const subscribe = useCallback((listener) => {
    const own = listeners.get(key) ?? new Set();
    listeners.set(key, own.add(listener));
    return () => own.delete(listener);
  }, [key]);
  const value = useSyncExternalStore(subscribe, () => readStored(key, fallback));
  return [value, (next) => writeStored(key, typeof next === 'function' ? next(readStored(key, fallback)) : next)];
}
