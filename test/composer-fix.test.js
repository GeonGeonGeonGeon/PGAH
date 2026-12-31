// 요청칸에서 잘못한 것 바로잡기: 올리기 취소, 지운 의견 되돌리기, 새 문제로 잘못 보낸 것 옮기기. 키 동작이 그대로인지도 본다.
// 화면 코드와 서버의 규칙(api/ui.js, core)은 진짜이고, AI 와 올리기만 흉내 낸다. 토큰도 프로세스도 쓰지 않는다.
// 화면까지 보려면: node test/composer-fix.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드해(web/dist 는 그대로다) 같은 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { promisify } from 'node:util';
import { pageServer } from '../server/api/page.js';
import { uiRoutes } from '../server/api/ui.js';
import { openBrowser } from './browser.js';
import { makeHub } from './helpers.js';
import { sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');

// ── 서버 ── 메모리 안의 허브에 진짜 주소를 잇는다
function serve() {
  const h = makeHub();
  const routes = uiRoutes(h.hub, null);
  const handle = async (method, address, body = {}) => {
    const url = new URL(address, 'http://127.0.0.1');
    const route = routes.find((item) => item.method === method && item.pattern.test(url.pathname));
    if (!route) return [404, { error: '없는 주소입니다' }];
    try { return [200, JSON.parse(JSON.stringify(await route.handle({ params: url.pathname.match(route.pattern).slice(1), query: url.searchParams, body })))]; } catch (error) { return [error.status ?? 400, { error: error.message }]; }
  };
  const said = (id) => h.store.all("SELECT * FROM messages WHERE issue_id = ? AND sender = 'user' ORDER BY id", id);
  const files = (id) => h.store.all('SELECT hash, name FROM attachments WHERE issue_id = ? ORDER BY id', id);
  return { h, handle, said, files, issue: (id) => h.store.get('issues', id), root: (id) => h.store.one("SELECT * FROM assignments WHERE issue_id = ? AND role = 'owner'", id) };
}

// ── 화면 ── 브라우저 없이 요청칸을 그리고, 단추·칸은 가짜로 바꿔 받은 값을 모은다
const events = new EventTarget();
const disk = new Map();
const media = { narrow: false, touch: false };
let hash = '';
let hub;       // 지금 시험의 서버
let posts;     // 보낸 요청의 주소
let block;     // (주소) => 서버에 닿기 전에 할 일. 던지면 끊긴 것이고 [번호, 답] 을 주면 그것이 답이다
let lose;      // (주소) => true 면 서버는 처리했지만 답이 끊긴다
let uploads;   // 올리는 중인 것 { name, signal, done(info), fail() }
let isLate;    // 취소해도 끊기지 않고 답이 끝까지 온다
let drawn;
let vite; let page; let drafts; let store; let stored; let toasts; let render; let React;

Object.assign(globalThis, {
  addEventListener: (...args) => events.addEventListener(...args),
  localStorage: { getItem: (key) => disk.get(key) ?? null, setItem: (key, value) => disk.set(key, value), removeItem: (key) => disk.delete(key) },
  matchMedia: (query) => ({ matches: query.includes('pointer') ? media.touch : media.narrow, addEventListener() {}, removeEventListener() {} }),
  location: { get hash() { return hash; }, set hash(value) { hash = value.startsWith('#') ? value : `#${value}`; events.dispatchEvent(new Event('hashchange')); } },
});
const realFetch = globalThis.fetch;
const fakeFetch = async (address, { method = 'GET', body, signal } = {}) => {
  if (address.startsWith('/api/uploads')) {
    const url = new URL(address, 'http://x');
    return new Promise((resolve, reject) => {
      const item = { name: url.searchParams.get('name'), of: url.searchParams.get('of'), signal, done: (info) => resolve(Response.json(info)), fail: () => reject(new TypeError('끊김')) };
      uploads.push(item);
      if (!isLate) signal?.addEventListener('abort', () => reject(signal.reason));
    });
  }
  if (method === 'POST') posts.push(address.replace('/api', ''));
  const forced = method === 'POST' ? await block?.(address) : null;
  const [status, value] = forced ?? await hub.handle(method, address, body && JSON.parse(body));
  if (method === 'POST' && lose?.(address)) throw new TypeError('끊김');
  return Response.json(value, { status });
};

before(async () => {
  // 서버에서 그리는 방식으로 요청칸을 그린다. 그때도 저장된 값과 화면 폭을 그대로 읽게 하고, live 인 동안만 effect 를 바로 돌린다
  React = createRequire(import.meta.url)('react');
  const { useSyncExternalStore, useEffect } = React;
  React.useSyncExternalStore = (subscribe, get) => useSyncExternalStore(subscribe, get, get);
  React.useEffect = (run, deps) => { if (React.live) run(); else useEffect(run, deps); };
  const { createServer } = await import('vite');
  ({ renderToStaticMarkup: render } = await import('react-dom/server'));
  const spy = (...names) => names.map((name) => `export const ${name} = (props) => { globalThis.composerParts.push(['${name}', props]); return null; };`).join('\n');
  const fakes = {
    '@astryxdesign/core/Button': spy('Button'), '@astryxdesign/core/Token': spy('Token'), '@astryxdesign/core/TextArea': spy('TextArea'), '@astryxdesign/core/Selector': spy('Selector'),
    '@astryxdesign/core/Popover': 'export const Popover = () => null;', '@astryxdesign/core/Spinner': 'export const Spinner = () => null;',
    './ModelPicker.jsx': 'export const IssueModels = () => null;', './Projects.jsx': 'export const openAdd = () => {};', './Notifier.jsx': 'export const askPermission = () => {};',
    './CloudTask.jsx': 'export const CloudNote = () => null; export const NO_FILES = ""; export const cloudPlaceholder = () => ""; export const isReady = () => true; export const notReady = () => "";',
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  const root = path.join(ROOT, 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: path.join(os.tmpdir(), 'pgah-vite-composer'), logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  const load = (name) => vite.ssrLoadModule(`/src/${name}`);
  [page, drafts, store, stored, { toasts }] = [await load('Composer.jsx'), await load('drafts.js'), await load('store.js'), await load('stored.js'), await load('toasts.js')];
}, { timeout: 60_000 });
after(async () => { globalThis.fetch = realFetch; await vite?.close(); });

beforeEach(() => {
  hub = serve();
  [posts, uploads, block, lose, isLate] = [[], [], null, null, false];
  Object.assign(media, { narrow: false, touch: false });
  globalThis.fetch = fakeFetch;
  toasts.get().length = 0;
  for (const key of ['apart', 'draft:new', ...[1, 2, 3, 4].flatMap((id) => [`draft:${id}`, `~uploading:${id}`])]) stored.writeStored(key, null);
});

// 문제 화면을 열어 둔 것처럼 그 문제의 자료를 받아 둔다
async function open(id) {
  globalThis.location.hash = id === 'new' ? '#/' : `#/issue/${id}`;
  React.live = true;
  render(React.createElement(() => { store.useIssue(id === 'new' ? null : id); return null; }));
  React.live = false;
  await store.act(() => true);
}
// 지금의 요청칸을 그린다. 서버의 자료를 새로 받지는 않는다
function look(of) {
  drawn = []; globalThis.composerParts = drawn;
  const html = render(React.createElement(page.Composer, { of, project: { id: hub.h.project }, onProject: of === 'new' ? () => {} : null, placeholder: '' }));
  const all = (kind) => drawn.filter(([name]) => name === kind).map(([, props]) => props);
  const button = (label) => all('Button').find((item) => item.label === label) ?? null;
  return { text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), tokens: all('Token'), button, input: all('TextArea')[0], send: all('Button').find((item) => item.variant === 'primary'), chip: (words) => all('Token').find((item) => item.label.includes(words)) ?? null };
}
const press = (of, more = {}) => { let isTaken = false; look(of).input.onKeyDown({ key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, nativeEvent: { isComposing: false }, preventDefault: () => { isTaken = true; }, ...more }); return isTaken; };
const here = () => Number(/#\/issue\/(\d+)/.exec(hash)?.[1]) || null;
const told = () => toasts.get().map((item) => `${item.title} ${item.text ?? ''}`).join('\n');
const FILE = { hash: 'a'.repeat(64), name: '화면.png', size: 10, note: null };

// 1번 문제를 보다가 Ctrl+Enter 로 새 문제를 연다
async function sendApart({ text = '글꼴도 키워 주세요', files = [FILE] } = {}) {
  const { id: from } = hub.h.issue('저장이 느려요');
  await open(from);
  drafts.patchDraft(from, { text, files });
  assert.equal(press(from, { ctrlKey: true }), true);
  await until(() => here() !== from, '새 문제로 옮겨 감', 5000);
  const id = here();
  await open(id);
  posts.length = 0;
  return { from, id };
}
const move = async (id, label = '원래 문제로 옮기기') => { await look(id).button(label).onClick(); await open(here()); };

// ── 올리기 취소 ──
const png = (name = '큰그림.png') => new File(['그림'], name, { type: 'image/png' });
const info = (of, more = {}) => ({ hash: of.repeat(64), size: 5, small: false, texts: 0, ...more });

test('올리는 중인 파일을 하나씩 취소할 수 있고, 남은 올리기가 없으면 바로 보낼 수 있다', async () => {
  const { id } = hub.h.issue();
  await open(id);
  drafts.patchDraft(id, { text: '봐 주세요' });
  const all = drafts.attach(id, [new File(['1'], '하나.txt'), new File(['2'], '둘.txt')]);
  assert.equal(look(id).send.isDisabled, true);
  look(id).chip('하나.txt').onRemove();
  assert.deepEqual(look(id).tokens.map((item) => item.label), ['둘.txt · 올리는 중']);
  assert.equal(look(id).send.isDisabled, true, '남은 올리기는 기다린다');
  assert.deepEqual(uploads.map((item) => item.signal.aborted), [true, false]);
  look(id).chip('둘.txt').onRemove();
  assert.deepEqual([look(id).tokens.length, look(id).send.isDisabled], [0, false]);
  await all;
  assert.equal(told(), '', '취소는 오류로 알리지 않는다');
  assert.equal(press(id), true);
  await until(() => hub.said(id).length === 2, '보내기', 5000);
  assert.deepEqual(hub.files(id), []);
});

test('취소한 뒤에 첫 번째 올리기의 답이 늦게 와도 붙지 않고 사본도 올리지 않는다', async () => {
  isLate = true;
  const all = drafts.attach(1, [png(), new File(['2'], '둘.txt')]);
  look(1).chip('큰그림').onRemove();
  uploads[0].done(info('b'));
  uploads[1].done(info('c'));
  await all;
  assert.deepEqual(drafts.readDraft(1).files.map((file) => file.name), ['둘.txt']);
  assert.equal(uploads.length, 2);
  assert.equal(told(), '');
});

test('줄인 사본을 올리는 중에 취소해도 붙지 않는다. 답이 늦게 와도 같고, 취소하지 않으면 붙는다', async (t) => {
  t.after(() => { delete globalThis.createImageBitmap; delete globalThis.document; });
  globalThis.createImageBitmap = async () => ({ width: 4000, height: 2000, close() {} });
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {} }), toBlob: (give) => give(new Blob(['작음'])) }) };
  for (const [late, cancels] of [[false, true], [true, true], [false, false]]) {
    [isLate, uploads] = [late, []];
    const all = drafts.attach(1, [png()]);
    uploads[0].done(info('b'));
    await until(() => uploads[1], '두 번째 올리기', 5000);
    assert.deepEqual([uploads[1].name, uploads[1].of], ['small.png', 'b'.repeat(64)]);
    if (cancels) look(1).chip('큰그림').onRemove();
    assert.equal(uploads[1].signal.aborted, cancels);
    uploads[1].done(info('b', { small: true }));
    await all;
    assert.deepEqual(drafts.readDraft(1).files.map((file) => file.name), cancels ? [] : ['큰그림.png']);
    assert.equal(told(), '');
  }
});

test('취소가 아니라 정말 못 올렸으면 전처럼 알린다', async () => {
  const all = drafts.attach(1, [new File(['1'], '하나.txt')]);
  uploads[0].fail();
  await all;
  assert.match(told(), /하나\.txt: 올리다가 끊겼습니다/);
  assert.equal(look(1).tokens.length, 0);
});

// ── 의견 되돌리기 ──
const note = (file, line, text, side = 'new') => ({ path: file, side, line, code: '코드', text });
const undo = () => toasts.get().at(-1).actions.find((action) => action.label === '되돌리기').run();

test('지운 의견 묶음을 되돌리면 모두 돌아오고, 그사이 새로 쓴 의견은 덮지 않는다', () => {
  const [one, two, other] = [note('a.js', 1, '하나'), note('a.js', 2, '둘'), note('b.js', 1, '다른 파일')];
  drafts.patchDraft(1, { text: '쓰던 글', notes: [one, two, other] });
  look(1).chip('의견 2개 · a.js').onRemove();
  assert.deepEqual(drafts.readDraft(1).notes, [other]);
  assert.match(told(), /의견 2개를 지웠습니다 a\.js/);
  undo();
  assert.deepEqual(new Set(drafts.readDraft(1).notes), new Set([one, two, other]));

  look(1).chip('의견 2개 · a.js').onRemove();
  const [again, side, more] = [note('a.js', 2, '새로 씀'), note('a.js', 1, '고치기 전 줄', 'old'), note('c.js', 9, '새 파일')];
  drafts.patchDraft(1, ({ notes }) => ({ text: '더 쓴 글', notes: [...notes, again, side, more] }));
  undo();
  assert.deepEqual(new Set(drafts.readDraft(1).notes), new Set([one, other, again, side, more]));
  assert.equal(drafts.readDraft(1).text, '더 쓴 글');
});

test('같은 파일의 의견을 두 번 지웠어도 저마다 되돌릴 수 있다', () => {
  drafts.patchDraft(1, { notes: [note('a.js', 1, '하나')] });
  look(1).chip('a.js').onRemove();
  const first = toasts.get().at(-1).actions[0];
  drafts.patchDraft(1, { notes: [note('a.js', 2, '둘')] });
  look(1).chip('a.js').onRemove();
  first.run(); undo();
  assert.deepEqual(drafts.readDraft(1).notes.map((item) => item.text).sort(), ['둘', '하나']);
});

// ── 새 문제로 잘못 보낸 것 ──
test('Ctrl+Enter 로 새 문제를 열면 새 문제로 보냈다는 것과 원래 문제를 알린다', async () => {
  const { from, id } = await sendApart();
  assert.deepEqual(hub.said(id).map((item) => item.text), ['글꼴도 키워 주세요']);
  assert.equal(hub.said(from).length, 1, '원래 문제에는 가지 않는다');
  const { text, button } = look(id);
  assert.match(text, new RegExp(`새 문제로 보냈습니다 원래 문제: #${from} 저장이 느려요`));
  assert.ok(button('원래 문제로 옮기기'));
  assert.match(disk.get('pgah:apart'), /글꼴도 키워 주세요/, '새로고침해도 남는다');
  button('새 문제가 맞음').onClick();
  assert.doesNotMatch(look(id).text, /원래 문제/);
  assert.equal(hub.root(id).status, 'running', '닫아도 새 문제의 일은 그대로다');
});

test("좁은 화면의 '새 문제로' 단추로 보낸 것도 같게 알린다", async () => {
  media.narrow = true;
  const { id: from } = hub.h.issue('저장이 느려요');
  await open(from);
  drafts.patchDraft(from, { text: '다른 일' });
  await look(from).button('새 문제로').onClick();
  const id = here();
  assert.notEqual(id, from);
  await open(id);
  assert.match(look(id).text, new RegExp(`원래 문제: #${from} `));
});

test('옮기면 새 문제를 먼저 멈춘 뒤 글과 파일을 원래 문제로 한 번만 보내고 새 문제를 완료로 바꾼다', async () => {
  const { from, id } = await sendApart();
  let atSend = null;
  block = (address) => { if (address.endsWith('/messages')) atSend = hub.root(id).status; };
  await move(id);
  assert.deepEqual(posts, [`/issues/${id}/stop`, `/issues/${from}/messages`, `/issues/${id}/complete`]);
  assert.equal(atSend, 'cancelled');
  assert.deepEqual(hub.said(from).map((item) => item.text), ['저장이 느려요', '글꼴도 키워 주세요']);
  assert.deepEqual(hub.files(from), [{ hash: FILE.hash, name: FILE.name }]);
  assert.equal(hub.issue(id).status, 'done');
  assert.equal(here(), from);
  assert.match(told(), new RegExp(`원래 문제 #${from} 로 옮겼습니다`));
  await open(id);
  assert.match(look(id).text, /원래 문제로 옮긴 요청입니다/);
  assert.equal(look(id).button('원래 문제로 옮기기'), null);
});

test('멈추지 못하면 원래 문제로 보내지 않고 새 문제의 일은 그대로 이어진다', async () => {
  const { from, id } = await sendApart();
  block = (address) => { if (address.endsWith('/stop')) throw new TypeError('끊김'); };
  await move(id);
  assert.deepEqual([posts, here(), hub.root(id).status, hub.said(from).length], [[`/issues/${id}/stop`], id, 'running', 1]);
  assert.match(told(), /하지 못했습니다/);
  block = null;
  await move(id);
  assert.equal(hub.said(from).length, 2);
});

test('멈췄지만 원래 문제가 거절하면 글은 새 문제에 남고, 그 자리에서 다시 옮길 수 있다', async () => {
  const { from, id } = await sendApart();
  block = (address) => (address.endsWith('/messages') ? [400, { error: '지금은 받을 수 없습니다' }] : null);
  await move(id);
  assert.deepEqual([here(), hub.root(id).status, hub.issue(id).status, hub.said(from).length], [id, 'cancelled', 'open', 1]);
  assert.deepEqual([hub.said(id).map((item) => item.text), hub.files(id).length], [['글꼴도 키워 주세요'], 1]);
  assert.match(told(), /지금은 받을 수 없습니다/);
  assert.match(look(id).text, /여기 일은 멈춰 있고 쓴 글과 붙인 파일은 그대로 있습니다/);
  block = null;
  await move(id);
  assert.deepEqual([here(), hub.said(from).length, hub.issue(id).status], [from, 2, 'done']);
});

test('원래 문제가 받았는데 답만 끊겼으면 모른다고 알리고, 다시 옮겨도 한 번만 간다', async () => {
  const { from, id } = await sendApart();
  lose = (address) => address.endsWith('/messages');
  await move(id);
  assert.deepEqual([here(), hub.root(id).status, hub.said(from).length], [id, 'cancelled', 2]);
  assert.match(look(id).text, new RegExp(`#${from} 가 받았는지 확인하지 못했습니다`));
  // 받았는지 모르는 채로 거절을 들어도 모른다는 것을 지우지 않는다
  lose = null; block = (address) => (address.endsWith('/messages') ? [401, { error: '화면을 새로고침해 주세요' }] : null);
  await move(id, '다시 옮기기');
  assert.match(look(id).text, /확인하지 못했습니다/);
  block = null;
  await move(id, '다시 옮기기');
  assert.deepEqual([here(), hub.said(from).length, hub.files(from).length, hub.issue(id).status], [from, 2, 1, 'done']);
});

test('옮긴 뒤 완료만 못 했으면 옮긴 것으로 보고 새 문제는 멈춘 채로 둔다', async () => {
  const { from, id } = await sendApart();
  block = (address) => (address.endsWith('/complete') ? [400, { error: '완료할 수 없음' }] : null);
  await move(id);
  assert.deepEqual([here(), hub.said(from).length, hub.root(id).status], [from, 2, 'cancelled']);
  assert.match(told(), /멈췄지만 완료로 바꾸지 못했습니다\. 완료할 수 없음/);
  await open(id);
  assert.equal(look(id).button('원래 문제로 옮기기'), null);
});

test('두 번 누르거나 두 창에서 함께 옮겨도 원래 문제에는 한 번만 간다', async () => {
  const { from, id } = await sendApart();
  await Promise.allSettled([drafts.moveBack(id), drafts.moveBack(id)]);
  assert.equal(hub.said(from).length, 2);
  assert.notEqual(hub.root(id).status, 'running');
});

test('다른 창이 적은 원래 문제의 기록을 덮지 않고, 다른 창에서 옮긴 것을 따라간다', async () => {
  const { from, id } = await sendApart();
  const [mine] = JSON.parse(disk.get('pgah:apart'));
  // 이 창에 소식이 오기 전에 다른 창이 하나를 더 적었다
  disk.set('pgah:apart', JSON.stringify([mine, { ...mine, id: 99 }]));
  drafts.keepApart({ id: 98, from, title: '', body: mine.body });
  assert.deepEqual(JSON.parse(disk.get('pgah:apart')).map((item) => item.id), [id, 99, 98]);
  events.dispatchEvent(Object.assign(new Event('storage'), { key: 'pgah:apart', newValue: JSON.stringify([{ ...mine, moved: true, body: null }]) }));
  assert.match(look(id).text, /원래 문제로 옮긴 요청입니다/);
  await drafts.moveBack(id);
  assert.deepEqual([posts, hub.said(from).length], [[], 1]);
});

test('기다리는 사이 다른 화면으로 갔으면 끌고 오지 않는다', async () => {
  const { from, id } = await sendApart();
  block = (address) => { if (address.endsWith('/complete')) globalThis.location.hash = '#/settings'; };
  await look(id).button('원래 문제로 옮기기').onClick();
  assert.equal(hash, '#/settings');
  assert.equal(hub.said(from).length, 2);
});

test('이미 결과가 나왔거나, 이어 말했거나, 합쳐졌거나, 나뉘었으면 옮기지 않는다', async (t) => {
  const stays = async (name, change, shown) => t.test(name, async () => {
    hub = serve(); stored.writeStored('apart', null);
    const { from, id } = await sendApart();
    change(id, from);
    const said = hub.said(from).length;
    await assert.rejects(drafts.moveBack(id));
    assert.deepEqual([posts, hub.said(from).length], [[], said]);
    await open(id);
    const { text, button } = look(id);
    assert.equal(button('원래 문제로 옮기기'), null);
    if (shown) assert.match(text, shown); else assert.doesNotMatch(text, /새 문제로 보냈습니다/);
  });
  await stays('결과', (id) => { const { id: root } = hub.root(id); hub.h.card(root, 'L0'); hub.h.ok(root, 'report', { result: 'done', summary: '답', unverified: [] }); hub.h.end(root); assert.equal(hub.root(id).status, 'reported'); }, /이미 결과가 나와 옮길 수 없습니다/);
  await stays('이어 말함', (id) => hub.handle('POST', `/api/issues/${id}/messages`, { text: '여기서 해요' }), null);
  await stays('합침', (id, from) => { hub.h.ok(hub.root(id).id, 'save_issue', { title: '같음', level: 'L1', levelReason: '같음', rules: [], sameAs: from }); assert.equal(hub.issue(id).status, 'merged'); }, null);
  await stays('나눔', (id) => hub.h.store.insert('messages', { issue_id: id, sender: 'system', text: '떼어 냈습니다', meta: { kind: 'split', to: 9 }, created_at: 1 }), /다른 문제로 나뉘어/);
});

// ── 키 ──
test('Enter 는 보내기, Shift+Enter 는 줄바꿈, 한글 조합 중과 손가락으로 쓸 때의 Enter 는 보내지 않는다', async () => {
  const { id } = hub.h.issue();
  await open(id);
  drafts.patchDraft(id, { text: '이어서' });
  for (const keys of [{ shiftKey: true }, { altKey: true }, { nativeEvent: { isComposing: true } }, { key: 'a' }]) assert.equal(press(id, keys), false);
  media.touch = true;
  assert.equal(press(id), false);
  media.touch = false;
  assert.deepEqual(posts, []);
  assert.equal(press(id), true);
  await until(() => hub.said(id).length === 2, '보내기', 5000);
  await store.act(() => true);
  assert.deepEqual([posts, here()], [[`/issues/${id}/messages`], id]);
  assert.doesNotMatch(look(id).text, /새 문제로 보냈습니다/);
});

test('홈의 새 요청에는 원래 문제가 없어 Ctrl+Enter 로 보내도 알리지 않는다', async () => {
  await open('new');
  drafts.patchDraft('new', { text: '새 일' });
  assert.equal(press('new', { ctrlKey: true }), true);
  await until(() => here(), '새 문제로 옮겨 감', 5000);
  await open(here());
  assert.doesNotMatch(look(here()).text, /원래 문제/);
  assert.equal(disk.has('pgah:apart'), false);
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창과 좁은 창에서 눌러 본다', () => watch(path.resolve(pictures)));

// ── 눌러 보기 ── 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
async function watch(folder) {
  fs.mkdirSync(folder, { recursive: true });
  globalThis.fetch = realFetch;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-composer-screen-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    const file = path.join(base, '긴 파일.txt'); fs.writeFileSync(file, '내용');
    const ends = await Promise.allSettled([['넓은 창', 1400, 900, false], ['좁은 창', 390, 844, true]].map(async (screen, index) => {
      const own = await listen(dist);
      let browser = null;
      try { browser = await openBrowser(path.join(base, `edge-${index}`)); await walk(own, browser, folder, file, ...screen); } finally { await browser?.close(); own.close(); }
    }));
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally {
    // 꺼지는 중인 브라우저가 폴더를 오래 쥐고 있을 때가 있다. 오래 기다리거나 앞의 오류를 가리지 않고 남은 자리만 알린다
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (error) { console.log(`임시 폴더를 지우지 못했습니다(${error.code}): ${base}`); }
  }
}

async function listen(dist) {
  const own = serve();
  const files = pageServer({ dir: dist });
  const lines = new Set();
  own.h.hub.on('change', (id) => { for (const line of lines) line.write(`event: change\ndata: ${JSON.stringify({ issues: id ? [id] : [] })}\n\n`); });
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); lines.add(response); return; }
    if (pathname === '/api/uploads') return; // 끝나지 않는 올리기
    if (!pathname.startsWith('/api/')) { files(pathname, response, null); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const [status, value] = await own.handle(request.method, request.url, chunks.length ? JSON.parse(Buffer.concat(chunks)) : {});
    response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value));
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(own, { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } });
}

async function walk(own, browser, folder, file, label, width, height, mobile) {
  const { id: from } = own.h.issue('저장 단추를 누르면 한참 뒤에 반응합니다');
  const shot = async (name) => { await sleep(400); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const clickLabel = (words) => until(() => browser.run(`(() => { const button = [...document.querySelectorAll('button')].find((item) => item.getAttribute('aria-label')?.includes(${JSON.stringify(words)})); button?.click(); return Boolean(button); })()`), words, 8000);
  const chips = () => browser.run("document.querySelector('.chips')?.innerText ?? ''");
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await browser.open(`${own.url}/#/issue/${from}`);
  await browser.shows('저장 단추를 누르면');
  await browser.run(`localStorage.setItem('pgah:draft:${from}', ${JSON.stringify(JSON.stringify({ text: '', notes: [note('web/src/a.js', 3, '이름을 바꿔 주세요'), note('web/src/a.js', 9, '지워 주세요')] }))})`);
  await browser.open('about:blank'); await browser.open(`${own.url}/#/issue/${from}`);

  await until(async () => (await chips()).includes('의견 2개'), '의견 묶음', 8000);
  await clickLabel('의견 2개');
  await browser.shows('의견 2개를 지웠습니다'); assert.equal(await chips(), ''); await shot('1-의견 지움');
  await browser.press('되돌리기');
  await until(async () => (await chips()).includes('의견 2개'), '돌아온 의견', 8000);

  const { root } = await browser.send('DOM.getDocument');
  const { nodeId } = await browser.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.composer input[type=file]' });
  await browser.send('DOM.setFileInputFiles', { nodeId, files: [file] });
  await until(async () => (await chips()).includes('올리는 중'), '올리는 중', 8000); await shot('2-올리는 중');
  await clickLabel('올리는 중');
  await until(async () => !(await chips()).includes('올리는 중'), '올리기 취소', 8000);

  await browser.run("document.querySelector('.composer textarea').focus()");
  await browser.send('Input.insertText', { text: '글꼴도 키워 주세요' });
  if (mobile) await browser.press('새 문제로');
  else for (const type of ['rawKeyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 });
  await browser.shows('새 문제로 보냈습니다');
  assert.ok((await browser.text()).includes(`원래 문제: #${from}`));
  const spills = await browser.run("(() => { const own = document.querySelector('.apart'); const edge = own.getBoundingClientRect(); return edge.right > innerWidth || own.scrollWidth > own.clientWidth; })()");
  assert.equal(spills, false); await shot('3-새 문제로 보냄');
  const id = await browser.run("Number(location.hash.split('/')[2])");
  await browser.press('원래 문제로 옮기기');
  await browser.shows(`원래 문제 #${from} 로 옮겼습니다`); await shot('4-옮김');
  assert.equal(await browser.run('location.hash'), `#/issue/${from}`);
  assert.equal(own.said(from).length, 2);
  assert.match(own.said(from)[1].text, /글꼴도 키워 주세요[^]*이름을 바꿔 주세요/);
  assert.deepEqual([own.issue(id).status, own.root(id).status], ['done', 'cancelled']);
  await browser.open(`${own.url}/#/issue/${id}`);
  await browser.shows('원래 문제로 옮긴 요청입니다'); await shot('5-옮긴 뒤의 새 문제');
  assert.deepEqual(browser.errors, []);
}
