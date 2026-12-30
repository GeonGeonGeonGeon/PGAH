// 답하거나 완료한 뒤 보던 문제에 머무는지 본다. 브라우저 없이 주소와 서버의 답만 흉내 내고 화면 쪽 코드는 진짜를 쓴다. 토큰도 프로세스도 쓰지 않는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { beforeEach, test } from 'node:test';

const server = { todos: [], issues: [], fails: false, gate: null };
const events = new EventTarget();
let hash = '';
globalThis.location = { get hash() { return hash; }, set hash(value) { const next = value.startsWith('#') ? value : `#${value}`; if (next === hash) return; hash = next; visits.push(next); events.dispatchEvent(new Event('hashchange')); } };
globalThis.addEventListener = (...args) => events.addEventListener(...args);
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.fetch = async (url, { method } = {}) => {
  if (method !== 'POST') return Response.json({ todos: server.todos, issues: server.issues });
  await server.gate;
  if (server.fails) return Response.json({ error: '안 됩니다' }, { status: 409 });
  server.todos = server.after;
  return Response.json({ ok: true });
};
const visits = [];
const { call } = await import('../web/src/api.js');
const { act } = await import('../web/src/store.js');
const { readStored, writeStored } = await import('../web/src/stored.js');
const { toasts } = await import('../web/src/toasts.js');
const { WANT, nextTodo, openTodo, settle, stepRunning } = await import('../web/src/todos.js');

const todo = (issueId, key) => ({ issueId, key });
const mine = todo(1, 'questions:1');
const left = todo(1, 'approval:2');
const other = todo(2, 'approval:3');
const answer = () => settle(1, () => call('/issues/1/answers', {}));

// 문제 1 을 보고 있고, 답하면 after 만 남는다
async function look({ before = [mine], after = [], at = '#/issue/1' } = {}) {
  Object.assign(server, { todos: before, after, issues: [], fails: false, gate: null });
  await act(() => true);
  location.hash = at;
  writeStored(WANT, null);
  visits.length = 0;
}
beforeEach(() => look());

test('다른 문제에만 답할 것이 남았으면 보던 문제에 머물고 초점도 옮기지 않는다', async () => {
  await look({ before: [other, mine], after: [other] });
  assert.equal(await answer(), true);
  assert.deepEqual([location.hash, visits, readStored(WANT, null)], ['#/issue/1', [], null]);
});

test('답할 것이 하나도 없어도 홈으로 가지 않는다', async () => {
  assert.equal(await answer(), true);
  assert.deepEqual([location.hash, visits, readStored(WANT, null)], ['#/issue/1', [], null]);
});

test('같은 문제에 답할 카드가 남았으면 다른 문제 것이 앞에 있어도 그 카드로 초점이 간다', async () => {
  await look({ before: [other, mine, left], after: [other, left] });
  assert.equal(await answer(), true);
  assert.deepEqual([location.hash, visits, readStored(WANT, null)], ['#/issue/1', [], { issueId: 1, key: left.key }]);
});

test('서버의 답을 기다리는 사이 다른 화면으로 갔으면 끌고 오지 않는다', async () => {
  for (const place of ['#/', '#/issue/2', '#/issue/1/changes', '#/settings']) {
    await look({ before: [mine, left, other], after: [left, other] });
    let open;
    server.gate = new Promise((resolve) => { open = resolve; });
    const waiting = answer();
    location.hash = place;
    open();
    assert.equal(await waiting, true);
    assert.deepEqual([location.hash, visits, readStored(WANT, null)], [place, [place], null], place);
  }
});

test('실패하면 false 를 주고 알리며 화면은 그대로다', async () => {
  await look({ before: [mine, left, other] });
  server.fails = true;
  assert.equal(await answer(), false);
  assert.deepEqual([location.hash, visits, readStored(WANT, null)], ['#/issue/1', [], null]);
  assert.equal(toasts.get().at(-1).text, '안 됩니다');
});

test("직접 누르는 '다음 답할 것' 과 알림·홈의 열기는 그 문제로 옮겨 간다", async () => {
  const third = todo(3, 'done:3');
  await look({ before: [mine, other, third], after: [other, third] });
  await answer();
  nextTodo();
  assert.deepEqual([location.hash, readStored(WANT, null)], ['#/issue/2', { issueId: 2, key: other.key }]);
  nextTodo();
  assert.equal(location.hash, '#/issue/3');
  nextTodo();
  assert.equal(location.hash, '#/issue/2', '끝까지 가면 처음으로 돌아온다');
  openTodo(third);
  assert.deepEqual([location.hash, readStored(WANT, null)], ['#/issue/3', { issueId: 3, key: third.key }]);
});

test("직접 누르는 '다음 진행 중 문제' 도 그대로다", async () => {
  await look();
  server.issues = [{ id: 1, mark: 'run' }, { id: 4, mark: 'run' }, { id: 5, mark: 'stop' }];
  await act(() => true);
  stepRunning(1);
  assert.equal(location.hash, '#/issue/4');
});

// 부르는 쪽이 따로 화면을 옮기면 위의 시험으로는 드러나지 않는다
test('카드와 완료는 settle 로만 처리하고 스스로 홈이나 다른 문제로 옮기지 않는다', () => {
  const read = (name) => fs.readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
  for (const name of ['Cards.jsx', 'MemoryCards.jsx', 'Issue.jsx']) {
    const code = read(name);
    assert.match(code, /settle\(/, name);
    assert.doesNotMatch(code, /openTodo|nextTodo|go\('\/'\)|home: true/, name);
  }
});
