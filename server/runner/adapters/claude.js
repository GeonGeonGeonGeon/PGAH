// Claude Code 어댑터. 모든 어댑터는 같은 모양이다: start / resume 은 띄울 명령을, events 는 출력 한 줄을 공통 기록으로, outcome 은 끝난 까닭을 돌려준다.
// (멈추기는 두 CLI 모두 프로세스 트리를 끝내면 되어 runner.js 가 함께 처리한다)
import os from 'node:os';
import path from 'node:path';
import { parseReset } from '../reset-time.js';
import { claudeCommand } from '../installed.js';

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

function command(ctx, session) {
  const hook = (matcher) => [{ matcher, hooks: [{ type: 'command', command: `"${forward(ctx.node)}" "${forward(ctx.hook)}"`, timeout: 86400, onFailure: 'block' }] }];
  const servers = Object.fromEntries(Object.entries(ctx.servers).map(([name, server]) => [name, name === 'hub' ? { type: 'stdio', alwaysLoad: true, ...server } : server]));
  const files = {
    'mcp.json': JSON.stringify({ mcpServers: servers }),
    'settings.json': JSON.stringify({ claudeMdExcludes: outerInstructions(ctx.cwd), hooks: { PreToolUse: hook('Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Read|Grep|Glob'), PostToolUse: hook('Edit|Write|MultiEdit') } }),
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

const textOf = (content) => (typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? `(${part.type})`).join('\n'));
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function toolEvent(block, parent) {
  const { description, ...input } = block.input ?? {};
  const files = [input.file_path ?? input.notebook_path].filter(Boolean);
  return {
    kind: 'tool', callId: block.id, name: block.name, command: typeof input.command === 'string' ? input.command : null,
    signature: `${block.name} ${JSON.stringify(input)}`.slice(0, 600), edit: EDITS.has(block.name), files, sub: Boolean(parent),
    input: JSON.stringify(input).slice(0, 1500),
  };
}

function events(line) {
  const message = JSON.parse(line);
  if (message.type === 'system' && message.subtype === 'init') return [{ kind: 'session', id: message.session_id }];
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
      return { kind: 'tool_result', callId: block.tool_use_id, isError: Boolean(block.is_error), exitCode: code ? Number(code[1]) : block.is_error ? null : 0, text: text.slice(0, 2000) };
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

const LIMIT = /hit your\b.{0,30}\blimit|usage limit reached|(session|weekly|5-hour|opus|sonnet) limit reached/i;
const WINDOW = { five_hour: ['five_hour', '*'], seven_day: ['seven_day', '*'], seven_day_opus: ['seven_day', 'opus'], seven_day_sonnet: ['seven_day', 'sonnet'] };

function outcome({ lines, code, stderr, now }) {
  const all = lines.flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  const result = all.findLast((message) => message.type === 'result');
  // 실패해도 subtype 은 success 일 수 있어 is_error 부터 본다
  if (result && !result.is_error) return {};
  const text = String(result?.result ?? stderr ?? '').trim();
  if (LIMIT.test(text)) {
    const info = all.findLast((message) => message.type === 'rate_limit_event')?.rate_limit_info;
    const [window, scope] = WINDOW[info?.rateLimitType] ?? [];
    const named = text.match(/\b(opus|sonnet) limit/i)?.[1].toLowerCase();
    const byText = parseReset(text, now);
    const byEvent = info?.status === 'rejected' && info.resetsAt ? info.resetsAt * 1000 : null;
    return { limit: { scope: named ?? (info?.status === 'rejected' ? scope : null) ?? '*', window: /weekly|week/i.test(text) ? 'seven_day' : /session|5-hour/i.test(text) ? 'five_hour' : window ?? null, resetsAt: byEvent ?? byText } };
  }
  const message = text.slice(0, 400) || `CLI 가 종료 코드 ${code} 로 끝남`;
  if (/no conversation found|session .*not found/i.test(message)) return { error: { kind: 'session', message } };
  if (/please run \/login|invalid api key|not logged in|oauth token|authentication_error|issue with the selected model/i.test(message)) return { error: { kind: 'fatal', message } };
  return { error: { message } };
}

export default { id: 'claude', editTool: 'Edit·Write 도구', shell: 'bash', hold: false, start: (ctx) => command(ctx, null), resume: (ctx, session) => command(ctx, session), once, events, outcome };
