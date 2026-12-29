// 사용자가 시켜서 오너가 다른 문제의 배정을 멈추고, 고치고, 다시 실행하는 일. 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, later, prompts, risk } from './helpers.js';
import { complete, sendMessage, stop, stopIssue } from '../server/core/control.js';
import { pendingOf } from '../server/core/approvals.js';
import { fail } from '../server/core/runs.js';
import { assignmentDetail } from '../server/core/view.js';
import { toolsForRole } from '../server/mcp/schemas.js';

const TOOLS = ['stop_assignment', 'edit_assignment', 'rerun_assignment'];
const why = '급한 일이 먼저입니다';

// 담당이 일하는 문제(other)와, 사용자가 그 일을 어떻게 하라고 시킨 문제(mine). word 는 시킨 말의 번호다
function given({ level = 'L1', paths = ['src/a'] } = {}) {
  const h = makeHub();
  h.agent('화면', ['src']); h.agent('서버', ['server']);
  const other = h.issue('저장 버튼이 눌리지 않아요');
  h.card(other.root, level);
  if (level === 'L1') h.ok(other.root, 'delegate', { assignments: [job('화면', paths)] });
  else h.ok(other.root, 'propose_plan', { level, reason: '큼', text: '계획', assignments: [job('화면', paths)] });
  h.end(other.root);
  const lead = h.child(other.root, '화면');
  h.advance(1000);
  const mine = h.issue('달력을 고쳐 줘. 그동안 저장 버튼 일은 네가 알아서 해');
  const word = `M${h.store.one("SELECT max(id) AS id FROM messages WHERE sender = 'user'").id}`;
  // 새 말을 보내고 그 번호를 돌려준다. 일하는 중인 오너는 턴이 끝나야 받는다
  const say = (issue, text) => { h.advance(1000); const busy = h.live(issue.root); const { id } = sendMessage(h.hub, issue.id, { text }); if (busy) h.end(issue.root); return `M${id}`; };
  return { h, other, mine, lead, word, say };
}
const notes = (h, id) => h.store.all("SELECT text FROM messages WHERE issue_id = ? AND sender = 'system' AND json_extract(meta_json, '$.kind') = 'order' ORDER BY id", id).map((item) => item.text);
const crash = (h, id) => { const run = h.live(id).run.id; fail(h.hub, id, '안 됨'); h.runner.end(run); };

test('사용자가 시키면 다른 문제의 배정을 멈추고, 그 문제의 오너와 두 대화에 알려진다', async () => {
  const { h, other, mine, lead, word } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a/x'])] });
  const worker = h.child(lead, '일꾼');
  h.advance(1000);
  assert.match(h.ok(mine.root, 'stop_assignment', { id: lead, why, message: word }), /작업자 1명 포함[\s\S]*그 문제의 오너에게도 알렸고/);
  assert.deepEqual([lead, worker].map((id) => [h.status(id), h.get(id).cancelled_by]), [['cancelled', 'order'], ['cancelled', 'above']]);
  await later();
  assert.match(h.prompt(other.root), new RegExp(`\\[취소 #${lead} 화면\\]\\n사용자의 지시로 문제 #${mine.id} [\\s\\S]*급한 일이 먼저[\\s\\S]*새로 지시하기 전에는 이 일을 다시 맡기지 않는다`));
  assert.match(notes(h, other.id)[0], new RegExp(`^사용자의 지시로 문제 #${mine.id} .*오너가 '화면' 의 일\\(#${lead}\\)을 멈췄습니다.*까닭: ${why}`));
  assert.match(notes(h, mine.id)[0], new RegExp(`문제 #${other.id} '버튼'에 있는 '화면' 의 일\\(#${lead}\\)을 멈췄습니다.*까닭: ${why}`));
  assert.doesNotMatch(assignmentDetail(h.hub, lead).reason ?? '', /사용자가 멈춤/);
  // 알림을 받고도 바로 다시 맡기지는 못한다. 그 문제의 사용자가 새로 말하면 된다
  for (const [tool, args] of [['delegate', { assignments: [job('화면', ['src/a'])] }], ['rerun_assignment', { id: lead, why }], ['edit_assignment', { id: lead, why, goal: '같은 일' }]]) h.refused(other.root, tool, args, /멈춘 일/);
});

test('그 문제에서 사용자가 새로 말하면 그 오너가 다시 실행할 수 있다', async () => {
  const { h, other, mine, lead, word, say } = given();
  h.advance(1000);
  h.ok(mine.root, 'stop_assignment', { id: lead, why, message: word });
  await later();
  say(other, '이제 이어서 해');
  h.ok(other.root, 'rerun_assignment', { id: lead, why });
  assert.equal(h.status(lead), 'running');
});

test('사용자가 시키면 일하는 중인 다른 문제의 배정을 고치고, 담당은 새 내용으로 잇는다', async () => {
  const { h, other, mine, lead, word } = given();
  h.shell(lead, 'ls'); // 배정을 받아 일하기 시작했다
  h.ok(mine.root, 'edit_assignment', { id: lead, why, message: word, goal: '파랗게 고친다' });
  await later();
  assert.match(h.prompt(lead), /\[배정이 바뀜[\s\S]*목표: 파랗게 고친다/);
  assert.match(notes(h, other.id)[0], /고쳤습니다\(목표\): 파랗게 고친다/);
  assert.equal(notes(h, mine.id).length, 1);
  assert.equal(h.status(other.root), 'waiting_children', '고친 것만으로는 그 오너를 깨우지 않는다');
  h.ok(lead, 'report', done('파랗게 고침')); h.end(lead);
  assert.match(h.prompt(other.root), new RegExp(`다른 문제에서 바꾼 배정 #${lead} [\\s\\S]*문제 #${mine.id} 의 오너가 이 배정을 고쳤다[\\s\\S]*지금 목표: 파랗게[\\s\\S]*파랗게 고침`));
});

test('사용자가 시키면 실패한 다른 문제의 배정을 다시 실행하고, 결과는 그 문제의 오너가 받는다', () => {
  const { h, other, mine, lead, word } = given();
  crash(h, lead);
  assert.match(h.prompt(other.root), /\[실패 #/);
  h.ok(other.root, 'raise_failure', { id: lead, cause: '못 찾음', smaller: job('화면') }); h.end(other.root);
  assert.equal(h.status(other.root), 'waiting_answer');
  assert.match(h.ok(mine.root, 'rerun_assignment', { id: lead, why, message: word }), /결과는 그 문제의 오너가 받고/);
  assert.deepEqual([h.status(lead), h.status(other.root), pendingOf(h.hub, other.root).length], ['running', 'waiting_children', 0]);
  h.ok(lead, 'report', done('됐다')); h.end(lead);
  assert.match(h.prompt(other.root), /다시 실행시켰다[\s\S]*됐다/);
  h.end(mine.root);
  assert.doesNotMatch(h.prompt(mine.root), /됐다/);
});

test('다른 문제의 배정을 다뤄도 이 문제에서 낸 보고는 거두지 않는다', () => {
  const { h, mine, lead, word } = given();
  crash(h, lead);
  h.ok(mine.root, 'report', { result: 'done', summary: '다시 돌렸습니다' });
  assert.doesNotMatch(h.ok(mine.root, 'rerun_assignment', { id: lead, why, message: word }), /보고는 거뒀습니다/);
  h.end(mine.root);
  assert.equal(h.status(mine.root), 'reported');
});

test('근거가 없거나 틀리면 셋 다 거부하고 아무것도 바꾸지 않는다', () => {
  const { h, other, mine, lead } = given();
  const theirs = `M${h.store.one("SELECT min(id) AS id FROM messages WHERE issue_id = ? AND sender = 'user'", other.id).id}`;
  const before = h.get(lead);
  for (const tool of TOOLS) {
    const args = { id: lead, why, ...(tool === 'edit_assignment' && { goal: '새 목표' }) };
    h.refused(mine.root, tool, args, /사용자가 시켰을 때만/);
    for (const message of [theirs, 'M999', 'Q1', '사용자가 시킴']) h.refused(mine.root, tool, { ...args, message }, /받은 사용자의 말이 아닙니다/);
  }
  assert.deepEqual(h.get(lead), before);
  assert.deepEqual([...notes(h, other.id), ...notes(h, mine.id), ...h.runner.stopped], []);
});

test('다른 프로젝트, 완료한 문제, 그 문제의 오너와 검증자는 시켜도 거부한다', () => {
  const { h, other, mine, lead, word } = given();
  const refuse = (id, pattern) => { for (const tool of TOOLS) h.refused(mine.root, tool, { id, why, message: word, ...(tool === 'edit_assignment' && { goal: '새 목표' }) }, pattern); };
  const checker = h.store.insert('assignments', { issue_id: other.id, parent_id: other.root, role: 'verifier', name: '검증자', goal: '확인', status: 'accepted', created_at: 1, updated_at: 1 });
  refuse(other.root, /오너입니다/);
  refuse(checker, /검증자입니다/);
  refuse(999, /이 프로젝트의 배정이 아닙니다/);
  h.ok(lead, 'report', done('고침')); h.end(lead);
  refuse(lead, /이미 보고했습니다|'보고됨' 상태/);
  h.ok(other.root, 'accept', { id: lead });
  h.ok(other.root, 'report', { result: 'done', summary: '고쳤습니다' }); h.end(other.root);
  complete(h.hub, other.id);
  refuse(lead, /완료한 문제/);
  h.store.update('issues', other.id, { project_id: h.store.insert('projects', { name: '남', path: 'C:\\남', consent_at: 1, created_at: 1 }) });
  refuse(lead, /이 프로젝트의 배정이 아닙니다/);
});

test('고칠 때 규칙·단계·계획 경로는 그 배정이 속한 문제의 카드로 본다', () => {
  const { h, other, mine, lead, word } = given({ level: 'L2' });
  // 이 문제의 카드에는 그쪽에 없는 규칙과 더 넓은 계획이 있다
  h.card(mine.root, 'L2', [{ kind: 'must', text: '하나' }, { kind: 'must', text: '둘' }]);
  h.ok(mine.root, 'propose_plan', { level: 'L2', reason: '큼', text: '계획', assignments: [job('서버', ['src', 'server'])] });
  const edit = (change) => ({ id: lead, why, message: word, ...change });
  h.refused(mine.root, 'edit_assignment', edit({ rules: ['R2'] }), new RegExp(`문제 #${other.id} 의 카드와 계획에 맞지 않습니다[\\s\\S]*카드에 없는 규칙입니다: R2`));
  h.refused(mine.root, 'edit_assignment', edit({ paths: ['server'] }), /계획에 적은 경로 밖입니다: server[\s\S]*여기서 바꿀 수 없습니다/);
  h.ok(mine.root, 'edit_assignment', edit({ paths: ['src/a/x'] }));
  assert.deepEqual(h.get(lead).paths, ['src/a/x']);
});

test('그 문제에서 승인을 기다리는 위험한 계획은 이쪽에서 시켜도 시작되지 않는다', () => {
  const { h, other, mine, lead, word, say } = given();
  say(other, '크게 고쳐 줘');
  h.ok(other.root, 'propose_plan', { level: 'L2', reason: '큼', text: '계획', risk, assignments: [job('화면', ['src'])] });
  h.refused(mine.root, 'edit_assignment', { id: lead, why, message: word, rules: ['R9'] }, /카드에 없는 규칙/);
  h.ok(mine.root, 'edit_assignment', { id: lead, why, message: word, goal: '새 목표' });
  assert.equal(pendingOf(h.hub, other.root).length, 1);
  assert.equal(h.store.all('SELECT id FROM assignments WHERE parent_id = ?', other.root).length, 1);
});

test('사용자가 직접 멈춘 배정은 그 뒤에 새로 시킨 말이 있어야 다시 실행한다', async () => {
  const { h, mine, lead, word, say } = given();
  h.advance(1000);
  stop(h.hub, lead);
  await later();
  for (const [tool, args] of [['rerun_assignment', {}], ['edit_assignment', { goal: '새 목표' }]]) h.refused(mine.root, tool, { id: lead, why, message: word, ...args }, /사용자가 멈춘 일/);
  const again = say(mine, '저장 버튼 일도 다시 돌려');
  h.refused(mine.root, 'rerun_assignment', { id: lead, why, message: word }, /사용자가 멈춘 일/);
  h.ok(mine.root, 'rerun_assignment', { id: lead, why, message: again });
  assert.equal(h.status(lead), 'running');
});

test('멈췄다가 다시 돌리라고 한 말 하나로 둘 다 할 수 있지만, 다른 문제의 옛 말로는 되살리지 못한다', async () => {
  const { h, mine, lead, word } = given();
  const third = h.issue('저장 버튼 일을 다시 돌려 줘');
  const old = `M${h.store.one("SELECT max(id) AS id FROM messages WHERE sender = 'user'").id}`;
  h.advance(1000);
  h.ok(mine.root, 'stop_assignment', { id: lead, why, message: word });
  await later();
  h.refused(third.root, 'rerun_assignment', { id: lead, why, message: old }, /사용자가 시켜서 멈춘 일/);
  h.ok(mine.root, 'rerun_assignment', { id: lead, why, message: word });
  assert.equal(h.status(lead), 'running');
});

test('통째로 멈춘 문제의 배정을 다시 실행하면 그 오너도 깨어나 결과를 받는다', async () => {
  const { h, other, mine, lead, say } = given();
  h.advance(1000);
  stopIssue(h.hub, other.id);
  await later();
  const again = say(mine, '저장 버튼 일을 다시 돌려');
  h.ok(mine.root, 'rerun_assignment', { id: lead, why, message: again });
  assert.deepEqual([other.root, lead].map(h.status), ['running', 'running']);
  assert.match(h.prompt(other.root), /다시 실행시켰다[\s\S]*새로 맡기지 말고 보고를 기다린다/);
  h.end(other.root);
  assert.equal(h.status(other.root), 'waiting_children');
  h.ok(lead, 'report', done('됐다')); h.end(lead);
  assert.match(h.prompt(other.root), /됐다/);
});

test('다른 문제의 작업자를 멈추면 나눠 준 담당과 그 문제의 오너가 모두 안다', async () => {
  const { h, other, mine, lead, word } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a/x'])] }); h.end(lead);
  const worker = h.child(lead, '일꾼');
  h.ok(mine.root, 'stop_assignment', { id: worker, why, message: word });
  await later();
  assert.match(h.prompt(lead), /\[취소 #\d+ 일꾼\]\n사용자의 지시로/);
  h.ok(lead, 'report', done('나머지 끝냄')); h.end(lead);
  assert.match(h.prompt(other.root), new RegExp(`다른 문제에서 바꾼 배정 #${worker} 일꾼[\\s\\S]*멈췄다`));
});

// ── 담당은 이미 실패했고 작업자만 도는 다른 문제 ── 멈춘 소식이 실패한 담당의 우편함에만 남으면 그 문제의 오너는 모른다

// 꺼지라고 한 실행은 시험이 h.end 로 끌 때까지 남는다. 그 문제의 오너는 실패를 듣고 사용자에게 물어 둔 채다
function orphans(count = 1) {
  const made = given();
  const { h, other, lead } = made;
  h.ok(lead, 'delegate', { assignments: Array.from({ length: count }, (_, i) => job(`일꾼${i}`, [`src/a/${i}`])) });
  const workers = Array.from({ length: count }, (_, i) => h.child(lead, `일꾼${i}`));
  crash(h, lead);
  h.ok(other.root, 'ask_user', { questions: [{ text: '어떻게 할까요?', why: '실패함', options: ['다시', '그만'] }] });
  h.end(other.root);
  assert.equal(h.status(other.root), 'waiting_answer');
  h.runner.stop = (run) => h.runner.stopped.push(run.id);
  h.advance(1000);
  return { ...made, workers };
}
const news = (h, root) => h.store.all("SELECT * FROM inbox WHERE assignment_id = ? AND kind IN ('cancelled', 'stopped', 'outside') ORDER BY id", root);

test('담당이 이미 실패했고 작업자만 돌 때 담당 번호로 멈춰도, 모두 꺼진 뒤 그 문제의 오너가 한 번 안다', () => {
  for (const count of [1, 3]) {
    const { h, other, mine, lead, word, workers } = orphans(count);
    h.ok(mine.root, 'stop_assignment', { id: lead, why, message: word });
    assert.deepEqual(workers.map((id) => h.get(id).cancelled_by), workers.map(() => 'order'));
    for (const id of workers) {
      assert.equal(news(h, other.root).length, 0, '아직 꺼지는 중이라 고친 파일이 정해지지 않았다');
      h.end(id, { code: 1 });
    }
    assert.equal(news(h, other.root).length, 1);
    const prompt = h.prompt(other.root);
    assert.match(prompt, new RegExp(`이미 실패한 배정 #${lead} [\\s\\S]*문제 #${mine.id} [\\s\\S]*${why}[\\s\\S]*새로 지시하기 전에는 이 일을 다시 맡기지 않는다`));
    for (const id of workers) assert.ok(prompt.includes(`#${id} `), `멈춘 작업자 #${id}`);
    h.refused(other.root, 'rerun_assignment', { id: lead, why }, /멈춘 일/);
    h.advance(60_000); h.end(other.root); h.advance(60_000);
    assert.equal(news(h, other.root).length, 1);
    assert.equal(notes(h, other.id).length, 1);
  }
});

test('실패한 담당의 작업자가 실행 없이 기다리던 중이면 멈춘 자리에서 바로 알린다', () => {
  const { h, other, mine, lead, word, workers: [worker] } = orphans();
  h.end(worker, { code: 1, outcome: { limit: { scope: '*', window: null, resetsAt: h.hub.now() + 3_600_000 } } });
  assert.equal(h.status(worker), 'waiting_limit');
  h.ok(mine.root, 'stop_assignment', { id: lead, why, message: word });
  assert.deepEqual(news(h, other.root).map((item) => [item.kind, item.body.id]), [['cancelled', lead]]);
});

test('살아 있는 담당을 멈추거나, 실패한 담당의 작업자를 번호로 멈추면 소식은 전처럼 하나다', async () => {
  const alive = given();
  alive.h.ok(alive.lead, 'delegate', { assignments: [job('일꾼', ['src/a/x']), job('일꾼2', ['src/a/y'])] });
  alive.h.ok(alive.mine.root, 'stop_assignment', { id: alive.lead, why, message: alive.word });
  await later();
  assert.deepEqual(news(alive.h, alive.other.root).map((item) => [item.kind, item.body.id]), [['cancelled', alive.lead]]);

  const { h, other, mine, lead, word, workers: [a, b] } = orphans(2);
  h.ok(mine.root, 'stop_assignment', { id: a, why, message: word });
  h.end(a, { code: 1 });
  assert.deepEqual(news(h, other.root).map((item) => [item.kind, item.body.id]), [['outside', a]]);
  // 남은 것을 담당 번호로 멈추면 그것만 새로 알린다
  h.ok(mine.root, 'stop_assignment', { id: lead, why, message: word });
  h.end(b, { code: 1 });
  assert.deepEqual(news(h, other.root).map((item) => [item.kind, item.body.id]), [['outside', a], ['cancelled', lead]]);
  assert.match(h.prompt(other.root), new RegExp(`이미 실패한 배정 #${lead} 화면 의 남은 작업자 #${b} 일꾼1 `));
});

test('작업자가 꺼지기 전에 그 문제를 통째로 멈췄으면 이 소식으로 다시 시작하지 않고, 사용자가 말하면 함께 전한다', () => {
  for (const failed of [false, true]) {
    const { h, other, mine, lead, word, workers: [worker], say } = orphans();
    if (failed) {
      // 오너까지 실패했고 다른 담당만 일하는 중이어도 같다
      sendMessage(h.hub, other.id, { text: '서버도 고쳐' });
      h.ok(other.root, 'delegate', { assignments: [job('서버', ['server'])] });
      crash(h, other.root);
    }
    h.ok(mine.root, 'stop_assignment', { id: lead, why, message: word });
    stopIssue(h.hub, other.id);
    if (failed) h.end(h.child(other.root, '서버'), { code: 1 });
    h.end(worker, { code: 1 });
    h.advance(60_000);
    assert.equal(h.status(other.root), failed ? 'failed' : 'cancelled');
    assert.equal(news(h, other.root).filter((item) => item.kind === 'cancelled').length, 1);
    say(other, '이어서 해');
    assert.match(h.prompt(other.root), new RegExp(`이미 실패한 배정 #${lead} [\\s\\S]*이어서 해|이어서 해[\\s\\S]*이미 실패한 배정 #${lead} `));
  }
});

test('멈춘 소식을 전하기 전에 담당을 다시 돌렸으면 옛 소식은 나중에도 전하지 않는다', () => {
  for (const exited of [false, true]) {
    const { h, other, mine, lead, word, workers: [worker], say } = orphans();
    // 그 문제의 오너가 다른 말을 듣고 일하는 중이라 소식은 턴이 끝나야 전해진다
    sendMessage(h.hub, other.id, { text: '진행은?' });
    h.ok(mine.root, 'stop_assignment', { id: lead, why, message: word });
    if (exited) h.end(worker, { code: 1 });
    h.ok(mine.root, 'rerun_assignment', { id: lead, why, message: say(mine, '그 일을 다시 돌려') });
    if (!exited) h.end(worker, { code: 1 });
    h.hub.tick();
    assert.equal(h.status(lead), 'running');
    crash(h, lead);
    h.end(other.root);
    assert.match(h.prompt(other.root), new RegExp(`\\[실패 #${lead} `));
    assert.doesNotMatch(h.prompt(other.root), /이미 실패한 배정/);
  }
});

test('같은 상황에서 자기 문제의 오너나 사용자가 멈추면 오너에게 따로 알리지 않는 것은 그대로다', () => {
  for (const byUser of [false, true]) {
    const { h, other, lead, workers: [worker] } = orphans();
    if (byUser) stop(h.hub, lead);
    else { sendMessage(h.hub, other.id, { text: '진행은?' }); h.ok(other.root, 'stop_assignment', { id: lead, why }); }
    h.end(worker, { code: 1 });
    assert.equal(h.get(worker).cancelled_by, byUser ? 'user' : 'owner');
    assert.equal(news(h, other.root).length, 0);
  }
});

test('이 문제의 배정은 근거 없이 다루고, 다른 역할은 여전히 못 쓰며, 지침의 사용법이 도구와 같다', () => {
  const { h, other, lead, word, say } = given();
  say(other, '진행은?');
  h.refused(lead, 'stop_assignment', { id: lead, why, message: word }, /이 역할이 쓸 수 없는 도구/);
  h.ok(other.root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
  h.ok(other.root, 'stop_assignment', { id: lead, why });
  assert.equal(h.get(lead).cancelled_by, 'owner');
  const tools = Object.fromEntries(toolsForRole('owner').map((tool) => [tool.name, tool.inputSchema]));
  for (const name of TOOLS) { assert.ok(tools[name].properties.message, name); assert.ok(!tools[name].required.includes('message'), name); }
  assert.match(prompts.owner, /다른 문제의 배정은 사용자가 시켰을 때만 멈추고, 고치고, 다시 실행한다[^\n]*message 에[^\n]*M12[^\n]*Q3/);
  for (const name of ['project_status', 'find_issues']) assert.ok(tools[name] && prompts.owner.includes(name), name);
});
