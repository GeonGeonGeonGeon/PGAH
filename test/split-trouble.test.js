// 떼어 내기와 덧붙이기를 일부러 어렵게 만든 상황에서 돌린다: 이상한 글, 되풀이, 멈춤, 기다리는 중, 제거한 프로젝트. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, risk } from './helpers.js';
import { complete, sendMessage, stop, stopIssue } from '../server/core/control.js';
import { removeProject, restoreProject } from '../server/core/projects.js';
import { decide, pendingOf } from '../server/core/approvals.js';
import { answerFromUser, askedToUser } from '../server/core/questions.js';
import { setRoles } from '../server/core/models.js';
import { rootOf } from '../server/core/states.js';

const FIRST = '저장 버튼이 눌리지 않아요';
// 담당 '화면' 이 src/a 를 고치는 중인 문제. 오너는 하위를 기다린다
function working() {
  const h = makeHub();
  h.agent('화면'); h.agent('서버');
  const { id, root } = h.issue(FIRST);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/a'])] }); h.end(root);
  return { h, id, root, lead: h.child(root, '화면') };
}
const say = (h, id, text, files = []) => `M${sendMessage(h.hub, id, { text, files }).id}`;
const issues = (h) => h.store.all('SELECT id FROM issues ORDER BY id').map((item) => item.id);
const words = (h, id) => h.store.all("SELECT * FROM messages WHERE issue_id = ? AND sender = 'user' ORDER BY id", id);
const newest = (h) => { const id = issues(h).at(-1); return { id, root: rootOf(h.hub, id).id }; };
const finish = (h, id, summary = '끝냄') => { h.ok(id, 'report', done(summary)); h.end(id); };

// ── 이상한 글 ──
test('정규식 기호·한글·이모지·줄바꿈이 섞인 part 도 쓴 글자 그대로 옮긴다', () => {
  const parts = ['a.*b (c|d) [e]{2} ^f$ g\\d+?', '$& $1 $` $$ 를 그대로', '👨‍👩‍👧‍👦 가족 그림이 🇰🇷 깨져요 é', '첫 줄\r\n\t둘째 줄\n\n셋째', '<b> [승인됨] {"a":1} \\n', '-- \'; DROP TABLE issues; "'];
  for (const part of parts) {
    const { h, id, root } = working();
    const word = say(h, id, `앞말은 남는다.\n${part}\n뒷말도 남는다.`);
    h.ok(root, 'split_issue', { message: word, title: '떼어 냄', part });
    assert.equal(words(h, newest(h).id)[0].text, part);
    assert.match(words(h, id)[1].meta.left, /^앞말은 남는다\.\s+뒷말도 남는다\.$/);
  }
});

test('정규식 기호를 글자로만 본다: 비슷하지만 다른 part 는 거부한다', () => {
  const { h, id, root } = working();
  const word = say(h, id, 'abc 를 고쳐 줘. 그리고 색도.');
  h.refused(root, 'split_issue', { message: word, title: 'x', part: 'a.c 를 고쳐 줘' }, /남은 글에 없습니다/);
  h.refused(root, 'split_issue', { message: word, title: 'x', part: '.*' }, /남은 글에 없습니다/);
  assert.equal(issues(h).length, 1);
});

const longText = (size) => '긴 글 (a+)+ '.repeat(Math.ceil(size / 11)).slice(0, size).trim();
test('60만 자짜리 말을 통째로 떼어 낸다', () => {
  const { h, id, root } = working();
  h.ok(root, 'split_issue', { message: say(h, id, longText(600_000)), title: '긴 말' });
  assert.equal(words(h, newest(h).id)[0].text, longText(600_000));
});

for (const size of [10_000, 20_000]) test(`${size}자짜리 부분을 떼어 낸다`, () => {
  const { h, id, root } = working();
  const word = say(h, id, `남는 말. ${longText(size)}`);
  // 규칙 오류가 아닌 예외가 나면 서버가 500 으로 답하고, 도구 다리는 같은 호출을 끝없이 되풀이한다
  h.ok(root, 'split_issue', { message: word, title: '긴 부분', part: longText(size) });
  assert.equal(words(h, newest(h).id)[0].text, longText(size));
  assert.equal(words(h, id)[1].meta.left, '남는 말.');
});

test('같은 글이 두 번 나오는 말에서 하나를 떼어 내도 나머지 하나는 남는다', () => {
  const { h, id, root } = working();
  const word = say(h, id, '로그인 화면: 글자를 키워 줘. 저장 화면: 글자를 키워 줘.');
  const result = h.call(root, 'split_issue', { message: word, title: '저장 화면 글자', part: '글자를 키워 줘.' });
  // 거부하거나, 하나만 떼어 내고 나머지 하나는 남아야 한다. 둘 다 사라지면 안 된다
  if (result.isError) assert.equal(issues(h).length, 1);
  else assert.equal(words(h, id)[1].meta.left.match(/글자를 키워 줘\./g).length, 1);
});

test('첨부만 있는 말도 파일과 함께 한 번만 옮긴다', () => {
  const { h, id, root } = working();
  const word = say(h, id, '', [{ hash: 'h1', name: '가.png' }, { hash: 'h2', name: '나.pdf' }]);
  h.ok(root, 'split_issue', { message: word, title: '붙인 파일 보기' });
  const made = newest(h);
  assert.deepEqual(h.store.all('SELECT name FROM attachments WHERE issue_id = ? ORDER BY id', made.id).map((file) => file.name), ['가.png', '나.pdf']);
  assert.match(h.prompt(made.root), /가\.png[\s\S]*나\.pdf/);
  h.refused(root, 'split_issue', { message: word, title: '또' }, /이미 #2/);
});

test('잘못된 인자는 아무것도 만들지 않고 거부한다', () => {
  const { h, id, root, lead } = working();
  const word = say(h, id, '도움말이 비어 있어요');
  const other = h.issue('다른 문제');
  const count = () => [issues(h).length, h.store.one('SELECT count(*) AS n FROM messages').n];
  const before = count();
  const bad = [{}, { message: word }, { message: word, title: '' }, { message: word, title: '  ' }, { message: word, title: '가'.repeat(61) }, { message: 2, title: 'x' }, { message: '', title: 'x' }, { message: 'M', title: 'x' }, { message: 'M-1', title: 'x' },
    { message: 'M1e0', title: 'x' }, { message: '9'.repeat(400), title: 'x' }, { message: `M${words(h, other.id)[0].id}`, title: 'x' }, { message: word, title: 'x', part: ' \n ' }, { message: word, title: 'x', part: ['도움말'] }, { message: word, title: 'x', extra: 1 }, null, [], '글'];
  for (const args of bad) h.refused(root, 'split_issue', args);
  h.refused(lead, 'split_issue', { message: word, title: 'x' }, /쓸 수 없는 도구/);
  assert.deepEqual(count(), before);
  h.ok(root, 'split_issue', { message: word, title: '도움말' });
});

// ── 되풀이 ──
test('연달아 온 말 다섯을 다 떼어 내면 문제 다섯이 저마다 한 번씩 돈다', () => {
  const { h, id, root, lead } = working();
  const texts = ['하나 고쳐', '둘 고쳐', '셋 고쳐', '넷 고쳐', '다섯 고쳐'];
  const tags = texts.map((text) => say(h, id, text));
  // 뒤의 넷은 오너가 도는 중에 와서 아직 전해지지 않았다
  h.refused(root, 'split_issue', { message: tags[1], title: '미리' }, /말이 아닙니다/);
  h.ok(root, 'split_issue', { message: tags[0], title: '하나' }); h.end(root);
  for (const tag of tags.slice(1)) { assert.match(h.prompt(root), new RegExp(`\\[사용자 · ${tag}\\]`)); h.ok(root, 'split_issue', { message: tag, title: tag }); }
  h.end(root);
  assert.deepEqual(issues(h).slice(1).map((made) => words(h, made).map((word) => word.text)), texts.map((text) => [text]));
  for (const made of issues(h).slice(1)) assert.equal(h.status(rootOf(h.hub, made).id), 'running');
  assert.deepEqual([h.status(root), h.status(lead)], ['waiting_children', 'running']);
});

test('떼어 낸 문제에서 다시 떼어 내도 말이 겹치지 않고, 거슬러 어느 쪽으로도 되돌아가지 않는다', () => {
  const { h, id, root } = working();
  h.ok(root, 'split_issue', { message: say(h, id, '도움말을 채워 줘. 그리고 글꼴도 바꿔 줘. 아이콘도 바꿔 줘.'), title: '도움말', context: '도움말은 오른쪽 위' }); h.end(root);
  const two = newest(h);
  const tag = `M${words(h, two.id)[0].id}`;
  h.refused(two.root, 'split_issue', { message: tag, title: '전부' }, /통째로 떼어 낼 수 없습니다/);
  h.ok(two.root, 'split_issue', { message: tag, title: '글꼴', part: '그리고 글꼴도 바꿔 줘. 아이콘도 바꿔 줘.' });
  const three = newest(h);
  h.ok(three.root, 'split_issue', { message: `M${words(h, three.id)[0].id}`, title: '아이콘', part: '아이콘도 바꿔 줘.' });
  const four = newest(h);
  assert.deepEqual([two, three, four].map((item) => { const [word] = words(h, item.id); return word.meta.left ?? word.text; }), ['도움말을 채워 줘.', '그리고 글꼴도 바꿔 줘.', '아이콘도 바꿔 줘.']);
  for (const target of [id, two.id, three.id]) h.refused(four.root, 'save_issue', { sameAs: target }, /되돌려 옮길 수 없습니다/);
});

test('대화가 사라져 새로 시작한 떼어 낸 문제의 오너도, 원래 오너가 덧붙인 사실을 안다', () => {
  const { h, id, root } = working();
  h.ok(root, 'split_issue', { message: say(h, id, '그 버튼 옆에 시각도 보여 줘'), title: '시각', context: '그 버튼은 편집 화면 위쪽의 저장 단추다' });
  const made = newest(h);
  assert.match(h.prompt(made.root), /편집 화면 위쪽의 저장 단추/);
  h.events(made.root, [{ kind: 'text', text: '살펴봄' }]);
  h.end(made.root, { code: 1, outcome: { error: { kind: 'session', message: '대화 없음' } } });
  h.advance(60_000);
  assert.match(h.prompt(made.root), /그 버튼 옆에 시각도 보여 줘/);
  assert.match(h.prompt(made.root), /편집 화면 위쪽의 저장 단추/, '덧붙인 사실이 사라지면 "그 버튼" 이 무엇인지 알 수 없다');
});

// ── 멈춤과 완료 ──
test('떼어 낸 직후 원래 문제를 멈추거나 완료해도 떼어 낸 문제는 그대로 끝난다', () => {
  const { h, id, root, lead } = working();
  h.ok(root, 'split_issue', { message: say(h, id, '도움말이 비어 있어요'), title: '도움말' });
  const made = newest(h);
  stopIssue(h.hub, id);
  assert.deepEqual([root, lead, made.root].map(h.status), ['cancelled', 'cancelled', 'running']);
  h.refused(root, 'split_issue', { message: 'M2', title: '또' }, /이미 끝났거나 멈춘/);
  h.end(lead, { code: 1 }); h.end(root, { code: 1 });
  complete(h.hub, id);
  h.advance(1000);
  assert.equal(h.status(made.root), 'running');
  h.ok(made.root, 'report', { result: 'done', summary: '채웠습니다' }); h.end(made.root);
  assert.equal(h.status(made.root), 'reported');
  assert.equal(h.store.get('issues', id).status, 'done');
});

test('멈춘 원래 배정의 프로세스가 아직 끝나지 않았으면, 같은 파일을 고치는 떼어 낸 배정은 기다린다', () => {
  const { h, id, root, lead } = working();
  h.ok(root, 'split_issue', { message: say(h, id, '도움말이 비어 있어요'), title: '도움말' }); h.end(root);
  const made = newest(h);
  h.card(made.root, 'L1');
  h.ok(made.root, 'delegate', { assignments: [job('서버', ['src/a'])] }); h.end(made.root);
  const other = h.child(made.root, '서버');
  h.take(lead, 'src/a/x.js');
  h.sleep(other, 'src/a/x.js');
  stop(h.hub, lead);
  assert.ok(h.live(lead), '멈추라고 했지만 프로세스는 아직 살아 있다');
  h.advance(1000);
  assert.equal(h.status(other), 'queued', '앞 실행이 살아 있는 동안 같은 파일을 기다리던 배정이 시작했다');
  assert.equal(h.seats(lead, ['src/a/y.js']).ok, false, '멈추라고 한 배정은 새 자리를 받지 못한다');
  h.end(lead, { code: 1 });
  assert.equal(h.status(other), 'running');
});

// ── 기다리는 중에 온 말 ──
test('위험한 계획의 승인을 기다리는 중에 온 말을 떼어 내도 승인 카드는 남고, 승인해야만 시작한다', () => {
  const h = makeHub();
  h.agent('화면');
  const { id, root } = h.issue(FIRST);
  h.card(root, 'L2');
  h.ok(root, 'propose_plan', { level: 'L2', reason: '큼', text: '계획', risk, assignments: [job('화면', ['src/a'])] }); h.end(root);
  h.ok(root, 'split_issue', { message: say(h, id, '도움말이 비어 있어요'), title: '도움말' }); h.end(root);
  assert.equal(h.status(root), 'waiting_answer');
  assert.equal(h.child(root, '화면'), undefined);
  h.refused(newest(h).root, 'delegate', { assignments: [job('화면', ['src/a'])] });
  const [card] = pendingOf(h.hub, root);
  decide(h.hub, card.id, { approve: true });
  assert.equal(h.status(h.child(root, '화면')), 'running');
  assert.equal(h.store.all('SELECT id FROM assignments WHERE role = ?', 'lead').length, 1);
});

test('사용자에게 물어 둔 중에 온 말을 떼어 내도 질문은 남고, 답하면 이어진다', () => {
  const { h, id, root } = working();
  say(h, id, '색도 바꿔 줘');
  h.ok(root, 'ask_user', { questions: [{ text: '무슨 색?', why: '모름', options: ['파랑', '빨강'] }] }); h.end(root);
  assert.equal(h.status(root), 'waiting_answer');
  h.ok(root, 'split_issue', { message: say(h, id, '도움말이 비어 있어요'), title: '도움말' }); h.end(root);
  assert.equal(h.status(root), 'waiting_answer');
  const [question] = askedToUser(h.hub, id);
  answerFromUser(h.hub, id, [{ id: question.id, answer: '빨강' }]);
  assert.match(h.prompt(root), /무슨 색\?\n→ 빨강/);
  h.refused(root, 'split_issue', { message: `M${words(h, id).at(-1).id}`, title: '답' }, /말이 아닙니다/);
});

test('허브의 검증이 도는 중에 온 말을 떼어 내면, 검증은 한 번만 돌고 결과도 한 번 나간다', () => {
  const { h, id, root, lead } = working();
  const pick = { id: 'claude-haiku', effort: null };
  setRoles(h.hub, { owner: pick, lead: pick, worker: pick, verifier: pick });
  h.ok(lead, 'report', done('고침', { changedFiles: ['src/a/x.js'] }));
  h.end(lead, { changes: [{ path: 'src/a/x.js', before: '가', after: '나' }] });
  h.ok(root, 'accept', { id: lead });
  const report = { result: 'done', summary: '고쳤습니다', commitMessage: '고침' };
  h.ok(root, 'report', report); h.end(root);
  const verifier = h.child(root, '검증자');
  assert.equal(h.status(verifier), 'running');
  h.ok(root, 'split_issue', { message: say(h, id, '도움말이 비어 있어요'), title: '도움말' }); h.end(root);
  h.ok(verifier, 'report', { rules: [{ id: 'R1', kept: 'yes', why: '봄' }], findings: [] }); h.end(verifier);
  h.ok(root, 'report', report); h.end(root);
  assert.equal(h.status(root), 'reported');
  assert.equal(h.store.all("SELECT id FROM assignments WHERE role = 'verifier'").length, 1, '떼어 낸 말 때문에 다시 검증하지 않는다');
});

// ── 옮긴 문제, 제거한 프로젝트 ──
test('떼어 낸 문제가 다른 문제로 옮겨진 뒤 그쪽으로 말을 보내도 말이 갇히지 않는다', () => {
  const { h, id, root } = working();
  h.ok(root, 'split_issue', { message: say(h, id, '도움말이 비어 있어요'), title: '도움말' });
  const made = newest(h);
  const other = h.issue('도움말 화면을 새로 만들어요');
  h.ok(made.root, 'save_issue', { sameAs: other.id }); h.end(made.root, { code: 1 });
  h.end(other.root);
  // 합쳐진 쪽 오너가 받아야 한다. 일하는 중이면 다른 말처럼 그 턴이 끝난 뒤에 전해진다
  assert.equal(h.status(other.root), 'running');
  sendMessage(h.hub, made.id, { text: '표도 넣어 주세요', files: [{ hash: 'h1', name: '표.png' }] });
  h.end(other.root);
  assert.match(h.prompt(other.root), /표도 넣어 주세요[\s\S]*표\.png/, `받았다고 했지만 합쳐진 쪽 오너가 받지 못함: 옮겨진 문제의 오너는 '${h.status(made.root)}'`);
  assert.equal(h.store.all("SELECT id FROM messages WHERE text = '표도 넣어 주세요'").length, 1);
  assert.equal(h.status(made.root), 'cancelled');
  h.ok(other.root, 'report', { result: 'done', summary: '끝' }); h.end(other.root);
  assert.equal(h.status(other.root), 'reported');
  // 합쳐진 쪽이 끝나 쉬고 있으면 바로 깨우고, 완료한 뒤면 다시 연다
  complete(h.hub, other.id);
  sendMessage(h.hub, made.id, { text: '제목도 바꿔 주세요' });
  assert.match(h.prompt(other.root), /제목도 바꿔 주세요/);
  assert.equal(h.store.get('issues', other.id).status, 'open');
});

test('여러 번 합쳐진 문제에 보낸 말도 마지막 문제로 가고, 그쪽 질문의 답으로 잘못 읽지 않는다', () => {
  const h = makeHub();
  const [one, two, three] = ['도움말이 비어 있어요', '도움말이 안 보여요', '도움말 화면을 만들어요'].map((text) => h.issue(text));
  h.ok(one.root, 'ask_user', { questions: [{ text: '어느 화면?', why: '모름', options: ['가', '나'] }] });
  h.ok(one.root, 'save_issue', { sameAs: two.id }); h.end(one.root, { code: 1 });
  assert.deepEqual(askedToUser(h.hub, one.id), [], '답해도 받을 오너가 없는 질문은 거둔다');
  h.ok(two.root, 'save_issue', { sameAs: three.id }); h.end(two.root, { code: 1 });
  h.end(three.root);
  h.ok(three.root, 'ask_user', { questions: [{ text: '표를 넣을까요?', why: '모름', options: ['예', '아니요'] }] }); h.end(three.root);
  assert.equal(h.status(three.root), 'waiting_answer');
  sendMessage(h.hub, one.id, { text: '1' });
  assert.match(h.prompt(three.root), /\[사용자 · M\d+\]\n1\n/);
  assert.equal(askedToUser(h.hub, three.id).length, 1, '보지 못한 질문에 답한 것으로 치지 않는다');
});

test('띄어쓰기만 다르게 옮겨 적은 아주 긴 부분도 찾고, 거부할 때 긴 글을 통째로 돌려주지 않는다', () => {
  const { h, id, root } = working();
  const text = longText(300_000).replaceAll(' ', ' \n\t');
  const word = say(h, id, `남는 말.\n${text}\n끝말.`);
  assert.ok(h.refused(root, 'split_issue', { message: word, title: '없음', part: `${longText(300_000)} 없는 말` }).length < 2000);
  assert.ok(h.ok(root, 'split_issue', { message: word, title: '긴 부분', part: longText(300_000) }).length < 2000);
  assert.equal(words(h, newest(h).id)[0].text, text);
  assert.match(words(h, id)[1].meta.left, /^남는 말\.\s+끝말\.$/);
});

test('프로젝트를 제거하면 떼어 낸 문제도 멈추고, 되돌려도 저절로 다시 돌지 않는다', () => {
  const { h, id, root } = working();
  h.ok(root, 'split_issue', { message: say(h, id, '도움말이 비어 있어요'), title: '도움말' });
  const made = newest(h);
  assert.throws(() => removeProject(h.hub, h.project), /진행 중인 문제가 2개/);
  removeProject(h.hub, h.project, { stop: true });
  h.refused(root, 'split_issue', { message: 'M2', title: '또' }, /이미 끝났거나 멈춘/);
  for (const run of [...h.runner.live.keys()]) h.runner.end(run, { code: 1 });
  h.advance(1000);
  restoreProject(h.hub, h.project, {});
  h.advance(1000);
  assert.equal(h.runner.live.size, 0);
  assert.deepEqual([issues(h).length, words(h, made.id).length], [2, 1]);
});

// ── 덧붙이기 ──
test('덧붙인 배정 여럿은 바로 함께 돌고, 같은 파일은 기다린 차례대로 하나씩 고친다', () => {
  const { h, id, root, lead } = working();
  say(h, id, '더 해 줘');
  h.ok(root, 'delegate', { assignments: [...['하나', '둘', '셋'].map((goal) => job('화면', ['src/a'], { goal })), job('화면', ['src/b'], { goal: '따로' })] }); h.end(root);
  const added = h.store.all('SELECT id, goal FROM assignments WHERE parent_id = ? AND id > ? ORDER BY id', root, lead).map((item) => item.id);
  assert.deepEqual(added.map(h.status), ['running', 'running', 'running', 'running']);
  h.take(lead, 'src/a/x.js');
  for (const item of added.slice(0, 3)) { h.advance(10); h.sleep(item, 'src/a/x.js'); }
  let now = lead;
  for (const next of added.slice(0, 3)) {
    finish(h, now);
    assert.deepEqual(added.slice(0, 3).filter((item) => h.status(item) === 'running'), [next]);
    now = next;
  }
});

for (const how of ['실패하면', '사용자가 멈추면']) test(`앞 배정이 ${how} 덧붙인 배정은 갇히지 않고 시작한다`, () => {
  const { h, id, root, lead } = working();
  say(h, id, '더 해 줘');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src/a'], { goal: '덧붙임' })] }); h.end(root);
  const added = h.child(root, '화면');
  h.take(lead, 'src/a/x.js');
  h.sleep(added, 'src/a/x.js');
  if (how === '실패하면') h.end(lead, { code: 1, outcome: { error: { kind: 'fatal', message: '안 됨' } } });
  else { stop(h.hub, lead); h.end(lead, { code: 1 }); }
  h.advance(1000);
  assert.equal(h.status(added), 'running');
});
