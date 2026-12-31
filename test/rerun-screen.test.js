// 다른 문제의 배정을 멈췄다는 알림 줄의 '다시 실행' 단추. npm test 에서는 브라우저 없이 대화를 그려 단추를 직접 누른다.
// 화면까지 보려면: node --test-force-exit test/rerun-screen.test.js <화면을 남길 폴더>
// (PC 가 붐비면 브라우저가 늦게 꺼진다. --test-force-exit 가 없으면 그것을 기다리느라 끝나지 않을 수 있다)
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
const REASON = '이미 다시 돌고 있습니다';
const STOPPED = "사용자의 지시로 오너가 문제 #12 '장바구니 합계'에 있는 서버 담당을 멈췄습니다: 합계를 고친다";
const notice = (more = {}) => ({ id: 7, sender: 'system', text: STOPPED, at: 1, kind: null, files: [], result: null, approval: null, ...more });
const viewOf = (messages) => ({ issue: { id: 3, status: 'open', closedAt: null }, messages, logs: [], fileCount: 0 });

// ── 브라우저 없이 그리기 ── 단추를 가짜로 바꿔 받은 값을 모은다. 보내기(api.js)와 알림(store.js, toasts.js)은 진짜다
const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite; let page; let toasts;
let buttons = [];
let posts = [];
let answer; // POST 에 줄 답
const { fetch } = globalThis;
before(async () => {
  const fakes = {
    '@astryxdesign/core/Button': 'export const Button = (props) => { globalThis.rerunButtons.push(props); return null; };',
    // 알림 줄이 쓰지 않는 조각. 진짜를 읽으면 준비에 1분 넘게 걸린다
    '@astryxdesign/core/Lightbox': 'export const Lightbox = () => null;',
    '@astryxdesign/core/Link': 'export const Link = () => null;',
    './Rich.jsx': 'export const Rich = () => null;',
    './parts.jsx': 'export const Fold = () => null; export const Level = () => null; export const copy = () => {};',
    './route.js':'export const go = (path) => { globalThis.rerunMoves.push(path); }; export const issuePath = (id) => `/issue/${id}`; export const useRoute = () => ({}); export const currentRoute = () => ({});',
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  const root = path.join(ROOT, 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  page = await vite.ssrLoadModule('/src/Messages.jsx');
  toasts = await vite.ssrLoadModule('/src/toasts.js');
  globalThis.fetch = async (url, options = {}) => {
    if (!url.startsWith('/api/')) return fetch(url, options); // 브라우저를 여는 쪽(browser.js)도 쓴다
    if (options.method !== 'POST') return Response.json({});
    posts.push([url, JSON.parse(options.body)]);
    return answer();
  };
}, { timeout: 120_000 });
after(async () => { globalThis.fetch = fetch; delete globalThis.rerunButtons; delete globalThis.rerunMoves; await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
beforeEach(() => { posts = []; globalThis.rerunMoves = []; answer = () => Response.json({ ok: true }); for (const item of toasts.toasts.get()) toasts.dismiss(item.id); });

function draw(...messages) {
  buttons = []; globalThis.rerunButtons = buttons;
  return renderToStaticMarkup(createElement(page.Messages, { view: viewOf(messages), onDetail: () => {} }));
}

test('rerun 이 있는 알림 줄에만 단추가 있고, 없거나 null 이면 글만 보인다', () => {
  assert.ok(draw(notice({ rerun: { assignmentId: 41 } })).includes('서버 담당을 멈췄습니다'));
  assert.deepEqual(buttons.map((item) => item.label), ['다시 실행']);
  for (const more of [{ rerun: null }, {}]) {
    assert.ok(draw(notice(more)).includes('서버 담당을 멈췄습니다'));
    assert.deepEqual(buttons, []);
  }
  draw(notice(), notice({ id: 8, rerun: { assignmentId: 41 } }), notice({ id: 9, rerun: null }));
  assert.equal(buttons.length, 1);
});

test('그리기만 해서는 보내지 않고, 누르면 그 배정의 주소로 그 줄의 번호를 보낸다', async () => {
  draw(notice({ id: 7, rerun: { assignmentId: 41 } }), notice({ id: 8, rerun: { assignmentId: 52 } }));
  assert.deepEqual(posts, []);
  await buttons[1].onClick();
  assert.deepEqual(posts, [['/api/assignments/52/rerun', { messageId: 8 }]]);
  assert.deepEqual(toasts.toasts.get(), []);
  assert.deepEqual(globalThis.rerunMoves, [], '보던 문제에 머문다');
});

test('보내는 동안 또 눌러도 한 번만 보낸다', async () => {
  let finish;
  answer = () => new Promise((resolve) => { finish = () => resolve(Response.json({ ok: true })); });
  draw(notice({ rerun: { assignmentId: 41 } }));
  const first = buttons[0].onClick();
  await buttons[0].onClick();
  assert.equal(posts.length, 1);
  finish(); await first;
  assert.equal(posts.length, 1);
});

test('실패하면 서버가 준 까닭을 알리고, 다시 누를 수 있다', async () => {
  answer = () => Response.json({ error: REASON }, { status: 400 });
  draw(notice({ rerun: { assignmentId: 41 } }));
  await buttons[0].onClick();
  assert.deepEqual(toasts.toasts.get().map(({ title, text, tone }) => [title, text, tone]), [['하지 못했습니다', REASON, 'error']]);
  await buttons[0].onClick();
  assert.equal(posts.length, 2);
});

test('서버에 닿지 않아도 까닭을 알리고 다시 누를 수 있다', async () => {
  answer = () => { throw new TypeError('끊김'); };
  draw(notice({ rerun: { assignmentId: 41 } }));
  await buttons[0].onClick();
  assert.match(toasts.toasts.get()[0].text, /서버에 닿지 않습니다/);
  await buttons[0].onClick();
  assert.equal(posts.length, 2);
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창과 좁은 창에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 허브 ──
async function fakeHub(dist) {
  const hub = { posts: [], fail: true, tell: () => {} };
  const issue = { id: 3, projectId: 1, title: '결제 화면', status: 'open', mergedInto: null, level: null, models: {}, heldAt: null, closedAt: null };
  const messages = [
    { ...notice({ id: 6, text: '12번의 서버 담당을 멈춰 줘' }), sender: 'user' },
    notice({ rerun: { assignmentId: 41 } }),
    notice({ id: 8, text: `${STOPPED}\n까닭: ${'아주긴경로'.repeat(40)}`, rerun: { assignmentId: 52 } }),
    notice({ id: 9, text: '다시 실행할 수 없는 알림', rerun: null }),
  ];
  const owner = { id: 1, parentId: null, role: 'owner', name: '오너', goal: null, status: 'reported', statusLabel: '보고함', mark: 'wait', hold: null, line: '보고함', blocker: null, since: null, stall: null, resetsAt: null, spent: null, paid: null, provider: 'claude', level: null, canStop: false, canRetry: false };
  const view = { ...viewOf(messages), issue, cloud: null, mark: 'wait', progress: null, why: null, blocker: null, step: 'work', skipped: [], todos: [], assignments: [owner], rootId: 1, canStop: false, questions: [], memories: [], tidies: [], approvals: [], cost: 0 };
  const state = {
    projects: [{ id: 1, name: '가게', path: 'C:\\work\\shop', isHub: false, moving: 0, missing: false, codegraph: false }], removed: [], agents: [], tools: [], issues: [], todos: [], models: [], usage: [], limits: [], guard: null,
    roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} },
    logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
  };
  const files = pageServer({ dir: dist });
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); return; }
    if (pathname === '/api/state') { send(200, state); return; }
    if (pathname === '/api/issues/3') { send(200, view); return; }
    if (request.method === 'POST' && pathname.endsWith('/rerun')) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      hub.posts.push([pathname, JSON.parse(Buffer.concat(chunks))]);
      await sleep(700); // 보내는 동안의 모습을 볼 틈
      if (hub.fail) { send(400, { error: REASON }); return; }
      const target = Number(pathname.split('/')[3]);
      for (const message of messages) if (message.rerun?.assignmentId === target) message.rerun = null;
      send(200, { ok: true });
      return;
    }
    if (pathname.startsWith('/api/')) { send(200, []); return; }
    files(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, { url: `http://127.0.0.1:${server.address().port}/#/issue/3`, close: () => { server.closeAllConnections(); server.close(); } });
}

// ── 눌러 보기 ── 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 900, false], ['좁은 창', 390, 844, true]];
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-rerun-screen-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--config', 'web/vite.config.js', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    const ends = await Promise.allSettled(SCREENS.map(async (screen, index) => {
      const hub = await fakeHub(dist);
      let browser = null;
      try { browser = await openBrowser(path.join(base, `edge-${index}`)); await walk(hub, browser, folder, ...screen); } catch (error) { console.error(`${screen[0]}: ${error.stack}`); throw error; } finally { await browser?.close(); hub.close(); }
    }));
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally {
    // 브라우저가 아직 파일을 쥐고 있으면 못 지운다. 화면의 잘못은 아니니 알리기만 한다
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (error) { console.error(`임시 폴더를 지우지 못했습니다: ${base} (${error.code})`); }
  }
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  const shot = async (name) => { await sleep(300); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const BUTTONS = "[...document.querySelectorAll('.center button')]";
  const count = () => browser.run(`${BUTTONS}.length`);
  const spills = () => browser.run("(() => { const box = document.querySelector('.chat'); const edge = box.getBoundingClientRect(); return [box.scrollWidth > box.clientWidth && '대화', ...[...box.querySelectorAll('.center, .center *')].filter((item) => { const at = item.getBoundingClientRect(); return at.width > 1 && (at.right > edge.right + 1 || at.left < edge.left - 1); }).map((item) => item.className)].filter(Boolean); })()");
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await browser.open(hub.url);
  await browser.shows('다시 실행할 수 없는 알림');
  assert.equal(await count(), 2);
  assert.deepEqual(await spills(), []);
  if (mobile) assert.ok(await browser.run(`${BUTTONS}.every((item) => item.getBoundingClientRect().height >= 36)`), '손가락으로 누를 크기');
  await shot('1-단추');

  await browser.press('다시 실행');
  await until(() => browser.run(`(({ disabled, ariaDisabled }) => disabled || ariaDisabled === 'true')(${BUTTONS}[0])`), '보내는 동안 막힘', 5000);
  await browser.run(`${BUTTONS}[0].click()`);
  await browser.shows(REASON);
  assert.equal(hub.posts.length, 1);
  assert.equal(await count(), 2, '실패하면 단추가 남는다');
  await shot('2-실패');

  hub.fail = false;
  await until(() => browser.run(`(({ disabled, ariaDisabled }) => !disabled && ariaDisabled !== 'true')(${BUTTONS}[0])`), '다시 누를 수 있음', 5000);
  await browser.run(`(() => { const [button] = ${BUTTONS}; button.click(); button.click(); })()`);
  await until(async () => await count() === 1, '다시 실행되면 단추가 사라짐', 8000);
  assert.deepEqual(hub.posts, Array(2).fill(['/api/assignments/41/rerun', { messageId: 7 }]));
  assert.equal(await browser.run('location.hash'), '#/issue/3', '보던 문제에 머문다');
  await shot('3-다시 실행함');
  assert.deepEqual(browser.errors, []);
}
