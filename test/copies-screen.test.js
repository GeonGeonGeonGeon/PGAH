// 설정의 사본 방식 칸. npm test 에서는 화면에 쓰는 글만 본다.
// 화면까지 보려면: node test/copies-screen.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하고 30초쯤 걸린다.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { pageServer } from '../server/api/page.js';
import { copyState, copyWhy, size } from '../web/src/format.js';
import { openBrowser } from './browser.js';
import { sleep, until } from './lab.js';

test('켤 수 없는 까닭은 쉬운 말로 풀고, 모르는 글은 온 그대로 보인다', () => {
  assert.equal(copyWhy('git 저장소가 아님'), '이 폴더는 git 저장소가 아닙니다. 사본은 git 으로 만들고 합칩니다.');
  assert.equal(copyWhy('안에 다른 git 저장소가 있음: lib/a/, lib/b/'), '프로젝트 안에 다른 git 저장소가 들어 있습니다: lib/a/, lib/b/');
  assert.equal(copyWhy('일부 기록만 받은 저장소(shallow clone)임'), '저장소의 지난 기록을 일부만 받아 둔 폴더입니다. 기록을 모두 받으면 켤 수 있습니다.');
  assert.equal(copyWhy('git 이 이 폴더를 읽지 못함: fatal: a\nb'), 'git 이 이 폴더를 읽지 못했습니다. git 이 알린 말: fatal: a\nb');
  assert.equal(copyWhy('새로 생긴 까닭입니다'), '새로 생긴 까닭입니다');
  for (const nothing of [null, undefined, '']) assert.equal(copyWhy(nothing), '까닭을 알 수 없습니다.');
});

test('사본의 상태와 크기를 글로 바꾼다. 모르는 상태가 와도 깨지지 않는다', () => {
  assert.deepEqual(['working', 'merging', 'kept', 'merged', '새 상태'].map(copyState), ['일하는 중', '합치는 중', '합치지 않은 내용이 있음', '합침', '상태를 알 수 없음']);
  assert.deepEqual([0, 2048, 5 * 1024 ** 2, 1024 ** 3 - 1, 3.25 * 1024 ** 3].map(size), ['1KB', '2KB', '5.0MB', '1024.0MB', '3.3GB']);
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창과 좁은 창에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 허브 ──

const ROOT = path.join(import.meta.dirname, '..');
const MB = 1024 ** 2;
const LONG = `설정/${'아주긴폴더이름'.repeat(8)}/${'a'.repeat(90)}.json`;
const none = { on: false, able: true, why: null, place: 'C:\\Users\\me\\.pgah-copies\\0a1b2c3d', carry: [], left: [], copies: [] };
const copy = (name, state, issueId, title, bytes) => ({ name, issueId, title, assignmentId: issueId * 10, state, bytes });
const PROJECTS = {
  꺼짐: none,
  켜짐: { ...none, on: true, carry: null }, // 한 번도 고르지 않은 프로젝트
  못켬: { ...none, able: false, why: 'git 저장소가 아님', place: null },
  안담김: { ...none, left: ['.env', 'build', LONG] },
  사본남음: { ...none, on: true, copies: [copy('a', 'working', 1, '목록 화면을 빠르게', 310 * MB), copy('b', 'merging', 2, '저장 단추 고치기', 300 * MB), copy('c', 'kept', 3, `로그인 화면 ${'길고 긴 제목 '.repeat(12)}`, 420 * MB), copy('d', 'merged', 4, '글꼴 바꾸기', 12 * MB)] },
  완료함: { ...none, on: true, copies: [copy('e', 'merged', 5, '끝난 일', MB)] },
  옛허브: null,
  켠뒤못씀: { ...none, on: true, able: false, why: '하위 저장소(submodule)가 있음' },
};

async function fakeHub(dist) {
  const names = Object.keys(PROJECTS);
  const hub = { copies: structuredClone(PROJECTS), posts: [], old: false, broken: null };
  const state = () => ({
    projects: names.map((name, index) => ({ id: index + 1, name, path: `C:\\work\\${name}`, isHub: false, moving: 0, missing: false, codegraph: false, ...(!hub.old && hub.copies[name] && { copies: hub.copies[name].on }) })),
    removed: [], agents: [], tools: [], issues: [], todos: [], models: [], usage: [], limits: [], guard: null,
    roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} },
    logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
  });
  const change = (name, removing, body) => {
    const own = hub.copies[name];
    if (removing) {
      const found = own.copies.find((item) => item.name === body.name);
      if (!found || ['working', 'merging'].includes(found.state)) return [400, { error: '일하는 중인 사본은 지울 수 없습니다' }];
      own.copies = own.copies.filter((item) => item !== found);
      return [200, own];
    }
    if (body.on && !own.able) return [400, { error: '켤 수 없습니다' }];
    const all = [...own.carry, ...own.left];
    Object.assign(own, body, body.carry && { left: all.filter((item) => !body.carry.includes(item)) });
    return [200, own];
  };
  const page = pageServer({ dir: dist });
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); return; }
    if (pathname === '/api/state') { send(200, state()); return; }
    const [, id, removing] = /^\/api\/projects\/(\d+)\/copies(\/remove)?$/.exec(pathname) ?? [];
    if (id) {
      const name = names[id - 1];
      if (hub.old || !hub.copies[name]) { send(404, { error: '없는 주소입니다' }); return; }
      if (hub.broken === name) { send(500, { error: '서버 오류가 났습니다' }); return; }
      if (request.method === 'GET') { send(200, hub.copies[name]); return; }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      hub.posts.push([name, removing ? 'remove' : 'set', body]);
      send(...change(name, removing, body));
      return;
    }
    if (pathname === '/api/cleanup') { send(200, { issues: [], days: 30, bytes: 0, busy: false }); return; }
    if (pathname === '/api/issues') { send(200, { items: [], more: false }); return; }
    if (pathname.startsWith('/api/')) { send(200, []); return; }
    page(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, { url: `http://127.0.0.1:${server.address().port}/#/settings`, close: () => { server.closeAllConnections(); server.close(); } });
}

// ── 눌러 보기 ──

// 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 1500, false], ['좁은 창', 390, 844, true]];
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-copies-screen-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 60_000 });
    console.log('✓ 임시 폴더에 빌드');
    const ends = await Promise.allSettled(SCREENS.map(async (screen, index) => {
      const hub = await fakeHub(dist);
      let browser = null;
      try {
        browser = await openBrowser(path.join(base, `edge-${index}`));
        await walk(hub, browser, folder, ...screen);
      } finally { await browser?.close(); hub.close(); }
    }));
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } // 브라우저가 폴더를 놓은 뒤에 지운다
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  // 프로젝트 이름이 든 줄의 칸. 없으면 null
  const block = (name) => `([...document.querySelectorAll('.settings .rows > div')].find((item) => item.querySelector('.copies') && item.querySelector('.row .grow')?.firstChild.textContent === ${JSON.stringify(name)})?.querySelector('.copies') ?? null)`;
  const textOf = (name) => browser.run(`${block(name)}?.innerText ?? null`);
  const has = (name, words) => until(async () => (await textOf(name))?.includes(words), `${name}: ${words}`, 8000).catch(async (error) => { throw new Error(`${error.message}\n--- 칸 ---\n${await textOf(name)}`); });
  // 진짜 마우스로 가운데를 누른다
  const click = async (find, what) => {
    const at = await until(() => browser.run(`(() => { const item = ${find}; if (!item || item.disabled) return null; item.scrollIntoView({ block: 'center' }); const box = item.getBoundingClientRect(); return box.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null; })()`), `누를 것: ${what}`, 8000);
    for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const button = (name, words, index = 0) => `[...${block(name)}.querySelectorAll('button')].filter((item) => item.innerText.includes(${JSON.stringify(words)}))[${index}]`;
  const toggle = (name) => `${block(name)}.querySelector('input')`;
  const isOn = (name) => browser.run(`${toggle(name)}.checked`);
  const isLocked = (find) => browser.run(`(() => { const item = ${find}; return item.disabled || item.getAttribute('aria-disabled') === 'true'; })()`);
  const free = (find) => until(async () => !await isLocked(find), '다시 누를 수 있음', 8000);
  const dialog = "[...document.querySelectorAll('dialog[open], [role=alertdialog]')].at(-1)";
  const inDialog = (words) => `[...(${dialog}?.querySelectorAll('button') ?? [])].find((item) => item.innerText.trim() === ${JSON.stringify(words)})`;
  const closed = () => until(async () => !await browser.run(`Boolean(${dialog})`), '창이 닫힘', 8000);
  // 칸 밖으로 나간 것과 옆으로 밀리는 화면
  const spills = () => browser.run(`(() => {
    const out = [...document.querySelectorAll('.copies')].flatMap((own) => { const edge = own.getBoundingClientRect(); return [...own.querySelectorAll('*')].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 1 && (box.right > edge.right + 1 || box.left < edge.left - 1); }).map((item) => item.className + ' ' + item.innerText?.slice(0, 40)); });
    const body = document.querySelector('.body');
    if (body.scrollWidth > body.clientWidth + 1) out.push('화면이 옆으로 밀림 ' + body.scrollWidth + ' > ' + body.clientWidth);
    return out;
  })()`);
  const step = (text) => console.log(`✓ ${label}: ${text}`);
  const shot = async (name) => { await sleep(300); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const show = (name) => browser.run(`${block(name)}.parentElement.scrollIntoView({ block: 'start' })`);
  const open = async () => { await browser.open('about:blank'); await browser.open(hub.url); };

  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await open();

  for (const name of ['꺼짐', '켜짐', '못켬', '안담김', '사본남음', '켠뒤못씀']) await has(name, '사본 방식');
  assert.match(await textOf('꺼짐'), /같은 파일을 기다리지 않습니다[^]*합쳐질 때까지 프로젝트 폴더에 보이지 않습니다/);
  assert.doesNotMatch(await textOf('꺼짐'), /남아 있는 사본|담기지 않는 것/);
  assert.deepEqual([await isOn('꺼짐'), await isLocked(toggle('꺼짐'))], [false, false]);
  assert.deepEqual([await isOn('켜짐'), await isLocked(toggle('켜짐'))], [true, false]);
  await has('못켬', '이 프로젝트에서는 켤 수 없습니다. 이 폴더는 git 저장소가 아닙니다');
  assert.deepEqual([await isOn('못켬'), await isLocked(toggle('못켬'))], [false, true]);
  await has('켠뒤못씀', '지금은 사본을 만들 수 없습니다. 안에 다른 저장소를 이어 둔 것');
  assert.deepEqual([await isOn('켠뒤못씀'), await isLocked(toggle('켠뒤못씀'))], [true, false], '켜 둔 것은 끌 수 있다');
  assert.equal(await textOf('옛허브'), null);
  await has('완료함', '남아 있는 사본 1개');
  hub.copies.완료함.copies = []; // 완료한 문제의 사본을 서버가 뒤에서 지웠다. 끝에서 화면도 따라왔는지 본다
  assert.deepEqual(await spills(), []);
  await show('꺼짐'); await shot('1-꺼짐 켜짐 못켬');

  await browser.run(`${toggle('못켬')}.click()`); await sleep(200);
  assert.equal(hub.posts.length, 0, '누르기 전에는, 또 누를 수 없는 것을 눌러서는 아무것도 보내지 않는다');
  await click(toggle('꺼짐'), '꺼짐 스위치');
  await until(() => isOn('꺼짐'), '켜짐으로 바뀜', 8000);
  await free(toggle('꺼짐'));
  await click(toggle('꺼짐'), '꺼짐 스위치');
  await until(async () => hub.posts.length === 2 && !await isOn('꺼짐'), '꺼짐으로 바뀜', 8000);
  assert.deepEqual(hub.posts, [['꺼짐', 'set', { on: true }], ['꺼짐', 'set', { on: false }]]);
  step('꺼짐·켜짐·못 켬이 맞게 보이고, 스위치를 누를 때만 보낸다');

  await has('안담김', '사본에 담기지 않는 것 3개');
  assert.doesNotMatch(await textOf('안담김'), /\.env/, '접어 둔다');
  await click(button('안담김', '담기지 않는 것'), '담기지 않는 것');
  await has('안담김', '.env');
  const box = `[...${block('안담김')}.querySelectorAll('.pick')].find((item) => item.innerText.trim() === '.env')?.querySelector('input')`;
  await click(box, '.env');
  await has('안담김', '사본에 담기지 않는 것 2개 · 담기로 한 것 1개');
  assert.deepEqual(hub.posts.at(-1), ['안담김', 'set', { carry: ['.env'] }]);
  assert.equal(await browser.run(`${box}.checked`), true, '고른 것도 목록에 남아 다시 뺄 수 있다');
  assert.deepEqual(await spills(), []);
  await show('안담김'); await shot('2-담을 것 고르기');
  await free(box);
  await click(box, '.env');
  await has('안담김', '사본에 담기지 않는 것 3개');
  assert.deepEqual(hub.posts.at(-1), ['안담김', 'set', { carry: [] }]);
  step('담기지 않는 것을 알리고, 고르고 뺄 수 있다');

  await has('사본남음', '남아 있는 사본 4개 · 1.0GB · 합치지 않은 것 1개');
  assert.doesNotMatch(await textOf('사본남음'), /글꼴 바꾸기/, '접어 둔다');
  await click(button('사본남음', '남아 있는 사본'), '남아 있는 사본');
  for (const words of ['글꼴 바꾸기', '일하는 중 · 배정 #10 · 310.0MB', '합치는 중', '합치지 않은 내용이 있음', '합침']) await has('사본남음', words);
  for (const [index, locked] of [true, true, false, false].entries()) assert.equal(await isLocked(button('사본남음', '지우기', index)), locked, `지우기 ${index}`);
  assert.deepEqual(await spills(), []);
  await show('사본남음'); await shot('3-남은 사본');

  const before = hub.posts.length;
  await click(button('사본남음', '지우기', 2), '합치지 않은 것 지우기');
  await until(() => browser.run(`${dialog}?.innerText.includes('아직 합치지 않은 내용이 들어 있습니다') ?? false`), '묻는 창', 8000);
  await shot('4-지우기 전에 묻기');
  await click(inDialog('그만두기'), '그만두기');
  await closed();
  assert.equal(hub.posts.length, before, '그만두면 지우지 않는다');
  await click(button('사본남음', '지우기', 2), '합치지 않은 것 지우기');
  await click(inDialog('내용까지 지우기'), '내용까지 지우기');
  await has('사본남음', '남아 있는 사본 3개 · 622.0MB');
  assert.deepEqual(hub.posts.at(-1), ['사본남음', 'remove', { name: 'c' }]);
  await closed();
  await free(button('사본남음', '지우기', 2));
  await click(button('사본남음', '지우기', 2), '합친 것 지우기');
  await has('사본남음', '남아 있는 사본 2개');
  assert.deepEqual(hub.posts.at(-1), ['사본남음', 'remove', { name: 'd' }]);
  step('남은 사본의 개수와 크기가 보이고, 합치지 않은 것은 묻고 지운다');

  await until(async () => !(await textOf('완료함')).includes('남아 있는 사본'), '서버가 지운 사본이 화면에서도 없어짐', 20_000);
  step('서버가 뒤에서 지운 사본은 저절로 없어진다');

  hub.broken = '켜짐';
  await open();
  await has('켜짐', '사본 방식의 상태를 읽지 못했습니다: 서버 오류가 났습니다');
  await has('꺼짐', '사본 방식');
  hub.broken = null;
  await click(button('켜짐', '다시 읽기'), '다시 읽기');
  await has('켜짐', '켜면 작업마다');
  step('읽지 못하면 알리고 다시 읽는다');

  hub.old = true;
  await open();
  for (const words of ['AI 모델', '프로젝트 추가', '담당과 기억', '등록한 기기', '등록된 툴', '오래된 파일', '버전']) await browser.shows(words);
  await sleep(500);
  assert.equal(await browser.run("document.querySelectorAll('.copies').length"), 0);
  assert.doesNotMatch(await browser.text(), /사본 방식|하지 못했습니다/);
  await browser.run("[...document.querySelectorAll('.settings h2')].find((item) => item.innerText === '프로젝트').scrollIntoView()");
  await shot('5-API 없음');
  step('API 가 없는 허브에서는 칸이 없고 설정의 나머지는 그대로다');
  assert.deepEqual(browser.errors, []);
}
