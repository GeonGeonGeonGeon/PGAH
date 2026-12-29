// 왜 기다리는지: 까닭과 풀리는 조건, 막고 있는 작업, 그 작업이 내 답을 기다리는지. 토큰과 프로세스를 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done } from './helpers.js';
import { requestApproval } from '../server/core/approvals.js';
import { complete, hold, retry, setIssueModels, stop } from '../server/core/control.js';
import { assignmentDetail, issueView, listIssues, stateView } from '../server/core/view.js';
import { answerFromUser, askedToUser } from '../server/core/questions.js';
import { issuesBehind, waitReason } from '../server/core/schedule.js';

const [X, Y] = ['src/x.js', 'src/y.js'];
const ask = (text = '순서는?') => ({ text, why: '애매함', options: ['가', '나'] });
const finish = (h, id) => { h.ok(id, 'report', done('끝')); h.end(id); };

function start() {
  const h = makeHub();
  h.agent('화면', ['src']);
  return h;
}
// 제목이 있는 문제 하나와 그 담당의 배정들
function given(h, title, count = 1) {
  const { id, root } = h.issue(title);
  h.ok(root, 'save_issue', { title, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '된다' }] });
  h.ok(root, 'delegate', { assignments: Array.from({ length: count }, (_, index) => job('화면', ['src'], { goal: `${title} ${index + 1}` })) });
  h.end(root);
  const leads = h.store.all("SELECT id FROM assignments WHERE issue_id = ? AND role = 'lead' ORDER BY id", id).map((item) => item.id);
  return { id, root, leads, lead: leads[0] };
}
const reason = (h, id) => waitReason(h.hub, h.get(id));
// 담당이 위로 묻고, 오너가 그것을 사용자에게 묻는다
function askUser(h, { root, lead }) {
  h.ok(lead, 'ask_up', { questions: [ask()] }); h.end(lead);
  h.ok(root, 'ask_user', { questions: [ask()] }); h.end(root);
  assert.deepEqual([h.status(lead), h.status(root)], ['waiting_answer', 'waiting_answer']);
}

test('같은 파일: 막고 있는 문제의 제목과 배정을 알리고, 그 일이 끝나면 까닭도 사라진다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  const b = given(h, '글꼴 바꾸기');
  assert.equal(reason(h, a.lead), null, '도는 배정에는 까닭이 없다');
  h.take(a.lead, X); h.sleep(b.lead, X);
  assert.deepEqual(reason(h, b.lead), { why: "'색 바꾸기' 작업이 같은 파일을 고치는 중 · 끝나면 시작", by: a.lead, needsMe: false });
  finish(h, a.lead);
  assert.equal(h.status(b.lead), 'running');
  assert.equal(reason(h, b.lead), null);
});

test('같은 문제 안의 배정이 막으면 제목 대신 번호 붙은 이름으로 부른다', () => {
  const h = start();
  const { leads: [a, b] } = given(h, '색 바꾸기', 2);
  h.take(b, X); h.sleep(a, X);
  assert.equal(reason(h, a).why, "이 문제의 '화면 (2)' 배정이 같은 파일을 고치는 중 · 끝나면 시작");
});

test('막는 작업이 내 답을 기다리면 needsMe 가 참이고, 답하면 거짓이 된다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  const b = given(h, '글꼴 바꾸기');
  h.take(a.lead, X); h.sleep(b.lead, X);
  h.ok(a.lead, 'ask_up', { questions: [ask()] }); h.end(a.lead);
  assert.equal(reason(h, b.lead).needsMe, false, '오너가 답할 수도 있는 동안은 내 답이 필요한 것이 아니다');
  h.ok(a.root, 'ask_user', { questions: [ask()] }); h.end(a.root);
  assert.deepEqual(reason(h, b.lead), { why: "'색 바꾸기' 작업이 같은 파일을 고치다 내 답을 기다리는 중 · 답하면 이어 가고, 끝나면 시작", by: a.lead, needsMe: true });
  hold(h.hub, a.id, true);
  assert.equal(reason(h, b.lead).needsMe, true, '보류해 둔 문제여도 막고 있는 것은 같다');
  answerFromUser(h.hub, a.id, askedToUser(h.hub, a.id).map(({ id }) => ({ id, answer: '가' })));
  assert.equal(reason(h, b.lead).needsMe, false);
});

test('막는 작업이 명령 확인을 기다리거나, 그 작업자가 승인을 기다려도 알린다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  const b = given(h, '글꼴 바꾸기');
  h.take(a.lead, X); h.sleep(b.lead, X);
  const danger = (id) => requestApproval(h.hub, { assignment: h.get(id), run: h.live(id).run, kind: 'danger', title: '지움', body: { command: 'rm -rf x', reason: '지움' } });
  const first = danger(a.lead);
  assert.equal(reason(h, b.lead).needsMe, true);
  h.store.update('approvals', first, { status: 'approved' });
  assert.equal(reason(h, b.lead).needsMe, false);
  h.ok(a.lead, 'delegate', { assignments: [job('일꾼', ['src/w.js'])] }); h.end(a.lead);
  assert.equal(reason(h, b.lead).needsMe, false);
  danger(h.child(a.lead, '일꾼'));
  assert.deepEqual([reason(h, b.lead).needsMe, reason(h, b.lead).by], [true, a.lead], '막고 있는 것은 자리를 쥔 담당이다');
});

test('막는 작업이 상관없이 돌고 있으면, 그 문제에 물어볼 것이 있어도 답하면 풀린다고 하지 않는다', () => {
  const h = start();
  const a = given(h, '색 바꾸기', 2);
  const b = given(h, '글꼴 바꾸기');
  h.take(a.leads[0], X); h.sleep(b.lead, X);
  askUser(h, { root: a.root, lead: a.leads[1] });
  assert.equal(h.status(a.leads[0]), 'running');
  assert.equal(reason(h, b.lead).needsMe, false);
});

test('이어진 줄: 끝의 원인이 내 답이면 답할 문제를 가리키고, 바로 앞의 작업도 적는다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  const b = given(h, '글꼴 바꾸기');
  const c = given(h, '여백 바꾸기');
  h.take(a.lead, X); h.take(b.lead, Y);
  h.sleep(b.lead, X); h.sleep(c.lead, Y);
  assert.deepEqual(reason(h, c.lead), { why: "'글꼴 바꾸기' 작업이 같은 파일을 고치다 기다리는 중 · 끝나면 시작", by: b.lead, needsMe: false });
  askUser(h, a);
  assert.deepEqual(reason(h, c.lead), { why: "'글꼴 바꾸기' 작업이 같은 파일을 고치다 멈춤 · '색 바꾸기' 작업이 내 답을 기다리는 중 · 답하면 차례로 풀림", by: a.lead, needsMe: true });
  assert.deepEqual(issuesBehind(h.hub, a.id), [b.id, c.id], '줄 끝까지 알린다');
  assert.deepEqual(issuesBehind(h.hub, c.id), []);
});

test('돌고 도는 참조, 없어진 배정, 자기 자신을 가리켜도 끝난다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  const b = given(h, '글꼴 바꾸기');
  h.hub.paused = true;
  h.end(a.lead); h.end(b.lead);
  const point = (from, to, kind = 'paths') => h.store.update('assignments', from, { hold: kind, hold_ref: to });
  point(a.lead, b.lead); point(b.lead, a.lead);
  assert.deepEqual([reason(h, a.lead).by, reason(h, a.lead).needsMe], [b.lead, false]);
  assert.deepEqual([issuesBehind(h.hub, a.id), issuesBehind(h.hub, b.id)], [[b.id], [a.id]]);
  h.store.run('PRAGMA foreign_keys = OFF');
  point(a.lead, 9999); assert.equal(reason(h, a.lead), null);
  point(a.lead, null); assert.equal(reason(h, a.lead), null);
  point(a.lead, a.lead, 'session'); assert.equal(reason(h, a.lead), null, '돌고 있는 앞 실행이 없으면 낡은 까닭이다');
  h.store.update('assignments', a.lead, { hold: 'limit', hold_ref: 9999 }); assert.equal(reason(h, a.lead), null);
  h.store.update('assignments', a.lead, { hold: null, hold_ref: null }); assert.equal(reason(h, a.lead), null, '적힌 까닭이 없으면 지어내지 않는다');
});

test('막던 배정이 끝났는데 다시 정해지기 전이면 낡은 까닭을 보이지 않고, 멈추는 중이면 그렇게 적는다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  const b = given(h, '글꼴 바꾸기');
  h.take(a.lead, X); h.sleep(b.lead, X);
  h.runner.stop = () => {};
  stop(h.hub, a.lead);
  assert.deepEqual(reason(h, b.lead), { why: "'색 바꾸기' 작업이 멈추는 중 · 완전히 끝나면 시작", by: a.lead, needsMe: false });
  h.hub.paused = true;
  h.end(a.lead, { code: 1 });
  assert.deepEqual([h.status(b.lead), h.get(b.lead).hold_ref, reason(h, b.lead)], ['queued', a.lead, null]);
});

test('앞의 대화: 대화를 이어 쓰는 배정을 알린다', () => {
  const h = start();
  const { root, lead: a } = given(h, '색 바꾸기');
  h.events(a, [{ kind: 'text', text: '시작' }]);
  h.end(a, { code: 1, outcome: { error: { kind: 'fatal', message: '안 됨' } } });
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'])] }); h.end(root);
  retry(h.hub, a);
  assert.equal(h.get(a).hold, 'session');
  assert.deepEqual(reason(h, a), { why: "이 문제의 '화면 (2)' 배정이 같은 대화를 이어 쓰는 중 · 끝나면 시작", by: h.get(a).hold_ref, needsMe: false });
});

test('한도는 limits 의 번호로 읽어 배정으로 착각하지 않고, 풀리면 까닭도 사라진다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  h.end(a.lead, { code: 1, outcome: { limit: { scope: '*', window: 'five_hour', resetsAt: 2_000_000 } } });
  const late = h.issue('나중 일');
  const limited = { why: '한도 충전 기다림 · 충전되면 이어서', by: null, needsMe: false };
  assert.deepEqual([h.status(a.lead), h.get(late.root).hold], ['waiting_limit', 'limit']);
  assert.deepEqual([reason(h, a.lead), reason(h, late.root)], [limited, limited]);
  assert.deepEqual(issuesBehind(h.hub, a.id), []);
  h.advance(5_000_000);
  h.advance(5_000_000);
  assert.deepEqual([reason(h, a.lead), reason(h, late.root)], [null, null]);
});

test('인터넷 끊김, 오류 뒤의 쉼, 차례 기다림을 기록대로 나눈다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  h.end(a.lead, { code: 1, outcome: { error: { message: '알 수 없는 오류' } } });
  assert.equal(h.get(a.lead).hold, 'delay');
  assert.match(reason(h, a.lead).why, /^오류로 멈춰 잠깐 쉬는 중 · 잠시 뒤 저절로 다시 시작$/);
  h.advance(600_000);
  h.end(a.lead, { code: 1, outcome: { error: { kind: 'network', message: '끊김' } } });
  assert.match(reason(h, a.lead).why, /^인터넷 연결 기다림 · 인터넷이 연결되면 이어서$/);
  const later = h.issue('나중 일');
  h.store.update('assignments', later.root, { hold: 'delay', hold_ref: null });
  assert.match(reason(h, later.root).why, /^한꺼번에 몰리지 않게 차례로 시작하는 중/);
});

test('모델이 없거나 도구 검사가 준비되지 않으면 그것을 알린다', () => {
  const h = start();
  h.hub.paused = true;
  const a = h.issue('색 바꾸기');
  h.store.setSetting('roles', {});
  h.hub.paused = false; h.hub.tick();
  assert.equal(h.get(a.root).hold, 'model');
  assert.deepEqual(reason(h, a.root), { why: '쓸 모델이 정해지지 않음 · 모델을 고르면 시작', by: null, needsMe: true });
  h.runner.blocked = () => ({ hold: 'checking' });
  setIssueModels(h.hub, a.id, { owner: { id: 'claude-haiku', effort: null } });
  assert.equal(reason(h, a.root).why, '도구 검사를 확인하는 중 · 끝나면 시작');
  h.runner.blocked = () => ({ hold: 'guard' }); h.hub.tick();
  assert.match(reason(h, a.root).why, /고장 나 시작하지 않음 .*재시작/);
  h.runner.blocked = () => null; h.hub.tick();
  assert.equal(h.status(a.root), 'running');
});

test('재시작을 기다리면 누를 것과 까닭을 알리고, 사용자가 풀 수 있는 것으로 센다', () => {
  const h = start();
  h.hub.code = { old: () => [{ area: 'server', id: 'a' }], passed: () => false };
  const { id, root } = h.issue('색 바꾸기');
  h.ok(root, 'save_issue', { title: '색 바꾸기', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '된다' }] });
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { afterRestart: '고친 것이\n재시작해야 적용됨' })] }); h.end(root);
  const lead = h.child(root, '화면');
  const why = "허브 재시작을 기다림 · 왼쪽 아래 '서버 재시작'을 누르면 저절로 이어서 함 · 까닭: 고친 것이 재시작해야 적용됨";
  assert.deepEqual(reason(h, lead), { why, by: null, needsMe: true });
  const { progress, blocker, of, ...view } = shown(h, id);
  assert.deepEqual([progress, view.why, blocker, of(lead).line], ['대기', why, null, why]);
  h.hub.startedAt += 1;
  assert.match(reason(h, lead).why, /^재시작했지만 필요한 코드가 아직 적용되지 않음 · '서버 재시작'을 한 번 더/);
  h.hub.code.passed = () => true; h.hub.tick();
  assert.equal(reason(h, lead), null);
});

// ── 화면에 나가는 자료 ── 두 목록과 문제 화면이 같은 까닭을 말하는지 보고, 그것을 준다
function shown(h, id) {
  const { why, blocker, assignments, progress } = issueView(h.hub, id);
  const listed = listIssues(h.hub).items.find((item) => item.id === id);
  assert.deepEqual([listed.why, listed.blocker], [why, blocker], '최근 작업 목록');
  const row = stateView(h.hub).issues.find((item) => item.id === id);
  if (row) assert.deepEqual([row.why, row.blocker], [why, blocker], '프로젝트 목록');
  return { why, blocker, progress, of: (assignment) => assignments.find((item) => item.id === assignment) };
}

test('화면 자료: 목록·문제·배정에 까닭과 막고 있는 작업이 약속한 모양으로 나간다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  const b = given(h, '글꼴 바꾸기');
  h.take(a.lead, X); h.sleep(b.lead, X);
  h.shell(a.lead, 'npm test');
  const { why, blocker, progress, of } = shown(h, b.id);
  assert.deepEqual([progress, why], ['대기', "'색 바꾸기' 작업이 같은 파일을 고치는 중 · 끝나면 시작"]);
  assert.deepEqual(Object.keys(blocker), ['assignmentId', 'issueId', 'title', 'name', 'line', 'needsMe']);
  assert.deepEqual([blocker.assignmentId, blocker.issueId, blocker.title, blocker.name, blocker.needsMe], [a.lead, a.id, '색 바꾸기', '화면', false]);
  assert.equal(blocker.line, shown(h, a.id).of(a.lead).line, '막고 있는 배정이 지금 하는 일');
  assert.deepEqual([of(b.lead).line, of(b.lead).blocker, of(b.root).blocker], [why, blocker, null]);
  assert.deepEqual(assignmentDetail(h.hub, b.lead).blocker, blocker);
  assert.deepEqual([shown(h, a.id).why, shown(h, a.id).blocker], [null, null], '도는 문제에는 없다');

  askUser(h, a);
  assert.deepEqual([shown(h, b.id).blocker.needsMe, shown(h, b.id).blocker.line], [true, '답을 기다림']);
  assert.match(shown(h, b.id).why, /내 답을 기다리는 중 · 답하면/);
  hold(h.hub, a.id, true); hold(h.hub, b.id, true);
  assert.equal(shown(h, b.id).blocker.needsMe, true, '보류한 문제끼리도 그대로다');

  h.runner.stop = () => {};
  stop(h.hub, a.lead);
  assert.equal(shown(h, b.id).of(b.lead).blocker, null, '실행이 없는 배정을 멈추면 바로 풀린다');
  stop(h.hub, b.root);
  assert.equal(shown(h, b.id).blocker, null);
  complete(h.hub, b.id);
  assert.deepEqual([shown(h, b.id).why, shown(h, b.id).blocker], [null, null], '끝난 문제');
});

test('화면 자료: 기다리는 배정이 여럿이면 내가 풀 수 있는 것을, 그다음 먼저 줄 선 것을 고르고, 배정마다의 까닭은 따로 나간다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  const b = given(h, '글꼴 바꾸기');
  const c = given(h, '여백 바꾸기', 2);
  h.take(a.lead, X); h.take(b.lead, Y);
  h.sleep(c.leads[0], X); h.advance(10); h.sleep(c.leads[1], Y);
  assert.equal(shown(h, c.id).blocker.title, '색 바꾸기', '먼저 줄 선 것');
  askUser(h, b);
  const { blocker, why, of } = shown(h, c.id);
  assert.deepEqual([blocker.title, blocker.needsMe], ['글꼴 바꾸기', true]);
  assert.match(why, /'글꼴 바꾸기' 작업이/);
  assert.deepEqual(c.leads.map((id) => of(id).blocker.title), ['색 바꾸기', '글꼴 바꾸기']);
});

test('화면 자료: 돌고 도는 참조와 없어진 배정에서도 목록이 나온다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  const b = given(h, '글꼴 바꾸기');
  h.hub.paused = true;
  h.end(a.lead); h.end(b.lead);
  h.store.update('assignments', a.lead, { hold: 'paths', hold_ref: b.lead });
  h.store.update('assignments', b.lead, { hold: 'paths', hold_ref: a.lead });
  assert.deepEqual([shown(h, a.id).blocker.title, shown(h, b.id).blocker.title], ['글꼴 바꾸기', '색 바꾸기']);
  h.store.update('assignments', a.lead, { hold_ref: 9999 });
  assert.deepEqual([shown(h, a.id).blocker, shown(h, a.id).why], [null, '업데이트가 끝나기를 기다림']);
});

test('기다리는 문제가 아주 많아도 목록이 금방 나온다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  h.take(a.lead, X);
  const waiting = Array.from({ length: 25 },(_, index) => given(h, `뒤 ${index}`));
  for (const { lead } of waiting) h.sleep(lead, X);
  askUser(h, a);
  const measure = () => { const from = performance.now(); assert.ok(stateView(h.hub).issues.length > 25);return performance.now() - from; };
  measure();
  const ms = Math.min(measure(), measure(), measure());
  assert.ok(ms < 500, `목록 한 번에 ${Math.round(ms)}ms`);
});

test('막는 쪽이 바뀌면 기다리는 문제에도 바뀜을 알린다', () => {
  const h = start();
  const a = given(h, '색 바꾸기');
  const b = given(h, '글꼴 바꾸기');
  const other = given(h, '상관없는 일');
  h.take(a.lead, X); h.sleep(b.lead, X);
  const seen = new Set();
  h.hub.on('change', (id) => seen.add(id));
  askUser(h, a);
  assert.ok(seen.has(a.id) && seen.has(b.id));
  assert.ok(!seen.has(other.id));
  h.hub.touch(null);
});
