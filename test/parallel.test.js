// 담당 한 명이 여러 배정을 함께 하는 경우: 동시 실행, 대화, 비용, 화면의 이름. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, later } from './helpers.js';
import { decide, requestApproval } from '../server/core/approvals.js';
import { retry, sendMessage, stop } from '../server/core/control.js';
import { fail } from '../server/core/runs.js';
import { changesView } from '../server/core/diff.js';
import { issueView, logView, stateView } from '../server/core/view.js';

// 담당 '화면' 에게 경로마다 배정 하나씩 맡긴 문제
function given(paths, level = 'L1', extra = {}) {
  const h = makeHub();
  h.agent('화면');
  const { id, root } = h.issue();
  h.card(root, level);
  h.ok(root, 'delegate', { assignments: paths.map((path) => job('화면', [path], { goal: `${path} 를 고친다`, ...extra })) }); h.end(root);
  return { h, id, root, ids: h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").map((item) => item.id) };
}
const last = (h) => h.store.one("SELECT max(id) AS id FROM assignments WHERE role = 'lead'").id;
const sessionOf = (h, id) => h.store.one('SELECT session_id FROM runs WHERE assignment_id = ? ORDER BY id DESC LIMIT 1', id).session_id;
const finish = (h, id, summary) => { h.ok(id, 'report', done(summary)); h.end(id); };
const crash = (h, id) => { const run = h.live(id).run.id; fail(h.hub, id, '안 됨'); h.runner.end(run); };

test('같은 담당의 배정 둘은 경로가 겹치지 않으면 서로 다른 대화로 함께 돈다', () => {
  const { h, root, ids: [a, b] } = given(['src/a', 'src/b']);
  assert.deepEqual([a, b].map(h.status), ['running', 'running']);
  assert.notEqual(sessionOf(h, a), sessionOf(h, b));
  assert.match(h.prompt(b), /목표: src\/b 를 고친다/);
  finish(h, a);
  assert.equal(h.status(root), 'waiting_children', '모두 끝나야 오너를 깨운다');
  finish(h, b);
  assert.match(h.prompt(root), new RegExp(`보고 #${a}[\\s\\S]*보고 #${b}`));
});

test('경로가 겹쳐도 함께 돌고, 같은 파일만 앞의 것이 끝난 뒤에 고친다', () => {
  const { h, ids: [a, b, c] } = given(['src/a', 'src/a/x.js', 'src/c']);
  assert.deepEqual([a, b, c].map(h.status), ['running', 'running', 'running']);
  h.take(a, 'src/a/x.js');
  h.sleep(b, 'src/a/x.js');
  assert.equal(h.get(b).hold_ref, a);
  finish(h, a);
  assert.equal(h.status(b), 'running');
});

test('다른 문제의 검증 배정 둘은 함께 시작되고, 같은 시험 파일을 고칠 때만 뒤의 것이 기다린다', () => {
  // 문제마다 검증 담당에게 시험 경로를 하나씩 맡긴다
  const checks = (...paths) => {
    const h = makeHub();
    h.agent('테스트');
    return { h, ids: paths.map((path) => { const { root } = h.issue(); h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job('테스트', [path])] }); h.end(root); return h.child(root, '테스트'); }) };
  };
  const apart = checks('test/login.test.js', 'test/cart.test.js');
  assert.deepEqual(apart.ids.map(apart.h.status), ['running', 'running']);
  apart.h.take(apart.ids[0], 'test/login.test.js');
  apart.h.take(apart.ids[1], 'test/cart.test.js');

  // 폴더를 통째로 받아도 함께 시작하지만, 같은 파일에서 만나면 뒤의 것이 기다린다
  const { h, ids: [a, b] } = checks('test', 'test');
  assert.deepEqual([a, b].map(h.status), ['running', 'running']);
  h.take(a, 'test/helpers.js');
  h.take(b, 'test/cart.test.js');
  h.sleep(b, 'test/helpers.js');
  assert.equal(h.get(b).hold_ref, a);
  finish(h, a);
  assert.equal(h.status(b), 'running');
});

test('조사와 L2 계획에서도 한 담당에게 여러 배정을 주고, 담당이 여럿이면 거절한다', () => {
  const look = given(['.', '.'], 'L0', { readOnly: true });
  assert.deepEqual(look.ids.map(look.h.status), ['running', 'running']);
  look.h.refused(look.ids[0], 'delegate', { assignments: [job('일꾼', ['src'])] }, /readOnly/);
  look.h.ok(look.ids[0], 'delegate', { assignments: [job('일꾼', [], { readOnly: true })] });

  const h = makeHub();
  h.agent('화면'); h.agent('서버');
  const { root } = h.issue();
  h.card(root, 'L1');
  h.refused(root, 'delegate', { assignments: [job('화면', ['a']), job('서버', ['b'])] }, /담당 한 명이/);
  h.card(root, 'L2', []);
  h.ok(root, 'propose_plan', { level: 'L2', reason: '여럿', text: '계획', assignments: [job('화면', ['a']), job('화면', ['b'])] }); h.end(root);
  assert.deepEqual(h.store.all("SELECT status FROM assignments WHERE role = 'lead'").map((item) => item.status), ['running', 'running']);
});

test('끝난 배정의 대화는 새 배정 하나만 잇고, 함께 받은 다른 배정은 새 대화로 시작한다', () => {
  const { h, root, ids: [a] } = given(['src/a']);
  const first = sessionOf(h, a);
  finish(h, a);
  h.ok(root, 'accept', { id: a });
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/b']), job('화면', ['src/c'])] }); h.end(root);
  const c = last(h);
  assert.equal(h.live(c - 1).spec.session, first, '앞 배정의 대화를 잇는다');
  assert.equal(h.live(c).spec.session, null);
  const own = sessionOf(h, c);
  h.end(c); // 보고 없이 끝나 한 번 다시 깨운다
  assert.equal(h.live(c).spec.session, own, '자기 대화를 잇는다');
});

test('되돌려 보낼 수 있는 배정의 대화는 가져가지 않아, 되돌려 보내면 자기 대화로 함께 돈다', () => {
  const { h, root, ids: [a] } = given(['src/a']);
  const first = sessionOf(h, a);
  finish(h, a);
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/b'])] });
  const b = last(h);
  assert.equal(h.live(b).spec.session, null);
  h.ok(root, 'send_back', { id: a, reason: '빠짐' });
  assert.deepEqual([a, b].map(h.status), ['running', 'running']);
  assert.equal(h.live(a).spec.session, first);
});

test('실패한 배정의 대화를 새 배정이 쓰고 있으면, 다시 시도한 것은 그 대화가 끝나기를 기다린다', () => {
  const { h, root, ids: [a] } = given(['src/a']);
  h.events(a, [{ kind: 'text', text: '시작' }]);
  const first = sessionOf(h, a);
  crash(h, a);
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/b'])] }); h.end(root);
  const b = last(h);
  assert.equal(h.live(b).spec.session, first);
  retry(h.hub, a);
  assert.deepEqual([h.status(a), h.get(a).hold, h.get(a).hold_ref], ['queued', 'session', b]);
  finish(h, b);
  assert.equal(h.live(a).spec.session, first);
});

test('대화가 사라지면 앞 배정의 대화로 옮겨 가지 않고 배정 내용을 다시 담는다', () => {
  const { h, root, ids: [a, b] } = given(['src/a', 'src/b']);
  finish(h, a);
  h.events(b, [{ kind: 'text', text: '시작' }]);
  finish(h, b);
  h.ok(root, 'accept', { id: a });
  h.ok(root, 'send_back', { id: b, reason: '빠짐' });
  h.events(b, [{ kind: 'text', text: '다시' }]);
  h.end(b, { code: 1, outcome: { error: { kind: 'session', message: '대화를 찾을 수 없음' } } });
  h.advance(6000);
  assert.equal(h.live(b).spec.session, null);
  assert.match(h.prompt(b), /목표: src\/b 를 고친다/);
});

test('함께 도는 배정의 비용은 대화마다 따로 세고, 이어받은 대화는 늘어난 만큼만 센다', () => {
  const { h, id, root, ids: [a, b] } = given(['src/a', 'src/b']);
  const pay = (who, cost) => h.events(who, [{ kind: 'text', text: 'x' }, { kind: 'result', cost, tokens: { input: cost * 100 }, tokensCumulative: true }]);
  pay(a, 1); pay(b, 5);
  h.end(b); pay(b, 6);
  h.end(a); pay(a, 1.5);
  finish(h, a); finish(h, b);
  h.ok(root, 'accept', { id: a }); h.ok(root, 'accept', { id: b });
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/c'])] }); h.end(root);
  const c = last(h);
  pay(c, sessionOf(h, c) === sessionOf(h, b) ? 8 : 3.5);
  assert.deepEqual(h.store.all('SELECT cost FROM runs WHERE assignment_id > ? AND cost IS NOT NULL ORDER BY id', root).map((run) => run.cost), [1, 5, 1, 0.5, 2]);
  assert.equal(issueView(h.hub, id).cost, 9.5);
});

test('멈춘 일과 겹치지 않으면 같은 담당에게 다른 일을 맡길 수 있다', async () => {
  const { h, root, ids: [a, b] } = given(['src/a', 'src/b']);
  const run = h.live(a).run.id;
  stop(h.hub, a);
  assert.equal(h.status(b), 'running');
  h.runner.end(run, { code: 1 });
  await later();
  assert.match(h.prompt(root), /취소 #/);
  h.refused(root, 'delegate', { assignments: [job('화면', ['src/a/x.js'])] }, /사용자가 멈춘 일/);
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/c'])] });
});

test('멈추는 중인 앞 실행이 끝나야 같은 담당의 새 배정이 시작된다', async () => {
  const { h, id, root, ids: [a] } = given(['src/a']);
  const run = h.live(a).run.id;
  h.runner.stop = () => {}; // 아직 꺼지지 않았다
  stop(h.hub, a);
  h.advance(1000);
  sendMessage(h.hub, id, { text: '다시 해 줘' });
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/a'])] });
  assert.deepEqual([h.status(last(h)), h.get(last(h)).hold], ['queued', 'session']);
  h.runner.end(run, { code: 1 });
  assert.equal(h.status(last(h)), 'running');
});

test('앞 버전이 올린 나누기 승인이 남아 있어도 같은 일이 두 번 시작되지 않는다', () => {
  const { h, ids: [a] } = given(['src']);
  const list = [job('일꾼', ['src/a'])];
  const old = requestApproval(h.hub, { assignment: h.get(a), kind: 'split', title: '나누기', body: { level: 'L2', reason: '나눔', text: '계획', paths: ['src'], assignments: list } });
  h.ok(a, 'delegate', { assignments: list });
  assert.equal(h.store.get('approvals', old).status, 'withdrawn');
  assert.throws(() => decide(h.hub, old, { approve: true }), /이미 처리한/);
});

test('이름이 같은 배정은 화면에서 번호로 구별된다', () => {
  const { h, id, root, ids: [a, b] } = given(['src/a', 'src/b']);
  const names = (list) => list.map((item) => item.name);
  assert.deepEqual(names(issueView(h.hub, id).assignments), ['오너', '화면', '화면 (2)']);
  assert.equal(stateView(h.hub).issues[0].who, '화면의 일 2개');
  h.shell(a, 'ls a'); h.shell(b, 'ls b');
  assert.deepEqual(logView(h.hub, { issueId: id, after: h.store.one('SELECT max(id) AS id FROM messages').id }).items.map((item) => item.who), ['화면', '화면 (2)']);
  assert.deepEqual(logView(h.hub, { assignmentId: b }).items.map((item) => item.who), ['화면 (2)']);
  for (const [who, file] of [[a, 'src/a/x.js'], [b, 'src/b/x.js']]) {
    h.ok(who, 'report', done('고침', { changedFiles: [file], checks: [{ id: 'C1', level: '판단', what: '봄' }] }));
    h.end(who, { changes: [{ path: file, before: 'h1', after: 'h2', touched: true }] });
  }
  for (const who of [a, b]) h.ok(root, 'accept', { id: who });
  assert.deepEqual(names(changesView(h.hub, id).scopes), ['화면', '화면 (2)']);
  h.ok(root, 'report', { result: 'done', summary: '끝', commitMessage: '고침' }); h.end(root);
  const { result } = issueView(h.hub, id).messages.at(-1);
  assert.deepEqual(names(result.originals), ['화면', '화면 (2)']);
  assert.deepEqual(result.checks.map((check) => check.by), ['화면', '화면 (2)']);
});
