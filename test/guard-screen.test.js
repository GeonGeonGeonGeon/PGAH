// 화면의 한 부분이 그리다 오류를 내도 그 부분만 막히는지(web/src/Guard.jsx).
// npm test 에서는 브라우저 없이, 진짜 App 과 Issue 를 작은 가짜 문서에 그리고 그 안의 부품만 일부러 오류를 내는 것으로 바꾼다.
// 화면까지 보려면: node test/guard-screen.test.js <화면을 남길 폴더>
// 진짜 부품을 그대로 쓰되 시킬 때만 오류를 내게 감싸 임시 폴더에 빌드하고(web/dist 는 그대로다), 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { act, createElement } from 'react';
import { build, createServer } from 'vite';
import { pageServer } from '../server/api/page.js';
import { openBrowser } from './browser.js';
import { sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const WEB = path.join(ROOT, 'web');
const [,, pictures] = process.argv;

// ── 일부러 내는 오류 ── cracks.set(['대화']) 하면 그 부품이 다음에 그릴 때 던진다. '대화 1' 처럼 번호를 붙이면 그 문제에서만 던진다
const CRACKS = `
import { useSyncExternalStore } from 'react';
let broken = [];
const listeners = new Set();
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
globalThis.cracks = { set(names) { broken = names; for (const listener of [...listeners]) listener(); } };
export function useCrack(name, id) { if (useSyncExternalStore(subscribe, () => broken.includes(name) || broken.includes(name + ' ' + id))) throw new Error('일부러 낸 오류 · ' + name); }`;
const REASON = '까닭: 일부러 낸 오류 · ';

// ── 브라우저 없이 ── React 가 쓰는 만큼만 흉내 낸 문서
class FakeNode extends EventTarget {
  constructor(type, name, text = '') { super(); Object.assign(this, { nodeType: type, nodeName: name, tagName: name, namespaceURI: 'http://www.w3.org/1999/xhtml', childNodes: [], parentNode: null, attributes: {}, style: { setProperty() {} }, scrollTop: 0, scrollHeight: 0, clientHeight: 0, offsetTop: 0, nodeValue: text, ownerDocument: globalThis.document }); }

  get firstChild() { return this.childNodes[0] ?? null; }

  get lastChild() { return this.childNodes.at(-1) ?? null; }

  get children() { return this.childNodes.filter((item) => item.nodeType === 1); }

  get dataset() { return Object.fromEntries(Object.entries(this.attributes).filter(([name]) => name.startsWith('data-')).map(([name, value]) => [name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), value])); }

  // 그리는 뿌리는 문서에 붙이지 않고 screen 에 적어 둔다
  get isConnected() { return this === screen?.own || Boolean(this.parentNode?.isConnected); }

  get data() { return this.nodeValue; }

  get textContent() { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((item) => item.textContent).join(''); }

  set textContent(text) { this.childNodes = []; if (text) this.appendChild(new FakeNode(3, '#text', text)); }

  appendChild(item) { return this.insertBefore(item, null); }

  insertBefore(item, next) {
    item.parentNode?.removeChild(item);
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, item);
    item.parentNode = this;
    return item;
  }

  removeChild(item) { this.childNodes.splice(this.childNodes.indexOf(item), 1); item.parentNode = null; return item; }

  setAttribute(name, value) { this.attributes[name] = String(value); }

  removeAttribute(name) { delete this.attributes[name]; }

  contains(item) { return item === this || this.all().includes(item); }

  // 자리를 셈하지 않는 문서라 모두 0 이다
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }

  all() { return this.childNodes.flatMap((item) => [item, ...item.all()]); }

  querySelectorAll() { return []; }

  querySelector() { return null; }
}
const html = (node) => (node.nodeType === 3 ? node.nodeValue : `<${node.tagName}${Object.entries(node.attributes).map(([name, value]) => ` ${name}="${value}"`).join('')}>${node.childNodes.map(html).join('')}</${node.tagName}>`);

// 부품의 가짜. 그 이름의 글만 그린다
const part = (name, title = name) => `export function ${name}(props) { useCrack('${title}', props.view?.issue?.id); return createElement('p', null, '[${title}]'); }`;
const FAKES = {
  '@astryxdesign/core/Button': "export const Button = ({ label, onClick, 'aria-label': name }) => createElement('button', { 'aria-label': name ?? label, onClick }, label);",
  '@astryxdesign/core/IconButton': "export const IconButton = ({ label, onClick }) => { useCrack('바로 가기'); return createElement('button', { 'aria-label': label, onClick }); };",
  '@astryxdesign/core/Banner': 'export const Banner = () => null;',
  './api.js': 'export const call = async () => ({});',
  // App 이 가장 먼저 부르는 useHub 가 던지면 App 이 통째로 막힌다
  './store.js': "const state = globalThis.guardState; export const useHub = () => { useCrack('전체'); return { state, online: true }; }; export const useIssue = (id) => globalThis.guardViews[id]; export const act = (work) => work(); export const current = () => ({ state }); export const connect = () => {}; export const clearRestart = () => {}; export const loseRestart = () => {};",
  './Changes.jsx': part('Changes', '변경 파일 화면'), './FirstRun.jsx': part('FirstRun'), './Home.jsx': part('Home', '홈'), './MdReader.jsx': part('MdReader', 'MD 리더'), './Notifier.jsx': part('Notifier', '알림'), './Pair.jsx': part('Pair'), './Palette.jsx': part('Palette', '명령 찾기'),
  './Phone.jsx': part('Bar', '바로 가기'), './Projects.jsx': `${part('ProjectDialogs', '프로젝트 창')} export const openAdd = () => {}; export const useNewProject = () => [null, () => {}];`, './RestartBar.jsx': part('RestartBar', '재시작 막대'), './Settings.jsx': part('Settings', '설정'),
  './Sidebar.jsx': `${part('Sidebar', '목록')} export const moveInList = () => {};`, './Trains.jsx': part('Trains', '순환선'), './Updates.jsx': 'export const useUpdateNews = () => {};', './Usage.jsx': part('UsagePage', '사용량 화면'),
  './Cards.jsx': part('Cards', '답할 카드'), './CloudTask.jsx': `${part('CloudTask', '웹에서 하는 일')} ${part('CloudState', '진행 표시')}`, './Composer.jsx': `${part('Composer', '입력칸')} export const Main = ({ children }) => createElement('main', { className: 'main' }, children); export const focusInput = () => {};`,
  './MemoryCards.jsx': part('MemoryCards', '기억 카드'), './Messages.jsx': part('Messages', '대화'), './Org.jsx': part('AssignmentDialog', '배정 창'), './Rich.jsx': "import { createContext } from 'react'; export const Base = createContext(null);",
  './RightPanel.jsx': "export function RightPanel({ onDetail }) { useCrack('오른쪽 패널'); return createElement('button', { 'aria-label': '배정 보기', onClick: () => onDetail(7) }, '[오른쪽 패널]'); }",
};
const FAKE = '\0guard-fake:';
const fakes = { name: 'fakes', enforce: 'pre', resolveId: (id) => (id === 'virtual:cracks' || id in FAKES ? `${FAKE}${id}.js` : null), load: (id) => { if (!id.startsWith(FAKE)) return null; const name = id.slice(FAKE.length, -3); return name === 'virtual:cracks' ? CRACKS : `import { createElement } from 'react'; import { useCrack } from 'virtual:cracks'; ${FAKES[name]}`; } };

const issue = (id) => ({ issue: { id, projectId: 1, title: `문제 ${id}`, status: 'open', heldAt: null, models: null }, cloud: { state: 'running' }, mark: 'run', progress: '작업', why: null, blocker: null, step: 2, skipped: [], todos: [], assignments: [{ id: 7, status: 'running', mark: 'run' }], messages: [{ id: 1 }], questions: [], canStop: true, fileCount: 0 });
const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
let mods;
let createRoot;
let screen = null;
let isNarrow = false;
let reloads = 0;
const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
if (!pictures) before(async () => {
  vite = await createServer({ root: WEB, configFile: path.join(WEB, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fakes] });
  const page = new EventTarget();
  put('window', globalThis);
  for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent']) put(name, page[name].bind(page));
  put('location', { hash: '', reload: () => { reloads += 1; } });
  const stored = () => { const items = new Map(); return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value), removeItem: (key) => items.delete(key) }; };
  put('localStorage', stored()); put('sessionStorage', stored());
  put('matchMedia', (query) => ({ matches: query.includes('width') && isNarrow, addEventListener() {}, removeEventListener() {} }));
  // 크기나 내용이 바뀐 것을 알려 주지는 않는다
  for (const name of ['MutationObserver', 'ResizeObserver']) put(name, class { observe() {} disconnect() {} });
  put('requestAnimationFrame', (work) => setTimeout(() => work(performance.now()), 0));
  put('cancelAnimationFrame', (at) => clearTimeout(at));
  put('HTMLIFrameElement', class {});
  put('document', null);
  const doc = new FakeNode(9, '#document');
  Object.assign(doc, { defaultView: globalThis, activeElement: null, createElement: (name) => new FakeNode(1, name), createElementNS: (_, name) => new FakeNode(1, name), createTextNode: (text) => new FakeNode(3, '#text', text) });
  put('document', doc);
  put('IS_REACT_ACT_ENVIRONMENT', true);
  put('guardState', { roles: {}, projects: [{ id: 1, name: '가게', isHub: false }], issues: [], todos: [], usage: [], settings: { shortcuts: {} } });
  put('guardViews', { 1: issue(1), 2: issue(2) });
  ({ createRoot } = await import('react-dom/client'));
  const load = async (name) => vite.ssrLoadModule(`/src/${name}`);
  mods = { ...await load('App.jsx'), ...await load('Guard.jsx'), ...await load('actions.js'), ...await load('narrow.js') };
}, { timeout: 60_000 });
const surprises = [];
// 떠 있는 화면의 시계(setInterval)가 남으면 시험이 끝나지 않는다
afterEach(async () => { if (!mods) return; await mount(null); await crack(); mods.closeDrawer(); isNarrow = false; reloads = 0; assert.deepEqual(surprises.splice(0), []); });
after(async () => { await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const crack = (...names) => act(async () => globalThis.cracks.set(names));
const move = (hash) => act(async () => { location.hash = hash; dispatchEvent(new Event('hashchange')); });
async function mount(hash) {
  if (screen) { const { root } = screen; screen = null; await act(async () => root.unmount()); }
  if (hash === null) return;
  await move(hash);
  const own = new FakeNode(1, 'div');
  // 일부러 낸 것은 콘솔에 쏟지 않고, 다른 오류를 막았으면 시험이 잘못된 것이라 실패시킨다. 막지 못한 것은 그대로 던져진다
  const root = createRoot(own, { onCaughtError(error) { if (!error.message.startsWith('일부러 낸 오류')) surprises.push(error.stack); } });
  screen = { root, own };
  await act(async () => root.render(createElement(mods.Guard, { name: '화면', at: 'whole' }, createElement(mods.App))));
  assert.deepEqual(surprises, []);
}
const seen = () => html(screen.own);
const text = () => screen.own.textContent;
const alerts = () => screen.own.all().filter((item) => item.attributes.role === 'alert').map((item) => item.textContent);
const button = (name) => screen.own.all().find((item) => item.tagName === 'button' && item.attributes['aria-label'] === name);
async function click(name) {
  const found = button(name);
  assert.ok(found, `단추: ${name}\n${seen()}`);
  await act(async () => found[Object.keys(found).find((key) => key.startsWith('__reactProps$'))].onClick());
}
const unit = (name, run) => { if (!pictures) test(name, run); };

const AT_ISSUE = ['재시작 막대', '목록', '진행 표시', '대화', '웹에서 하는 일', '답할 카드', '기억 카드', '입력칸', '오른쪽 패널', '프로젝트 창', '알림'];

unit('정상일 때는 태그를 하나도 더하지 않는다', async () => {
  await mount('#/issue/1');
  for (const name of AT_ISSUE) assert.ok(text().includes(`[${name}]`), name);
  assert.doesNotMatch(seen(), /guard|오류가 났습니다/);
  const app = screen.own.all().find((item) => item.attributes.class?.startsWith('app '));
  assert.deepEqual(app.childNodes.map((item) => item.attributes.class ?? item.textContent), ['rail', '[목록]', 'main', '[오른쪽 패널]']);
  const chat = screen.own.all().find((item) => item.attributes.class === 'chat');
  assert.deepEqual(chat.childNodes.map((item) => item.textContent), ['[대화]', '[웹에서 하는 일]', '[답할 카드]', '[기억 카드]']);
});

for (const name of ['바로 가기', ...AT_ISSUE]) {
  unit(`${name}: 그 부분에만 안내가 보이고 나머지는 남으며, 다시 열기로 이어진다`, async () => {
    await mount('#/issue/1');
    const whole = seen();
    await crack(name);
    assert.equal(alerts().length, 1);
    assert.match(alerts()[0], new RegExp(`^${name}에 오류가 났습니다`));
    assert.ok(alerts()[0].includes(REASON + name), alerts()[0]);
    for (const other of AT_ISSUE) assert.equal(text().includes(`[${other}]`), other !== name, other);
    assert.ok(button('완료') && button('중단'), '완료와 중단은 언제나 쓸 수 있다');

    await click(`${name} 다시 열기`); // 아직 고장이면 다시 안내가 보인다
    assert.equal(alerts().length, 1);
    await crack();
    assert.equal(alerts().length, 1, '누르기 전에는 안내가 남는다');
    await click(`${name} 다시 열기`);
    assert.equal(seen(), whole);
    await crack(name); // 풀린 뒤에 또 나도 막는다
    assert.equal(alerts().length, 1);
  });
}

unit('여러 부분이 함께 고장 나도 저마다 막히고 하나씩 열린다', async () => {
  await mount('#/issue/1');
  await crack('대화', '오른쪽 패널');
  assert.equal(alerts().length, 2);
  assert.ok(text().includes('[입력칸]'));
  await crack('오른쪽 패널');
  await click('대화 다시 열기');
  assert.ok(text().includes('[대화]'));
  assert.equal(alerts().length, 1);
});

for (const [hash, name] of [['#/', '홈'], ['#/issue/1/changes', '변경 파일 화면'], ['#/md', 'MD 리더'], ['#/trains', '순환선'], ['#/usage', '사용량 화면'], ['#/settings', '설정']]) {
  unit(`가운데 ${name}: 막대와 알림이 남고, 다른 화면으로 옮기면 안내가 따라가지 않는다`, async () => {
    await mount(hash);
    await crack(name);
    assert.match(alerts().join(), new RegExp(`^${name}에 오류가 났습니다`));
    assert.ok(button('설정') && text().includes('[알림]'));
    await move('#/issue/2');
    assert.deepEqual(alerts(), []);
    assert.ok(text().includes('[대화]'));
    await crack();
    await move(hash);
    assert.deepEqual(alerts(), []);
    assert.ok(text().includes(`[${name}]`));
  });
}

unit('다른 문제로 옮기면 안내가 따라가지 않고, 고장 난 문제로 돌아오면 다시 보인다', async () => {
  await mount('#/issue/1');
  await crack('대화 1');
  assert.equal(alerts().length, 1);
  await move('#/issue/2');
  assert.deepEqual(alerts(), []);
  assert.ok(text().includes('[대화]'));
  await move('#/issue/1');
  assert.equal(alerts().length, 1);
});

unit('옮겨 간 화면도 고장이면 그 화면의 안내로 바뀌고 나머지는 남는다', async () => {
  await mount('#/');
  await crack('홈', '설정', '목록');
  await move('#/settings');
  assert.deepEqual(alerts().map((item) => item.split('에 오류가')[0]), ['목록', '설정']);
  assert.ok(alerts()[1].includes(`${REASON}설정`));
  assert.ok(button('홈') && text().includes('[알림]'));
});

unit('창: 고장 나면 닫을 수 있고, 다시 띄우면 다시 그려 본다', async () => {
  await mount('#/issue/1');
  for (const [name, show] of [['배정 창', () => click('배정 보기')], ['명령 찾기', () => act(async () => mods.runAction('palette'))]]) {
    await crack(name);
    await show();
    assert.match(alerts().join(), new RegExp(`^${name}에 오류가 났습니다`));
    assert.ok(text().includes('[대화]'));
    await click(`${name} 오류 안내 닫기`);
    assert.deepEqual(alerts(), []);
    await show();
    assert.equal(alerts().length, 1);
    await click(`${name} 오류 안내 닫기`);
    await crack();
    await show();
    assert.ok(text().includes(`[${name}]`));
  }
});

unit('늘 떠 있는 알림: 닫으면 그 화면에서는 다시 뜨지 않고, 옮기면 다시 그려 본다', async () => {
  await mount('#/issue/1');
  await crack('알림');
  await click('알림 오류 안내 닫기');
  assert.deepEqual(alerts(), []);
  await crack();
  await move('#/issue/2');
  assert.ok(text().includes('[알림]'));
});

unit('휴대폰: 접힌 칸의 고장은 알리지 않고, 펼치면 알리며, 닫을 수 있다', async () => {
  isNarrow = true;
  await mount('#/issue/1');
  await crack('목록', '오른쪽 패널');
  assert.deepEqual(alerts(), []);
  await click('조직도 · 파일 0');
  assert.match(alerts().join('|'), /^오른쪽 패널에 오류가 났습니다[^|]*$/);
  await click('오른쪽 패널 오류 안내 닫기');
  assert.deepEqual(alerts(), []);
  await click('조직도 · 파일 0');
  assert.equal(alerts().length, 1, '다시 펼치면 다시 알린다');
});

unit('전체가 막히면 다시 열기와 화면 새로 고침이 보인다', async () => {
  await mount('#/issue/1');
  const whole = seen();
  await crack('전체');
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0], /^화면에 오류가 났습니다/);
  assert.ok(alerts()[0].includes(`${REASON}전체`));
  await click('화면 새로 고침');
  assert.equal(reloads, 1);
  await click('화면 다시 열기');
  assert.equal(alerts().length, 1);
  await crack();
  await click('화면 다시 열기');
  assert.equal(seen(), whole);
});

unit('까닭은 첫 줄만 짧게 보이고, 오류가 아닌 것을 던져도 막는다', async () => {
  const Thrown = ({ what }) => { throw what; };
  const own = new FakeNode(1, 'div');
  const root = createRoot(own, { onCaughtError() {} });
  const reasonOf = async (what) => { await act(async () => root.render(createElement(mods.Guard, { name: '대화', of: what }, createElement(Thrown, { what })))); return own.textContent.match(/까닭: (.*?)다시 열기/s)[1]; };
  assert.equal(await reasonOf(new Error('첫 줄\n둘째 줄')), '첫 줄');
  assert.equal((await reasonOf(new Error('가'.repeat(900)))).length, 200);
  assert.equal(await reasonOf('그냥 글'), '그냥 글');
  assert.equal(await reasonOf(null), '알 수 없음');
  await act(async () => root.unmount());
});


// ── 진짜 부품을 감싸 빌드하기 ── [불러오는 파일, 부품의 파일, 부품, 이름]
const WRAPPED = [
  ['main', './App.jsx', 'App', '전체'], ['App', './Sidebar.jsx', 'Sidebar', '목록'], ['App', './Home.jsx', 'Home', '홈'], ['App', './Notifier.jsx', 'Notifier', '알림'], ['App', './Phone.jsx', 'Bar', '바로 가기'], ['App', '@astryxdesign/core/IconButton', 'IconButton', '바로 가기'],
  ['Issue', './Messages.jsx', 'Messages', '대화'], ['Issue', './Cards.jsx', 'Cards', '답할 카드'], ['Issue', './MemoryCards.jsx', 'MemoryCards', '기억 카드'], ['Issue', './Composer.jsx', 'Composer', '입력칸'], ['Issue', './RightPanel.jsx', 'RightPanel', '오른쪽 패널'], ['Issue', './Org.jsx', 'AssignmentDialog', '배정 창'],
];
const WRAP = '\0guard-wrap:';
const wraps = {
  name: 'wraps', enforce: 'pre',
  async resolveId(id, importer) {
    if (id === 'virtual:cracks') return '\0guard-cracks.js';
    const at = WRAPPED.findIndex(([from, file]) => file === id && importer?.replaceAll('\\', '/').endsWith(`/src/${from}.jsx`));
    if (at < 0) return null;
    return `${WRAP}${at}:${Buffer.from((await this.resolve(id, importer, { skipSelf: true })).id).toString('hex')}.js`;
  },
  load(id) {
    if (id === '\0guard-cracks.js') return CRACKS;
    if (!id.startsWith(WRAP)) return null;
    const [at, file] = id.slice(WRAP.length, -3).split(':');
    const [,, name, title] = WRAPPED[at];
    const real = JSON.stringify(Buffer.from(file, 'hex').toString());
    return `import { createElement } from 'react'; import { useCrack } from 'virtual:cracks'; import { ${name} as Real } from ${real}; export * from ${real}; export function ${name}(props) { useCrack('${title}'); return createElement(Real, props); }`;
  },
};

// ── 가짜 허브 ──
const noon = new Date().setHours(12, 0, 0, 0);
const spent = { spent: { ms: 0, since: null }, paid: null };
const line = (id, parentId, role, name) => ({ id, parentId, role, name, goal: parentId ? '화면을 고친다' : null, status: 'reported', statusLabel: '보고함', mark: 'ok', hold: null, line: '보고함', blocker: null, since: null, stall: null, resetsAt: null, ...spent, provider: 'claude', level: null, canStop: false, canRetry: false });
const LINES = [line(1, null, 'owner', '오너'), line(2, 1, 'lead', '화면 담당')];
const todo = { key: 'question:1', kind: 'question', issueId: 1, issue: '장바구니 합계가 틀림', label: '질문', text: '어느 쪽으로 할까요?', at: noon };
const says = Array.from({ length: 12 }, (_, index) => ({ id: index + 1, sender: index % 2 ? 'owner' : 'user', text: index % 2 ? `답변 ${index}\n\n${'합계를 다시 셈했습니다. '.repeat(30)}` : `요청 ${index}`, at: noon, kind: null, files: [], into: null, fromIssue: null, approval: null, result: null }));
const view = (id) => ({
  issue: { id, projectId: 1, title: id === 1 ? '장바구니 합계가 틀림' : '다른 문제', status: 'open', mergedInto: null, level: null, models: null, heldAt: null, closedAt: null, ...spent }, cloud: null, mark: 'ask', progress: '응답대기', why: '내 답을 기다림', blocker: null, step: 2, skipped: [], todos: id === 1 ? [todo] : [], assignments: LINES, rootId: 1, canStop: true,
  messages: says, logs: [], questions: id === 1 ? [{ id: 1, text: '어느 쪽으로 할까요?', why: '둘 다 됩니다', options: ['가', '나'] }] : [], memories: id === 1 ? [{ id: 1, kind: 'fact', text: '합계는 cart.js 가 셈한다', where: ['cart.js'], by: '화면 담당' }] : [], tidies: [], approvals: [], fileCount: 0, cost: null,
});
async function fakeHub(dist) {
  const row = (id) => { const { issue: own, mark, progress, why } = view(id); return { ...own, mark, progress, why, blocker: null, cloud: null, now: null, who: '오너', updatedAt: noon, assignments: [] }; };
  const state = {
    projects: [{ id: 1, name: '가게', path: 'C:\\work\\shop', isHub: false, moving: 0, missing: false, codegraph: false }], removed: [], agents: [], tools: [], issues: [row(1), row(2)], todos: [todo], models: [], usage: [], limits: [], guard: null,
    roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} }, logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
  };
  const detail = { ...LINES[1], roleLabel: '담당', context: null, paths: ['src'], readOnly: false, checks: [], model: null, sendBacks: 0, reason: null, rules: [], card: null, reports: [], open: [] };
  const answers = { '/api/state': state, '/api/issues/1': view(1), '/api/issues/2': view(2), '/api/assignments/2': detail, '/api/trains': { trains: [] }, '/api/issues/1/changes': { files: [] } };
  const files = pageServer({ dir: dist });
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); return; }
    if (!pathname.startsWith('/api/')) { files(pathname, response, null); return; }
    response.writeHead(pathname in answers ? 200 : 404, { 'content-type': 'application/json' });
    response.end(JSON.stringify(answers[pathname] ?? { error: '없는 주소입니다' }));
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => { server.closeAllConnections(); server.close(); } };
}

// ── 눌러 보기 ── 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 900, false], ['좁은 창', 390, 844, true]];
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-guard-screen-'));
  try {
    const dist = path.join(base, 'dist');
    await build({ root: WEB, configFile: path.join(WEB, 'vite.config.js'), logLevel: 'warn', build: { outDir: dist, emptyOutDir: true }, plugins: [wraps] });
    const ends = await Promise.allSettled(SCREENS.map(async (size, index) => {
      const hub = await fakeHub(dist);
      let browser = null;
      try { browser = await openBrowser(path.join(base, `edge-${index}`)); await walk(hub, browser, folder, ...size); } finally { await browser?.close(); hub.close(); }
    }));
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally {
    // PC 가 붐비면 끈 브라우저가 몇 분 뒤에야 사라져 폴더를 못 지울 수 있다. 앞에서 난 실패를 가리지 않게 알리기만 한다
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (error) { console.log(`임시 폴더가 남음: ${base} · ${error.message}`); }
  }
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  const { run } = browser;
  const breaks = (...names) => run(`globalThis.cracks.set(${JSON.stringify(names)})`);
  const boxes = () => run("[...document.querySelectorAll('[role=\"alert\"].box')].map((item) => item.innerText)");
  const waits = (check, what) => until(check, `${label}: ${what}`, 10_000).catch(async (error) => { throw new Error(`${error.message}\n--- 화면 ---\n${await browser.text()}\n--- 화면 오류 ---\n${browser.errors.join('\n')}`); });
  const alerted = (name) => waits(async () => { const all = await boxes(); return all.length === 1 && all[0].startsWith(`${name}에 오류가 났습니다`) && all[0].includes('일부러 낸 오류'); }, `${name} 안내 하나`);
  const calm = (what) => waits(async () => !(await boxes()).length, `안내가 사라짐: ${what}`);
  const shot = async (name) => { await sleep(300); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  // 틀의 자리. 다시 연 뒤가 처음과 같아야 한다
  const layout = () => run(`JSON.stringify(['.rail', '.tabs', '.side', '.main', '.top', '.steps', '.chat', '.composer', '.right'].map((name) => { const box = document.querySelector(name)?.getBoundingClientRect(); return [name, box && [box.x, box.y, box.width, box.height].map(Math.round)]; }))`);
  // 대화가 마지막 답변의 첫머리에 있는지. 자리 셈은 Issue.jsx 의 toLatest 와 같다. 글꼴을 받으면 글이 몇 px 움직이므로 처음의 스크롤 값과 견주지 않는다
  const scroll = () => run("(() => { const box = document.querySelector('.chat'); const answer = [...box.querySelectorAll('[data-answer]')].at(-1); return { at: box.scrollTop, off: Math.abs(box.scrollTop - Math.min(box.scrollHeight - box.clientHeight, answer.offsetTop - box.offsetTop - 12)) }; })()");
  // 안내가 화면 밖으로 나가거나 안의 글이 상자를 넘치지 않는다
  const fits = async (name) => assert.deepEqual(await run(`(() => { const box = document.querySelector('[role="alert"].box'); box.scrollIntoView({ block: 'nearest' }); const at = box.getBoundingClientRect(); return { inside: at.left >= 0 && at.right <= innerWidth && at.top >= 0 && at.bottom <= innerHeight, spill: box.scrollWidth > box.clientWidth }; })()`), { inside: true, spill: false }, `${label} ${name}`);
  const type = async (words) => { await run("document.querySelector('.composer textarea').focus()"); await browser.send('Input.insertText', { text: words }); };
  const draft = () => run("document.querySelector('.composer textarea').value");
  const reopen = async (name) => { await breaks(); await browser.press('다시 열기'); await calm(name); };
  const move = (hash) => run(`location.hash = ${JSON.stringify(hash)}`);

  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await browser.open(`${hub.url}#/issue/1`);
  await browser.shows('어느 쪽으로 할까요?'); await browser.shows('합계는 cart.js 가 셈한다');
  await sleep(300);
  assert.deepEqual(await boxes(), []);
  const normal = await layout();
  assert.ok((await scroll()).at > 0, '대화가 길어 스크롤이 있어야 자리 셈을 볼 수 있다');
  await shot('0-정상');

  // 제자리에 안내가 들어가는 것
  let words = '';
  for (const name of ['대화', '답할 카드', '기억 카드', '바로 가기', ...(mobile ? [] : ['오른쪽 패널', '목록'])]) {
    await breaks(name); await alerted(name); await fits(name); await shot(name);
    words += name; await type(name);
    assert.equal(await draft(), words, '고장 난 동안에도 입력칸에 쓸 수 있다');
    for (const button of ['완료', '중단']) assert.ok(await browser.spot(button), `${label} ${name}: '${button}' 를 누를 수 있다`);
    await reopen(name);
    assert.equal(await draft(), words);
  }
  await run("(() => { const box = document.querySelector('.composer textarea'); box.focus(); box.select(); })()"); await browser.send('Input.insertText', { text: '쓰던 글' });
  await breaks('입력칸'); await alerted('입력칸'); await fits('입력칸'); await shot('입력칸');
  assert.ok(await browser.spot('완료'));
  await reopen('입력칸');
  assert.equal(await draft(), '쓰던 글', '쓰던 글이 남는다');

  // 대화를 다시 열면 처음 열 때처럼 마지막 답변으로 간다. 나머지 자리도 처음과 같다
  await breaks('대화'); await alerted('대화'); await reopen('대화');
  await waits(async () => (await scroll()).off <= 1, '다시 연 대화가 마지막 답변에 있음');
  assert.equal(await layout(), normal);

  // 떠서 보이는 것
  await breaks('알림'); await alerted('알림'); await fits('알림'); await shot('알림');
  await browser.press('닫기'); await calm('알림을 닫음'); await breaks();
  await move('#/issue/2'); await browser.shows('다른 문제'); await calm('다른 문제로 옮김');
  await move('#/issue/1'); await browser.shows('어느 쪽으로 할까요?');
  if (mobile) {
    for (const [name, open] of [['목록', '목록'], ['오른쪽 패널', '조직도 · 파일 0']]) {
      await breaks(name); await sleep(200);
      assert.deepEqual(await boxes(), [], '접혀 있으면 알리지 않는다');
      await browser.press(open); await alerted(name); await fits(name); await shot(name);
      await browser.press('닫기'); await calm(`${name} 닫음`);
      assert.ok(await browser.spot('완료'));
      await browser.press(open); await alerted(name); await reopen(name);
      await run("document.querySelector('.scrim').click()");
      await waits(() => run("!document.querySelector('.drawer')"), '칸이 닫힘');
    }
    await browser.press('조직도 · 파일 0');
  }
  await waits(() => run("Boolean(document.querySelectorAll('.node .open')[1])"), '조직도');
  await run("document.querySelectorAll('.node .open')[1].click()");
  await waits(() => run("Boolean(document.querySelector('dialog[open]'))"), '배정 창');
  await breaks('배정 창'); await alerted('배정 창'); await fits('배정 창'); await shot('배정 창');
  await browser.press('닫기'); await calm('배정 창을 닫음'); await breaks();
  if (mobile) { await run("document.querySelector('.scrim')?.click()"); await waits(() => run("!document.querySelector('.drawer')"), '칸이 닫힘'); }
  assert.ok(await browser.spot('완료'), '창이 사라진 뒤에도 화면을 누를 수 있다');

  // 가운데 화면과 전체
  await move('#/'); await browser.shows('내가 답할 것');
  await breaks('홈'); await alerted('홈'); await fits('홈'); await shot('홈');
  await move('#/issue/1'); await calm('홈에서 옮김'); await browser.shows('어느 쪽으로 할까요?');
  await breaks('전체'); await alerted('화면'); await fits('전체'); await shot('전체');
  await browser.press('다시 열기'); await alerted('화면');
  await reopen('전체'); await browser.shows('어느 쪽으로 할까요?');
  await breaks('전체'); await alerted('화면');
  await browser.press('화면 새로 고침'); await browser.shows('어느 쪽으로 할까요?'); await calm('새로 고침');
  assert.equal(await draft(), '쓰던 글');
  assert.deepEqual(browser.errors, []);
  console.log(`✔ ${label}: 부분마다 오류를 내도 나머지를 쓸 수 있고, 다시 열면 자리가 처음과 같다`);
}

// 늦게 꺼지는 브라우저를 기다리며 매달리지 않게 여기서 끝낸다. 실패하면 1 로 끝난다
if (pictures) look(path.resolve(pictures)).then(() => process.exit(0), (error) => { console.log(`✖ ${error.stack}`); process.exit(1); });
