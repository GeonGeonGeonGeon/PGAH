// 설치된 Claude·Codex 의 버전이 바뀐 때만 한 번 점검하고, 문제가 있으면 그 AI 의 일만 세우고 쉬운 말로 알리는지. 진짜 CLI 와 모델은 쓰지 않는다.
// 답의 모양은 Claude Code 2.1.358 과 Codex 0.180 이 준 것을 줄인 것이다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Precheck, probeClaude, probeCodex } from '../server/runner/precheck.js';
import { Runner } from '../server/runner/runner.js';
import { trustHooks } from '../server/runner/codex-server.js';
import { claudeInstall, codexInstall } from '../server/runner/installed.js';
import claudeAdapter from '../server/runner/adapters/claude.js';
import { issueView } from '../server/core/view.js';
import { waitReason } from '../server/core/schedule.js';
import { job, makeHub } from './helpers.js';

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-점검 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return dir;
}
const PROBLEM = { why: '위험한 명령을 막는 허브의 검사가 걸리지 않음', clue: '받지 않은 훅: PreToolUse' };

// ── 언제 점검하는지 ── 두 CLI 의 버전과 점검 결과를 지어낸다
function room(t, { dataDir = folder(t), ...options } = {}) {
  const make = (name, version) => {
    const it = { name, now: version, file: version, asked: 0, answer: () => null, stamp: () => it.file, version: async () => it.now, fix: (good) => `되돌리기 ${good}` };
    it.probe = async () => { it.asked += 1; return it.answer(); };
    it.change = (next, file = next) => { it.now = next; it.file = file; };
    return it;
  };
  const clis = { claude: make('Claude', '1.0.0'), codex: make('Codex', '0.1.0') };
  const open = () => new Precheck({ dataDir, adapters: {}, context: () => ({}), clis, ...options });
  const check = open();
  const done = async (provider) => { check.hold(provider); await check.settled(provider); return check.hold(provider); };
  return { ...clis, check, done, open, dataDir };
}

test('버전이 바뀐 때만 한 번 점검한다. 허브를 다시 켜도, 같은 버전을 다시 깔아도 또 하지 않는다', async (t) => {
  const { claude, codex, check, done, open } = room(t);
  assert.deepEqual(check.hold('claude'), { hold: 'cli-check:claude' }, '점검하는 동안 기다린다');
  assert.deepEqual(check.hold('claude'), { hold: 'cli-check:claude' });
  assert.equal(await done('claude'), null);
  for (let n = 0; n < 3; n += 1) assert.equal(check.hold('claude'), null);
  assert.deepEqual([claude.asked, codex.asked], [1, 0]);

  assert.equal(open().hold('claude'), null, '다시 켠 허브는 기다리게 하지도 않는다');
  claude.change('1.0.0', '다시 깐 파일');
  assert.equal(await done('claude'), null);
  assert.equal(claude.asked, 1);

  claude.change('1.0.1');
  assert.equal(await done('claude'), null);
  assert.equal(claude.asked, 2);
  assert.equal(await done('codex'), null);
  assert.equal(open().hold('claude') ?? open().hold('codex'), null, '두 AI 의 기록이 서로 지우지 않는다');
});

test('문제가 있으면 그 AI 만 세우고, 버전을 되돌리면 저절로 풀린다', async (t) => {
  const { claude, codex, check, done } = room(t);
  await done('claude');
  claude.answer = () => PROBLEM;
  claude.change('1.1.0');
  assert.deepEqual(await done('claude'), { hold: 'cli-bad:claude' });
  assert.deepEqual(check.trouble('claude'), { name: 'Claude', version: '1.1.0', ...PROBLEM, good: '1.0.0', fix: '되돌리기 1.0.0' });
  assert.equal(claude.asked, 3, '한 번 더 보고 정한다');
  check.hold('claude'); check.hold('claude');
  assert.equal(claude.asked, 3, '버전이 그대로면 다시 점검하지 않는다');
  assert.equal(await done('codex'), null);
  assert.deepEqual([codex.asked, check.trouble('codex')], [1, null]);

  claude.change('1.0.0', '되돌린 파일');
  assert.equal(await done('claude'), null);
  assert.deepEqual([claude.asked, check.trouble('claude')], [3, null], '통과했던 버전이다');
});

test('문제가 있던 버전은 허브를 다시 켜면 한 번 더 점검한다. 업데이트한 허브와는 맞을 수 있다', async (t) => {
  const { claude, done, open } = room(t);
  claude.answer = () => PROBLEM;
  await done('claude');
  claude.answer = () => null;
  const next = open();
  assert.deepEqual(next.hold('claude'), { hold: 'cli-check:claude' });
  await next.settled('claude');
  assert.equal(next.hold('claude'), null);
});

test('한 번만 어긋난 것은 문제로 보지 않는다', async (t) => {
  const { claude, done } = room(t);
  claude.answer = () => (claude.asked === 1 ? PROBLEM : null);
  assert.equal(await done('claude'), null);
});

test('점검이 답하지 않으면 기다리지 않고 시작하고, 그동안에도 다른 AI 의 일은 돈다', async (t) => {
  const { claude, check, done } = room(t, { holdMs: 40 });
  let reply;
  claude.answer = () => new Promise((resolve) => { reply = resolve; });
  assert.deepEqual(check.hold('claude'), { hold: 'cli-check:claude' });
  assert.equal(await done('codex'), null);
  assert.deepEqual(check.hold('claude'), { hold: 'cli-check:claude' });
  await new Promise((resolve) => { setTimeout(resolve, 80); });
  assert.equal(check.hold('claude'), null);
  assert.equal(claude.asked, 1, '도는 점검이 있으면 겹쳐 하지 않는다');
  // 늦게라도 문제가 나오면 그다음 실행부터 세운다
  claude.answer = () => PROBLEM;
  reply(PROBLEM);
  await check.settled('claude');
  assert.deepEqual(check.hold('claude'), { hold: 'cli-bad:claude' });
});

test('점검하지 못했으면 시작하게 두고, 나중에 일을 세우지 않고 몇 번만 다시 본다', async (t) => {
  const { claude, done, check, dataDir } = room(t, { againMs: 0 });
  t.mock.method(console, 'error', () => {});
  claude.answer = () => { throw new Error('답 없음'); };
  assert.equal(await done('claude'), null);
  for (let n = 0; n < 6; n += 1) { assert.equal(check.hold('claude'), null); await check.settled('claude'); }
  assert.equal(claude.asked, 3);
  assert.equal(fs.existsSync(path.join(dataDir, 'cli-check.json')), false, '통과한 것으로 적지 않는다');
});

test('설치되지 않았거나 점검할 것이 없는 제공자는 막지 않는다. 기록이 깨져도 돈다', async (t) => {
  const { claude, check, done, dataDir } = room(t);
  claude.file = null;
  assert.equal(check.hold('claude'), null);
  assert.equal(check.hold('fake'), null);
  assert.equal(claude.asked, 0);
  fs.writeFileSync(path.join(dataDir, 'cli-check.json'), '{');
  assert.equal(await done('codex'), null);
});

// ── 무엇을 점검하는지 ── 가짜 CLI 를 진짜로 띄운다. say 는 그 CLI 의 답을 정한다
function cli(t, source) {
  const dir = folder(t);
  const script = path.join(dir, 'cli.mjs');
  fs.writeFileSync(script, `import fs from 'node:fs'; import path from 'node:path'; import { execSync } from 'node:child_process';
const args = process.argv.slice(2); const has = (name) => args.includes(name); const value = (name) => args[args.indexOf(name) + 1];
const fail = (code, text) => { process.stderr.write(text); process.exit(code); };\n${source}`);
  const work = path.join(dir, '일');
  fs.mkdirSync(work);
  const hook = path.join(dir, 'hook.mjs');
  fs.writeFileSync(hook, "import fs from 'node:fs'; import path from 'node:path'; fs.writeFileSync(path.join(process.env.HUB_RUN_DIR, 'hook-ready'), '');");
  const ctx = { cwd: work, system: '', prompt: '', model: 'haiku', effort: 'low', attachments: dir, node: process.execPath, hook, servers: {}, file: (name) => path.join(dir, name), cache: path.join(dir, 'cache.json') };
  return { dir, script, ctx };
}

// Claude Code 처럼 답한다. drop 은 모르는 훅, 훅을 부르지 않는 것은 deaf
const claudeCli = ({ drop = [], deaf = false, bad = '', silent = false, old = false } = {}) => `
if (${JSON.stringify(bad)} && has(${JSON.stringify(bad)})) fail(1, "error: unknown option '${bad}'\\n");
if (has('--resume')) fail(1, 'No conversation found with session ID: ' + value('--resume'));
if (${silent}) fail(1, '잠깐 고장');
const input = fs.readFileSync(0, 'utf8'); fs.writeFileSync('input.txt', input);
const settings = JSON.parse(fs.readFileSync(value('--settings'), 'utf8'));
for (const name of ${JSON.stringify(drop)}) delete settings.hooks[name];
if (!${deaf}) execSync(settings.hooks.SessionStart[0].hooks[0].command);
for (const line of input.trim().split('\\n')) { const { request_id: id, request } = JSON.parse(line); const known = !(${old} && request.subtype === 'get_settings');
  console.log(JSON.stringify({ type: 'control_response', response: known ? { subtype: 'success', request_id: id, response: request.subtype === 'get_settings' ? { effective: settings } : {} } : { subtype: 'error', request_id: id, error: 'Unsupported' } })); }`;
const probeC = (t, options) => {
  const { ctx, script } = cli(t, claudeCli(options));
  const wrap = (built) => ({ ...built, command: process.execPath, args: [script, ...built.args] });
  return { ctx, probe: () => probeClaude({ start: (own) => wrap(claudeAdapter.start(own)), resume: (own, session) => wrap(claudeAdapter.resume(own, session)) }, ctx) };
};

test('Claude: 실행할 때의 인자와 훅을 그대로 받으면 문제가 없다. 사용자의 말을 보내지 않아 모델은 불리지 않는다', async (t) => {
  const { ctx, probe } = probeC(t);
  assert.equal(await probe(), null);
  const sent = fs.readFileSync(path.join(ctx.cwd, 'input.txt'), 'utf8').trim().split('\n').map((line) => JSON.parse(line).type);
  assert.deepEqual([...new Set(sent)], ['control_request']);
  assert.equal(await probeC(t, { old: true }).probe(), null, '설정을 알려 주지 않는 버전은 훅이 불렸는지로 본다');
});

test('Claude: 모르는 인자, 버려진 훅, 불리지 않은 훅을 알아챈다', async (t) => {
  const [option, resume, dropped, deaf] = await Promise.all([{ bad: '--strict-mcp-config' }, { bad: '--resume' }, { drop: ['PostToolUseFailure'] }, { deaf: true }].map((options) => probeC(t, options).probe()));
  assert.match(option.clue, /--strict-mcp-config/);
  assert.match(resume.clue, /--resume/);
  assert.match(dropped.clue, /PostToolUseFailure/);
  assert.match(dropped.why, /허브의 검사가 걸리지 않음/);
  assert.match(deaf.clue, /불리지 않음/);
});

test('Claude: 답을 받지 못했거나 점검만 쓰는 인자가 없어진 것은 문제로 보지 않는다', async (t) => {
  await assert.rejects(probeC(t, { silent: true }).probe(), /Claude 점검/);
  await assert.rejects(probeC(t, { bad: '--input-format' }).probe(), /Claude 점검/);
});

// Codex 처럼 답한다: exec … --help 와 app-server --strict-config
const codexCli = ({ bad = '', field = '', strict = true, broken = false } = {}) => `
if (has('app-server')) {
  if (!${strict}) fail(2, "error: unexpected argument '--strict-config' found\\n");
  if (${broken}) fail(1, '잠깐 고장');
  if (${JSON.stringify(field)} && args.some((item) => item.startsWith(${JSON.stringify(field)}))) fail(1, 'Error: unknown configuration field \`${field}\` for -c/--config. Use a dedicated flag');
  if (!process.env.CODEX_HOME) fail(1, '사용자의 설정을 읽음');
  process.stdin.once('data', () => console.log('{"id":1,"result":{}}'));
} else if (!has('--help')) fail(1, '모델을 부르려 함');
else if (${JSON.stringify(bad)} && has(${JSON.stringify(bad)})) fail(2, "error: unexpected argument '${bad}' found\\n");
else console.log('Usage');`;
const probeX = (t, options, start = null) => {
  const { ctx, script } = cli(t, codexCli(options));
  const built = (session) => ({ command: process.execPath, args: [script, 'exec', ...(session ? [] : ['--no-subagents']), '-c', 'features.apps=false', ...(session ? ['resume', session] : []), '-'], files: {} });
  return probeCodex({ start: start ?? (async () => built(null)), resume: async (own, session) => built(session) }, ctx);
};

test('Codex: 인자·설정·훅을 그대로 받으면 문제가 없고, 모르는 것은 이름까지 알아챈다', async (t) => {
  const three = async () => { throw Object.assign(new Error('x'), { trouble: '허브 훅 4개 가운데 3개만 알아봄' }); };
  const [good, noStrict, flag, resume, field, hooks] = await Promise.all([probeX(t), probeX(t, { strict: false }), probeX(t, { bad: '--no-subagents' }), probeX(t, { bad: 'resume' }), probeX(t, { field: 'features.apps' }), probeX(t, {}, three)]);
  assert.deepEqual([good, noStrict], [null, null]);
  assert.match(flag.clue, /--no-subagents/);
  assert.match(resume.clue, /resume/);
  assert.match(field.clue, /features\.apps/);
  assert.deepEqual([hooks.clue, /검사가 걸리지 않음/.test(hooks.why)], ['허브 훅 4개 가운데 3개만 알아봄', true]);
});

test('Codex: 답이 없는 것은 문제로 보지 않는다', async (t) => {
  await assert.rejects(probeX(t, { broken: true }), /Codex 설정 점검/);
  await assert.rejects(probeX(t, {}, async () => { throw new Error('Codex app-server 응답 없음'); }), /응답 없음/);
});

test('Codex 가 훅 4개를 모두 알아보지 못하면 시작하지 않고, 까닭과 할 일을 말한다', async (t) => {
  const home = folder(t);
  const keys = ['PATH', 'APPDATA'];
  const before = keys.map((key) => process.env[key]);
  t.after(() => keys.forEach((key, index) => { if (before[index] === undefined) delete process.env[key]; else process.env[key] = before[index]; }));
  const WINDOWS = process.platform === 'win32';
  Object.assign(process.env, WINDOWS ? { APPDATA: home } : { PATH: path.join(home, 'bin') });
  const bin = path.join(home, WINDOWS ? 'npm' : 'lib', 'node_modules/@openai/codex/bin');
  fs.mkdirSync(bin, { recursive: true });
  const cache = path.join(home, 'cache.json');
  const answer = (second) => fs.writeFileSync(path.join(bin, 'codex.js'), `require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => { const { id } = JSON.parse(line); if (id === 1) console.log('{"id":1,"result":{}}'); if (id === 2) console.log(JSON.stringify({ id: 2, ...${JSON.stringify(second)} })); });`);
  const hooks = (count) => ({ result: { data: [{ hooks: Array.from({ length: count }, (_, index) => ({ key: `k${index}`, currentHash: `h${index}`, source: 'sessionFlags' })) }] } });
  for (const [second, count] of [[hooks(3), 3], [{ error: { message: 'unknown method hooks/list' } }, 0], [{ result: {} }, 0]]) {
    answer(second);
    await assert.rejects(trustHooks(['a'], cache), (error) => { assert.match(error.message, new RegExp(`4개 가운데 ${count}개만.*허브를 업데이트하거나 Codex 를 앞 버전으로`)); assert.match(error.trouble, new RegExp(`${count}개만`)); return true; });
    assert.equal(fs.existsSync(cache), false);
  }
  answer(hooks(4));
  assert.equal(Object.keys(await trustHooks(['a'], cache)).length, 4);
});

test('되돌리는 명령은 설치한 방식을 따르고 버전을 적는다', () => {
  assert.match(claudeInstall('2.1.358'), /2\.1\.358/);
  assert.match(codexInstall('0.180.0'), /^npm install -g @openai\/codex@0\.180\.0/);
});

test('실행기는 도구 검사를 먼저 보고, 그다음 그 제공자의 버전을 본다', async (t) => {
  const { claude, check } = room(t);
  const runner = new Runner({ dataDir: folder(t), config: {}, port: 0 });
  runner.precheck = check;
  assert.deepEqual(runner.blocked('claude'), { hold: 'checking' });
  assert.equal(claude.asked, 0);
  runner.copy = { state: 'new', dir: 'x' };
  claude.answer = () => PROBLEM;
  assert.deepEqual(runner.blocked('claude'), { hold: 'cli-check:claude' });
  await check.settled('claude');
  assert.deepEqual([runner.blocked('claude'), runner.trouble('claude').version, runner.blocked('fake')], [{ hold: 'cli-bad:claude' }, '1.0.0', null]);
});

// ── 화면 ──
const TROUBLE = { name: 'Claude', version: '2.2.0', ...PROBLEM, good: '2.1.358', fix: 'claude install 2.1.358' };

test('새 버전에 문제가 있으면 그 AI 의 일만 기다리고, 까닭과 할 일을 한 번 알린 뒤 고치면 저절로 시작한다', () => {
  const h = makeHub();
  h.agent('가', ['a']);
  h.agent('나', ['b'], { id: 'gpt-6-luna', effort: null });
  const issues = ['가', '나'].map((name) => ({ name, ...h.issue(name) }));
  for (const { root } of issues) h.card(root, 'L1');
  let state = 'check';
  h.runner.blocked = (provider) => (provider === 'claude' && state ? { hold: `cli-${state}:claude` } : null);
  h.runner.trouble = (provider) => (provider === 'claude' && state === 'bad' ? TROUBLE : null);
  for (const { name, root } of issues) { h.ok(root, 'delegate', { assignments: [job(name, [name])] }); h.end(root); }
  const [a, b] = issues.map(({ name, root }) => h.child(root, name));
  const { id } = issues[0];
  assert.deepEqual([h.status(a), h.status(b)], ['queued', 'running'], 'Codex 의 일은 돈다');
  const reason = () => waitReason(h.hub, h.get(a));
  assert.deepEqual(reason(), { why: 'Claude 의 새 버전을 점검하는 중 · 끝나면 시작', by: null, needsMe: false });
  const told = () => issueView(h.hub, id).messages.filter((message) => message.kind === 'waiting');
  assert.equal(told().length, 0);

  state = 'bad';
  h.advance(1000); h.advance(1000);
  assert.equal(reason().needsMe, true);
  assert.match(reason().why, /Claude 2\.2\.0 버전이 허브와 맞지 않아 시작하지 않음.*claude install 2\.1\.358/);
  assert.equal(issueView(h.hub, id).assignments.find((item) => item.id === a).line, reason().why);
  assert.equal(told().length, 1);
  assert.match(told()[0].text, /무엇이 문제인지: 위험한 명령을 막는[\s\S]*하실 일: [\s\S]*claude install 2\.1\.358 [\s\S]*저절로 다시 점검/);

  // 허브를 다시 켜면 다시 점검한다. 같은 말을 되풀이하지 않는다
  state = 'check'; h.advance(1000);
  state = 'bad'; h.advance(1000);
  assert.equal(told().length, 1);
  assert.equal(h.status(b), 'running');

  state = null; h.advance(1000);
  assert.equal(h.status(a), 'running');
});
