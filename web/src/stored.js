// 브라우저에 남겨 두는 값: 쓰던 글, 고르던 답, 접은 패널. 화면을 옮기거나 새로고침해도 이어진다.
// 이름이 ~ 로 시작하면 새로고침할 때 사라진다.
// 창마다 처음 읽은 값을 쥐고 있어 다른 창이 바꿔도 화면은 그대로다. 다른 창까지 살펴야 하는 것(쓰던 글)은 아래 '다른 창' 의 것을 쓴다.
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

// ── 다른 창 ──
// 쥐고 있는 값 말고 지금 저장된 것. 창마다 따로인 자리는 'sessionStorage' 이고 새로고침해도 남는다
export function savedStored(key, place = 'localStorage') {
  try { return JSON.parse(globalThis[place].getItem(PREFIX + key)) ?? null; } catch { return null; }
}
// 이 창의 화면은 그대로 두고 저장된 것만 바꾼다
export function saveStored(key, value, place = 'localStorage') {
  try { if (value === null) globalThis[place].removeItem(PREFIX + key); else globalThis[place].setItem(PREFIX + key, JSON.stringify(value)); } catch { /* writeStored 와 같다 */ }
}
// 저장된 것은 그대로 두고 이 창의 화면만 바꾼다
export function showStored(key, value) {
  cache.set(key, value ?? undefined);
  for (const listener of listeners.get(key) ?? []) listener();
}
// 다른 창이 저장된 것을 바꾸면 run(이름, 새 값) 을 부른다. 이 창이 바꾼 것에는 오지 않는다
export function watchStored(run) {
  globalThis.addEventListener?.('storage', ({ key, newValue }) => {
    if (!key?.startsWith(PREFIX)) return;
    let value;
    try { value = JSON.parse(newValue); } catch { return; }
    run(key.slice(PREFIX.length), value);
  });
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
