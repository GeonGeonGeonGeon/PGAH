// 왼쪽 검색의 결과, 프로젝트 제거 전에 묻기, 홈의 보류와 접기. npm test 에서는 브라우저 없이 화면 조각을 그려 글을 보고, 누를 것은 그 함수를 직접 부른다.
// 화면까지 보려면: node test/list-home-screen.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다.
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
const DAY = 24 * 60 * 60_000;
const noon = new Date().setHours(12, 0, 0, 0); // 자정 가까이에 돌려도 '오늘' 이 바뀌지 않게 한다
const issue = (id, title, more = {}) => ({ id, projectId: 1, title, status: 'open', mark: 'run', progress: '작업', why: null, blocker: null, heldAt: null, updatedAt: noon, spent: null, paid: null, now: null, ...more });
const todo = (issueId, label) => ({ key: `memories:${issueId}`, issueId, kind: 'memories', label, text: '제안 1개', issue: `문제 ${issueId}`, at: noon });
// 7 과 8 은 진행 중, 9 는 응답대기, 5 는 완료한 뒤 기억 제안이 남은 것이라 issues 에 없다
const base = () => ({
  projects: [{ id: 1, name: '가게', path: 'C:\\work\\shop', isHub: false, moving: 2, missing: false, codegraph: false }, { id: 2, name: '창고', path: 'C:\\work\\store', isHub: false, moving: 0, missing: false, codegraph: false }], removed: [], agents: [], tools: [], models: [], usage: [], limits: [], guard: null,
  issues: [issue(7, '장바구니 고치기'), issue(8, '결제 고치기', { mark: 'wait', progress: '대기', why: '#7 을 기다림' }), issue(9, '창고 정리', { projectId: 2, mark: 'ask', progress: '응답대기' })],
  todos: [todo(9, '질문'), todo(5, '기억할 것')],
  roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} },
  logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
});
// 서버가 준 차례: 번호, 제목, 대화. 날짜는 일부러 뒤섞는다
const results = [
  issue(12, '오래된 문제', { status: 'done', mark: 'ok', progress: '완료', updatedAt: noon - 40 * DAY, found: { in: 'number', text: null } }),
  issue(7, '상자 12개 담기', { found: { in: 'title', text: null } }),
  issue(3, '그림 문제', { status: 'done', mark: 'ok', progress: '완료', updatedAt: noon - 40 * DAY, found: { in: 'message', text: `${'앞에 길게 쓴 말 '.repeat(4)}그림은 12장만 보여 주세요` } }),
  issue(9, '창고 정리', { projectId: 2, updatedAt: noon - DAY, found: { in: 'message', text: '12월까지 끝내 줘' } }),
];

// ── 브라우저 없이 그리기 ── 서버·주소·좁은 창은 가짜로 바꾸고, 만들어지는 조각의 받는 값(props)을 모아 누를 때의 함수를 부른다
const lab = { made: [] };
globalThis.listHome = lab;
const disk = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key) => disk.get(key) ?? null, setItem: (key, value) => disk.set(key, value), removeItem: (key) => disk.delete(key) } });
const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
const pages = {};
// 새로고침: 남기는 코드(stored.js)를 처음부터 다시 읽어 외우고 있던 값을 버린다. 브라우저에 남긴 값(disk)만 이어진다
let opened = 0;
async function reload() { opened += 1; lab.stored = await import(`../web/src/stored.js?opened=${opened}`); }
// 디자인 부품은 여기서 볼 것이 아니다. 모두 읽으면 바쁜 PC 에서 1분을 넘기므로 받은 이름(label)만 적는 것으로 바꾼다
const PARTS = { Resizable: ['ResizeHandle', 'useResizable'], SegmentedControl: ['SegmentedControl', 'SegmentedControlItem'], Selector: ['Selector'], TextInput: ['TextInput'], Spinner: ['Spinner'], Dialog: ['Dialog', 'DialogHeader'], AlertDialog: ['AlertDialog'], Button: ['Button'] };
before(async () => {
  const fakes = {
    ...Object.fromEntries(Object.entries(PARTS).map(([file, names]) => [`@astryxdesign/core/${file}`, names.map((name) => `export function ${name}({ label = null }) { return label; }`).join('\n')])),
    './store.js': 'const lab = globalThis.listHome; export const useHub = () => ({ state: lab.state, online: true }); export const current = () => ({ state: lab.state, issues: {} }); export const useIssue = () => null; export const act = async (work) => (await work()) ?? true;',
    './api.js': 'export const call = async (url, body) => { globalThis.listHome.calls.push([url, body]); return {}; };',
    './route.js': 'export const go = () => { throw new Error("화면을 옮기면 안 됩니다"); }; export const issuePath = (id) => `/issue/${id}`; export const useRoute = () => ({ view: "home" }); export const currentRoute = useRoute;',
    './narrow.js': 'export const useNarrow = () => globalThis.listHome.narrow; export const isTouch = useNarrow; export const usePanel = () => [false, () => {}]; export const closeDrawer = () => {};',
    './Composer.jsx': 'export const NEW = "new"; export const Composer = () => null; export const Main = ({ children }) => children;',
    './Trains.jsx': 'export const Loops = () => "고리 그림";',
    // 브라우저 없이 그릴 때는 useSyncExternalStore 를 쓸 수 없어, 읽고 남기는 것만 진짜를 쓴다. 여기에는 다른 창이 없어 지켜보기(watchStored)는 아무것도 하지 않는다
    './stored.js': 'export const savedStored = (...args) => globalThis.listHome.stored.savedStored(...args); export const saveStored = (...args) => globalThis.listHome.stored.saveStored(...args); export const showStored = (...args) => globalThis.listHome.stored.showStored(...args); export const watchStored = () => {}; export const readStored = (...args) => globalThis.listHome.stored.readStored(...args); export const writeStored = (...args) => globalThis.listHome.stored.writeStored(...args); export const useStored = (key, fallback) => [readStored(key, fallback), (next) => writeStored(key, typeof next === "function" ? next(readStored(key, fallback)) : next)];',
    './made.js': 'const { jsx } = globalThis.listHome; export const Fragment = jsx.Fragment; export const jsxDEV = (type, props, ...rest) => { globalThis.listHome.made.push({ type: type.name ?? type, props }); return jsx.jsxDEV(type, props, ...rest); };',
  };
  lab.jsx = await import('react/jsx-dev-runtime');
  // react 는 vite 가 거치지 않고 바로 읽어 resolveId 로 바꿀 수 없다. 조각을 만드는 자리의 이름을 바꿔 끼운다
  const JSX = /(['"])react\/jsx-dev-runtime\1/g;
  const fake = {
    name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null),
    transform: { order: 'post', handler: (code) => (code.search(JSX) < 0 ? null : { code: code.replace(JSX, '"./made.js"'), map: null }) },
  };
  const root = path.join(ROOT, 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  await reload(); // drafts.js 는 불러오는 순간에 남긴 글을 읽는다
  for (const name of ['Sidebar', 'Home', 'Projects']) Object.assign(pages, await vite.ssrLoadModule(`/src/${name}.jsx`));
}, { timeout: 60_000 });
after(async () => { delete globalThis.listHome; await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
beforeEach(async () => { disk.clear(); Object.assign(lab, { state: base(), calls: [], narrow: false, made: [] }); await reload(); });

const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
function draw(name, props = {}) {
  lab.made = [];
  const html = renderToStaticMarkup(createElement(pages[name], props));
  return { html, text: plain(html) };
}
const made = (type, fits = () => true) => lab.made.filter((item) => item.type === type && fits(item.props)).map((item) => item.props);
const rowsOf = (html) => [...html.matchAll(/<button[^>]*data-issue="(\d+)"[^>]*>(.*?)<\/button>/gs)].map(([, id, inside]) => ({ id: Number(id), html: inside, text: plain(inside) }));

// ── 검색 ──
test('검색: 서버가 준 차례 그대로, 날짜로 묶지 않고 보인다', () => {
  const { html } = draw('Items', { items: results, search: '12' });
  assert.deepEqual(rowsOf(html).map((row) => row.id), [12, 7, 3, 9]);
  assert.doesNotMatch(html, /class="group"/);
  const usual = draw('Items', { items: results });
  assert.deepEqual([...usual.html.matchAll(/class="group">([^<]+)/g)].map(([, name]) => name).slice(0, 2), ['그 이전', '오늘'], '검색하지 않을 때는 지금처럼 묶는다');
});

test('검색: 어디에서 찾았는지 도드라지고, 대화에서 찾았으면 그 말을 함께 보인다', () => {
  const [number, title, long, said] = rowsOf(draw('Items', { items: results, search: '12' }).html);
  assert.match(number.html, /<mark class="hit">#12<\/mark>/);
  assert.match(title.html, /상자 <mark class="hit">12<\/mark>개 담기/);
  assert.doesNotMatch(number.text + title.text, /대화/);
  assert.match(said.text, /대화 12 월까지 끝내 줘/);
  assert.match(long.text, /대화 ….{0,14}그림은 12 장만 보여 주세요/, '앞이 길면 줄여 찾은 말이 보이게 한다');
  assert.match(said.text, / · 창고 /, '어느 프로젝트인지도 보인다');
});

test('검색: found 가 없거나 비었거나, 찾은 말에 특수 글자가 있어도 깨지지 않는다', () => {
  const odd = [issue(1, '가 (나'), issue(2, '나', { found: null }), issue(3, '다', { found: { in: 'message', text: null } }), issue(4, '라', { found: { in: '새 종류', text: '모름' } }), issue(5, '마 (나', { found: { in: 'title' } }), issue(6, '바', { found: { in: 'message', text: '줄여진 말' } })];
  const rows = rowsOf(draw('Items', { items: odd, search: '(나' }).html);
  assert.equal(rows.length, 6);
  assert.match(rows[4].html, /마 <mark class="hit">\(나<\/mark>/);
  assert.match(rows[5].text, /대화 줄여진 말/);
  for (const row of rows.slice(0, 4)) assert.doesNotMatch(row.html, /class="(hit|found)"/);
  assert.doesNotMatch(draw('Items', { items: results }).html, /class="(hit|found)"/, '검색을 지운 직후에는 앞 결과의 표시가 남지 않는다');
});

test('검색: 없으면 번호·제목·대화에 모두 없다고 한다', () => {
  assert.equal(draw('Items', { items: [], search: '없는 말' }).text, "번호·제목·대화에 '없는 말' 이 든 문제가 없습니다");
  assert.equal(draw('Items', { items: [] }).text, '아직 문제가 없습니다');
});

// ── 제거 ──
for (const [id, name, label, words, stop] of [[1, '진행 중인 일이 있으면', '멈추고 제거', /진행 중인 문제 2개를 멈추고/, true], [2, '진행 중인 일이 없어도', '제거', /진행 중인 일은 없습니다/, false]]) {
  test(`제거: ${name} 먼저 묻고, 확인한 뒤에만 뺀다`, async () => {
    const project = lab.state.projects.find((item) => item.id === id);
    const ask = () => { pages.askRemove(project); draw('ProjectDialogs'); return made('AlertDialog')[0]; };
    const isOpen = () => { draw('ProjectDialogs'); return made('AlertDialog').length > 0; };
    assert.equal(isOpen(), false);
    const first = ask();
    assert.equal(first.title, `${project.name} 제거`);
    assert.equal(first.actionLabel, label);
    assert.match(first.description, words);
    assert.deepEqual(lab.calls, [], '묻는 동안에는 빼지 않는다');
    first.onOpenChange(false);
    assert.equal(isOpen(), false);
    assert.deepEqual(lab.calls, [], '그만두면 빼지 않는다');
    ask().onAction();
    await sleep(0);
    assert.deepEqual(lab.calls, [[`/projects/${id}/remove`, { stop }]]);
    assert.equal(isOpen(), false, '확인하면 창이 닫힌다');
  });
}

// ── 홈 ──
const press = (id, code, data = {}) => {
  globalThis.document = { querySelectorAll: () => [], activeElement: null };
  globalThis.requestAnimationFrame = () => {};
  made('div', (props) => props.className === 'home')[0].onKeyDown({ code, key: code, target: { dataset: { line: String(id), ...data } }, preventDefault() {} });
};
const lines = () => made('button', (props) => props['data-line']).map((props) => props['data-line']).sort((a, b) => a - b);

test('보류: 완료한 문제의 줄에서는 H 를 눌러도 요청을 보내지 않고, 열린 문제는 전처럼 보류한다', (t) => {
  t.after(() => { delete globalThis.document; delete globalThis.requestAnimationFrame; });
  draw('Home');
  press(5, 'KeyH');
  assert.deepEqual(lab.calls, []);
  press(9, 'KeyH'); press(7, 'KeyH'); press(8, 'KeyH', { held: '' });
  assert.deepEqual(lab.calls, [['/issues/9/hold', { held: true }], ['/issues/7/hold', { held: true }], ['/issues/8/hold', { held: false }]]);
});

test('보류: 완료한 문제의 줄에는 보류 단추가 없고, 보류할 줄이 없으면 H 안내도 없다', () => {
  assert.match(draw('Home').text, /Enter 열기 · H 보류/);
  lab.narrow = true;
  draw('Home');
  assert.deepEqual(made('Held', (props) => props.onPress).map((props) => props.children.props['data-line']).sort((a, b) => a - b), [7, 8, 9]);
  assert.equal(made('Button').length, 3);
  assert.ok(lines().includes(5), '줄은 그대로 있어 열 수 있다');
  Object.assign(lab, { narrow: false, state: { ...base(), todos: [todo(5, '기억할 것')] } });
  const { text } = draw('Home');
  assert.match(text, /Enter 열기/);
  assert.doesNotMatch(text, /H 보류/);
});

const title = (name) => made('button', (props) => props.className === 'fold-title' && [props.children].flat()[0] === name)[0];
const spread = () => ['순환선', '진행 중'].map((name) => title(name)['aria-expanded']);
test('접기: 처음에는 둘 다 펴 있고, 따로 접히며, 새로고침해도 남고, 다시 펼 수 있다', async () => {
  assert.match(draw('Home').text, /순환선 고리 그림 진행 중 도는 중 #7/);
  assert.deepEqual([spread(), lines()], [[true, true], [5, 7, 8, 9]]);

  title('순환선').onClick();
  assert.match(draw('Home').text, /순환선 프로젝트 2개 진행 중 도는 중 #7/);
  assert.equal(made('Loops').length, 0, '접으면 순환선을 화면에서 뺀다');
  assert.deepEqual(lines(), [5, 7, 8, 9], '진행 중은 그대로다');

  title('진행 중').onClick();
  await reload();
  assert.match(draw('Home').text, /순환선 프로젝트 2개 진행 중 2개$/);
  assert.deepEqual([spread(), lines()], [[false, false], [5, 9]], '접힌 줄은 위아래 키가 찾는 줄에서도 빠진다');

  title('순환선').onClick();
  await reload();
  assert.match(draw('Home').text, /고리 그림 진행 중 2개$/);
  title('진행 중').onClick();
  draw('Home');
  assert.deepEqual([spread(), lines()], [[true, true], [5, 7, 8, 9]]);
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창과 좁은 창에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 허브 ──
async function fakeHub(dist) {
  const hub = { state: base(), posts: [], trains: 0, streams: new Set() };
  const files = pageServer({ dir: dist });
  const server = http.createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1');
    const send = (value) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); hub.streams.add(response); return; }
    if (request.method === 'POST') { const chunks = []; for await (const chunk of request) chunks.push(chunk); hub.posts.push([pathname, JSON.parse(Buffer.concat(chunks))]); send({}); return; }
    if (pathname === '/api/state') { send(hub.state); return; }
    if (pathname === '/api/trains') { hub.trains += 1; send({ trains: [] }); return; }
    if (pathname === '/api/issues') { const words = searchParams.get('q'); send({ items: words === '12' ? results : words ? [] : hub.state.issues, more: false }); return; }
    if (pathname.startsWith('/api/')) { send([]); return; }
    files(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, {
    url: `http://127.0.0.1:${server.address().port}/#/`, close: () => { server.closeAllConnections(); server.close(); },
    change: () => { for (const stream of hub.streams) stream.write('event: change\ndata: {"issues":[]}\n\n'); },
  });
}

// ── 눌러 보기 ── 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 900, false], ['좁은 창', 390, 844, true]];
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-list-home-'));
  try {
    const dist = path.join(temp, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    const ends = await Promise.allSettled(SCREENS.map(async (screen, index) => {
      const hub = await fakeHub(dist);
      let browser = null;
      try { browser = await openBrowser(path.join(temp, `edge-${index}`)); await walk(hub, browser, folder, ...screen); } catch (error) { console.error(screen[0], error); throw error; } finally { await browser?.close(); hub.close(); }
    }));
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally {
    // 바쁜 PC 에서는 닫은 브라우저가 파일을 한참 붙들고 있다. 오래 매달리지 않고, 끝내 못 지우면 임시 폴더에 남긴다
    await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }).catch((error) => console.error(`임시 폴더를 지우지 못함: ${error.message}`));
  }
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  const { run } = browser;
  const shot = async (name) => { await sleep(300); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const wait = (code, what) => until(() => run(code), `${label}: ${what}`, 8000);
  const key = (name, code) => run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', code: '${code}', bubbles: true, cancelable: true }))`);
  const click = (at) => run(`document.querySelector(${JSON.stringify(at)}).click()`);
  const fold = (name) => run(`[...document.querySelectorAll('.fold-title')].find((item) => item.innerText.startsWith('${name}')).click()`);
  const seen = () => run("[...document.querySelectorAll('.home [data-line]')].map((item) => Number(item.dataset.line))");
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await browser.send('Emulation.setFocusEmulationEnabled', { enabled: true }); // 창 없이 띄우면 초점이 없는 창으로 쳐서 :focus 모양이 나오지 않을 때가 있다
  await browser.open(hub.url);

  // 보류
  await browser.shows('기억할 것'); await browser.shows('지금은 일이 없습니다. 위에서'); await shot('1-홈');
  await run("document.querySelector('.home [data-line=\"5\"]').focus()");
  await key('h', 'KeyH'); await sleep(200);
  assert.deepEqual(hub.posts, []);
  assert.deepEqual(await run("[...document.querySelectorAll('.held-line .card-line')].map((item) => item.dataset.line)"), mobile ? ['9', '7', '8'] : []);
  if (!mobile) {
    assert.deepEqual(await run("[document.hasFocus(), document.activeElement.dataset.line, getComputedStyle(document.querySelector('.can-hold')).display]"), [true, '5', 'none'], '완료한 줄에서는 H 안내가 없다');
    await key('ArrowUp', 'ArrowUp');
    assert.equal(await run('document.activeElement.dataset.line'), '9');
    assert.notEqual(await run("getComputedStyle(document.querySelector('.can-hold')).display"), 'none');
  }

  // 접기. 접은 동안에는 자료가 바뀌었다는 소식이 와도, 새로 열어도 기차를 읽지 않는다
  const first = hub.trains;
  hub.change(); await until(() => hub.trains > first, '펴 있으면 읽음', 8000);
  await fold('순환선'); await fold('진행 중');
  await browser.shows('프로젝트 2개');
  await sleep(500);
  const shut = hub.trains;
  hub.change(); await sleep(800);
  await browser.open('about:blank'); await browser.open(hub.url);
  await browser.shows('프로젝트 2개');
  hub.change(); await sleep(800);
  assert.equal(hub.trains, shut, '접은 동안 읽지 않음');
  assert.deepEqual(await seen(), [9, 5]); await shot('2-접음');
  await fold('순환선'); await until(() => hub.trains > shut, '펴면 다시 읽음', 8000);
  await fold('진행 중'); await wait("document.querySelectorAll('.home [data-line]').length === 4", '다시 폄');

  // 제거. 확인 창에서 그만두면 아무것도 보내지 않는다
  if (mobile) { await browser.press('목록'); await wait("Boolean(document.querySelector('.drawer .mini'))", '목록'); }
  const [gap, size] = await run("(() => { const [name, cross] = ['.head-row .line', '.head-row .mini'].map((at) => document.querySelector(at).getBoundingClientRect()); return [cross.left - name.right, cross.width]; })()");
  if (mobile) assert.ok(gap >= 8 && size >= 44, `이름과 × 사이 ${gap}, × 의 폭 ${size}`);
  await shot('3-목록');
  await click('[aria-label="창고 제거"]');
  await browser.shows('진행 중인 일은 없습니다'); await shot('4-제거 묻기');
  await browser.press('그만두기'); await wait("!document.querySelector('dialog[open]')", '창이 닫힘');
  assert.deepEqual(hub.posts, []);
  await click('[aria-label="가게 제거"]'); await browser.shows('진행 중인 문제 2개를 멈추고');
  await browser.press('멈추고 제거'); await browser.shows('프로젝트를 제거했습니다'); await browser.shows('되돌리기');
  assert.deepEqual(hub.posts, [['/api/projects/1/remove', { stop: true }]]);
  await browser.press('닫기');

  // 검색
  const type = async (words) => { await run("(() => { const input = document.querySelector('.side input'); input.focus(); input.select(); })()"); await browser.send('Input.insertText', { text: words }); };
  await type('12');
  await wait("document.querySelectorAll('.side .found').length === 2", '검색 결과');
  assert.deepEqual(await run("[...document.querySelectorAll('.side [data-issue]')].map((item) => Number(item.dataset.issue))"), [12, 7, 3, 9]);
  assert.deepEqual(await run("(() => { const edge = document.querySelector('.side').getBoundingClientRect(); return [...document.querySelectorAll('.side .hit')].filter((item) => { const box = item.getBoundingClientRect(); return !box.width || box.right > edge.right || box.bottom > item.closest('.t, .found').getBoundingClientRect().bottom + 2; }).map((item) => item.parentElement.innerText); })()"), [], '찾은 말이 잘리지 않는다');
  await shot('5-검색');
  await type('없는 말'); await browser.shows("번호·제목·대화에 '없는 말' 이 든 문제가 없습니다");
  assert.equal(await run('location.hash'), '#/');
  assert.deepEqual(browser.errors, []);
}
