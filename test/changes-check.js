// 변경 보기를 진짜 서버와 화면으로 본다: node test/changes-check.js [화면을 남길 폴더]
// 같은 이름 가리기, 묶기와 찾기, 차례대로 옮기기, 바뀐 까닭, 의견 안내, 읽지 못했을 때를 넓은 화면과 휴대폰 너비에서 함께 본다. 1분쯤 걸린다.
// 브라우저(Edge)가 필요해 npm test 에는 넣지 않는다. 허브를 임시 폴더에 베끼고 화면도 그곳에 빌드하므로 web/dist 와 쓰는 서버는 그대로다. CLI 는 흉내라 토큰을 쓰지 않는다.
// 읽기 실패와 보고 요약의 여러 경우는 화면이 받는 답만 바꿔 만든다(FAKE).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { build } from 'vite';
import { openBrowser } from './browser.js';
import { copyHub } from './copy.js';
import { clear, makeLab, sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const pictures = process.argv[2];
const DEEP = 'src/화면/설정/승인-방식-바꾸기/components/dialogs/confirmation/very-long-folder-name';
const FEW = ['app/index.js', 'app/pages/index.js', `app/${DEEP}/index.js`]; // 함께 도는 두 문제가 서로 기다리지 않게 파일을 나눈다
const MANY = ['lib/index.js', 'src/index.js', `${DEEP}/index.js`, 'lib/core/index.js', 'lib/core/store.js', 'src/App.jsx', 'src/parts/Row.jsx', 'src/parts/index.js', 'src/store.js', 'lib/util.js'];
const GOAL = '목록을 여는 데 걸리는 시간을 줄인다';
const LONG = `목록을 열 때 같은 자료를 두 번 읽던 것을 한 번으로 줄였습니다. ${'느린 곳을 찾아 하나씩 고치고 앞뒤로 재어 보았습니다. '.repeat(8)}\n둘째 문단입니다.\n마지막 줄까지 보입니다.`;
const NO_HUB = '서버에 닿지 않습니다'; // api.js 가 하는 말

const FILL = 'for file in "$@"; do printf "const one = 1;\\nconst two = 22;\\nconst three = 3;\\n// %s\\n" "$file" > "$file"; done\n';
const SCRIPT = `
import path from 'node:path';
const SETS = ${JSON.stringify({ 조금: FEW, 많이: MANY })};
export async function owner(api) {
  const reports = [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
  for (const id of reports) await api.tool('accept', { id });
  const said = [...api.prompt.matchAll(/\\[사용자 · M\\d+\\]\\n(\\S+)/g)].at(-1)?.[1];
  if (reports.length || !SETS[said]) return void await api.tool('report', { result: 'done', summary: '끝났습니다', commitMessage: '시험' });
  await api.tool('save_issue', { title: said + ' 고치기', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
  await api.tool('delegate', { assignments: [{ to: '화면', goal: ${JSON.stringify(GOAL)} + '\\n' + said + ' 묶음', rules: ['R1'], paths: said === '조금' ? ['app'] : ['src', 'lib'], readOnly: false, checks: [] }] });
}
export async function lead(api) {
  const files = SETS[/(조금|많이) 묶음/.exec(api.prompt)[1]];
  // 편집 도구로 하나씩 고치면 파일마다 훅이 두 번 떠서 오래 걸린다. 스크립트 하나로 모두 고친다
  const { isError, text } = await api.shell('bash "' + path.join(path.dirname(process.env.HUB_FAKE_SCRIPT), 'fill.sh').replaceAll('\\\\', '/') + '" "' + files.join('" "') + '"');
  if (isError) return void api.crash('파일을 고치지 못함: ' + text);
  await api.tool('report', { result: 'done', summary: '고쳤습니다', changedFiles: files, checks: [], unverified: [] });
}`;

// 화면이 받는 답을 바꾼다. window.fake: { list, diff: 읽지 못하게, by: 까닭의 자료를 바꾸는 글 }
const FAKE = `window.fake = {}; { const read = window.fetch; window.fetch = async (url, options) => {
  const [, kind] = /\\/api\\/issues\\/\\d+\\/(changes|diff)/.exec(String(url)) ?? [];
  if (!kind) return read(url, options);
  if (window.fake[kind === 'diff' ? 'diff' : 'list']) throw new TypeError('끊김');
  const answer = await read(url, options);
  if (kind === 'diff' || !answer.ok || window.fake.by === 'real') return answer;
  const value = await answer.json();
  for (const file of value.files) { const [{ id, name, goal }] = file.by; const LONG = ${JSON.stringify(LONG)};
    file.by = { long: [{ id, name, goal, summary: LONG }], old: [{ id, name, goal }], none: [{ id, name, goal, summary: null }], many: [1, 2, 3, 4].map((n) => ({ id: -n, name: name + n, goal, summary: n + '번째 보고. ' + LONG })) }[window.fake.by ?? 'long']; }
  return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
}; }`;

const began = Date.now();
const failures = [];
const cleanups = [];
const browsers = [];
const seconds = () => `${((Date.now() - began) / 1000).toFixed(0)}초`;

async function look({ lab, ids }, browser, who, { width, height, mobile }) {
  const { run, send, press, shows } = browser;
  await send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  const shot = async (name) => { if (pictures) { fs.mkdirSync(pictures, { recursive: true }); await sleep(250); await browser.shot(path.join(pictures, `${who}-${name}.png`)); } };
  const check = async (what, work) => {
    try { const note = await work(); console.log(`✓ ${seconds()} [${who}] ${what}${note ? ` · ${note}` : ''}`); } catch (error) {
      failures.push(`[${who}] ${what}`); console.log(`✗ ${seconds()} [${who}] ${what}\n    ${error.message.split('\n').slice(0, 25).join('\n    ')}`); await shot(`실패-${failures.length}`).catch(() => {});
    }
  };
  const wait = (code, what) => until(() => run(`(() => { const value = ${code}; return value instanceof Node ? true : value; })()`), what, 10_000);
  const key = async (name, { alt = false, code = name, number = { ArrowDown: 40, ArrowUp: 38, Escape: 27, Enter: 13 }[name] } = {}) => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: name, code, windowsVirtualKeyCode: number, modifiers: alt ? 1 : 0 }); await sleep(120); };
  const click = async (find, what) => {
    const at = await until(() => run(`(() => { const item = ${find}; if (!item) return null; item.scrollIntoView({ block: 'center' }); const box = item.getBoundingClientRect(); const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }; return item.contains(document.elementFromPoint(at.x, at.y)) ? at : null; })()`), `누를 곳: ${what}`, 10_000);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const fake = (patch) => run(`Object.assign(window.fake, ${JSON.stringify(patch)}); true`);
  const go = (id, file = null) => run(`location.hash = '#/issue/${id}/changes${file ? `?file=${encodeURIComponent(file)}` : ''}'; true`);
  const leave = async () => { await run("location.hash = '#/'; true"); await wait("!document.querySelector('.changes')", '홈'); };
  const here = () => run("new URLSearchParams(location.hash.split('?')[1]).get('file')");
  const rows = () => run("[...document.querySelectorAll('.side .list [data-row]')].map((row) => row.title)");
  const list = async () => { if (mobile && !await run("Boolean(document.querySelector('.side.drawer'))")) { await click("[...document.querySelectorAll('.top button')].find((item) => /^파일 \\d+개$/.test(item.innerText.trim()))", '파일 목록 단추'); await wait("document.querySelector('.side.drawer')?.getAnimations().length === 0", '목록 칸이 다 나옴'); } };
  // 글이 화면이나 제 칸 밖으로 나가 잘린 것
  const cut = (at) => run(`[...document.querySelectorAll(${JSON.stringify(at)})].flatMap((item) => { const box = item.getBoundingClientRect(); const wrong = [!box.width && '안 보임', box.left < -0.5 && '왼쪽 밖', box.right > innerWidth + 0.5 && '오른쪽 밖', item.scrollWidth > item.clientWidth + 1 && getComputedStyle(item).display !== 'inline' && '옆으로 넘침'].filter(Boolean); return wrong.length ? [item.innerText.slice(0, 50) + ': ' + wrong.join()] : []; })`);
  const fits = async (...at) => { for (const one of at) { assert.ok(await run(`Boolean(document.querySelector(${JSON.stringify(one)}))`), `${one} 이 있다`); assert.deepEqual(await cut(one), [], one); } };
  const codeAt = () => run("Math.round(document.querySelector('.changes .astryx-code-diff').getBoundingClientRect().top - document.querySelector('.changes').getBoundingClientRect().top)");

  await browser.open(lab.url);
  await shows(mobile ? '새 요청' : '서버 재시작', 20_000);

  await check('목록을 못 읽으면 가운데에 까닭과 다시 읽기가 나오고, 읽히면 내용이 나온다', async () => {
    await fake({ list: true });
    await go(ids.many); await shows('바뀐 파일 목록을 읽지 못했습니다'); await shows(NO_HUB);
    await fits('.not-read', '.not-read > span', '.not-read button'); await shot('1-목록 못 읽음');
    const middle = await run("(() => { const [a, b] = ['.changes', '.not-read button'].map((at) => document.querySelector(at).getBoundingClientRect()); return [(b.y - a.y) / a.height, (b.x + b.width / 2 - a.x) / a.width]; })()");
    assert.ok(middle[0] > 0.15 && middle[0] < 0.75 && Math.abs(middle[1] - 0.5) < 0.05, `가운데: ${middle}`);
    await press('다시 읽기'); await sleep(300); await shows('바뀐 파일 목록을 읽지 못했습니다');
    await fake({ list: false }); await press('다시 읽기');
    await wait("document.querySelector('.changes .astryx-code-diff')", '바뀐 줄'); assert.equal(await run("Boolean(document.querySelector('.not-read'))"), false);
  });

  await check('긴 까닭은 두 줄만 보이고 펼치면 끝까지 읽힌다. 바뀐 줄을 많이 밀어내지 않는다', async () => {
    await wait("document.querySelector('.why-changed .fold')?.innerText.includes('모두 읽기')", '펼치는 단추');
    await fits('.why-changed', '.why-changed p', '.how', '.top h1');
    const top = await codeAt(); assert.ok(top < (mobile ? 260 : 190), `바뀐 줄이 ${top}px 아래`);
    await shot('2-까닭과 안내');
    await press('모두 읽기');
    const p = await wait("(() => { const p = document.querySelector('.why-changed.open p'); return p && { whole: p.scrollHeight <= p.clientHeight + 1, text: p.innerText }; })()", '펼침');
    assert.ok(p.whole && p.text.endsWith('마지막 줄까지 보입니다.'), JSON.stringify(p)); await fits('.why-changed p'); await shot('3-까닭 펼침');
    await press('접기'); await wait("!document.querySelector('.why-changed.open')", '접힘');
    return `바뀐 줄은 위에서 ${top}px`;
  });

  await check('파일이 많으면 폴더로 묶이고 같은 이름이 가려진다', async () => {
    await list();
    const groups = await run("[...document.querySelectorAll('.side .group')].map((item) => item.innerText)");
    assert.equal(groups.length, new Set(MANY.map((file) => path.posix.dirname(file))).size, groups.join(' | ')); assert.ok(groups.includes(`${DEEP} · 1`));
    assert.deepEqual((await rows()).toSorted(), MANY.toSorted());
    await fits('.side .group', '.side [data-row]', '.side input'); await shot('4-폴더로 묶임');
  });

  await check('이름과 폴더로 찾고, 찾는 칸의 Esc 는 화면을 닫지 않는다', async () => {
    await list(); await click("document.querySelector('.side input')", '찾는 칸');
    await send('Input.insertText', { text: 'index core' }); await wait("document.querySelectorAll('.side .list [data-row]').length === 1", '하나만 남음');
    assert.deepEqual(await rows(), ['lib/core/index.js']); await fits('.side .head', '.side .group'); await shot('5-찾기');
    if (mobile) { // 휴대폰에는 Alt 와 Esc 가 없다. 줄을 누르면 목록이 닫히고 그 파일이 나온다
      await click('document.querySelector(".side .list [data-row]")', '찾은 줄'); await wait("!document.querySelector('.side.drawer')", '목록이 닫힘'); assert.equal(await here(), 'lib/core/index.js');
      await list(); assert.equal((await rows()).length, 1, '다시 열어도 찾던 말은 남는다'); await click("document.querySelector('.side input')", '찾는 칸'); await key('Escape'); assert.equal((await rows()).length, MANY.length);
      await click('document.querySelector(".side .list [data-row]")', '첫 줄'); return;
    }
    await key('ArrowDown', { alt: true }); assert.equal(await here(), 'lib/core/index.js', 'Alt+↓ 는 찾은 것으로 간다');
    assert.equal(await run('document.activeElement.value'), 'index core', '글과 초점은 그대로다');
    await key('ArrowDown', { alt: true }); assert.equal(await here(), 'lib/core/index.js', '더 갈 곳이 없으면 머문다');
    await key('Escape'); assert.deepEqual([(await rows()).length, await run("Boolean(document.querySelector('.changes'))")], [MANY.length, true]);
    await key('Escape'); assert.deepEqual([await run("document.activeElement.tagName"), await run("Boolean(document.querySelector('.changes'))")], ['BODY', true]);
  });

  if (!mobile) await check('Alt+↑↓ 는 보이는 차례대로 옮기고, 고른 줄이 목록에 보인다', async () => {
    await list(); const order = await rows();
    await click('document.querySelector(".side .list [data-row]")', '첫 줄'); await until(async () => await here() === order[0], '첫 파일');
    const walked = [order[0]];
    for (let step = 1; step < order.length; step += 1) { await key('ArrowDown', { alt: true }); walked.push(await here()); }
    assert.deepEqual(walked, order);
    await key('ArrowUp', { alt: true }); assert.equal(await here(), order.at(-2));
    await list(); assert.equal(await run("(() => { const row = document.querySelector('.side [data-row].on'); const [a, b] = [row, row.closest('.list')].map((item) => item.getBoundingClientRect()); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; })()"), true);
    await click('document.querySelector(".side .list [data-row]")', '첫 줄');
  });

  await check('파일 내용을 못 읽으면 까닭과 다시 읽기가 나오고, 읽히면 바뀐 줄이 나온다', async () => {
    await fake({ diff: true }); await go(ids.many, `${DEEP}/index.js`); await shows('파일 내용을 읽지 못했습니다'); await shows(NO_HUB);
    await fits('.not-read', '.not-read button', '.top h1'); await shot('6-내용 못 읽음');
    await fake({ diff: false }); await press('다시 읽기'); await wait("document.querySelector('.changes .astryx-code-diff')", '바뀐 줄');
  });

  await check('안내대로 줄 번호를 누르면 의견 칸이 열리고 달린다', async () => {
    assert.match(await run("document.querySelector('.how').innerText"), /줄 번호를 누르면/);
    await click("document.querySelector('.changes .astryx-code-diff button[aria-label]')", '줄 번호'); await wait("document.querySelector('.remark textarea')", '의견 칸');
    await send('Input.insertText', { text: '여기를 바꿔 주세요' }); await press('의견 달기'); await shows('내 의견'); await shows('의견 1개 · index.js'); await fits('.remark'); await shot('7-의견');
    await press('지우기');
  });

  await check('까닭: 서버가 준 그대로도 담당의 보고 요약이 나온다', async () => { await leave(); await fake({ by: 'real' }); await go(ids.many); await wait("document.querySelector('.why-changed p')?.innerText === '화면 · 고쳤습니다'", '진짜 보고 요약'); });

  await check('까닭: 보고가 없거나 옛 서버면 맡긴 일의 첫 줄, 여러 일이면 개수를 적고 접는다', async () => {
    for (const by of ['none', 'old']) { await leave(); await fake({ by }); await go(ids.many); await wait(`document.querySelector('.why-changed p')?.innerText === '화면 · 맡긴 일: ${GOAL}'`, `맡긴 일(${by})`); assert.equal(await run("Boolean(document.querySelector('.why-changed .fold'))"), false); }
    await leave(); await fake({ by: 'many' }); await go(ids.many); await wait("document.querySelectorAll('.why-changed p').length === 2", '둘만 보임');
    await wait("document.querySelector('.changes .astryx-code-diff')", '바뀐 줄');
    const top = await codeAt(); assert.ok(top < (mobile ? 300 : 240), `바뀐 줄이 ${top}px 아래`); await shot('8-여러 일');
    await press('모두 읽기 · 4건'); await wait("document.querySelectorAll('.why-changed p').length === 4", '모두 보임');
    return `바뀐 줄은 위에서 ${top}px`;
  });

  await check('파일이 적으면 찾는 칸 없이 폴더만 덧붙고, 다시 읽기만 실패하면 보던 내용이 남는다', async () => {
    await leave(); await fake({ by: 'long' }); await go(ids.few); await wait("document.querySelector('.changes .astryx-code-diff')", '바뀐 줄');
    await list(); assert.deepEqual([await rows(), await run("[...document.querySelectorAll('.side .folder')].map((item) => item.innerText)"), await run("document.querySelectorAll('.side input, .side .group').length")], [FEW, FEW.map((file) => path.posix.dirname(file)), 0]);
    await fits('.side .folder'); await shot('9-적은 파일');
    await click('document.querySelector(".side .list [data-row]")', '첫 줄');
    await fake({ list: true }); await lab.api(`/api/issues/${ids.few}/messages`, { text: '안부' }); // 오너의 턴이 돌면 목록을 다시 읽는다
    await until(async () => (await browser.text()).includes('앞서 읽은 바뀐 파일 목록을 보이고 있습니다'), '새로 읽지 못했다는 말', 20_000);
    await wait("document.querySelector('.changes .astryx-code-diff')", '보던 내용'); await fits('.not-read', '.not-read button'); await shot('10-다시 읽기만 실패');
    await fake({ list: false }); await press('다시 읽기'); await wait("!document.querySelector('.not-read')", '알림이 사라짐');
  });

  if (!mobile) await check('오른쪽 패널의 변경 파일도 폴더로 가려지고, 닫기 Esc 는 전처럼 듣는다', async () => {
    await run('document.activeElement.blur(); true'); await key('Escape'); await wait("!document.querySelector('.changes')", '문제 화면으로');
    await click("[...document.querySelectorAll('.right [role=tab], .right button')].find((item) => item.innerText.includes('변경 파일'))", '변경 파일 탭');
    await wait(`document.querySelectorAll('.right [data-row] .folder').length === ${FEW.length}`, '폴더'); await fits('.right [data-row]', '.right .folder'); await shot('11-오른쪽 패널');
  });
  await check('화면 오류가 없었다', async () => assert.deepEqual(browser.errors, []));
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 변경 '));
const edges = fs.mkdtempSync(path.join(os.tmpdir(), '허브 변경 화면 '));
try {
  const home = path.join(base, 'hub');
  copyHub(home);
  const page = build({ root: path.join(ROOT, 'web'), configFile: path.join(ROOT, 'web', 'vite.config.js'), logLevel: 'error', build: { outDir: path.join(home, 'web', 'dist'), emptyOutDir: true } });
  const ready = (async () => {
    const lab = await makeLab({ after: (work) => cleanups.push(work) }, { script: SCRIPT, home, files: Object.fromEntries([...FEW, ...MANY].map((file) => [file, 'const one = 1;\nconst two = 2;\n'])) });
    fs.writeFileSync(path.join(lab.base, 'fill.sh'), FILL);
    await lab.setup({ 화면: ['src', 'lib', 'app'] });
    // 셸로 고친 파일은 함께 도는 다른 일의 것으로 적힐 수 있어, 앞 담당의 실행이 끝난 뒤에 다음 문제를 낸다
    const ids = { few: await lab.ask('조금') };
    const { id: first } = await lab.waitFor(ids.few, '화면', ['reported', 'accepted'], 120_000);
    await until(() => lab.db('SELECT ended_at FROM runs WHERE assignment_id = ?', first).every((run) => run.ended_at), '앞 담당의 실행이 끝남', 60_000);
    ids.many = await lab.ask('많이');
    await Promise.all(Object.values(ids).map((id) => lab.waitFor(id, '오너', 'reported', 120_000).catch(async (error) => { throw new Error(`${error.message}: ${JSON.stringify((await lab.view(id)).assignments.map(({ name, status, line }) => [name, status, line]))} ${lab.stderr}`); })));
    return { lab, ids };
  })();
  const open = async (name) => { const browser = await openBrowser(path.join(edges, name)); browsers.push(browser); return browser; };
  const [own, wide, phone] = await Promise.all([ready, open('edge-wide'), open('edge-phone'), page]);
  console.log(`✓ ${seconds()} 시험용 허브와 화면이 준비됨`);
  const ends = await Promise.allSettled([look(own, wide, '넓은', { width: 1400, height: 900, mobile: false }), look(own, phone, '휴대폰', { width: 390, height: 844, mobile: true })]);
  for (const { reason } of ends) if (reason) { failures.push('도중에 멈춤'); console.log('✗ 도중에 멈춤', reason); }
} catch (error) { failures.push('준비하지 못함'); console.log('✗ 준비하지 못함', error); }
// 닫은 브라우저의 하위 프로세스가 남아 폴더를 쥐기도 한다. 이 시험의 폴더로 뜬 것만 끝낸다
const LEFT = `Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe' OR Name = 'chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(edges)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; exit 0`;
const sweep = async () => {
  await Promise.allSettled(browsers.map((browser) => browser.close()));
  if (process.platform === 'win32') await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', LEFT], { windowsHide: true });
};
const tidy = async (...works) => { for (const { reason } of await Promise.allSettled(works.map((work) => work()))) if (reason) console.log(`  정리하지 못함: ${reason.message}`); };
await tidy(sweep, ...cleanups);
await tidy(() => clear(base));
// 끝낸 브라우저는 이 프로세스가 끝나야 사라지곤 한다. 그 폴더는 뒤에 남긴 프로세스가 1분쯤 되풀이해 지운다
spawn(process.execPath, ['-e', "const fs = require('fs'); let left = 30; const timer = setInterval(() => { try { fs.rmSync(process.argv[1], { recursive: true, force: true }); clearInterval(timer); } catch { if (!(left -= 1)) clearInterval(timer); } }, 2000);", edges], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
console.log(`\n어긋남 ${failures.length}개 · ${seconds()}${failures.map((item) => `\n✗ ${item}`).join('')}`);
process.exit(failures.length ? 1 : 0);
