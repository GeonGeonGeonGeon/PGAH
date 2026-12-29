// 순환선에 보낼 배정(/api/trains): 열린 문제의 것만, 조직도와 같은 상태로, '내가 답할 것' 과 어긋나지 않게 준다.
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { uiRoutes } from '../server/api/ui.js';
import { askDanger, decide, pendingOf } from '../server/core/approvals.js';
import { complete, createIssue, hold, retry, undoComplete } from '../server/core/control.js';
import { setRoles } from '../server/core/models.js';
import { removeProject, restoreProject } from '../server/core/projects.js';
import { answerFromUser, askedToUser } from '../server/core/questions.js';
import { rootOf } from '../server/core/states.js';
import { trainsView } from '../server/core/trains.js';
import { issueView, stateView } from '../server/core/view.js';
import { done, job, makeHub, risk } from './helpers.js';
import { makeLab } from './lab.js';

const KEYS = ['id', 'issueId', 'issueTitle', 'heldAt', 'projectId', 'agentId', 'parentId', 'role', 'agentName', 'name', 'goal', 'status', 'statusLabel', 'mark', 'hold', 'line', 'since', 'stall', 'resetsAt', 'checking', 'needsMe'];
const SAME = ['id', 'parentId', 'role', 'name', 'status', 'statusLabel', 'mark', 'hold', 'line', 'since', 'stall', 'resetsAt'];
const pickKeys = (item, keys) => Object.fromEntries(keys.map((key) => [key, item[key]]));

// 볼 때마다 모양, 차례, 조직도와 같은지, 답할 것과 맞는지를 함께 본다
function look(h) {
  const { trains } = trainsView(h.hub);
  for (const item of trains) assert.deepEqual(Object.keys(item), KEYS);
  assert.deepEqual(trains.map((item) => item.id), trains.map((item) => item.id).toSorted((a, b) => a - b));
  const { todos, issues } = stateView(h.hub);
  assert.deepEqual([...new Set(trains.map((item) => item.issueId))].toSorted((a, b) => a - b), issues.map((issue) => issue.id).toSorted((a, b) => a - b), '열린 문제가 빠짐없이 든다');
  for (const issue of issues) {
    const own = trains.filter((item) => item.issueId === issue.id);
    const board = issueView(h.hub, issue.id).assignments.toSorted((a, b) => a.id - b.id);
    assert.deepEqual(own.map((item) => pickKeys(item, SAME)), board.map((item) => pickKeys(item, SAME)), '조직도와 같다');
    const wanted = todos.some((todo) => todo.issueId === issue.id && !['done', 'tidy', 'memory'].includes(todo.kind));
    assert.equal(own.some((item) => item.needsMe), wanted, `#${issue.id} 의 답할 것과 맞다`);
  }
  return trains;
}
const of = (h, id) => look(h).find((item) => item.id === id);
const needs = (h) => look(h).filter((item) => item.needsMe).map((item) => item.id);

// 오너가 맡기고 기다린다
function started(h, name = '화면', extra = {}) {
  if (!h.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', h.project, name)) h.agent(name);
  const { id, root } = h.issue(`${name} 일`);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job(name, [name], extra)] });
  h.end(root);
  return { id, root, lead: h.child(root, name) };
}
function finish(h, { root, lead }) {
  h.ok(lead, 'report', done()); h.end(lead);
  h.ok(root, 'accept', { id: lead }); h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
}

test('오너와 담당과 작업자가 약속한 모양으로 나온다', () => {
  const h = makeHub();
  const agentId = h.agent('화면');
  const a = started(h, '화면', { goal: '\n  첫 줄  \n둘째 줄' });
  h.ok(a.lead, 'delegate', { assignments: [job('돕는 이', ['화면/a'])] });
  h.end(a.lead);
  const worker = h.child(a.lead, '돕는 이');
  const [owner, lead, helper] = look(h);
  assert.deepEqual(owner, {
    id: a.root, issueId: a.id, issueTitle: '버튼', heldAt: null, projectId: h.project, agentId: null, parentId: null, role: 'owner', agentName: '오너', name: '오너', goal: null,
    status: 'waiting_children', statusLabel: '하위 결과 기다림', mark: 'run', hold: null, line: '하위 결과를 기다림', since: null, stall: null, resetsAt: null, checking: false, needsMe: false,
  });
  assert.deepEqual([lead.id, lead.agentId, lead.parentId, lead.role, lead.goal], [a.lead, agentId, a.root, 'lead', '첫 줄']);
  assert.deepEqual([helper.id, helper.agentId, helper.parentId, helper.role, helper.status], [worker, null, a.lead, 'worker', 'running']);
  assert.equal(typeof helper.since, 'number');
});

test('한 담당이 여럿 맡으면 name 에만 (2) 가 붙고 agentName 은 같다', () => {
  const h = makeHub();
  h.agent('화면');
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['a']), job('화면', ['b'])] });
  h.end(root);
  assert.deepEqual(look(h).slice(1).map((item) => [item.agentName, item.name]), [['화면', '화면'], ['화면', '화면 (2)']]);
});

test('여러 프로젝트의 것이 나오고, 완료·합친 문제와 제거한 프로젝트의 것은 빠진다', () => {
  const h = makeHub();
  const a = started(h);
  const other = h.store.insert('projects', { name: '둘째', path: 'C:\\둘째', consent_at: 1, created_at: 1 });
  const second = createIssue(h.hub, { projectId: other, text: '다른 일' });
  const secondRoot = rootOf(h.hub, second).id;
  assert.deepEqual(look(h).map((item) => [item.id, item.projectId]), [[a.root, h.project], [a.lead, h.project], [secondRoot, other]]);

  const twin = h.issue('같은 일');
  assert.ok(look(h).some((item) => item.id === twin.root));
  h.ok(twin.root, 'save_issue', { title: '버튼', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '눌리게 한다' }], sameAs: a.id });
  assert.equal(h.store.get('issues', twin.id).status, 'merged');
  assert.ok(!look(h).some((item) => item.issueId === twin.id));

  removeProject(h.hub, other, { stop: true });
  assert.ok(!look(h).some((item) => item.projectId === other));
  restoreProject(h.hub, other, { consent: true });
  assert.ok(look(h).some((item) => item.projectId === other));
});

test('끝난 배정은 완료할 때까지 남고 needsMe 는 거짓이다. 완료를 되돌리면 돌아온다', () => {
  const h = makeHub();
  const a = started(h);
  finish(h, a);
  assert.deepEqual(stateView(h.hub).todos.map((todo) => todo.kind), ['done']);
  assert.deepEqual(look(h).map((item) => [item.status, item.needsMe]), [['reported', false], ['accepted', false]]);
  complete(h.hub, a.id);
  assert.deepEqual(look(h), []);
  undoComplete(h.hub, a.id);
  assert.deepEqual(look(h).map((item) => item.id), [a.root, a.lead]);
});

test('질문: 사용자에게 물은 오너만 참이고 답하면 거짓이다. 위로 물은 담당은 아니다', () => {
  const h = makeHub();
  const a = started(h);
  const question = { text: '무슨 색?', why: '안 적혀 있음', options: ['빨강', '파랑'] };
  h.ok(a.lead, 'ask_up', { questions: [question] }); h.end(a.lead);
  assert.equal(of(h, a.lead).status, 'waiting_answer');
  assert.deepEqual(needs(h), []);
  h.ok(a.root, 'ask_user', { questions: [question] }); h.end(a.root);
  assert.deepEqual(needs(h), [a.root]);
  answerFromUser(h.hub, a.id, [{ id: askedToUser(h.hub, a.id)[0].id, answer: '빨강' }]);
  assert.deepEqual(needs(h), []);
});

test('계획 승인은 오너, 명령 확인은 그 명령을 부른 배정이다', () => {
  const h = makeHub();
  h.agent('화면');
  const plan = h.issue();
  h.card(plan.root, 'L2');
  h.ok(plan.root, 'propose_plan', { level: 'L2', text: '계획', reason: '까닭', risk,assignments: [job('화면')] }); h.end(plan.root);
  assert.deepEqual(needs(h), [plan.root]);
  decide(h.hub, pendingOf(h.hub, plan.root)[0].id, { approve: true });
  assert.deepEqual(needs(h), []);

  const lead = h.child(plan.root, '화면');
  const asked = askDanger(h.hub, h.store.get('runs', h.live(lead).run.id), { command: 'npm publish', reason: '밖으로 보냄' });
  assert.deepEqual([needs(h), of(h, lead).mark], [[lead], 'ask']);
  decide(h.hub, asked, { approve: true });
  assert.deepEqual(needs(h), []);
});

test('실패: 오너가 다루는 동안은 거짓이고, 사용자에게 올라오면 실패한 배정과 오너가 참이다', () => {
  const h = makeHub({ maxErrors: 1 });
  const a = started(h);
  for (let tries = 0; h.status(a.lead) !== 'failed'; tries += 1) { assert.ok(tries < 20, h.status(a.lead)); if (h.live(a.lead)) h.end(a.lead, { code: 1, outcome: { error: { kind: 'other', message: '고장' } } }); else h.advance(20 * 60_000); }
  assert.deepEqual(needs(h), []);
  h.ok(a.root, 'raise_failure', { id: a.lead, cause: '못 찾음', smaller: job('화면') }); h.end(a.root);
  assert.deepEqual(needs(h), [a.root, a.lead]);
  retry(h.hub, a.lead);
  assert.deepEqual(needs(h), []);

  // 오너 자신의 실패는 바로 사용자의 것이다
  h.store.update('assignments', a.root, { status: 'failed', reason: '고장', ended_at: h.hub.now() });
  assert.deepEqual(needs(h), [a.root]);
});

test('로그인·모델 없음·헛돌기는 그 배정이 참이고, 한도를 기다리는 것은 거짓이다', () => {
  const h = makeHub();
  const a = started(h);
  const run = h.live(a.lead).run.id;
  h.store.update('runs', run, { stall: { kind: 'idle', text: '20분째 진척이 없음', at: 5, kept: false }, status: 'running' });
  assert.deepEqual([needs(h), of(h, a.lead).stall], [[a.lead], '20분째 진척이 없음']);
  h.store.update('runs', run, { stall: { kind: 'idle', text: '20분째 진척이 없음', at: 5, kept: true } });
  assert.deepEqual([needs(h), of(h, a.lead).stall], [[], null], '그대로 두기로 했으면 알리지 않는다');

  h.end(a.lead, { code: 1, outcome: { error: { kind: 'login', message: '로그인' } } });
  assert.deepEqual([needs(h), of(h, a.lead).statusLabel], [[a.lead], '로그인 기다림']);

  const b = makeHub();
  const c = started(b);
  const resetsAt = b.hub.now() + 3_600_000;
  b.end(c.lead, { code: 1, outcome: { error: { kind: 'limit', message: '한도' }, limit: { scope: '*', window: 'five_hour', resetsAt } } });
  assert.deepEqual([needs(b), of(b, c.lead).status], [[], 'waiting_limit']);

  const d = makeHub();
  const e = started(d);
  d.store.update('assignments', e.lead, { hold: 'model' });
  assert.deepEqual(needs(d), [e.lead]);
});

test('보류한 문제의 배정은 보류한 시각과 함께 나오고, 답할 것에서 빠지듯 needsMe 도 거짓이다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'ask_user', { questions: [{ text: '무슨 색?', why: '모름', options: ['빨강', '파랑'] }] }); h.end(root);
  assert.deepEqual(needs(h), [root]);
  hold(h.hub, id, true);
  assert.deepEqual([needs(h), of(h, root).heldAt], [[], h.store.get('issues', id).held_at]);
  assert.equal(typeof of(h, root).heldAt, 'number');
  hold(h.hub, id, false);
  assert.deepEqual([needs(h), of(h, root).heldAt], [[root], null]);
});

test('checking 은 검증이 도는 동안, 검증받는 변경을 만든 담당과 작업자만 참이다', () => {
  const h = makeHub();
  const model = { id: 'claude-haiku', effort: null };
  setRoles(h.hub, { owner: model, lead: model, worker: model, verifier: model });
  h.agent('화면'); h.agent('조사');
  const { root } = h.issue();
  h.card(root, 'L3');
  h.ok(root, 'propose_plan', { level: 'L3', reason: '둘이 함', text: '함께 한다', assignments: [job('화면', ['src']), job('조사', [], { readOnly: true })] }); h.end(root);
  const [lead, reader] = [h.child(root, '화면'), h.child(root, '조사')];
  h.ok(lead, 'delegate', { assignments: [job('돕는 이', ['src'])] }); h.end(lead);
  const worker = h.child(lead, '돕는 이');
  h.ok(worker, 'report', done('고침', { changedFiles: ['src/a.js'] }));
  h.end(worker, { changes: [{ path: 'src/a.js', before: '1', after: '2', touched: true }] });
  h.ok(lead, 'accept', { id: worker }); h.ok(lead, 'report', done()); h.end(lead);
  h.ok(reader, 'report', done()); h.end(reader);
  const checking = () => look(h).filter((item) => item.checking).map((item) => item.id);
  assert.deepEqual(checking(), []);
  h.ok(root, 'accept', { id: lead }); h.ok(root, 'accept', { id: reader }); h.ok(root, 'report', { result: 'done', summary: '끝', commitMessage: '고침' }); h.end(root);
  const verifier = h.child(root, '검증자');
  assert.deepEqual([of(h, verifier).role, of(h, verifier).agentId, of(h, verifier).status], ['verifier', null, 'running']);
  assert.deepEqual(checking(), [lead, worker]);
  h.ok(verifier, 'report', { rules: [{ id: 'R1', kept: 'yes', why: '봄' }], findings: [] }); h.end(verifier);
  assert.deepEqual(checking(), []);
});

// ── 크기 ── 프로젝트 8개에 담당 20명씩. 배정마다 도구 기록 200개, 끝난 것은 긴 보고, 문제마다 파일 60개를 검증받는 중
test('프로젝트 8개에 담당 20명씩이어도 가볍다', (t) => {
  const h = makeHub();
  const { store } = h;
  const long = '가'.repeat(2000);
  store.tx(() => {
    for (let p = 0; p < 8; p += 1) {
      const project = store.insert('projects', { name: `큰 ${p}`, path: `C:\\큰${p}`, consent_at: 1, created_at: 1 });
      const issue = store.insert('issues', { project_id: project, title: `일 ${p}`, request: '일', created_at: 1, updated_at: 1 });
      const add = (values) => store.insert('assignments', { issue_id: issue, goal: `목표\n${long}`, context: long, created_at: 1, updated_at: 1, ...values });
      const owner = add({ role: 'owner', name: '오너', status: 'waiting_children' });
      for (let n = 0; n < 20; n += 1) {
        const agent = store.insert('agents', { project_id: project, name: `담당 ${n}`, area: '일', created_at: 1 });
        const busy = n % 2 === 0;
        const id = add({ role: 'lead', agent_id: agent, parent_id: owner, name: `담당 ${n}`, status: busy ? 'running' : 'accepted', provider: 'claude', model: 'haiku' });
        const run = store.insert('runs', { issue_id: issue, assignment_id: id, token: `${id}`, provider: 'claude', model: 'haiku', status: busy ? 'running' : 'ended', started_at: 1 });
        for (let e = 0; e < 200; e += 1) store.insert('events', { run_id: run, assignment_id: id, at: e, kind: 'tool', call_id: `${e}`, name: 'Bash', command: 'npm test', data: { input: { command: long } } });
        if (!busy) store.insert('reports', { assignment_id: id, run_id: run, result: 'done', summary: long, body: { details: long }, level: '판단', created_at: 1 });
        for (let f = 0; f < 3; f += 1) store.insert('snapshots', { issue_id: issue, assignment_id: id, run_id: run, path: `src/${n}/${f}.js`, before_hash: 'a', after_hash: 'b', created_at: 1 });
        if (n === 19) store.insert('verifications', { issue_id: issue, assignment_id: id, run_id: run, upto: 1_000_000, message_id: 0, created_at: 1 });
      }
    }
  });
  // 다른 프로그램이 바쁘면 걸린 시간은 몇 배로 튄다. 우리 코드가 쓰는 만큼은 가장 빠른 값과 CPU 시간이 보여 준다
  const time = (fn) => {
    const [cpu, list] = [process.cpuUsage(), Array.from({ length: 60 }, () => { const from = performance.now(); fn(); return performance.now() - from; }).sort((a, b) => a - b)];
    const { user, system } = process.cpuUsage(cpu);
    return { best: list[0], middle: list[30], cpu: (user + system) / 60_000 };
  };
  const { trains } = trainsView(h.hub);
  assert.equal(trains.length, 8 * 21);
  assert.equal(trains.filter((item) => item.checking).length, 160);
  const view = time(() => JSON.stringify(trainsView(h.hub)));
  const state = time(() => JSON.stringify(stateView(h.hub)));
  const show = ({ best, middle, cpu }) => `가장 빠름 ${best.toFixed(1)}ms, 가운데 ${middle.toFixed(1)}ms, CPU ${cpu.toFixed(1)}ms`;
  t.diagnostic(`배정 ${trains.length}개 · /api/trains ${show(view)} · ${Math.round(JSON.stringify({ trains }).length / 1024)}KB · 견줄 /api/state ${show(state)}`);
  assert.ok(view.best < 100,`너무 느림: ${show(view)}`);
});

test('주소는 GET /api/trains 이고 /api/state 의 칸은 늘지 않는다', () => {
  const h = makeHub();
  started(h);
  const call = (name) => uiRoutes(h.hub, null).find((route) => route.method === 'GET' && route.pattern.test(name)).handle({});
  assert.deepEqual(call('/api/trains'), trainsView(h.hub));
  assert.deepEqual(Object.keys(call('/api/state')), ['projects', 'removed', 'agents', 'tools', 'issues', 'todos', 'roles', 'models', 'settings', 'usage', 'limits', 'guard', 'logins', 'version', 'update', 'restartNeeded']);
});

test('진짜 서버: 화면은 읽고, 열쇠가 없거나 등록하지 않은 기기는 /api/state 처럼 막힌다', { timeout: 60_000 }, async (t) => {
  const host = 'pgah.tail1234.ts.net';
  const lab = await makeLab(t, { config: { remote: `https://${host}` } });
  assert.deepEqual(await lab.api('/api/trains'), { trains: [] });
  const send = (route, headers) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: lab.port, path: route, agent: false, headers }, (response) => { let text = ''; response.setEncoding('utf8'); response.on('data', (chunk) => { text += chunk; }); response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text) })); }).on('error', reject);
  });
  const outside = { host, 'x-forwarded-host': host, 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.0.9' };
  for (const headers of [{}, outside, { ...outside, 'x-hub-key': lab.key }]) {
    const answer = await send('/api/trains', headers);
    assert.equal(answer.status, 401);
    assert.deepEqual(answer, await send('/api/state', headers));
  }
});
