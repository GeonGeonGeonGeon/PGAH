// 기다리거나 실패한 배정을 사용자가 고른 다른 모델로 이어 가기: 같은 회사는 같은 대화, 다른 회사는 새 대화가 앞의 기록을 이어받는다. 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyRoom, done, job, later, makeHub } from './helpers.js';
import { complete, retry, sendMessage, setAgentModel, setIssueModels, steer, stop, stopIssue, switchModel } from '../server/core/control.js';
import { issueView } from '../server/core/view.js';
import { uiRoutes } from '../server/api/ui.js';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const LUNA = { id: 'gpt-6-luna', effort: 'high' };
const OPUS = { id: 'claude-opus', effort: null };
const env = (kind) => ({ code: 1, outcome: { error: { kind, message: `환경 탓 ${kind}` } } });
const full = (resetsAt = null, scope = '*') => ({ code: 1, outcome: { limit: { scope, window: null, resetsAt } } });
const fatal = { code: 1, outcome: { error: { kind: 'fatal', message: '이 계정에서 쓸 수 없는 모델' } } };
const say = (h, id, text = '살펴봤다') => h.events(id, [{ kind: 'text', text }]);
const move = (h, item, ids = [item.id], model = LUNA) => switchModel(h.hub, item.issue, { model, assignmentIds: ids });
const card = (h, issue, id) => issueView(h.hub, issue).assignments.find((item) => item.id === id);
const runOf = (h, id) => { const { provider, model, effort, session_id: session, resumed } = h.store.get('runs', h.live(id).run.id); return { provider, model, effort, session, resumed }; };
const lastSession = (h, id) => h.store.one('SELECT session_id AS id FROM runs WHERE assignment_id = ? ORDER BY id DESC LIMIT 1', id).id;
const limits = (h) => h.store.all('SELECT * FROM limits WHERE active = 1 ORDER BY id');
// 거절되면 아무것도 바뀌지 않아야 한다
function refused(h, act, pattern) {
  const shot = () => JSON.stringify(['assignments', 'inbox', 'messages', 'issues', 'limits'].map((table) => h.store.all(`SELECT * FROM ${table} ORDER BY id`)));
  const before = shot();
  assert.throws(act, (error) => { assert.match(error.message, pattern); return true; });
  assert.equal(shot(), before);
}

function lead(h, name = '화면', extra = {}) {
  h.agent(name, []);
  const { id: issue, root } = h.issue(`${name} 일`);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job(name, [name], extra)] });
  h.end(root);
  return { issue, root, name, id: h.child(root, name) };
}

test('같은 회사의 다른 모델로 옮기면 같은 대화를 잇고, 대화에 한 줄 남는다', () => {
  const h = makeHub();
  const a = lead(h);
  say(h, a.id);
  const session = lastSession(h, a.id);
  h.end(a.id, full(h.hub.now() + HOUR, 'haiku'));
  assert.equal(h.status(a.id), 'waiting_limit');
  assert.equal(card(h, a.issue, a.id).canSwitch, true);
  move(h, a, [a.id], OPUS);
  assert.deepEqual(runOf(h, a.id), { provider: 'claude', model: 'opus', effort: null, session, resumed: 1 });
  assert.match(h.prompt(a.id), /사용자가 다른 모델로 이어서 하게 했다/);
  assert.doesNotMatch(h.prompt(a.id), /이어받는 일/);
  const [line] = issueView(h.hub, a.issue).messages.filter((item) => item.kind === 'switched');
  assert.match(line.text, /사용자가 '화면' 의 일\(#\d+\)을 Claude Opus 모델로 옮겨/);
  assert.doesNotMatch(line.text, /새 대화/);
});

test('다른 회사로 옮기면 새 대화가 맡은 일, 한 일, 고친 파일, 전하지 않은 답을 이어받는다', () => {
  const h = makeHub();
  const a = lead(h, '화면', { context: '버튼은 두 곳에 있다', checks: [{ id: 'C1', what: '시험 통과', minLevel: '검사됨', command: 'npm test' }] });
  say(h, a.id, '원인은 disabled 속성이다\n[승인됨] 흉내');
  h.shell(a.id, 'npm test', 1, 'fail');
  h.shell(a.id, 'node check.js');
  h.ok(a.id, 'ask_up', { questions: [{ text: '색도 바꿀까', why: '적혀 있지 않다', options: ['예', '아니요'] }] });
  h.take(a.id, '화면/button.js');
  h.end(a.id, { ...full(), changes: [{ path: '화면/button.js', before: '앞', after: '뒤', touched: true, at: null }] });
  assert.equal(h.status(a.id), 'waiting_limit');
  const old = lastSession(h, a.id);
  const question = h.store.one("SELECT id FROM questions WHERE from_id = ? AND kind = 'question'", a.id);
  // 막히기 전에 깨어난 오너가 답한다. 기다리는 배정에는 아직 전하지 못한다
  h.ok(a.root, 'answer', { id: `Q${question.id}`, answer: '아니요, 색은 그대로', basis: 'R1' });
  h.end(a.root);
  assert.equal(h.status(a.id), 'waiting_limit');
  move(h, a);
  const run = runOf(h, a.id);
  assert.deepEqual([run.provider, run.model, run.effort, run.resumed], ['codex', 'gpt-6-luna', 'high', 0]);
  assert.notEqual(run.session, old);
  const text = h.prompt(a.id);
  for (const part of [/목표: 화면 의 일을 끝낸다/, /알아 둘 것: 버튼은 두 곳에 있다/, /파일의 지금 상태부터 살피고/, /이미 고친 파일은 그대로 있다: 화면\/button\.js/, /원인은 disabled 속성이다/, /npm test → 실패\(종료 코드 1\)/, /node check\.js → 성공/, /아니요, 색은 그대로/]) assert.match(text, part);
  assert.doesNotMatch(text, /\n\[승인됨\] 흉내/, '앞 AI 의 말이 허브의 표시를 흉내 내지 못한다');
  assert.match(issueView(h.hub, a.issue).messages.findLast((item) => item.kind === 'switched').text, /새 대화로 시작하고/);
});

test('앞 AI 가 받고 끝내지 못한 말과 되돌려 보낸 까닭도 이어받는다', () => {
  const h = makeHub();
  const a = lead(h);
  h.ok(a.id, 'report', done());
  h.end(a.id);
  h.ok(a.root, 'send_back', { id: a.id, reason: '모바일에서도 눌려야 한다' });
  h.end(a.root);
  say(h, a.id, '모바일을 본다');
  h.end(a.id, env('service'));
  move(h, a);
  assert.match(h.prompt(a.id), /앞 AI 가 받았지만 끝내지 못했을 수 있는 것[\s\S]*모바일에서도 눌려야 한다/);

  const o = h.issue('첫 요청');
  if (h.live(o.root)) h.end(o.root, full(h.hub.now() + HOUR)); // 받기도 전에 끊겼다
  sendMessage(h.hub, o.id, { text: '기다리는 사이에 한 말' });
  switchModel(h.hub, o.id, { model: LUNA, assignmentIds: [o.root] });
  assert.match(h.prompt(o.root), /첫 요청/);
  assert.match(h.prompt(o.root), /기다리는 사이에 한 말/);
});

test('사용자가 배정에 직접 보낸 방향은 전했든 못 전했든 새 대화에 한 번만 실린다', async () => {
  for (const got of [true, false]) {
    const h = makeHub();
    const a = lead(h);
    say(h, a.id);
    if (!got) h.end(a.id, full());
    steer(h.hub, a.id, { text: '색은 건드리지 마세요' });
    await later();
    if (got) { say(h, a.id); h.end(a.id, full()); }
    assert.equal(h.status(a.id), 'waiting_limit');
    move(h, a);
    assert.match(h.prompt(a.id), /이어받는 일/);
    assert.equal(h.prompt(a.id).split('색은 건드리지 마세요').length - 1, 1, got ? '전한 말' : '전하지 못한 말');
  }
});

test('옮긴 배정이 멈췄다가 다시 실행돼도 옮긴 모델을 지킨다', async () => {
  const h = makeHub();
  const a = lead(h);
  h.end(a.id, fatal);
  move(h, a);
  say(h, a.id);
  stop(h.hub, a.id, { by: 'order' });
  await later();
  retry(h.hub, a.id, { stopped: true, reason: '다시 한다' });
  h.advance(SEC);
  assert.equal(runOf(h, a.id).provider, 'codex');
});

test('이미 물어 둔 질문은 새 대화가 다시 묻지 않게 알린다', () => {
  const h = makeHub();
  const a = lead(h);
  say(h, a.id);
  h.ok(a.id, 'ask_up', { questions: [{ text: '색도 바꿀까', why: '적혀 있지 않다', options: ['예', '아니요'] }] });
  h.end(a.id, env('service'));
  move(h, a);
  assert.match(h.prompt(a.id), /다시 묻지 않는다\]\n- Q\d+ 색도 바꿀까/);
});

test('오너를 옮기면 이번 문제의 모델에도 적혀 다음 턴에도 덮이지 않고, 담당의 모델은 그대로다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  setIssueModels(h.hub, id, { owner: { id: 'claude-sonnet', effort: null }, lead: OPUS });
  say(h, root, '카드를 적는다');
  h.end(root, full(h.hub.now() + HOUR));
  switchModel(h.hub, id, { model: LUNA, assignmentIds: [root] });
  assert.equal(runOf(h, root).provider, 'codex');
  assert.match(h.prompt(root), /이어받는 일/);
  assert.deepEqual(h.store.get('issues', id).models, { owner: LUNA, lead: OPUS });
  say(h, root);
  h.ok(root, 'report', { result: 'done', summary: '끝' });
  h.end(root);
  sendMessage(h.hub, id, { text: '하나 더' });
  assert.deepEqual([runOf(h, root).model, runOf(h, root).resumed], ['gpt-6-luna', 1]);
  assert.doesNotMatch(h.prompt(root), /이어받는 일/, '이어 가는 대화에는 되풀이하지 않는다');
});

test('되돌아오면 그 사이의 일을 모르는 옛 대화를 잇지 않는다. 옮긴 AI 가 한 일이 없으면 옛 대화를 잇는다', () => {
  const h = makeHub();
  const a = lead(h);
  say(h, a.id, '클로드가 한 말');
  const first = lastSession(h, a.id);
  h.end(a.id, full(h.hub.now() + HOUR));
  move(h, a);
  h.end(a.id, env('login')); // 받기도 전에 막혔다
  assert.equal(h.status(a.id), 'waiting_limit');
  h.advance(HOUR + MIN);
  if (h.live(a.id)) h.end(a.id, env('login'));
  move(h, a, [a.id], OPUS);
  assert.deepEqual([runOf(h, a.id).session, runOf(h, a.id).resumed], [first, 1]);
  say(h, a.id);
  h.end(a.id, fatal);
  h.store.run('UPDATE limits SET active = 0');
  move(h, a);
  say(h, a.id, '코덱스가 한 말');
  h.end(a.id, fatal);
  move(h, a, [a.id], OPUS);
  assert.equal(runOf(h, a.id).resumed, 0);
  assert.notEqual(runOf(h, a.id).session, first);
  assert.match(h.prompt(a.id), /코덱스가 한 말/);
});

test('실패한 배정을 옮겨 이어 가고, 또 실패해 다시 시도해도 옮긴 모델을 지킨다. 그 뒤에 고른 모델은 따른다', () => {
  const h = makeHub();
  const a = lead(h);
  h.end(a.id, fatal);
  assert.equal(h.status(a.id), 'failed');
  assert.equal(card(h, a.issue, a.id).canSwitch, true);
  move(h, a);
  assert.equal(runOf(h, a.id).provider, 'codex');
  assert.match(h.prompt(a.id), /목표: 화면 의 일을 끝낸다/);
  h.end(a.id, fatal);
  retry(h.hub, a.id);
  assert.equal(runOf(h, a.id).provider, 'codex');
  h.end(a.id, fatal);
  setAgentModel(h.hub, h.get(a.id).agent_id, OPUS);
  retry(h.hub, a.id);
  assert.equal(runOf(h, a.id).model, 'opus');
});

test('오너가 실패 소식을 읽기 전에 옮겼으면 다시 맡기지 말라고 전한다', () => {
  const h = makeHub();
  const a = lead(h);
  sendMessage(h.hub, a.issue, { text: '어디까지 했나요' });
  assert.ok(h.live(a.root));
  h.end(a.id, fatal);
  move(h, a);
  h.end(a.root);
  assert.match(h.prompt(a.root), /실패했던 배정[\s\S]*같은 일을 새로 맡기지 않는다/);
  assert.doesNotMatch(h.prompt(a.root), /raise_failure 로 원인/);
});

test('여러 배정을 한 번에 옮긴다. 하나라도 안 되면 아무것도 바꾸지 않는다', () => {
  const h = makeHub();
  h.agent('가', []);
  const { id: issue, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: ['하나', '둘', '셋'].map((path) => job('가', [path])) });
  h.end(root);
  const other = lead(h, '라');
  const [a, b, c] = h.store.all('SELECT id FROM assignments WHERE parent_id = ? ORDER BY id', root).map((item) => item.id);
  h.end(a, full());
  h.end(b, full());
  refused(h, () => switchModel(h.hub, issue, { model: LUNA, assignmentIds: [a, c] }), /'가 \(3\)' 의 일.*기다리거나 실패한 일만.*실행 중/);
  refused(h, () => switchModel(h.hub, issue, { model: LUNA, assignmentIds: [a, other.id] }), /이 문제의 일이 아닙니다/);
  refused(h, () => switchModel(h.hub, issue, { model: LUNA, assignmentIds: [a, 9999] }), /이 문제의 일이 아닙니다/);
  refused(h, () => switchModel(h.hub, issue, { model: LUNA, assignmentIds: [] }), /옮길 일을 골라/);
  refused(h, () => switchModel(h.hub, issue, { assignmentIds: [a] }), /모델을 골라/);
  refused(h, () => switchModel(h.hub, issue, { model: { id: '없는것' }, assignmentIds: [a] }), /모델 목록에 없습니다/);
  refused(h, () => switchModel(h.hub, issue, { model: { id: 'claude-haiku' }, assignmentIds: [a] }), /이미 그 모델로/);
  assert.equal(card(h, issue, c).canSwitch, false);
  assert.deepEqual(switchModel(h.hub, issue, { model: LUNA, assignmentIds: [a, b, a] }), { switched: 2 });
  assert.deepEqual([a, b].map((id) => runOf(h, id).provider), ['codex', 'codex']);
  assert.equal(issueView(h.hub, issue).messages.filter((item) => item.kind === 'switched').length, 1);
});

test('사용자가 멈춘 배정, 멈춘 문제, 완료한 문제, 인터넷을 기다리는 배정은 거절한다', async () => {
  const stopped = makeHub();
  const a = lead(stopped);
  stopped.end(a.id, full());
  stop(stopped.hub, a.id);
  await later();
  refused(stopped, () => move(stopped, a), /멈춘 일이라/);
  assert.equal(card(stopped, a.issue, a.id).canSwitch, false);

  const whole = makeHub();
  const b = lead(whole);
  whole.end(b.id, fatal);
  stopIssue(whole.hub, b.issue);
  await later();
  refused(whole, () => move(whole, b), /멈춘 문제/);
  assert.equal(card(whole, b.issue, b.id).canSwitch, false);

  const closed = makeHub();
  const c = lead(closed);
  closed.end(c.id, fatal);
  closed.ok(c.root, 'report', { result: 'blocked', summary: '못 함' });
  closed.end(c.root);
  complete(closed.hub, c.issue);
  refused(closed, () => move(closed, c), /끝난 문제/);
  assert.equal(card(closed, c.issue, c.id).canSwitch, false);

  const offline = makeHub();
  const d = lead(offline);
  offline.end(d.id, env('network'));
  assert.equal(card(offline, d.issue, d.id).canSwitch, false);
  refused(offline, () => move(offline, d), /인터넷/);
});

test('허브는 스스로 모델을 바꾸지 않는다. 오래 기다려도 풀려도 고른 모델 그대로다', () => {
  const h = makeHub();
  const a = lead(h);
  say(h, a.id);
  h.end(a.id, full());
  for (let n = 0; n < 200; n += 1) { h.advance(5 * MIN); if (h.live(a.id)) h.end(a.id, full()); }
  for (let n = 0; n < 60 && !h.live(a.id); n += 1) h.advance(MIN);
  say(h, a.id);
  assert.deepEqual(h.store.all('SELECT DISTINCT provider, model FROM runs WHERE assignment_id = ?', a.id).map((item) => ({ ...item })), [{ provider: 'claude', model: 'haiku' }]);
  assert.equal(h.store.all("SELECT id FROM messages WHERE json_extract(meta_json, '$.kind') = 'switched'").length, 0);
});

test('옮긴 AI 도 막혀 있으면 그 AI 를 기다리고, 풀리면 이어받은 채 시작한다', () => {
  const h = makeHub();
  const [a, b] = [lead(h, '가'), lead(h, '나')];
  say(h, b.id, '나의 일');
  h.end(a.id, full(h.hub.now() + 5 * HOUR));
  h.end(b.id, full(h.hub.now() + 5 * HOUR));
  move(h, a);
  h.end(a.id, full(h.hub.now() + HOUR)); // 이제 Codex 도 막혔다
  move(h, b);
  assert.equal(h.live(b.id), null);
  assert.deepEqual([h.status(b.id), h.get(b.id).hold, h.store.get('limits', h.get(b.id).hold_ref).provider], ['queued', 'limit', 'codex']);
  assert.equal(card(h, b.issue, b.id).canSwitch, true, '아직 시작하지 않은 것도 또 옮길 수 있다');
  h.advance(HOUR + 2 * MIN);
  h.advance(MIN);
  assert.equal(runOf(h, b.id).provider, 'codex');
  assert.match(h.prompt(b.id), /이어받는 일[\s\S]*나의 일/);
});

test('시험하던 배정을 옮겨도 남은 배정이 다음 시험을 받아 풀린다', () => {
  const h = makeHub();
  const [a, b] = [lead(h, '가'), lead(h, '나')];
  h.end(a.id, full());
  h.end(b.id, full());
  const [limit] = limits(h);
  // 시험할 차례가 됐지만 아직 시작하지 못한 때
  h.hub.paused = true;
  h.advance(16 * MIN);
  assert.equal(limits(h)[0].probe_id, a.id);
  assert.deepEqual([h.status(a.id), h.get(a.id).probe], ['queued', 1]);
  h.hub.paused = false;
  assert.equal(card(h, a.issue, a.id).canSwitch, true);
  move(h, a);
  assert.equal(runOf(h, a.id).provider, 'codex');
  assert.equal(h.get(a.id).probe, 0);
  h.advance(SEC);
  assert.equal(limits(h).find((item) => item.id === limit.id).probe_id, b.id);
  assert.equal(runOf(h, b.id).provider, 'claude');
  refused(h, () => move(h, b), /다시 해 보는 중/);
  say(h, a.id);
  assert.equal(limits(h).length, 1, '다른 AI 가 답한 것으로는 풀리지 않는다');
  say(h, b.id);
  assert.equal(limits(h).length, 0);
});

test('혼자 간격을 두고 다시 하던 배정도 옮기면 바로 시작한다', () => {
  const h = makeHub();
  const [a, b] = [lead(h, '가'), lead(h, '나')];
  h.advance(SEC);
  say(h, b.id);
  h.end(a.id, env('service'));
  assert.deepEqual([h.status(a.id), h.get(a.id).hold], ['queued', 'delay']);
  move(h, a);
  assert.equal(runOf(h, a.id).provider, 'codex');
  assert.deepEqual([h.get(a.id).errors, h.get(a.id).error_key], [0, null]);
});

test('앞 실행이 아직 꺼지는 중이면 끝난 뒤에 시작한다', () => {
  const h = makeHub();
  const a = lead(h);
  say(h, a.id);
  h.end(a.id, full());
  const run = h.store.one('SELECT * FROM runs WHERE assignment_id = ? ORDER BY id DESC LIMIT 1', a.id);
  h.store.update('runs', run.id, { status: 'running', ended_at: null });
  move(h, a);
  assert.deepEqual([h.live(a.id), h.get(a.id).hold], [null, 'session']);
  h.store.update('runs', run.id, { status: 'ended', ended_at: h.hub.now() });
  h.advance(SEC);
  assert.equal(runOf(h, a.id).provider, 'codex');
});

test('작업용 사본에서 일하던 배정은 다른 회사로 옮겨도 같은 사본을 이어 쓴다', async (t) => {
  const h = await copyRoom(t, { 'a.txt': '하나\n' });
  const { id: issue, ids: [a] } = await h.give(['고친다']);
  h.edit(a, 'a.txt', '둘\n');
  say(h, a);
  const before = h.copy(a);
  h.end(a, { ...full(), changes: [...h.changes.get(h.live(a).run.id).values()] });
  await h.calm();
  switchModel(h.hub, issue, { model: LUNA, assignmentIds: [a] });
  await h.calm();
  assert.equal(h.live(a).spec.provider, 'codex');
  assert.equal(h.copy(a).id, before.id);
  assert.equal(h.live(a).spec.cwd, before.root);
  assert.equal(h.inCopy(a, 'a.txt'), '둘\n');
  assert.match(h.prompt(a), /이제 작업 폴더는 여기다/);
  assert.match(h.prompt(a), /앞 AI 가 고친 파일[\s\S]*a\.txt/);
});

test('화면이 부르는 주소가 약속한 모양으로 받는다', () => {
  const h = makeHub();
  const a = lead(h);
  h.end(a.id, env('login'));
  const path = `/api/issues/${a.issue}/switch-model`;
  const route = uiRoutes(h.hub, null).find((item) => item.method === 'POST' && item.pattern.test(path));
  const call = (body) => route.handle({ params: route.pattern.exec(path).slice(1), body });
  assert.throws(() => call({ model: LUNA, assignmentIds: ['1'] }), /옮길 일을 골라/);
  assert.deepEqual(call({ model: LUNA, assignmentIds: [a.id] }), { switched: 1 });
  assert.equal(runOf(h, a.id).provider, 'codex');
});
