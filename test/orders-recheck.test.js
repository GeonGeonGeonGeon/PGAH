// 오너의 멈추기·고치기·다시 실행에서 찾은 문제를 고친 뒤의 재확인. 고치며 달라진 곳(통째로 멈춘 문제, 전해진 말, 앞 계획, 위험 명령)을 꼬이게 한다.
// 뒤쪽은 이 재확인으로 찾아 고친 문제가 다시 생기지 않는지 본다. 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, later, risk } from './helpers.js';
import { complete, retry, sendMessage, stop, stopIssue, undoComplete } from '../server/core/control.js';
import { askDanger, decide, detachDanger, pendingOf, takeDanger } from '../server/core/approvals.js';
import { stoppedByUser } from '../server/core/orders.js';
import { fail } from '../server/core/runs.js';
import { RuleError, isActive } from '../server/core/states.js';

const why = '방향이 바뀌었습니다';
const PLACES = ['src/a', 'src/b', 'src/c'];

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
const quiet = async (h, act) => { h.advance(1000); act(); await later(); h.advance(1000); };
const plan = (h, root, place, extra = {}) => h.ok(root, 'propose_plan', { level: 'L2', reason: '더함', text: '계획', assignments: [job('화면', [place])], ...extra });
const ruled = (act) => { try { return act(); } catch (error) { if (!(error instanceof RuleError)) throw error; return null; } };

// ── 마구 섞기 ── 두 문제. home 의 일을 home 의 오너, 사용자, 다른 문제(mine)의 오너가 함께 멈추고 고치고 되살린다.
// 허브와 따로, 사용자가 멈춘 것을 시험이 스스로 적어 두고 견준다
// upgradeAt 을 주면 그 차례에 앞 버전의 기록으로 바꾼다. 앞 버전은 끝난 배정과 멈춘 소식에 말의 번호를 적지 않았다
const asOld = (h) => { h.store.run("UPDATE assignments SET hold_ref = NULL WHERE status IN ('reported', 'accepted', 'failed', 'cancelled')"); h.store.run("UPDATE inbox SET body_json = json_remove(body_json, '$.after')"); h.store.run("UPDATE messages SET meta_json = json_remove(meta_json, '$.said') WHERE meta_json IS NOT NULL"); };
function shuffle(seed, upgradeAt = -1) {
  let state = seed * 7919;
  const rand = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const h = makeHub();
  h.agent('화면', ['src']);
  const live = () => [...h.runner.live.values()];
  h.runner.stop = (run) => { const item = h.runner.live.get(run.id); if (item) item.dying = true; };
  const start = h.runner.start.bind(h.runner);
  h.runner.start = (run, spec) => {
    const me = h.get(run.assignment_id);
    for (const item of live()) {
      const other = h.get(item.run.assignment_id);
      assert.notEqual(other.id, me.id, `#${me.id} 이 둘 함께 돈다`);
      assert.ok(!spec.session || h.store.get('runs', item.run.id).session_id !== spec.session, `#${me.id} 이 남이 쓰는 대화를 잇는다`);
      assert.ok(!(me.role === 'lead' && other.parent_id === me.id && other.status === 'cancelled'), `#${me.id} 이 멈춘 작업자가 꺼지기 전에 시작한다`);
    }
    start(run, spec);
  };
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/a']), job('화면', ['src/b'])] }); h.end(root);
  h.advance(10);
  const mine = h.issue('다른 요청');

  let count = 0;
  const held = new Map(); // 배정 → 사용자가 멈춘 때
  let closed = 0;         // 문제를 통째로 멈춘 때. 이어서 하게 되면 0
  const all = () => h.store.all("SELECT * FROM assignments WHERE role IN ('lead', 'worker')");
  const leads = () => all().filter((item) => item.role === 'lead');
  const works = (item) => { const found = h.live(item); return Boolean(found && !found.dying && h.status(item) === 'running'); };
  const owner = (tool, args) => { if (works(root)) return h.call(root, tool, { why, ...args }); return null; };
  const words = (issue) => h.store.all("SELECT m.id, m.created_at AS at, (SELECT max(i.run_id) FROM inbox i WHERE i.kind = 'message' AND json_extract(i.body_json, '$.messageId') = m.id) AS run FROM messages m WHERE m.issue_id = ? AND m.sender = 'user' ORDER BY m.id", issue);
  // 사용자의 말이 오너에게 전해지면 그 전에 멈춘 것은 풀린다. 문제는 말한 것만으로 다시 이어진다
  const settle = () => {
    const said = words(id);
    const told = Math.max(...said.filter((item) => item.run).map((item) => item.at), 0);
    for (const [item, at] of held) if (told > at) held.delete(item);
    if (closed && said.at(-1).at > closed) closed = 0;
  };
  const say = () => { h.advance(10); sendMessage(h.hub, id, { text: `말${count += 1}` }); h.advance(10); };
  const sayMine = () => { h.advance(10); const busy = works(mine.root); sendMessage(h.hub, mine.id, { text: '그 일을 어떻게 해' }); if (busy) h.end(mine.root); h.advance(10); };
  const order = (tool, args = {}) => {
    const target = pick(all());
    const word = words(mine.id).filter((item) => item.run).at(-1);
    if (!works(mine.root) || !word) return;
    const at = held.get(target.id) ?? 0;
    const { isError } = h.call(mine.root, tool, { id: target.id, why, message: `M${word.id}`, ...args });
    if (isError || tool !== 'rerun_assignment') return;
    assert.ok(word.at > at, `옛 말로 #${target.id} 을 되살림`);
    held.delete(target.id);
    closed = 0;
  };
  const acts = [
    say, sayMine, () => h.advance(500), () => h.advance(500),
    ...Array(3).fill(() => { const item = pick(live().filter((entry) => entry.dying)); if (item) h.runner.end(item.run.id, { code: 1 }); }),
    () => { const item = pick(live()); if (item) h.runner.handlers.events(item.run.id, [{ kind: 'text', text: '일하는 중' }], 0); },
    () => owner('stop_assignment', { id: pick(all()).id }),
    () => owner('edit_assignment', { id: pick(all()).id, ...(rand() < 0.5 ? { goal: `목표<${count += 1}>` } : { paths: [pick(PLACES), pick(PLACES)] }) }),
    ...Array(2).fill(() => owner('rerun_assignment', { id: pick(all()).id })),
    ...Array(2).fill(() => {
      const place = pick(PLACES);
      settle();
      const again = leads().find((item) => held.has(item.id) && !isActive(item) && item.paths.includes(place));
      const answer = all().length < 10 && owner('delegate', { assignments: [job('화면', [place])] });
      if (answer && !answer.isError) assert.equal(again, undefined, `사용자가 멈춘 #${again?.id} 의 일을 다시 맡김`);
    }),
    () => order('stop_assignment'), () => order('edit_assignment', { goal: `목표<${count += 1}>` }), () => order('rerun_assignment'), () => order('rerun_assignment'),
    () => { const item = pick(leads().filter((entry) => works(entry.id))); if (item && all().length < 10) h.call(item.id, 'delegate', { assignments: [job(`일꾼${count += 1}`, [`${item.paths[0]}/${count}`])] }); },
    () => { const item = pick(all().filter((entry) => works(entry.id))); if (item) { h.call(item.id, 'report', done()); if (rand() < 0.7) h.end(item.id); } },
    () => { const item = pick(all().filter((entry) => works(entry.id))); if (item && rand() < 0.5) h.end(item.id, { outcome: { error: { kind: 'fatal', message: '죽음' } } }); },
    () => { for (const item of all()) if (item.status === 'reported' && works(item.parent_id)) h.call(item.parent_id, 'accept', { id: item.id }); },
    () => { if (works(root)) h.end(root); },
    // 꺼지는 중인 실행도 위험 명령을 묻는다. 새 카드는 도는 실행의 것뿐이어야 한다
    () => { const item = pick(live()); if (!item || h.get(item.run.assignment_id).role === 'owner') return; const asked = askDanger(h.hub, h.store.get('runs', item.run.id), { command: `rm -rf ../${count += 1}`, reason: '밖' }); assert.equal(h.store.get('approvals', asked).status, item.dying ? 'withdrawn' : 'pending'); },
    ...Array(2).fill(() => { const card = pick(h.store.all("SELECT * FROM approvals WHERE status = 'pending'")); if (card) decide(h.hub, card.id, { approve: rand() < 0.5 }); }),
    () => { const item = pick(all().filter(isActive)); if (item && rand() < 0.4) { h.advance(10); stop(h.hub, item.id); held.set(item.id, h.hub.now()); h.advance(10); } },
    () => {
      if (rand() > 0.35) return;
      h.advance(10);
      const before = isActive(h.get(root));
      if (ruled(() => stopIssue(h.hub, id)) === null) return;
      for (const item of leads()) if (['cancelled', 'failed'].includes(item.status)) held.set(item.id, h.hub.now());
      if (before) closed = h.hub.now();
      h.advance(10);
    },
    () => { const item = pick(all().filter((entry) => entry.status === 'failed')); if (item && rand() < 0.3 && ruled(() => { retry(h.hub, item.id); return true; })) held.delete(item.id); },
  ];
  const check = () => {
    settle();
    for (const item of held.keys()) assert.ok(!isActive(h.get(item)), `사용자가 멈춘 #${item} 이 되살아남`);
    if (closed) assert.ok(!isActive(h.get(root)), '통째로 멈춘 문제가 저절로 다시 시작함');
    for (const item of h.store.all("SELECT id FROM assignments WHERE status = 'running'")) assert.ok(h.live(item.id), `#${item.id} 은 실행이 없는데 실행 중`);
  };
  for (let i = 0; i < 70; i += 1) { if (i === upgradeAt) asOld(h); pick(acts)(); check(); }

  // 사용자가 말하면 언제나 이어서 하고, 꺼질 것이 꺼지면 끝까지 간다
  say();
  const last = words(id).at(-1).id;
  for (let i = 0; i < 200; i += 1) {
    for (const item of live().filter((entry) => entry.dying)) h.runner.end(item.run.id, { code: 1 });
    h.advance(60_000);
    if (works(mine.root)) { h.call(mine.root, 'report', { result: 'done', summary: '끝' }); h.end(mine.root); }
    for (const card of h.store.all("SELECT * FROM approvals WHERE status = 'pending'")) decide(h.hub, card.id, { approve: false });
    for (const item of all()) if (item.status === 'reported' && works(item.parent_id)) h.call(item.parent_id, 'accept', { id: item.id });
    for (const item of all().reverse()) if (works(item.id)) { h.call(item.id, 'report', done()); h.end(item.id); }
    for (const item of all()) if (item.status === 'reported' && works(item.parent_id)) h.call(item.parent_id, 'accept', { id: item.id });
    if (works(root)) { h.call(root, 'report', { result: 'done', summary: '끝' }); h.end(root); }
    check();
    if (h.status(root) === 'reported' && !all().some(isActive) && !live().length) { assert.ok(words(id).find((item) => item.id === last).run, '마지막 말이 전해지지 않음'); return; }
  }
  assert.fail(`끝나지 않음: ${JSON.stringify(h.store.all('SELECT id, role, status, hold, hold_ref, cancelled_by FROM assignments'))}`);
}
test('두 문제에서 마구 섞어도 사용자가 멈춘 일은 되살아나지 않고, 말하면 언제나 이어서 끝까지 간다', () => {
  const [from, to] = (process.env.SEEDS ?? '1-80').split('-').map(Number); // 더 많이 볼 때만 준다: SEEDS=1000-2000
  for (let seed = from; seed <= to; seed += 1) try { shuffle(seed); } catch (error) { error.message = `씨앗 ${seed}: ${error.message}`; throw error; }
});
test('일이 뒤섞인 도중에 앞 버전에서 넘어와도 멈춘 일은 되살아나지 않고, 말하면 끝까지 간다', () => {
  const [from, to] = (process.env.SEEDS ?? '1-80').split('-').map(Number);
  for (let seed = from; seed <= to; seed += 1) try { shuffle(seed, 10 + (seed % 60)); } catch (error) { error.message = `씨앗 ${seed}: ${error.message}`; throw error; }
});

// ── 멈춘 뒤의 말 ──

test('어떤 길로 말해도 통째로 멈춘 문제가 이어지고, 멈춘 일을 다시 실행하거나 다시 맡길 수 있다', async () => {
  const ways = {
    '그 문제에서 말함': ({ say }) => say('이어서 해'),
    '새 문제에서 말하고 합침': ({ h, id }) => { h.advance(1000); const other = h.issue('버튼을 이어서 고쳐 줘'); h.ok(other.root, 'save_issue', { sameAs: id }); },
    '완료했다가 되돌리고 말함': ({ h, id, say }) => { complete(h.hub, id); h.advance(1000); undoComplete(h.hub, id); assert.notEqual(h.status(h.store.one("SELECT id FROM assignments WHERE issue_id = ? AND role = 'owner'", id).id), 'running'); say('이어서 해'); },
    '완료한 뒤 말함': ({ h, id, say }) => { complete(h.hub, id); say('이어서 해'); },
  };
  for (const [way, speak] of Object.entries(ways)) {
    const world = given([job('화면', ['src/a']), job('화면', ['src/b'])]);
    const { h, id, root, ids: [a] } = world;
    await quiet(h, () => stopIssue(h.hub, id));
    speak(world);
    assert.equal(h.status(root), 'running', way);
    h.ok(root, 'rerun_assignment', { id: a, why });
    h.ok(root, 'delegate', { assignments: [job('화면', ['src/b'])] });
  }
});

test('멈춤과 말이 바로 잇달아 여러 번 와도 마지막이 말이면 이어지고, 마지막이 멈춤이면 멈춰 있다', async () => {
  const { h, id, root, lead } = given();
  h.runner.stop = (run) => h.runner.stopped.push(run.id);
  for (let i = 0; i < 5; i += 1) { h.advance(1); stopIssue(h.hub, id); h.advance(1); sendMessage(h.hub, id, { text: `말${i}` }); }
  h.advance(1); stopIssue(h.hub, id);
  const end = () => { for (const { run } of [...h.runner.live.values()]) h.runner.end(run.id, { code: 1 }); h.advance(5000); };
  end();
  assert.deepEqual([root, lead].map(h.status), ['cancelled', 'cancelled']);
  sendMessage(h.hub, id, { text: '마지막 말' }); h.hub.tick();
  assert.match(h.prompt(root), /말0[^]*말4[^]*마지막 말/);
});

// ── 계획과 승인 ──

test('위험한 계획은 승인해야 시작하고, 앞 계획의 배정을 다루는 동안에도 카드는 그대로 답을 기다린다', async () => {
  for (const approve of [true, false]) {
    const { h, root, lead } = given([job('화면', ['src/a'])], 'L2');
    h.ok(root, 'stop_assignment', { id: lead, why }); await later();
    plan(h, root, 'src/b', { risk });
    h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
    h.ok(root, 'rerun_assignment', { id: lead, why });
    h.refused(root, 'edit_assignment', { id: lead, why, paths: ['src/a', 'src/b'] }, /계획에 적은 경로 밖/);
    h.refused(root, 'delegate', { assignments: [job('화면', ['src/b'])] }, /계획에 적은 경로 밖/);
    const [card] = pendingOf(h.hub, root);
    assert.equal(h.store.all("SELECT id FROM assignments WHERE role = 'lead'").length, 1);
    h.end(root);
    decide(h.hub, card.id, { approve });
    assert.equal(h.store.all("SELECT id FROM assignments WHERE role = 'lead'").length, approve ? 2 : 1);
    if (!approve) { h.refused(root, 'edit_assignment', { id: lead, why, paths: ['src/b'] }, /계획에 적은 경로 밖/); assert.match(h.prompt(root), /승인 거절/); }
  }
});

test('위험 명령: 허용은 한 번만 쓰이고, 거부는 거절로 가며, 턴을 끝내고 받은 답도 이어서 쓴다', () => {
  const { h, lead } = given();
  const command = { command: 'rm -rf ../x', reason: '밖' };
  const run = () => h.store.get('runs', h.live(lead).run.id);
  const first = askDanger(h.hub, run(), command);
  assert.equal(takeDanger(h.hub, first).decision, 'pending');
  decide(h.hub, first, { approve: true });
  assert.equal(takeDanger(h.hub, first).decision, 'allow');
  const second = askDanger(h.hub, run(), command);
  assert.notEqual(second, first);
  decide(h.hub, second, { approve: false, note: '안 돼요' });
  assert.deepEqual(takeDanger(h.hub, second), { decision: 'deny', message: '안 돼요' });
  const third = askDanger(h.hub, run(), command);
  detachDanger(h.hub, third); h.end(lead);
  assert.equal(h.status(lead), 'waiting_answer');
  decide(h.hub, third, { approve: true });
  assert.match(h.prompt(lead), /\[승인됨\]/);
  assert.equal(askDanger(h.hub, run(), command), third);
  assert.equal(takeDanger(h.hub, third).decision, 'allow');
});

// ── 찾아서 고친 문제 ──

// 견주는 동안에는 허브 전체가 멈춘다. 배정마다 말과 우편함을 모두 견주던 때는 여기서 0.7초, 말 1000개·담당 100개에서 20초쯤 걸렸다
test('말이 많은 문제에서도 멈춘 일을 견주는 데 오래 걸리지 않는다', () => {
  const { h, id, root } = given();
  h.store.tx(() => {
    for (let i = 0; i < 300; i += 1) {
      const messageId = h.store.insert('messages', { issue_id: id, sender: 'user', text: '말', created_at: i });
      h.store.insert('inbox', { assignment_id: root, kind: 'message', body: { messageId }, run_id: 1, created_at: i });
      h.store.insert('inbox', { assignment_id: root, kind: 'report', body: { id: 1 }, run_id: 1, created_at: i });
    }
    for (let i = 0; i < 40; i += 1) h.store.insert('assignments', { issue_id: id, parent_id: root, role: 'lead', name: '화면', goal: '앞의 일', paths: ['etc'], status: 'cancelled', cancelled_by: 'user', ended_at: 5, created_at: 1, updated_at: 1 });
  });
  const from = performance.now();
  stoppedByUser(h.hub, id);
  const took = performance.now() - from;
  assert.ok(took < 150, `${Math.round(took)}ms`);
});

test('단계만 올리고 계획은 아직 승인을 기다려도, 이미 도는 배정의 목표는 고칠 수 있다', () => {
  const { h, root, lead } = given();
  h.ok(root, 'save_issue', { level: 'L2', levelReason: '큼' });
  plan(h, root, 'src/b', { risk });
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
});

test('단계만 올린 동안에도 승인 대기인 계획의 경로는 얻지 못하고, 새 배정은 계획이 있어야 한다', () => {
  const { h, root, lead } = given([job('화면', ['src/a'])]);
  h.ok(root, 'save_issue', { level: 'L2', levelReason: '큼' });
  plan(h, root, 'src/b', { risk });
  h.refused(root, 'edit_assignment', { id: lead, why, paths: ['src/a', 'src/b'] }, /계획이 먼저입니다/);
  for (const place of ['src/a', 'src/b']) h.refused(root, 'delegate', { assignments: [job('화면', [place])] }, /계획이 먼저입니다/);
  h.ok(root, 'edit_assignment', { id: lead, why, paths: ['src/a/x'] });
  assert.equal(pendingOf(h.hub, root).length, 1);
});

test('사용자가 멈춘 일과 폴더가 같아도, 계속 도는 다른 담당은 작업자를 나눌 수 있다', async () => {
  const { h, ids: [a, b] } = given([job('화면'), job('화면')]);
  await quiet(h, () => stop(h.hub, a));
  h.ok(b, 'delegate', { assignments: [job('일꾼', ['src/x'])] });
});

test('옆 담당의 멈춘 일을 그대로 옮겨 맡기거나, 제 작업자의 멈춘 일을 다시 나누는 것은 여전히 막는다', async () => {
  const { h, root, ids: [a, b] } = given([job('화면', ['src'], { goal: '버튼을  고친다' }), job('화면')]);
  h.ok(b, 'delegate', { assignments: [job('일꾼', ['src/x'])] });
  await quiet(h, () => { stop(h.hub, a); stop(h.hub, h.child(b, '일꾼')); });
  h.refused(b, 'delegate', { assignments: [job('새 일꾼', ['src/y'], { goal: '버튼을 고친다' })] }, /사용자가 멈춘 일/);
  h.refused(b, 'delegate', { assignments: [job('새 일꾼', ['src/x'])] }, /사용자가 멈춘 일/);
  h.refused(root, 'edit_assignment', { id: b, why, goal: '버튼을 고친다' }, /사용자가 멈춘 일/);
  h.ok(b, 'delegate', { assignments: [job('새 일꾼', ['src/y'])] });
});

test('답을 기다리며 자던 배정을 고치면, 앞의 위험 명령 카드가 새 내용의 보고를 막지 않는다', () => {
  const { h, root, lead } = given();
  detachDanger(h.hub, askDanger(h.hub, h.store.get('runs', h.live(lead).run.id), { command: 'rm -rf ../x', reason: '밖' }));
  h.end(lead);
  assert.equal(h.status(lead), 'waiting_answer');
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '지우지 않고 한다' });
  assert.equal(h.status(lead), 'running');
  h.ok(lead, 'report', done());
});

test('배정을 고쳐도 다른 배정이 묻는 위험 명령과, 고친 뒤 새로 물은 것은 그대로 답을 기다린다', () => {
  const { h, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] });
  const worker = h.child(lead, '일꾼');
  const ask = (id, command) => askDanger(h.hub, h.store.get('runs', h.live(id).run.id), { command, reason: '밖' });
  const theirs = ask(worker, 'rm -rf ../y');
  detachDanger(h.hub, ask(lead, 'rm -rf ../x'));
  h.end(lead);
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
  const again = ask(lead, 'rm -rf ../x');
  assert.deepEqual([theirs, again].map((id) => h.store.get('approvals', id).status), ['pending', 'pending']);
  decide(h.hub, theirs, { approve: true });
  assert.equal(takeDanger(h.hub, theirs).decision, 'allow');
});

test('실패하기 전에 물어 둔 위험 명령도 다시 실행한 배정의 보고를 막지 않는다', () => {
  const { h, root, lead } = given();
  askDanger(h.hub, h.store.get('runs', h.live(lead).run.id), { command: 'rm -rf ../x', reason: '밖' });
  crash(h, lead);
  h.ok(root, 'rerun_assignment', { id: lead, why });
  h.ok(lead, 'report', done());
});

test('보낸 말을 오너가 막 받은 때 통째로 멈췄으면, 이어서 할 때 그 말도 함께 받는다', async () => {
  const { h, id, root, say } = given();
  h.end(root);
  say('버튼은 꼭 파란색으로 해');
  assert.match(h.prompt(root), /파란색/);
  await quiet(h, () => stopIssue(h.hub, id));
  h.advance(60_000);
  assert.equal(h.status(root), 'cancelled', '되돌린 말로 저절로 시작하지 않는다');
  say('이어서 해');
  assert.match(h.prompt(root), /파란색/);
});

test('PC 시계가 뒤로 맞춰졌어도, 멈춘 문제에 말하면 이어서 한다', async () => {
  const { h, id, root } = given();
  await quiet(h, () => stopIssue(h.hub, id));
  const now = h.hub.now();
  h.hub.now = () => now - 60_000;
  sendMessage(h.hub, id, { text: '이어서 해' });
  h.hub.tick();
  assert.equal(h.status(root), 'running');
});

// 시각이 아니라 말과 멈춤의 차례로 견준다. back 은 그 사이에 시계가 간 만큼이다
for (const [what, back] of [['PC 시계가 뒤로 가도', -60_000], ['말과 멈춤이 같은 1ms 에 와도', 0]]) {
  test(`${what} 멈춘 일은 그 뒤의 말로만 풀리고, 다시 멈추면 다시 막히며, 멈춘 소식도 빠지지 않는다`, async () => {
    const { h, id, root, lead } = given();
    let now = h.hub.now();
    h.hub.now = () => now;
    const say = (text, issue = id) => { now += back; return `M${sendMessage(h.hub, issue, { text }).id}`; };
    const halt = async (act) => { now += back; act(); await later(); };
    const mine = h.issue('다른 요청'); h.ok(mine.root, 'report', { result: 'done', summary: '끝' }); h.end(mine.root);
    for (let i = 0; i < 2; i += 1) {
      await halt(() => stop(h.hub, lead)); h.end(root);
      assert.match(h.prompt(root), /\[취소 #/);
      h.refused(root, 'rerun_assignment', { id: lead, why }, /사용자가 멈춘 일/);
      say('다시 해'); h.end(root);
      h.ok(root, 'rerun_assignment', { id: lead, why });
    }
    await halt(() => stopIssue(h.hub, id));
    say('이어서 해'); h.hub.tick();
    h.ok(root, 'rerun_assignment', { id: lead, why });
    await halt(() => stopIssue(h.hub, id));
    const word = say(`#${lead} 다시 돌려`, mine.id); h.hub.tick();
    h.ok(mine.root, 'rerun_assignment', { id: lead, why, message: word });
    await halt(() => stop(h.hub, lead));
    h.refused(mine.root, 'rerun_assignment', { id: lead, why, message: word }, /사용자가 멈춘 일/);
  });
}

test('앞 버전에서 멈춰 둔 것은 말의 번호가 없어도 시각으로 견줘 그대로 막고 푼다', async () => {
  const { h, id, root, ids: [a, b], say } = given([job('화면', ['src/a']), job('화면', ['src/b'])]);
  await quiet(h, () => stop(h.hub, a));
  h.store.run('UPDATE assignments SET hold_ref = NULL');
  h.refused(root, 'rerun_assignment', { id: a, why }, /사용자가 멈춘 일/);
  say(); h.end(root);
  h.ok(root, 'rerun_assignment', { id: a, why });
  await quiet(h, () => stopIssue(h.hub, id));
  h.store.run('UPDATE assignments SET hold_ref = NULL');
  h.hub.tick();
  assert.equal(h.status(root), 'cancelled');
  say('이어서 해');
  for (const item of [a, b]) h.ok(root, 'rerun_assignment', { id: item, why });
});

test('멈추기 전에 새 문제로 보낸 말을 합쳐도, 통째로 멈춘 문제가 다시 시작하지 않는다', async () => {
  const { h, id, root } = given();
  const other = h.issue('버튼이 또 안 눌려요');
  await quiet(h, () => stopIssue(h.hub, id));
  h.ok(other.root, 'save_issue', { sameAs: id });
  assert.equal(h.status(root), 'cancelled');
});

test('멈추기 전의 말을 합치면 멈춰 있다고 대화에 알리고, 다음에 말할 때 함께 전하며, 오너가 실패해 있었어도 같다', async () => {
  for (const failed of [false, true]) {
    const { h, id, root, say } = given();
    const other = h.issue('버튼이 또 안 눌려요');
    if (failed) crash(h, root);
    await quiet(h, () => stopIssue(h.hub, id));
    h.ok(other.root, 'save_issue', { sameAs: id });
    h.advance(60_000);
    assert.equal(h.status(root), failed ? 'failed' : 'cancelled');
    assert.match(h.store.one("SELECT text FROM messages WHERE issue_id = ? AND json_extract(meta_json, '$.kind') = 'merged-in'", id).text, /멈춘 문제라/);
    say('이어서 해');
    assert.match(h.prompt(root), /버튼이 또 안 눌려요[^]*이어서 해/);
  }
});

test('완료한 문제에는 완료하기 전에 한 말을 합쳐도 다시 열려 이어서 한다', () => {
  const { h, id, root, lead } = given();
  h.ok(lead, 'report', done()); h.end(lead); h.end(root);
  h.ok(root, 'accept', { id: lead });
  h.ok(root, 'ask_user', { questions: [{ text: '더 할까요?', why: '애매함', options: ['예', '아니요'] }] }); h.end(root);
  const other = h.issue('버튼이 또 안 눌려요');
  h.advance(1000); complete(h.hub, id);
  assert.equal(h.get(root).cancelled_by, 'complete');
  h.ok(other.root, 'save_issue', { sameAs: id });
  h.hub.tick();
  assert.equal(h.status(root), 'running');
  assert.match(h.prompt(root), /또 안 눌려요/);
});

test('멈추기 전에 한 말을 새 문제로 떼어 내도, 그 말로 멈춘 배정을 되살리지 못한다', async () => {
  const { h, id, root, lead } = given();
  const mine = h.issue('다른 요청');
  sendMessage(h.hub, mine.id, { text: '그 일을 다시 돌려 줘' }); h.end(mine.root);
  const word = `M${h.store.one("SELECT max(id) AS id FROM messages WHERE sender = 'user'").id}`;
  await quiet(h, () => stop(h.hub, lead));
  h.ok(mine.root, 'split_issue', { message: word, title: '다시 돌리기', context: '따로 할 일' });
  const split = h.store.one("SELECT * FROM messages WHERE json_extract(meta_json, '$.splitFrom') IS NOT NULL");
  const owner = h.store.one("SELECT id FROM assignments WHERE issue_id = ? AND role = 'owner'", split.issue_id).id;
  h.refused(owner, 'rerun_assignment', { id: lead, why, message: `M${split.id}` }, /사용자가 멈춘 일/);
  assert.notEqual(split.issue_id, id);
  assert.equal(h.status(root), 'running');
});

test('통째로 멈춘 문제에서 하나만 되살리면, 보고해 둔 다른 배정은 사용자가 말하기 전에 다시 시키지 못한다', async () => {
  const { h, id, root, ids: [a, b], say } = given([job('화면', ['src/a']), job('화면', ['src/b'])]);
  h.ok(b, 'report', done()); h.end(b);
  const mine = h.issue('다른 요청'); h.ok(mine.root, 'report', { result: 'done', summary: '끝' }); h.end(mine.root);
  await quiet(h, () => stopIssue(h.hub, id));
  h.ok(mine.root, 'rerun_assignment', { id: a, why, message: say(`#${a} 만 다시 돌려`, mine.id) });
  h.refused(root, 'send_back', { id: b, reason: '빠짐' }, /통째로 멈췄습니다/);
  h.refused(root, 'delegate', { assignments: [job('화면', ['src/b'])] }, /사용자가 멈춘 일/);
  assert.equal(h.status(b), 'reported');
  // 되살린 배정은 보고한 뒤 되돌려 보낼 수 있다
  h.ok(a, 'report', done()); h.end(a);
  h.ok(root, 'send_back', { id: a, reason: '빠짐' });
  say('나머지도 이어서 해'); h.end(root);
  h.ok(root, 'send_back', { id: b, reason: '빠짐' });
});

test('새 계획이 시작된 뒤에도 앞 계획에서 실패한 배정을 사용자에게 올릴 수 있고, 허락받지 않은 경로로는 못 올린다', () => {
  const { h, root, lead } = given([job('화면', ['src/a'])], 'L2');
  crash(h, lead);
  plan(h, root, 'src/b');
  plan(h, root, 'src/c', { risk });
  h.refused(root, 'raise_failure', { id: lead, cause: '못 찾음', smaller: job('화면', ['src/c']) }, /계획에 적은 경로 밖/);
  h.ok(root, 'raise_failure', { id: lead, cause: '못 찾음', smaller: job('화면', ['src/a/x']) });
  const card = pendingOf(h.hub, root).find((item) => item.kind === 'failure');
  decide(h.hub, card.id, { approve: true, choice: 'smaller' });
  assert.deepEqual(h.store.one("SELECT * FROM assignments WHERE role = 'lead' ORDER BY id DESC LIMIT 1").paths, ['src/a/x']);
});
