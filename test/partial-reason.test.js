// 일부만 끝냄·막힘 보고의 까닭 갈래(core/prompt.js 의 CAUSES): 꼭 고르게 하고, 받는 쪽에 갈래와 할 일이 보이는지. 토큰과 프로세스를 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CAUSES, reportText } from '../server/core/prompt.js';
import { lastReport } from '../server/core/evidence.js';
import { toolsForRole } from '../server/mcp/schemas.js';
import { done, job, makeHub } from './helpers.js';

const LATER = { why: '새 코드가 재시작해야 적용됨', todo: '새 코드로 도는지 확인' };

function given() {
  const h = makeHub();
  h.agent('화면');
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  return { h, root, lead: h.child(root, '화면') };
}
function withWorker() {
  const all = given();
  const { h, lead } = all;
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); h.end(lead);
  return { ...all, worker: h.child(lead, '일꾼') };
}
const send = (h, id, extra) => { h.ok(id, 'report', done('여기까지 했음', extra)); h.end(id); };
// 까닭 묶음 하나. 다음 묶음은 빈 줄이나 줄 앞의 대괄호로 시작한다
const causeOf = (text) => /^\[(?:일부만 끝낸|막힌) 까닭 #[^\n]*(?:\n(?!\[|\n)[^\n]+)*/m.exec(text)?.[0] ?? '';

test('일부만 끝냄과 막힘은 담당도 작업자도 까닭을 골라야 하고, 거절한 글이 갈래를 모두 알려 준다', () => {
  const { h, lead, worker } = withWorker();
  for (const result of ['partial', 'blocked']) {
    const text = h.refused(worker, 'report', done('일부', { result }), /cause: .*까닭의 갈래를 고르세요/);
    for (const [key, { name }] of Object.entries(CAUSES)) assert.ok(text.includes(`${key}(${name})`), key);
  }
  h.refused(worker, 'report', done('일부', { result: 'partial', cause: '그냥' }), /cause: restart \| repeat \| decision \| file \| other 중 하나/);
  send(h, worker, { result: 'partial', cause: 'other' });
  h.ok(lead, 'accept', { id: worker });
  h.refused(lead, 'report', done('일부', { result: 'partial' }), /cause: /);
  h.ok(lead, 'report', done('일부', { result: 'blocked', cause: 'decision' }));
});

test('끝냄은 갈래 없이 보고하고, 오너의 보고에는 그 칸이 없다', () => {
  const { h, root, lead } = given();
  h.refused(lead, 'report', done('끝', { cause: 'file' }), /cause 를 빼세요/);
  h.ok(lead, 'report', done('끝', { cause: null })); h.end(lead);
  assert.equal(causeOf(h.prompt(root)), '');
  h.ok(root, 'accept', { id: lead });
  h.refused(root, 'report', { result: 'partial', summary: '일부', cause: 'file' }, /cause: 없는 칸/);
  h.ok(root, 'report', { result: 'partial', summary: '일부' });
});

test('재시작 갈래와 afterRestart 가 어긋나면 고칠 곳을 짚어 거절한다', () => {
  const { h, root, lead } = given();
  h.hub.code = { old: () => [{ area: 'server', id: 'a' }], passed: () => false, isMine: () => false };
  const refuse = (extra, pattern) => h.refused(lead, 'report', done('일부', extra), pattern);
  refuse({ result: 'partial', cause: 'restart' }, /afterRestart 가 없습니다[\s\S]*why[\s\S]*todo/);
  for (const cause of ['file', 'repeat', 'decision', 'other']) refuse({ result: 'partial', cause, afterRestart: LATER }, new RegExp(`cause 가 ${cause} 입니다[\\s\\S]*restart 로 고치고`));
  refuse({ result: 'partial', afterRestart: LATER }, /까닭의 갈래를 고르세요/);
  refuse({ result: 'done', afterRestart: LATER }, /끝냄\(done\)이 아닙니다[\s\S]*partial/);
  refuse({ result: 'blocked', cause: 'restart', afterRestart: LATER }, /partial 로 적으세요/);
  send(h, lead, { result: 'partial', cause: 'restart', afterRestart: LATER });
  assert.match(h.prompt(root), /\[재시작해야 이어 할 수 있음 #2\]/);
  assert.equal(causeOf(h.prompt(root)), '', '재시작 안내와 겹쳐 적지 않는다');
});

test('재시작할 것이 없다고 거절하면 빠져나갈 갈래를 알려 준다', () => {
  const { h, lead } = given();
  h.refused(lead, 'report', done('일부', { result: 'partial', cause: 'restart', afterRestart: LATER }), /이미 폴더에 있는 코드로[\s\S]*cause 를 맞는 갈래\(없으면 other\)/);
  h.ok(lead, 'report', done('일부', { result: 'partial', cause: 'other' }));
});

test('오너가 받는 보고에 갈래와 그 갈래에서 할 일이 보인다', () => {
  const expected = {
    file: [/일부만 끝낸 까닭 #2 · 다른 배정이 고치는 파일\]/, /send_back 으로 남은 일을 이어서/, /끝나기를 기다렸다 맡기지 않는다/],
    repeat: [/같은 명령이 두 번 실패함\]/, /send_back·rerun_assignment·새 배정으로 곧바로 이어 가지 않는다/, /accept 한 뒤/, /이어서 하라고 하면 해결을 시작한다/],
    decision: [/위에서 정해 주어야 함\]/, /ask_user/, /propose_plan 의 risk/],
    other: [/그 밖\]/, /send_back/, /accept/],
  };
  for (const [cause, patterns] of Object.entries(expected)) {
    const { h, root, lead } = given();
    send(h, lead, { result: 'partial', cause });
    const text = causeOf(h.prompt(root));
    for (const pattern of patterns) assert.match(text, pattern, cause);
    assert.match(h.prompt(root), /\[보고 #2 화면 · 일부만 끝냄\]/, '보고의 머리는 그대로다');
  }
  const { h, root, lead } = given();
  send(h, lead, { result: 'blocked', cause: 'repeat' });
  assert.match(causeOf(h.prompt(root)), /^\[막힌 까닭 #2 · 같은 명령이 두 번 실패함\]/);
});

test('담당이 받는 작업자의 보고에는 담당이 할 일이 보이고, 오너가 들여다볼 때는 그 말이 빠진다', () => {
  const expected = { restart: /send_back 하지 않는다[\s\S]*네 보고의 afterRestart 에 옮긴다/, repeat: /직접 풀지 않는다[\s\S]*cause: repeat 로 올린다/, decision: /ask_up/, file: /send_back/, other: /네 보고에 적는다/ };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(CAUSES).sort());
  for (const [cause, pattern] of Object.entries(expected)) {
    const { h, root, lead, worker } = withWorker();
    send(h, worker, { result: 'partial', cause });
    const text = causeOf(h.prompt(lead));
    assert.match(text, pattern, cause);
    assert.doesNotMatch(text, /ask_user|rerun_assignment|propose_plan/, cause);
    assert.match(h.ok(lead, 'read_report', { id: worker }), pattern);
    h.ok(lead, 'accept', { id: worker }); send(h, lead, {});
    assert.equal(causeOf(h.ok(root, 'read_report', { id: worker })), '');
  }
});

test('갈래가 없는 옛 보고도 읽히고, 갈래마다 할 일을 모두 알려 준다', () => {
  const { h, root, lead } = given();
  send(h, lead, { result: 'partial', cause: 'file' });
  const old = (result, more = {}) => {
    const report = lastReport(h.hub, lead);
    const { cause, ...body } = report.body;
    return reportText(h.hub, { ...report, result, body: { ...body, result, ...more } });
  };
  const text = causeOf(old('partial'));
  assert.match(text, /일부만 끝낸 까닭 #2 · 고르지 않음\]\n보고를 읽고/);
  for (const key of ['repeat', 'decision', 'file', 'other']) assert.ok(text.includes(`- ${CAUSES[key].name}: `), key);
  assert.match(causeOf(old('blocked')), /^\[막힌 까닭/);
  assert.equal(causeOf(old('done')), '');
  const restart = old('partial', { afterRestart: LATER });
  assert.match(restart, /\[재시작해야 이어 할 수 있음 #2\]/);
  assert.equal(causeOf(restart), '');
  assert.ok(h.ok(root, 'read_report', { id: lead }).includes('"cause": "file"'));
});

test('도구 설명에 갈래마다 뜻이 있고, 재시작 뒤에 할 일은 담당에게만 있다', () => {
  for (const role of ['lead', 'worker']) {
    const { cause, afterRestart } = toolsForRole(role).find((tool) => tool.name === 'report').inputSchema.properties;
    assert.deepEqual(cause.enum, Object.keys(CAUSES));
    for (const key of cause.enum) assert.ok(cause.description.includes(`${key}=`), key);
    assert.equal(Boolean(afterRestart), role === 'lead');
    assert.equal(cause.description.includes('afterRestart'), role === 'lead');
  }
});
