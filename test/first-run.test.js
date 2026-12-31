// 첫 실행 두 단계, 프로젝트가 없을 때의 화면들, 첫 요청 예시, 바로 가기 단추의 키 표시. npm test 에서는 브라우저 없이 화면을 그려 본다.
// 화면까지 보려면: node test/first-run.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다. 진짜 허브에는 닿지 않는다.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { pageServer } from '../server/api/page.js';
import { openBrowser } from './browser.js';
import { sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const MODELS = [
  { id: 'claude-opus', provider: 'claude', label: 'Claude Opus', efforts: ['high'] }, { id: 'claude-sonnet', provider: 'claude', label: 'Claude Sonnet', efforts: ['medium'] },
  { id: 'claude-haiku', provider: 'claude', label: 'Claude Haiku', efforts: ['low'] },
];
// 추천값과 다르게 골라 저장한 것
const SAVED = { owner: { id: 'claude-sonnet', effort: 'medium' }, lead: { id: 'claude-haiku', effort: 'low' }, worker: { id: 'claude-haiku', effort: 'low' }, verifier: 'off' };
const SHOP = { id: 1, name: '가게', path: 'C:\\work\\shop', isHub: false, moving: 0, missing: false, codegraph: false };
const GONE = { id: 1, name: '가게', path: 'C:\\work\\shop', at: 1, missing: false, agents: 2, issues: 3 };
const stateOf = (more = {}) => ({
  projects: [], removed: [], agents: [], tools: [], issues: [], todos: [], models: MODELS, usage: [], limits: [], guard: null, roles: SAVED,
  settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} }, logins: { claude: { ok: true } }, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null, ...more,
});

// ── 브라우저 없이 그리기 ── 단추·입력칸·모델 고르기는 가짜로 바꿔 받은 값을 모으고, 나머지는 진짜를 쓴다
const VIEWS = ['home', 'settings', 'usage', 'trains', 'md', 'issue', 'changes'];
let made; // 묶은 화면을 둔 임시 폴더
let own; // 화면의 모듈들
let seen; // 이번에 그린 가짜들 { buttons, inputs, models }
before(async () => {
  const fakes = {
    '@astryxdesign/core/Button': 'export const Button = (props) => { globalThis.firstRun.seen.buttons.push(props); return props.label; };',
    '@astryxdesign/core/TextInput': 'export const TextInput = (props) => { globalThis.firstRun.seen.inputs.push(props); return null; };',
    './ModelPicker.jsx': 'export const ModelSelect = (props) => { globalThis.firstRun.seen.models.push(props); return null; }; export const IssueModels = () => null;',
    './store.js': `export const current = () => globalThis.firstRun.hub; export const useHub = current; export const connect = () => {}; export const clearRestart = () => {}; export const loseRestart = () => {}; export const share = (old, next) => next; export const refreshed = async () => {};
      export const useIssue = (id) => (id ? { error: '없는 번호입니다' } : null); export const useTrains = () => ({ trains: [], error: null, reload() {} }); export const act = async (work) => (await work()) ?? true;`,
    './route.js': 'export const currentRoute = () => globalThis.firstRun.route; export const useRoute = currentRoute; export const go = (path) => { globalThis.firstRun.went.push(path); }; export const issuePath = (id) => `/issue/${id}`;',
    './api.js': 'export const call = async (path, body) => { globalThis.firstRun.calls.push([path, body]); return globalThis.firstRun.answers[path] ?? {}; }; export const upload = call; export const onUnpaired = () => {};',
    // 서버에서 그릴 때의 값이 따로 없는 곳도 지금 값으로 그리게 한다
    react: 'import { useSyncExternalStore as real } from "react"; export * from "react"; export const useSyncExternalStore = (subscribe, get) => real(subscribe, get, get);',
  };
  const root = path.join(ROOT, 'web');
  const inWeb = (from) => from?.replaceAll('\\', '/').startsWith(`${root.replaceAll('\\', '/')}/src/`);
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id, from) => (id in fakes && inWeb(from) ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  globalThis.matchMedia = (query) => ({ matches: globalThis.firstRun.narrow && query.includes('width'), addEventListener() {}, removeEventListener() {} });
  start(stateOf());
  // 화면 전체라 파일이 많다. 하나씩 읽으면 몇 분이 걸려 임시 폴더에 한 덩어리로 묶어 읽는다. React 도 함께 묶어 그리는 쪽과 화면이 같은 것을 쓰게 한다
  made = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-first-run-'));
  const parts = ['App.jsx', 'FirstRun.jsx', 'Examples.jsx', 'drafts.js', 'stored.js'].map((name) => `export * from ${JSON.stringify(path.join(root, 'src', name).replaceAll('\\', '/'))};`);
  const entry = { name: 'entry', enforce: 'pre', resolveId: (id) => (id === 'virtual:parts' ? '\0parts.js' : null), load: (id) => (id === '\0parts.js' ? [...parts, 'export { renderToStaticMarkup } from "react-dom/server";', 'export { createElement } from "react";'].join('\n') : null) };
  await build({ root, configFile: false, logLevel: 'error', plugins: [entry, fake, react()], ssr: { noExternal: true, external: ['mermaid'] }, build: { ssr: true, outDir: made, emptyOutDir: true, minify: false, rollupOptions: { input: 'virtual:parts', output: { entryFileNames: 'parts.mjs' } } } });
  own = await import(pathToFileURL(path.join(made, 'parts.mjs')));
}, { timeout: 60_000 });
after(() => { delete globalThis.firstRun; delete globalThis.matchMedia; if (made) fs.rmSync(made, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); });

function start(state, more = {}) { globalThis.firstRun = { hub: { state, online: true, restart: null, updating: null, failed: null, pair: false, issues: {} }, route: { view: 'home' }, narrow: false, went: [], calls: [], answers: {}, seen: null, ...more }; }
beforeEach(() => { for (const key of ['~first-back', '~first-project', 'new-project', 'draft:new', '~focus-input']) own.writeStored(key, null); });
function draw(part = own.App) {
  seen = { buttons: [], inputs: [], models: [] }; globalThis.firstRun.seen = seen;
  const html = own.renderToStaticMarkup(own.createElement(part));
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ') };
}
const press = async (label) => { const button = seen.buttons.find((item) => item.label === label); assert.ok(button && !button.isDisabled, `누를 수 있는 단추: ${label}`); await button.onClick(); };
const [NEXT, PREV] = ['다음: 프로젝트 폴더 고르기', '이전: AI 고르기'];

test('AI 를 고르기 전에는 첫 단계만 보이고 추천값이 골라져 있다', async () => {
  start(stateOf({ roles: undefined }));
  const { html, text } = draw();
  assert.match(text, /1 \/ 2 어떤 AI 에게 맡길까요/);
  assert.doesNotMatch(html, /class="rail"/);
  assert.deepEqual(seen.models.map(({ value }) => value?.id), ['claude-opus', 'claude-opus', 'claude-sonnet', 'claude-opus']);
  await press(NEXT);
  assert.equal(globalThis.firstRun.calls[0][0], '/roles');
});

test('둘째 단계에서 돌아가면 저장한 AI 가 골라져 있고, 바꾼 것이 없으면 다시 저장하지 않으며, 쓰던 폴더와 이름이 남는다', async () => {
  start(stateOf());
  assert.match(draw().text, /2 \/ 2 어떤 프로젝트를 맡길까요/);
  seen.inputs.find((item) => item.label === '프로젝트 폴더').onChange('C:\\work\\new');
  draw();
  seen.inputs.find((item) => item.label === '이름').onChange('새 가게');
  await press(PREV);
  assert.match(draw().text, /1 \/ 2 어떤 AI 에게 맡길까요/);
  assert.deepEqual(seen.models.map(({ value }) => value), [SAVED.owner, SAVED.lead, SAVED.worker, SAVED.verifier]);
  await press(NEXT);
  assert.deepEqual(globalThis.firstRun.calls, []);
  assert.match(draw().text, /2 \/ 2 어떤 프로젝트를 맡길까요/);
  assert.deepEqual(seen.inputs.filter((item) => ['프로젝트 폴더', '이름'].includes(item.label)).map(({ value }) => value), ['C:\\work\\new', '새 가게']);
});

test('돌아간 뒤 로그인이 모두 풀려 있어도 갇히지 않고 둘째 단계로 다시 올 수 있다', async () => {
  start(stateOf({ logins: { claude: { ok: false, why: '로그인이 필요합니다' } } }));
  own.writeStored('~first-back', true);
  draw(); await press(NEXT);
  assert.match(draw().text, /2 \/ 2/);
  own.writeStored('~first-back', true);
  own.showAdd(); // 왼쪽의 홈 단추
  assert.match(draw().text, /2 \/ 2/);
});

test('프로젝트가 하나도 없어도 넓은 화면과 좁은 화면에서 모든 화면이 그려지고 바로 가기가 보인다', () => {
  const words = { home: /전에 쓰던 프로젝트[^]*동의하고 다시 추가/, settings: /AI 모델[^]*프로젝트 추가/, usage: /사용량을 읽는 중/, trains: /지금은 일이 없습니다/, md: /파일 열기/, issue: /없는 번호입니다/, changes: /변경 파일/ };
  for (const narrow of [false, true]) for (const removed of [[], [GONE]]) for (const view of VIEWS) {
    start(stateOf({ removed }), { narrow, route: { view, id: ['issue', 'changes'].includes(view) ? 99 : undefined } });
    const { html, text } = draw();
    assert.match(html, narrow ? /class="tabs"/ : /class="rail"/, view);
    if (view !== 'home' || removed.length) assert.match(text, words[view], view);
    if (view === 'home') assert.match(text, /어떤 프로젝트를 맡길까요/);
    if (!narrow && !['md', 'changes'].includes(view)) assert.match(text, /프로젝트가 없습니다/, view);
  }
});

test('사용량·MD 리더·설정 단추는 정한 키를 보이고, 정하지 않았으면 빈 표시도 없다', () => {
  const keysOf = (shortcuts) => {
    start(stateOf({ projects: [SHOP], settings: { ...stateOf().settings, shortcuts } }));
    const rail = draw().html.match(/<div class="rail"[^]*?<nav/)[0];
    return Object.fromEntries(['홈', '순환선', '사용량', 'MD 리더', '설정'].map((name) => { const at = rail.indexOf(`aria-label="${name}"`); assert.ok(at > 0, name); return [name, /data-shortcut="([^"]*)"/.exec(rail.slice(rail.lastIndexOf('class="keyed"', at), at))?.[1]]; }));
  };
  assert.deepEqual(keysOf({}), { 홈: 'Alt+H', 순환선: 'Alt+R', 사용량: undefined, 'MD 리더': undefined, 설정: undefined });
  assert.deepEqual(keysOf({ usage: 'Alt+G', md: 'Alt+Shift+M', settings: 'Alt+S', trains: 'none' }), { 홈: 'Alt+H', 순환선: undefined, 사용량: 'Alt+G', 'MD 리더': 'Alt+Shift+M', 설정: 'Alt+S' });
});

test('예시는 요청한 적이 없을 때만 보인다. 모두 완료했거나 제거한 프로젝트에서 요청했으면 아니다', async () => {
  const none = stateOf({ projects: [SHOP] });
  assert.equal(own.hasAsked(none), false);
  assert.equal(own.hasAsked({ ...none, issues: [{ id: 1 }] }), true);
  assert.equal(own.hasAsked({ ...none, removed: [GONE] }), true);
  assert.equal(own.hasAsked({ ...none, removed: [{ ...GONE, issues: 0 }] }), false);
  start(none, { answers: { '/issues?offset=0': { items: [], more: false } } });
  assert.equal(await own.neverAsked(), true);
  start(none, { answers: { '/issues?offset=0': { items: [{ id: 1, status: 'done' }], more: false } } });
  assert.equal(await own.neverAsked(), false);
  assert.doesNotMatch(draw().text, /눌러 보세요/, '확인하기 전에는 보이지 않는다');
});

test('예시를 누르면 요청칸에만 들어가고, 이미 쓴 글과 붙인 파일은 남는다', () => {
  start(stateOf({ projects: [SHOP] }));
  const [first, second] = own.EXAMPLES.map(({ text }) => text);
  assert.ok(own.EXAMPLES.length >= 2 && own.EXAMPLES.length <= 3);
  assert.equal(own.withExample('', first), first);
  assert.equal(own.withExample(first, second), second, '손대지 않은 예시는 바꾼다');
  assert.equal(own.withExample(`${first} 표로 줘`, second), `${first} 표로 줘\n\n${second}`, '고친 예시는 내 글이다');
  assert.equal(own.withExample(`내 글\n\n${first}`, first), `내 글\n\n${first}`, '두 번 눌러도 겹치지 않는다');
  const files = [{ hash: 'a', name: '그림.png', size: 3 }];
  own.patchDraft('new', { text: '내가 쓰던 글', files, models: { owner: SAVED.owner } });
  const list = own.ExampleList();
  const buttons = list.props.children.find((item) => item?.props?.className === 'picks').props.children;
  buttons[0].props.onClick();
  const draft = own.readDraft('new');
  assert.equal(draft.text, `내가 쓰던 글\n\n${first}`);
  assert.deepEqual([draft.files, draft.models], [files, { owner: SAVED.owner }]);
  assert.equal(own.readStored('~focus-input', null), 'new');
  assert.deepEqual(globalThis.firstRun.calls, []);
});

const [,, pictures, only] = process.argv; // only: '넓은 창' 이나 '좁은 창' 하나만
if (pictures) test('넓은 창과 좁은 창에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 허브 ── 역할 저장과 프로젝트 추가·제거·되살리기만 흉내 낸다
async function fakeHub(dist) {
  const hub = { state: stateOf({ roles: undefined }), posts: [], done: [] };
  const files = pageServer({ dir: dist });
  const day = new Date().setHours(0, 0, 0, 0);
  const server = http.createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); return; }
    if (request.method === 'POST') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      hub.posts.push([pathname, body]);
      const { state } = hub;
      if (pathname === '/api/roles') state.roles = body;
      if (pathname === '/api/projects') state.projects = [{ ...SHOP, name: body.name || 'shop', path: body.path }];
      if (pathname.endsWith('/remove')) { state.projects = []; state.removed = [{ ...GONE, issues: hub.done.length }]; }
      if (pathname.endsWith('/restore')) { state.projects = [SHOP]; state.removed = []; }
      send(200, pathname === '/api/projects' ? { id: 1 } : pathname.endsWith('/restore') ? { id: 1, restored: true } : { ok: true });
      return;
    }
    if (pathname === '/api/state') { send(200, hub.state); return; }
    if (pathname === '/api/issues') { send(200, { items: hub.done, more: false }); return; }
    if (pathname.startsWith('/api/issues/')) { send(404, { error: '없는 번호입니다' }); return; }
    if (pathname === '/api/trains') { send(200, { trains: [] }); return; }
    if (pathname === '/api/usage/budget') { send(200, { unit: 'day', amount: null, spent: null }); return; }
    if (pathname === '/api/usage') { const step = searchParams.get('unit') === 'week' ? 7 : 1; send(200, { items: [2, 1, 0].map((back) => ({ start: day - back * step * 86400_000, cost: 0, runs: 0, unpriced: 0 })), ...(searchParams.has('split') && { groups: [] }) }); return; }
    if (pathname === '/api/cleanup') { send(200, { issues: [], days: 30, bytes: 0, busy: false }); return; }
    if (pathname.endsWith('/copies') || pathname.startsWith('/api/backups')) { send(404, { error: '없는 주소입니다' }); return; }
    if (pathname.startsWith('/api/')) { send(200, []); return; }
    files(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, { url: `http://127.0.0.1:${server.address().port}/`, close: () => { server.closeAllConnections(); server.close(); } });
}

// ── 눌러 보기 ── 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 900, false], ['좁은 창', 390, 844, true]];
const WALK_MS = 45_000;
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-first-run-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    const ends = await Promise.allSettled(SCREENS.filter(([name]) => !only || name === only).map(async (screen, index) => {
      const hub = await fakeHub(dist);
      let [browser, timer, last] = [null, null, '브라우저 켜기'];
      // 브라우저가 답하지 않으면 한 번에 1분씩 기다린다. 어디까지 했는지 알리고 먼저 끝낸다
      const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${screen[0]}: 너무 오래 걸림. 마지막으로 한 것: ${last}`)), WALK_MS); });
      late.catch(() => {});
      try { browser = await openBrowser(path.join(base, `edge-${index}`)); await Promise.race([late, walk(hub, browser, (step) => { last = step; }, folder, ...screen)]); } catch (error) { console.error(`${screen[0]} · ${last}\n${error.message}`); throw error; } finally { clearTimeout(timer); if (browser) await Promise.race([browser.close(), sleep(2000)]); hub.close(); } // 끄라는 말에 답하지 않으면 sweep 이 끈다
    }));
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally { await sweep(base); }
}
// PC 가 붐비면 브라우저를 끈 뒤에도 그 자식들이 남아 임시 폴더를 붙들고 있다. 이 폴더로 띄운 것만 끄고 지운다
async function sweep(base) {
  if (process.platform === 'win32') await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%${path.basename(base)}%'" | Where-Object { $_.Name -in 'msedge.exe', 'chrome.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true, timeout: 15_000 }).catch(() => {});
  await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 1, retryDelay: 500 }).catch((error) => console.error(`임시 폴더가 남았습니다: ${error.message}`));
}

async function walk(hub, browser, note, folder, label, width, height, narrow) {
  const { run } = browser;
  const push = (words) => { note(`누르기 ${words}`); return browser.press(words); };
  const shows = (words) => { note(`기다리기 ${words}`); return browser.shows(words); };
  const shot = async (name) => { note(`그림 ${name}`); await sleep(350); await isFine(name); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const holds = (code, what) => note(what) ?? until(() => run(code), `${label}: ${what}`, 8000);
  // 그리다 난 오류는 Guard 가 막아 그 자리의 안내로 바꾸므로 browser.errors 에 남지 않는다. 안내가 있는지를 본다
  const isFine = async (where) => assert.doesNotMatch(await browser.text(), /오류가 났습니다/, `${label}: ${where}`);
  const title = async (words) => { await holds(`document.querySelector('.main h1')?.innerText === ${JSON.stringify(words)}`, `제목 '${words}'`); await isFine(words); };
  // 옆으로 넘치지 않는지
  // 설정의 목차처럼 안에서 옆으로 미는 줄은 그 줄이 창 안에 있으면 된다. 가운데(.body)가 통째로 밀리는 것은 넘친 것이다
  const fits = async (what) => assert.deepEqual(await run(`(() => {
    const slides = (item) => { for (let up = item.parentElement; up && !up.matches('.body, .main'); up = up.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(up).overflowX)) return true; return false; };
    const body = document.querySelector('.main .body');
    return [...(body && body.scrollWidth > body.clientWidth + 1 ? ['가운데가 옆으로 밀림'] : []), ...[...document.querySelectorAll('.main *')].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 1 && box.right > innerWidth + 1 && !slides(item); }).map((item) => item.className || item.tagName)];
  })()`), [], `${label}: ${what} 이 넘치지 않는다`);
  const click = async (find, what) => {
    note(`누르기 ${what}`);
    const at = await until(() => run(`(() => { const item = ${find}; if (!item) return null; item.scrollIntoView({ block: 'nearest' }); const box = item.getBoundingClientRect(); const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }; return box.width && item.contains(document.elementFromPoint(at.x, at.y)) ? at : null; })()`), `${label}: 누를 수 있는 것: ${what}`, 8000);
    for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const shortcut = (name) => click(narrow ? `[...document.querySelectorAll('.tabs button')].find((item) => item.innerText.trim() === ${JSON.stringify(name)})` : `document.querySelector('.rail [aria-label=${JSON.stringify(name)}]')`, name);
  // 휴대폰에는 사용량 단추가 없어 더보기(명령 팔레트)로 간다
  const toUsage = async () => { if (!narrow) { await shortcut('사용량'); return; } await shortcut('더보기'); await click("[...document.querySelectorAll('.hit')].find((item) => item.innerText.includes('사용량 보기'))", '사용량 보기'); };
  const field = (index) => run(`document.querySelectorAll('.first .form input')[${index}]?.value`);
  const type = async (index, words) => { await run(`(() => { const input = document.querySelectorAll('.first .form input')[${index}]; input.focus(); input.select(); })()`); await browser.send('Input.insertText', { text: words }); };
  const alt = async (key) => { for (const [kind, value, code] of [['rawKeyDown', 'Alt', 'AltLeft'], ['rawKeyDown', key, `Key${key.toUpperCase()}`], ['keyUp', key, `Key${key.toUpperCase()}`], ['keyUp', 'Alt', 'AltLeft']]) await browser.send('Input.dispatchKeyEvent', { type: kind, key: value, code, modifiers: kind === 'keyUp' && value === 'Alt' ? 0 : 1, windowsVirtualKeyCode: value === 'Alt' ? 18 : key.toUpperCase().charCodeAt(0) }); };
  const open = async () => { await browser.open('about:blank'); await browser.open(hub.url); };
  // 역할마다 골라진 것. 고르는 목록은 줄 안에서 펼쳐지므로 단추의 글만 읽는다
  const picked = () => run("[...document.querySelectorAll('.first .box.rows .row')].map((row) => row.querySelector('button').innerText.trim())");
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: narrow });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: narrow });
  await open();

  // 첫 단계: 작업자만 추천과 다르게 고른다
  await shows('1 / 2');
  assert.equal(await run("Boolean(document.querySelector('.rail, .tabs'))"), false);
  assert.match((await picked())[2], /Sonnet/);
  await click("document.querySelectorAll('.first .box.rows .row')[2].querySelector('button')", '작업자 모델');
  await click("[...document.querySelectorAll('[role=option]')].find((item) => item.innerText.includes('Haiku') && item.getBoundingClientRect().width)", 'Haiku');
  await until(async () => (await picked())[2].includes('Haiku'), '고른 모델', 8000);
  await holds("![...document.querySelectorAll('[role=option]')].some((item) => item.checkVisibility())", '목록이 닫힘');
  const choice = await picked();
  await fits('첫 단계'); await shot('1-AI 고르기');
  await push(NEXT); await shows('2 / 2');
  assert.equal(hub.posts.length, 1); assert.equal(hub.posts[0][1].worker.id, 'claude-haiku');

  // 돌아갔다 오기
  await type(0, 'C:\\work\\shop'); await type(1, '가게');
  await fits('둘째 단계'); await shot('2-프로젝트 고르기');
  await push(PREV); await shows('1 / 2');
  assert.deepEqual(await picked(), choice);
  await shot('3-돌아온 AI 고르기');
  await push(NEXT); await shows('2 / 2');
  assert.equal(hub.posts.length, 1, '바꾼 것이 없으면 다시 저장하지 않는다');
  assert.deepEqual([await field(0), await field(1)], ['C:\\work\\shop', '가게']);
  await push(PREV); await shows('1 / 2'); await shortcut('홈'); await shows('2 / 2');

  // 프로젝트 없이 다른 화면에 다녀오기
  await shortcut('설정'); await title('설정'); await shows('프로젝트 추가'); await fits('설정'); await shot('4-프로젝트 없는 설정');
  await toUsage(); await title('사용량'); await shows('이 기간에는 쓴 기록이 없습니다'); await fits('사용량'); await shot('5-프로젝트 없는 사용량');
  await shortcut('순환선'); await shows('지금은 일이 없습니다');
  for (const [hash, words] of [['#/md', 'MD 리더'], ['#/issue/99', '열 수 없습니다'], ['#/issue/99/changes', '변경 파일']]) { await run(`location.hash = ${JSON.stringify(hash)}`); await title(words); }
  await push('닫기'); // 없는 문제의 변경 보기가 알린 오류
  await shortcut('새 요청'); await shows('2 / 2');
  assert.deepEqual([await field(0), await field(1)], ['C:\\work\\shop', '가게']);
  if (narrow) { await shortcut('목록'); await shows('프로젝트가 없습니다'); await shot('6-프로젝트 없는 목록'); }
  // 추가하는 칸이 이미 보이면 창을 또 띄우지 않고 그 칸으로 간다
  await click("[...document.querySelectorAll('.under-list button')].find((item) => item.innerText.trim() === '프로젝트 추가')", '프로젝트 추가');
  await holds("document.activeElement === document.querySelector('.first .form input') && !document.querySelector('dialog[open], .drawer')", '폴더 칸의 초점');

  // 정한 키: 단추에 보이고, 프로젝트가 없어도 듣는다
  if (!narrow) {
    hub.state.settings.shortcuts = { usage: 'Alt+G', md: 'Alt+Shift+M', settings: 'Alt+S' };
    await open(); await shows('2 / 2');
    await alt('g'); await title('사용량'); await alt('s'); await title('설정');
    await alt('o'); await holds("document.querySelector('dialog[open]')?.innerText.includes('프로젝트 추가')", '설정에서 여는 추가 창'); await push('그만두기');
    await holds("!document.querySelector('dialog[open]')", '창이 닫힘');
    await alt('h'); await shows('2 / 2');
    await browser.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Alt', code: 'AltLeft', modifiers: 1, windowsVirtualKeyCode: 18 });
    await holds("document.body.classList.contains('alt')", 'Alt 힌트');
    const hint = (name) => run(`(() => { const keyed = document.querySelector('.rail [aria-label=${JSON.stringify(name)}]').closest('.keyed'); return getComputedStyle(keyed, '::before').content; })()`);
    assert.deepEqual([await hint('사용량'), await hint('MD 리더'), await hint('설정')], ['"Alt+G"', '"Alt+Shift+M"', '"Alt+S"']);
    await shot('7-정한 키');
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18 });
  } else { await open(); await shows('2 / 2'); }

  // 첫 요청 예시
  await type(0, 'C:\\work\\shop'); await type(1, '가게');
  await push('동의하고 시작'); await shows('눌러 보세요');
  const words = () => run("document.querySelector('.composer textarea').value");
  const example = (index) => click(`document.querySelectorAll('.examples button')[${index}]`, `예시 ${index + 1}`);
  const texts = await run("[...document.querySelectorAll('.examples button span')].map((item) => item.innerText)");
  assert.equal(texts.length, 3);
  await fits('예시'); await shot('8-요청 예시');
  await example(0); await until(async () => await words() === texts[0], '예시가 들어감', 8000);
  await holds("document.activeElement === document.querySelector('.composer textarea') && document.activeElement.selectionStart === document.activeElement.value.length", '요청칸의 초점과 글 끝');
  await shot('9-예시를 넣은 요청칸');
  await example(1); await until(async () => await words() === texts[1], '다른 예시로 바뀜', 8000);
  await run("localStorage.setItem('pgah:draft:new', JSON.stringify({ text: '내가 쓰던 글', files: [{ hash: 'a', name: '그림.png', size: 3 }], models: null, notes: [], cloud: false, sent: null }))");
  await open(); await shows('눌러 보세요'); await example(2);
  await until(async () => await words() === `내가 쓰던 글\n\n${texts[2]}`, '쓰던 글이 남음', 8000);
  await shows('그림.png');
  assert.equal(hub.posts.some(([where]) => where.startsWith('/api/issues')), false, '보내지지 않는다');
  await shot('10-쓰던 글 아래에 붙은 예시');

  // 모두 완료해 목록이 빈 사람에게는 보이지 않는다
  hub.done = [{ id: 1, projectId: 1, title: '끝난 일', status: 'done', mark: 'ok', progress: '완료', updatedAt: Date.now(), spent: null, paid: null }];
  await open(); await title('홈'); await sleep(700);
  assert.doesNotMatch(await browser.text(), /눌러 보세요/);

  // 마지막 프로젝트를 제거해도 보던 설정에 남고, 홈에서 다시 추가할 수 있다
  await shortcut('설정'); await title('설정'); await push('제거');
  await click("[...document.querySelectorAll('dialog[open] button')].find((item) => item.innerText.trim() === '제거')", '확인 창의 제거');
  await shows('프로젝트를 제거했습니다'); await title('설정');
  await shortcut('홈'); await shows('전에 쓰던 프로젝트'); await fits('다시 추가'); await shot('11-모두 제거한 홈');
  await push('동의하고 다시 추가'); await title('홈');
  assert.deepEqual(browser.errors, []);
}
