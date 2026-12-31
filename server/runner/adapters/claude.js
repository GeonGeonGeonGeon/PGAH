// Claude Code 어댑터. 모든 어댑터는 같은 모양이다: start / resume 은 띄울 명령을, events 는 출력 한 줄을 공통 기록으로, outcome 은 끝난 까닭을 돌려준다.
// (멈추기는 두 CLI 모두 프로세스 트리를 끝내면 되어 runner.js 가 함께 처리한다)
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { parseReset } from '../reset-time.js';
import { claudeCommand } from '../installed.js';
import { causeOf, vanished, verdictOf } from '../causes.js';
import { quoteSh } from '../shell.js';
import { failureOf } from '../../core/stall.js';
import { CHANGING, CHECKED, UNKNOWN } from '../../shared/tools.js';

const forward = (value) => value.replace(/\\/g, '/');
const READ_TOOLS = 'Read,Grep,Glob,WebSearch,WebFetch,Agent';
// 하위 에이전트는 읽기만 하는 Explore 하나만 남긴다
const NO_AGENTS = ['general-purpose', 'claude', 'Plan', 'statusline-setup'].map((name) => `Agent(${name})`).join(',');
const ENV = {
  CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1', CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0', CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: '0',
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  BASH_DEFAULT_TIMEOUT_MS: '1800000', BASH_MAX_TIMEOUT_MS: '7200000',
};

// 개인 전역 지침과 프로젝트 상위 폴더의 지침은 읽지 않게 한다. 프로젝트 폴더 안의 것만 남는다
function outerInstructions(cwd) {
  const list = [forward(path.join(os.homedir(), '.claude/CLAUDE.md')), forward(path.join(os.homedir(), '.claude/rules/**'))];
  for (let dir = path.dirname(cwd); ; dir = path.dirname(dir)) {
    for (const name of ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.claude/CLAUDE.md', '.claude/rules/**']) list.push(forward(path.join(dir, name)));
    if (dir === path.dirname(dir)) return list;
  }
}

// 리눅스에서 훅은 sh 로 실행된다(문서). 경로에 $ 나 ` 가 있어도 그대로 가게 작은따옴표로 감싼다
export const hookCommand = ({ node, hook }, linux = process.platform !== 'win32') => (linux ? `${quoteSh(node)} ${quoteSh(hook)}` : `"${forward(node)}" "${forward(hook)}"`);

function command(ctx, session) {
  const hook = (matcher, mode = '') => ({ matcher, hooks: [{ type: 'command', command: `${hookCommand(ctx)}${mode}`, timeout: 86400, onFailure: 'block' }] });
  const servers = Object.fromEntries(Object.entries(ctx.servers).map(([name, server]) => [name, name === 'hub' ? { type: 'stdio', alwaysLoad: true, ...server } : server]));
  const files = {
    'mcp.json': JSON.stringify({ mcpServers: servers }),
    'settings.json': JSON.stringify({ claudeMdExcludes: outerInstructions(ctx.cwd), hooks: { PreToolUse: [hook(CHECKED.join('|')), hook(UNKNOWN, ' unknown-tool')], PostToolUse: [hook(CHANGING.join('|'))], PostToolUseFailure: [hook(CHANGING.join('|'))] } }),
    'system.md': ctx.system,
    'prompt.txt': ctx.prompt,
  };
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', ctx.model, ...(ctx.effort ? ['--effort', ctx.effort] : []),
    '--setting-sources', 'project,local', '--settings', ctx.file('settings.json'), '--strict-mcp-config', '--mcp-config', ctx.file('mcp.json'),
    '--append-system-prompt-file', ctx.file('system.md'), '--disable-slash-commands', '--disallowedTools', NO_AGENTS,
    ...(ctx.readOnly ? ['--add-dir', ctx.attachments] : []),
    ...(ctx.readOnly
      ? ['--permission-mode', 'dontAsk', '--tools', READ_TOOLS, '--allowedTools', [...Object.keys(ctx.servers).map((name) => `mcp__${name}`), 'WebSearch', 'WebFetch'].join(',')]
      : ['--permission-mode', 'bypassPermissions']),
    ...(session ? ['--resume', session] : [])];
  return { command: claudeCommand(), args, env: ENV, files, hookCheck: false };
}

// 도구도 지침도 없이 글 하나만 받는 짧은 호출
function once(ctx) {
  const files = { 'settings.json': JSON.stringify({ claudeMdExcludes: outerInstructions(ctx.cwd) }), 'system.md': ctx.system, 'prompt.txt': ctx.prompt };
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', ctx.model, ...(ctx.effort ? ['--effort', ctx.effort] : []), '--setting-sources', 'project,local', '--settings', ctx.file('settings.json'),
    '--strict-mcp-config', '--system-prompt-file', ctx.file('system.md'), '--tools', '', '--disable-slash-commands', '--no-session-persistence'];
  return { command: claudeCommand(), args, env: ENV, files };
}

// 목록의 이름(opus 등)은 별칭이라 설치된 CLI 가 새로워지면 도는 모델이 바뀐다. 모델을 부르지 않고 CLI 에게 묻는다.
// → { opus: 'claude-opus-5-6', … }. 묻지 못했거나 알려 주지 않는 버전이면 빈 것
export function resolvedModels(output) {
  const answers = output.split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  const models = answers.find((message) => message?.type === 'control_response')?.response?.response?.models;
  return Object.fromEntries((Array.isArray(models) ? models : []).filter((model) => typeof model.resolvedModel === 'string').map((model) => [model.value, model.resolvedModel]));
}
const versions = () => new Promise((resolve) => {
  // 실행할 때와 같은 설정으로 물어야 같은 모델이 나온다
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--setting-sources', 'project,local', '--strict-mcp-config', '--tools', '', '--disable-slash-commands', '--no-session-persistence'];
  const child = execFile(claudeCommand(), args, { cwd: os.tmpdir(), env: { ...process.env, ...ENV }, windowsHide: true, encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => resolve(resolvedModels(stdout ?? '')));
  child.stdin.on('error', () => {}); // CLI 가 없거나 먼저 끝났다
  child.stdin.end(`${JSON.stringify({ type: 'control_request', request_id: 'versions', request: { subtype: 'initialize' } })}\n`);
});

const textOf = (content) => (typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? `(${part.type})`).join('\n'));
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

// 같은 호출인지 견주는 글(헛돌기, 진척). 길면 자르되, 뒤만 다른 것이 같은 호출이 되지 않게 전체의 해시를 붙인다
const SIGNATURE_LIMIT = 600;
export const signatureOf = (text) => (text.length > SIGNATURE_LIMIT ? `${text.slice(0, SIGNATURE_LIMIT)}#${crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)}` : text);

function toolEvent(block, parent) {
  const { description, ...input } = block.input ?? {};
  const files = [input.file_path ?? input.notebook_path].filter(Boolean);
  return {
    kind: 'tool', callId: block.id, name: block.name, command: typeof input.command === 'string' ? input.command : null,
    signature: signatureOf(`${block.name} ${JSON.stringify(input)}`), edit: EDITS.has(block.name), files, sub: Boolean(parent),
    input: JSON.stringify(input).slice(0, 1500),
  };
}

function events(line) {
  const message = JSON.parse(line);
  if (message.type === 'system' && message.subtype === 'init') return [{ kind: 'session', id: message.session_id, ...(message.model && { model: message.model }) }];
  if (message.type === 'assistant') {
    // 한도·오류 안내는 모델이 아니라 CLI 가 지어낸 말이다
    if (message.message.model === '<synthetic>') return [{ kind: 'notice', text: textOf(message.message.content) }];
    return message.message.content.flatMap((block) => {
      if (block.type === 'tool_use') return [toolEvent(block, message.parent_tool_use_id)];
      return block.type === 'text' && block.text.trim() ? [{ kind: 'text', text: block.text, sub: Boolean(message.parent_tool_use_id) }] : [];
    });
  }
  if (message.type === 'user' && Array.isArray(message.message.content)) {
    return message.message.content.filter((block) => block.type === 'tool_result').map((block) => {
      const text = textOf(block.content);
      const code = text.match(/^Exit code (\d+)/);
      return { kind: 'tool_result', callId: block.tool_use_id, isError: Boolean(block.is_error), exitCode: code ? Number(code[1]) : block.is_error ? null : 0, text: text.slice(0, 2000), ...(block.is_error && { failure: failureOf(text) }) };
    });
  }
  if (message.type === 'rate_limit_event') {
    return Object.entries(message.rate_limit_info?.unifiedWindows ?? {}).map(([window, value]) => ({ kind: 'usage', window, used: value.utilization, resetsAt: value.resetsAt * 1000 }));
  }
  if (message.type === 'result') {
    const usage = message.usage ?? {};
    return [{
      kind: 'result', isError: Boolean(message.is_error), text: String(message.result ?? '').slice(0, 2000), cost: message.total_cost_usd ?? null, tokensCumulative: false,
      tokens: { input: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0), cached: usage.cache_read_input_tokens ?? 0, output: usage.output_tokens ?? 0 },
    }];
  }
  return [];
}

const LIMIT = /hit your\b.{0,40}\blimit|(usage|session|weekly|5-hour|opus|sonnet) limit reached|out of (extra usage|usage credits)|credit balance is too low|requires usage credits/i;
// 다른 모델로 바꾸면 된다고 하는 안내는 지금 쓴 모델만 막힌 것이다
const ONE_MODEL = /requires usage credits|switch to another model/i;
const LOGIN = /please run \/login|claude auth login|not logged in|invalid api key|oauth token|authentication_error|failed to authenticate|(login|session) (has )?expired/i;
// result 의 api_error 와 CLI 가 지어낸 말의 error 에 적히는 이름 → causes.js 의 kind. 2.1.358 을 가짜 서버로 돌려 받은 것만 적는다(oauth_org_not_allowed 는 CLI 안에 든 이름). 없는 이름은 번호와 문구로 가린다
const KINDS = {
  usage_limit_reached: 'limit', connection_failed: 'network', no_credential: 'login',
  billing_error: 'limit', authentication_failed: 'login', oauth_org_not_allowed: 'login', model_not_found: 'fatal',
  invalid_request: 'mistake', overloaded: 'service', rate_limit: 'rate', server_error: 'server',
};
const WINDOW = { five_hour: ['five_hour', '*'], seven_day: ['seven_day', '*'], seven_day_opus: ['seven_day', 'opus'], seven_day_sonnet: ['seven_day', 'sonnet'] };

function outcome({ lines, code, stderr, now }) {
  const all = lines.flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  const result = all.findLast((message) => message.type === 'result');
  // 실패해도 subtype 은 success 일 수 있어 is_error 부터 본다
  if (result && !result.is_error) return {};
  // 결과로 온 글은 CLI 가 고른 까닭이고, stderr 에는 까닭이 아닌 경고도 쌓여 있다
  const text = (result ? String(result.result ?? '') : verdictOf(stderr ?? '')).trim();
  const info = all.findLast((message) => message.type === 'rate_limit_event')?.rate_limit_info;
  // 결과 없이 끝났으면 경고가 앞에 쌓인 stderr 라, 까닭이 있는 끝을 남긴다
  const message = (result ? text.slice(0, 400) : text.slice(-400)) || `CLI 가 종료 코드 ${code} 로 끝남`;
  // 안내 글은 버전마다 달라서, CLI 가 함께 적는 분류와 HTTP 번호를 먼저 본다. 하위 에이전트가 만난 오류는 이 실행이 멈춘 까닭이 아니다
  const sorted = all.findLast((item) => item.type === 'assistant' && item.message?.model === '<synthetic>' && item.error && !item.parent_tool_use_id)?.error;
  const status = result?.api_error_status ?? null;
  const named = KINDS[result?.api_error] ?? KINDS[sorted] ?? null;
  // 429 는 잠깐 몰린 것일 수도 있다. 한도가 거절(rejected)로 왔으면 한도다
  const kind = (named === 'rate' || (!named && status === 429)) && info?.status === 'rejected' ? 'limit' : named;
  const cause = causeOf({ kind, status }, { limit: LIMIT.test(text), fatal: /issue with the selected model/i.test(message), login: LOGIN.test(message) }, message);
  if (cause === 'limit') {
    const [window, scope] = WINDOW[info?.rateLimitType] ?? [];
    const model = text.match(/\b(opus|sonnet) limit/i)?.[1].toLowerCase();
    const byText = parseReset(text, now);
    const byEvent = info?.status === 'rejected' && info.resetsAt ? info.resetsAt * 1000 : null;
    return { limit: { scope: ONE_MODEL.test(text) ? 'model' : model ?? (info?.status === 'rejected' ? scope : null) ?? '*', window: /weekly|week/i.test(text) ? 'seven_day' : /session|5-hour/i.test(text) ? 'five_hour' : window ?? null, resetsAt: byEvent ?? byText } };
  }
  if (!kind && !status && /no conversation found|session .*not found/i.test(message)) return { error: { kind: 'session', message } };
  // 쓸 수 없는 모델(fatal)은 기다려도 풀리지 않는다. 설정을 바꿔야 한다
  if (cause === 'fatal' || cause === 'login') return { error: { kind: cause, message } };
  if (!result && vanished(code, stderr ?? '')) return { error: { kind: 'lost', message } };
  return { error: { ...(cause && cause !== 'mistake' && { kind: cause }), message } };
}

export default { id: 'claude', editTool: 'Edit·Write 도구', shell: 'bash', hold: false, start: (ctx) => command(ctx, null), resume: (ctx, session) => command(ctx, session), once, versions, events, outcome };
