// 정한 금액: 처음에는 꺼져 있고, 넘었을 때만 전체 상태에 나오며, AI 의 일을 멈추거나 시작을 막지 않는다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { done, job, makeHub } from './helpers.js';
import { uiRoutes } from '../server/api/ui.js';
import { stateView } from '../server/core/view.js';

const at = (...parts) => new Date(...parts).getTime();
const NOW = at(2026, 11, 30, 14, 30); // 수요일
const [TODAY, MONDAY] = [at(2026, 11, 30), at(2026, 11, 28)];

function setup() {
  const h = makeHub();
  h.time = NOW;
  h.hub.now = () => h.time;
  const { id, root } = h.issue();
  let made = 0;
  h.used = (ended_at, more = {}) => h.store.insert('runs', { issue_id: id, assignment_id: root, token: `b${made += 1}`, provider: 'claude', model: 'm', status: 'ended', started_at: ended_at, ended_at, tokens: { input: 1_000_000, cached: 0, output: 0 }, ...more });
  const route = (method) => uiRoutes(h.hub).find((item) => item.method === method && item.pattern.test('/api/usage/budget'));
  h.read = () => route('GET').handle({});
  h.save = (body) => route('POST').handle({ body });
  h.over = () => stateView(h.hub).overBudget;
  return { h, id, root };
}
const result = (cost) => [{ kind: 'result', isError: false, text: '', cost, tokensCumulative: false, tokens: { input: 1, cached: 0, output: 1 } }];

test('처음에는 꺼져 있고, 아무리 써도 상태에 나오지 않는다', () => {
  const { h } = setup();
  h.used(NOW, { cost: 1000 });
  assert.deepEqual(h.read(), { unit: 'day', amount: null, start: TODAY, spent: { cost: 1000, unpriced: 0 } });
  assert.equal('overBudget' in stateView(h.hub), false);
});

test('정한 금액을 넘었을 때만 나온다. 추정 금액도 더해서 보고, 쓴 금액은 상태에 넣지 않는다', () => {
  const { h } = setup();
  h.used(TODAY - 1, { cost: 100 }); // 어제 쓴 것은 오늘에 들지 않는다
  h.used(NOW, { cost: 1 });
  assert.deepEqual(h.save({ unit: 'day', amount: 2 }), { unit: 'day', amount: 2, start: TODAY, spent: { cost: 1, unpriced: 0 } });
  h.used(NOW, { provider: 'codex', model: 'gpt-6.1-terra' }); // 추정 1달러. 꼭 맞으면 넘은 것이 아니다
  h.used(NOW, { provider: 'codex', model: '모르는 모델' });
  assert.equal(h.over(), undefined);
  h.used(NOW, { cost: 0.01 });
  assert.deepEqual(h.over(), { unit: 'day', amount: 2, start: TODAY });
  assert.deepEqual(h.read().spent, { cost: 1.01, unpriced: 1, estimated: 1 });
  const before = JSON.stringify(h.over());
  h.used(NOW, { cost: 5 });
  assert.equal(JSON.stringify(h.over()), before, '더 써도 값이 달라지지 않는다');
});

test('소수를 더하며 생긴 끝자리 차이로는 넘었다고 하지 않는다', () => {
  const { h } = setup();
  h.used(NOW, { cost: 0.1 }); h.used(NOW, { cost: 0.2 });
  h.save({ unit: 'day', amount: 0.3 });
  assert.equal(h.over(), undefined);
});

test('한 주는 월요일부터 센다. 기간이 바뀌면 새로 세어 start 가 달라진다', () => {
  const { h } = setup();
  h.used(MONDAY - 1, { cost: 50 }); h.used(MONDAY, { cost: 3 }); h.used(NOW, { cost: 3 });
  h.save({ unit: 'week', amount: 5 });
  assert.deepEqual([h.read().spent.cost, h.over()], [6, { unit: 'week', amount: 5, start: MONDAY }]);
  h.save({ unit: 'day', amount: 2 });
  assert.equal(h.over().start, TODAY);
  h.time = at(2026, 11, 31, 0, 0, 1);
  assert.equal(h.over(), undefined);
  h.used(h.time, { cost: 9 });
  assert.equal(h.over().start, at(2026, 11, 31));
});

test('끄면 사라지고, 다시 켤 때 쓰게 단위는 남는다', () => {
  const { h } = setup();
  h.used(NOW, { cost: 9 });
  h.save({ unit: 'week', amount: 5 });
  assert.ok(h.over());
  assert.deepEqual(h.save({ unit: 'week', amount: null }), { unit: 'week', amount: null, start: MONDAY, spent: { cost: 9, unpriced: 0 } });
  assert.equal(h.over(), undefined);
});

test('잘못된 값은 쉬운 말로 거부하고 앞의 값을 지킨다', () => {
  const { h } = setup();
  h.save({ unit: 'day', amount: 5 });
  for (const amount of [0, -1, '5', '', NaN, Infinity, undefined, true, [5]]) assert.throws(() => h.save({ unit: 'day', amount }), /0보다 큰 숫자/, String(amount));
  for (const unit of ['month', undefined, null, 'toString', ['day']]) assert.throws(() => h.save({ unit, amount: 5 }), /하루와 한 주/, String(unit));
  assert.deepEqual([h.read().unit, h.read().amount], ['day', 5]);
});

test('저장하거나 실행이 끝나 금액이 늘면 열린 화면에 알린다', () => {
  const { h, root } = setup();
  let told = 0;
  h.hub.on('change', () => { told += 1; });
  h.save({ unit: 'day', amount: 1 });
  assert.ok(told > 0, '저장');
  assert.equal(h.over(), undefined);
  told = 0;
  h.events(root, result(3));
  assert.ok(told > 0, '금액이 늘어남');
  assert.ok(h.over());
  told = 0;
  h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
  assert.ok(told > 0, '실행이 끝남');
});

test('자정을 넘겨 끝난 실행의 금액은 끝난 때 새 기간에 들고, 그때 화면에 알린다', () => {
  const { h, root } = setup();
  h.save({ unit: 'day', amount: 1 });
  h.time = at(2026, 11, 31, 0, 0, 5);
  h.events(root, result(3));
  let told = 0;
  h.hub.on('change', () => { told += 1; });
  h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
  assert.ok(told > 0);
  assert.deepEqual(h.over(), { unit: 'day', amount: 1, start: at(2026, 11, 31) });
});

test('넘어도 도는 일을 멈추지 않고, 새 일과 맡긴 일을 그대로 시작한다', () => {
  const { h, root } = setup();
  h.agent('화면', ['src']);
  h.used(NOW, { cost: 100 });
  h.save({ unit: 'day', amount: 1 });
  assert.ok(h.over());
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'])] }); h.end(root);
  const lead = h.child(root, '화면');
  assert.equal(h.status(lead), 'running');
  h.ok(lead, 'report', done()); h.end(lead);
  assert.equal(h.status(lead), 'reported');
  assert.equal(h.status(root), 'running');
  assert.equal(h.status(h.issue('새 일').root), 'running');
  assert.deepEqual(h.runner.stopped, []);
});
