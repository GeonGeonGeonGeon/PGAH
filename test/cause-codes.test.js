// 멈춘 까닭을 문구보다 CLI 의 오류 종류와 HTTP 번호로 먼저 가리는지 본다.
// 종류·번호·기록의 모양은 Claude Code 2.1.358 과 Codex 0.180 을 내 PC 의 가짜 서버로 돌려 받은 것이다. 진짜 모델은 부르지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import claude from '../server/runner/adapters/claude.js';
import codex from '../server/runner/adapters/codex.js';

const NOW = Date.parse('2026-12-27T05:00:00Z');
const RESET = 1798372800;
const ODD = '처음 보는 안내'; // 문구가 바뀌어 아무 규칙에도 걸리지 않는 글
const kindOf = ({ limit, error }) => (limit ? 'limit' : error.kind ?? null);

// ── Claude: result 의 api_error·api_error_status, CLI 가 지어낸 말의 error ──
const claudeEnd = ({ text = ODD, api, error, status = null, extra = [] }) => claude.outcome({
  lines: [...extra, error && { type: 'assistant', error, parent_tool_use_id: null, message: { model: '<synthetic>', content: [{ type: 'text', text }] } },
    { type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error', api_error_status: status, ...(api && { api_error: api }), result: text }].filter(Boolean).map((item) => JSON.stringify(item)),
  code: 1, stderr: '', now: NOW,
});
const rejected = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESET } };

test('Claude: 문구가 바뀌거나 비어도 종류와 번호로 까닭을 가린다', () => {
  const cases = [
    ['limit', { api: 'usage_limit_reached', error: 'rate_limit', status: 429 }],
    ['limit', { error: 'rate_limit', status: 429, extra: [rejected] }],
    ['limit', { error: 'billing_error', status: 400 }],
    ['login', { api: 'no_credential', error: 'authentication_failed' }],
    ['login', { error: 'authentication_failed', status: 401 }],
    ['login', { status: 401 }],
    ['network', { api: 'connection_failed', error: 'server_error' }],
    ['network', { api: 'connection_failed' }],
    ['service', { error: 'server_error', status: 500 }],
    ['service', { error: 'server_error', status: 529 }],
    ['service', { status: 503 }],
    ['service', { error: 'rate_limit', status: 429 }],
    ['fatal', { error: 'model_not_found', status: 404 }],
    [null, { api: 'request_too_large', error: 'invalid_request', status: 413 }],
    [null, { error: 'unknown', status: 400 }],
    [null, { api: 'unexpected_response', error: 'unknown' }],
  ];
  for (const text of [ODD, '']) for (const [wanted, item] of cases) assert.equal(kindOf(claudeEnd({ ...item, text })), wanted, JSON.stringify({ ...item, text }));
  assert.deepEqual(claudeEnd({ api: 'usage_limit_reached', error: 'rate_limit', status: 429, extra: [rejected] }), { limit: { scope: '*', window: 'five_hour', resetsAt: RESET * 1000 } }, '충전 시각도 글 없이 안다');
});

test('Claude: 종류와 문구가 다르면 종류를 따르고, 고쳐야 하는 오류를 기다리지 않는다', () => {
  const cases = [
    ['network', { api: 'connection_failed', error: 'server_error', text: 'Not logged in · Please run /login' }],
    ['service', { status: 500, error: 'server_error', text: "You've hit your limit" }],
    ['login', { error: 'authentication_failed', status: 401, text: 'API Error: Connection error.' }],
    ['fatal', { error: 'model_not_found', status: 404, text: 'API Error: Connection refused (ECONNREFUSED)' }],
    [null, { error: 'invalid_request', status: 400, text: 'API Error: 400 upstream is overloaded, connection refused' }],
    [null, { error: 'invalid_request', status: 400, text: "messages.3: 'you hit your limit' is not a valid block" }],
  ];
  for (const [wanted, item] of cases) assert.equal(kindOf(claudeEnd(item)), wanted, item.text);
  // 하위 에이전트가 만난 오류는 이 실행이 멈춘 까닭이 아니다
  const sub = { type: 'assistant', error: 'authentication_failed', parent_tool_use_id: 't1', message: { model: '<synthetic>', content: [] } };
  assert.equal(kindOf(claudeEnd({ text: 'API Error: Connection error.', extra: [sub] })), 'network');
});

test('Claude: 종류도 번호도 없거나 모르는 이름이면 문구로 가린다', () => {
  const cases = [
    ['limit', "You've hit your session limit · resets 6pm (Asia/Seoul)"], ['login', 'Not logged in · Please run /login'],
    ['network', 'API Error: Connection refused (ECONNREFUSED)'], ['service', 'API Error: 529 Overloaded'],
    ['fatal', "There's an issue with the selected model (x)."], ['session', 'No conversation found with session ID: x'], [null, ODD],
  ];
  for (const [wanted, text] of cases) for (const more of [{}, { api: 'brand_new_name', error: 'unknown' }]) assert.equal(kindOf(claudeEnd({ text, ...more })), wanted, `${text} ${JSON.stringify(more)}`);
  // server_error 는 서비스와 인터넷을 가리지 않는다. 나머지는 문구가 가리고, 문구도 모르면 서비스로 본다
  assert.equal(kindOf(claudeEnd({ error: 'server_error', text: 'API Error: Connection refused (ECONNREFUSED)' })), 'network');
  assert.equal(kindOf(claudeEnd({ error: 'server_error' })), 'service');
});

// ── Codex: 대화 기록 파일의 턴 끝에 적히는 codex_error_info ──
const ID = '01a2c58e-4d5f-75d1-a57d-7cb33322c77a';
const turnEnd = (message, info) => ({ timestamp: '2026-12-30T06:06:08.512Z', ordinal: 13, type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', last_agent_message: null, error: { message, codex_error_info: info } } });

// 홈 폴더를 임시로 바꾼다. Codex 도 찾지 못하게 해 남은 사용량을 진짜로 묻지 않는다
function fakeHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-codes-'));
  const kept = Object.fromEntries(['HOME', 'USERPROFILE', 'APPDATA', 'PATH'].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: home, PATH: '' });
  t.after(() => {
    for (const [key, value] of Object.entries(kept)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const dir = path.join(home, '.codex', 'sessions', '2026', '12', '30');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-12-30T15-15-00-${ID}.jsonl`);
  return { file, save: (...rows) => fs.writeFileSync(file, rows.map((row) => `${typeof row === 'string' ? row : JSON.stringify(row)}\n`).join('')) };
}
const codexEnd = (message, id = ID) => codex.outcome({
  lines: [{ type: 'thread.started', thread_id: id }, { type: 'turn.started' }, { type: 'error', message }, { type: 'turn.failed', error: { message } }].map((item) => JSON.stringify(item)), code: 1, stderr: '', now: NOW,
});
const http = (name, status) => ({ [name]: { http_status_code: status } });

test('Codex: 문구가 바뀌어도 대화 기록에 적힌 종류와 번호로 가린다', async (t) => {
  const { save } = fakeHome(t);
  const cases = [
    ['limit', 'usage_limit_exceeded'], ['limit', 'organization_spend_limit_exceeded'],
    ['login', http('http_connection_failed', 401)], ['login', 'unauthorized'],
    ['service', 'server_overloaded'], ['service', 'internal_server_error'], ['service', 'rate_limit_exceeded'], ['service', http('response_too_many_failed_attempts', 429)], ['service', http('http_connection_failed', 503)],
    ['fatal', 'model_not_found'],
    [null, http('http_connection_failed', 403)], [null, 'context_window_exceeded'], [null, 'invalid_prompt'], [null, 'other'],
  ];
  for (const [wanted, info] of cases) { save(turnEnd(ODD, info)); assert.equal(kindOf(await codexEnd(ODD)), wanted, JSON.stringify(info)); }
});

test('Codex: 종류와 문구가 다르면 종류를 따르고, 종류가 말해 주지 않으면 문구로 가린다', async (t) => {
  const { save } = fakeHome(t);
  const cut = 'stream disconnected before completion: error sending request';
  const cases = [
    ['service', 'server_overloaded', 'You’ve hit your usage limit.'],
    ['fatal', 'model_not_found', cut],
    [null, 'invalid_prompt', 'upstream is overloaded, connection refused'],
    ['network', 'other', cut], ['network', 'brand_new_name', cut], ['network', http('response_stream_disconnected', null), cut],
    [null, 'other', 'stream disconnected before completion: Incomplete response returned, reason: content_filter'],
    ['fatal', 'other', `{"detail":"The 'x' model is not supported when using Codex with a ChatGPT account."}`],
    ['limit', 'rate_limit_exceeded', 'Rate limit reached for x. Please try again in 2h.'],
  ];
  for (const [wanted, info, text] of cases) { save(turnEnd(text, info)); assert.equal(kindOf(await codexEnd(text)), wanted, `${JSON.stringify(info)} ${text}`); }
});

test('Codex: 앞 실행의 오류를 이번 까닭으로 읽지 않고, 기록이 없거나 깨졌으면 문구로 가린다', async (t) => {
  const { file, save } = fakeHome(t);
  save(turnEnd('앞 실행의 오류', 'usage_limit_exceeded'));
  assert.equal(kindOf(await codexEnd(ODD)), null);
  save(turnEnd(ODD, 'usage_limit_exceeded'), turnEnd(ODD, 'server_overloaded'));
  assert.equal(kindOf(await codexEnd(ODD)), 'service', '마지막 것을 본다');
  save({ type: 'response_item', payload: { text: 'x'.repeat(600_000) } }, turnEnd(ODD, 'server_overloaded'), '{"codex_error_info" 깨진 줄');
  assert.equal(kindOf(await codexEnd(ODD)), 'service', '긴 기록은 끝만 읽는다');
  const down = 'unexpected status 503 Service Unavailable';
  save('깨진 기록');
  assert.equal(kindOf(await codexEnd(down)), 'service');
  fs.rmSync(file);
  for (const id of [ID, undefined, '../../x']) assert.equal(kindOf(await codexEnd(down, id)), 'service');
});
