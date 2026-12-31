// MD 리더에서 열었던 파일의 목록. 마지막으로 읽은 내용까지 이 브라우저(IndexedDB)에 두어, 원본을 못 읽을 때 보여 준다.
// 화면을 열 때와 파일을 고를 때마다 원본을 다시 읽는다.
import { useSyncExternalStore } from 'react';
import { call } from './api.js';
import { go } from './route.js';
import { readStored, writeStored } from './stored.js';
import { problem } from './toasts.js';

let list = [];
let picked = null; // 지금 보는 파일의 번호
let wanted = null; // 문서를 연 뒤 옮겨 갈 제목 { id, heading }
let turn = 0; // 볼 문서를 고른 차례. 늦게 온 답이 그 뒤에 고른 문서를 밀어내지 않게 한다
const PICKED = 'md-picked'; // 새로고침해도 보던 문서를 이어 본다
const listeners = new Set();
const tell = () => { value = { list, picked, wanted }; for (const listener of listeners) listener(); };
let value = { list, picked, wanted };
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
export const useMdFiles = () => useSyncExternalStore(subscribe, () => value, () => value);

const wait = (request) => new Promise((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
let base = null;
const open = () => { base ??= (() => { const request = indexedDB.open('pgah-md', 1); request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'id' }); return wait(request); })(); return base; };
const files = async (mode) => (await open()).transaction('files', mode).objectStore('files');
const save = async (file) => wait((await files('readwrite')).put(file)).catch(() => { /* 저장하지 못해도 지금은 볼 수 있다 */ });

let loaded = null;
export const loadMdFiles = () => { loaded ??= (async () => { list = (await wait((await files('readonly')).getAll())).sort((a, b) => b.openedAt - a.openedAt); const last = readStored(PICKED, null); picked ??= (list.find((item) => item.id === last) ?? list[0])?.id ?? null; tell(); })().catch(() => {}); return loaded; };

const pick = (id, heading) => { turn += 1; picked = id; wanted = heading === undefined ? null : { id, heading }; writeStored(PICKED, id); };
// 옮겨 갔으면 잊는다. 남겨 두면 다시 열 때마다 그 제목으로 끌려간다
export const arrived = () => { wanted = null; tell(); };

// 같은 문서를 거듭 읽으면 마지막에 시작한 것만 받는다. 먼저 시작한 답이 늦게 와 옛 내용으로 되돌리지 않게 한다
const reads = new Map();
const begin = (id) => { const mine = (reads.get(id) ?? 0) + 1; reads.set(id, mine); return () => reads.get(id) === mine; };

function put(file, heading) {
  list = [file, ...list.filter((item) => item.id !== file.id)].sort((a, b) => b.openedAt - a.openedAt);
  begin(file.id);
  pick(file.id, heading);
  tell();
  save(file);
}

const ASK = '이 브라우저가 파일을 다시 읽으려면 허락이 필요합니다. 다시 읽기를 누르면 허락을 묻습니다';
const WHY = { NotFoundError: '파일이 없습니다', NotAllowedError: ASK, SecurityError: ASK };
const readServer = async (projectId, path) => { const { name, text, path: found, project, projectId: owner, full } = await call(`/md?project=${projectId ?? 0}&path=${encodeURIComponent(path)}`); return { name, text, path: found, project, projectId: owner, full, readAt: Date.now(), problem: null }; };
// 원본을 다시 읽어 바뀐 값을 준다. 읽을 수 없으면 까닭만 주어 앞서 읽은 내용이 남는다
// canAsk: 사용자가 누른 때만 브라우저가 파일 읽기 허락을 묻는다
async function read(file, canAsk) {
  if (!file.handle && !file.path) return { problem: '이 브라우저는 끌어다 놓거나 고른 파일을 다시 읽을 수 없습니다. 최신 내용을 보려면 파일을 다시 열어 주세요' };
  try {
    if (file.path) return await readServer(file.projectId, file.path);
    if ((await file.handle.queryPermission?.({ mode: 'read' }) ?? 'granted') !== 'granted') {
      if (!canAsk) return { problem: ASK };
      if (await file.handle.requestPermission({ mode: 'read' }) !== 'granted') throw new Error('파일 읽기를 허락하지 않았습니다');
    }
    return { text: await (await file.handle.getFile()).text(), readAt: Date.now(), problem: null };
  } catch (error) { return { problem: WHY[error.name] ?? error.message }; }
}

async function refresh(id, canAsk) {
  const file = list.find((item) => item.id === id);
  if (!file) return;
  const isLast = begin(id);
  const changes = await read(file, canAsk);
  const now = list.find((item) => item.id === id);
  // 읽는 사이에 목록에서 뺐으면 다시 저장하지 않는다
  if (!now || !isLast()) return;
  const fresh = { ...now, ...changes };
  list = list.map((item) => (item.id === id ? fresh : item));
  tell();
  save(fresh);
}

// 화면을 열 때. 앞서 읽은 내용을 먼저 보이고 보던 문서의 원본을 다시 읽는다
export async function openMdReader() {
  await loadMdFiles();
  await refresh(picked, false);
}

// 목록에서 고를 때마다 원본을 다시 읽는다
export async function pickMd(id) {
  if (!list.some((item) => item.id === id)) return;
  pick(id);
  tell();
  await refresh(id, true);
}

const tidy = (path = '') => { const parts = []; for (const part of path.replace(/\\/g, '/').split('/')) if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part); return parts.join('/').toLowerCase(); };
// heading 을 주면 연 뒤 그 제목으로 간다
export async function openServerMd(projectId, path, heading) {
  const mine = turn += 1;
  await loadMdFiles();
  try {
    const file = await readServer(projectId, path);
    if (mine !== turn) return;
    put({ ...file, id: `server:${file.projectId}:${file.path.toLowerCase()}`, openedAt: Date.now() }, heading);
  } catch (error) {
    if (mine !== turn) return;
    // 전에 읽은 적이 있으면 그 내용과 까닭을 함께 보인다
    const old = list.find((item) => item.path && item.projectId === projectId && [item.path, item.full].some((known) => tidy(known) === tidy(path)));
    if (!old) { problem(error.message); return; }
    put({ ...old, openedAt: Date.now(), problem: error.message }, heading);
  }
  go('/md');
}

async function addHandle(handle) {
  for (const item of list) if (item.handle && await item.handle.isSameEntry(handle)) { await pickMd(item.id); return; }
  const file = await handle.getFile();
  put({ id: crypto.randomUUID(), name: file.name, handle, text: await file.text(), openedAt: Date.now(), readAt: Date.now(), problem: null });
}
const isMd = (name) => /\.(md|markdown)$/i.test(name);

// 휴대폰의 브라우저에는 파일 손잡이가 없다. 보통의 파일 고르기로 내용만 읽는다
function pickPlain() {
  const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true });
  input.onchange = () => addPlain([...input.files].map((file) => ({ file })));
  input.click();
}
export async function openPicker() {
  if (!window.showOpenFilePicker) { pickPlain(); return; }
  let handles;
  try { handles = await window.showOpenFilePicker({ multiple: true, types: [{ description: 'md 파일', accept: { 'text/markdown': ['.md', '.markdown'] } }] }); } catch (error) { if (error.name !== 'AbortError') problem(error.message); return; }
  await loadMdFiles();
  for (const handle of handles) await addHandle(handle);
}
// 끌어다 놓기. 파일 손잡이는 이벤트가 끝나기 전에 모두 받아 두어야 한다
export const dropMd = (dataTransfer) => addPlain([...dataTransfer.items].filter((item) => item.kind === 'file').map((item) => ({ file: item.getAsFile(), handle: item.getAsFileSystemHandle?.() })));
async function addPlain(items) {
  await loadMdFiles();
  let skipped = 0;
  for (const { file, handle } of items) {
    if (!isMd(file.name)) { skipped += 1; continue; }
    const real = await handle?.catch(() => null);
    if (real) await addHandle(real); else put({ id: crypto.randomUUID(), name: file.name, text: await file.text(), openedAt: Date.now(), readAt: Date.now(), problem: null });
  }
  if (skipped) problem(`md 파일만 열 수 있어 ${skipped}개를 뺐습니다`);
}

// 목록에서만 뺀다. 파일은 그대로다
export async function removeMd(id) {
  const at = list.findIndex((item) => item.id === id);
  list = list.filter((item) => item.id !== id);
  const isOpen = picked === id;
  if (isOpen) { picked = (list[at] ?? list.at(-1))?.id ?? null; wanted = null; writeStored(PICKED, picked); }
  tell();
  if (isOpen) refresh(picked, true);
  try { await wait((await files('readwrite')).delete(id)); } catch { /* 다음에 다시 보이면 또 뺄 수 있다 */ }
}
