// 헛돌기 카드. 브라우저 없이 카드를 그려 단추와 글 칸이 받은 값을 모으고, 눌렀을 때 서버로 갈 요청을 본다. 저장과 보내기는 진짜 코드를 쓴다. 토큰도 프로세스도 쓰지 않는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const saved = new Map(); // 브라우저에 남는 값
const server = { sent: [], fails: false, during: null };
const real = globalThis.fetch;
const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
let vite;
let page;
let parts;

const FAKES = {
  '@astryxdesign/core/Button': 'export const Button = (props) => { globalThis.steerParts.push(props); return null; };',
  '@astryxdesign/core/TextArea': 'export const TextArea = (props) => { globalThis.steerParts.push({ ...props, isField: true }); return null; };',
  // 이 카드가 쓰지 않는 것은 비워 둔다. 진짜를 읽으면 시험마다 수백 개 파일을 다시 읽어 몇 분이 걸린다
  '@astryxdesign/core/Selector': 'export const Selector = () => null;',
  '@astryxdesign/core/TextInput': 'export const TextInput = () => null;',
  './ModelPicker.jsx': 'export const ModelSelect = () => null;',
  './Rich.jsx': 'export const Rich = () => null;',
  // 브라우저 없이 그릴 때는 useSyncExternalStore 를 쓸 수 없어 읽는 방법만 바꾼다
  './stored.js': `import { readStored, writeStored } from '/src/stored.js'; export { readStored, writeStored };
    export const useStored = (key, fallback) => [readStored(key, fallback), (next) => writeStored(key, typeof next === 'function' ? next(readStored(key, fallback)) : next)];`,
};

before(async () => {
  globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: (key) => saved.delete(key) };
  globalThis.location = { hash: '#/issue/1' };
  globalThis.addEventListener = () => {};
  globalThis.fetch = async (url, { method, body } = {}) => {
    if (method !== 'POST') return Response.json({ todos: [], issues: [] });
    server.sent.push([url, JSON.parse(body)]);
    server.during?.();
    return server.fails ? Response.json({ error: '안 됩니다' }, { status: 409 }) : Response.json({ ok: true });
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in FAKES ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? FAKES[id.slice(6, -3)] : null) };
  const root = path.join(import.meta.dirname, '..', 'web');
  vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
}, { timeout: 60_000 });
after(async () => { globalThis.fetch = real; delete globalThis.steerParts; delete globalThis.localStorage; delete globalThis.location; delete globalThis.addEventListener; await vite?.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

// 새로고침: 화면의 코드를 처음부터 다시 읽는다. 브라우저에 저장한 것만 남는다
async function reload() { vite.moduleGraph.invalidateAll(); page = await vite.ssrLoadModule('/src/Cards.jsx'); }
beforeEach(async () => { saved.clear(); Object.assign(server, { sent: [], fails: false, during: null }); await reload(); });

function draw({ kind = 'repeat', assignmentId = 7 } = {}) {
  parts = []; globalThis.steerParts = parts;
  const todo = { key: `stall:3:${kind}`, kind: 'stall', text: '화면 · 같은 오류가 3번 나옴: a · b', assignmentId };
  const html = renderToStaticMarkup(createElement(page.Cards, { view: { issue: { id: 1, projectId: 1 }, approvals: [], questions: [], todos: [todo], assignments: [] } }));
  return { html, labels: parts.filter((item) => !item.isField).map((item) => item.label), field: parts.find((item) => item.isField) };
}
const button = (label) => parts.find((item) => item.label === label);
const press = (label) => button(label).onClick();
const settled = () => new Promise((resolve) => { setTimeout(resolve, 50); });
function write(text) { if (!draw().field) press('방향 적어 보내기'); draw().field.onChange(text); return draw(); }

test('중단과 그대로 두기 옆에 방향 적어 보내기가 있고, 보내도 일이 이어진다고 알린다', async () => {
  const { html, labels, field } = draw();
  assert.deepEqual(labels, ['방향 적어 보내기', '화면만 중단', '그대로 두기']);
  assert.equal(field, undefined);
  assert.match(html, /같은 오류가 3번 나옴: a · b/);
  assert.match(html, /일을 중단하지 않고, 그 말을 듣고 이어서 합니다/);
  await press('화면만 중단');
  await press('그대로 두기');
  assert.deepEqual(server.sent, [['/api/assignments/7/stop', {}], ['/api/assignments/7/keep', {}]]);
});

test('적은 방향을 그 배정으로 보내고, 보낸 뒤에는 칸을 비운다', async () => {
  const { labels, field, html } = write('  설정 파일부터 봐 줘\n');
  assert.deepEqual(labels, ['방향 보내기', '닫기']);
  assert.equal(field.hasAutoFocus, true);
  assert.match(html, /일을 중단하지 않고/);
  press('방향 보내기');
  await settled();
  assert.deepEqual(server.sent, [['/api/assignments/7/steer', { text: '설정 파일부터 봐 줘' }]]);
  assert.deepEqual(draw().labels, ['방향 적어 보내기', '화면만 중단', '그대로 두기']);
  assert.equal(saved.size, 0);
});

test('빈 글은 단추로도 Enter 로도 보내지 못한다', async () => {
  const enter = (more) => ({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault() {}, ...more });
  for (const text of ['', ' \n ']) {
    const { field } = write(text);
    assert.equal(button('방향 보내기').isDisabled, true);
    press('방향 보내기');
    field.onKeyDown(enter());
  }
  await settled();
  assert.deepEqual(server.sent, []);
  const { field } = write('이렇게 해 봐');
  assert.equal(button('방향 보내기').isDisabled, false);
  field.onKeyDown(enter({ shiftKey: true }));
  field.onKeyDown(enter({ nativeEvent: { isComposing: true } }));
  await settled();
  assert.deepEqual(server.sent, [], '줄 바꾸기와 한글을 맞추는 중의 Enter 는 보내지 않는다');
  field.onKeyDown(enter());
  await settled();
  assert.deepEqual(server.sent, [['/api/assignments/7/steer', { text: '이렇게 해 봐' }]]);
});

test('보내다 실패하면 적은 글과 칸이 그대로 남는다', async () => {
  write('이렇게 해 봐');
  server.fails = true;
  press('방향 보내기');
  await settled();
  assert.equal(server.sent.length, 1);
  assert.equal(draw().field.value, '이렇게 해 봐');
  assert.equal(button('방향 보내기').isDisabled, false);
});

test('보내는 사이 더 적은 글은 지우지 않는다', async () => {
  const { field } = write('이렇게 해 봐');
  server.during = () => field.onChange('이렇게 해 봐. 그리고');
  press('방향 보내기');
  await settled();
  assert.equal(draw().field.value, '이렇게 해 봐. 그리고');
});

test('적던 글은 새로고침, 헛도는 까닭이 바뀐 새 카드, 닫기 뒤에도 남고 다른 배정의 카드에는 보이지 않는다', async () => {
  write('이렇게 해 봐');
  await reload();
  const { field } = draw();
  assert.equal(field.value, '이렇게 해 봐');
  assert.equal(field.hasAutoFocus, false, '새로고침한 것만으로 초점을 가져가지 않는다');
  assert.equal(draw({ kind: 'error' }).field.value, '이렇게 해 봐');
  assert.equal(draw({ assignmentId: 8 }).field, undefined);
  draw();
  press('닫기');
  assert.deepEqual(draw().labels, ['방향 적어 보내기', '화면만 중단', '그대로 두기']);
  press('방향 적어 보내기');
  assert.equal(draw().field.value, '이렇게 해 봐');
});
