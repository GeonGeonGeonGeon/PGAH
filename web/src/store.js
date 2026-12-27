// 서버 자료를 한 곳에 두고, 바뀌었다는 알림이 오면 보고 있는 것만 다시 읽는다.
import { useEffect, useSyncExternalStore } from 'react';
import { call } from './api.js';
import { problem } from './toasts.js';

const GAP_MS = 300;
const listeners = new Set();
let hub = { state: null, issues: {}, online: true, restart: null, updating: null, failed: null };

// 내용이 같은 부분은 앞의 것을 그대로 써서, 바뀐 말과 줄만 다시 그리게 한다
function share(old, next) {
  if (old === next || typeof old !== 'object' || typeof next !== 'object' || !old || !next || Array.isArray(old) !== Array.isArray(next)) return next;
  let same = Object.keys(old).length === Object.keys(next).length;
  for (const key of Object.keys(next)) { next[key] = share(old[key], next[key]); same &&= next[key] === old[key] && key in old; }
  return same ? old : next;
}
const set = (patch) => { hub = { ...hub, ...patch }; for (const listener of listeners) listener(); };
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };

const watched = new Map(); // 화면에 떠 있는 문제 → 보는 곳의 수
const dirty = new Set();
let busy = null;

async function pull() {
  do {
    const ids = [...dirty].filter((id) => watched.has(id));
    dirty.clear();
    const [state, ...views] = await Promise.all([call('/state'), ...ids.map((id) => call(`/issues/${id}`).catch((error) => ({ error: error.message })))]);
    set({ state: share(hub.state, state), failed: null, issues: { ...hub.issues, ...Object.fromEntries(ids.map((id, index) => [id, share(hub.issues[id], views[index])])) } });
  } while (dirty.size);
}
function refresh(ids = [...watched.keys()]) {
  for (const id of ids) dirty.add(id);
  // 읽기가 끝나는 틈에 들어온 요청이 빠지지 않게, 끝난 뒤 한 번 더 본다
  busy ??= pull().catch((error) => set({ failed: error.message })).finally(() => { busy = null; if (dirty.size) refresh([]); });
  return busy;
}
// 방금 누른 결과가 담긴 자료를 받을 때까지 기다린다
export async function refreshed() { if (busy) await busy; await refresh(); }

// 누른 일을 하고 새 자료까지 받는다. 실패하면 알리고 false
export async function act(work) {
  try { const value = await work(); await refreshed(); return value ?? true; } catch (error) { problem(error.message); return false; }
}

let build = null;
let timer = null;
export function connect() {
  const events = new EventSource('/api/events');
  events.addEventListener('hello', (event) => {
    const hello = JSON.parse(event.data);
    // 새로 빌드한 화면이면 다시 연다. 쓰던 글은 브라우저에 저장돼 있다
    if (build !== null && build !== hello.build) { location.reload(); return; }
    build = hello.build;
    set({ online: true, restart: null, updating: null });
    refresh();
  });
  events.addEventListener('change', (event) => {
    for (const id of JSON.parse(event.data).issues) dirty.add(id);
    timer ??= setTimeout(() => { timer = null; refresh([]); }, GAP_MS);
  });
  events.addEventListener('restart', (event) => set({ restart: JSON.parse(event.data) }));
  events.addEventListener('update', (event) => set({ updating: JSON.parse(event.data).tag }));
  events.onerror = () => { if (hub.online) set({ online: false }); };
  return () => events.close();
}
export const clearRestart = () => set({ restart: null });

export const useHub = () => useSyncExternalStore(subscribe, () => hub);
export const current = () => hub;

// 문제 하나를 보는 동안 새 내용으로 유지한다
export function useIssue(id) {
  const { issues } = useHub();
  useEffect(() => {
    if (!id) return undefined;
    watched.set(id, (watched.get(id) ?? 0) + 1);
    refresh([id]);
    return () => { const left = watched.get(id) - 1; if (left) watched.set(id, left); else watched.delete(id); };
  }, [id]);
  return issues[id] ?? null;
}
