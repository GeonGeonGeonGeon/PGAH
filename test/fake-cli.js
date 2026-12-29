// CLI 흉내. 대본(HUB_FAKE_SCRIPT 모듈)의 owner/lead/worker 함수를 턴마다 부른다. 훅과 도구 다리는 진짜를 쓴다.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const dir = process.env.HUB_RUN_DIR;
const server = path.join(JSON.parse(fs.readFileSync(path.join(dir, 'spec.json'), 'utf8')).code, 'server'); // 진짜 CLI 처럼 사본을 부른다
const session = process.argv[2] || crypto.randomUUID();
const emit = (event) => fs.writeSync(1, `${JSON.stringify(event)}\n`);
const prompt = fs.readFileSync(0, 'utf8');
if (process.env.HUB_FAKE_ONCE) {
  const { once } = await import(pathToFileURL(process.env.HUB_FAKE_SCRIPT));
  emit({ kind: 'text', text: await once(prompt) });
  emit({ kind: 'result', isError: false, cost: 0.01, tokens: { input: 1, cached: 0, output: 1 } });
  process.exit(0);
}
const tools = JSON.parse(fs.readFileSync(path.join(dir, 'tools.json'), 'utf8'));
const names = tools.map((tool) => tool.name);
const role = tools.some((tool) => tool.inputSchema.properties.findings) ? 'verifier' : names.includes('propose_plan') ? 'owner' : names.includes('delegate') ? 'lead' : 'worker';
emit({ kind: 'session', id: session });

let bridge; let nextId = 0; const waiting = new Map();
function callBridge(method, params) {
  if (!bridge) {
    bridge = spawn(process.execPath, [path.join(server, 'mcp', 'bridge.js'), dir], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    readline.createInterface({ input: bridge.stdout }).on('line', (line) => { const message = JSON.parse(line); waiting.get(message.id)?.(message.result); });
  }
  const id = nextId += 1;
  return new Promise((resolve) => { waiting.set(id, resolve); bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
}
// 훅의 답: 거부 이유(denied), 바꾼 명령(command), 고친 뒤의 지적(problem)
const hook = (toolName, input, callId, event = 'PreToolUse') => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(server, 'runner', 'hook.js')], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.on('close', () => { const said = out ? JSON.parse(out) : {}; resolve({ denied: said.hookSpecificOutput?.permissionDecisionReason, command: said.hookSpecificOutput?.updatedInput?.command, problem: said.reason, notes: said.hookSpecificOutput?.additionalContext }); });
  child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: session, tool_name: toolName, tool_use_id: callId, tool_input: input, cwd: process.cwd() }));
});
const record = (name, input, extra, result) => {
  const callId = crypto.randomUUID();
  emit({ kind: 'tool', callId, name, signature: `${name} ${JSON.stringify(input)}`, ...extra });
  return Object.assign((value) => { emit({ kind: 'tool_result', callId, ...result?.(value), ...value }); return value; }, { callId });
};

const api = {
  prompt, role, session,
  say: (text) => emit({ kind: 'text', text }),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  async tool(name, args) {
    const finish = record(`mcp__hub__${name}`, args, {});
    const result = await callBridge('tools/call', { name, arguments: args });
    finish({ isError: result.isError, text: result.content[0].text });
    return { text: result.content[0].text, isError: result.isError };
  },
  async shell(command) {
    const finish = record('Bash', { command }, { command });
    const { denied, command: changed } = await hook('Bash', { command }, finish.callId);
    if (denied) return finish({ isError: true, exitCode: null, text: denied });
    const done = spawnSync('bash', ['-c', changed ?? command], { encoding: 'utf8', windowsHide: true });
    // 진짜 CLI 처럼 끝난 뒤에도 훅을 부르고, 훅의 말을 결과에 붙인다. Claude 는 실패한 명령을 다른 이름으로 알린다
    const { notes } = await hook('Bash', { command }, finish.callId, done.status ? 'PostToolUseFailure' : 'PostToolUse');
    return finish({ isError: done.status !== 0, exitCode: done.status, text: [`${done.stdout}${done.stderr}`, notes].filter(Boolean).join('\n') });
  },
  async edit(file, text) {
    const finish = record('Edit', { file_path: file }, { edit: true, files: [file] });
    const { denied } = await hook('Edit', { file_path: path.resolve(file) }, finish.callId);
    if (denied) return finish({ isError: true, text: denied });
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, text);
    const { problem, notes } = await hook('Edit', { file_path: path.resolve(file) }, finish.callId, 'PostToolUse');
    return finish({ isError: false, text: [problem ?? 'ok', notes].filter(Boolean).join('\n') });
  },
  async read(file) {
    const finish = record('Read', { file_path: file }, {});
    const { denied } = await hook('Read', { file_path: path.resolve(file) });
    return finish(denied ? { isError: true, text: denied } : { isError: false, text: fs.readFileSync(file, 'utf8') });
  },
  limit: (resetsAt) => { emit({ kind: 'notice', text: '한도', limit: { scope: '*', window: 'five_hour', resetsAt } }); process.exit(1); },
  // kind: 어댑터가 가려낸 까닭(network, service, login). 없으면 보통 오류
  crash: (message, kind) => { emit({ kind: 'notice', text: message, error: { message, kind } }); process.exit(1); },
};

const script = await import(pathToFileURL(process.env.HUB_FAKE_SCRIPT));
await script[role](api);
emit({ kind: 'result', isError: false, cost: 0.01, tokens: { input: 1, cached: 0, output: 1 } });
bridge?.kill();
process.exit(0);
