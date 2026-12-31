// 설정 화면의 짜임(기본·고급, 목차, 찾기)과 단축키 바꾸기. npm test 에서는 브라우저 없이 화면을 그려 빠진 상자와 키가 없는지 본다.
// 눌러 보려면: node test/settings-screen.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창, 좁은 창, 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다. 진짜 설정은 바꾸지 않는다.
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
import { DEFAULTS, effective } from '../web/src/shortcuts.js';
import { openBrowser } from './browser.js';
import { sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const BASIC = ['AI 모델과 로그인', '프로젝트', '담당과 기억', '알림', '단축키', '등록한 기기'];
const ADVANCED = ['등록된 툴', 'AI 가 일할 때', '백업', '오래된 파일', '버전'];
const SAVED = { trains: 'Alt+Q', complete: 'none', 'old-action': 'Alt+Z' }; // 사용자가 이미 바꿔 둔 것. 지금은 없는 동작의 것도 있다
const makeState = () => ({
  projects: ['가게', '창고'].map((name, index) => ({ id: index + 1, name, path: `C:\\work\\${name}`, isHub: false, moving: 0, missing: false, codegraph: false })),
  removed: [], agents: [], tools: [{ id: 1, name: 'price-check', purpose: '금액을 비교한다', command: 'node tools/price.js', input: null, enabled: 1 }], issues: [], todos: [], models: [], usage: [], limits: [], guard: null,
  roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: { ...SAVED } },
  logins: { claude: { ok: true } }, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
});

// ── 브라우저 없이 그리기 ── Astryx 부품은 가벼운 대역으로 그린다. 진짜를 읽으면 파일이 수백 개라 PC 가 붐빌 때 1분을 넘긴다. 진짜 부품은 눌러 보기에서 본다
const part = (name, body) => [`@astryxdesign/core/${name}`, `import { createElement as h } from 'react'; ${body}`];
const nothing = (name) => part(name, `export const ${name} = () => null; export const ${name}Header = () => null;`);
const PARTS = Object.fromEntries([
  part('Button', "export const Button = ({ label }) => h('button', null, label);"),
  part('IconButton', "export const IconButton = ({ label }) => h('button', { 'aria-label': label });"),
  part('Switch', "export const Switch = ({ label }) => h('input', { type: 'checkbox', 'aria-label': label });"),
  part('TextInput', "export const TextInput = ({ label, placeholder }) => h('input', { 'aria-label': label, placeholder });"),
  part('Kbd', "export const Kbd = ({ keys }) => h('kbd', null, keys);"),
  ...['CheckboxInput', 'TextArea', 'Selector', 'Spinner', 'Dialog', 'AlertDialog'].map(nothing),
]);
const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
let html = '';
let actions;
before(async () => {
  const fakes = {
    ...PARTS,
    './store.js': 'export const current = () => ({ state: globalThis.settingsState }); export const useHub = () => ({ online: true, state: globalThis.settingsState }); export const act = (work) => work(); export const refreshed = async () => {};',
    './route.js': 'export const go = () => {}; export const issuePath = () => ""; export const currentRoute = () => ({}); export const useRoute = () => ({});',
    './stored.js': 'export const readStored = (key, fallback) => fallback; export const writeStored = () => {}; export const useStored = (key, fallback) => [fallback, () => {}];',
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  const root = path.join(ROOT, 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  globalThis.settingsState = makeState();
  actions = await vite.ssrLoadModule('/src/actions.js');
  html = renderToStaticMarkup(createElement((await vite.ssrLoadModule('/src/Settings.jsx')).Settings));
}, { timeout: 60_000 });
after(async () => { delete globalThis.settingsState; await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const textOf = (part) => part.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();

test('상자가 하나도 빠지지 않고 기본과 고급으로 나뉜다', () => {
  const groups = html.split(/(?=<section aria-label="(?:기본|고급) 설정")/).slice(1);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((group) => [...group.matchAll(/data-name="([^"]+)"/g)].map(([, name]) => name)), [BASIC, ADVANCED]);
  const [basic, advanced] = groups.map(textOf);
  for (const words of ['AI 모델', '로그인', '프로젝트 추가', '담당과 기억', '새 코드 만들기', '브라우저 알림', '소리']) assert.ok(basic.includes(words), words);
  // 오래된 파일은 서버의 답을 받은 뒤에 그려진다. 눌러 보기에서 본다
  for (const words of ['툴 등록', 'price-check', '위험한 명령', '백업', '지금 확인']) assert.ok(advanced.includes(words), words);
});

test('목차에 모든 상자가 화면과 같은 차례로 있고 찾기 칸이 있다', () => {
  const [nav] = /<nav aria-label="설정 목차">[^]*?<\/nav>/.exec(html);
  assert.deepEqual([...nav.matchAll(/<button[^>]*>([^<]+)/g)].map(([, name]) => name), [...BASIC, ...ADVANCED]);
  assert.deepEqual([...nav.matchAll(/<b>([^<]+)/g)].map(([, name]) => name), ['기본 설정', '고급 설정']);
  assert.match(html, /placeholder="설정 찾기"/);
});

test('단축키 상자는 모든 동작의 지금 키를 보인다. 바꿔 둔 키와 없앤 키도 그대로 보인다', () => {
  const [box] = /<section class="box shortcuts">[^]*?<\/section>/.exec(html);
  const shown = Object.fromEntries([...box.matchAll(/aria-label="([^"]+) 단축키 바꾸기, 지금 ([^"]+)"/g)].map(([, label, combo]) => [label, combo]));
  const keys = effective(SAVED);
  assert.ok(actions.ACTIONS.length > 20);
  assert.deepEqual(shown, Object.fromEntries([...actions.ACTIONS, actions.PALETTE].map(({ id, label }) => [label, keys[id] ?? '키 없음'])));
  assert.deepEqual([shown['순환선 보기'], shown['이 문제 완료'], shown['홈'], shown['명령 팔레트']], ['Alt+Q', '키 없음', 'Alt+H', 'Alt+P']);
  assert.match(textOf(box), /모두 기본 키로 되돌리기/);
});

test('기본 키가 있는 동작은 모두 목록에 있어 설정에서 바꿀 수 있다', () => {
  const ids = actions.KEYED.map((action) => action.id);
  assert.deepEqual(Object.keys(DEFAULTS).filter((id) => !ids.includes(id)), []);
  assert.equal(new Set(ids).size, ids.length);
});

test("'사용량 보기' 는 금액을 본다고 말하고 기간을 못박지 않는다", () => {
  const { hint } = actions.ACTIONS.find((action) => action.id === 'usage');
  assert.match(hint, /금액/);
  assert.doesNotMatch(hint, /토큰|하루|주|달|월|년/);
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창, 좁은 창, 휴대폰 크기에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 허브 ──
async function fakeHub(dist) {
  const hub = { state: makeState(), saves: [], copied: 0, copies: { on: false, able: true, why: null, place: 'C:\\copies', carry: [], left: [`설정/${'아주긴폴더이름'.repeat(8)}/${'a'.repeat(90)}.json`], copies: [] } };
  const answers = {
    '/api/cleanup': { issues: [], days: 30, bytes: 0, busy: false }, '/api/issues': { items: [], more: false }, '/api/trains': { trains: [] },
    '/api/backups': { folder: 'C:\\PGAH\\data\\backups', defaultFolder: 'C:\\PGAH\\data\\backups', running: false, last: null, failed: null, list: [], restoreCommand: 'node scripts/restore.js' },
  };
  const files = pageServer({ dir: dist });
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); return; }
    if (pathname === '/api/state') { send(200, hub.state); return; }
    if (pathname === '/api/settings') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      hub.saves.push(body);
      Object.assign(hub.state.settings, body);
      send(200, {});
      return;
    }
    if (pathname === '/api/projects/1/copies') {
      if (request.method === 'POST') { hub.copies.on = !hub.copies.on; hub.copied += 1; }
      send(200, hub.copies);
      return;
    }
    if (pathname.endsWith('/copies') || pathname.endsWith('/cloud')) { send(404, { error: '없는 주소입니다' }); return; }
    if (pathname.startsWith('/api/')) { send(200, answers[pathname] ?? []); return; }
    files(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, { url: `http://127.0.0.1:${server.address().port}/#/settings`, close: () => { server.closeAllConnections(); server.close(); } });
}

// ── 눌러 보기 ── 화면마다 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1500, 950, false], ['좁은 창', 780, 800, false], ['휴대폰', 390, 844, true]];
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-settings-screen-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    const browsers = [];
    const ends = await Promise.allSettled(SCREENS.map(async (screen, index) => {
      const hub = await fakeHub(dist);
      let browser = null;
      try { browser = await openBrowser(path.join(base, `edge-${index}`)); browsers.push(browser); await walk(hub, browser, folder, ...screen); console.log(`✓ ${screen[0]}`); } catch (error) {
        console.log(`✗ ${screen[0]}: ${error.stack}\n--- 화면 오류 ---\n${browser?.errors.join('\n')}`);
        await browser?.shot(path.join(folder, `${screen[0]}-실패.png`)).catch(() => {});
        throw new Error(`${screen[0]}: ${error.message}`);
      } finally { hub.close(); }
    }));
    await shut(browsers, base);
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.message).join('\n\n'));
  } finally {
    // 꺼진 브라우저가 사전 파일을 한동안 놓지 않을 때가 있다. maxRetries 는 폴더 층마다 되풀이해 몇 분이 걸리므로 쓰지 않는다. 못 지운 것은 알리기만 해 앞의 까닭을 가리지 않는다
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
  const all = Promise.all(browsers.map((browser) => browser.close()));
  await Promise.race([all, sleep(10_000)]);
  // 꺼지고도 끝났다는 신호가 오지 않는 브라우저 때문에 시험이 끝나지 못하는 일이 없게 놓아준다
  for (const handle of process._getActiveHandles?.() ?? []) if (handle.spawnargs?.some((word) => word.includes(base))) handle.unref();
  if (process.platform === 'win32') await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'msedge.exe','chrome.exe' -and $_.CommandLine -like '*${path.basename(base)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true }).catch(() => {});
  await all;
}

const ALT = 1; const CTRL = 2; const SHIFT = 8;
async function walk(hub, browser, folder, label, width, height, mobile) {
  const { run, send } = browser;
  const shot = async (name) => { await sleep(250); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const wait = (code, what) => until(() => run(code), what, 8000);
  const hash = () => run('location.hash');
  const custom = () => hub.state.settings.shortcuts;
  const key = async (name, code, modifiers = 0) => {
    const text = name === 'Enter' ? { text: '\r' } : {};
    const windowsVirtualKeyCode = { Escape: 27, Backspace: 8, Enter: 13 }[name] ?? code.at(-1).charCodeAt(0);
    for (const type of [text.text ? 'keyDown' : 'rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: name, code, modifiers, windowsVirtualKeyCode, ...(type === 'keyDown' && text) });
  };
  const combo = (letter, more = 0) => key(letter.toLowerCase(), `Key${letter}`, ALT | more);
  // 다른 것에 가려지지 않았을 때만 진짜 마우스로 누른다
  const click = async (code, what) => {
    const at = await until(() => run(`(() => { const item = ${code}; if (!item) return null; const seen = () => { const box = item.getBoundingClientRect(); const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }; return box.width && item.contains(document.elementFromPoint(at.x, at.y)) ? at : null; }; return seen() ?? (item.scrollIntoView({ block: 'center', inline: 'center' }), seen()); })()`), `누를 수 있는 것: ${what}`, 8000);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const button = (inside, words) => `[...(${inside}?.querySelectorAll('button') ?? [])].find((item) => item.innerText.trim() === ${JSON.stringify(words)})`;
  const row = (name) => `[...document.querySelectorAll('.key-rows .row')].find((item) => item.querySelector('.grow').firstChild.textContent === ${JSON.stringify(name)})`;
  const hit = (id) => `document.getElementById('palette-${id}')`;
  const waiting = "Boolean(document.querySelector('[data-binding]'))";
  const keyOf = (place) => run(`${place}.querySelector('.keybtn').getAttribute('aria-label').split('지금 ')[1]`);
  const showsKey = (place, words) => until(async () => (await keyOf(place)) === words, `지금 키: ${words}`, 8000);
  const startIn = async (place, what) => { await click(`${place}?.querySelector('.keybtn')`, what); await wait(waiting, `${what}: 새 키를 기다림`); };
  const isFree = () => wait(`!${waiting}`, '기다림이 풀림');
  const fits = async (where) => assert.deepEqual(await run("(() => { const body = document.querySelector('.body'); const edge = body.getBoundingClientRect().right; return [body.scrollWidth - body.clientWidth > 1 && '옆으로 넘침', ...[...document.querySelectorAll('.settings-parts *')].filter((item) => item.getBoundingClientRect().right > edge + 1).map((item) => item.className)].filter(Boolean); })()"), [], `${where}: 칸을 넘지 않는다`);

  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await browser.open(hub.url);
  await browser.shows('오래된 파일'); await browser.shows('정리할 것이 없습니다');
  assert.equal(await run("matchMedia('(pointer: coarse)').matches"), mobile);

  // 목차: 누른 상자의 제목이 가려지지 않고 보이고, 목차가 그것을 가리킨다
  assert.deepEqual(await run("[...document.querySelectorAll('.settings-parts .part')].map((item) => item.dataset.name)"), [...BASIC, ...ADVANCED]);
  assert.equal(await run("[...document.querySelectorAll('.settings-parts .part')].filter((item) => !item.querySelector('.box h2')).length"), 0, '모든 상자가 그려져 있다');
  await fits('처음'); await shot('1-처음');
  for (const name of [...ADVANCED].reverse().concat(BASIC)) {
    await click(button("document.querySelector('.settings-toc')", name), `목차의 ${name}`);
    await sleep(120);
    const { seen, now, focused } = await run(`(() => { const part = document.querySelector('.part[data-name="${name}"]'); const title = part.querySelector('h2'); const box = title.getBoundingClientRect(); return { seen: title.contains(document.elementFromPoint(box.x + 4, box.y + box.height / 2)), now: document.querySelector('.settings-toc [aria-current]').innerText, focused: document.activeElement === part }; })()`);
    assert.deepEqual([name, seen, now, focused], [name, true, name, true]);
    const tab = await run("(() => { const nav = document.querySelector('.settings-toc nav').getBoundingClientRect(); const now = document.querySelector('.settings-toc [aria-current]').getBoundingClientRect(); return now.left >= nav.left - 1 && now.right <= nav.right + 1; })()");
    assert.ok(tab, `목차에서 ${name} 이 보인다`);
  }
  const bar = await run("document.querySelector('.settings-toc').getBoundingClientRect().height");
  if (mobile) assert.ok(bar < 120, `휴대폰의 목차는 한 줄이다: ${bar}px`);
  await shot('1-목차로 감');
  // 프로젝트 줄 아래의 사본 방식도 그대로 보이고 눌린다. 긴 경로도 칸을 넘지 않는다
  await click("[...document.querySelectorAll('.copies .fold')].find((item) => item.innerText.includes('담기지 않는 것'))", '담기지 않는 것'); await browser.shows('아주긴폴더이름');
  await fits('사본 방식');
  await click("document.querySelector('.copies input')", '사본 방식 스위치');
  await until(() => hub.copied === 1, '사본 방식을 켬', 8000);
  // 직접 내려가도 목차가 따라온다
  const wheel = (deltaY) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(width * 0.6), y: Math.round(height * 0.6), deltaX: 0, deltaY });
  await wheel(30_000);
  await wait("document.querySelector('.settings-toc [aria-current]').innerText === '버전'", '맨 아래에서 버전을 가리킴');
  await shot('2-맨 아래');
  await wheel(-30_000);
  await wait("document.querySelector('.settings-toc [aria-current]').innerText === 'AI 모델과 로그인'", '맨 위에서 처음 것을 가리킴');

  // 찾기: 줄의 이름, 프로젝트 이름, 다른 이름으로 찾는다
  const find = async (words) => { await run("(() => { const input = document.querySelector('.settings-toc input'); input.focus(); input.select(); })()"); await send('Input.insertText', { text: words }); await sleep(120); };
  const listed = () => run("[...document.querySelectorAll('.settings-toc nav button')].map((item) => item.innerText)");
  const centered = (part, words) => wait(`(() => { const item = [...document.querySelectorAll('.part[data-name="${part}"] .row')].find((one) => one.innerText.includes('${words}')); const box = item.getBoundingClientRect(); return item.contains(document.elementFromPoint(box.x + 8, box.y + box.height / 2)); })()`, `${words} 줄이 보임`);
  await find('소리'); assert.deepEqual(await listed(), ['알림 › 소리']); await shot('3-찾기');
  await key('Enter', 'Enter'); await centered('알림', '소리');
  await find('창고'); assert.equal((await listed())[0], '프로젝트 › 창고');
  await click("document.querySelector('.settings-toc nav button')", '찾은 것'); await centered('프로젝트', '창고');
  await find('핫키'); assert.deepEqual(await listed(), ['단축키']);
  await find('백업'); assert.equal((await listed())[0], '백업');
  await find('없는말없는말'); await browser.shows('맞는 설정이 없습니다');
  await run("document.querySelector('.settings-toc input').select()"); await key('Backspace', 'Backspace');
  await until(async () => (await listed()).length === BASIC.length + ADVANCED.length, '비우면 목차가 돌아옴', 8000);

  // 설정에서 바꾸기: 기다리는 동안 누른 Alt+H 는 홈으로 가지 않고 새 키가 된다
  assert.equal(hub.saves.length, 0);
  await startIn(row('설정'), '설정 줄');
  await fits('기다리는 중'); await shot('4-새 키를 기다림');
  await combo('H');
  await showsKey(row('설정'), 'Alt+H'); await showsKey(row('홈'), '키 없음');
  assert.equal(await hash(), '#/settings');
  assert.deepEqual(custom(), { ...SAVED, settings: 'Alt+H' });
  await browser.shows("이 키를 쓰던 '홈' 의 키는 없어졌습니다"); await shot('5-겹친 키를 가져옴');
  await click(button("document.querySelector('.toasts')", '되돌리기'), '되돌리기');
  await showsKey(row('홈'), 'Alt+H');
  assert.deepEqual(custom(), SAVED);

  // 그만두는 길: Esc, 단추, 다른 곳 누르기. 어느 것도 저장하지 않는다
  const before = hub.saves.length;
  await startIn(row('홈'), '홈 줄'); await key('Escape', 'Escape'); await isFree();
  await startIn(row('홈'), '홈 줄'); await click(button(row('홈'), '그만두기'), '그만두기'); await isFree();
  await startIn(row('홈'), '홈 줄'); await click(`${row('홈')}.querySelector('.keybtn')`, '기다리는 키를 다시 누름'); await isFree();
  await startIn(row('홈'), '홈 줄'); await click("document.querySelector('.top h1')", '다른 곳'); await isFree();
  await startIn(row('홈'), '홈 줄'); await run("dispatchEvent(new Event('blur'))"); await isFree();
  assert.equal(hub.saves.length, before);
  // 쓸 수 없는 키는 까닭을 알리고 계속 기다린다
  await startIn(row('홈'), '홈 줄'); await key('a', 'KeyA');
  await browser.shows('이 키는 쓸 수 없습니다'); await combo('P'); await browser.shows('Alt+P 는 명령 팔레트의 키입니다');
  assert.equal(await run("Boolean(document.querySelector('dialog[open]'))"), false, '팔레트가 열리지 않는다');
  await combo('H', SHIFT); await showsKey(row('홈'), 'Alt+Shift+H');
  // 기본 키로, 없애기
  await startIn(row('홈'), '홈 줄'); await click(button(row('홈'), '기본 키 Alt+H'), '기본 키로'); await showsKey(row('홈'), 'Alt+H');
  assert.deepEqual(custom(), SAVED);
  await startIn(row('홈'), '홈 줄'); await click(button(row('홈'), '키 없애기'), '키 없애기'); await showsKey(row('홈'), '키 없음');
  assert.deepEqual(custom(), { ...SAVED, home: 'none' });
  await startIn(row('홈'), '홈 줄'); await combo('H'); await showsKey(row('홈'), 'Alt+H');
  await startIn(row('명령 팔레트'), '명령 팔레트 줄');
  assert.equal(await run(`Boolean(${button(row('명령 팔레트'), '키 없애기')})`), false);
  await key('Backspace', 'Backspace'); await browser.shows('비워 둘 수 없습니다'); await key('Escape', 'Escape'); await isFree();
  // 자판만으로도 바꾼다
  await run(`${row('MD 리더 열기')}.querySelector('.keybtn').focus()`); await key('Enter', 'Enter'); await wait(waiting, '자판으로 시작');
  await combo('M'); await showsKey(row('MD 리더 열기'), 'Alt+M');

  // 기다리다 화면을 떠나면 풀리고, 단축키가 다시 듣는다
  await startIn(row('홈'), '홈 줄');
  const left = hub.saves.length;
  await run("location.hash = '#/usage'"); await isFree();
  await combo('H'); await wait("location.hash === '#/'", '홈 단축키가 다시 됨');
  await combo('M'); await wait("location.hash === '#/md'", '바꾼 키가 됨');
  assert.equal(hub.saves.length, left);
  await run("location.hash = '#/settings'"); await wait("Boolean(document.querySelector('.key-rows'))", '설정');

  // 팔레트에서 바꾸기
  const isOpen = "Boolean(document.querySelector('dialog[open] .palette'))";
  await combo('P'); await wait(isOpen, '팔레트');
  await wait("document.getAnimations().every((item) => item.playState !== 'running' || item.effect.getTiming().iterations === Infinity)", '창이 다 열림'); // 미끄러지는 동안 잰 자리는 비껴 나간다
  await browser.shows('쓴 금액, 한도, 금액 알림');
  if (mobile) {
    assert.equal(await run(`${hit('home')}.querySelector('.keybtn').getBoundingClientRect().width`), 0, '휴대폰의 더보기 메뉴에는 키가 없다');
  } else {
    // 목록 끝에 반쯤 걸친 줄을 가리켜도 목록이 밀리지 않아, 누른 키가 비껴 나가지 않는다
    const spot = await run("(() => { const list = document.getElementById('palette-list'); const end = () => list.getBoundingClientRect().bottom; const row = [...list.children].find((item) => item.getBoundingClientRect().top >= end() - 20); list.scrollTop += row.getBoundingClientRect().top - end() + 20; const [box, own] = [row.querySelector('.keybtn').getBoundingClientRect(), row.getBoundingClientRect()]; return { id: row.id, cut: own.bottom > end() + 10, x: box.x - 6, y: own.y + 12 }; })()");
    const { id, cut, ...beside } = spot;
    assert.ok(cut, '목록 끝에 걸친 줄이다');
    const top = () => run("document.getElementById('palette-list').scrollTop");
    const held = await top();
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...beside });
    await wait(`document.getElementById('${id}').getAttribute('aria-selected') === 'true'`, '가리킨 줄이 골라짐');
    await sleep(200); assert.equal(await top(), held, '가리켜도 목록이 밀리지 않는다');
    // 키의 바로 옆을 눌러도 그 동작은 실행되지 않는다
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...beside, button: 'left', clickCount: 1 });
    await sleep(200); assert.ok(await run(isOpen)); assert.equal(await hash(), '#/settings');
    await startIn(hit('usage'), '팔레트의 사용량');
    await shot('6-팔레트에서 기다림');
    await combo('Y'); await showsKey(hit('usage'), 'Alt+Y');
    assert.equal(custom().usage, 'Alt+Y');
    assert.equal(await run("document.activeElement.tagName"), 'INPUT', '초점은 찾기 칸에 남는다');
    // 다른 줄을 눌러 그만두면 그 줄의 동작은 실행하지 않는다
    await startIn(hit('usage'), '팔레트의 사용량'); await click(`${hit('home')}.querySelector('.name')`, '다른 줄'); await isFree();
    await sleep(200); assert.ok(await run(isOpen)); assert.equal(await hash(), '#/settings');
    await startIn(hit('usage'), '팔레트의 사용량'); await key('Escape', 'Escape'); await isFree(); assert.ok(await run(isOpen), 'Esc 는 기다림만 푼다');
    await startIn(hit('usage'), '팔레트의 사용량'); await click(button(hit('usage'), '그만두기'), '그만두기'); await isFree();
    await startIn(hit('usage'), '팔레트의 사용량'); await click(button(hit('usage'), '키 없애기'), '키 없애기'); await showsKey(hit('usage'), '키 없음');
    assert.ok(!('usage' in custom()));
  }
  // 있던 방법: 찾아서 Ctrl+Enter
  await run("document.querySelector('.palette input').focus()"); await send('Input.insertText', { text: '사용량' }); await sleep(100);
  await key('Enter', 'Enter', CTRL); await wait(waiting, 'Ctrl+Enter 로 시작'); await shot('7-팔레트의 Ctrl+Enter');
  await combo('U'); await wait(`!${waiting}`, '저장됨');
  await until(() => custom().usage === 'Alt+U', '사용량의 키', 8000);
  await key('Enter', 'Enter', CTRL); await wait(waiting, 'Ctrl+Enter 로 시작');
  await key('Backspace', 'Backspace'); await until(() => !('usage' in custom()), '키 없애기', 8000);
  await isFree(); await key('Enter', 'Enter'); await wait("location.hash === '#/usage'", 'Enter 는 전처럼 실행한다');

  // 모두 되돌리기
  await run("location.hash = '#/settings'");
  await click(button("document.querySelector('.shortcuts')", '모두 기본 키로 되돌리기'), '모두 기본 키로');
  await click(button("document.querySelector('dialog[open]')", '되돌리기'), '확인');
  await showsKey(row('순환선 보기'), 'Alt+R');
  assert.deepEqual(custom(), {});
  await click(`${row('홈')}.closest('.shortcuts').querySelector('.fold')`, '바꿀 수 없는 키'); await browser.shows('글의 처음과 끝');
  await fits('끝'); await shot('8-단축키 상자');
  assert.ok(hub.saves.every((body) => Object.keys(body).join() === 'shortcuts'));
  assert.deepEqual(browser.errors, []);
}
