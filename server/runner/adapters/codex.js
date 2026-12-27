// Codex 어댑터. 모양은 claude.js 와 같다.
import { parseReset } from '../reset-time.js';
import { readLimits, trustHooks } from '../codex-server.js';
import { codexScript } from '../installed.js';

const quote = (key) => (/^[\w-]+$/.test(key) ? key : JSON.stringify(key));
export function toml(value) {
  if (Array.isArray(value)) return `[${value.map(toml).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).map(([key, item]) => `${quote(key)}=${toml(item)}`).join(',')}}`;
  return JSON.stringify(value);
}
const settings = (values) => Object.entries(values).flatMap(([key, value]) => ['-c', `${key}=${toml(value)}`]);

// 훅은 PowerShell 로 실행된다. 따옴표로 시작하면 조용히 통과하므로 & 로 부른다
function hookSettings(ctx) {
  const command = `& "${ctx.node.replace(/\\/g, '/')}" "${ctx.hook.replace(/\\/g, '/')}"`;
  const run = (timeout) => [{ type: 'command', command, timeout }];
  return settings({
    'hooks.PreToolUse': [{ matcher: '^(Bash|apply_patch|Edit|Write)$', hooks: run(86400) }],
    'hooks.PostToolUse': [{ matcher: '^(apply_patch|Edit|Write)$', hooks: run(60) }],
    'hooks.PermissionRequest': [{ hooks: run(60) }],
    'hooks.SessionStart': [{ hooks: run(30) }],
  });
}

// 개인 전역 설정에서 --ignore-user-config 로 안 빠지는 것을 뺀다: 계정에 연결된 앱(사이트 게시, 브라우저 조작 등. 허브 훅도 거치지 않는다)과 플러그인, 위쪽 폴더의 AGENTS.md.
// 전역 ~/.codex/AGENTS.md 를 끄는 방법은 Codex 에 없다
const OWN = { 'features.apps': false, 'features.plugins': false, project_root_markers: [] };

// Codex 의 셸은 PowerShell 5.1 이다. 한글을 CP949 로 읽고, 읽기 전용 샌드박스에서는 내보낼 때도 CP949 라 -Encoding 을 줘도 깨진다
const HABITS = `- 파일은 셸이 아니라 apply_patch 로만 고친다.
- Get-Content 와 Select-String 은 한글을 깨뜨린다. 파일은 cmd /c type "폴더\\파일" 로 읽고(경로는 \\ 로), 찾기는 rg -n "낱말" 경로, 목록은 rg --files 경로 로 한다.`;

async function command(ctx, session) {
  const hooks = hookSettings(ctx);
  const servers = Object.fromEntries(Object.entries(ctx.servers).map(([name, { type, alwaysLoad, ...server }]) => [`mcp_servers.${quote(name)}`, { ...server, tool_timeout_sec: 86400, default_tools_approval_mode: 'approve' }]));
  const args = [codexScript(), 'exec', '--json', '--skip-git-repo-check', '--ignore-user-config', '--web-search', 'live',
    // 새 대화에서만 받는다. 이어 가면 처음 정한 값이 남는다
    ...(session ? [] : ['--no-subagents']), '-C', ctx.cwd,
    '-s', ctx.readOnly ? 'read-only' : 'danger-full-access', '-m', ctx.model, ...(ctx.effort ? ['--effort', ctx.effort] : []),
    // 위험 명령은 on-request 여야 사용자가 허용한 뒤 실제로 돈다. 읽기 전용은 샌드박스 밖으로 나갈 길을 아예 없앤다
    ...settings({ approval_policy: ctx.readOnly ? 'never' : 'on-request', 'windows.sandbox': 'elevated', ...OWN, ...servers }),
    ...hooks, ...settings({ 'hooks.state': await trustHooks(hooks, ctx.cache) }),
    ...(session ? ['resume', session] : []), '-'];
  const prompt = session ? ctx.prompt : `${ctx.system}\n${HABITS}\n\n---\n\n${ctx.prompt}`;
  return { command: ctx.node, args, env: {}, files: { 'prompt.txt': prompt }, hookCheck: true };
}

// 도구도 지침도 없이 글 하나만 받는 짧은 호출. 읽기 전용이고 폴더의 AGENTS.md 도 읽지 않는다
function once(ctx) {
  const args = [codexScript(), 'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--no-subagents', '-C', ctx.cwd, '-s', 'read-only', '-m', ctx.model, ...(ctx.effort ? ['--effort', ctx.effort] : []),
    ...settings({ approval_policy: 'never', 'windows.sandbox': 'elevated', ...OWN, project_doc_max_bytes: 0 }), '-'];
  return { command: ctx.node, args, env: {}, files: { 'prompt.txt': `${ctx.system}\n\n---\n\n${ctx.prompt}` } };
}

// '"C:\\…\\powershell.exe" -Command '…'' 의 안쪽 명령. 감싼 따옴표는 posix 규칙을 따른다
export function innerCommand(text) {
  const match = String(text).match(/^(?:"[^"]*"|\S+)\s+-Command\s+([\s\S]+)$/);
  if (!match) return String(text);
  let out = '';
  for (const part of match[1].matchAll(/'([^']*)'|"((?:\\.|[^"\\])*)"|([^'"]+)/g)) out += part[1] ?? part[2]?.replace(/\\(["\\$`])/g, '$1') ?? part[3];
  // 훅이 긴 출력을 줄이려고 감싼 명령은 원래 글로 되돌린다. Codex 는 바뀐 명령을 기록에 남긴다
  const wrapped = /trim\.js" run "[^"]*" ([\w+/=]+)\s*$/.exec(out);
  return wrapped ? Buffer.from(wrapped[1], 'base64').toString('utf8') : out;
}

function toolItem(item) {
  const make = (name, input, extra = {}) => ({ kind: 'tool', callId: item.id, name, command: null, signature: `${name} ${input}`.slice(0, 600), edit: false, files: [], input: input.slice(0, 1500), ...extra });
  if (item.type === 'command_execution') { const inner = innerCommand(item.command); return make('shell', inner, { command: inner }); }
  if (item.type === 'mcp_tool_call') return make(`mcp__${item.server}__${item.tool}`, JSON.stringify(item.arguments ?? {}));
  if (item.type === 'web_search') return make('WebSearch', item.query || item.action?.query || '');
  if (item.type === 'file_change') { const files = (item.changes ?? []).map((change) => change.path); return make('apply_patch', JSON.stringify(item.changes ?? []), { edit: true, files }); }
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
  return [tool, { kind: 'tool_result', callId: item.id, isError: failed, exitCode: item.exit_code ?? (item.type === 'command_execution' && failed ? -1 : null), text: String(text).slice(0, 2000) }];
}

const LIMIT = /usage limit|usage_limit_reached|rate limit reached|hit your .{0,30}limit/i;

async function outcome({ lines, code, stderr, now }) {
  const all = lines.flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  if (code === 0 && all.some((message) => message.type === 'turn.completed')) return {};
  const failed = all.findLast((message) => message.type === 'turn.failed') ?? all.findLast((message) => message.type === 'error');
  const message = String(failed?.error?.message ?? failed?.message ?? stderr ?? '').trim().slice(-400) || `CLI 가 종료 코드 ${code} 로 끝남`;
  if (LIMIT.test(message)) {
    const reached = (await readLimits().catch(() => [])).filter((item) => item.used >= 1 && item.resetsAt > now).sort((a, b) => b.resetsAt - a.resetsAt)[0];
    return { limit: { scope: '*', window: reached?.window ?? null, resetsAt: reached?.resetsAt ?? parseReset(message, now) } };
  }
  if (/no (saved )?(session|conversation|thread|rollout) found|(session|thread|rollout).{0,40}not found/i.test(message)) return { error: { kind: 'session', message } };
  if (/not logged in|codex login|401 unauthorized|model is not supported/i.test(message)) return { error: { kind: 'fatal', message } };
  return { error: { message } };
}

export default {
  id: 'codex', editTool: 'apply_patch', shell: 'powershell', hold: true, start: (ctx) => command(ctx, null), resume: (ctx, session) => command(ctx, session), once, events, outcome,
};
