// 바뀐 파일을 견주고 모으는 도중에 끊긴 뒤: 서버가 다시 견줘도, 그다음 실행도 앞뒤 내용이 온전한지 본다.
// 멈춘 배정의 프로세스가 아직 살아 있을 때 되돌리기를 막는지도 함께 본다. 토큰을 쓰지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sendMessage, stop } from '../server/core/control.js';
import { applyUndo } from '../server/core/undo.js';
import { Runner } from '../server/runner/runner.js';
import { collectChanges, takeBefore } from '../server/runner/snapshot.js';
import { Blobs } from '../server/store/blobs.js';
import { makeHub, job, done } from './helpers.js';
import { until } from './lab.js';

const SNAPSHOT = new URL('../server/runner/snapshot.js', import.meta.url).href;
const CHILD = `import { collectChanges } from ${JSON.stringify(SNAPSHOT)}; console.log('go'); await collectChanges(JSON.parse(process.argv[1])); console.log('done');`;
const folder = (t, name) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), name)); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })); return dir; };

// 저장소 하나. round 바퀴마다 모든 파일의 내용이 달라진다
function repo(t, files) {
  const base = folder(t, '허브 끊김 ');
  const [cwd, store] = ['repo', 'store'].map((name) => path.join(base, name));
  fs.mkdirSync(cwd);
  spawnSync('git', ['init', '-q'], { cwd });
  const text = (round, n) => `${round} 바퀴 ${n}\r\n${'줄\n'.repeat(round + n)}`;
  const write = (round) => { for (let n = 0; n < files; n += 1) fs.writeFileSync(path.join(cwd, `${n}.txt`), text(round, n)); };
  write(0);
  const blobs = new Blobs(path.join(store, 'blobs'));
  return {
    base, cwd, store, write,
    async begin(name) { const spec = { cwd, dir: path.join(base, 'runs', name), store, projectId: 1 }; fs.mkdirSync(spec.dir, { recursive: true }); return { ...spec, before: await takeBefore(spec) }; },
    check(changes, before, after, what) {
      assert.equal(changes.length, files, what);
      for (const change of changes) {
        const n = Number.parseInt(change.path, 10);
        assert.ok(!change.lost, `${what}: ${change.path} 의 앞 내용을 잃음`);
        assert.deepEqual([change.before, change.after].map((hash) => blobs.read(hash).toString('utf8')), [text(before, n), text(after, n)], `${what}: ${change.path}`);
      }
    },
  };
}

// 모으는 프로세스를 띄우고, moment 가 끝나면 죽인다. 다 모으기 전에 끊었으면 true
async function cut(spec, moment) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD, JSON.stringify(spec)], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  const closed = new Promise((resolve) => { child.once('close', resolve); });
  await new Promise((resolve) => { child.stdout.on('data', (chunk) => { out += chunk; resolve(); }); });
  await moment(() => /done/.test(out));
  child.kill('SIGKILL');
  await closed;
  return !/done/.test(out);
}

// timeout 은 멈춘 것을 가리는 값이다. 여러 일이 함께 돌아 바쁜 PC 에서는 git 을 띄우는 데만 0.5초가 걸려 두 저장소를 함께 돌려도 몇 분이 든다
test('바뀐 것을 모으는 도중 끊겨도 다시 견주면 온전하고, 다음 실행도 온전하다', { timeout: 400_000 }, async (t) => {
  const each = async (waits) => {
    const { begin, write, check } = repo(t, 60);
    let round = 0; let cuts = 0;
    // 함께 도는 다른 실행이 다음 실행의 바탕을 바꾸므로, 끊긴 실행 바로 뒤의 실행이 가장 어긋나기 쉽다
    for (const wait of waits) {
      round += 1;
      const spec = await begin(String(round));
      write(round);
      if (await cut(spec, () => new Promise((resolve) => { setTimeout(resolve, wait); }))) { cuts += 1; check(await collectChanges(spec), round - 1, round, `${wait}ms 에 끊은 뒤 다시 견줌`); }
      const next = await begin(`${round}-next`);
      round += 1;
      write(round);
      check(await collectChanges(next), round - 1, round, `${wait}ms 에 끊은 다음 실행`);
    }
    return cuts;
  };
  const [a, b] = await Promise.all([each([30, 200, 360, 600]), each([120, 280, 450, 800])]);
  t.diagnostic(`여덟 번 가운데 ${a + b}번 도중에 끊음`);
  assert.ok(a + b >= 5);
});

// 시간으로만 끊으면 PC 가 느릴 때 git 이 색인을 잠그기도 전에 끊겨, 잠금이 남는 때를 지나친다
test('git 이 색인을 잠근 순간에 끊겨도 다시 견주면 온전하다', { timeout: 300_000 }, async (t) => {
  const { begin, write, check } = repo(t, 60);
  let left = false;
  let round = 0;
  // 끊기 직전에 git 이 일을 마치면 잠금이 남지 않는다. 남을 때까지 다시 끊는다
  while (!left && round < 8) {
    round += 1;
    const spec = await begin(String(round));
    write(round);
    const lock = path.join(spec.dir, 'after.index.lock');
    await cut(spec, async (isDone) => { while (!fs.existsSync(lock) && !isDone()) await new Promise(setImmediate); });
    left = fs.existsSync(lock);
    check(await collectChanges(spec), round - 1, round, `${round}번째로 끊은 뒤 다시 견줌`);
  }
  t.diagnostic(`${round}번째에 잠금이 ${left ? '남음' : '남지 않음'}`);
  // 리눅스에서는 부모가 죽어도 git 이 살아서 마저 하고 잠금을 푼다
  if (process.platform === 'win32') assert.ok(left, '잠금이 남은 때를 한 번은 보아야 한다');
});

test('서버가 사라진 실행을 마무리할 때: 잠금이 남아도 모두 기록하고, 끝내 못 모으면 까닭을 서버 기록에 남긴다', { timeout: 120_000 }, async (t) => {
  const { base, cwd, store, write, check } = repo(t, 2);
  const dir = (id, name = '') => path.join(base, 'runs', String(id), name);
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  for (const id of [1, 2]) {
    const snapshot = { cwd, store, projectId: 1 };
    fs.mkdirSync(dir(id), { recursive: true });
    const put = (name, value) => fs.writeFileSync(dir(id, name), JSON.stringify(value));
    put('before.json', await takeBefore({ ...snapshot, dir: dir(id) }));
    put('spec.json', { snapshot });
    put('state.json', { relayPid: gone, cliPid: null });
    put('alive', Date.now() - 60_000);
  }
  write(1);
  fs.writeFileSync(dir(1, 'after.index.lock'), '');
  fs.rmSync(dir(2, 'tree.index')); // 견줄 바탕이 없으면 다시 해도 모을 수 없다
  const logged = t.mock.method(console, 'error', () => {});
  const runner = new Runner({ dataDir: base, config: {}, port: 0 });
  t.after(() => runner.close());
  const exits = new Map();
  runner.connect({ events: () => {}, exit: (id, info) => exits.set(id, info) });
  for (const id of [1, 2]) runner.attach({ id, provider: 'claude', read_offset: 0 }, { cancelled: false });
  await until(() => exits.size === 2, '두 실행이 끝남', 90_000);
  check(exits.get(1).changes, 0, 1, '잠금이 남은 실행');
  assert.deepEqual(exits.get(2).changes, []);
  const lines = logged.mock.calls.map((call) => call.arguments.join(' '));
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /실행 #2 의 바뀐 파일을 견주지 못해.*tree\.index/);
});

test('멈춘 배정의 프로세스가 아직 살아 있으면, 그 경로의 되돌리기도 기다리게 한다', (t) => {
  const root = folder(t, '허브 되돌림 ');
  fs.mkdirSync(path.join(root, 'src'));
  const h = makeHub({}, { folder: root });
  h.hub.blobs = new Blobs(path.join(root, '창고'));
  h.agent('화면');
  const { id, root: owner } = h.issue('고쳐 줘');
  h.card(owner, 'L1');
  h.ok(owner, 'delegate', { assignments: [job('화면', ['src'])] }); h.end(owner);
  const first = h.child(owner, '화면');
  const run = h.live(first).run.id;
  h.ok(first, 'report', done()); h.end(first);
  h.ok(owner, 'accept', { id: first });
  fs.writeFileSync(path.join(root, 'src', 'a.txt'), '새것');
  h.store.insert('snapshots', { issue_id: id, assignment_id: first, run_id: run, path: 'src/a.txt', before_hash: h.hub.blobs.put(Buffer.from('원래')), after_hash: h.hub.blobs.put(Buffer.from('새것')), created_at: 1 });
  sendMessage(h.hub, id, { text: '더 해 줘' });
  h.ok(owner, 'delegate', { assignments: [job('화면', ['src'])] }); h.end(owner);
  const second = h.child(owner, '화면');
  assert.throws(() => applyUndo(h.hub, { issueId: id }), /실행 중인 배정/);
  stop(h.hub, second);
  assert.ok(h.live(second), '멈추라고 했지만 프로세스는 아직 살아 있다');
  assert.throws(() => applyUndo(h.hub, { issueId: id }), /실행 중인 배정/, '살아 있는 앞 프로세스가 되돌린 파일을 다시 고칠 수 있다');
  h.end(second, { code: 1 });
  assert.deepEqual(applyUndo(h.hub, { issueId: id }).restored, ['src/a.txt']);
});
