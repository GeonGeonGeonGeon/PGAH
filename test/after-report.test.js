// 보고한 턴에서 할 일이 더 생긴 경우와, 앞 버전이 올린 새 담당 카드가 여럿 남은 경우. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, risk } from './helpers.js';
import { answerFromUser, askedTo, askedToUser } from '../server/core/questions.js';
import { complete, retry, sendMessage } from '../server/core/control.js';
import { setRoles } from '../server/core/models.js';
import { decide, pendingOf, requestApproval } from '../server/core/approvals.js';
import { lastReport } from '../server/core/evidence.js';
import { lastVerification } from '../server/core/verify.js';
import { fail } from '../server/core/runs.js';

const END = { result: 'done', summary: '끝' };
const question = { text: '색은?', why: '정해진 것이 없음', options: ['파랑', '빨강'] };
const plan = { level: 'L2', reason: '나눔', text: '계획', risk, assignments: [job('화면')] };

function started(level = 'L1') {
  const h = makeHub();
  h.agent('화면');
  const { id, root } = h.issue();
  h.card(root, level);
  return { h, id, root };
}
// 담당까지 맡긴 상태
function withLead() {
  const { h, id, root } = started();
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  return { h, id, root, lead: h.child(root, '화면') };
}
const crash = (h, id) => { const run = h.live(id).run.id; fail(h.hub, id, '안 됨'); h.runner.end(run); };

test('보고한 뒤 맡기면 앞의 보고는 거두고, 하위가 끝난 다음 다시 보고받는다', () => {
  const { h, id, root } = started();
  h.ok(root, 'report', END);
  assert.match(h.ok(root, 'delegate', { assignments: [job('화면')] }), /앞서 낸 보고는 거뒀습니다/);
  h.end(root);
  const lead = h.child(root, '화면');
  assert.equal(h.status(root), 'waiting_children');
  assert.equal(lastReport(h.hub, root), null);
  assert.throws(() => complete(h.hub, id), /진행 중/);
  h.ok(lead, 'report', done()); h.end(lead);
  assert.match(h.prompt(root), /보고 #/);
  h.ok(root, 'accept', { id: lead });
  assert.doesNotMatch(h.ok(root, 'report', END), /거뒀습니다/); h.end(root);
  assert.equal(h.status(root), 'reported');
});

test('담당이 보고한 뒤 나누면 작업자의 결과를 받아 다시 보고한다', () => {
  const { h, root, lead } = withLead();
  h.ok(lead, 'report', done());
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); h.end(lead);
  assert.equal(h.status(lead), 'waiting_children');
  assert.equal(h.status(root), 'waiting_children');
  const worker = h.child(lead, '일꾼');
  h.ok(worker, 'report', done('나눈 일 끝')); h.end(worker);
  assert.match(h.prompt(lead), /나눈 일 끝/);
});

test('보고한 뒤 계획이나 실패를 올리면 사용자의 답을 기다린다', () => {
  const planned = started('L2');
  planned.h.ok(planned.root, 'report', END);
  planned.h.ok(planned.root, 'propose_plan', plan); planned.h.end(planned.root);
  assert.equal(planned.h.status(planned.root), 'waiting_answer');
  decide(planned.h.hub, pendingOf(planned.h.hub, planned.root)[0].id, { approve: true });
  assert.equal(planned.h.status(planned.root), 'waiting_children');

  const { h, root, lead } = withLead();
  crash(h, lead);
  h.ok(root, 'report', END);
  h.ok(root, 'raise_failure', { id: lead, cause: '못 찾음', smaller: job('화면') }); h.end(root);
  assert.equal(h.status(root), 'waiting_answer');
  decide(h.hub, pendingOf(h.hub, root)[0].id, { approve: true, choice: 'retry' });
  assert.deepEqual([h.status(root), h.status(lead)], ['waiting_children', 'running']);
});

test('승인을 기다리는 안을 올린 턴에서는 보고를 받지 않는다. 다음 턴의 보고는 받는다', () => {
  const { h, id, root } = started('L2');
  h.ok(root, 'propose_plan', plan);
  h.refused(root, 'report', END, /L2 계획[\s\S]*턴을 끝내세요/);
  h.end(root);
  assert.equal(h.status(root), 'waiting_answer');
  sendMessage(h.hub, id, { text: '이 계획은 왜 필요해?' });
  h.ok(root, 'report', { result: 'done', summary: '까닭은 이렇습니다' }); h.end(root);
  assert.equal(h.status(root), 'reported');
  assert.equal(pendingOf(h.hub, root).length, 1, '계획은 그대로 남아 있다');
});

test('담당이 보고한 뒤 위로 물으면 답을 받아 이어서 한다', () => {
  const { h, root, lead } = withLead();
  h.ok(lead, 'report', done());
  h.ok(lead, 'ask_up', { questions: [question] }); h.end(lead);
  assert.equal(h.status(lead), 'waiting_answer');
  h.ok(root, 'answer', { id: `Q${askedTo(h.hub, root)[0].id}`, answer: '파랑', basis: 'R1' });
  assert.match(h.prompt(lead), /색은\?[\s\S]*→ 파랑/);
});

test('보고한 턴이 끝나기 전에 사용자가 실패한 하위를 다시 시도하면 그 결과까지 받는다', () => {
  const { h, id, lead } = withLead();
  h.store.update('issues', id, { level: 'L2', plan: { level: 'L2', paths: ['src'] } });
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); h.end(lead);
  const worker = h.child(lead, '일꾼');
  crash(h, worker);
  h.ok(lead, 'report', done());
  retry(h.hub, worker);
  h.end(lead);
  assert.equal(h.status(lead), 'waiting_children');
  h.ok(worker, 'report', done('이번엔 됨')); h.end(worker);
  assert.match(h.prompt(lead), /이번엔 됨/);
});

// 앞 버전의 오너가 올려 둔 새 담당 카드. 지금은 묻지 않고 만들지만, 남아 있는 카드는 계속 처리한다
const propose = (h, root, name) => requestApproval(h.hub, { assignment: h.get(root), run: h.live(root).run, kind: 'agent', title: `새 담당: ${name}`, body: { name, area: `${name} 영역`, paths: [], why: '없음' } });
const cards = (h, root) => pendingOf(h.hub, root).map((card) => card.body.name);
const card = (h, root, name) => pendingOf(h.hub, root).find((item) => item.body.name === name).id;

test('보고한 뒤 사용자에게 물으면 보고는 나가고, 답이 오면 이어서 한다. 남아 있던 담당 카드도 같다', () => {
  const asked = started();
  asked.h.ok(asked.root, 'report', END);
  asked.h.ok(asked.root, 'ask_user', { questions: [question] }); asked.h.end(asked.root);
  assert.equal(asked.h.status(asked.root), 'reported');
  answerFromUser(asked.h.hub, asked.id, [{ id: askedToUser(asked.h.hub, asked.id)[0].id, answer: '파랑' }]);
  assert.equal(asked.h.status(asked.root), 'running');

  const { h, root } = started();
  h.ok(root, 'report', END);
  propose(h, root, '서버'); h.end(root);
  assert.equal(h.status(root), 'reported');
  decide(h.hub, pendingOf(h.hub, root)[0].id, { approve: true });
  assert.equal(h.status(root), 'running');
});

test('거둔 보고로는 검증하지 않고, 마지막 보고를 한 번 검증한 뒤 내보낸다', () => {
  const { h, id, root, lead } = withLead();
  const pick = { id: 'claude-haiku', effort: null };
  setRoles(h.hub, { owner: pick, lead: pick, worker: pick, verifier: pick });
  h.ok(lead, 'report', done('고침', { changedFiles: ['src/x.js'] }));
  h.end(lead, { changes: [{ path: 'src/x.js', before: 'h1', after: 'h2', touched: true }] });
  h.ok(root, 'accept', { id: lead });
  const last = { ...END, commitMessage: '고침' };
  h.ok(root, 'report', last);
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  assert.equal(lastVerification(h.hub, id), null);
  const again = h.child(root, '화면');
  h.ok(again, 'report', done()); h.end(again);
  h.ok(root, 'accept', { id: again });
  h.ok(root, 'report', last); h.end(root);
  const verifier = h.child(root, '검증자');
  assert.deepEqual([h.status(root), h.status(verifier)], ['waiting_children', 'running']);
  h.ok(verifier, 'report', { rules: [{ id: 'R1', kept: 'yes', why: '바뀐 내용' }], findings: [] }); h.end(verifier);
  assert.equal(h.status(root), 'reported');
  assert.equal(lastVerification(h.hub, id).status, 'clean');
});

test('남아 있던 카드와 같은 이름의 담당을 만들면 그 카드만 거둔다', () => {
  const { h, root } = started();
  propose(h, root, '서버'); propose(h, root, '디자인');
  h.ok(root, 'propose_agent', { name: '서버', area: 'API', paths: [], why: '없음' });
  assert.deepEqual(cards(h, root), ['디자인']);
});

for (const approve of [true, false]) test(`남아 있던 담당 카드 둘 가운데 하나만 ${approve ? '승인' : '거절'}하면 나머지를 기다리고, 둘 다 정해지면 이어서 한다`, () => {
  const { h, root } = started();
  propose(h, root, '서버'); propose(h, root, '디자인'); h.end(root);
  decide(h.hub, card(h, root, '서버'), { approve });
  assert.deepEqual(cards(h, root), ['디자인']);
  assert.equal(h.status(root), 'waiting_answer', '반만 정해진 채로 깨우지 않는다');
  decide(h.hub, card(h, root, '디자인'), { approve: true });
  assert.match(h.prompt(root), approve ? /승인됨\] 새 담당 '서버'[\s\S]*승인됨\] 새 담당 '디자인'/ : /승인 거절\] 새 담당 '서버'[\s\S]*승인됨\] 새 담당 '디자인'/);
});

test('턴이 끝나기 전에 하나를 정해도 나머지를 기다리고, 그동안 말을 걸면 바로 전한다', () => {
  const { h, id, root } = started();
  propose(h, root, '서버'); propose(h, root, '디자인');
  decide(h.hub, card(h, root, '서버'), { approve: true });
  h.end(root);
  assert.equal(h.status(root), 'waiting_answer');
  sendMessage(h.hub, id, { text: '서버부터 해 줘' });
  assert.match(h.prompt(root), /승인됨\] 새 담당 '서버'[\s\S]*서버부터 해 줘/);
  assert.deepEqual(cards(h, root), ['디자인'], '남은 카드는 그대로 있다');
});
