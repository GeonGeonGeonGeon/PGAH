// 재시작이 필요한지 알아내기(server/api/stale.js). 허브를 임시 폴더에 베껴 파일을 바꿔 본다.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import { Stale } from '../server/api/stale.js';
import { SERVER, codeNow } from '../server/api/started.js';
import { markPrepared } from '../scripts/prepare.js';
import { copyHub } from './copy.js';
import { job, makeHub } from './helpers.js';
import { clear, until } from './lab.js';
import { freePort, ownHealth } from './port.js';

const ROOT = path.join(import.meta.dirname, '..');

function setup(t, hub = { store: { all: () => [] } }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 낡음 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const files = copyHub(base);
  files.write('web/src/main.jsx', 'export const a = 1;\n');
  files.write('package-lock.json', '{"version":"0.1.0","packages":{"":{"version":"0.1.0"}}}');
  markPrepared(base);
  const sent = [];
  const lock = path.join(base, 'data', 'prepare.lock');
  const open = (more = {}) => new Stale({ hub, live: { send: (...args) => sent.push(args) }, base, lock, settleMs: 10, ...more });
  const stale = open();
  return { base, files, sent, lock, open, stale, async areas(one = stale) { await one.look(); return one.view()?.areas ?? null; } };
}

test('켜질 때 읽는 것과 빌드하지 않은 화면 코드가 바뀌면 알리고, 되돌리면 사라진다', async (t) => {
  const { files, sent, stale, areas } = setup(t);
  assert.equal(await areas(), null, '바뀐 것이 없다');
  assert.equal(sent.length, 0);
  const add = (text) => `${text}\n// 고침\n`;
  const cases = [
    ['server/core/hub.js', add, ['server']], ['server/runner/hook.js', add, ['server']], ['prompts/lead.md', add, ['server']], ['config/defaults.json', add, ['server']],
    ['scripts/prepare.js', add, ['server']], ['package.json', (text) => text.replace(/"version": "[^"]+"/, '"version": "9.9.9"'), ['server']],
    ['web/src/main.jsx', add, ['web']], ['package-lock.json', () => '{"packages":{"":{},"node_modules/a":{}}}', ['web']],
    ['server/shared/answers.js', add, ['server', 'web']],
  ];
  for (const [name, change, want] of cases) {
    const back = files.edit(name, change);
    assert.deepEqual(await areas(), want, name);
    assert.deepEqual(sent.splice(0), [['change', { issues: [0] }]], `${name}: 화면에 알린다`);
    await areas();
    assert.equal(sent.length, 0, `${name}: 그대로면 다시 알리지 않는다`);
    back();
    assert.equal(await areas(), null, `${name} 되돌림`);
    assert.equal(sent.splice(0).length, 1, `${name}: 사라진 것도 알린다`);
  }

  // key 는 바뀐 내용이 달라질 때마다 달라지고, 같은 내용이면 같다
  const keyOf = async (text) => { files.write('server/new.js', text); await stale.look(); return stale.view().key; };
  const [a, b, again] = [await keyOf('1'), await keyOf('2'), await keyOf('1')];
  assert.notEqual(a, b);
  assert.equal(a, again);
});

test('시각이나 줄바꿈만 바뀌거나, 재시작과 상관없는 파일이 바뀌면 알리지 않는다', async (t) => {
  const { base, files, sent, areas } = setup(t);
  await areas();
  for (const name of ['server/core/hub.js', 'web/src/main.jsx', 'prompts/owner.md']) fs.utimesSync(path.join(base, name), new Date(), new Date(Date.now() + 60_000));
  files.edit('server/core/view.js', (text) => (text.includes('\r\n') ? text.replaceAll('\r\n', '\n') : text.replaceAll('\n', '\r\n')));
  for (const name of ['test/a.test.js', 'README.md', 'ARCHITECTURE.md', 'CHANGELOG.md', 'data/hub.db', 'web/mockups/a.html', 'experiments/a.js', 'scripts/restart.js', 'scripts/tray.ps1']) files.write(name, '바뀜');
  files.edit('package.json', (text) => text.replace('"description": "', '"description": "새 '));
  assert.equal(await areas(), null);
  assert.equal(sent.length, 0);
});

test('켜기 전에 고친 화면 코드도 빌드하지 않았으면 알리고, 빌드하면 사라진다. 빌드하는 동안에는 답을 바꾸지 않는다', async (t) => {
  const { base, files, lock, open, areas, stale } = setup(t);
  await areas();
  files.edit('web/src/main.jsx', (text) => `${text}// 고침\n`);
  files.edit('server/core/hub.js', (text) => `${text}// 고침\n`);
  const next = open();
  assert.deepEqual(await areas(next), ['web'], '새로 켠 서버는 서버 코드는 새것이고 화면만 옛것이다');
  markPrepared(base);
  assert.equal(await areas(next), null);

  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, '');
  fs.rmSync(path.join(base, 'web', 'dist', '.prepared'));
  assert.equal(await areas(next), null, '다른 창이 빌드하고 있다');
  fs.utimesSync(lock, new Date(), new Date(Date.now() - 60_000));
  assert.deepEqual(await areas(next), ['web'], '빌드가 끊겨 표시가 없다');
  assert.equal(await areas(open({ isBusy: () => true })), null, '이 서버가 재시작하고 있다');
  assert.equal(stale.view(), null);
});

test('파일이 지워지거나 잠겨 읽지 못해도 던지지 않거나 앞의 답을 지킨다', async (t) => {
  const { base, files, areas } = setup(t);
  await areas();
  const real = fs.promises.readFile;
  t.after(() => { fs.promises.readFile = real; });
  const fail = (code) => { fs.promises.readFile = async (file, ...rest) => { if (String(file).endsWith('hub.js')) throw Object.assign(new Error(code), { code }); return real(file, ...rest); }; };
  files.edit('server/core/hub.js', (text) => `${text}// 고침\n`);
  fail('EBUSY');
  assert.equal(await areas(), null, '잠긴 동안에는 앞에 읽은 것으로 본다');
  fs.promises.readFile = real;
  assert.deepEqual(await areas(), ['server'], '풀리면 알아챈다');
  files.edit('server/core/hub.js', (text) => `${text}// 또\n`);
  fail('ENOENT');
  assert.deepEqual(await areas(), ['server'], '읽는 사이에 지워짐');
  fs.promises.readFile = real;
  fs.rmSync(path.join(base, 'server', 'core'), { recursive: true });
  assert.deepEqual(await areas(), ['server'], '폴더째 지워짐');
});

test('working 은 허브 폴더의 파일을 고치는 실행이 도는 동안만 참이다', async (t) => {
  for (const [isHub, readOnly] of [[true, false], [false, false], [true, true]]) {
    let hub = null;
    const lab = setup(t, { store: { all: (...args) => hub.store.all(...args) } });
    const h = makeHub({}, { folder: isHub ? lab.base : path.join(lab.base, '..', '다른 프로젝트') });
    hub = h.hub;
    await lab.areas();
    h.agent('화면', ['src']);
    const { root } = h.issue();
    h.card(root, 'L1');
    lab.files.write('server/new.js', '1');
    await lab.areas();
    assert.equal(lab.stale.view().working, false, '오너는 파일을 고치지 않는다');
    h.ok(root, 'delegate', { assignments: [job('화면', readOnly ? [] : ['src'], { readOnly })] });
    h.end(root);
    const lead = h.child(root, '화면');
    assert.ok(h.live(lead), '담당이 돌고 있다');
    assert.equal(lab.stale.view().working, isHub && !readOnly);
    h.end(lead);
  }
});

test('서버 코드를 불러오는 사이에 내용이 바뀌었으면 알리고, 시각만 바뀌었으면 알리지 않는다', async (t) => {
  const { base, files, open, areas } = setup(t);
  const before = codeNow(base);
  fs.utimesSync(path.join(base, 'server/core/hub.js'), new Date(), new Date(Date.now() + 60_000));
  assert.equal(await areas(open({ before })), null, '시각만 바뀜');
  const back = files.edit('server/core/hub.js', (text) => `${text}// 고침\n`);
  const stale = open({ before });
  assert.deepEqual(await areas(stale), ['server']);
  back();
  assert.deepEqual(await areas(stale), ['server'], '어느 쪽을 읽었는지 몰라 재시작할 때까지 남는다');
  assert.equal(await areas(open({ before })), null, '다시 켜면 사라진다');
});

// 베낀 허브의 스크립트를 진짜로 돌린다. vite 만 대역이다
const exec = promisify(execFile);
const VITE = 'node_modules/vite/bin/vite.js';
const MARK = 'web/dist/.prepared';
const NPM = process.env.HUB_NPM ?? path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const run = (base, ...args) => exec(process.execPath, args, { cwd: base, windowsHide: true, env: { ...process.env, HUB_DATA: path.join(base, 'data') } });

async function failedBuild(t) {
  const { base, files, areas } = setup(t);
  const build = () => run(base, 'scripts/prepare.js', '--build');
  const mark = files.read(MARK);
  const back = files.edit('web/src/main.jsx', () => '깨진 코드');
  const fixVite = files.edit(VITE, () => "console.error('화면을 만들지 못함'); process.exit(3);");
  await assert.rejects(build(), /화면을 만들지 못함/);
  assert.equal(files.read(MARK), mark);
  assert.deepEqual(await areas(), ['web'], '깨진 코드는 아직 화면에 없다');
  back();
  assert.equal(await areas(), null, '되돌리면 풀린다');

  files.edit(VITE, () => "require('fs').writeFileSync('web/dist/a.js', '반만 씀'); process.exit(3);");
  await assert.rejects(build());
  assert.ok(!fs.existsSync(path.join(base, MARK)), '화면이 일부만 바뀌었다');
  assert.deepEqual(await areas(), ['web']);
  fixVite();
  await build();
  assert.equal(await areas(), null);

  files.edit(VITE, () => "require('fs').writeFileSync('started', ''); setTimeout(() => {}, 3000);");
  const cut = spawn(process.execPath, ['scripts/prepare.js', '--build'], { cwd: base, windowsHide: true, stdio: 'ignore', env: { ...process.env, HUB_DATA: path.join(base, 'data') } });
  await until(() => fs.existsSync(path.join(base, 'started')), '빌드 시작');
  const closed = once(cut, 'close');
  cut.kill('SIGKILL');
  await closed;
  fs.rmSync(path.join(base, 'data', 'prepare.lock'));
  assert.ok(!fs.existsSync(path.join(base, MARK)), '도중에 꺼졌다');
  assert.deepEqual(await areas(), ['web']);
  await new Promise((resolve) => { setTimeout(resolve, 3000); }); // 대역 vite 가 폴더를 놓게 한다
}

async function buildByHand(t) {
  const { base, files, areas } = setup(t);
  files.edit('web/src/main.jsx', (text) => `${text}// 고침\n`);
  assert.deepEqual(await areas(), ['web']);
  const vite = files.edit(VITE, (text) => `require('fs').rmSync('web/dist/.prepared', { force: true });${text}`); // 진짜 vite 처럼 dist 를 비운다
  await run(base, NPM, 'run', 'build');
  assert.equal(await areas(), null);
  assert.match(files.read('web/dist/index.html'), /새로 빌드함/);

  const old = files.read('web/src/main.jsx');
  files.edit(VITE, (text) => `${text}require('fs').writeFileSync('web/src/main.jsx', '만드는 동안 고침');`);
  await run(base, NPM, 'run', 'build');
  assert.deepEqual(await areas(), ['web']);
  files.write('web/src/main.jsx', old);
  assert.deepEqual(await areas(), ['web'], '바뀐 코드가 화면에 들어갔을 수 있다');
  vite();
  await run(base, NPM, 'run', 'build');
  assert.equal(await areas(), null);

  // 의존성이 바뀌었어도 npm run build 는 설치하지 않는다
  files.write('package-lock.json', '{"packages":{"":{},"node_modules/a":{}}}');
  const libraries = files.read('node_modules/.prepared');
  await run(base, NPM, 'run', 'build');
  assert.equal(files.read('node_modules/.prepared'), libraries);
  assert.deepEqual(await areas(), ['web'], '설치는 재시작이 한다');
}

test('서버가 불러오는 파일은 모두 살피는 목록에 들어 있다', () => {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, name] of fs.readFileSync(file, 'utf8').matchAll(/^(?:import|export)\s[^'"]*?['"](\.\.?\/[^'"]+)['"]/gm)) visit(path.join(path.dirname(file), name));
  };
  visit(path.join(ROOT, 'server', 'api', 'main.js'));
  const names = [...seen].map((file) => path.relative(ROOT, file).replaceAll('\\', '/'));
  assert.ok(names.includes('scripts/prepare.js') && names.length > 40, '불러오는 것을 따라갔다');
  assert.deepEqual(names.filter((name) => !SERVER.some((place) => name === place || name.startsWith(`${place}/`))), []);
});

// 베낀 허브로 켠 진짜 서버. 재시작한 서버까지 clear 가 찾아 끄게 허브와 자료를 한 폴더에 둔다
async function serve(t, change = () => {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 낡음 서버 '));
  const [home, data] = [path.join(folder, '설치 폴더'), path.join(folder, 'data')];
  const files = copyHub(home);
  files.write('web/src/main.jsx', '1');
  change(files);
  markPrepared(home);
  t.after(() => clear(folder));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const pid = async () => (await ownHealth(url, data))?.pid;
  const lab = {
    home, files, url, pid,
    async up() {
      const child = spawn(process.execPath, [path.join(home, 'server', 'index.js')], { cwd: home, env: { ...process.env, HUB_DATA: data, HUB_PORT: String(port), HUB_FAKE: path.join(import.meta.dirname, 'fake-cli.js') }, stdio: 'ignore', windowsHide: true });
      const now = await until(pid, '서버 켜기');
      lab.headers = { 'content-type': 'application/json', 'x-hub-key': fs.readFileSync(path.join(data, 'ui-key'), 'utf8') };
      lab.down = async () => { const closed = once(child, 'close'); child.kill('SIGKILL'); await closed; };
      return now;
    },
    needed: async () => (await (await fetch(`${url}/api/state`, { headers: lab.headers })).json()).restartNeeded,
    restart: async () => assert.equal((await fetch(`${url}/api/system/restart`, { method: 'POST', headers: lab.headers, body: '{}' })).status, 200),
    // 새로 이어진 창이 받는 인사
    async hello() {
      const stop = new AbortController();
      const events = await fetch(`${url}/api/events`, { headers: lab.headers, signal: stop.signal });
      const { value } = await events.body.pipeThrough(new TextDecoderStream()).getReader().read();
      stop.abort();
      return JSON.parse(/event: hello\ndata: (.+)/.exec(value)[1]);
    },
  };
  return lab;
}

async function justStarted(t) {
  const lab = await serve(t);
  for (let turn = 1; turn <= 5; turn += 1) {
    await lab.up();
    lab.files.edit('server/core/hub.js', (text) => `${text}\n// 고침 ${turn}\n`);
    assert.deepEqual((await until(lab.needed, `${turn}번째 알림`, 10_000)).areas, ['server']);
    await lab.down();
  }
  // 모든 코드를 읽은 다음에야 도는 줄이 다른 파일을 바꾼다
  lab.files.edit('server/core/states.js', (text) => `import { appendFileSync } from 'node:fs';\n${text}\nappendFileSync(new URL('./hub.js', import.meta.url), '\\n// 켜지는 도중에 고침\\n');\n`);
  await lab.up();
  assert.deepEqual((await until(lab.needed, '켜지는 도중의 변경', 10_000)).areas, ['server']);
}

// 켜질 때의 코드를 적은 바로 뒤에 고치고, 모두 불러온 뒤에 되돌린다. 도는 것은 고친 코드인데 앞뒤의 내용은 같다
async function backAgain(t) {
  const lab = await serve(t, (files) => {
    files.edit('server/api/started.js', (text) => `${text}\nconst HUB = path.join(import.meta.dirname, '..', 'core', 'hub.js');\nglobalThis.old = fs.readFileSync(HUB, 'utf8');\nfs.writeFileSync(HUB, globalThis.old + '\\n// 고침\\n');\n`);
    files.edit('server/core/states.js', (text) => `import { writeFileSync } from 'node:fs';\n${text}\nif (globalThis.old) writeFileSync(new URL('./hub.js', import.meta.url), globalThis.old);\n`);
  });
  await lab.up();
  assert.deepEqual((await until(lab.needed, '알림', 10_000)).areas, ['server']);
}

// 같은 때에 다시 저장했지만 내용은 같다. 들여다보는 기능이 없는 node 에서도 켜진다
async function sameAgain(t) {
  const watched = await serve(t, (files) => files.edit('server/api/started.js', (text) => `${text}\nconst HUB = path.join(import.meta.dirname, '..', 'core', 'hub.js');\nfs.writeFileSync(HUB, fs.readFileSync(HUB, 'utf8').replaceAll('\\n', '\\r\\n'));\n`));
  const plain = await serve(t, (files) => files.edit('server/api/started.js', (text) => text.replace('module.registerHooks?.', 'module.없는기능?.')));
  await Promise.all([watched.up(), plain.up()]);
  await new Promise((resolve) => { setTimeout(resolve, 3500); }); // 한 번 훑고 난 뒤에도
  assert.deepEqual([await watched.needed(), await plain.needed()], [null, null]);
}

async function lateWindow(t) {
  const lab = await serve(t, (files) => files.edit(VITE, () => "const go = setInterval(() => { if (require('fs').existsSync('go')) { console.error('못 만듦'); process.exit(3); } }, 50);"));
  await lab.up();
  assert.equal((await lab.hello()).restart, null);
  await lab.restart();
  assert.deepEqual((await lab.hello()).restart, { state: 'building', output: '' });
  await until(() => !fs.existsSync(path.join(lab.home, MARK)), '화면 빌드', 60_000);
  assert.deepEqual((await lab.hello()).restart, { state: 'building', output: '' });
  lab.files.write('go', '');
  await until(async () => (await lab.hello()).restart === null, '실패한 뒤', 20_000);
  assert.equal(await lab.needed(), null, '바뀐 것이 없는데 빌드만 실패했다');
}

async function wholeWay(t) {
  const lab = await serve(t);
  const { files, pid, needed } = lab;
  const first = await lab.up();
  assert.equal(await needed(), null);

  let news = '';
  const events = await fetch(`${lab.url}/api/events`, { headers: lab.headers });
  (async () => { for await (const chunk of events.body.pipeThrough(new TextDecoderStream())) news += chunk; })().catch(() => {});
  await until(() => news.includes('event: hello'), '소식 잇기');
  news = '';
  const back = files.edit('server/core/hub.js', (text) => `${text}\n// 고침\n`);
  // 켜질 때의 다른 소식(로그인, 도구 사본)이 늦게 올 수 있어, 화면처럼 소식이 올 때마다 다시 읽어 본다
  const told = await until(async () => { if (!news.includes('event: change')) return null; news = ''; return needed(); }, '바뀐 소식', 15_000);
  assert.deepEqual({ ...told, key: null }, { key: null, areas: ['server'], working: false });
  back();
  await until(async () => await needed() === null, '되돌리면 사라짐', 10_000);

  files.edit('server/core/hub.js', (text) => `${text}\n// 또 고침\n`);
  files.write('web/src/main.jsx', '2');
  await until(async () => (await needed())?.areas.length === 2, '서버와 화면', 10_000);
  assert.equal(await pid(), first, '저절로 재시작하지 않는다');

  await lab.restart();
  await until(async () => { const now = await pid(); return now && now !== first; }, '새 서버', 60_000);
  await new Promise((resolve) => { setTimeout(resolve, 3500); }); // 새 서버가 한 번 훑고 난 뒤에도
  assert.equal(await needed(), null);
}

// 저마다 자기 임시 폴더와 포트를 써서 나란히 돌아도 된다
describe('진짜 스크립트와 서버', { concurrency: 5 }, () => {
  test('빌드가 실패해도 앞의 화면이 그대로면 코드를 되돌렸을 때 풀리고, 화면이 바뀌었거나 도중에 꺼졌으면 다시 빌드하게 둔다', { timeout: 120_000 }, failedBuild);
  test('npm run build 로 만들면 화면이 새것으로 적히고, 만드는 동안 코드가 바뀌었으면 적지 않는다', { timeout: 120_000 }, buildByHand);
  test('켜진 직후에 고친 코드를 되풀이해도 모두 알리고, 불러온 뒤 켜지는 도중에 바뀐 것도 알린다', { timeout: 170_000 }, justStarted);
  test('서버 코드를 불러오는 사이에 고쳤다가 되돌려도 알린다', { timeout: 120_000 }, backAgain);
  test('서버 코드를 불러오는 사이에 내용이 같은 채로 다시 저장한 것은 알리지 않는다', { timeout: 120_000 }, sameAgain);
  test('빌드하는 도중에 이어진 창도 인사에서 진행 상태를 받고, 실패하면 비워진다', { timeout: 120_000 }, lateWindow);
  test('코드가 바뀌면 소식과 함께 restartNeeded 가 생기고, 저절로 재시작하지 않으며, 재시작하면 사라진다', { timeout: 120_000 }, wholeWay);
});
