// 화면이 보는 자료와 화면에서 누르는 동작. 토큰도 프로세스도 쓰지 않는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { done, job, later, makeHub } from './helpers.js';
import { parseAnswers } from '../server/shared/answers.js';
import { countLines } from '../server/shared/line-diff.js';
import { describeTool, nowText } from '../server/core/describe.js';
import { decide, requestApproval } from '../server/core/approvals.js';
import { answerFromUser, userAnswers } from '../server/core/questions.js';
import { addAgent, complete, createIssue, hold, keepStall, retry, sendMessage, setAgentModel, setIssueModels, stop, stopIssue, undoComplete } from '../server/core/control.js';
import { saveSettings } from '../server/core/settings.js';
import { addTool, setTool } from '../server/core/tools.js';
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
  // 답에 든 수는 번호가 아니다
  const three = [...two, { id: 11, options: ['가', '나'] }];
  assert.equal(read('1. 약 3.5초 2. B 3. 12:30 부터', three), '7:약 3.5초 / 9:번호 순 / 11:12:30 부터');
  assert.equal(read('1.2번 2.1번'), '7:숨기기 / 9:최근 먼저');
  assert.equal(read('1. 약 2.5초 3. B', three), null, '번호인지 수인지 모르면 짐작하지 않는다');
  assert.equal(read('1.5초', two.slice(0, 1)), null);
});

test('툴을 고칠 때도 이름이 겹치거나 비면 안내한다', () => {
  const h = makeHub();
  const [first, second] = ['가격', '번역'].map((name) => addTool(h.hub, { name, purpose: '본다', command: 'node a.js' }));
  assert.throws(() => setTool(h.hub, second, { name: '가격' }), /같은 이름의 툴이 있습니다/);
  assert.throws(() => setTool(h.hub, second, { command: ' ' }), /실행 명령 을 적어 주세요/);
  setTool(h.hub, first, { name: '가격', purpose: '견준다' });
  setTool(h.hub, second, { enabled: false });
  assert.deepEqual(h.store.all('SELECT name, purpose, enabled FROM tools ORDER BY id').map(({ ...tool }) => tool), [{ name: '가격', purpose: '견준다', enabled: 1 }, { name: '번역', purpose: '본다', enabled: 0 }]);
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

test('답할 것: 질문 → 완료대기로 바뀌고, 보류하면 빠졌다가 말을 보내면 돌아온다', () => {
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
  assert.deepEqual(h.hub.store.get('issues', id).rules, []);
  assert.deepEqual(userAnswers(h.hub, id).map((item) => `${item.text} → ${item.answer}`), ['취소한 주문도 보일까요? → 가', '순서는? → 나']);
  h.ok(root, 'report', { result: 'done', summary: '원인은 두 번 불러오기입니다\n- 바뀐 것: 없음' });
  h.end(root);
  assert.deepEqual(state(h).todos.map((item) => [item.label, item.text]), [['완료대기', '원인은 두 번 불러오기입니다']]);
  assert.equal(view(h, id).step, 4);
  complete(h.hub, id);
  assert.equal(state(h).todos.length, 0);
  assert.equal(view(h, id).step, 5);
  assert.equal(listIssues(h.hub, { search: '주문이' }).items[0].mark, 'ok', '완료한 문제도 찾는다');
  undoComplete(h.hub, id);
  assert.equal(state(h).todos[0].kind, 'done');
  complete(h.hub, id);
  sendMessage(h.hub, id, { text: '하나 더' });
  assert.equal(view(h, id).issue.status, 'open', '완료한 문제에 말하면 다시 열린다');
});

// 목록 둘과 문제 상세가 같은 상태를 말하는지 보고, 그 상태를 준다
function shown(h, id) {
  const { mark, progress, step, why, issue } = view(h, id);
  const listed = listIssues(h.hub).items.find((item) => item.id === id);
  assert.deepEqual([listed.mark, listed.progress, listed.why], [mark, progress, why], '최근 작업 목록');
  if (issue.status === 'open') { const row = state(h).issues.find((item) => item.id === id); assert.deepEqual([row.mark, row.progress, row.why], [mark, progress, why], '프로젝트 목록'); }
  return [mark, progress, step, why];
}
const reportTo = (h, root, lead) => { h.ok(lead, 'report', done()); h.end(lead); h.ok(root, 'accept', { id: lead }); };
const finish = (h, root, summary = '고쳤습니다') => { h.ok(root, 'report', { result: 'done', summary }); h.end(root); };

test('진행 단계: 계획 → 작업 → 검증 → 완료대기이고, 사용자가 눌러야 완료되며, 이어서 말하면 다시 진행된다', () => {
  const h = makeHub();
  h.agent('화면', ['src']); h.agent('테스트', ['test']);
  const { id, root } = h.issue();
  assert.deepEqual(shown(h, id), ['run', '계획', 1, null]);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  assert.deepEqual(shown(h, id), ['run', '작업', 2, null]);
  assert.deepEqual(view(h, id).skipped, [3], '아직 검증한 적이 없다');
  reportTo(h, root, h.child(root, '화면'));
  assert.deepEqual(shown(h, id), ['run', '작업', 2, null], '오너가 보고를 살피는 동안 계획으로 돌아가지 않는다');
  h.ok(root, 'delegate', { assignments: [job('테스트', ['test'])] }); h.end(root);
  assert.deepEqual(shown(h, id), ['run', '검증', 3, null]);
  reportTo(h, root, h.child(root, '테스트'));
  assert.deepEqual(shown(h, id), ['run', '검증', 3, null]);
  finish(h, root);
  assert.deepEqual(shown(h, id), ['review', '완료대기', 4, null]);
  assert.deepEqual(view(h, id).skipped, []);
  assert.equal(view(h, id).assignments[0].mark, 'ok', '배정 한 줄의 모양은 그대로다');
  assert.deepEqual(state(h).todos.map((item) => [item.kind, item.label]), [['done', '완료대기']], '답할 것 목록에는 그대로 남는다');

  h.advance(7 * 24 * 60 * 60 * 1000);
  assert.equal(view(h, id).issue.status, 'open', '시간이 지나도 저절로 완료되지 않는다');
  assert.deepEqual(shown(h, id), ['review', '완료대기', 4, null]);

  sendMessage(h.hub, id, { text: '색도 바꿔 줘' });
  assert.deepEqual(shown(h, id), ['run', '계획', 1, null], '새로 시킨 말은 계획부터 다시 한다');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  assert.deepEqual(shown(h, id), ['run', '작업', 2, null]);
  reportTo(h, root, h.child(root, '화면'));
  finish(h, root, '색을 바꿨습니다');
  assert.deepEqual(shown(h, id), ['review', '완료대기', 4, null]);
  hold(h.hub, id, true);
  assert.deepEqual(shown(h, id), ['review', '완료대기', 4, null], '보류는 heldAt 으로 따로 알린다');

  complete(h.hub, id);
  assert.deepEqual(shown(h, id), ['ok', '완료', 5, null]);
  undoComplete(h.hub, id);
  assert.deepEqual(shown(h, id), ['review', '완료대기', 4, null]);
  complete(h.hub, id);
  sendMessage(h.hub, id, { text: '하나 더' });
  assert.deepEqual(shown(h, id), ['run', '계획', 1, null]);
});

test('진행 단계: 작업과 검증이 함께 돌면 작업이고, 검증만 남으면 검증이며, 맡기지 않고 답만 했으면 둘 다 건너뛴 것이다', () => {
  const h = makeHub();
  h.agent('화면', ['src']); h.agent('테스트', ['test']);
  const { id, root } = h.issue();
  h.card(root, 'L3');
  h.ok(root, 'propose_plan', { level: 'L3', reason: '나눔', text: '함께', assignments: [job('화면'), job('테스트', ['test'])] }); h.end(root);
  assert.deepEqual(shown(h, id), ['run', '작업', 2, null]);
  const lead = h.child(root, '화면');
  h.ok(lead, 'report', done()); h.end(lead);
  assert.deepEqual(['화면', '테스트'].map((name) => h.status(h.child(root, name))), ['reported', 'running']);
  assert.deepEqual(shown(h, id), ['run', '검증', 3, null]);

  const only = h.issue('이게 뭐야');
  finish(h, only.root, '이런 것입니다');
  assert.deepEqual(view(h, only.id).skipped, [2, 3], '계획은 오너가 늘 하므로 건너뛰지 않는다');
});

test('검증을 맡은 담당만 검증으로 보고, 만드는 일도 맡은 담당은 작업으로 본다', () => {
  for (const [name, area, paths, progress] of [
    ['테스트', '구현이 끝난 일을 따로 검증: 기존 기능이 그대로 되는지 본다', ['test'], '검증'],
    ['품질', '끝난 일을 검증: 기존 기능 확인', ['tests/e2e', 'web/tests'], '검증'],
    ['검증 담당', '', [], '검증'],
    ['서버', '허브 서버와 CLI 실행: 상태·규칙, 설치 스크립트, 시험', ['server', 'test'], '작업'],
    ['테스트', '구현과 시험', ['src', 'test'], '작업'],
    ['로그인', '입력값 검증', ['src/login'], '작업'],
  ]) {
    const h = makeHub();
    addAgent(h.hub, h.project, { name, area, paths });
    const { id, root } = h.issue();
    h.card(root, 'L1');
    h.ok(root, 'delegate', { assignments: [job(name, ['test'])] }); h.end(root);
    assert.deepEqual(shown(h, id).slice(0, 2), ['run', progress], `${name} · ${area}`);
    const lead = h.child(root, name);
    h.ok(lead, 'delegate', { assignments: [job('일꾼', ['test'])] }); h.end(lead);
    assert.equal(h.status(h.child(lead, '일꾼')), 'running');
    assert.equal(shown(h, id)[1], progress, `${name} 이 나눠 준 일도 같은 단계다`);
  }
});

test('응답대기: 무엇에 답할지 까닭에 적고, 단계는 온 자리에 머문다', () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  const asked = h.issue();
  h.ok(asked.root, 'ask_user', { questions: [ask('순서는?'), ask('색은?')] });
  h.end(asked.root);
  assert.deepEqual(shown(h, asked.id), ['ask', '응답대기', 1, '질문 2개']);

  const planned = h.issue();
  requestApproval(h.hub, { assignment: h.get(planned.root), run: h.live(planned.root).run, kind: 'plan', title: '계획', body: { risk: '저장이 잠깐 안 될 수 있습니다' } });
  h.end(planned.root);
  assert.deepEqual(shown(h, planned.id), ['ask', '응답대기', 1, '계획 승인']);

  const failed = h.issue();
  h.end(failed.root, { outcome: { error: { kind: 'fatal', message: '로그인 풀림' } } });
  assert.deepEqual(shown(h, failed.id), ['fail', '응답대기', 1, '실패']);

  // 다른 일이 돌고 있어도 답할 것이 먼저다. 여럿이면 함께 적는다
  const busy = h.issue();
  h.card(busy.root, 'L1');
  h.ok(busy.root, 'delegate', { assignments: [job('화면')] });
  h.ok(busy.root, 'ask_user', { questions: [ask('순서는?')] });
  h.end(busy.root);
  const lead = h.child(busy.root, '화면');
  assert.equal(h.status(lead), 'running');
  assert.deepEqual(shown(h, busy.id), ['ask', '응답대기', 2, '질문 1개']);
  h.advance(10);
  for (const command of ['npm publish', 'npm publish -w a']) requestApproval(h.hub, { assignment: h.get(lead), run: h.live(lead).run, kind: 'danger', title: '확인', body: { command, reason: '보냅니다' } });
  assert.deepEqual(shown(h, busy.id), ['ask', '응답대기', 2, '질문 1개 · 명령 확인 2개']);
});

test('대기: 도는 것이 없으면 무엇을 기다리는지 까닭에 적고, 단계는 온 자리에 머문다', async () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  const start = (text) => {
    const { id, root } = h.issue(text);
    h.card(root, 'L1');
    h.store.update('issues', id, { title: text });
    h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
    return { id, root, lead: h.child(root, '화면') };
  };
  const [first, second] = [start('단추 색'), start('글꼴')];
  h.take(first.lead, 'src/a.js');
  h.sleep(second.lead, 'src/a.js');
  assert.deepEqual(shown(h, second.id), ['wait', '대기', 2, "'단추 색' 작업이 같은 파일을 고치는 중 · 끝나면 시작"]);
  assert.deepEqual(shown(h, first.id), ['run', '작업', 2, null]);
  reportTo(h, first.root, first.lead);
  h.advance(0);
  assert.deepEqual(shown(h, second.id), ['run', '작업', 2, null], '자리가 나면 다시 작업이다');

  // 배정을 멈춘 직후: 프로세스가 끝나야 오너에게 알린다
  stop(h.hub, second.lead);
  assert.deepEqual(shown(h, second.id), ['wait', '대기', 2, '멈춘 일이 정리되기를 기다림']);
  await later();
  assert.equal(shown(h, second.id)[0], 'run');
  stopIssue(h.hub, second.id);
  assert.deepEqual(shown(h, second.id), ['stop', '중단', 2, '말을 보내면 이어서 함']);

  h.hub.paused = true;
  const fresh = h.issue();
  assert.deepEqual(shown(h, fresh.id), ['wait', '대기', 0, '업데이트가 끝나기를 기다림'], '아직 시작하지 않은 문제만 0 이다');
  h.hub.paused = false;
  assert.deepEqual(shown(h, fresh.id), ['wait', '대기', 0, '곧 시작']);
  for (const [hold, mark, progress, why] of [
    ['limit', 'lim', '대기', '한도 충전 기다림 · 충전되면 이어서'], ['delay', 'wait', '대기', '한꺼번에 몰리지 않게 차례로 시작하는 중 · 잠시 뒤 저절로 시작'],
    ['session', 'wait', '대기', '곧 시작'], ['paths', 'wait', '대기', '곧 시작'], ['model', 'ask', '응답대기', '모델 없음'],
  ]) {
    h.store.update('assignments', fresh.root, { hold, hold_ref: null });
    assert.deepEqual(shown(h, fresh.id), [mark, progress, 0, why], hold);
  }
});

test('실행을 붙든 채 인터넷을 기다리면 대기이고, 하나라도 일하거나 다시 이어지면 도는 단계다', () => {
  const waits = ['wait', '대기', 2, '인터넷 연결 기다림 · 인터넷이 연결되면 이어서'];
  const h = makeHub();
  h.agent('화면', ['src']); h.agent('테스트', ['test']);
  const cut = (id) => h.events(id, [{ kind: 'notice', text: 'Reconnecting... waiting for network (Connection failed)' }]);
  const back = (id) => h.events(id, [{ kind: 'text', text: '이어서 합니다' }]);
  const line = (id, own) => { const { mark, statusLabel, line: text } = view(h, id).assignments.find((item) => item.id === own); return [mark, statusLabel, text]; };

  // 오너만 돌 때
  const alone = h.issue();
  cut(alone.root);
  assert.deepEqual(shown(h, alone.id), ['wait', '대기', 1, waits[3]]);
  assert.deepEqual(line(alone.id, alone.root), ['wait', '인터넷 연결 기다림', '인터넷 연결 기다림'], '조직도도 같은 모양이다');
  back(alone.root);
  assert.deepEqual(shown(h, alone.id), ['run', '계획', 1, null], '새 기록이 오면 저절로 돌아온다');
  assert.equal(line(alone.id, alone.root)[0], 'run');
  h.events(alone.root, [{ kind: 'text', text: "'waiting for network' 라는 알림을 찾았습니다" }]);
  assert.equal(shown(h, alone.id)[0], 'run', '답이 그 말을 옮겨 적은 것은 끊긴 것이 아니다');

  // 여럿이 돌 때: 모두 기다려야 대기다
  const { id, root } = h.issue();
  h.card(root, 'L3');
  h.ok(root, 'propose_plan', { level: 'L3', reason: '나눔', text: '함께', assignments: [job('화면'), job('테스트', ['test'])] }); h.end(root);
  const [lead, checker] = ['화면', '테스트'].map((name) => h.child(root, name));
  cut(checker);
  assert.deepEqual(shown(h, id), ['run', '작업', 2, null], '일하는 배정이 있다');
  assert.deepEqual([line(id, lead)[0], line(id, checker)[0]], ['run', 'wait']);
  assert.notEqual(state(h).issues.find((item) => item.id === id).now.text, '인터넷 연결 기다림', '목록의 지금 글도 일하는 배정을 적는다');
  cut(lead);
  assert.deepEqual(shown(h, id), waits);
  back(checker);
  assert.deepEqual(shown(h, id), ['run', '검증', 3, null], '실제로 일하는 것은 검증뿐이다');
  cut(checker);
  assert.deepEqual(shown(h, id), waits);

  // 답할 것이 먼저다
  requestApproval(h.hub, { assignment: h.get(lead), run: h.live(lead).run, kind: 'danger', title: '확인', body: { command: 'npm publish', reason: '보냅니다' } });
  assert.deepEqual(shown(h, id), ['ask', '응답대기', 2, '명령 확인']);
  assert.equal(line(id, lead)[0], 'ask');
});

test('결과가 나왔어도 기억 정리처럼 정할 것이 남았으면 완료대기가 아니라 응답대기다', () => {
  const h = makeHub();
  const agent = h.agent('화면', ['src']);
  const { id, root } = h.issue();
  h.ok(root, 'report', { result: 'done', summary: '확인했습니다' });
  h.end(root);
  const tidy = h.store.insert('tidies', { agent_id: agent, issue_id: id, status: 'pending', body: { before: 3, after: 2, removed: [], added: [] }, created_at: h.hub.now() });
  assert.deepEqual(shown(h, id), ['ask', '응답대기', 4, '기억 정리']);
  h.store.update('tidies', tidy, { status: 'rejected' });
  assert.deepEqual(shown(h, id), ['review', '완료대기', 4, null]);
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
  assert.deepEqual(h.hub.store.get('issues', id).rules, []);
  assert.deepEqual(userAnswers(h.hub, id).map((item) => `${item.text} → ${item.answer}`), ['취소한 주문도 보일까요? → 숨김']);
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

test('앞 버전이 올려 둔 새 담당 카드를 고쳐서 승인하고, 승인은 대화에 남되 새 지시로 치지 않는다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  requestApproval(h.hub, { assignment: h.get(root), run: h.live(root).run, kind: 'agent', title: '새 담당: 주문', body: { name: '주문', area: '합계 계산', paths: ['src/order'], why: '없음' } });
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

const CACHE = path.join(os.tmpdir(), `pgah-vite-test-${process.pid}`); // 함께 도는 다른 시험과 같은 폴더를 쓰면 서로 지운다
// 브라우저 없이 카드를 그린다. 단추는 가짜로 바꿔 받은 값을 모으고, 눌렀을 때 서버로 갈 요청을 본다
async function drawCards(t) {
  const root = fileURLToPath(new URL('../web', import.meta.url));
  const fakes = {
    '@astryxdesign/core/Button': 'export const Button = (props) => { globalThis.cardButtons.push(props); return null; };',
    './stored.js': 'export const useStored = (key, fallback) => [fallback, () => {}]; export const writeStored = () => {};',
    './todos.js': 'export const settle = (id, work) => work();',
    './store.js': 'export const useHub = () => ({ state: {} });',
    './ModelPicker.jsx': 'export const ModelSelect = () => null;',
    './Rich.jsx': 'export const Rich = () => null;',
  };
  const fake = { name: 'fake', enforce: 'pre', resolveId: (id) => (id in fakes ? `\0fake:${id}.js` : null), load: (id) => (id.startsWith('\0fake:') ? fakes[id.slice(6, -3)] : null) };
  const vite = await createServer({ root, configFile: path.join(root, 'vite.config.js'), cacheDir: CACHE, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@astryxdesign/] }, plugins: [fake] });
  const { fetch } = globalThis;
  t.after(async () => { globalThis.fetch = fetch; delete globalThis.cardButtons; await vite.close(); fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const sent = [];
  globalThis.fetch = async (url, { body }) => { sent.push([url, JSON.parse(body)]); return Response.json({ ok: true }); };
  const { Cards } = await vite.ssrLoadModule('/src/Cards.jsx');
  return (approval) => {
    globalThis.cardButtons = [];
    const html = renderToStaticMarkup(createElement(Cards, { view: { issue: { id: 1, projectId: 1 }, approvals: [approval], questions: [], todos: [], assignments: [] } }));
    const buttons = globalThis.cardButtons;
    return { html, labels: buttons.map((item) => item.label), press: async (label) => { sent.length = 0; await buttons.find((item) => item.label === label).onClick(); return sent; } };
  };
}

test('위험 명령 카드: 서버가 된다고 한 것에만 계속 허용을 보이고, 무엇이 허용되는지 알린다', { timeout: 60_000 }, async (t) => {
  const h = makeHub();
  const { id, root } = h.issue('패키지를 더해 줘');
  const request = (body) => requestApproval(h.hub, { assignment: h.store.get('assignments', root), kind: 'danger', title: '확인', body: { command: 'npm install dayjs', reason: '설치합니다.', ...body } });
  const ids = [request({ canRemember: true }), request({ canRemember: false }), request({})];
  const cards = view(h, id).approvals;
  assert.deepEqual(cards.map((item) => item.id), ids);
  const draw = await drawCards(t);
  const [can, cannot, old] = cards.map(draw);
  assert.deepEqual(can.labels, ['이번만 허용', '이 문제에서는 계속 허용', '거부', '이유를 적고 거부']);
  assert.match(can.html, /이 문제에서는 같은 종류의 명령을 묻지 않고[\s\S]*받는 곳까지 같을 때만/);
  for (const card of [cannot, old]) {
    assert.deepEqual(card.labels, ['이번만 허용', '거부', '이유를 적고 거부']);
    assert.doesNotMatch(card.html, /계속 허용/);
  }
  assert.deepEqual(await can.press('이 문제에서는 계속 허용'), [[`/api/approvals/${ids[0]}`, { approve: true, remember: true }]]);
  assert.deepEqual(await can.press('이번만 허용'), [[`/api/approvals/${ids[0]}`, { approve: true }]]);
  assert.deepEqual(await can.press('거부'), [[`/api/approvals/${ids[0]}`, { approve: false }]]);
});
