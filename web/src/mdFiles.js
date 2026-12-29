// MD 리더에서 열었던 파일의 목록. 마지막으로 읽은 내용까지 이 브라우저(IndexedDB)에 두어, 원본을 못 읽을 때 보여 준다.
import { useSyncExternalStore } from 'react';
import { call } from './api.js';
import { go } from './route.js';
import { problem } from './toasts.js';

let list = [];
let picked = null; // 지금 보는 파일의 번호
const listeners = new Set();
const tell = () => { value = { list, picked }; for (const listener of listeners) listener(); };
let value = { list, picked };
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
export const useMdFiles = () => useSyncExternalStore(subscribe, () => value);

const wait = (request) => new Promise((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
let base = null;
const open = () => { base ??= (() => { const request = indexedDB.open('pgah-md', 1); request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'id' }); return wait(request); })(); return base; };
const files = async (mode) => (await open()).transaction('files', mode).objectStore('files');
const save = async (file) => wait((await files('readwrite')).put(file)).catch(() => { /* 저장하지 못해도 지금은 볼 수 있다 */ });

let loaded = null;
export const loadMdFiles = () => { loaded ??= (async () => { list = (await wait((await files('readonly')).getAll())).sort((a, b) => b.openedAt - a.openedAt); picked ??= list[0]?.id ?? null; tell(); })().catch(() => {}); return loaded; };

function put(file) {
  list = [file, ...list.filter((item) => item.id !== file.id)].sort((a, b) => b.openedAt - a.openedAt);
  picked = file.id;
  tell();
  save(file);
}

// 원본을 다시 읽는다. 읽을 수 없으면 까닭을 적고 앞서 읽은 내용을 남긴다
async function read(file) {
  if (!file.handle && !file.path) return { ...file, problem: '끌어다 놓은 파일을 이 브라우저가 다시 읽을 수 없습니다' };
  try {
    if (file.path) { const { name, text, path, project, projectId, full } = await call(`/md?project=${file.projectId}&path=${encodeURIComponent(file.path)}`); return { ...file, name, text, path, project, projectId, full, readAt: Date.now(), problem: null }; }
    if (await file.handle.queryPermission({ mode: 'read' }) !== 'granted' && await file.handle.requestPermission({ mode: 'read' }) !== 'granted') throw new Error('파일 읽기를 허락하지 않았습니다');
    return { ...file, text: await (await file.handle.getFile()).text(), readAt: Date.now(), problem: null };
  } catch (error) { return { ...file, problem: error.name === 'NotFoundError' ? '파일이 없습니다' : error.message }; }
}

// 목록에서 고를 때마다 원본을 다시 읽는다
export async function pickMd(id) {
  const file = list.find((item) => item.id === id);
  if (!file) return;
  picked = id;
  tell();
  const fresh = await read(file);
  // 읽는 사이에 목록에서 뺐으면 다시 저장하지 않는다
  if (!list.some((item) => item.id === id)) return;
  list =list.map((item) => (item.id === id ? fresh : item));
  tell();
  save(fresh);
}

export async function openServerMd(projectId, path) {
  await loadMdFiles();
  try {
    const found = await call(`/md?project=${projectId ?? 0}&path=${encodeURIComponent(path)}`);
    const { changedAt: _, ...file } = found;
    put({ ...file, id: `server:${file.projectId}:${file.path.toLowerCase()}`, openedAt: Date.now(), readAt: Date.now(), problem: null });
    go('/md');
  } catch (error) { problem(error.message); }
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
  if (picked === id) picked = (list[at] ?? list.at(-1))?.id ?? null;
  tell();
  try { await wait((await files('readwrite')).delete(id)); } catch { /* 다음에 다시 보이면 또 뺄 수 있다 */ }
}
