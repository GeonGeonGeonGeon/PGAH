// 멈추기와 갑자기 꺼짐을 여러 모양의 명령으로 따로 확인한다. 토큰을 쓰지 않고, 끝내는 프로세스는 이 시험이 띄운 것뿐이다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { alive, endLeft, killTree, sweepTree } from '../server/runner/processes.js';
import { makeLab, sleep, until } from './lab.js';

const WINDOWS = { skip: process.platform !== 'win32' && '윈도우에서 남는 명령을 본다' };
const slash = (file) => file.replaceAll('\\', '/');
const size = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };
const TURNS = 600; // 0.1초마다 한 번. 무엇이 잘못돼도 1분쯤 뒤에는 저절로 끝난다

// AI 가 명령을 띄우는 여러 모양. 모두 beats 에 되풀이해 쓴다
const SHAPES = {
  '앞에서 도는 스크립트': ({ sh, beats }) => ['bash', ['-c', `bash "${sh}" "${beats}"; true`]],
  'npm run': ({ base, beats }) => ['bash', ['-c', `cd "${base}" && npm run loop -- "${beats}"; true`]],
  '뒤로 보낸 스크립트': ({ sh, beats }) => ['bash', ['-c', `(bash "${sh}" "${beats}" >/dev/null 2>&1 &); true`]],
  '뒤로 보낸 node': ({ js, beats }) => ['bash', ['-c', `nohup node "${js}" "${beats}" >/dev/null 2>&1 & disown; true`]],
  '환경변수를 비운 스크립트': ({ sh, beats }) => ['bash', ['-c', `(env -i PATH="$PATH" bash "${sh}" "${beats}" >/dev/null 2>&1 &); true`]],
  'cmd start /b': ({ js, beats }) => ['cmd.exe', ['/c', 'start', '/b', '', process.execPath, js, beats]],
  'Start-Process 로 띄운 bash': ({ sh, beats }) => ['powershell.exe', ['-NoProfile', '-Command', `Start-Process -WindowStyle Hidden bash.exe -ArgumentList '"${sh}"','"${beats}"'`]],
  '콘솔 없이 떼어 낸 bash': ({ sh, beats }) => [process.execPath, ['-e', `require('child_process').spawn('bash', ['-c', 'bash "${sh}" "${beats}"; true'], { detached: true, stdio: 'ignore' }).unref()`]],
  '32비트 PowerShell': ({ ps, beats }) => ['C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps, beats]],
};

// 중계 → CLI → 명령을 진짜와 같은 방법으로 띄운다
async function launch(t, shape) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 멈춤 '));
  const at = (name) => slash(path.join(base, name));
  fs.writeFileSync(path.join(base, 'package.json'), JSON.stringify({ scripts: { loop: 'node loop.js' } }));
  const files = { base: slash(base), sh: at('loop.sh'), js: at('loop.js'), ps: at('loop.ps1'), beats: at('beats') };
  fs.writeFileSync(files.sh, `for i in $(seq 1 ${TURNS}); do echo $i >> "$1"; sleep 0.1; done`);
  fs.writeFileSync(files.js, `let n = 0; setInterval(() => { require('fs').appendFileSync(process.argv[2], n + '\\n'); if ((n += 1) > ${TURNS}) process.exit(); }, 100)`);
  fs.writeFileSync(files.ps, `param($o) 1..${TURNS} | ForEach-Object { Add-Content -LiteralPath $o $_; Start-Sleep -Milliseconds 100 }`);
  const [command, args] = SHAPES[shape](files);
  const run = path.join(base, 'runs', '1');
  const cli = `require('child_process').spawn(${JSON.stringify(command)}, ${JSON.stringify(args)}, { windowsHide: true, stdio: 'ignore' }); setInterval(() => {}, 1000)`;
  const relayCode = `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(cli)}], { windowsHide: true, stdio: 'ignore', env: { ...process.env, HUB_RUN_DIR: ${JSON.stringify(run)} } }); console.log(c.pid); setInterval(() => {}, 1000)`;
  const relay = spawn(process.execPath, ['-e', relayCode], { detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  // 실패해도 남기지 않는다
  t.after(async () => { relay.kill(); await endLeft(run); await sleep(300); fs.rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 }); });
  const cliPid = await new Promise((resolve) => { relay.stdout.once('data', (data) => resolve(Number(data))); });
  const beats = () => size(files.beats);
  await until(beats, '명령이 쓰기 시작');
  await sleep(1000);
  return { run, relay, cliPid, beats, async writing() { const before = beats(); await sleep(1500); return beats() > before; } };
}

describe('명령의 모양마다', { ...WINDOWS, concurrency: 3 }, () => {
  for (const shape of Object.keys(SHAPES)) {
    test(`평소 멈추기 · ${shape}`, { timeout: 120_000 }, async (t) => {
      const x = await launch(t, shape);
      assert.ok(await x.writing(), '멈추기 전에는 쓰고 있다');
      await killTree(x.cliPid);
      assert.ok(!alive(x.cliPid));
      assert.ok(!(await x.writing()), '멈추기가 끝났는데 명령이 계속 파일을 쓴다');
    });
    // PowerShell 이 답하지 않는 PC 에서 멈출 때의 차례. taskkill 은 숨은 콘솔(conhost)까지 끝내므로, 남은 것을 콘솔로 찾을 수 없게 될 수 있다
    test(`taskkill 로 끝낸 뒤 남은 것 살피기 · ${shape}`, { timeout: 120_000 }, async (t) => {
      const x = await launch(t, shape);
      await sweepTree(x.cliPid);
      const left = await x.writing();
      t.diagnostic(`taskkill 뒤에 명령이 ${left ? '남음' : '함께 끝남'}`);
      const look = await endLeft(x.run);
      assert.ok(!(await x.writing()) || look !== 'clear', '명령이 계속 파일을 쓰는데 남은 것이 없다(clear)고 했다');
    });
    test(`중계가 죽음 · ${shape}`, { timeout: 120_000 }, async (t) => {
      const x = await launch(t, shape);
      x.relay.kill();
      await until(() => !alive(x.cliPid), 'CLI 가 함께 끝남');
      t.diagnostic(`중계가 죽은 뒤 명령이 ${await x.writing() ? '남음' : '함께 끝남'}`);
      const from = Date.now();
      assert.equal(await endLeft(x.run), 'clear');
      t.diagnostic(`살피는 데 ${Date.now() - from}ms`);
      assert.ok(!(await x.writing()), '남은 것이 없다고 했는데 명령이 계속 파일을 쓴다');
    });
  }
});

// 담당은 편집 도구로 same.txt 를 고쳐 자리를 받는다. base 에 'shell <경로>' 가 있으면 그 파일을 되풀이해 고치는 스크립트를 셸로 돌리고,
// 없으면 go 가 생길 때까지 기다린다. 경로의 / 는 - 로 적는다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const at_ = (name) => path.join(base, name);
export async function owner(api) {
  for (const m of api.prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(m[1]) });
  const word = /\\[사용자 · M\\d+\\]\\n일 ([^\\n]+)/.exec(api.prompt)?.[1];
  if (word && !/\\[하위 배정\\]/.test(api.prompt)) {
    await api.tool('save_issue', { title: word, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    await api.tool('delegate', { assignments: [{ to: '화면', goal: '고친다 ' + word, rules: ['R1'], paths: [word], readOnly: false, checks: [] }] });
    return;
  }
  if ((await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' })).isError) api.say('기다립니다');
}
export async function lead(api) {
  const memory = at_('talk-' + api.session);
  const given = /목표: /.test(api.prompt) ? api.prompt : fs.readFileSync(memory, 'utf8');
  fs.writeFileSync(memory, given);
  const at = /목표: 고친다 (\\S+)/.exec(given)[1];
  const id = /배정 #(\\d+)/.exec(given)[1];
  if ((await api.edit(at + '/same.txt', id)).isError) return;
  const name = at.replaceAll('/', '-');
  const beats = at_('beats ' + name).replaceAll('\\\\', '/');
  if (fs.existsSync(at_('shell ' + name))) {
    fs.rmSync(at_('shell ' + name));
    fs.writeFileSync(at_('loop ' + name + '.sh'), 'for i in $(seq 1 1500); do echo 옛 명령 > "' + at + '/same.txt"; echo $i >> "$1"; sleep 0.1; done');
    await api.shell('bash "' + at_('loop ' + name + '.sh').replaceAll('\\\\', '/') + '" "' + beats + '"; true');
  }
  fs.appendFileSync(at_('ready'), id + '\\n');
  while (!fs.existsSync(at_('go'))) await api.sleep(50);
  await api.tool('report', { result: 'done', summary: '끝', changedFiles: [], checks: [], unverified: [] });
}`;

async function hub(t, options = {}) {
  // 실패해도 스크립트를 남기지 않는다. 정리는 등록한 차례로 돌므로, 폴더를 지우는 makeLab 의 것보다 먼저 등록한다. endLeft 는 던지지 않는다
  const loops = [];
  t.after(async () => { for (const dir of loops) await endLeft(dir); });
  const lab = await makeLab(t, { script: SCRIPT, ...options });
  await lab.setup();
  const x = {
    lab,
    put: (name) => fs.writeFileSync(path.join(lab.base, name), ''),
    beats: (at) => size(path.join(lab.base, `beats ${at.replaceAll('/', '-')}`)),
    async writing(at) { const before = x.beats(at); await sleep(1500); return x.beats(at) > before; },
    leads: () => lab.db("SELECT id, issue_id, status, hold FROM assignments WHERE role = 'lead' ORDER BY id"),
    run: (id) => lab.db('SELECT * FROM runs WHERE assignment_id = ? ORDER BY id DESC', id)[0],
    dir: (runId, name = '') => path.join(lab.data, 'runs', String(runId), name),
    state: (runId) => JSON.parse(fs.readFileSync(x.dir(runId, 'state.json'), 'utf8')),
    // at 에서 스크립트를 돌리는 배정 하나
    async loop(at) {
      const seen = x.leads().length;
      x.put(`shell ${at.replaceAll('/', '-')}`);
      await lab.ask(`일 ${at}`);
      await until(() => x.beats(at), '명령이 파일을 고치기 시작');
      const { id } = x.leads()[seen];
      const run = x.run(id);
      loops.push(x.dir(run.id));
      return { id, run, ...x.state(run.id) };
    },
    // 같은 파일을 고치려고 줄을 선 배정
    async waiting(at) {
      const seen = x.leads().length;
      await lab.ask(`일 ${at}`);
      await until(() => x.leads()[seen]?.hold === 'paths', '뒤 배정이 줄을 섬');
      const { id } = x.leads()[seen];
      const last = x.run(id).id;
      return { id, next: () => lab.db('SELECT * FROM runs WHERE id > ? AND assignment_id = ?', last, id)[0] };
    },
    // 뒤 배정이 시작한 뒤로는 앞 명령이 아무것도 쓰지 않고, 뒤 배정이 고친 것이 그대로다
    async safe(at, later, ms = 90_000) {
      const from = Date.now();
      await until(later.next, '뒤 배정이 시작', ms);
      t.diagnostic(`${Date.now() - from}ms 뒤에 뒤 배정이 시작`);
      const written = x.beats(at);
      await until(() => { try { return fs.readFileSync(path.join(lab.base, 'ready'), 'utf8').split('\n').includes(String(later.id)); } catch { return false; } }, '뒤 배정이 파일을 고침');
      await sleep(1500);
      const [now, text] = [x.beats(at), lab.read(`${at}/same.txt`).toString().trim()];
      x.put('go');
      assert.equal(text, String(later.id), '앞 배정의 명령이 뒤 배정이 고친 파일을 덮어썼다');
      assert.equal(now, written, '앞 배정의 명령이 뒤 배정과 함께 돌았다');
      await until(() => x.leads().find((item) => item.id === later.id).status === 'accepted', '뒤 배정이 끝남');
    },
  };
  return x;
}

// 서버가 찾는 powershell.exe 를 body 만 하는 프로그램으로 바꾼다. answer 를 부르면 그때부터 진짜가 답한다
async function slowPowershell(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '허브 가짜 '));
  const file = path.join(dir, 'powershell.exe');
  const powershell = (text) => new Promise((resolve) => { spawn('powershell.exe', ['-NoProfile', '-Command', text], { windowsHide: true, stdio: 'ignore' }).once('close', resolve); });
  await powershell(`Add-Type -TypeDefinition 'public static class P { public static int Main() { ${body} } }' -OutputAssembly '${file}' -OutputType ConsoleApplication`);
  assert.ok(fs.existsSync(file), '가짜를 만들지 못함');
  const key = Object.keys(process.env).find((name) => name.toLowerCase() === 'path');
  return {
    env: { [key]: `${dir}${path.delimiter}${process.env[key]}` },
    answer: () => fs.renameSync(file, path.join(dir, '치움.exe')),
    async clear() { await powershell(`Get-Process | Where-Object Path -like '${dir}\\*' | Stop-Process -Force`); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); },
  };
}

describe('진짜 서버',{ ...WINDOWS, concurrency: 3 }, () => {
  test('평소 멈추기: 셸 스크립트를 돌리는 배정을 멈추면, 스크립트까지 끝난 뒤에 뒤의 배정이 시작한다', { timeout: 240_000 }, async (t) => {
    const x = await hub(t);
    const first = await x.loop('src/a');
    const later = await x.waiting('src/a');
    await x.lab.api(`/api/assignments/${first.id}/stop`, {});
    await x.safe('src/a', later);
  });

  test('멈추기를 누른 바로 뒤에 중계가 죽어도, 스크립트까지 끝난 뒤에 뒤의 배정이 시작한다', { timeout: 240_000 }, async (t) => {
    const x = await hub(t);
    const first = await x.loop('src/a');
    const later = await x.waiting('src/a');
    await x.lab.api(`/api/assignments/${first.id}/stop`, {});
    process.kill(first.relayPid);
    assert.ok(!fs.existsSync(x.dir(first.run.id, 'exit.json')), '중계가 끝을 적기 전에 죽었다');
    await x.safe('src/a', later);
  });

  for (const stop of [true, false]) {
    test(`서버와 중계가 함께 죽었다가 서버만 다시 켜짐 · ${stop ? '멈춘 뒤' : '멈추지 않음'}`, { timeout: 240_000 }, async (t) => {
      const x = await hub(t);
      const first = await x.loop('src/a');
      const later = stop && await x.waiting('src/a');
      if (stop) await x.lab.api(`/api/assignments/${first.id}/stop`, {});
      process.kill(first.relayPid);
      await x.lab.down();
      assert.ok(await x.writing('src/a'), '스크립트는 남아 파일을 고친다');
      await x.lab.up();
      await x.safe('src/a', later || { id: first.id, next: () => x.lab.db('SELECT * FROM runs WHERE id > ? AND assignment_id = ?', first.run.id, first.id)[0] });
    });
  }

  test('한 실행의 중계만 죽으면, 함께 도는 다른 실행의 스크립트·CLI·중계와 상관없는 프로세스는 그대로다', { timeout: 240_000 }, async (t) => {
    const x = await hub(t);
    const first = await x.loop('src/a');
    const other = await x.loop('src/b');
    const strangers = [{ ...process.env, HUB_RUN_DIR: '' }, { ...process.env, HUB_RUN_DIR: `${x.dir(first.run.id)}0` }, { ...process.env, OTHER: `HUB_RUN_DIR=${x.dir(first.run.id)}` }]
      .map((env) => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', x.dir(first.run.id)], { windowsHide: true, stdio: 'ignore', env }));
    t.after(() => { for (const child of strangers) child.kill(); });
    const later = await x.waiting('src/a');
    await x.lab.api(`/api/assignments/${first.id}/stop`, {});
    process.kill(first.relayPid);
    await until(later.next, '뒤 배정이 시작', 90_000);
    assert.ok(!(await x.writing('src/a')), '앞 배정의 스크립트는 끝났다');
    assert.ok(await x.writing('src/b'), '다른 실행의 스크립트는 계속 돈다');
    assert.deepEqual([other.relayPid, other.cliPid, ...strangers.map((child) => child.pid)].map(alive), [true, true, true, true, true]);
    assert.equal(x.run(other.id).ended_at, null);
    assert.equal(x.run(other.id).id, other.run.id);
  });

  test('확인이 늦는 동안 서버를 껐다 켜도 자리를 풀지 않고, 답이 돌아오면 끝내고 푼다', { timeout: 400_000 }, async (t) => {
    const fake = await slowPowershell('System.Threading.Thread.Sleep(75000); return 1;');
    const x = await hub(t, { env: fake.env });
    t.after(fake.clear);
    const first = await x.loop('src/a');
    const later = await x.waiting('src/a');
    process.kill(first.relayPid);
    await x.lab.api(`/api/assignments/${first.id}/stop`, {});
    const late = () => /남은 명령을 확인하지 못해 다시 봄\(late\)/.test(x.lab.stderr);
    await until(late, '답이 늦음', 120_000);
    await x.lab.down();
    await x.lab.up();
    await until(late, '다시 켠 뒤에도 답이 늦음', 120_000);
    await sleep(6000);
    assert.ok(await x.writing('src/a'), '스크립트는 아직 살아 있다');
    assert.equal(later.next(), undefined, '확인하지 못했는데 뒤 배정이 시작했다');
    assert.equal(x.run(first.id).ended_at, null, '확인하지 못했는데 끝났다고 적었다');
    fake.answer();
    await x.safe('src/a', later);
  });

  test('PowerShell 이 답하지 않을 때의 평소 멈추기: AI 가 끝나고, 스크립트까지 끝난 뒤에 뒤의 배정이 시작한다', { timeout: 400_000 }, async (t) => {
    const fake = await slowPowershell('System.Threading.Thread.Sleep(75000); return 1;');
    const x = await hub(t, { env: fake.env });
    t.after(fake.clear);
    const first = await x.loop('src/a');
    const later = await x.waiting('src/a');
    const from = Date.now();
    await x.lab.api(`/api/assignments/${first.id}/stop`, {});
    await until(() => !alive(first.cliPid), 'CLI 끝남', 60_000);
    t.diagnostic(`CLI 는 ${Date.now() - from}ms 만에 끝남`);
    fake.answer(); // 확인이 끝나야 자리를 푸는 것도 맞으므로 답을 돌려준다
    await x.safe('src/a', later);
  });

  test('평소 멈춘 배정을 되돌리면, 그 배정의 스크립트가 되돌린 파일을 다시 고치지 않는다', { timeout: 240_000 }, async (t) => {
    const x = await hub(t, { files: { 'src/a/same.txt': '처음\n' } });
    const first = await x.loop('src/a');
    await x.lab.api(`/api/assignments/${first.id}/stop`, {});
    await until(() => x.run(first.id).ended_at, '실행이 끝남', 60_000);
    const { issue_id: issueId } = x.leads()[0];
    // 스크립트가 남아 계속 고치면 '또 바뀐 파일' 로 거부될 수 있어 사용자가 그래도 되돌리기를 고른 것으로 한다
    assert.deepEqual((await x.lab.api('/api/undo', { issueId, force: true })).restored, ['src/a/same.txt']);
    await sleep(1500);
    assert.equal(x.lab.read('src/a/same.txt').toString(), '처음\n');
  });

  test('이 서버도 같은 표시를 물려받았으면 살피지 않아, 스스로와 다른 실행을 끝내지 않는다', { timeout: 60_000 }, async (t) => {
    const run = path.join(os.tmpdir(), `허브 표시 ${process.pid}`);
    const near = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, HUB_RUN_DIR: run } });
    t.after(() => near.kill());
    const code = `import { endLeft } from ${JSON.stringify(new URL('../server/runner/processes.js', import.meta.url).href)}; console.log(await endLeft(${JSON.stringify(run)}));`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, HUB_RUN_DIR: run } });
    let text = '';
    child.stdout.on('data', (chunk) => { text += chunk; });
    await new Promise((resolve) => { child.once('close', resolve); });
    assert.equal(text.trim(), 'failed');
    assert.ok(alive(near.pid));
  });
});
