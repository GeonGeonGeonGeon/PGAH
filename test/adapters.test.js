// 두 CLI 의 실제 출력 형식(0단계에서 받은 줄을 줄인 것)과 한도·오류 가려내기
import test from 'node:test';
import assert from 'node:assert/strict';
import claude from '../server/runner/adapters/claude.js';
import codex, { innerCommand, toml } from '../server/runner/adapters/codex.js';
import { inNpm } from '../server/runner/installed.js';
import { parseReset } from '../server/runner/reset-time.js';

const WINDOWS = process.platform === 'win32';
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
  assert.equal(end('API Error: 529 overloaded').error.kind, 'service');
  assert.deepEqual(claude.outcome({ lines: [line({ type: 'result', is_error: false, result: 'The rate limit reached text is fine' })], code: 0, stderr: '', now: NOW }), {});
});

// 글과 분류는 Claude Code 2.1.358 을 내 PC 의 가짜 서버로 돌려 받은 것이다. '기록' 은 이 PC 의 지난 대화에 남은 것, '안내' 는 CLI 안에 든 글이다
test('Claude 가 바깥 환경 때문에 멈춘 것과 고쳐야 하는 오류를 나눈다', () => {
  const end = ({ text, cause, status = null, extra = [] }) => claude.outcome({
    lines: [...extra, cause && { type: 'assistant', error: cause, message: { model: '<synthetic>', content: [{ type: 'text', text }] } }, { type: 'result', subtype: 'success', is_error: true, api_error_status: status, result: text }].filter(Boolean).map(line), code: 1, stderr: '', now: NOW,
  });
  const kind = (item) => { const { limit, error } = end(item); return limit ? 'limit' : error.kind ?? null; };
  const cases = [
    ['network', { text: 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)', cause: 'server_error' }],
    ['network', { text: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", cause: 'server_error' }],
    ['service', { text: 'API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment.', cause: 'server_error', status: 529 }],
    ['service', { text: 'API Error: 500 Internal server error. This is a server-side issue, usually temporary — try again in a moment.', cause: 'server_error', status: 500 }],
    ['service', { text: 'API Error: Request rejected (429) · This request would exceed your rate limit', cause: 'rate_limit', status: 429 }],
    ['login', { text: 'Not logged in · Please run /login', cause: 'authentication_failed' }],
    ['login', { text: 'Invalid API key · Fix external API key', cause: 'authentication_failed', status: 401 }],
    ['login', { text: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again', cause: 'authentication_failed' }], // 기록
    ['login', { text: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again' }],
    ['limit', { text: 'Credit balance is too low', cause: 'billing_error', status: 400 }],
    ['limit', { text: 'Credit balance is too low' }],
    ["limit", { text: "You're out of extra usage" }], ['limit', { text: "You're out of usage credits. Run /usage-credits to continue" }], ['limit', { text: "You've hit your monthly spend limit · /usage-credits to raise it" }], // 안내
    ['fatal', { text: "There's an issue with the selected model (x). It may not exist or you may not have access to it.", cause: 'model_not_found', status: 404 }], // 기록
    [null, { text: 'API Error: 400 something is malformed', cause: 'unknown', status: 400 }],
  ];
  for (const [wanted, item] of cases) assert.equal(kind(item), wanted, item.text);
  // 처음 보는 글이어도 한도가 거절로 왔으면 한도다. 허용인데 429 면 잠깐 몰린 것이다
  const event = (status) => [{ type: 'rate_limit_event', rate_limit_info: { status, rateLimitType: 'five_hour', resetsAt: 1798372800 } }];
  assert.deepEqual(end({ text: '처음 보는 안내', cause: 'rate_limit', status: 429, extra: event('rejected') }), { limit: { scope: '*', window: 'five_hour', resetsAt: 1798372800000 } });
  assert.equal(kind({ text: '처음 보는 안내', cause: 'rate_limit', status: 429, extra: event('allowed') }), 'service');
  assert.equal(end({ text: "You're out of usage credits. Switch to another model" }).limit.scope, 'model');
});

test('CLI 가 까닭을 남기지 않고 끝났으면 사라진 것으로 본다', async (t) => {
  for (const adapter of [claude, codex]) {
    const end = async (code, stderr = '') => (await adapter.outcome({ lines: [], code, stderr, now: NOW })).error.kind ?? null;
    assert.equal(await end(1), 'lost');
    await t.test(`${adapter.id}: PC 를 끌 때`, { skip: !WINDOWS && '윈도우의 종료 코드다. 리눅스의 것은 linux.test.js 가 본다' }, async () => assert.equal(await end(0x40010004, '끄는 중'), 'lost', 'PC 를 끌 때'));
    assert.equal(await end(1, "error: unknown option '--x'"), null, '까닭을 적었으면 고쳐야 하는 오류다');
  }
  assert.equal((await codex.outcome({ lines: [], code: 1, stderr: 'Reading prompt from stdin...\n', now: NOW })).error.kind, 'lost');
});

test('Codex 출력 읽기', () => {
  // 윈도우의 기록. 어디서 돌려도 같게 본다(false = 리눅스의 기록이 아님)
  assert.equal(innerCommand(`"C:\\\\WINDOWS\\\\powershell.exe" -Command 'git --version'`, false), 'git --version');
  assert.equal(innerCommand(`"C:\\\\WINDOWS\\\\powershell.exe" -Command "Get-Content -LiteralPath 'a b.js'; echo \\"x\\""`, false), `Get-Content -LiteralPath 'a b.js'; echo "x"`);
  assert.equal(innerCommand(`"C:\\\\p.exe" -Command 'a '"'"'b'"'"' c'`, false), "a 'b' c");
  const item = { id: 'i1', type: 'command_execution', command: WINDOWS ? `"C:\\\\p.exe" -Command 'npm test'` : "/bin/bash -lc 'npm test'", aggregated_output: 'no', exit_code: 1, status: 'failed' };
  const [tool, result] = codex.events(line({ type: 'item.completed', item }));
  assert.deepEqual([tool.command, result.exitCode, result.isError], ['npm test', 1, true]);
  assert.equal(codex.events(line({ type: 'item.started', item })).length, 1);
  const mcp = codex.events(line({ type: 'item.completed', item: { id: 'i2', type: 'mcp_tool_call', server: 'hub', tool: 'report', arguments: { a: 1 }, result: { content: [{ type: 'text', text: '받음' }] }, error: null, status: 'completed' } }));
  assert.deepEqual([mcp[0].name, mcp[1].isError, mcp[1].text], ['mcp__hub__report', false, '받음']);
  assert.equal(codex.events(line({ type: 'item.completed', item: { id: 'i3', type: 'file_change', changes: [{ path: 'a.js', kind: 'update' }], status: 'completed' } }))[0].edit, true);
  assert.deepEqual(codex.events(line({ type: 'turn.completed', usage: { input_tokens: 9, cached_input_tokens: 4, output_tokens: 2 } }))[0].tokens, { input: 9, cached: 4, output: 2 });
  assert.equal(toml({ 'a b': [1, true, 'x"y'] }), '{"a b"=[1,true,"x\\"y"]}');
});

test('긴 호출은 뒤만 달라도 서명이 다르고, 내용이 같으면 서명도 같다', () => {
  const long = `node -e "${'a;'.repeat(1000)}`;
  const bash = (id, command) => claude.events(line({ type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } }))[0];
  const shell = (id, command, type = 'item.completed') => codex.events(line({ type, item: { id, type: 'command_execution', command, exit_code: 0, status: 'completed' } }))[0];
  for (const call of [bash, shell]) {
    const [one, same, other] = [call('1', `${long}1"`), call('2', `${long}1"`), call('3', `${long}2"`)].map((event) => event.signature);
    assert.equal(one, same);
    assert.notEqual(one, other);
    assert.equal(one.slice(0, 600), other.slice(0, 600));
    assert.ok(one.length < 700, '기록이 커지지 않게 자른다');
  }
  assert.equal(shell('1', long, 'item.started').signature, shell('1', long).signature, '시작과 끝은 같은 호출이다');
  // Codex 의 수정에는 바뀐 내용이 없어 번호로 가린다
  const edit = (id, type) => codex.events(line({ type, item: { id, type: 'file_change', changes: [{ path: 'a.js', kind: 'update' }], status: 'completed' } }))[0].signature;
  assert.equal(edit('4', 'item.started'), edit('4', 'item.completed'));
  assert.notEqual(edit('4', 'item.completed'), edit('5', 'item.completed'));
});

test('Codex 오류 가려내기', async () => {
  const end = (message) => codex.outcome({ lines: [line({ type: 'turn.failed', error: { message } })], code: 1, stderr: '', now: NOW });
  assert.equal((await end("The 'x' model is not supported when using Codex with a ChatGPT account.")).error.kind, 'fatal');
  const kind = async (message) => { const { limit, error } = await end(message); return limit ? 'limit' : error.kind ?? null; };
  // Codex 0.180 을 내 PC 의 가짜 서버로 돌려 받은 글
  assert.equal(await kind('stream disconnected before completion'), 'network');
  assert.equal(await kind('Reconnecting... waiting for network (Connection failed: error sending request)'), 'network');
  assert.equal(await kind('stream disconnected before completion: Incomplete response returned, reason: content_filter'), null, '내용 때문에 끊긴 것은 기다려도 같다');
  for (const text of ['unexpected status 503 Service Unavailable: unavailable, url: http://x', 'Selected model is at capacity. Please try a different model.', 'We’re currently experiencing high demand, which may cause temporary errors.', 'exceeded retry limit, last status: 429 Too Many Requests. Try again later.']) assert.equal(await kind(text), 'service', text);
  assert.equal(await kind('unexpected status 401 Unauthorized: token expired, url: http://x'), 'login');
  assert.equal(await kind('Your access token could not be refreshed. Please log out and sign in again.'), 'login');
  assert.equal(await kind('{"error":{"message":"malformed thing"}}'), null);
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

test('보조 호출과 Codex 실행에 개인 전역 설정이 섞이지 않게 한다', async (t) => {
  const ctx = { model: 'm', effort: null, system: '글', prompt: '물음', cwd: process.cwd(), node: process.execPath, file: (name) => name };
  const line = claude.once(ctx).args.join(' ');
  for (const part of ['--setting-sources project,local', '--strict-mcp-config', '--no-session-persistence', '--tools  ']) assert.ok(line.includes(part), part);
  await t.test('Codex', { skip: !inNpm('@openai/codex/bin/codex.js') && 'Codex 가 npm 으로 깔려 있지 않다' }, () => {
    const args = codex.once(ctx).args.join(' ');
    for (const part of ['--ignore-user-config', 'features.apps=false', 'features.plugins=false', 'project_root_markers=[]', '--ephemeral', '-s read-only']) assert.ok(args.includes(part), part);
  });
});
