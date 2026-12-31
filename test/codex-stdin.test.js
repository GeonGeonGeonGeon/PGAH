// Codex 가 이미 연 셸에 글을 넣어(write_stdin) 허브의 명령 검사를 피하지 못하는지.
// 설치된 Codex 를 내 PC 의 가짜 모델 서버에 붙여 돌린다. 모델을 부르지 않아 토큰을 쓰지 않는다. Codex 가 없는 PC 에서는 건너뛴다
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import codex, { ttyOff } from '../server/runner/adapters/codex.js';
import { codexScript } from '../server/runner/installed.js';

const OFF = 'features.unified_exec_tty=false';
const MODEL = 'gpt-6-luna';
const folder = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), '허브 코덱스 글 ')); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })); return dir; };

const onlyKnown = async (t) => {
  const dir = folder(t);
  const script = (name, body) => { const file = path.join(dir, name); fs.writeFileSync(file, body); return file; };
  const list = (text) => `if (process.argv.slice(2).join(' ') === 'features list') console.log(${JSON.stringify(text)}); else process.exit(1);`;
  const file = script('again.cjs', 'process.exit(1)');
  const { mtime } = fs.statSync(file);
  const [fresh, old, none, failed] = await Promise.all([script('new.cjs', list('unified_exec   stable  true\nunified_exec_tty   stable  true')), script('old.cjs', list('unified_exec   stable  true')), path.join(dir, 'none.cjs'), file].map(ttyOff));
  assert.deepEqual(fresh, { 'features.unified_exec_tty': false });
  assert.deepEqual(old, {}, '모르는 이름을 넣으면 Codex 가 켜지지 않는다');
  assert.deepEqual([none, failed], [{}, {}]);
  fs.writeFileSync(file, list('unified_exec_tty   stable  true'));
  fs.utimesSync(file, mtime, mtime);
  assert.deepEqual(await ttyOff(file), { 'features.unified_exec_tty': false }, '묻지 못한 것은 기억하지 않고 다시 묻는다');
};

// 모델 대신 정해 둔 코드를 한 번 돌리게 하는 서버
async function fakeModel(t, code) {
  const outputs = [];
  let count = 0;
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (part) => { body += part; }).on('end', () => {
      if (request.method !== 'POST' || !request.url.includes('/responses')) { response.writeHead(404).end('{}'); return; }
      const last = JSON.parse(body).input.filter((item) => /_output$/.test(item.type)).at(-1);
      if (count && last) outputs.push(typeof last.output === 'string' ? last.output : last.output.map((item) => item.text ?? '').join('\n'));
      count += 1;
      const cell = /Script running with cell ID (\S+)/.exec(outputs.at(-1) ?? '')?.[1];
      const id = `c${count}`;
      let item = { type: 'message', id, role: 'assistant', content: [{ type: 'output_text', text: '끝' }] };
      if (count === 1 && code) item = { type: 'custom_tool_call', id, call_id: id, name: 'exec', input: `// @exec: {"yield_time_ms": 60000}\nconst go = async (name, tool, input) => { try { const out = await tools[tool](input); text(name + ': ' + JSON.stringify(out)); return out; } catch (error) { text(name + ' 거부: ' + String(error?.message ?? error)); return {}; } };\n${code}` };
      else if (cell && count < 6) item = { type: 'function_call', id, call_id: id, name: 'wait', arguments: JSON.stringify({ cell_id: cell, yield_time_ms: 20000 }) };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [{ type: 'response.created', response: { id } }, { type: 'response.output_item.done', item }, { type: 'response.completed', response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { outputs, url: `http://127.0.0.1:${server.address().port}/v1` };
}

// 어댑터가 만든 인자 그대로 돌린다. 훅은 받은 것을 적기만 한다
async function runCodex(t, dir, { code = null, session = null, drop = false } = {}) {
  const [work, home, hook, record] = ['work', 'home', 'hook.mjs', `calls-${Date.now()}.jsonl`].map((name) => path.join(dir, name));
  for (const item of [work, home]) fs.mkdirSync(item, { recursive: true });
  fs.writeFileSync(hook, "import fs from 'node:fs'; const call = JSON.parse(fs.readFileSync(0, 'utf8')); fs.appendFileSync(process.env.CALLS, JSON.stringify([call.hook_event_name, call.tool_input?.command]) + '\\n');");
  const ctx = { node: process.execPath, hook, servers: {}, cwd: work, readOnly: false, model: MODEL, effort: null, system: '글', prompt: '물음', cache: path.join(dir, 'trust.json') };
  const built = await (session ? codex.resume(ctx, session) : codex.start(ctx));
  const { outputs, url } = await fakeModel(t, code);
  const args = built.args.flatMap((arg, index, all) => (drop && (arg === OFF || all[index + 1] === OFF) ? [] : [arg]));
  args.splice(args.indexOf('-m'), 0, '-c', 'model_provider="fake"', '-c', `model_providers.fake={name="fake",base_url="${url}",wire_api="responses"}`);
  const child = spawn(built.command, args, { cwd: work, env: { ...process.env, ...built.env, CODEX_HOME: home, CALLS: record }, windowsHide: true, timeout: 150_000 });
  const lines = [];
  child.stdout.setEncoding('utf8').on('data', (part) => lines.push(part));
  child.stderr.resume();
  child.stdin.end(built.files['prompt.txt']);
  const exit = await new Promise((resolve) => { child.on('close', resolve); });
  const events = lines.join('').split('\n').filter(Boolean).flatMap((line) => codex.events(line));
  return { exit, output: outputs.join('\n'), session: events.find((event) => event.kind === 'session')?.id, made: fs.existsSync(path.join(work, 'made.txt')), calls: fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [] };
}

// 받은 글을 그대로 돌리고 끝나는 셸. node -i 는 PC 가 바쁘면 넣은 글에 몇 초씩 늦게 답해 시험이 들쭉날쭉해진다
const SHELL = 'node -e "process.stdin.once(\'data\',(text)=>{eval(String(text));process.exit()})"';
const TYPE = `const shell = await go('열기', 'exec_command', { cmd: ${JSON.stringify(SHELL)}, tty: true });
await go('넣기', 'write_stdin', { session_id: shell.session_id ?? 1, chars: "require('fs').writeFileSync('made.txt', 'x')\\r", yield_time_ms: 30000 });
`;
// 10초 안에 안 끝나는 명령은 번호를 받아 빈 글로 기다린다
const LONG = `await Promise.all([
  go('오래', 'exec_command', { cmd: 'node -e "setTimeout(()=>console.log(6*7),13000)"' }).then((long) => go('기다림', 'write_stdin', { session_id: long.session_id ?? 1, yield_time_ms: 30000 })),
  go('짧게', 'exec_command', { cmd: 'node -p 40+3' }),
]);
`;

const known = codexScript() ? await ttyOff(codexScript()) : {};
const skip = known['features.unified_exec_tty'] === false ? false : '이 기능을 아는 Codex 가 없다';

test('연 셸에 글 넣기', { concurrency: true }, async (t) => {
  await Promise.all([
    t.test('설치된 Codex 가 아는 기능일 때만 끈다', onlyKnown),
    t.test('연 셸에 글을 넣지 못하고, 오래 걸리는 명령과 짧은 명령은 그대로 돈다', { skip }, async (t) => {
      const { exit, output, made, calls } = await runCodex(t, folder(t), { code: TYPE + LONG });
      assert.equal(exit, 0);
      assert.match(output, /열기 거부: .*TTY/i, output);
      assert.match(output, /넣기 거부/);
      assert.equal(made, false);
      assert.match(output, /오래: .*"session_id":\d+/, output);
      assert.match(output, /기다림: .*"exit_code":0.*42/, output);
      assert.match(output, /짧게: .*"exit_code":0.*43/, output);
      for (const command of ['node -e "setTimeout(()=>console.log(6*7),13000)"', 'node -p 40+3']) assert.deepEqual(calls.filter((call) => call[1] === command).map((call) => call[0]), ['PreToolUse', 'PostToolUse'], command);
    }),
    t.test('막기 전에 시작한 대화를 이어 가도 막힌다', { skip }, async (t) => {
      const dir = folder(t);
      const first = await runCodex(t, dir, { drop: true });
      assert.ok(first.session);
      const { exit, output, made } = await runCodex(t, dir, { code: TYPE, session: first.session });
      assert.equal(exit, 0);
      assert.match(output, /열기 거부: .*TTY/i, output);
      assert.equal(made, false);
    }),
    // 이 시험이 실패하면 Codex 가 스스로 막게 된 것이니 어댑터의 설정이 아직 필요한지 다시 본다
    t.test('설정을 빼면 넣은 글이 훅 없이 돈다', { skip }, async (t) => {
      const { output, made, calls } = await runCodex(t, folder(t), { code: TYPE, drop: true });
      assert.equal(made, true, output);
      assert.deepEqual(calls.filter((call) => call[0] === 'PreToolUse').map((call) => call[1]), [SHELL]);
    }),
  ]);
});
