// 바깥 환경(한도, PC·서버 꺼짐, 인터넷, AI 서비스, 로그인) 때문에 멈춘 배정이 실패로 끝나지 않고 기다렸다가 이어지는지 본다. 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeHub, job, done, later } from './helpers.js';
import { complete, retry, stop, stopIssue } from '../server/core/control.js';
import { probeNow } from '../server/core/limits.js';
import { setRoles } from '../server/core/models.js';
import { runTidy } from '../server/core/tidy.js';
import { issueView, stateView } from '../server/core/view.js';
import { MIGRATIONS } from '../server/store/schema.js';
import { Store } from '../server/store/db.js';

const SEC = 1000;
const MIN = 60 * SEC;
const luna = { id: 'gpt-6-luna', effort: null };
const env = (kind, message = '환경 탓') => ({ code: 1, outcome: { error: { kind, message } } });
const LOST = { code: null, lost: true };
const say = (h, id, text = '하는 중') => h.events(id, [{ kind: 'text', text }]);
const runsOf = (h, id) => h.store.all('SELECT * FROM runs WHERE assignment_id = ? ORDER BY id', id);
const alive = (h, id) => [...h.runner.live.values()].filter((item) => item.run.assignment_id === id).length;
const card = (h, issueId, id) => issueView(h.hub, issueId).assignments.find((item) => item.id === id);

// 문제마다 담당 하나씩. 담당은 모두 일하는 중이고 오너는 기다린다
function leads(h, names, models = {}) {
  return names.map((name) => {
    h.agent(name, [], models[name] ?? null);
    const { id, root } = h.issue(`${name} 일`);
    h.card(root, 'L1');
    h.ok(root, 'delegate', { assignments: [job(name, [name])] });
    h.end(root);
    return { issue: id, root, id: h.child(root, name) };
  });
}

for (const [kind, line, progress, waits, why] of [
  ['network', /인터넷이 연결되면 이어서/, '대기', '인터넷 연결 기다림 · 인터넷이 연결되면 이어서', /인터넷이 끊겨 멈췄다가/],
  ['service', /AI 서비스가 돌아오면 이어서/, '대기', 'AI 서비스 기다림 · AI 서비스가 돌아오면 이어서', /AI 서비스 오류로 멈췄다가/],
  ['login', /다시 로그인하면 이어서.*claude auth login/, '응답대기', '로그인 필요', /로그인이 풀려 멈췄다가/],
]) {
  test(`${kind}: 여러 번 멈춰도 실패하지 않고, 간격을 늘려 가며 하나씩 시험하다가 돌아오면 같은 대화를 잇는다`, () => {
    const h = makeHub();
    const [a, b] = leads(h, ['가', '나']);
    say(h, a.id); say(h, b.id);
    const session = h.store.get('runs', h.live(a.id).run.id).session_id;
    h.end(a.id, env(kind)); h.end(b.id, env(kind));
    assert.deepEqual([a, b].map((item) => h.status(item.id)), ['waiting_limit', 'waiting_limit']);

    // 화면: 무엇을 기다리는지 보이고, '사용량이 다 찼습니다' 카드(lim)로 보이지 않는다
    const shown = card(h, a.issue, a.id);
    assert.match(shown.line, line);
    assert.equal(shown.mark, 'wait');
    assert.doesNotMatch(shown.statusLabel, /한도/);
    const view = issueView(h.hub, a.issue);
    assert.deepEqual([view.progress, view.why, view.step], [progress, waits, 2]);
    assert.equal(view.messages.filter((message) => message.kind === 'waiting').length, 1);
    assert.deepEqual(stateView(h.hub).limits, [], '사용량 한도에 섞이지 않는다');
    assert.deepEqual(view.todos.map((todo) => todo.kind), kind === 'login' ? ['login'] : []);

    // 하나만 시험하고, 떨어질 때마다 다음 시험이 멀어진다
    const gaps = [];
    let from = h.hub.now();
    while (gaps.length < 9) {
      h.advance(SEC);
      const trying = [a, b].filter((item) => h.live(item.id));
      assert.ok(trying.length <= 1, '함께 시험하지 않는다');
      if (!trying.length) continue;
      gaps.push(h.hub.now() - from);
      h.end(trying[0].id, env(kind));
      from = h.hub.now();
    }
    assert.ok(gaps.every((gap, index) => !index || gap >= gaps[index - 1]), gaps.join());
    assert.equal(gaps[0], 30 * SEC);
    assert.equal(gaps.at(-1), kind === 'service' ? 15 * MIN : 5 * MIN);
    assert.deepEqual([a, b].map((item) => h.status(item.id)), ['waiting_limit', 'waiting_limit'], '열 번 넘게 멈춰도 실패가 아니다');
    assert.equal(issueView(h.hub, a.issue).messages.filter((message) => message.kind === 'waiting').length, 1, '같은 말을 되풀이하지 않는다');

    h.advance(15 * MIN);
    const first = [a, b].find((item) => h.live(item.id));
    say(h, first.id); // 답이 오기 시작했다
    h.advance(5 * SEC);
    assert.deepEqual([a, b].map((item) => h.status(item.id)), ['running', 'running']);
    assert.equal(h.live(a.id).spec.session, session);
    assert.match(h.prompt(a.id), why);
    assert.equal(h.prompt(a.id).split('[이어서 하기]').length, 2, '여러 번 멈췄어도 한 번만 말한다');
    for (const { id } of [a, b]) { h.ok(id, 'report', done()); h.end(id); assert.equal(h.status(id), 'reported'); }
  });
}

test('받기도 전에 끊겼으면 배정을 다시 전하고, 한 배정은 동시에 한 번만 돈다', () => {
  const h = makeHub();
  const [a] = leads(h, ['가']);
  for (let n = 0; n < 6; n += 1) {
    h.end(a.id, env('network'));
    for (let tick = 0; tick < 400 && !h.live(a.id); tick += 1) { h.advance(SEC); assert.ok(alive(h, a.id) <= 1); }
    h.advance(0); h.advance(0);
    assert.equal(alive(h, a.id), 1);
  }
  assert.equal(h.prompt(a.id).split('목표: 가 의 일을 끝낸다').length, 2);
});

test('기다리는 동안 같은 AI 의 새 일은 시작하지 않고, 다른 AI 의 일은 계속한다', () => {
  const h = makeHub();
  const [a, other] = leads(h, ['가', '라'], { 라: luna });
  h.end(a.id, env('login'));
  const next = h.issue('다른 일');
  assert.equal(h.status(next.root), 'queued');
  assert.match(card(h, next.id, next.root).line, /다시 로그인하면/);
  assert.equal(h.status(other.id), 'running');
  probeNow(h.hub, ['login'], 'claude'); // 다시 로그인함
  h.advance(0);
  assert.equal(h.status(a.id), 'running', '간격을 기다리지 않고 바로 시험한다');
  assert.equal(h.status(next.root), 'queued', '하나만 시험한다');
  say(h, a.id); h.advance(5 * SEC);
  assert.equal(h.status(next.root), 'running');
});

test('멈춘 배정을 사용자가 모두 멈췄으면, 시작을 기다리던 일 하나로 시험한다', () => {
  const h = makeHub();
  const [a] = leads(h, ['가']);
  h.end(a.id, env('service'));
  stopIssue(h.hub, a.issue);
  const [x, y] = [h.issue('하나'), h.issue('둘')];
  h.advance(31 * SEC);
  assert.deepEqual([x, y].map((item) => h.status(item.root)), ['running', 'queued']);
  h.end(x.root, env('service'));
  h.advance(SEC);
  assert.deepEqual([x, y].map((item) => h.status(item.root)), ['waiting_limit', 'queued']);
});

test('다른 일은 답을 받는데 한 배정만 서비스 오류로 멈추면 그 배정만 기다리고, 끝내 안 되면 알린다', () => {
  const h = makeHub();
  const [a, b] = leads(h, ['가', '나']);
  const gaps = [];
  while (h.status(a.id) !== 'failed') {
    h.advance(SEC); say(h, b.id, `답 ${h.hub.now()}`);
    h.end(a.id, env('service', 'API Error: 500'));
    if (h.status(a.id) === 'failed') break;
    assert.match(card(h, a.issue, a.id).line, /AI 서비스가 돌아오면/);
    const free = h.issue(`새 일 ${gaps.length}`);
    assert.equal(h.status(free.root), 'running', '다른 일의 시작을 막지 않는다');
    stopIssue(h.hub, free.id);
    const from = h.hub.now();
    while (!h.live(a.id)) h.advance(SEC);
    gaps.push(h.hub.now() - from);
  }
  assert.equal(gaps.length, 7);
  assert.deepEqual([gaps[0], gaps.at(-1)], [30 * SEC, 15 * MIN]);
  assert.match(h.get(a.id).reason, /이 일만 8번 멈춤/);
  assert.equal(h.status(b.id), 'running');
});

test('일이 나아가고 있었으면 실행이 몇 번 사라져도 이어지고, 되풀이되면 간격을 늘린다', () => {
  const h = makeHub();
  const [a] = leads(h, ['가']);
  const gaps = [];
  for (let n = 0; n < 8; n += 1) {
    say(h, a.id, `진척 ${n}`);
    h.end(a.id, LOST);
    const from = h.hub.now();
    while (!h.live(a.id)) h.advance(SEC);
    gaps.push(h.hub.now() - from);
  }
  assert.equal(h.status(a.id), 'running');
  assert.equal(gaps[0], 0);
  assert.ok(gaps.at(-1) > gaps[1] && gaps[1] > 0, gaps.join());
  assert.equal(new Set(runsOf(h, a.id).map((run) => run.session_id)).size, 1);
  assert.match(h.prompt(a.id), /도중에 끊겼다/);
});

test('PC 나 서버가 꺼졌다 켜진 것은 받기 전에 끊겼어도 세지 않는다', () => {
  const h = makeHub();
  const [a] = leads(h, ['가']);
  for (let n = 0; n < 5; n += 1) {
    h.advance(MIN);
    h.hub.startedAt = h.hub.now(); // 서버를 다시 켬
    h.end(a.id, n % 2 ? LOST : env('lost'));
    assert.equal(h.status(a.id), 'running');
  }
  assert.match(h.prompt(a.id), /목표: 가 의 일을 끝낸다/);
});

test('서버는 그대로인데 시작하자마자 세 번 사라지면 실패로 알린다', () => {
  const h = makeHub();
  const [a] = leads(h, ['가']);
  for (let n = 0; n < 3; n += 1) { h.advance(10 * SEC); h.end(a.id, LOST); }
  assert.equal(h.status(a.id), 'failed');
});

test('환경 탓이 아닌 같은 오류 3번은 실패로 알리고, 다시 시도하면 이어진다', () => {
  const h = makeHub();
  const [a] = leads(h, ['가']);
  for (let n = 1; n <= 3; n += 1) { say(h, a.id); h.end(a.id, { code: 1, outcome: { error: { message: `알 수 없는 옵션 ${n}` } } }); h.advance(20 * SEC); }
  assert.equal(h.status(a.id), 'failed');
  assert.match(h.get(a.id).reason, /같은 이유로 3번 멈춤/);
  assert.equal(card(h, a.issue, a.id).canRetry, true);
  retry(h.hub, a.id);
  assert.equal(h.status(a.id), 'running');
  h.end(a.id, { code: 1, outcome: { error: { kind: 'fatal', message: '쓸 수 없는 모델' } } });
  assert.equal(h.status(a.id), 'failed');
});

test('사용자가 멈춘 배정과 완료한 문제는 환경이 돌아와도 되살아나지 않는다', async () => {
  for (const kind of ['network', 'limit']) {
    const h = makeHub();
    const [a, b, finished] = leads(h, ['가', '나', '다']);
    h.ok(finished.id, 'report', done()); h.end(finished.id);
    h.ok(finished.root, 'accept', { id: finished.id }); h.ok(finished.root, 'report', { result: 'done', summary: '끝' }); h.end(finished.root);
    complete(h.hub, finished.issue);
    const cut = kind === 'limit' ? { code: 1, outcome: { limit: { scope: '*', window: null, resetsAt: h.hub.now() + 10 * MIN } } } : env(kind);
    h.end(a.id, cut); h.end(b.id, cut);
    stopIssue(h.hub, a.issue);
    h.hub.startedAt = h.hub.now(); // 그 사이 서버도 다시 켰다
    probeNow(h.hub, ['network', 'service', 'login']);
    for (let n = 0; n < 40; n += 1) { h.advance(30 * SEC); if (h.live(b.id)) say(h, b.id, `답 ${n}`); }
    assert.equal(h.status(b.id), 'running', '멈추지 않은 것은 이어진다');
    assert.deepEqual([h.status(a.id), h.status(a.root)], ['cancelled', 'cancelled']);
    assert.deepEqual([h.status(finished.id), h.status(finished.root), h.store.get('issues', finished.issue).status], ['accepted', 'accepted', 'done']);
    assert.deepEqual([a, finished].map((item) => runsOf(h, item.id).length), [1, 1]);
    // 시험하는 도중에 멈춰도 마찬가지다
    h.end(b.id, cut);
    stop(h.hub, b.id); await later();
    h.advance(20 * MIN);
    assert.equal(h.status(b.id), 'cancelled');
  }
});

test('기다리는 까닭이 바뀌면 그에 맞게 기다리고, 아는 충전 시각은 지우지 않는다', () => {
  const h = makeHub();
  const [a, b] = leads(h, ['가', '나']);
  h.end(a.id, env('network'));
  h.advance(31 * SEC);
  h.end(a.id, env('login'));
  assert.match(card(h, a.issue, a.id).line, /다시 로그인하면/);
  const at = h.hub.now() + 30 * MIN;
  h.advance(31 * SEC);
  h.end(a.id, { code: 1, outcome: { limit: { scope: '*', window: 'five_hour', resetsAt: at } } });
  h.end(b.id, env('network'));
  assert.deepEqual([card(h, a.issue, a.id).mark, card(h, a.issue, a.id).resetsAt], ['lim', at]);
  h.advance(20 * MIN);
  assert.deepEqual([a, b].map((item) => h.live(item.id)), [null, null], '충전 전에는 시험하지 않는다');
  h.advance(11 * MIN); h.advance(5 * SEC);
  assert.deepEqual([a, b].map((item) => h.status(item.id)), ['running', 'running']);
});

test('지금 쓴 모델만 막혔으면 다른 모델은 계속하고, 글에 다른 모델 이름이 있어도 풀린다', () => {
  for (const scope of ['model', 'sonnet']) {
    const h = makeHub();
    const [a, b] = leads(h, ['가', '나'], { 가: { id: 'claude-opus', effort: null } });
    h.end(a.id, { code: 1, outcome: { limit: { scope, window: null, resetsAt: h.hub.now() + MIN } } });
    assert.equal(h.status(b.id), 'running');
    assert.equal(h.status(h.issue('하이쿠 일').root), 'running');
    h.advance(2 * MIN);
    assert.equal(h.status(a.id), 'running');
  }
});

test('고치다 만 파일을 기다리던 새 배정이 멈춘 배정보다 먼저 들어가지 않는다', () => {
  const h = makeHub();
  const [a] = leads(h, ['가']);
  h.agent('뒤', [], luna);
  const { root } = h.issue('같은 파일');
  h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job('뒤', ['가'])] }); h.end(root);
  const next = h.child(root, '뒤');
  h.take(a.id, '가/x.js');
  h.sleep(next, '가/x.js');
  say(h, a.id);
  h.end(a.id, { code: 1, outcome: { error: { message: '오류' } } }); // 몇 초 뒤에 다시 한다
  assert.deepEqual([h.status(a.id), h.status(next)], ['queued', 'queued']);
  h.advance(6 * SEC);
  assert.deepEqual([h.status(a.id), h.status(next)], ['running', 'queued']);
  h.end(a.id, env('network')); h.advance(31 * SEC);
  assert.deepEqual([h.status(a.id), h.status(next)], ['running', 'queued']);
});

test('검증자도 건너뛰지 않고 기다렸다가 이어서 확인한다', () => {
  const h = makeHub();
  const pick = { id: 'claude-haiku', effort: null };
  setRoles(h.hub, { owner: pick, lead: pick, worker: pick, verifier: pick });
  const [a] = leads(h, ['가']);
  h.shell(a.id, 'node --test');
  h.ok(a.id, 'report', done('고침', { changedFiles: ['가/x.js'], checks: [{ id: 'C1', level: '검사됨', command: 'node --test', exitCode: 0 }] }));
  h.end(a.id, { changes: [{ path: '가/x.js', before: 'a\n', after: 'b\n', touched: true }] });
  h.ok(a.root, 'accept', { id: a.id }); h.ok(a.root, 'report', { result: 'done', summary: '끝', commitMessage: '고침' }); h.end(a.root);
  const verifier = h.child(a.root, '검증자');
  for (const kind of ['network', 'login', 'lost']) {
    h.end(verifier, kind === 'lost' ? LOST : env(kind));
    assert.notEqual(h.status(verifier), 'failed');
    h.advance(6 * MIN);
    assert.equal(h.status(verifier), 'running');
  }
  assert.match(h.prompt(verifier), /\[바뀐 내용\]/);
  assert.match(h.prompt(verifier), /\[담당이 남긴 확인 결과[^\n]*\n[^\n]*\n- C1 [^\n]*: 검사됨 · 명령: node --test/, '받지 못한 확인 결과도 다시 준다');
  assert.deepEqual(h.live(verifier).spec.commands, [], '확인 명령을 다시 돌리지 않는다');
  h.ok(verifier, 'report', { rules: [{ id: 'R1', kept: 'yes', why: '봄' }], findings: [] });
  h.end(verifier);
  assert.equal(h.status(a.root), 'reported');
  assert.equal(issueView(h.hub, a.issue).messages.findLast((message) => message.result).result.verified.done, true);
});

test('기억 정리도 한도나 인터넷 때문에 멈추면 기다렸다가 다시 한다', async () => {
  const h = makeHub();
  const agent = h.agent('화면');
  const { id: issue, root } = h.issue();
  h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
  const tidy = h.store.insert('tidies', { agent_id: agent, issue_id: issue, created_at: h.hub.now() });
  const stopped = (wait) => Object.assign(new Error('멈춤'), { wait });
  h.runner.answers.push(stopped({ kind: 'network' }), stopped({ kind: 'limit', scope: '*', resetsAt: h.hub.now() + 20 * MIN }), '{"rule":[],"fact":[]}');
  const status = () => h.store.get('tidies', tidy).status;
  await runTidy(h.hub, tidy);
  assert.equal(status(), 'waiting');
  h.advance(29 * SEC); await later();
  assert.equal(h.runner.asked.length, 1);
  h.advance(2 * SEC); await later();
  assert.deepEqual([h.runner.asked.length, status()], [2, 'waiting']);
  h.advance(16 * MIN); await later();
  assert.equal(h.runner.asked.length, 2, '충전 전에는 부르지 않는다');
  h.advance(5 * MIN); await later();
  assert.deepEqual([h.runner.asked.length, status()], [3, 'same']);
});

test('앞 버전의 자료에 남은 한도도 그대로 열리고 이어진다', (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-old-')), 'hub.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  for (let n = 0; n < 4; n += 1) { old.exec(MIGRATIONS[n]); old.prepare('INSERT INTO schema_version VALUES (?, 1)').run(n + 1); }
  old.exec("INSERT INTO limits (provider, scope, probe_at, created_at) VALUES ('claude', '*', 5, 1)");
  old.close();
  const store = new Store(file);
  t.after(() => { store.close(); fs.rmSync(path.dirname(file), { recursive: true, force: true }); });
  const { kind, tries, active } = store.get('limits', 1);
  assert.deepEqual([kind, tries, active, store.version], ['limit', 0, 1, MIGRATIONS.length]);
});
