// 변경 보기: 같은 이름 가리기, 묶기와 찾기, 보이는 차례대로 옮기기, 바뀐 까닭, 의견 안내, 읽지 못했을 때.
// 계산은 그대로 부르고, 화면 조각은 브라우저 없이 그려 글과 단추를 본다. 진짜 화면은 changes-check.js 가 본다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { UNREAD, arrange, reader, reasonOf, stepFrom } from '../web/src/changeList.js';

const filesOf = (...paths) => paths.map((item) => ({ path: item, state: 'changed', kind: 'changed', count: { added: 3, removed: 1 }, by: [] }));
const names = (files) => files.map((file) => file.path);
const FEW = filesOf('index.js', 'server/index.js', 'web/src/index.js');
// 서버가 주는 차례(경로의 글자 순서). 폴더 안의 폴더가 그 폴더의 파일들 사이에 낀다
const MANY = filesOf('README.md', 'server/api/index.js', 'server/core/index.js', 'server/index.js', 'web/src/App.jsx', 'web/src/parts/index.js', 'web/src/parts/Row.jsx', 'web/src/store.js', 'web/설정/index.js');

// ── 묶기, 찾기, 옮기기 ──
test('파일이 적으면 묶지도 찾는 칸을 두지도 않고, 앞서 쓴 찾는 말도 듣지 않는다', () => {
  assert.deepEqual(arrange(FEW), { isMany: false, groups: null, order: FEW });
  assert.equal(arrange(MANY.slice(0, 8), 'server').order.length, 8);
  assert.equal(arrange(MANY).isMany, true);
});

test('파일이 많으면 폴더로 묶고, 차례는 묶어서 보이는 그대로다', () => {
  const { groups, order } = arrange(MANY);
  assert.deepEqual(groups.map(([folder, own]) => [folder, own.length]), [['', 1], ['server', 1], ['server/api', 1], ['server/core', 1], ['web/설정', 1], ['web/src', 2], ['web/src/parts', 2]].sort(([a], [b]) => a.localeCompare(b)));
  assert.deepEqual(names(order), groups.flatMap(([, own]) => names(own)));
  assert.equal(new Set(order).size, MANY.length);
});

test('이름과 폴더로 찾는다. 큰 글자, 띄어 쓴 낱말, 거꾸로 된 빗금, 풀어 쓴 한글도 찾는다', () => {
  const found = (query) => names(arrange(MANY, query).order).toSorted();
  assert.deepEqual(found('INDEX core'), ['server/core/index.js']);
  assert.deepEqual(found(' web\\src\\parts '), ['web/src/parts/Row.jsx', 'web/src/parts/index.js'].toSorted());
  assert.deepEqual(found('설정'.normalize('NFD')), ['web/설정/index.js']);
  assert.deepEqual(found('없는이름'), []);
  assert.equal(found('   ').length, MANY.length);
});

test('Alt+↑↓ 는 보이는 차례대로 옮긴다. 찾는 중에는 찾은 것 안에서만 옮기고 끝에서는 멈춘다', () => {
  const { order } = arrange(MANY);
  const walked = [order[0]];
  for (let next = order[0]; (next = stepFrom(order, next, 1));) walked.push(next);
  assert.deepEqual(walked, order);
  assert.equal(stepFrom(order, order.at(-1), -1), order.at(-2));
  assert.equal(stepFrom(order, order[0], -1), undefined, '처음에서 위로 가도 끝으로 돌지 않는다');
  const found = arrange(MANY, 'parts').order;
  assert.equal(stepFrom(found, MANY[0], 1), found[0], '보던 것이 찾은 것에 없으면 첫 번째로');
  assert.equal(stepFrom(found, MANY[0], -1), found.at(-1));
  assert.equal(stepFrom([], MANY[0], 1), undefined);
});

// ── 바뀐 까닭 ──
test('까닭은 보고 요약이고, 보고가 없거나 옛 서버면 맡긴 일의 첫 줄이다', () => {
  const goal = '\n목록을 빠르게 한다\n자세한 설명';
  assert.deepEqual(reasonOf({ summary: '두 번 읽던 것을 한 번으로 줄였습니다\n시험도 더함', goal }), { text: '두 번 읽던 것을 한 번으로 줄였습니다\n시험도 더함', isReport: true });
  for (const old of [{ summary: null, goal }, { summary: '  ', goal }, { goal }]) assert.deepEqual(reasonOf(old), { text: '목록을 빠르게 한다', isReport: false });
  for (const goalless of [{}, { goal: null }, { goal: '' }]) assert.equal(reasonOf(goalless).text, '적힌 까닭이 없습니다');
});

// ── 읽기 ──
const fail = (why) => async () => { throw new Error(why); };
test('읽지 못하면 까닭이 남고, 다시 읽어 성공하면 내용이 나오며 까닭은 사라진다', async () => {
  const seen = [];
  const own = reader((state) => seen.push(state));
  await own.read(fail('서버에 닿지 않습니다'));
  assert.deepEqual(seen.at(-1), { data: null, error: '서버에 닿지 않습니다', isReading: false });
  const again = own.read(async () => '내용');
  assert.deepEqual(seen.at(-1), { data: null, error: '서버에 닿지 않습니다', isReading: true }, '다시 읽는 동안에도 까닭은 그대로 보인다');
  await again;
  assert.deepEqual(seen.at(-1), { data: '내용', error: null, isReading: false });
  assert.deepEqual(UNREAD, { data: null, error: null, isReading: false });
});

test('이미 보이는 내용은 다시 읽기만 실패했을 때 지우지 않는다', async () => {
  let now;
  const own = reader((state) => { now = state; });
  await own.read(async () => '앞의 내용');
  await own.read(fail('끊김'));
  assert.deepEqual(now, { data: '앞의 내용', error: '끊김', isReading: false });
});

test('늦게 온 앞의 답이 새 답을 덮지 않고, 떠난 뒤에 온 답은 버린다', async () => {
  let now;
  const own = reader((state) => { now = state; });
  let late;
  const first = own.read(() => new Promise((resolve, reject) => { late = reject; }));
  await own.read(async () => '새 답');
  late(new Error('늦은 실패')); await first;
  assert.deepEqual(now, { data: '새 답', error: null, isReading: false });
  let gone;
  const last = own.read(() => new Promise((resolve) => { gone = resolve; }));
  own.stop(); gone('떠난 뒤'); await last;
  assert.equal(now.data, '새 답');
});

// ── 그리기 ── 단추와 찾는 칸은 가짜로 바꿔 받은 값을 모은다
const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
let page;
let props = [];
before(async () => {
  // Astryx 는 부품 하나가 수백 파일을 끌고 와 읽는 데만 1분이 넘는다. 여기서는 모두 가짜로 둔다
  const parts = ['AlertDialog', 'Button', 'CodeDiff', 'TextArea', 'TextInput'].map((name) => [`@astryxdesign/core/${name}`, `export const ${name} = (props) => { globalThis.changesProps.push(props); return null; };`]);
  const fakes = {
    ...Object.fromEntries(parts),
    './Composer.jsx': 'export const Composer = () => null; export const Main = () => null;',
    './Sidebar.jsx': 'export const SidePanel = () => null;',
    './CloudTask.jsx': 'export const CloudFiles = () => null;',
    './route.js': 'export const go = () => {}; export const issuePath = () => ""; export const useRoute = () => ({});',
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  const root = path.join(import.meta.dirname, '..', 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  page = await vite.ssrLoadModule('/src/Changes.jsx');
}, { timeout: 60_000 });
after(async () => { delete globalThis.changesProps; await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

function draw(name, own) {
  props = []; globalThis.changesProps = props;
  const html = renderToStaticMarkup(createElement(page[name], own));
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim() };
}
const drawList = (files, { file = files[0], query = '', ...more } = {}) => draw('FileList', { list: arrange(files, query), file, query, onQuery() {}, onOpen() {}, ...more });
const rows = (html) => [...html.matchAll(/<button[^>]*data-row[^>]*title="([^"]*)"/g)].map((match) => match[1]);

test('목록: 적을 때는 줄마다 폴더를 보이고 찾는 칸은 없다. 오른쪽 패널의 줄도 폴더로 가려진다', () => {
  const { html, text } = drawList(FEW);
  assert.match(text, /^index\.js \+3 −1 index\.js server \+3 −1 index\.js web\/src \+3 −1$/);
  assert.deepEqual([rows(html), props.length], [names(FEW), 0]);
  assert.match(draw('FileLine', { file: FEW[2] }).text, /^index\.js web\/src /);
  assert.equal(draw('FileLine', { file: { ...FEW[0], state: 'lost', count: null } }).text, 'index.js 되돌릴 수 없음', '맨 위 폴더의 파일은 덧붙이지 않는다');
});

test('목록: 많으면 폴더 제목 아래에 묶이고, 그려진 차례가 옮겨 다니는 차례와 같다', () => {
  const { html, text } = drawList(MANY);
  assert.deepEqual(rows(html), names(arrange(MANY).order));
  assert.match(text, /맨 위 폴더 · 1 README\.md/);
  assert.match(text, /web\/src\/parts · 2 index\.js \+3 −1 Row\.jsx/);
  assert.equal(props[0].label, '바뀐 파일 찾기');
  const found = drawList(MANY, { query: 'server' });
  assert.deepEqual(rows(found.html), names(arrange(MANY, 'server').order));
  assert.match(drawList(MANY, { query: '없는것' }).text, /'없는것' 이 든 이름이나 폴더가 없습니다/);
});

test('찾는 칸의 Esc 는 찾기만 그만두고 화면의 단축키로 이어지지 않는다', () => {
  const key = (query, more) => {
    const did = [];
    drawList(MANY, { query, onQuery: (value) => did.push(`찾는 말 '${value}'`) });
    props[0].onKeyDown({ key: 'Escape', altKey: false, nativeEvent: { isComposing: false }, preventDefault() {}, stopPropagation: () => did.push('멈춤'), currentTarget: { blur: () => did.push('나감') }, ...more });
    return did;
  };
  assert.deepEqual(key('server'), ['멈춤', "찾는 말 ''"]);
  assert.deepEqual(key(''), ['멈춤', '나감']);
  assert.deepEqual(key('ㅅ', { nativeEvent: { isComposing: true } }), ['멈춤'], '한글을 조합하는 중의 Esc 는 글자의 것이다');
  assert.deepEqual(key('server', { key: 'ArrowDown', altKey: true }), [], 'Alt+↓ 는 찾은 것 안에서 옮긴다');
});

test('까닭: 보고와 맡긴 일을 가려 보이고, 고친 일이 많으면 개수를 적어 접어 둔다', () => {
  const by = (id, more) => ({ id, name: `담당${id}`, goal: `일${id}\n둘째 줄`, ...more });
  const two = draw('Why', { by: [by(1, { summary: '느린 곳을 고쳤습니다' }), by(2, { summary: null })] });
  assert.equal(two.text, '바뀐 까닭 담당1 · 느린 곳을 고쳤습니다 담당2 · 맡긴 일: 일2');
  const many = draw('Why', { by: [by(1), by(2), by(3)] });
  assert.match(many.text, /모두 읽기 · 3건 담당1 · 맡긴 일: 일1 담당2 · 맡긴 일: 일2$/);
  assert.match(many.html, /aria-expanded="false"/);
  assert.equal(draw('Why', { by: [] }).html, '');
});

test('의견 다는 방법을 글로 보인다', () => {
  assert.match(draw('Guide').text, /의견 달기 · 줄 번호를 누르면 그 줄에 의견을 쓸 수 있습니다/);
});

test('읽지 못한 목록과 내용: 까닭과 다시 읽기를 보이고, 보던 것이 있으면 그렇다고 알린다', () => {
  for (const what of ['바뀐 파일 목록', '파일 내용']) {
    let ran = 0;
    const { html, text } = draw('Unread', { what, error: '서버에 닿지 않습니다', onAgain: () => { ran += 1; } });
    assert.match(html, /role="alert"/);
    assert.equal(text, `${what}을 읽지 못했습니다 서버에 닿지 않습니다`);
    assert.deepEqual([props[0].label, props[0].isLoading], ['다시 읽기', false]);
    props[0].onClick();
    assert.equal(ran, 1);
    assert.match(draw('Unread', { what, error: '끊김', isOld: true, isReading: true }).text, new RegExp(`앞서 읽은 ${what}을 보이고 있습니다\\. 끊김`));
    assert.equal(props[0].isLoading, true);
  }
});
