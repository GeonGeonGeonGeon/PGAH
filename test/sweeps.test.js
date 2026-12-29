// 도는 턴 없이 멈춘 배정이 뒤에 띄워 둔 스크립트를 끝내는 동안 허브가 꺼졌다 켜질 때. 메모리 안의 허브로 보고, 진짜 프로세스는 undo-lab.test.js 가 본다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hub } from '../server/core/hub.js';
import { retry, stop } from '../server/core/control.js';
import { holdersOf } from '../server/core/paths.js';
import { sweepingIds } from '../server/core/sweeps.js';
import { job, later, makeHub } from './helpers.js';

const X = 'src/a/x.js';
// 답을 기다리느라 도는 턴이 없는 담당과, 똑같이 기다리는 옆 담당. sweeps 에 끝내라고 받은 실행 번호와 끝내는 손잡이가 쌓인다
function given(t) {
  const h = makeHub();
  const sweeps = [];
  h.runner.sweep = (runs) => new Promise((resolve, reject) => { sweeps.push({ runs, resolve, reject }); });
  h.agent('화면', ['src']);
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: ['src/a', 'src/b'].map((dir) => job('화면', [dir], { goal: dir })) }); h.end(root);
  const [a, b] = h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").map((item) => item.id);
  h.take(a, X);
  for (const id of [a, b]) { h.ok(id, 'ask_up', { questions: [{ text: '무엇으로 할까요?', why: '정해지지 않음', options: ['하나', '둘'] }] }); h.end(id); }
  h.end(root);
  const runsOf = (id) => h.store.all('SELECT id FROM runs WHERE assignment_id = ? ORDER BY id DESC', id).map((run) => run.id);
  // 같은 DB 로 새 허브를 켠다. 앞 허브는 갑자기 꺼져, 끝내던 일이 돌아오지 않는다
  const reopen = () => { const { hub } = h; const next = new Hub({ ...hub, models: hub.models.list }); t.after(() => next.stop()); return next; };
  const holding = (hub = h.hub) => [holdersOf(hub, h.project).some((item) => item.id === a), Boolean(h.store.one('SELECT id FROM seats WHERE path = ? AND released_at IS NULL', X))];
  return { h, a, b, sweeps, runsOf, reopen, holding };
}

test('끝내는 동안과 다시 켠 뒤 다 끝날 때까지 파일을 놓지 않고, 멈춘 배정의 실행만 이어서 끝낸다', async (t) => {
  const { h, a, sweeps, runsOf, reopen, holding } = given(t);
  stop(h.hub, a);
  assert.deepEqual(sweeps.map((item) => item.runs), [runsOf(a)]);
  assert.deepEqual(holding(), [true, true]);
  const next = reopen();
  assert.deepEqual(holding(next), [true, true], '일을 시작하기 전부터 막는다');
  next.start();
  assert.deepEqual(sweeps.map((item) => item.runs), [runsOf(a), runsOf(a)], '옆 배정의 실행은 넣지 않는다');
  assert.deepEqual(holding(next), [true, true]);
  sweeps[1].resolve(); await later();
  assert.deepEqual([holding(next), sweepingIds(next)], [[false, false], []]);
  reopen().start();
  assert.equal(sweeps.length, 2, '다 끝낸 것은 다시 하지 않는다');
});

test('끝내지 못하고 오류가 나도 영영 막히지 않는다', async (t) => {
  const { h, a, sweeps, reopen, holding } = given(t);
  t.mock.method(console, 'error', () => {});
  stop(h.hub, a);
  const next = reopen(); next.start();
  sweeps[1].reject(new Error('시험')); await later();
  assert.deepEqual([holding(next), sweepingIds(next)], [[false, false], []]);
});

test('끝내는 동안 다시 실행한 배정의 새 턴은, 허브를 다시 켜도 끝낼 것에 들지 않는다', (t) => {
  const { h, a, sweeps, runsOf, reopen } = given(t);
  stop(h.hub, a, { by: 'owner', reason: '바꿈' });
  const old = runsOf(a);
  retry(h.hub, a, { by: 'owner', reason: '다시' });
  assert.ok(runsOf(a).length > old.length && h.live(a), '새 턴이 돈다');
  reopen().start();
  assert.deepEqual(sweeps.map((item) => item.runs), [old, old]);
});
