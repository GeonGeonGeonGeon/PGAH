// '헛도는 것 같음' 판정을 따로 확인한다: 정상 작업에는 뜨지 않고, 진짜 헛돌기와 멈춤에는 뜨는지. 앞쪽은 기록만으로, 뒤쪽은 진짜 프로세스와 실행기로 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeHub } from './helpers.js';
import claude from '../server/runner/adapters/claude.js';
import codex from '../server/runner/adapters/codex.js';
import { askDanger, decide } from '../server/core/approvals.js';
import { keepStall } from '../server/core/control.js';
import { Runner } from '../server/runner/runner.js';
import { MEASURE_MS, readProcesses, startedSince, trackWork } from '../server/runner/processes.js';
import { condense } from '../server/shared/condense.js';

const MIN = 60_000;
const WINDOWS = process.platform === 'win32';

// Claude CLI 가 찍는 줄을 어댑터에 지나게 해 한 실행에 기록을 쌓는다
function solo() {
  const h = makeHub();
  const { root } = h.issue();
  let count = 0;
  const feed = (line) => h.events(root, claude.events(JSON.stringify(line)));
  const run = () => h.store.get('runs', h.live(root).run.id);
  const w = {
    h, root, run,
    now: () => h.hub.now(),
    begin(name, input) {
      const id = `call${count += 1}`;
      feed({ type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', id, name, input }] } });
      return (code = 0, text = '') => feed({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: code !== 0, content: code ? `Exit code ${code}\n${text}` : text }] } });
    },
    shell(command, code = 0, text = '') { w.begin('Bash', { command })(code, text); },
    edit(to = `${count}`) { w.begin('Edit', { file_path: 'src/a.js', old_string: 'a', new_string: to })(); },
    // 점검은 5초마다 한다
    stall() { h.advance(6000); return run().stall; },
    // 1분씩 지나며 처음 뜬 때(분). 뜨지 않으면 null
    until(minutes, each = () => {}) { for (let i = 1; i <= minutes; i += 1) { each(i); h.advance(MIN); if (run().stall) return i; } return null; },
  };
  return w;
}

test('검증자의 재현: 고쳐 가며 npm test 를 되풀이하거나, 일하는 npm test 하나를 오래 기다리는 것에는 뜨지 않는다', () => {
  const cycle = solo();
  for (let i = 0; i < 10; i += 1) { cycle.edit(); cycle.shell('npm test', i % 2, i % 2 ? `✖ 시험 ${'가나다라마바사아자차'[i]}` : '통과'); assert.equal(cycle.stall(), null, `${i + 1}번째`); }
  const long = solo();
  long.h.runner.activity = () => ({ activeAt: long.now(), outputAt: long.now() });
  long.begin('Bash', { command: 'npm test' });
  assert.equal(long.until(120), null);
});

test('고친 것이 없으면 뜬다: 되풀이, 거부된 수정, 되돌리기만 되풀이, 두 번 알려 오는 Codex 호출', () => {
  const repeat = solo();
  repeat.edit();
  for (let i = 0; i < 4; i += 1) { assert.equal(repeat.stall(), null, `${i}번`); repeat.shell('npm test'); }
  assert.equal(repeat.stall().kind, 'repeat');

  const swing = solo();
  for (let i = 0; i < 7; i += 1) { swing.edit(i % 2 ? '가' : '나'); swing.shell('npm test'); }
  assert.equal(swing.stall().kind, 'repeat');

  const h = makeHub();
  const { root } = h.issue();
  const feed = (type, item) => h.events(root, codex.events(JSON.stringify({ type, item })));
  const stall = () => { h.advance(6000); return h.store.get('runs', h.live(root).run.id).stall; };
  for (let i = 0; i < 4; i += 1) {
    assert.equal(stall(), null, '시작과 끝을 따로 세면 두 번 만에 뜬다');
    const change = { id: `f${i}`, type: 'file_change', changes: [{ path: 'src/a.js', kind: 'update' }] };
    feed('item.started', change); feed('item.completed', { ...change, status: 'declined' });
    const command = { id: `c${i}`, type: 'command_execution', command: 'npm test' };
    feed('item.started', command); feed('item.completed', { ...command, status: 'completed', exit_code: 0, aggregated_output: '' });
  }
  assert.equal(stall().kind, 'repeat', '거부된 수정은 고친 것이 아니다');
});

test('명령이 여러 개면 하나라도 일하는 동안 뜨지 않고, 결과 기록이 빠진 앞 명령에 매이지 않는다', () => {
  const w = solo();
  const lost = w.now();
  w.begin('Bash', { command: 'npm start' }); // 끝난 기록이 오지 않는다
  w.h.advance(MIN);
  w.shell('ls');
  const since = w.now();
  const first = w.begin('Bash', { command: 'npm test' });
  w.h.advance(MIN);
  w.begin('Bash', { command: 'npm run build' });
  const asked = new Set();
  let work = () => ({ activeAt: w.now(), outputAt: w.now() });
  w.h.runner.activity = (id, at) => { asked.add(at); return work(); };
  assert.equal(w.until(40), null);
  assert.deepEqual([...asked], [since]);
  assert.notEqual(since, lost);
  first();
  const quiet = w.now();
  work = () => ({ activeAt: quiet, outputAt: quiet });
  assert.equal(w.until(30), 10, '남은 명령은 앞의 것이 끝난 때부터 10분을 센다');
  assert.match(w.run().stall.text, /출력도 CPU 사용도 없음: npm run build/);
});

test("'그대로 두기' 를 누른 멈춤은 이어지는 동안 다시 알리지 않고, 다른 까닭이면 알린다", () => {
  const w = solo();
  const at = w.now();
  w.h.runner.activity = () => ({ activeAt: at, outputAt: at });
  const finish = w.begin('Bash', { command: 'npm test' });
  assert.equal(w.until(20), 10);
  keepStall(w.h.hub, w.root);
  w.h.advance(20 * MIN);
  assert.equal(w.run().stall.kept, true);
  finish();
  for (let i = 0; i < 3; i += 1) w.shell('npm test');
  assert.deepEqual([w.stall().kind, w.run().stall.kept], ['repeat', false]);
});

// ── 진짜 프로세스와 실행기 ──

// 실행 폴더와 그 실행이 띄운 프로세스를 만들고 진짜 실행기에 물린다. 시계는 앞으로만 밀어 1분을 기다리지 않게 한다
async function lab(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-stall-'));
  const [real, children, exits, heard] = [Date.now, [], [], []];
  let skew = 0;
  t.mock.method(Date, 'now', () => real() + skew);
  const runner = new Runner({ dataDir: base, config: {}, port: 1 });
  runner.connect({ events: (id, list) => heard.push(...list.map((event) => ({ id, ...event }))), exit: (id, info) => exits.push({ id, info }) });
  t.after(async () => {
    runner.close();
    for (const child of children) child.kill('SIGKILL');
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const x = {
    runner, exits,
    pass(ms) { skew += ms; },
    launch(id, ...codes) {
      const dir = runner.dir(id);
      fs.mkdirSync(dir, { recursive: true });
      const since = Date.now();
      const made = codes.map((code) => { const child = spawn(process.execPath, ['-e', code], { stdio: 'ignore', windowsHide: true, env: { ...process.env, HUB_RUN_DIR: dir } }); children.push(child); return child; });
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ relayPid: process.pid, cliPid: null, upAt: 0 }));
      fs.writeFileSync(path.join(dir, 'alive'), String(real() + 10 ** 9)); // 중계는 살아 있는 것으로 둔다
      return { since, made };
    },
    start(id, ...codes) {
      const item = x.launch(id, ...codes);
      runner.attach({ id, provider: 'claude', read_offset: 0 }, {});
      return { ...item, ask: () => runner.activity(id, item.since) };
    },
    // 허브가 꺼진 사이 CLI 가 적는 것. 훅의 기록은 log 로 준다
    write(id, line, log = null) {
      fs.appendFileSync(path.join(runner.dir(id), 'out.jsonl'), `${JSON.stringify(line)}\n`);
      if (log) fs.appendFileSync(path.join(runner.dir(id), 'hook.jsonl'), `${JSON.stringify({ at: Date.now(), ...log })}\n`);
    },
    // 허브를 다시 켜 읽은 기록
    async back(id) {
      runner.attach({ id, provider: 'claude', read_offset: 0 }, {});
      for (const end = real() + 10_000; !heard.some((event) => event.id === id) && real() < end;) await new Promise((resolve) => { setTimeout(resolve, 50); });
      return heard.filter((event) => event.id === id);
    },
    // 다시 재게 하고 그 답이 올 때까지 기다린다. 점검이 붙들리지 않게 물음은 언제나 곧바로 돌아와야 한다
    async measure(...items) {
      skew += MEASURE_MS;
      const at = Date.now();
      let slowest = 0;
      const ask = (item) => { const from = performance.now(); const value = item.ask(); slowest = Math.max(slowest, performance.now() - from); return value; };
      items.forEach(ask);
      // PC 가 바빠 재는 데 15초를 넘기면 답이 비므로 다시 재게 한다
      let again = real() + 18_000;
      for (const end = real() + 75_000; real() < end; await new Promise((resolve) => { setTimeout(resolve, 50); })) {
        if (real() > again) { skew += MEASURE_MS; again += 18_000; }
        const values = items.map(ask);
        if (values.every((value) => value === null || value?.at >= at || value?.missed)) { assert.ok(slowest < 1000, `물음이 ${slowest}ms 붙들림`); return values; }
      }
      return assert.fail('잰 답이 오지 않음');
    },
    // 재지 못해 모르는 것(null)이 될 때까지. 한 번은 넘어가므로 두 번 재야 한다
    async lost(item, ms = 20_000) {
      for (const end = performance.now() + ms; performance.now() < end; await new Promise((resolve) => { setTimeout(resolve, 200); })) {
        skew += MEASURE_MS;
        const from = performance.now();
        const value = item.ask();
        assert.ok(performance.now() - from < 1000, '물음이 붙들림');
        if (value === null) return;
      }
      assert.fail('재지 못하는데도 모른다고 하지 않음');
    },
  };
  return x;
}
const HUNG = 'setInterval(() => {}, 1000)';
const BUSY = 'for (;;) {}';
const settle = () => new Promise((resolve) => { setTimeout(resolve, 800); });

test('실제 프로세스: 여러 실행이 함께 기다려도 일하는 것과 멈춘 것을 가리고, 명령 여러 개 중 하나가 일하면 일하는 것이다', { timeout: 120_000 }, async (t) => {
  const x = await lab(t);
  const items = [x.start(1, BUSY), x.start(2, HUNG), x.start(3, HUNG, BUSY), x.start(4, HUNG)];
  await settle();
  const first = await x.measure(...items);
  assert.equal(new Set(first.map((value) => value.at)).size, 1, '프로세스는 한 번만 훑는다');
  let last;
  for (let i = 0; i < 5; i += 1) last = await x.measure(...items);
  const quiet = last.map((value) => (value.at - value.activeAt) / MIN);
  assert.deepEqual([quiet[0], quiet[2]], [0, 0], '일하는 것');
  assert.ok(quiet[1] >= 4.9 && quiet[3] >= 4.9, `멈춘 것: ${quiet}`);
});

test('실제 프로세스: 재는 중에 명령이나 실행이 끝나도 오류가 나지 않고, 끝난 명령은 모르는 것이 된다', { timeout: 120_000 }, async (t) => {
  const x = await lab(t);
  const errors = [];
  const note = (error) => errors.push(error);
  process.on('unhandledRejection', note);
  t.after(() => process.off('unhandledRejection', note));
  const [command, run] = [x.start(1, HUNG), x.start(2, HUNG)];
  await settle();
  await x.measure(command, run);
  x.pass(MEASURE_MS);
  command.ask(); run.ask(); // 재기 시작
  command.made[0].kill('SIGKILL');
  fs.writeFileSync(path.join(x.runner.dir(2), 'exit.json'), JSON.stringify({ code: 0, stopped: true, at: Date.now() }));
  for (const end = performance.now() + 20_000; !x.exits.length && performance.now() < end;) await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.deepEqual(x.exits.map((item) => item.id), [2]);
  assert.equal(run.ask(), null, '끝난 실행은 재지 않는다');
  await x.lost(command);
  assert.deepEqual(errors, []);
});

test('실제 프로세스: 재는 도구가 없거나 답하지 않아도 점검은 붙들리지 않고, 되살아나면 다시 잰다', { skip: !WINDOWS && 'PowerShell 로 재는 것은 윈도우뿐이다', timeout: 180_000 }, async (t) => {
  const x = await lab(t);
  const item = x.start(1, HUNG);
  await settle();
  const PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  const empty = path.join(x.runner.dataDir, 'empty');
  fs.mkdirSync(empty);
  process.env.PATH = empty;
  await x.lost(item);
  process.env.PATH = PATH;
  let [value] = await x.measure(item);
  for (const end = performance.now() + 60_000; value === null && performance.now() < end;) { await settle(); [value] = await x.measure(item); }
  assert.ok(value.activeAt, '되살아나면 다시 잰다');
  // 이름만 PowerShell 이고 입력을 기다리며 영영 답하지 않는 것
  fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'), path.join(empty, 'powershell.exe'));
  const silent = path.join(empty, 'powershell.exe');
  process.env.PATH = empty;
  try { await x.lost(item, 60_000); } finally {
    process.env.PATH = PATH;
    // 마지막으로 띄운 것이 시간 제한에 끊길 때까지는 파일이 잠겨 폴더를 지울 수 없다
    for (const end = performance.now() + 30_000; fs.existsSync(silent) && performance.now() < end; await settle()) try { fs.rmSync(silent); } catch { /* 아직 도는 중 */ }
  }
});

test('실제 프로세스: 재는 표에 이 프로세스가 있고 허브 자신의 것은 다른 실행의 것으로 잡히지 않는다', { timeout: 120_000 }, async () => {
  let list = [];
  for (let i = 0; i < 5 && !list.length; i += 1) list = await readProcesses(); // PC 가 바쁘면 빈 답이 온다
  assert.ok(list.some((item) => item.pid === process.pid && item.cpu > 0));
  assert.deepEqual(startedSince(list, { root: null, dir: path.join(os.tmpdir(), 'pgah-없는-실행'), since: 0 }), []);
});

const called = (id, command) => ({ type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
const answered = (id) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content: '' }] } });

test('실제 프로세스: 허브가 꺼진 사이 시작한 명령도 시작한 때를 알아, 일하는 것과 멈춘 것을 가린다', { timeout: 120_000 }, async (t) => {
  const x = await lab(t);
  const codes = { 1: BUSY, 2: HUNG };
  const began = Object.entries(codes).map(([id, code]) => { x.launch(id, code); x.write(id, called('a', 'npm test')); return Date.now(); });
  await new Promise((resolve) => { setTimeout(resolve, 5000); }); // 허브가 읽은 때로 적으면 먼저 태어난 프로세스를 찾지 못한다
  const items = [];
  for (const [index, id] of Object.keys(codes).entries()) {
    const [event] = await x.back(id);
    assert.ok(Math.abs(event.at - began[index]) < 1000, `적힌 때와 ${event.at - began[index]}ms 다름`);
    items.push({ ask: () => x.runner.activity(id, event.at) });
  }
  let last;
  for (let i = 0; i < 6; i += 1) last = await x.measure(...items);
  assert.ok(last.every(Boolean), '두 명령을 모두 찾는다');
  const quiet = last.map((value) => (value.at - value.activeAt) / MIN);
  assert.equal(quiet[0], 0, '일하는 것');
  assert.ok(quiet[1] >= 4.9, `멈춘 것: ${quiet}`);
});

test('허브가 꺼진 사이 여러 명령이 시작했으면 훅이 적은 때로 저마다의 시작을 안다', async (t) => {
  const x = await lab(t);
  x.launch(1);
  const wait = () => new Promise((resolve) => { setTimeout(resolve, 700); });
  const began = [];
  for (const id of ['a', 'b']) { began.push(Date.now()); x.write(1, called(id, `node ${id}.js`), { event: 'PreToolUse', tool: 'Bash' }); await wait(); }
  x.write(1, answered('b'), { event: 'PostToolUse', tool: 'Bash' });
  const wrote = Date.now();
  await wait();
  const [a, b, result] = await x.back(1);
  for (const [event, at] of [[a, began[0]], [b, began[1]], [result, wrote]]) assert.ok(Math.abs(event.at - at) < 400, `${event.callId}: ${event.at - at}ms 다름`);
});

test('PC 가 바빠 프로세스를 읽지 못한 것은 명령이 없는 것과 다르다: 앞에 잰 것을 두고, 오래 이어질 때만 모른다고 한다', () => {
  const list = [{ pid: 7, born: 1000, cpu: 900, out: 10 }];
  const work = trackWork(undefined, list, { now: 10 * MIN, since: 0 });
  let next = work;
  for (const minute of [11, 12, 13]) { next = trackWork(next, null, { now: minute * MIN, since: 0 }); assert.deepEqual([next.at, next.activeAt], [work.at, work.activeAt], `${minute}분`); }
  assert.deepEqual([trackWork(next, [], { now: 13 * MIN, since: 0 }).activeAt, trackWork(next, null, { now: 25 * MIN, since: 0 })], [work.activeAt, null]);
  assert.equal(trackWork(trackWork(undefined, null, { now: 0, since: 0 }), null, { now: MIN, since: 0 }), null, '한 번도 재지 못했으면 두 번 만에 모른다고 한다');
});

test('실제 프로세스: 재는 도구가 잇따라 답하지 못해도 일하던 명령을 곧바로 모르는 것으로 돌리지 않는다', { skip: !WINDOWS && 'PowerShell 로 재는 것은 윈도우뿐이다', timeout: 120_000 }, async (t) => {
  const x = await lab(t);
  const item = x.start(1, BUSY);
  await settle();
  await x.measure(item);
  const PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  process.env.PATH = x.runner.dataDir;
  for (let i = 0; i < 4; i += 1) { x.pass(MEASURE_MS); item.ask(); await settle(); assert.notEqual(item.ask(), null, `${i + 1}번째`); }
  process.env.PATH = PATH;
});

test('일하던 명령을 재지 못하게 되면 일하는 것을 마지막으로 본 때부터 25분을 센다', () => {
  const w = solo();
  let work = () => ({ at: w.now(), activeAt: w.now(), outputAt: w.now() });
  w.h.runner.activity = () => work();
  w.begin('Bash', { command: 'npm test' });
  assert.equal(w.until(40), null);
  work = () => undefined;
  assert.equal(w.until(9), null, '아직 모르는 동안');
  work = () => null;
  assert.equal(w.until(40), 16);
  assert.match(w.run().stall.text, /^명령이 65분째 도는 중: npm test$/);
});

test('조용한 시간은 마지막으로 잰 때까지만 센다', () => {
  const w = solo();
  const at = w.now();
  w.h.runner.activity = () => ({ at: at + 14 * MIN, activeAt: at + 11 * MIN, outputAt: at + 11 * MIN });
  w.begin('Bash', { command: 'npm test' });
  assert.equal(w.until(30), null);
});

test('재지 못하는 PC 에서도 같은 명령이 전에 걸린 시간의 1.5배까지는 기다린다', () => {
  const w = solo();
  w.h.runner.activity = () => null;
  const finish = w.begin('Bash', { command: 'npm test' });
  assert.equal(w.until(40), 25, '처음에는 얼마나 걸릴지 모른다');
  for (let i = 25; i < 40; i += 1) w.h.advance(MIN);
  finish(0, '통과');
  w.edit();
  w.begin('Bash', { command: 'npm test' });
  assert.equal(w.until(120), 60);
});

// ── 전에 찾은 문제(다시 생기지 않는지) ──

const passing = (count) => Array.from({ length: count }, (_, i) => `✔ 늘 통과하는 시험 ${i} 이 잘 된다 (${i}.12ms)`).join('\n');
const FAILURES = {
  'node --test, 통과한 시험 90개': (name) => `${passing(90)}\n✖ ${name} (3ms)\n  값이 다름`,
  'node --test, 허브가 줄인 긴 출력': (name) => condense(`${passing(300)}\n✖ ${name} (3ms)\n  값이 다름`, { file: '/x/1.txt' }),
  'jest(✕ 와 ● 로 적는다)': (name) => `FAIL src/calc.test.js\n  calc\n${passing(10)}\n    ✕ ${name} (2 ms)\n\n  ● calc › ${name}\n\n    expect(received).toBe(expected)\n\n    Expected: 3\n    Received: 4`,
  'mocha(숫자만 다른 까닭)': (name) => `${passing(15)}\n    1) ${name}\n\n  15 passing\n  1 failing\n\n  1) calc ${name}:\n      AssertionError: expected ${name.length} to equal 9`,
};
for (const [title, text] of Object.entries(FAILURES)) {
  test(`고칠 때마다 다른 시험이 실패하면 같은 오류가 아니다: ${title}`, () => {
    const w = solo();
    for (const name of ['더하기', '빼기', '곱하기', '나누기']) { w.edit(); w.shell('npm test', 1, text(name)); assert.equal(w.stall()?.text ?? null, null, name); }
    const numbered = solo();
    for (const name of ['시험 1', '시험 2', '시험 3', '시험 4']) { numbered.edit(); numbered.shell('npm test', 1, text(name)); assert.equal(numbered.stall()?.text ?? null, null, name); }
  });
  test(`고쳐도 같은 시험이 계속 실패하면 같은 오류다: ${title}`, () => {
    const w = solo();
    for (let i = 0; i < 3; i += 1) { assert.equal(w.stall(), null, `${i}번`); w.edit(); w.shell('npm test', 1, text('더하기').replaceAll(/\((\d+)(\.\d+)? ?ms\)/g, () => `(${10 ** i + i / 7}ms)`)); }
    assert.equal(w.stall().kind, 'error');
  });
}

test('같은 실패는 파일을 돌린 순서와 걸린 시간이 달라도 같은 오류이고, 알아볼 수 없는 글은 전체가 같아야 같은 오류다', () => {
  const file = (name, time) => `FAIL src/${name}.test.js${time}\n  ${name}\n    ✓ 통과 (2 ms)\n    ✕ 더하기${time && ' (5 ms)'}\n\n  ● ${name} › 더하기\n\n    Expected: 3\n    Received: 4\n`;
  const jest = solo();
  for (const names of [['a', 'b'], ['b', 'a'], ['a', 'b']]) { jest.edit(); jest.shell('npm test', 1, `${names.map((name, i) => file(name, i ? '' : ' (3.2 s)')).join('\n')}\nTime: ${names[0].charCodeAt(0) / 7} s`); }
  assert.equal(jest.stall().kind, 'error');

  const long = (last) => `${'늘 같은 줄\n'.repeat(500)}${last}`;
  const [same, other] = [solo(), solo()];
  for (const name of ['가', '나', '다']) { same.edit(); same.shell('make', 1, long('가')); other.edit(); other.shell('make', 1, long(name)); }
  assert.deepEqual([same.stall()?.kind, other.stall()], ['error', null]);
});

test('허브가 꺼졌거나 PC 가 잠든 시간은 그 명령이 걸린 시간으로 치지 않는다', () => {
  for (const hours of [14, 1]) {
    const w = solo();
    const finish = w.begin('Bash', { command: 'npm test' });
    w.h.advance(hours * 60 * MIN); // 결과는 허브가 다시 켜져 읽은 때로 적힌다
    finish(0, '통과');
    w.edit();
    w.begin('Bash', { command: 'npm test' });
    const at = w.now();
    w.h.runner.activity = () => ({ activeAt: at, outputAt: at });
    assert.ok((w.until(24 * 60) ?? Infinity) <= 60, `${hours}시간`);
  }
  // 앞 버전이 남긴 기록에는 표시가 없다
  const old = solo();
  const end = old.begin('Bash', { command: 'npm test' });
  old.h.advance(14 * 60 * MIN);
  end(0, '통과');
  old.h.store.run("UPDATE events SET data_json = json_remove(data_json, '$.gap')");
  old.edit();
  old.begin('Bash', { command: 'npm test' });
  const from = old.now();
  old.h.runner.activity = () => ({ activeAt: from, outputAt: from });
  assert.equal(old.until(60), 10);
});

test('위험 명령을 늦게 허락해도 허락 전 시간은 조용한 시간으로 세지 않는다', () => {
  const w = solo();
  w.begin('Bash', { command: 'npm i -g x' });
  const id = askDanger(w.h.hub, w.run(), { command: 'npm i -g x', reason: '전역 설치' });
  w.h.advance(50 * MIN);
  decide(w.h.hub, id, { approve: true });
  let work;
  w.h.runner.activity = (run, since) => (work = trackWork(work, [{ pid: 1, born: 0, cpu: w.now(), out: 0 }], { now: w.now(), since }));
  assert.equal(w.until(40), null);
});

test('PC 가 잠들었다 깨어난 직후, 새로 재기 전의 낡은 값으로 알리지 않는다', { timeout: 120_000 }, async (t) => {
  const x = await lab(t);
  const item = x.start(1, BUSY);
  await settle();
  await x.measure(item);
  x.pass(8 * 60 * MIN);
  const value = item.ask();
  assert.ok(value === undefined || Date.now() - value.activeAt < 5 * MIN, '낡은 값을 그대로 준다');
});

test("허브를 다시 켜도 '그대로 두기' 를 누른 멈춤은 다시 알리지 않는다", () => {
  const w = solo();
  const at = w.now();
  let work = { activeAt: at, outputAt: at };
  w.h.runner.activity = () => work;
  w.begin('Bash', { command: 'npm test' });
  w.until(16);
  keepStall(w.h.hub, w.root);
  work = undefined; // 다시 켜서 재는 중
  w.h.advance(6000);
  work = { activeAt: w.now(), outputAt: at };
  w.h.advance(10 * MIN);
  assert.equal(w.run().stall?.kept, true);
  // 그 명령이 끝나고 다른 명령이 멈추면 새로 알린다
  w.begin('Bash', { command: 'ls' })();
  w.stall();
  const next = w.now();
  work = { activeAt: next, outputAt: next };
  w.begin('Bash', { command: 'npm run build' });
  assert.equal(w.until(30), 10);
  assert.equal(w.run().stall.kept, false);
});

test('셸로 파일을 옮기거나 지워 가며 같은 시험을 다시 돌리는 것도 고친 것이다', () => {
  const w = solo();
  for (const name of ['a', 'b', 'c', 'd']) { w.shell(`mv src/${name}.js lib/${name}.js`); w.shell('npm test'); }
  assert.equal(w.stall(), null);
  const removing = solo();
  for (const name of ['a', 'b', 'c', 'd']) { removing.shell(`rm src/${name}.js`); removing.shell('npm test'); assert.equal(removing.stall(), null); }
});

test('셸 명령이 끼어도 바꾼 것이 없으면 되풀이다: 똑같은 준비, 실패한 옮기기, 보기만 하는 명령, 프로젝트 밖', () => {
  for (const [title, command, code] of [['준비', () => 'rm -rf dist'], ['실패', (name) => `mv src/${name}.js lib/`, 1], ['보기', (name) => `cat src/${name}.js`], ['밖', (name) => `rm /tmp/${name}.txt`]]) {
    const w = solo();
    for (const name of ['a', 'b', 'c', 'd']) { assert.equal(w.stall(), null, title); w.shell(command(name), code, code && `${name} 없음`); w.shell('npm test'); }
    assert.equal(w.stall()?.kind, 'repeat', title);
  }
  const once = solo();
  for (let i = 0; i < 4; i += 1) once.shell('rm -rf dist && npm test');
  assert.equal(once.stall().kind, 'repeat', '준비와 시험을 한 줄에 적어도 4번이다');
});
