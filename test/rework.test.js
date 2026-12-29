// 구현 → 다른 담당의 검증 → 구현 담당의 재작업 → 재확인. 오너가 차례로 맡길 때 허브가 막지 않는지 본다. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done } from './helpers.js';
import { decide, pendingOf } from '../server/core/approvals.js';

// 구현 담당 '서버' 가 paths 를 고치기 시작한 문제. risk 가 있으면 사용자의 승인을 받고 시작한다
function started(level, paths, risk) {
  const h = makeHub();
  h.agent('서버', ['src']); h.agent('시험', ['test']);
  const { root } = h.issue();
  h.card(root, level);
  if (level === 'L1') h.ok(root, 'delegate', { assignments: [job('서버', paths)] });
  else h.ok(root, 'propose_plan', { level, reason: '큼', text: '계획', assignments: [job('서버', paths)], ...(risk && { risk }) });
  h.end(root);
  if (risk) {
    assert.equal(h.child(root, '서버'), undefined, '승인 전에는 시작하지 않는다');
    decide(h.hub, pendingOf(h.hub, root)[0].id, { approve: true });
  }
  return { h, root };
}

// 가장 최근 배정이 보고하고, 깨어난 오너가 받아들인다
function finish(h, root, name, summary) {
  const id = h.child(root, name);
  assert.equal(h.status(id), 'running', `${name} 의 배정이 바로 시작한다`);
  h.ok(id, 'report', done(summary)); h.end(id);
  assert.match(h.prompt(root), new RegExp(summary));
  h.ok(root, 'accept', { id });
  return id;
}
const give = (h, root, ...args) => { h.ok(root, 'delegate', { assignments: [job(...args)] }); h.end(root); };

for (const [level, risk] of [['L1'], ['L2'], ['L3'], ['L2', '저장이 안 될 수 있다'], ['L3', '저장이 안 될 수 있다']]) {
  for (const readOnly of [false, true]) {
    test(`${level}${risk ? '(승인받은 계획)' : ''}: 구현 → ${readOnly ? '읽기 전용 ' : ''}검증 → 재작업 → 재확인을 차례로 맡길 수 있다`, () => {
      const { h, root } = started(level, readOnly ? ['src'] : ['src', 'test'], risk);
      const verify = readOnly ? ['시험', [], { readOnly: true }] : ['시험', ['test']];
      const first = finish(h, root, '서버', '구현 끝');
      give(h, root, ...verify);
      const checked = finish(h, root, '시험', '빈 값에서 멈춤');
      give(h, root, '서버', ['src'], { context: '빈 값을 넣으면 멈춘다' });
      assert.match(h.prompt(h.child(root, '서버')), /빈 값을 넣으면 멈춘다/);
      assert.notEqual(finish(h, root, '서버', '재작업 끝'), first);
      give(h, root, ...verify);
      assert.notEqual(finish(h, root, '시험', '이상 없음'), checked);
      h.ok(root, 'report', { result: 'done', summary: '끝' });
      assert.equal(pendingOf(h.hub, root).length, 0, '도중에 사용자에게 다시 묻지 않는다');
    });
  }
}

for (const level of ['L2', 'L3']) test(`${level}: 계획에 없는 경로는 검증이나 재작업이라도 거부되고, 읽기 전용 검증은 된다`, () => {
  const { h, root } = started(level, ['src'], '저장이 안 될 수 있다');
  finish(h, root, '서버', '구현 끝');
  h.refused(root, 'delegate', { assignments: [job('시험', ['test'])] }, /계획에 적은 경로 밖[\s\S]*test/);
  h.refused(root, 'delegate', { assignments: [job('서버', ['lib'])] }, /계획에 적은 경로 밖[\s\S]*lib/);
  assert.equal(h.child(root, '시험'), undefined);
  h.ok(root, 'delegate', { assignments: [job('시험', [], { readOnly: true })] });
});

for (const level of ['L1', 'L2']) test(`${level}: 구현이 끝나기 전에는 검증 담당에게 맡길 수 없다`, () => {
  const { h, root } = started(level, ['src', 'test']);
  const lead = h.child(root, '서버');
  // 묻고 답하는 사이 오너가 깨어 있을 때도 마찬가지다
  h.ok(lead, 'ask_up', { questions: [{ text: '어느 쪽?', why: '둘 다 됨', options: ['가', '나'] }] });
  h.refused(root, 'delegate', { assignments: [job('시험', ['test'])] }, /담당 한 명/);
});
