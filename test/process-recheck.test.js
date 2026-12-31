// 고친 것을 어려운 상황에서 다시 본다: 한꺼번에 끝난 뒤의 되돌리기, 멈춘 직후 서버나 PC 가 꺼짐, 중계만 죽음, 멈출 때 옆의 것, 막힌 PowerShell, 중계가 죽은 뒤 남은 명령.
// 진짜 서버·중계를 띄우고 CLI 만 대본이라 토큰을 쓰지 않는다. 끝내는 프로세스는 이 시험이 띄운 것뿐이다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { alive, endLeft } from '../server/runner/processes.js';
import { makeLab, sleep, until } from './lab.js';

const execFileAsync = promisify(execFile);

// 오너: '일 <경로> …' 의 경로마다 배정 하나씩 맡긴다. 담당은 편집 도구로 same.txt 를 고쳐 자리를 받고(막히면 턴을 끝낸다) base/go 를 기다린다.
// base/edit 가 있으면 대신 파일들을 훅을 거치지 않고(스크립트처럼) 고친다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const has = (name) => fs.existsSync(path.join(base, name));
const log = (value) => fs.appendFileSync(path.join(base, 'log.jsonl'), JSON.stringify({ at: Date.now(), ...value }) + '\\n');
export async function owner(api) {
  const reports = [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
  for (const id of reports) await api.tool('accept', { id });
  const word = /\\[사용자 · M\\d+\\]\\n일 ([^\\n]+)/.exec(api.prompt)?.[1];
  if (word && !/\\[하위 배정\\]/.test(api.prompt)) {
    await api.tool('save_issue', { title: word, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    await api.tool('delegate', { assignments: word.split(' ').map((at) => ({ to: '화면', goal: '고친다 ' + at, rules: ['R1'], paths: [at], readOnly: false, checks: [] })) });
    return;
  }
  if ((await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' })).isError) api.say('기다립니다');
}
export async function lead(api) {
  // 이어진 턴에는 앞서 받은 배정을 대화가 기억한다
  const memory = path.join(base, 'talk-' + api.session);
  const given = /목표: /.test(api.prompt) ? api.prompt : fs.readFileSync(memory, 'utf8');
  fs.writeFileSync(memory, given);
  const at = /목표: 고친다 (\\S+)/.exec(given)?.[1];
  const issue = /배정 #(\\d+)/.exec(given)?.[1];
  if (!has('edit') && (await api.edit(at + '/same.txt', issue)).isError) return;
  if (has('children')) {
    // 자식과 손자를 띄운다. 멈추면 함께 사라져야 한다
    const wait = 'setInterval(() => {}, 1000)';
    const inner = "require('child_process').spawn(process.execPath, ['-e', " + JSON.stringify("require('fs').appendFileSync(" + JSON.stringify(path.join(base, 'pids')) + ", '" + at + " ' + process.pid + '\\\\n'); " + wait) + "], { windowsHide: true, stdio: 'ignore' }); " + wait;
    const child = spawn(process.execPath, ['-e', inner], { windowsHide: true, stdio: 'ignore' });
    fs.appendFileSync(path.join(base, 'pids'), at + ' ' + child.pid + '\\n' + at + ' ' + process.pid + '\\n');
  }
  log({ on: 'start', at_: at, who: issue });
  if (has('shell')) {
    // 파일을 되풀이해 고치는 스크립트. Git Bash 는 이런 스크립트의 bash 에 환경변수를 넘기지 않는다
    fs.rmSync(path.join(base, 'shell'));
    fs.writeFileSync(path.join(base, 'loop.sh'), 'for i in $(seq 1 1500); do echo 옛 명령 > "' + at + '/same.txt"; echo $i >> "$1"; sleep 0.1; done');
    await api.shell('bash "' + path.join(base, 'loop.sh').replaceAll('\\\\', '/') + '" "' + path.join(base, 'beats').replaceAll('\\\\', '/') + '"; true');
  }
  if (has('edit')) {
    fs.writeFileSync(path.join(at, 'old.txt'), '바뀜 ' + at + '\\n');
    fs.rmSync(path.join(at, 'gone.txt'));
    fs.writeFileSync(path.join(at, 'new.txt'), '새것 ' + at);
  }
  log({ on: 'ready', at_: at, who: issue });
  while (!has('go')) { if (has('busy')) log({ on: 'write', at_: at, who: issue }); await api.sleep(20); }
  log({ on: 'end', at_: at, who: issue });
  await api.tool('report', { result: 'done', summary: at + ' 끝', changedFiles: [], checks: [], unverified: [] });
}`;

async function start(t, options = {}) {
  const lab = await makeLab(t, { script: SCRIPT, ...options });
  await lab.setup();
  const x = {
    lab,
    log: () => { try { return fs.readFileSync(path.join(lab.base, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; } },
    put: (name) => fs.writeFileSync(path.join(lab.base, name), ''),
    leads: () => lab.db("SELECT id, issue_id, status, hold FROM assignments WHERE role = 'lead' ORDER BY id"),
    run: (id) => lab.db('SELECT * FROM runs WHERE assignment_id = ? ORDER BY id DESC', id)[0],
    dir: (runId, name = '') => path.join(lab.data, 'runs', String(runId), name),
    state: (runId) => JSON.parse(fs.readFileSync(x.dir(runId, 'state.json'), 'utf8')),
  };
  return x;
}
// 앞 배정이 일하는 중이고 같은 파일을 고치려는 뒤 배정이 다른 문제에서 줄을 선 상태
async function queued(t, options) {
  const x = await start(t, options);
  const { lab, log, leads, put } = x;
  await lab.ask('일 src/a');
  await until(() => log().some((item) => item.on === 'ready'), '앞 배정이 일함');
  await lab.ask('일 src/a');
  await until(() => leads()[1]?.hold === 'paths', '뒤 배정이 줄을 섬');
  put('busy');
  await sleep(200);
  const [first, second] = leads();
  return { ...x, first, second, old: x.run(first.id) };
}
const lastOf = (x, id) => x.log().findLast((item) => Number(item.who) === id).at;
const firstOf = (x, id) => x.log().find((item) => Number(item.who) === id)?.at;
// 뒤 배정이 시작했고, 그 뒤로 앞 배정은 아무것도 하지 않았다
async function takesOver(t, x, ms) {
  const from = Date.now();
  await until(() => firstOf(x, x.second.id), '뒤 배정이 시작', ms);
  t.diagnostic(`멈춘 뒤 ${Date.now() - from}ms 만에 뒤 배정이 시작`);
  await sleep(1000);
  assert.ok(lastOf(x, x.first.id) < x.run(x.second.id).started_at, '앞 배정이 뒤 배정과 함께 일했다');
  x.put('go');
  await until(() => x.leads()[1].status === 'accepted', '뒤 배정이 끝남');
  assert.equal(x.leads()[0].status, 'cancelled');
}

// 담당이 셸로 파일을 계속 고치는 명령을 돌리는 동안 중계만 죽은 상태. 윈도우에서는 CLI 도 함께 끝나고 그 명령만 남는다
async function orphaned(t, { stop, env, config }) {
  const x = await start(t, { env, config });
  const { lab, leads, put } = x;
  put('shell');
  x.beats = () => { try { return fs.statSync(path.join(lab.base, 'beats')).size; } catch { return 0; } };
  await lab.ask('일 src/a');
  await until(() => x.beats(), '명령이 파일을 고치기 시작');
  if (stop) { await lab.ask('일 src/a'); await until(() => leads()[1]?.hold === 'paths', '뒤 배정이 줄을 섬'); }
  const [first, second] = leads();
  const old = x.run(first.id);
  // 이름의 앞부분만 같은 다른 실행의 명령. 끝내면 안 된다
  const near = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, HUB_RUN_DIR: `${x.dir(old.id)}0` } });
  t.after(() => near.kill());
  const last = lab.db('SELECT max(id) AS id FROM runs')[0].id; // 뒤 배정은 파일이 막힐 때까지 먼저 한 번 돈다
  x.next = () => lab.db('SELECT * FROM runs WHERE id > ? AND assignment_id = ? ORDER BY id', last, (second ?? first).id)[0];
  const { relayPid, cliPid } = x.state(old.id);
  process.kill(relayPid);
  await until(() => !alive(cliPid), 'CLI 가 중계와 함께 끝남');
  const before = x.beats();
  await until(() => x.beats() > before, '중계가 죽어도 명령은 남아 파일을 고침', 15_000);
  if (stop) await lab.api(`/api/assignments/${first.id}/stop`, {});
  // 다음 실행이 시작한 때부터는 옛 명령이 아무것도 쓰지 않고, 고친 것이 그대로다
  x.nextIsSafe = async (ms) => {
    const next = await until(x.next, '다음 실행이 시작', ms);
    const written = x.beats();
    assert.ok(fs.statSync(path.join(lab.base, 'beats')).mtimeMs <= next.started_at, '옛 명령이 다음 실행과 함께 파일을 고쳤다');
    await until(() => x.log().filter((item) => item.on === 'ready').length, '다음 실행이 파일을 고침');
    await sleep(1000);
    assert.equal(x.beats(), written);
    assert.equal(lab.read('src/a/same.txt').toString(), String((second ?? first).id));
    assert.ok(alive(near.pid), '다른 실행의 명령은 그대로다');
    put('go');
    await until(() => leads().at(-1).status === 'accepted', '다음 실행이 끝남');
  };
  return x;
}

// queued 와 같되, 서버가 찾는 powershell.exe 가 곧바로 실패하거나 오래 답하지 않는 프로그램이다
async function withoutPowershell(t, body, begin = (env) => queued(t, { env })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '허브 가짜 '));
  const file = path.join(dir, 'powershell.exe');
  const powershell = (text) => execFileAsync('powershell.exe', ['-NoProfile', '-Command', text], { windowsHide: true }); // 함께 도는 시험이 시각을 놓치지 않게 멈춰 세우지 않는다
  await powershell(`Add-Type -TypeDefinition 'public static class P { public static int Main() { ${body} } }' -OutputAssembly '${file}' -OutputType ConsoleApplication`);
  const key = Object.keys(process.env).find((name) => name.toLowerCase() === 'path');
  const x = await begin({ [key]: `${dir}${path.delimiter}${process.env[key]}` });
  x.answer = () => fs.renameSync(file, path.join(dir, '치움.exe')); // 이제부터 진짜 powershell.exe 가 답한다
  // 서버를 끈 뒤에 지운다. 정리 하나가 실패하면 그 뒤에 등록한 정리는 돌지 않아 서버가 남는다
  t.after(async () => {
    await powershell(`Get-Process | Where-Object Path -like '${dir}\\*' | Stop-Process -Force`);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return x;
}

// timeout 은 걸려 멈춘 시험을 끊는 것이다. 늦은 것은 안의 until 이 저마다의 한도로 잡는다. 다른 시험이 함께 돌아 PC 가 바쁘면 90초로는 모자랐다
describe('고친 것 다시 보기 · 진짜 서버', { concurrency: 4 }, () => {
  test('담당 넷이 한꺼번에 끝나도 바뀐 파일이 모두 남고, 되돌리기와 그 취소가 한 글자도 다르지 않다', { timeout: 120_000 }, async (t) => {
    const parts = ['src/a', 'src/b', 'src/c', 'src/d'];
    const files = Object.fromEntries(parts.flatMap((at) => [[`${at}/old.txt`, `원본 ${at}\r\n둘째 줄\r\n`], [`${at}/gone.txt`, `지울 것 ${at}\n`]]));
    const x = await start(t, { files });
    const { lab, put, log } = x;
    put('edit');
    const id = await lab.ask(`일 ${parts.join(' ')}`);
    await until(() => log().filter((item) => item.on === 'ready').length === 4, '넷이 함께 돈다');
    put('go');
    await lab.waitFor(id, '오너', 'reported', 60_000);
    const names = parts.flatMap((at) => ['gone', 'new', 'old'].map((name) => `${at}/${name}.txt`));
    assert.deepEqual((await lab.api(`/api/issues/${id}/changes`)).files.map((file) => file.path).sort(), names);
    const now = () => Object.fromEntries(names.map((name) => [name, lab.read(name)?.toString() ?? null]));
    const changed = now();
    const undo = await lab.api('/api/undo', { issueId: id });
    assert.deepEqual(undo.lost, []);
    assert.deepEqual(now(), Object.fromEntries(names.map((name) => [name, files[name] ?? null])));
    await lab.api(`/api/undo/${undo.id}/revert`, {});
    assert.deepEqual(now(), changed);
    // 남는 임시 폴더
    const left = lab.db('SELECT id FROM runs').flatMap((run) => fs.readdirSync(x.dir(run.id)).filter((name) => /^objects$|\.index$|\.tmp$/.test(name)).map((name) => `${run.id}/${name}`));
    assert.deepEqual(left, []);
    assert.deepEqual(fs.readdirSync(path.join(lab.data, 'snapshots'), { recursive: true }).filter((name) => /tmp/.test(name)), []);
    assert.equal(lab.stderr, '');
  });

  test('멈춘 직후 서버를 껐다 켜도 앞 프로세스가 끝난 뒤 뒤의 배정이 시작한다', { timeout: 180_000 }, async (t) => {
    const x = await queued(t);
    await x.lab.api(`/api/assignments/${x.first.id}/stop`, {});
    await x.lab.down();
    await x.lab.up();
    await takesOver(t, x, 40_000);
  });

  test('멈춘 직후 PC 가 꺼져 모두 사라져도 자리가 풀려 뒤의 배정이 시작한다', { timeout: 180_000 }, async (t) => {
    const x = await queued(t);
    const { relayPid, cliPid } = x.state(x.old.id);
    process.kill(relayPid); // 중계가 끝을 적지 못하게 먼저 끝낸다
    await x.lab.api(`/api/assignments/${x.first.id}/stop`, {});
    await x.lab.down();
    try { process.kill(cliPid); } catch { /* 윈도우에서는 중계와 함께 이미 끝났다 */ }
    assert.ok(!fs.existsSync(x.dir(x.old.id, 'exit.json')));
    await x.lab.up();
    await takesOver(t, x, 90_000);
  });

  // 윈도우에서는 node 가 띄운 자식이 부모와 함께 끝나(작업 개체) CLI 만 남지 않는다. 리눅스에서는 따로 산다
  test('중계가 죽은 뒤 멈춰도, CLI 가 없어진 뒤에 자리가 풀린다', { timeout: 180_000 }, async (t) => {
    const x = await queued(t);
    const { relayPid, cliPid } = x.state(x.old.id);
    process.kill(relayPid);
    await sleep(300);
    assert.equal(alive(cliPid), process.platform !== 'win32', 'CLI 가 중계와 함께 끝나는지');
    await x.lab.api(`/api/assignments/${x.first.id}/stop`, {});
    await takesOver(t, x, 90_000);
    assert.ok(!alive(cliPid));
  });

  test('하나를 멈추면 그 아래 손자까지 사라지고, 다른 배정·서버·상관없는 프로세스는 그대로다', { timeout: 180_000 }, async (t) => {
    const x = await start(t);
    const { lab, log, put, leads } = x;
    put('children');
    const stranger = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' });
    t.after(() => stranger.kill());
    await lab.ask('일 src/a');
    await lab.ask('일 src/b');
    const pids = (at) => { try { return fs.readFileSync(path.join(lab.base, 'pids'), 'utf8').trim().split('\n').filter((line) => line.startsWith(`${at} `)).map((line) => Number(line.split(' ')[1])); } catch { return []; } };
    await until(() => pids('src/a').length === 3 && pids('src/b').length === 3 && log().filter((item) => item.on === 'ready').length === 2, '둘 다 손자까지 띄움');
    t.after(() => { for (const pid of [...pids('src/a'), ...pids('src/b')]) try { process.kill(pid); } catch { /* 이미 끝남 */ } });
    const [a, b] = leads();
    const [stopped, other] = log().find((item) => item.at_ === 'src/a').who === String(a.id) ? [a, b] : [b, a];
    await lab.api(`/api/assignments/${stopped.id}/stop`, {});
    await until(() => x.run(stopped.id).ended_at, '멈춘 실행이 끝남');
    assert.deepEqual(pids('src/a').map(alive), [false, false, false], '끝났다고 적혔을 때 손자까지 없다');
    await sleep(1000);
    assert.deepEqual(pids('src/b').map(alive), [true, true, true]);
    assert.ok(alive(stranger.pid));
    assert.ok((await fetch(`${lab.url}/health`)).ok);
    assert.equal(x.run(other.id).ended_at, null);
    assert.ok(alive(x.state(x.run(other.id).id).relayPid));
  });

  const POWERSHELL = { skip: process.platform !== 'win32' && '윈도우 전용: 멈출 때 PowerShell 과 taskkill 을 쓰는 것은 윈도우뿐이다' };
  test('PowerShell 을 못 쓰는 PC 에서도 taskkill 로 멈추고 뒤의 배정이 시작한다', { ...POWERSHELL, timeout: 180_000 }, async (t) => {
    const x = await withoutPowershell(t, 'return 1;');
    await x.lab.api(`/api/assignments/${x.first.id}/stop`, {});
    await takesOver(t, x, 30_000);
  });

  test('PowerShell 이 답하지 않아도 멈추기가 영영 걸려 있지 않는다', { ...POWERSHELL, timeout: 180_000 }, async (t) => {
    const x = await withoutPowershell(t, 'System.Threading.Thread.Sleep(75000); return 1;');
    await x.lab.api(`/api/assignments/${x.first.id}/stop`, {});
    const { cliPid } = x.state(x.old.id);
    const gone = await until(() => !alive(cliPid), '멈춘 CLI 가 끝남', 40_000).catch(() => false);
    if (!gone) process.kill(cliPid); // 시험이 띄운 것을 남기지 않는다
    assert.ok(gone, '40초가 지나도 멈춘 CLI 가 살아서 계속 파일을 고칠 수 있고, 같은 파일을 고치려는 배정은 기다린다');
    // CLI 가 끝난 뒤에도 시켜 둔 명령이 남았는지 확인해야 푼다. 떨어져 나간 자식 찾기 15초, 남은 명령 묻기 30초씩 두 번이 모두 늦은 다음 PowerShell 없이 살핀다
    await takesOver(t, x, 120_000);
  });

  const LEFT = { skip: process.platform !== 'win32' && '윈도우 전용: 리눅스에서는 CLI 가 중계와 함께 끝나지 않아 이렇게 남지 않는다' };
  test('중계만 죽은 뒤 멈추면, 시켜 둔 명령까지 끝난 뒤에 뒤의 배정이 시작한다', { ...LEFT, timeout: 180_000 }, async (t) => {
    const x = await orphaned(t, { stop: true });
    await x.nextIsSafe(90_000);
  });

  test('중계만 죽고 멈추지 않았으면, 시켜 둔 명령까지 끝난 뒤에 이어서 다시 돈다', { ...LEFT, timeout: 180_000 }, async (t) => {
    const x = await orphaned(t, { stop: false });
    await x.nextIsSafe(90_000);
  });

  const HANGS = 'System.Threading.Thread.Sleep(75000); return 1;';
  // PowerShell 없이 살피는 길(csc.exe)도 막는다. 셸마다 이름의 대소문자가 달라, 새 이름으로 주면 둘이 되어 듣지 않는다
  const NO_COMPILER = { [Object.keys(process.env).find((name) => name.toLowerCase() === 'windir') ?? 'windir']: path.join(os.tmpdir(), '없는 윈도우 폴더') };
  const late = async (t, x) => {
    const from = Date.now();
    await until(() => /남은 명령을 확인하지 못해 다시 봄\(late\)/.test(x.lab.stderr), '답이 늦음', 200_000).catch((error) => { throw new Error(`${error.message}\n${x.lab.stderr}`); });
    t.diagnostic(`중계가 죽은 뒤 ${Date.now() - from}ms 에 답이 늦은 것을 앎`);
  };

  test('남은 명령을 확인할 PowerShell 이 끝까지 답하지 않아도, PowerShell 없이 명령을 끝낸 뒤에 푼다', { ...LEFT, timeout: 300_000 }, async (t) => {
    const x = await withoutPowershell(t, HANGS, (env) => orphaned(t, { stop: true, env }));
    await late(t, x);
    await x.nextIsSafe(90_000);
  });

  test('남은 명령을 확인할 PowerShell 이 곧바로 실패해도, PowerShell 없이 명령을 끝낸 뒤에 푼다', { ...LEFT, timeout: 300_000 }, async (t) => {
    const x = await withoutPowershell(t, 'return 1;', (env) => orphaned(t, { stop: true, env }));
    await x.nextIsSafe(90_000);
  });

  test('남은 명령을 확인할 길이 모두 막혀 있으면 자리를 풀지 않고, 답이 오면 끝내고 푼다', { ...LEFT, timeout: 300_000 }, async (t) => {
    const x = await withoutPowershell(t, HANGS, (env) => orphaned(t, { stop: true, env: { ...env, ...NO_COMPILER } }));
    await late(t, x);
    await sleep(40_000); // 다시 물은 것까지 늦어도
    assert.equal(x.next(), undefined, '확인하지 못했는데 뒤의 배정이 시작했다');
    assert.equal(x.run(x.leads()[0].id).ended_at, null);
    x.answer();
    await x.nextIsSafe(90_000);
  });

  test('확인할 길이 모두 막힌 채로 정한 시간이 지나면, 확인하지 못했다고 알리고 푼다', { ...LEFT, timeout: 300_000 }, async (t) => {
    const x = await withoutPowershell(t, HANGS, (env) => orphaned(t, { stop: true, env: { ...env, ...NO_COMPILER }, config: { leftWaitMs: 20_000 } }));
    const first = x.leads()[0];
    const run = x.run(first.id);
    t.after(() => endLeft(x.dir(run.id))); // 남겨 둔 명령을 서버를 끄기 전에 끝낸다
    await late(t, x);
    await until(x.next, '뒤의 배정이 시작', 90_000);
    const from = x.beats();
    await until(() => x.beats() > from, '확인하지 못한 명령은 정말 남아 있다');
    assert.ok(x.run(first.id).ended_at);
    const told = x.lab.db('SELECT issue_id, text, meta_json FROM messages').filter((item) => /모두 끝났는지는 확인하지 못했습니다/.test(item.text));
    assert.deepEqual(told.map((item) => item.issue_id), [first.issue_id], '그 문제에 한 번 알린다');
  });
});
