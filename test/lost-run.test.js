// 중계가 멎고 PowerShell 도 못 쓸 때: 살아 있는 CLI 를 '사라짐' 으로 보지 않고 끝낸 뒤, 바뀐 파일을 한 번만 빠짐없이 모은다.
// 이 파일의 프로세스에서만 PATH 를 바꾼다. 끝내는 프로세스는 이 시험이 띄운 것뿐이다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { alive, isSameProcess } from '../server/runner/processes.js';
import { Runner } from '../server/runner/runner.js';
import { takeBefore } from '../server/runner/snapshot.js';
import { stop } from '../server/core/control.js';
import { issueView } from '../server/core/view.js';
import { job, makeHub } from './helpers.js';
import { sleep, until } from './lab.js';

test('시켜 둔 명령을 확인하지 못한 채 끝나면 그 문제에 알린다. 확인했으면 알리지 않는다', () => {
  for (const [stopped, unsure] of [[true, true], [false, true], [true, false], [false, false]]) {
    const h = makeHub();
    h.agent('화면');
    const { id, root } = h.issue('고쳐 줘');
    h.card(root, 'L1');
    h.ok(root, 'delegate', { assignments: [job('화면', ['src'])] }); h.end(root);
    const lead = h.child(root, '화면');
    if (stopped) stop(h.hub, lead);
    h.end(lead, { code: null, lost: true, unsure });
    const told = issueView(h.hub, id).messages.filter((item) => item.kind === 'left-unsure').map((item) => item.text);
    assert.equal(told.length, unsure ? 1 : 0);
    if (unsure) assert.match(told[0], new RegExp(`^#${lead} 화면 .*확인하지 못했습니다.*덮어쓸 수 있습니다`));
    if (stopped) assert.equal(h.status(lead), 'cancelled'); else assert.ok(h.live(lead), '이어서 다시 돈다');
  }
});

const SLOW_MS = 5500; // 살피는 간격(5초)보다 길어야 확인이 겹칠 틈이 생긴다

test('느리게 실패하는 PowerShell 에서도 살아 있는 CLI 를 끝내고 한 번만 끝을 알린다', { skip: process.platform !== 'win32' && '윈도우의 PowerShell 이야기다', timeout: 120_000 }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 잃음 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
  const [fake, cwd, data] = ['fake', 'repo', 'data'].map((name) => { const dir = path.join(base, name); fs.mkdirSync(dir); return dir; });
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -TypeDefinition 'public static class P { public static int Main() { System.Threading.Thread.Sleep(${SLOW_MS}); return 1; } }' -OutputAssembly '${path.join(fake, 'powershell.exe')}' -OutputType ConsoleApplication`]);
  const key = Object.keys(process.env).find((name) => name.toLowerCase() === 'path');
  process.env[key] = `${fake}${path.delimiter}${process.env[key]}`;

  spawnSync('git', ['init', '-q'], { cwd });
  fs.writeFileSync(path.join(cwd, 'a.txt'), '앞');
  const dir = path.join(data, 'runs', '1');
  fs.mkdirSync(dir, { recursive: true });
  const file = (name) => path.join(dir, name);
  const put = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value));
  const snapshot = { cwd, store: path.join(data, 'snapshots'), projectId: 1 };
  put('before.json', await takeBefore({ ...snapshot, dir }));
  put('spec.json', { snapshot });
  fs.writeFileSync(path.join(cwd, 'a.txt'), '뒤');

  const wait = ['-e', 'setInterval(() => {}, 1000)'];
  const out = fs.openSync(file('out.jsonl'), 'a');
  const cli = spawn(process.execPath, wait, { stdio: ['ignore', out, 'ignore'], windowsHide: true });
  const other = spawn(process.execPath, wait, { stdio: 'ignore', windowsHide: true });
  t.after(() => { cli.kill(); other.kill(); });
  fs.closeSync(out);
  const born = Date.now();
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  // 출력을 쥔 프로세스가 있으면 살아 있는 것으로, 번호만 살아 있고 아무도 쥐지 않았으면 다른 프로그램으로 본다
  fs.writeFileSync(file('free.jsonl'), '');
  assert.deepEqual(await Promise.all([isSameProcess(cli.pid, born, file('out.jsonl')), isSameProcess(other.pid, born, file('free.jsonl')), isSameProcess(gone, born, file('out.jsonl'))]), [true, false, false]);

  put('state.json', { relayPid: gone, cliPid: cli.pid, cliStartedAt: born });
  fs.writeFileSync(file('alive'), String(Date.now() - 60_000));
  const runner = new Runner({ dataDir: data, config: {}, port: 0 });
  t.after(() => runner.close());
  const exits = [];
  runner.connect({ events: () => {}, exit: (id, info) => exits.push({ id, alive: alive(cli.pid), trees: fs.existsSync(file('tree.index')), ...info }) });
  runner.attach({ id: 1, provider: 'claude', read_offset: 0 }, { cancelled: false });
  await until(() => exits.length, '실행이 끝남', 70_000);
  await sleep(SLOW_MS + 6000); // 겹친 확인이 있었다면 그것까지 끝난다
  assert.equal(exits.length, 1);
  const [{ lost, changes, alive: still, trees }] = exits;
  assert.deepEqual([lost, still, changes.map((item) => item.path)], [true, false, ['a.txt']]);
  assert.ok(trees && !fs.existsSync(file('tree.index')), '견줄 것은 끝을 적은 뒤에 지운다');
  assert.ok(alive(other.pid), '남의 프로세스는 그대로다');
});
