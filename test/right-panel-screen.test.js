// 오른쪽 패널과 배정 창: 못 읽은 까닭과 '다시 읽기', 실패한 배정의 '다시 시도'. npm test 에서는 브라우저 없이 그려 경우마다의 글과 단추를 본다.
// 화면까지 보려면: node test/right-panel-screen.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다. AI 는 돌지 않는다.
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
const WHY = '서버 오류가 났습니다';
const REFUSED = '위의 배정 #2 이 끝났습니다. 그쪽을 다시 시도하세요';
const node = (id, parentId, name, more = {}) => ({ id, parentId, role: parentId ? 'worker' : 'owner', name, goal: parentId ? `${name}의 일` : null, status: 'accepted', statusLabel: '완료', mark: 'ok', hold: null, line: '끝남', blocker: null, since: null, stall: null, resetsAt: null, spent: null, paid: null, provider: 'claude', level: null, canStop: false, canRetry: false, ...more });
const FAILED = { status: 'failed', statusLabel: '실패', mark: 'fail', line: '오류로 멈춤', canRetry: true };
const RUNNING = { status: 'running', statusLabel: '작업 중', mark: 'run', line: '파일 읽는 중', canStop: true, canRetry: false };
const detail = (item, more = {}) => ({ ...item, roleLabel: '작업자', context: null, paths: ['web/src'], readOnly: false, checks: [], model: null, sendBacks: 0, reason: item.canRetry ? '연결이 끊겼습니다' : null, rules: [], card: item.parentId ? null : { level: null, request: '가게 화면을 고쳐 주세요', repro: null }, reports: [], open: [], ...more });
const file = (name) => ({ path: name, state: null, kind: 'edited', added: 3, removed: 1, by: [] });
const LINE = { id: 1, at: Date.now(), who: '화면', act: '명령', target: 'npm test', failed: false, output: null };

// ── 브라우저 없이 그리기 ── 단추와 창은 가짜로 바꿔 받은 값을 모은다. 서버에 보내고 알리는 것(store, toasts)은 진짜를 쓴다
const { fetch: realFetch } = globalThis;
const server = { posts: [], refuse: null };
let vite;
let org;
let panel;
let toasts;
let buttons = [];
before(async () => {
  const fakes = {
    '@astryxdesign/core/Button': 'export const Button = (props) => { globalThis.panelButtons.push(props); return null; };',
    '@astryxdesign/core/Dialog': "import { createElement } from 'react'; export const Dialog = ({ children }) => createElement('dialog', null, children); export const DialogHeader = ({ title, subtitle }) => createElement('h2', null, title, ' ', subtitle);",
    '@astryxdesign/core/TabList': "import { createElement } from 'react'; export const TabList = ({ children }) => createElement('nav', null, children); export const Tab = ({ label }) => createElement('i', null, label);",
    './route.js': 'export const go = () => {}; export const issuePath = () => ""; export const useRoute = () => ({}); export const currentRoute = () => ({});',
  };
  const root = path.join(ROOT, 'web');
  // 여기서 보지 않는 Astryx 부품은 화면이 부르는 이름만 있는 빈 것으로 바꾼다. 모두 진짜로 읽으면 1분이 넘는다
  const names = {};
  for (const name of fs.readdirSync(path.join(root, 'src')).filter((item) => item.endsWith('.jsx'))) {
    for (const [, list, from] of fs.readFileSync(path.join(root, 'src', name), 'utf8').matchAll(/import \{([^}]+)\} from '(@astryxdesign\/[^']+)'/g)) for (const item of list.split(',')) (names[from] ??= new Set()).add(item.trim().split(' as ')[0]);
  }
  for (const [from, own] of Object.entries(names)) fakes[from] ??= [...own].filter(Boolean).map((name) => `export const ${name} = () => null;`).join('\n');
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: path.join(os.tmpdir(), 'pgah-vite-panel-test'), logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  org = await vite.ssrLoadModule('/src/Org.jsx');
  panel = await vite.ssrLoadModule('/src/RightPanel.jsx');
  ({ toasts } = await vite.ssrLoadModule('/src/toasts.js'));
  globalThis.fetch = async (url, options = {}) => {
    const { method } = options;
    if (!String(url).startsWith('/api/')) return realFetch(url, options); // 브라우저를 켜는 쪽(browser.js)이 쓴다
    if (method !== 'POST') return Response.json({});
    server.posts.push(url);
    return server.refuse ? Response.json({ error: server.refuse }, { status: 409 }) : Response.json({ ok: true });
  };
}, { timeout: 180_000 }); // PC 가 붐비면 화면 코드를 읽는 데만 30초가 넘는다
after(async () => { globalThis.fetch = realFetch; delete globalThis.panelButtons; await vite?.close(); });
beforeEach(() => { server.posts = []; server.refuse = null; });

function draw(type, props) {
  buttons = []; globalThis.panelButtons = buttons;
  const html = renderToStaticMarkup(createElement(type, props));
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim(), labels: buttons.map((item) => item.label) };
}
const read = (more = {}) => ({ data: undefined, error: null, busy: false, onReload: () => {}, ...more });
const files = (more) => draw(panel.FileList, { issueId: 1, read: read(more) });

test('읽은 답의 차례: 늦게 온 앞의 답은 버리고, 새로 읽기만 실패하면 앞의 내용을 남긴다', () => {
  const { received, UNASKED } = org;
  const ask = (order, more) => ({ route: '/a', order, again: 0, ...more });
  const second = received(UNASKED, ask(2, { data: '새것' }));
  assert.equal(received(second, ask(1, { data: '옛것' })), second);
  assert.equal(received(second, ask(1, { error: WHY })), second);
  const failed = received(second, ask(3, { error: WHY }));
  assert.deepEqual([failed.data, failed.error], ['새것', WHY]);
  const fixed = received(failed, ask(4, { data: '고친 것' }));
  assert.deepEqual([fixed.data, fixed.error], ['고친 것', null]);
  assert.equal(received(second, ask(3, { route: '/b', error: WHY })).data, undefined, '다른 것의 내용은 남기지 않는다');
});

test('변경 파일: 읽는 중, 없음, 못 읽음을 가리고 앞에 읽은 파일은 남긴다', () => {
  assert.equal(files().text, '읽는 중');
  assert.equal(files({ data: { files: [] } }).text, '아직 바뀐 파일이 없습니다');
  const lost = files({ error: WHY });
  assert.equal(lost.text, `변경 파일을 읽지 못했습니다: ${WHY} 다시 읽기`);
  assert.match(lost.html, /role="alert"/);
  assert.doesNotMatch(files({ data: { files: [] }, error: WHY }).text, /없습니다|앞에 읽은/);
  assert.match(files({ data: { files: [file('src/cart.js')] }, error: WHY }).text, /읽지 못했습니다[^]*앞에 읽은 내용입니다[^]*다시 읽기[^]*cart\.js/);
});

test('다시 읽는 동안에는 읽는 중이라고 하고 또 부르지 않는다', () => {
  const { html, text } = files({ error: WHY, busy: true });
  assert.match(text, /읽는 중$/);
  assert.match(html, /aria-disabled="true"/);
});

test('진행 기록: 못 읽으면 기록이 없다고 하지 않고, 앞에 읽은 기록은 남긴다', () => {
  const log = (more) => draw(org.Log, { read: read(more) }).text;
  assert.equal(log(), '읽는 중');
  assert.match(log({ data: { items: [], more: false } }), /기록이 없습니다/);
  assert.equal(log({ error: WHY }), `진행 기록을 읽지 못했습니다: ${WHY} 다시 읽기`);
  assert.doesNotMatch(log({ data: { items: [], more: false }, error: WHY }), /기록이 없습니다/);
  assert.match(log({ data: { items: [LINE], more: false }, error: WHY }), /읽지 못했습니다[^]*npm test/);
});

const show = (item, more = {}) => draw(org.Detail, { id: item.id, item, task: read(), log: read(), tab: 'task', setTab() {}, onClose() { throw new Error('창이 저절로 닫힘'); }, ...more });
test('배정 창: 읽기 전에도 못 읽어도 열려 있고, 이름과 까닭과 다시 읽기를 보인다', () => {
  const item = node(3, 1, '화면');
  assert.equal(show(item).text, '화면 배정 #3 읽는 중');
  assert.equal(show(item, { task: read({ error: WHY }) }).text, `화면 배정 #3 배정을 읽지 못했습니다: ${WHY} 다시 읽기`);
  assert.match(show(item, { task: read({ data: detail(item), error: WHY }) }).text, /읽지 못했습니다[^]*앞에 읽은 내용입니다[^]*맡은 일 화면의 일/);
  assert.match(show(item, { task: read({ data: detail(item) }), tab: 'log', log: read({ error: WHY }) }).text, /진행 기록을 읽지 못했습니다/);
  assert.doesNotMatch(show(item, { task: read({ data: detail(item) }) }).text, /읽지 못했습니다|읽는 중/);
});

const tree = (...assignments) => draw(org.Org, { view: { cloud: null, rootId: 1, assignments }, onDetail() {} });
test('다시 시도는 서버가 canRetry 를 준 배정에만, 오너에게도 보인다', () => {
  assert.deepEqual(tree(node(1, null, '오너', FAILED), node(2, 1, '화면', RUNNING), node(3, 1, '서버')).labels, ['다시 시도', '중단']);
  assert.deepEqual(tree(node(1, null, '오너'), node(2, 1, '화면', FAILED)).labels, ['다시 시도']);
  assert.deepEqual(tree(node(1, null, '오너'), node(2, 1, '화면', { ...FAILED, canRetry: false })).labels, [], '실패했어도 서버가 안 된다고 하면 보이지 않는다');
  assert.deepEqual(show(node(3, 1, '화면', FAILED)).labels, ['다시 시도'], '배정 창');
  assert.deepEqual(show(node(3, 1, '화면')).labels, []);
});

test('다시 시도를 잇달아 눌러도 한 번만 보내고, 끝나면 다시 누를 수 있다', async () => {
  tree(node(1, null, '오너', FAILED));
  await Promise.all([buttons[0].onClick(), buttons[0].onClick()]);
  assert.deepEqual(server.posts, ['/api/assignments/1/retry']);
  await buttons[0].onClick();
  assert.equal(server.posts.length, 2);
});

test('서버가 다시 시도를 거절하면 그 까닭을 알린다', async () => {
  server.refuse = REFUSED;
  tree(node(1, null, '오너'), node(2, 1, '화면', FAILED));
  await buttons[0].onClick();
  assert.deepEqual(toasts.get().map(({ text, tone }) => [text, tone]), [[REFUSED, 'error']]);
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창과 휴대폰 크기에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 허브 ──
async function fakeHub(dist) {
  const all = [node(1, null, '오너', FAILED), node(2, 1, '대화화면 담당', { ...RUNNING, role: 'lead' }), node(3, 2, '작업자 하나', { ...FAILED, goal: '장바구니의 합계가 할인한 값을 쓰도록 고치고 시험을 더한다' }), node(4, 2, '작업자 둘')];
  const hub = { all, files: [file('src/cart.js')], items: [LINE], broken: new Set(), slow: null, refuse: null, posts: [], reads: 0 };
  const state = {
    projects: [{ id: 1, name: '가게', path: 'C:\\work\\shop', isHub: false, moving: 0, missing: false, codegraph: false }], removed: [], agents: [], tools: [], issues: [], todos: [], models: [], usage: [], limits: [], guard: null,
    roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} },
    logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
  };
  const view = () => ({
    issue: { id: 1, projectId: 1, title: '장바구니 합계', status: 'open', mergedInto: null, level: null, models: {}, heldAt: null, closedAt: null, spent: null, paid: null }, cloud: null, mark: 'run', progress: '작업', why: null, blocker: null, step: 2, skipped: [], todos: [], assignments: hub.all, rootId: 1, canStop: true,
    messages: [{ id: 1, sender: 'user', text: '합계를 고쳐 주세요', at: Date.now(), kind: null, files: [], into: null, fromIssue: null, approval: null, result: null }], logs: [], questions: [], memories: [], tidies: [], approvals: [], fileCount: hub.files.length, cost: null,
  });
  const pages = pageServer({ dir: dist });
  const live = new Set();
  const web = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); live.add(response); return; }
    if (pathname === '/api/state') { send(200, state); return; }
    if (pathname === '/api/issues/1') { send(200, view()); return; }
    const [, id, what] = /^\/api\/assignments\/(\d+)(?:\/(\w+))?$/.exec(pathname) ?? [];
    if (request.method === 'POST') {
      hub.posts.push(pathname);
      await sleep(150);
      if (hub.refuse) { send(409, { error: hub.refuse }); return; }
      if (what === 'retry') hub.change(Number(id), RUNNING);
      send(200, { ok: true });
      return;
    }
    if (hub.broken.has(pathname)) { await sleep(150); send(500, { error: WHY }); return; }
    if (pathname === '/api/issues/1/changes') { hub.reads += 1; const value = { files: hub.files }; const { slow } = hub; hub.slow = null; if (slow) await slow; send(200, value); return; }
    if (what === 'log') { send(200, { items: hub.items, more: false }); return; }
    if (id) { send(200, detail(hub.all.find((item) => item.id === Number(id)))); return; }
    if (pathname.startsWith('/api/')) { send(200, []); return; }
    pages(pathname, response, null);
  });
  await new Promise((resolve) => { web.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, {
    change: (at, more) => { hub.all = hub.all.map((item) => (item.id === at ? { ...item, ...more } : item)); },
    tell: () => { for (const one of live) one.write('event: change\ndata: {"issues":[1]}\n\n'); },
    url: `http://127.0.0.1:${web.address().port}/#/issue/1`, close: () => { web.closeAllConnections(); web.close(); },
  });
}

// ── 눌러 보기 ── 넓은 창과 휴대폰은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 900, false], ['휴대폰', 390, 844, true]];
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-right-panel-'));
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
    // 붐비면 브라우저가 늦게 꺼져 폴더를 쥐고 있을 수 있다. 그것이 화면에서 찾은 오류를 덮지 않게 한다
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (error) { console.log(`임시 폴더를 지우지 못함: ${base} (${error.code})`); }
  }
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  const PANEL = 'aside.right';
  const WINDOW = 'dialog[open]';
  const text = (where) => browser.run(`document.querySelector('${where}')?.innerText ?? ''`);
  const fail = async (error) => { throw new Error(`${label}: ${error.message}\n--- 화면 ---\n${await browser.text()}\n--- 화면 오류 ---\n${browser.errors.join('\n')}`); };
  const has = (where, words) => until(async () => (await text(where)).includes(words), `${where} 에 '${words}'`, 8000).catch(fail);
  const gone = (where, words) => until(async () => !(await text(where)).includes(words), `${where} 에서 '${words}' 사라짐`, 8000).catch(fail);
  const shot = async (name) => { await sleep(350); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const spills = (where) => browser.run(`(() => { const own = document.querySelector('${where}'); const edge = own.getBoundingClientRect(); return [...own.querySelectorAll('*')].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 1 && (box.right > edge.right + 1 || box.left < edge.left - 1); }).map((item) => item.className + ' ' + item.innerText?.slice(0, 40)); })()`);
  // where 안에서 글이 맞는 단추의 자리와 크기. 가려져 있으면 null
  const spot = (where, words) => browser.run(`(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(where)} + ' button')].find((item) => item.innerText.trim() === ${JSON.stringify(words)});
    if (!button) return null;
    button.scrollIntoView({ block: 'nearest' });
    const box = button.getBoundingClientRect(); const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, height: box.height };
    return button.contains(document.elementFromPoint(at.x, at.y)) ? at : null;
  })()`);
  const click = async ({ x, y }, clickCount = 1) => { for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount }); };
  const press = async (where, words) => { const at = await until(() => spot(where, words), `누를 수 있는 단추: ${where} ${words}`, 8000).catch(fail); await click(at); return at; };
  const openTab = async (where, words) => { const at = `[...document.querySelectorAll('${where} button, ${where} [role=tab]')].find((item) => item.innerText.includes('${words}'))`; await until(() => browser.run(`Boolean(${at})`), `탭: ${words}`, 8000).catch(fail); await browser.run(`${at}.click()`); };
  const NODE = (id) => `${PANEL} .node[data-at="${id}"]`;
  // 조직도의 줄에는 번호표가 없어, 보이는 '배정 #번호' 로 찾아 표시해 둔다
  const mark = () => browser.run(`for (const item of document.querySelectorAll('${PANEL} .node')) item.dataset.at = item.querySelector('.no').innerText.replace(/\\D/g, '')`);

  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await browser.open('about:blank'); await browser.open(hub.url);
  if (mobile) await browser.press('조직도 · 파일 1');

  // 조직도
  await has(PANEL, '작업자 하나'); await mark();
  assert.deepEqual(await browser.run(`[...document.querySelectorAll('${PANEL} .halt')].map((item) => item.closest('.node').dataset.at + item.innerText.trim())`), ['1다시 시도', '2중단', '3다시 시도']);
  assert.deepEqual(await spills(PANEL), []); await shot('1-조직도');
  hub.refuse = REFUSED;
  await press(NODE(3), '다시 시도');
  await browser.shows(REFUSED); await shot('2-다시 시도 거절');
  await until(() => spot(NODE(3), '다시 시도'), '거절된 뒤 다시 누를 수 있음', 8000).catch(fail);
  await browser.press('닫기');
  hub.refuse = null; hub.posts = [];
  const at = await press(NODE(3), '다시 시도');
  if (mobile) assert.ok(at.height >= 40, `손가락으로 누를 크기: ${at.height}`);
  await click(at, 2);
  await until(() => spot(NODE(3), '중단'), '다시 돌기 시작함', 8000).catch(fail);
  await click(at, 3); // 그 자리에 새로 뜬 '중단' 에 닿는다
  await sleep(400);
  assert.deepEqual(hub.posts, ['/api/assignments/3/retry']);
  await shot('3-다시 돎');
  await sleep(500);
  await press(NODE(3), '중단');
  await until(() => hub.posts.length === 2, '중단도 그대로 됨', 8000);
  assert.equal(hub.posts[1], '/api/assignments/3/stop');

  // 변경 파일
  hub.broken.add('/api/issues/1/changes');
  await openTab(PANEL, '변경 파일');
  await has(PANEL, `변경 파일을 읽지 못했습니다: ${WHY}`);
  assert.doesNotMatch(await text(PANEL), /바뀐 파일이 없습니다/);
  assert.deepEqual(await spills(PANEL), []); await shot('4-변경 파일 못 읽음');
  await press(PANEL, '다시 읽기');
  await until(() => spot(PANEL, '다시 읽기'), '또 실패하면 다시 누를 수 있음', 8000).catch(fail);
  hub.broken.clear();
  await press(PANEL, '다시 읽기');
  await has(PANEL, 'cart.js'); await gone(PANEL, '읽지 못했습니다');
  hub.broken.add('/api/issues/1/changes');
  hub.change(4, { status: 'reported' }); hub.tell();
  await has(PANEL, '앞에 읽은 내용입니다'); await has(PANEL, 'cart.js'); await shot('5-새로 읽기만 실패');
  hub.broken.clear();
  // 앞 요청의 답이 늦게 와도 새 답을 덮지 않는다
  let release; hub.slow = new Promise((resolve) => { release = resolve; });
  const { reads } = hub;
  hub.change(4, { status: 'accepted' }); hub.tell();
  await until(() => hub.reads === reads + 1, '앞 요청', 8000);
  hub.files = [file('src/cart.js'), file('src/price.js')]; hub.tell();
  await has(PANEL, 'price.js');
  release(); await sleep(400);
  await has(PANEL, 'price.js');

  // 배정 창
  await openTab(PANEL, '조직도');
  await has(PANEL, '작업자 하나'); await mark();
  hub.change(3, FAILED); hub.tell();
  await until(() => spot(NODE(3), '다시 시도'), '다시 실패함', 8000).catch(fail);
  hub.broken.add('/api/assignments/3');
  await browser.run(`document.querySelector('${NODE(3)} .open').click()`);
  await has(WINDOW, `배정을 읽지 못했습니다: ${WHY}`); await sleep(500);
  await has(WINDOW, '작업자 하나'); // 저절로 닫히지 않는다
  await shot('6-배정 못 읽음');
  hub.broken.clear(); hub.broken.add('/api/assignments/3/log');
  await press(WINDOW, '다시 읽기');
  await has(WINDOW, '장바구니의 합계가'); await gone(WINDOW, '읽지 못했습니다');
  await openTab(WINDOW, '진행 기록');
  await has(WINDOW, `진행 기록을 읽지 못했습니다: ${WHY}`); await shot('7-진행 기록 못 읽음');
  hub.broken.clear();
  await press(WINDOW, '다시 읽기');
  await has(WINDOW, 'npm test'); await gone(WINDOW, '읽지 못했습니다');
  hub.refuse = REFUSED; hub.posts = [];
  await press(WINDOW, '다시 시도');
  await has(WINDOW, `다시 시도하지 못했습니다: ${REFUSED}`);
  assert.deepEqual(await spills(WINDOW), []); await shot('8-창에서 거절');
  hub.refuse = null;
  await press(WINDOW, '다시 시도');
  await gone(WINDOW, '다시 시도');
  assert.deepEqual(hub.posts, ['/api/assignments/3/retry', '/api/assignments/3/retry']);
  assert.deepEqual(browser.errors, []);
}
