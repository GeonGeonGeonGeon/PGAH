// 사용량: 토큰과 금액을 현지 시각의 하루·주(월요일 시작)로 묶고, 빈 칸은 0, 캐시와 대화 누적은 두 번 더하지 않는다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeHub } from './helpers.js';
import { uiRoutes } from '../server/api/ui.js';
import { usageView } from '../server/core/usage.js';

const at = (...parts) => new Date(...parts).getTime();
const NOW = at(2026, 6, 15, 14, 30); // 2026-07-15 수요일
const empty = (start) => ({ start, input: 0, cached: 0, output: 0, runs: 0, cost: 0, unpriced: 0 });

function setup(now = NOW) {
  const h = makeHub();
  const { id, root } = h.issue();
  h.hub.now = () => now;
  let made = 0;
  h.used = (ended_at, tokens, more = {}) => h.store.insert('runs', { issue_id: id, assignment_id: root, token: `t${made += 1}`, provider: 'claude', model: 'm', status: 'ended', started_at: ended_at, ended_at, tokens, ...more });
  h.tidied = (created_at, cost, more = {}) => {
    const agent_id = h.store.insert('agents', { project_id: h.project, name: `담당${made += 1}`, area: '맡은 곳', created_at });
    h.store.insert('tidies', { agent_id, issue_id: id, status: 'applied', created_at, cost, ...more });
  };
  h.of = (unit, start) => usageView(h.hub, unit).items.find((item) => item.start === start);
  return h;
}
const tokens = (input, cached = 0, output = 0) => ({ input, cached, output });
function inZone(zone, run) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try { run(); } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
}

test('기록이 없어도 오늘까지 30일, 이번 주까지 12주를 0으로 채운다', () => {
  const h = setup();
  assert.deepEqual(usageView(h.hub, 'day'), { unit: 'day', items: Array.from({ length: 30 }, (_, i) => empty(at(2026, 6, 15 - 29 + i))) });
  assert.deepEqual(usageView(h.hub, 'week'), { unit: 'week', items: Array.from({ length: 12 }, (_, i) => empty(at(2026, 6, 13 - 77 + i * 7))) });
});

test('하루는 현지 자정에 바뀐다', () => {
  const h = setup();
  h.used(at(2026, 6, 15) - 1, tokens(1));
  h.used(at(2026, 6, 15), tokens(20));
  h.used(NOW, tokens(300));
  assert.deepEqual([h.of('day', at(2026, 6, 14)).input, h.of('day', at(2026, 6, 15)).input], [1, 320]);
});

test('주는 월요일 자정에 바뀌고, 일요일은 앞 주에 든다', () => {
  const h = setup();
  h.used(at(2026, 6, 13) - 1, tokens(1));
  h.used(at(2026, 6, 13), tokens(20));
  assert.deepEqual([h.of('week', at(2026, 6, 6)).input, h.of('week', at(2026, 6, 13)).input], [1, 20]);
  for (const [day, monday] of [[13, 13], [19, 13], [20, 20]]) {
    assert.equal(usageView(setup(at(2026, 6, day, 23, 59)).hub, 'week').items.at(-1).start, at(2026, 6, monday), `7월 ${day}일`);
  }
});

test('실행의 몫만 그대로 더한다. 캐시도, 대화 누적도 더 얹지 않는다', () => {
  const h = setup();
  h.used(NOW, tokens(100, 80, 10), { tokens_total: tokens(9000, 8000, 900) });
  h.used(NOW, tokens(50, 0, 5));
  h.used(NOW, { input: 7 }); // 빠진 값은 0
  h.used(NOW, null); // 토큰 기록이 없는 실행은 세지 않는다
  const today = { start: at(2026, 6, 15), input: 157, cached: 80, output: 15, runs: 3, cost: 0, unpriced: 3 };
  assert.deepEqual(h.of('day', today.start), today);
  assert.deepEqual(h.of('week', at(2026, 6, 13)), { ...today, start: at(2026, 6, 13) });
});

test('금액은 실행의 몫과 기억 정리를 하루·주로 더하고, 대화 누적은 더하지 않는다', () => {
  const h = setup();
  h.used(NOW, tokens(100), { cost: 0.5, cost_total: 90 });
  h.used(NOW, null, { cost: 0.25, cost_total: 90 }); // 토큰 기록이 없어도 금액은 쓴 것이다
  h.used(at(2026, 6, 15) - 1, tokens(1), { cost: 2 });
  h.used(at(2026, 6, 13) - 1, tokens(1), { cost: 16 });
  h.tidied(NOW, 0.125);
  h.tidied(at(2026, 6, 14, 9), 4, { decided_at: NOW }); // 승인한 날이 아니라 만든 날에 든다
  h.tidied(NOW, null, { status: 'failed' });
  assert.deepEqual([12, 13, 14, 15].map((day) => h.of('day', at(2026, 6, day)).cost), [16, 0, 6, 0.875]);
  assert.deepEqual([6, 13].map((day) => h.of('week', at(2026, 6, day)).cost), [16, 6.875]);
  assert.deepEqual(h.of('day', at(2026, 6, 15)), { ...empty(at(2026, 6, 15)), input: 100, runs: 1, cost: 0.875 });
});

test('금액을 모르는 실행은 0달러로 치지 않고 따로 센다', () => {
  const h = setup();
  h.used(NOW, tokens(10), { provider: 'codex' });
  h.used(NOW, tokens(10), { cost_total: 3 }); // 누적만 있으면 이 실행의 몫은 모른다
  h.used(NOW, tokens(10), { cost: 0 }); // 0달러라고 적힌 것은 아는 것이다
  h.used(NOW, tokens(10), { cost: 1.5 });
  h.used(NOW, null); // 쓴 기록이 아예 없다
  h.used(at(2026, 6, 14), tokens(10), { provider: 'codex' });
  const pick = ({ cost, unpriced, runs }) => ({ cost, unpriced, runs });
  assert.deepEqual([14, 15].map((day) => pick(h.of('day', at(2026, 6, day)))), [{ cost: 0, unpriced: 1, runs: 1 }, { cost: 1.5, unpriced: 2, runs: 4 }]);
  assert.deepEqual(pick(h.of('week', at(2026, 6, 13))), { cost: 1.5, unpriced: 3, runs: 5 });
});

test('끝난 날에 넣고, 끝난 시각이 없으면 시작한 날에 넣는다', () => {
  const h = setup();
  h.used(at(2026, 6, 14, 1), tokens(1), { started_at: at(2026, 6, 13, 23) });
  h.used(null, tokens(20), { started_at: at(2026, 6, 12, 23) });
  assert.deepEqual([12, 13, 14].map((day) => h.of('day', at(2026, 6, day)).input), [20, 0, 1]);
});

test('기간의 첫 자정부터 센다', () => {
  for (const [unit, first] of [['day', at(2026, 5, 16)], ['week', at(2026, 3, 27)]]) {
    const h = setup();
    h.used(first - 1, tokens(1));
    h.used(first, tokens(20));
    const { items } = usageView(h.hub, unit);
    assert.equal(items[0].start, first);
    assert.equal(items.reduce((sum, item) => sum + item.input, 0), 20, unit);
  }
});

test('목록에서 제거한 프로젝트의 실행도 센다', () => {
  const h = setup();
  h.used(NOW, tokens(5));
  h.store.update('projects', h.project, { removed_at: NOW });
  assert.equal(h.of('day', at(2026, 6, 15)).input, 5);
});

test('컴퓨터의 시간대를 따르고, 서머타임으로 하루가 23시간·25시간이어도 자정에 나뉜다', () => {
  inZone('Asia/Seoul', () => {
    const h = setup(Date.parse('2026-07-15T03:00:00Z'));
    h.used(Date.parse('2026-07-14T14:59:59Z'), tokens(1));
    h.used(Date.parse('2026-07-14T15:00:00Z'), tokens(20));
    assert.deepEqual(usageView(h.hub, 'day').items.slice(-2).map((item) => [item.start, item.input]), [[Date.parse('2026-07-13T15:00:00Z'), 1], [Date.parse('2026-07-14T15:00:00Z'), 20]]);
  });
  inZone('America/New_York', () => {
    // 3월 8일은 23시간, 11월 1일은 25시간이고 둘 다 일요일이다
    for (const [now, from, to] of [['2026-03-10T16:00:00Z', '2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z'], ['2026-11-03T17:00:00Z', '2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z']]) {
      const [start, end] = [from, to].map(Date.parse);
      const h = setup(Date.parse(now));
      h.used(start, tokens(1)); h.used(end - 1, tokens(20)); h.used(end, tokens(300));
      assert.deepEqual([h.of('day', start).input, h.of('day', end).input], [21, 300]);
      assert.equal(h.of('week', end).input, 300);
    }
  });
});

test('주소: unit 이 없거나 모르는 값이면 하루로 본다', () => {
  const h = setup();
  const route = uiRoutes(h.hub).find((item) => item.method === 'GET' && item.pattern.test('/api/usage'));
  const ask = (query) => route.handle({ query: new URLSearchParams(query) });
  assert.deepEqual(['', 'unit=day', 'unit=week', 'unit=month', 'unit=toString'].map((query) => ask(query).unit), ['day', 'day', 'week', 'day', 'day']);
  assert.deepEqual(ask('unit=week'), usageView(h.hub, 'week'));
});
