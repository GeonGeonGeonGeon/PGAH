// 창을 두 개 열고 쓰던 글을 보낼 때를 본다. 창마다 화면 코드(drafts.js, stored.js)를 따로 돌리고 저장 자리(localStorage)만 함께 쓴다.
// 브라우저처럼 storage 이벤트는 바꾼 창을 뺀 나머지에만, 하던 일이 끝난 뒤에 온다. 토큰도 허브도 쓰지 않는다.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'vite';

const SRC = fileURLToPath(new URL('../web/src/', import.meta.url)).replaceAll('\\', '/');
const fakes = {
  entry: `export * from '${SRC}drafts.js'; export { readStored, useStored, writeStored } from '${SRC}stored.js';`,
  react: 'export const useCallback = (run) => run; export const useSyncExternalStore = (subscribe, get) => { subscribe(() => { globalThis.shown = get(); }); return get(); };',
};
let script;
before(async () => {
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0${id}` : null), load: (id) => (id[0] === '\0' ? fakes[id.slice(1)] : null) };
  const made = await build({ configFile: false, root: SRC, logLevel: 'error', plugins: [fake], build: { write: false, minify: false, rollupOptions: { input: 'entry', preserveEntrySignatures: 'strict', output: { format: 'iife', name: 'page' } } } });
  script = new vm.Script(`${made.output[0].code}\n;globalThis.page = page;`);
});

let disk; // 창들이 함께 쓰는 저장 자리
let windows;
let nextId;
function clean() { disk = new Map(); windows = new Set(); nextId = 0; }
beforeEach(clean);
const storage = (map, changed = () => {}) => ({
  getItem: (key) => map.get(key) ?? null,
  setItem: (key, value) => { if (map.get(key) === value) return; map.set(key, value); changed(key, value); },
  removeItem: (key) => { if (map.delete(key)) changed(key, null); },
});
const plain = (value) => JSON.parse(JSON.stringify(value));
// mine: 새로고침해도 남는 이 창만의 자리
function openWindow(mine = new Map()) {
  const events = [];
  const self = { heard: [] };
  const context = {
    localStorage: storage(disk, (key, newValue) => { for (const other of windows) if (other !== self) other.heard.push({ key, newValue }); }),
    sessionStorage: storage(mine),
    addEventListener: (type, run) => { if (type === 'storage') events.push(run); },
    crypto: { randomUUID: () => `id-${nextId += 1}` },
    AbortController,
    fetch: async () => { await self.gate; return Response.json({ hash: 'up', size: 3 }); },
  };
  windows.add(self);
  vm.createContext(context);
  script.runInContext(context);
  const { page } = context;
  return Object.assign(self, {
    page,
    hear: () => { const heard = self.heard.splice(0); for (const event of heard) for (const run of events) run(event); return heard.length; },
    close: () => windows.delete(self),
    reload: () => { windows.delete(self); return openWindow(mine); },
    write: (patch, of = 'new') => { page.patchDraft(of, patch); settle(); },
    draft: (of = 'new') => plain(page.readDraft(of)),
    text: (of = 'new') => page.readDraft(of).text,
    shown: () => context.shown,
    start: (of = 'new', to = ['/issues', 1]) => {
      const body = page.bodyOf(page.readDraft(of));
      const id = page.sendIdOf(of, to);
      settle();
      return { id, end: () => { page.endSend(of, id, body); settle(); } };
    },
  });
}
// 이벤트를 주고받는 것이 끝날 때까지. 끝나지 않으면 창끼리 서로 고치고 있는 것이다
function settle() {
  for (let round = 0; round < 20; round += 1) if (![...windows].map((one) => one.hear()).some(Boolean)) return;
  assert.fail('창끼리 끝없이 고친다');
}
const pair = () => [openWindow(), openWindow()];
// 앞에 써 둔 글이 남아 있을 때 연 두 창
function pairWith(patch) {
  const first = openWindow();
  first.write(patch);
  first.close();
  return pair();
}
const saved = (key = 'draft:new') => JSON.parse(disk.get(`pgah:${key}`) ?? 'null');
const file = { hash: 'aa', name: '화면.png', size: 3, note: null };
const note = { path: 'a.js', line: 3, side: 'new', code: 'x', text: '왜요?' };

test('같은 글은 한 창에서 보내면 다른 창에서도 비워지고 화면이 다시 그려진다', () => {
  const [a, b] = pairWith({ text: '고쳐 줘', files: [file], notes: [note] });
  assert.equal(b.page.useDraft('new').text, '고쳐 줘');
  a.start().end();
  assert.deepEqual([a.text(), b.text(), b.draft().files, b.draft().notes], ['', '', [], []]);
  assert.equal(b.shown(), null);
  assert.equal(b.page.isEmpty(b.page.readDraft('new')), true);
  assert.equal(disk.size, 0);
});

test('두 창에서 따로 같은 글을 썼어도 함께 비워지고, 새로고침해도 되살아나지 않는다', () => {
  const [a, b] = pair();
  a.write({ text: '가' }, 7);
  b.write({ text: '나' }, 7);
  a.write({ text: '계속해 줘' }, 7);
  b.write({ text: '계속해 줘 ' }, 7);
  a.start(7, ['/issues/7/messages', 1]).end();
  assert.deepEqual([a.text(7), b.text(7)], ['', '']);
  assert.deepEqual([a.reload().text(7), b.reload().text(7)], ['', '']);
});

test('다른 글·붙인 파일·의견은 다른 창에서 보내거나 고치거나 지워도 남고, 새로고침해도 남는다', () => {
  const has = ({ text, files, notes }) => ({ text, files, notes });
  for (const other of [{ text: '다른 일' }, { text: '고쳐 줘', files: [file] }, { text: '고쳐 줘', notes: [note] }]) {
    for (const act of ['보냄', '고침', '지움']) for (const isLast of [true, false]) {
      clean();
      const [a, b] = pair();
      a.write({ text: '고' });
      if (!isLast) b.write(other);
      a.write({ text: '고쳐 줘' });
      if (isLast) b.write(other);
      if (act === '보냄') a.start().end(); else a.write({ text: act === '고침' ? '더 고쳐 줘' : '' });
      const want = { text: '', files: [], notes: [], ...other };
      assert.deepEqual(has(b.draft()), want, act);
      assert.deepEqual(has(b.reload().draft()), want, `${act} 뒤 새로고침`);
      assert.equal(a.text(), act === '고침' ? '더 고쳐 줘' : '');
    }
  }
});

test('저장 자리를 다른 창이 덮어써도 두 창 모두 새로고침하면 제 글이 돌아온다', () => {
  let [a, b] = pair();
  a.write({ text: '가' });
  b.write({ text: '나' });
  [a, b] = [a.reload(), b.reload()];
  assert.deepEqual([a.text(), b.text()], ['가', '나']);
  b.start().end();
  assert.deepEqual([a.text(), b.text(), saved().text], ['가', '', '가']);
  // 비어 있는 창에서 모델만 골라도 다른 창의 글은 저장된 채다
  b.write({ models: { owner: 'x' } });
  b.write({ models: null });
  assert.equal(saved().text, '가');
});

test('빈칸으로 열어 둔 창은 다른 창이 남긴 글을 이어받아, 그 위에 덮어쓰지 않는다', () => {
  const [a, b] = pair();
  assert.equal(b.text(), '');
  a.write({ text: '긴' });
  a.write({ text: '긴 글' });
  a.close();
  assert.equal(b.text(), '긴 글');
  b.write(({ text }) => ({ text: `${text} 더` }));
  assert.equal(saved().text, '긴 글 더');
});

test('이어받은 글을 지우고 다른 글을 써도 먼저 쓰던 창의 글은 남는다', () => {
  const [a, b] = pair();
  b.text();
  a.write({ text: '가' });
  b.write({ text: '' });
  assert.deepEqual([a.text(), b.text()], ['가', '']);
  b.write({ text: '나' });
  assert.deepEqual([a.text(), b.text()], ['가', '나']);
  b.start().end();
  assert.deepEqual([a.text(), b.text(), a.reload().text()], ['가', '', '가']);
});

test('파일을 올리는 중인 빈 창에는 다른 창의 글이 섞이지 않는다', async () => {
  const [a, b] = pair();
  b.text();
  let open;
  b.gate = new Promise((resolve) => { open = resolve; });
  const waiting = b.page.attach('new', [{ name: 'a.txt', type: 'text/plain' }]);
  a.write({ text: '가' });
  open();
  await waiting;
  settle();
  assert.deepEqual([b.text(), b.draft().files.map((item) => item.hash), a.text()], ['', ['up'], '가']);
  a.start().end();
  assert.equal(b.draft().files.length, 1);
});

test('보내는 사이에 고친 글은 고친 창이 어느 쪽이든 남는다', () => {
  for (const edits of ['보낸 창', '다른 창']) {
    clean();
    const [a, b] = pairWith({ text: '고쳐 줘' });
    b.text();
    const sending = a.start();
    (edits === '보낸 창' ? a : b).write({ text: '고쳐 줘. 그리고' });
    sending.end();
    assert.deepEqual([a.text(), b.text()], edits === '보낸 창' ? ['고쳐 줘. 그리고', ''] : ['', '고쳐 줘. 그리고'], edits);
    assert.equal(saved().text, '고쳐 줘. 그리고');
    assert.equal(a.draft().sent, null);
  }
});

test('답이 끊긴 글은 같은 창에서도, 다시 연 창에서도, 다른 창에서도 같은 번호로 다시 보낸다', () => {
  let [a, b] = pairWith({ text: '고쳐 줘' });
  b.text();
  const { id } = a.start();
  assert.equal(a.start().id, id);
  a = a.reload();
  assert.equal(a.start().id, id);
  const again = b.start();
  assert.equal(again.id, id);
  again.end();
  assert.deepEqual([a.text(), b.text()], ['', '']);
  // 지우고 새로 쓴 같은 글과, 보낼 곳이 다른 글은 새 번호다
  a.write({ text: '고쳐 줘' });
  const other = a.start().id;
  assert.notEqual(other, id);
  assert.notEqual(a.start('new', ['/issues', 2]).id, other);
});

test('다른 문제의 글은 같아도 비우지 않는다', () => {
  const [a, b] = pair();
  a.write({ text: '계속' }, 1);
  b.write({ text: '계속' }, 2);
  a.start(1).end();
  assert.deepEqual([a.text(1), b.text(2)], ['', '계속']);
});

test('쓰던 글 말고 다른 저장값은 전처럼 창마다 처음 읽은 것을 쓴다', () => {
  const [a, b] = pair();
  b.page.writeStored('tab', '하나');
  settle();
  assert.equal(a.page.readStored('tab', null), '하나');
  b.page.writeStored('tab', '둘');
  b.page.writeStored('picked:1', { a: 1 });
  b.page.writeStored('~now', 1);
  settle();
  assert.equal(a.page.readStored('tab', null), '하나');
  assert.deepEqual([saved('tab'), saved('picked:1'), saved('~now')], ['둘', { a: 1 }, null]);
  a.write({ text: '가' });
  a.start().end();
  b.page.writeStored('tab', null);
  assert.deepEqual([saved('tab'), saved('picked:1')], [null, { a: 1 }]);
});

test('글 없이 웹만 골라 둔 것은 다시 열면 잊고, 다른 창에서 고른 것은 그대로다', () => {
  const a = openWindow();
  a.write({ cloud: true });
  const b = openWindow();
  settle();
  assert.deepEqual([b.draft().cloud, a.draft().cloud], [false, true]);
  a.write({ text: '가' });
  assert.deepEqual([b.text(), b.draft().cloud], ['가', true]);
});
