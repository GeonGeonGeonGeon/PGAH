// 사용 금액 실험: 경계, 빈 값, 금액을 모르는 실행, 끝나지 않은 실행, 누적 금액의 이상한 순서. 넣은 기록은 따로 더해 화면용 자료와 견준다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeHub } from './helpers.js';
import { onEvents } from '../server/core/runs.js';
import { usageView } from '../server/core/usage.js';

const at = (...parts) => new Date(...parts).getTime();
const NOW = at(2026, 11, 28, 0, 0, 5); // 월요일이 된 지 5초. 하루와 주가 함께 바뀐 바로 뒤다
const TODAY = at(2026, 11, 28);
const TOKENS = { input: 10, cached: 4, output: 2 };

function setup(now = NOW) {
  const h = makeHub();
  const { id, root } = h.issue();
  h.hub.now = () => now;
  let made = 0;
  h.used = (ended_at, more = {}) => h.store.insert('runs', { issue_id: id, assignment_id: root, token: `u${made += 1}`, provider: 'claude', model: 'm', status: 'ended', started_at: ended_at, ended_at, tokens: TOKENS, ...more });
  h.tidied = (created_at, cost, more = {}) => h.store.insert('tidies', { agent_id: h.store.insert('agents', { project_id: h.project, name: `정리${made += 1}`, area: '곳', created_at }), issue_id: id, status: 'applied', created_at, cost, ...more });
  h.items = (unit) => usageView(h.hub, unit).items;
  h.sum = (unit, key = 'cost') => h.items(unit).reduce((sum, item) => sum + item[key], 0);
  // 한 대화를 이어 가며 CLI 가 알린 누적 금액을 차례로 넣는다. undefined 는 결과 없이 멈춘 실행이다
  h.talk = (totals, session = 'talk') => totals.map((cost) => {
    const run = h.used(now, { session_id: session, tokens: null });
    if (cost !== undefined) onEvents(h.hub, run, [{ kind: 'result', isError: cost === 0, text: '', cost, tokensCumulative: false, tokens: TOKENS }], 0);
    return h.store.get('runs', run).cost;
  });
  return h;
}
const near = (now, want, what) => assert.ok(Math.abs(now - want) < 1e-9, `${what ?? ''} ${now} ≠ ${want}`);

test('월요일 자정 바로 앞은 어제이자 지난주, 자정부터는 오늘이자 이번 주다. 앞날의 기록은 넣지 않는다', () => {
  const h = setup();
  h.used(TODAY - 1, { cost: 1 }); h.used(TODAY, { cost: 2 }); h.tidied(TODAY - 1, 4); h.tidied(TODAY, 8);
  h.used(at(2026, 11, 29) - 1, { cost: 16 }); h.used(at(2026, 11, 29), { cost: 32 }); h.used(at(2027, 0, 4), { cost: 64 });
  assert.deepEqual(h.items('day').slice(-2).map(({ start, cost }) => [start, cost]), [[at(2026, 11, 27), 5], [TODAY, 26]]);
  assert.deepEqual(h.items('week').slice(-2).map(({ start, cost }) => [start, cost]), [[at(2026, 11, 21), 5], [TODAY, 58]]); // 29일은 이번 주 안이다
});

test('해가 바뀌는 주도 월요일로 묶인다', () => {
  const h = setup(at(2027, 0, 1, 12));
  h.used(at(2026, 11, 31, 23, 59, 59, 999), { cost: 1 }); h.used(at(2027, 0, 1), { cost: 2 });
  assert.deepEqual(h.items('day').slice(-2).map((item) => item.cost), [1, 2]);
  assert.deepEqual([h.items('week').at(-1).start, h.items('week').at(-1).cost], [TODAY, 3]);
});

test('자정을 넘긴 실행은 끝난 날에 한 번만 들고, 끝나지 않은 실행은 금액도 횟수도 지어내지 않는다', () => {
  const h = setup();
  h.used(TODAY + 1, { started_at: TODAY - 3600_000, cost: 3 });
  h.used(null, { started_at: TODAY - 1, status: 'running', tokens: null });
  h.used(null, { started_at: TODAY, status: 'starting', tokens: null });
  assert.deepEqual(h.items('day').slice(-2).map(({ cost, runs, unpriced }) => [cost, runs, unpriced]), [[0, 0, 0], [3, 1, 0]]);
});

test('금액만, 토큰만, 둘 다, 둘 다 없음, 0달러를 섞어도 모르는 것만 센다', () => {
  const h = setup();
  h.used(NOW, { cost: 0.5, tokens: null }); h.used(NOW, { provider: 'codex' }); h.used(NOW, { cost: 0.25 }); h.used(NOW, { tokens: null }); h.used(NOW, { cost: 0 });
  h.used(NOW, { provider: 'codex', tokens: {} });
  const { cost, runs, unpriced } = h.items('day').at(-1);
  assert.deepEqual({ cost, runs, unpriced }, { cost: 0.75, runs: 4, unpriced: 2 });
});

test('1센트보다 작은 금액이 많이 쌓여도 사라지지 않고, 하루의 합과 주의 합이 같다', () => {
  const h = setup();
  let want = 0;
  h.store.tx(() => { for (let i = 0; i < 20_000; i += 1) { const cost = (i % 97) / 100_000; want += cost; h.used(NOW - (i % 28) * 86400_000, { cost }); } });
  near(h.sum('day'), want, '하루'); near(h.sum('week'), want, '주');
  assert.equal(h.sum('day', 'runs'), 20_000);
  const began = performance.now(); h.items('week'); const took = performance.now() - began;
  assert.ok(took < 1000, `기록 2만 개에 ${Math.round(took)}ms`);
});

test('읽기만 하고 저장된 기록을 바꾸지 않는다', () => {
  const h = setup();
  h.used(NOW, { cost: 1, cost_total: 9 }); h.tidied(NOW, 2);
  const all = () => JSON.stringify([h.store.all('SELECT * FROM runs'), h.store.all('SELECT * FROM tidies')]);
  const before = all();
  for (const unit of ['day', 'week', 'month', '', null, '__proto__', "day' OR 1=1"]) usageView(h.hub, unit);
  assert.equal(all(), before);
});

test('이어 간 대화는 늘어난 만큼만 더한다. 새 대화, 결과 없이 멈춘 실행이 끼어도 같다', () => {
  const h = setup();
  assert.deepEqual(h.talk([5, 6, undefined, 8]), [5, 1, null, 2]);
  assert.deepEqual(h.talk([3], 'other'), [3]);
  assert.equal(h.items('day').at(-1).cost, 11);
});

// Claude 는 대화의 누적 금액을 따로 저장해 두어, 도중에 죽은 뒤에 이어도 누적이 이어진다(진짜 CLI 로 확인).
// 죽으면서 0을 알린 실행이 끼면 다음 실행은 앞서 센 5달러 위에 1달러만 더 쓴 것이다
test('갑자기 죽어 누적 금액을 0으로 알린 실행이 끼어도 앞의 금액을 다시 더하지 않는다', () => {
  const h = setup();
  h.talk([5, 0, 6]);
  assert.equal(h.items('day').at(-1).cost, 6);
});
