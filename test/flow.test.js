// 1단계 합격 기준: 위임 → 보고 → 되돌림 → 질문 → 취소. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, later } from './helpers.js';
import { answerFromUser, askedToUser, openItems } from '../server/core/questions.js';
import { complete, retry, sendMessage, stop, stopIssue, undoComplete } from '../server/core/control.js';
import { decide } from '../server/core/approvals.js';
import { lastReport } from '../server/core/evidence.js';

// L2 를 승인까지 끌고 가 담당 하나를 돌게 한다
function approved(h, paths = ['src']) {
  h.agent('화면');
  const { id, root } = h.issue();
  h.card(root, 'L2');
  h.ok(root, 'propose_plan', { level: 'L2', reason: '나눌 수 있음', text: '규칙 R1\n화면이 고침', assignments: [job('화면', paths)] });
  h.end(root);
  const approval = h.store.one("SELECT * FROM approvals WHERE status = 'pending'");
  decide(h.hub, approval.id, { approve: true });
  return { issue: id, root, lead: h.child(root, '화면'), approval };
}

test('L1: 오너 → 담당 → 보고 → 되돌림 → 받아들임 → 사용자 보고 → 완료', () => {
  const h = makeHub();
  h.agent('화면');
  const { id, root } = h.issue('저장 버튼이 안 눌려요');
  assert.match(h.prompt(root), /저장 버튼이 안 눌려요/);
  h.refused(root, 'delegate', { assignments: [job('화면')] }, /save_issue/);
  h.card(root, 'L1');
  h.refused(root, 'delegate', { assignments: [job('없는이')] }, /propose_agent/);
  h.ok(root, 'delegate', { assignments: [job('화면')] });
  h.end(root);
  assert.equal(h.status(root), 'waiting_children');
  const lead = h.child(root, '화면');
  assert.match(h.prompt(lead), /R1 \(해야 함\) 눌리게 한다/);
  h.ok(lead, 'report', done('첫 보고'));
  assert.equal(h.status(lead), 'running', '턴이 끝나야 보고가 확정된다');
  h.end(lead);
  assert.equal(h.status(lead), 'reported');
  assert.match(h.prompt(root), /첫 보고/);

  h.ok(root, 'send_back', { id: lead, reason: 'R1 이 빠짐' });
  h.end(root);
  assert.match(h.prompt(lead), /되돌려 보냄 1\/2[\s\S]*R1 이 빠짐/);
  assert.ok(h.live(lead).spec.session, '같은 대화를 잇는다');
  h.ok(lead, 'report', done('두 번째 보고')); h.end(lead);
  h.ok(root, 'send_back', { id: lead, reason: '또 빠짐' }); h.end(root);
  h.ok(lead, 'report', done('세 번째 보고')); h.end(lead);
  h.refused(root, 'send_back', { id: lead, reason: '세 번째' }, /이미 2번/);
  h.refused(root, 'report', { result: 'done', summary: '끝' }, /accept/);
  h.ok(root, 'accept', { id: lead });
  h.ok(root, 'report', { result: 'done', summary: '버튼이 눌립니다' });
  h.end(root);
  assert.equal(h.status(root), 'reported');
  assert.equal(h.store.one("SELECT text FROM messages WHERE sender = 'owner'").text, '버튼이 눌립니다');
  complete(h.hub, id);
  assert.equal(h.status(root), 'accepted');

  undoComplete(h.hub, id);
  assert.equal(h.status(root), 'reported');
  complete(h.hub, id);
  sendMessage(h.hub, id, { text: '다시 안 돼요' });
  assert.equal(h.store.get('issues', id).status, 'open');
  assert.match(h.prompt(root), /다시 안 돼요/);
});

test('형식이 틀린 보고는 그 자리에서 이유와 함께 거부한다', () => {
  const h = makeHub();
  h.agent('화면');
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { checks: [{ id: 'C1', what: '테스트', minLevel: '검사됨', command: 'npm test' }] })] });
  h.end(root);
  const lead = h.child(root, '화면');
  h.refused(lead, 'report', { result: 'ok', summary: '가'.repeat(801) }, /changedFiles: 꼭 필요[\s\S]*result: done \| partial \| blocked[\s\S]*801자입니다/);
  h.refused(lead, 'report', done('끝'), /확인 항목이 빠졌습니다: C1/);
  h.refused(lead, 'ask_user', { questions: [] }, /쓸 수 없는 도구/);
  assert.equal(h.status(lead), 'running');
});

test('L2·L3 은 승인 전에 시작하지 않고, 승인된 경로 밖으로 맡기지 못한다', () => {
  const h = makeHub();
  h.agent('화면'); h.agent('서버');
  const { id, root } = h.issue();
  h.card(root, 'L3');
  h.refused(root, 'delegate', { assignments: [job('화면')] }, /승인이 먼저/);
  h.refused(root, 'propose_plan', { level: 'L3', reason: '여럿', text: Array(11).fill('줄').join('\n'), assignments: [job('화면')] }, /10줄/);
  h.ok(root, 'propose_plan', { level: 'L3', reason: '여럿', text: '계획', assignments: [job('화면', ['web']), job('서버', ['server'])] });
  h.end(root);
  assert.equal(h.status(root), 'waiting_answer');
  assert.equal(h.child(root, '화면'), undefined, '승인 전에는 배정이 없다');
  decide(h.hub, h.store.one('SELECT id FROM approvals').id, { approve: true });
  assert.equal(h.status(root), 'waiting_children');
  const web = h.child(root, '화면'); const server = h.child(root, '서버');
  assert.deepEqual([h.status(web), h.status(server)], ['running', 'running']);
  h.refused(web, 'delegate', { assignments: [job('일꾼', ['server/a.js'])] }, /경로 밖/);
  h.ok(web, 'delegate', { assignments: [job('일꾼', ['web/a.js'])] });
  assert.equal(h.store.get('issues', id).plan.level, 'L3');
});

test('거절된 계획은 사용자의 말과 함께 오너에게 돌아간다', () => {
  const h = makeHub();
  h.agent('화면');
  const { root } = h.issue();
  h.card(root, 'L2');
  h.ok(root, 'propose_plan', { level: 'L2', reason: '나눔', text: '계획', assignments: [job('화면')] });
  h.end(root);
  decide(h.hub, h.store.one('SELECT id FROM approvals').id, { approve: false, note: '화면은 건드리지 마' });
  assert.match(h.prompt(root), /승인 거절[\s\S]*화면은 건드리지 마/);
  assert.equal(h.child(root, '화면'), undefined);
});

test('새 담당은 승인해야 생긴다', () => {
  const h = makeHub();
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'propose_agent', { name: '화면', area: '버튼', paths: ['web'], why: '맞는 담당이 없음' });
  h.refused(root, 'delegate', { assignments: [job('화면')] }, /담당이 없습니다/);
  h.end(root);
  decide(h.hub, h.store.one('SELECT id FROM approvals').id, { approve: true });
  assert.match(h.prompt(root), /담당 명단[\s\S]*화면: 버튼[\s\S]*승인됨/);
  h.ok(root, 'delegate', { assignments: [job('화면')] });
});

test('L1 담당이 나누려 하면 그때 승인을 받는다', () => {
  const h = makeHub();
  h.agent('화면');
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  const lead = h.child(root, '화면');
  h.ok(lead, 'delegate', { assignments: [job('일꾼1', ['src/a']), job('일꾼2', ['src/b'])] });
  assert.equal(h.child(lead, '일꾼1'), undefined);
  h.end(lead);
  assert.equal(h.status(lead), 'waiting_answer');
  assert.equal(h.status(root), 'waiting_children');
  decide(h.hub, h.store.one("SELECT id FROM approvals WHERE kind = 'split'").id, { approve: true });
  assert.equal(h.store.get('issues', id).level, 'L2');
  assert.equal(h.status(lead), 'waiting_children');
  assert.deepEqual([h.status(h.child(lead, '일꾼1')), h.status(h.child(lead, '일꾼2'))], ['running', 'running']);
});

test('질문은 한 단계씩 올라가고, 사용자의 답은 카드 규칙이 된다', () => {
  const h = makeHub();
  const { issue, root, lead } = approved(h);
  h.ok(lead, 'delegate', { assignments: [job('일꾼1', ['src/a']), job('일꾼2', ['src/b'])] }); h.end(lead);
  const [one, two] = [h.child(lead, '일꾼1'), h.child(lead, '일꾼2')];
  h.ok(one, 'ask_up', { questions: [{ text: '색은?', why: '규칙에 없음', options: ['파랑', '빨강'] }] }); h.end(one);
  assert.equal(h.status(one), 'waiting_answer');
  assert.equal(h.status(two), 'running', '막히지 않은 배정은 계속한다');
  assert.match(h.prompt(lead), /질문 Q1[\s\S]*색은\?[\s\S]*파랑 \(추천\)/);
  h.ok(lead, 'ask_up', { questions: [{ text: '버튼 색은?', why: '작업자가 물음', options: ['파랑', '빨강'] }] }); h.end(lead);
  h.ok(root, 'ask_user', { questions: [{ text: '버튼 색을 정해 주세요', why: '정해진 것이 없음', options: ['파랑', '빨강'] }] }); h.end(root);
  assert.equal(h.status(root), 'waiting_answer');
  answerFromUser(h.hub, issue, [{ id: askedToUser(h.hub, issue)[0].id, answer: '빨강' }]);
  assert.match(h.store.get('issues', issue).rules.at(-1).text, /버튼 색을 정해 주세요 → 빨강/);
  assert.match(h.prompt(root), /답 Q3 · 사용자/);
  h.ok(root, 'answer', { id: 'Q2', answer: '빨강', basis: 'R2' }); h.end(root);
  h.ok(lead, 'answer', { id: 'Q1', answer: '빨강', basis: '오너의 답' }); h.end(lead);
  assert.match(h.prompt(one), /색은\?[\s\S]*→ 빨강/);
  assert.equal(h.status(lead), 'waiting_children');
  h.ok(one, 'report', done()); h.end(one);
  assert.equal(h.status(lead), 'waiting_children', '하나만 끝났으면 담당을 깨우지 않는다');
  h.ok(two, 'report', done()); h.end(two);
  assert.equal(h.status(lead), 'running', '모두 보고하면 한 번에 깨운다');
  assert.match(h.prompt(lead), new RegExp(`보고 #${one}[\\s\\S]*보고 #${two}`));
});

test('미확인과 질문은 해결을 적기 전에는 위로 계속 따라간다', () => {
  const h = makeHub();
  const { issue, root, lead } = approved(h);
  h.ok(lead, 'delegate', { assignments: [job('일꾼1', ['src/a'])] }); h.end(lead);
  const one = h.child(lead, '일꾼1');
  h.ok(one, 'report', done('끝', { unverified: ['실제 화면은 못 봄', '느린 PC 에서는 못 봄'] })); h.end(one);
  assert.match(h.prompt(lead), /미확인 U1: 실제 화면은 못 봄/);
  h.ok(lead, 'accept', { id: one });
  h.refused(lead, 'report', done('끝', { resolved: [{ id: 'U9', by: 'x' }] }), /U9/);
  h.ok(lead, 'report', done('합침', { resolved: [{ id: 'U1', by: '화면을 띄워 봄' }] })); h.end(lead);
  assert.deepEqual(lastReport(h.hub, lead).open, [2]);
  assert.match(h.prompt(root), /미확인 U2/);
  h.ok(root, 'accept', { id: lead });
  h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
  assert.deepEqual(openItems(h.hub, root).map((item) => item.text), ['느린 PC 에서는 못 봄']);
  assert.equal(h.store.get('issues', issue).status, 'open', '사용자가 완료를 눌러야 끝난다');
});

test('보고 없이 끝나면 한 번만 다시 요청하고, 그래도 없으면 실패로 위에 알린다', () => {
  const h = makeHub();
  h.agent('화면');
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  const lead = h.child(root, '화면');
  h.end(lead);
  assert.match(h.prompt(lead), /지금 report 를 부른다/);
  h.end(lead);
  assert.equal(h.status(lead), 'failed');
  assert.match(h.prompt(root), /실패 #2[\s\S]*보고 없이/);
  h.end(root); h.end(root);
  assert.equal(h.status(root), 'failed');
  assert.match(h.store.one("SELECT text FROM messages WHERE sender = 'system'").text, /보고 없이/);
  retry(h.hub, lead);
  assert.match(h.prompt(lead), /다시 시도/);
  h.ok(lead, 'report', done('이번엔 됨')); h.end(lead);
  assert.match(h.prompt(root), /이번엔 됨/);
});

test('같은 이유로 3번 멈추면 위에 알리고, 다른 이유면 다시 센다', () => {
  const h = makeHub();
  h.agent('화면');
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  const lead = h.child(root, '화면');
  const crash = (message) => { h.end(lead, { code: 1, outcome: { error: { message } } }); h.advance(60_000); };
  crash('연결 끊김 1'); crash('다른 오류'); crash('연결 끊김 2'); crash('연결 끊김 3');
  assert.equal(h.status(lead), 'running');
  crash('연결 끊김 4');
  assert.equal(h.status(lead), 'failed');
  assert.match(h.get(lead).reason, /같은 이유로 3번/);
  assert.equal(h.status(root), 'running');
});

test('한 명만 멈추면 나머지는 계속되고 위에 취소가 전해진다', async () => {
  const h = makeHub();
  const { issue, lead } = approved(h);
  h.ok(lead, 'delegate', { assignments: [job('일꾼1', ['src/a']), job('일꾼2', ['src/b'])] }); h.end(lead);
  const [one, two] = [h.child(lead, '일꾼1'), h.child(lead, '일꾼2')];
  const run = h.live(one).run.id;
  stop(h.hub, one);
  assert.equal(h.status(one), 'cancelled');
  assert.equal(h.status(lead), 'waiting_children', '바뀐 파일이 정해질 때까지 알리지 않는다');
  h.runner.end(run, { code: 1, changes: [{ path: 'src/a/x.js', before: 'h1', after: 'h2' }] });
  await later();
  assert.equal(h.status(two), 'running');
  assert.match(h.prompt(lead), /취소 #\d+ 일꾼1[\s\S]*사용자가 멈춤[\s\S]*src\/a\/x\.js/);
  h.refused(lead, 'delegate', { assignments: [job('다른이름', ['src/a/x.js'])] }, /사용자가 멈춘 일/);
  h.end(lead);
  h.ok(two, 'report', done()); h.end(two);
  assert.match(h.prompt(lead), /보고 #/);
  assert.equal(h.store.all("SELECT * FROM inbox WHERE kind = 'cancelled'").length, 1);
  h.advance(1000);
  sendMessage(h.hub, issue, { text: '이제 다시 해도 돼' });
  h.ok(lead, 'delegate', { assignments: [job('다른이름', ['src/a/x.js'])] });
});

test('문제를 통째로 멈추면 모두 멈추고, 말을 보내면 오너가 이어서 한다', async () => {
  const h = makeHub();
  const { issue, root, lead } = approved(h);
  h.ok(lead, 'delegate', { assignments: [job('일꾼1', ['src/a'])] });
  const one = h.child(lead, '일꾼1');
  stopIssue(h.hub, issue);
  await later();
  assert.deepEqual([root, lead, one].map(h.status), ['cancelled', 'cancelled', 'cancelled']);
  assert.equal(h.runner.live.size, 0);
  sendMessage(h.hub, issue, { text: '방법을 바꿔서 해 줘' });
  assert.match(h.prompt(root), /방법을 바꿔서/);
  assert.ok(h.live(root).spec.session);
});

test('오너가 일하는 중에 보낸 말은 턴이 끝난 뒤 전해진다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  sendMessage(h.hub, id, { text: '아 그리고 색도' });
  assert.doesNotMatch(h.prompt(root), /색도/);
  h.ok(root, 'report', { result: 'done', summary: '답' }); h.end(root);
  assert.equal(h.status(root), 'running');
  assert.match(h.prompt(root), /아 그리고 색도/);
  assert.equal(h.store.get('issues', id).level, 'L0');
});

test('같은 요청이면 기존 문제로 옮겨 잇는다', () => {
  const h = makeHub();
  const first = h.issue('저장 버튼이 눌리지 않아요');
  h.ok(first.root, 'report', { result: 'done', summary: '고쳤습니다' }); h.end(first.root);
  complete(h.hub, first.id);
  const second = h.issue('저장 버튼이 또 눌리지 않습니다');
  assert.match(h.ok(second.root, 'find_issues', { query: '저장 버튼 눌리지 않음' }), /#1 .*완료함/);
  h.ok(second.root, 'save_issue', { sameAs: first.id });
  h.end(second.root);
  assert.equal(h.store.get('issues', second.id).status, 'merged');
  assert.equal(h.store.get('issues', first.id).status, 'open');
  assert.match(h.prompt(first.root), /저장 버튼이 또/);
  assert.equal(h.status(second.root), 'cancelled');
});

test('같은 호출 번호로 다시 온 도구 호출은 한 번만 처리한다', () => {
  const h = makeHub();
  h.agent('화면');
  const { root } = h.issue();
  h.card(root, 'L1');
  const first = h.call(root, 'delegate', { assignments: [job('화면')] }, 'same');
  const again = h.call(root, 'delegate', { assignments: [job('화면')] }, 'same');
  assert.deepEqual(first, again);
  assert.equal(h.store.all("SELECT * FROM assignments WHERE role = 'lead'").length, 1);
});
