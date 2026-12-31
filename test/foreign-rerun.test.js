// 사용자의 지시로 다른 문제에서 멈춘 배정을, 멈췄다고 알리는 대화의 줄에서 사용자가 눌러 바로 다시 실행하는 일. 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, later } from './helpers.js';
import { uiRoutes } from '../server/api/ui.js';
import { complete, retry, sendMessage, stop, stopIssue } from '../server/core/control.js';
import { removeProject } from '../server/core/projects.js';
import { fail } from '../server/core/runs.js';
import { issueView } from '../server/core/view.js';

const why = '급한 일이 먼저입니다';

// 담당이 일하는 문제(other)와, 사용자가 그 일을 멈추라고 시킨 문제(mine)
function given({ workers = [] } = {}) {
  const h = makeHub();
  h.agent('화면', ['src']);
  const other = h.issue('저장 버튼이 눌리지 않아요');
  h.card(other.root, 'L1');
  h.ok(other.root, 'delegate', { assignments: [job('화면', ['src/a'])] });
  h.end(other.root);
  const lead = h.child(other.root, '화면');
  if (workers.length) h.ok(lead, 'delegate', { assignments: workers.map((name) => job(name, [`src/a/${name}`])) });
  h.advance(1000);
  const mine = h.issue('달력을 고쳐 줘. 저장 버튼 일은 멈춰');
  const word = `M${h.store.one("SELECT max(id) AS id FROM messages WHERE sender = 'user'").id}`;
  const halt = async (id = lead) => { h.ok(mine.root, 'stop_assignment', { id, why, message: word }); await later(); };
  const routes = uiRoutes(h.hub, null);
  // 화면이 단추를 눌러 보내는 것
  const press = (id, messageId) => {
    const url = `/api/assignments/${id}/rerun`;
    const route = routes.find((item) => item.method === 'POST' && item.pattern.test(url));
    return route.handle({ params: route.pattern.exec(url).slice(1), body: { messageId } });
  };
  return { h, other, mine, lead, word, halt, press, workers: workers.map((name) => h.child(lead, name)) };
}
// 다른 문제의 배정을 멈췄다는 줄들과, 단추가 붙은 줄들
const stops = (h, id) => issueView(h.hub, id).messages.filter((item) => item.kind === 'order' && /멈췄습니다/.test(item.text));
const buttons = (h, id) => issueView(h.hub, id).messages.filter((item) => item.rerun !== null);
const lines = (h, id) => issueView(h.hub, id).messages.filter((item) => item.kind === 'order').map((item) => item.text);
const none = (h, ...issues) => { for (const { id } of issues) assert.deepEqual(buttons(h, id), []); };
const unread = (h, id) => h.store.all('SELECT * FROM inbox WHERE assignment_id = ? AND run_id IS NULL ORDER BY id', id);
const crash = (h, id) => { const run = h.live(id).run.id; fail(h.hub, id, '안 됨'); h.runner.end(run); };

test('두 대화의 멈춤 줄 어디서 눌러도 다시 실행되고, 사용자가 눌렀다고 두 대화에 남는다', async () => {
  for (const from of ['other', 'mine']) {
    const made = given();
    const { h, other, mine, lead, halt, press } = made;
    none(h, other, mine);
    await halt();
    for (const { id } of [other, mine]) assert.deepEqual(buttons(h, id).map((item) => [item.id, item.rerun]), [[stops(h, id)[0].id, { assignmentId: lead }]]);
    assert.deepEqual(press(lead, buttons(h, made[from].id)[0].id), { ok: true });
    assert.deepEqual([h.status(lead), h.get(lead).cancelled_by], ['running', null]);
    assert.match(h.prompt(lead), /사용자가 다시 시도를 눌렀다[\s\S]*다른 문제의 지시로 멈췄던 일을 사용자가 다시 실행했다/);
    assert.doesNotMatch(h.prompt(lead), /오너가 이 배정을 다시 실행/);
    assert.match(lines(h, other.id).at(-1), new RegExp(`^사용자가 '화면' 의 일\\(#${lead}\\)을 다시 실행시켰습니다`));
    assert.match(lines(h, mine.id).at(-1), new RegExp(`^사용자가 문제 #${other.id} '버튼'에 있는 '화면' 의 일\\(#${lead}\\)을 다시 실행시켰습니다`));
    none(h, other, mine);
    // 결과는 그 문제의 오너가 받는다
    h.ok(lead, 'report', done('됐다')); h.end(lead);
    if (/됐다/.test(h.prompt(other.root)) === false) h.end(other.root);
    assert.match(h.prompt(other.root), /됐다/);
  }
});

test('두 번 눌리면 한 번만 실행하고, 두 번째에는 까닭을 알린다', async () => {
  const { h, other, mine, lead, halt, press } = given();
  await halt();
  const [a, b] = [buttons(h, other.id)[0].id, buttons(h, mine.id)[0].id];
  press(lead, a);
  const runs = () => h.store.all('SELECT id FROM runs WHERE assignment_id = ?', lead).length;
  const [before, told] = [runs(), lines(h, other.id).length];
  for (const id of [a, b]) assert.throws(() => press(lead, id), /이미 다시 실행한 일입니다/);
  assert.deepEqual([runs(), lines(h, other.id).length], [before, told]);
});

test('멈춘 실행이 아직 꺼지는 중에 눌러도, 꺼진 뒤 한 번만 시작하고 멈췄다는 소식은 가지 않는다', async () => {
  const { h, other, lead, word, mine, press } = given();
  h.runner.stop = (run) => h.runner.stopped.push(run.id);
  h.ok(mine.root, 'stop_assignment', { id: lead, why, message: word });
  press(lead, buttons(h, other.id)[0].id);
  assert.equal(h.status(lead), 'queued');
  h.end(lead, { code: 1 });
  h.hub.tick();
  assert.equal(h.status(lead), 'running');
  assert.equal(h.store.all("SELECT id FROM inbox WHERE assignment_id = ? AND kind = 'cancelled'", other.root).length, 0);
});

test('아직 전하지 않은 멈춤 소식은 거두고, 그 문제의 오너에게는 다시 실행한 것만 전한다', async () => {
  const { h, other, lead, halt, press } = given();
  sendMessage(h.hub, other.id, { text: '진행은?' }); // 오너가 일하는 중이라 소식은 턴이 끝나야 전해진다
  await halt();
  assert.deepEqual(unread(h, other.root).map((item) => item.kind), ['cancelled']);
  press(lead, buttons(h, other.id)[0].id);
  assert.deepEqual(unread(h, other.root).map((item) => [item.kind, item.body.what, item.body.by]), [['outside', 'rerun', 'user']]);
});

test('오너가 이미 다시 돌렸거나 끝난 일, 완료한 문제, 제거한 프로젝트에서는 단추가 없고 눌러도 거부한다', async () => {
  const again = given();
  await again.halt();
  const old = buttons(again.h, again.other.id)[0].id;
  again.h.ok(again.mine.root, 'rerun_assignment', { id: again.lead, why, message: again.word });
  none(again.h, again.other, again.mine);
  assert.throws(() => again.press(again.lead, old), /이미 다시 실행한 일/);
  again.h.ok(again.lead, 'report', done('됐다')); again.h.end(again.lead);
  none(again.h, again.other, again.mine);
  assert.throws(() => again.press(again.lead, old), /이미 끝난 일/);

  const closed = given();
  await closed.halt();
  const note = buttons(closed.h, closed.mine.id)[0].id;
  closed.h.ok(closed.other.root, 'report', { result: 'done', summary: '멈춤' }); closed.h.end(closed.other.root);
  assert.equal(buttons(closed.h, closed.mine.id).length, 1, '보고만 한 문제는 아직 열려 있다');
  complete(closed.h.hub, closed.other.id);
  none(closed.h, closed.other, closed.mine);
  assert.throws(() => closed.press(closed.lead, note), /이미 완료한 문제/);
  assert.equal(closed.h.status(closed.lead), 'cancelled');

  const gone = given();
  await gone.halt();
  const kept = buttons(gone.h, gone.mine.id)[0].id;
  removeProject(gone.h.hub, gone.h.project, { stop: true });
  assert.throws(() => gone.press(gone.lead, kept), /제거한 프로젝트/);
});

test('통째로 멈춘 문제에서도 되고, 그 문제의 오너도 다시 일해 결과를 받는다', async () => {
  const { h, other, mine, lead, halt, press } = given();
  await halt();
  stopIssue(h.hub, other.id);
  await later();
  assert.equal(h.status(other.root), 'cancelled');
  press(lead, buttons(h, mine.id)[0].id);
  assert.deepEqual([other.root, lead].map(h.status), ['running', 'running']);
  h.end(other.root);
  assert.equal(h.status(other.root), 'waiting_children');
  h.ok(lead, 'report', done('됐다')); h.end(lead);
  assert.match(h.prompt(other.root), /됐다/);
});

test('다시 실행한 뒤 또 멈추면 마지막 멈춤 줄에만 단추가 있고, 사용자가 직접 멈춘 것은 이 단추로 되살리지 않는다', async () => {
  const { h, other, mine, lead, halt, press } = given();
  await halt();
  const first = buttons(h, other.id)[0].id;
  press(lead, first);
  await halt();
  for (const { id } of [other, mine]) assert.deepEqual(buttons(h, id).map((item) => item.id), [stops(h, id)[1].id]);
  assert.throws(() => press(lead, first), /이 알림 뒤에 다시 멈춘 일/);
  const last = buttons(h, mine.id)[0].id;
  press(lead, last);
  stop(h.hub, lead);
  await later();
  none(h, other, mine);
  assert.throws(() => press(lead, last), /이 알림 뒤에 다시 멈춘 일/);
  assert.equal(h.get(lead).cancelled_by, 'user');
});

test('다른 문제가 뒤에 다시 멈췄으면 앞서 시킨 문제의 줄에서는 되지 않는다', async () => {
  const { h, other, mine, lead, halt, press } = given();
  await halt();
  press(lead, buttons(h, mine.id)[0].id);
  const third = h.issue('저장 버튼 일을 멈춰');
  h.ok(third.root, 'stop_assignment', { id: lead, why, message: `M${h.store.one("SELECT max(id) AS id FROM messages WHERE sender = 'user'").id}` });
  await later();
  none(h, mine);
  assert.deepEqual([other, third].map(({ id }) => buttons(h, id).length), [1, 1]);
  assert.throws(() => press(lead, stops(h, mine.id)[0].id), /이 알림 뒤에 다시 멈춘 일/);
});

test('이미 실패한 담당의 작업자만 멈췄으면 단추가 없다. 되살리면 멈춘 일이 아니라 실패한 일이 돈다', async () => {
  const { h, other, mine, lead, halt, press, workers: [worker] } = given({ workers: ['일꾼'] });
  crash(h, lead);
  await halt();
  assert.deepEqual([h.status(lead), h.get(worker).cancelled_by], ['failed', 'order']);
  none(h, other, mine);
  assert.throws(() => press(lead, stops(h, other.id)[0].id), /실패한 일입니다/);
  assert.deepEqual([lead, worker].map(h.status), ['failed', 'cancelled']);
});

test('작업자를 멈춘 것은 나눠 준 담당이 일하는 동안에만 되고, 담당에게도 알린다', async () => {
  const { h, other, mine, lead, halt, press, workers: [worker] } = given({ workers: ['일꾼'] });
  h.runner.stop = (run) => h.runner.end(run.id, { code: 1 });
  await halt(worker);
  const note = buttons(h, other.id)[0];
  assert.deepEqual(note.rerun, { assignmentId: worker });
  press(worker, note.id);
  assert.equal(h.status(worker), 'running');
  // 담당은 턴이 끝나면 듣는다. 멈췄다는 소식은 담당에게서도 오너에게서도 거둔다
  assert.deepEqual(unread(h, lead).map((item) => [item.kind, item.body.by]), [['order', 'user']]);
  assert.deepEqual(unread(h, other.root).map((item) => [item.kind, item.body.what]), [['outside', 'rerun']]);

  await halt(worker);
  const last = buttons(h, mine.id)[0].id;
  crash(h, lead);
  none(h, other, mine);
  assert.throws(() => press(worker, last), /나눠 준 담당의 일이 끝나/);
});

test('사용자가 누른 소식에는 모두 누른 사람이 적히고, 오너가 다시 실행한 소식에는 없다', async () => {
  const { h, other, mine, word, halt, press, workers: [worker] } = given({ workers: ['일꾼'] });
  // 마지막으로 보낸 소식의 누른 사람
  const who = () => ['resume', 'order', 'outside'].map((kind) => h.store.one('SELECT * FROM inbox WHERE kind = ? ORDER BY id DESC LIMIT 1', kind).body.by);
  await halt(worker);
  press(worker, buttons(h, other.id)[0].id);
  assert.deepEqual(who(), ['user', 'user', 'user']);
  await later();
  await halt(worker);
  h.ok(mine.root, 'rerun_assignment', { id: worker, why, message: word });
  assert.deepEqual(who(), [undefined, undefined, undefined]);
});

test('다른 배정이나 다른 줄의 번호로는 되지 않고, 다시 시도와 오너의 도구는 넓어지지 않는다', async () => {
  const { h, other, mine, lead, halt, press } = given();
  await halt();
  const { id } = buttons(h, other.id)[0];
  const request = issueView(h.hub, other.id).messages[0].id;
  for (const bad of [undefined, null, String(id), 999, request]) assert.throws(() => press(lead, bad), /멈춘 알림이 아닙니다/);
  assert.throws(() => press(other.root, id), /멈춘 알림이 아닙니다/);
  assert.throws(() => press(999, id), { status: 404 });
  assert.throws(() => retry(h.hub, lead), /실패한 배정만/);
  // 오너는 여전히 사용자의 새 말이나 시킨 말의 번호가 있어야 한다
  h.refused(mine.root, 'rerun_assignment', { id: lead, why }, /사용자가 시켰을 때만/);
  h.refused(other.root, 'rerun_assignment', { id: lead, why }, /사용자가 시켜서 멈춘 일/);
  assert.equal(h.status(lead), 'cancelled');
});

test('자기 문제의 오너가 멈춘 줄에는 단추가 없다', () => {
  const { h, other, lead } = given();
  sendMessage(h.hub, other.id, { text: '진행은?' });
  h.ok(other.root, 'stop_assignment', { id: lead, why });
  assert.equal(stops(h, other.id).length, 1);
  none(h, other);
});
