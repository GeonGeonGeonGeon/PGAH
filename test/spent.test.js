// 총 진행시간: AI 실행이 돌던 시간만, 겹친 것은 한 번만 센다. 지금 시각은 자료에 들지 않는다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { done, job, makeHub } from './helpers.js';
import { complete, sendMessage } from '../server/core/control.js';
import { sumRuns } from '../server/core/spent.js';
import { assignmentDetail, issueView, listIssues, stateView } from '../server/core/view.js';

const runs = (...list) => list.map(([started_at, ended_at = null]) => ({ started_at, ended_at }));
const none = { ms: 0, since: null };

test('실행 구간을 합친다', () => {
  assert.deepEqual(sumRuns([]), none, '실행이 없음');
  assert.deepEqual(sumRuns(runs([10, 30])), { ms: 20, since: null });
  assert.deepEqual(sumRuns(runs([10, 30], [50, 60])), { ms: 30, since: null }, '사이에 기다린 시간은 뺀다');
  assert.deepEqual(sumRuns(runs([10, 30], [20, 40])), { ms: 30, since: null }, '겹친 시간은 한 번만');
  assert.deepEqual(sumRuns(runs([10, 90], [20, 30], [40, 50], [95, 100])), { ms: 85, since: null }, '긴 실행 안에 든 짧은 실행');
  assert.deepEqual(sumRuns(runs([10, 30], [30, 40])), { ms: 30, since: null }, '맞닿은 실행');
  assert.deepEqual(sumRuns(runs([10])), { ms: 0, since: 10 });
  assert.deepEqual(sumRuns(runs([10, 30], [50])), { ms: 20, since: 50 }, '도는 구간은 ms 에 넣지 않는다');
  assert.deepEqual(sumRuns(runs([5, 8], [10, 30], [20])), { ms: 3, since: 10 }, '도는 실행과 이어진 구간은 처음부터');
  assert.deepEqual(sumRuns(runs([10], [20, 30], [40, 50])), { ms: 0, since: 10 }, '먼저 시작한 실행이 아직 돈다');
  assert.deepEqual(sumRuns(runs([10], [20])), { ms: 0, since: 10 });
  assert.deepEqual(sumRuns(runs([10, 5], [20, 30])), { ms: 10, since: null }, 'PC 시계가 뒤로 가도 시간이 줄지 않는다');
});

// 응답의 네 자리를 한 번에 본다. 문제의 시간은 어디서나 같아야 한다
function look(h, id) {
  const view = issueView(h.hub, id);
  const listed = listIssues(h.hub).items.find((item) => item.id === id);
  assert.deepEqual(listed.spent, view.issue.spent);
  if (view.issue.status === 'open') assert.deepEqual(stateView(h.hub).issues.find((item) => item.id === id).spent, view.issue.spent);
  for (const item of view.assignments) assert.deepEqual(assignmentDetail(h.hub, item.id).spent, item.spent);
  return { issue: view.issue.spent, of: (assignment) => view.assignments.find((item) => item.id === assignment).spent };
}

test('문제와 배정의 시간: 하위를 합치고, 기다린 시간은 빼고, 끝나면 멈춘다', () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  const t0 = h.hub.now();
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.advance(1000);
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'])] });
  h.advance(500);
  const lead = h.child(root, '화면'); // 오너의 턴이 끝나기 전에 벌써 돈다
  const started = h.store.one('SELECT started_at FROM runs WHERE assignment_id = ?', lead).started_at;
  h.end(root);
  assert.deepEqual(look(h, id).issue, { ms: 0, since: t0 }, '겹쳐 이어진 구간은 처음부터다');
  assert.deepEqual(look(h, id).of(lead), { ms: 0, since: started });

  h.advance(1000);
  h.ok(lead, 'delegate', { assignments: [job('가', ['src/a']), job('나', ['src/b'])] });
  h.end(lead);
  const [a, b] = ['가', '나'].map((name) => h.child(lead, name));
  h.advance(2000);
  h.ok(a, 'report', done()); h.end(a);
  const half = look(h, id);
  assert.equal(half.of(a).since, null);
  assert.equal(half.of(b).ms, 0);
  assert.notEqual(half.of(b).since, null);
  assert.equal(half.of(lead).since, started, '담당은 하위가 도는 동안에도 늘어난다');

  h.advance(3000);
  h.ok(b, 'ask_up', { questions: [{ text: '무엇?', why: '애매', options: ['가', '나'] }] }); h.end(b);
  h.ok(lead, 'ask_up', { questions: [{ text: '무엇?', why: '애매', options: ['가', '나'] }] }); h.end(lead);
  h.ok(root, 'ask_user', { questions: [{ text: '무엇?', why: '애매', options: ['가', '나'] }] }); h.end(root);
  const waiting = look(h, id);
  const total = h.hub.now() - t0;
  assert.deepEqual(waiting.issue, { ms: total, since: null });
  assert.deepEqual(waiting.of(lead), { ms: h.hub.now() - started, since: null }, '둘이 함께 돈 시간은 한 번만');
  h.advance(3_600_000);
  assert.deepEqual(look(h, id).issue, waiting.issue, '답을 기다린 시간은 세지 않는다');

  sendMessage(h.hub, id, { text: '1. 가' });
  const again = h.hub.now();
  assert.deepEqual(look(h, id).issue, { ms: total, since: again });
  assert.deepEqual(look(h, id).of(lead), waiting.of(lead), '위만 돌면 담당의 시간은 그대로다');
});

test('바뀐 것이 없으면 시간이 흘러도 같은 자료다', () => {
  const h = makeHub({ stallIdleMs: Number.MAX_SAFE_INTEGER });
  const { id, root } = h.issue();
  const all = () => JSON.stringify([issueView(h.hub, id), assignmentDetail(h.hub, root), listIssues(h.hub), stateView(h.hub)]);
  const running = all();
  h.advance(60_000);
  assert.equal(all(), running, '도는 중');
  h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
  complete(h.hub, id);
  const closed = all();
  h.advance(60_000);
  assert.equal(all(), closed, '완료한 뒤');
  assert.deepEqual(look(h, id).issue, { ms: 60_000, since: null });
});

test('실행이 한 번도 없으면 0 이다', () => {
  const h = makeHub();
  h.runner.blocked = () => ({ hold: 'checking' });
  const { id, root } = h.issue();
  assert.equal(h.status(root), 'queued');
  assert.deepEqual(look(h, id).issue, none);
  assert.deepEqual(look(h, id).of(root), none);
});

test('늦게 알아챈 끝은 실제로 끝난 시각으로 적고, 시작보다 앞이거나 지금보다 뒤로는 적지 않는다', () => {
  for (const [at, ms] of [[2000, 2000], [-5000, 0], [99_000_000, 50_000], [undefined, 50_000]]) {
    const h = makeHub();
    const { id, root } = h.issue();
    const t0 = h.hub.now();
    h.ok(root, 'report', { result: 'done', summary: '끝' });
    h.advance(50_000);
    h.end(root, { endedAt: at === undefined ? undefined : t0 + at });
    assert.deepEqual(look(h, id).issue, { ms, since: null });
  }
});

test('합쳐진 문제의 실행은 그 문제에 남고, 합친 쪽의 시간에는 들지 않는다', () => {
  const h = makeHub();
  const first = h.issue('하나');
  h.advance(1000);
  h.ok(first.root, 'report', { result: 'done', summary: '끝' }); h.end(first.root);
  const second = h.issue('둘');
  h.advance(700);
  h.ok(second.root, 'save_issue', { sameAs: first.id });
  const moved = h.hub.now(); // 합친 쪽의 오너가 말을 받아 다시 돈다
  h.advance(300);
  h.end(second.root);
  assert.deepEqual(issueView(h.hub, second.id).issue.spent, { ms: 1000, since: null });
  assert.deepEqual(look(h, first.id).issue, { ms: 1000, since: moved });
});

test('배정이 많아져도 실행을 읽는 질의는 문제마다 한 번이다', () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'])] }); h.end(root);
  const lead = h.child(root, '화면');
  h.ok(lead, 'delegate', { assignments: ['a', 'b', 'c', 'd'].map((name) => job(name, [`src/${name}`])) });
  const { all } = h.store;
  let count = 0;
  h.store.all = function counted(sql, ...params) { if (/started_at, ended_at FROM runs/.test(sql)) count += 1; return all.call(this, sql, ...params); };
  assert.equal(issueView(h.hub, id).assignments.length, 6);
  assert.equal(count, 1);
});
