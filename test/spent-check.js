// 총 진행시간을 진짜 서버와 진짜 화면을 이어 본다: node test/spent-check.js [화면을 남길 폴더]
// 홈·보류한 줄·왼쪽 목록·작업 화면·조직도·자세히 창의 값이 서버가 셈한 값과 같은지, 도는 동안 새로고침 없이 늘고 끝나면 멈추는지.
// 브라우저가 필요해 npm test 에는 넣지 않는다. web/dist 의 화면을 쓰므로 먼저 npm run build 를 한다. CLI 는 대본이라 토큰을 쓰지 않는다. 1분 반쯤 걸린다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../server/store/db.js';
import { total } from '../web/src/format.js';
import { openBrowser } from './browser.js';
import { makeLab, sleep, until } from './lab.js';

const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const job = (to, at, goal) => ({ to, goal, rules: ['R1'], paths: [at], readOnly: false, checks: [] });
const done = (summary) => ({ result: 'done', summary, changedFiles: [], checks: [], unverified: [] });
const ids = (api) => [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
export async function owner(api) {
  const reports = ids(api);
  for (const id of reports) await api.tool('accept', { id });
  const word = /\\[사용자 · M\\d+\\]\\n(\\S+)/.exec(api.prompt)?.[1];
  if (word && !reports.length) {
    await api.tool('save_issue', { title: word, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '한다' }] });
    return void await api.tool('delegate', { assignments: [job('화면', 'src/' + word, word)] });
  }
  await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' });
}
export async function lead(api) {
  for (const id of ids(api)) await api.tool('accept', { id });
  if (/목표: 도는일/.test(api.prompt) && !ids(api).length) return void await api.tool('delegate', { assignments: [job('가', 'src/도는일/a', '짧게'), job('나', 'src/도는일/b', '길게')] });
  await api.tool('report', done('끝'));
}
export async function worker(api) {
  api.say('일함');
  if (/목표: 길게/.test(api.prompt)) while (!fs.existsSync(path.join(base, 'go'))) await api.sleep(50);
  await api.tool('report', done('끝'));
}`;

const MIN = 60_000;
const say = (text) => console.log(`✓ ${text}`);
const pictures = process.argv[2];
const cleanups = [];
let failed = null;
let browser = null;
const lab = await makeLab({ after: (work) => cleanups.push(work) }, { script: SCRIPT });
const shot = async (name) => { if (pictures) { fs.mkdirSync(pictures, { recursive: true }); await browser.shot(path.join(pictures, `${name}.png`)); } };
try {
  await lab.setup();
  const [closed, held, live] = [await lab.ask('끝낸일'), await lab.ask('보류한일'), await lab.ask('도는일')];
  for (const id of [closed, held]) await lab.waitFor(id, '오너', 'reported');
  await lab.waitFor(live, '가', 'accepted').catch(() => lab.waitFor(live, '가', 'reported', 1000));
  await lab.waitFor(live, '화면', 'waiting_children');
  const quiet = () => lab.db('SELECT r.id FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE r.ended_at IS NULL AND NOT (a.issue_id = ? AND a.name = ?)', live, '나').length === 0;
  await until(quiet, "'나' 만 돈다");
  await lab.api(`/api/issues/${closed}/complete`, {});
  await lab.api(`/api/issues/${held}/hold`, { held: true });

  // 서버를 끈 사이 실행의 시각을 앞으로 옮겨 오래 일한 것처럼 만든다. '나' 는 그동안에도 계속 돈다
  await lab.down();
  const now = Date.now();
  const store = new Store(path.join(lab.data, 'hub.db'));
  const put = (issue, name, spans) => store.all('SELECT r.id FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.issue_id = ? AND a.name = ? ORDER BY r.id', issue, name)
    .forEach(({ id }, index) => { const [from, to] = spans[Math.min(index, spans.length - 1)]; store.update('runs', id, { started_at: Math.round(now + from * MIN), ...(to !== null && { ended_at: Math.round(now + to * MIN) }) }); });
  put(closed, '오너', [[-60, -50], [-24, -20]]); put(closed, '화면', [[-49, -25]]); // 10 + 24 + 4 = 38분, 담당 24분
  put(held, '오너', [[-200, -190], [-150, -140]]); put(held, '화면', [[-180, -100]]); // 겹친 10분은 한 번만: 1시간 30분
  // 5분 일하고 1분 쉰 뒤 34분째. 40초쯤 뒤에 반올림한 값이 하나 늘어난다
  const edge = 40 / 60 - 34.5;
  put(live, '오너', [[edge - 6, edge - 1]]); put(live, '화면', [[edge, edge + 4]]); put(live, '가', [[edge + 4, edge + 14]]); put(live, '나', [[edge + 4, null]]);
  store.close();
  await lab.up();

  const views = { closed: await lab.view(closed), held: await lab.view(held), live: await lab.view(live) };
  assert.equal(total(views.closed.issue.spent), '총 38분');
  assert.equal(total(views.held.issue.spent), '총 1시간 30분');
  assert.equal(views.live.issue.spent.ms, 5 * MIN);
  const spentOf = (view, name) => view.assignments.find((item) => item.name === name).spent;
  assert.equal(total(spentOf(views.closed, '화면')), '총 24분');
  // 화면은 15초마다 다시 세므로 그만큼 앞의 값도 맞는 것으로 본다
  const fits = (text, spent) => [0, 17_000].some((late) => text === total(spent, Date.now() - late));
  const see = async (code, spent, what) => { let text; await until(async () => { text = await browser.run(code); return fits(text, spent); }, what, 8000).catch(() => { throw new Error(`${what}: 화면 '${text}', 서버 '${total(spent)}'`); }); console.log(`  ${what}: ${text}`); };
  const at = (selector) => `document.querySelector(${JSON.stringify(selector)})?.innerText ?? null`;
  const node = (name) => `[...document.querySelectorAll('.node')].find((item) => item.querySelector('.name').innerText === ${JSON.stringify(name)})`;
  const go = (hash) => browser.run(`location.hash = '${hash}'`);

  browser = await openBrowser(path.join(lab.base, 'edge'));
  await browser.open(`${lab.url}/#/issue/${live}`);
  await browser.shows('AI가 지금 일하고 있습니다');
  await browser.run('window.sameWindow = true');
  await see(at('.steps .total'), views.live.issue.spent, '작업 화면(도는 중)');
  for (const name of ['오너', '화면', '가', '나']) await see(`${node(name)}.querySelector('.total')?.innerText ?? null`, spentOf(views.live, name), `조직도 ${name}`);
  assert.match(await browser.run(`${node('나')}.querySelector('.w').innerText`), / · 30분$/, '지금 실행이 지난 시간(since)은 앞과 같은 자리에 그대로 보인다');
  for (const [name, id] of [['도는 문제', live], ['보류한 문제', held]]) await see(at(`.side [data-issue="${id}"] .total`), views[id === live ? 'live' : 'held'].issue.spent, `왼쪽 목록 ${name}`);
  await shot('1-도는 문제');
  say('작업 화면·조직도·왼쪽 목록이 서버의 값과 같다');

  // 바뀐 것이 없는 동안 자료를 다시 읽거나 화면을 다시 그리지 않고 시간만 늘어난다
  const first = await browser.run(at('.steps .total'));
  await browser.run(`window.changes = new Set(); window.reads = performance.getEntriesByType('resource').length;
    new MutationObserver((list) => list.forEach((item) => window.changes.add((item.target.nodeType === 3 ? item.target.parentElement : item.target).className || item.target.nodeName))).observe(document.querySelector('.main'), { subtree: true, childList: true, characterData: true }); true`);
  const texts = [JSON.stringify(await lab.view(live)), JSON.stringify((await lab.api('/api/state')).issues)];
  await until(async () => await browser.run(at('.steps .total')) !== first, '새로고침 없이 늘어남', 75_000);
  assert.deepEqual([JSON.stringify(await lab.view(live)), JSON.stringify((await lab.api('/api/state')).issues)], texts, '그동안 서버의 자료는 같다');
  const grown = await browser.run(at('.steps .total'));
  assert.equal(grown, '총 40분'); assert.equal(first, '총 39분');
  await until(async () => await browser.run(`${node('오너')}.querySelector('.total').innerText`) === grown && await browser.run(at(`.side [data-issue="${live}"] .total`)) === grown, '조직도와 왼쪽 목록도 함께 늘어남', 20_000);
  assert.equal(await browser.run('window.sameWindow'), true);
  console.log(`  그동안 다시 읽은 것 ${await browser.run("performance.getEntriesByType('resource').length - window.reads")}번, 가운데 화면에서 바뀐 곳: ${JSON.stringify(await browser.run('[...window.changes]'))}`);
  say(`도는 동안 새로고침 없이 ${first} → ${grown}`);

  // 자세히 창
  await browser.run(`${node('화면')}.querySelector('.open').click()`);
  const subtitle = "[...document.querySelectorAll('dialog, [role=dialog]')].map((item) => item.innerText).join('\\n').match(/총 [^·\\n]+/)?.[0].trim() ?? null";
  await see(subtitle, spentOf(views.live, '화면'), '자세히 창(도는 중)');
  await shot('2-자세히');
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });

  // 홈과 보류한 줄
  await go('#/');
  await see(at(`.home [data-line="${live}"] .total`), views.live.issue.spent, '홈 진행 중');
  await browser.run("[...document.querySelectorAll('.home .fold')].find((item) => item.innerText.includes('보류한 문제')).click()");
  await see(at(`.home [data-held][data-line="${held}"] .total`), views.held.issue.spent, '홈 보류한 문제');
  await shot('3-홈');

  // 왼쪽 목록을 좁히면 시간이 숨고, 넓히면 다시 보인다
  const side = () => browser.run("(() => { const side = document.querySelector('.side').getBoundingClientRect(); const time = document.querySelector('.side .total'); return { right: side.right, width: side.width, list: document.querySelector('.side > .list').clientWidth, shown: getComputedStyle(time).display !== 'none', over: [...document.querySelectorAll('.side .line.two .info')].some((item) => item.scrollWidth > item.clientWidth) }; })()");
  const drag = async (to) => {
    const { right } = await side();
    for (const [type, x] of [['mouseMoved', right + 1], ['mousePressed', right + 1], ['mouseMoved', (right + to) / 2], ['mouseMoved', to], ['mouseReleased', to]]) { await browser.send('Input.dispatchMouseEvent', { type, x, y: 450, button: type === 'mouseMoved' && x === right + 1 ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }); await sleep(60); }
    await sleep(300);
    return side();
  };
  const wide = await side(); const narrow = await drag(180); await shot('4-좁은 목록'); const again = await drag(400);
  console.log(`  왼쪽 폭 ${wide.width}(목록 ${wide.list}) 보임 ${wide.shown} → ${narrow.width}(목록 ${narrow.list}) 보임 ${narrow.shown} → ${again.width} 보임 ${again.shown}`);
  assert.deepEqual([wide.shown, narrow.shown, again.shown], [true, false, true]);
  assert.ok(!narrow.over && !wide.over, '줄이 넘치지 않는다');
  assert.ok((await browser.run(`document.querySelector('.side [data-issue="${held}"]').title`)).includes('AI가 일한 시간 총 1시간 30분'));
  say('홈과 보류한 줄에 보이고, 왼쪽을 아주 좁히면 숨었다가 넓히면 돌아온다');

  // 완료한 문제: 최근 작업의 도움말, 작업 화면, 조직도
  await browser.press('최근 작업');
  const hint = await until(() => browser.run(`document.querySelector('.side [data-issue="${closed}"]')?.title`), '최근 작업의 완료한 문제');
  assert.ok(hint.includes('AI가 일한 시간 총 38분'), hint);
  await go(`#/issue/${closed}`);
  await see(at('.steps .total'), views.closed.issue.spent, '작업 화면(완료)');
  await see(`${node('화면')}.querySelector('.total').innerText`, spentOf(views.closed, '화면'), '조직도 화면(완료)');
  await browser.run(`${node('화면')}.querySelector('.open').click()`);
  await see(subtitle, spentOf(views.closed, '화면'), '자세히 창(완료)');
  await shot('5-완료한 문제');
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  say('완료한 문제에도 보인다');

  // 끝나면 멈춘다. 브라우저의 시계를 한 시간 앞으로 돌려도 그대로여야 한다
  await go(`#/issue/${live}`);
  fs.writeFileSync(path.join(lab.base, 'go'), '');
  await lab.waitFor(live, '오너', 'reported');
  await until(() => lab.db('SELECT id FROM runs WHERE ended_at IS NULL').length === 0, '모두 끝남');
  const end = (await lab.view(live)).issue.spent;
  assert.equal(end.since, null);
  await see(at('.steps .total'), end, '작업 화면(끝난 뒤)');
  await browser.run('{ const real = Date.now; Date.now = () => real() + 3_600_000; } true');
  await sleep(17_000);
  assert.equal(await browser.run(at('.steps .total')), total(end));
  assert.equal(await browser.run(`${node('오너')}.querySelector('.total').innerText`), total(end));
  say(`끝난 뒤에는 ${total(end)} 에서 멈춘다`);

  // 휴대폰 크기
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(500);
  const fitsIn = () => browser.run("(() => { const box = document.querySelector('.main .total')?.getBoundingClientRect(); return box ? box.width > 0 && box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth : null; })()");
  assert.equal(await fitsIn(), true); await shot('6-휴대폰 문제');
  await go('#/'); await sleep(700);
  await browser.run("(() => { const fold = [...document.querySelectorAll('.home .fold')].find((item) => item.innerText.includes('보류한 문제')); if (fold.getAttribute('aria-expanded') === 'false') fold.click(); })()");
  await sleep(300);
  assert.equal(await fitsIn(), true); await shot('7-휴대폰 홈');
  assert.deepEqual(browser.errors, [], '화면에서 난 오류가 없다');
  say('휴대폰 크기에서도 넘치지 않는다');
} catch (error) {
  failed = error;
  if (browser) await shot('실패').catch(() => {});
} finally {
  await browser?.close();
  for (const work of cleanups) await work();
}
if (failed) { console.error(failed); process.exitCode = 1; } else console.log('시험용 서버와 브라우저를 모두 껐습니다');
