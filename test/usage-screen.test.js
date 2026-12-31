// 사용량 화면: 나누어 보기, 앞선 기간, 한도와 읽은 때, 추정, 금액 알림. npm test 에서는 브라우저 없이 상자를 그려 경우마다의 글을 본다.
// 화면까지 보려면: node test/usage-screen.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하고 1분쯤 걸린다.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import * as runner from 'node:test';
import { promisify } from 'node:util';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { pageServer } from '../server/api/page.js';
import { madeOf, paidText, priceOf, shortPrice } from '../web/src/format.js';
import { openBrowser } from './browser.js';
import { sleep, until } from './lab.js';

const [,, pictures] = process.argv;
const { after, before, test } = pictures ? { after() {}, before() {}, test() {} } : runner; // 화면을 볼 때는 눌러 보기만 한다
const ROOT = path.join(import.meta.dirname, '..');
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const noon = new Date().setHours(12, 0, 0, 0); // 자정 가까이에 돌려도 '오늘' 이 바뀌지 않게 한다
const midnight = (shift = 0, from = Date.now()) => { const day = new Date(from); return new Date(day.getFullYear(), day.getMonth(), day.getDate() + shift).getTime(); };
const cell = (start, more = {}) => ({ start, input: 0, cached: 0, output: 0, runs: 0, cost: 0, unpriced: 0, ...more });

test('추정이 들어간 금액은 짧은 자리에서도 추정이라고 적고, 추정도 없으면 금액 모름이다', () => {
  const known = { cost: 2.5, unpriced: 0 };
  const mixed = { cost: 2.5, estimated: 1.2, unpriced: 1 };
  const guessed = { cost: 0, estimated: 1.2, unpriced: 0 };
  assert.deepEqual([known, mixed, guessed].map(priceOf), ['$2.50', '$3.70 (추정 포함)', '추정 $1.20']);
  assert.deepEqual([known, mixed, guessed].map(shortPrice), ['$2.50', '추정 $3.70', '추정 $1.20']);
  assert.deepEqual([known, mixed, guessed].map(paidText), ['$2.50', '추정 $3.70', '추정 $1.20'], '왼쪽 목록과 조직도');
  assert.deepEqual([known, mixed, guessed].map(madeOf), ['', 'AI가 알려 준 금액 $2.50 + 추정 $1.20', '']);
  assert.deepEqual([priceOf, shortPrice, paidText].map((say) => say({ cost: 0, unpriced: 3 })), ['금액 모름', '금액 모름', '금액 모름']);
  assert.deepEqual([paidText({ cost: 0, unpriced: 0 }), paidText(undefined), priceOf({ cost: 0, unpriced: 0 })], [null, null, '$0']);
});

// ── 브라우저 없이 그리기 ── 단추와 고르는 칸은 가짜로 바꿔 받은 값을 모은다
const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
let page;
let news;
let toasts;
let buttons = [];
const kept = new Map(); // 브라우저의 저장 자리
before(async () => {
  const fakes = {
    '@astryxdesign/core/Button': 'export const Button = (props) => { globalThis.usageButtons?.push(props); return null; };',
    '@astryxdesign/core/SegmentedControl': 'export const SegmentedControl = () => null; export const SegmentedControlItem = () => null;',
    '@astryxdesign/core/TextInput': 'export const TextInput = () => null;',
    './store.js': 'export const useHub = () => ({ online: true, state: null }); export const act = (work) => work();',
    './route.js': 'export const go = (at) => { globalThis.usageWent = at; }; export const issuePath = () => ""; export const useRoute = () => ({}); export const currentRoute = () => ({});',
    './todos.js': 'export const openTodo = () => {};',
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  const root = path.join(ROOT, 'web');
  globalThis.localStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) };
  globalThis.document = { hidden: false };
  globalThis.window = {};
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  page = await vite.ssrLoadModule('/src/Usage.jsx');
  await open();
}, { timeout: 60_000 });
after(async () => { for (const name of ['usageButtons', 'usageWent', 'localStorage', 'document', 'window', 'matchMedia', 'Notification']) delete globalThis[name]; await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
// 화면을 새로 여는 것과 같다. 화면이 들고 있던 것은 사라지고 저장한 것만 남는다
async function open() {
  vite.environments.ssr.moduleGraph.invalidateAll();
  news = await vite.ssrLoadModule('/src/Notifier.jsx');
  ({ toasts } = await vite.ssrLoadModule('/src/toasts.js'));
}

function draw(what, props) {
  buttons = []; globalThis.usageButtons = buttons;
  const html = renderToStaticMarkup(createElement(page[what], props));
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' '), labels: buttons.map((item) => item.label) };
}
const days = (count, end = 0) => Array.from({ length: count }, (_, index) => midnight(index + 1 - count + end));
const viewOf = (items, more = {}) => ({ unit: 'day', before: null, by: 'project', items, older: false, groups: null, weeks: undefined, ...more });

test('나누어 보기: 보이는 기간과 고른 막대를 함께 나누고 합계가 전체와 같다', () => {
  const [a, b, c] = days(3);
  const items = [cell(a, { runs: 1, cost: 1 }), cell(b, { runs: 2, cost: 2, estimated: 0.5 }), cell(c, { runs: 3, cost: 4, unpriced: 1 })];
  const part = (runs, cost, more = {}) => ({ runs, cost, unpriced: 0, ...more });
  const groups = [
    { key: 1, name: '가게', cells: [part(1, 1), part(0, 0), part(1, 0.5)] },
    { key: 2, name: '옛가게', removed: true, cells: [part(0, 0), part(2, 2, { estimated: 0.5 }), part(1, 3.5)] },
    { key: 3, name: '모르는집', cells: [part(0, 0), part(0, 0), part(1, 0, { unpriced: 1 })] },
    { key: 4, name: '안쓴집', cells: [part(0, 0), part(0, 0), part(0, 0)] },
  ];
  const { html, text } = draw('Shown', { view: viewOf(items, { groups }) });
  const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map(([, row]) => [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map(([, of]) => of.replace(/<\/b>/g, ' ').replace(/<[^>]+>/g, '').trim()));
  assert.deepEqual(rows.slice(1).map((row) => row.map((of) => of.split(' 실행')[0])), [['옛가게 제거한 프로젝트', '$6.00 (추정 포함)', '$3.50'], ['가게', '$1.50', '$0.50'], ['모르는집', '금액 모름', '금액 모름'], ['합계', '$7.50 (추정 포함)', '$4.00']]);
  assert.match(rows[0][2], /^오늘 · /);
  assert.doesNotMatch(text, /안쓴집/);
});

test('역할의 이름은 화면이 쓰는 이름과 같고, 모르는 역할은 온 이름으로 보인다', () => {
  const items = [cell(midnight(), { runs: 6, cost: 6 })];
  const groups = [['owner', 'o'], ['lead', 'l'], ['worker', 'w'], ['verifier', 'v'], ['tidy', 't'], ['new', '새 역할']].map(([key, name]) => ({ key, name, cells: [{ runs: 1, cost: 1, unpriced: 0 }] }));
  const { html } = draw('Shown', { view: viewOf(items, { by: 'role', groups }) });
  assert.deepEqual([...html.matchAll(/<th scope="row">(.*?)<\/th>/g)].map(([, name]) => name), ['오너', '담당', '작업자', '검증자', '기억 정리', '새 역할', '합계']);
});

test('추정한 몫은 막대에 따로 얹고 어떻게 셈했는지 적는다. 금액을 모르는 실행은 0달러로 보이지 않는다', () => {
  const [a, b, c] = days(3);
  const { html, text } = draw('Shown', { view: viewOf([cell(a, { runs: 1, cost: 1, estimated: 1 }), cell(b, { runs: 1, estimated: 2 }), cell(c, { runs: 1, unpriced: 1 })]) });
  assert.equal(html.match(/class="bar guess"/g).length, 2);
  assert.equal(html.match(/class="bar"/g).length, 1);
  assert.match(text, /최근 3일 \$4\.00 \(추정 포함\) AI가 알려 준 금액 \$1\.00 \+ 추정 \$3\.00 · 금액을 모르는 실행 1번/);
  assert.match(text, /공식 단가를 곱해 계산해서 실제와 다를 수 있습니다/);
  assert.match(text, /오늘 금액 모름/);
  assert.doesNotMatch(text, /오늘 \$0/);
});

test('자정을 넘긴 실행이 있을 때만 끝난 날에 넣었다고 적는다', () => {
  const items = [cell(midnight(-1), { runs: 1, cost: 1 }), cell(midnight(), { runs: 3, cost: 1, crossed: 2 })];
  assert.match(draw('Shown', { view: viewOf(items) }).text, /자정을 넘겨 끝난 실행 2번[^]*자정을 넘긴 일은 끝난 날에 모두 넣었습니다\. 이 기간에는 그런 실행이 2번/);
  assert.match(draw('Shown', { view: viewOf(items, { unit: 'week' }) }).text, /끝난 날이 든 주에 모두 넣었습니다/);
  assert.doesNotMatch(draw('Shown', { view: viewOf([cell(midnight(), { runs: 1, cost: 1 })]) }).text, /자정/);
});

test('앞선 기간의 마지막 막대는 오늘·이번 주가 아니고, 올해가 아니면 해를 적는다', () => {
  const items = days(30, -30).map((start) => cell(start, { runs: 1, cost: 1 }));
  for (const unit of ['day', 'week']) {
    const { text } = draw('Shown', { view: viewOf(items, { unit, before: midnight(-29), groups: [{ key: 1, name: '가게', cells: items }] }) });
    assert.doesNotMatch(text, /오늘|이번 주|최근/, unit);
    assert.match(text, /보이는 기간/);
  }
  const old = new Date().getFullYear() - 2;
  assert.ok(draw('Shown', { view: viewOf([cell(new Date(old, 5, 1).getTime())], { before: 1 }) }).text.includes(`${old}년 6월 1일`));
});

test('주별 합계: 앞에서 잘린 주, 뒤에서 잘린 주, 끝나지 않은 이번 주를 가린다', () => {
  const at = (day) => new Date(2026, 5, day).getTime(); // 2026-06-01 은 월요일
  const weeks = [1, 8, 15, 22].map((day) => cell(at(day), { cost: day }));
  const pick = (from, to) => page.weeksOf(Array.from({ length: to - from + 1 }, (_, index) => cell(at(from + index))), weeks).map(({ cost, days: count, cut, tail, isNow }) => [cost, count, cut, tail, isNow]);
  assert.deepEqual(pick(3, 16), [[1, 5, true, false, false], [8, 7, false, false, false], [15, 2, false, true, false]], '16일은 화요일이라 뒤가 잘렸다');
  assert.deepEqual(pick(8, 21), [[8, 7, false, false, false], [15, 7, false, false, false]], '일요일에 끝나면 잘리지 않았다');
  assert.deepEqual(pick(20, 24), [[15, 2, true, false, false], [22, 3, false, false, true]]);
});

test('앞선 기간의 주별 합계는 모자란 주만 이어 읽고, 서버가 앞의 것을 주지 못하면 비운다', async () => {
  const week = (index) => cell(index * 7 * DAY, { cost: index });
  const known = new Map();
  const asked = [];
  const ask = async (from) => { asked.push(from / DAY / 7); const end = from / DAY / 7; return { items: [week(end - 2), week(end - 1)] }; };
  const got = await page.gatherWeeks(known, 95 * 7 * DAY + DAY, [week(99), week(100)], ask);
  assert.deepEqual([got.map((item) => item.cost), asked], [[95, 96, 97, 98, 99, 100], [99, 97]]);
  assert.equal((await page.gatherWeeks(known, 97 * 7 * DAY, null, ask)).length, 6);
  assert.equal(asked.length, 2, '이미 읽은 주는 다시 묻지 않는다');
  assert.equal((await page.gatherWeeks(known, 99 * 7 * DAY, [{ ...week(100), cost: 500 }], ask)).at(-1).cost, 500, '이번 주는 새 값으로 바뀐다');
  assert.equal(await page.gatherWeeks(new Map(), 0, [week(99)], async () => ({ items: [week(99)] })), undefined);
});

test('한도: Claude 와 Codex 의 5시간·주간 값과 읽은 때를 적고, 충전 시각이 지난 값은 보이지 않는다', () => {
  const usage = [
    { provider: 'claude', window: 'five_hour', used: 0.42, resetsAt: noon + 2 * HOUR, at: noon - HOUR },
    { provider: 'claude', window: 'seven_day', used: 0.77, resetsAt: noon - HOUR, at: noon - 3 * HOUR },
    { provider: 'codex', window: 'five_hour', used: 1, resetsAt: noon + HOUR, at: noon },
  ];
  const { html, text } = draw('Limits', { usage, now: noon });
  assert.match(text, /Claude 5시간 42% 씀 14:00 충전 · 2시간 뒤 읽은 때 오늘 11:00 주간 충전됨 11:00에 충전되었습니다[^]*읽은 때 오늘 09:00[^]*일하는 동안에만 새로워집니다[^]*Codex 5시간 100% 씀[^]*읽은 때 오늘 12:00 주간 아직 읽은 적이 없습니다/);
  assert.doesNotMatch(html, /77/);
  assert.equal(draw('Limits', { usage: [], now: noon }).text.match(/아직 읽은 적이 없습니다/g).length, 4);
  assert.doesNotThrow(() => draw('Limits', { now: noon }), '한도를 주지 않는 서버');
});

test('금액 알림: 처음에는 꺼져 있고, 넘었으면 그렇다고 보이며 일은 멈추지 않는다고 적는다', () => {
  const start = midnight();
  const off = draw('BudgetBox', { data: { unit: 'day', amount: null, start, spent: { cost: 9, unpriced: 0 } } });
  assert.match(off.text, /꺼져 있습니다[^]*기간마다 한 번 알립니다[^]*AI의 일은 멈추지 않습니다/);
  assert.deepEqual(off.labels, ['금액 정하기']);
  const on = draw('BudgetBox', { data: { unit: 'week', amount: 10, start, spent: { cost: 9, unpriced: 2 } } });
  assert.match(on.text, /한 주에 \$10\.00 를 넘으면[^]*이번 주 쓴 금액 \$9\.00[^]*금액을 모르는 실행 2번은 들어 있지 않아/);
  assert.doesNotMatch(on.text, /넘었습니다/);
  assert.deepEqual(on.labels, ['바꾸기', '끄기']);
  const over = draw('BudgetBox', { isMuted: true, data: { unit: 'day', amount: 10, start, spent: { cost: 9, estimated: 2, unpriced: 0 } } });
  assert.match(over.text, /오늘 쓴 금액 \$11\.00 \(추정 포함\) · 정한 금액을 넘었습니다[^]*알림이 모두 꺼져 있어/, '추정까지 더해서 넘었는지 본다');
});

test('알림을 받을 금액은 0보다 큰 수만 받는다', () => {
  assert.deepEqual(['10', '$1,250.5', ' .5 ', '3.'].map(page.amountOf), [10, 1250.5, 0.5, 3]);
  assert.deepEqual(['', '0', '-3', '1e5', '열', '1.2.3', '$'].map(page.amountOf), Array(7).fill(null));
});

test('넘었다는 알림은 기간과 금액마다 한 번만 뜨고, 화면을 새로 열어도 되풀이하지 않는다', async () => {
  kept.clear();
  const notify = { card: true, browser: false, sound: false };
  const over = { unit: 'day', amount: 10, start: midnight() };
  const shown = () => toasts.get().filter((item) => item.key === 'over-budget');
  assert.equal(news.tellOver(undefined, notify), false);
  assert.equal(shown().length, 0);
  assert.equal(news.tellOver(over, notify), true);
  assert.match(`${shown()[0].title} ${shown()[0].text}`, /정한 금액을 넘었습니다 오늘 쓴 금액이 정해 둔 \$10\.00보다 많습니다\. AI의 일은 멈추지 않고/);
  shown()[0].actions[0].run();
  assert.equal(globalThis.usageWent, '/usage');
  assert.equal(news.tellOver({ ...over }, notify), false);
  await open();
  assert.equal(news.tellOver(over, notify), false, '새로 고친 뒤');
  assert.equal(shown().length, 0);
  assert.equal(news.tellOver({ ...over, amount: 20 }, notify), true, '금액을 바꾸면 다시');
  assert.equal(news.tellOver(undefined, notify), false);
  assert.equal(shown().length, 0, '더는 넘지 않으면 카드를 거둔다');
  assert.equal(news.tellOver(over, notify), false, '전에 알린 금액으로 되돌림');
  assert.equal(news.tellOver({ ...over, start: midnight(1) }, notify), true, '다음 날');
});

test('넘었다는 알림은 알림 설정을 따르고, 설정 때문에 알리지 못했으면 알릴 수 있을 때 알린다', async () => {
  kept.clear();
  await open();
  const popped = [];
  globalThis.Notification = class { static permission = 'granted'; constructor(title, more) { popped.push([title, more.body]); } };
  globalThis.window.Notification = globalThis.Notification;
  const over = { unit: 'week', amount: 10, start: midnight() };
  assert.equal(news.tellOver(over, { card: false, browser: false, sound: false }), false);
  assert.equal(news.tellOver(over, { card: false, browser: true, sound: false }), false, '보고 있는 탭에는 브라우저 알림을 띄우지 않는다');
  globalThis.document.hidden = true;
  assert.equal(news.tellOver(over, { card: false, browser: true, sound: false }), true);
  assert.equal(news.tellOver(over, { card: true, browser: true, sound: false }), false);
  globalThis.document.hidden = false;
  assert.equal(popped.length, 1);
  assert.match(popped[0].join(' '), /이번 주에 쓴 금액/);
  assert.equal(toasts.get().length, 0);
});

test('앞 버전 서버의 답: 새 칸이 없어도 전처럼 그리고, 새 기능은 재시작하면 쓸 수 있다고 알린다', async (t) => {
  const items = days(30).map((start, index) => cell(start, { runs: 1, cost: index ? 1 : 0, unpriced: index ? 0 : 1 }));
  const { html, text } = draw('Shown', { view: viewOf(items, { groups: null }) });
  assert.match(text, /최근 30일 \$29\.00 금액을 모르는 실행 1번[^]*허브를 재시작하면 쓸 수 있습니다/);
  assert.doesNotMatch(html, /NaN|undefined|추정 [$포]|빗금|자정/);
  const { fetch } = globalThis;
  t.after(() => { globalThis.fetch = fetch; });
  const answer = (make) => { globalThis.fetch = async () => make(); return page.readBudget(); };
  assert.equal(await answer(() => Response.json({ error: '없는 주소입니다' }, { status: 404 })), null);
  await assert.rejects(answer(() => Response.json({ error: '서버 오류' }, { status: 500 })), /^Error: 서버 오류$/);
  const none = draw('BudgetBox', { data: null });
  assert.match(none.text, /허브를 재시작하면 쓸 수 있습니다/);
  assert.deepEqual(none.labels, []);
});

if (pictures) look(path.resolve(pictures)).then(() => console.log('✔ 넓은 창과 좁은 창에서 눌러 봄'), (error) => { console.error(error.message); process.exitCode = 1; }).finally(() => process.exit());

// ── 가짜 허브 ── 약속대로 답한다. 하루에 몇 번씩 실행한 200일치를 지어내고, 하루·주·프로젝트·역할은 모두 이 실행들을 더한 것이다
const PLACES = [['1', '가게'], ['2', '이름이 아주 길어서 한 줄에 다 들어가지 않는 프로젝트'], ['3', '옛 가게', true]];
const WHO = [['owner', '오너'], ['lead', '담당'], ['worker', '작업자'], ['tidy', '기억 정리']];
const HISTORY = Array.from({ length: 200 * 4 }, (_, index) => {
  const back = Math.floor(index / 4);
  const kind = (index * 7 + back) % 5; // 0·1·2: 금액을 알려 줌, 3: 추정, 4: 드물게 모름
  const at = midnight(-back) + 60_000 * (index % 4);
  return { at, project: PLACES[(index * 3 + back) % 3][0], role: WHO[index % 4][0], cost: kind < 3 ? 1 + (index * 37 % 90) / 10 : 0, estimated: kind === 3 || (kind === 4 && back % 6) ? 0.4 + (index * 13 % 40) / 10 : 0, unpriced: kind === 4 && back % 6 === 0 ? 1 : 0, crossed: index % 4 === 0 && back % 9 === 0 ? 1 : 0 };
});
function answer(query, isOld) {
  const unit = query.get('unit');
  const [count, step] = unit === 'week' ? [12, 7] : [30, 1];
  const start = isOld || !query.get('before') ? midnight(unit === 'week' ? 7 - (new Date().getDay() + 6) % 7 : 1) : Number(query.get('before'));
  const starts = Array.from({ length: count }, (_, index) => midnight((index - count) * step, start));
  const cells = (runs) => starts.map((from) => {
    const own = runs.filter(({ at }) => at >= from && at < midnight(step, from));
    const add = (key) => own.reduce((all, run) => all + run[key], 0);
    return { runs: own.length, cost: add('cost'), unpriced: add('unpriced') + (isOld ? own.filter((run) => run.estimated).length : 0), ...(!isOld && add('estimated') && { estimated: add('estimated') }), ...(!isOld && add('crossed') && { crossed: add('crossed') }) };
  });
  const items = cells(HISTORY).map((item, index) => ({ start: starts[index], input: 0, cached: 0, output: 0, ...item }));
  if (isOld) return { unit, items };
  const split = query.get('split');
  const groups = split && (split === 'project' ? PLACES : WHO).map(([key, name, removed]) => ({ key, name, ...(removed && { removed }), cells: cells(HISTORY.filter((run) => run[split] === key)).map(({ crossed, ...rest }) => rest) }));
  return { unit, items, ...(HISTORY.some(({ at }) => at < starts[0]) && { older: true }), ...(groups && { groups }) };
}
async function fakeHub(dist) {
  const hub = { posts: [], asked: [], old: false, budget: { unit: 'day', amount: null } };
  const now = Date.now();
  const state = {
    projects: [{ id: 1, name: '가게', path: 'C:\\work\\shop', isHub: false, moving: 0, missing: false, codegraph: false }], removed: [], agents: [], tools: [], todos: [], models: [], limits: [], guard: null,
    issues: [['섞인 금액', { cost: 2.5, estimated: 1.2, unpriced: 0 }], ['추정만', { cost: 0, estimated: 0.8, unpriced: 0 }], ['모름', { cost: 0, unpriced: 2 }]].map(([title, paid], index) => ({ id: index + 1, projectId: 1, title, mark: 'wait', progress: '작업', why: null, heldAt: null, blocker: null, spent: { ms: 95 * 60_000, since: null }, paid, updatedAt: now })),
    usage: [
      { provider: 'claude', window: 'five_hour', used: 0.42, resetsAt: now + 2 * HOUR, at: now - 40 * 60_000 }, { provider: 'claude', window: 'seven_day', used: 0.77, resetsAt: now - HOUR, at: now - 3 * DAY },
      { provider: 'codex', window: 'five_hour', used: 1, resetsAt: now + 3 * HOUR, at: now - 5 * 60_000 },
    ],
    roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} },
    logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
  };
  const spent = () => { const { runs, cost, unpriced, estimated } = answer(new URLSearchParams({ unit: hub.budget.unit }), false).items.at(-1); return { runs, cost, unpriced, estimated }; };
  const over = () => { const { unit, amount } = hub.budget; const { cost, estimated = 0 } = spent(); return amount && cost + estimated > amount ? { overBudget: { unit, amount, start: answer(new URLSearchParams({ unit }), false).items.at(-1).start } } : {}; };
  const files = pageServer({ dir: dist });
  const server = http.createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); return; }
    if (pathname === '/api/state') { send(200, { ...state, ...(!hub.old && over()) }); return; }
    if (pathname === '/api/usage') { hub.asked.push(Object.fromEntries(searchParams)); send(200, answer(searchParams, hub.old)); return; }
    if (pathname === '/api/usage/budget' && !hub.old) {
      if (request.method === 'POST') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        hub.budget = JSON.parse(Buffer.concat(chunks));
        hub.posts.push(hub.budget);
      }
      send(200, { ...hub.budget, start: midnight(), spent: spent() });
      return;
    }
    if (pathname === '/api/usage/budget') { send(404, { error: '없는 주소입니다' }); return; }
    if (pathname.startsWith('/api/')) { send(200, []); return; }
    files(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, { url: `http://127.0.0.1:${server.address().port}/#/usage`, close: () => { server.closeAllConnections(); server.close(); } });
}

// ── 눌러 보기 ── 넓은 창과 좁은 창은 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 1000, false], ['좁은 창', 390, 844, true]];
// PC 가 붐비면 부모만 끝나고 남은 브라우저 조각이 폴더를 붙들고 이 명령도 1분 넘게 끝나지 않는다. 켠 직후에 번호를 받아 두고, 끝나면 딸린 것까지 끈다
async function pidOf(own) {
  const [port, at] = fs.readFileSync(path.join(own, 'DevToolsActivePort'), 'utf8').split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${port.trim()}${at.trim()}`);
  const list = await Promise.race([sleep(5000), new Promise((resolve, reject) => {
    socket.onerror = reject;
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'SystemInfo.getProcessInfo' }));
    socket.onmessage = ({ data }) => resolve(JSON.parse(data).result?.processInfo);
  })]);
  socket.close();
  return list?.find((item) => item.type === 'browser')?.id;
}
async function stop(browser, pid) {
  if (pid && process.platform === 'win32') await promisify(execFile)('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }).catch(() => {});
  await Promise.race([browser?.close(), sleep(6000)]);
}
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-usage-screen-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    console.log(`빌드함 ${Math.round(performance.now() / 1000)}초`);
    const ends = await Promise.allSettled(SCREENS.map(async (screen, index) => {
      const hub = await fakeHub(dist);
      let browser = null;
      const own = path.join(base, `edge-${index}`);
      let pid = null;
      try { browser = await openBrowser(own); pid = await pidOf(own).catch(() => null); await walk(hub, browser, folder, ...screen); console.log(`${screen[0]} 봄 ${Math.round(performance.now() / 1000)}초`); } finally { await stop(browser, pid); hub.close(); }
    }));
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally {
    await sleep(500);
    // 못 지워도, 눌러 보다 난 오류를 가리지 않게 알리기만 한다
    try { fs.rmSync(base, { recursive: true, force: true }); } catch (error) { console.log(`임시 폴더가 남았습니다: ${base} (${error.code})`); }
  }
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  const text = (at = '.tokens') => browser.run(`document.querySelector(${JSON.stringify(at)})?.innerText ?? ''`);
  const has = (words, at) => until(async () => (await text(at)).includes(words), words, 8000).catch(async (error) => { throw new Error(`${label}: ${error.message}\n--- 화면 ---\n${await text(at)}\n--- 화면 오류 ---\n${browser.errors.join('\n')}`); });
  // 자리마다 가운데로 옮겨 한 장씩 남긴다
  const shot = async (name, at) => { await browser.run(`document.querySelector(${JSON.stringify(at)}).scrollIntoView({ block: 'start' })`); await sleep(300); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  const key = async (name) => { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: { ArrowLeft: 37, Home: 36 }[name] }); };
  // 화면 밖으로 나간 것과 서로 겹친 주별 합계
  const spills = () => browser.run(`(() => { const edge = document.querySelector('.tokens').getBoundingClientRect(); return [...document.querySelectorAll('.tokens *')].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 1 && (box.right > edge.right + 1 || box.left < edge.left - 1); }).map((item) => item.className + ' ' + item.innerText?.slice(0, 40)); })()`);
  const overlaps = () => browser.run(`(() => { const boxes = [...document.querySelectorAll('.weeks span')].map((item) => [item.innerText, item.getBoundingClientRect()]); return boxes.flatMap(([name, a], at) => boxes.slice(at + 1).filter(([, b]) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1).map(([other]) => name + ' / ' + other)); })()`);
  const fits = async (name) => { assert.deepEqual(await spills(), [], `${label} ${name}: 넘침`); assert.deepEqual(await overlaps(), [], `${label} ${name}: 겹침`); };
  const open = async () => { await browser.open('about:blank'); await browser.open(hub.url); };
  const toasts = () => browser.run("[...document.querySelectorAll('.toasts .box b')].filter((item) => item.innerText === '정한 금액을 넘었습니다').length");
  const range = () => text('.period > .quiet');
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  // 30초마다 다시 읽는 것을 기다리지 않게 간격만 줄인다. 넓은 창에서는 누르는 동안에도 계속 다시 읽는다
  if (!mobile) await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: 'const every = window.setInterval; window.setInterval = (work, ms, ...rest) => every(work, ms === 30000 ? 1500 : ms, ...rest);' });
  await open();

  await has('최근 30일'); await has('(추정 포함)'); await has('자정을 넘긴 일은 끝난 날에'); await has('옛 가게 제거한 프로젝트', '.shares'); await has('읽은 때', '.limits');
  await fits('최근'); await shot('1-최근', '.tokens'); await shot('2-나누어 보기', '.shares'); await shot('3-한도와 알림', '.limits');
  if (!mobile) { await has('추정 $3.70', '.side'); await has('금액 모름', '.side'); }

  // 키보드로 막대를 옮기면 나눈 표도 따라온다
  await browser.run("document.querySelector('.bars .on').focus()"); await key('ArrowLeft');
  await until(async () => !(await text('.shares thead')).includes('오늘'), '고른 막대가 바뀜', 8000);
  await browser.press('역할별'); await has('기억 정리', '.shares');

  // 앞선 기간
  const first = await range();
  await browser.press('‹ 앞선 기간');
  await until(async () => { const now = await range(); return now && now !== first && now !== '읽는 중'; }, '앞선 기간', 8000);
  const second = await range();
  assert.doesNotMatch(await text('.tokens-chart'), /오늘|이번 주/);
  assert.equal(await browser.run("[...document.querySelectorAll('.week')].reduce((all, item) => all + Number(item.style.flexGrow), 0)"), 30, '주별 줄이 막대와 맞는다');
  await fits('앞선 기간'); await shot('4-앞선 기간', '.tokens');
  if (!mobile) {
    // 30초마다 다시 읽어도 보던 기간에 머문다
    const count = hub.asked.length;
    await until(() => hub.asked.length > count + 1, '다시 읽음', 10_000); await sleep(300);
    assert.ok(hub.asked.at(-1).before); assert.equal(await range(), second);
  }
  for (let page = 0; page < 5; page += 1) { const old = await range(); await browser.press('‹ 앞선 기간'); await until(async () => { const now = await range(); return now !== old && now !== '읽는 중'; }, `${page + 3}번째 기간`, 8000); }
  await until(async () => !(await browser.spot('‹ 앞선 기간')) || browser.run("[...document.querySelectorAll('.period button')][0].getAttribute('aria-disabled') === 'true'"), '더 앞선 기록이 없음', 8000);
  await browser.press('최근으로'); await until(async () => (await range()) === first, '최근으로', 8000);
  await browser.press('주 단위'); await has('최근 12주'); await fits('주 단위'); await shot('5-주 단위', '.tokens');
  await browser.press('‹ 앞선 기간'); await until(async () => !(await text('.tokens-chart')).includes('이번 주'), '앞선 12주', 8000);
  await browser.press('하루 단위'); await has('최근 30일');

  // 금액 알림
  await has('꺼져 있습니다', '.budget');
  await browser.press('금액 정하기');
  await browser.send('Input.insertText', { text: '열' }); await has('0보다 큰 숫자로', '.budget');
  await browser.run("document.querySelector('.budget input').select()"); await browser.send('Input.insertText', { text: '0.5' });
  await fits('금액 정하기'); await shot('6-금액 정하기', '.budget');
  await browser.press('이 금액으로 알림 받기');
  await has('정한 금액을 넘었습니다', '.budget'); await until(async () => (await toasts()) === 1, '알림 카드', 8000);
  await sleep(300); await shot('7-넘음', '.budget');
  await open(); await has('정한 금액을 넘었습니다', '.budget'); await sleep(1000);
  assert.equal(await toasts(), 0, '새로 고쳐도 되풀이하지 않는다');
  await browser.press('끄기'); await has('꺼져 있습니다', '.budget');
  assert.deepEqual(hub.posts, [{ unit: 'day', amount: 0.5 }, { unit: 'day', amount: null }]);

  // 재시작하기 전의 서버
  hub.old = true;
  await open(); await has('최근 30일'); await has('허브를 재시작하면 쓸 수 있습니다', '.shares'); await has('허브를 재시작하면 쓸 수 있습니다', '.budget');
  assert.equal(await range(), ''); assert.doesNotMatch(await text(), /NaN|undefined/);
  await fits('앞 버전 서버'); await shot('8-앞 버전 서버', '.tokens');
  assert.deepEqual(browser.errors, []);
}
