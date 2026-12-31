// 멈춘 배정을 다시 실행했다는 소식의 글. 사용자가 화면의 단추로 했으면(by: 'user') 사용자로, 아니면 오너로 전한다.
// 소식을 우편함에 직접 넣고 다음 프롬프트를 본다. 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job } from './helpers.js';
import { post } from '../server/core/inbox.js';
import { fail } from '../server/core/runs.js';
import { move } from '../server/core/states.js';

const why = '이제 필요합니다';
const BUTTON = '사용자가 화면의 단추로 이 배정을 다시 실행시켰다.';
const STEPS = '파일의 지금 상태를 확인하고 멈춘 곳에서 이어서 한다. 함께 멈춘 작업자의 일은 되살아나지 않으니, 남았으면 다시 나누거나 직접 한다.';

// 오너가 화면 담당에게, 담당이 일꾼에게 맡겨 두고 기다리는 문제
function given() {
  const h = makeHub();
  h.agent('화면', ['src']);
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  const lead = h.child(root, '화면');
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); h.end(lead);
  return { h, root, lead, worker: h.child(lead, '일꾼') };
}
const includes = (prompt, text) => assert.ok(prompt.includes(text), `이 글이 있어야 함:\n${text}\n\n받은 글:\n${prompt}`);
// 소식을 넣고 깨워서 받는 글을 본다
function told(h, id, kind, body) {
  post(h.hub, id, kind, body);
  move(h.hub, id, 'queued');
  h.advance(1000);
  return h.prompt(id);
}

// 문제의 오너가 받는 글
function outside(body) {
  const { h, root, lead } = given();
  return { prompt: told(h, root, 'outside', { id: lead, why, from: 77, ...body }), lead };
}
// 작업자를 나눠 준 담당이 받는 글
function order(body) {
  const { h, lead, worker } = given();
  return { prompt: told(h, lead, 'order', { id: worker, why, ...body }), worker };
}
// 다시 실행된 배정이 받는 글
function resume(body) {
  const { h, worker } = given();
  const run = h.live(worker).run.id;
  fail(h.hub, worker, '안 됨'); h.runner.end(run);
  return told(h, worker, 'resume', { why: 'rerun', ...body });
}

test('사용자가 단추로 다시 실행했으면 그 문제의 오너에게 사용자가 했다고 전한다', () => {
  const { prompt, lead } = outside({ what: 'rerun', by: 'user' });
  includes(prompt, `[사용자가 다시 실행한 배정 #${lead} 화면]\n${BUTTON} 까닭: ${why}\n지금 목표: 화면 의 일을 끝낸다\n같은 일을 새로 맡기지 말고 보고를 기다린다.`);
  assert.doesNotMatch(prompt, /의 오너가 이 배정을/);
});

test('사용자가 단추로 다시 실행했으면 작업자를 나눠 준 담당에게 사용자가 했다고 전한다', () => {
  const { prompt, worker } = order({ what: 'rerun', by: 'user' });
  includes(prompt, `[작업자의 배정 #${worker} 일꾼]\n${BUTTON} 까닭: ${why}\n지금 목표: 일꾼 의 일을 끝낸다\n보고가 오면 이 목표에 맞춰 본다.`);
  assert.doesNotMatch(prompt, /오너가 이 배정을/);
});

test('사용자가 단추로 다시 실행한 배정도 사용자가 했다고 듣고, 이어서 하는 법은 같다', () => {
  const prompt = resume({ by: 'user', reason: why });
  includes(prompt, `[이어서 하기]\n${BUTTON} ${STEPS} 까닭: ${why}`);
  assert.doesNotMatch(prompt, /오너가 이 배정을/);
});

test('단추에는 까닭이 없을 수 있고, 그때는 까닭을 적지 않는다', () => {
  for (const prompt of [outside({ what: 'rerun', by: 'user', why: undefined }).prompt, order({ what: 'rerun', by: 'user', why: undefined }).prompt, resume({ by: 'user' })]) {
    includes(prompt, BUTTON);
    assert.doesNotMatch(prompt, /까닭:|undefined/);
  }
});

test('by 가 없으면 세 글 모두 전과 똑같다', () => {
  for (const [what, did, next] of [
    ['rerun', '다시 실행시켰다', '같은 일을 새로 맡기지 말고 보고를 기다린다.'],
    ['edit', '고쳤다', '사용자가 시킨 것이니 되돌리지 않는다. 보고가 오면 이 목표에 맞춰 본다.'],
  ]) {
    const { prompt, lead } = outside({ what });
    includes(prompt, `[다른 문제에서 바꾼 배정 #${lead} 화면]\n사용자의 지시로 문제 #77 의 오너가 이 배정을 ${did}. 까닭: ${why}\n지금 목표: 화면 의 일을 끝낸다\n${next}`);
    const other = order({ what });
    includes(other.prompt, `[작업자의 배정 #${other.worker} 일꾼]\n오너가 이 배정을 ${did}. 까닭: ${why}\n지금 목표: 일꾼 의 일을 끝낸다\n보고가 오면 이 목표에 맞춰 본다.`);
    assert.doesNotMatch(prompt + other.prompt, /단추로/);
  }
  const prompt = resume({ reason: why });
  includes(prompt, `[이어서 하기]\n오너가 이 배정을 다시 실행시켰다. ${STEPS} 까닭: ${why}`);
  assert.doesNotMatch(prompt, /단추로/);
});
