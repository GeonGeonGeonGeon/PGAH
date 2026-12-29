// 앞 버전이 남긴 기록을 지금 코드로 읽는다. 앞 버전은 끝난 배정의 hold_ref 를 비워 두고, 멈춘 소식에 after 를, 배정 글에 planId 를 적지 않았다.
// 옛 서버를 진짜로 켜 보는 시험은 process-upgrade.test.js 에 있다. 여기서는 드물게 겹치는 때를 만든다. 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { done, job, later, makeHub, risk } from './helpers.js';
import { retry, sendMessage, stop, stopIssue } from '../server/core/control.js';
import { decide, pendingOf } from '../server/core/approvals.js';
import { fail } from '../server/core/runs.js';

const why = '방향이 바뀌었습니다';
// 이 순간에 앞 버전에서 넘어왔다고 친다
const upgrade = (h) => {
  h.store.run("UPDATE assignments SET hold_ref = NULL WHERE status IN ('reported', 'accepted', 'failed', 'cancelled')");
  h.store.run("UPDATE inbox SET body_json = json_remove(body_json, '$.after', '$.planId')");
  h.advance(1000);
};
function given(places = ['src/a'], level = 'L1') {
  const h = makeHub();
  h.agent('화면', ['src']);
  const { id, root } = h.issue();
  h.card(root, level);
  const assignments = places.map((place) => job('화면', [place]));
  if (level === 'L1') h.ok(root, 'delegate', { assignments }); else h.ok(root, 'propose_plan', { level, reason: '큼', text: '앞 계획', assignments });
  h.end(root);
  const ids = h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").map((item) => item.id);
  const say = (text = '진행은?', issue = id) => { h.advance(1000); return `M${sendMessage(h.hub, issue, { text }).id}`; };
  return { h, id, root, ids, lead: ids[0], say };
}
const quiet = async (h, act) => { h.advance(1000); act(); await later(); h.advance(1000); };
const crash = (h, id) => { const run = h.live(id).run.id; fail(h.hub, id, '안 됨'); h.runner.end(run); };

test('배정 하나를 멈춘 기록: 멈춘 뒤 말이 없었으면 막고, 있었으면 풀려 있으며, 넘어온 뒤에 말하면 풀린다', async () => {
  for (const spoken of [false, true]) {
    const { h, root, lead, say } = given();
    say('멈추기 전의 말'); h.end(root);
    await quiet(h, () => stop(h.hub, lead));
    h.end(root);
    if (spoken) { say('다시 해'); h.end(root); }
    upgrade(h);
    h.ok(root, 'save_issue', { tried: [{ what: '넘어옴' }] });
    if (!spoken) { h.refused(root, 'rerun_assignment', { id: lead, why }, /사용자가 멈춘 일/); h.refused(root, 'delegate', { assignments: [job('화면', ['src/a'])] }, /사용자가 멈춘 일/); say('다시 해'); h.end(root); }
    h.ok(root, 'rerun_assignment', { id: lead, why });
    assert.equal(h.status(lead), 'running');
  }
});

test('통째로 멈춘 기록: 저절로 시작하지 않고, 못 전한 말이 있어도 같으며, 말하면 모두 받아 이어서 한다', async () => {
  for (const before of ['running', 'reported', 'failed']) {
    const { h, id, root, lead, say } = given(['src/a', 'src/b']);
    say('첫 말');
    if (before === 'failed') crash(h, root);
    if (before === 'reported') { h.end(root); }
    else if (before === 'running') sendMessage(h.hub, id, { text: '못 전한 말' });
    await quiet(h, () => stopIssue(h.hub, id));
    upgrade(h);
    h.advance(3_600_000);
    assert.notEqual(h.status(root), 'running', before);
    assert.equal(h.status(lead), 'cancelled');
    say('이어서 해');
    if (before === 'running') assert.match(h.prompt(root), /못 전한 말[^]*이어서 해/);
    h.ok(root, 'rerun_assignment', { id: lead, why });
    h.ok(root, 'delegate', { assignments: [job('화면', ['src/b'])] });
  }
});

test('통째로 멈추기 전에 실패했거나 보고해 둔 기록도 말하기 전에는 다시 시키지 못하고, 다른 문제의 옛 말로도 되살리지 못한다', async () => {
  const { h, id, root, ids: [a, b, c], say } = given(['src/a', 'src/b', 'src/c']);
  const mine = h.issue('다른 요청');
  const old = say(`#${a} 다시 돌려`, mine.id); h.end(mine.root);
  h.ok(b, 'report', done()); h.end(b);
  crash(h, a); h.end(root);
  await quiet(h, () => stopIssue(h.hub, id));
  upgrade(h);
  for (const item of [a, c]) h.refused(mine.root, 'rerun_assignment', { id: item, why, message: old }, /사용자가 멈춘 일/);
  const word = say(`#${c} 만 다시 돌려`, mine.id); h.end(mine.root);
  h.ok(mine.root, 'rerun_assignment', { id: c, why, message: word });
  h.hub.tick();
  h.refused(root, 'send_back', { id: b, reason: '빠짐' }, /통째로 멈췄습니다/);
  h.refused(root, 'rerun_assignment', { id: a, why }, /사용자가 멈춘 일/);
  say('모두 이어서 해'); h.end(root);
  h.ok(root, 'send_back', { id: b, reason: '빠짐' });
  h.ok(root, 'rerun_assignment', { id: a, why });
});

test('꺼지는 중에 넘어와도 멈춘 소식이 오너에게 가고, 통째로 멈췄으면 그 소식으로 깨어나지 않는다', async () => {
  for (const whole of [false, true]) {
    const { h, id, root, lead } = given();
    h.runner.stop = () => {};
    h.advance(1000);
    if (whole) stopIssue(h.hub, id); else stop(h.hub, lead);
    upgrade(h);
    h.runner.end(h.live(lead).run.id, { code: 1 });
    h.advance(1000);
    if (whole) assert.equal(h.status(root), 'cancelled'); else assert.match(h.prompt(root), new RegExp(`\\[취소 #${lead}`));
  }
});

// 다시 실행은 있지만 말의 번호는 없던 버전에서 넘어올 때만 난다. 앞에 멈췄을 때의 소식을 이번 것으로 잘못 본다(control.js 의 announceStop)
test('다시 실행했다가 또 멈춘 배정이 꺼지는 중에 넘어와도 멈춘 소식이 빠지지 않는다', { todo: "오너가 소식을 못 받아, 사용자가 말할 때까지 '하위 결과 기다림' 에 머문다" }, async () => {
  const { h, root, lead, say } = given();
  await quiet(h, () => stop(h.hub, lead)); h.end(root);
  say('다시 해'); h.end(root);
  h.ok(root, 'rerun_assignment', { id: lead, why }); h.end(root);
  assert.equal(h.status(root), 'waiting_children');
  h.runner.stop = () => {};
  h.advance(1000);
  stop(h.hub, lead);
  upgrade(h);
  h.runner.end(h.live(lead).run.id, { code: 1 });
  h.advance(3_600_000);
  assert.match(h.prompt(root), new RegExp(`\\[취소 #${lead}`), `오너가 '${h.status(root)}' 에 머묾`);
});

test('앞 버전의 계획으로 돌던 배정도 고치고 다시 실행할 수 있고, 올라와 있던 계획은 승인해야 시작한다', async () => {
  const { h, root, lead } = given(['src/a'], 'L2');
  h.advance(1000);
  h.end(lead, { outcome: { error: { kind: 'fatal', message: '죽음' } } });
  h.ok(root, 'propose_plan', { level: 'L2', reason: '더함', text: '새 계획', assignments: [job('화면', ['src/b'])], risk });
  h.end(root);
  upgrade(h);
  const [card] = pendingOf(h.hub, root);
  assert.equal(h.status(root), 'waiting_answer');
  h.hub.tick();
  sendMessage(h.hub, h.get(root).issue_id, { text: '진행은?' });
  h.refused(root, 'delegate', { assignments: [job('화면', ['src/b'])] }, /계획에 적은 경로 밖/);
  h.ok(root, 'edit_assignment', { id: lead, why, goal: '새 목표' });
  h.ok(root, 'rerun_assignment', { id: lead, why });
  assert.match(h.prompt(lead), /새 목표|이어서/);
  h.end(root);
  decide(h.hub, card.id, { approve: true });
  assert.deepEqual(h.store.all("SELECT paths_json FROM assignments WHERE role = 'lead'").map((item) => item.paths), [['src/a'], ['src/b']]);
});

test('앞 버전에서 실패한 배정은 사용자의 다시 시도로도 이어지고, 오너는 말이 없어도 다시 실행한다', async () => {
  const { h, root, ids: [a, b] } = given(['src/a', 'src/b']);
  crash(h, a); crash(h, b);
  upgrade(h);
  retry(h.hub, a);
  h.hub.tick();
  assert.equal(h.status(a), 'running');
  h.ok(root, 'rerun_assignment', { id: b, why });
  assert.equal(h.status(b), 'running');
});
