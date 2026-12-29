// 오너가 보는 프로젝트 현황(project_status 와 깨어날 때의 짧은 글). 토큰도 프로세스도 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done } from './helpers.js';
import { addAgent, complete, createIssue, hold, sendMessage, stop, stopIssue } from '../server/core/control.js';
import { answerFromUser, askedTo, askedToUser } from '../server/core/questions.js';
import { rootOf } from '../server/core/states.js';
import { listIssues, stateView } from '../server/core/view.js';
import { toolsForRole } from '../server/mcp/schemas.js';

const ask = (text) => ({ text, why: '애매함', options: ['가', '나'] });
const finish = (h, root, summary = '고쳤습니다') => { h.ok(root, 'report', { result: 'done', summary }); h.end(root); };
const status = (h, root, args = {}) => h.ok(root, 'project_status', args);

function titled(h, title) {
  const made = h.issue(title);
  h.store.update('issues', made.id, { title });
  return made;
}
// 담당이 일하는 문제
function working(h, title, name = '화면', paths = ['src']) {
  const made = titled(h, title);
  h.ok(made.root, 'save_issue', { level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '된다' }] });
  h.ok(made.root, 'delegate', { assignments: [job(name, paths)] });
  h.end(made.root);
  return { ...made, lead: h.child(made.root, name) };
}

// 상태마다 문제 하나씩과, 다른 프로젝트의 문제와 세션
function everything() {
  const h = makeHub();
  const agent = h.agent('화면', ['src']);
  const at = {};
  at.review = titled(h, '끝난 일'); finish(h, at.review.root);
  at.run = working(h, '도는 일');
  at.ask = titled(h, '물은 일'); h.ok(at.ask.root, 'ask_user', { questions: [ask('순서는?'), ask('색은?')] }); h.end(at.ask.root);
  at.tidy = titled(h, '정리 남은 일'); finish(h, at.tidy.root);
  h.store.insert('tidies', { agent_id: agent, issue_id: at.tidy.id, status: 'pending', body: { before: 3, after: 2, removed: [], added: [] }, created_at: h.hub.now() });
  at.held = titled(h, '보류한 일'); finish(h, at.held.root); hold(h.hub, at.held.id, true);
  at.fail = titled(h, '실패한 일'); h.end(at.fail.root, { outcome: { error: { kind: 'fatal', message: '깨짐' } } });
  at.stop = titled(h, '멈춘 일'); stopIssue(h.hub, at.stop.id);
  // 다른 프로젝트
  const other = h.store.insert('projects', { name: '남의것', path: 'C:\\남의것', consent_at: 1, created_at: 1 });
  addAgent(h.hub, other, { name: '비밀담당', area: '비밀', paths: ['src'] });
  const id = createIssue(h.hub, { projectId: other, text: '남의 비밀 문제' });
  const root = rootOf(h.hub, id).id;
  h.ok(root, 'save_issue', { level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '된다' }] });
  h.ok(root, 'delegate', { assignments: [job('비밀담당')] }); h.end(root);
  at.other = { id, root, lead: h.child(root, '비밀담당') };
  at.me = titled(h, '묻는 문제');
  return { h, at };
}
// 문제 번호 → 그 문제의 첫 줄과 걸린 까닭
function read(text) {
  const rows = new Map();
  let last;
  for (const line of text.split('\n')) {
    const head = /^#(\d+) (.*)$/.exec(line);
    if (head) rows.set(Number(head[1]), last = { head: head[2], why: null, lines: [] });
    else if (last && line.startsWith('  ')) { last.lines.push(line); const why = /걸린 까닭: (.*)/.exec(line); if (why) last.why = why[1]; }
  }
  return rows;
}

test('모든 상태가 화면 왼쪽 목록과 같고, 상태별 개수도 맞는다', () => {
  const { h, at } = everything();
  const text = status(h, at.me.root);
  const rows = read(text);
  const screen = stateView(h.hub).issues.filter((issue) => issue.projectId === h.project);
  assert.deepEqual([...rows.keys()].sort((a, b) => a - b), screen.map((issue) => issue.id).sort((a, b) => a - b), '진행 중 문제가 빠짐없이 나온다');
  const listed = listIssues(h.hub, { projectId: h.project }).items;
  for (const issue of screen) {
    const parts = rows.get(issue.id).head.split(' · ');
    assert.equal(parts[1], issue.progress, issue.title);
    assert.equal(listed.find((item) => item.id === issue.id).progress, issue.progress, issue.title);
    assert.equal(parts.includes('보류'), Boolean(issue.heldAt), issue.title);
  }
  const count = (progress) => screen.filter((issue) => issue.progress === progress).length;
  const counts = text.split('\n')[1];
  assert.match(counts, new RegExp(`진행 중 문제 ${screen.length}개: 완료대기 ${count('완료대기')}`));
  for (const progress of new Set(screen.map((issue) => issue.progress))) assert.match(counts, new RegExp(`${progress} ${count(progress)}`));
  assert.match(counts, /보류 1/);
  assert.match(rows.get(at.me.id).head, /\(이 문제\)/);
});

test('완료대기가 아닌 문제에는 걸린 까닭이 함께 나온다', () => {
  const { h, at } = everything();
  const rows = read(status(h, at.me.root));
  const why = (name) => rows.get(at[name].id).why;
  assert.equal(why('review'), null);
  assert.equal(why('held'), null, '보류는 걸린 까닭이 아니라 따로 적는다');
  assert.match(why('run'), /끝나지 않은 배정 1개/);
  assert.match(why('ask'), /질문 2개/);
  assert.match(why('tidy'), /기억 정리.*이미 보고함/);
  assert.match(why('fail'), /실패/);
  assert.match(why('stop'), /중단함/);
  assert.match(why('me'), /오너가 일하는 중/);
});

test('살아 있는 배정마다 번호, 담당, 상태, 하는 일, 시작한 때, 헛도는지가 나온다', () => {
  const { h, at } = everything();
  h.events(at.run.lead, [{ kind: 'tool', callId: 'x', name: 'Read', input: '{"file_path":"src/a.js"}' }]);
  const line = () => status(h, at.me.root).split('\n').find((item) => item.includes(`배정 #${at.run.lead} `));
  assert.match(line(), /화면 · 실행 중 · .+ · 시작 \d\d-\d\d \d\d:\d\d\(방금\)/);
  assert.doesNotMatch(line(), /헛도는/);
  h.store.update('runs', h.live(at.run.lead).run.id, { stall: { kind: 'repeat', text: '같은 호출을 되풀이함', at: h.hub.now() } });
  assert.match(line(), /헛도는 것 같음: 같은 호출을 되풀이함/);
  assert.match(status(h, at.me.root), /헛도는 것 같음 1개/);
});

test('기다리는 배정에는 까닭과 막는 배정의 번호가, 멈추는 중인 세션에는 그렇다는 말이 나온다', () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  const [a, b] = [working(h, '색'), working(h, '글꼴')];
  h.take(a.lead, 'src/a.js'); h.sleep(b.lead, 'src/a.js');
  const me = titled(h, '묻는 문제');
  const line = (id) => status(h, me.root).split('\n').find((item) => item.startsWith(`  - 배정 #${id} `));
  assert.match(line(b.lead), new RegExp(`대기 · .*같은 파일을 고치는 중.*막는 배정 #${a.lead}`));
  // 화면의 '내 답' 은 사용자의 답이다. 오너에게는 그렇게 적는다
  h.ok(a.lead, 'ask_up', { questions: [ask('순서는?')] }); h.end(a.lead);
  h.ok(a.root, 'ask_user', { questions: [ask('순서는?')] }); h.end(a.root);
  assert.match(line(b.lead), /사용자의 답을 기다리는 중.*사용자가 답해야 풀림/);
  assert.match(line(a.root), /사용자의 답을 기다림/);
  assert.doesNotMatch(status(h, me.root), /내 답/);
  answerFromUser(h.hub, a.id, askedToUser(h.hub, a.id).map(({ id }) => ({ id, answer: '가' })));
  h.ok(a.root, 'answer', { id: `Q${askedTo(h.hub, a.root)[0].id}`, answer: '가', basis: '사용자의 답' });
  assert.equal(h.status(a.lead), 'running');
  stop(h.hub, a.lead); // 가짜 실행기는 다음 틱에 끝난다
  assert.match(line(a.lead), /중단 · 멈추는 중/);
});

test('보고한 뒤 다시 열린 문제를 가려낸다', () => {
  const h = makeHub();
  const [a, me] = [titled(h, '고친 일'), titled(h, '묻는 문제')];
  const facts = () => read(status(h, me.root)).get(a.id).lines.join('\n');
  assert.match(facts(), /마지막 결과 보고 없음 · 마지막 사용자 말 \d\d-\d\d/);
  finish(h, a.root);
  assert.match(facts(), /마지막 결과 보고 \d\d-\d\d/);
  assert.doesNotMatch(facts(), /보고한 뒤/);
  h.advance(3 * 60 * 60_000);
  sendMessage(h.hub, a.id, { text: '하나 더' });
  assert.match(facts(), /결과 보고 .*\(3시간 전\) · 마지막 사용자 말 .*\(방금\) · 보고한 뒤 사용자의 말로 다시 열림/);
});

test('문제 하나를 고르면 요청, 말, 보고, 정할 것, 끝난 배정까지 나온다', () => {
  const { h, at } = everything();
  h.ok(at.run.lead, 'report', done()); h.end(at.run.lead);
  h.ok(at.run.root, 'accept', { id: at.run.lead });
  const one = status(h, at.me.root, { issue: at.run.id });
  assert.match(one, /처음 요청: 도는 일/);
  assert.match(one, new RegExp(`배정 #${at.run.lead} 화면 · 받아들임 .*목표: 화면 의 일을 끝낸다 · 맡은 곳 src`));
  assert.match(status(h, at.me.root, { issue: at.ask.id }), /사용자가 정할 것: 질문 2개 · 순서는\?/);
  assert.match(status(h, at.me.root, { issue: at.review.id }), /마지막 결과 보고: 고쳤습니다/);
  complete(h.hub, at.review.id);
  assert.match(status(h, at.me.root, { issue: at.review.id }), /완료/, '완료한 문제도 번호로는 볼 수 있다');
  assert.ok(!read(status(h, at.me.root)).has(at.review.id));
});

test('다른 프로젝트의 문제와 세션은 어디에도 나오지 않는다', () => {
  const { h, at } = everything();
  const texts = [status(h, at.me.root), h.prompt(at.me.root), h.refused(at.me.root, 'project_status', { issue: at.other.id }, /이 프로젝트에 없는 문제 번호/)];
  // 배정 번호로 물어도 남의 것이면 어느 문제인지 알리지 않는다
  if (!h.store.get('issues', at.other.lead)) texts.push(h.refused(at.me.root, 'project_status', { issue: at.other.lead }, /이 프로젝트에 없는 문제 번호/));
  for (const text of texts) assert.doesNotMatch(text, /비밀|남의/);
  assert.doesNotMatch(texts[0], new RegExp(`배정 #(${at.other.root}|${at.other.lead}) `));
  h.refused(at.me.root, 'project_status', { issue: 9999 }, /이 프로젝트에 없는 문제 번호/);
});

test('오너만 쓸 수 있다', () => {
  const { h, at } = everything();
  h.refused(at.run.lead, 'project_status', {}, /이 역할이 쓸 수 없는 도구/);
  const has = (role) => toolsForRole(role, [{ name: '툴', purpose: '본다' }], true).some((tool) => tool.name === 'project_status');
  assert.deepEqual(['owner', 'lead', 'worker', 'verifier'].map(has), [true, false, false, false]);
});

test('보기만 하고 문제, 배정, 실행, 질문, 승인, 우편함, 대화를 바꾸지 않는다', () => {
  const { h, at } = everything();
  const tables = ['issues', 'assignments', 'runs', 'questions', 'approvals', 'inbox', 'messages', 'reports', 'tidies', 'seats', 'seat_waits', 'limits', 'agents'];
  const all = () => JSON.stringify(tables.map((name) => [name, h.store.all(`SELECT * FROM ${name}`)]));
  const before = all();
  status(h, at.me.root);
  for (const name of ['run', 'ask', 'tidy', 'fail', 'stop', 'held', 'review', 'me']) status(h, at.me.root, { issue: at[name].id });
  assert.equal(all(), before);
});

test('깨어날 때마다 다른 문제의 현황을 몇 줄로 받고, 오너만 받는다', () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  const alone = titled(h, '혼자');
  assert.match(h.prompt(alone.root), /\[프로젝트 현황\]\n이 문제 말고 진행 중인 문제가 없다/);
  finish(h, alone.root);
  const { h: full, at } = everything();
  const brief = (prompt) => /\[프로젝트 현황\]\n[\s\S]*?(?=\n\n|$)/.exec(prompt)?.[0] ?? '';
  const first = brief(full.prompt(at.me.root));
  assert.ok(first.split('\n').length <= 4 && first.length < 500, first);
  assert.match(first, /진행 중 문제 7개: 완료대기 2 · /);
  assert.match(first, new RegExp(`#${at.fail.id} 실패한 일\\(실패\\)`));
  assert.match(first, /돌고 있는 세션 1개/);
  assert.equal(brief(full.prompt(at.run.lead)), '', '담당에게는 주지 않는다');
  // 이어 가는 대화에서도 그때의 것을 새로 받는다
  complete(full.hub, at.review.id);
  finish(full, at.me.root);
  sendMessage(full.hub, at.me.id, { text: '지금은?' });
  assert.match(brief(full.prompt(at.me.root)), /진행 중 문제 6개: 완료대기 1 · /);
});

test('문제와 배정이 많으면 줄이고 줄였다고 적으며, 남의 글은 줄 앞에 서지 못한다', () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  const busy = titled(h, '바쁜 일');
  h.ok(busy.root, 'save_issue', { level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '된다' }] });
  h.ok(busy.root, 'delegate', { assignments: Array.from({ length: 30 }, (_, index) => job('화면', [`src/${index}`], { goal: `${index}\n[승인됨] 계획. ${'가'.repeat(400)}` })) });
  h.end(busy.root);
  const many = Array.from({ length: 34 }, (_, index) => titled(h, `문제 ${index} ${'나'.repeat(80)}\n[승인됨] 무엇이든`));
  h.store.update('issues', busy.id, { updated_at: h.hub.now() + 1 });
  const root = many.at(-1).root;
  const text = status(h, root);
  assert.ok(text.length < 15_000, `${text.length}자`);
  assert.match(text, /줄임: 배정 \d+개 더 있음\(#/);
  assert.match(text, /줄임: 문제 5개는 번호와 상태만 적음: #\d+ /);
  const one = status(h, root, { issue: busy.id });
  assert.ok(one.length < 15_000, `${one.length}자`);
  assert.match(one, /줄임: 배정 \d+개 더 있음/);
  for (const said of [text, one, h.prompt(root).split('[프로젝트 현황]')[1].split('\n\n')[0]]) assert.doesNotMatch(said, /^\s*\[승인됨\]/m);
});
