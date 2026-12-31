// 사용량 나누기: 프로젝트별·역할별 합이 전체와 같고, 앞선 기간을 빈틈도 겹침도 없이 넘겨 보며, 자정을 넘긴 실행은 끝난 칸에 넣고 센다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeHub } from './helpers.js';
import { uiRoutes } from '../server/api/ui.js';
import { usageView } from '../server/core/usage.js';

const at = (...parts) => new Date(...parts).getTime();
const NOW = at(2026, 11, 30, 14, 30); // 2026-12-30 수요일
const TODAY = at(2026, 11, 30);
const TOKENS = { input: 1_000_000, cached: 0, output: 0 };
const KEYS = ['runs', 'cost', 'unpriced', 'estimated'];

function setup() {
  const h = makeHub();
  h.hub.now = () => NOW;
  let made = 0;
  h.project2 = h.store.insert('projects', { name: '둘째', path: 'C:\\둘째', consent_at: 1, created_at: 1 });
  h.place = (project, roles) => {
    const issue = h.store.insert('issues', { project_id: project, title: '일', request: '일', created_at: 1, updated_at: 1 });
    return { issue, ...Object.fromEntries(roles.map((role) => [role, h.store.insert('assignments', { issue_id: issue, role, name: role, goal: role, status: 'accepted', created_at: 1, updated_at: 1 })])) };
  };
  h.used = ({ issue, ...roles }, role, ended_at, more = {}) => h.store.insert('runs', { issue_id: issue, assignment_id: roles[role], token: `s${made += 1}`, provider: 'claude', model: 'm', status: 'ended', started_at: ended_at, ended_at, tokens: TOKENS, ...more });
  h.tidied = ({ issue }, created_at, cost) => h.store.insert('tidies', { agent_id: h.store.insert('agents', { project_id: h.project, name: `정리${made += 1}`, area: '곳', created_at }), issue_id: issue, status: 'applied', created_at, cost });
  return h;
}
// 두 프로젝트의 네 역할이 알려 준 금액, 추정, 모름, 기억 정리를 섞어 쓴 것
function mixed() {
  const h = setup();
  const a = h.place(h.project, ['owner', 'lead', 'worker', 'verifier']);
  const b = h.place(h.project2, ['owner', 'lead']);
  h.used(a, 'owner', NOW, { cost: 1 });
  h.used(a, 'lead', NOW, { cost: 2, tokens: null });
  h.used(a, 'worker', NOW, { provider: 'codex', model: 'gpt-6.1-terra' });
  h.used(a, 'verifier', at(2026, 11, 28, 9), { provider: 'codex', model: '모르는 모델' });
  h.used(b, 'owner', at(2026, 11, 10, 9), { cost: 32 });
  h.used(b, 'lead', NOW, { cost: 0.25 });
  h.tidied(b, NOW, 0.5);
  return h;
}

test('프로젝트별·역할별로 나눈 것을 더하면 칸마다 전체와 같다', () => {
  const h = mixed();
  for (const unit of ['day', 'week']) for (const split of ['project', 'role']) {
    const { items, groups } = usageView(h.hub, unit, { split });
    for (const { cells } of groups) assert.equal(cells.length, items.length);
    for (const [index, item] of items.entries()) for (const key of KEYS) {
      const sum = groups.reduce((total, { cells }) => total + (cells[index][key] ?? 0), 0);
      assert.ok(Math.abs(sum - (item[key] ?? 0)) < 1e-9, `${unit} ${split} ${index} ${key}: ${sum}`);
    }
  }
});

test('묶음의 이름과 칸: 역할은 정한 순서, 프로젝트는 많이 쓴 순서이고 기억 정리도 든다', () => {
  const h = mixed();
  const today = (split) => usageView(h.hub, 'day', { split }).groups.map(({ cells, ...group }) => ({ ...group, today: cells.at(-1) }));
  assert.deepEqual(today('role'), [
    { key: 'owner', name: '오너', today: { runs: 1, cost: 1, unpriced: 0 } },
    { key: 'lead', name: '담당', today: { runs: 1, cost: 2.25, unpriced: 0 } },
    { key: 'worker', name: '작업자', today: { runs: 1, cost: 0, unpriced: 0, estimated: 1 } },
    { key: 'verifier', name: '검증자', today: { runs: 0, cost: 0, unpriced: 0 } },
    { key: 'tidy', name: '기억 정리', today: { runs: 0, cost: 0.5, unpriced: 0 } },
  ]);
  assert.deepEqual(today('project'), [
    { key: h.project2, name: '둘째', today: { runs: 1, cost: 0.75, unpriced: 0 } },
    { key: h.project, name: '예제', today: { runs: 2, cost: 3, unpriced: 0, estimated: 1 } },
  ]);
});

test('제거한 프로젝트도 나눈 것에 들고 그렇다고 표시한다', () => {
  const h = mixed();
  h.store.update('projects', h.project2, { removed_at: NOW });
  assert.deepEqual(usageView(h.hub, 'day', { split: 'project' }).groups.map(({ name, removed }) => [name, removed]), [['둘째', true], ['예제', undefined]]);
});

test('기록이 없으면 묶음도 없고, 나누라고 하지 않거나 모르는 값이면 groups 를 주지 않는다', () => {
  const h = setup();
  assert.deepEqual(usageView(h.hub, 'day', { split: 'project' }).groups, []);
  for (const split of [null, '', 'model', 'toString']) assert.equal('groups' in usageView(h.hub, 'day', { split }), false, String(split));
});

test('첫 칸의 start 로 앞선 기간을 넘기면 빈틈도 겹침도 없고, 앞선 기록이 있을 때만 older 다', () => {
  const h = setup();
  const a = h.place(h.project, ['owner']);
  let want = 0;
  for (let i = 0; i < 100; i += 1) { h.used(a, 'owner', at(2026, 11, 30 - i, 12), { cost: i + 1 }); want += i + 1; }
  for (const [unit, count] of [['day', 30], ['week', 12]]) {
    const pages = [usageView(h.hub, unit)];
    while (pages.at(-1).older) pages.push(usageView(h.hub, unit, { before: String(pages.at(-1).items[0].start) }));
    assert.equal(pages.length, unit === 'day' ? 4 : 2);
    const all = pages.reverse().flatMap(({ items }) => items);
    assert.ok(pages.every(({ items }) => items.length === count));
    assert.equal(all.reduce((sum, item) => sum + item.cost, 0), want, unit);
    for (const [index, { start }] of all.entries()) {
      const next = new Date(start); next.setDate(next.getDate() + (unit === 'day' ? 1 : 7));
      if (all[index + 1]) assert.equal(all[index + 1].start, next.getTime());
    }
  }
});

test('앞선 기록이 기억 정리뿐이어도 older 다', () => {
  const h = setup();
  const a = h.place(h.project, ['owner']);
  assert.equal('older' in usageView(h.hub, 'day'), false);
  h.tidied(a, at(2026, 9, 1), 1);
  assert.equal(usageView(h.hub, 'day').older, true);
});

test('before 가 칸 가운데면 그 칸의 바로 앞에서 끝나고, 잘못된 값과 앞날은 없는 것으로 본다', () => {
  const h = setup();
  const last = (unit, before) => usageView(h.hub, unit, { before }).items.at(-1).start;
  assert.equal(last('day', String(at(2026, 11, 20, 15))), at(2026, 11, 19));
  assert.equal(last('day', String(TODAY)), at(2026, 11, 29));
  assert.equal(last('week', String(at(2026, 11, 24, 15))), at(2026, 11, 14)); // 목요일이 든 주(21일)의 앞 주
  for (const before of [null, '', '어제', '-5', '1.5', 'NaN', '9'.repeat(15), '9'.repeat(30), String(at(2026, 11, 31))]) assert.equal(last('day', before), TODAY, String(before));
});

test('자정을 넘긴 실행은 끝난 칸에 한 번만 들고 crossed 로 센다. 주 단위면 주를 넘긴 것만 센다', () => {
  const h = setup();
  const a = h.place(h.project, ['owner']);
  h.used(a, 'owner', TODAY + 1, { started_at: TODAY - 1, cost: 3 }); // 화요일 → 수요일
  h.used(a, 'owner', NOW, { started_at: TODAY, cost: 5 }); // 자정에 시작
  h.used(a, 'owner', null, { started_at: TODAY - 1, cost: 1 }); // 끝난 시각이 없다
  h.used(a, 'owner', at(2026, 11, 28, 1), { started_at: at(2026, 11, 27, 23), cost: 7 }); // 일요일 → 월요일
  const pick = (unit, start) => { const { cost, crossed } = usageView(h.hub, unit).items.find((item) => item.start === start); return [cost, crossed]; };
  assert.deepEqual([27, 28, 29, 30].map((day) => pick('day', at(2026, 11, day))), [[0, undefined], [7, 1], [1, undefined], [8, 1]]);
  assert.deepEqual([21, 28].map((day) => pick('week', at(2026, 11, day))), [[0, undefined], [16, 1]]);
});

test('주소: before 와 split 을 받아 그대로 넘긴다', () => {
  const h = mixed();
  const route = uiRoutes(h.hub).find((item) => item.method === 'GET' && item.pattern.test('/api/usage'));
  const ask = (query) => route.handle({ query: new URLSearchParams(query) });
  assert.deepEqual(ask(`unit=week&before=${TODAY}&split=role`), usageView(h.hub, 'week', { before: String(TODAY), split: 'role' }));
  assert.deepEqual(Object.keys(ask('unit=day')), ['unit', 'items']);
});
