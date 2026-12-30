// 처음 설치 화면의 모델 이름: 켤 때 옛 버전으로 답했어도 로그인 상태가 바뀌거나 '다시 확인' 을 누르면 지금 도는 버전으로 바로잡히는지.
// 옛 CLI(2.1.352)는 로그인과 상관없이 opus 를 5.5 로, 2.1.354 부터는 5.6 으로 답한다(빈 설정 폴더로 진짜 CLI 에 물어 확인).
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { Live } from '../server/api/live.js';
import { System, systemRoutes } from '../server/api/system.js';
import { stateView } from '../server/core/view.js';
import { later, makeHub } from './helpers.js';

const OLD = { claude: { opus: 'claude-opus-5-5' } };
const NEW = { claude: { opus: 'claude-opus-5-6' } };
const codex = { ok: false, why: '설치되어 있지 않음' };
const OUT = { claude: { ok: false, why: '로그인되어 있지 않음' }, codex };
const LOW = { claude: { ok: true, why: '버전이 낮아 Opus 5.6 을 쓸 수 없음(지금 2.1.352)', fix: 'claude update' }, codex };
const IN = { claude: { ok: true }, codex };

// 막 켠 허브: 첫 로그인 확인과 첫 버전 묻기가 끝났고, 역할을 아직 고르지 않아 처음 설치 화면이 보인다
async function first(t, logins, { watched = true } = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = makeHub();
  h.store.tx(() => h.store.setSetting('roles', null));
  const live = new Live(h.hub, { hello: () => ({}) });
  h.sent = [];
  live.send = (event) => h.sent.push(event);
  Object.defineProperty(live, 'watched', { get: () => watched });
  Object.assign(h, { asked: 0, checked: 0, answer: OLD, logins });
  h.runner.versions = async () => { h.asked += 1; if (h.answer instanceof Error) throw h.answer; return h.answer; };
  h.system = new System({ hub: h.hub, live, base: path.join(import.meta.dirname, '..'), close() {}, check: async () => { h.checked += 1; return structuredClone(h.logins); } });
  h.name = () => stateView(h.hub).models.find((model) => model.id === 'claude-opus').label;
  h.minute = async () => { t.mock.timers.tick(60_000); await later(); await later(); };
  h.press = async () => { const answer = await systemRoutes(h.system).find((route) => route.pattern.test('/api/system/logins')).handle({}); await later(); return answer; };
  await h.system.refreshLogins();
  assert.equal(h.asked, 0, '첫 확인은 묻지 않는다. 켤 때 따로 묻는다');
  await h.hub.refreshVersions();
  assert.equal(h.name(), 'Claude Opus 5.5');
  Object.assign(h, { asked: 0, checked: 0 });
  return h;
}

test("'다시 확인' 을 누르면 로그인 상태가 그대로여도 버전을 다시 묻는다", async (t) => {
  const h = await first(t, IN);
  h.answer = NEW;
  assert.deepEqual(await h.press(), IN);
  assert.equal(h.asked, 1);
  assert.equal(h.name(), 'Claude Opus 5.6');
});

for (const [what, from] of [['로그인하면', OUT], ['버전을 올리면', LOW]]) {
  test(`첫 화면을 보는 동안 ${what} 누르지 않아도 이름이 바로잡힌다`, async (t) => {
    const h = await first(t, from);
    Object.assign(h, { answer: NEW, logins: IN });
    await h.minute();
    assert.equal(h.asked, 1);
    assert.equal(h.name(), 'Claude Opus 5.6');
    assert.ok(h.sent.includes('change'), '화면에 알린다');
  });
}

test('바뀐 것이 없거나 Codex 만 바뀌면 버전을 묻지 않는다', async (t) => {
  const h = await first(t, OUT);
  await h.minute();
  h.logins = { ...OUT, codex: { ok: true } };
  await h.minute();
  assert.equal(h.checked, 2, '로그인은 확인했다');
  assert.equal(h.asked, 0);
});

test('첫 화면을 보고 있지 않거나 역할을 고른 뒤에는 1분마다 로그인을 확인하지 않는다', async (t) => {
  const away = await first(t, OUT, { watched: false });
  await away.minute();
  assert.equal(away.checked, 0);
  t.mock.timers.reset();
  const h = await first(t, OUT);
  h.store.tx(() => h.store.setSetting('roles', { owner: { id: 'claude-opus', effort: null } }));
  await h.minute();
  assert.equal(h.checked, 0);
});

test('버전을 묻다 실패하거나 답이 늦어도 로그인 확인은 된다. 새 버전을 지어내지 않는다', async (t) => {
  const h = await first(t, OUT);
  Object.assign(h, { answer: new Error('못 물음'), logins: IN });
  assert.deepEqual(await h.press(), IN);
  assert.equal(h.name(), 'Claude Opus', '모르면 버전 없이 보인다');
  h.hub.refreshVersions = () => new Promise(() => {});
  assert.deepEqual(await h.press(), IN, '답을 기다리지 않는다');
  h.hub.refreshVersions = async () => { throw new Error('고장'); };
  assert.deepEqual(await h.press(), IN);
  assert.deepEqual(h.system.logins, IN);
});

test('아직 옛 버전으로 돌면 5.5 그대로 보인다', async (t) => {
  const h = await first(t, OUT);
  h.logins = LOW;
  await h.minute();
  assert.equal(h.asked, 1);
  assert.equal(h.name(), 'Claude Opus 5.5');
});
