// 클로드 모델 이름에 실제로 도는 버전이 붙는지. 저장된 선택·한도·GPT 이름은 그대로여야 한다.
import assert from 'node:assert/strict';
import test from 'node:test';
import claude, { resolvedModels } from '../server/runner/adapters/claude.js';
import { limitFor } from '../server/core/limits.js';
import { assignmentDetail, stateView } from '../server/core/view.js';
import { MODELS, done, job, later, makeHub } from './helpers.js';

const NOW = { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5' };
const labels = (h) => stateView(h.hub).models.map((model) => model.label);
const plain = MODELS.map((model) => model.label);
const gpt = MODELS.filter((model) => model.provider === 'codex').map((model) => model.label);

async function room(versions = { claude: NOW }) {
  const h = makeHub();
  h.asked = 0;
  h.answer = versions;
  h.runner.versions = async () => { h.asked += 1; return h.answer; };
  await h.hub.refreshVersions();
  return h;
}

test('CLI 의 답에서 별칭마다 실제 모델을 읽는다. 알려 주지 않으면 빈 것이다', () => {
  const answer = (models) => JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'versions', response: { models } } });
  assert.deepEqual(resolvedModels(`경고\n${answer([{ value: 'opus', resolvedModel: 'claude-opus-5-6' }, { value: 'haiku' }])}\n`), { opus: 'claude-opus-5-6' });
  for (const output of ['', 'null\n', '오류', answer(undefined)]) assert.deepEqual(resolvedModels(output), {}, output);
});

test('목록의 클로드 이름에 버전이 붙고, GPT 이름과 저장에 쓰는 값은 그대로다', async () => {
  const h = await room();
  assert.deepEqual(labels(h), ['Claude Opus 5.6', 'Claude Sonnet 5.6', 'Claude Haiku 5.5', ...gpt]);
  assert.deepEqual(h.hub.models.shown().map(({ label, ...model }) => model), MODELS.map(({ label, ...model }) => model));
  assert.equal(stateView(h.hub).roles.owner.id, 'claude-haiku');
});

test('버전을 모르면 붙이지 않는다', async () => {
  assert.deepEqual(labels(makeHub()), plain, '아직 묻지 않음');
  const h = await room();
  h.runner.versions = async () => { throw new Error('못 물음'); };
  await h.hub.refreshVersions();
  assert.deepEqual(labels(h), plain, '묻지 못하면 옛 버전을 남기지 않는다');
  assert.equal(labels(await room({ claude: { opus: 'claude-sonnet-5-6' } }))[0], 'Claude Opus', '별칭이 다른 계열을 가리킴');
  assert.deepEqual(labels(await room({ claude: { opus: 'claude-opus-4-20250514', haiku: 'claude-haiku-4-5-20251001' } })).slice(0, 3), ['Claude Opus 4', 'Claude Sonnet', 'Claude Haiku 4.5'], '날짜는 버전이 아니다');
});

test('배정은 그때 실제로 쓴 버전을 보인다. CLI 가 새로워져도 지난 배정은 바뀌지 않는다', async () => {
  const h = await room();
  h.agent('가', ['a']);
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('가', ['a'])] });
  const lead = h.child(root, '가');
  const shown = () => assignmentDetail(h.hub, lead).model.label;
  assert.equal(shown(), 'Claude Haiku', '기록이 없는 실행에는 지금 버전을 붙이지 않는다');

  const [session] = claude.events(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1', model: NOW.haiku }));
  h.events(lead, [session]);
  h.events(lead, [session]);
  assert.equal(shown(), 'Claude Haiku 5.5');
  assert.equal(h.store.one("SELECT count(*) AS n FROM events WHERE kind = 'model'").n, 1, '같은 것은 한 번만 적는다');
  await later();
  assert.equal(h.asked, 1, '아는 것과 같으면 다시 묻지 않는다');
  h.ok(lead, 'report', done()); h.end(lead);

  // 오너의 실행에서 새 버전이 보이면 목록도 다시 묻는다
  h.answer = { claude: { ...NOW, haiku: 'claude-haiku-6' } };
  h.events(root, [{ ...session, id: 's2', model: 'claude-haiku-6' }]);
  await later();
  assert.equal(h.asked, 2);
  assert.equal(labels(h)[2], 'Claude Haiku 6');
  assert.equal(assignmentDetail(h.hub, root).model.label, 'Claude Haiku 6');
  assert.equal(shown(), 'Claude Haiku 5.5', '지난 배정');
  assert.equal(h.get(lead).model, 'haiku', '배정에 남는 값은 별칭 그대로');
});

test('모델별 한도는 버전과 상관없이 계열로 가른다', async () => {
  const h = await room();
  h.store.insert('limits', { provider: 'claude', scope: 'opus', window: 'seven_day', resets_at: null, active: 1, kind: 'limit', created_at: 1 });
  assert.ok(limitFor(h.hub, 'claude', 'opus'));
  assert.equal(limitFor(h.hub, 'claude', 'sonnet'), null);
  assert.equal(h.hub.models.family('claude', 'opus'), 'opus');
});
