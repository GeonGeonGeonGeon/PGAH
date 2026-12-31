// MD 리더: 제목 링크, 열 때 다시 읽기, 그림, 좁은 창의 목차. 대화 답변의 표시는 고치기 전과 같아야 한다.
// 브라우저 없이 화면을 그리고, 서버·IndexedDB·파일 손잡이는 대역을 쓴다. 진짜 브라우저로 누르는 것은 md-reader-check.js 다
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const ROOT = path.join(import.meta.dirname, '..');
const seen = { buttons: [], toasts: [], went: [], asked: [] };
globalThis.mdSeen = seen;
const FAKES = {
  './fake-button.js': 'export const Button = (props) => { globalThis.mdSeen.buttons.push(props); return null; };',
  './Sidebar.jsx': 'export const SidePanel = () => null;',
  './narrow.js': 'export const useNarrow = () => false;',
  './actions.js': 'export const useActions = () => {};',
  './route.js': 'export const go = (path) => { globalThis.mdSeen.went.push(path); };',
  './toasts.js': "export const toast = (item) => { globalThis.mdSeen.toasts.push(item); }; export const problem = (text) => toast({ title: '하지 못했습니다', text });",
};

// ── 대역 ── IndexedDB 와 localStorage 는 '새로고침' 뒤에도 남는다
const saved = new Map();
const later = (result) => { const request = { result }; queueMicrotask(() => request.onsuccess?.()); return request; };
const store = { getAll: () => later([...saved.values()]), put: (file) => { saved.set(file.id, file); return later(); }, delete: (id) => { saved.delete(id); return later(); } };
globalThis.indexedDB = { open: () => later({ transaction: () => ({ objectStore: () => store }) }) };
const kept = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) } });

// 서버. disk 는 원본이고, hold 에 든 경로는 풀어 줄 때까지 답이 늦는다. 글은 물은 때의 것을 준다
let disk = {};
let hold = {};
const answer = async (url) => {
  seen.asked.push(url);
  const file = new URL(url, 'http://hub').searchParams.get('path');
  const text = disk[file];
  await hold[file];
  if (text === undefined) return Response.json({ error: `파일이 없습니다: ${file}` }, { status: 400 });
  return Response.json({ name: path.posix.basename(file), path: file, full: `C:\\가게\\${file.replaceAll('/', '\\')}`, projectId: 1, project: '가게', text, changedAt: 1 });
};
const gate = () => { let open; const wait = new Promise((resolve) => { open = resolve; }); return Object.assign(wait, { open }); };
const quiet = () => new Promise((resolve) => { setTimeout(resolve, 20); });

const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
let page;
let md;
let rich;
// 새로고침한 것처럼 값을 쥐고 있는 화면의 코드를 처음부터 다시 부른다. 브라우저에 남겨 둔 것은 그대로다
async function reload() {
  for (const name of ['stored.js', 'mdFiles.js', 'Rich.jsx', 'MdReader.jsx']) for (const item of vite.moduleGraph.getModulesByFile(path.join(ROOT, 'web', 'src', name).replaceAll('\\', '/')) ?? []) vite.moduleGraph.invalidateModule(item);
  page = await vite.ssrLoadModule('/src/MdReader.jsx');
  md = await vite.ssrLoadModule('/src/mdFiles.js');
  rich = await vite.ssrLoadModule('/src/Rich.jsx');
}
before(async () => {
  // 화면 부품 꾸러미는 Node 가 바로 부른다. vite 가 바꾸게 하면 몇십 초가 걸린다. 그러면 꾸러미의 이름은 대역으로 이을 수 없어 단추를 부르는 글을 바꾼다
  const fake = {
    name: 'fake', enforce: 'pre', resolveId: (id) => (id in FAKES ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? FAKES[id.slice(6, -3)] : null),
    transform: (code) => (code.includes("'@astryxdesign/core/Button'") ? code.replace("'@astryxdesign/core/Button'", "'./fake-button.js'") : null),
  };
  const root = path.join(ROOT, 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, plugins: [fake] });
}, { timeout: 60_000 });
after(async () => { await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
beforeEach(async () => {
  saved.clear(); kept.clear(); disk = {}; hold = {}; globalThis.fetch = answer;
  await reload();
  for (const list of Object.values(seen)) list.length = 0;
});

const words = (html) => html.replace(/<[^>]+>/g, ' ').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&').replace(/\s+/g, ' ');
function screen() {
  seen.buttons.length = 0;
  const html = renderToStaticMarkup(createElement(page.MdReader));
  const buttons = [...seen.buttons];
  return { html, text: words(html), labels: buttons.map((item) => item.label), press: (label) => buttons.find((item) => item.label === label).onClick() };
}
// 문서의 본문만 그린다
const draw = (text, more = {}) => renderToStaticMarkup(createElement(page.Doc.Provider, { value: { projectId: 1, dir: 'docs', readAt: 7, jump: () => {}, ...more } }, createElement(rich.Base.Provider, { value: { projectId: 1, dir: 'docs' } }, createElement(rich.Rich, { level: 1, parts: page.parts }, text))));

// ── 제목 링크 ── README.md 에서 눌리지 않던 링크들과 그 제목이 들어 있다
const DOC = `# PGAH
[빌린 서버에 설치](#서버에-설치) [웹](#클로드-코드-웹에서-돌리기) [올리는 방법](#claude-code-올리기) [기기](#8-휴대폰에서-열기)
### Claude Code 올리기
## 서버에 설치
### 8. 휴대폰에서 열기
## 클로드 코드 웹에서 돌리기
### 1. 준비하기
> ## 인용 안 제목

- 목록

  ### 목록 안 제목

## 서버에 설치
## 서버에 설치
## 서버에 설치-1
## \`npm start\` & **굵게** [링크](https://example.com) (끝!)
\`\`\`
## 코드 안은 제목이 아니다
\`\`\`
`;

test('제목 링크: 한글·숫자·기호가 든 제목과 같은 이름의 제목을 GitHub 와 같은 이름으로 찾는다', () => {
  const headings = page.headingsOf(DOC);
  const at = (hash) => page.findHeading(headings, hash);
  const label = (hash) => headings[at(hash)]?.label;
  assert.equal(label('서버에-설치'), '서버에 설치');
  assert.equal(label('클로드-코드-웹에서-돌리기'), '클로드 코드 웹에서 돌리기');
  assert.equal(label('claude-code-올리기'), 'Claude Code 올리기');
  assert.equal(label('Claude-Code-올리기'), 'Claude Code 올리기');
  assert.equal(label('8-휴대폰에서-열기'), '8. 휴대폰에서 열기');
  assert.equal(label(encodeURIComponent('서버에-설치')), '서버에 설치', '퍼센트로 적은 주소');
  assert.equal(label('서버에-설치'.normalize('NFD')), '서버에 설치', '풀어 쓴 한글');
  assert.equal(label('npm-start--굵게-링크-끝'), 'npm start & 굵게 링크 (끝!)');
  assert.equal(label('인용-안-제목'), '인용 안 제목');
  assert.ok(at('서버에-설치') < at('서버에-설치-1') && at('서버에-설치-1') < at('서버에-설치-2'), '같은 이름은 차례대로 -1, -2');
  assert.equal(label('서버에-설치-1-1'), '서버에 설치-1', '이미 쓴 이름과 겹치지 않는다');
  for (const missing of ['없는-제목', '%E0%A4%A', '코드-안은-제목이-아니다']) assert.equal(at(missing), -1, missing);
  assert.equal(new Set(headings.map((item) => item.id)).size, headings.length, 'id 가 겹치지 않는다');
});

test('제목 링크: 찾은 차례가 화면에 그려진 제목의 차례와 같다', () => {
  for (const text of [DOC, ...['README.md', 'ARCHITECTURE.md'].map((name) => fs.readFileSync(path.join(ROOT, name), 'utf8'))]) {
    const drawn = [...draw(text).matchAll(/<h([1-6])[^>]*>(.*?)<\/h\1>/gs)].map((match) => words(match[2]).replace(/\s|\(opens in new tab\)/g, ''));
    assert.deepEqual(drawn, page.headingsOf(text).map((item) => item.label.replace(/\s/g, '')));
  }
});

test('제목 링크는 누를 수 있고, 다른 문서의 제목 링크는 그 문서를 연 뒤 그 제목으로 간다', async () => {
  const html = draw('[여기](#서버에-설치) [저기](%EA%B0%80.md#%EB%82%98) [밖](https://example.com/a.md#b) [그냥](LICENSE#x)');
  assert.match(html, /<button type="button" class="mdlink" title="제목으로 가기: 서버에-설치">여기<\/button>/);
  assert.match(html, /<button type="button" class="mdlink" title="MD 리더로 열기: docs\/가\.md">저기<\/button>/);
  assert.match(html, /<a[^>]*href="https:\/\/example\.com\/a\.md#b"/);
  assert.match(html, /<span title="LICENSE">그냥<\/span>/);

  let state;
  const Spy = () => { state = md.useMdFiles(); return null; };
  const wanted = () => { renderToStaticMarkup(createElement(Spy)); return state.wanted; };
  disk['docs/가.md'] = '# 가\n## 나';
  await md.openServerMd(1, 'docs/가.md', '%EB%82%98');
  assert.deepEqual(wanted(), { id: 'server:1:docs/가.md', heading: '%EB%82%98' });
  assert.deepEqual(seen.went, ['/md']);
  md.arrived();
  assert.equal(wanted(), null, '한 번 옮겨 가면 잊는다');
  await md.openServerMd(1, 'docs/가.md');
  assert.equal(wanted(), null);
});

test('제목으로 옮길 때 본문만 움직이고 초점이 따라간다', () => {
  const calls = [];
  const heading = (top) => ({ getBoundingClientRect: () => ({ top }), focus: (options) => calls.push(['focus', top, options]) });
  const all = [heading(100), heading(900)];
  const box = { scrollTop: 50, getBoundingClientRect: () => ({ top: 60 }), querySelectorAll: () => all, scrollTo: (to) => calls.push(['scroll', to]) };
  page.showHeading(box, 1);
  assert.deepEqual(calls, [['scroll', { top: 878 }], ['focus', 900, { preventScroll: true }]]);
  assert.equal(all[1].tabIndex, -1);
  page.showHeading(box, 5);
  assert.equal(calls.length, 2, '그려지지 않은 제목이면 그대로 둔다');
});

// ── 다시 읽기 ──
test('다시 읽기: 새로고침하면 보던 문서를 원본에서 다시 읽고, 그동안 앞서 읽은 글을 보인다', async () => {
  disk = { 'a.md': '가 옛글', 'b.md': '나 옛글' };
  await md.openServerMd(1, 'a.md'); await quiet();
  await md.openServerMd(1, 'b.md');
  await md.pickMd('server:1:a.md'); // 나중에 연 것은 b 지만 보던 것은 a 다
  disk['a.md'] = '가 새글';
  await reload();
  hold['a.md'] = gate(); seen.asked.length = 0;
  const opening = md.openMdReader(); await quiet();
  assert.match(screen().text, /가 옛글/);
  hold['a.md'].open(); await opening;
  const { text, labels } = screen();
  assert.match(text, /가 새글/); assert.doesNotMatch(text, /옛글|읽지 못했습니다/);
  assert.ok(labels.includes('다시 읽기'));
  assert.equal(seen.asked.length, 1, '보던 문서만 읽는다');
  assert.equal(saved.get('server:1:a.md').text, '가 새글', '다음에 못 읽을 때 보일 글도 새것이다');
});

test('다시 읽기: 원본을 못 읽으면 앞서 읽은 글과 까닭을 함께 보이고, 다시 읽으면 까닭이 사라진다', async () => {
  disk = { 'a.md': '가 옛글' };
  await md.openServerMd(1, 'a.md');
  disk = {}; await reload(); await md.openMdReader();
  assert.match(screen().text, /원본을 읽지 못했습니다: 파일이 없습니다: a\.md[^]*마지막으로 읽은 내용[^]*가 옛글/);
  await reload(); await md.openServerMd(1, './docs/../a.md'); // 답변에서 눌러 열어도 같다
  assert.match(screen().text, /파일이 없습니다[^]*가 옛글/);
  await md.openServerMd(1, '읽은 적 없는.md');
  assert.match(seen.toasts.at(-1).text, /파일이 없습니다: 읽은 적 없는\.md/);
  globalThis.fetch = async () => { throw new TypeError('끊김'); };
  await md.openMdReader();
  assert.match(screen().text, /서버에 닿지 않습니다[^]*가 옛글/);
  globalThis.fetch = answer; disk = { 'a.md': '가 새글' };
  const now = screen();
  assert.equal(now.labels.filter((label) => label === '다시 읽기').length, 1);
  await now.press('다시 읽기');
  assert.match(screen().text, /가 새글/); assert.doesNotMatch(screen().text, /읽지 못했습니다/);
});

test('다시 읽기: PC 에서 연 파일은 허락이 없으면 묻지 않고 까닭과 단추를 보이고, 누르면 허락을 묻고 읽는다', async () => {
  let [right, choice, asked] = ['prompt', 'denied', 0];
  const handle = { queryPermission: async () => right, requestPermission: async () => { asked += 1; right = choice; return right; }, getFile: async () => ({ text: async () => '새글' }) };
  saved.set('h', { id: 'h', name: '메모.md', handle, text: '옛글', openedAt: 1, readAt: 1, problem: null });
  await md.openMdReader();
  assert.equal(asked, 0);
  assert.match(screen().text, /허락이 필요합니다\. 다시 읽기를 누르면[^]*옛글/);
  await screen().press('다시 읽기');
  assert.match(screen().text, /허락하지 않았습니다[^]*옛글/);
  choice = 'granted'; await screen().press('다시 읽기');
  assert.equal(asked, 2);
  assert.match(screen().text, /새글/); assert.doesNotMatch(screen().text, /읽지 못했습니다/);
  // 손잡이가 없는 브라우저에서 연 파일은 다시 열어야 한다
  saved.clear(); kept.clear(); saved.set('p', { id: 'p', name: '폰.md', text: '옛글', openedAt: 1, readAt: 1, problem: null });
  await reload(); await md.openMdReader();
  assert.match(screen().text, /다시 읽을 수 없습니다[^]*파일을 다시 열어 주세요[^]*옛글/);
  assert.ok(screen().labels.includes('파일 다시 열기'));
});

test('다시 읽기: 빠르게 바꿔 눌러도 늦게 온 답이 다른 문서나 새 내용을 덮지 않는다', async () => {
  disk = { 'a.md': '가 하나', 'b.md': '나 하나', 'c.md': '다 하나' };
  await md.openServerMd(1, 'a.md'); await md.openServerMd(1, 'b.md');
  // 목록에서: a 의 답이 늦는 사이 b 로 옮긴다
  hold['a.md'] = gate(); const slow = md.pickMd('server:1:a.md'); await md.pickMd('server:1:b.md');
  hold['a.md'].open(); await slow;
  assert.match(screen().text, /나 하나/); assert.doesNotMatch(screen().text, /가 하나/);
  // 같은 문서: 먼저 물은 답(옛글)이 나중에 온다
  const old = gate(); hold['b.md'] = old; const first = md.pickMd('server:1:b.md'); await quiet();
  hold = {}; disk['b.md'] = '나 둘'; await md.pickMd('server:1:b.md');
  old.open(); await first;
  assert.match(screen().text, /나 둘/);
  // 링크로: c 를 여는 사이 a 를 고르면 c 가 밀고 들어오지 않는다
  hold['c.md'] = gate(); const link = md.openServerMd(1, 'c.md'); await quiet(); await md.pickMd('server:1:a.md');
  hold['c.md'].open(); await link;
  assert.match(screen().text, /가 하나/);
  // 읽는 사이에 목록에서 뺀 것은 되살아나지 않는다
  hold['a.md'] = gate(); const gone = md.pickMd('server:1:a.md'); await quiet(); await md.removeMd('server:1:a.md');
  hold['a.md'].open(); await gone;
  assert.equal(saved.has('server:1:a.md'), false);
  assert.match(screen().text, /나 둘/);
});

// ── 그림 ──
test('그림: 프로젝트 안의 그림은 문서 폴더를 앞에 붙여 서버에 묻고 그림으로 그린다', () => {
  const html = draw('![첫 화면](img/%ED%99%94%EB%A9%B4%201.png?raw=true) 글 ![위](../logo.svg#a)');
  const urls = [...html.matchAll(/<img src="([^"]+)" alt="([^"]*)"/g)].map(([, src, alt]) => [new URL(src.replaceAll('&amp;', '&'), 'http://hub'), alt]);
  assert.deepEqual(urls.map(([url, alt]) => [url.pathname, url.searchParams.get('project'), url.searchParams.get('path'), alt]), [['/api/md/image', '1', 'docs/img/화면 1.png', '첫 화면'], ['/api/md/image', '1', 'docs/../logo.svg', '위']]);
  const at = (src, readAt = 7) => page.imageOf(src, { projectId: 1, dir: 'docs', readAt }).url;
  const pathOf = (src) => new URL(at(src), 'http://hub').searchParams.get('path');
  assert.equal(pathOf('C:/가게/a.png'), 'C:/가게/a.png', '절대 경로에는 폴더를 붙이지 않는다');
  assert.equal(pathOf('file:///C:/가게/a.png'), 'C:/가게/a.png');
  assert.equal(pathOf('file:///home/me/a.png'), '/home/me/a.png');
  assert.notEqual(at('a.png', 7), at('a.png', 8), '문서를 다시 읽으면 그림도 다시 받는다');
});

test('그림: 인터넷 그림과 다른 컴퓨터의 파일은 부르지 않고 대체 글과 까닭을 보인다', () => {
  for (const src of ['https://example.com/a.png', 'HTTP://example.com/a.png', '//example.com/a.png']) {
    const html = draw(`앞 ![배지](${src}) 뒤`);
    assert.doesNotMatch(html, /<img/);
    assert.match(words(html), /\[그림: 배지\] 인터넷 그림은 불러오지 않습니다 · 새 창에서 열기/);
    assert.match(html, /<a[^>]*href="(https:|HTTP:)\/\/example\.com\/a\.png"/);
  }
  assert.equal(draw('[![배지](https://example.com/a.png)](https://example.com)').match(/<a /g).length, 1, '링크 안의 그림에는 링크를 또 넣지 않는다');
  for (const src of ['\\\\server\\share\\a.png', '%5C%5Cserver%5Cshare%5Ca.png', '%2F%2Fserver/a.png', '/\\server/a.png', 'file://server/share/a.png', 'blob:https://example.com/1', 'ftp://example.com/a.png']) {
    const { url, why } = page.imageOf(src, { projectId: 1, dir: '', readAt: 7 });
    assert.equal(url, undefined, src); assert.ok(why, src);
  }
  assert.doesNotMatch(draw('![자료](data:image/png;base64,AAAA) <img src="https://example.com/a.png">'), /<img/);
});

test('그림: 프로젝트를 모르는 문서의 그림과 서버가 거절한 그림도 까닭을 보인다', async () => {
  const html = draw('![그림](a.png)', { projectId: null, dir: '' });
  assert.doesNotMatch(html, /<img/); assert.match(words(html), /\[그림: 그림\] 어느 프로젝트의 문서인지 알 수 없어/);
  const why = (make) => { globalThis.fetch = make; return page.whyNot('/x'); };
  assert.equal(await why(async () => Response.json({ error: '프로젝트 밖의 그림입니다' }, { status: 400 })), '프로젝트 밖의 그림입니다');
  assert.equal(await why(async () => new Response('깨진 답', { status: 500 })), '요청이 실패했습니다(500)');
  assert.equal(await why(async () => new Response('그림이 아님')), '그림으로 읽을 수 없는 파일입니다');
  assert.equal(await why(async () => { throw new TypeError('끊김'); }), '서버에 닿지 않습니다');
});

// ── 좁은 창의 목차 ──
test('좁은 창의 목차: 접혀 있다가 펴면 제목이 모두 나오고, 1250px 이하에서만 보인다', async () => {
  const headings = page.headingsOf(DOC);
  const bar = (more) => renderToStaticMarkup(createElement(page.ContentsBar, { headings, onPick: () => {}, ...more }));
  assert.match(bar(), /<button type="button" class="fold" aria-expanded="false">▸ 목차<\/button>/);
  assert.doesNotMatch(bar(), /<nav/);
  const open = bar({ isOpenAtFirst: true });
  assert.match(open, /aria-expanded="true"/);
  const labels = [...open.matchAll(/<button type="button" class="line"[^>]*><span class="t">(.*?)<\/span>/g)].map((match) => match[1]);
  assert.deepEqual(labels.slice(0, 5), ['PGAH', 'Claude Code 올리기', '서버에 설치', '8. 휴대폰에서 열기', '클로드 코드 웹에서 돌리기']);
  assert.equal(labels.length, headings.filter((item) => item.isTop).length);
  assert.equal(bar({ headings: headings.slice(0, 1) }), '', '제목이 하나면 목차가 없다');
  disk['a.md'] = DOC; await md.openServerMd(1, 'a.md');
  const { html } = screen();
  assert.match(html, /class="toc-bar"/); assert.match(html, /class="toc"/);
  const css = fs.readFileSync(path.join(ROOT, 'web', 'src', 'pages.css'), 'utf8');
  assert.match(css, /^\.toc-bar \{ display: none; \}\r?$/m);
  assert.match(css, /^@media \(max-width: 1250px\) \{.*\.toc \{ display: none; \} \.toc-bar \{ display: block;/m);
});

// ── 대화 답변 ──
const ANSWER = `# 큰 제목
## 서버에 설치
[제목](#서버에-설치) [문서](docs/a.md#나) [밖](https://example.com/x) [그냥](src/a.js#L3)

본문의 README.md 와 \`docs/b.md\` 와 \`npm start\`

![대체 글](img/a.png) 와 ![](b.png) 와 ![인터넷](https://example.com/c.png)

![홀로](d.png)`;
// 고치기 전의 Rich.jsx(커밋 655c78b)가 위의 글을 그린 것. 화면 부품의 모양 이름(class)은 뺐다
const BEFORE = '<div role="document"><h3 id="section" dir="ltr">큰 제목</h3><h4 id="section-1" dir="ltr">서버에 설치</h4>'
  + '<div role="paragraph" dir="ltr"><span title="">제목</span> <button type="button" class="mdlink" title="MD 리더로 열기: docs/a.md">문서</button> <a target="_blank" rel="noopener noreferrer" href="https://example.com/x"><span>밖</span><svg/><span>(opens in new tab)</span></a> <span title="src/a.js">그냥</span></div>'
  + '<div role="paragraph" dir="ltr">본문의 <button type="button" class="mdlink" title="MD 리더로 열기: README.md">README.md</button> 와 <button type="button" class="mdlink" title="MD 리더로 열기: docs/b.md"><code dir="ltr">docs/b.md</code></button> 와 <code dir="ltr">npm start</code></div>'
  + '<div role="paragraph" dir="ltr"><span class="small">[그림: 대체 글]</span> 와 <span class="small">[그림: b.png]</span> 와 <span class="small">[그림: 인터넷]</span></div><span class="small">[그림: 홀로]</span></div>';
test('대화 답변의 링크, 그림 자리 글, md 단추, 제목은 고치기 전과 똑같다', () => {
  const html = renderToStaticMarkup(createElement(rich.Base.Provider, { value: { projectId: 1, dir: '' } }, createElement(rich.Rich, null, ANSWER)));
  const bare = html.replace(/<span[^>]*><svg.*?<\/svg><\/span>/g, '<svg/>').replace(/ (?:class|style|data-[\w-]+)="[^"]*"/g, (all) => (/class="(?:mdlink|small)"/.test(all) ? all : ''));
  assert.equal(bare, BEFORE);
});
