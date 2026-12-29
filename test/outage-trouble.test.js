// 환경 탓으로 멈춘 배정을 더 괴롭혀 본다: 시험 도중에 서버를 끔, 기다리는 중 멈춤·말·완료, 까닭이 겹치고 바뀜, 아무 순서로나 일어나는 일들.
// 영영 깨어나지 않거나, 두 번 돌거나, 짧은 간격으로 되풀이하는 배정이 없는지 본다. 토큰도 프로세스도 쓰지 않는다.
// todo 가 붙은 시험은 찾은 문제를 다시 일으킨다. 고치면 todo 를 뗀다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, later } from './helpers.js';
import { complete, retry, sendMessage, stop, stopIssue } from '../server/core/control.js';
import { ENV, probeNow } from '../server/core/limits.js';
import { recoverRuns } from '../server/core/runs.js';
import { unsettledOf } from '../server/core/states.js';
import claude from '../server/runner/adapters/claude.js';
import codex from '../server/runner/adapters/codex.js';
import { parseReset } from '../server/runner/reset-time.js';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const env = (kind) => ({ code: 1, outcome: { error: { kind, message: `환경 탓 ${kind}` } } });
const full = (resetsAt = null, scope = '*') => ({ code: 1, outcome: { limit: { scope, window: null, resetsAt } } });
const fatal = { code: 1, outcome: { error: { kind: 'fatal', message: '고쳐야 함' } } };
const LOST = { code: null, lost: true };
const say = (h, id, text = '하는 중') => h.events(id, [{ kind: 'text', text }]);
const runsOf = (h, id) => h.store.all('SELECT * FROM runs WHERE assignment_id = ? ORDER BY id', id);
const liveIds = (h) => [...h.runner.live.values()].map((item) => item.run.assignment_id);

// hub.start() 가 켜질 때 하는 일. off 면 PC 도 함께 꺼져 돌던 실행이 모두 사라졌다
function restart(h, off = false) {
  h.hub.paused = true;
  h.advance(SEC);
  h.hub.startedAt = h.hub.now();
  if (off) for (const id of liveIds(h)) h.end(id, LOST);
  h.hub.paused = false;
  h.store.tx(() => probeNow(h.hub, ENV));
  recoverRuns(h.hub);
  h.advance(0);
}

// 담당 하나가 일하는 중인 문제
function lead(h, name, choice = null) {
  h.agent(name, [], choice && { id: choice, effort: null });
  const { id, root } = h.issue(`${name} 일`);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job(name, [name])] });
  h.end(root);
  return { issue: id, root, id: h.child(root, name) };
}
const statuses = (h, ...list) => list.map((item) => h.status(item.id));

test('기다리는 중, 시험하는 중, 막 풀린 순간에 꺼졌다 켜져도 하나씩 이어지고 두 번 돌지 않는다', () => {
  for (const kind of [...ENV, 'limit']) for (const off of [false, true]) {
    const h = makeHub();
    const what = `${kind} · ${off ? 'PC' : '서버'} 꺼짐`;
    const list = ['가', '나', '다'].map((name) => lead(h, name));
    const live = () => list.filter((item) => h.live(item.id));
    for (const item of list) say(h, item.id);
    for (const item of list) h.end(item.id, kind === 'limit' ? full() : env(kind));
    restart(h, off); // 기다리는 중
    if (!live().length) h.advance(16 * MIN); // 한도는 켜졌다고 바로 시험하지 않는다
    assert.equal(live().length, 1, `${what}: 하나만 시험한다`);
    restart(h, off); // 시험하는 중
    assert.equal(live().length, 1, `${what}: 시험하던 것만 잇는다`);
    say(h, live()[0].id);
    restart(h, off); // 풀려서 몇 초씩 띄워 시작하는 중
    for (let n = 0; n < 20; n += 1) { h.advance(SEC); assert.equal(new Set(liveIds(h)).size, liveIds(h).length, `${what}: 두 번 돈다`); }
    for (const item of list) {
      assert.equal(new Set(runsOf(h, item.id).map((run) => run.session_id)).size, 1, `${what}: 같은 대화를 잇는다`);
      h.ok(item.id, 'report', done()); h.end(item.id);
    }
    assert.deepEqual(statuses(h, ...list), ['reported', 'reported', 'reported'], what);
  }
});

test('시험하던 배정이 멈춰지거나 실패하면 다음 것으로 시험하고, 그 배정은 되살아나지 않는다', async () => {
  for (const how of ['cancelled', 'failed']) {
    const h = makeHub();
    const [a, b] = ['가', '나'].map((name) => lead(h, name));
    for (const item of [a, b]) h.end(item.id, env('network'));
    h.advance(31 * SEC);
    assert.deepEqual(statuses(h, a, b), ['running', 'waiting_limit']);
    if (how === 'cancelled') { stop(h.hub, a.id); await later(); } else h.end(a.id, fatal);
    for (let n = 0; n < 30; n += 1) h.advance(10 * SEC);
    assert.equal(h.status(b.id), 'running', how);
    say(h, b.id); h.advance(HOUR);
    assert.deepEqual([h.status(a.id), runsOf(h, a.id).length], [how, 2]);
  }
});

test('기다리는 중에 보낸 말은 앞당겨 깨우지 않고 이어질 때 한 번 전해지며, 완료는 거절된다', () => {
  const h = makeHub();
  const { id: issue, root } = h.issue();
  const times = () => h.prompt(root).split('색도 바꿔 줘').length - 1;
  say(h, root); h.end(root, env('login'));
  sendMessage(h.hub, issue, { text: '색도 바꿔 줘' });
  h.advance(SEC);
  assert.deepEqual([h.status(root), runsOf(h, root).length], ['waiting_limit', 1]);
  assert.throws(() => complete(h.hub, issue), /아직 진행 중/);
  h.advance(31 * SEC);
  assert.equal(times(), 1);
  h.end(root, env('login')); h.advance(5 * MIN);
  assert.equal(times(), 1, '받기 전에 또 멈췄으면 다시 전한다');
  say(h, root); h.end(root, env('login')); h.advance(5 * MIN);
  assert.equal(times(), 0, '받았으면 되풀이하지 않는다');
  h.end(root, env('login'));
  stopIssue(h.hub, issue);
  h.advance(5 * HOUR); restart(h);
  assert.equal(h.status(root), 'cancelled');
});

test('오너와 하위가 함께 멈춰도 둘 다 이어지고 보고가 올라간다', () => {
  const h = makeHub();
  const a = lead(h, '가');
  sendMessage(h.hub, a.issue, { text: '어디까지 했어?' });
  h.advance(0);
  h.end(a.root, env('service')); h.end(a.id, env('service'));
  h.advance(31 * SEC);
  assert.equal(liveIds(h).length, 1);
  say(h, liveIds(h)[0]); h.advance(10 * SEC);
  assert.deepEqual([h.status(a.root), h.status(a.id)], ['running', 'running']);
  h.end(a.root);
  h.ok(a.id, 'report', done()); h.end(a.id);
  assert.match(h.prompt(a.root), /\[보고 #/);
});

test('모델 하나의 한도, 같은 AI 의 인터넷, 다른 AI 의 한도가 겹쳐도 각자 풀릴 때 이어진다', () => {
  const h = makeHub();
  const [opus, haiku, luna] = [lead(h, '오', 'claude-opus'), lead(h, '하'), lead(h, '루', 'gpt-6-luna')];
  const from = h.hub.now();
  h.end(opus.id, full(from + 2 * HOUR, 'opus')); h.end(luna.id, full(from + HOUR)); h.end(haiku.id, env('network'));
  // 인터넷은 두 한도가 모두 풀린 뒤에 돌아온다
  for (let n = 1; n <= 200; n += 1) {
    h.advance(MIN);
    for (const item of [opus, haiku]) if (h.live(item.id)) { if (n < 130) h.end(item.id, env('network')); else say(h, item.id, `답 ${n}`); }
    if (n < 60) assert.equal(h.status(luna.id), 'waiting_limit');
    if (n === 62) assert.equal(h.status(luna.id), 'running', '다른 AI 는 인터넷 탓에 묶이지 않는다');
  }
  assert.deepEqual(statuses(h, opus, haiku), ['running', 'running']);
});

test('여섯 시간 끊겨도 시험은 한 번에 하나뿐이고 드물며, 아무것도 실패하지 않는다', (t) => {
  for (const [kind, most] of [['network', 80], ['login', 80], ['service', 32], ['limit', 26]]) {
    const h = makeHub();
    const cut = kind === 'limit' ? full() : env(kind);
    for (const item of ['가', '나', '다', '라', '마'].map((name) => lead(h, name))) h.end(item.id, cut);
    let tries = 0;
    for (let n = 0; n < 2160; n += 1) {
      h.advance(10 * SEC);
      if (n === 700) h.issue('그 사이 온 새 일');
      assert.ok(liveIds(h).length <= 1);
      for (const id of liveIds(h)) { tries += 1; h.end(id, cut); }
    }
    t.diagnostic(`${kind}: ${tries}번`);
    assert.ok(tries <= most, `${kind}: ${tries}번`);
    assert.equal(h.store.one("SELECT count(*) AS n FROM assignments WHERE status = 'failed'").n, 0);
  }
});

// 씨앗이 같으면 같은 순서로 일어난다
const random = (seed) => { let x = seed * 7919 + 1; return () => { x = (x * 48271) % 2147483647; return x / 2147483647; }; };

test('아무 때나 끊기고 풀리고 꺼지고 멈추고 말을 걸어도, 환경이 돌아오면 멈춘 것 말고는 모두 끝난다', async () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const next = random(seed);
    const chance = (p) => next() < p;
    const h = makeHub();
    const list = [['가'], ['나'], ['오', 'claude-opus'], ['루', 'gpt-6-luna'], ['솔', 'gpt-6-luna']].map(([name, choice]) => lead(h, name, choice));
    const pick = () => list[Math.floor(next() * list.length)];
    const bad = { claude: null, codex: null };
    const age = new Map();
    const stopped = new Set();
    const cutOf = ({ provider, model }) => {
      const now = bad[provider];
      if (!now || (now.scope === 'opus' && !/opus/.test(model)) || (now.until && h.hub.now() >= now.until)) return null;
      return now.kind === 'limit' ? full(now.until, now.scope) : env(now.kind);
    };
    // 환경이 나쁘면 멈추고, 좋으면 세 걸음 만에 끝낸다
    const step = (ms) => {
      h.advance(ms);
      assert.equal(new Set(liveIds(h)).size, liveIds(h).length, `씨앗 ${seed}: 한 배정이 두 번 돈다`);
      for (const { run } of [...h.runner.live.values()]) {
        const id = run.assignment_id;
        if (!h.runner.live.has(run.id) || h.status(id) !== 'running') continue;
        const cut = cutOf(run);
        if (cut) { h.end(id, cut); continue; }
        say(h, id, `답 ${h.hub.now()}`);
        age.set(run.id, (age.get(run.id) ?? 0) + 1);
        if (age.get(run.id) < 3) continue;
        if (h.get(id).parent_id) h.ok(id, 'report', done());
        else {
          for (const child of unsettledOf(h.hub, id)) if (child.status === 'reported') h.ok(id, 'accept', { id: child.id });
          if (!unsettledOf(h.hub, id).length) h.ok(id, 'report', { result: 'done', summary: '끝' });
        }
        h.end(id);
      }
    };
    for (let n = 0; n < 150; n += 1) {
      if (chance(0.15)) {
        const kind = [...ENV, 'limit', null][Math.floor(next() * 5)];
        const until = kind === 'limit' && chance(0.6) ? h.hub.now() + next() * HOUR : null;
        bad[chance(0.6) ? 'claude' : 'codex'] = kind && { kind, until, scope: kind === 'limit' && chance(0.4) ? 'opus' : '*' };
      }
      if (chance(0.05)) restart(h, chance(0.5));
      if (chance(0.01)) { const item = pick(); if (!stopped.has(item) && !['reported', 'accepted', 'failed'].includes(h.status(item.root))) { stopIssue(h.hub, item.issue); stopped.add(item); await later(); } }
      if (chance(0.04)) { const item = pick(); if (!stopped.has(item)) sendMessage(h.hub, item.issue, { text: `말 ${n}` }); }
      step(Math.ceil(next() * 40) * SEC);
    }
    Object.assign(bad, { claude: null, codex: null });
    for (let n = 0; n < 400; n += 1) step(30 * SEC);
    for (const item of list) assert.match(`${h.status(item.root)},${h.status(item.id)}`, stopped.has(item) ? /^cancelled,(accepted|cancelled|reported)$/ : /^reported,accepted$/, `씨앗 ${seed}: ${h.get(item.id).name} ${h.get(item.id).reason ?? ''}`);
  }
});

// ── 글로 까닭 가려내기 ──
const kindOf = ({ limit, error }) => (limit ? 'limit' : error.kind ?? null);
const claudeEnd = (text, more = {}) => kindOf(claude.outcome({ lines: [JSON.stringify({ type: 'result', is_error: true, result: text, ...more })], code: 1, stderr: '', now: 1e12 }));
const claudeSaid = (stderr) => kindOf(claude.outcome({ lines: [], code: 1, stderr, now: 1e12 }));
const codexEnd = async (message) => kindOf(await codex.outcome({ lines: [JSON.stringify({ type: 'turn.failed', error: { message } })], code: 1, stderr: '', now: 1e12 }));

test('고쳐야 하는 오류를 환경 탓으로 읽지 않는다', async () => {
  assert.equal(claudeEnd('API Error: 400 tools.3: connection refused', { api_error_status: 400 }), null);
  for (const text of ['Prompt is too long', 'API Error: 403 Request not allowed', 'expected 500 but got 200']) assert.equal(claudeEnd(text), null, text);
  for (const text of ['unexpected status 404 Not Found: model x not found', "Codex ran out of room in the model's context window", 'expected 500 but got 200']) assert.equal(await codexEnd(text), null, text);
});

// ── 찾은 문제 ──
test('나아가다가 매번 서비스 오류로 멈추는 배정도 다시 하는 간격을 늘린다', () => {
  const h = makeHub();
  const [a, b] = ['가', '나'].map((name) => lead(h, name));
  const gaps = [];
  for (let n = 0; n < 10; n += 1) {
    say(h, a.id, `진척 ${n}`); h.advance(SEC); say(h, b.id, `답 ${n}`); // 다른 배정은 답을 받고 있다
    h.end(a.id, env('service'));
    const from = h.hub.now();
    while (!h.live(a.id)) h.advance(SEC);
    gaps.push((h.hub.now() - from) / SEC);
  }
  assert.ok(gaps.at(-1) > gaps[0], `다시 하는 간격(초): ${gaps.join()}`);
});

test('혼자 멈추는 배정은 까닭과 진척이 섞여도 간격이 늘고, 한참 잘 돌았으면 처음부터 세며, 잇따라 나아가지 못할 때만 실패한다', () => {
  const h = makeHub();
  const [a, b] = ['가', '나'].map((name) => lead(h, name));
  // 멈추고 다시 돌 때까지의 초. 실패했으면 null
  const cut = (n, { progress = true, ran = SEC } = {}) => {
    if (progress) say(h, a.id, `진척 ${n}`);
    h.advance(ran); say(h, b.id, `답 ${n}`);
    h.end(a.id, env(n % 2 ? 'network' : 'service'));
    if (h.status(a.id) === 'failed') return null;
    const from = h.hub.now();
    while (!h.live(a.id)) h.advance(SEC);
    return (h.hub.now() - from) / SEC;
  };
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => cut(n, { progress: n % 3 === 0 })), [30, 60, 120, 240, 480, 900, 900, 900, 900, 900]);
  assert.equal(cut(10, { ran: 16 * MIN }), 30);
  const dry = [];
  for (let n = 11; dry.at(-1) !== null; n += 1) dry.push(cut(n, { progress: false }));
  assert.equal(dry.length, 8);
  assert.match(h.get(a.id).reason, /이 일만 \d+번 멈춤/);
});

test('시험할 배정이 대화를 기다리느라 시작하지 못하면 다른 배정으로 시험한다', async () => {
  const h = makeHub();
  const a = lead(h, '가');
  say(h, a.id); h.end(a.id, fatal);
  h.ok(a.root, 'delegate', { assignments: [job('가', ['가'])] }); h.end(a.root);
  const next = h.child(a.root, '가'); // 실패한 배정의 대화를 이어받는다
  assert.equal(h.live(next).spec.session, runsOf(h, a.id)[0].session_id);
  retry(h.hub, a.id);
  const other = lead(h, '나');
  h.end(other.id, env('network')); // 인터넷이 끊기고, 먼저 멈춘 배정은 사용자가 멈춘다
  stop(h.hub, other.id); await later();
  h.advance(31 * SEC); // 다시 시도한 배정이 시험 차례를 받는다
  h.end(next, env('network'));
  for (let n = 0; n < 24 * 60; n += 1) h.advance(MIN);
  assert.ok(liveIds(h).length, `하루 뒤에도 #${a.id} ${h.status(a.id)}/${h.get(a.id).hold}, #${next} ${h.status(next)}`);
});

test('충전 시각에서 몇 초 지나 같은 안내를 또 받아도 다음 날까지 기다리지 않는다', () => {
  const at = new Date(2026, 11, 28, 18, 0, 5).getTime();
  for (const text of ['resets 6pm', 'try again at 6:00 PM']) assert.ok(parseReset(text, at) - at < HOUR, `${text}: ${((parseReset(text, at) - at) / HOUR).toFixed(1)}시간 뒤`);
  // 지난 시각이 와도 곧바로 되풀이하지 않고 한도의 간격으로 시험한다
  const h = makeHub();
  const a = lead(h, '가');
  h.end(a.id, full(h.hub.now() - 5 * SEC));
  h.advance(14 * MIN);
  assert.deepEqual([h.status(a.id), runsOf(h, a.id).length], ['waiting_limit', 1]);
  h.advance(2 * MIN);
  assert.equal(h.status(a.id), 'running');
});

test('바깥 환경 탓인 안내를 보통 오류로 읽지 않는다', async () => {
  const wrong = ['Connection lost while your computer was asleep', 'The operation timed out.'].filter((text) => claudeEnd(text) !== 'network');
  if (await codexEnd('error sending request for url (https://x)') !== 'network') wrong.push('error sending request');
  assert.deepEqual(wrong, []);
});

test('고쳐야 하는 오류에 연결 실패 글이 섞여 있어도 끝없이 기다리지 않는다', async () => {
  const wrong = ["warn: connection refused\nerror: unknown option '--x'", 'MCP server "db" failed: connect ECONNREFUSED 127.0.0.1:5432\nError: Invalid settings file'].filter((text) => claudeSaid(text) !== null);
  const model = 'stream disconnected before completion: The model `x` does not exist or you do not have access to it.';
  if (await codexEnd(model) === 'network') wrong.push(model);
  assert.deepEqual(wrong, []);
});

test('앞줄에 잘못된 설정 경고가 있어도 마지막 까닭이 연결이나 서비스면 기다린다', async () => {
  const cut = 'API Error: Connection error.';
  for (const text of [`warn: invalid config in plugin x\n${cut}`, `${cut}\nCheck your internet connection`, 'TypeError: fetch failed\n    at x (y.js:1:2)\n  [cause]: Error: connect ECONNREFUSED 1.2.3.4:443', 'Error: could not start\n\nCaused by:\n    0: error sending request for url (https://x)']) assert.equal(claudeSaid(text), 'network', text);
  assert.equal(claudeSaid(`${'warn: connection refused\n'.repeat(40)}error: unknown option '--x'`), null, '경고가 길어도 끝의 까닭을 본다');
  assert.equal(claudeEnd('API Error: 500 invalid request upstream', { api_error_status: 500 }), 'service');
  assert.equal(await codexEnd('unexpected status 503 Service Unavailable: invalid model state'), 'service');
  assert.equal(await codexEnd('stream disconnected before completion: error sending request for url (https://x)'), 'network');
});

test('시작을 기다리는 것만 남았을 때도 대화를 기다리는 배정을 시험 차례로 고르지 않는다', async () => {
  const h = makeHub();
  const a = lead(h, '가');
  say(h, a.id); h.end(a.id, fatal);
  h.ok(a.root, 'delegate', { assignments: [job('가', ['가'])] }); h.end(a.root);
  const next = h.child(a.root, '가');
  const other = lead(h, '나');
  h.end(other.id, env('network'));
  retry(h.hub, a.id); h.advance(0); // 한도에 막혀 줄을 서고, 앞 대화는 next 가 일하며 쥐고 있다
  assert.equal(h.get(a.id).hold, 'limit');
  stop(h.hub, other.id); await later(); // 멈춤을 들은 오너가 a 의 뒤에 줄을 선다
  h.advance(31 * SEC);
  assert.deepEqual([h.status(other.root), h.status(a.id), h.get(a.id).probe], ['running', 'queued', 0]);
  say(h, other.root); h.advance(MIN);
  h.ok(next, 'report', done()); h.end(next); h.advance(MIN);
  assert.equal(h.status(a.id), 'running', '대화가 비면 이어 간다');
});
