// 이어 하기를 고친 곳을 다시 본다: 혼자 멈출 때만 걸리는 실패, 대화를 이어받은 배정과 시험 차례, 충전 시각 읽기(자정·연말·서버가 꺼진 동안), 까닭 가려내기.
// 토큰도 프로세스도 쓰지 않는다. todo 가 붙은 시험은 찾은 문제를 다시 일으킨다. 고치면 todo 를 뗀다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeHub, job, done, later } from './helpers.js';
import { retry, stop } from '../server/core/control.js';
import { ENV, probeNow } from '../server/core/limits.js';
import { recoverRuns } from '../server/core/runs.js';
import { unsettledOf } from '../server/core/states.js';
import { runTidy } from '../server/core/tidy.js';
import claude from '../server/runner/adapters/claude.js';
import codex from '../server/runner/adapters/codex.js';
import { verdictOf } from '../server/runner/causes.js';
import { parseReset } from '../server/runner/reset-time.js';
import { Runner } from '../server/runner/runner.js';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const env = (kind) => ({ code: 1, outcome: { error: { kind, message: `환경 탓 ${kind}` } } });
const full = (resetsAt = null, scope = '*') => ({ code: 1, outcome: { limit: { scope, window: null, resetsAt } } });
const fatal = { code: 1, outcome: { error: { kind: 'fatal', message: '고쳐야 함' } } };
const say = (h, id) => h.events(id, [{ kind: 'text', text: `답 ${h.hub.now()}` }]);
const liveIds = (h) => [...h.runner.live.values()].map((item) => item.run.assignment_id);
const statuses = (h, list) => list.map((item) => h.status(item.id));
// 씨앗이 같으면 같은 순서로 일어난다
const random = (seed) => { let x = seed * 7919 + 1; return () => { x = (x * 48271) % 2147483647; return x / 2147483647; }; };

function lead(h, name, choice = null) {
  h.agent(name, [], choice && { id: choice, effort: null });
  const { id, root } = h.issue(`${name} 일`);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job(name, [name])] });
  h.end(root);
  return { issue: id, root, name, id: h.child(root, name) };
}

test('혼자 일곱 번 멈춘 뒤 서비스 전체가 고장 나면 실패로 끝내지 않고, 돌아오면 모두 잇는다', () => {
  const h = makeHub();
  const list = ['가', '나', '다'].map((name) => lead(h, name));
  const [a, b] = list;
  for (let n = 0; n < 7; n += 1) {
    h.advance(SEC); say(h, b.id);
    h.end(a.id, env('service'));
    while (!h.live(a.id)) h.advance(SEC);
  }
  h.advance(2 * MIN);
  for (const item of list) h.end(item.id, env('service'));
  for (let n = 0; n < 6 * 360; n += 1) { h.advance(10 * SEC); for (const id of liveIds(h)) h.end(id, env('service')); }
  assert.deepEqual(statuses(h, list), Array(3).fill('waiting_limit'));
  for (let n = 0; n < 40; n += 1) { h.advance(30 * SEC); for (const item of list) if (h.live(item.id)) say(h, item.id); }
  assert.deepEqual(statuses(h, list), Array(3).fill('running'));
});

test('요청 열에 아홉이 실패하는 과부하가 여섯 시간 이어져도 아무 배정도 실패하지 않는다', () => {
  for (let seed = 1; seed <= 6; seed += 1) {
    const next = random(seed * 31);
    const h = makeHub();
    const list = ['가', '나', '다', '라', '마', '바'].map((name) => lead(h, name));
    for (let n = 0; n < 6 * 180; n += 1) {
      h.advance(20 * SEC);
      for (const id of liveIds(h)) {
        if (next() < 0.9) h.end(id, env('service'));
        else { say(h, id); if (list.some((item) => item.root === id)) h.end(id); }
      }
    }
    for (const item of list) assert.notEqual(h.status(item.id), 'failed', `씨앗 ${seed}: ${h.get(item.id).reason}`);
  }
});

// 켜질 때 하는 일. off 면 돌던 실행이 모두 사라졌다
function restart(h, off) {
  h.hub.paused = true;
  h.advance(SEC);
  h.hub.startedAt = h.hub.now();
  if (off) for (const id of liveIds(h)) h.end(id, { code: null, lost: true });
  h.hub.paused = false;
  h.store.tx(() => probeNow(h.hub, ENV));
  recoverRuns(h.hub);
  h.advance(0);
}

test('실패, 대화 이어받기, 다시 시도, 멈춤, 끊김이 아무 순서로 섞여도 한 대화를 둘이 잇거나 영영 자는 배정이 없다', async () => {
  let shared = 0; let retried = 0;
  for (let seed = 1; seed <= 25; seed += 1) {
    const next = random(seed);
    const chance = (p) => next() < p;
    const h = makeHub();
    const list = [['가'], ['나'], ['오', 'claude-opus'], ['루', 'gpt-6-luna']].map(([name, choice]) => lead(h, name, choice));
    const bad = { claude: null, codex: null };
    const age = new Map();
    let calm = false;
    const cutOf = ({ provider, model }) => {
      const now = bad[provider];
      if (!now || (now.scope === 'opus' && !/opus/.test(model)) || (now.until && h.hub.now() >= now.until)) return null;
      return now.kind === 'limit' ? full(now.until, now.scope) : env(now.kind);
    };
    const step = (ms) => {
      h.advance(ms);
      const ids = liveIds(h);
      assert.equal(new Set(ids).size, ids.length, `씨앗 ${seed}: 한 배정이 두 번 돈다`);
      const talks = [...h.runner.live.values()].filter(({ run }) => h.status(run.assignment_id) === 'running').map(({ run }) => h.store.get('runs', run.id).session_id).filter(Boolean);
      assert.equal(new Set(talks).size, talks.length, `씨앗 ${seed}: 한 대화를 둘이 잇는다`);
      for (const { run } of [...h.runner.live.values()]) {
        const id = run.assignment_id;
        if (!h.runner.live.has(run.id) || h.status(id) !== 'running') continue;
        const cut = cutOf(run);
        if (cut) { h.end(id, cut); continue; }
        say(h, id);
        const isLead = Boolean(h.get(id).parent_id);
        if (!calm && isLead && chance(0.12)) { h.end(id, fatal); continue; }
        age.set(run.id, (age.get(run.id) ?? 0) + 1);
        if (age.get(run.id) < 3) continue;
        if (isLead) h.ok(id, 'report', done());
        else {
          const { name } = list.find((item) => item.root === id);
          const kids = h.store.all('SELECT * FROM assignments WHERE parent_id = ? ORDER BY id', id);
          for (const child of unsettledOf(h.hub, id)) if (child.status === 'reported') h.ok(id, 'accept', { id: child.id });
          // 실패한 배정의 대화를 같은 담당의 새 배정이 이어받는다
          if (kids.length < 4 && kids.at(-1).status === 'failed') { h.ok(id, 'delegate', { assignments: [job(name, [name])] }); shared += 1; }
          else if (!unsettledOf(h.hub, id).length) h.ok(id, 'report', { result: 'done', summary: '끝' });
        }
        h.end(id);
      }
      if (calm) return;
      for (const { id } of h.store.all("SELECT id FROM assignments WHERE status = 'failed'")) if (chance(0.2)) { retry(h.hub, id); retried += 1; }
    };
    for (let n = 0; n < 150; n += 1) {
      if (chance(0.15)) {
        const kind = [...ENV, 'limit', null][Math.floor(next() * 5)];
        const until = kind === 'limit' && chance(0.6) ? h.hub.now() + next() * HOUR : null;
        bad[chance(0.6) ? 'claude' : 'codex'] = kind && { kind, until, scope: kind === 'limit' && chance(0.4) ? 'opus' : '*' };
      }
      if (chance(0.05)) restart(h, chance(0.5));
      if (chance(0.03)) {
        const ones = h.store.all("SELECT id FROM assignments WHERE parent_id IS NOT NULL AND status IN ('running', 'waiting_limit', 'queued')");
        if (ones.length) { stop(h.hub, ones[Math.floor(next() * ones.length)].id); await later(); }
      }
      step(Math.ceil(next() * 40) * SEC);
    }
    calm = true;
    Object.assign(bad, { claude: null, codex: null });
    for (let n = 0; n < 300; n += 1) step(30 * SEC);
    const left = h.store.all("SELECT id, name, status, hold, reason FROM assignments WHERE status NOT IN ('reported', 'accepted', 'cancelled') AND NOT (status = 'failed' AND reason = '고쳐야 함')");
    assert.deepEqual(left.map((item) => ({ ...item })), [], `씨앗 ${seed}`);
  }
  assert.ok(shared > 5 && retried > 20, `이어받기 ${shared}번, 다시 시도 ${retried}번`);
});

// ── 충전 시각 ──
const at = (...parts) => new Date(...parts).getTime();
// [글, 읽은 때, 바른 시각]
const misread = (list) => list.filter(([text, now, want]) => parseReset(text, now) !== want)
  .map(([text, now, want]) => `'${text}' 를 ${new Date(now).toLocaleString('ko-KR')} 에 읽으면 ${((parseReset(text, now) - now) / HOUR).toFixed(1)}시간 뒤(바른 값 ${((want - now) / HOUR).toFixed(1)})`);

test('충전 시각을 자정 앞뒤와 날짜가 적힌 글에서도 바르게 읽는다', () => {
  assert.deepEqual(misread([
    ['resets 12am', at(2026, 11, 28, 23, 0), at(2026, 11, 29)],
    ['resets 12am', at(2026, 11, 28, 0, 0, 5), at(2026, 11, 28)],
    ['resets 6pm', at(2026, 11, 28, 18, 9), at(2026, 11, 28, 18)],
    ['resets 6pm', at(2026, 11, 28, 18, 11), at(2026, 11, 29, 18)],
    ['resets Dec 28, 6pm', at(2026, 11, 28, 18, 0, 5), at(2026, 11, 28, 18)],
    ['resets Dec 27, 11:59pm', at(2026, 11, 28, 0, 0, 10), at(2026, 11, 27, 23, 59)],
    ['resets Jan 1, 12am', at(2026, 11, 31, 23, 0), at(2027, 0, 1)],
    ['resets Jan 1, 12am', at(2027, 0, 1, 0, 0, 5), at(2027, 0, 1)],
    ['try again at Dec 31st, 2026 11:59 PM', at(2027, 0, 1, 0, 0, 10), at(2026, 11, 31, 23, 59)],
  ]), []);
});

test('자정이나 해가 바뀐 바로 뒤에 읽어도 방금 지난 충전 시각으로 본다', () => {
  assert.deepEqual(misread([
    ['try again at 11:59 PM', at(2026, 11, 28, 0, 0, 10), at(2026, 11, 27, 23, 59)],
    ['resets 11:55pm', at(2026, 11, 28, 0, 3), at(2026, 11, 27, 23, 55)],
    ['resets Dec 31, 11:59pm', at(2027, 0, 1, 0, 0, 10), at(2026, 11, 31, 23, 59)],
  ]), []);
});

const folder = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), '허브 시각 ')); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })); return dir; };
const limitText = (time) => { const day = new Date(time); return `You've hit your session limit · resets ${day.getHours() % 12 || 12}:${String(day.getMinutes()).padStart(2, '0')}${day.getHours() < 12 ? 'am' : 'pm'}`; };
// 서버가 꺼진 동안 한도로 끝나 있는 실행 폴더
function ended(dir, { at: endedAt, resets }) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'spec.json'), '{}');
  fs.writeFileSync(path.join(dir, 'out.jsonl'), `${JSON.stringify({ type: 'result', is_error: true, result: limitText(resets) })}\n`);
  fs.writeFileSync(path.join(dir, 'exit.json'), JSON.stringify({ code: 1, at: endedAt }));
}

test('서버가 꺼진 동안 한도로 끝난 실행의 충전 시각은 끝난 때를 기준으로 읽는다', async (t) => {
  const dataDir = folder(t);
  const runner = new Runner({ dataDir, config: {}, port: 1 });
  t.after(() => runner.close());
  const now = Date.now();
  // 이미 충전됨, 거의 하루 전에 충전됨, 아직 충전 전
  const cases = [[now - 3 * HOUR, now - 2 * HOUR], [now - 20 * HOUR, now - 19 * HOUR], [now - HOUR, now + HOUR]];
  const got = await new Promise((resolve) => {
    const seen = [];
    runner.connect({ events() {}, exit: (id, info) => { seen[id - 1] = info.outcome.limit.resetsAt; if (Object.keys(seen).length === cases.length) resolve(seen); } });
    cases.forEach(([endedAt, resets], index) => {
      ended(path.join(dataDir, 'runs', String(index + 1)), { at: endedAt, resets });
      runner.attach({ id: index + 1, provider: 'claude', read_offset: 0 }, { cancelled: false });
    });
  });
  cases.forEach(([, resets], index) => assert.ok(Math.abs(got[index] - resets) < MIN, `${index + 1}: ${((got[index] - resets) / HOUR).toFixed(1)}시간 어긋남`));
});

test('서버가 꺼진 동안 한도로 끝난 기억 정리의 충전 시각도 끝난 때를 기준으로 읽는다', async (t) => {
  const dataDir = folder(t);
  const now = Date.now();
  ended(path.join(dataDir, 'helper', 'tidy-1-1'), { at: now - 3 * HOUR, resets: now - 2 * HOUR });
  const { wait } = await new Runner({ dataDir, config: {}, port: 1 }).once('tidy-1-1', { provider: 'claude', model: 'haiku', effort: null, system: '', prompt: '' }).catch((error) => error);
  assert.ok(Math.abs(wait.resetsAt - (now - 2 * HOUR)) < MIN, `두 시간 전에 충전됐는데 ${((wait.resetsAt - now) / HOUR).toFixed(1)}시간 뒤로 읽음`);
});

test('서버가 꺼진 동안 한도로 끝난 기억 정리는 이미 충전됐으면 새 일을 막지 않고, 아직이면 충전될 때까지만 막는다', async (t) => {
  for (const [resetsIn, wanted] of [[-2 * HOUR, 'running'], [HOUR, 'queued']]) {
    const h = makeHub();
    h.advance(Date.now() - h.hub.now()); // 끝난 때를 진짜 시각으로 적으므로 허브의 시계도 맞춘다
    const agent = h.agent('화면');
    const { id: issue, root } = h.issue();
    h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
    const tidy = h.store.insert('tidies', { agent_id: agent, issue_id: issue, created_at: h.hub.now() });
    const dataDir = folder(t);
    ended(path.join(dataDir, 'helper', `tidy-${tidy}-1`), { at: Date.now() - 3 * HOUR, resets: Date.now() + resetsIn });
    const real = new Runner({ dataDir, config: {}, port: 1 });
    const fake = h.runner.once;
    h.runner.once = (name, spec) => real.once(name, spec);
    await runTidy(h.hub, tidy);
    h.runner.once = fake;
    assert.equal(h.store.get('tidies', tidy).status, 'waiting');
    const { root: fresh } = h.issue('새 일');
    assert.equal(h.status(fresh), wanted, `충전 ${resetsIn / HOUR}시간 뒤`);
    // 정리는 곧바로 되풀이하지 않고 간격을 두고 다시 한다
    h.runner.answers.push('{"rule":[],"fact":[]}');
    h.advance(14 * MIN); await later();
    assert.equal(h.runner.asked.length, 0);
    h.advance(HOUR); await later();
    assert.deepEqual([h.status(fresh), h.runner.asked.length, h.store.get('tidies', tidy).status], ['running', 1, 'same']);
  }
});

// 서버를 껐다 켠다. 꺼진 동안 cuts([배정, 끝난 때, 안내의 충전 시각])의 실행이 한도로 끝나 있었다
function offline(h, ms, cuts) {
  h.hub.paused = true;
  h.advance(ms);
  h.hub.startedAt = h.hub.now();
  h.hub.paused = false;
  for (const [id, endedAt, resetsAt] of cuts) h.end(id, { ...full(resetsAt), endedAt });
  h.advance(0);
}
const runCount = (h) => h.store.one('SELECT count(*) AS n FROM runs').n;

test('서버가 꺼진 동안 충전됐으면 켜자마자 하나만 시험하고, 되면 나머지와 새 일도 같은 대화로 이어진다', async () => {
  const h = makeHub();
  const list = ['가', '나', '다', '라'].map((name) => lead(h, name));
  for (const item of list) say(h, item.id);
  const from = h.hub.now();
  const stopped = list.pop();
  offline(h, 3 * HOUR, list.map((item, n) => [item.id, from + n * MIN, from + HOUR]));
  stop(h.hub, stopped.id); await later();
  const live = () => list.filter((item) => h.live(item.id));
  assert.equal(live().length, 1);
  const { root: fresh } = h.issue('새 일');
  h.advance(10 * SEC);
  assert.deepEqual([live().length, h.status(fresh)], [1, 'queued'], '답이 오기 전에는 하나만 돈다');
  assert.equal(h.store.one("SELECT count(*) AS n FROM messages WHERE text LIKE '%언제 충전되는지는%'").n, 0, '이미 충전된 것을 모른다고 알리지 않는다');
  say(h, live()[0].id);
  for (let n = 0; n < 30; n += 1) h.advance(SEC);
  assert.deepEqual([...statuses(h, list), h.status(fresh)], Array(4).fill('running'));
  for (const item of list) assert.deepEqual([...new Set(h.store.all('SELECT session_id FROM runs WHERE assignment_id = ?', item.id).map((run) => run.session_id))].length, 1);
  assert.equal(h.status(stopped.id), 'cancelled');
});

test('켜자마자 한 시험이 또 막히면 15분 간격으로 하고, 서버를 자주 껐다 켜도 더 자주 하지 않는다', () => {
  const h = makeHub();
  const list = ['가', '나', '다'].map((name) => lead(h, name));
  const from = h.hub.now();
  const resets = from + HOUR;
  offline(h, 2 * HOUR, list.map((item) => [item.id, from + MIN, resets]));
  const before = runCount(h);
  const failLive = () => { for (const id of liveIds(h)) h.end(id, full()); };
  failLive(); // 켜져 있는 동안 또 막힘
  h.advance(14 * MIN);
  assert.equal(runCount(h), before);
  h.advance(2 * MIN);
  assert.equal(runCount(h), before + 1);
  // 1분마다 껐다 켠다. 시험하던 것은 꺼진 동안 같은 안내로 끝나 있다
  let most = 0;
  for (let n = 0; n < 120; n += 1) {
    offline(h, MIN, liveIds(h).map((id) => [id, h.hub.now() + SEC, resets]));
    most = Math.max(most, liveIds(h).length);
  }
  assert.ok(most <= 1);
  const tries = runCount(h) - before - 1;
  assert.ok(tries >= 6 && tries <= 9, `두 시간에 ${tries}번`);
  assert.ok(list.every((item) => h.status(item.id) !== 'failed'));
});

test('충전 시각이 지난 뒤에 끝난 실행은 서버가 꺼져 있었어도 15분을 기다린다', () => {
  const h = makeHub();
  const a = lead(h, '가');
  const from = h.hub.now();
  offline(h, HOUR, [[a.id, from + 5 * SEC, from]]);
  h.advance(14 * MIN);
  assert.equal(h.status(a.id), 'waiting_limit');
  h.advance(2 * MIN);
  assert.equal(h.status(a.id), 'running');
});

test('켜자마자 두 AI 를 시험하는 중에 또 끄거나 그 배정을 멈춰도, AI 마다 하나씩만 돌고 남은 것은 모두 이어진다', async () => {
  for (const how of ['서버만 끔', 'PC 도 끔', '멈춤', '실패']) {
    const h = makeHub();
    const list = [['가'], ['나'], ['다'], ['루', 'gpt-6-luna'], ['솔', 'gpt-6-luna']].map(([name, choice]) => lead(h, name, choice));
    const from = h.hub.now();
    offline(h, 3 * HOUR, list.map((item, n) => [item.id, from + n * MIN, from + HOUR]));
    const tried = () => ['claude', 'codex'].map((provider) => [...h.runner.live.values()].filter(({ run }) => run.provider === provider).map(({ run }) => run.assignment_id));
    const probes = tried();
    assert.deepEqual(probes.map((ids) => ids.length), [1, 1], how);
    const gone = [];
    if (how === '서버만 끔') restart(h, false);
    if (how === 'PC 도 끔') restart(h, true);
    if (how === '멈춤') { for (const id of probes.flat()) { stop(h.hub, id); gone.push(id); } await later(); }
    if (how === '실패') for (const id of probes.flat()) { h.end(id, fatal); gone.push(id); }
    h.advance(16 * MIN);
    assert.deepEqual(tried().map((ids) => ids.length), [1, 1], `${how}: 다음 시험도 하나씩`);
    for (const id of tried().flat()) say(h, id);
    for (let n = 0; n < 30; n += 1) h.advance(SEC);
    for (const { id } of list) assert.equal(h.status(id), !gone.includes(id) ? 'running' : how === '실패' ? 'failed' : 'cancelled', how);
    assert.equal(new Set(liveIds(h)).size, liveIds(h).length, how);
  }
});

test('꺼진 동안 끝난 것이 켜진 뒤 뒤죽박죽 전해지고 그 사이 또 끄고 멈춰도, 두 번 돌거나 영영 자는 배정이 없다', async () => {
  let [late, stops] = [0, 0];
  for (let seed = 1; seed <= 8; seed += 1) {
    const next = random(seed);
    const chance = (p) => next() < p;
    const h = makeHub();
    const now =() => h.hub.now();
    const list = [['가'], ['나'], ['다'], ['오', 'claude-opus'], ['루', 'gpt-6-luna'], ['솔', 'gpt-6-luna']].map(([name, choice]) => lead(h, name, choice));
    const cuts = []; // 막힌 동안. told 는 안내에 적힌 충전 시각(진짜, 모름, 너무 이른 것)
    let mail = []; // 꺼진 동안 끝났지만 아직 전해지지 않은 것
    const stopped = [];
    const cutOf = (run, since, till) => cuts.find((cut) => cut.provider === run.provider && (cut.scope === '*' || /opus/.test(run.model)) && cut.until > since && cut.from <= till);
    const outcome = ({ kind, told, scope }) => (kind === 'limit' ? full(told, scope) : env(kind));
    const deliver = () => { const due = mail.filter((item) => now() >= item.due); mail = mail.filter((item) => now() < item.due); for (const item of due) h.runner.end(item.id, { ...item.info, endedAt: item.at }); };
    const check = () => {
      const ids = liveIds(h);
      assert.equal(new Set(ids).size, ids.length, `씨앗 ${seed}: 한 배정이 두 번 돈다`);
      const talks = [...h.runner.live.values()].filter(({ run }) => h.status(run.assignment_id) === 'running').map(({ run }) => h.store.get('runs', run.id).session_id);
      assert.equal(new Set(talks).size, talks.length, `씨앗 ${seed}: 한 대화를 둘이 잇는다`);
      for (const id of stopped) assert.equal(h.status(id), 'cancelled', `씨앗 ${seed}: 멈춘 것이 되살아난다`);
    };
    const work = () => { for (const { run } of [...h.runner.live.values()]) {
      if (mail.some((item) => item.id === run.id) || h.status(run.assignment_id) !== 'running') continue;
      const cut = cutOf(run, now(), now());
      if (cut) h.end(run.assignment_id, outcome(cut)); else say(h, run.assignment_id);
    } };
    const off = (ms, pc) => {
      const from = now();
      const ended = [...h.runner.live.values()].filter(({ run }) => !mail.some((item) => item.id === run.id)).flatMap(({ run }) => {
        const cut = cutOf(run, from, from + ms);
        const at = cut && Math.max(from, cut.from) + Math.floor(next() * 20 * SEC);
        if (cut && at < Math.min(cut.until, from + ms)) return [{ id: run.id, at, info: outcome(cut) }];
        return pc ? [{ id: run.id, at: from + ms, info: { code: null, lost: true } }] : [];
      });
      late += ended.length;
      h.hub.paused = true;
      h.advance(ms);
      h.hub.startedAt = now();
      mail.push(...ended.map((item) => ({ ...item, due: now() + Math.floor(next() * 4) * SEC })));
      h.hub.paused = false;
      h.store.tx(() => probeNow(h.hub, ENV));
      recoverRuns(h.hub);
      if (chance(0.5)) deliver();
      h.advance(0); check();
    };
    for (let n = 0; n < 150; n += 1) {
      const provider = chance(0.6) ? 'claude' : 'codex';
      if (chance(0.15) && !cuts.some((cut) => cut.provider === provider && cut.until > now())) {
        const from = now() + Math.floor(next() * 5 * MIN);
        const until = from + MIN + Math.floor(next() * 2 * HOUR);
        cuts.push({ provider, from, until, scope: provider === 'claude' && chance(0.3) ? 'opus' : '*', kind: chance(0.2) ? ENV[Math.floor(next() * 3)] : 'limit', told: [until, null, from + Math.floor((until - from) / 2)][Math.floor(next() * 3)] });
      }
      if (chance(0.15)) off(Math.ceil(next() * (chance(0.5) ? 2 * MIN : 3 * HOUR)), chance(0.3));
      if (chance(0.015)) {
        const { id } = list[Math.floor(next() * list.length)];
        if (['running', 'waiting_limit', 'queued'].includes(h.status(id))) { stop(h.hub, id); stopped.push(id); stops += 1; await later(); }
      }
      h.advance(Math.ceil(next() * 30) * SEC); deliver(); h.advance(0); check(); work(); check();
    }
    cuts.length = 0;
    for (let n = 0; n < 90; n += 1) { h.advance(2 * MIN); deliver(); check(); work(); } // 적힌 충전 시각은 길어야 두 시간쯤 뒤다
    assert.deepEqual(statuses(h, list), list.map((item) => (stopped.includes(item.id) ? 'cancelled' : 'running')), `씨앗 ${seed}`);
  }
  assert.ok(late > 80 && stops > 5,`꺼진 동안 끝남 ${late}번, 멈춤 ${stops}번`);
});

// ── 까닭 가려내기 ──
const kindOf = ({ limit, error }) => (limit ? 'limit' : error.kind ?? null);
const claudeSaid = (stderr) => kindOf(claude.outcome({ lines: [], code: 1, stderr, now: 1e12 }));
const codexEnd = async (message) => kindOf(await codex.outcome({ lines: [JSON.stringify({ type: 'turn.failed', error: { message } })], code: 1, stderr: '', now: 1e12 }));

test('까닭을 한 줄로 고르게 바꾼 뒤에도 흔한 환경 탓 안내를 그대로 알아본다', async () => {
  for (const [wanted, text] of [
    ['network', 'API Error: Connection error.'], ['network', 'Unable to connect to API (ECONNRESET)'], ['network', 'getaddrinfo ENOTFOUND api.anthropic.com'], ['network', 'API Error: The socket connection was closed unexpectedly'],
    ['service', 'API Error: 529 Overloaded'], ['service', 'API Error: 503 Service Unavailable: upstream does not exist'], ['login', 'Session expired. Please run /login to sign in again.'],
  ]) assert.equal(claudeSaid(text), wanted, text);
  for (const [wanted, text] of [
    ['network', 'stream disconnected before completion: Transport error: network error: error decoding response body'], ['service', 'unexpected status 502 Bad Gateway: <html>'],
    ['fatal', "The 'x' model is not supported when using Codex with a ChatGPT account."], ['login', 'Your refresh token was already used. Please log out and sign in again.'],
  ]) assert.equal(await codexEnd(text), wanted, text);
});

test('로그인이나 한도라는 말이 앞줄 경고에만 있으면 그 탓으로 보지 않는다', () => {
  const wrong = ["warn: MCP server linear: session expired\nerror: unknown option '--x'", 'MCP server "x": oauth token missing\nError: Invalid settings file', "warn: usage limit reached for plugin\nerror: unknown option '--x'"]
    .filter((text) => claudeSaid(text) !== null).map((text) => `${claudeSaid(text)}: ${text}`);
  assert.deepEqual(wrong, []);
});

const codexSaid = async (stderr) => kindOf(await codex.outcome({ lines: [], code: 1, stderr, now: 1e12 }));

test('Codex 도 앞줄 경고의 로그인·한도라는 말을 까닭으로 보지 않는다', async () => {
  for (const text of ["2026-12-28T01:02:03Z WARN codex_mcp: server linear not logged in\nerror: unexpected argument '--x' found", 'warning: usage limit reached for plugin\nError: invalid config: missing field', 'MCP server "x": 401 Unauthorized\nError: could not start']) assert.equal(await codexSaid(text), null, text);
});

test('앞뒤에 경고나 다른 오류 줄이 붙어도 진짜 한도와 로그인 안내는 실패로 끝내지 않는다', async () => {
  const limit = "You've hit your session limit · resets 6pm";
  const login = 'Not logged in · Please run /login';
  for (const [wanted, text] of [
    ['limit', limit], ['limit', `warn: invalid config in plugin x\n${limit}`], ['limit', `${limit}\nwarn: invalid config in plugin x`], ['limit', `${limit}\nerror: process exited`], ['limit', `Error: ${limit}\n    at x (y.js:1:2)`], ['limit', `${limit}\nAPI Error: 429 too many requests`],
    ['login', login], ['login', `warn: unknown option in settings\n${login}`], ['login', `${login}\nerror: process exited`], ['login', 'error: session expired'], ['login', 'API Error: 401 invalid request · Please run /login'],
  ]) assert.equal(claudeSaid(text), wanted, text);
  for (const text of ['warn: invalid config\nError: Not logged in. Run codex login', 'unexpected status 401 Unauthorized: x does not exist']) assert.equal(await codexSaid(text), 'login', text);
  // Codex 의 한도는 진짜 app-server 에 사용량을 물으므로 글을 고르는 곳만 본다
  for (const text of ['warn: x\nError: You’ve reached your usage limit. Try again at 6:00 PM', 'Error: usage limit reached\nerror: turn failed']) assert.match(verdictOf(text), /usage limit/);
  // 결과로 온 글은 경고가 섞인 stderr 가 아니라 CLI 가 고른 까닭이다
  assert.equal(kindOf(claude.outcome({ lines: [JSON.stringify({ type: 'result', is_error: true, result: `${limit}\nError: invalid request` })], code: 1, stderr: '', now: 1e12 })), 'limit');
});
