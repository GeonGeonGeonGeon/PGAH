// '재시작이 필요하다' 막대를 진짜 서버·진짜 화면·진짜 빌드로 이어 본다: node test/restart-bar-check.js [화면을 남길 폴더] [재시작 | 닫기 | 실패 | '켜진 직후' | '새 버전']
// 허브를 임시 폴더에 베껴 그 코드를 고친다. 이 폴더의 화면은 빌드하지 않는다. 2분쯤 걸리고 브라우저(Edge)가 필요해 npm test 에는 넣지 않는다. 토큰은 쓰지 않는다.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { markPrepared } from '../scripts/prepare.js';
import { openBrowser } from './browser.js';
import { copyHub } from './copy.js';
import { clear, makeLab, sleep, until } from './lab.js';
import { ownHealth } from './port.js';

const exec = promisify(execFile);
const SOURCE = path.join(import.meta.dirname, '..');
const [pictures, only] = process.argv.slice(2);
const LOOK = 6500; // 서버가 두 번 훑고도 남는 시간. 뜨지 않아야 할 것은 이만큼 본다
const PAGE_ONLY = '허브 화면이 바뀌어';
const BROKEN = (text) => `${text}\nconst 깨짐 = ;\n`;
let count = 0;
const add = (text) => { count += 1; return `${text}\n// 고침 ${count}\n`; };

// 화면과 의존성까지 진짜인 허브. 의존성은 이어 붙이기만 하고, 끝났다는 표시(.prepared)는 베낀 폴더에만 적힌다
function copyReal(home) {
  const files = copyHub(home);
  const web = path.join(SOURCE, 'web');
  fs.rmSync(path.join(home, 'web'), { recursive: true });
  fs.cpSync(web, path.join(home, 'web'), { recursive: true, filter: (from) => ![path.join(web, 'dist'), path.join(web, 'mockups')].includes(from) });
  fs.cpSync(path.join(SOURCE, 'package-lock.json'), path.join(home, 'package-lock.json'));
  const libraries = path.join(home, 'node_modules');
  fs.rmSync(libraries, { recursive: true });
  fs.mkdirSync(libraries);
  for (const name of fs.readdirSync(path.join(SOURCE, 'node_modules')).filter((item) => item[0] !== '.')) fs.symlinkSync(path.join(SOURCE, 'node_modules', name), path.join(libraries, name), 'junction');
  fs.mkdirSync(path.join(home, 'web', 'dist'));
  return files;
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), '허브 막대 확인 '));
const results = [];

async function scene(name, work) {
  if (only && only !== name) return;
  const folder = path.join(root, name);
  const home = path.join(folder, '설치 폴더');
  const files = copyReal(home);
  markPrepared(home);
  const cleanups = [];
  let browser = null;
  let lab = null;
  const line = (mark, text) => { results.push(`${mark} [${name}] ${text}`); console.log(results.at(-1)); };
  const health = () => ownHealth(lab.url, lab.data);
  const shot = async (label) => { if (pictures && browser) { fs.mkdirSync(pictures, { recursive: true }); await browser.shot(path.join(pictures, `${name}-${label}.png`)); } };
  try {
    await exec(process.execPath, [path.join(home, 'scripts', 'prepare.js'), '--build'], { cwd: home, env: { ...process.env, HUB_DATA: path.join(folder, 'build') }, windowsHide: true });
    // 업데이트 중이라는 소식은 시험이 대신 보낸다
    files.edit('server/api/main.js', (text) => `${text}\nsetInterval(() => { const file = path.join(dataDir, 'updating'); if (fs.existsSync(file)) { fs.rmSync(file); live.send('update', { tag: 'v9.9.9' }); } }, 100).unref();\n`);
    lab = await makeLab({ after: (item) => cleanups.push(item) }, { home });
    await lab.setup();
    browser = await openBrowser(path.join(folder, 'edge'));
    // 1분을 기다리는 '다시 켜지지 않음' 만 짧게 한다
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: 'const wait = window.setTimeout; window.setTimeout = (work, ms, ...rest) => wait(work, ms === 60000 ? 6000 : ms, ...rest);' });
    await browser.open(lab.url);
    await browser.shows('서버 재시작', 30_000);
    // 막대의 글과, 두 단추가 다른 것에 가리지 않았는지와, 아래 화면을 밀어내거나 덮지 않았는지
    const bar = () => browser.run(`(() => {
      const bar = document.querySelector('.restart-bar'); if (!bar) return null;
      const free = (button) => { const at = button?.getBoundingClientRect(); return Boolean(at?.width) && button.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2)); };
      const buttons = [...bar.querySelectorAll('button')]; const go = buttons.find((item) => item.innerText.trim() === '재시작'); const close = buttons.find((item) => item !== go);
      const main = document.querySelector('.app .main, .app main')?.getBoundingClientRect(); const page = document.documentElement;
      return { text: bar.innerText, buttons: free(go) && free(close), fits: (!main || bar.getBoundingClientRect().bottom <= main.top + 1) && page.scrollHeight <= innerHeight && page.scrollWidth <= innerWidth };
    })()`);
    const click = async (at, clickCount = 1) => { for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount }); };
    const h = {
      home, files, lab, browser, bar, health, folder, click, shot, say: (text) => line('✓', text), found: (text) => line('!', text),
      shown: (words = '재시작해야 적용됩니다', ms = 20_000) => until(async () => { const now = await bar(); return now?.text.includes(words) ? now : null; }, `막대에 '${words}'`, ms),
      gone: (ms = 20_000) => until(async () => !await bar(), '막대가 사라짐', ms),
      never: async (what) => { const end = Date.now() + LOOK; while (Date.now() < end) { assert.equal(await bar(), null, `${what}: 뜨지 않아야 한다`); await sleep(200); } },
      close: async () => {
        await click(await browser.run("(() => { const box = [...document.querySelectorAll('.restart-bar button')].find((item) => item.innerText.trim() !== '재시작').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()"));
        await until(async () => !await bar(), '닫힘', 3000);
      },
      reload: async () => { await browser.send('Page.reload'); await sleep(700); await browser.shows('서버 재시작'); },
      next: (before) => until(async () => { const now = await health(); return now?.ok && now.pid !== before ? now.pid : null; }, '새 서버', 90_000).catch(async (error) => { throw new Error(`${error.message}\n--- 화면 ---\n${await browser.text()}`); }),
      needed: async () => (await lab.api('/api/state')).restartNeeded,
      openSecond: () => browser.send('Runtime.evaluate', { expression: 'window.second = window.open(location.origin); 0', userGesture: true }),
      second: () => browser.run("Boolean(window.second?.document.querySelector('.restart-bar'))"),
    };
    await h.never('고친 것이 없을 때');
    await work(h);
    assert.deepEqual(browser.errors, [], '화면에서 난 오류가 없다');
  } catch (error) {
    line('✗', error.stack);
    process.exitCode = 1;
    await shot('실패').catch(() => {});
  } finally {
    await browser?.close();
    // 재시작한 서버는 lab 이 띄운 것이 아니므로 말로 끈다
    if (lab && await health()) await lab.api('/api/system/stop', {}).catch(() => {});
    for (const item of cleanups) await item().catch((error) => console.error(`정리: ${error.message}`));
  }
}

await Promise.all([
  scene('재시작', async (h) => {
    const { browser, files, say } = h;
    let { pid } = await h.health();
    await browser.run('window.same = true');
    files.edit('server/core/hub.js', add);
    await h.shown('허브 프로그램이 바뀌어');
    assert.ok(await browser.run('window.same'), '새로고침 없이 떴다');
    for (const hash of ['#/settings', '#/md', '#/trains', '#/usage', '#/']) {
      await browser.run(`location.hash = '${hash}'`);
      await sleep(400);
      const now = await h.bar();
      assert.ok(now?.buttons && now.fits, `${hash}: ${JSON.stringify(now)}`);
    }
    await h.shot('뜸');
    say('서버 코드를 고치면 새로고침 없이 뜨고, 어느 화면에서도 아래를 가리지 않는다');

    assert.equal((await h.health()).pid, pid, '혼자 재시작하지 않았다');
    const at = await until(() => browser.spot('재시작'), '재시작 단추');
    await h.click(at);
    await h.click(at, 2);
    await browser.shows('화면을 새로 빌드하는 중');
    assert.equal(await h.bar(), null, '재시작하는 동안에는 진행 알림만 보인다');
    assert.ok(!(await browser.text()).includes('하지 못했습니다'), '두 번 눌러도 오류가 없다');
    pid = await h.next(pid);
    await browser.shows('새로 빌드해 다시 켰습니다', 30_000);
    await h.never('재시작한 뒤');
    say('막대의 단추로 서버가 실제로 바뀌고 막대가 사라진다');

    files.edit('server/shared/answers.js', add);
    await h.shown('허브 프로그램과 화면이 바뀌어');
    for (const type of ['rawKeyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, modifiers: 1, key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66 });
    await browser.shows('화면을 새로 빌드하는 중');
    pid = await h.next(pid);
    await browser.shows('새로 빌드해 다시 켰습니다', 30_000);
    await h.gone();
    say('Alt+B 로도 재시작되고 사라진다');

    await browser.press('서버 재시작');
    await browser.shows('화면 빌드 중');
    await until(() => !fs.existsSync(path.join(h.home, 'web/dist/.prepared')), '빌드 시작', 40_000);
    await sleep(1000);
    files.edit('web/src/Home.jsx', (text) => `${text}\nwindow.midBuild = true;\n`);
    await h.next(pid);
    // 빌드가 코드를 읽기 전에 고쳤으면 이미 화면에 들어가 알릴 것이 없다. 들어가지 않았는데 알리지 않으면 놓친 것이다
    const how = await h.shown(PAGE_ONLY, 30_000).then(() => '재시작 뒤 알린다', async (error) => { if (await browser.run('window.midBuild')) return '이미 화면에 들어가 알리지 않는다'; throw error; });
    say(`고친 것이 없어도 왼쪽 단추는 그대로 되고, 빌드하는 도중에 고친 화면은 ${how}`);
  }),

  scene('닫기', async (h) => {
    const { browser, files, say, home, lab } = h;
    const { pid } = await h.health();
    for (const name of ['test/a.test.js', 'README.md', 'CHANGELOG.md', 'data/x.txt', 'web/mockups/a.html', 'scripts/restart.js']) files.write(name, `${name} 바뀜`);
    fs.mkdirSync(path.join(lab.project, 'server'), { recursive: true });
    fs.writeFileSync(path.join(lab.project, 'server', 'index.js'), '1');
    files.edit('server/core/view.js', (text) => text);
    await h.never('상관없는 변경');
    say('시험·문서·data·다른 프로젝트·같은 내용으로 다시 저장한 것에는 뜨지 않는다');

    files.edit('server/core/hub.js', add);
    await h.shown();
    await h.close();
    await h.reload();
    await h.never('닫고 새로고침한 뒤');
    const back = files.edit('server/core/hub.js', add);
    await h.shown();
    await h.reload();
    await h.shown();
    back();
    await h.gone();
    say('닫으면 새로고침해도 닫혀 있고, 또 고치면 다시 뜬다. 되돌리면 사라진다');

    files.edit('server/core/hub.js', add);
    await h.shown();
    await h.openSecond();
    await until(h.second, '둘째 창에도 뜸', 15_000);
    await browser.run('window.second.close()');
    await h.close();
    await browser.run("(() => { window.times = 0; let was = false; new MutationObserver(() => { const is = Boolean(document.querySelector('.restart-bar')); if (is && !was) window.times += 1; was = is; }).observe(document.body, { childList: true, subtree: true }); })()");
    for (let turn = 0; turn < 60; turn += 1) { files.edit('server/core/hub.js', add); await sleep(50); }
    await h.shown();
    await sleep(3000);
    assert.equal(await browser.run('window.times'), 1);
    say('창마다 뜨고, 연달아 60번 저장해도 깜박이지 않는다');

    // 지움과 진짜 잠금
    const core = path.join(home, 'server/core');
    const before = (await h.needed()).key;
    fs.renameSync(core, path.join(home, 'away'));
    await until(async () => (await h.needed())?.key !== before, '폴더가 사라진 것을 알아챔');
    fs.renameSync(path.join(home, 'away'), core);
    await until(async () => (await h.needed())?.key === before, '돌아온 것을 알아챔');
    const mark = path.join(h.folder, 'held');
    const holder = exec('powershell.exe', ['-NoProfile', '-Command', `$f = [IO.File]::Open('${path.join(home, 'prompts', 'owner.md')}', 'Append', 'Write', 'None'); $f.WriteByte(65); $f.Flush($true); Set-Content -LiteralPath '${mark}' 1; Start-Sleep 6; $f.Close()`], { windowsHide: true });
    await until(() => fs.existsSync(mark), '잠금');
    await sleep(4000);
    assert.equal((await h.needed())?.key, before, '잠긴 동안에는 앞의 답을 지킨다');
    await holder;
    await until(async () => (await h.needed())?.key !== before, '풀린 뒤에 알아챔', 10_000);
    assert.equal((await h.health()).pid, pid);
    say('폴더가 사라지거나 파일이 잠겨도 죽지 않고 풀리면 알아챈다. 내내 스스로 재시작하지 않았다');

    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await sleep(800);
    assert.ok((await h.bar()).buttons);
    await h.shot('휴대폰');
    say('휴대폰 너비에서도 두 단추를 누를 수 있다');
  }),

  scene('실패', async (h) => {
    const { browser, files, say, found, home, lab } = h;
    let { pid } = await h.health();
    const fix = files.edit('server/core/hub.js', BROKEN);
    await h.shown();
    await browser.press('재시작');
    await browser.shows('재시작하지 못했습니다', 60_000);
    await h.shown();
    assert.ok((await browser.text()).includes('hub.js'), '까닭이 보인다');
    assert.equal((await h.health()).pid, pid);
    fix();
    await h.gone();
    const fixPage = files.edit('web/src/Home.jsx', BROKEN);
    await h.shown(PAGE_ONLY);
    await browser.press('재시작');
    await until(async () => (await browser.text()).includes('Home.jsx'), '화면을 만들지 못한 까닭', 60_000);
    await h.shown(PAGE_ONLY);
    say('깨진 코드로 누르면 까닭을 알리고 앞 서버와 막대가 남는다');
    fixPage();
    await sleep(LOOK);
    if (await h.needed()) found('화면 빌드가 실패한 뒤에는 코드를 되돌려도 막대가 남는다. 재시작하면 풀린다');
    await browser.press('서버 재시작');
    pid = await h.next(pid);
    await browser.shows('새로 빌드해 다시 켰습니다', 30_000);
    await h.gone();

    const npm = process.env.HUB_NPM ?? path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    await exec(process.execPath, [npm, 'run', 'build'], { cwd: home, env: { ...process.env, HUB_DATA: lab.data }, windowsHide: true });
    await sleep(LOOK);
    if (await h.needed()) found('바뀐 것이 없는데 npm run build 를 손으로 돌리면 화면이 바뀌었다고 알린다. 재시작하면 풀린다');

    files.edit('server/core/hub.js', add);
    await h.shown('허브 프로그램');
    fs.writeFileSync(path.join(lab.data, 'updating'), '');
    await browser.shows('v9.9.9 으로 업데이트하는 중입니다', 5000);
    assert.equal(await h.bar(), null, '업데이트 중에는 숨는다');
    await h.reload();
    await h.shown();
    process.kill(pid, 'SIGKILL');
    await browser.shows('허브와 연결이 끊겼습니다');
    assert.equal(await h.bar(), null, '끊긴 동안에는 숨는다');
    files.edit('server/core/view.js', add);
    files.edit('web/src/Home.jsx', add);
    await lab.up();
    await h.shown(PAGE_ONLY);
    say('업데이트 중·연결 끊김 알림과 겹치지 않는다. 꺼진 사이 고친 것은 빌드하지 않은 화면만 알린다');

    const fixScript = files.edit('scripts/restart.js', () => "process.send?.('ready'); process.disconnect();\n"); // 꺼진 뒤 켜지지 않게 한다
    await browser.press('재시작');
    await browser.shows('화면을 새로 빌드하는 중');
    await h.openSecond();
    // 창이 아직 비어 있어 막대가 없는 것과 가리게, 진행 상태가 보일 때까지 함께 본다
    const late = await until(() => browser.run("(() => { const page = window.second?.document; if (page?.querySelector('.restart-bar')) return 'bar'; return /화면 빌드 중|서버 다시 켜는 중/.test(page?.body?.innerText ?? '') && 'busy'; })()"), '새로 연 창의 진행 상태', 15_000).catch(() => '없음');
    if (late === 'bar' || await h.second()) found('빌드하는 도중에 새로 연 창에는 막대가 다시 보인다');
    else assert.equal(late, 'busy', '새로 연 창에도 재시작하는 중이라고 보인다');
    await browser.shows('허브가 다시 켜지지 않았습니다', 90_000);
    assert.equal(await h.bar(), null, '겹치지 않는다');
    await h.shot('다시 켜지지 않음');
    fixScript();
    await lab.up();
    await until(async () => !(await browser.text()).includes('다시 켜지지 않았습니다'), '저절로 이어짐');
    await h.never('다시 켠 뒤');
    say('다시 켜지지 않으면 그 알림만 보이고, 다시 켜면 둘 다 사라진다');
  }),

  // 새 서버가 '켜질 때의 코드' 를 적기 전에 바뀐 파일
  scene('켜진 직후', async (h) => {
    let missed = 0;
    for (let turn = 0; turn < 3; turn += 1) {
      await h.lab.down();
      await h.lab.up();
      h.files.edit('server/core/hub.js', add);
      await sleep(LOOK);
      if (!await h.needed()) missed += 1;
    }
    if (missed) h.found(`서버가 켜진 직후에 고친 코드를 3번 중 ${missed}번 끝내 알리지 않았다`); else h.say('서버가 켜진 직후에 고친 코드도 알린다');

    let wrong = 0;
    for (let turn = 0; turn < 4; turn += 1) {
      await h.lab.down();
      if (turn === 2) h.files.edit('server/core/hub.js', (text) => text.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'));
      await h.lab.up();
      await sleep(LOOK);
      if (await h.needed()) wrong += 1;
    }
    if (wrong) h.found(`바꾸지 않고 켰는데 4번 중 ${wrong}번 헛알림이 떴다`); else h.say('바꾸지 않고 켜면 줄바꿈이 어떻든 알리지 않는다');

    // once 파일이 있을 때만, 켜질 때의 코드를 적은 바로 뒤에 고치고 모두 불러온 뒤에 되돌린다
    await h.lab.down();
    h.files.edit('server/api/started.js', (text) => `${text}\nconst [ONCE, HUB] = [path.join(BASE, 'once'), path.join(BASE, 'server/core/hub.js')];\nif (fs.existsSync(ONCE)) { fs.rmSync(ONCE); globalThis.back = [HUB, fs.readFileSync(HUB)]; fs.appendFileSync(HUB, '\\n// 고침\\n'); }\n`);
    h.files.edit('server/core/states.js', (text) => `import { writeFileSync } from 'node:fs';\n${text}\nif (globalThis.back) writeFileSync(...globalThis.back);\n`);
    h.files.write('once', '');
    await h.lab.up();
    await h.shown('허브 프로그램이 바뀌어');
    const { pid } = await h.health();
    await h.browser.press('재시작');
    await h.next(pid);
    await h.gone();
    await h.never('재시작한 뒤');
    h.say('켜지는 사이에 고쳤다가 되돌린 코드도 알리고, 재시작하면 사라진다');
  }),

  // 새 버전 준비(scripts/release.js)를 진짜 화면 빌드로 돌린다. 원격 저장소는 잇지 않고, 자동 시험은 하나로 줄인다
  scene('새 버전', async (h) => {
    const { files, home, lab, say, found } = h;
    files.write('.gitignore', 'node_modules/\nweb/dist/\n');
    files.write('CHANGELOG.md', '# 바뀐 점\n\n## 9.9.9\n\n- 시험\n');
    files.write('test/a.test.js', "import { test } from 'node:test';\ntest('a', () => {});\n");
    // 허브가 켠 AI 가 돌리면 커밋을 막는 설정이 물려 온다. 임시 저장소에는 주지 않는다
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_CONFIG_|NODE_TEST)/i.test(key))), HUB_DATA: lab.data };
    await exec('git', ['init', '-q', '-b', 'main'], { cwd: home, env, windowsHide: true });
    const release = () => exec(process.execPath, ['scripts/release.js', '9.9.9', '--ok=예제'], { cwd: home, env, windowsHide: true }).then(({ stdout }) => ({ code: 0, text: stdout }), (error) => ({ code: error.code, text: `${error.stdout}${error.stderr}` }));

    const fix = files.edit('web/src/Home.jsx', BROKEN);
    const broken = await release();
    assert.equal(broken.code, 1, broken.text);
    assert.match(broken.text, /화면 빌드 실패[^]*Home\.jsx/);
    assert.doesNotMatch(broken.text, /자동 시험|git push/);
    fix();
    say('화면을 만들지 못하면 까닭을 보이고 멈춘다');

    const done = await release();
    assert.equal(done.code, 0, done.text);
    assert.match(done.text, /✓ 화면 빌드[^]*✓ 자동 시험[^]*git push/);
    await sleep(LOOK);
    const { areas } = await h.needed();
    assert.ok(areas.includes('server'), '버전 번호는 재시작해야 바뀐다');
    if (areas.includes('web')) found('새 버전을 준비한 뒤 화면이 옛것이라고 알린다'); else say('새 버전을 준비한 뒤 화면이 옛것이라고 알리지 않는다');
  }),
]);

// 이어 붙인 의존성을 먼저 떼어, 정리가 원본을 건드리지 않게 한다
for (const name of fs.readdirSync(root)) {
  const libraries = path.join(root, name, '설치 폴더', 'node_modules');
  for (const item of fs.readdirSync(libraries)) if (item[0] !== '.') fs.unlinkSync(path.join(libraries, item));
}
// 창을 둘 연 브라우저는 닫으라고 해도 남을 때가 있다. 이 시험의 폴더를 쓰는 것만 끈다
await exec('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe' OR Name = 'chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(root)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true });
for (let turn = 0; ; turn += 1) {
  try { await clear(root); break; } catch (error) {
    if (turn === 4) { console.error(`임시 폴더를 지우지 못했습니다: ${root} (${error.code})`); break; } // 백신이나 갓 끝난 브라우저가 잠깐 붙들고 있다
    await sleep(2000);
  }
}
console.log(`\n${results.join('\n')}\n시험용 서버와 브라우저를 모두 껐습니다`);
