// '지금 다시 해 보기': 사용량이 차서 기다리는 일을 사용자가 눌러 바로 시험한다. 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeHub, job, done, later } from './helpers.js';
import { uiRoutes } from '../server/api/ui.js';
import { complete, stop, stopIssue, switchModel } from '../server/core/control.js';
import { ENV, probeNow, tryNow } from '../server/core/limits.js';
import { recoverRuns } from '../server/core/runs.js';
import { assignmentDetail, issueView } from '../server/core/view.js';
import { MIGRATIONS } from '../server/store/schema.js';
import { Store } from '../server/store/db.js';

const SEC = 1000;
const MIN = 60 * SEC;
const REST = MIN;
const full = (resetsAt = null, scope = '*') => ({ code: 1, outcome: { limit: { scope, window: null, resetsAt } } });
const env = (kind) => ({ code: 1, outcome: { error: { kind, message: '환경 탓' } } });
const say = (h, id) => h.events(id, [{ kind: 'text', text: `답 ${h.hub.now()}` }]);
const probe = (h, issue, id) => issueView(h.hub, issue).assignments.find((item) => item.id === id).probe;
const limits = (h) => h.store.all('SELECT * FROM limits WHERE active = 1 ORDER BY id');
const statuses = (h, list) => list.map((item) => h.status(item.id));
const testing = (h, list) => list.filter((item) => h.live(item.id));
const runs = (h, id) => h.store.all('SELECT id FROM runs WHERE assignment_id = ?', id).length;

function lead(h, name, model = null) {
  h.agent(name, [], model && { id: model, effort: null });
  const { id, root } = h.issue(`${name} 일`);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job(name, [name])] });
  h.end(root);
  return { issue: id, root, id: h.child(root, name) };
}
// 문제마다 담당 하나씩. 모두 같은 한도에 걸려 기다린다. after 가 null 이면 충전 시각을 모른다
function waiting(names, after = 60 * MIN) {
  const h = makeHub();
  const list = names.map((name) => lead(h, name));
  const at = after && h.hub.now() + after;
  for (const item of list) h.end(item.id, full(at));
  assert.deepEqual(statuses(h, list), names.map(() => 'waiting_limit'));
  return { h, list, at };
}
// 화면이 부르는 주소 그대로
function press(h, id) {
  const url = `/api/assignments/${id}/probe`;
  const route = uiRoutes(h.hub).find((item) => item.method === 'POST' && item.pattern.test(url));
  return route.handle({ params: route.pattern.exec(url).slice(1), body: {} });
}

test('충전 시각을 알아도 누르면 하나만 바로 시험하고, 되면 기다리던 일과 새 일이 모두 이어진다', () => {
  const { h, list } = waiting(['가', '나', '다']);
  const [a, b, c] = list;
  const fresh = h.issue('새 일');
  assert.deepEqual(probe(h, a.issue, a.id), { trying: false, againAt: null, failed: null });
  assert.deepEqual(probe(h, fresh.id, fresh.root), { trying: false, againAt: null, failed: null }, '시작을 기다리는 일의 카드에도 있다');
  h.advance(5 * MIN);
  const session = h.store.one('SELECT session_id AS id FROM runs WHERE assignment_id = ?', b.id).id;
  assert.deepEqual(press(h, b.id), { started: true, why: null });
  assert.deepEqual(statuses(h, list), ['waiting_limit', 'running', 'waiting_limit'], '누른 일로 시험한다');
  assert.equal(h.live(b.id).spec.session, session);
  assert.deepEqual(list.map((item) => probe(h, item.issue, item.id)), Array(3).fill({ trying: true, againAt: null, failed: null }), '시험하는 배정도 같은 값을 보인다');
  h.advance(MIN);
  assert.deepEqual(testing(h, list), [b], '답이 올 때까지 나머지는 기다린다');
  say(h, b.id);
  h.advance(20 * SEC);
  assert.deepEqual([...statuses(h, list), h.status(fresh.root)], Array(4).fill('running'));
  assert.deepEqual(limits(h), []);
});

const trying = (h, item) => probe(h, item.issue, item.id)?.trying ?? null;
const told = (h, work) => { const seen = []; const on = (id) => seen.push(id); h.hub.on('change', on); work(); h.hub.off('change', on); return seen; };

test('기다리는 일이 하나뿐이어도 결과가 나올 때까지 시험 중이라고 보이고, 나오면 사라지며 그때마다 화면에 알린다', () => {
  // 됨
  let { h, list: [a], at } = waiting(['가']);
  press(h, a.id);
  h.advance(MIN);
  assert.deepEqual(probe(h, a.issue, a.id), { trying: true, againAt: null, failed: null });
  assert.deepEqual(assignmentDetail(h.hub, a.id).probe, probe(h, a.issue, a.id));
  assert.equal(probe(h, a.issue, a.root), null, '기다리지도 시험하지도 않는 배정에는 없다');
  assert.ok(told(h, () => say(h, a.id)).includes(a.issue));
  assert.deepEqual([h.status(a.id), probe(h, a.issue, a.id)], ['running', null], '답하기 시작하면 바로 사라진다');
  // 떨어졌다가 쉰 뒤 다시 누름
  ({ h, list: [a], at } = waiting(['가']));
  press(h, a.id);
  h.end(a.id, full());
  assert.equal(trying(h, a), false);
  h.advance(REST);
  press(h, a.id);
  assert.equal(trying(h, a), true);
  // 답이 오기 전에 충전 시각이 지나면 한도가 풀린 것이라 더 시험하는 것이 아니다
  assert.ok(told(h, () => h.advance(at - h.hub.now() + 6 * SEC)).includes(a.issue));
  assert.deepEqual([h.status(a.id), limits(h), probe(h, a.issue, a.id)], ['running', [], null]);
  // 시험 중에 멈춤
  ({ h, list: [a] } = waiting(['가']));
  press(h, a.id);
  stop(h.hub, a.id);
  assert.equal(probe(h, a.issue, a.id), null);
});

test('저절로 하는 시험도 답이 올 때까지 카드가 남고, 인터넷이나 서비스를 시험하는 배정에는 한도 카드가 뜨지 않는다', () => {
  const { h, list: [a] } = waiting(['가'], null);
  h.advance(limits(h)[0].probe_at - h.hub.now());
  assert.deepEqual([h.status(a.id), trying(h, a)], ['running', true]);
  h.end(a.id, full());
  assert.equal(trying(h, a), false);
  h.advance(limits(h)[0].probe_at - h.hub.now());
  assert.equal(trying(h, a), true);
  say(h, a.id);
  assert.equal(probe(h, a.issue, a.id), null);
  for (const kind of ['network', 'service', 'login']) {
    const other = makeHub();
    const b = lead(other, '나');
    other.end(b.id, env(kind));
    probeNow(other.hub, [kind]);
    other.advance(SEC);
    assert.deepEqual([other.status(b.id), probe(other, b.issue, b.id)], ['running', null], kind);
  }
});

test('시작하지 않은 배정으로 시험하는 동안에는 같은 한도의 배정이 모두 같은 회사로 보여 카드가 갈라지지 않는다', () => {
  const { h } = waiting(['가']);
  h.agent('나', []);
  const { id, root } = h.issue('새 일');
  h.store.update('assignments', root, { provider: 'codex', model: 'gpt-6-luna', hold: null, hold_ref: null }); // 오너는 다른 회사라 일한다
  h.advance(SEC);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('나', ['나']), job('나', ['다'], { goal: '다른 일' })] });
  h.end(root);
  h.advance(SEC);
  const own = () => issueView(h.hub, id).assignments.filter((item) => item.role === 'lead');
  const leads = () => own().map((item) => [item.provider, item.probe?.trying]);
  const [first] = own();
  assert.deepEqual(leads(), [[null, false], [null, false]]);
  h.runner.blocked = () => ({ hold: 'cli-check:claude' }); // 시험할 차례지만 아직 시작하지 못한다
  press(h, first.id);
  h.advance(SEC);
  assert.deepEqual(leads(), [['claude', true], ['claude', true]]);
  h.runner.blocked = () => null;
  h.advance(SEC);
  assert.equal(h.status(first.id), 'running');
  assert.deepEqual(leads(), [['claude', true], ['claude', true]]);
});

test('안 되면 까닭을 남기고 원래의 충전 시각까지 기다렸다가 저절로 이어진다', () => {
  const { h, list, at } = waiting(['가', '나']);
  const [a, b] = list;
  h.advance(5 * MIN);
  press(h, a.id);
  h.end(a.id, full()); // 이번에는 충전 시각을 말하지 않는다
  const seen = probe(h, a.issue, a.id);
  assert.deepEqual([seen.trying, seen.againAt, seen.failed.at], [false, h.hub.now() + REST, h.hub.now()]);
  assert.match(seen.failed.why, /아직 Claude 사용량이 다 찬 상태/);
  assert.deepEqual(probe(h, b.issue, b.id), seen, '다른 문제에서도 같은 값을 보인다');
  assert.deepEqual(assignmentDetail(h.hub, a.id).probe, seen);
  assert.equal(issueView(h.hub, a.issue).assignments.find((item) => item.id === a.id).resetsAt, at);
  while (h.hub.now() < at - MIN) { h.advance(MIN); assert.deepEqual(testing(h, list), [], '충전 전에는 저절로 시험하지 않는다'); }
  h.advance(MIN + 6 * SEC); h.advance(5 * SEC);
  assert.deepEqual(statuses(h, list), ['running', 'running']);
});

test('시험이 새 충전 시각을 알려 주면 그 시각까지 기다린다', () => {
  for (const shift of [-20 * MIN, 90 * MIN]) {
    const { h, list: [a], at } = waiting(['가']);
    press(h, a.id);
    h.end(a.id, full(at + shift));
    assert.equal(limits(h)[0].resets_at, at + shift);
    assert.ok(probe(h, a.issue, a.id).failed);
    h.advance(at + shift - h.hub.now() - SEC);
    assert.equal(h.status(a.id), 'waiting_limit');
    h.advance(10 * SEC);
    assert.equal(h.status(a.id), 'running');
  }
});

test('충전 시각을 모르는 한도는 떨어져도 원래 하려던 다음 시험 시각을 지킨다', () => {
  const { h, list } = waiting(['가', '나'], null);
  const { probe_at: next } = limits(h)[0];
  h.advance(5 * MIN);
  press(h, list[1].id);
  h.end(list[1].id, full());
  assert.equal(limits(h)[0].probe_at, next);
  h.advance(next - h.hub.now() - SEC);
  assert.deepEqual(testing(h, list), []);
  h.advance(SEC);
  assert.equal(testing(h, list).length, 1);
  // 저절로 하는 시험 중에 눌러도 하나 더 나가지 않는다
  const other = list.find((item) => !h.live(item.id));
  assert.equal(press(h, other.id).started, false);
  assert.equal(testing(h, list).length, 1);
});

test('여러 문제에서 거듭 눌러도 시험은 하나이고, 떨어진 직후에는 쉬었다가만 다시 할 수 있다', () => {
  const { h, list } = waiting(['가', '나', '다']);
  const [a, b] = list;
  assert.equal(press(h, a.id).started, true);
  for (const item of [...list, ...list]) {
    const { started, why } = press(h, item.id);
    assert.equal(started, false);
    assert.match(why, /이미 시험하고 있습니다/);
  }
  assert.deepEqual(testing(h, list), [a]);
  h.end(a.id, full());
  for (const item of list) assert.match(press(h, item.id).why, /60초 뒤에 다시/);
  h.advance(REST - SEC);
  assert.match(press(h, b.id).why, /1초 뒤에 다시/);
  assert.deepEqual(testing(h, list), []);
  h.advance(SEC);
  assert.equal(probe(h, b.issue, b.id).againAt, null);
  assert.ok(probe(h, b.issue, b.id).failed, '쉬는 시간이 지나도 까닭은 남는다');
  assert.equal(press(h, b.id).started, true);
  assert.deepEqual(testing(h, list), [b]);
  assert.deepEqual(list.map((item) => runs(h, item.id)), [2, 2, 1]);
});

test('인터넷·서비스·로그인 때문에 떨어져도 그 까닭을 알리고 원래의 충전 시각으로 돌아간다', () => {
  for (const [kind, why] of [['network', /인터넷이 끊겨/], ['service', /서비스가 붐비거나/], ['login', /로그인이 풀려.*claude auth login/]]) {
    const { h, list: [a], at } = waiting(['가']);
    press(h, a.id);
    h.end(a.id, env(kind));
    assert.match(probe(h, a.issue, a.id).failed.why, why);
    assert.deepEqual([limits(h).length, limits(h)[0].kind, limits(h)[0].resets_at], [1, 'limit', at]);
  }
});

test('시험하는 동안 충전 시각이 지나면 나머지는 제때 이어지고, 늦게 떨어진 시험이 풀린 한도를 다시 막지 않는다', () => {
  const { h, list, at } = waiting(['가', '나', '다']);
  const [a, b] = list;
  h.advance(at - h.hub.now() - 10 * SEC);
  press(h, a.id);
  h.advance(20 * SEC); h.advance(10 * SEC);
  assert.deepEqual(statuses(h, list), ['running', 'running', 'running']);
  say(h, b.id);
  h.end(a.id, full(at)); // 충전 전에 보낸 요청의 답이 이제야 왔다
  h.advance(SEC);
  assert.equal(h.status(a.id), 'running', '15분을 기다리지 않는다');
  h.end(a.id, full()); // 충전 뒤에 시작한 것도 막혔으면 정말로 찬 것이다
  h.advance(5 * MIN);
  assert.equal(h.status(a.id), 'waiting_limit');
});

test('충전 시각은 지났지만 아직 풀기 전인 몇 초 사이에 떨어져도 곧바로 이어진다', () => {
  const { h, list: [a], at } = waiting(['가']);
  h.advance(at - h.hub.now() - SEC);
  press(h, a.id);
  h.advance(2 * SEC);
  h.end(a.id, full(at));
  h.advance(5 * SEC);
  assert.equal(h.status(a.id), 'running');
});

test('시험 중에 그 일을 중단하면 되살아나지 않고, 나머지는 원래대로 기다린다', async () => {
  for (const after of [60 * MIN, null]) {
    const { h, list, at } = waiting(['가', '나'], after);
    const [a, b] = list;
    press(h, a.id);
    stop(h.hub, a.id); await later();
    h.advance(SEC);
    assert.deepEqual(statuses(h, list), ['cancelled', 'waiting_limit']);
    const seen = probe(h, b.issue, b.id);
    assert.equal(seen.trying, false);
    assert.match(seen.failed.why, /중단해 확인하지 못했습니다/);
    assert.equal(limits(h)[0].resets_at, at);
    h.advance(REST);
    assert.equal(press(h, b.id).started, true);
    say(h, b.id); h.advance(10 * MIN);
    assert.deepEqual(statuses(h, list), ['cancelled', 'running']);
  }
});

test('시험하던 일이 고쳐야 할 오류로 실패하면 그 까닭을 알리고 나머지는 기다린다', () => {
  const { h, list, at } = waiting(['가', '나']);
  const [a, b] = list;
  press(h, a.id);
  h.end(a.id, { code: 1, outcome: { error: { kind: 'fatal', message: '쓸 수 없는 모델' } } });
  assert.deepEqual(statuses(h, list), ['failed', 'waiting_limit']);
  assert.match(probe(h, b.issue, b.id).failed.why, /쓸 수 없는 모델/);
  assert.equal(limits(h)[0].resets_at, at);
});

test('시험할 일이 다른 까닭으로 시작하지 못하면 까닭을 알리고 원래대로 기다린다', () => {
  const { h, list: [a], at } = waiting(['가']);
  h.runner.blocked = () => ({ hold: 'guard' }); // 도구 검사가 고장 났다
  press(h, a.id);
  h.advance(SEC);
  const seen = probe(h, a.issue, a.id);
  assert.equal(seen.trying, false);
  assert.match(seen.failed.why, /시작하지 못해/);
  h.runner.blocked = () => null;
  h.advance(MIN);
  assert.deepEqual([h.live(a.id), limits(h)[0].resets_at], [null, at], '충전 전에 저절로 시작하지 않는다');
  h.advance(at - h.hub.now() + 6 * SEC);
  assert.equal(h.status(a.id), 'running');
});

test('CLI 의 새 버전을 점검하는 동안은 시험을 기다리고, 그 버전에 문제가 있으면 까닭을 알리고 원래대로 기다린다', () => {
  for (const bad of [false, true]) {
    const { h, list, at } = waiting(['가', '나']);
    const [a, b] = list;
    h.runner.blocked = () => ({ hold: 'cli-check:claude' });
    press(h, a.id);
    h.advance(10 * SEC);
    assert.deepEqual([testing(h, list).length, probe(h, b.issue, b.id).trying], [0, true], '점검이 끝나기를 기다린다');
    h.runner.trouble = () => ({ name: 'Claude Code', version: '9.9.9', why: '도구 검사가 돌지 않음', clue: '시험', good: null, fix: '되돌리기' });
    h.runner.blocked = () => (bad ? { hold: 'cli-bad:claude' } : null);
    h.advance(SEC); h.advance(SEC);
    assert.deepEqual(testing(h, list), bad ? [] : [a]);
    const seen = probe(h, b.issue, b.id);
    assert.equal(seen.trying, !bad);
    if (bad) assert.match(seen.failed.why, /시작하지 못해/);
    assert.equal(limits(h)[0].resets_at, at);
  }
});

test('시작을 기다리는 시험을 다른 모델로 옮기면 그 일은 옮긴 모델로 이어지고, 나머지는 원래의 충전 시각까지 기다린다', () => {
  const { h, list, at } = waiting(['가', '나']);
  const [a, b] = list;
  h.runner.blocked = (provider) => (provider === 'claude' ? { hold: 'cli-check:claude' } : null);
  press(h, a.id);
  h.advance(SEC);
  assert.equal(probe(h, b.issue, b.id).trying, true);
  switchModel(h.hub, a.issue, { model: { id: 'gpt-6-luna', effort: 'high' }, assignmentIds: [a.id] });
  h.advance(SEC);
  h.runner.blocked = () => null;
  h.advance(MIN);
  assert.deepEqual([h.status(a.id), h.store.get('assignments', a.id).provider, h.status(b.id)], ['running', 'codex', 'waiting_limit']);
  say(h, a.id);
  h.advance(MIN);
  assert.deepEqual([h.status(b.id), probe(h, b.issue, b.id).trying, limits(h)[0].resets_at], ['waiting_limit', false, at]);
  h.advance(at - h.hub.now() + 6 * SEC);
  assert.equal(h.status(b.id), 'running');
});

test('시험 중에 허브가 꺼졌다 켜져도 하나만 시험하고, 결과와 원래의 충전 시각을 지킨다', () => {
  for (const off of [false, true]) {
    const { h, list, at } = waiting(['가', '나']);
    const [a, b] = list;
    press(h, a.id);
    h.advance(SEC);
    h.hub.startedAt = h.hub.now();
    if (off) h.end(a.id, { code: null, lost: true }); // PC 도 함께 꺼졌다
    h.store.tx(() => probeNow(h.hub, ENV));
    recoverRuns(h.hub);
    h.advance(SEC);
    assert.deepEqual(testing(h, list), [a]);
    assert.equal(probe(h, b.issue, b.id).trying, true);
    h.end(a.id, full());
    assert.ok(probe(h, b.issue, b.id).failed);
    assert.equal(limits(h)[0].resets_at, at);
  }
});

// 가 는 모델 하나의 한도와 전체 한도에, 나 는 전체 한도에만 걸렸다
function twoLimits() {
  const h = makeHub();
  const [a, b] = [lead(h, '가', 'claude-opus'), lead(h, '나')];
  const [one, all] = [h.hub.now() + 90 * MIN, h.hub.now() + 60 * MIN];
  h.end(a.id, full(one, 'opus'));
  h.end(b.id, full(all));
  press(h, a.id);
  return { h, a, b, one, all };
}
test('모델 하나의 한도와 전체 한도에 함께 걸렸으면 시험 하나로 둘 다 풀고, 떨어지면 둘 다 그대로다', () => {
  const good = twoLimits();
  assert.equal(press(good.h, good.b.id).started, false);
  say(good.h, good.a.id); good.h.advance(5 * SEC);
  assert.deepEqual(statuses(good.h, [good.a, good.b]), ['running', 'running']);
  const { h, a, b, one, all } = twoLimits();
  h.end(a.id, full());
  assert.deepEqual(limits(h).map((limit) => limit.resets_at), [one, all]);
  assert.deepEqual(probe(h, a.issue, a.id), probe(h, b.issue, b.id));
  assert.equal(probe(h, b.issue, b.id).trying, false);
});

test('한도를 기다리지 않는 배정, 직접 멈춘 배정, 완료한 문제는 거절하고 되살리지 않는다', () => {
  const h = makeHub();
  const [a, b, finished, other] = ['가', '나', '다', '라'].map((name) => lead(h, name));
  h.ok(finished.id, 'report', done()); h.end(finished.id);
  h.ok(finished.root, 'accept', { id: finished.id }); h.ok(finished.root, 'report', { result: 'done', summary: '끝' }); h.end(finished.root);
  complete(h.hub, finished.issue);
  assert.throws(() => press(h, a.id), /기다리는 배정이 아닙니다/, '도는 배정');
  for (const item of [a, b, other]) h.end(item.id, full(h.hub.now() + 60 * MIN));
  stopIssue(h.hub, a.issue);
  for (const id of [a.id, a.root, finished.id, finished.root]) assert.throws(() => press(h, id), /기다리는 배정이 아닙니다/);
  assert.equal(probe(h, a.issue, a.id), null);
  assert.throws(() => press(h, 9999), /없는 번호/);
  press(h, b.id); say(h, b.id); h.advance(5 * MIN);
  assert.deepEqual(statuses(h, [a, b, finished, other]), ['cancelled', 'running', 'accepted', 'running']);
  assert.equal(h.store.get('issues', finished.issue).status, 'done');
  assert.deepEqual([a, finished].map((item) => runs(h, item.id)), [1, 1]);
});

test('인터넷을 기다리는 배정에는 다시 해 보기가 없다', () => {
  const h = makeHub();
  const a = lead(h, '가');
  h.end(a.id, env('network'));
  assert.equal(probe(h, a.issue, a.id), null);
  assert.throws(() => tryNow(h.hub, a.id), /기다리는 배정이 아닙니다/);
});

test('시험하고 떨어지고 되어도 배정의 모델과 AI 회사는 그대로다', () => {
  const { h, list: [a] } = waiting(['가']);
  const of = () => { const { provider, model, effort } = h.get(a.id); return { provider, model, effort }; };
  const before = of();
  press(h, a.id); assert.deepEqual(of(), before);
  h.end(a.id, full()); h.advance(MIN);
  press(h, a.id); say(h, a.id);
  assert.deepEqual(of(), before);
});

test('시험의 시작과 결과를 같은 한도를 기다리는 문제마다 알린다', () => {
  const { h, list: [a, b] } = waiting(['가', '나']);
  let told = [];
  h.hub.on('change', (id) => told.push(id));
  press(h, a.id);
  assert.ok(told.includes(b.issue));
  told = [];
  h.end(a.id, full());
  assert.ok(told.includes(a.issue) && told.includes(b.issue));
});

test('앞 버전의 DB 에서 기다리던 한도도 그대로 올라온다', (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-old-')), 'hub.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const before = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN asked'));
  for (let n = 0; n < before; n += 1) { old.exec(MIGRATIONS[n]); old.prepare('INSERT INTO schema_version VALUES (?, 1)').run(n + 1); }
  old.exec("INSERT INTO limits (provider, scope, resets_at, created_at) VALUES ('claude', '*', 5, 1)");
  old.close();
  const store = new Store(file);
  t.after(() => { store.close(); fs.rmSync(path.dirname(file), { recursive: true, force: true }); });
  const { asked, again_at: againAt, failed, resets_at: resetsAt, active } = store.get('limits', 1);
  assert.deepEqual([asked, againAt, failed, resetsAt, active, store.version], [0, null, null, 5, 1, MIGRATIONS.length]);
});
