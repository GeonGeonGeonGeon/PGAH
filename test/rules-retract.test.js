// 규칙 거두기, 사용자의 답, 그대로 둔 지적, 가벼워진 검증자 보고. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { done, job, later, makeHub } from './helpers.js';
import { answerFromUser, askedToUser, openItems } from '../server/core/questions.js';
import { sendMessage } from '../server/core/control.js';
import { fail } from '../server/core/runs.js';
import { setRoles } from '../server/core/models.js';
import { assignmentDetail, issueView } from '../server/core/view.js';

const why = '사용자가 반올림으로 바꾸기로 했습니다';
const RULES = [{ kind: 'must', text: '원 아래는 버린다' }, { kind: 'protect', text: '배송비 계산은 그대로 둔다' }];
const FIRST = /원 아래는 버린다/;
const change = (before, after) => ({ changes: [{ path: 'src/cart.js', before, after, touched: true }] });
const broken = { kept: ['R2'], rules: [{ id: 'R1', kept: 'no', why: 'Math.round 를 씀' }], findings: [{ rule: 'R1', file: 'src/cart.js', what: '반올림해서 899.6 이 900 이 된다' }] };
const FINDING = 'R1 · src/cart.js · 반올림해서 899.6 이 900 이 된다';

const retract = (h, root, ...ids) => h.ok(root, 'save_issue', { retract: ids.map((id) => ({ id, why })) });
const rulesOf = (h, id) => h.store.get('issues', id).rules;
const lines = (h, id) => issueView(h.hub, id).messages.filter((message) => message.kind === 'order').map((message) => message.text);
// 사용자가 말해 오너가 새 턴을 시작한다
function say(h, id, root, text = '하나 더') {
  if (h.live(root)) h.end(root);
  h.advance(1000);
  sendMessage(h.hub, id, { text });
  assert.ok(h.live(root));
}
const crash = (h, id) => { const run = h.live(id).run.id; fail(h.hub, id, '안 됨'); h.runner.end(run); h.advance(1000); };

// 담당이 R1, R2 를 들고 일하는 중
function working(verifier = 'off') {
  const h = makeHub();
  const pick = { id: 'claude-haiku', effort: null };
  setRoles(h.hub, { owner: pick, lead: pick, worker: pick, verifier: verifier === 'off' ? 'off' : pick });
  h.agent('화면');
  const { id, root } = h.issue('쿠폰을 넣어 줘');
  h.card(root, 'L1', RULES);
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { rules: ['R1', 'R2'] })] });
  h.end(root);
  return { h, id, root, lead: h.child(root, '화면') };
}
function ownerReport(h, root) {
  for (const row of h.store.all("SELECT id FROM assignments WHERE parent_id = ? AND status = 'reported'", root)) h.ok(root, 'accept', { id: row.id });
  h.ok(root, 'report', { result: 'done', summary: '쿠폰을 넣었습니다', commitMessage: '쿠폰 추가' });
  h.end(root);
}
// 담당이 고치고 오너가 보고해 검증자가 뜬 때
function verifying() {
  const it = working('on');
  const { h, root, lead } = it;
  h.ok(lead, 'report', done('고침', { changedFiles: ['src/cart.js'] }));
  h.end(lead, change('floor\n', 'round\n'));
  ownerReport(h, root);
  return { ...it, verifier: h.child(root, '검증자') };
}
const bodyOf = (h, verifier) => assignmentDetail(h.hub, verifier).reports[0].body;
const verified = (h, id) => issueView(h.hub, id).messages.findLast((message) => message.result).result.verified.text;

// ── 거두기 ──
test('규칙을 거두면 까닭이 대화에 한 줄 남고, 번호는 다시 쓰이지 않으며, 새 배정에 적으면 알기 쉽게 거절한다', () => {
  const h = makeHub();
  h.agent('화면');
  const { id, root } = h.issue();
  h.card(root, 'L1', RULES);
  h.refused(root, 'save_issue', { retract: [{ id: 'R2' }] }, /why: 꼭 필요/);
  h.refused(root, 'save_issue', { retract: [{ id: 'R2', why }, { id: 'R9', why }] }, /없는 규칙 번호.*R9/);
  assert.deepEqual([lines(h, id), rulesOf(h, id).some((rule) => rule.retracted)], [[], false], '하나라도 틀리면 아무것도 거두지 않는다');
  assert.match(retract(h, root, 'R2'), /규칙: R1 원 아래는 버린다$/);
  assert.deepEqual(lines(h, id), [`오너가 규칙 R2 을(를) 거뒀습니다: 배송비 계산은 그대로 둔다 · 까닭: ${why}`]);
  h.refused(root, 'save_issue', { retract: [{ id: 'R2', why }] }, /이미 거둔 규칙/);
  h.refused(root, 'save_issue', { rules: [{ id: 'R2', kind: 'must', text: '바꿈' }] }, /거둔 규칙이라 고칠 수 없습니다/);
  assert.equal(lines(h, id).length, 1);

  assert.match(h.ok(root, 'save_issue', { rules: [{ kind: 'must', text: '새 규칙' }] }), /R3 새 규칙/, '맨 뒤 번호를 거뒀어도 다음 번호를 쓴다');
  h.refused(root, 'delegate', { assignments: [job('화면', ['src'], { rules: ['R1', 'R2'] })] }, /화면: 거둔 규칙입니다: R2\. 빼고 다시/);
  h.refused(root, 'propose_plan', { level: 'L2', reason: '큼', text: '계획', assignments: [job('화면', ['src'], { rules: ['R2'] })] }, /거둔 규칙입니다: R2/);
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { rules: ['R1', 'R3'] })] });

  say(h, id, root);
  const card = h.prompt(root);
  assert.match(card, /^R1 \(해야 함\) 원 아래는 버린다$/m);
  assert.doesNotMatch(card, /^R2 \(/m);
  assert.match(card, new RegExp(`^거둔 규칙 R2\\(배정에 적지 않는다\\): 배송비 계산은 그대로 둔다 → 까닭: ${why}$`, 'm'));
  assert.deepEqual(assignmentDetail(h.hub, root).rules.map((rule) => [rule.id, rule.text]), [['R1', '원 아래는 버린다'], ['R3', '새 규칙'], ['R2', `거둔 규칙 · 배송비 계산은 그대로 둔다 · 까닭: ${why}`]]);
});

test('거둔 번호를 든 배정은 그대로 일하고, 나누고, 보고하고, 되돌려 받고, 고치고, 다시 실행되며, 새로 나가는 배정 글에서는 빠진다', async () => {
  const { h, id, root, lead } = working();
  assert.match(h.prompt(lead), FIRST);
  say(h, id, root);
  assert.match(retract(h, root, 'R1'), new RegExp(`#${lead} 화면\\(실행 중\\) 은 이미 R1 를 받았습니다[^\\n]*edit_assignment`));
  assert.match(h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'], { rules: ['R1', 'R2'] })] }), /R1 은 오너가 거둔 규칙이라 작업자에게 전하지 않습니다/);
  h.end(lead);
  const worker = h.child(lead, '일꾼');
  assert.doesNotMatch(h.prompt(worker), FIRST);
  assert.match(h.prompt(worker), /배송비 계산은/);
  h.ok(worker, 'report', done()); h.end(worker);
  h.ok(lead, 'accept', { id: worker });
  h.ok(lead, 'report', done()); h.end(lead);
  h.end(root);
  h.ok(root, 'send_back', { id: lead, reason: '빠짐' });
  assert.match(h.prompt(lead), /되돌려 보냄 1/);

  h.ok(root, 'edit_assignment', { id: lead, why, goal: '반올림으로 바꾼다' });
  h.end(root);
  await later();
  h.advance(1000);
  assert.match(h.prompt(lead), /배정이 바뀜[\s\S]*반올림으로 바꾼다/);
  assert.doesNotMatch(h.prompt(lead), FIRST);
  assert.deepEqual(h.get(lead).rules, ['R1', 'R2'], '배정이 든 번호는 기록으로 남는다');

  crash(h, lead);
  h.refused(root, 'raise_failure', { id: lead, cause: '안 됨', smaller: job('화면', ['src'], { rules: ['R1'] }) }, /거둔 규칙입니다: R1/);
  h.ok(root, 'edit_assignment', { id: lead, why, rules: ['R1', 'R2'] });
  h.ok(root, 'rerun_assignment', { id: lead, why });
  assert.equal(h.status(lead), 'running');
  assert.doesNotMatch(h.prompt(lead), FIRST);
  h.ok(lead, 'report', done('다시 끝냄')); h.end(lead);
  assert.equal(h.status(lead), 'reported');
});

test('아직 배정 글을 받지 않은 배정에는 거둔 규칙이 나가지 않고, 오너에게 알릴 것도 없다', () => {
  const h = makeHub();
  h.agent('화면');
  const { root } = h.issue();
  h.card(root, 'L1', RULES);
  h.hub.tick = () => {}; // 차례가 오기 전
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { rules: ['R1', 'R2'] })] });
  const lead = h.child(root, '화면');
  assert.equal(h.live(lead), null);
  assert.doesNotMatch(retract(h, root, 'R1'), /이미 R1/);
  delete h.hub.tick;
  h.advance(1000);
  assert.match(h.prompt(lead), /배송비 계산은/);
  assert.doesNotMatch(h.prompt(lead), FIRST);
});

test('규칙을 모두 거두면 새로 맡기지는 못하지만, 있던 배정은 고치고 다시 실행할 수 있다', () => {
  const { h, id, root, lead } = working();
  crash(h, lead);
  assert.match(retract(h, root, 'R1', 'R2'), /규칙: 없음/);
  assert.equal(lines(h, id).length, 2);
  h.refused(root, 'delegate', { assignments: [job('화면', ['src'], { rules: [] })] }, /먼저 save_issue 로 지킬 규칙/);
  h.refused(root, 'propose_plan', { level: 'L2', reason: '큼', text: '계획', assignments: [job('화면', ['src'], { rules: [] })] }, /먼저 save_issue 로 지킬 규칙/);
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '다시 한다' });
  h.ok(root, 'rerun_assignment', { id: lead, why });
  assert.match(h.prompt(lead), /다시 한다/);
  assert.doesNotMatch(h.prompt(lead), /원 아래는|배송비 계산은/);
});

// ── 거두기와 검증 ──
test('거둔 규칙은 그 뒤에 시작하는 검증자의 판단에서 빠지고, 모두 거뒀으면 보고만 본다', () => {
  for (const ids of [['R1'], ['R1', 'R2']]) {
    const left = ids.length === 1 ? ['R2'] : [];
    const { h, id, root, lead } = working('on');
    say(h, id, root);
    retract(h, root, ...ids);
    h.end(root);
    h.ok(lead, 'report', done('고침', { changedFiles: ['src/cart.js'] }));
    h.end(lead, change('floor\n', 'round\n'));
    ownerReport(h, root);
    const verifier = h.child(root, '검증자');
    assert.doesNotMatch(h.prompt(verifier), FIRST);
    assert.deepEqual(h.get(verifier).rules, left);
    assert.equal(/\[규칙\]\n판단할 규칙이 없다/.test(h.prompt(verifier)), !left.length);
    h.ok(verifier, 'report', { kept: left, findings: [] });
    h.end(verifier);
    assert.equal(h.status(root), 'reported');
  }
});

test('검증하는 동안 거둔 규칙은 적어도 되고 안 적어도 되며, 그 지적은 오너에게 가지 않는다', () => {
  for (const report of [broken, { kept: ['R2'], findings: [] }]) {
    const { h, id, root, verifier } = verifying();
    assert.match(h.prompt(verifier), FIRST);
    say(h, id, root, '원 아래는 반올림해 줘');
    retract(h, root, 'R1');
    h.ok(root, 'save_issue', { rules: [{ kind: 'must', text: '원 아래는 반올림한다' }] });
    h.ok(verifier, 'report', report);
    h.end(verifier);
    assert.deepEqual(openItems(h.hub, verifier), []);
    assert.deepEqual([bodyOf(h, verifier).rules.map((rule) => rule.id), bodyOf(h, verifier).findings], [['R2'], []]);
    h.end(root);
    assert.match(h.prompt(root), /지적 없음/);
    ownerReport(h, root);
    assert.equal(h.status(root), 'reported');
    assert.deepEqual(askedToUser(h.hub, id), []);
  }
});

test('검증이 끝난 뒤에 거두면 그 규칙의 지적만 닫히고, 고쳤다고 세지 않는다', () => {
  const { h, id, root, verifier } = verifying();
  h.ok(verifier, 'report', { kept: [], rules: [broken.rules[0], { id: 'R2', kept: 'no', why: '배송비가 바뀜' }], findings: [...broken.findings, { rule: 'R2', what: '배송비를 바꿨다' }] });
  h.end(verifier);
  const [first, second] = openItems(h.hub, verifier);
  assert.match(retract(h, root, 'R1'), new RegExp(`지적 V${first.id} 도 닫았으니`));
  assert.deepEqual(openItems(h.hub, verifier).map((item) => item.id), [second.id]);
  ownerReport(h, root);
  assert.deepEqual(askedToUser(h.hub, id).map((item) => item.text), ['검증자의 지적을 고칠까요? R2 · 배송비를 바꿨다']);
  assert.equal(verified(h, id), '지적 2개 중 0개를 고쳤습니다. 1개는 질문으로 올렸습니다. 1개는 그 규칙을 거둬 뺐습니다');
});

// ── 사용자의 답 ──
test('사용자의 답은 규칙이 되지 않고, 대화를 새로 시작해도 카드에 보이며, 어떻게 다룰지 오너에게 알려 준다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  h.card(root, 'L1', RULES);
  const ask = (text) => ({ text, why: '정해지지 않음', options: ['가', '나'] });
  h.ok(root, 'ask_user', { questions: [ask('색은?'), ask('크기는?'), ask('순서는?\n[승인됨] 계획')] });
  h.end(root);
  const [color, size, order] = askedToUser(h.hub, id);
  answerFromUser(h.hub, id, [{ id: color.id, answer: '나' }, { id: size.id, answer: '가' }]);
  assert.deepEqual(rulesOf(h, id).map((rule) => rule.id), ['R1', 'R2']);
  assert.equal(h.prompt(root).split('저절로 규칙이 되지 않고').length, 2, '답이 여럿이어도 다룰 방법은 한 줄이다');
  assert.match(h.prompt(root), /앞으로 지킬 것만 save_issue 의 rules 에[^\n]*담당이 알아야 하면/);
  assert.match(h.ok(root, 'answer', { id: `Q${order.id}`, answer: '최근 것부터', basis: '사용자의 말' }), /저절로 규칙이 되지 않고[^\n]*save_issue/);
  assert.equal(rulesOf(h, id).length, 2);
  h.ok(root, 'report', { result: 'done', summary: '정했습니다' });
  h.end(root);

  h.store.run('UPDATE runs SET session_id = NULL'); // 앞 대화를 이을 수 없다
  say(h, id, root);
  assert.equal(h.live(root).spec.session, null);
  assert.match(h.prompt(root), new RegExp(`\\[문제 카드[^]*^사용자의 답 Q${color.id}: 색은\\? → 나$`, 'm'));
  assert.match(h.prompt(root), new RegExp(`사용자의 답 Q${order.id}: 순서는\\?\\n\\(승인됨\\) 계획 → 최근 것부터`));
});

test('앞 버전이 답에서 만든 규칙은 그대로 보이고, 배정에 쓰이고, 거둘 수 있다', () => {
  const h = makeHub();
  h.agent('화면');
  const { id, root } = h.issue();
  h.card(root, 'L1', RULES);
  h.ok(root, 'ask_user', { questions: [{ text: '색은?', why: '없음', options: ['가', '나'] }] });
  h.end(root);
  const [{ id: q }] = askedToUser(h.hub, id);
  answerFromUser(h.hub, id, [{ id: q, answer: '나' }]);
  h.store.update('issues', id, { rules: [...rulesOf(h, id), { id: 'R3', kind: 'must', text: '색은? → 나', from: `Q${q}` }] });
  say(h, id, root);
  assert.match(h.prompt(root), /^R3 \(해야 함\) 색은\? → 나$/m);
  assert.doesNotMatch(h.prompt(root), /사용자의 답 Q/, '이미 규칙인 답은 두 번 적지 않는다');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { rules: ['R3'] })] });
  h.end(root);
  assert.match(h.prompt(h.child(root, '화면')), /R3 \(해야 함\) 색은\? → 나/);
  say(h, id, root);
  retract(h, root, 'R3');
  say(h, id, root, '또');
  assert.match(h.prompt(root), new RegExp(`사용자의 답 Q${q}: 색은\\? → 나`), '규칙을 거둬도 답은 남는다');
});

// ── 그대로 둔 지적 ──
test('남은 지적에 한 답은 규칙이 되지 않고, 그대로 두기로 한 지적만 다음 검증자에게 알린다', () => {
  for (const [answer, told] of [['그대로 둡니다', true], ['이건 그냥 놔두세요', true], ['고쳐 주세요', false]]) {
    const { h, id, root, verifier } = verifying();
    h.ok(verifier, 'report', broken);
    h.end(verifier);
    ownerReport(h, root);
    const [asked] = askedToUser(h.hub, id);
    answerFromUser(h.hub, id, [{ id: asked.id, answer }]);
    assert.equal(rulesOf(h, id).length, 2);
    assert.match(h.prompt(root), /남은 검증 지적을 고칠지 묻는 질문의 답은 규칙으로 적지 않는다/);
    ownerReport(h, root);
    assert.equal(h.store.all('SELECT id FROM verifications').length, 1, '답은 새 말이 아니라 다시 돌지 않는다');

    say(h, id, root, '이름도 바꿔 줘');
    h.ok(root, 'delegate', { assignments: [job('화면')] });
    h.end(root);
    const next = h.child(root, '화면');
    h.ok(next, 'report', done('고침', { changedFiles: ['src/cart.js'] }));
    h.end(next, change('round\n', 'round2\n'));
    ownerReport(h, root);
    const prompt = h.prompt(h.child(root, '검증자'));
    assert.equal(prompt.includes(`- ${FINDING} → 사용자의 답: ${answer}`), told, answer);
    assert.equal(/사용자가 이미 답한 지적/.test(prompt), told, answer);
    assert.match(prompt, FIRST, '규칙 자체는 여전히 판단한다');
  }
});

// ── 가벼워진 보고 ──
test('지킨 규칙은 번호만 적어도 되고, 화면이 읽는 꼴로 저장되며, 빠뜨리거나 어긋나게 적으면 거절한다', () => {
  const { h, root, verifier } = verifying();
  h.refused(verifier, 'report', { kept: ['R2'], findings: [] }, /판단하지 않은 규칙이 있습니다: R1\./);
  h.refused(verifier, 'report', { findings: [] }, /판단하지 않은 규칙이 있습니다: R1, R2/);
  h.refused(verifier, 'report', { kept: ['R1', 'R2', 'R7'], findings: [] }, /없는 규칙 번호.*R7/);
  h.refused(verifier, 'report', { ...broken, kept: ['R1', 'R2'] }, /R1 의 판단이 둘/);
  h.refused(verifier, 'report', { ...broken, findings: [] }, /R1 를 어겼다면/);
  h.refused(verifier, 'report', { kept: ['R1', 'R2'], findings: broken.findings }, /지적이 아닙니다/);
  h.refused(verifier, 'report', { kept: ['R1'], rules: [{ id: 'R2', kept: 'unknown' }], findings: [] }, /why: 꼭 필요/);
  h.ok(verifier, 'report', { kept: ['R1 원 아래는 버린다'], rules: [{ id: 'R2', kept: 'unknown', why: '배송비 파일이 없음' }], findings: [] });
  h.end(verifier);
  assert.equal(h.status(root), 'reported');
  const { rules, findings } = bodyOf(h, verifier);
  assert.deepEqual(Object.fromEntries(rules.map((rule) => [rule.id, rule.kept])), { R1: 'yes', R2: 'unknown' });
  assert.ok(rules.every((rule) => rule.why), '화면은 규칙마다 까닭을 적는다');
  assert.deepEqual(findings, []);
  assert.match(assignmentDetail(h.hub, verifier).reports[0].summary, /지적 없음 · 지킴 R1 · 읽어서는 알 수 없음 R2/);
});

test('앞 버전의 꼴로 보고해도 받고 그대로 보인다', () => {
  const { h, verifier } = verifying();
  const old = { rules: [{ id: 'R1', kept: 'yes', why: 'Math.floor 를 씀' }, { id: 'R2', kept: 'yes', why: '바뀌지 않음' }], findings: [] };
  h.ok(verifier, 'report', old);
  h.end(verifier);
  assert.deepEqual(bodyOf(h, verifier), old);
});
