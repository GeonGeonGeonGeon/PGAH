// 다른 문제의 검증 배정이 함께 돌 때: 셋 이상이 한 시험 파일에서 만남, 앞의 것이 끊김, 계획에 적은 시험 경로, 아직 없는 새 시험 파일. 토큰을 쓰지 않는다.
// 한 문제 안의 자리 다툼은 seats.test.js 가, 다른 문제의 검증 둘이 함께 시작하는 것은 parallel.test.js 가 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHub, job, done, later } from './helpers.js';
import { makeLab, until } from './lab.js';
import { retry, stop, stopIssue } from '../server/core/control.js';
import { waitReason } from '../server/core/schedule.js';

const SHARED = 'test/helpers.js';
const own = (n) => `test/issue-${n}.test.js`;

// 문제마다 검증 담당에게 제 시험 파일과 함께 쓰는 시험 파일을 맡긴다
function checks(count) {
  const h = makeHub();
  h.agent('테스트');
  const list = Array.from({ length: count }, (_, index) => {
    const { id, root } = h.issue(`문제 ${index}`);
    h.card(root, 'L1');
    h.ok(root, 'delegate', { assignments: [job('테스트', [own(index), SHARED])] }); h.end(root);
    return { issue: id, root, id: h.child(root, '테스트') };
  });
  return { h, list, ids: list.map((item) => item.id) };
}
const finish = (h, id, extra = {}) => { h.ok(id, 'report', done('끝', extra)); h.end(id); };
const holders = (h, file = SHARED) => h.store.all('SELECT assignment_id AS id FROM seats WHERE path = ? AND released_at IS NULL', file).map((item) => item.id);
const calm = (h) => assert.equal(h.store.one('SELECT (SELECT count(*) FROM seats WHERE released_at IS NULL) + (SELECT count(*) FROM seat_waits) AS n').n, 0, '남은 자리와 기다림이 없다');

test('다른 문제의 검증 넷이 한 시험 파일에서 만나면 하나씩 차례로 고치고, 기다리는 동안 새로 온 것이 앞지르지 못한다', () => {
  const { h, ids } = checks(4);
  assert.deepEqual(ids.map(h.status), Array(4).fill('running'), '넷이 함께 시작한다');
  ids.forEach((id, index) => h.take(id, own(index)));
  const [a, b, c, d] = ids;
  h.take(a, SHARED);
  for (const id of [b, c, d]) h.sleep(id, SHARED);

  for (const [index, id] of ids.entries()) {
    assert.deepEqual(holders(h), [id]);
    assert.deepEqual(ids.slice(index).map(h.status), ['running', ...Array(3 - index).fill('queued')], '한 번에 하나만 깨어난다');
    for (const behind of ids.slice(index + 1)) assert.equal(h.get(behind).hold_ref, id, '지금 막고 있는 배정을 가리킨다');
    if (index === 1) {
      const { root } = h.issue('늦게 온 문제');
      h.card(root, 'L1');
      h.ok(root, 'delegate', { assignments: [job('테스트', ['test/late.test.js', SHARED])] }); h.end(root);
      const late = h.child(root, '테스트');
      assert.equal(h.status(late), 'running', '같은 파일을 기다리는 줄이 있어도 시작은 바로 한다');
      h.take(late, 'test/late.test.js');
      h.blocked(late, SHARED);
      finishLate(h, late);
    }
    finish(h, id);
  }
  calm(h);
});
// 막힌 파일을 두고 끝냈다고 하면 한 번 되묻고 받는다
function finishLate(h, id) { h.refused(id, 'report', done(), /막힌 파일이 남았습니다/); finish(h, id); }

// 앞의 배정이 끝까지 가지 못하는 여러 길. 모두 앞의 것이 자리를 쥔 채, 뒤의 둘이 기다리는 데서 시작한다
const CUTS = {
  '사용자가 배정을 멈춤': (h, { id }) => stop(h.hub, id),
  '사용자가 문제를 통째로 멈춤': (h, { issue }) => stopIssue(h.hub, issue),
  '고칠 수 없는 오류': (h, { id }) => h.end(id, { code: 1, outcome: { error: { kind: 'fatal', message: '안 됨' } } }),
  '같은 오류가 되풀이됨': (h, { id }) => { for (let n = 0; n < 3; n += 1) { h.end(id, { code: 1, outcome: { error: { message: '오류' } } }); if (n < 2) h.advance(60_000); } },
  '실행이 되풀이해 사라짐': (h, { id }) => { h.advance(1); for (let n = 0; n < 3; n += 1) { h.end(id, { code: null, lost: true }); if (n < 2) h.advance(600_000); } },
  '보고 없이 두 번 끝냄': (h, { id }) => { h.end(id); h.end(id); },
};
for (const [how, cut] of Object.entries(CUTS)) {
  test(`앞의 검증이 끊기면 다른 문제의 뒤의 것이 이어 간다 · ${how}`, async () => {
    const { h, list, ids: [a, b, c] } = checks(3);
    h.take(a, SHARED);
    h.sleep(b, SHARED); h.sleep(c, SHARED);
    cut(h, list[0]);
    await later();
    assert.ok(['failed', 'cancelled'].includes(h.status(a)), `앞의 것이 끝남: ${h.status(a)}`);
    assert.deepEqual([h.status(b), h.status(c), holders(h)], ['running', 'queued', [b]]);
    assert.match(h.prompt(b), /기다리던 파일을 이제 고칠 수 있다: test\/helpers\.js[\s\S]*다시 읽고/);
    // 실패한 것을 그사이 다시 시도하면 줄 뒤에 선다. 줄은 시각 순서라 시계를 흐르게 한다
    if (h.status(a) === 'failed') { h.advance(1000); retry(h.hub, a); assert.equal(h.status(a), 'running'); h.sleep(a, SHARED); }
    finish(h, b);
    assert.equal(h.status(c), 'running');
    finish(h, c);
    if (h.status(a) !== 'cancelled') { assert.equal(h.status(a), 'running'); finish(h, a); }
    calm(h);
  });
}

test('기다리던 가운데 배정이 멈춰도 줄이 끊기지 않는다', async () => {
  const { h, ids: [a, b, c] } = checks(3);
  h.take(a, SHARED);
  h.sleep(b, SHARED); h.sleep(c, SHARED);
  stop(h.hub, b);
  await later();
  assert.deepEqual([h.status(b), h.status(c)], ['cancelled', 'queued']);
  finish(h, a);
  assert.deepEqual([h.status(c), holders(h)], ['running', [c]]);
  finish(h, c);
  calm(h);
});

test('앞의 검증이 답을 기다리거나 한도에 걸려 서면 뒤의 것에 까닭이 보이고, 멈추거나 풀리면 이어 간다', async () => {
  // 사용자의 답을 기다림: 실행이 꺼져 있어도 자리는 쥐고 있고, 사용자가 풀 수 있다고 알린다
  let { h, list, ids: [a, b] } = checks(2);
  h.take(a, SHARED); h.sleep(b, SHARED);
  const asked = { questions: [{ text: '무엇을 할까요', why: '모름', options: ['가', '나'] }] };
  h.ok(a, 'ask_up', asked); h.end(a);
  h.ok(list[0].root, 'ask_user', asked); h.end(list[0].root);
  assert.equal(h.status(a), 'waiting_answer');
  h.advance(3_600_000);
  assert.equal(h.status(b), 'queued');
  const reason = waitReason(h.hub, h.get(b));
  assert.equal(reason.needsMe, true, reason.why);
  stop(h.hub, a);
  await later();
  assert.equal(h.status(b), 'running', '떠 있는 실행이 없는 배정을 멈춰도 바로 놓는다');

  // 한도: 충전되면 앞의 것부터 이어 가고, 끝나면 뒤의 것이 시작한다
  ({ h, ids: [a, b] } = checks(2));
  h.events(a, [{ kind: 'text', text: '일함' }]);
  h.take(a, SHARED); h.sleep(b, SHARED);
  h.end(a, { code: 1, outcome: { limit: { scope: '*', window: 'five_hour', resetsAt: h.hub.now() + 1_000_000 } } });
  assert.deepEqual([h.status(a), h.status(b), holders(h)], ['waiting_limit', 'queued', [a]]);
  for (let n = 0; n < 30 && h.status(a) !== 'running'; n += 1) h.advance(120_000);
  assert.deepEqual([h.status(a), h.status(b)], ['running', 'queued']);
  h.events(a, [{ kind: 'text', text: '일함' }]);
  finish(h, a);
  for (let n = 0; n < 30 && h.status(b) !== 'running'; n += 1) h.advance(120_000);
  assert.equal(h.status(b), 'running');
});

test('다른 문제의 검증끼리 서로 상대의 시험 파일을 기다려도 둘 다 끝난다', () => {
  const { h, list, ids: [a, b] } = checks(2);
  h.take(a, SHARED); h.take(b, 'test/lab.js');
  h.sleep(a, 'test/lab.js');
  h.blocked(b, SHARED, /서로 기다리면 둘 다 멈춥니다[\s\S]*result: partial/);
  finish(h, b, { result: 'partial', cause: 'file' });
  assert.equal(h.status(a), 'running');
  finish(h, a);
  h.ok(list[1].root, 'send_back', { id: b, reason: '나머지' });
  h.take(b, SHARED); finish(h, b);
  calm(h);
});

// ── 계획에 적은 시험 경로 ──
const MINE = 'test/cart.test.js';
// 구현 배정을 끝내고 받아들인 문제
function built(level) {
  const h = makeHub();
  for (const name of ['화면', '서버', '테스트']) h.agent(name);
  const start = (file) => {
    const { root } = h.issue(file);
    const work = level === 'L3' ? [job('화면', ['web', file]), job('서버', ['server', file])] : [job('화면', ['web', file])];
    h.card(root, level);
    if (level === 'L1') h.ok(root, 'delegate', { assignments: work });
    else h.ok(root, 'propose_plan', { level, reason: '여럿', text: '계획', assignments: work });
    h.end(root);
    settle(h, root);
    return root;
  };
  return { h, start };
}
// 돌고 있는 하위를 모두 끝내고 받아들인다. 오너는 깨어 있는 채로 남는다
function settle(h, root) {
  const ids = h.store.all("SELECT id FROM assignments WHERE parent_id = ? AND status = 'running' ORDER BY id", root).map((item) => item.id);
  assert.ok(ids.length);
  for (const id of ids) finish(h, id);
  for (const id of ids) h.ok(root, 'accept', { id });
}
const verify = (h, root, file) => { h.ok(root, 'delegate', { assignments: [job('테스트', [file])] }); h.end(root); return h.child(root, '테스트'); };

for (const level of ['L1', 'L2', 'L3']) {
  test(`${level}: 구현 배정에 적어 둔 시험 파일로 검증·재작업·재확인을 맡기고, 다른 문제의 검증과 함께 돈다`, () => {
    const { h, start } = built(level);
    const roots = [start(MINE), start('test/login.test.js')];
    const first = [verify(h, roots[0], MINE), verify(h, roots[1], 'test/login.test.js')];
    assert.deepEqual(first.map(h.status), ['running', 'running']);
    h.take(first[0], MINE); h.take(first[1], 'test/login.test.js');
    settle(h, roots[0]);
    h.ok(roots[0], 'delegate', { assignments: [job('화면', ['web'])] }); h.end(roots[0]);
    settle(h, roots[0]);
    const again = verify(h, roots[0], MINE);
    assert.deepEqual([again, first[1]].map(h.status), ['running', 'running'], '재확인도 다른 문제의 첫 검증과 함께 돈다');
    h.take(again, MINE);
  });
}

test('계획에 없는 시험 파일이나 test 폴더는 거절되고, 새 계획을 올리면 묻지 않고 이어진다', () => {
  const { h, start } = built('L3');
  const root = start(MINE);
  h.refused(root, 'delegate', { assignments: [job('테스트', ['test'])] }, /계획에 적은 경로 밖입니다: test/);
  h.refused(root, 'delegate', { assignments: [job('테스트', ['test/other.test.js'])] }, /계획에 적은 경로 밖/);
  // 앞의 일이 모두 끝난 뒤의 새 계획은 앞 계획의 경로를 잇지 않는다. 시험 파일을 다시 적지 않으면 재확인이 한 번 거절된다
  h.ok(root, 'propose_plan', { level: 'L3', reason: '재작업', text: '계획', assignments: [job('화면', ['web']), job('서버', ['config'])] }); h.end(root);
  settle(h, root);
  h.refused(root, 'delegate', { assignments: [job('테스트', [MINE])] }, /계획에 적은 경로 밖/);
  h.ok(root, 'propose_plan', { level: 'L3', reason: '재확인', text: '계획', assignments: [job('테스트', [MINE])] }); h.end(root);
  assert.equal(h.status(h.child(root, '테스트')), 'running');
});

// ── 진짜 서버와 훅 ── 문제 셋의 검증이 아직 없는 시험 파일을 받는다. 문제 '가' 는 함께 쓰는 파일을 쥔 채 되풀이해 죽는다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const has = (name) => fs.existsSync(path.join(base, name));
const put = (name, text = '') => fs.writeFileSync(path.join(base, name), text);
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const all = async (api, what) => { while (!['가', '나', '다'].every((name) => has(what + name))) await api.sleep(20); };
export async function owner(api) {
  for (const [, id] of api.prompt.matchAll(/\\[보고 #(\\d+) /g)) await api.tool('accept', { id: Number(id) });
  const name = /\\[사용자 · M\\d+\\]\\n(\\S+)/.exec(api.prompt)?.[1];
  if (name) {
    await api.tool('save_issue', { title: name, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '확인한다' }] });
    await api.tool('delegate', { assignments: [{ to: '테스트', goal: '검증 ' + name, rules: ['R1'], paths: ['test/' + name + '.test.js', 'test/shared.test.js'], readOnly: false, checks: [] }] });
    return;
  }
  if ((await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' })).isError) api.say('기다립니다');
}
export async function lead(api) {
  const memory = 'talk-' + api.session;
  const name = /목표: 검증 (\\S+)/.exec(api.prompt)?.[1] ?? fs.readFileSync(path.join(base, memory), 'utf8');
  put(memory, name);
  if (!has('own-' + name)) {
    const mine = await api.edit('test/' + name + '.test.js', name + '\\n');
    const other = await api.edit('test/helpers.js', 'x');
    put('own-' + name, JSON.stringify({ mine, other }));
    await all(api, 'own-'); // 셋이 함께 떠 있어야 넘어간다
  }
  if (name !== '가') while (!has('taken')) await api.sleep(20);
  if (!read('test/shared.test.js').includes(name)) {
    const { isError } = await api.edit('test/shared.test.js', read('test/shared.test.js') + name + '\\n');
    if (isError) { put('slept-' + name); return; }
  }
  if (name === '가') { put('taken'); while (!has('slept-나') || !has('slept-다')) await api.sleep(20); return api.crash('시험 오류'); }
  await api.tool('report', { result: 'done', summary: name, changedFiles: ['test/shared.test.js'], checks: [], unverified: [] });
}`;

test('진짜 서버: 아직 없는 시험 파일을 받은 다른 문제의 검증 셋이 함께 돌고, 앞의 것이 되풀이해 죽어도 나머지가 이어 쓴다', { timeout: 600_000 }, async (t) => {
  const lab = await makeLab(t, { script: SCRIPT });
  await lab.setup({ 테스트: ['test'] });
  const ids = [];
  for (const name of ['가', '나', '다']) ids.push(await lab.ask(name));
  await until(() => ['가', '나', '다'].every((name) => fs.existsSync(path.join(lab.base, `own-${name}`))), '셋이 함께 떠서 제 파일을 만듦', 90_000);
  for (const name of ['가', '나', '다']) {
    const { mine, other } = JSON.parse(fs.readFileSync(path.join(lab.base, `own-${name}`), 'utf8'));
    assert.equal(mine.isError, false, mine.text);
    assert.match(other.text, /배정받은 경로 밖/, '받지 않은 시험 파일은 고치지 못한다');
    assert.equal(lab.read(`test/${name}.test.js`).toString(), `${name}\n`);
  }
  const slow = 180_000; // 다른 시험이나 배정으로 PC 가 바쁘면 1분을 넘긴다
  await lab.waitFor(ids[0], '테스트', 'failed', slow);
  for (const id of ids.slice(1)) await lab.waitFor(id, '오너', 'reported', slow);
  assert.deepEqual(lab.read('test/shared.test.js').toString().trim().split('\n').sort(), ['가', '나', '다'], '앞의 것이 쓰다 만 줄도, 함께 기다린 둘의 줄도 남는다');
  assert.equal(lab.db('SELECT count(*) AS n FROM seats WHERE released_at IS NULL')[0].n + lab.db('SELECT count(*) AS n FROM seat_waits')[0].n, 0);
  assert.equal(lab.stderr, '');
});
