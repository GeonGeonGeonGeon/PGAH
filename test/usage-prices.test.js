// 추정 금액: Codex 실행은 공식 단가로 계산해 알려 준 금액과 따로 주고, 모르는 것은 모름으로 두며, 단가를 더해도 지난 추정이 그대로다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODELS, makeHub } from './helpers.js';
import { PRICES } from '../server/core/prices.js';
import { spentIn } from '../server/core/spent.js';
import { usageView } from '../server/core/usage.js';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const DAY = 86400_000;

function setup() {
  const h = makeHub();
  const { id, root } = h.issue();
  h.hub.now = () => NOW;
  let made = 0;
  h.used = (model, tokens, more = {}) => h.store.insert('runs', { issue_id: id, assignment_id: root, token: `e${made += 1}`, provider: 'codex', model, status: 'ended', started_at: NOW, ended_at: NOW, tokens, ...more });
  // 사용량 화면과 문제의 paid 가 언제나 같아야 한다
  h.sum = () => {
    const { items } = usageView(h.hub, 'week');
    const paid = { cost: 0, unpriced: 0, estimated: 0 };
    for (const item of items) for (const key of Object.keys(paid)) paid[key] += item[key] ?? 0;
    const { estimated = 0, cost, unpriced } = spentIn(h.hub, id).total.paid;
    for (const [key, value] of Object.entries({ estimated, cost, unpriced })) near(value, paid[key], key);
    return paid;
  };
  return h;
}
const near = (now, want, what = '') => assert.ok(Math.abs(now - want) < 1e-9, `${what} ${now} ≠ ${want}`);
const tokens = (input, cached, output) => ({ input, cached, output });

// 2026-12-30 에 공식 가격 문서에서 확인한 값. 단가가 바뀌면 이 줄들을 고치지 말고 config/prices.json 에 새 줄을 더한다. 고치면 지난 추정이 바뀐다
const FIRST = { 'gpt-6.3-astra': [8, 0.4, 40], 'gpt-6.2-sol': [2, 0.1, 10], 'gpt-6.1-terra': [1, 0.05, 5], 'gpt-6-luna': [0.1, 0.01, 0.5] };

test('단가표: 첫 줄은 확인한 그대로이고, 줄마다 공식 주소와 날짜가 있으며, 더한 줄은 확인한 날보다 앞서 적용되지 않는다', () => {
  assert.deepEqual(Object.keys(FIRST).sort(), MODELS.filter((item) => item.provider === 'codex').map((item) => item.model).sort());
  for (const [model, prices] of Object.entries(FIRST)) {
    const [first, ...added] = PRICES.filter((item) => item.provider === 'codex' && item.model === model);
    assert.deepEqual([first.input, first.cached, first.output], prices, model);
    let before = first.from;
    for (const price of added) { assert.ok(price.from > before && price.from >= price.checked, `${model} ${price.from}`); before = price.from; }
  }
  for (const { model, source, checked, from } of PRICES) {
    assert.match(source, /^https:\/\/(developers|platform)\.openai\.com\//, model);
    for (const day of [checked, from]) assert.match(day, /^\d{4}-\d\d-\d\d$/, model);
  }
});

test('모델마다 단가대로 계산하고, input 에 든 cached 를 겹쳐 세지 않는다', () => {
  for (const [model, [input, cached, output]] of Object.entries(FIRST)) {
    const h = setup();
    h.used(model, tokens(1_000_000, 750_000, 100_000));
    near(h.sum().estimated, 0.25 * input + 0.75 * cached + 0.1 * output, model);
    assert.deepEqual([h.sum().cost, h.sum().unpriced], [0, 0]);
  }
});

test('알려 준 금액이 있으면 추정하지 않고, 추정은 cost 에 섞거나 저장하지 않는다', () => {
  const h = setup();
  const known = h.used('gpt-6.2-sol', tokens(1_000_000, 0, 0), { cost: 7 });
  const guessed = h.used('gpt-6.2-sol', tokens(1_000_000, 0, 0));
  h.used('gpt-6.2-sol', tokens(1_000_000, 0, 0), { cost: 0 }); // 0달러라고 알려 준 것은 아는 것이다
  assert.deepEqual(h.sum(), { cost: 7, unpriced: 0, estimated: 2 });
  assert.deepEqual([known, guessed].map((id) => h.store.get('runs', id).cost), [7, null]);
});

test('모르는 모델, 단가가 생기기 전의 실행, 토큰을 모르는 실행은 0달러가 아니라 모름이다', () => {
  const h = setup();
  h.used('gpt-6.2-sol-mini', tokens(1000, 0, 10)); // 이름이 비슷해도 채우지 않는다
  h.used('gpt-6.2-sol', tokens(1000, 0, 10), { provider: 'claude' });
  h.used('gpt-6.2-sol', tokens(1000, 0, 10), { started_at: Date.parse('2026-11-16T23:59:59Z'), ended_at: Date.parse('2026-11-16T23:59:59Z') });
  h.used('gpt-6.2-sol', {});
  h.used('gpt-6.2-sol', { input: 1000 });
  h.used('gpt-6.2-sol', tokens(0, 0, 0));
  assert.deepEqual(h.sum(), { cost: 0, unpriced: 6, estimated: 0 });
  assert.ok(usageView(h.hub, 'day').items.every((item) => !('estimated' in item)));
  h.used('gpt-6.2-sol', null); // 쓴 기록이 아예 없으면 세지 않는다
  assert.equal(h.sum().unpriced, 6);
});

test('나중에 단가를 더해도 지난 추정과 알려 준 금액의 합이 그대로이고, 새 실행에만 새 단가를 쓴다', () => {
  const h = setup();
  h.used('gpt-6.1-terra', tokens(1_000_000, 0, 0), { started_at: NOW - DAY, ended_at: NOW - DAY });
  h.used('gpt-6.1-terra', tokens(1_000_000, 0, 0), { started_at: Date.parse('2026-12-29T23:59:59Z') }); // 바뀌기 전에 시작해 바뀐 뒤에 끝났다
  h.used('gpt-6.1-terra', tokens(1000, 0, 0), { cost: 3 });
  const before = h.sum();
  assert.deepEqual(before, { cost: 3, unpriced: 0, estimated: 2 });
  const next = { ...PRICES.find((item) => item.model === 'gpt-6.1-terra'), from: '2026-12-30', checked: '2026-12-30', input: 50 };
  for (const prices of [[...PRICES, next], [next, ...PRICES]]) { // 적은 순서는 상관없다
    h.hub.prices = prices;
    assert.deepEqual(h.sum(), before);
  }
  h.used('gpt-6.1-terra', tokens(1_000_000, 0, 0));
  assert.deepEqual(h.sum(), { ...before, estimated: 52 });
});

test('Codex 의 결과를 받으면 이어 간 대화도 늘어난 만큼만 추정한다', () => {
  const h = setup();
  for (const total of [1_000_000, 1_500_000]) {
    const run = h.used('gpt-6.2-sol', null, { session_id: 'talk' });
    h.runner.handlers.events(run, [{ kind: 'result', isError: false, text: '', cost: null, tokensCumulative: true, tokens: tokens(total, 0, 0) }], 0);
  }
  near(h.sum().estimated, 3);
});
