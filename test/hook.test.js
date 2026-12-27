// 훅과 긴 출력 줄이기를 프로세스로 띄워 본다. 서버와 CLI 는 없다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { innerCommand } from '../server/runner/adapters/codex.js';
import { condense } from '../server/shared/condense.js';
import { isTestCommand } from '../server/shared/commands.js';
import { syntaxError } from '../server/runner/syntax.js';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'runner');
const slash = (file) => file.replace(/\\/g, '/');

function makeRun(t, shell) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 훅 시험 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const [dir, cwd] = [path.join(base, 'data', 'runs', '1'), path.join(base, '저장소')];
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(dir, 'guard.json'), JSON.stringify({ root: cwd, readOnly: false, paths: ['.'], denyPaths: [], shell, output: slash(path.join(dir, 'output')), trim: slash(path.join(RUNNER, 'trim.js')), open: [], off: [slash(path.join(base, 'data')).toLowerCase()] }));
  const hook = (tool, input, extra = {}) => {
    const { stdout } = spawnSync(process.execPath, [path.join(RUNNER, 'hook.js')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: tool, tool_input: input, cwd, ...extra }), encoding: 'utf8', env: { ...process.env, HUB_RUN_DIR: dir }, windowsHide: true });
    return stdout ? JSON.parse(stdout).hookSpecificOutput : null;
  };
  return { cwd, dir, hook };
}
const NOISY = "for (let i = 1; i <= 700; i += 1) console.log(i === 300 ? 'Error: 여기서 틀림' : `ok ${i} 이상 없음`); process.exit(7);";

test('Codex 의 PowerShell 명령을 감싸도 종료 코드와 한글이 그대로이고, 기록에는 원래 명령이 남는다', (t) => {
  const { cwd, dir, hook } = makeRun(t, 'powershell');
  fs.writeFileSync(path.join(cwd, 'noisy.test.js'), NOISY);
  const command = "node noisy.test.js; echo '끝 \"따옴표\"'";
  assert.equal(hook('Bash', { command: 'git status' }), null, '테스트·빌드가 아니면 그대로 둔다');
  const { updatedInput } = hook('Bash', { command: 'node noisy.test.js' });
  const run = (text) => spawnSync('powershell.exe', ['-NoProfile', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${text}; exit $LASTEXITCODE`], { cwd, encoding: 'utf8', windowsHide: true });
  const done = run(updatedInput.command);
  assert.equal(done.status, 7);
  assert.ok(done.stdout.length < 6500 && done.stdout.includes('Error: 여기서 틀림') && done.stdout.includes('ok 700 이상 없음'), done.stdout.slice(0, 300));
  const [saved] = fs.readdirSync(path.join(dir, 'output'));
  assert.ok(done.stdout.includes(saved));
  assert.equal(fs.readFileSync(path.join(dir, 'output', saved), 'utf8').trim().split(/\r?\n/).length, 700);

  const other = hook('Bash', { command }).updatedInput.command;
  assert.match(run(other).stdout, /끝 "따옴표"\s*$/);
  assert.equal(innerCommand(`"C:\\\\WINDOWS\\\\powershell.exe" -Command '${other}'`), command);
});

test('읽기 전용이라 전체를 못 남겨도 줄인 출력과 종료 코드는 나온다', (t) => {
  const { cwd, dir } = makeRun(t, 'powershell');
  fs.writeFileSync(path.join(cwd, 'noisy.test.js'), NOISY);
  fs.writeFileSync(path.join(dir, 'output'), '폴더 자리에 있는 파일');
  const done = spawnSync(process.execPath, [path.join(RUNNER, 'trim.js'), 'run', path.join(dir, 'output'), Buffer.from('node noisy.test.js').toString('base64')], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(done.status, 7);
  assert.match(done.stdout, /앞·오류·끝만 보임 …/);
});

test('뒤에서 도는 명령, 지켜보는 명령, exit 가 든 명령은 감싸지 않는다', (t) => {
  const { hook } = makeRun(t, 'bash');
  assert.equal(hook('Bash', { command: 'npm test', run_in_background: true }), null);
  assert.equal(hook('Bash', { command: 'npx vitest --watch' }), null);
  assert.equal(hook('Bash', { command: 'npm test || exit 3' }), null);
  assert.match(hook('Bash', { command: 'npm test' }).updatedInput.command, /^\{ npm test\n\} > "/);
});

test('Read·Grep·Glob 으로도 허브 폴더를 못 읽고, 하위 에이전트의 다시 읽기는 따로 센다', (t) => {
  const { cwd, dir, hook } = makeRun(t, 'bash');
  fs.writeFileSync(path.join(cwd, 'a.js'), '1');
  for (const [tool, input] of [['Read', { file_path: path.join(dir, 'guard.json') }], ['Grep', { pattern: 'token', path: dir }], ['Glob', { pattern: '*', path: path.join(cwd, '..', 'data') }]]) assert.equal(hook(tool, input)?.permissionDecision, 'deny', tool);
  const read = { file_path: path.join(cwd, 'a.js') };
  assert.equal(hook('Read', read), null);
  assert.equal(hook('Read', read, { agent_id: 'b' }), null, '다른 대화다');
  assert.equal(hook('Read', { ...read, offset: 1, limit: 5 })?.permissionDecision, 'deny', '전체를 읽었으면 그 일부도 읽은 것이다');
  assert.equal(hook('Read', { ...read, offset: 1, limit: 5 }), null);
});

test('긴 출력에서 앞·오류·끝을 남기고, 시험 파일을 바로 돌리는 명령도 알아본다', () => {
  const text = Array.from({ length: 2000 }, (_, i) => (i === 900 ? 'src/a.ts(3,1): error TS2304: 이름 없음' : i === 1000 ? '0 errors' : `줄 ${i}`)).join('\n');
  const short = condense(text, { file: 'D:/전체.txt' });
  assert.ok(short.length <= 6200, String(short.length));
  for (const kept of ['줄 0\n', 'error TS2304', '줄 1999', '전체 2000줄', 'D:/전체.txt']) assert.ok(short.includes(kept), kept);
  assert.ok(!short.includes('0 errors'));
  assert.equal(condense('짧음'), '짧음');
  assert.deepEqual(['node cart.test.mjs', 'python test_cart.py', 'npm run build', 'node --test', 'cat cart.test.js', 'node server.js', 'node latest.js'].map(isTestCommand), [true, true, true, true, false, false, false]);
});

test('문법 검사는 확실한 오류만 알린다', async () => {
  const check = async (name, text) => Boolean(await syntaxError(name, text));
  assert.deepEqual(await Promise.all([['a.js', 'const = 1'], ['a.tsx', 'const a: number = <b>x</b>;'], ['a.js', 'const a = <b>x</b>;'], ['a.cjs', 'return 1'], ['a.json', '{"a":1,}'], ['tsconfig.json', '{/* 설명 */ "a":1,}'], ['a.ts', 'let a: = 1']].map((item) => check(...item))), [true, false, false, false, true, false, true]);
});
