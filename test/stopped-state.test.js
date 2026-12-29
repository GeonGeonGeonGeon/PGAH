// 사용자가 중단한 문제와 배정이 화면 자료와 프로젝트 현황에서 '중단' 으로 나가고, 중단이 아닌 것은 그렇게 나가지 않는지 본다. 토큰도 프로세스도 쓰지 않는다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { done, job, later, makeHub } from './helpers.js';
import { complete, retry, sendMessage, stop, stopIssue, undoComplete } from '../server/core/control.js';
import { projectText } from '../server/core/overview.js';
import { trainsView } from '../server/core/trains.js';
import { assignmentDetail, issueView, listIssues, stateView } from '../server/core/view.js';

const STOPPED = ['stop', '중단', '말을 보내면 이어서 함'];
const ROW = ['cancelled', 'stop', '중단', '중단함'];

// 문제의 모습. 작업 화면, 홈, 목록이 모두 같아야 한다
function shown(h, id) {
  const pick = ({ mark, progress, why }) => [mark, progress, why];
  const view = pick(issueView(h.hub, id));
  const home = stateView(h.hub).issues.find((issue) => issue.id === id);
  if (home) assert.deepEqual(pick(home), view, '홈');
  const listed = listIssues(h.hub).items.find((issue) => issue.id === id);
  if (listed) assert.deepEqual(pick(listed), view, '목록');
  return view;
}
// 배정 한 줄의 모습. 조직도, 배정 자세히, 순환선이 모두 같아야 한다
function row(h, id) {
  const pick = ({ status, mark, statusLabel, line }) => [status, mark, statusLabel, line];
  const own = pick(assignmentDetail(h.hub, id));
  assert.deepEqual(pick(issueView(h.hub, h.get(id).issue_id).assignments.find((item) => item.id === id)), own, '조직도');
  const train = trainsView(h.hub).trains.find((item) => item.id === id);
  if (train) assert.deepEqual(pick(train), own, '순환선');
  return own;
}
const overview = (h) => projectText(h.hub, h.store.get('projects', h.project), null);
const notStopped = (h, id) => { assert.notEqual(shown(h, id)[0], 'stop'); assert.doesNotMatch(JSON.stringify([shown(h, id), issueView(h.hub, id).assignments, overview(h)]), /중단|"stop"/); };

// 담당 둘이 서로 다른 곳에서 일하는 문제
function working(names = ['화면']) {
  const h = makeHub();
  for (const name of names) h.agent(name, [`src/${name}`]);
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: names.map((name) => job(names[0], [`src/${name}`])) });
  h.end(root);
  return { h, id, root, leads: h.store.all("SELECT id FROM assignments WHERE issue_id = ? AND role = 'lead' ORDER BY id", id).map((item) => item.id) };
}

test('문제를 통째로 중단하면 문제와 함께 멈춘 배정이 모두 중단이고, 프로세스가 꺼지는 중에도 같다', async () => {
  const { h, id, root, leads: [lead] } = working();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/화면'])] });
  h.end(lead);
  const worker = h.child(lead, '일꾼');
  stopIssue(h.hub, id);
  assert.ok(h.live(worker), '아직 꺼지는 중');
  for (const wait of [false, true]) {
    if (wait) { await later(); assert.equal(h.live(worker), null); }
    assert.deepEqual(shown(h, id), STOPPED);
    assert.deepEqual([root, lead, worker].map((item) => h.get(item).cancelled_by), ['user', 'parent', 'parent']);
    for (const item of [root, lead, worker]) assert.deepEqual(row(h, item), ROW);
    assert.equal(stateView(h.hub).issues[0].now.text, '중단함');
    const text = overview(h);
    assert.match(text, /진행 중 문제 1개: 완료대기 0 · 중단 1/);
    assert.match(text, /^#\d+ 버튼 · 중단$/m);
    assert.match(text, /걸린 까닭: 사용자가 중단함 · 말을 보내면 이어서 함$/m);
    assert.doesNotMatch(text, /취소/);
  }
});

test('말을 보내 이어지면 중단 표기가 사라진다. 앞서 멈춘 배정에는 남는다', async () => {
  for (const wait of [true, false]) { // 프로세스가 꺼진 뒤에 보낸 말과 꺼지는 중에 보낸 말
    const { h, id, root, leads: [lead] } = working();
    stopIssue(h.hub, id);
    if (wait) await later();
    sendMessage(h.hub, id, { text: '다시 해 줘' });
    assert.equal(shown(h, id)[0], 'run');
    assert.equal(row(h, root)[0], 'running');
    assert.deepEqual(row(h, lead), ROW);
    assert.doesNotMatch(overview(h), /중단 1|사용자가 중단함/);
    await later();
    assert.equal(shown(h, id)[0], 'run');
    h.ok(root, 'report', { result: 'done', summary: '끝냈다' }); h.end(root);
    assert.deepEqual(shown(h, id), ['review', '완료대기', null]);
  }
});

test('배정 하나만 중단하면 그 배정만 중단이고 문제는 나머지를 따른다', async () => {
  const { h, id, root, leads: [first, second] } = working(['화면', '서버']);
  stop(h.hub, first);
  await later();
  assert.deepEqual(row(h, first), ROW);
  assert.equal(row(h, second)[1], 'run');
  assert.deepEqual(shown(h, id), ['run', '작업', null]);
  assert.match(overview(h), /완료대기 0 · 작업 1/);
  // 남은 하나까지 멈추면 오너가 이어서 정리한다. 문제를 중단한 것이 아니다
  stop(h.hub, second);
  assert.notEqual(shown(h, id)[0], 'stop');
  await later();
  assert.equal(h.status(root), 'running');
  assert.equal(shown(h, id)[0], 'run');
});

test('중단한 뒤 실패했던 배정을 다시 시도하면 도는 동안은 중단이 아니다', async () => {
  const { h, id, leads: [first] } = working(['화면', '서버']);
  h.end(first, { outcome: { error: { kind: 'fatal', message: '깨짐' } } });
  stopIssue(h.hub, id);
  await later();
  assert.deepEqual(shown(h, id), STOPPED);
  assert.deepEqual(row(h, first).slice(0, 3), ['failed', 'fail', '실패'], '실패한 것은 실패로 남는다');
  retry(h.hub, first);
  assert.equal(h.status(first), 'running');
  assert.deepEqual(shown(h, id), ['run', '작업', null]);
  h.ok(first, 'report', done()); h.end(first);
  assert.deepEqual(shown(h, id), STOPPED);
});

test('중단한 뒤 정할 것이 남아도 중단이고, 할 일은 따로 남는다', async () => {
  const { h, id } = working();
  const agent = h.store.one('SELECT id FROM agents LIMIT 1').id;
  h.store.insert('tidies', { agent_id: agent, issue_id: id, status: 'pending', body: { before: 3, after: 2, removed: [], added: [] }, created_at: h.hub.now() });
  stopIssue(h.hub, id);
  await later();
  assert.deepEqual(shown(h, id), STOPPED);
  assert.deepEqual(stateView(h.hub).todos.map((todo) => todo.kind), ['tidy']);
  assert.match(overview(h), /사용자가 중단함 · 말을 보내면 이어서 함 · 기억 정리 남음/);
});

test('완료와 완료 취소: 물어 둔 채 완료한 문제는 다시 열어도 중단이 아니고, 중단한 뒤 완료한 문제는 다시 열면 중단이다', async () => {
  const h = makeHub();
  const asked = h.issue();
  h.ok(asked.root, 'ask_user', { questions: [{ text: '순서는?', why: '애매함', options: ['가', '나'] }] });
  h.end(asked.root);
  complete(h.hub, asked.id);
  assert.equal(h.get(asked.root).cancelled_by, 'complete');
  assert.deepEqual(shown(h, asked.id).slice(0, 2), ['ok', '완료']);
  assert.deepEqual(row(h, asked.root), ['cancelled', 'wait', '취소', '사용자가 완료함']);
  undoComplete(h.hub, asked.id);
  assert.deepEqual(shown(h, asked.id), ['wait', '대기', '완료를 취소함 · 말을 보내면 이어서 함']);
  notStopped(h, asked.id);
  sendMessage(h.hub, asked.id, { text: '이어서' });
  notStopped(h, asked.id);
  // 이어진 뒤에 중단하면 그때는 중단이다
  stopIssue(h.hub, asked.id);
  assert.deepEqual(shown(h, asked.id), STOPPED);
  await later();
  complete(h.hub, asked.id);
  assert.deepEqual(shown(h, asked.id).slice(0, 2), ['ok', '완료']);
  undoComplete(h.hub, asked.id);
  assert.deepEqual(shown(h, asked.id), STOPPED);
});

test('다른 문제로 합친 것, 실패, 차례 기다림은 중단이 아니다', () => {
  const h = makeHub();
  const [target, same] = [h.issue('저장이 안 돼요'), h.issue('저장이 또 안 돼요')];
  h.ok(same.root, 'save_issue', { sameAs: target.id });
  assert.equal(h.get(same.root).cancelled_by, 'merge');
  assert.deepEqual(row(h, same.root), ['cancelled', 'wait', '취소', `#${target.id} 로 옮김`]);
  notStopped(h, same.id);

  const failed = h.issue();
  h.end(failed.root, { outcome: { error: { kind: 'fatal', message: '깨짐' } } });
  assert.deepEqual(shown(h, failed.id), ['fail', '응답대기', '실패']);
  notStopped(h, failed.id);

  h.hub.paused = true;
  const waiting = h.issue();
  for (const hold of [null, 'delay', 'session']) {
    h.store.update('assignments', waiting.root, { hold });
    assert.deepEqual(shown(h, waiting.id).slice(0, 2), ['wait', '대기']);
    notStopped(h, waiting.id);
  }
});
