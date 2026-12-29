// 오너의 멈추기·고치기·다시 실행을 일부러 꼬이게 한 실험. 토큰도 프로세스도 쓰지 않는다.
// 앞쪽은 처음부터 버텨 낸 상황이고, 뒤쪽은 이 실험으로 찾아 고친 문제가 다시 생기지 않는지 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, later, risk } from './helpers.js';
import { addAgent, retry, sendMessage, stop, stopIssue } from '../server/core/control.js';
import { askDanger, decide, pendingOf, takeDanger } from '../server/core/approvals.js';
import { fail } from '../server/core/runs.js';
import { answerFromUser } from '../server/core/questions.js';
import { RuleError, isActive } from '../server/core/states.js';

const why = '방향이 바뀌었습니다';

// 담당들에게 맡기고, 사용자의 새 말로 오너를 깨운 상태
function given(jobs = [job('화면')], level = 'L1') {
  const h = makeHub();
  for (const name of new Set(jobs.map((item) => item.to))) h.agent(name, ['src']);
  const { id, root } = h.issue();
  h.card(root, level);
  if (level === 'L1') h.ok(root, 'delegate', { assignments: jobs });
  else h.ok(root, 'propose_plan', { level, reason: '큼', text: '계획', assignments: jobs });
  h.end(root);
  const ids = h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").map((item) => item.id);
  const say = (text = '진행은?', issue = id) => { h.advance(1000); return `M${sendMessage(h.hub, issue, { text }).id}`; };
  say();
  return { h, id, root, ids, lead: ids[0], say };
}
const crash = (h, id) => { const run = h.live(id).run.id; fail(h.hub, id, '안 됨'); h.runner.end(run); };
const linger = (h) => { h.runner.stop = (run) => h.runner.stopped.push(run.id); };
const lastWord = (h) => `M${h.store.one("SELECT max(id) AS id FROM messages WHERE sender = 'user'").id}`;
const quiet = async (h, act) => { h.advance(1000); act(); await later(); h.advance(1000); };

// ── 버텨 낸 상황 ──

// 멈추기·고치기·다시 실행·나누기·보고·죽음·사용자의 중단과 다시 시도를 마구 섞는다. 꺼지라고 한 실행은 제멋대로 늦게 꺼진다
function shuffle(seed) {
  let state = seed * 7919;
  const rand = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const h = makeHub();
  h.agent('화면', ['src']);
  const live = () => [...h.runner.live.values()];
  h.runner.stop = (run) => { const item = h.runner.live.get(run.id); if (item) item.dying = true; };
  const start = h.runner.start.bind(h.runner);
  const told = new Map();
  h.runner.start = (run, spec) => {
    assert.ok(!live().some((item) => item.run.assignment_id === run.assignment_id), `#${run.assignment_id} 이 둘 함께 돈다`);
    assert.ok(!spec.session || !live().some((item) => h.store.get('runs', item.run.id).session_id === spec.session), `#${run.assignment_id} 이 남이 쓰는 대화를 잇는다`);
    const { role, goal } = h.get(run.assignment_id);
    if (role !== 'owner' && !(spec.session && told.get(run.assignment_id) === goal + spec.session)) assert.ok(spec.prompt.includes(goal), `#${run.assignment_id} 이 고친 목표를 모른다`);
    start(run, spec);
    told.set(run.assignment_id, goal + h.store.get('runs', run.id).session_id);
  };
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/a']), job('화면', ['src/b'])] }); h.end(root);

  let count = 0;
  const goal = () => `목표<${count += 1}>`;
  const held = new Set(); // 사용자가 멈췄고 그 뒤로 말하지 않은 배정
  const all = () => h.store.all("SELECT * FROM assignments WHERE role IN ('lead', 'worker')");
  const works = (item) => { const found = h.live(item); return Boolean(found && !found.dying && h.status(item) === 'running'); };
  const owner = (tool, args) => { if (works(root)) h.call(root, tool, { why, ...args }); };
  const say = () => { h.advance(10); sendMessage(h.hub, id, { text: '말' }); held.clear(); h.advance(10); };
  const accept = () => { for (const item of all()) if (item.status === 'reported' && works(item.parent_id)) h.call(item.parent_id, 'accept', { id: item.id }); };
  const ruled = (act) => { try { act(); } catch (error) { if (!(error instanceof RuleError)) throw error; } };
  const acts = [
    say, accept, () => h.advance(500),
    () => { const item = pick(live().filter((entry) => entry.dying)); if (item) h.runner.end(item.run.id, { code: 1 }); },
    () => { const item = pick(live()); if (item) h.runner.handlers.events(item.run.id, [{ kind: 'text', text: '일하는 중' }], 0); },
    () => owner('stop_assignment', { id: pick(all()).id }),
    () => owner('edit_assignment', { id: pick(all()).id, goal: goal() }),
    () => owner('rerun_assignment', { id: pick(all()).id }),
    () => owner('rerun_assignment', { id: pick(all()).id }),
    () => { if (works(root) && all().length < 9) h.call(root, 'delegate', { assignments: [job('화면', [pick(['src/a', 'src/b', 'src/c'])], { goal: goal() })] }); },
    () => { const item = pick(all().filter((entry) => entry.role === 'lead' && works(entry.id))); if (item && all().length < 9) h.call(item.id, 'delegate', { assignments: [job(`일꾼${count += 1}`, [`${item.paths[0]}/${count}`], { goal: goal() })] }); },
    () => { const item = pick(all().filter((entry) => works(entry.id))); if (item) { h.call(item.id, 'report', done()); if (rand() < 0.7) h.end(item.id); } },
    () => { const item = pick(all().filter((entry) => works(entry.id))); if (item && rand() < 0.5) h.end(item.id, { outcome: { error: { kind: 'fatal', message: '죽음' } } }); },
    () => { if (works(root)) h.end(root); },
    () => { const item = pick(all().filter(isActive)); if (item && rand() < 0.4) { h.advance(10); stop(h.hub, item.id); held.add(item.id); h.advance(10); } },
    () => { const item = pick(all().filter((entry) => entry.status === 'failed')); if (item && rand() < 0.3) ruled(() => retry(h.hub, item.id)); },
  ];
  const check = () => {
    for (const item of held) assert.ok(!isActive(h.get(item)), `사용자가 멈춘 #${item} 이 되살아남`);
    for (const item of h.store.all("SELECT id FROM assignments WHERE status = 'running'")) assert.ok(h.live(item.id), `#${item.id} 은 실행이 없는데 실행 중`);
  };
  for (let i = 0; i < 60; i += 1) { pick(acts)(); check(); }

  // 꺼질 것이 꺼지고 모두가 보고하면 끝까지 간다
  say();
  for (let i = 0; i < 200; i += 1) {
    for (const item of live().filter((entry) => entry.dying)) h.runner.end(item.run.id, { code: 1 });
    h.advance(60_000); accept();
    for (const item of all().reverse()) if (works(item.id)) { h.call(item.id, 'report', done()); h.end(item.id); }
    accept();
    if (works(root)) { h.call(root, 'report', { result: 'done', summary: '끝' }); h.end(root); }
    check();
    if (h.status(root) === 'reported' && !all().some(isActive) && !live().length) return;
  }
  assert.fail(`끝나지 않음: ${JSON.stringify(h.store.all('SELECT id, role, status, hold, hold_ref FROM assignments'))}`);
}
test('순서를 마구 섞어도 한 배정이나 한 대화가 둘 함께 돌지 않고, 고친 목표를 알며, 멈춘 채 갇히지 않는다', () => {
  for (let seed = 1; seed <= 80; seed += 1) try { shuffle(seed); } catch (error) { error.message = `씨앗 ${seed}: ${error.message}`; throw error; }
});

test('이상한 번호·글·경로를 줘도 서버 오류가 아니라 거부로 답한다', () => {
  const { h, root, lead } = given();
  const other = h.issue('남의 일');
  const messages = [undefined, `M${'9'.repeat(400)}`, 'M-1', `Q${'9'.repeat(30)}`, '\u0000', 'M０', 5, []];
  const changes = [{}, { goal: '\u0000' }, { paths: [''] }, { paths: ['*'] }, { paths: ['\u0000'] }, { paths: ['C:\\'] }, { paths: ['/'] }, { paths: ['a'.repeat(5000)] }, { rules: [''] }, { checks: [{}] }, { checks: [null] }, { readOnly: 'x' }, { context: '' }, { to: '남' }];
  for (const who of [root, other.root]) for (const message of messages) {
    for (const id of [0, -1, 1e20, Number.MAX_SAFE_INTEGER, 1.5, '1', null, [], {}]) for (const tool of ['stop_assignment', 'edit_assignment', 'rerun_assignment']) h.refused(who, tool, { id, why, message, ...(tool === 'edit_assignment' && { goal: '새 목표' }) });
    for (const change of changes) assert.doesNotThrow(() => h.call(who, 'edit_assignment', { id: lead, why, message, ...change }));
  }
  for (const change of [{ name: '' }, { name: ' ' }, { paths: ['..'] }, { paths: [''] }, { name: 'x'.repeat(21) }]) assert.doesNotThrow(() => h.call(root, 'edit_agent', { agent: '화면', why, ...change }));
});

test('보고를 부르고 턴이 끝나기 전에 멈추거나 고치면 옛 보고는 나가지 않고, 끝난 뒤면 거부한다', async () => {
  for (const tool of ['stop_assignment', 'edit_assignment']) {
    const { h, root, lead } = given();
    h.ok(lead, 'report', done('옛 결과'));
    h.ok(root, tool, { id: lead, why, ...(tool === 'edit_assignment' && { goal: '새 목표' }) });
    await later();
    assert.equal(h.store.all('SELECT id FROM reports').length, 0, tool);
    assert.equal(h.status(lead), tool === 'stop_assignment' ? 'cancelled' : 'running');
    if (tool === 'stop_assignment') h.ok(root, 'rerun_assignment', { id: lead, why });
    h.ok(lead, 'report', done('새 결과')); h.end(lead);
    h.refused(root, tool, { id: lead, why, ...(tool === 'edit_assignment' && { goal: '또' }) }, /이미 보고했습니다/);
  }
});

test('경로를 고쳐 남의 자리와 겹쳐도 같은 파일은 차례로 고치고, 고치는 동안에도 자기 자리를 잃지 않는다', async () => {
  const { h, root, ids: [a, b] } = given([job('화면', ['src/a']), job('화면', ['src/b'])]);
  h.take(a, 'src/a/1.js');
  h.take(b, 'src/b/1.js');
  h.ok(root, 'edit_assignment', { id: b, why, paths: ['src/a', 'src/b'] });
  h.blocked(a, 'src/b/1.js'); // b 는 지금 꺼지는 중이다
  await later();
  h.blocked(b, 'src/a/1.js');
  h.blocked(a, 'src/b/1.js');
  h.ok(root, 'stop_assignment', { id: a, why });
  await later(); h.advance(1000);
  h.take(b, 'src/a/1.js');
});

test('거절당한 위험한 계획의 경로도 배정을 고쳐서 얻지 못한다', () => {
  const { h, root, lead } = given([job('화면', ['src/a'])], 'L2');
  h.ok(root, 'propose_plan', { level: 'L2', reason: '더함', text: '계획', risk, assignments: [job('화면', ['src/b'])] }); h.end(root);
  decide(h.hub, pendingOf(h.hub, root)[0].id, { approve: false });
  h.refused(root, 'edit_assignment', { id: lead, why, paths: ['src/a', 'src/b'] }, /계획에 적은 경로 밖/);
});

test('담당은 작업자를 멈추거나 고치거나 다시 실행하지 못하고, 받은 말의 번호를 대도 같다', () => {
  const { h, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] });
  const worker = h.child(lead, '일꾼');
  for (const who of [lead, worker]) for (const tool of ['stop_assignment', 'edit_assignment', 'rerun_assignment', 'edit_agent']) h.refused(who, tool, { id: worker, why, message: lastWord(h) }, /이 역할이 쓸 수 없는 도구/);
});

test('사용자가 멈춘 작업자의 일은 담당을 고쳐 다시 돌려도 담당이 다시 나누지 못한다', async () => {
  const { h, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] });
  await quiet(h, () => stop(h.hub, h.child(lead, '일꾼')));
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
  await later();
  h.refused(lead, 'delegate', { assignments: [job('새 일꾼', ['src/a'])] }, /사용자가 멈춘 일/);
});

// ── 찾아서 고친 문제 ──

// 사용자가 문제를 통째로 멈춘 뒤, 다른 문제에서 배정 하나만 다시 돌리라고 했다
test('통째로 멈춘 문제에서 하나만 다시 돌리게 했으면, 그 오너가 나머지 일까지 다시 맡기지는 못한다', async () => {
  const { h, id, root, ids: [a, b], say } = given([job('화면', ['src/a']), job('화면', ['src/b'])]);
  const mine = h.issue('다른 요청'); h.ok(mine.root, 'report', { result: 'done', summary: '끝' }); h.end(mine.root);
  await quiet(h, () => stopIssue(h.hub, id));
  h.ok(mine.root, 'rerun_assignment', { id: a, why, message: say(`#${a} 만 다시 돌려`, mine.id) });
  h.refused(root, 'rerun_assignment', { id: b, why }, /사용자가 멈춘 일/);
  h.refused(root, 'delegate', { assignments: [job('화면', ['src/b'])] }, /사용자가 멈춘 일/);
});

test('통째로 멈춘 문제에서 되살린 담당은 경로가 겹치는 일이 함께 멈췄어도 작업자를 나누고, 또 실패하면 그 오너가 다시 돌린다', async () => {
  const { h, id, root, lead: a, ids: [, b], say } = given([job('화면'), job('화면')]);
  h.ok(a, 'delegate', { assignments: [job('일꾼', ['src/a'])] });
  const mine = h.issue('다른 요청'); h.ok(mine.root, 'report', { result: 'done', summary: '끝' }); h.end(mine.root);
  await quiet(h, () => stopIssue(h.hub, id));
  h.ok(mine.root, 'rerun_assignment', { id: a, why, message: say(`#${a} 만 다시 돌려`, mine.id) });
  h.ok(a, 'delegate', { assignments: [job('일꾼', ['src/a'])] });
  h.end(root);
  h.advance(1000);
  crash(h, a);
  h.ok(root, 'rerun_assignment', { id: a, why });
  h.refused(root, 'rerun_assignment', { id: b, why }, /사용자가 멈춘 일/);
  h.end(root);
  say('나머지도 이어서 해');
  h.ok(root, 'rerun_assignment', { id: b, why });
});

test('실패했거나 오너가 멈춘 일도 통째로 멈춘 뒤에는 되살리라고 한 것에 묻어 다시 맡기지 못한다', async () => {
  const { h, id, root, ids: [a, b, c], say } = given([job('화면', ['src/a']), job('화면', ['src/b']), job('화면', ['src/c'])]);
  crash(h, b);
  h.ok(root, 'stop_assignment', { id: c, why });
  await later();
  const mine = h.issue('다른 요청'); h.ok(mine.root, 'report', { result: 'done', summary: '끝' }); h.end(mine.root);
  await quiet(h, () => stopIssue(h.hub, id));
  h.ok(mine.root, 'rerun_assignment', { id: a, why, message: say(`#${a} 만 다시 돌려`, mine.id) });
  for (const item of [b, c]) h.refused(root, 'rerun_assignment', { id: item, why }, /사용자가 멈춘 일/);
  for (const place of ['src/b', 'src/c']) h.refused(root, 'delegate', { assignments: [job('화면', [place])] }, /사용자가 멈춘 일/);
  h.refused(root, 'edit_assignment', { id: a, why, paths: ['src/a', 'src/b'] }, /사용자가 멈춘 일/);
});

// 실패했거나 오너가 멈춘 배정도 그 뒤에 문제를 통째로 멈췄으면 사용자가 멈춘 것이다
for (const how of ['실패한', '오너가 멈춘']) {
  test(`${how} 배정이라도, 사용자가 그 뒤에 문제를 통째로 멈췄으면 멈추기 전의 말로 되살리지 못한다`, async () => {
    const { h, id, root, lead } = given();
    if (how === '실패한') crash(h, lead); else { h.ok(root, 'stop_assignment', { id: lead, why }); await later(); }
    h.advance(1000);
    const mine = h.issue('그 일을 다시 돌려 줘');
    const word = lastWord(h);
    await quiet(h, () => stopIssue(h.hub, id));
    h.refused(mine.root, 'rerun_assignment', { id: lead, why, message: word }, /사용자가/);
    assert.equal(h.status(root), 'cancelled');
  });
}

// 담당 하나를 멈추고, 오너에게 말하고, 곧바로 문제를 통째로 멈췄다. 앞서 멈춘 담당은 그보다 늦게 꺼진다
test('멈추기 전에 한 말이 남아 있어도, 통째로 멈춘 문제가 저절로 다시 시작하지 않는다', () => {
  const { h, id, root, lead, say } = given();
  linger(h);
  const [leadRun, rootRun] = [h.live(lead).run.id, h.live(root).run.id];
  h.advance(1000); stop(h.hub, lead);
  say('이 일은 어떻게 됐어?');
  h.advance(1000); stopIssue(h.hub, id);
  h.runner.end(rootRun, { code: 1 });
  assert.equal(h.status(root), 'cancelled');
  h.runner.end(leadRun, { code: 1 });
  h.advance(1000);
  assert.equal(h.status(root), 'cancelled');
});

test('멈춘 문제도 그 뒤에 말하면 바로 이어서 하고, 전에 못 전한 말도 함께 받는다', async () => {
  const { h, id, root, lead, say } = given();
  h.advance(1000); stop(h.hub, lead);
  say('이 일은 어떻게 됐어?');
  await quiet(h, () => stopIssue(h.hub, id));
  assert.equal(h.status(root), 'cancelled');
  say('이어서 해');
  assert.match(h.prompt(root), /이 일은 어떻게 됐어\?[^]*이어서 해/);
  h.ok(root, 'rerun_assignment', { id: lead, why });
});

test('오너가 실패한 문제를 통째로 멈추면 늦게 꺼진 담당의 소식으로 깨어나지 않고, 다시 시도한 담당의 보고로는 깨어난다', () => {
  const { h, id, root, ids: [a, b, c] } = given(['src/a', 'src/b', 'src/c'].map((place) => job('화면', [place])));
  linger(h);
  const [late, other] = [a, c].map((item) => h.live(item).run.id);
  h.advance(1000); stop(h.hub, a);
  crash(h, b); crash(h, root);
  h.advance(1000); stopIssue(h.hub, id);
  assert.deepEqual([root, c].map(h.status), ['failed', 'cancelled']);
  for (const run of [late, other]) h.runner.end(run, { code: 1 });
  h.advance(1000);
  assert.equal(h.status(root), 'failed');
  retry(h.hub, b);
  h.ok(b, 'report', done()); h.end(b);
  assert.equal(h.status(root), 'running');
});

// 담당이 이미 실패했으면 그 아래 작업자는 함께 멈춘 것이 아니라 직접 멈춘 것으로 적힌다
test('실패한 담당의 작업자를 멈추고 바로 다시 실행해도, 작업자가 꺼진 뒤에 시작한다', () => {
  const { h, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] });
  const worker = h.child(lead, '일꾼');
  crash(h, lead);
  linger(h);
  h.ok(root, 'stop_assignment', { id: lead, why });
  assert.match(h.ok(root, 'rerun_assignment', { id: lead, why }), /다 꺼진 뒤에 시작합니다/);
  assert.ok(h.live(worker), '작업자는 아직 꺼지는 중이다');
  assert.equal(h.status(lead), 'queued');
});

// 카드의 계획은 새 계획이 시작될 때 도는 배정의 경로만 이어받는다(approvals.js 의 applyPlan)
for (const [what, before, tool, args] of [
  ['멈춘 배정의 다시 실행', async (h, root, lead) => { h.ok(root, 'stop_assignment', { id: lead, why }); await later(); }, 'rerun_assignment', {}],
  ['실패한 배정의 다시 실행', (h, root, lead) => crash(h, lead), 'rerun_assignment', {}],
  ['되돌려 보낸 배정의 목표 고치기', (h, root, lead) => { h.ok(lead, 'report', done()); h.end(lead); }, 'edit_assignment', { goal: '새 목표' }],
]) {
  test(`뒤에 다른 계획이 시작됐어도 앞 계획으로 시작한 일은 다룰 수 있다: ${what}`, async () => {
    const { h, root, lead } = given([job('화면', ['src/a'])], 'L2');
    await before(h, root, lead);
    h.ok(root, 'propose_plan', { level: 'L2', reason: '더함', text: '계획', assignments: [job('화면', ['src/b'])] });
    if (h.status(lead) === 'reported') h.ok(root, 'send_back', { id: lead, reason: '빠짐' });
    h.ok(root, tool, { id: lead, why, ...args });
  });
}

test('앞 계획의 경로까지는 고쳐 넣어도, 답을 기다리거나 거둔 계획의 경로는 넣지 못한다', () => {
  const { h, root, lead } = given([job('화면', ['src/a'])], 'L2');
  h.ok(lead, 'report', done()); h.end(lead); h.ok(root, 'accept', { id: lead });
  const plan = (place, extra = {}) => h.ok(root, 'propose_plan', { level: 'L2', reason: '더함', text: '계획', assignments: [job('화면', [place])], ...extra });
  plan('src/b');
  const next = h.store.one("SELECT max(id) AS id FROM assignments WHERE role = 'lead'").id;
  plan('src/c', { risk });
  const edit = (...paths) => ({ id: next, why, paths });
  h.refused(root, 'edit_assignment', edit('src/b', 'src/c'), /계획에 적은 경로 밖/);
  plan('src/c/x', { risk }); // 앞 카드를 거둔다
  h.refused(root, 'edit_assignment', edit('src/b', 'src/c'), /계획에 적은 경로 밖/);
  h.ok(root, 'edit_assignment', edit('src/b', 'src/a'));
});

test('사용자가 멈춘 일과 폴더가 같아도, 계속 도는 다른 배정의 목표는 고칠 수 있다', async () => {
  const { h, root, ids: [a, b] } = given([job('화면'), job('화면')]);
  await quiet(h, () => stop(h.hub, a));
  h.ok(root, 'edit_assignment', { id: b, why, goal: '새 목표' });
});

test('멈춘 뒤에 사용자가 한 말을 오너가 아직 못 봤으면, 그 말을 근거로 되살리지 못한다', async () => {
  const { h, root, lead, say } = given();
  await quiet(h, () => stop(h.hub, lead));
  say('그 일은 이제 하지 마');
  assert.doesNotMatch(h.prompt(root), /하지 마/);
  h.refused(root, 'rerun_assignment', { id: lead, why });
});

test('멈춘 뒤에 단추로 한 답도 오너가 받은 다음부터 새 지시로 친다', async () => {
  const { h, id, root, lead } = given();
  await quiet(h, () => stop(h.hub, lead));
  h.end(root);
  h.ok(root, 'ask_user', { questions: [{ text: '다시 할까요?', why: '멈추셔서', options: ['다시 한다', '그만둔다'] }] });
  const asked = h.store.one("SELECT max(id) AS id FROM questions").id;
  h.advance(1000);
  answerFromUser(h.hub, id, [{ id: asked, answer: '다시 한다' }]);
  h.refused(root, 'rerun_assignment', { id: lead, why }, /사용자가 멈춘 일/);
  h.end(root);
  h.ok(root, 'rerun_assignment', { id: lead, why });
});

test('고치느라 꺼지는 실행이 물은 위험 명령은 사용자에게 묻지 않고, 새 실행의 보고도 막지 않는다', () => {
  const { h, root, lead } = given();
  h.events(lead, [{ kind: 'text', text: '시작' }]);
  linger(h);
  const old = h.store.get('runs', h.live(lead).run.id);
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
  try { askDanger(h.hub, old, { command: 'rm -rf ../x', reason: '밖' }); } catch (error) { if (!(error instanceof RuleError)) throw error; }
  h.runner.end(old.id, { code: 1 });
  h.ok(lead, 'report', done());
});

test('멈춘 실행이 뒤늦게 물은 위험 명령은 거절로 답하고, 앞서 받아 둔 허락을 쓰지도 않는다', () => {
  const { h, root, lead } = given();
  const run = h.store.get('runs', h.live(lead).run.id);
  const command = { command: 'rm -rf ../x', reason: '밖' };
  const allowed = askDanger(h.hub, run, command);
  decide(h.hub, allowed, { approve: true });
  linger(h);
  h.ok(root, 'stop_assignment', { id: lead, why });
  const asked = askDanger(h.hub, run, command);
  assert.notEqual(asked, allowed);
  assert.equal(takeDanger(h.hub, asked).decision, 'deny');
  assert.deepEqual([pendingOf(h.hub, lead).length, h.store.get('approvals', allowed).used_at], [0, null]);
});

test('보고한 작업자를 고치려 하면 오너가 할 수 있는 방법을 알려 준다', () => {
  const { h, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); h.end(lead);
  const worker = h.child(lead, '일꾼');
  h.ok(worker, 'report', done()); h.end(worker);
  assert.doesNotMatch(h.refused(root, 'edit_assignment', { id: worker, why, goal: '새 목표' }), /send_back/);
  assert.doesNotMatch(h.refused(root, 'stop_assignment', { id: worker, why }), /send_back|accept/);
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' }); // 알려 준 방법대로 하면 된다
});

test('담당 이름에 줄바꿈을 넣어도 대화에는 한 줄로 남는다', () => {
  const { h, id, root } = given();
  h.call(root, 'edit_agent', { agent: '화면', name: '가\n나', why });
  for (const { text } of h.store.all("SELECT text FROM messages WHERE issue_id = ? AND sender = 'system'", id)) assert.doesNotMatch(text, /\n/);
  h.call(root, 'propose_agent', { name: '다\r\n라', area: '그 밖', paths: ['etc'], why });
  addAgent(h.hub, h.store.get('issues', id).project_id, { name: '마\n바', area: '그 밖' });
  assert.deepEqual(h.store.all('SELECT name FROM agents').map((item) => item.name).filter((name) => /[\r\n]/.test(name)), []);
  h.refused(root, 'edit_agent', { agent: '마 바', name: ' \n ', why }, /비어 있습니다/);
});
