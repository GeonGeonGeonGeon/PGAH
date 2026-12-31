// 헛도는 배정에 사용자가 방향을 적어 보내는 일. 중단하지 않고 같은 대화에서 잇는다. 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyRoom, done, job, later, makeHub } from './helpers.js';
import { keepStall, steer, stop } from '../server/core/control.js';
import { askDanger, pendingOf } from '../server/core/approvals.js';
import { checkRepeat } from '../server/core/repeats.js';
import { issueView } from '../server/core/view.js';
import { RuleError } from '../server/core/states.js';
import { setRoles } from '../server/core/models.js';
import { uiRoutes } from '../server/api/ui.js';

const WORD = '그 시험은 건너뛰고 화면부터 고쳐 줘';

function given() {
  const h = makeHub();
  h.agent('화면', ['src']);
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  return { h, id, root, lead: h.child(root, '화면') };
}
// 같은 명령을 되풀이해 헛돌기 카드가 뜨게 한다
function spin(h, id) {
  for (let i = 0; i < 4; i += 1) h.shell(id, 'npm test');
  h.advance(6000);
  assert.ok(h.store.get('runs', h.live(id).run.id).stall, '헛도는 것으로 보여야 한다');
}
const cards = (h, id) => issueView(h.hub, id).todos.filter((item) => item.kind === 'stall').map((item) => item.assignmentId);
const said = (h, id) => h.store.all("SELECT * FROM messages WHERE issue_id = ? AND sender = 'user' AND json_extract(meta_json, '$.kind') = 'steer' ORDER BY id", id);
// 꺼지라고 해도 시험이 끝낼 때까지 살아 있는 실행
const linger = (h) => { h.runner.stop = (run) => h.runner.stopped.push(run.id); };
const post = (h, id, body) => uiRoutes(h.hub, null).find((item) => item.method === 'POST' && item.pattern.test(`/api/assignments/${id}/steer`)).handle({ params: [String(id)], body });

test('담당에게 보내면 돌던 턴이 꺼진 뒤 같은 대화에서 사용자의 말로 이어지고, 카드가 사라지며 대화에 남는다', () => {
  const { h, id, root, lead } = given();
  linger(h);
  spin(h, lead);
  assert.deepEqual(cards(h, id), [lead]);
  const { run } = h.live(lead);
  const session = h.store.get('runs', run.id).session_id;
  assert.deepEqual(post(h, lead, { text: `  ${WORD}\n` }), { ok: true });
  assert.deepEqual([h.runner.stopped, cards(h, id), h.status(lead)], [[run.id], [], 'queued'], '보내는 순간 카드가 사라진다');
  h.advance(6000);
  assert.deepEqual([h.get(lead).hold, cards(h, id)], ['session', []], '앞 턴이 다 꺼지기를 기다린다');
  h.runner.end(run.id, { code: 1 });
  const next = h.live(lead);
  assert.notEqual(next.run.id, run.id);
  assert.equal(next.spec.session, session);
  assert.ok(next.spec.prompt.includes(`[사용자가 이 배정에 직접 한 말 · 배정 #${lead}]\n${WORD}`));
  assert.match(next.spec.prompt, /중단이 아니라 하던 턴만 끊었다/);
  assert.doesNotMatch(next.spec.prompt, /배정이 바뀜|오너가 이 배정/);
  h.advance(6000);
  assert.deepEqual(cards(h, id), []);
  // 중단이나 실패로 적히지 않는다
  assert.deepEqual([h.status(lead), h.get(lead).cancelled_by, h.get(lead).errors, h.get(lead).nudges, h.status(root)], ['running', null, 0, 0, 'waiting_children']);
  const view = issueView(h.hub, id);
  assert.deepEqual(view.messages.slice(-2).map(({ sender, text }) => [sender, text]), [['user', WORD], ['system', `위의 말을 '화면' 의 일(#${lead})에 전했습니다. 하던 대화에서 이어서 합니다.`]]);
  assert.doesNotMatch(JSON.stringify(view.messages), /멈췄습니다|중단/);
});

test('위의 오너는 깨우지 않고, 보고를 받을 때 사용자가 한 말을 함께 안다', async () => {
  const { h, root, lead } = given();
  spin(h, lead);
  steer(h.hub, lead, { text: WORD });
  await later();
  assert.deepEqual([h.status(root), h.status(lead)], ['waiting_children', 'running']);
  h.ok(lead, 'report', done()); h.end(lead);
  const prompt = h.prompt(root);
  assert.ok(prompt.includes(`[사용자가 배정 #${lead} 화면 에 직접 한 말]\n${WORD}`));
  assert.ok(prompt.indexOf('직접 한 말') < prompt.indexOf(`[보고 #${lead}`));
});

test('작업자에게 보내면 나눠 준 담당과 오너가 모두 알고, 다른 작업자는 그대로 돈다', async () => {
  const { h, root, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼1', ['src/a']), job('일꾼2', ['src/b'])] }); h.end(lead);
  const [one, two] = ['일꾼1', '일꾼2'].map((name) => h.child(lead, name));
  const other = h.live(two).run.id;
  spin(h, one);
  steer(h.hub, one, { text: WORD });
  await later();
  assert.ok(h.prompt(one).includes(WORD));
  assert.equal(h.live(two).run.id, other);
  assert.equal(h.status(lead), 'waiting_children');
  for (const item of [one, two]) { h.ok(item, 'report', done()); h.end(item); }
  assert.ok(h.prompt(lead).includes(`[사용자가 배정 #${one} 일꾼1 에 직접 한 말]\n${WORD}`));
  // 둘째 보고는 담당이 일하는 사이에 와서 다음 턴에 전해진다
  h.end(lead);
  for (const item of [one, two]) h.ok(lead, 'accept', { id: item });
  h.ok(lead, 'report', done()); h.end(lead);
  assert.ok(h.prompt(root).includes(`[사용자가 배정 #${one} 일꾼1 에 직접 한 말]\n${WORD}`));
});

test('작업자가 일하는 담당에게 보내면 담당의 턴만 끊기고 작업자는 그대로 돈다', async () => {
  const { h, lead } = given();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] });
  const worker = h.child(lead, '일꾼');
  h.advance(6000);
  const below = h.live(worker).run.id;
  spin(h, lead);
  steer(h.hub, lead, { text: WORD });
  await later();
  assert.deepEqual([h.status(lead), h.status(worker), h.live(worker).run.id], ['running', 'running', below]);
  assert.match(h.prompt(lead), /\[하위 배정\]\n- #\d+ 일꾼: 실행 중/);
  // 턴이 끝나 작업자를 기다리는 사이에 도착한 말은 바로 깨워 전한다
  h.end(lead);
  assert.equal(h.status(lead), 'waiting_children');
  steer(h.hub, lead, { text: '색도 바꿔 줘' });
  assert.equal(h.status(lead), 'running');
  assert.match(h.prompt(lead), /색도 바꿔 줘/);
});

test('오너에게 보내면 턴이 끝나기를 기다리지 않고 M 번호가 붙은 사용자의 말로 전한다', async () => {
  const h = makeHub();
  const { id, root } = h.issue();
  spin(h, root);
  const session = h.store.get('runs', h.live(root).run.id).session_id;
  steer(h.hub, root, { text: WORD });
  await later();
  const [message] = said(h, id);
  assert.equal(h.live(root).spec.session, session);
  assert.ok(h.prompt(root).includes(`[사용자 · M${message.id}]\n${WORD}`));
  assert.match(h.prompt(root), /중단이 아니라 하던 턴만 끊었다/);
  assert.deepEqual([h.status(root), cards(h, id)], ['running', []]);
});

test('검증자에게 보내도 이어서 검증하고, 검증을 한 번 더 돌리지 않는다', async () => {
  const { h, id, root, lead } = given();
  const pick = { id: 'claude-haiku', effort: null };
  setRoles(h.hub, { owner: pick, lead: pick, worker: pick, verifier: pick });
  h.ok(lead, 'report', done('끝', { changedFiles: ['src/x.js'] })); h.end(lead, { changes: [{ path: 'src/x.js', before: 'h1', after: 'h2', touched: true }] });
  h.ok(root, 'accept', { id: lead });
  h.ok(root, 'report', { result: 'done', summary: '고쳤습니다', commitMessage: '고침' }); h.end(root);
  const verifier = h.child(root, '검증자');
  spin(h, verifier);
  steer(h.hub, verifier, { text: WORD });
  await later();
  assert.ok(h.prompt(verifier).includes(WORD));
  assert.doesNotMatch(h.prompt(verifier), /ask_up/, '검증자에게는 없는 도구다');
  assert.equal(h.store.one('SELECT status FROM verifications WHERE assignment_id = ?', verifier).status, 'running');
  h.ok(verifier, 'report', { rules: [{ id: 'R1', kept: 'no', why: '빠짐' }], findings: [{ rule: 'R1', what: '빠짐' }] }); h.end(verifier);
  assert.match(h.prompt(root), /직접 한 말/);
  // 지적을 고치느라 파일이 또 바뀌어도, 검증자에게 한 말을 새 일로 쳐서 다시 검증하지 않는다
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  const fix = h.child(root, '화면');
  h.ok(fix, 'report', done('끝', { changedFiles: ['src/x.js'] })); h.end(fix, { changes: [{ path: 'src/x.js', before: 'h2', after: 'h3', touched: true }] });
  h.ok(root, 'accept', { id: fix });
  const finding = h.store.one("SELECT id FROM questions WHERE kind = 'finding'").id;
  h.ok(root, 'report', { result: 'done', summary: '바로잡았습니다', commitMessage: '고침', resolved: [{ id: `V${finding}`, by: '고쳐 씀' }] }); h.end(root);
  assert.equal(h.status(root), 'reported');
  assert.equal(h.store.all('SELECT id FROM verifications WHERE issue_id = ?', id).length, 1);
});

test('빈 글, 끝난 배정, 멈춘 배정은 쉬운 말로 거절하고 대화에 남기지 않는다', async () => {
  const { h, id, root, lead } = given();
  for (const text of ['', '  \n', undefined, null, 3]) assert.throws(() => post(h, lead, { text }), (error) => error instanceof RuleError && error.message === '어떻게 하면 좋을지 적어 주세요');
  h.ok(lead, 'report', done()); h.end(lead);
  assert.throws(() => post(h, lead, { text: WORD }), (error) => error instanceof RuleError && /이미 끝난 일이라/.test(error.message));
  h.ok(root, 'send_back', { id: lead, reason: '다시' }); h.end(root);
  stop(h.hub, lead);
  await later();
  assert.throws(() => steer(h.hub, lead, { text: WORD }), /이미 끝난 일이라/);
  assert.throws(() => post(h, 999, { text: WORD }), /없는 번호/);
  assert.equal(said(h, id).length, 0);
  assert.equal(h.status(lead), 'cancelled', '멈춘 일을 되살리지 않는다');
});

test('보고한 턴이 끝나는 중에 보내면 그 보고는 내보내지 않고, 방향을 반영해 다시 보고받는다', () => {
  const { h, root, lead } = given();
  linger(h);
  spin(h, lead);
  const run = h.live(lead).run.id;
  h.ok(lead, 'report', done('옛 방법으로 끝냄'));
  steer(h.hub, lead, { text: WORD });
  h.runner.end(run, { code: 0 });
  assert.deepEqual([h.status(lead), h.status(root)], ['running', 'waiting_children']);
  assert.ok(h.prompt(lead).includes(WORD));
  h.ok(lead, 'report', done('새 방법으로 끝냄')); h.end(lead);
  assert.match(h.prompt(root), /새 방법으로 끝냄/);
  assert.doesNotMatch(h.prompt(root), /옛 방법으로 끝냄/);
});

test('받기도 전에 끊긴 턴이면 배정 글과 방향을 함께 다시 준다', async () => {
  const { h, lead } = given();
  steer(h.hub, lead, { text: WORD });
  await later();
  assert.match(h.prompt(lead), /\[배정 #\d+\]\n목표: 화면 의 일을 끝낸다/);
  assert.ok(h.prompt(lead).includes(WORD));
});

test('두 번 눌러도 한 번만 전한다. 그 뒤에 또 헛돌면 같은 말도 새로 전한다', async () => {
  const { h, id, lead } = given();
  spin(h, lead);
  steer(h.hub, lead, { text: WORD }); steer(h.hub, lead, { text: WORD });
  await later();
  const { run } = h.live(lead);
  steer(h.hub, lead, { text: WORD });
  assert.deepEqual([said(h, id).length, h.live(lead).run.id], [1, run.id]);
  spin(h, lead);
  steer(h.hub, lead, { text: WORD });
  await later();
  assert.equal(said(h, id).length, 2);
  assert.notEqual(h.live(lead).run.id, run.id);
  // 응답이 끊겨 브라우저가 같은 번호로 다시 보낸 것
  const sendId = '0f0e0d0c-0b0a-4908-8706-050403020100';
  for (let i = 0; i < 2; i += 1) { spin(h, lead); assert.deepEqual(post(h, lead, { text: '다른 말', sendId }), { ok: true }); await later(); }
  assert.equal(said(h, id).length, 3);
});

test('꺼지는 사이에 오너가 배정을 고쳐도 사용자의 말이 지워지지 않는다', async () => {
  const { h, root, lead } = given();
  steer(h.hub, root, { text: '색도 봐 줘' });
  h.shell(lead, 'ls');
  linger(h);
  const { run } = h.live(lead);
  steer(h.hub, lead, { text: WORD });
  h.ok(root, 'edit_assignment', { id: lead, why: '범위를 줄임', goal: '새 목표' });
  h.runner.end(run.id, { code: 1 });
  assert.ok(h.prompt(lead).includes(WORD));
  assert.match(h.prompt(lead), /배정이 바뀜[\s\S]*목표: 새 목표/);
});

test('묻던 위험 명령은 거두어 다시 낸 보고가 막히지 않는다', async () => {
  const { h, lead } = given();
  askDanger(h.hub, h.store.get('runs', h.live(lead).run.id), { command: 'rm -rf x', reason: '지움' });
  assert.equal(pendingOf(h.hub, lead).length, 1);
  steer(h.hub, lead, { text: WORD });
  await later();
  assert.equal(pendingOf(h.hub, lead).length, 0);
  h.ok(lead, 'report', done()); h.end(lead);
  assert.equal(h.status(lead), 'reported');
});

test('두 번 실패해 막힌 명령은 사용자가 방향을 보낸 뒤 처음부터 다시 세고, 또 두 번 실패하면 막는다', async () => {
  const { h, lead } = given();
  const ask = () => checkRepeat(h.hub, h.store.get('runs', h.live(lead).run.id), { command: 'npm test' }).ok;
  for (let i = 0; i < 2; i += 1) { assert.equal(ask(), true); h.shell(lead, 'npm test', 1, 'DB 가 꺼져 있음'); }
  assert.equal(ask(), false);
  steer(h.hub, lead, { text: 'DB 를 켰으니 다시 돌려 봐' });
  await later();
  for (let i = 0; i < 2; i += 1) { assert.equal(ask(), true); h.shell(lead, 'npm test', 1, 'DB 가 꺼져 있음'); }
  assert.equal(ask(), false);
});

test('대화를 새로 시작해도 앞서 보낸 방향을 안다', async () => {
  const { h, lead } = given();
  h.shell(lead, 'ls');
  steer(h.hub, lead, { text: WORD });
  await later();
  h.shell(lead, 'ls');
  h.end(lead, { code: 1, outcome: { error: { kind: 'session', message: '대화를 찾을 수 없음' } } });
  h.advance(10 * 60_000);
  assert.equal(h.live(lead).spec.session, null);
  assert.ok(h.prompt(lead).includes(`[사용자가 앞서 이 배정에 직접 한 말]\n${WORD}`));
});

test('사본의 일을 합치는 중이면 이미 끝난 일이라 거절하고, 합치기는 그대로 끝난다', async (t) => {
  const h = await copyRoom(t, { 'a.txt': '가\n' });
  const { ids: [lead] } = await h.give(['고친다']);
  h.edit(lead, 'a.txt', '나\n');
  h.ok(lead, 'report', done('끝', { changedFiles: ['a.txt'] }));
  h.end(lead, { changes: [...h.changes.get(h.live(lead).run.id).values()] });
  assert.equal(h.copy(lead).stage, 'merging');
  assert.throws(() => steer(h.hub, lead, { text: WORD }), /이미 끝난 일이라/);
  await h.calm();
  assert.deepEqual([h.status(lead), h.read('a.txt')], ['reported', '나\n']);
});

test('그대로 두기와 중단은 전과 같다', async () => {
  const { h, id, lead } = given();
  spin(h, lead);
  const { run } = h.live(lead);
  keepStall(h.hub, lead);
  assert.deepEqual([cards(h, id), h.live(lead).run.id], [[], run.id]);
  stop(h.hub, lead);
  await later();
  assert.deepEqual([h.status(lead), h.get(lead).cancelled_by, h.live(lead)], ['cancelled', 'user', null]);
});
