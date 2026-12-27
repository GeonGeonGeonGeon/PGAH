// 실행마다 하나씩 뜨는 중계. 서버와 떨어져 CLI 를 들고 있어, 서버가 꺼져도 실행이 이어진다(7장).
// node relay.js <실행 폴더>. 폴더의 spec.json 을 읽고 state.json · out.jsonl · err.log · exit.json 을 남긴다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { collectChanges, takeBefore } from './snapshot.js';
import { killTree } from './processes.js';
import { condense } from '../shared/condense.js';
import { runShell } from './shell.js';

const dir = process.argv[2];
const file = (name) => path.join(dir, name);
const write = (name, value) => { fs.writeFileSync(file(`${name}.tmp`), JSON.stringify(value)); fs.renameSync(file(`${name}.tmp`), file(name)); };
const spec = JSON.parse(fs.readFileSync(file('spec.json'), 'utf8'));
const state = { relayPid: process.pid, relayStartedAt: Date.now(), cliPid: null };
const beat = () => fs.writeFileSync(file('alive'), String(Date.now()));
const COMMAND_MS = 5 * 60_000;
const OUTPUT_LIMIT = 1500;
const stopAsked = () => fs.existsSync(file('stop'));

async function end(result, before) {
  const { snapshot } = spec;
  if (snapshot && before) {
    try { result.changes = await collectChanges({ ...snapshot, dir, before }); } catch (error) { result.snapshotError = error.message; }
  }
  write('exit.json', { ...result, at: Date.now() });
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
if (stopAsked()) await end({ code: null, stopped: true });

const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDE|ANTHROPIC|CODEX|MCP_)/i.test(key))), ...spec.env };

// 검증자에게는 확인 명령을 여기서 다시 돌려 그 결과를 넘긴다. 검증자는 읽기만 한다
if (spec.commands?.length) {
  const lines = [];
  for (const { shell, command } of spec.commands) {
    if (stopAsked()) break;
    const { code, output, ms, timedOut } = await runShell({ shell, command, cwd: spec.cwd, env, timeoutMs: COMMAND_MS, stopped: stopAsked });
    lines.push(`$ ${command}\n${timedOut ? `${COMMAND_MS / 60_000}분이 지나 멈춤` : `종료 코드 ${code}`} · ${(ms / 1000).toFixed(1)}초\n${condense(output.trim(), { limit: OUTPUT_LIMIT })}`);
  }
  fs.appendFileSync(file('prompt.txt'), `\n\n[확인 명령의 결과 · 허브가 방금 다시 돌림]\n${lines.join('\n\n')}`);
}
if (stopAsked()) await end({ code: null, stopped: true });

const child = spawn(spec.command, spec.args, {
  cwd: spec.cwd, windowsHide: true, env,
  stdio: [fs.openSync(file('prompt.txt'), 'r'), fs.openSync(file('out.jsonl'), 'a'), fs.openSync(file('err.log'), 'a')],
});
Object.assign(state, { cliPid: child.pid ?? null, cliStartedAt: Date.now() });
write('state.json', state);

let reason = null;
const watch = setInterval(() => {
  if (reason) return;
  if (stopAsked()) reason = { stopped: true };
  else if (hookMissing()) reason = { error: '허브 훅이 시작되지 않아 안전을 위해 멈춤' };
  if (reason) killTree(child.pid);
}, 250);
child.on('error', (error) => { clearInterval(watch); end({ code: -1, error: `CLI 를 켜지 못함: ${error.message}` }, before); });
child.on('exit', (code, signal) => { clearInterval(watch); end({ code, signal, ...reason }, before); });
