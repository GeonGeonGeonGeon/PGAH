// 쓴 금액: 문제는 모든 실행의 합, 배정은 자기와 하위의 합이다. 실행마다의 몫만 더하고, 금액을 모르는 실행은 따로 센다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { job, makeHub } from './helpers.js';
import { assignmentDetail, issueView, listIssues, stateView } from '../server/core/view.js';

const none = { cost: 0, unpriced: 0 };
const TOKENS = { input: 10, cached: 0, output: 2 };

function team() {
  const h = makeHub();
  h.agent('화면', ['src']);
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'])] }); h.end(root);
  const lead = h.child(root, '화면');
  h.ok(lead, 'delegate', { assignments: [job('가', ['src/a']), job('나', ['src/b'])] }); h.end(lead);
  return { h, id, root, lead, a: h.child(lead, '가'), b: h.child(lead, '나') };
}

let made = 0;
// 끝난 실행 하나를 적는다. 이미 도는 실행은 금액도 토큰도 없어 합에 들지 않는다
const used = (h, id, assignment, more) => h.store.insert('runs', { issue_id: id, assignment_id: assignment, token: `p${made += 1}`, provider: 'claude', model: 'm', status: 'ended', started_at: h.hub.now(), ended_at: h.hub.now(), tokens: TOKENS, ...more });

// 응답의 네 자리를 한 번에 본다. 문제의 금액은 목록·상태에서, 배정의 금액은 자세히에서도 같아야 한다
function look(h, id) {
  const view = issueView(h.hub, id);
  for (const list of [listIssues(h.hub).items, stateView(h.hub).issues]) assert.deepEqual(list.find((item) => item.id === id).paid, view.issue.paid);
  for (const item of view.assignments) assert.deepEqual(assignmentDetail(h.hub, item.id).paid, item.paid);
  return { issue: view.issue.paid, of: (assignment) => view.assignments.find((item) => item.id === assignment).paid };
}

test('끝난 실행이 없으면 { cost: 0, unpriced: 0 } 이다', () => {
  const { h, id, root, a } = team();
  const seen = look(h, id);
  assert.deepEqual([seen.issue, seen.of(root), seen.of(a)], [none, none, none]);
});

test('여러 실행과 하위 배정, 금액을 모르는 실행을 배정마다 합친다', () => {
  const { h, id, root, lead, a, b } = team();
  used(h, id, root, { cost: 1, cost_total: 100 });
  used(h, id, lead, { cost: 2, cost_total: 100 });
  used(h, id, lead, { cost: 4, cost_total: 104 });
  used(h, id, a, { cost: 0.5, tokens: null }); // 토큰 기록이 없어도 금액은 쓴 것이다
  used(h, id, a, { cost: 0 }); // 0달러로 알려 준 것은 모르는 것이 아니다
  used(h, id, a, { tokens: null }); // 시작하자마자 죽음
  used(h, id, b, { provider: 'codex' });
  used(h, id, b, { provider: 'codex' });
  const other = h.issue('다른 문제');
  used(h, other.id, other.root, { cost: 64 });

  const seen = look(h, id);
  assert.deepEqual(seen.of(a), { cost: 0.5, unpriced: 0 });
  assert.deepEqual(seen.of(b), { cost: 0, unpriced: 2 }, '금액을 모르는 실행만 있음');
  assert.deepEqual(seen.of(lead), { cost: 6.5, unpriced: 2 }, '자기와 하위의 합');
  assert.deepEqual(seen.of(root), { cost: 7.5, unpriced: 2 });
  const { cost, unpriced } = h.store.one('SELECT sum(cost) AS cost, sum(cost IS NULL AND tokens_json IS NOT NULL) AS unpriced FROM runs WHERE issue_id = ?', id);
  assert.deepEqual(seen.issue, { cost, unpriced }, 'runs 표와 같다');
  assert.deepEqual(seen.issue, seen.of(root));
  assert.deepEqual(look(h, other.id).issue, { cost: 64, unpriced: 0 });
});

test('이어 간 대화는 누적 금액이 아니라 늘어난 만큼만 더한다', () => {
  const { h, id, lead, a } = team();
  const result = (cost) => [{ kind: 'result', isError: false, text: '', cost, tokensCumulative: false, tokens: TOKENS }];
  const ask = { questions: [{ text: '무엇?', why: '애매', options: ['가', '나'] }] };
  const totals = [1, 1.5, 3.5];
  for (const [index, total] of totals.entries()) {
    h.events(a, result(total));
    assert.deepEqual(look(h, id).of(a), { cost: total, unpriced: 0 }, `${index + 1}번째 실행`);
    if (index === totals.length - 1) break;
    h.ok(a, 'ask_up', ask); h.end(a);
    const question = h.store.one("SELECT id FROM questions WHERE from_id = ? AND status = 'open'", a).id;
    h.ok(lead, 'answer', { id: `Q${question}`, answer: '가', basis: 'R1' }); h.end(lead);
  }
  const saved = h.store.all('SELECT cost, cost_total FROM runs WHERE assignment_id = ? ORDER BY id', a);
  assert.deepEqual(saved.map((run) => [run.cost, run.cost_total]), [[1, 1], [0.5, 1.5], [2, 3.5]], '정말 이어 간 대화다');
  assert.deepEqual(look(h, id).of(lead), { cost: 3.5, unpriced: 0 });
  assert.deepEqual(look(h, id).issue, { cost: 3.5, unpriced: 0 });
});
