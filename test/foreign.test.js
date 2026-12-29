// 다른 문제의 배정: 번호와 상태를 찾을 수 있고, 사용자가 시킨 말이 있을 때만 다룰 수 있다. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, later } from './helpers.js';
import { complete, sendMessage, stop } from '../server/core/control.js';
import { answerFromUser } from '../server/core/questions.js';
import { orderedTarget } from '../server/core/foreign.js';

// 담당이 일하는 문제 하나와, 다른 요청을 받은 문제 하나
function two() {
  const h = makeHub();
  h.agent('화면'); h.agent('서버');
  const other = h.issue('저장 버튼이 눌리지 않아요');
  h.card(other.root, 'L1');
  h.ok(other.root, 'delegate', { assignments: [job('화면', ['src/a'])] }); h.end(other.root);
  const mine = h.issue('달력에 공휴일을 보여 주세요');
  const lead = h.child(other.root, '화면');
  const order = (message, id = lead) => orderedTarget(h.hub, { issue: h.store.get('issues', mine.id), root: h.get(mine.root), id, message });
  const say = (text, id = mine.id) => { const said = sendMessage(h.hub, id, { text }); return `M${said.id}`; };
  const first = (id) => `M${h.store.one("SELECT min(id) AS id FROM messages WHERE issue_id = ? AND sender = 'user'", id).id}`;
  return { h, other, mine, lead, order, say, first };
}

test('다른 문제를 찾으면 남은 배정의 번호와 상태가 함께 나오고, 번호로도 찾는다', async () => {
  const { h, other, mine, lead } = two();
  assert.match(h.ok(mine.root, 'find_issues', { query: '저장 버튼이 눌리지 않아요' }), new RegExp(`배정 #${lead} 화면 · 실행 중 · 화면 의 일을 끝낸다`));
  assert.match(h.ok(mine.root, 'find_issues', { query: `#${lead} 멈춰` }), new RegExp(`배정 #${lead} 화면 · 실행 중[\\s\\S]*문제 #${other.id} 버튼의 배정`));
  stop(h.hub, lead); await later();
  assert.match(h.ok(mine.root, 'find_issues', { query: `#${lead}` }), new RegExp(`배정 #${lead} 화면 · 취소`));
  assert.match(h.ok(mine.root, 'find_issues', { query: '#999' }), /^비슷한 문제가 없습니다/);
});

test('다른 프로젝트의 배정은 번호로도 찾지 못하고 다룰 수 없다', () => {
  const { h, mine, lead, order, first } = two();
  h.store.update('issues', h.get(lead).issue_id, { project_id: h.store.insert('projects', { name: '남', path: 'C:\\남', consent_at: 1, created_at: 1 }) });
  assert.match(h.ok(mine.root, 'find_issues', { query: `#${lead}` }), /^비슷한 문제가 없습니다/);
  assert.throws(() => order(first(mine.id)), /이 프로젝트의 배정이 아닙니다/);
  assert.throws(() => order(first(mine.id), 999), /이 프로젝트의 배정이 아닙니다/);
});

test('이 문제에서 받은 사용자의 말만 근거가 된다', () => {
  const { h, other, mine, lead, order, say, first } = two();
  assert.equal(order(first(mine.id)).target.id, lead);
  assert.throws(() => order(undefined), /사용자가 시켰을 때만/);
  for (const wrong of ['M999', '사용자가 시킴', 'M', 'Q1', first(other.id)]) assert.throws(() => order(wrong), /사용자의 말이 아닙니다/, wrong);
  // 아직 전하지 않은 말은 오너가 볼 수 없었으니 지어낸 번호다
  const word = say('저장 버튼 일은 멈춰');
  assert.throws(() => order(word), /사용자의 말이 아닙니다/);
  h.end(mine.root);
  assert.equal(order(word).home.id, other.id);
  // 보고로 답한 뒤에는 새 말이 있어야 한다
  h.ok(mine.root, 'report', { result: 'done', summary: '멈췄습니다' }); h.end(mine.root);
  assert.throws(() => order(word), /이미 보고로 답한 말/);
  assert.equal(order(say('다시 돌려')).target.id, lead);
});

test('물어서 받은 답도 근거가 되지만, 오너가 대신 적은 답은 되지 않는다', () => {
  const { h, mine, lead, order } = two();
  const ask = () => { h.ok(mine.root, 'ask_user', { questions: [{ text: '저장 버튼 일을 멈출까요?', why: '겹침', options: ['멈춤', '그대로'] }] }); return h.store.one('SELECT max(id) AS id FROM questions').id; };
  const own = ask();
  h.ok(mine.root, 'answer', { id: `Q${own}`, answer: '멈춤', basis: '사용자' });
  assert.throws(() => order(`Q${own}`), /사용자의 말이 아닙니다/);
  const real = ask();
  h.end(mine.root);
  answerFromUser(h.hub, mine.id, [{ id: real, answer: '멈춤' }]);
  assert.equal(order(`Q${real}`).target.id, lead);
});

test('완료한 문제의 배정과 오너는 다룰 수 없다', () => {
  const { h, other, mine, lead, order, first } = two();
  assert.throws(() => order(first(mine.id), other.root), /오너입니다/);
  h.ok(lead, 'report', done('고침')); h.end(lead);
  h.ok(other.root, 'accept', { id: lead });
  h.ok(other.root, 'report', { result: 'done', summary: '고쳤습니다' }); h.end(other.root);
  complete(h.hub, other.id);
  assert.throws(() => order(first(mine.id)), /완료한 문제/);
});
