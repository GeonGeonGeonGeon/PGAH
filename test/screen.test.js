// 화면이 보는 자료와 화면에서 누르는 동작. 토큰도 프로세스도 쓰지 않는다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { done, job, later, makeHub } from './helpers.js';
import { parseAnswers } from '../server/shared/answers.js';
import { countLines } from '../server/shared/line-diff.js';
import { describeTool, nowText } from '../server/core/describe.js';
import { decide } from '../server/core/approvals.js';
import { answerFromUser } from '../server/core/questions.js';
import { complete, createIssue, hold, keepStall, retry, sendMessage, setAgentModel, setIssueModels, undoComplete } from '../server/core/control.js';
import { saveSettings } from '../server/core/settings.js';
import { assignmentDetail, issueView, listIssues, logView, stateView } from '../server/core/view.js';

const state = (h) => stateView(h.hub);
const view = (h, id) => issueView(h.hub, id);
const ask = (text, options = ['가', '나']) => ({ text, why: '애매함', options });

test('글로 쓴 답을 질문에 맞춘다', () => {
  const two = [{ id: 7, options: ['보이기', '숨기기'] }, { id: 9, options: ['최근 먼저', '번호 순'] }];
  const read = (text, questions = two) => parseAnswers(text, questions)?.map((item) => `${item.id}:${item.answer}`).join(' / ') ?? null;
  assert.equal(read('1. 추천대로 2. B'), '7:보이기 / 9:번호 순');
  assert.equal(read('1) 2번\n2) 알아서 판단'), '7:숨기기 / 9:알아서 판단');
  assert.equal(read('1: 취소 표시만 하고 보이기, 2: 추천'), '7:취소 표시만 하고 보이기 / 9:최근 먼저');
  assert.equal(read('2. a'), '9:최근 먼저');
  assert.equal(read('전부 추천대로 진행해줘'), '7:보이기 / 9:최근 먼저');
  assert.equal(read('추천대로'), null, '질문이 둘이면 번호가 있어야 한다');
  assert.equal(read('추천대로', two.slice(0, 1)), '7:보이기');
  assert.equal(read('숨기기', two.slice(0, 1)), '7:숨기기');
  assert.equal(read('잠깐, 쿠폰 이름도 보여줘', two.slice(0, 1)), null, '다른 말은 오너에게 간다');
  assert.equal(read('3. 추천대로'), null);
  assert.equal(read('버전 1.2 에서 1. 이 안 돼'), null);
});

test('더한 줄과 뺀 줄을 센다', () => {
  assert.deepEqual(countLines('a\nb\nc\n', 'a\nx\ny\nc\n'), { added: 2, removed: 1 });
  assert.deepEqual(countLines('', '가\n나\n'), { added: 2, removed: 0 });
  assert.deepEqual(countLines('가\n나', ''), { added: 0, removed: 2 });
  assert.deepEqual(countLines('1\n2\n3\n4\n5', '0\n1\n3\n4\n6\n5'), { added: 2, removed: 1 });
  assert.deepEqual(countLines('같음\n', '같음\n'), { added: 0, removed: 0 });
});

test('도구 호출을 사람이 읽을 말로 바꾼다', () => {
  assert.equal(nowText({ kind: 'tool', name: 'Read', data: { input: '{"file_path":"C:\\\\앱\\\\src\\\\total.js"}' } }), 'total.js 읽는 중');
  assert.equal(nowText({ kind: 'tool', name: 'Bash', command: 'npm test', data: {} }), '테스트·빌드 돌리는 중 · npm test');
  assert.equal(nowText({ kind: 'tool', name: 'mcp__hub__delegate', data: {} }), '일 나눠 맡기기 중');
  assert.equal(describeTool({ name: 'apply_patch', data: { edit: true, files: ['src/a.js', 'src/b.js'] } }).target, 'a.js, b.js');
  assert.equal(describeTool({ name: 'Grep', data: { input: '{"pattern":"합계' } }).target, '합계', '잘린 입력에서도 찾은 말을 뽑는다');
});

test('답할 것: 질문 → 완료 확인으로 바뀌고, 보류하면 빠졌다가 말을 보내면 돌아온다', () => {
  const h = makeHub();
  const { id, root } = h.issue('주문이 두 번 보여');
  assert.equal(view(h, id).mark, 'run');
  h.events(root, [{ kind: 'text', text: '원인을 찾았습니다. 두 가지를 정해 주세요.' }]);
  h.ok(root, 'ask_user', { questions: [ask('취소한 주문도 보일까요?'), ask('순서는?')] });
  h.end(root);
  assert.deepEqual(state(h).todos.map((item) => [item.kind, item.label, item.text]), [['question', '질문 2개', '취소한 주문도 보일까요? 외 1개']]);
  assert.equal(view(h, id).mark, 'ask');
  assert.equal(view(h, id).messages.at(-1).text, '원인을 찾았습니다. 두 가지를 정해 주세요.', '턴 끝의 말이 대화에 남는다');
  hold(h.hub, id, true);
  assert.equal(state(h).todos.length, 0);
  assert.ok(state(h).issues[0].heldAt);
  assert.deepEqual(sendMessage(h.hub, id, { text: '1. 추천대로 2. B' }), { answered: 2 });
  assert.equal(state(h).issues[0].heldAt, null, '답하면 보류가 풀린다');
  assert.equal(h.hub.store.get('issues', id).rules.map((rule) => rule.text).join(), '취소한 주문도 보일까요? → 가,순서는? → 나');
  h.ok(root, 'report', { result: 'done', summary: '원인은 두 번 불러오기입니다\n- 바뀐 것: 없음' });
  h.end(root);
  assert.deepEqual(state(h).todos.map((item) => [item.label, item.text]), [['완료 확인', '원인은 두 번 불러오기입니다']]);
  assert.equal(view(h, id).step, 4);
  complete(h.hub, id);
  assert.equal(state(h).todos.length, 0);
  assert.equal(view(h, id).step, 6);
  assert.equal(listIssues(h.hub, { search: '주문이' }).items[0].mark, 'ok', '완료한 문제도 찾는다');
  undoComplete(h.hub, id);
  assert.equal(state(h).todos[0].kind, 'done');
  complete(h.hub, id);
  sendMessage(h.hub, id, { text: '하나 더' });
  assert.equal(view(h, id).issue.status, 'open', '완료한 문제에 말하면 다시 열린다');
});

test('단추 대신 말로 답하면 오너가 그 말로 질문을 닫는다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  h.ok(root, 'ask_user', { questions: [ask('취소한 주문도 보일까요?'), ask('순서는?')] });
  h.end(root);
  sendMessage(h.hub, id, { text: '취소한 건 숨기고 나머지는 알아서 해' });
  assert.match(h.prompt(root), /사용자에게 물어 둔 질문[\s\S]*Q1 취소한 주문도[\s\S]*Q2 순서는/);
  h.ok(root, 'answer', { id: 'Q1', answer: '숨김', basis: '사용자의 말' });
  assert.deepEqual(view(h, id).questions.map((item) => item.text), ['순서는?']);
  assert.equal(h.hub.store.get('issues', id).rules[0].text, '취소한 주문도 보일까요? → 숨김');
});

test('실패를 올리면 다시 시도하거나 줄인 배정으로 바꿔 시작한다', async () => {
  for (const choice of ['retry', 'smaller', null]) {
    const h = makeHub();
    h.agent('주문', ['src/order']);
    const { id, root } = h.issue();
    h.card(root, 'L1');
    h.ok(root, 'delegate', { assignments: [job('주문', ['src/order'])] });
    const lead = h.child(root, '주문');
    h.end(root);
    h.refused(lead, 'raise_failure', {}, /쓸 수 없는 도구/);
    h.end(lead, { outcome: { error: { kind: 'fatal', message: '테스트가 끝나지 않음' } } });
    assert.equal(h.status(lead), 'failed');
    assert.match(h.prompt(root), /raise_failure 로 원인/);
    h.ok(root, 'raise_failure', { id: lead, cause: '테스트가 끝나지 않아 멈췄습니다', smaller: job('주문', ['src/order/total.js'], { goal: '계산 함수만 고친다' }) });
    h.end(root);
    const [todo] = state(h).todos;
    assert.deepEqual([todo.kind, todo.text, view(h, id).mark], ['failure', '테스트가 끝나지 않아 멈췄습니다', 'fail']);
    decide(h.hub, todo.approvalId, { approve: choice !== null, choice, note: choice ? '' : '내가 할게' });
    if (choice === 'retry') {
      assert.equal(h.status(lead), 'running', '멈춘 배정을 잇는다');
      assert.match(h.prompt(lead), /다시 시도를 눌렀다/);
      assert.equal(h.status(root), 'waiting_children');
    } else if (choice === 'smaller') {
      assert.equal(h.status(lead), 'failed');
      assert.equal(h.get(h.child(root, '주문')).goal, '계산 함수만 고친다');
      assert.equal(h.status(root), 'waiting_children');
    } else {
      assert.match(h.prompt(root), /승인 거절[\s\S]*내가 할게/);
      assert.equal(view(h, id).messages.at(-1).text, '여기서 멈춥니다\n내가 할게');
    }
    await later();
  }
});

test('조직도에서 바로 다시 시도하면 실패 카드는 거두고, 오너의 실패는 답할 것에 뜬다', () => {
  const h = makeHub();
  h.agent('주문', ['src']);
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('주문')] });
  const lead = h.child(root, '주문');
  h.end(root);
  h.end(lead, { outcome: { error: { kind: 'fatal', message: '로그인 풀림' } } });
  h.ok(root, 'raise_failure', { id: lead, cause: '로그인 풀림', smaller: job('주문') });
  h.end(root);
  retry(h.hub, lead);
  assert.equal(state(h).todos.length, 0);
  assert.equal(h.status(root), 'waiting_children');

  const other = h.issue('다른 일');
  h.end(other.root, { outcome: { error: { kind: 'fatal', message: '로그인 풀림' } } });
  assert.deepEqual(state(h).todos.map((item) => [item.kind, item.text, item.assignmentId]), [['failure', '로그인 풀림', other.root]]);
});

test('새 담당을 고쳐서 승인하고, 승인은 대화에 남되 새 지시로 치지 않는다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  h.ok(root, 'propose_agent', { name: '주문', area: '합계 계산', paths: ['src/order'], why: '없음' });
  h.end(root);
  const card = view(h, id).approvals[0];
  assert.throws(() => decide(h.hub, card.id, { approve: true, edit: { name: ' ' } }), /이름과 맡을 영역/);
  decide(h.hub, card.id, { approve: true, edit: { name: '주문·결제', area: '합계와 결제', paths: ['src/order', 'src/pay'] } });
  assert.deepEqual(state(h).agents.map((agent) => [agent.name, agent.paths]), [['주문·결제', ['src/order', 'src/pay']]]);
  assert.match(h.prompt(root), /사용자가 고쳐서 승인했다\. 영역: 합계와 결제/);
  const last = view(h, id).messages.at(-1);
  assert.deepEqual([last.sender, last.text, last.approval.status], ['user', '주문·결제 담당을 만드세요', 'approved']);
});

test('이번 문제만 모델 바꾸기: 시작한 배정은 그대로, 아직인 배정과 오너의 다음 턴부터', () => {
  const h = makeHub();
  h.agent('가', ['a']); const two = h.agent('나', ['a/b']);
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('가', ['a'])] });
  setIssueModels(h.hub, id, { owner: { id: 'claude-opus', effort: 'high' }, lead: { id: 'gpt-6-luna', effort: 'low' } });
  const lead = h.child(root, '가');
  assert.equal(h.get(lead).model, 'haiku', '이미 시작한 담당');
  h.end(root);
  h.ok(lead, 'report', done()); h.end(lead);
  assert.deepEqual([h.get(root).model, h.get(root).effort], ['opus', 'high'], '오너의 다음 턴');
  h.ok(root, 'accept', { id: lead });
  h.ok(root, 'delegate', { assignments: [job('나', ['a/b'])] });
  assert.equal(h.get(h.child(root, '나')).model, 'gpt-6-luna');
  assert.equal(state(h).roles.lead.id, 'claude-haiku', '설정의 기본값은 그대로');
  setAgentModel(h.hub, two, { id: 'claude-sonnet', effort: null });
  assert.equal(state(h).agents[1].model.id, 'claude-sonnet');
  assert.throws(() => setIssueModels(h.hub, id, { lead: { id: '없는 모델' } }), /모델 목록에 없습니다/);
});

test('헛돌기를 그대로 두면 같은 까닭으로는 다시 알리지 않는다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  const call = (n, signature) => h.events(root, [{ kind: 'tool', callId: `x${n}`, name: 'Grep', signature }]);
  for (let n = 0; n < 4; n += 1) call(n, 'Grep 합계');
  h.advance(6000);
  assert.match(state(h).todos[0].text, /같은 호출을/);
  keepStall(h.hub, root);
  assert.equal(state(h).todos.length, 0);
  call(5, 'Grep 합계'); h.advance(6000);
  assert.equal(state(h).todos.length, 0, '되풀이가 이어져도 조용하다');
  assert.equal(view(h, id).assignments[0].stall, null);
  for (let n = 10; n < 24; n += 1) call(n, `Read ${n}`);
  h.advance(6000);
  for (let n = 30; n < 34; n += 1) call(n, 'Read 같은 것');
  h.advance(6000);
  assert.equal(state(h).todos.length, 1, '나아졌다가 다시 헛돌면 또 알린다');
});

test('진행 기록은 말마다 수로 묶이고, 펼치면 실패의 출력까지 보인다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  h.advance(10);
  h.shell(root, 'npm test', 1, '1 failing');
  h.shell(root, 'npm test', 0, 'ok');
  h.advance(10);
  sendMessage(h.hub, id, { text: '색도 바꿔 줘' });
  h.advance(10);
  h.shell(root, 'ls src');
  const { logs, messages } = view(h, id);
  assert.deepEqual(logs.map((log) => [log.after, log.count, log.failed]), [[messages[0].id, 2, 1], [messages[1].id, 1, 0]]);
  const { items } = logView(h.hub, { issueId: id, after: messages[0].id });
  assert.deepEqual(items.map((item) => [item.act, item.target, item.failed, item.output]), [['테스트·빌드', 'npm test', true, '1 failing'], ['테스트·빌드', 'npm test', false, null]]);
  assert.equal(logView(h.hub, { assignmentId: root }).items.length, 3);
});

test('결과 보고에는 확인한 항목과 등급이 붙고, 배정 자세히에서 원문을 본다', () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { checks: [{ id: 'C1', what: '계산 테스트', minLevel: '검사됨' }] })] });
  const lead = h.child(root, '화면');
  h.end(root);
  h.shell(lead, 'npm test');
  h.ok(lead, 'report', done('고쳤다', { checks: [{ id: 'C1', level: '검사됨', command: 'npm test', exitCode: 0 }], unverified: ['휴대폰 크기 화면'] }));
  h.end(lead);
  h.ok(root, 'accept', { id: lead });
  h.ok(root, 'report', { result: 'done', summary: '고쳤습니다' });
  h.end(root);
  const { result } = view(h, id).messages.at(-1);
  assert.equal(result.level, '검사됨');
  assert.deepEqual(result.checks.map((check) => [check.what, check.level, check.by]), [['계산 테스트', '검사됨', '화면']]);
  assert.deepEqual(result.unverified.map((item) => item.text), ['휴대폰 크기 화면']);
  assert.deepEqual(result.originals.map((item) => item.id), [lead]);
  const detail = assignmentDetail(h.hub, lead);
  assert.equal(detail.reports[0].body.summary, '고쳤다');
  assert.deepEqual([detail.roleLabel, detail.level, detail.line], ['담당', '검사됨', '보고함']);
  assert.equal(assignmentDetail(h.hub, root).card.level, 'L1');
});

test('붙인 파일은 말에 남고 오너와 담당에게 경로가 전해진다', () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  assert.throws(() => createIssue(h.hub, { projectId: h.project, text: '', files: [] }), /비어 있습니다/);
  assert.throws(() => createIssue(h.hub, { projectId: h.project, text: '봐 줘', files: [{ hash: 'x', name: '없음.png' }] }), /올린 파일을 찾을 수 없습니다/);
  const id = createIssue(h.hub, { projectId: h.project, text: '', files: [{ hash: 'aa', name: '화면.png' }] });
  const root = view(h, id).rootId;
  assert.match(h.prompt(root), /붙인 파일을 봐 주세요[\s\S]*화면\.png: D:\/첨부\/aa/);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] });
  assert.match(h.prompt(h.child(root, '화면')), /사용자가 붙인 파일[\s\S]*화면\.png/);
  assert.deepEqual(view(h, id).messages[0].files.map((file) => file.name), ['화면.png']);
});

test('알림과 단축키 설정은 서버에 저장하고 이상한 키는 받지 않는다', () => {
  const h = makeHub();
  assert.deepEqual(state(h).settings, { notify: { card: true, browser: true, sound: true }, shortcuts: {} });
  saveSettings(h.hub, { notify: { sound: false } });
  saveSettings(h.hub, { shortcuts: { recent: 'Alt+R', home: 'none' } });
  assert.deepEqual(state(h).settings, { notify: { card: true, browser: true, sound: false }, shortcuts: { recent: 'Alt+R', home: 'none' } });
  assert.throws(() => saveSettings(h.hub, { shortcuts: { home: 'Ctrl+W' } }), /쓸 수 없는 단축키/);
});
