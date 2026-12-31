// 쓰던 글 한 벌: 글, 붙인 파일, 이번 모델, 변경 의견, 새 요청을 돌릴 곳. 'new'(새 요청) 또는 문제 번호마다 따로 남는다.
import { call, upload } from './api.js';
import { readStored, savedStored, saveStored, showStored, useStored, watchStored, writeStored } from './stored.js';
import { problem, toast } from './toasts.js';

// cloud: 클로드 코드 웹으로 보낼지. 답이 끊긴 뒤 화면을 다시 열어도 다른 곳으로 또 보내지 않게 글과 함께 남긴다
const EMPTY = { text: '', files: [], models: null, notes: [], cloud: false, sent: null }; // sent: 보냈지만 받았다는 답을 아직 못 들은 것 { id, what }
export const isEmpty = (draft) => !draft.text.trim() && !draft.files.length && !draft.notes.length;
const hasWords = (saved) => Boolean(saved) && !isEmpty({ ...EMPTY, ...saved });
const MINE = 'sessionStorage'; // 다른 창의 글이 저장 자리를 차지했을 때 이 창의 글을 남기는 곳
const own = new Map(); // 열쇠 → 이 창에서 쓰던 글인가. 빈칸으로 연 뒤 손대지 않았으면 아니다
function keyOf(of) {
  const key = `draft:${of}`;
  if (!own.has(key)) {
    const mine = savedStored(key, MINE);
    if (mine) showStored(key, mine);
    own.set(key, hasWords(readStored(key, null)));
    if (mine) keep(key);
  }
  return key;
}
export const readDraft = (of) => ({ ...EMPTY, ...readStored(keyOf(of), null) });
export function patchDraft(of, patch) {
  const now = readDraft(of);
  const next = { ...now, ...(typeof patch === 'function' ? patch(now) : patch) };
  if (isEmpty(next)) next.sent = null; // 지우고 새로 쓴 글은 앞의 것과 같아도 새 말이다
  put(keyOf(of), next.text || next.files.length || next.models || next.notes.length || next.cloud ? next : null);
}
export function useDraft(of) {
  const [value] = useStored(keyOf(of), null);
  return value ? { ...EMPTY, ...value } : EMPTY;
}

// 한 파일의 의견을 모두 지우고 잠깐 되돌릴 수 있게 한다. 그사이 같은 줄에 새로 쓴 의견이 있으면 새것을 남긴다
export function dropNotes(of, path) {
  const gone = readDraft(of).notes.filter((note) => note.path === path);
  if (!gone.length) return;
  const isSameLine = (a, b) => a.path === b.path && a.side === b.side && a.line === b.line;
  const restore = () => patchDraft(of, ({ notes }) => ({ notes: [...gone.filter((note) => !notes.some((item) => isSameLine(item, note))), ...notes] }));
  patchDraft(of, ({ notes }) => ({ notes: notes.filter((note) => note.path !== path) }));
  toast({ title: `의견 ${gone.length}개를 지웠습니다`, text: path, ms: 10_000, actions: [{ label: '되돌리기', run: restore }] });
}

// 의견을 글로 바꿔 쓴 말 뒤에 붙인다
export const textOf = ({ text, notes }) => [text.trim(), ...notes.map((note) => `${note.path} ${note.line}행${note.side === 'old' ? '(고치기 전)' : ''} \`${note.code.trim().slice(0, 160)}\`\n→ ${note.text}`)].filter(Boolean).join('\n\n');

// ── 보내기 ──
export const bodyOf = (draft) => ({ text: textOf(draft), files: draft.files.map(({ hash, name }) => ({ hash, name })) });
// 답이 끊겨 다시 보낼 때 서버가 같은 것인 줄 알게, 글·파일·보낼 곳(to)이 그대로면 같은 번호를 준다. 앱이 닫혀도 남게 보내기 전에 적는다.
// 다른 창이 같은 것을 보내고 답을 아직 못 들었으면 그 번호를 함께 쓴다
export function sendIdOf(of, to) {
  const draft = readDraft(of);
  const what = JSON.stringify([to, bodyOf(draft)]);
  const sent = [draft.sent, savedStored(keyOf(of))?.sent].find((item) => item?.what === what) ?? { id: crypto.randomUUID(), what };
  patchDraft(of, { sent });
  return sent.id;
}
// 서버가 받았다. 보내는 사이에 고친 글은 아직 보내지 않은 것이라 남긴다
export function endSend(of, id, body) {
  // 다른 창에 알린다. 남겨 둘 것은 아니라 바로 지운다
  saveStored(`sent:${of}`, body);
  saveStored(`sent:${of}`, null);
  const draft = readDraft(of);
  if (draft.sent?.id !== id) return;
  if (holds(draft, body)) clearSent(keyOf(of), body); else patchDraft(of, { sent: null, cloud: false });
}

// ── 창 두 개 ──
// 저장 자리는 창들이 함께 쓴다. 화면의 글은 창마다 따로라서, 같은 글을 다른 창에서 보냈을 때만 함께 비운다
const holds = (saved, body) => hasWords(saved) && JSON.stringify(bodyOf({ ...EMPTY, ...saved })) === JSON.stringify(body);
const isSame = (one, other) => hasWords(one) && holds(other, bodyOf({ ...EMPTY, ...one }));
// 이 창에서 쓴 것을 남긴다. 이 창이 비었다고 다른 창이 저장해 둔 글까지 지우지 않는다
function put(key, next) {
  const there = hasWords(next) ? null : savedStored(key);
  const isTheirs = hasWords(there) && !isSame(there, readStored(key, null));
  own.set(key, true);
  saveStored(key, null, MINE);
  (isTheirs ? showStored : writeStored)(key, next);
}
// 다른 창이 저장 자리를 바꿨다. 이 창의 글이 새로고침해도 남게, 자리가 비었으면 도로 넣고 찼으면 이 창의 자리에 둔다
function keep(key) {
  const mine = readStored(key, null);
  if (!hasWords(mine)) return;
  const there = savedStored(key);
  if (!hasWords(there)) saveStored(key, mine);
  saveStored(key, hasWords(there) && !isSame(there, mine) ? mine : null, MINE);
}
// 보낸 글을 비운다. 그 글이 아니면 그대로 둔다
function clearSent(key, body) {
  if (holds(savedStored(key, MINE), body)) saveStored(key, null, MINE);
  if (holds(savedStored(key), body)) saveStored(key, null);
  if (own.has(key) && holds(readStored(key, null), body)) showStored(key, null);
}
watchStored((key, value) => {
  const of = key.slice(key.indexOf(':') + 1);
  if (key.startsWith('sent:')) { if (value) clearSent(`draft:${of}`, value); return; }
  if (!key.startsWith('draft:') || !own.has(key)) return;
  if (own.get(key)) keep(key);
  // 손대지 않은 빈칸은 저장된 글을 따라간다. 옛 빈칸 위에 쓰면 다른 창이 남긴 글을 덮는다
  else if (!readStored(uploading(of), []).length) showStored(key, hasWords(value) ? value : null);
});
// 돌릴 곳의 기본은 언제나 이 PC 다. 글 없이 웹만 골라 둔 것은 화면을 다시 열면 잊는다
if (readDraft('new').cloud && isEmpty(readDraft('new'))) { patchDraft('new', { cloud: false }); own.set(keyOf('new'), false); }

// ── 새 문제로 잘못 보낸 것 바로잡기 ── 보던 문제(from)에서 연 새 문제마다 보낸 글과 파일을 남겨, 새로고침한 뒤에도 옮길 수 있게 한다
const APART = 'apart';
const MAX_APART = 20;
const apartOf = (list, id) => list.find((item) => item.id === id) ?? null;
export const useApart = (id) => apartOf(useStored(APART, [])[0], id);
// 다른 창이 적은 것을 덮지 않게 지금 저장된 것에서 고치고, 다른 창이 고치면 따라간다
const changeApart = (change) => writeStored(APART, change(savedStored(APART) ?? readStored(APART, [])));
watchStored((key, value) => { if (key === APART) showStored(APART, value); });
export const keepApart = ({ id, from, title, body }) => changeApart((list) => [...list.filter((item) => item.id !== id), { id, from, title, body, sendId: crypto.randomUUID() }].slice(-MAX_APART));
export const dropApart = (id) => changeApart((list) => list.filter((item) => item.id !== id));
const patchApart = (id, patch) => changeApart((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));

// 새 문제에서 이어 말했거나 완료했으면 새 문제로 쓰기로 한 것이다
export const isSettled = ({ issue, messages }) => issue.status !== 'open' || messages.filter((item) => item.sender === 'user').length > 1;
// 옮기면 같은 일을 두 번 하게 되는 까닭. 옮길 수 있으면 null
export function whyStay(view) {
  if (view.issue.mergedInto) return `이미 #${view.issue.mergedInto} 로 합쳐져 그쪽에서 합니다`;
  if (isSettled(view)) return '새 문제에서 이미 이어 말했거나 완료했습니다';
  if (view.messages.some((item) => item.kind === 'split')) return '일부가 이미 다른 문제로 나뉘어 옮길 수 없습니다';
  if (['reported', 'accepted'].includes(view.assignments.find((item) => item.id === view.rootId)?.status)) return '이미 결과가 나와 옮길 수 없습니다';
  return null;
}
// 새 문제를 멈춘 뒤에만 원래 문제로 보낸다. 도중에 실패하면 새 문제는 멈춘 채 글을 갖고 있고, 다시 부르면 남은 것부터 잇는다.
// 보내는 번호(sendId)가 같아 답이 끊긴 뒤 다시 보내도 한 번만 간다. 새 문제를 완료로 바꾸지 못했으면 그 까닭이 left 에 있다
export async function moveBack(id) {
  const sent = apartOf(readStored(APART, []), id);
  if (!sent || sent.moved) return { left: null };
  const view = await call(`/issues/${id}`);
  const why = whyStay(view);
  if (why) throw new Error(why);
  if (view.canStop) await call(`/issues/${id}/stop`, {});
  // unsure: 원래 문제가 받았는지 모른다. 답을 듣기 전에 화면이 닫혀도 남게 먼저 적는다
  patchApart(id, { unsure: true });
  try { await call(`/issues/${sent.from}/messages`, { ...sent.body, sendId: sent.sendId }); } catch (error) {
    if (error.refused && !sent.unsure) patchApart(id, { unsure: false });
    throw error;
  }
  patchApart(id, { moved: true, unsure: false, body: null });
  try { await call(`/issues/${id}/complete`, {}); return { left: null }; } catch (error) { return { left: error.message }; }
}

// ── 파일 붙이기 ──
const LONG_SIDE = 1280;
// 큰 그림은 줄인 사본을 함께 올린다. AI 는 사본을 먼저 보고 원본은 그대로 남는다
async function shrink(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return null;
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) return null;
  const ratio = LONG_SIDE / Math.max(image.width, image.height);
  if (ratio >= 1) return null;
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [Math.round(image.width * ratio), Math.round(image.height * ratio)];
  const draw = canvas.getContext('2d');
  draw.imageSmoothingQuality = 'high';
  draw.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const png = file.type === 'image/png';
  return { name: png ? 'small.png' : 'small.jpg', blob: await new Promise((done) => { canvas.toBlob(done, png ? 'image/png' : 'image/jpeg', 0.85); }) };
}

const uploading = (of) => `~uploading:${of}`;
export const useUploading = (of) => useStored(uploading(of), [])[0];
const noteOf = (info) => (info.texts ? '글로 풀어 둠' : info.small ? '1280px 로 줄임' : info.error ? '글로 풀지 못함' : null);

const dropWaiting = (of, id) => writeStored(uploading(of), readStored(uploading(of), []).filter((item) => item.id !== id));
const stops = new Map(); // 올리는 중인 파일 → 그만두게 하는 손잡이
// 올리기를 그만둔다. 목록에서 바로 빼, 남은 것이 없으면 곧 보낼 수 있다
export function cancelUpload(of, id) { stops.get(id)?.abort(); dropWaiting(of, id); }

export function attach(of, files) {
  return Promise.all([...files].map(async (file) => {
    const id = crypto.randomUUID();
    const stop = new AbortController();
    const { signal } = stop;
    stops.set(id, stop);
    writeStored(uploading(of), [...readStored(uploading(of), []), { id, name: file.name }]);
    try {
      let info = await upload(file.name, file, { signal });
      const small = info.small || signal.aborted ? null : await shrink(file);
      if (small && !signal.aborted) info = await upload(small.name, small.blob, { of: info.hash, signal });
      if (signal.aborted) return; // 취소한 뒤에 다 올라와도 붙이지 않는다
      patchDraft(of, ({ files: old }) => ({ files: [...old.filter((item) => item.hash !== info.hash), { hash: info.hash, name: file.name, size: info.size, note: noteOf(info) }] }));
    } catch (error) { if (!signal.aborted) problem(`${file.name}: ${error.message}`); } finally {
      stops.delete(id);
      dropWaiting(of, id);
    }
  }));
}
