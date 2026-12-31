// 대화 화면: 날짜와 시각, 답변 복사, 미확인의 '직접 확인함', 등급의 뜻, 못 읽은 진행 기록. npm test 에서는 브라우저 없이 그려 본다.
// 화면까지 보려면: node test/talk-screen.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { pageServer } from '../server/api/page.js';
import { dayTitle, sameDay } from '../web/src/format.js';
import { openBrowser } from './browser.js';
import { sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const MEANINGS = { 판단: '코드를 읽고 판단만 함', 검사됨: '테스트를 실제로 돌림', 실행됨: '앱을 켜서 확인함', '사용자 확인': '내가 직접 눌러 봄' };
const at = (year, month, day, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime();
const YEAR = new Date().getFullYear();
const say = (id, sender, text, when, more = {}) => ({ id, sender, text, at: when, kind: null, files: [], into: null, fromIssue: null, approval: null, result: null, ...more });
const RESULT = {
  reportId: 70, result: 'done', details: '## 까닭\n\n- 잠금이 풀리지 않았습니다', level: '검사됨', commitMessage: '저장 단추 고침',
  checks: [{ reportId: 71, by: '화면', id: 'C1', what: '계산 시험', level: '검사됨', command: 'node --test a', reason: null }],
  unverified: [{ tag: 'U4', text: '다른 PC 에서는 보지 못했습니다', done: false }, { tag: 'U5', text: '느린 망에서는 보지 못했습니다', done: false }, { tag: 'U6', text: '이미 풀린 것', done: true }],
  originals: [{ id: 2, name: '화면' }], verified: null, files: { outside: [], unreported: [] },
};
const TALK = [
  say(1, 'user', '저장이 안 돼요', at(YEAR - 1, 12, 31, 23, 58)),
  say(2, 'owner', '살펴보겠습니다', at(YEAR - 1, 12, 31, 23, 59)),
  say(3, 'system', '허브가 다시 켜졌습니다', at(YEAR, 1, 1, 0, 1)),
  say(4, 'user', '어떻게 됐나요', at(YEAR, 1, 1, 9, 5)),
  say(5, 'owner', '**고쳤습니다**', at(YEAR, 1, 2, 10, 7), { result: RESULT }),
];
const viewOf = (messages, more = {}) => ({ issue: { id: 1, status: 'open', closedAt: null }, messages, logs: [], fileCount: 0, ...more });

test('날짜 글: 요일까지 적고, 해는 올해가 아닐 때만 적는다', () => {
  assert.equal(dayTitle(at(2026, 3, 4), at(2026, 12, 30)), '3월 4일 수요일');
  assert.equal(dayTitle(at(2025, 12, 31), at(2026, 1, 1)), '2025년 12월 31일 수요일');
  assert.equal(sameDay(at(2026, 1, 1, 0, 0), at(2026, 1, 1, 23, 59)), true);
  assert.equal(sameDay(at(2025, 12, 31, 23, 59), at(2026, 1, 1, 0, 0)), false);
  assert.equal(sameDay(at(2025, 1, 1), at(2026, 1, 1)), false);
});

// ── 브라우저 없이 그리기 ── 단추는 가짜로 바꿔 받은 값을 모은다. 접힌 것(Fold)은 진짜를 쓰되, 펼친 모습도 보게 처음 값만 바꿀 수 있다
let vite;
let talk;
let org;
let parts;
let toasts;
let buttons = [];
before(async () => {
  // 큰 부품 묶음은 읽는 데만 1분 넘게 걸려, 여기서 보지 않는 것은 빈 것으로 바꾼다. 진짜는 빌드한 화면에서 본다
  const empty = (...names) => names.map((name) => `export const ${name} = () => null;`).join('\n');
  const fakes = {
    '@astryxdesign/core/Button': 'export const Button = (props) => { globalThis.talkButtons.push(props); return null; };',
    '@astryxdesign/core/Lightbox': empty('Lightbox'),
    '@astryxdesign/core/Link': empty('Link'),
    '@astryxdesign/core/Dialog': empty('Dialog', 'DialogHeader'),
    '@astryxdesign/core/TabList': empty('Tab', 'TabList'),
    './CloudTask.jsx': empty('CloudOrg'),
    './Rich.jsx': 'export const Rich = ({ children }) => children;',
    './store.js': 'export const useHub = () => ({ online: true }); export const act = (work) => work();',
    './route.js': 'export const go = () => {}; export const issuePath = () => ""; export const useRoute = () => ({});',
  };
  const FOLD = /(export function Fold\([^]*?useState\()false/;
  const fake = {
    name: 'fake', enforce: 'pre',
    resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null),
    load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null),
    transform(code, id) { if (!id.endsWith('/parts.jsx')) return null; assert.match(code, FOLD); return code.replace(FOLD, '$1Boolean(globalThis.talkOpen)'); },
  };
  const root = path.join(ROOT, 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: path.join(os.tmpdir(), 'pgah-vite-talk'), logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  talk = await vite.ssrLoadModule('/src/Messages.jsx');
  org = await vite.ssrLoadModule('/src/Org.jsx');
  parts = await vite.ssrLoadModule('/src/parts.jsx');
  ({ toasts } = await vite.ssrLoadModule('/src/toasts.js'));
}, { timeout: 60_000 });
after(async () => { delete globalThis.talkButtons; delete globalThis.talkOpen; await vite?.close(); });

function draw(element, open = false) {
  buttons = []; globalThis.talkButtons = buttons; globalThis.talkOpen = open;
  const html = renderToStaticMarkup(element);
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ') };
}
const drawTalk = (view, open) => draw(createElement(talk.Messages, { view, onDetail() {} }), open);
const labelled = (label) => buttons.filter((item) => item.label === label);
// 잠깐 바꾼 전역(navigator·document·fetch)은 시험이 끝나면 되돌린다
function swap(t, name, value) {
  const was = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => { if (was) Object.defineProperty(globalThis, name, was); else delete globalThis[name]; });
}

test('날짜는 첫 말과 날이 바뀌는 자리에만 한 번 보이고, 허브의 줄도 셈에 넣는다', () => {
  const { html } = drawTalk(viewOf(TALK));
  const days = [...html.matchAll(/<div class="day">([^<]+)<\/div>/g)];
  assert.deepEqual(days.map((day) => day[1]), [at(YEAR - 1, 12, 31), at(YEAR, 1, 1), at(YEAR, 1, 2)].map((day) => dayTitle(day)));
  assert.ok(days[0][1].startsWith(`${YEAR - 1}년 `));
  assert.ok(days[1].index < html.indexOf('허브가 다시 켜졌습니다'), '허브의 줄 앞에서 날짜가 바뀐다');
  assert.ok(days[1].index > html.indexOf('살펴보겠습니다'));
  assert.equal(drawTalk(viewOf([])).html, '');
});

test('내 말에도 시각이 보인다', () => {
  const { text } = drawTalk(viewOf(TALK));
  assert.match(text, /나 23:58 저장이 안 돼요/);
  assert.match(text, /나 09:05 어떻게 됐나요/);
  assert.match(text, /오너 10:07/);
});

test('답변마다 복사 단추가 있고, 원문을 자세한 내용까지 복사한다', async (t) => {
  const taken = [];
  swap(t, 'navigator', { clipboard: { writeText: async (words) => { taken.push(words); } } });
  drawTalk(viewOf(TALK));
  const copies = labelled('답변 복사');
  assert.equal(copies.length, 2);
  for (const button of copies) await button.onClick();
  assert.deepEqual(taken, ['살펴보겠습니다', '**고쳤습니다**\n\n## 까닭\n\n- 잠금이 풀리지 않았습니다']);
  assert.equal(toasts.get().at(-1).title, '답변을 복사했습니다');
});

// 고른 글을 복사하는 브라우저의 옛 명령(execCommand)만 있는 문서
function oldPage(t, works) {
  const seen = { copied: null, left: 0 };
  const area = { style: {}, focus() {}, setSelectionRange() {}, remove() { seen.left -= 1; } };
  swap(t, 'document', { activeElement: null, body: { append() { seen.left += 1; } }, createElement: () => area, execCommand: () => { if (works) seen.copied = area.value; return works; } });
  return seen;
}
test('클립보드를 쓸 수 없는 접속에서는 다른 길로 복사한다', async (t) => {
  swap(t, 'navigator', {});
  const seen = oldPage(t, true);
  await parts.copy('원문');
  assert.deepEqual(seen, { copied: '원문', left: 0 });
});

test('복사에 실패하면 답변도 커밋 메시지도 실패했다고 알린다', async (t) => {
  swap(t, 'navigator', { clipboard: { writeText: async () => { throw new Error('denied'); } } });
  const seen = oldPage(t, false);
  drawTalk(viewOf(TALK));
  for (const label of ['답변 복사', '메시지 복사']) {
    await labelled(label).at(-1).onClick();
    const told = toasts.get().at(-1);
    assert.equal(told.title, '복사하지 못했습니다');
    assert.match(told.text, /직접 골라/);
    assert.equal(told.tone, 'error');
  }
  assert.equal(seen.left, 0);
});

test('미확인은 개수만 보이게 접혀 있고, 펼치면 남은 것에만 단추가 있어 그 번호를 보낸다', async (t) => {
  const folded = drawTalk(viewOf([TALK.at(-1)]));
  assert.match(folded.text, /미확인 2개 · 미확인이었다가 해결됨 1개/);
  assert.match(folded.text, /자세히[^]*확인한 항목 1개/);
  assert.doesNotMatch(folded.text, /다른 PC|이미 풀린 것|잠금이|계산 시험/);
  assert.equal(labelled('직접 확인함').length, 0);

  const posts = [];
  swap(t, 'fetch', async (url, options) => { posts.push([url, JSON.parse(options.body)]); return Response.json({ ok: true }); });
  assert.match(drawTalk(viewOf([say(5, 'owner', '끝', TALK[0].at, { result: { ...RESULT, checks: [] } })]), true).text, /다른 PC 에서는[^]*이미 풀린 것/);
  const confirms = labelled('직접 확인함');
  assert.equal(confirms.length, 2);
  await confirms[1].onClick();
  assert.deepEqual(posts, [['/api/reports/70/confirm-unverified', { tag: 'U5' }]]);
});

test('내가 확인해 닫은 미확인은 그렇다고 적고, 서버가 byUser 를 주지 않아도 깨지지 않는다', () => {
  const closed = (more) => drawTalk(viewOf([say(5, 'owner', '끝', TALK[0].at, { result: { ...RESULT, checks: [], unverified: [{ tag: 'U4', text: '본 것', done: true, ...more }] } })]), true).text;
  assert.match(closed({ byUser: true }), /미확인이었다가 해결됨 1개[^]*본 것 내가 직접 확인함/);
  assert.doesNotMatch(closed({ byUser: false }), /직접 확인함/);
  assert.doesNotMatch(closed({}), /직접 확인함/);
  assert.equal(labelled('직접 확인함').length, 0);
});

test('확인한 항목과 보고 원문에 네 등급의 뜻이 글로 보이고, 모르는 등급이 와도 깨지지 않는다', () => {
  const report = { id: 71, at: TALK[0].at, summary: '끝', level: '새 등급', checks: [{ id: 'C1', what: '계산 시험', level: 'constructor' }], body: {}, files: { outside: [], unreported: [], unfounded: [], changed: [] } };
  for (const { text } of [drawTalk(viewOf([TALK.at(-1)]), true), draw(createElement(org.Reports, { reports: [report] }))]) {
    for (const [name, meaning] of Object.entries(MEANINGS)) assert.ok(text.includes(`${name} ${meaning}`), name);
  }
  const { html } = draw(createElement(parts.Level, { is: '새 등급' }));
  assert.equal(html, '<span class="level l1">새 등급</span>');
  assert.equal(draw(createElement(parts.Level, { is: null })).html, '');
  assert.doesNotMatch(draw(createElement(org.Reports, { reports: [{ ...report, level: null, checks: [] }] })).text, /판단만/, '등급이 없는 검증자의 보고에는 뜻도 없다');
});

test('진행 기록을 못 읽으면 까닭과 다시 읽기를 보이고, 읽는 중과 빈 기록과 가린다', () => {
  const body = (props) => draw(createElement(talk.LogBody, props)).text;
  const failed = body({ data: null, error: '서버 오류' });
  assert.match(failed, /진행 기록을 읽지 못했습니다: 서버 오류 다시 읽기/);
  assert.doesNotMatch(failed, /기록이 없습니다|읽는 중/);
  assert.match(body({ data: null, error: null }), /읽는 중/);
  assert.match(body({ data: { items: [], more: false }, error: null }), /기록이 없습니다/);
  const item = { id: 1, at: TALK[0].at, who: '화면', act: '읽음', target: 'a.js', failed: false, output: null };
  assert.match(body({ data: { items: [item], more: false }, error: '끊김' }), /읽지 못했습니다: 끊김[^]*a\.js/, '앞서 읽은 것은 남는다');
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창과 좁은 창에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 허브 ──
async function fakeHub(dist) {
  const hub = { posts: [], logFails: true };
  const assignment = { id: 2, parentId: 1, role: 'lead', name: '화면', goal: '저장 단추를 고친다', status: 'accepted', statusLabel: '끝남', mark: 'ok', hold: null, line: '끝남', blocker: null, since: null, stall: null, resetsAt: null, spent: { ms: 0, since: null }, paid: null, provider: 'fake', level: '검사됨', canStop: false, canRetry: false };
  const root = { ...assignment, id: 1, parentId: null, role: 'owner', name: '오너', goal: null, level: null };
  const files = { outside: [], unreported: [], unfounded: [], changed: [] };
  const view = {
    issue: { id: 1, projectId: 1, title: '저장이 안 됨', status: 'open', mergedInto: null, level: 'L1', models: null, heldAt: null, closedAt: null, spent: { ms: 0, since: null }, paid: null },
    cloud: null, mark: 'wait', progress: null, why: null, blocker: null, step: 2, skipped: [], todos: [], assignments: [root, assignment], rootId: 1, canStop: false,
    messages: structuredClone(TALK), logs: [{ after: 4, count: 3, failed: 1 }], questions: [], memories: [], tidies: [], approvals: [], fileCount: 0, cost: 0,
  };
  view.messages[4].text = '**고쳤습니다**\n\n저장 단추를 눌러도 되지 않던 것을 고쳤습니다.';
  const detail = { ...assignment, roleLabel: '담당', context: null, paths: ['web'], readOnly: false, checks: [], model: null, sendBacks: 0, reason: null, rules: [], card: null, open: [], reports: [{ id: 71, at: TALK[4].at, result: 'done', summary: '고침', level: '검사됨', checks: RESULT.checks, files, body: {} }] };
  const state = {
    projects: [{ id: 1, name: '가게', path: 'C:\\work\\shop', isHub: false, moving: 0, missing: false, codegraph: false }], removed: [], agents: [], tools: [], issues: [], todos: [], models: [], usage: [], limits: [], guard: null,
    roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} },
    logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
  };
  const page = pageServer({ dir: dist });
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); return; }
    if (pathname === '/api/state') { send(200, state); return; }
    if (pathname === '/api/issues') { send(200, { items: [], more: false }); return; }
    if (pathname === '/api/issues/1') { send(200, view); return; }
    if (pathname === '/api/issues/1/log') { if (hub.logFails) send(500, { error: '기록 파일이 잠겨 있습니다' }); else send(200, { items: [{ id: 1, at: TALK[3].at, who: '화면', act: '읽음', target: 'web/save.js', failed: false, output: null }], more: false }); return; }
    if (pathname === '/api/assignments/2') { send(200, detail); return; }
    if (pathname === '/api/reports/70/confirm-unverified') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      hub.posts.push(body);
      Object.assign(view.messages[4].result.unverified.find((item) => item.tag === body.tag), { done: true, byUser: true });
      send(200, { ok: true });
      return;
    }
    if (pathname.startsWith('/api/')) { send(200, []); return; }
    page(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, { url: `http://127.0.0.1:${server.address().port}/#/issue/1`, close: () => { server.closeAllConnections(); server.close(); } });
}

// ── 눌러 보기 ── 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 1000, false], ['좁은 창', 390, 844, true]];
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-talk-screen-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    const ends = await Promise.allSettled(SCREENS.map(async (screen, index) => {
      const hub = await fakeHub(dist);
      let browser = null;
      try { browser = await openBrowser(path.join(base, `edge-${index}`)); await walk(hub, browser, folder, ...screen); } finally { await browser?.close(); hub.close(); }
    }));
    // PC 가 붐비면 끝내라고 한 브라우저가 사라지는 데 몇 분이 걸린다. 할 일은 끝났으니 기다리지 않는다
    for (const handle of process._getActiveHandles()) if (handle.spawnfile?.endsWith('.exe') && handle.spawnfile !== process.execPath) handle.unref();
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally {
    // 브라우저가 아직 붙들고 있는 파일 때문에 오래 멈춰, 실패한 까닭을 가리지 않게 한다
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 }); } catch (error) { console.error(`임시 폴더를 지우지 못함: ${base} · ${error.message}`); }
  }
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  const shot = async (name) => { await sleep(300); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const spills = () => browser.run("(() => { const own = document.querySelector('dialog[open]') ?? document.querySelector('.chat'); const edge = own.getBoundingClientRect(); return [...own.querySelectorAll('*')].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 1 && !item.closest('svg') && getComputedStyle(item).position !== 'fixed' && (box.right > edge.right + 1 || box.left < edge.left - 1); }).map((item) => { const box = item.getBoundingClientRect(); return [Math.round(box.left), Math.round(box.right), item.outerHTML.slice(0, 200), item.parentElement.outerHTML.slice(0, 200)].join(' | '); }); })()");
  const open = async () => { await browser.open('about:blank'); await browser.open(hub.url); await browser.shows('고쳤습니다'); };
  // 클립보드를 흉내 낸다. 'plain' 은 http 로 연 휴대폰처럼 navigator.clipboard 가 없는 것, 'blocked' 는 옛 명령까지 막힌 것
  const clipboard = (kind) => browser.run(`(() => {
    window.taken = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: ${kind === 'works' ? '{ writeText: async (words) => { window.taken = words; } }' : 'undefined'} });
    document.execCommand = () => { if (${kind === 'blocked'}) return false; window.taken = document.activeElement.value; return true; };
  })()`);
  const pressLast = async () => {
    const spot = await browser.run("(() => { const button = [...document.querySelectorAll('[data-answer] .who button')].at(-1); button.scrollIntoView({ block: 'center' }); const box = button.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()");
    for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...spot, button: 'left', clickCount: 1 });
  };
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await open();

  // 처음 열면 마지막 답변의 첫머리가 보인다. 다 들어가면 맨 아래다
  const seen = await browser.run("(() => { const chat = document.querySelector('.chat').getBoundingClientRect(); const last = [...document.querySelectorAll('[data-answer]')].at(-1).getBoundingClientRect(); return last.top >= chat.top && last.top < chat.bottom; })()");
  assert.ok(seen, `${label}: 마지막 답변의 첫머리`);
  const text = await browser.text();
  for (const day of [TALK[0], TALK[2], TALK[4]]) assert.equal(text.split(dayTitle(day.at)).length, 2, `${label}: ${dayTitle(day.at)}`);
  for (const time of ['23:58', '09:05', '10:07']) assert.ok(text.includes(time), time);
  assert.doesNotMatch(text, /다른 PC 에서는|계산 시험|잠금이 풀리지/, '자세한 것은 접혀 있다');
  assert.deepEqual(await spills(), []); await shot('1-대화');

  const whole = `${'**고쳤습니다**\n\n저장 단추를 눌러도 되지 않던 것을 고쳤습니다.'}\n\n${RESULT.details}`;
  for (const kind of ['works', 'plain']) {
    await clipboard(kind); await pressLast();
    await until(() => browser.run('window.taken'), `복사(${kind})`, 8000);
    assert.equal(await browser.run('window.taken'), whole);
    await browser.shows('답변을 복사했습니다');
  }
  await clipboard('blocked'); await pressLast();
  await browser.shows('복사하지 못했습니다');
  assert.equal(await browser.run("document.querySelectorAll('body > textarea').length"), 0);
  await shot('2-복사 실패');

  await browser.press('진행 기록 3개 · 실패 1');
  await browser.shows('진행 기록을 읽지 못했습니다: 기록 파일이 잠겨 있습니다');
  assert.deepEqual(await spills(), []); await shot('3-진행 기록을 못 읽음');
  hub.logFails = false;
  await browser.press('다시 읽기');
  await browser.shows('web/save.js');
  assert.doesNotMatch(await browser.text(), /읽지 못했습니다/);

  await browser.press('확인한 항목 1개');
  for (const meaning of Object.values(MEANINGS)) await browser.shows(meaning);
  assert.deepEqual(await spills(), []); await shot('4-등급의 뜻');
  await browser.press('확인한 항목 1개');

  await browser.press('미확인 2개 · 미확인이었다가 해결됨 1개');
  await browser.shows('다른 PC 에서는 보지 못했습니다');
  assert.deepEqual(await spills(), []); await shot('5-미확인');
  await browser.press('직접 확인함');
  await browser.shows('미확인 1개 · 미확인이었다가 해결됨 2개');
  await browser.shows('내가 직접 확인함');
  assert.deepEqual(hub.posts, [{ tag: 'U4' }]);
  await shot('6-직접 확인함');
  await open();
  await browser.shows('미확인 1개 · 미확인이었다가 해결됨 2개'); // 새로 고쳐도 해결된 것이다

  await browser.press('화면'); // 보고 원문을 연다
  await until(() => browser.run("Boolean(document.querySelector('dialog[open]'))"), '배정 창', 8000);
  await browser.run("[...document.querySelectorAll('dialog[open] button, dialog[open] [role=tab]')].find((item) => item.innerText.startsWith('보고 원문')).click()");
  for (const meaning of Object.values(MEANINGS)) await browser.shows(meaning);
  assert.deepEqual(await spills(), []); await shot('7-보고 원문');
  assert.deepEqual(browser.errors, []);
}
