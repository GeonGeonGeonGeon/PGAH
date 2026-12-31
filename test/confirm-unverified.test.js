// 사용자가 결과의 미확인을 '직접 확인함' 으로 닫는 주소와, 다시 시도할 수 있는 배정에만 참인 canRetry. 토큰도 프로세스도 쓰지 않는다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uiRoutes } from '../server/api/ui.js';
import { complete, retry, sendMessage, stop, undoComplete } from '../server/core/control.js';
import { lastReport } from '../server/core/evidence.js';
import { setRoles } from '../server/core/models.js';
import { RuleError } from '../server/core/states.js';
import { assignmentDetail, issueView } from '../server/core/view.js';
import { done, job, makeHub } from './helpers.js';

const SCREEN = '실제 화면은 못 봄';
const SLOW = '느린 PC 에서는 못 봄';

// 화면이 부르는 그대로 주소로 부른다
function confirm(h, reportId, tag) {
  const url = `/api/reports/${reportId}/confirm-unverified`;
  const routes = uiRoutes(h.hub, null).filter((item) => item.method === 'POST' && item.pattern.test(url));
  assert.equal(routes.length, 1, '주소가 하나로 정해진다');
  return routes[0].handle({ params: url.match(routes[0].pattern).slice(1), body: { tag } });
}
const results = (h, id) => issueView(h.hub, id).messages.filter((message) => message.result).map((message) => message.result);
const result = (h, id) => results(h, id).at(-1);
const shown = (h, id) => result(h, id).unverified.map(({ text, done: isDone, byUser }) => [text, isDone, byUser]);
const item = (h, tag) => h.store.get('questions', Number(tag.slice(1)));

function finish(h, root, extra = {}) { h.ok(root, 'report', { result: 'done', summary: '끝', ...extra }); h.end(root); }
// 배정 둘이 같은 미확인을 적고 오너가 보고한 문제
function reported(extra = {}) {
  const h = makeHub();
  h.agent('화면');
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면'), job('화면', ['api'])] }); h.end(root);
  const [one, two] = h.store.all('SELECT id FROM assignments WHERE parent_id = ? ORDER BY id', root).map((row) => row.id);
  h.ok(one, 'report', done('끝', { unverified: [SCREEN, SLOW] })); h.end(one);
  h.ok(two, 'report', done('끝', { unverified: [SCREEN] })); h.end(two);
  for (const lead of [one, two]) h.ok(root, 'accept', { id: lead });
  finish(h, root, extra);
  return { h, id, root, one, two };
}

test('직접 확인했다고 누르면 글이 같은 미확인이 함께 닫히고, 화면에 바로 알린다', () => {
  const { h, id, root } = reported();
  assert.deepEqual(shown(h, id), [[SCREEN, false, false], [SLOW, false, false]]);
  const { reportId, unverified } = result(h, id);
  const changed = [];
  h.hub.on('change', (issueId) => changed.push(issueId));
  assert.deepEqual(confirm(h, reportId, unverified[0].tag), { ok: true });
  assert.ok(changed.includes(id), '이 문제를 보는 화면에 알린다');
  assert.deepEqual(shown(h, id), [[SCREEN, true, true], [SLOW, false, false]], '다른 글은 남는다');
  const closed = h.store.all('SELECT answer, answered_by FROM questions WHERE text = ?', SCREEN).map((row) => [row.answer, row.answered_by]);
  assert.deepEqual(closed, [['직접 확인함', 'user'], ['직접 확인함', 'user']], '저장되어 새로 고쳐도 남는다');
  assert.equal(h.status(root), 'reported', '오너를 깨우지 않는다');
  assert.deepEqual([h.runner.live.size, h.store.one("SELECT count(*) AS n FROM inbox WHERE run_id IS NULL").n], [0, 0]);
});

test('두 번 눌러도 오류 없이 지나가고 앞의 기록을 덮지 않는다', () => {
  const { h, id } = reported();
  const { reportId, unverified: [{ tag }] } = result(h, id);
  confirm(h, reportId, tag);
  const before = item(h, tag);
  h.advance(60_000);
  assert.deepEqual(confirm(h, reportId, tag), { ok: true });
  assert.deepEqual(item(h, tag), before);
});

test('AI 가 푼 것은 사용자가 확인한 것과 구별되고, 눌러도 그 기록이 남는다', () => {
  const { h, id, root } = reported();
  const { reportId, unverified: [screen, slow] } = result(h, id);
  sendMessage(h.hub, id, { text: '느린 PC 도 봐 줘' });
  finish(h, root, { resolved: [{ id: slow.tag, by: '느린 PC 에서 돌려 봄' }, { id: screen.tag, by: '화면을 띄워 봄' }] });
  const first = () => results(h, id)[0].unverified.map((entry) => [entry.text, entry.done, entry.byUser]);
  assert.deepEqual(first(), [[SCREEN, false, false], [SLOW, true, false]], '같은 글이 하나라도 남으면 미확인이다');
  confirm(h, reportId, slow.tag);
  assert.equal(item(h, slow.tag).answer, '느린 PC 에서 돌려 봄');
  confirm(h, reportId, screen.tag);
  assert.deepEqual(first(), [[SCREEN, true, true], [SLOW, true, false]], '남은 것을 사용자가 닫았으면 사용자가 확인한 것이다');
  assert.equal(item(h, screen.tag).answer, '화면을 띄워 봄', 'AI 가 먼저 푼 기록은 그대로다');
});

test('그 보고에 없는 것과 미확인이 아닌 것은 쉬운 말로 거절하고 아무것도 바꾸지 않는다', () => {
  const h = makeHub();
  h.agent('화면');
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  const lead = h.child(root, '화면');
  h.ok(lead, 'report', done('끝', { unverified: [SCREEN], questions: [{ text: '색은?', why: '애매함', options: ['가', '나'] }] })); h.end(lead);
  const { id: reportId, open } = lastReport(h.hub, lead);
  const [seen, question] = ['unverified', 'question'].map((kind) => open.find((entry) => h.store.get('questions', entry).kind === kind));
  for (const tag of [`Q${question}`, `U${question}`, `V${seen}`, `Q${seen}`, `${seen}`, 'U999', '', undefined, null, seen, [`U${seen}`]]) {
    assert.throws(() => confirm(h, reportId, tag), (error) => error instanceof RuleError && /이 결과에 있는 미확인이 아닙니다/.test(error.message), String(tag));
  }
  assert.deepEqual(open.map((entry) => h.store.get('questions', entry).status), ['open', 'open']);
  assert.throws(() => confirm(h, 999, `U${seen}`), { status: 404 });
});

test('다른 보고에만 있는 미확인은 그 보고의 것으로 닫히지 않는다', () => {
  const { h, id, one, two } = reported();
  const [mine, others] = [one, two].map((lead) => lastReport(h.hub, lead));
  assert.throws(() => confirm(h, mine.id, `U${others.open[0]}`), /이 결과에 있는 미확인이 아닙니다/);
  confirm(h, mine.id, `U${mine.open[0]}`);
  assert.deepEqual(shown(h, id)[0], [SCREEN, false, false], '그 보고에 없는 같은 글은 남는다');
});

test('완료한 문제에서도 닫히고, 문제를 다시 열거나 오너를 깨우지 않는다', () => {
  const { h, id, root } = reported();
  complete(h.hub, id);
  const before = h.store.get('issues', id);
  const { reportId, unverified } = result(h, id);
  for (const { tag } of unverified) confirm(h, reportId, tag);
  h.advance(60_000);
  assert.deepEqual(shown(h, id), [[SCREEN, true, true], [SLOW, true, true]]);
  assert.deepEqual(h.store.get('issues', id), before);
  assert.deepEqual([h.status(root), h.runner.live.size], ['accepted', 0]);
});

test('닫은 미확인은 오너의 다음 보고에 다시 이어 붙지 않는다', () => {
  const { h, id, root } = reported({ unverified: ['휴대폰은 못 봄'] });
  const { reportId, unverified } = result(h, id);
  assert.equal(unverified.length, 3);
  confirm(h, reportId, unverified.find((entry) => entry.text === SCREEN).tag);
  confirm(h, reportId, unverified.find((entry) => entry.text === '휴대폰은 못 봄').tag);
  sendMessage(h.hub, id, { text: '하나 더' });
  finish(h, root);
  assert.deepEqual(shown(h, id), [[SLOW, false, false]]);
  assert.deepEqual(results(h, id)[0].unverified.map((entry) => [entry.text, entry.done, entry.byUser]), [[SCREEN, true, true], [SLOW, false, false], ['휴대폰은 못 봄', true, true]], '앞 결과에는 사용자가 확인한 것으로 남는다');
});

test('나가기 전의 보고가 풀었다고 적었어도 사용자가 먼저 닫은 기록이 남는다', () => {
  const { h, id, root } = reported();
  const { reportId, unverified: [{ tag }] } = result(h, id);
  sendMessage(h.hub, id, { text: '화면도 봐 줘' });
  h.ok(root, 'report', { result: 'done', summary: '봤습니다', resolved: [{ id: tag, by: '화면을 띄워 봄' }] });
  confirm(h, reportId, tag);
  h.end(root);
  assert.equal(h.status(root), 'reported');
  assert.deepEqual([item(h, tag).answer, item(h, tag).answered_by], ['직접 확인함', 'user']);
});

// ── 다시 시도 ──
const can = (h, id) => {
  const assignment = h.get(id);
  const [listed, detail] = [issueView(h.hub, assignment.issue_id).assignments.find((entry) => entry.id === id).canRetry, assignmentDetail(h.hub, id).canRetry];
  assert.equal(listed, detail, '조직도와 자세히가 같다');
  return listed;
};
// canRetry 와 서버의 거절이 어긋나지 않는다
function refused(h, id, pattern) {
  assert.equal(can(h, id), false);
  assert.throws(() => retry(h.hub, id), (error) => error instanceof RuleError && pattern.test(error.message));
}
const crash = (h, id) => { h.end(id, { code: 1, outcome: { error: { kind: 'fatal', message: '쓸 수 없는 모델' } } }); assert.equal(h.status(id), 'failed'); };
function working() {
  const h = makeHub();
  h.agent('화면');
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  return { h, id, root, lead: h.child(root, '화면') };
}

test('실패한 담당은 다시 시도할 수 있고, 다시 돌면 할 수 없다', () => {
  const { h, lead } = working();
  refused(h, lead, /실패한 배정만/);
  crash(h, lead);
  assert.equal(can(h, lead), true);
  retry(h.hub, lead);
  assert.equal(h.status(lead), 'running');
  refused(h, lead, /실패한 배정만/);
  stop(h.hub, lead);
  refused(h, lead, /실패한 배정만/);
});

test('실패한 작업자는 위의 담당이 끝나지 않았을 때만 다시 시도할 수 있다', () => {
  const { h, lead } = working();
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); h.end(lead);
  const worker = h.child(lead, '일꾼');
  crash(h, worker);
  assert.equal(can(h, worker), true);
  crash(h, lead);
  refused(h, worker, new RegExp(`위의 배정 #${lead} 이 끝났습니다`));
  assert.equal(can(h, lead), true, '위의 담당은 다시 시도할 수 있다');
});

test('완료한 문제에서는 다시 시도할 수 없고, 다시 열면 할 수 있다', () => {
  const { h, id, root, lead } = working();
  crash(h, lead);
  finish(h, root);
  assert.equal(can(h, lead), true, '오너가 보고했어도 문제가 열려 있으면 된다');
  complete(h.hub, id);
  refused(h, lead, /끝난 문제의 일은 다시 시도할 수 없습니다/);
  assert.equal(h.status(lead), 'failed', '대기에 묶이지 않는다');
  undoComplete(h.hub, id);
  assert.equal(can(h, lead), true);
  retry(h.hub, lead);
  assert.equal(h.status(lead), 'running');
});

test('웹으로 보낸 문제에서는 실패한 배정이 남아 있어도 다시 시도할 수 없다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  crash(h, root);
  assert.equal(can(h, root), true, '실패한 오너는 다시 시도할 수 있다');
  h.store.insert('clouds', { issue_id: id, state: 'sent', branch: 'claude/x', problems: [], created_at: h.hub.now() });
  refused(h, root, /클로드 코드 웹으로 보낸 일/);
});

test('실패한 검증자는 결과가 이미 나갔으므로 다시 시도할 수 없다', () => {
  const { h, root, lead } = working();
  const pick = { id: 'claude-haiku', effort: null };
  setRoles(h.hub, { owner: pick, lead: pick, worker: pick, verifier: pick });
  h.ok(lead, 'report', done('고침', { changedFiles: ['src/a.js'] })); h.end(lead, { changes: [{ path: 'src/a.js', before: 'a\n', after: 'b\n', touched: true }] });
  h.ok(root, 'accept', { id: lead });
  finish(h, root, { commitMessage: '고침' });
  const verifier = h.child(root, '검증자');
  crash(h, verifier);
  assert.equal(h.status(root), 'reported');
  refused(h, verifier, /검증 없이 결과가 이미 나갔습니다/);
});
