// 두 CLI 의 실제 출력 형식(0단계에서 받은 줄을 줄인 것)과 한도·오류 가려내기
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import claude from '../server/runner/adapters/claude.js';
import codex, { innerCommand, toml } from '../server/runner/adapters/codex.js';
import { parseReset } from '../server/runner/reset-time.js';

const line = (value) => JSON.stringify(value);
const NOW = Date.parse('2026-12-27T05:00:00Z'); // 서울 14:00

test('Claude 출력 읽기', () => {
  assert.deepEqual(claude.events(line({ type: 'system', subtype: 'init', session_id: 's1' })), [{ kind: 'session', id: 's1' }]);
  const [tool] = claude.events(line({ type: 'assistant', message: { model: 'claude-haiku-5-5', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test', description: '시험' } }] }, parent_tool_use_id: null }));
  assert.deepEqual([tool.kind, tool.callId, tool.command, tool.signature], ['tool', 't1', 'npm test', 'Bash {"command":"npm test"}']);
  const result = (block) => claude.events(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', ...block }] } }))[0];
  assert.deepEqual([result({ content: 'ok' }).exitCode, result({ content: 'ok' }).isError], [0, false]);
  assert.equal(result({ content: 'Exit code 3\nboom', is_error: true }).exitCode, 3);
  assert.equal(result({ content: '거부됨', is_error: true }).exitCode, null);
  assert.deepEqual(claude.events(line({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your session limit" }] } })).map((event) => event.kind), ['notice'], 'CLI 가 지어낸 말은 모델의 답이 아니다');
  const usage = claude.events(line({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { seven_day: { utilization: 0.64, resetsAt: 1798372800 } } } }));
  assert.deepEqual(usage, [{ kind: 'usage', window: 'seven_day', used: 0.64, resetsAt: 1798372800000 }]);
});

test('Claude 한도·오류 가려내기', () => {
  const end = (result, extra = [], code = 1) => claude.outcome({ lines: [...extra, { type: 'result', subtype: 'success', is_error: true, result }].map(line), code, stderr: '', now: NOW });
  assert.deepEqual(end("You've hit your session limit · resets 6pm (Asia/Seoul)"), { limit: { scope: '*', window: 'five_hour', resetsAt: Date.parse('2026-12-27T09:00:00Z') } });
  assert.deepEqual(end("You've hit your weekly limit · resets Dec 30, 9:30am (Asia/Seoul)").limit, { scope: '*', window: 'seven_day', resetsAt: Date.parse('2026-12-30T00:30:00Z') });
  assert.equal(end("You've hit your Opus limit · resets 6pm (Asia/Seoul)").limit.scope, 'opus');
  const rejected = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day_sonnet', resetsAt: 1798372800 } };
  assert.deepEqual(end("You've hit your limit", [rejected]).limit, { scope: 'sonnet', window: 'seven_day', resetsAt: 1798372800000 });
  assert.equal(end("There's an issue with the selected model (x). It may not exist").error.kind, 'fatal');
  assert.equal(end('No conversation found with session ID: x').error.kind, 'session');
  assert.equal(end('API Error: 529 overloaded').error.kind, undefined);
  assert.deepEqual(claude.outcome({ lines: [line({ type: 'result', is_error: false, result: 'The rate limit reached text is fine' })], code: 0, stderr: '', now: NOW }), {});
});

test('Codex 출력 읽기', () => {
  assert.equal(innerCommand(`"C:\\\\WINDOWS\\\\powershell.exe" -Command 'git --version'`), 'git --version');
  assert.equal(innerCommand(`"C:\\\\WINDOWS\\\\powershell.exe" -Command "Get-Content -LiteralPath 'a b.js'; echo \\"x\\""`), `Get-Content -LiteralPath 'a b.js'; echo "x"`);
  assert.equal(innerCommand(`"C:\\\\p.exe" -Command 'a '"'"'b'"'"' c'`), "a 'b' c");
  const item = { id: 'i1', type: 'command_execution', command: `"C:\\\\p.exe" -Command 'npm test'`, aggregated_output: 'no', exit_code: 1, status: 'failed' };
  const [tool, result] = codex.events(line({ type: 'item.completed', item }));
  assert.deepEqual([tool.command, result.exitCode, result.isError], ['npm test', 1, true]);
  assert.equal(codex.events(line({ type: 'item.started', item })).length, 1);
  const mcp = codex.events(line({ type: 'item.completed', item: { id: 'i2', type: 'mcp_tool_call', server: 'hub', tool: 'report', arguments: { a: 1 }, result: { content: [{ type: 'text', text: '받음' }] }, error: null, status: 'completed' } }));
  assert.deepEqual([mcp[0].name, mcp[1].isError, mcp[1].text], ['mcp__hub__report', false, '받음']);
  assert.equal(codex.events(line({ type: 'item.completed', item: { id: 'i3', type: 'file_change', changes: [{ path: 'a.js', kind: 'update' }], status: 'completed' } }))[0].edit, true);
  assert.deepEqual(codex.events(line({ type: 'turn.completed', usage: { input_tokens: 9, cached_input_tokens: 4, output_tokens: 2 } }))[0].tokens, { input: 9, cached: 4, output: 2 });
  assert.equal(toml({ 'a b': [1, true, 'x"y'] }), '{"a b"=[1,true,"x\\"y"]}');
});

test('Codex 오류 가려내기', async () => {
  const end = (message) => codex.outcome({ lines: [line({ type: 'turn.failed', error: { message } })], code: 1, stderr: '', now: NOW });
  assert.equal((await end("The 'x' model is not supported when using Codex with a ChatGPT account.")).error.kind, 'fatal');
  assert.equal((await end('stream disconnected before completion')).error.kind, undefined);
  assert.deepEqual(await codex.outcome({ lines: [line({ type: 'turn.completed' })], code: 0, stderr: '', now: NOW }), {});
});

test('충전 시각 글 읽기', () => {
  const at = (text) => { const value = parseReset(text, NOW); return value && new Date(value).toISOString(); };
  assert.equal(at('resets 6pm (Asia/Seoul)'), '2026-12-27T09:00:00.000Z');
  assert.equal(at('resets 1pm (Asia/Seoul)'), '2026-12-28T04:00:00.000Z', '이미 지난 시각이면 다음 날이다');
  assert.equal(at('resets Jan 2, 9am (UTC)'), '2027-01-02T09:00:00.000Z', '해를 넘긴다');
  assert.equal(at('Claude AI usage limit reached|1798372800'), '2026-12-27T12:00:00.000Z');
  assert.equal(at('Please try again in 2 hours 5 minutes'), '2026-12-27T07:05:00.000Z');
  assert.equal(at('usage limit reached'), null);
});

test('보조 호출과 Codex 실행에 개인 전역 설정이 섞이지 않게 한다', async () => {
  const ctx = { model: 'm', effort: null, system: '글', prompt: '물음', cwd: process.cwd(), node: process.execPath, file: (name) => name };
  const line = claude.once(ctx).args.join(' ');
  for (const part of ['--setting-sources project,local', '--strict-mcp-config', '--no-session-persistence', '--tools  ']) assert.ok(line.includes(part), part);
  if (!fs.existsSync(path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@openai', 'codex'))) return;
  const args = codex.once(ctx).args.join(' ');
  for (const part of ['--ignore-user-config', 'features.apps=false', 'features.plugins=false', 'project_root_markers=[]', '--ephemeral', '-s read-only']) assert.ok(args.includes(part), part);
});
