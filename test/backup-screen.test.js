// 설정의 백업 상자. npm test 에서는 브라우저 없이 상자를 그려 경우마다의 글과 단추를 본다.
// 화면까지 보려면: node test/backup-screen.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다. 진짜 백업은 만들지 않는다.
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
import { backupKind, sameDrive } from '../web/src/format.js';
import { openBrowser } from './browser.js';
import { sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const MB = 1024 ** 2;
const HOUR = 60 * 60_000;
const HOME = 'C:\\PGAH\\data\\backups';
const COMMAND = 'node scripts/restore.js';
const REASON = 'D:\\백업 폴더를 찾을 수 없습니다';
const noon = new Date().setHours(12, 0, 0, 0); // 자정 가까이에 돌려도 '오늘' 이 바뀌지 않게 한다
const never = { folder: HOME, defaultFolder: HOME, running: false, last: null, failed: null, list: [], restoreCommand: COMMAND };
const fine = { ...never, last: { at: noon, bytes: 12 * MB }, list: [{ name: '낡은것', at: noon - 48 * HOUR, bytes: 9 * MB, kind: 'update' }, { name: '새것', at: noon, bytes: 12 * MB, kind: 'daily' }] };

test('두 폴더가 같은 드라이브인지 경로로 가리고, 알 수 없으면 null 이다', () => {
  assert.equal(sameDrive(HOME, HOME), true);
  assert.equal(sameDrive('c:/backup', HOME), true);
  assert.equal(sameDrive('D:\\backup', HOME), false);
  assert.equal(sameDrive('\\\\nas\\backup', HOME), false);
  assert.equal(sameDrive('/mnt/disk/backup', '/home/me/PGAH/data/backups'), null);
});

test('모르는 종류의 백업이 와도 깨지지 않는다', () => {
  assert.equal(new Set(['daily', 'db', 'update', '새 종류'].map(backupKind)).size, 4);
  assert.equal(backupKind(undefined), '그 밖의 백업');
});

// ── 브라우저 없이 그리기 ── 단추는 가짜로 바꿔 받은 값을 모은다. 접힌 것(Fold)은 진짜를 써서 접혀 있는지도 본다
const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
let page;
let buttons = [];
before(async () => {
  const fakes = {
    '@astryxdesign/core/Button': 'export const Button = (props) => { globalThis.backupButtons.push(props); return null; };',
    './store.js': 'export const useHub = () => ({ online: true }); export const act = (work) => work();',
    './route.js': 'export const go = () => {}; export const issuePath = () => ""; export const useRoute = () => ({});',
    './Projects.jsx': 'export const FolderPicker = () => null;',
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  const root = path.join(ROOT, 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  page = await vite.ssrLoadModule('/src/Backups.jsx');
}, { timeout: 60_000 });
after(async () => { delete globalThis.backupButtons; await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const draw = (data, more = {}) => drawn(page.BackupBox, { data, ...more });
// 접힌 '복구하는 방법' 의 안
const steps = (data) => drawn(page.RestoreSteps, { command: data.restoreCommand, list: data.list });
function drawn(part, props) {
  buttons = []; globalThis.backupButtons = buttons;
  const html = renderToStaticMarkup(createElement(part, props));
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' '), labels: buttons.map((item) => item.label) };
}

test('정상: 마지막 백업의 때와 크기, 백업할 곳, 같은 드라이브의 위험을 보이고 목록과 복구 방법은 접어 둔다', () => {
  const { html, text, labels } = draw(fine);
  assert.match(text, /마지막 백업 오늘 12:00 · 12\.0MB/);
  assert.match(text, /백업할 곳 · 기본 자리/);
  assert.ok(text.includes(HOME));
  assert.match(text, /같은 드라이브에 있습니다[^]*함께 잃습니다/);
  assert.match(text, /남아 있는 백업 2개/);
  assert.match(text, /복구하는 방법/);
  assert.doesNotMatch(text, /낡은것|scripts\/restore|하지 못했습니다|적이 없습니다/);
  assert.doesNotMatch(html, /role="alert"/);
  assert.deepEqual(labels, ['지금 백업', '바꾸기']);
});

test('다른 드라이브면 위험을 알리지 않고, 경로로 알 수 없으면 그럴 수 있다고만 한다', () => {
  assert.doesNotMatch(draw({ ...fine, folder: 'D:\\백업' }).text, /함께 잃습니다|기본 자리/);
  const linux = draw({ ...fine, folder: '/mnt/disk', defaultFolder: '/home/me/PGAH/data/backups' }).text;
  assert.match(linux, /같은 디스크에 있는 폴더라면/);
  assert.doesNotMatch(linux, /같은 드라이브에 있습니다/);
});

test('백업한 적 없음: 그렇다고 알리고 지금 백업을 누를 수 있다', () => {
  let ran = 0;
  const { text, labels } = draw(never, { onRun: () => { ran += 1; } });
  assert.match(text, /아직 백업한 적이 없습니다/);
  assert.doesNotMatch(text, /남아 있는 백업/);
  assert.deepEqual(labels, ['지금 백업', '바꾸기']);
  buttons[0].onClick();
  assert.equal(ran, 1);
});

const commandsIn = (html) => [...html.matchAll(/<pre[^>]*>([^<]*)<\/pre>/g)].map(([, command]) => command.replaceAll('&quot;', '"'));
// 누른 단추가 실제로 복사하는 글
async function copied(t) {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const texts = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (text) => { texts.push(text); } } } });
  t.after(() => Object.defineProperty(globalThis, 'navigator', own));
  for (const button of buttons) await button.onClick();
  return texts;
}

test('복구 순서: 가장 새 백업으로 복구하는 명령을 앞에 두고, 고른 백업과 되돌리기도 보이며, 보이는 그대로 복사한다', async (t) => {
  const command = 'node "C:\\내 허브\\scripts\\restore.js"';
  const { html, text, labels } = steps({ ...fine, restoreCommand: command });
  const all = [`${command} --latest`, `${command} 이름`, `${command} --undo`];
  assert.deepEqual(commandsIn(html), all);
  assert.match(text, /허브를 끕니다[^]*가장 새 백업\(오늘 12:00\)으로 복구합니다[^]*'복구했습니다' 라고 나온 것을 본 뒤에 허브를 켭니다[^]*다른 백업으로 복구하기[^]*'남아 있는 백업' 에 보이는 이름[^]*방금 한 복구 되돌리기[^]*'복구를 되돌렸습니다'/);
  assert.deepEqual(labels, ['복구 명령 복사', '고른 백업 명령 복사', '되돌리기 명령 복사']);
  assert.deepEqual(await copied(t), all);
});

test('복구할 백업이 없으면 그렇다고 알리고, 되지 않을 명령은 보이지 않는다. 앞서 한 복구는 되돌릴 수 있다', () => {
  const { html, text, labels } = steps(never);
  assert.match(text, /복구할 백업이 보이지 않습니다/);
  assert.deepEqual(commandsIn(html), [`${COMMAND} --undo`]);
  assert.deepEqual(labels, ['되돌리기 명령 복사']);
});

test('화면에 적은 옵션과 끝났다는 말은 진짜 복구 명령에 있는 것이다', () => {
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'restore.js'), 'utf8');
  for (const words of ["option === '--latest'", "option === '--undo'", 'item.name === option', '`복구했습니다', "'복구를 되돌렸습니다'"]) assert.ok(script.includes(words), words);
});

test('실패: 까닭과 할 일을 눈에 띄게 보이고, 앞서 성공한 백업도 그대로 보인다. 그 뒤에 성공했으면 보이지 않는다', () => {
  const { html, text, labels } = draw({ ...fine, failed: { at: noon + HOUR, reason: REASON } });
  assert.match(html, /class="box bad" role="alert"/);
  assert.match(text, /백업하지 못했습니다 오늘 13:00/);
  assert.ok(text.includes(`까닭: ${REASON}`));
  assert.match(text, /할 일: [^]*'다시 백업'/);
  assert.match(text, /마지막 백업 오늘 12:00/);
  assert.deepEqual(labels, ['다시 백업', '바꾸기']);
  assert.match(draw({ ...never, failed: { at: noon, reason: '' } }).text, /까닭: 알 수 없습니다[^]*아직 백업한 적이 없습니다/);
  assert.doesNotMatch(draw({ ...fine, failed: { at: noon - HOUR, reason: REASON } }).text, /하지 못했습니다/);
});

test('백업 중: 진행 중이라고 알리고 또 누르거나 곳을 바꿀 수 없다', () => {
  const { text, labels } = draw({ ...fine, running: true, failed: { at: noon + HOUR, reason: REASON } });
  assert.match(text, /백업하는 중/);
  assert.doesNotMatch(text, /하지 못했습니다/);
  assert.deepEqual(labels, ['바꾸기']);
  assert.equal(buttons[0].isDisabled, true);
});

test('주소 없음: 재시작하면 쓸 수 있다고만 하고, 읽는 중이나 읽지 못한 것과 가린다', () => {
  const old = draw(null);
  assert.match(old.text, /허브를 재시작하면 쓸 수 있습니다/);
  assert.deepEqual(old.labels, []);
  assert.match(draw(undefined).text, /읽는 중/);
  assert.match(draw(undefined, { error: '서버 오류' }).text, /백업 상태를 읽지 못했습니다: 서버 오류[^]*다시 읽기/);
  assert.match(draw(fine, { error: '서버 오류' }).text, /마지막 백업 오늘[^]*읽지 못했습니다/, '앞서 읽은 것은 남는다');
});

test('404 만 주소 없음으로 보고 다른 오류는 까닭을 알린다', async (t) => {
  const { fetch } = globalThis;
  t.after(() => { globalThis.fetch = fetch; });
  const answer = (make) => { globalThis.fetch = async () => make(); return page.readBackups(); };
  assert.equal(await answer(() => Response.json({ error: '없는 주소입니다' }, { status: 404 })), null);
  assert.deepEqual(await answer(() => Response.json(never)), never);
  await assert.rejects(answer(() => Response.json({ error: '서버 오류가 났습니다' }, { status: 500 })), /^Error: 서버 오류가 났습니다$/);
  await assert.rejects(answer(() => new Response('깨진 답')), /요청이 실패했습니다\(200\)/);
  await assert.rejects(answer(() => { throw new TypeError('끊김'); }), /허브에 닿지 않습니다/);
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창과 좁은 창에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 허브 ──
async function fakeHub(dist) {
  const hub = { data: structuredClone(never), posts: [], old: false };
  const state = {
    projects: [{ id: 1, name: '가게', path: 'C:\\work\\shop', isHub: false, moving: 0, missing: false, codegraph: false }], removed: [], agents: [], tools: [], issues: [], todos: [], models: [], usage: [], limits: [], guard: null,
    roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} },
    logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
  };
  const files = pageServer({ dir: dist });
  const server = http.createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); return; }
    if (pathname === '/api/state') { send(200, state); return; }
    if (pathname === '/api/cleanup') { send(200, { issues: [], days: 30, bytes: 0, busy: false }); return; }
    if (pathname === '/api/folders') { const at = searchParams.get('path'); send(200, at ? { path: at, parent: '', folders: [] } : { path: '', parent: null, folders: [{ name: 'D:\\', path: 'D:\\' }] }); return; }
    if (pathname.startsWith('/api/backups')) {
      if (hub.old) { send(404, { error: '없는 주소입니다' }); return; }
      if (request.method === 'GET') { send(200, hub.data); return; }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      hub.posts.push([pathname, body]);
      if (pathname === '/api/backups/run') hub.data.running = true;
      else if (body.path.startsWith('Z:')) { send(400, { error: '쓸 수 없는 폴더입니다: Z:\\' }); return; } else hub.data.folder = body.path || HOME;
      send(200, hub.data);
      return;
    }
    if (pathname.endsWith('/copies')) { send(404, { error: '없는 주소입니다' }); return; }
    if (pathname.startsWith('/api/')) { send(200, []); return; }
    files(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, { url: `http://127.0.0.1:${server.address().port}/#/settings`, close: () => { server.closeAllConnections(); server.close(); } });
}

// ── 눌러 보기 ── 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 1100, false], ['좁은 창', 390, 844, true]];
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-backup-screen-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    const browsers = [];
    const ends = await Promise.allSettled(SCREENS.map(async (screen, index) => {
      const hub = await fakeHub(dist);
      try {
        const browser = await openBrowser(path.join(base, `edge-${index}`)); browsers.push(browser);
        await walk(hub, browser, folder, ...screen); console.log(`✓ ${screen[0]}`);
      } catch (error) { console.log(`✗ ${screen[0]}: ${error.stack}`); throw error; } finally { hub.close(); }
    }));
    await shut(browsers, base);
    const failed = ends.filter((end) => end.status === 'rejected').map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally {
    // 꺼진 브라우저가 파일을 한동안 놓지 않을 때가 있다. maxRetries 는 폴더 층마다 되풀이해 몇 분이 걸리므로 쓰지 않는다. 못 지운 것은 알리기만 해 앞의 까닭을 가리지 않는다
    for (let left = 5; ; left -= 1) {
      const error = await fs.promises.rm(base, { recursive: true, force: true }).then(() => null, (caught) => caught);
      if (!error) break;
      if (!left) { console.log(`임시 폴더가 남음: ${base} (${error.code})`); break; }
      await sleep(1000);
    }
  }
}

// PC 가 붐비면 브라우저가 끄라는 말에 늦게 답하거나, 답하고도 남아 있다. 이 시험이 켠 것만 폴더 이름으로 찾아 마저 끈다
async function shut(browsers, base) {
  const all = Promise.allSettled(browsers.map((browser) => browser.close()));
  await Promise.race([all, sleep(10_000)]);
  // 꺼지고도 끝났다는 신호가 오지 않는 브라우저 때문에 시험이 끝나지 못하는 일이 없게 놓아준다
  for (const handle of process._getActiveHandles?.() ?? []) if (handle.spawnargs?.some((word) => word.includes(base))) handle.unref();
  if (process.platform === 'win32') await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'msedge.exe','chrome.exe' -and $_.CommandLine -like '*${path.basename(base)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true }).catch(() => {});
  await Promise.race([all, sleep(10_000)]);
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  const text = () => browser.run("document.querySelector('.backups')?.innerText ?? ''");
  const has = (words, ms = 8000) => until(async () => (await text()).includes(words), words, ms).catch(async (error) => { throw new Error(`${label}: ${error.message}\n--- 상자 ---\n${await text()}\n--- 화면 오류 ---\n${browser.errors.join('\n')}`); });
  const shot = async (name) => { await browser.run("document.querySelector('.backups').scrollIntoView({ block: 'center' })"); await sleep(300); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const spills = () => browser.run(`(() => { const own = document.querySelector('.backups'); const edge = own.getBoundingClientRect(); return [...own.querySelectorAll('*')].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 1 && (box.right > edge.right + 1 || box.left < edge.left - 1); }).map((item) => item.className + ' ' + item.innerText?.slice(0, 40)); })()`);
  // 진짜 자판처럼 칸에 써 넣는다
  const type = async (words) => { await browser.run("(() => { const input = document.querySelector('.backups input'); input.focus(); input.select(); })()"); await browser.send('Input.insertText', { text: words }); };
  const open = async () => { await browser.open('about:blank'); await browser.open(hub.url); };
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await open();

  await has('아직 백업한 적이 없습니다');
  await browser.press('복구하는 방법'); await has('복구할 백업이 보이지 않습니다');
  assert.doesNotMatch(await text(), /--latest/);
  assert.deepEqual(await spills(), []); await shot('1-백업한 적 없음');
  await browser.press('복구하는 방법');
  await browser.press('지금 백업');
  await has('백업하는 중'); await shot('2-백업 중');
  assert.deepEqual(hub.posts, [['/api/backups/run', {}]]);
  hub.data = { ...structuredClone(fine), folder: HOME };
  await has('마지막 백업\n오늘 12:00 · 12.0MB'); // 누르지 않아도 끝난 것을 따라온다
  assert.doesNotMatch(await text(), /백업하는 중/);
  await browser.press('남아 있는 백업 2개'); await has('낡은것');
  assert.ok((await text()).indexOf('새것') < (await text()).indexOf('낡은것'), '새것부터');
  await browser.press('복구하는 방법');
  for (const option of ['--latest', '이름', '--undo']) await has(`${COMMAND} ${option}`);
  assert.deepEqual(await spills(), []); await shot('3-정상');

  await browser.press('바꾸기');
  await type('Z:\\없음'); await browser.press('여기로 바꾸기');
  await browser.shows('쓸 수 없는 폴더입니다');
  assert.equal(await browser.run("document.querySelector('.backups input').value"), 'Z:\\없음', '거절되면 쓴 것이 남는다');
  await browser.press('폴더 고르기'); await browser.press('D:\\');
  await browser.shows('안에 폴더가 없습니다'); // 열리기 전에는 '이 폴더 고르기' 를 눌러도 듣지 않는다
  await browser.press('이 폴더 고르기');
  await until(() => browser.run("document.querySelector('.backups input').value === 'D:\\\\'"), '고른 폴더가 칸에 들어감', 8000);
  await until(() => browser.run("!document.querySelector('dialog[open]')"), '창이 닫힘', 8000);
  assert.deepEqual(await spills(), []); await shot('4-백업할 곳 바꾸기');
  await browser.press('여기로 바꾸기');
  await until(async () => !(await text()).includes('기본 자리'), '바뀐 곳', 8000);
  assert.doesNotMatch(await text(), /함께 잃습니다/);
  await browser.press('바꾸기'); await browser.press('기본 자리로 되돌리기');
  await has('기본 자리');
  assert.deepEqual(hub.posts.slice(1).map(([, body]) => body.path), ['Z:\\없음', 'D:\\', '']);

  hub.data.failed = { at: noon + HOUR, reason: `${REASON}: ${'아주긴경로'.repeat(30)}` };
  await open();
  await has('백업하지 못했습니다'); await has('할 일:');
  assert.deepEqual(await spills(), []); await shot('5-실패');

  hub.old = true;
  await open();
  await has('허브를 재시작하면 쓸 수 있습니다');
  for (const words of ['AI 모델', '프로젝트 추가', '담당과 기억', '등록한 기기', '등록된 툴', '오래된 파일', '버전']) await browser.shows(words);
  assert.doesNotMatch(await browser.text(), /하지 못했습니다/);
  await shot('6-주소 없음');
  assert.deepEqual(browser.errors, []);
}
