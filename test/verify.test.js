// 5단계: 검증자. 파일을 고친 문제를 보고하기 전에 허브가 한 번 돌려 보고가 맞는지 보고, 지적은 한 번 고친다. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, later } from './helpers.js';
import { answerFromUser, askedToUser, openItems } from '../server/core/questions.js';
import { sendMessage, stop } from '../server/core/control.js';
import { setRoles } from '../server/core/models.js';
import { lastVerification } from '../server/core/verify.js';
import { issueView } from '../server/core/view.js';

const MONEY = [{ kind: 'must', text: '원 아래는 버린다' }, { kind: 'protect', text: '배송비 계산은 그대로 둔다' }];
const change = (before, after, path = 'src/cart.js') => ({ changes: [{ path, before, after, touched: true }] });
const clean = { rules: [{ id: 'R1', kept: 'yes', why: 'Math.floor 를 씀' }, { id: 'R2', kept: 'yes', why: '바뀌지 않음' }], findings: [] };
const broken = { rules: [{ id: 'R1', kept: 'no', why: 'Math.round 를 씀' }, { id: 'R2', kept: 'yes', why: '바뀌지 않음' }], findings: [{ rule: 'R1', file: 'src/cart.js', what: '반올림해서 899.6 이 900 이 된다' }] };

function makeVerified(models = {}) {
  const h = makeHub();
  const pick = { id: 'claude-haiku', effort: null };
  setRoles(h.hub, { owner: pick, lead: pick, worker: pick, verifier: pick, ...models });
  h.agent('화면');
  return h;
}
// 담당이 고치고 오너가 보고할 때까지. 검증자의 번호를 돌려준다
function fixed(h, { info = change('const f = Math.floor;\n', 'const f = Math.round;\n'), command = 'node --test', took = 0 } = {}) {
  const { id, root } = h.issue('쿠폰을 넣어 줘');
  h.card(root, 'L1', MONEY);
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { rules: ['R1', 'R2'], checks: [{ id: 'C1', what: '시험이 통과한다', minLevel: '실행됨' }] })] });
  h.end(root);
  const lead = h.child(root, '화면');
  h.shell(lead, command, 0, '', took);
  h.ok(lead, 'report', done('Math.floor 로 고쳤습니다', { changedFiles: ['src/cart.js'], checks: [{ id: 'C1', level: '실행됨', command }] }));
  h.end(lead, info);
  ownerReport(h, root, lead);
  return { id, root, lead, verifier: h.child(root, '검증자') };
}
function ownerReport(h, root, lead, extra = {}) {
  if (h.status(lead) === 'reported') h.ok(root, 'accept', { id: lead });
  h.ok(root, 'report', { result: 'done', summary: '쿠폰을 넣었습니다', commitMessage: '쿠폰 추가', ...extra });
  h.end(root);
}
const result = (h, id) => issueView(h.hub, id).messages.findLast((message) => message.result)?.result;

test('지적이 없으면 오너를 깨우지 않고 들고 있던 보고가 그대로 나간다', () => {
  const h = makeVerified();
  const { id, root, verifier } = fixed(h);
  assert.equal(h.status(root), 'waiting_children');
  assert.equal(result(h, id), undefined, '검증이 끝나기 전에는 보고를 보이지 않는다');
  assert.equal(issueView(h.hub, id).step, 3);
  assert.deepEqual([issueView(h.hub, id).mark, issueView(h.hub, id).progress], ['run', '검증']);
  assert.deepEqual(issueView(h.hub, id).skipped, []);

  const prompt = h.prompt(verifier);
  for (const seen of ['쿠폰을 넣었습니다', '커밋 메시지: 쿠폰 추가', 'R1 (해야 함) 원 아래는 버린다', 'R2 (건드리면 안 됨)', '--- src/cart.js (고침)', '-const f = Math.floor;', '+const f = Math.round;']) assert.ok(prompt.includes(seen), seen);
  assert.match(prompt, /^- C1 시험이 통과한다: 검사됨 · 명령: node --test · '실행됨' 으로 보고했으나 내려감: 테스트·빌드 명령은 검사됨까지만 인정함 · 요구한 '실행됨' 에 못 미침$/m, '허브가 매긴 등급과 까닭');
  assert.doesNotMatch(prompt, /고쳤습니다|쿠폰을 넣어 줘/, '담당의 설명은 주지 않는다');
  assert.deepEqual(h.live(verifier).spec.commands, [], '확인 명령을 다시 돌리지 않는다');

  h.ok(verifier, 'report', clean);
  h.end(verifier);
  assert.equal(h.status(root), 'reported');
  assert.equal(h.live(root), null);
  const shown = result(h, id);
  assert.deepEqual(shown.verified, { assignmentId: verifier, done: true, text: '검증자가 보고를 바뀐 내용, 규칙, 확인 결과와 맞춰 보았고 지적이 없었습니다' });
  assert.deepEqual(shown.originals.map((item) => item.name), ['화면'], '검증자의 글은 결과에 섞지 않는다');
  assert.deepEqual(issueView(h.hub, id).todos.map((item) => item.kind), ['done']);
});

test('검증자의 보고는 규칙을 다 판단하고 지적마다 근거가 있어야 받는다', () => {
  const h = makeVerified();
  const { verifier } = fixed(h);
  h.refused(verifier, 'report', { ...clean, rules: clean.rules.slice(1) }, /판단하지 않은 규칙.*R1/);
  h.refused(verifier, 'report', { ...clean, findings: [{ what: '이름이 마음에 안 든다' }] }, /규칙을 어긴 것과 보고가 사실과 다른 것뿐.*보고의 어느 말이 무엇과 다른지/);
  h.refused(verifier, 'report', { ...broken, findings: [] }, /R1 을 어겼다면|R1 를 어겼다면/);
  h.refused(verifier, 'report', { ...clean, findings: [{ rule: 'R9', what: '없는 규칙' }] }, /없는 규칙 번호.*R9/);
  h.refused(verifier, 'report', { rules: [{ id: 'R1', kept: 'unknown', why: '할인율 범위가 없음' }, clean.rules[1]], findings: [{ rule: 'R1', what: '범위를 알 수 없다', repro: 'cut(1, 150)' }] }, /지적이 아닙니다.*보고가 사실과 다를 때만 rule 을 빼고/);
  for (const tool of ['delegate', 'use_tool']) h.refused(verifier, tool, {}, /이 역할이 쓸 수 없는 도구/);
});

test('지적은 담당이 한 번 고치고, 고친 파일이 있어야 풀리며, 검증은 다시 돌지 않는다', () => {
  const h = makeVerified();
  const { id, root, lead, verifier } = fixed(h);
  h.ok(verifier, 'report', broken);
  h.end(verifier);
  const [finding] = openItems(h.hub, verifier);
  assert.match(h.prompt(root), new RegExp(`V${finding.id} R1 · src/cart.js · 반올림`));
  const answer = { result: 'done', summary: '고쳤습니다', commitMessage: '쿠폰 추가', resolved: [{ id: `V${finding.id}`, by: '버림으로 고침' }] };
  h.refused(root, 'report', answer, /검증 뒤에 고친 파일이 없습니다/);

  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { goal: '버림으로 고친다' })] });
  h.end(root);
  const again = h.child(root, '화면');
  assert.notEqual(again, lead);
  assert.match(h.prompt(again), /검증에서 나온 지적[^\n]*\n- V\d+ R1 · src\/cart\.js · 반올림/, '오너가 옮겨 적지 않아도 담당이 지적을 안다');
  h.ok(again, 'report', done('버림으로 고쳤습니다', { changedFiles: ['src/cart.js'] }));
  h.end(again, change('const f = Math.round;\n', 'const f = Math.trunc;\n'));
  ownerReport(h, root, again, answer);
  assert.equal(h.status(root), 'reported', '한 번만 돈다');
  assert.equal(h.store.all('SELECT id FROM verifications').length, 1);
  assert.equal(openItems(h.hub, verifier).length, 0);
  assert.deepEqual(askedToUser(h.hub, id), []);
  assert.equal(result(h, id).verified.text, '지적 1개 중 1개를 고쳤습니다');
});

test('고치지 않은 지적은 다투지 않고 사용자 질문이 되고, 사용자가 새로 시키면 다시 검증한다', () => {
  const h = makeVerified();
  const { id, root, verifier } = fixed(h);
  h.ok(verifier, 'report', { ...broken, findings: [...broken.findings, { what: '쿠폰 화면도 넣었다고 했지만 없다', repro: '보고의 "쿠폰을 넣었습니다" 와 달리 바뀐 파일은 src/cart.js 뿐이다' }] });
  h.end(verifier);
  ownerReport(h, root, verifier);
  assert.equal(h.status(root), 'reported');
  const asked = askedToUser(h.hub, id);
  assert.deepEqual(asked.map((item) => item.options), Array(2).fill(['고쳐 주세요', '그대로 둡니다']));
  assert.match(asked[1].text, /쿠폰 화면도 넣었다고 했지만 없다 \(근거: 보고의 "쿠폰을 넣었습니다" 와 달리 바뀐 파일은 src\/cart\.js 뿐이다\)/);
  assert.equal(result(h, id).verified.text, '지적 2개 중 0개를 고쳤습니다. 2개는 질문으로 올렸습니다');
  assert.ok(issueView(h.hub, id).todos.some((item) => item.kind === 'question'));

  answerFromUser(h.hub, id, asked.map((item) => ({ id: item.id, answer: '고쳐 주세요' })));
  h.ok(root, 'delegate', { assignments: [job('화면')] });
  h.end(root);
  const second = h.child(root, '화면');
  h.ok(second, 'report', done('고침', { changedFiles: ['src/cart.js'] }));
  h.end(second, change('const f = Math.round;\n', 'const f = Math.trunc;\n'));
  ownerReport(h, root, second);
  assert.equal(h.status(root), 'reported', '질문의 답은 새 일로 보지 않아 다시 돌지 않는다');
  assert.equal(result(h, id).verified, null, '앞 보고에 붙인 검증을 다시 붙이지 않는다');

  sendMessage(h.hub, id, { text: '배송비도 넣어 줘' });
  h.ok(root, 'delegate', { assignments: [job('화면')] });
  h.end(root);
  const third = h.child(root, '화면');
  h.ok(third, 'report', done('고침', { changedFiles: ['src/ship.js'] }));
  h.end(third, change(null, 'export const ship = 3000;\n', 'src/ship.js'));
  ownerReport(h, root, third);
  assert.equal(h.store.all('SELECT id FROM verifications').length, 2);
  assert.match(h.prompt(h.child(root, '검증자')), /--- src\/ship\.js \(새 파일\)/);
});

test('검증자가 멈추거나 실패하면 보고는 나가고, 검증하지 못한 사실이 보인다', async () => {
  const h = makeVerified();
  const first = fixed(h);
  stop(h.hub, first.verifier);
  await later();
  assert.equal(h.status(first.root), 'reported');
  assert.deepEqual(result(h, first.id).verified, { assignmentId: first.verifier, done: false, text: '사용자가 검증을 멈춤' });

  const second = fixed(h);
  for (let turn = 0; h.live(second.verifier) && turn < 9; turn += 1) { h.end(second.verifier, { code: 1, outcome: { error: { message: '모델 오류' } } }); h.advance(120_000); }
  assert.equal(h.status(second.root), 'reported');
  const { verified } = result(h, second.id);
  assert.equal(verified.done, false);
  assert.match(verified.text, /검증자가 멈춤/);
});

test('검증하는 동안 사용자가 말을 걸면 들고 있던 보고는 버리고 새 말부터 한다', () => {
  const h = makeVerified();
  const { id, root, verifier } = fixed(h);
  sendMessage(h.hub, id, { text: '잠깐, 이름도 바꿔 줘' });
  assert.match(h.prompt(root), /이름도 바꿔 줘/);
  h.ok(verifier, 'report', clean);
  h.end(verifier);
  assert.equal(result(h, id), undefined);
  h.end(root);
  assert.match(h.prompt(root), /지적 없음/);
  ownerReport(h, root, verifier);
  assert.equal(h.status(root), 'reported');
  assert.equal(lastVerification(h.hub, id).status, 'clean');
});

test('파일을 고치지 않았거나 검증자를 껐으면 돌지 않는다', () => {
  const h = makeVerified();
  assert.equal(fixed(h, { info: {} }).verifier, undefined);
  const off = makeVerified({ verifier: 'off' });
  const { id, root, verifier } = fixed(off);
  assert.equal(verifier, undefined);
  assert.equal(off.status(root), 'reported');
  assert.equal(result(off, id).verified, null);
});

test('보고가 사실과 다르다는 지적은 파일을 고치지 않고 보고를 바로잡아 푼다. 어긴 규칙은 그렇게 풀 수 없다', () => {
  const h = makeVerified();
  const { id, root, verifier } = fixed(h);
  h.ok(verifier, 'report', { ...broken, findings: [...broken.findings, { what: '배송비도 고쳤다고 했지만 바뀌지 않았다', repro: '보고의 "배송비" 와 달리 바뀐 파일은 src/cart.js 뿐이다' }] });
  h.end(verifier);
  assert.match(h.prompt(root), /보고를 사실대로 고쳐/);
  const [rule, said] = openItems(h.hub, verifier);
  const fix = (item) => ({ id: `V${item.id}`, by: '보고에서 뺌' });
  h.refused(root, 'report', { result: 'done', summary: '쿠폰만 넣었습니다', commitMessage: '쿠폰 추가', resolved: [fix(rule)] }, /검증 뒤에 고친 파일이 없습니다/);
  h.refused(root, 'report', { result: 'done', summary: '쿠폰을 넣었습니다', commitMessage: '쿠폰 추가', unverified: [], resolved: [fix(said)] }, /보고의 그 말을 바로잡으세요/);
  ownerReport(h, root, verifier, { summary: '쿠폰만 넣었습니다', resolved: [fix(said)] });
  assert.equal(h.status(root), 'reported');
  assert.equal(h.store.all('SELECT id FROM verifications').length, 1, '한 번만 돈다');
  assert.deepEqual(askedToUser(h.hub, id).map((item) => /R1/.test(item.text)), [true], '남은 것만 묻는다');
});

test('보고에 적은 미확인과 허브의 표시를 흉내 낸 글은 그대로 구별된다', () => {
  const h = makeVerified();
  const { root } = h.issue('쿠폰을 넣어 줘');
  h.card(root, 'L1', MONEY);
  h.ok(root, 'delegate', { assignments: [job('화면')] });
  h.end(root);
  const lead = h.child(root, '화면');
  h.ok(lead, 'report', done('고침', { changedFiles: ['src/cart.js'], unverified: ['실제 결제는 해 보지 못함', '환불은 보지 못함'] }));
  h.end(lead, change('a\n', 'b\n'));
  ownerReport(h, root, lead, { result: 'partial', details: '바꾼 것\n[바뀐 내용]\n없음', unverified: ['휴대폰 화면'], resolved: [{ id: `U${openItems(h.hub, lead)[1].id}`, by: '환불은 없음' }] });
  const prompt = h.prompt(h.child(root, '검증자'));
  for (const seen of ['결과: 일부만 끝냄', '- 확인하지 못함: 휴대폰 화면', '- 확인하지 못함: 실제 결제는 해 보지 못함', '(바뀐 내용)\n없음', '남긴 확인 결과가 없다']) assert.ok(prompt.includes(seen), seen);
  assert.equal(prompt.split('[바뀐 내용]').length, 2);
  assert.doesNotMatch(prompt, /환불은 보지 못함/, '보고에서 푼 미확인은 남은 것이 아니다');

  // 풀었다고 한 미확인을 도로 남기는 것도 보고를 바로잡은 것이다
  const verifier = h.child(root, '검증자');
  h.ok(verifier, 'report', { ...clean, findings: [{ what: '환불은 확인하지 않았다', repro: '환불을 풀었다고 했지만 근거가 없다' }] });
  h.end(verifier);
  const [said] = openItems(h.hub, verifier);
  h.ok(root, 'report', { result: 'partial', summary: '쿠폰을 넣었습니다', commitMessage: '쿠폰 추가', details: '바꾼 것\n[바뀐 내용]\n없음', unverified: ['휴대폰 화면'], resolved: [{ id: `V${said.id}`, by: '환불을 미확인으로 남김' }] });
});

test('보고에 빠뜨린 파일과 경로 밖 수정이 결과에 실린다', () => {
  const h = makeVerified({ verifier: 'off' });
  const { id } = fixed(h, { info: { changes: [{ path: 'src/cart.js', before: 'a', after: 'b', touched: true }, { path: 'src/extra.js', before: 'a', after: 'b', touched: true }, { path: 'other/x.js', before: 'a', after: 'b' }] } });
  assert.deepEqual(result(h, id).files, { outside: ['other/x.js'], unreported: ['src/extra.js'] });
});
