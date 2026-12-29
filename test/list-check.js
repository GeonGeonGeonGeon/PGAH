// 최근 작업 목록의 'AI가 일한 시간' 이 끝나는 중에 완료한 문제에서도 멈추는지 진짜 서버와 화면을 이어 본다: node test/list-check.js
// 브라우저가 필요해 npm test 에는 넣지 않는다. 허브를 임시 폴더에 베끼고 화면도 그곳에 빌드하므로 web/dist 는 바뀌지 않는다. CLI 는 대본이라 토큰을 쓰지 않는다. 1분 반쯤 걸린다.
// 서로 다른 서버 넷이 함께 돈다. 고친 화면 둘(상황을 나눔), 지켜보기를 뺀 화면(시험이 문제를 정말 잡는지), 정리를 늦추지 않은 허브.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { Store } from '../server/store/db.js';
import { total } from '../web/src/format.js';
import { openBrowser } from './browser.js';
import { copyHub } from './copy.js';
import { clear, makeLab, sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const SLOW_MS = 120_000; // 바쁜 PC 에서는 끝낸 프로세스가 사라지는 데 30초 가까이 걸리기도 한다
const WATCH = 'useIssue(!now && issue.spent?.since ? issue.id : null)';
const SCRIPT = `export async function owner(api) {
  api.say('일함');
  if (/다시 해 줘/.test(api.prompt)) return void await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' });
  for (;;) await api.sleep(1000);
}`;
// 화면의 시계를 한 시간 앞으로 두면, 아직 세는 줄은 1시간이 넘고 멈춘 줄은 서버의 값 그대로다. 15초마다 다시 세는 것은 0.3초로 당긴다
const INIT = `{ const now = Date.now; Date.now = () => now() + 3_600_000;
  const every = window.setInterval; window.setInterval = (work, ms, ...rest) => every(work, ms === 15_000 ? 300 : ms, ...rest);
  const read = window.fetch; window.calls = []; window.broken = null;
  window.fetch = (url, options) => { window.calls.push(String(url)); if (window.broken === String(url)) return Promise.reject(new TypeError('시험')); return read(url, options); }; }`;

const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 목록 '));
const browsers = [];
const cleanups = [];
const began = Date.now();
const say = (who, text) => console.log(`✓ ${((Date.now() - began) / 1000).toFixed(0)}초 [${who}] ${text}`);

// held: 멈춘 실행의 정리를 시험이 settle 파일을 놓을 때까지 늦춘다
function copyTo(name, { held }) {
  const home = path.join(base, name);
  const copy = copyHub(home);
  if (held) copy.edit('server/runner/relay.js', (code) => {
    const next = code.replace('await killed; end(', "await killed; while (reason?.stopped && !fs.existsSync(file('settle'))) await new Promise((resolve) => { setTimeout(resolve, 50); }); end(");
    assert.notEqual(next, code, '중계의 끝내는 곳을 찾음');
    return next;
  });
  return home;
}
// isOld: 지켜보기를 뺀 화면
async function buildPage(home, { isOld = false } = {}) {
  let isCut = false;
  const cut = { name: 'cut', enforce: 'pre', transform(code, id) { if (!id.replace(/\\/g, '/').endsWith('/src/Sidebar.jsx')) return null; assert.ok(code.includes(WATCH), '지켜보는 곳을 찾음'); isCut = true; return code.replace(WATCH, 'useIssue(null)'); } };
  await build({ root: path.join(ROOT, 'web'), configFile: path.join(ROOT, 'web', 'vite.config.js'), logLevel: 'error', plugins: isOld ? [cut] : [], build: { outDir: path.join(home, 'web', 'dist'), emptyOutDir: true } });
  assert.equal(isCut, isOld);
}

// page: 화면을 빌드하는 중인 약속. 그동안 서버를 먼저 준비한다
async function start({ home, page }) {
  const lab = await makeLab({ after: (work) => cleanups.push(work) }, { script: SCRIPT, home });
  await lab.setup();
  await page;
  const browser = await openBrowser(path.join(lab.base, 'edge'));
  browsers.push(browser);
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  await browser.open(lab.url);
  await browser.shows('서버 재시작', 20_000);

  const change = (sql, ...params) => { const store = new Store(path.join(lab.data, 'hub.db')); try { store.run(sql, ...params); } finally { store.close(); } };
  const runOf = (id) => lab.db('SELECT * FROM runs WHERE issue_id = ? ORDER BY id DESC LIMIT 1', id)[0];
  const hint = (id) => browser.run(`document.querySelector('.side [data-issue="${id}"]')?.title.match(/AI가 일한 시간 (총 .+)/)?.[1] ?? null`);
  return {
    lab, browser, change, runOf, hint,
    // 도는 문제를 만들고, 몇 분 일한 것처럼 시작을 앞으로 옮긴다
    async begin(title, minutes, projectId = lab.projectId) {
      const { id } = await lab.api('/api/issues', { projectId, text: title });
      await until(() => runOf(id)?.status === 'running', `${title} 시작`);
      change('UPDATE runs SET started_at = started_at - ? WHERE issue_id = ?', minutes * 60_000, id);
      return id;
    },
    async finish(id) { await lab.api(`/api/issues/${id}/stop`, {}); await lab.api(`/api/issues/${id}/complete`, {}); },
    letGo: (id) => fs.writeFileSync(path.join(lab.data, 'runs', String(runOf(id).id), 'settle'), ''),
    ended: (id) => until(() => runOf(id).ended_at, `#${id} 의 실행이 정리됨`, SLOW_MS),
    async grows(id, what) {
      let text;
      await until(async () => { text = await hint(id); return text?.startsWith('총 1시간'); }, what, 8000).catch(() => { throw new Error(`${what}: 세고 있어야 하는데 '${text}'`); });
      assert.equal(runOf(id).ended_at, null, '아직 정리되기 전이다');
    },
    async stops(id, what) {
      const { spent } = (await lab.view(id)).issue;
      assert.equal(spent.since, null);
      let text;
      await until(async () => { text = await hint(id); return text === total(spent); }, what, 8000).catch(() => { throw new Error(`${what}: 목록 '${text}', 서버 '${total(spent)}'`); });
      await sleep(700); // 다시 세는 때(0.3초)가 두 번 지나도 그대로여야 한다
      assert.equal(await hint(id), total(spent), what);
      return text;
    },
    calls: async (pattern) => (await browser.run('window.calls')).filter((url) => pattern.test(url)).length,
    clearCalls: () => browser.run('window.calls = []; true'),
    // 1.5초 동안 요청이 없을 때까지 기다린다
    settled: () => until(async () => { await browser.run('window.calls = []; true'); await sleep(1500); return browser.run('!window.calls.length'); }, '요청이 잠잠해짐'),
    search: (text) => browser.run(`{ const box = document.querySelector('.side input[placeholder^="문제 검색"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, ${JSON.stringify(text)}); box.dispatchEvent(new Event('input', { bubbles: true })); } true`),
    async narrow(from, to) {
      await browser.press(from);
      await until(() => browser.run(`(() => { const item = [...document.querySelectorAll('[role=option]')].find((one) => one.innerText.trim() === ${JSON.stringify(to)}); item?.click(); return Boolean(item); })()`), `고를 것: ${to}`, 5000);
    },
    gone: (id, what) => until(() => browser.run(`!document.querySelector('.side [data-issue="${id}"]')`), what, 5000),
  };
}
const LIST = /\/issues\?/;
const one = (id) => new RegExp(`/issues/${id}$`);

// 기본, 여럿, 검색, 탭, 프로젝트로 좁히기
async function places(home) {
  const who = '고친 화면 1';
  const it = await start(home);
  const { lab, browser } = it;
  const other = path.join(lab.base, '둘째 저장소');
  fs.mkdirSync(other);
  const second = (await lab.api('/api/projects', { name: '둘째', path: other, consent: true })).id;
  const names = ['가 하나', '나 여럿', '다 여럿', '라 찾기', '마 탭', '바 좁히기'];
  const [basic, manyA, manyB, found, tab, narrowed] = await Promise.all(names.map((name, index) => it.begin(name, 5 + index, name.startsWith('바') ? second : lab.projectId)));
  await browser.press('최근 작업');
  await until(() => it.hint(basic), '목록이 보임');

  await it.finish(basic);
  await it.grows(basic, '정리되기 전');
  await it.settled(); // 완료해서 다시 읽는 목록이 늦게 와 섞이지 않게 한다
  const before = JSON.stringify((await lab.api('/api/state')).issues);
  it.letGo(basic); await it.ended(basic);
  const text = await it.stops(basic, '정리된 뒤');
  assert.equal(await it.calls(LIST), 0, `정리되었다고 목록 전체를 다시 읽지 않는다. 요청 ${JSON.stringify(await browser.run('window.calls'))}\n앞 ${before}\n뒤 ${JSON.stringify((await lab.api('/api/state')).issues)}`);
  const reads = await it.calls(one(basic));
  assert.ok(reads >= 1 && reads <= 4, `그 문제를 읽은 수 ${reads}`);
  await browser.run(`location.hash = '#/issue/${basic}'`);
  await until(async () => await browser.run("document.querySelector('.steps .total')?.innerText") === text, '문제 화면의 총 시간과 같음', 8000);
  await browser.run("location.hash = '#/'");
  say(who, `끝나는 중에 완료: 정리되면 ${text} 에서 멈추고 문제 화면과 같다. 그 문제만 ${reads}번 읽고 목록은 다시 읽지 않았다`);

  await it.finish(manyA); await it.finish(manyB);
  await it.grows(manyA, '여럿 가운데 첫째'); await it.grows(manyB, '여럿 가운데 둘째');
  it.letGo(manyB); await it.ended(manyB);
  await it.stops(manyB, '먼저 정리된 것'); await it.grows(manyA, '아직인 것은 계속 센다');
  it.letGo(manyA); await it.ended(manyA); await it.stops(manyA, '나중에 정리된 것');
  say(who, '여럿이 끝나는 중이면 정리된 것부터 하나씩 멈춘다');

  await it.search('찾기'); await it.gone(basic, '검색 결과만 남음');
  await it.finish(found); await it.grows(found, '검색 결과');
  await it.search('없는 말'); await it.gone(found, '다른 검색어');
  await it.search('라 찾기'); await it.grows(found, '검색어를 바꿨다 돌아옴');
  await it.search('라 찾'); await sleep(400); // 줄이 남은 채 검색어만 바뀐다
  it.letGo(found); await it.ended(found); await it.stops(found, '검색 결과가 정리된 뒤');
  await it.search(''); await it.stops(found, '검색을 지운 뒤');
  say(who, '검색 결과에서도 멈추고, 검색어를 도중에 바꿔도 맞다');

  await it.finish(tab); await it.grows(tab, '탭을 바꾸기 전');
  await browser.press('프로젝트'); await it.gone(tab, '프로젝트 탭');
  await it.settled();
  it.letGo(tab); await it.ended(tab); await sleep(1000);
  assert.equal(await it.calls(one(tab)), 0, '줄이 없으면 지켜보지 않는다');
  await browser.press('최근 작업'); await it.stops(tab, '탭으로 돌아온 뒤');
  say(who, '탭을 바꾸면 지켜보기를 그만두고, 돌아오면 멈춘 값이다');

  await it.finish(narrowed); await it.grows(narrowed, '좁히기 전');
  await it.narrow('모든 프로젝트', '예제'); await it.gone(narrowed, '다른 프로젝트로 좁힘');
  await it.narrow('예제', '둘째'); await it.grows(narrowed, '그 프로젝트로 좁힘');
  it.letGo(narrowed); await it.ended(narrowed); await it.stops(narrowed, '좁힌 채 정리된 뒤');
  await it.narrow('둘째', '모든 프로젝트'); await it.stops(basic, '다시 넓힌 뒤 앞의 문제'); await it.stops(narrowed, '다시 넓힌 뒤');
  assert.deepEqual(browser.errors, [], '화면에서 난 오류가 없다');
  say(who, '프로젝트로 좁혔다 넓혀도 멈춘다. 화면 오류 없음');
}

// 더 보기, 서버 끊김, 다시 말하기, 정리된 뒤의 요청
async function troubles(home) {
  const who = '고친 화면 2';
  const it = await start(home);
  const { lab, browser } = it;
  const names = ['사 끊김', '아 끊김', '자 더 보기', '차 다시', '카 실패'];
  const [cutA, cutB, far, again, broken] = await Promise.all(names.map((name, index) => it.begin(name, 5 + index)));

  const store = new Store(path.join(lab.data, 'hub.db'));
  const now = Date.now();
  for (let index = 0; index < 35; index += 1) {
    const id = store.insert('issues', { project_id: lab.projectId, title: `지난 일 ${index}`, request: '지난 일', status: 'done', created_at: now - 3_600_000, updated_at: now - 1_800_000 - index, closed_at: now });
    store.insert('assignments', { issue_id: id, role: 'owner', name: '오너', goal: '지난 일', status: 'accepted', created_at: now, updated_at: now });
  }
  store.close();
  await it.finish(far);
  it.change('UPDATE issues SET updated_at = ? WHERE id = ?', now - 7_200_000, far);
  await browser.press('최근 작업');
  await until(() => browser.spot('30개 더 보기'), '더 보기 단추');
  assert.equal(await it.hint(far), null, '첫 30개에는 없다');
  await browser.press('30개 더 보기'); await it.grows(far, '더 읽은 줄');
  it.letGo(far); await it.ended(far); await it.stops(far, '더 읽은 줄이 정리된 뒤');
  say(who, "'30개 더 보기' 로 읽은 줄도 멈춘다");

  await it.finish(cutA); await it.finish(cutB); await it.grows(cutA, '끊기기 전'); await it.grows(cutB, '끊기기 전');
  await lab.down();
  await sleep(500); await it.clearCalls();
  const exit = path.join(lab.data, 'runs', String(it.runOf(cutA).id), 'exit.json');
  it.letGo(cutA); await until(() => fs.existsSync(exit), '서버가 꺼진 사이 정리됨', SLOW_MS);
  await sleep(2500);
  const offline = await it.calls(/./);
  assert.ok(offline <= 3, `끊긴 동안 보낸 요청 ${offline}`);
  await lab.up();
  await it.ended(cutA); await it.stops(cutA, '꺼진 사이 정리된 것'); await it.grows(cutB, '아직 정리되지 않은 것');
  it.letGo(cutB); await it.ended(cutB); await it.stops(cutB, '다시 이어진 뒤 정리된 것');
  say(who, `서버가 끊겼다 돌아와도 둘 다 멈춘다. 끊긴 2.5초 동안 보낸 요청 ${offline}번`);

  await it.finish(again); await it.grows(again, '다시 말하기 전');
  await lab.api(`/api/issues/${again}/messages`, { text: '다시 해 줘' });
  await until(async () => (await lab.api('/api/state')).issues.some((issue) => issue.id === again), '진행 중으로 돌아옴');
  it.letGo(again);
  await lab.waitFor(again, '오너', 'reported', SLOW_MS);
  assert.equal(lab.db('SELECT id FROM runs WHERE issue_id = ?', again).length, 2, '새로 한 번 더 돌았다');
  await it.ended(again);
  await it.stops(again, '다시 진행한 뒤');
  await lab.api(`/api/issues/${again}/complete`, {}); await it.stops(again, '다시 완료한 뒤');
  say(who, '다시 말해 진행 중으로 돌아왔다가 또 완료해도 서버의 값과 같다');

  await it.settled(); await sleep(3000);
  assert.equal(await it.calls(/./), 0, '가만히 있으면 요청이 없다');
  await lab.api(`/api/issues/${broken}/models`, { models: {} }); await sleep(1200);
  const [states, views] = [await it.calls(/\/state$/), await it.calls(/\/issues\/\d+$/)];
  assert.equal(views, 0, '정리된 문제를 또 읽지 않는다'); assert.ok(states >= 1 && states <= 3, `state 를 읽은 수 ${states}`);
  say(who, `정리된 뒤 3초 동안 요청 0번, 다른 문제가 바뀌면 state 만 ${states}번`);

  // 합격을 가르지 않는 참고: 서버와 이어진 채로 정리되는 순간부터 2초 동안 그 문제를 읽는 요청만 실패하면
  await it.finish(broken); await it.grows(broken, '실패하기 전'); await it.settled();
  await browser.run(`window.broken = '/api/issues/${broken}'; true`); await it.clearCalls();
  it.letGo(broken); await it.ended(broken); await sleep(2000);
  const failed = await it.calls(one(broken));
  await browser.run('window.broken = null; true'); await sleep(1000);
  const seen = [await it.hint(broken)];
  await lab.api(`/api/issues/${again}/models`, { models: {} }); await sleep(1500); seen.push(await it.hint(broken)); // 다른 문제가 바뀜
  await browser.press('프로젝트'); await browser.press('최근 작업'); await sleep(1500); seen.push(await it.hint(broken));
  console.log(`  [${who}] 참고 · 정리되는 순간 그 문제를 읽는 요청 ${failed}번이 실패하면: 서버 '${total((await lab.view(broken)).issue.spent)}', 목록은 통신이 돌아온 뒤 '${seen[0]}' → 다른 문제가 바뀐 뒤 '${seen[1]}' → 탭을 바꿨다 온 뒤 '${seen[2]}'`);
  assert.deepEqual(browser.errors, [], '화면에서 난 오류가 없다');
  say(who, '화면 오류 없음');
}

// 지켜보기를 뺀 화면에서는 문제가 그대로 나와야 위의 확인이 뜻이 있다
async function old(home) {
  const it = await start(home);
  const id = await it.begin('가 하나', 5);
  await it.browser.press('최근 작업'); await until(() => it.hint(id), '목록이 보임');
  await it.finish(id); await it.grows(id, '정리되기 전');
  it.letGo(id); await it.ended(id); await sleep(3000);
  const [list, server] = [await it.hint(id), total((await it.lab.view(id)).issue.spent)];
  assert.ok(list.startsWith('총 1시간') && !server.startsWith('총 1시간'), `문제가 나와야 한다: 목록 '${list}', 서버 '${server}'`);
  say('고치기 전', `V154 가 그대로 나온다: 정리된 뒤에도 목록 ${list}, 서버 ${server}`);
}

// 정리를 늦추지 않은 허브에서 중단하고 바로 완료한다. 둘째는 문제 화면도 함께 열어 둔다
async function natural(home) {
  const it = await start(home);
  await it.browser.press('최근 작업');
  for (const [title, minutes, isOpen] of [['가', 5, false], ['나', 6, true], ['다', 7, false]]) {
    const id = await it.begin(title, minutes);
    await until(() => it.hint(id), '목록이 보임');
    if (isOpen) await it.browser.run(`location.hash = '#/issue/${id}'`);
    await it.finish(id);
    const during = it.runOf(id).ended_at === null;
    await it.ended(id);
    const text = await it.stops(id, `${title} 정리된 뒤`);
    if (isOpen) await until(async () => await it.browser.run("document.querySelector('.steps .total')?.innerText") === text, '문제 화면과 같음', 8000);
    say('그대로의 허브', `중단하고 바로 완료: 완료할 때 ${during ? '아직 끝나는 중' : '이미 정리됨'}, 정리된 뒤 ${text}${isOpen ? ' (문제 화면을 연 채)' : ''}`);
  }
  assert.deepEqual(it.browser.errors, [], '화면에서 난 오류가 없다');
}

const failures = [];
try {
  const [held, cut, plain] = [copyTo('held', { held: true }), copyTo('old', { held: true }), copyTo('natural', { held: false })];
  const page = buildPage(held);
  const copied = page.then(() => fs.cpSync(path.join(held, 'web', 'dist'), path.join(plain, 'web', 'dist'), { recursive: true }));
  const parts = { places: places({ home: held, page }), troubles: troubles({ home: held, page }), old: old({ home: cut, page: buildPage(cut, { isOld: true }) }), natural: natural({ home: plain, page: copied }) };
  const ran = await Promise.allSettled(Object.values(parts));
  ran.forEach((result, index) => { if (result.status === 'rejected') failures.push([Object.keys(parts)[index], result.reason]); });
} catch (error) { failures.push(['준비', error]); }
// 브라우저가 폴더를 쥐고 있으면 지울 수 없어 먼저 모두 끈다
const shut = await Promise.allSettled(browsers.map((browser) => browser.close()));
const swept = [...shut, ...await Promise.allSettled(cleanups.map((work) => work()))];
swept.push(...await Promise.allSettled([clear(base)]));
// 끝낸 Edge 가 윈도우에서 한참 사라지지 않는 PC 가 있다. 그동안은 폴더를 지울 수 없으므로 화면의 합격과 나누어 알리기만 한다
for (const { reason } of swept) if (reason) { if (reason.code === 'EPERM' || reason.code === 'EBUSY') console.log(`  남은 폴더(브라우저가 아직 쥐고 있음): ${reason.path}`); else failures.push(['정리', reason]); }
for (const [name, error] of failures) console.error(`✗ ${name}`, error);
console.log(`${failures.length ? '실패가 있습니다' : '모두 통과'} · ${((Date.now() - began) / 1000).toFixed(0)}초`);
process.exit(failures.length ? 1 : 0); // 사라지지 않은 브라우저를 기다리느라 끝나지 않는 일이 없게 한다
