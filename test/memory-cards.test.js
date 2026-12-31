// 기억 제안과 정리안 카드. npm test 에서는 브라우저 없이 카드를 그려 경우마다의 글과 단추, 보내는 값을 본다.
// 화면까지 보려면: node --test-force-exit test/memory-cards.test.js <화면을 남길 폴더>   (브라우저가 늦게 꺼져도 시험이 끝나면 바로 마친다)
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다. 진짜 기억은 건드리지 않는다.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { promisify } from 'node:util';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { pageServer } from '../server/api/page.js';
import { openBrowser } from './browser.js';
import { sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const LONG = `web/src/${'아주긴폴더이름'.repeat(8)}/${'a'.repeat(90)}.jsx: Total`;
const memory = (id, more = {}) => ({ id, kind: 'rule', text: `${id}번 문장`, where: [`src/${id}.js: name${id}`], by: '화면 담당', why: `${id}번 쓸모`, ...more });
const line = (text, where = [], kind = 'rule') => ({ kind, text, where });
// 넷을 하나로 합치기, 문장 고치기, 빼기
const CHANGES = [
  { removed: [line('저장 단추는 파랗게', ['src/a.css: .save']), line('저장 단추는 크게', ['src/a.css: .save']), line('저장은 맨 아래에', ['src/b.css: .foot']), line('저장 글자는 굵게')], added: [line('저장 단추는 맨 아래에 크고 파랗게, 굵은 글자로 둔다', ['src/a.css: .save'])] },
  { removed: [line('목록은 새것부터 보이게 하는 것이 좋다', [LONG], 'fact')], added: [line('목록은 새것부터 보인다', [LONG], 'fact')] },
  { removed: [line('지운 화면의 색은 회색', ['src/gone.js'], 'fact')], added: [] },
];
const TIDY = { id: 7, by: '화면 담당', before: 12, after: 8, changes: CHANGES, removed: CHANGES.flatMap((item) => item.removed), added: CHANGES.flatMap((item) => item.added) };

// ── 브라우저 없이 그리기 ── 단추와 칸은 가짜로 바꿔 받은 값을 모은다. 쓰던 글을 남기는 곳(stored)과 접힌 것(Fold)은 진짜다
const seen = { buttons: [], areas: [], boxes: [], posts: [], ways: [], fails: false };
let vite;
let page;
let stored;
const disk = new Map();
before(async () => {
  globalThis.memorySeen = seen;
  globalThis.localStorage = { getItem: (key) => disk.get(key) ?? null, setItem: (key, value) => disk.set(key, value), removeItem: (key) => disk.delete(key) };
  const keep = (name, list) => `export const ${name} = (props) => { globalThis.memorySeen.${list}.push(props); return null; };`;
  const work = (name) => `async (...args) => { const seen = globalThis.memorySeen; seen.ways.push('${name}'); await args.at(-1)(); return !seen.fails; }`;
  const fakes = {
    '@astryxdesign/core/Button': keep('Button', 'buttons'),
    '@astryxdesign/core/TextArea': keep('TextArea', 'areas'),
    '@astryxdesign/core/CheckboxInput': keep('CheckboxInput', 'boxes'),
    './api.js': 'export const call = async (url, body) => { globalThis.memorySeen.posts.push([url, body]); };',
    './store.js': `export const useHub = () => ({}); export const act = ${work('act')};`,
    './route.js': 'export const go = () => {}; export const issuePath = () => ""; export const useRoute = () => ({});',
    './todos.js': `export const settle = ${work('settle')};`,
    './stored.js': `import { readStored, writeStored } from '/src/stored.js'; export { readStored, writeStored };
      export const useStored = (key, fallback) => [readStored(key, fallback), (next) => writeStored(key, typeof next === 'function' ? next(readStored(key, fallback)) : next)];`,
    './Cards.jsx': "import { createElement } from 'react'; export const Card = ({ title, by, todo, children }) => createElement('section', { 'data-todo': todo }, createElement('h3', null, title), by, children);",
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  const root = path.join(ROOT, 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: path.join(os.tmpdir(), 'pgah-vite-memory-test'), logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  page = await vite.ssrLoadModule('/src/MemoryCards.jsx');
  stored = await vite.ssrLoadModule('/src/stored.js');
}, { timeout: 60_000 });
after(async () => { delete globalThis.memorySeen; delete globalThis.localStorage; await vite?.close(); });
beforeEach(() => { stored.writeStored('memory-edits:1', null); stored.writeStored('tidy-off:7', null); Object.assign(seen, { posts: [], ways: [], fails: false }); });

function draw({ memories = [], tidies = [] }) {
  Object.assign(seen, { buttons: [], areas: [], boxes: [] });
  const html = renderToStaticMarkup(createElement(page.MemoryCards, { view: { issue: { id: 1 }, memories, tidies } }));
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}
const button = (label) => { const found = seen.buttons.find((item) => item['aria-label'] === label || item.label === label); assert.ok(found, `단추: ${label}`); return found; };
const firsts = () => seen.buttons.filter((item) => item['data-first'] !== undefined).map((item) => item.label);

test('쓸모를 문장보다 먼저 보이고 근거는 개수만 보인 채 접어 둔다', () => {
  const text = draw({ memories: [memory(1, { where: ['src/a.js: one', 'src/b.js: two'] })] });
  assert.match(text, /1번 쓸모.*1번 문장.*근거 2개/);
  assert.doesNotMatch(text, /src\//);
  assert.deepEqual(firsts(), ['기억하기']);
});

test('까닭이 없는 옛 제안은 종류에 맞는 쉬운 말을 대신 보인다', () => {
  for (const why of [null, undefined, '', '  ']) {
    assert.match(draw({ memories: [memory(1, { why })] }), /앞으로 이 담당이 늘 지킵니다.*1번 문장/);
    assert.match(draw({ memories: [memory(1, { why, kind: 'fact', where: [] })] }), /비슷한 일을 할 때 참고합니다.*1번 문장/);
  }
  assert.doesNotMatch(draw({ memories: [memory(1, { where: [] })] }), /근거/);
});

test('고쳐서 기억하면 고친 문장을 함께 보내고, 저장된 뒤에 쓰던 글을 지운다', async () => {
  const memories = [memory(1)];
  draw({ memories });
  button('1번 고치기').onClick();
  draw({ memories });
  assert.equal(seen.areas[0].value, '1번 문장', '원래 문장에서 고치기 시작한다');
  seen.areas[0].onChange('고친\n문장 ');
  draw({ memories });
  assert.equal(seen.areas[0].value, '고친 문장 ');
  assert.deepEqual(firsts(), ['고친 글로 기억하기']);
  assert.deepEqual(seen.posts, [], '누르기 전에는 저장하지 않는다');
  await button('1번 고친 글로 기억하기').onClick();
  assert.deepEqual(seen.posts, [['/issues/1/memories', { save: [1], drop: [], edits: { 1: '고친 문장' } }]]);
  assert.deepEqual(seen.ways, ['settle']);
  assert.equal(stored.readStored('memory-edits:1', null), null);
});

test('모두 기억하기는 고치던 문장까지 저장하고, 고치지 않은 것은 edits 에 넣지 않는다', async () => {
  const memories = [memory(1), memory(2), memory(3)];
  stored.writeStored('memory-edits:1', { 2: '둘째를 고침', 3: '3번 문장' }); // 3번은 칸만 열고 고치지 않았다
  draw({ memories });
  assert.deepEqual(firsts(), ['모두 기억하기']);
  await button('모두 기억하기').onClick();
  assert.deepEqual(seen.posts, [['/issues/1/memories', { save: [1, 2, 3], drop: [], edits: { 2: '둘째를 고침' } }]]);
});

test('거부되면 쓰던 글이 남고, 하나만 정하면 다른 줄에 쓰던 글은 그대로다', async () => {
  const memories = [memory(1), memory(2)];
  stored.writeStored('memory-edits:1', { 1: '첫째를 고침', 2: '둘째를 고침' });
  assert.match(disk.get('pgah:memory-edits:1'), /첫째를 고침/, '새로고침해도 남는 곳에 적는다');
  seen.fails = true;
  draw({ memories });
  await button('모두 기억하기').onClick();
  assert.deepEqual(stored.readStored('memory-edits:1', null), { 1: '첫째를 고침', 2: '둘째를 고침' });
  seen.fails = false;
  await button('1번 버리기').onClick();
  assert.deepEqual(seen.posts[1], ['/issues/1/memories', { save: [], drop: [1], edits: {} }]);
  assert.deepEqual(seen.ways, ['settle', 'act'], '남은 것이 있으면 이 카드에 머문다');
  assert.deepEqual(stored.readStored('memory-edits:1', null), { 2: '둘째를 고침' });
});

test('빈 글과 200자를 넘는 글은 까닭을 알리고 저장하지 못하게 한다. 고치기를 그만두면 다시 누를 수 있다', () => {
  const memories = [memory(1), memory(2)];
  for (const [edit, why] of [[' ', /비어 있으면/], ['가'.repeat(201), /200자까지.*201자/]]) {
    stored.writeStored('memory-edits:1', { 1: edit });
    draw({ memories });
    assert.match(seen.areas[0].status.message, why);
    assert.deepEqual([button('1번 고친 글로 기억하기').isDisabled, button('2번 기억하기').isDisabled, button('모두 기억하기').isDisabled, button('모두 버리기').isDisabled], [true, false, true, false]);
  }
  stored.writeStored('memory-edits:1', { 1: '가'.repeat(200) });
  draw({ memories });
  assert.equal(button('모두 기억하기').isDisabled, false);
});

test('정리안은 모두 골라진 채로 묶음마다 무엇을 하는지 보이고 근거는 접어 둔다', () => {
  const text = draw({ tidies: [TIDY] });
  assert.match(text, /쌓인 기억 12개를 8개로 정리할까요\?/);
  assert.match(text, /3묶음 중 3묶음 골랐습니다/);
  assert.deepEqual(seen.boxes.map((item) => [item.label, item.value]), [['1. 4개를 하나로 합칩니다', true], ['2. 문장을 고쳐 씁니다', true], ['3. 1개를 뺍니다', true]]);
  assert.match(text, /저장 글자는 굵게.*저장 단추는 맨 아래에 크고 파랗게.*근거 2개/);
  assert.doesNotMatch(text, /src\//);
});

test('고른 묶음에 따라 개수가 바뀌고 고른 것만 보낸다. 하나도 안 고르면 정리할 수 없다', async () => {
  draw({ tidies: [TIDY] });
  seen.boxes[1].onChange(false);
  assert.match(draw({ tidies: [TIDY] }), /12개를 8개로/);
  await button('정리하기').onClick();
  assert.deepEqual(seen.posts, [['/tidies/7', { approve: true, changes: [0, 2] }]]);
  assert.deepEqual(seen.ways, ['settle']);

  for (const [off, title] of [[[0], /12개를 11개로/], [[2], /12개를 9개로/], [[1, 2], /12개를 9개로/]]) { stored.writeStored('tidy-off:7', off); assert.match(draw({ tidies: [TIDY] }), title); }
  stored.writeStored('tidy-off:7', [0, 1, 2]);
  assert.match(draw({ tidies: [TIDY] }), /정리할 것을 골라 주세요.*3묶음 중 0묶음/);
  assert.equal(button('정리하기').isDisabled, true);
  seen.boxes[2].onChange(true);
  assert.match(draw({ tidies: [TIDY] }), /12개를 11개로/);
  assert.equal(button('정리하기').isDisabled, false);
  seen.fails = true;
  await button('정리하기').onClick();
  assert.deepEqual(stored.readStored('tidy-off:7', null), [0, 1], '거부되면 고른 것이 남는다');
  await button('그대로 두기').onClick();
  assert.deepEqual(seen.posts.at(-1), ['/tidies/7', { approve: false }]);
});

test('묶음의 모양마다 쉬운 말로 무엇을 하는지 적는다', () => {
  const [a, b, c] = [line('가', ['a.js']), line('나', ['b.js']), line('다', ['c.js'])];
  const changes = [[[a, b, c], [b, c]], [[a], [b, c]], [[], [a]], [[a], [{ ...a, where: ['b.js'] }]], [[a], [{ ...a, kind: 'fact' }]]].map(([removed, added]) => ({ removed, added }));
  draw({ tidies: [{ ...TIDY, changes }] });
  assert.deepEqual(seen.boxes.map((item) => item.label.slice(3)), ['3개를 2개로 다시 씁니다', '하나를 2개로 나눕니다', '1개를 새로 더합니다', '근거만 고칩니다', '규칙에서 사실로 옮깁니다']);
});

test('묶음이 없는 응답은 지금처럼 통째로 정리한다', async () => {
  for (const changes of [undefined, null, []]) {
    const text = draw({ tidies: [{ ...TIDY, changes }] });
    assert.match(text, /12개를 8개로 정리할까요\?.*저장 단추는 파랗게.*지운 화면의 색은 회색.*목록은 새것부터 보인다/);
    assert.equal(seen.boxes.length, 0);
    seen.posts = [];
    await button('정리하기').onClick();
    assert.deepEqual(seen.posts, [['/tidies/7', { approve: true }]]);
  }
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창과 좁은 창에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 허브 ──
const FIRST = '금액은 언제나 쉼표를 넣어 원 단위로 보인다';
const makeMemories = () => [
  memory(11, { text: FIRST, why: '다음에 금액이 나오는 화면을 만들 때 모양이 달라지지 않습니다', where: ['web/src/format.js: priceOf', LONG] }),
  memory(12, { text: 'cartTotal 은 할인한 뒤의 값을 준다', kind: 'fact', why: null, where: ['src/cart.js: cartTotal'] }),
  memory(13, { text: '빈 목록에는 할 일을 적는다', why: undefined, by: '목록 담당', where: [] }),
];
async function fakeHub(dist) {
  const hub = { posts: [], refuse: null, changed: () => {} };
  const issue = { id: 1, projectId: 1, title: '장바구니 금액 고치기', status: 'done', mergedInto: null, level: 'small', models: null, heldAt: null, closedAt: Date.now(), spent: null, paid: null };
  hub.view = {
    issue, cloud: null, mark: 'ok', progress: '완료', why: null, blocker: null, step: 5, skipped: [], assignments: [{ id: 1, parentId: null, name: '오너', role: 'owner', status: 'accepted', mark: 'ok', goal: '금액 고치기' }], rootId: 1, canStop: false,
    messages: [{ id: 1, sender: 'user', text: '금액을 고쳐 줘', at: Date.now(), files: [] }, { id: 2, sender: 'owner', text: '고쳤습니다.', at: Date.now(), files: [], result: null }], logs: [], questions: [], approvals: [], fileCount: 0, cost: null,
    memories: makeMemories(), tidies: [structuredClone(TIDY)],
  };
  // 답할 것은 카드가 남은 만큼이다. 다른 문제의 것을 앞에 두어, 답한 뒤 그리로 끌려가지 않는지 본다
  const todos = () => [{ issueId: 2, key: 'done:2', kind: 'done', label: '완료대기', text: '', at: 1 }, ...(hub.view.memories.length ? [{ issueId: 1, key: 'memory:1', kind: 'memory', label: '기억할 것', text: '', at: 2 }] : []), ...hub.view.tidies.map((tidy) => ({ issueId: 1, key: `tidy:${tidy.id}`, kind: 'tidy', label: '기억 정리', text: '', at: 3 }))];
  const state = () => ({
    projects: [{ id: 1, name: '가게', path: 'C:\\work\\shop', isHub: false, moving: 0, missing: false, codegraph: false }], removed: [], agents: [], tools: [], models: [], usage: [], limits: [], guard: null,
    issues: [{ id: 1, projectId: 1, title: issue.title, status: 'done', mark: 'ok', progress: '완료', heldAt: null, todos: [] }], todos: todos(),
    roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: false, browser: false, sound: false }, shortcuts: {} },
    logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
  });
  const files = pageServer({ dir: dist });
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n');
      hub.changed = () => response.write('event: change\ndata: {"issues":[1]}\n\n');
      return;
    }
    if (pathname === '/api/state') { send(200, state()); return; }
    if (request.method === 'POST') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      hub.posts.push([pathname, body]);
      if (hub.refuse) { send(400, { error: hub.refuse }); return; }
      if (pathname === '/api/issues/1/memories') hub.view.memories = hub.view.memories.filter((item) => ![...body.save, ...body.drop].includes(item.id));
      if (pathname.startsWith('/api/tidies/')) hub.view.tidies = [];
      send(200, { ok: true });
      return;
    }
    if (pathname === '/api/issues/1') { send(200, hub.view); return; }
    if (pathname === '/api/issues/1/changes') { send(200, { files: [] }); return; }
    if (pathname.startsWith('/api/')) { send(200, []); return; }
    files(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, { url: `http://127.0.0.1:${server.address().port}/#/issue/1`, close: () => { server.closeAllConnections(); server.close(); } });
}

// ── 눌러 보기 ── 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 1100, false], ['좁은 창', 390, 844, true]];
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-memory-cards-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    const ends = await Promise.allSettled(SCREENS.map(async (screen, index) => {
      const hub = await fakeHub(dist);
      let browser = null;
      try { browser = await openBrowser(path.join(base, `edge-${index}`)); await walk(hub, browser, folder, ...screen); } finally { await browser?.close(); hub.close(); }
    }));
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally {
    // 브라우저가 늦게 꺼져 파일을 쥐고 있을 수 있다. 오래 붙들려 앞의 실패를 가리지 않게 10초까지만 다시 지운다
    await until(() => { try { fs.rmSync(base, { recursive: true, force: true }); return true; } catch { return false; } }, `임시 폴더 지우기: ${base}`, 10_000).catch((error) => console.error(error.message));
  }
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  const find = (key) => `document.querySelector('[data-todo="${key}"]')`;
  const MEMORY = find('memory:1');
  const TIDYING = find('tidy:7');
  const wait = (code, what) => until(() => browser.run(code), `${label}: ${what}`, 8000).catch(async (error) => { throw new Error(`${error.message}\n--- 화면 ---\n${await browser.text()}\n--- 오류 ---\n${browser.errors.join('\n')}`); });
  const has = (card, words) => wait(`(${card}?.innerText ?? '').includes(${JSON.stringify(words)})`, words);
  const shot = async (card, name) => { await browser.run(`${card}.scrollIntoView({ block: 'start' })`); await sleep(300); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const spills = (card) => browser.run(`(() => { const edge = ${card}.querySelector('.box').getBoundingClientRect(); return [...${card}.querySelectorAll('.box *')].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 1 && (box.right > edge.right + 1 || box.left < edge.left - 1); }).map((item) => item.className + ' ' + item.innerText?.slice(0, 40)); })()`);
  // 이름(aria-label)이 맞는 것의 한가운데를 진짜 마우스처럼 누른다
  const pressAt = async (code, what) => {
    const at = await until(() => browser.run(`(() => { const it = ${code}; if (!it || it.getAttribute('aria-disabled') === 'true' || it.disabled) return null; it.scrollIntoView({ block: 'center' }); const box = it.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`), `${label}: 누를 것 ${what}`, 8000);
    for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const press = (name) => pressAt(`document.querySelector('[aria-label="${name}"]')`, name);
  const tick = (no) => pressAt(`${TIDYING}.querySelectorAll('input[type=checkbox]')[${no - 1}]`, `${no}번 묶음`);
  const key = async (name, code, more = {}) => { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: name, code: name === ' ' ? 'Space' : name, windowsVirtualKeyCode: code, ...(type === 'keyDown' && more) }); };
  const type = async (words) => { await browser.run(`document.activeElement.select()`); await browser.send('Input.insertText', { text: words }); };
  const area = `${MEMORY}?.querySelector('textarea')`;
  const blocked = (card, name) => browser.run(`(() => { const it = [...${card}.querySelectorAll('button')].find((item) => item.innerText.trim() === '${name}'); return it.disabled || it.getAttribute('aria-disabled') === 'true'; })()`);
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await browser.open(hub.url);

  // 쓸모가 먼저 보이고 근거는 눌러야 보인다
  await has(MEMORY, '모양이 달라지지 않습니다'); await has(MEMORY, '비슷한 일을 할 때 참고합니다'); await has(MEMORY, '앞으로 이 담당이 늘 지킵니다');
  assert.doesNotMatch(await browser.run(`${MEMORY}.innerText`), /format\.js/);
  await shot(MEMORY, '1-기억 제안');
  await browser.press('근거 2개'); await has(MEMORY, 'web/src/format.js: priceOf');
  assert.deepEqual(await spills(MEMORY), []); await shot(MEMORY, '2-근거를 펼침');

  // 고치기: 칸으로 초점이 가고, Enter 로 저장되지 않으며, Escape 로 닫으면 '고치기' 로 돌아온다
  await press('1번 고치기');
  await wait(`document.activeElement === ${area}`, '칸에 초점');
  await key('Enter', 13, { text: '\r' });
  assert.equal(await browser.run(`${area}.value`), FIRST);
  await key('Escape', 27);
  await wait("document.activeElement.getAttribute('aria-label') === '1번 고치기'", '고치기 단추로 돌아온 초점');
  await key('Enter', 13, { text: '\r' }); // 키보드로 다시 연다
  await wait(`document.activeElement === ${area}`, '칸에 초점');
  await type('가'.repeat(205)); await has(MEMORY, '지금 205자입니다');
  assert.equal(await blocked(MEMORY, '모두 기억하기'), true);
  assert.deepEqual(await spills(MEMORY), []); await shot(MEMORY, '3-너무 긴 글');
  await type('금액은 쉼표를 넣어 원 단위로 적는다');
  await wait(`!${MEMORY}.innerText.includes('205자')`, '알림이 사라짐');
  await shot(MEMORY, '4-고치는 중');

  // 대화가 새로 그려지거나 화면을 다시 열어도 쓰던 글이 남는다
  hub.view.messages.push({ id: 3, sender: 'owner', text: '한마디 더 합니다.', at: Date.now(), files: [], result: null });
  hub.changed();
  await browser.shows('한마디 더 합니다.');
  assert.deepEqual(await browser.run(`[${area}.value, document.activeElement === ${area}]`), ['금액은 쉼표를 넣어 원 단위로 적는다', true]);
  await browser.open('about:blank'); await browser.open(hub.url);
  await wait(`${area}?.value === '금액은 쉼표를 넣어 원 단위로 적는다'`, '다시 연 뒤의 쓰던 글');
  assert.equal(await browser.run(`document.activeElement === ${area}`), false, '다시 열 때는 초점을 빼앗지 않는다');

  // 거부되면 쓰던 글이 남는다
  hub.refuse = '줄 번호는 기억에 저장할 수 없습니다';
  await browser.press('모두 기억하기'); await browser.shows(hub.refuse);
  assert.equal(await browser.run(`${area}.value`), '금액은 쉼표를 넣어 원 단위로 적는다');
  hub.refuse = null;
  // 하나만 버려도 다른 줄에 쓰던 글은 그대로고, 모두 기억하기에 고친 문장이 들어간다
  await press('2번 버리기');
  await wait(`!${MEMORY}.innerText.includes('cartTotal')`, '버린 것이 사라짐');
  assert.equal(await browser.run(`${area}.value`), '금액은 쉼표를 넣어 원 단위로 적는다');
  await browser.press('모두 기억하기');
  await wait(`!${MEMORY}`, '카드가 사라짐');
  assert.deepEqual(hub.posts.slice(1), [
    ['/api/issues/1/memories', { save: [], drop: [12], edits: {} }],
    ['/api/issues/1/memories', { save: [11, 13], drop: [], edits: { 11: '금액은 쉼표를 넣어 원 단위로 적는다' } }],
  ]);
  assert.equal(await browser.run('localStorage.getItem("pgah:memory-edits:1")'), null);

  // 보던 문제에 머물고, 이 문제에 남은 정리안의 첫 단추로 초점이 간다
  assert.equal(await browser.run('location.hash'), '#/issue/1');
  await wait(`document.activeElement === ${TIDYING}.querySelector('[data-first]')`, '정리하기에 초점');

  await has(TIDYING, '12개를 8개로'); await has(TIDYING, '4개를 하나로 합칩니다');
  assert.deepEqual(await spills(TIDYING), []); await shot(TIDYING, '5-정리안');
  await tick(1); await has(TIDYING, '12개를 11개로'); await has(TIDYING, '3묶음 중 2묶음');
  await browser.run(`${TIDYING}.querySelectorAll('input[type=checkbox]')[1].focus()`);
  await key(' ', 32, { text: ' ' }); await has(TIDYING, '3묶음 중 1묶음'); // 키보드로도 뺀다
  await tick(3); await has(TIDYING, '정리할 것을 골라 주세요');
  assert.equal(await blocked(TIDYING, '정리하기'), true);
  await shot(TIDYING, '6-하나도 안 고름');
  await tick(1); await has(TIDYING, '12개를 9개로');
  await tick(3); await has(TIDYING, '12개를 8개로');
  await browser.press('근거 1개'); await has(TIDYING, 'aaaa');
  assert.deepEqual(await spills(TIDYING), []); await shot(TIDYING, '7-둘만 고름');
  await browser.press('정리하기');
  await wait(`!${TIDYING}`, '정리안이 사라짐');
  assert.deepEqual(hub.posts.at(-1), ['/api/tidies/7', { approve: true, changes: [0, 2] }]);
  assert.equal(await browser.run('location.hash'), '#/issue/1');

  // 묶음이 없는 응답
  const { changes: _, ...old } = structuredClone(TIDY);
  hub.view.tidies = [{ ...old, id: 8 }]; hub.changed();
  await has(find('tidy:8'), '12개를 8개로'); await shot(find('tidy:8'), '8-묶음 없는 응답');
  await browser.press('정리하기');
  await wait(`!${find('tidy:8')}`, '정리안이 사라짐');
  assert.deepEqual(hub.posts.at(-1), ['/api/tidies/8', { approve: true }]);
  assert.deepEqual(browser.errors, []);
}
