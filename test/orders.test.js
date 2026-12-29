// 오너가 자기 문제의 배정을 멈추고, 고치고, 다시 실행시키고, 담당 정보를 고치는 일. 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, later, prompts, risk } from './helpers.js';
import { retry, sendMessage, stop, stopIssue } from '../server/core/control.js';
import { askDanger, decide, pendingOf } from '../server/core/approvals.js';
import { fail } from '../server/core/runs.js';
import { assignmentDetail, issueView } from '../server/core/view.js';
import { lastReport } from '../server/core/evidence.js';
import { toolsForRole } from '../server/mcp/schemas.js';

const TOOLS = ['stop_assignment', 'edit_assignment', 'rerun_assignment', 'edit_agent'];
const why = '방향이 바뀌었습니다';

// 담당들에게 맡기고, 사용자의 새 말로 오너를 깨운 상태. 오너의 도구는 오너가 도는 동안만 쓸 수 있다
function given(jobs = [job('화면')], level = 'L1') {
  const h = makeHub();
  for (const name of new Set(jobs.map((item) => item.to))) h.agent(name, ['src']);
  const { id, root } = h.issue();
  h.card(root, level);
  if (['L2', 'L3'].includes(level)) h.ok(root, 'propose_plan', { level, reason: '여럿', text: '계획', assignments: jobs });
  else h.ok(root, 'delegate', { assignments: jobs });
  h.end(root);
  const ids = h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").map((item) => item.id);
  const say = (text = '진행은?') => { h.advance(1000); sendMessage(h.hub, id, { text }); };
  say();
  return { h, id, root, ids, lead: ids[0], say };
}
const notes = (h, id) => h.store.all("SELECT text FROM messages WHERE issue_id = ? AND sender = 'system' AND json_extract(meta_json, '$.kind') = 'order' ORDER BY id", id).map((item) => item.text);
const crash = (h, id) => { const run = h.live(id).run.id; fail(h.hub, id, '안 됨'); h.runner.end(run); };
// 꺼지라고 해도 시험이 끝낼 때까지 살아 있는 실행
const linger = (h) => { h.runner.stop = (run) => h.runner.stopped.push(run.id); };

test('오너가 담당을 멈추면 작업자도 함께 멈추고, 까닭이 한 줄로 남으며 사용자가 멈춘 것으로 보이지 않는다', async () => {
  const { h, id, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); h.end(lead);
  const worker = h.child(lead, '일꾼');
  h.ok(root, 'stop_assignment', { id: lead, why: '필요 없어진\n일입니다' });
  assert.deepEqual([lead, worker].map(h.status), ['cancelled', 'cancelled']);
  await later();
  assert.equal(h.live(worker), null);
  assert.deepEqual(notes(h, id).map((text) => text.split('\n').length), [1]);
  assert.match(notes(h, id)[0], /오너가 '화면' 의 일\(#\d+\)을 멈췄습니다: 화면 의 일을 끝낸다 · 까닭: 필요 없어진 일입니다/);
  for (const item of [lead, worker]) assert.match(assignmentDetail(h.hub, item).reason, /^오너가 멈춤: /);
  assert.doesNotMatch(JSON.stringify(issueView(h.hub, id)), /사용자가 멈|중단함|"중단"/);
  h.refused(root, 'stop_assignment', { id: lead, why }, /이미 끝난/);
  h.ok(root, 'delegate', { assignments: [job('화면')] }); // 오너가 멈춘 일은 같은 곳을 다시 맡길 수 있다
});

test('오너가 작업자 하나만 멈추면 그 담당에게 알리고 나머지는 계속 돈다', async () => {
  const { h, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼1', ['src/a']), job('일꾼2', ['src/b'])] }); h.end(lead);
  const [one, two] = ['일꾼1', '일꾼2'].map((name) => h.child(lead, name));
  h.ok(root, 'stop_assignment', { id: one, why });
  await later();
  assert.equal(h.status(two), 'running');
  assert.match(h.prompt(lead), /\[취소 #\d+ 일꾼1\]\n오너가 멈춤: 방향이[\s\S]*오너가 멈춘 일이니/);
  assert.doesNotMatch(h.prompt(lead), /사용자가 새로 지시하기 전에는/);
});

test('멈춘 일이 꺼지는 중에 보고하면 다 꺼진 뒤 고친 파일을 알고 다시 보고한다', () => {
  const { h, root, lead } = given();
  linger(h);
  const run = h.live(lead).run.id;
  h.ok(root, 'stop_assignment', { id: lead, why });
  h.ok(root, 'report', { result: 'done', summary: '멈췄습니다' }); h.end(root);
  assert.equal(h.status(root), 'waiting_children');
  assert.equal(lastReport(h.hub, root), null);
  h.runner.end(run, { code: 1, changes: [{ path: 'src/x.js', before: 'h1', after: 'h2', touched: true }] });
  assert.match(h.prompt(root), /\[멈춘 배정 #\d+ 화면\][\s\S]*이미 고친 파일은 그대로 있다: src\/x\.js/);
  h.ok(root, 'report', { result: 'done', summary: '멈췄습니다', commitMessage: '고침' }); h.end(root);
  assert.equal(h.status(root), 'reported');
  assert.deepEqual(lastReport(h.hub, root).files.changed, ['src/x.js']);
});

test('이미 꺼진 뒤에 보고하면 오너를 다시 깨우지 않는다', async () => {
  const { h, root, lead } = given();
  h.ok(root, 'stop_assignment', { id: lead, why });
  await later();
  h.ok(root, 'report', { result: 'done', summary: '멈췄습니다' }); h.end(root);
  h.advance(60_000);
  assert.equal(h.status(root), 'reported');
});

test('일하는 중인 배정을 고치면 앞 실행이 꺼진 뒤 같은 대화에서 고친 내용으로 잇는다', () => {
  const { h, id, root, lead } = given();
  linger(h);
  h.events(lead, [{ kind: 'text', text: '시작' }]);
  const { run, spec } = h.live(lead);
  const session = h.store.get('runs', run.id).session_id;
  h.ok(root, 'save_issue', { rules: [{ kind: 'must', text: '색은 파랑이다' }] });
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '파랗게 고친다', rules: ['R1', 'R2'], paths: ['src/new'], checks: [{ id: 'C1', what: '색', minLevel: '판단' }] });
  assert.deepEqual(h.runner.stopped, [run.id]);
  h.advance(5000);
  assert.deepEqual([h.status(lead), h.get(lead).hold, h.runner.live.size], ['queued', 'session', 2], '앞 실행이 살아 있으면 시작하지 않는다');
  h.runner.end(run.id, { code: 1 });
  const next = h.live(lead);
  assert.notEqual(next.run.id, run.id);
  assert.equal(next.spec.session, session);
  assert.deepEqual([spec.paths, next.spec.paths], [['src'], ['src/new']]);
  assert.match(next.spec.prompt, /배정이 바뀜[\s\S]*목표, 규칙, 경로, 확인 방법[\s\S]*목표: 파랗게 고친다[\s\S]*R2 \(해야 함\) 색은 파랑이다[\s\S]*경로: src\/new[\s\S]*C1 색/);
  assert.match(notes(h, id)[0], /고쳤습니다\(목표, 규칙, 경로, 확인 방법\): 파랗게 고친다 · 까닭: 방향이/);
  h.refused(lead, 'report', done(), /C1/);
  h.ok(lead, 'report', done('끝', { checks: [{ id: 'C1', level: '판단' }] })); h.end(lead);
  assert.equal(h.status(lead), 'reported');
});

test('시작하자마자 고쳐도 배정 내용이 빠지지 않고, 이미 낸 보고는 새 내용으로 다시 받는다', async () => {
  const { h, root, lead } = given();
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
  await later();
  assert.match(h.prompt(lead), /\[배정 #\d+\]\n목표: 새 목표/);
  assert.equal(h.store.one("SELECT run_id FROM inbox WHERE assignment_id = ? AND kind = 'assign'", lead).run_id, h.live(lead).run.id, '받기도 전에 멈춘 배정 글을 다시 준다');
  h.events(lead, [{ kind: 'text', text: '시작' }]);
  h.ok(lead, 'report', done('옛 목표대로 함'));
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '더 새로운 목표' });
  await later();
  assert.deepEqual([h.status(lead), lastReport(h.hub, lead)], ['running', null]);
  assert.match(h.prompt(lead), /목표: 더 새로운 목표/);
});

test('기다리는 배정도 고친다: 하위를 기다리면 깨우고, 작업자가 맡은 경로를 빼지는 못한다', () => {
  const { h, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); h.end(lead);
  const worker = h.child(lead, '일꾼');
  h.refused(root, 'edit_assignment', { id: lead, why, paths: ['src/b'] }, /작업자가 고친 경로 밖[\s\S]*일꾼\(src\/a\)/);
  assert.deepEqual(h.get(lead).paths, ['src'], '거부하면 아무것도 바뀌지 않는다');
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
  assert.deepEqual([h.status(lead), h.status(worker)], ['running', 'running']);
  assert.match(h.prompt(lead), /목표: 새 목표/);
});

test('작업자의 배정을 고치면 나눠 준 담당의 경로 안에서만 되고, 담당에게도 알린다', async () => {
  const { h, root, lead } = given([job('화면', ['src'])]);
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); h.end(lead);
  const worker = h.child(lead, '일꾼');
  h.refused(root, 'edit_assignment', { id: worker, why, paths: ['server'] }, /배정받은 경로 밖/);
  h.ok(root, 'edit_assignment', { id: worker, why, goal: '작업자의 새 목표' });
  await later();
  assert.match(h.prompt(worker), /작업자의 새 목표/);
  h.ok(worker, 'report', done()); h.end(worker);
  assert.match(h.prompt(lead), /\[작업자의 배정 #\d+ 일꾼\]\n오너가 이 배정을 고쳤다[\s\S]*작업자의 새 목표/);
});

test('고칠 때도 새로 맡길 때와 같은 검사를 거친다', () => {
  const { h, root, lead, id } = given([job('화면', ['src'])], 'L2');
  const refuse = (change, pattern) => h.refused(root, 'edit_assignment', { id: lead, why, ...change }, pattern);
  refuse({ paths: ['server'] }, /계획에 적은 경로 밖/);
  refuse({ paths: ['../밖'] }, /프로젝트 밖/);
  refuse({ rules: ['R9'] }, /카드에 없는 규칙/);
  refuse({ paths: [] }, /고칠 경로/);
  refuse({}, /하나 이상/);
  refuse({ checks: [{ id: 'C1', what: '가', minLevel: '판단' }, { id: 'C1', what: '나', minLevel: '판단' }] }, /번호가 겹칩니다/);
  assert.deepEqual([h.status(lead), notes(h, id)], ['running', []]);
  // 위험한 계획의 승인을 기다리는 동안 배정을 고쳐 먼저 시작할 수 없다
  h.ok(root, 'propose_plan', { level: 'L2', reason: '더함', text: '계획', risk, assignments: [job('화면', ['server'])] });
  refuse({ paths: ['src', 'server'] }, /계획에 적은 경로 밖/);
});

test('고치면서 멈춘 실행이 물어 둔 위험 명령은 거두고, 다시 하면 다시 묻는다', async () => {
  const { h, root, lead } = given();
  h.events(lead, [{ kind: 'text', text: '시작' }]);
  const ask = () => askDanger(h.hub, h.store.get('runs', h.live(lead).run.id), { command: 'rm -rf ../x', reason: '밖', kinds: [null] });
  const first = ask();
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
  await later();
  assert.equal(h.store.get('approvals', first).status, 'withdrawn');
  assert.throws(() => decide(h.hub, first, { approve: true }), /이미 처리한/);
  const second = ask();
  assert.notEqual(second, first);
  assert.equal(h.store.get('approvals', second).status, 'pending');
});

test('멈추고, 고치고, 다시 실행하면 앞의 담당과 작업자가 모두 꺼진 뒤 고친 내용으로 시작한다', () => {
  const { h, id, root, lead } = given();
  h.events(lead, [{ kind: 'text', text: '시작' }]);
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] });
  const worker = h.child(lead, '일꾼');
  const [leadRun, workerRun] = [h.live(lead).run.id, h.live(worker).run.id];
  linger(h);
  h.ok(root, 'stop_assignment', { id: lead, why });
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
  assert.equal(h.status(lead), 'cancelled', '고치기만 해서는 시작하지 않는다');
  h.refused(root, 'rerun_assignment', { id: worker, why }, /함께 멈춘 작업자/);
  h.ok(root, 'rerun_assignment', { id: lead, why: '다시 필요합니다' }); h.end(root);
  h.runner.end(leadRun, { code: 1 });
  h.advance(5000);
  assert.deepEqual([h.status(lead), h.get(lead).hold, h.get(lead).hold_ref], ['queued', 'session', worker]);
  h.runner.end(workerRun, { code: 1 });
  assert.equal(h.status(lead), 'running');
  assert.match(h.prompt(lead), /새 목표/);
  assert.match(h.prompt(lead), /오너가 이 배정을 다시 실행시켰다[\s\S]*까닭: 다시 필요합니다/);
  assert.deepEqual([h.get(lead).cancelled_by, h.get(lead).reason], [null, null]);
  assert.equal(h.status(root), 'waiting_children');
  assert.equal(notes(h, id).length, 3);
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); // 함께 멈췄던 일도 다시 나눌 수 있다
});

test('다시 실행한 배정을 또 멈춰도 담당에게 다시 알린다', async () => {
  const { h, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a']), job('일꾼2', ['src/b'])] }); h.end(lead);
  const worker = h.child(lead, '일꾼');
  for (let i = 0; i < 2; i += 1) {
    h.advance(1000);
    h.ok(root, 'stop_assignment', { id: worker, why });
    await later();
    assert.match(h.prompt(lead), /\[취소 #\d+ 일꾼\]/); h.end(lead);
    h.advance(1000);
    if (!i) { h.ok(root, 'rerun_assignment', { id: worker, why }); assert.equal(h.status(worker), 'running'); }
  }
});

test('실패한 배정을 다시 실행하고, 사용자에게 올려 둔 실패 카드는 거둔다', () => {
  const { h, id, root, lead } = given();
  h.refused(root, 'rerun_assignment', { id: lead, why }, /실패했거나 멈춘 배정만/);
  crash(h, lead);
  h.ok(root, 'raise_failure', { id: lead, cause: '못 찾음', smaller: job('화면') });
  h.ok(root, 'rerun_assignment', { id: lead, why });
  assert.deepEqual([h.status(lead), pendingOf(h.hub, root).length], ['running', 0]);
  h.end(root);
  assert.equal(h.status(root), 'waiting_children');
  assert.match(notes(h, id)[0], /다시 실행시켰습니다/);
});

test('보고한 뒤 같은 턴에서 다시 실행하면 앞의 보고를 거둔다', () => {
  const { h, root, lead } = given();
  crash(h, lead);
  h.ok(root, 'report', { result: 'partial', summary: '실패했습니다' });
  assert.match(h.ok(root, 'rerun_assignment', { id: lead, why }), /앞서 낸 보고는 거뒀습니다/);
  h.end(root);
  assert.equal(h.status(root), 'waiting_children');
});

test('사용자가 멈춘 배정은 사용자가 새로 말하기 전에는 고치거나 다시 실행하거나 다시 맡길 수 없다', async () => {
  const { h, root, lead, say } = given();
  h.advance(1000);
  stop(h.hub, lead);
  await later();
  const all = [['rerun_assignment', { id: lead, why }], ['edit_assignment', { id: lead, why, goal: '같은 일' }], ['delegate', { assignments: [job('화면')] }]];
  for (const [tool, args] of all) h.refused(root, tool, args, /사용자가 멈춘 일/);
  h.end(root); h.end(root);
  say('다시 해도 돼'); h.end(root); // 턴이 끝나야 오너가 그 말을 받는다
  h.ok(root, 'rerun_assignment', { id: lead, why });
  assert.equal(h.status(lead), 'running');
});

test('사용자가 멈춘 일을 다른 배정을 고치거나 다시 실행하는 것으로 비켜 갈 수 없다', async () => {
  const { h, root, ids: [a, b, c] } = given([job('화면', ['src/a']), job('화면', ['src/b']), job('화면', ['src/a/x'])]);
  crash(h, c);
  h.advance(1000);
  stop(h.hub, a);
  await later();
  h.refused(root, 'edit_assignment', { id: b, why, paths: ['src/a', 'src/b'] }, /사용자가 멈춘 일/);
  h.refused(root, 'rerun_assignment', { id: c, why }, /사용자가 멈춘 일/);
  h.ok(root, 'edit_assignment', { id: b, why, goal: '다른 곳의 일' });
  h.ok(root, 'edit_agent', { agent: '화면', name: '새화면', why });
  h.refused(root, 'delegate', { assignments: [job('새화면', ['src/a'])] }, /사용자가 멈춘 일/);
});

test('담당이 실패한 뒤 남은 작업자를 사용자가 멈춰도 사용자가 멈춘 일로 남는다', async () => {
  const { h, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] });
  crash(h, lead);
  h.advance(1000);
  stop(h.hub, lead);
  await later();
  h.refused(root, 'rerun_assignment', { id: lead, why }, /사용자가 멈춘 일/);
});

test('사용자가 문제를 통째로 멈춘 뒤 새로 말하면 오너가 그 배정을 다시 실행할 수 있다', async () => {
  const { h, id, root, lead, say } = given();
  h.advance(1000);
  stopIssue(h.hub, id);
  await later();
  assert.equal(h.live(root), null);
  say('이어서 해 줘');
  h.ok(root, 'rerun_assignment', { id: lead, why });
  assert.equal(h.status(lead), 'running');
});

test('담당 정보를 고치면 파일의 그 줄만 바뀌고, 하던 배정과 승인을 기다리는 계획도 새 이름을 따른다', () => {
  const { h, id, root, lead } = given();
  h.agent('서버');
  const file = h.store.one("SELECT file FROM agents WHERE name = '화면'").file;
  h.profiles.write(file, `${h.profiles.read(file)}\n## 메모\n손으로 적은 글\n`);
  const before = h.profiles.read(file);
  h.ok(root, 'propose_plan', { level: 'L2', reason: '더함', text: '계획', risk, assignments: [job('화면', ['src/z'])] });
  h.refused(root, 'edit_agent', { agent: '없는이', name: '가', why }, /담당이 없습니다/);
  h.refused(root, 'edit_agent', { agent: '화면', name: '서버', why }, /이미 있습니다/);
  h.refused(root, 'edit_agent', { agent: '화면', why }, /하나 이상/);
  h.refused(root, 'edit_agent', { agent: '화면', paths: ['../밖'], why }, /프로젝트 밖/);
  assert.equal(h.profiles.read(file), before, '거부하면 파일도 그대로다');
  h.ok(root, 'edit_agent', { agent: '화면', name: '화면 꾸미기', area: '버튼과\n색', paths: ['src', 'web/**'], why });
  assert.equal(h.profiles.read(file), before.replace('# 화면 담당', '# 화면 꾸미기 담당').replace('화면 영역', '버튼과 색').replace('경로: src', '경로: src, web'));
  const agent = h.store.one("SELECT * FROM agents WHERE name = '화면 꾸미기'");
  assert.deepEqual([agent.area, agent.paths, h.get(lead).name], ['버튼과 색', ['src', 'web'], '화면 꾸미기']);
  assert.equal(h.status(lead), 'running', '하던 일은 멈추지 않는다');
  assert.match(notes(h, id)[0], /^오너가 화면 담당의 정보를 고쳤습니다 · 이름: 화면 → 화면 꾸미기 · 맡은 영역: 버튼과 색 · 경로: src, web · 까닭: 방향이/);
  h.end(root);
  decide(h.hub, pendingOf(h.hub, root)[0].id, { approve: true });
  assert.equal(h.store.all("SELECT * FROM assignments WHERE name = '화면 꾸미기'").length, 2);
  assert.equal(h.store.get('issues', id).level, 'L2', '같은 담당을 두 명으로 세지 않는다');
});

test('다른 역할은 새 도구를 쓸 수 없고, 오너도 다른 문제의 배정과 검증자는 다루지 못한다', () => {
  for (const role of ['lead', 'worker', 'verifier']) assert.deepEqual(toolsForRole(role, [{ name: 'x', purpose: 'y' }], true).filter((tool) => TOOLS.includes(tool.name)), [], role);
  const { h, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] });
  const worker = h.child(lead, '일꾼');
  for (const who of [lead, worker]) for (const tool of TOOLS) h.refused(who, tool, { id: worker, why }, /이 역할이 쓸 수 없는 도구/);
  const other = h.issue('다른 문제');
  const checker = h.store.insert('assignments', { issue_id: h.get(root).issue_id, parent_id: root, role: 'verifier', name: '검증자', goal: '확인', created_at: 1, updated_at: 1 });
  for (const tool of TOOLS.slice(0, 3)) {
    h.refused(other.root, tool, { id: lead, why }, /다른 문제 #\d+ 의 배정이라 사용자가 시켰을 때만/);
    h.refused(root, tool, { id: checker, why }, /검증자라/);
    h.refused(root, tool, { id: root, why }, /이 문제의 배정이 아닙니다/);
  }
});

test('사용자의 다시 시도는 여전히 실패한 배정에만 된다', async () => {
  const { h, root, lead } = given();
  h.ok(root, 'stop_assignment', { id: lead, why });
  await later();
  assert.throws(() => retry(h.hub, lead), /실패한 배정만/);
});

test('오너 지침에 새 권한과 허락받지 않는다는 규칙이 있고, 적힌 도구가 실제로 있다', () => {
  const tools = toolsForRole('owner').map((tool) => tool.name);
  for (const tool of [...TOOLS, 'delegate', 'propose_plan', 'propose_agent']) { assert.ok(tools.includes(tool), tool); assert.ok(prompts.owner.includes(tool), tool); }
  assert.match(prompts.owner, /멈추고, 고치고, 실행시키고, 새로 만드는 권한은 네게 있다\. 사용자에게 허락받지 않고/);
});
