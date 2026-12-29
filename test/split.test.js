// 담당이 일하는 중에 온 새 말: 상관없으면 새 문제로 떼어 내고, 같은 일이면 같은 담당에게 덧붙인다. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done } from './helpers.js';
import { sendMessage, stop } from '../server/core/control.js';
import { rootOf } from '../server/core/states.js';
import { issueView } from '../server/core/view.js';

// 담당 '화면' 이 src/a 를 고치는 중에 사용자가 새 말을 보낸 문제
function working(text, { level = 'L1', files = [] } = {}) {
  const h = makeHub();
  h.agent('화면'); h.agent('서버');
  const { id, root } = h.issue('저장 버튼이 눌리지 않아요');
  if (level === 'L1') {
    h.card(root, 'L1');
    h.ok(root, 'delegate', { assignments: [job('화면', ['src/a'])] }); h.end(root);
  } else {
    h.card(root, level);
    h.ok(root, 'propose_plan', { level, reason: '큼', text: '계획', assignments: [job('화면', ['src/a'])] }); h.end(root);
  }
  const lead = h.child(root, '화면');
  assert.deepEqual([root, lead].map(h.status), ['waiting_children', 'running']);
  const word = `M${sendMessage(h.hub, id, { text, files }).id}`;
  return { h, id, root, lead, word };
}
const newest = (h) => { const { id } = h.store.one('SELECT max(id) AS id FROM issues'); return { id, root: rootOf(h.hub, id).id }; };
const userWords = (h, id) => h.store.all("SELECT * FROM messages WHERE issue_id = ? AND sender = 'user' ORDER BY id", id);
const finish = (h, id, summary) => { h.ok(id, 'report', done(summary)); h.end(id); };

test('일하는 중에 온 상관없는 말은 새 문제의 오너가 바로 시작하고, 원래 배정은 그대로 돈다', () => {
  const { h, id, root, lead, word } = working('저장 버튼 옆에 저장 시각도 보여 줘', { files: [{ hash: 'h1', name: '예시.png' }] });
  assert.match(h.prompt(root), new RegExp(`\\[사용자 · ${word}\\]\\n저장 버튼 옆에[\\s\\S]*split_issue 로 떼어 내고`), '하위를 기다리던 오너가 바로 깨어난다');
  const before = { lead: h.get(lead), run: h.live(lead).run.id };
  assert.match(h.ok(root, 'split_issue', { message: word, title: '저장 시각 보이기', context: '저장 버튼은 편집 화면 위쪽에 있다' }), /새 문제 #2 로 떼어/);

  const made = newest(h);
  assert.equal(h.status(made.root), 'running', '앞 배정을 기다리지 않는다');
  assert.match(h.prompt(made.root), /저장 버튼 옆에 저장 시각도 보여 줘[\s\S]*예시\.png: D:\/첨부\/h1[\s\S]*#1 '버튼' 에서 일하는 중에[\s\S]*편집 화면 위쪽/);
  assert.deepEqual(h.get(lead), before.lead, '원래 배정은 바뀌지 않는다');
  assert.equal(h.live(lead).run.id, before.run);
  assert.deepEqual(h.runner.stopped, []);

  // 말과 첨부는 한 번만 옮긴다
  assert.deepEqual(userWords(h, made.id).map((item) => item.text), ['저장 버튼 옆에 저장 시각도 보여 줘']);
  assert.equal(h.store.all('SELECT * FROM attachments WHERE issue_id = ?', made.id).length, 1);
  h.refused(root, 'split_issue', { message: word, title: '또' }, /이미 #2 로 떼어/);
  assert.equal(h.store.all('SELECT id FROM issues').length, 2);
  const [, kept] = issueView(h.hub, id).messages.filter((item) => item.sender === 'user');
  assert.deepEqual([kept.text, kept.files.length], ['저장 버튼 옆에 저장 시각도 보여 줘', 1], '원래 대화에서도 내 말은 그대로 보인다');

  // 오너는 보고 없이 턴을 끝내도 실패하지 않고 하위를 계속 기다린다
  h.end(root);
  assert.deepEqual([root, lead].map(h.status), ['waiting_children', 'running']);
  finish(h, lead, '버튼 고침');
  assert.match(h.prompt(root), /버튼 고침/);
  h.ok(root, 'accept', { id: lead });
  // 이어지는 배정에는 떼어 낸 말의 첨부를 주지 않는다
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/a'])] });
  assert.doesNotMatch(h.prompt(h.child(root, '화면')), /예시\.png/);
});

test('같은 호출이 다시 와도 새 문제는 하나만 만든다', () => {
  const { h, root, word } = working('다른 화면의 글자가 깨져요');
  const args = { message: word, title: '글자 깨짐' };
  assert.deepEqual(h.call(root, 'split_issue', args, 'same'), h.call(root, 'split_issue', args, 'same'));
  assert.equal(h.store.all('SELECT id FROM issues').length, 2);
});

test('떼어 낸 문제는 원래 문제를 찾지 못하고 그쪽으로 되돌려 합칠 수도 없다', () => {
  const { h, id, root, lead, word } = working('저장 버튼이 눌리지 않을 때 안내도 띄워 줘');
  h.ok(root, 'split_issue', { message: word, title: '저장 안내' }); h.end(root);
  const made = newest(h);
  assert.match(h.ok(made.root, 'find_issues', { query: '저장 버튼이 눌리지 않아요' }), /비슷한 문제가 없습니다/);
  h.refused(made.root, 'save_issue', { sameAs: id }, /떼어 낸 말이라 되돌려 옮길 수 없습니다/);

  // 원래 문제가 끝난 뒤에도, 다른 문제를 거쳐도 마찬가지다
  finish(h, lead, '고침'); h.ok(root, 'accept', { id: lead }); h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
  h.refused(made.root, 'save_issue', { sameAs: id }, /되돌려 옮길 수 없습니다/);
  const other = h.issue('안내 창을 새로 만들어요');
  h.ok(made.root, 'save_issue', { sameAs: other.id }); h.end(made.root);
  assert.equal(userWords(h, other.id).length, 2);
  h.refused(other.root, 'save_issue', { sameAs: id }, /되돌려 옮길 수 없습니다/);
});

test('한 말에 둘이 섞였으면 상관없는 부분만 사용자가 쓴 그대로 떼어 내고, 나머지만 이 문제에 남는다', () => {
  const { h, id, root, word } = working('버튼 색은 파란색으로 해 줘.\n그리고 로그인 화면의\n오타도 고쳐 줘.');
  h.refused(root, 'split_issue', { message: word, title: '오타', part: '로그인 화면 오타를 고친다' }, /글자 그대로/);
  assert.match(h.ok(root, 'split_issue', { message: word, title: '오타', part: '로그인 화면의 오타도 고쳐 줘.' }), /남은 말: 버튼 색은 파란색으로 해 줘\.\n그리고/);
  assert.equal(userWords(h, newest(h).id)[0].text, '로그인 화면의\n오타도 고쳐 줘.');
  h.refused(root, 'split_issue', { message: word, title: '오타', part: '오타도 고쳐 줘' }, /남은 글에 없습니다/);

  // 대화가 사라져 새로 시작해도 떼어 낸 부분은 다시 보이지 않는다
  h.events(root, [{ kind: 'text', text: '떼어 냄' }]);
  h.end(root, { code: 1, outcome: { error: { kind: 'session', message: '대화 없음' } } });
  h.advance(60_000);
  assert.match(h.prompt(root), /버튼 색은 파란색으로/);
  assert.doesNotMatch(h.prompt(root), /로그인 화면/);
  assert.equal(h.store.get('issues', id).status, 'open');
});

test('떼어 낼 수 없는 말: 시작한 말 전체, 이미 보고로 답한 말, 없는 번호', () => {
  const h = makeHub();
  const { id, root } = h.issue('버튼이 안 눌려요. 색도 이상해요.');
  h.refused(root, 'split_issue', { message: 'M1', title: '버튼' }, /통째로 떼어 낼 수 없습니다/);
  h.refused(root, 'split_issue', { message: 'M99', title: '없음' }, /말이 아닙니다/);
  h.ok(root, 'report', { result: 'done', summary: '답' }); h.end(root);
  const { id: next } = sendMessage(h.hub, id, { text: '다른 이야기인데 도움말이 비어 있어요' });
  h.refused(root, 'split_issue', { message: 'M1', title: '색', part: '색도 이상해요.' }, /이미 보고로 답한 말/);
  // 기다릴 것이 없으면 보고로 끝내라고 알린다
  assert.match(h.ok(root, 'split_issue', { message: `M${next}`, title: '도움말' }), /report 로 알리세요/);
});

for (const level of ['L1', 'L2', 'L3']) test(`${level}: 일하는 중인 담당에게 덧붙인 배정은 거부되지 않고 바로 시작하며, 같은 파일은 앞 배정 뒤에 고친다`, () => {
  const { h, root, lead } = working('색도 바꿔 줘', { level });
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/a'], { goal: '색을 바꾼다' })] }); h.end(root);
  const added = h.child(root, '화면');
  assert.notEqual(added, lead);
  assert.deepEqual([h.status(lead), h.status(added)], ['running', 'running']);
  assert.match(h.prompt(added), /색을 바꾼다/);
  h.take(lead, 'src/a/x.js');
  h.sleep(added, 'src/a/x.js');
  assert.equal(h.get(added).hold_ref, lead);
  finish(h, lead, '버튼 고침');
  assert.equal(h.status(added), 'running');
});

test('떼어 낸 문제의 배정도 같은 파일은 원래 배정이 끝날 때까지 기다린다', () => {
  const { h, root, lead, word } = working('다른 화면의 글자가 깨져요');
  h.ok(root, 'split_issue', { message: word, title: '글자 깨짐' }); h.end(root);
  const made = newest(h);
  h.card(made.root, 'L1');
  h.ok(made.root, 'delegate', { assignments: [job('서버', ['src/a/x.js'])] }); h.end(made.root);
  const other = h.child(made.root, '서버');
  h.take(lead, 'src/a/x.js');
  h.sleep(other, 'src/a/x.js');
  assert.equal(h.get(other).hold_ref, lead);
  finish(h, lead);
  assert.equal(h.status(other), 'running');
});

test('계획에 없는 담당과 경로는 일하는 중에도 거부되고, 새 계획이나 떼어 내기를 권한다', () => {
  const l1 = working('서버도 고쳐 줘');
  l1.h.refused(l1.root, 'delegate', { assignments: [job('서버', ['b'])] }, /담당 한 명이[\s\S]*propose_plan[\s\S]*split_issue/);
  l1.h.card(l1.root, 'L3', []);
  l1.h.refused(l1.root, 'delegate', { assignments: [job('화면', ['src/a'])] }, /계획이 먼저[\s\S]*split_issue/);

  const l2 = working('서버도 고쳐 줘', { level: 'L2' });
  l2.h.refused(l2.root, 'delegate', { assignments: [job('화면', ['src/b'])] }, /계획에 적은 경로 밖[\s\S]*propose_plan[\s\S]*split_issue/);
  // 떼어 낸 문제는 앞 문제의 계획을 물려받지 않는다
  l2.h.ok(l2.root, 'split_issue', { message: l2.word, title: '서버' });
  const made = newest(l2.h);
  assert.equal(l2.h.store.get('issues', made.id).plan, null);
  l2.h.card(made.root, 'L2');
  l2.h.refused(made.root, 'delegate', { assignments: [job('화면', ['src/a'])] }, /계획이 먼저/);
});

test('검증하는 동안 온 말도 담당에게 맡길 수 있다', () => {
  const { h, id, root, lead } = working('천천히 해도 돼요');
  h.end(root);
  h.store.insert('assignments', { issue_id: id, parent_id: root, role: 'verifier', name: '검증자', goal: '확인', status: 'waiting_limit', read_only: 1, created_at: 1, updated_at: 1 });
  finish(h, lead, '고침');
  sendMessage(h.hub, id, { text: '색도 바꿔 줘' });
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/a'])] });
});

test('사용자가 멈춘 일은 상관없는 말이 왔다고 다시 맡길 수 있게 되지 않는다', () => {
  const { h, id, root, lead } = working('천천히 해도 돼요');
  h.end(root);
  stop(h.hub, lead);
  h.advance(1000);
  const { id: word } = sendMessage(h.hub, id, { text: '도움말이 비어 있어요' });
  h.ok(root, 'split_issue', { message: `M${word}`, title: '도움말' });
  h.refused(root, 'delegate', { assignments: [job('화면', ['src/a'])] }, /사용자가 멈춘 일/);
});
