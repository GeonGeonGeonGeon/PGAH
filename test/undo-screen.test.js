// 되돌리기 전에 묻는 창(web/src/UndoDialog.jsx). npm test 에서는 브라우저 없이 창을 그려 상태마다의 글과 단추, 고른 대로 보내는지를 본다.
// 화면까지 보려면: node test/undo-screen.test.js <화면을 남길 폴더>
// 화면을 임시 폴더에 빌드하고(web/dist 는 그대로다) 가짜 응답을 주는 서버에 이어 넓은 창과 휴대폰 크기로 눌러 본다. 브라우저(Edge)가 필요하다. 진짜 파일은 되돌리지 않는다.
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
import { landedUndo } from '../server/core/landed.js';
import { applyUndo, previewUndo, revertUndo, undoDiff } from '../server/core/undo.js';
import { Blobs } from '../server/store/blobs.js';
import { openBrowser } from './browser.js';
import { done, job, makeHub } from './helpers.js';
import { sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const LONG = `src/${'아주긴폴더이름'.repeat(6)}/${'a'.repeat(80)}.jsx`;
const scope = { issueId: 1, assignmentId: 10 };
const NEXT = { assignmentId: 20, issueId: 1, name: '서버', goal: '합계를 원 단위로 반올림한다\n둘째 줄은 보이지 않는다' };
const OTHER = { assignmentId: 31, issueId: 3, name: '화면', goal: '단추 색을 바꾼다' };
const HAND = { assignmentId: null, issueId: null, name: null, goal: null };
const file = (name, state, more = {}) => ({ path: name, state, now: `now-${name}`, original: `old-${name}`, busyId: null, why: null, out: { added: 1, removed: 2 }, stays: [], by: [], choices: [], ...more });
const stuck = (name, more = {}) => file(name, 'stuck', { original: null, out: null, why: `${name} 의 같은 줄을 뒤에 또 고쳤습니다`, by: [NEXT], choices: ['whole', 'skip'], ...more });
const WHY_BUSY = 'b.js 는 실행 중인 배정 #7 이 고칠 수 있어 지금은 되돌릴 수 없습니다. 그 일이 끝나거나 멈춘 뒤에 다시 해 주세요';

// ── 브라우저 없이 그리기 ── 단추와 고르는 칸은 가짜로 바꿔 받은 값을 모은다. 접힌 것(details)은 진짜를 써서 접혀 있는지도 본다
const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
let page;
let seenProps = { buttons: [], groups: [], dialogs: [] };
before(async () => {
  const fakes = {
    '@astryxdesign/core/Button': 'export const Button = (props) => { globalThis.undoProps.buttons.push(props); return null; };',
    '@astryxdesign/core/Dialog': "import { createElement } from 'react'; export const Dialog = (props) => { globalThis.undoProps.dialogs.push(props); return createElement('section', null, props.children); };",
    '@astryxdesign/core/RadioList': "import { createElement } from 'react'; export const RadioList = (props) => { globalThis.undoProps.groups.push(props); return createElement('fieldset', null, props.children); }; export const RadioListItem = ({ value, label, description }) => createElement('label', { 'data-value': value }, label, ' ', description);",
    // 여기서 보지 않는 무거운 부품. 진짜를 읽으면 PC 가 붐빌 때 1분을 넘긴다
    '@astryxdesign/core/Layout': "import { createElement } from 'react'; const Box = ({ children }) => createElement('div', null, children); export const Layout = ({ content, footer }) => createElement('div', null, content, footer); export const LayoutContent = Box; export const LayoutFooter = Box;",
    '@astryxdesign/core/CodeDiff': 'export const CodeDiff = () => null;',
    './store.js': 'export const act = (work) => work();',
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  const root = path.join(ROOT, 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  page = await vite.ssrLoadModule('/src/UndoDialog.jsx');
}, { timeout: 60_000 });
after(async () => { delete globalThis.undoProps; await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
function render(element) {
  seenProps = { buttons: [], groups: [], dialogs: [] };
  globalThis.undoProps = seenProps;
  const html = renderToStaticMarkup(element);
  return { html, text: plain(html) };
}
// 고르는 대로 다시 그리는 창. 화면이 실제로 하듯 고른 것과 읽은 것을 밖에서 들고 있는다
function openBox(items, more = {}) {
  const own = { picks: {}, seen: {}, ran: 0, again: 0, closed: 0 };
  const ask = { what: '가의 일', scope, items, ...more };
  const draw = () => {
    const shown = render(createElement(page.UndoBox, {
      ask, picks: own.picks, seen: own.seen, sending: false,
      onPick: (list, value) => { for (const item of list) own.picks[page.keyOf(item)] = value; draw(); },
      onRead: (item) => own.read(item),
      onRun: () => { own.ran += 1; }, onAgain: () => { own.again += 1; }, onClose: () => { own.closed += 1; },
    }));
    const { buttons, groups, dialogs } = seenProps;
    Object.assign(own, shown, { buttons, groups, dialog: dialogs[0], labels: buttons.map((item) => item.label), main: buttons.at(-1) });
  };
  own.read = (item) => { own.seen[page.keyOf(item)] = true; draw(); };
  own.body = () => page.requestOf(ask.scope, ask.items, own.picks);
  own.swap = (next) => { ask.items = next; ask.isAgain = true; draw(); };
  draw();
  return own;
}

test('되돌릴 수 있음: 짧은 요약과 파일마다의 줄 수, 남는 변경의 주인을 보이고 자세한 줄은 접어 둔다', () => {
  const box = openBox([file('a.js', 'ready', { stays: [NEXT, HAND] }), file('b.js', 'ready', { out: { added: 0, removed: 3 } }), file('c.png', 'ready', { out: null })]);
  assert.match(box.text, /가의 일 되돌리기 고른 일이 바꾼 내용만 뺍니다\. 다른 일이나 직접 고친 내용은 남습니다\./);
  assert.match(box.text, /a\.js 2줄 없어짐 · 1줄 되살아남 · 남는 변경: 서버, 직접 고쳤거나 누구인지 모르는 변경/);
  assert.match(box.text, /b\.js 3줄 없어짐 c\.png/, '없는 것은 적지 않는다');
  assert.doesNotMatch(box.text, /합계를 원 단위로|되돌리면 빠지는 것|겹쳐|지워집니다/);
  assert.equal(box.html.match(/<details class="file">/g).length, 3);
  assert.deepEqual(box.labels, ['그만두기', '파일 3개 되돌리기']);
  assert.equal(box.main.isDisabled, false);
  box.main.onClick();
  assert.equal(box.ran, 1);
  assert.deepEqual(box.body(), { issueId: 1, assignmentId: 10, force: false, whole: {}, skip: [] });
});

test('파일을 펼치면 빠지는 것과, 남는 것이 누구의 어떤 일인지 이름과 목표로 보인다', () => {
  const detail = (item) => render(createElement(page.FileDetail, { item, scope })).text;
  const text = detail(file('a.js', 'ready', { stays: [NEXT, OTHER, HAND] }));
  assert.match(text, /되돌리면 빠지는 것 − 줄은 없어지고 \+ 줄은 되살아납니다[^]*되돌려도 남는 다른 변경/);
  assert.match(text, /서버 · 합계를 원 단위로 반올림한다 화면 · 단추 색을 바꾼다 \(문제 #3\) 직접 고쳤거나 누구인지 모르는 변경/);
  assert.doesNotMatch(text, /둘째 줄/);
  assert.match(detail(file('n.js', 'ready', { original: null })), /파일째 지워집니다[^]*남는 다른 변경 없습니다/);
  assert.match(detail(file('u.js', 'changed', { why: '서버가 알린 까닭' })), /서버가 알린 까닭/);
});

test('지워지는 파일을 앞에 두고 알리며, 목록이 잘려도 나머지의 개수를 보인다', () => {
  const box = openBox([file('keep.js', 'ready'), ...Array.from({ length: 14 }, (_, n) => file(`new${n}.js`, 'ready', { original: null }))]);
  assert.match(box.text, /그 가운데 14개는 작업 전에 없던 파일이라 지워집니다/);
  assert.match(box.text, /외 3개 · 그 가운데 2개도 지워집니다/);
  assert.ok(box.text.indexOf('new0.js · 지워집니다') > 0);
  assert.doesNotMatch(box.text, /keep\.js/);
  assert.equal(box.main.label, '파일 15개 되돌리기');
  assert.match(openBox([file('n.js', 'ready', { original: null })]).text, /아래 파일 1개는 작업 전에 없던 파일이라 지워집니다/);
  // 되돌리지 못하는 파일은 원본을 몰라도 지워진다고 하지 않는다
  assert.doesNotMatch(openBox([file('l.js', 'lost', { original: null }), stuck('s.js')]).text, /지워집니다/);
});

test('함께 돌던 다른 일이 바꿨을 수 있는 파일: 뜻에 맞게 알리고, 눌러야 받아들인 것으로 보낸다', () => {
  const box = openBox([file('a.js', 'ready'), file('u.js', 'changed', { why: '까닭' })]);
  assert.match(box.text, /파일 1개는 함께 돌던 다른 일의 변경이 섞였을 수 있습니다\. 파일을 눌러 빠지는 줄을 봐 주세요/);
  assert.doesNotMatch(box.text, /또 바뀐 내용까지 사라집니다/);
  assert.ok(box.text.indexOf('u.js') < box.text.indexOf('a.js'), '눈여겨볼 것이 앞에 온다');
  assert.equal(box.body().force, true);
});

test('기다리면 풀리는 것: 까닭을 배정마다 하나씩 보이고 다시 확인만 누를 수 있다', () => {
  const busy = file('b.js', 'busy', { busyId: 7, why: WHY_BUSY });
  const box = openBox([busy, file('c.js', 'busy', { busyId: 7, why: WHY_BUSY }), file('a.js', 'ready')]);
  assert.equal(box.text.split(WHY_BUSY).length, 2);
  assert.deepEqual(box.labels, ['그만두기', '다시 확인']);
  assert.match(box.text, /아래 '다시 확인' 을 누르면/);
  assert.match(box.text, /b\.js · 지금은 되돌릴 수 없습니다/);
  box.main.onClick();
  assert.deepEqual([box.again, box.ran], [1, 0]);
  box.swap([busy]);
  assert.match(box.text, /방금 다시 확인했지만 아직/);
  box.swap([file('b.js', 'ready')]);
  assert.deepEqual(box.labels, ['그만두기', '파일 1개 되돌리기']);
});

test('겹침: 까닭과 뒤에 고친 일, 고를 길을 보이고 고르기 전에는 되돌릴 수 없다. 다시 확인은 권하지 않는다', () => {
  const box = openBox([file('a.js', 'ready'), stuck('s.js', { by: [NEXT, OTHER], stays: [HAND, NEXT] })]);
  assert.match(box.text, /파일 1개는 뒤에 고친 내용과 같은 곳이 겹쳐, 고른 일의 변경만 뺄 수 없습니다\. 어떻게 할지 고르기 전에는 어떤 파일도 바꾸지 않습니다/);
  assert.match(box.text, /s\.js 의 같은 줄을 뒤에 또 고쳤습니다/);
  assert.match(box.text, /이 파일은 그대로 두기[^]*뒤에 고친 것까지 함께 되돌리기 이 파일이 작업 전 내용으로 돌아가고, 아래의 변경도 함께 사라집니다\. 서버 · 합계를 원 단위로 반올림한다 화면 · 단추 색을 바꾼다 \(문제 #3\) 직접 고쳤거나/, '사라지는 변경은 겹친 것과 남을 수 있던 것을 모두 보인다');
  assert.match(box.text, /뒤에 고친 일을 먼저 되돌리는 길도 있습니다\. 창을 닫고 이 화면의 파일 목록 아래에서 서버의 일, 또는 문제 #3 의 변경 파일 화면에서 그 일을 먼저/);
  assert.doesNotMatch(box.text, /다시 확인/);
  assert.equal(box.groups[0].value, '', '미리 골라 두지 않는다');
  assert.deepEqual([box.main.label, box.main.isDisabled], ['파일 1개 되돌리기', true]);
  assert.match(box.text, /겹친 파일 1개를 어떻게 할지 골라 주세요/);
});

test('겹친 파일을 그대로 두면 나머지만 되돌린다. 남는 것이 없으면 되돌릴 수 없다', () => {
  const box = openBox([file('a.js', 'ready'), stuck('s.js')]);
  box.groups[0].onChange('skip');
  assert.deepEqual([box.main.label, box.main.isDisabled], ['파일 1개 되돌리기', false]);
  assert.deepEqual(box.body(), { issueId: 1, assignmentId: 10, force: false, whole: {}, skip: ['s.js'] });
  const alone = openBox([stuck('s.js')]);
  assert.deepEqual([alone.main.label, alone.main.isDisabled], ['되돌리기', true]);
  alone.groups[0].onChange('skip');
  assert.equal(alone.main.isDisabled, true);
  assert.match(alone.text, /되돌릴 파일이 없습니다/);
});

test('뒤에 고친 것까지 되돌리기: 사라지는 줄이 나온 뒤에만 누를 수 있고, 미리 보기의 내용을 함께 보낸다', () => {
  const item = stuck('s.js');
  const box = openBox([file('a.js', 'ready'), item]);
  box.groups[0].onChange('whole');
  assert.match(box.text, /이 파일에서 빠지는 것 모두/);
  assert.deepEqual([box.main.label, box.main.isDisabled], ['파일 2개 되돌리기', true]);
  box.read(item);
  assert.equal(box.main.isDisabled, false);
  assert.match(box.text, /'뒤에 고친 것까지' 를 고른 파일 1개는 모두 작업 전으로 돌아갑니다/);
  assert.deepEqual(box.body(), { issueId: 1, assignmentId: 10, force: false, whole: { 's.js': 'now-s.js' }, skip: [] });
  assert.doesNotMatch(box.text, /지워집니다/);
  // 다시 확인한 사이 또 바뀌었으면 고른 것이 풀린다
  box.swap([file('a.js', 'ready'), { ...item, now: '또 바뀜' }]);
  assert.deepEqual([box.groups[0].value, box.main.isDisabled], ['', true]);
  assert.deepEqual(box.body().whole, {});
});

// 서버의 진짜 셈을 임시 폴더의 파일로 돌려, 그 답을 그대로 창에 넣는다
test('줄로 보일 수 없는 파일도, 뒤에 고친 것까지 되돌리면 지워지는 것만 지워진다고 누르기 전에 알린다', { timeout: 60_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '허브 되돌리기 창 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const h = makeHub({}, { folder: root, blobs: new Blobs(path.join(root, '창고')) });
  h.agent('화면');
  const { id, root: owner } = h.issue();
  h.card(owner, 'L1');
  h.ok(owner, 'delegate', { assignments: ['하나', '둘'].map((goal) => job('화면', ['src'], { goal })) }); h.end(owner);
  const [first, second] = h.store.all("SELECT id FROM assignments WHERE issue_id = ? AND role = 'lead' ORDER BY id", id).map((item) => item.id);
  for (const one of [first, second]) { h.ok(one, 'report', done()); h.end(one); }
  const at = (name) => path.join(root, name);
  const read = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name)) : null);
  const work = (one, name, value) => {
    h.advance(1000);
    const before = read(name);
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), value);
    h.store.insert('snapshots', { issue_id: id, assignment_id: one, run_id: h.store.one('SELECT max(id) AS id FROM runs WHERE assignment_id = ?', one).id, path: name, before_hash: before && h.hub.blobs.put(before), after_hash: h.hub.blobs.put(value), created_at: h.hub.now() });
  };
  const [NEW, BIG, OLD] = ['src/new.bin', 'src/new-big.txt', 'src/old.bin'];
  const bin = (byte) => Buffer.from([0, 1, 2, byte]);
  const big = (word) => Buffer.from(`${word}\n`.repeat(600_000));
  fs.mkdirSync(at('src')); fs.writeFileSync(at(OLD), bin(1));
  work(first, NEW, bin(2)); work(first, BIG, big('하나')); work(first, OLD, bin(2));
  work(second, NEW, bin(3)); work(second, BIG, big('둘째')); work(second, OLD, bin(3));
  h.advance(1000);

  const own = { issueId: id, assignmentId: first };
  const items = JSON.parse(JSON.stringify(previewUndo(h.hub, own, await landedUndo(h.hub, own)).items)).toSorted((a, b) => a.path.localeCompare(b.path)); // 화면이 받는 그대로
  assert.deepEqual(items.map((item) => [item.path, item.state, item.choices.includes('whole')]), [[BIG, 'stuck', true], [NEW, 'stuck', true], [OLD, 'stuck', true]]);
  const box = openBox(items, { scope: own });
  assert.doesNotMatch(box.text, /지워집니다/, '고르기 전에는 아직 지우지 않는다');
  assert.equal(box.text.match(/이 파일이 지워지고, 아래의 변경도 함께 사라집니다/g).length, 2);
  assert.equal(box.text.match(/이 파일이 작업 전 내용으로 돌아가고, 아래의 변경도 함께 사라집니다/g).length, 1);
  for (const index of [0, 1, 2]) box.groups[index].onChange('whole');
  // 줄을 읽는 동안에도 알림은 이미 보인다. 단추는 읽은 뒤에 풀린다
  const cards = () => box.html.split('<div class="stuck">').slice(1).map((html) => /파일째 지워집니다/.test(html));
  assert.deepEqual(cards(), [true, true, false]);
  assert.match(box.text, /그 가운데 2개는 작업 전에 없던 파일이라 지워집니다/);
  assert.equal(box.main.isDisabled, true);
  const whys = [];
  for (const item of items) { const { why } = await undoDiff(h.hub, { ...own, path: item.path, side: 'whole' }); whys.push(why); box.read(item); }
  assert.deepEqual(whys, ['너무 큰 파일입니다', '글이 아닌 파일입니다', '글이 아닌 파일입니다']);
  assert.deepEqual([box.main.label, box.main.isDisabled, cards()], ['파일 3개 되돌리기', false, [true, true, false]], '줄로 보일 수 없어도 막지는 않는다');
  const unseen = (side) => render(createElement(page.NoLines, { why: whys[1], side })).text;
  assert.match(unseen('whole'), /줄로 보일 수 없습니다: 글이 아닌 파일입니다\. 여기에 보이지 않아도, 뒤에 고친 내용까지 모두 사라집니다/);
  assert.doesNotMatch(unseen('out') + unseen('stay'), /사라집니다/);

  // 창이 알린 대로 되고, 취소하면 돌아온다
  const { id: undoId } = applyUndo(h.hub, box.body(), await landedUndo(h.hub, own));
  assert.deepEqual([NEW, BIG, OLD].map(read), [null, null, bin(1)]);
  revertUndo(h.hub, undoId);
  assert.deepEqual([NEW, OLD].map(read), [bin(3), bin(3)]);
  assert.ok(read(BIG).equals(big('둘째')));
});

test('겹친 파일이 여럿이면 모두 골라야 하고, 한 번에 모두 그대로 둘 수 있다', () => {
  const box = openBox([file('a.js', 'ready'), stuck('s.js'), stuck('t.js'), stuck('v.js')]);
  box.groups[0].onChange('whole');
  box.read(stuck('s.js'));
  assert.deepEqual([box.main.isDisabled, box.labels[0]], [true, '겹친 파일 2개 모두 그대로 두기']);
  assert.match(box.text, /겹친 파일 2개를 어떻게 할지/);
  box.buttons[0].onClick();
  assert.equal(box.main.isDisabled, false);
  assert.deepEqual([box.body().whole, box.body().skip], [{ 's.js': 'now-s.js' }, ['t.js', 'v.js']], '앞서 고른 것은 그대로다');
});

test('서버가 준 길만 보이고, 길이 없으면 그렇다고 알린다. 누가 고쳤는지 모르면 직접 고치는 길을 알린다', () => {
  const some = openBox([stuck('s.js', { choices: ['skip'], by: [HAND] }), file('a.js', 'ready')]);
  assert.match(some.html, /data-value="skip"/);
  assert.doesNotMatch(some.html, /data-value="whole"/);
  assert.match(some.text, /창을 닫고 파일을 직접 고쳐 주세요/);
  const none = openBox([stuck('s.js', { choices: [], by: [] }), file('a.js', 'ready')]);
  assert.equal(none.groups.length, 0);
  assert.equal(none.main.isDisabled, true);
  assert.match(none.text, /누구의 변경인지 알 수 없습니다[^]*고를 수 있는 길이 없어[^]*고를 길이 없는 파일이 있어/);
  assert.deepEqual(page.requestOf(scope, [stuck('s.js', { choices: ['skip'] })], { 's.js:now-s.js': 'whole' }).whole, {}, '주지 않은 길은 보내지 않는다');
});

test('겹침과 기다리면 풀리는 것이 함께 있으면 다시 확인이 먼저고, 고른 것은 남는다', () => {
  const items = [stuck('s.js'), file('b.js', 'busy', { busyId: 7, why: WHY_BUSY })];
  const box = openBox(items);
  assert.deepEqual(box.labels, ['그만두기', '다시 확인']);
  box.groups[0].onChange('skip');
  box.swap([items[0], file('b.js', 'ready')]);
  assert.deepEqual([box.groups[0].value, box.main.label, box.main.isDisabled], ['skip', '파일 1개 되돌리기', false]);
});

test('살피는 사이에도 바뀌는 파일: 겹쳤다고 하지 않고, 바뀌는 중이라는 까닭과 다시 확인하는 길을 알린다', () => {
  const why = '되돌릴 내용을 살피는 동안 바뀐 파일이 있습니다: m.js. 이 파일을 쓰는 프로그램이 있으면 끄고 다시 해 주세요';
  const moving = (now, choices = ['skip']) => stuck('m.js', { isMoving: true, now, why, by: [HAND], choices });
  const box = openBox([moving('하나'), file('a.js', 'ready')]);
  assert.match(box.text, /파일 1개는 지금도 바뀌고 있어, 무엇을 빼야 할지 셈하지 못했습니다\. 그 파일을 쓰는 프로그램이 있으면 끄고 '다시 확인' 을 눌러 주세요/);
  assert.ok(box.text.includes(why));
  assert.doesNotMatch(box.text, /겹|같은 곳을 뒤에|직접 고쳤거나|뒤에 고친 일을 먼저|직접 고쳐 주세요/);
  assert.match(box.text, /파일 1개를 어떻게 할지 골라 주세요/);
  assert.deepEqual([box.labels, box.main.isDisabled], [['다시 확인', '그만두기', '파일 1개 되돌리기'], true]);
  box.buttons[0].onClick();
  assert.deepEqual([box.again, box.ran], [1, 0]);
  box.swap([moving('둘'), file('a.js', 'ready')]);
  assert.match(box.text, /파일 1개는 방금 다시 확인했지만 아직도 바뀌고 있어/);
  box.groups[0].onChange('skip');
  assert.equal(box.main.isDisabled, false);
  assert.deepEqual(box.body().skip, ['m.js']);
  box.swap([file('m.js', 'ready'), file('a.js', 'ready')]);
  assert.deepEqual(box.labels, ['그만두기', '파일 2개 되돌리기']);
  // 고를 것이 없으면 다시 확인이 큰 단추다
  const alone = openBox([moving('하나', [])]);
  assert.deepEqual([alone.labels, alone.main.isDisabled, alone.main.variant], [['그만두기', '다시 확인'], false, 'primary']);
  assert.doesNotMatch(alone.text, /고를 수 있는 길이 없어|고를 길이 없는/);
  // 진짜로 겹친 파일과 함께 있으면 까닭을 따로 말한다
  const both = openBox([moving('하나'), stuck('s.js'), file('a.js', 'ready')]);
  assert.match(both.text, /파일 1개는 지금도 바뀌고 있어[^]*파일 1개는 뒤에 고친 내용과 같은 곳이 겹쳐/);
  assert.deepEqual(both.labels.slice(0, 2), ['다시 확인', '파일 2개 모두 그대로 두기']);
});

test('먼저 되돌릴 수 없는 일과 겹쳤으면 그 일을 먼저 되돌리라고 하지 않는다', () => {
  const { text } = openBox([stuck('s.js', { by: [OTHER], isHidden: true, choices: [] })]);
  assert.match(text, /화면 · 단추 색을 바꾼다 \(문제 #3\)[^]*창을 닫고 파일을 직접 고쳐 주세요/);
  assert.doesNotMatch(text, /먼저 되돌리는 길/);
});

test('되돌릴 것이 없으면 확인으로 닫고, 새 칸을 주지 않는 옛 서버의 답에도 깨지지 않고 사실대로 알린다', () => {
  const nothing = openBox([file('l.js', 'lost'), file('e.js', 'same')]);
  assert.deepEqual(nothing.labels, ['그만두기', '확인']);
  assert.match(nothing.text, /되돌릴 수 있는 파일이 없습니다[^]*l\.js · 보관본이 없어 그대로 둡니다[^]*e\.js · 뺄 내용이 남아 있지 않습니다/);
  nothing.main.onClick();
  assert.deepEqual([nothing.closed, nothing.ran], [1, 0]);
  const old = ({ path: name, state, now, original }) => ({ path: name, state, now, original, busyId: null, why: null });
  const box = openBox([old(file('a.js', 'ready')), old(file('u.js', 'changed'))]);
  assert.match(box.text, /고치기 전 내용으로 바꿉니다[^]*u\.js · 그 뒤에 또 바뀐 내용까지 사라집니다/);
  assert.doesNotMatch(box.text, /직접 고친 내용은 남습니다/);
  assert.equal(box.main.isDisabled, false);
});

test('Esc 와 그만두기로만 닫히는 묻는 창이고, 처음에는 그만두기에 자리가 간다', () => {
  const { dialog, buttons } = openBox([file('a.js', 'ready')]);
  assert.deepEqual([dialog.role, dialog.purpose], ['alertdialog', 'form']);
  assert.equal(buttons.find((item) => 'data-autofocus' in item).label, '그만두기');
});

const [,, pictures] = process.argv;
if (pictures) test('넓은 창과 좁은 창에서 가짜 응답으로 눌러 본다', () => look(path.resolve(pictures)));

// ── 가짜 허브 ──
const BEFORE = 'function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price;\n  return sum;\n}\n';
const NOW = 'function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price * item.count;\n  console.log(sum);\n  return Math.round(sum);\n}\n';
const AFTER = 'function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price;\n  return Math.round(sum);\n}\n';
async function fakeHub(dist) {
  const hub = { items: [], posts: [], broken: false, slow: 0 };
  const project = { id: 1, name: '가게', path: 'C:\\work\\shop', isHub: false, moving: 0, missing: false, codegraph: false };
  const state = {
    projects: [project], removed: [], agents: [], tools: [], issues: [], todos: [], models: [], usage: [], limits: [], guard: null,
    roles: { owner: null, lead: null, worker: null, verifier: 'off' }, settings: { notify: { card: true, browser: false, sound: false }, shortcuts: {} },
    logins: {}, version: '0.1.0', update: { state: 'latest', at: null, last: null, notes: null }, restartNeeded: null,
  };
  const view = { issue: { id: 1, projectId: 1, title: '합계 고치기', status: 'open', models: {} }, mark: 'ok', step: 5, fileCount: 2, assignments: [], messages: [], cards: [], cloud: null };
  const changes = { files: [{ path: 'src/total.js', state: 'changed', kind: 'changed', outside: false, unsure: false, count: { added: 2, removed: 1 }, by: [{ id: 10, name: '가', goal: '수량을 곱한다' }] }], scopes: [{ id: 10, name: '가', count: 1 }], undos: [] };
  const lines = { out: { before: NOW, after: AFTER }, stay: { before: BEFORE, after: AFTER }, whole: { before: NOW, after: BEFORE } };
  const files = pageServer({ dir: dist });
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (pathname === '/api/events') { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('event: hello\ndata: {"build":"1"}\n\n'); return; }
    if (pathname === '/api/state') { send(200, state); return; }
    if (pathname === '/api/issues/1') { send(200, view); return; }
    if (pathname === '/api/issues/1/changes') { send(200, changes); return; }
    if (pathname === '/api/issues/1/diff') { send(200, { path: 'src/total.js', state: 'changed', before: BEFORE, after: NOW, why: null }); return; }
    if (pathname.startsWith('/api/undo')) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      hub.posts.push([pathname.slice(9), body]);
      if (pathname === '/api/undo/preview') { send(200, { items: hub.items }); return; }
      if (pathname === '/api/undo/preview/diff') {
        if (hub.broken) { send(500, { error: '서버 오류가 났습니다' }); return; }
        await sleep(hub.slow);
        const item = hub.items.find((one) => one.path === body.path);
        send(200, item.path.endsWith('.png') ? { why: '글이 아닌 파일입니다' } : item.original === null && item.state !== 'stuck' ? { before: NOW, after: null } : lines[body.side]);
        return;
      }
      if (pathname === '/api/undo') { await sleep(300); send(200, { id: 5, restored: hub.items.filter((item) => item.state === 'ready' || item.path in body.whole).map((item) => item.path), lost: [] }); return; }
      send(200, { ok: true });
      return;
    }
    if (pathname === '/api/issues') { send(200, { items: [], more: false }); return; }
    if (pathname.startsWith('/api/')) { send(200, []); return; }
    files(pathname, response, null);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(hub, { url: `http://127.0.0.1:${server.address().port}/#/issue/1/changes`, close: () => { server.closeAllConnections(); server.close(); } });
}

// ── 눌러 보기 ── 폭마다 서버와 브라우저를 따로 두고 함께 돈다
const SCREENS = [['넓은 창', 1400, 900, false], ['좁은 창', 390, 844, true], ['작은 휴대폰', 320, 568, true]];
async function look(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-undo-screen-'));
  try {
    const dist = path.join(base, 'dist');
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 120_000 });
    const ends = await Promise.allSettled(SCREENS.map(async (screen, index) => {
      const hub = await fakeHub(dist);
      let browser = null;
      try { browser = await openBrowser(path.join(base, `edge-${index}`)); await walk(hub, browser, folder, ...screen); } catch (error) { await browser?.shot(path.join(folder, `${screen[0]}-실패.png`)).catch(() => {}); throw error; } finally { await browser?.close(); hub.close(); }
    }));
    const failed = ends.filter((end) => end.reason).map((end) => end.reason);
    if (failed.length) throw new AggregateError(failed, failed.map((error) => error.stack).join('\n\n'));
  } finally {
    // 끝낸 Edge 가 한참 사라지지 않는 PC 가 있다. 폴더를 잠깐만 기다려 지우고, 남으면 알리기만 한다. 남은 Edge 를 기다리느라 시험이 끝나지 않는 일도 막는다
    const clean = () => { try { fs.rmSync(base, { recursive: true, force: true }); return true; } catch { return false; } };
    await until(clean, '임시 폴더 지우기', 5000).catch(() => console.log(`남은 폴더(브라우저가 아직 쥐고 있음): ${base}`));
    setTimeout(() => process.exit(), 5000).unref();
  }
}

async function walk(hub, browser, folder, label, width, height, mobile) {
  const DIALOG = "document.querySelector('dialog[open].undo')";
  const text = async () => (await browser.run(`${DIALOG}?.innerText ?? ''`)).replace(/\s+/g, ' ');
  const wait = (check, what) => until(check, what, 10_000).catch(async (error) => { throw new Error(`${label}: ${error.message}\n--- 창 ---\n${await text()}\n--- 화면 ---\n${await browser.text()}\n--- 화면 오류 ---\n${browser.errors.join('\n')}`); });
  const has = (words) => wait(async () => (await text()).includes(words), words);
  const shot = async (name) => { await sleep(300); await browser.shot(path.join(folder, `${label}-${name}.png`)); };
  // 창 안에서 글이 맞는 것의 가운데를 진짜 마우스로 누른다
  const press = async (kind, words) => {
    const at = await wait(() => browser.run(`(() => { const item = [...(${DIALOG}?.querySelectorAll(${JSON.stringify(kind)}) ?? [])].find((one) => one.innerText.includes(${JSON.stringify(words)})); if (!item) return null; item.scrollIntoView({ block: 'center' }); const box = item.getBoundingClientRect(); const at = { x: box.x + Math.min(box.width / 2, 60), y: box.y + Math.min(box.height / 2, 14) }; return item.contains(document.elementFromPoint(at.x, at.y)) ? at : null; })()`), `누를 것: ${words}`);
    for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const key = async (name, code) => { for (const type of ['rawKeyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code }); };
  const isLocked = (words) => browser.run(`(() => { const item = [...${DIALOG}.querySelectorAll('button')].find((one) => one.innerText.trim() === ${JSON.stringify(words)}); return item.disabled || item.getAttribute('aria-disabled') === 'true'; })()`);
  const closed = () => wait(async () => !await browser.run(`Boolean(${DIALOG})`), '창이 닫힘');
  // 창이 화면 안에 있고, 창 안에서 옆으로 나간 것이 없는지. 바뀐 줄의 칸은 제 안에서 줄을 바꾼다
  const spills = () => browser.run(`(() => { const own = ${DIALOG}; const edge = own.getBoundingClientRect(); const out = edge.left < 0 || edge.right > innerWidth + 1 || edge.top < 0 || edge.bottom > innerHeight + 1 ? ['창이 화면 밖으로 나감'] : []; return [...out, ...[...own.querySelectorAll('*')].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 1 && (box.right > edge.right + 1 || box.left < edge.left - 1); }).map((item) => { const box = item.getBoundingClientRect(); return item.outerHTML.slice(0, 200) + ' ' + [box.left, box.right, edge.left, edge.right].map(Math.round).join(); })]; })()`);
  const open = async (items) => {
    hub.items = items; hub.posts = [];
    if (mobile && !await browser.run("Boolean(document.querySelector('[role=dialog] .list, .drawer .list'))")) { await browser.press('파일 1개'); await sleep(500); }
    await wait(() => browser.run("(() => { const item = [...document.querySelectorAll('button.line')].find((one) => one.innerText.includes('가의 일만')); item?.click(); return Boolean(item); })()"), '가의 일만');
    await wait(() => browser.run(`Boolean(${DIALOG})`), '창이 열림');
    await sleep(500); // 커지며 나타난다
  };
  const sent = () => hub.posts.filter(([where]) => where === '').map(([, body]) => body);
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await browser.open(hub.url);
  await browser.shows('src/total.js');

  // 빠지는 줄과 남는 줄을 펼친다
  await open([file('src/total.js', 'ready', { stays: [NEXT, HAND] }), file('src/new.js', 'ready', { original: null, out: { added: 0, removed: 6 } }), file('로고.png', 'ready', { out: null }), file(LONG, 'ready')]);
  await has('그 가운데 1개는 작업 전에 없던 파일이라 지워집니다');
  assert.equal(hub.posts.length, 1, '펼치기 전에는 줄을 읽지 않는다');
  assert.equal(await browser.run('document.activeElement.innerText.trim()'), '그만두기');
  assert.deepEqual(await spills(), []);
  await shot('1-요약');
  await press('summary', 'src/total.js');
  await has('합계를 원 단위로 반올림한다'); await has('console.log(sum);');
  await wait(() => browser.run(`${DIALOG}.querySelectorAll('.astryx-code-diff').length === 2`), '빠지는 줄과 남는 줄');
  assert.deepEqual(hub.posts.slice(1), [['/preview/diff', { ...scope, path: 'src/total.js', side: 'out' }], ['/preview/diff', { ...scope, path: 'src/total.js', side: 'stay' }]]);
  assert.deepEqual(await spills(), []);
  await shot('2-펼침');
  await press('summary', '로고.png'); await has('글이 아닌 파일입니다');
  hub.broken = true;
  await press('summary', 'src/new.js'); await has('바뀌는 줄을 읽지 못했습니다: 서버 오류가 났습니다');
  hub.broken = false;
  await press('button', '다시 읽기'); await wait(async () => !(await text()).includes('읽지 못했습니다'), '다시 읽음');
  await key('Escape', 27); await closed();
  assert.deepEqual(sent(), [], 'Esc 로 닫으면 아무것도 보내지 않는다');

  // 겹친 파일을 고른다
  await open([file('src/total.js', 'ready', { stays: [NEXT] }), stuck('src/sum.js', { by: [NEXT, OTHER] }), stuck(LONG, { by: [HAND] })]);
  await has('겹친 파일 2개를 어떻게 할지 골라 주세요');
  assert.equal(await browser.run(`${DIALOG}.querySelectorAll('input:checked').length`), 0);
  assert.equal(await isLocked('파일 1개 되돌리기'), true);
  assert.doesNotMatch(await text(), /다시 확인/);
  await press('button', '파일 1개 되돌리기'); await sleep(200);
  assert.deepEqual(sent(), [], '고르기 전에 눌러도 보내지 않는다');
  assert.deepEqual(await spills(), []);
  await browser.run(`${DIALOG}.querySelector('h2').scrollIntoView()`); await shot('3-겹침');
  hub.slow = 800;
  await press('label, .astryx-radio-list-item, [class*=item]', '뒤에 고친 것까지 함께 되돌리기');
  await has('빠지는 것 모두');
  assert.equal(await isLocked('파일 2개 되돌리기'), true, '사라지는 줄이 나오기 전');
  hub.slow = 0;
  await has('겹친 파일 1개를 어떻게 할지');
  // 둘째 파일은 키보드로 고른다
  await browser.run(`${DIALOG}.querySelectorAll('[role=radiogroup]')[1].querySelector('input').focus()`);
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32 }); await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await wait(async () => !await isLocked('파일 2개 되돌리기'), '되돌릴 수 있게 됨');
  assert.deepEqual(await spills(), []);
  await shot('4-고름');
  await press('button', '파일 2개 되돌리기'); await press('button', '되돌리').catch(() => {}); // 두 번 눌러도 한 번만 보낸다
  await closed();
  assert.deepEqual(sent(), [{ ...scope, force: false, whole: { 'src/sum.js': 'now-src/sum.js' }, skip: [LONG] }]);
  await browser.shows('파일 2개를 되돌렸습니다'); await browser.shows('그대로 둠:');
  await shot('5-되돌린 뒤');
  await browser.press('되돌리기 취소');
  await wait(() => hub.posts.some(([where]) => where === '/5/revert'), '되돌리기 취소를 보냄');

  // 줄로 보일 수 없는 새 파일을 지우는 길
  await open([stuck('src/로고.png', { start: null }), stuck('src/그림.png', { start: 'old', choices: ['skip'] })]);
  await press('button', '모두 그대로 두기');
  await press('label, .astryx-radio-list-item, [class*=item]', '뒤에 고친 것까지 함께 되돌리기');
  await has('글이 아닌 파일입니다. 여기에 보이지 않아도, 뒤에 고친 내용까지 모두 사라집니다');
  await has('아래 파일 1개는 작업 전에 없던 파일이라 지워집니다'); await has('파일째 지워집니다');
  await wait(async () => !await isLocked('파일 1개 되돌리기'), '되돌릴 수 있게 됨');
  assert.deepEqual(await spills(), []);
  await shot('6-지워짐');
  await press('button', '그만두기'); await closed();

  // 기다리면 풀리는 것
  await open([file('b.js', 'busy', { busyId: 7, why: WHY_BUSY })]);
  await has(WHY_BUSY); await shot('6-기다림');
  hub.items = [file('b.js', 'ready')];
  await press('button', '다시 확인');
  await has('파일 1개 되돌리기');
  assert.deepEqual(sent(), []);
  await press('button', '그만두기'); await closed();
  assert.deepEqual(browser.errors, []);
}
