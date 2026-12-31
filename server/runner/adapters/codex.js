// Codex 어댑터. 모양은 claude.js 와 같다.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseReset } from '../reset-time.js';
import { readLimits, readModels, trustHooks } from '../codex-server.js';
import { codexScript } from '../installed.js';
import { causeOf, vanished, verdictOf } from '../causes.js';
import { quoteSh } from '../shell.js';
import { signatureOf } from './claude.js';
import { failureOf } from '../../core/stall.js';

const quote = (key) => (/^[\w-]+$/.test(key) ? key : JSON.stringify(key));
export function toml(value) {
  if (Array.isArray(value)) return `[${value.map(toml).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).map(([key, item]) => `${quote(key)}=${toml(item)}`).join(',')}}`;
  return JSON.stringify(value);
}
const settings = (values) => Object.entries(values).flatMap(([key, value]) => ['-c', `${key}=${toml(value)}`]);

const LINUX = process.platform !== 'win32';

// 윈도우: 훅은 PowerShell 로 실행된다. 따옴표로 시작하면 조용히 통과하므로 & 로 부른다.
// 리눅스: 로그인 셸($SHELL -lc)로 실행된다(문서). Codex 는 종료 코드 2 에 까닭까지 있어야 막고 다른 실패는 통과시키므로, 훅이 없거나 죽어도 2 와 까닭을 내게 한다
export const hookCommand = ({ node, hook }, linux = LINUX) => (linux
  ? `${quoteSh(node)} ${quoteSh(hook)} || { [ $? = 2 ] || echo '허브 훅이 고장 나 안전을 위해 막았습니다' >&2; exit 2; }`
  : `& "${node.replace(/\\/g, '/')}" "${hook.replace(/\\/g, '/')}"`);

function hookSettings(ctx) {
  const command = hookCommand(ctx);
  const run = (timeout) => [{ type: 'command', command, timeout }];
  return settings({
    'hooks.PreToolUse': [{ matcher: '^(Bash|apply_patch|Edit|Write)$', hooks: run(86400) }],
    'hooks.PostToolUse': [{ matcher: '^(Bash|apply_patch|Edit|Write)$', hooks: run(120) }],
    'hooks.PermissionRequest': [{ hooks: run(60) }],
    'hooks.SessionStart': [{ hooks: run(30) }],
  });
}

// 개인 전역 설정에서 --ignore-user-config 로 안 빠지는 것을 뺀다: 계정에 연결된 앱(사이트 게시, 브라우저 조작 등. 허브 훅도 거치지 않는다)과 플러그인, 위쪽 폴더의 AGENTS.md.
// 전역 ~/.codex/AGENTS.md 를 끄는 방법은 Codex 에 없다
const OWN = { 'features.apps': false, 'features.plugins': false, project_root_markers: [] };

// 허브 훅이 로그인 셸에서 도는 것을 알게 하고(hook.js), 사용자의 셸이 무엇이든 훅은 bash 로 돌게 한다
const ENV = LINUX ? { SHELL: '/bin/bash', HUB_LOGIN_SHELL: '1' } : {};
const SANDBOX = LINUX ? {} : { 'windows.sandbox': 'elevated' };

// 윈도우에서 Codex 의 셸은 PowerShell 5.1 이다. 한글을 CP949 로 읽고, 읽기 전용 샌드박스에서는 내보낼 때도 CP949 라 -Encoding 을 줘도 깨진다
const HABITS = LINUX ? '- 파일은 셸이 아니라 apply_patch 로만 고친다.' : `- 파일은 셸이 아니라 apply_patch 로만 고친다.
- Get-Content 와 Select-String 은 한글을 깨뜨린다. 파일은 cmd /c type "폴더\\파일" 로 읽고(경로는 \\ 로), 찾기는 rg -n "낱말" 경로, 목록은 rg --files 경로 로 한다.`;

// 이미 연 셸에 넣는 글(write_stdin)은 훅을 거치지 않아, node 나 powershell 을 열어 두면 무엇이든 검사 없이 돌릴 수 있다.
// 글을 받는 것은 tty 로 연 명령뿐이라 tty 를 끈다. 오래 걸리는 명령을 빈 글로 기다리거나 Ctrl-C 로 멈추는 것은 그대로 된다.
// Codex 는 모르는 기능 이름을 받으면 켜지지 않으므로, 설치된 버전이 아는지 먼저 묻는다. 모르거나 묻지 못했으면 넣지 않는다
const TTY = 'unified_exec_tty';
const asked = new Map();
export async function ttyOff(script) {
  try {
    const key = `${script} ${fs.statSync(script).mtimeMs}`;
    if (!asked.has(key)) asked.set(key, new Promise((resolve, reject) => { execFile(process.execPath, [script, 'features', 'list'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 }, (error, out) => (error ? reject(error) : resolve(out))); }).catch((error) => { asked.delete(key); throw error; }));
    return new RegExp(`^${TTY}\\s`, 'm').test(await asked.get(key)) ? { [`features.${TTY}`]: false } : {};
  } catch { return {}; }
}

async function command(ctx, session) {
  const hooks = hookSettings(ctx);
  const servers = Object.fromEntries(Object.entries(ctx.servers).map(([name, { type, alwaysLoad, ...server }]) => [`mcp_servers.${quote(name)}`, { ...server, tool_timeout_sec: 86400, default_tools_approval_mode: 'approve' }]));
  const [state, tty] = await Promise.all([trustHooks(hooks, ctx.cache), ttyOff(codexScript())]);
  const args = [codexScript(), 'exec', '--json', '--skip-git-repo-check', '--ignore-user-config', '--web-search', 'live',
    // 새 대화에서만 받는다. 이어 가면 처음 정한 값이 남는다
    ...(session ? [] : ['--no-subagents']), '-C', ctx.cwd,
    '-s', ctx.readOnly ? 'read-only' : 'danger-full-access', '-m', ctx.model, ...(ctx.effort ? ['--effort', ctx.effort] : []),
    // 위험 명령은 on-request 여야 사용자가 허용한 뒤 실제로 돈다. 읽기 전용은 샌드박스 밖으로 나갈 길을 아예 없앤다
    ...settings({ approval_policy: ctx.readOnly ? 'never' : 'on-request', ...SANDBOX, ...OWN, ...tty, ...servers }),
    ...hooks, ...settings({ 'hooks.state': state }),
    ...(session ? ['resume', session] : []), '-'];
  const prompt = session ? ctx.prompt : `${ctx.system}\n${HABITS}\n\n---\n\n${ctx.prompt}`;
  return { command: ctx.node, args, env: ENV, files: { 'prompt.txt': prompt }, hookCheck: true };
}

// 도구도 지침도 없이 글 하나만 받는 짧은 호출. 읽기 전용이고 폴더의 AGENTS.md 도 읽지 않는다
function once(ctx) {
  const args = [codexScript(), 'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--no-subagents', '-C', ctx.cwd, '-s', 'read-only', '-m', ctx.model, ...(ctx.effort ? ['--effort', ctx.effort] : []),
    ...settings({ approval_policy: 'never', ...SANDBOX, ...OWN, project_doc_max_bytes: 0 }), '-'];
  return { command: ctx.node, args, env: {}, files: { 'prompt.txt': `${ctx.system}\n\n---\n\n${ctx.prompt}` } };
}

// '"C:\\…\\powershell.exe" -Command '…'' 의 안쪽 명령. 리눅스는 '/bin/bash -lc '…''. 감싼 따옴표는 posix 규칙을 따른다
export function innerCommand(text, linux = LINUX) {
  const match = String(text).match(linux ? /^\S*sh\s+-l?c\s+([\s\S]+)$/ : /^(?:"[^"]*"|\S+)\s+-Command\s+([\s\S]+)$/);
  if (!match) return String(text);
  let out = '';
  for (const part of match[1].matchAll(linux ? /'([^']*)'|"((?:\\.|[^"\\])*)"|\\?([^'"\\]+|(?<=\\).)/g : /'([^']*)'|"((?:\\.|[^"\\])*)"|([^'"]+)/g)) out += part[1] ?? part[2]?.replace(/\\(["\\$`])/g, '$1') ?? part[3];
  // 훅이 긴 출력을 줄이려고 감싼 명령은 원래 글로 되돌린다. Codex 는 바뀐 명령을 기록에 남긴다
  const wrapped = /trim\.js["'] run (?:"[^"]*"|(?:'[^']*'|\\')+) ([\w+/=]+)(?: bash)?\s*$/.exec(out);
  return wrapped ? Buffer.from(wrapped[1], 'base64').toString('utf8') : out;
}

function toolItem(item) {
  const make = (name, input, extra = {}) => ({ kind: 'tool', callId: item.id, name, command: null, signature: signatureOf(`${name} ${input}`), edit: false, files: [], input: input.slice(0, 1500), ...extra });
  if (item.type === 'command_execution') { const inner = innerCommand(item.command); return make('shell', inner, { command: inner }); }
  if (item.type === 'mcp_tool_call') return make(`mcp__${item.server}__${item.tool}`, JSON.stringify(item.arguments ?? {}));
  if (item.type === 'web_search') return make('WebSearch', item.query || item.action?.query || '');
  if (item.type === 'file_change') {
    // 무엇을 바꿨는지는 적혀 있지 않다. 같은 파일을 고친 것끼리 같은 호출이 되지 않게 번호를 붙인다. 시작과 끝의 번호는 같다
    const [files, changes] = [(item.changes ?? []).map((change) => change.path), JSON.stringify(item.changes ?? [])];
    return make('apply_patch', changes, { edit: true, files, signature: signatureOf(`apply_patch ${item.id} ${changes}`) });
  }
  return null;
}

function events(line) {
  const message = JSON.parse(line);
  if (message.type === 'thread.started') return [{ kind: 'session', id: message.thread_id }];
  if (message.type === 'turn.completed') {
    const usage = message.usage ?? {};
    return [{ kind: 'result', isError: false, text: '', cost: null, tokensCumulative: true, tokens: { input: usage.input_tokens ?? 0, cached: usage.cached_input_tokens ?? 0, output: usage.output_tokens ?? 0 } }];
  }
  if (message.type === 'turn.failed' || message.type === 'error') return [{ kind: 'notice', text: message.error?.message ?? message.message ?? '' }];
  if (message.type !== 'item.started' && message.type !== 'item.completed') return [];
  const { item } = message;
  const done = message.type === 'item.completed';
  if (item.type === 'agent_message') return done && item.text.trim() ? [{ kind: 'text', text: item.text }] : [];
  if (item.type === 'error') return done ? [{ kind: 'notice', text: item.message }] : [];
  const tool = toolItem(item);
  if (!tool) return [];
  if (!done) return item.type === 'web_search' ? [] : [tool];
  const failed = item.status === 'failed' || item.status === 'declined' || Boolean(item.error) || Boolean(item.result?.isError ?? item.result?.is_error) || (item.exit_code ?? 0) !== 0;
  const text = item.aggregated_output ?? item.error?.message ?? item.result?.content?.map((part) => part.text ?? '').join('\n') ?? '';
  return [tool, { kind: 'tool_result', callId: item.id, isError: failed, exitCode: item.exit_code ?? (item.type === 'command_execution' && failed ? -1 : null), text: String(text).slice(0, 2000), ...(item.status === 'declined' && { declined: true }), ...(failed && { failure: failureOf(text) }) }];
}

const LIMIT = /usage limit|usage_limit_reached|rate limit reached|hit your .{0,30}limit|out of credits|(credit|spend) limit|spend cap|quota exceeded/i;
const ONE_MODEL = /switch to another model/i;
const LOGIN = /not logged in|codex login|401 unauthorized|sign in again/i;
// 언제나 적는 안내라 까닭이 아니다
const GREETING = /^Reading (additional input|prompt) from stdin.*$/gm;

// exec --json 은 오류의 글만 주고, 종류(codex_error_info)는 대화 기록 파일의 턴 끝에만 적힌다(0.180 을 가짜 서버로 돌려 확인). 이름 → causes.js 의 kind.
// 없는 이름과 other(연결 끊김도, 요청이 잘못된 것도 이렇게 온다)는 문구로 가린다
const KINDS = {
  usage_limit_exceeded: 'limit', api_key_spend_limit_exceeded: 'limit', project_spend_limit_exceeded: 'limit', organization_spend_limit_exceeded: 'limit', gateway_spend_limit_exceeded: 'limit',
  rate_limit_exceeded: 'rate', server_overloaded: 'service', internal_server_error: 'service', unauthorized: 'login', model_not_found: 'fatal',
  context_window_exceeded: 'mistake', invalid_prompt: 'mistake', bad_request: 'mistake',
};
const TAIL = 256 * 1024;

// 이 대화의 기록 파일에서 방금 받은 오류의 { kind, status }. 파일이 없거나(보조 호출) 모양이 다르면 빈 것.
// 이어 간 대화의 파일에는 앞 실행의 오류도 있어 글이 같은 것만 본다. 중계가 CODEX_* 를 빼고 띄우므로 자리는 늘 홈 폴더다
function savedError(session, message) {
  if (!/^[\w-]+$/.test(session ?? '') || !message) return {};
  try {
    const root = path.join(os.homedir(), '.codex', 'sessions');
    const [name] = fs.globSync(`*/*/*/rollout-*-${session}.jsonl`, { cwd: root });
    if (!name) return {};
    const file = fs.openSync(path.join(root, name), 'r');
    let text;
    try {
      const size = fs.fstatSync(file).size;
      const tail = Buffer.alloc(Math.min(size, TAIL));
      text = tail.toString('utf8', 0, fs.readSync(file, tail, 0, tail.length, size - tail.length));
    } finally { fs.closeSync(file); }
    for (const line of text.split('\n').reverse()) {
      if (!line.includes('"codex_error_info"')) continue;
      let error;
      try { error = JSON.parse(line).payload?.error; } catch { continue; } // 잘린 줄
      if (error?.message !== message) continue;
      const info = error.codex_error_info;
      if (typeof info === 'string') return { kind: KINDS[info] };
      const status = Object.values(info ?? {})[0]?.http_status_code; // { http_connection_failed: { http_status_code: 401 } }
      return Number.isInteger(status) ? { status } : {};
    }
  } catch { /* 읽지 못하면 문구로 가린다 */ }
  return {};
}

async function outcome({ lines, code, stderr, now }) {
  const all = lines.flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  if (code === 0 && all.some((message) => message.type === 'turn.completed')) return {};
  const failed = all.findLast((message) => message.type === 'turn.failed') ?? all.findLast((message) => message.type === 'error');
  const said = (stderr ?? '').replace(GREETING, '');
  const message = String(failed?.error?.message ?? failed?.message ?? verdictOf(said)).trim().slice(-400) ||`CLI 가 종료 코드 ${code} 로 끝남`;
  const { kind, status } = failed ? savedError(all.findLast((item) => item.type === 'thread.started')?.thread_id, failed.error?.message ?? failed.message) : {};
  const cause = causeOf({ kind, status }, { limit: LIMIT.test(message), fatal: /model is not supported/i.test(message), login: LOGIN.test(message) }, message);
  if (cause === 'limit') {
    const reached = (await readLimits().catch(() => [])).filter((item) => item.used >= 1 && item.resetsAt > now).sort((a, b) => b.resetsAt - a.resetsAt)[0];
    return { limit: { scope: ONE_MODEL.test(message) ? 'model' : '*', window: reached?.window ?? null, resetsAt: reached?.resetsAt ?? parseReset(message, now) } };
  }
  if (!kind && !status && /no (saved )?(session|conversation|thread|rollout) found|(session|thread|rollout).{0,40}not found/i.test(message)) return { error: { kind: 'session', message } };
  if (cause === 'fatal' || cause === 'login') return { error: { kind: cause, message } };
  if (!failed && vanished(code, said)) return { error: { kind: 'lost', message } };
  return { error: { ...(cause && cause !== 'mistake' && { kind: cause }), message } };
}

export default {
  id: 'codex', editTool: 'apply_patch', shell: LINUX ? 'bash' : 'powershell', hold: true, start: (ctx) => command(ctx, null), resume: (ctx, session) => command(ctx, session), once, models: readModels, events, outcome,
};
