// 쓰던 글 한 벌: 글, 붙인 파일, 이번 모델, 변경 의견, 새 요청을 돌릴 곳. 'new'(새 요청) 또는 문제 번호마다 따로 남는다.
import { upload } from './api.js';
import { readStored, useStored, writeStored } from './stored.js';
import { problem } from './toasts.js';

// cloud: 클로드 코드 웹으로 보낼지. 답이 끊긴 뒤 화면을 다시 열어도 다른 곳으로 또 보내지 않게 글과 함께 남긴다
const EMPTY = { text: '', files: [], models: null, notes: [], cloud: false, sent: null }; // sent: 보냈지만 받았다는 답을 아직 못 들은 것 { id, what }
const keyOf = (of) => `draft:${of}`;
export const readDraft = (of) => ({ ...EMPTY, ...readStored(keyOf(of), null) });
export function patchDraft(of, patch) {
  const now = readDraft(of);
  const next = { ...now, ...(typeof patch === 'function' ? patch(now) : patch) };
  if (isEmpty(next)) next.sent = null; // 지우고 새로 쓴 글은 앞의 것과 같아도 새 말이다
  writeStored(keyOf(of), next.text || next.files.length || next.models || next.notes.length || next.cloud ? next : null);
}
export function useDraft(of) {
  const [value] = useStored(keyOf(of), null);
  return value ? { ...EMPTY, ...value } : EMPTY;
}
export const isEmpty = (draft) => !draft.text.trim() && !draft.files.length && !draft.notes.length;
// 돌릴 곳의 기본은 언제나 이 PC 다. 글 없이 웹만 골라 둔 것은 화면을 다시 열면 잊는다
if (readDraft('new').cloud && isEmpty(readDraft('new'))) patchDraft('new', { cloud: false });

// 의견을 글로 바꿔 쓴 말 뒤에 붙인다
export const textOf = ({ text, notes }) => [text.trim(), ...notes.map((note) => `${note.path} ${note.line}행${note.side === 'old' ? '(고치기 전)' : ''} \`${note.code.trim().slice(0, 160)}\`\n→ ${note.text}`)].filter(Boolean).join('\n\n');

// ── 보내기 ──
export const bodyOf = (draft) => ({ text: textOf(draft), files: draft.files.map(({ hash, name }) => ({ hash, name })) });
// 답이 끊겨 다시 보낼 때 서버가 같은 것인 줄 알게, 글·파일·보낼 곳(to)이 그대로면 같은 번호를 준다. 앱이 닫혀도 남게 보내기 전에 적는다
export function sendIdOf(of, to) {
  const draft = readDraft(of);
  const what = JSON.stringify([to, bodyOf(draft)]);
  if (draft.sent?.what === what) return draft.sent.id;
  const id = crypto.randomUUID();
  patchDraft(of, { sent: { id, what } });
  return id;
}
// 서버가 받았다. 보내는 사이에 고친 글은 아직 보내지 않은 것이라 남긴다
export function endSend(of, id, body) {
  const draft = readDraft(of);
  if (draft.sent?.id !== id) return;
  if (JSON.stringify(bodyOf(draft)) === JSON.stringify(body)) writeStored(keyOf(of), null); else patchDraft(of, { sent: null, cloud: false });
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

export function attach(of, files) {
  return Promise.all([...files].map(async (file) => {
    const id = crypto.randomUUID();
    writeStored(uploading(of), [...readStored(uploading(of), []), { id, name: file.name }]);
    try {
      let info = await upload(file.name, file);
      const small = info.small ? null : await shrink(file);
      if (small) info = await upload(small.name, small.blob, info.hash);
      patchDraft(of, ({ files: old }) => ({ files: [...old.filter((item) => item.hash !== info.hash), { hash: info.hash, name: file.name, size: info.size, note: noteOf(info) }] }));
    } catch (error) { problem(`${file.name}: ${error.message}`); } finally {
      writeStored(uploading(of), readStored(uploading(of), []).filter((item) => item.id !== id));
    }
  }));
}
