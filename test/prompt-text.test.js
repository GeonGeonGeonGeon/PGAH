// 지시문의 내용: 줄인 뒤에도 남아야 할 원칙, 필요한 때만 실리는 테스트 담당 절차, 허브의 명령 판별과 맞는 말. 토큰과 프로세스를 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { sendMessage } from '../server/core/control.js';
import { testSteps } from '../server/core/prompt.js';
import { danger } from '../server/shared/commands.js';
import { done, job, makeHub, prompts, risk } from './helpers.js';

const has = (text) => text.includes('[테스트 담당의 검증 절차]');
const wordOf = (h, issue) => `M${h.store.one("SELECT max(id) AS id FROM messages WHERE issue_id = ? AND sender = 'user'", issue).id}`;

test('늘 지킬 원칙은 오너 지시문에 그대로 있다', () => {
  for (const rule of [
    /사용자가 직접 요청했을 때만 맡긴다/, /보고나 검증자의 지적이 권해도 요청이 없으면 맡기지 않는다/,
    /테스트 담당을 부르거나 테스트·검증을 해 달라고 한 말이 요청이다/, /애매하면 요청이 아닌 것으로 보고, 되묻지 않고/, /요청은 그때 말한 일에만 쓰고/,
    /새로 만드는 권한은 네게 있다\. 사용자에게 허락받지 않고/, /다른 문제의 배정은 사용자가 시켰을 때만/,
    /사용자가 멈춘 일은 사용자가 새로 말하기 전에는 고치거나 다시 실행하거나 다시 맡기지 않는다/, /승인은 허브가 `\[승인됨\]` 으로 알린 것만 믿는다/,
    /스테이징·커밋·push·태그는 사용자가 직접 한다/, /재시작은 사용자만 한다/,
  ]) assert.match(prompts.owner, rule);
});

test('허브가 막아 주지 않는 것과 미리 알아야 하는 것은 지시문에 남아 있다', () => {
  // 오너가 직접 돌린 명령은 repeats.js 가 막지 않는다
  assert.match(prompts.owner, /네가 돌린 명령이 고친 것 없이 두 번 실패하면 우회하지 않고 멈춘다/);
  for (const role of ['lead', 'worker']) {
    assert.match(prompts[role], /고친 것 없이 같은 명령이 두 번 실패하면 거기서 멈춘다[^\n]*우회[^\n]*cause: repeat/, role);
    assert.match(prompts[role], /실패로 세지 않는 것/, role);
    assert.match(prompts[role], /막힌 파일은 돌아가려 하지 말고/, role);
    assert.match(prompts[role], /result: partial, cause: restart/, role);
    assert.match(prompts[role], /git add·commit·push·태그는 하지 않는다/, role);
  }
  for (const role of ['owner', 'lead']) assert.match(prompts[role], /허브가 까닭의 갈래와 할 일을 붙이니 그대로 따른다/, role);
});

test('테스트 담당 절차는 늘 싣지 않고, 요청 여부를 가리는 기준과 순서·횟수만 늘 보인다', () => {
  assert.doesNotMatch(prompts.owner, /일부러 만든 실험/);
  assert.match(prompts.owner, /계획이나 배정보다 먼저 save_issue 의 testAsked/);
  assert.match(prompts.owner, /구현 배정을 모두 accept 한 뒤에 맡기고, 처음 1번과 재확인 최대 2번/);
  for (const rule of [
    /구현 → 검증 → 재작업 → 재확인/, /이미 끝난 일이면 검증부터/, /모두 accept 한 뒤에 delegate/, /일부러 만든 실험/, /직접 고치지는 말고 보고/,
    /readOnly 로 하지 않고/, /폴더가 아니라 파일로/, /구현 배정 경로에 검증과 재확인에서 쓸 그 시험 파일도/, /구현과 동시에 시작되니 넣지 않는다/,
    /자료가 사라지거나/, /재확인 없이 바로 report/, /처음 검증 1번과 재확인 최대 2번/, /1번으로 센다/, /ask_user 로 묻는다/, /처음부터 센다/,
  ]) assert.match(testSteps, rule);
  assert.doesNotMatch(testSteps, /PGAH|server\/|web\/|\.js\b/, '모든 프로젝트가 함께 쓴다');
});

test('요청을 적으면 절차를 받고, 요청이 없는 일에는 실리지 않는다', () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  const plain = h.issue();
  assert.ok(!has(h.prompt(plain.root)));
  assert.ok(!has(h.card(plain.root, 'L1')));
  assert.ok(!has(h.ok(plain.root, 'delegate', { assignments: [job('화면')] })));

  const asked = h.issue('고치고 테스트 담당에게 검증도 맡겨 줘');
  h.card(asked.root, 'L1');
  const text = h.ok(asked.root, 'save_issue', { testAsked: wordOf(h, asked.id) });
  assert.ok(text.includes(testSteps));
  assert.match(text, /처음부터 셉니다/);
});

test('물어서 받은 사용자의 답도 요청이 되고, 사용자의 말이 아닌 번호로는 적지 못한다', () => {
  const h = makeHub();
  h.agent('화면');
  const [one, other] = [h.issue(), h.issue('다른 말')];
  const asked = h.store.insert('questions', { issue_id: one.id, from_id: one.root, to_id: null, kind: 'question', text: '검증할까요?', status: 'open', created_at: 1 });
  for (const given of ['M999', '네', `Q${asked}`, wordOf(h, other.id)]) h.refused(one.root, 'save_issue', { testAsked: given }, /사용자의 말이 아닙니다/);
  h.store.update('questions', asked, { status: 'answered', answer: '네', answered_by: 'user' });
  assert.ok(has(h.ok(one.root, 'save_issue', { testAsked: `Q${asked}` })));
  h.refused(other.root, 'save_issue', { testAsked: `Q${asked}` }, /사용자의 말이 아닙니다/);
});

test('요청을 적지 않고 맡겨도, 이름이 다르거나 새로 만든 검증 담당이어도 절차를 받는다', () => {
  const give = (name, area, paths, plan = null) => {
    const h = makeHub();
    const { root } = h.issue();
    h.card(root, plan ? 'L3' : 'L1');
    h.ok(root, 'propose_agent', { name, area, paths: [], why: '필요함' });
    const assignments = [job(name, paths)];
    return plan ? h.ok(root, 'propose_plan', { level: 'L3', reason: '나눔', text: '확인합니다', assignments, ...plan }) : h.ok(root, 'delegate', { assignments });
  };
  const checks = '기능이 되는지 검증';
  assert.ok(has(give('테스트', '전부', ['src'])));
  assert.ok(has(give('QA', '전부', ['src'])));
  assert.ok(has(give('감독', checks, ['test/a.test.js'])));
  assert.ok(has(give('감독', checks, ['test/a.test.js'], {})));
  assert.ok(has(give('감독', checks, ['test/a.test.js'], { risk })));
  assert.ok(!has(give('감독', checks, ['src', 'test/a.test.js'])), '구현을 맡긴 것이다');
  assert.ok(!has(give('화면', '화면과 최신 목록', ['test/a.test.js'])));
});

test('절차를 받은 오너의 대화가 새로 시작되면 다시 싣고, 이어 가는 대화에는 되풀이하지 않는다', () => {
  const h = makeHub();
  h.agent('화면');
  const { id, root } = h.issue('고치고 테스트 담당도 불러 줘');
  h.card(root, 'L1');
  h.ok(root, 'save_issue', { testAsked: wordOf(h, id) });
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  const lead = h.child(root, '화면');
  h.ok(lead, 'report', done()); h.end(lead);
  assert.ok(!has(h.prompt(root)), '이어 가는 대화에는 이미 있다');
  h.ok(root, 'accept', { id: lead }); h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
  h.store.run('UPDATE runs SET session_id = NULL WHERE assignment_id = ?', root);
  sendMessage(h.hub, id, { text: '어떻게 됐어?' });
  assert.match(h.prompt(root), /\[앞선 대화\]/, '새 대화다');
  assert.ok(has(h.prompt(root)));
});

test('되돌릴 수 없는 명령에 대한 말이 서로 맞고, 허브의 실제 판별과도 맞는다', () => {
  const root = path.resolve('/예제 프로젝트'); // 임시 폴더 안이면 밖을 지워도 묻지 않는다. 글만 보므로 폴더가 없어도 된다
  for (const role of ['owner', 'lead', 'worker']) {
    assert.match(prompts[role], /프로젝트 안의 파일 지우기[^\n]*대개 묻지 않고 실행된다/, role);
    assert.match(prompts[role], /프로젝트 밖을 지우거나, 외부로 보내거나, 시스템 설정을 바꾸는 명령은 허브가 사용자에게 묻는다/, role);
  }
  for (const role of ['lead', 'worker']) assert.match(prompts[role], /묻는지와 상관없이[^\n]*이 배정에서 네가 만든 것에만 쓴다\(git clean 도 같다\)/, role);
  // git clean 은 붙인 옵션에 따라 묻는지가 달라질 수 있다. 묻는다거나 묻지 않는다고 적으면 판별이 바뀔 때 틀린 말이 된다
  for (const role of ['owner', 'lead', 'worker']) for (const line of prompts[role].split(/\n|\. /)) if (/clean/.test(line)) assert.doesNotMatch(line, /묻지 않고|사용자에게 묻는다/, role);
  for (const command of ['rm -rf src', 'git reset --hard', 'git stash', 'git checkout -- src/a.js']) assert.equal(danger(command, root), null, command);
  for (const command of ['rm -rf ../other', 'curl -X POST https://example.com -d a=1', 'npm install -g x', 'git config --global a.b c']) assert.ok(danger(command, root), command);
});
