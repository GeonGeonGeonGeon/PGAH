// 서버 자료를 한 곳에 두고, 바뀌었다는 알림이 오면 보고 있는 것만 다시 읽는다.
import { useEffect, useSyncExternalStore } from 'react';
import { call, onUnpaired } from './api.js';
import { isTouch } from './narrow.js';
import { problem } from './toasts.js';

const GAP_MS = 300;
const listeners = new Set();
let hub = { state: null, issues: {}, online: true, restart: null, updating: null, failed: null, pair: false, trains: null, trainsError: null };

// 내용이 같은 부분은 앞의 것을 그대로 써서, 바뀐 말과 줄만 다시 그리게 한다
export function share(old, next) {
  if (old === next || typeof old !== 'object' || typeof next !== 'object' || !old || !next || Array.isArray(old) !== Array.isArray(next)) return next;
  let same = Object.keys(old).length === Object.keys(next).length;
  for (const key of Object.keys(next)) { next[key] = share(old[key], next[key]); same &&= next[key] === old[key] && key in old; }
  return same ? old : next;
}
// 다시 읽었는데 달라진 것이 없으면 알리지 않는다. 알리면 화면 전체를 다시 그린다
const set = (patch) => {
  if (Object.keys(patch).every((key) => patch[key] === hub[key])) return;
  hub = { ...hub, ...patch };
  for (const listener of listeners) listener();
};
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };

const watched = new Map(); // 화면에 떠 있는 문제 → 보는 곳의 수
const TRAINS = 'trains';
let lookers = 0; // 순환선이 보이는 화면(홈, 순환선)이 떠 있는 수. 떠 있을 때만 기차 자료를 읽는다
const dirty = new Set();
let busy = null;
let reading = null; // 지금 읽는 것을 그만두게 하는 손잡이
let riding = null; // 기차 자료를 읽는 것의 손잡이
let isLate = false; // 기차 자료를 읽는 사이 또 바뀌었다

// 기차 자료는 따로 읽는다. 늦거나 답이 없어도 홈의 목록과 요청 보내기가 기다리지 않는다
function pullTrains() {
  if (!lookers) return;
  if (riding) { isLate = true; return; }
  isLate = false;
  riding = new AbortController();
  const { signal } = riding;
  call('/trains', undefined, { signal }).then((view) => ({ trains: share(hub.trains, view.trains), trainsError: null }), (error) => ({ trainsError: error.message })).then((read) => {
    riding = null;
    if (lookers && !signal.aborted) set(read);
    if (isLate) pullTrains();
  });
}

async function pull() {
  reading = new AbortController();
  const { signal } = reading;
  do {
    const ids = [...dirty].filter((id) => watched.has(id));
    dirty.clear();
    const [state, ...views] = await Promise.all([call('/state', undefined, { signal }), ...ids.map((id) => call(`/issues/${id}`, undefined, { signal }).catch((error) => { if (signal.aborted) throw error; return { error: error.message }; }))]);
    set({ state: share(hub.state, state), failed: null, issues: share(hub.issues, { ...hub.issues, ...Object.fromEntries(ids.map((id, index) => [id, views[index]])) }) });
    pullTrains(); // 새 담당과 프로젝트를 안 뒤에 읽는다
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
let events = null;
let retry = null;
const RETRY_MS = 3000;
function open() {
  clearTimeout(retry);
  events?.close();
  if (hub.pair) return;
  const own = new EventSource('/api/events');
  events = own;
  own.addEventListener('hello', (event) => {
    const hello = JSON.parse(event.data);
    // 새로 빌드한 화면이면 다시 연다. 쓰던 글은 브라우저에 저장돼 있다
    if (build !== null && build !== hello.build) { location.reload(); return; }
    build = hello.build;
    // 다시 켜진 뒤 새 자료를 받기 전까지, 앞 서버가 알린 '재시작 필요' 가 잠깐 다시 보이지 않게 뺀다
    const isStale = hub.state?.restartNeeded && (!hub.online || hub.restart || hub.updating);
    // 빌드·재시작하는 도중에 새로 열거나 다시 이은 창도 진행 중인 것을 알게 한다. 옛 서버는 이 칸을 주지 않는다
    set({ online: true, restart: hello.restart ?? null, updating: null, ...(isStale && { state: { ...hub.state, restartNeeded: undefined } }) });
    refresh();
  });
  own.addEventListener('change', (event) => {
    for (const id of JSON.parse(event.data).issues) dirty.add(id);
    if (lookers) dirty.add(TRAINS);
    timer ??= setTimeout(() => { timer = null; refresh([]); }, GAP_MS);
  });
  own.addEventListener('restart', (event) => set({ restart: JSON.parse(event.data) }));
  own.addEventListener('update', (event) => set({ updating: JSON.parse(event.data).tag }));
  own.onerror = () => {
    if (hub.online) set({ online: false });
    // 서버가 거절하거나 사이의 중계가 오류를 주면 브라우저는 다시 잇지 않는다. 등록이 풀렸는지 읽어 보고 스스로 다시 잇는다
    if (own.readyState !== EventSource.CLOSED || own !== events) return;
    refresh();
    retry = setTimeout(open, RETRY_MS);
  };
}

// 휴대폰은 화면을 끄거나 망이 바뀌면 끊긴 줄 모르고 이어진 척한다. 돌아오면 새로 잇고, 보고 있는 동안에도 이따금 읽어 본다
const AWAY_MS = 5000;
const CHECK_MS = 30_000;
function reopen() { reading?.abort(); riding?.abort(); open(); }
function stayFresh() {
  let left = null;
  const onShow = () => {
    if (document.hidden) { left = Date.now(); return; }
    const away = left === null ? 0 : Date.now() - left;
    left = null;
    if (isTouch() && (away > AWAY_MS || events.readyState !== EventSource.OPEN)) reopen();
  };
  const onNetwork = () => { if (isTouch() && !document.hidden) reopen(); };
  const check = setInterval(() => {
    if (!isTouch() || document.hidden || hub.pair) return;
    // 앞의 읽기가 아직도 안 끝났으면 죽은 연결을 붙들고 있는 것이다
    if (busy || riding || events.readyState !== EventSource.OPEN) reopen(); else refresh();
  }, CHECK_MS);
  document.addEventListener('visibilitychange', onShow);
  addEventListener('online', onNetwork);
  return () => { clearInterval(check); document.removeEventListener('visibilitychange', onShow); removeEventListener('online', onNetwork); };
}

export function connect() {
  // 등록이 풀린 기기에는 받아 둔 자료도 남기지 않는다
  onUnpaired(() => { events?.close(); set({ pair: true, state: null, issues: {}, trains: null }); });
  open();
  const stop = stayFresh();
  return () => { stop(); clearTimeout(retry); events.close(); };
}
export const clearRestart = () => set({ restart: null });
// 기다려도 서버가 돌아오지 않았다. 서버와 다시 이어지면 풀린다
export const loseRestart = () => set({ restart: { state: 'lost' } });

export const useHub = () => useSyncExternalStore(subscribe, () => hub);
export const current = () => hub;

// 순환선이 보이는 동안만 기차 자료를 새 내용으로 유지한다. 떠날 때 읽은 것은 남겨, 홈을 다시 열 때 비었다가 차면서 아래 목록이 밀리지 않게 한다
export function useTrains() {
  const { trains, trainsError } = useHub();
  useEffect(() => {
    lookers += 1;
    refresh([TRAINS]);
    return () => { lookers -= 1; if (!lookers) { riding?.abort(); set({ trainsError: null }); } };
  }, []);
  return { trains, error: trainsError, reload: () => refresh([TRAINS]) };
}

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
