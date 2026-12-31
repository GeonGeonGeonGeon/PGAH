// 실행마다 하나씩 뜨는 중계. 서버와 떨어져 CLI 를 들고 있어, 서버가 꺼져도 실행이 이어진다(7장).
// node relay.js <실행 폴더>. 폴더의 spec.json 을 읽고 state.json · out.jsonl · err.log · exit.json 을 남긴다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearTrees, collectLast, takeBefore } from './snapshot.js';
import { endAllLeft, killTree, stopDirs } from './processes.js';
import { replaceFile } from '../shared/replace.js';

const dir = process.argv[2];
const file = (name) => path.join(dir, name);
const write = (name, value) => { fs.writeFileSync(file(`${name}.tmp`), JSON.stringify(value)); replaceFile(file(`${name}.tmp`), file(name)); };
const spec = JSON.parse(fs.readFileSync(file('spec.json'), 'utf8'));
const state = { relayPid: process.pid, relayStartedAt: Date.now(), upAt: os.uptime(), cliPid: null }; // upAt: 그 뒤로 PC 가 다시 켜졌는지 가린다(runner.js)
const beat = () => fs.writeFileSync(file('alive'), String(Date.now()));
const stopAsked = () => fs.existsSync(file('stop'));

async function end(result, before) {
  const { snapshot } = spec;
  if (snapshot && before) {
    const { changes, error } = await collectLast({ ...snapshot, dir, before });
    Object.assign(result, { changes }, error && { snapshotError: error });
  }
  write('exit.json', { ...result, at: Date.now() });
  clearTrees(dir);
  process.exit(0);
}

// 훅이 고장 나면 그냥 통과시키는 CLI(Codex)는, 시작 신호 없이 일을 시작하면 멈춘다
function hookMissing() {
  if (!spec.hookCheck || fs.existsSync(file('hook-ready'))) return false;
  const out = fs.readFileSync(file('out.jsonl'), 'utf8');
  return /"type":"(command_execution|file_change|mcp_tool_call)"/.test(out);
}

write('state.json', state);
beat();
setInterval(beat, 5000);

let before = null;
if (spec.snapshot) {
  try { before = await takeBefore({ ...spec.snapshot, dir }); } catch (error) { before = { git: false, why: error.message }; }
  write('before.json', before);
}
// swept: 멈추라는 말을 듣고 남은 것까지 끝냈다. 이것이 없으면 runner.js 가 마저 끝낸다
// unsure: 남은 것이 없는지 끝내 확인하지 못했다. 사용자에게 알린다
if (stopAsked()) { const sure = stopDirs(dir).length < 2 || await endAllLeft(stopDirs(dir)); await end({ code: null, stopped: true, swept: true, unsure: !sure }); }

const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDE|ANTHROPIC|CODEX|MCP_)/i.test(key))), ...spec.env };

const child = spawn(spec.command, spec.args, {
  cwd: spec.cwd, windowsHide: true, env,
  stdio: [fs.openSync(file('prompt.txt'), 'r'), fs.openSync(file('out.jsonl'), 'a'), fs.openSync(file('err.log'), 'a')],
});
Object.assign(state, { cliPid: child.pid ?? null, cliStartedAt: Date.now() });
write('state.json', state);

// CLI 와 CLI 가 시켜 둔 명령을 모두 끝낸다. 끝났다고 적으면 다음 배정과 되돌리기가 같은 파일을 만지므로, 남은 것이 없다고 확인될 때까지 적지 않는다.
// 멈추라고 한 것이면 같은 배정의 앞 턴이 남긴 것까지 끝낸다(stopDirs). 확인했으면 true
async function endAll() {
  const sure = await killTree(child.pid, { dir });
  // 다른 프로그램으로 끝내기가 모두 막혔으면 직접 끝낸다. child.kill 은 끝나는 중일 때 error 를 내어, 켜지 못한 것으로 잘못 적힌다
  if (child.exitCode === null && child.signalCode === null) try { process.kill(child.pid); } catch { /* 이미 끝남 */ }
  const dirs = stopDirs(dir);
  return sure && dirs.length < 2 ? true : endAllLeft(dirs);
}

let reason = null;
let killed = null;
const watch = setInterval(() => {
  if (reason) return;
  if (stopAsked()) reason = { stopped: true, swept: true };
  else if (hookMissing()) reason = { error: '허브 훅이 시작되지 않아 안전을 위해 멈춤' };
  if (reason) killed = endAll();
}, 250);
child.on('error', (error) => { clearInterval(watch); end({ code: -1, error: `CLI 를 켜지 못함: ${error.message}` }, before); });
// CLI 가 먼저 끝나도 그 아래 명령이 남아 파일을 고칠 수 있다. 모두 끝난 뒤에 끝났다고 적어야 기다리던 배정이 시작한다
// 리눅스에서 신호로 끝나면 종료 코드가 없다. 셸처럼 128 + 신호 번호로 적는다(causes.js)
const codeOf = (code, signal) => (process.platform === 'win32' ? code : code ?? 128 + (os.constants.signals[signal] ?? 0));
child.on('exit', async (code, signal) => { clearInterval(watch); const sure = await killed; end({ code: codeOf(code, signal), signal, ...reason, unsure: sure === false }, before); });
