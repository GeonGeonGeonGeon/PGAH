// Codex 모델 목록을 설치된 CLI 에서 받아 쓰는지. 묻지 못하면 파일의 목록을 쓰고, 이미 골라 둔 모델은 어떤 때에도 사라지지 않아야 한다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Live } from '../server/api/live.js';
import { System } from '../server/api/system.js';
import { Hub } from '../server/core/hub.js';
import { block, limitFor } from '../server/core/limits.js';
import { modelFor, setRoles } from '../server/core/models.js';
import { stateView } from '../server/core/view.js';
import { readModels } from '../server/runner/codex-server.js';
import { MODELS, later, makeHub, prompts } from './helpers.js';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const item = (model, more = {}) => ({ model, label: model.toUpperCase(), efforts: EFFORTS, hidden: false, ...more });
const filed = MODELS.filter((model) => model.provider === 'codex');
const ALL = filed.map((model) => item(model.model));
const NEW = item('gpt-9-nova', { label: 'GPT-9 Nova', efforts: ['low', 'high'] });
const haiku = { id: 'claude-haiku', effort: null };
const pickAll = (hub, choice) => setRoles(hub, { owner: choice, lead: haiku, worker: haiku, verifier: 'off' });

async function room(answer) {
  const h = makeHub();
  h.answer = answer;
  h.runner.models = async () => { if (h.answer instanceof Error) throw h.answer; return h.answer; };
  h.ask = async (next) => { h.answer = next; await h.hub.refreshModels(); };
  h.shown = () => stateView(h.hub).models;
  h.one = (id) => h.shown().find((model) => model.id === id);
  // 같은 DB 로 다시 켠 허브. 아직 Codex 에 묻지 않았다
  h.again = () => new Hub({ store: h.store, blobs: h.hub.blobs, runner: h.runner, attachments: h.hub.attachments, profiles: h.profiles, prompts, models: MODELS, config: h.hub.config, now: h.hub.now });
  await h.hub.refreshModels();
  return h;
}

// ── CLI 에 묻기 ── 진짜 Codex 대신 답을 정해 둔 app-server 를 깔아 readModels 의 길을 그대로 지난다
async function install(t, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-목록-'));
  const old = { APPDATA: process.env.APPDATA, PATH: process.env.PATH };
  t.after(() => { for (const [name, value] of Object.entries(old)) if (value === undefined) delete process.env[name]; else process.env[name] = value; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const [bin, root] = process.platform === 'win32' ? [path.join(dir, 'npm'), path.join(dir, 'npm')] : [path.join(dir, 'bin'), path.join(dir, 'lib')];
  const script = path.join(root, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', '@openai', 'codex', 'package.json'), '{"type":"commonjs"}');
  fs.writeFileSync(script, `require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    const say = (message) => process.stdout.write(JSON.stringify({ id, ...message }) + '\\n');
    if (method === 'initialize') return say({ result: {} });
    if (method === 'initialized') return;
    if (method !== 'model/list') throw new Error('모델 목록만 물어야 함: ' + method);
    ${body}
  });`);
  if (process.platform === 'win32') process.env.APPDATA = dir; else process.env.PATH = `${bin}${path.delimiter}${old.PATH}`;
}
const cli = (model, more = {}) => ({ id: model, model, displayName: model, hidden: false, supportedReasoningEfforts: EFFORTS.map((reasoningEffort) => ({ reasoningEffort, description: '' })), ...more });

test('CLI 의 답을 여러 쪽까지 읽고, 이름을 다듬고, 허브가 쓰지 않는 강도는 뺀다', async (t) => {
  const first = [cli('gpt-9-nova', { displayName: 'GPT-9-Nova', supportedReasoningEfforts: ['ultra', 'high', 'low', 'persistent'].map((reasoningEffort) => ({ reasoningEffort })) })];
  const second = [cli('gpt-hidden', { hidden: true, supportedReasoningEfforts: undefined })];
  await install(t, `say({ result: params.cursor === 'p2' ? { data: ${JSON.stringify(second)}, nextCursor: null } : { data: ${JSON.stringify(first)}, nextCursor: 'p2' } });`);
  assert.deepEqual(await readModels(), [
    { model: 'gpt-9-nova', label: 'GPT-9 Nova', hidden: false, efforts: ['low', 'high'] },
    { model: 'gpt-hidden', label: 'gpt-hidden', hidden: true, efforts: [] },
  ]);
});

for (const [what, body] of [
  ['그 물음을 모르는 옛 CLI', "say({ error: { code: -32601, message: 'unknown method' } });"],
  ['답 없이 끝남', 'process.exit(3);'],
  ['빈 목록', 'say({ result: { data: [], nextCursor: null } });'],
  ['모양이 다름', "say({ result: { models: ['gpt-9'] } });"],
  ['모델 이름이 없음', 'say({ result: { data: [{ displayName: 1 }] } });'],
  ['모두 숨김', `say({ result: { data: [${JSON.stringify(cli('gpt-x', { hidden: true }))}] } });`],
  ['끝나지 않는 쪽', `say({ result: { data: [${JSON.stringify(cli('gpt-x'))}], nextCursor: 'more' } });`],
]) test(`쓸 수 없는 답은 오류로 알린다: ${what}`, async (t) => { await install(t, body); await assert.rejects(readModels()); });

// ── 목록 ──
test('CLI 의 목록을 쓴다. 새 모델이 나오고, 파일에 있던 모델은 id·이름·계열이 그대로다', async () => {
  const h = await room([NEW, ...ALL, item('codex-auto-review', { hidden: true })]);
  const codex = h.shown().filter((model) => model.provider === 'codex');
  assert.deepEqual(codex[0], { id: 'gpt-9-nova', provider: 'codex', label: 'GPT-9 Nova', efforts: ['low', 'high'], blocked: null });
  assert.deepEqual(codex.slice(1), filed.map(({ id, provider, label, efforts }) => ({ id, provider, label, efforts, blocked: null })));
  assert.equal(h.one('codex-auto-review'), undefined, '숨긴 것');
  assert.deepEqual(h.shown().slice(0, 3).map((model) => model.id), ['claude-opus', 'claude-sonnet', 'claude-haiku']);
  pickAll(h.hub, { id: 'gpt-9-nova', effort: 'high' });
  assert.throws(() => pickAll(h.hub, { id: 'gpt-9-nova', effort: 'max' }), /강도가 없습니다/);
});

test('강도는 CLI 의 것을 따르고, 알려 주지 않으면 파일의 것을 쓴다', async () => {
  const h = await room([item(filed[0].model, { efforts: ['low'] }), item(filed[1].model, { efforts: [] })]);
  assert.deepEqual(h.one(filed[0].id).efforts, ['low']);
  assert.deepEqual(h.one(filed[1].id).efforts, filed[1].efforts);
});

test('묻지 못하면 파일의 목록 그대로이고 막힌 것으로 알리지 않는다', async () => {
  const plain = MODELS.map(({ id, provider, label, efforts }) => ({ id, provider, label, efforts, blocked: null }));
  assert.deepEqual(stateView(makeHub().hub).models, plain, '아직 묻지 않음');
  const h = await room(new Error('못 물음'));
  assert.deepEqual(h.shown(), plain);
  await h.ask([NEW]);
  assert.notDeepEqual(h.shown(), plain);
  await h.ask(new Error('못 물음'));
  assert.deepEqual(h.shown(), plain, '알던 목록도 남기지 않는다');
});

test('CLI 가 알려 주지 않은 모델은 까닭과 함께 남고, 고르거나 돌리는 것은 막지 않는다', async () => {
  const h = await room([NEW]);
  const { id } = filed[0];
  assert.match(h.one(id).blocked, /Codex 의 모델 목록에 없습니다/);
  assert.equal(h.one('gpt-9-nova').blocked, null);
  pickAll(h.hub, { id, effort: 'high' });
  const { root } = h.issue();
  assert.equal(h.live(root).spec.model, filed[0].model);
  await h.ask([NEW, ...ALL]);
  assert.equal(h.one(id).blocked, null, '다시 알려 주면 풀린다');
});

// ── 골라 둔 모델 ──
test('골라 둔 새 모델은 다시 켠 직후, 묻지 못할 때, 목록에서 빠졌을 때도 그대로 돈다', async () => {
  const h = await room([NEW, ...ALL]);
  pickAll(h.hub, { id: 'gpt-9-nova', effort: 'high' });
  const saved = h.store.setting('roles');
  const runs = (hub) => modelFor(hub, {}, { role: 'owner' });
  const expected = { provider: 'codex', model: 'gpt-9-nova', effort: 'high' };

  const next = h.again();
  assert.deepEqual(runs(next), expected, '다시 켠 직후');
  assert.equal(stateView(next).models.find((model) => model.id === 'gpt-9-nova').blocked, null);

  await h.ask(new Error('못 물음'));
  assert.deepEqual(runs(h.hub), expected);
  assert.equal(h.one('gpt-9-nova').blocked, null, '모르면 막지 않는다');

  await h.ask(ALL);
  assert.deepEqual(runs(h.hub), expected);
  assert.equal(h.one('gpt-9-nova').label, 'GPT-9 Nova');
  assert.match(h.one('gpt-9-nova').blocked, /목록에 없습니다/);
  assert.deepEqual(runs(h.again()), expected, '빠진 뒤 다시 켜도');
  pickAll(h.hub, saved.owner);
  assert.deepEqual(h.store.setting('roles'), saved, '다른 역할을 바꾸며 함께 저장해도 거절하지 않는다');
  const { root } = h.issue();
  assert.equal(h.live(root).spec.model, 'gpt-9-nova');

  pickAll(h.hub, haiku);
  h.hub.store.update('issues', h.get(root).issue_id, { status: 'done' });
  assert.equal(h.one('gpt-9-nova'), undefined, '아무도 고르지 않았으면 보이지 않는다');
});

test('담당이나 이번 문제에만 골라 둔 모델도 남는다. 숨겨진 것은 까닭 없이 남는다', async () => {
  const h = await room([NEW, item('gpt-8-old'), ...ALL]);
  const agent = h.agent('가', ['a'], { id: 'gpt-9-nova', effort: null });
  const { id } = h.issue();
  h.store.update('issues', id, { models: { worker: { id: 'gpt-8-old', effort: null } } });
  await h.ask([{ ...NEW, hidden: true }, ...ALL.slice(1), { ...ALL[0], hidden: true }]);
  assert.equal(h.one('gpt-9-nova').blocked, null);
  assert.ok(h.one('gpt-8-old').blocked);
  assert.equal(h.one(filed[0].id), undefined, '파일에 있어도 숨긴 것은 뺀다');
  h.store.update('agents', agent, { model: { id: filed[0].id, effort: null } });
  assert.equal(h.one(filed[0].id).blocked, null);
});

test('모델별 한도는 새 모델에도 그 모델에만 걸린다', async () => {
  const h = await room([NEW, ...ALL]);
  h.store.tx(() => block(h.hub, { provider: 'codex', model: 'gpt-9-nova' }, { scope: 'model' }));
  assert.ok(limitFor(h.hub, 'codex', 'gpt-9-nova'));
  assert.equal(limitFor(h.hub, 'codex', filed[0].model), null);
});

// ── Claude ──
test('Claude 는 별칭이 답에서 빠졌을 때만 까닭을 붙인다', async () => {
  const h = await room(ALL);
  const blocked = async (claude) => { h.runner.versions = async () => ({ claude }); await h.hub.refreshVersions(); return h.shown().filter((model) => model.provider === 'claude' && model.blocked).map((model) => model.id); };
  assert.deepEqual(await blocked({}), [], '묻지 못함');
  assert.deepEqual(await blocked({ default: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5' }), [], '기본값이 같은 계열');
  assert.deepEqual(await blocked({ default: 'claude-sonnet-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5' }), ['claude-opus']);
  assert.match(h.one('claude-opus').blocked, /Claude Code 의 모델 목록에 없습니다/);
});

// ── 언제 묻나 ──
test('로그인을 확인한 뒤에 묻고, 로그인이 바뀌거나 다시 확인을 누르면 다시 묻는다. 답을 기다리지 않는다', async () => {
  const h = await room(ALL);
  let asked = 0;
  let logins = { claude: { ok: true }, codex: { ok: true } };
  h.runner.versions = async () => ({});
  h.runner.models = async () => { asked += 1; return h.answer; };
  const system = new System({ hub: h.hub, live: new Live(h.hub, { hello: () => ({}) }), base: path.join(import.meta.dirname, '..'), close() {}, check: async () => structuredClone(logins) });
  const check = async (options) => { await system.refreshLogins(options); await later(); return asked; };
  h.answer = [NEW];
  assert.equal(await check(), 1, '켤 때');
  assert.ok(h.one(filed[0].id).blocked);
  assert.equal(await check(), 1, '바뀐 것이 없음');
  logins = { ...logins, codex: { ok: false, why: '로그인되어 있지 않음' } };
  assert.equal(await check(), 1, '로그인 전에는 묻지 않는다');
  assert.equal(h.one(filed[0].id).blocked, null, '로그아웃하면 앞 계정의 답을 쓰지 않는다');
  logins = { ...logins, codex: { ok: true } };
  assert.equal(await check(), 2, '다시 로그인');
  assert.equal(await check({ asked: true }), 3, '다시 확인');
  h.runner.models = () => new Promise(() => {});
  assert.deepEqual(await system.refreshLogins({ asked: true }), logins, '답이 늦어도 로그인 확인은 끝난다');
});

test('늦게 온 앞의 답은 버린다', async () => {
  const h = await room(ALL);
  let slow;
  h.runner.models = () => new Promise((resolve) => { slow = resolve; });
  const first = h.hub.refreshModels();
  h.runner.models = async () => ALL;
  await h.hub.refreshModels();
  slow([NEW]);
  await first;
  assert.equal(h.one('gpt-9-nova'), undefined);
});
