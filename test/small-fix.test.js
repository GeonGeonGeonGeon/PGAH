// 작은 수정은 자동 검증을 건너뛰고, 조건이 하나라도 어긋나거나 가릴 수 없으면 검증한다. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { copyRoom, done, job, later, makeHub } from './helpers.js';
import { SMALL_TEXT, lastVerification } from '../server/core/verify.js';
import { sendMessage, stop } from '../server/core/control.js';
import { post } from '../server/core/inbox.js';
import { setRoles } from '../server/core/models.js';
import { issueView } from '../server/core/view.js';
import { trainsView } from '../server/core/trains.js';

const TEST = 'node --test test/cart.test.js';
const C1 = { id: 'C1', what: '시험이 통과한다', minLevel: '검사됨', command: TEST };
const FILE = 'src/cart.js';
const SMALL = { done: false, small: true, text: SMALL_TEXT };
const pick = { id: 'claude-haiku', effort: null };
const edit = (before, after, path = FILE, more = {}) => ({ path, before, after, touched: true, ...more });
const result = (h, id) => issueView(h.hub, id).messages.findLast((message) => message.result)?.result;
const checkers = (h, id) => h.store.all("SELECT id FROM assignments WHERE issue_id = ? AND role = 'verifier' ORDER BY id", id).map((item) => item.id);

function room(verifier = pick, level = 'L1') {
  const h = makeHub();
  setRoles(h.hub, { owner: pick, lead: pick, worker: pick, verifier });
  h.agent('화면');
  const { id, root } = h.issue('쿠폰을 넣어 줘');
  if (level === 'L1') h.card(root, level);
  return { h, id, root };
}
function give({ h, root }, { checks = [C1], count = 1, goal = '고친다' } = {}) {
  h.ok(root, 'delegate', { assignments: Array.from({ length: count }, (_, index) => job('화면', ['src'], { goal: `${goal} ${index}`, checks })) });
  h.end(root);
  return h.store.all("SELECT id FROM assignments WHERE parent_id = ? AND role = 'lead' ORDER BY id DESC LIMIT ?", root, count).map((item) => item.id).reverse();
}
// 담당이 명령을 돌리고 보고하고 끝난다
function finish(h, lead, { command = TEST, code = 0, level = '검사됨', changes = [edit('a\n', 'b\n')], said = [FILE], checks = null, extra = {} } = {}) {
  if (command) h.shell(lead, command, code);
  h.ok(lead, 'report', done('고침', { changedFiles: said, checks: checks ?? h.get(lead).checks.map((check) => ({ id: check.id, level, ...(command && { command, exitCode: code }) })), ...extra }));
  h.end(lead, { changes });
}
function tell(h, root, leads, extra = {}) {
  for (const id of leads) h.ok(root, 'accept', { id });
  h.ok(root, 'report', { result: 'done', summary: '쿠폰을 넣었습니다', commitMessage: '쿠폰 추가', ...extra });
  h.end(root);
}
// 한 담당이 한 번 고치고 오너가 보고한다
function once(options = {}, at = room()) {
  const [lead] = give(at, options.give);
  finish(at.h, lead, options);
  tell(at.h, at.root, [lead], options.owner);
  return { ...at, lead };
}
const skipped = ({ h, id, root }, why) => {
  assert.equal(h.status(root), 'reported', why);
  assert.deepEqual(checkers(h, id), [], why);
  assert.deepEqual(result(h, id).verified, SMALL, why);
};
const verified = ({ h, id, root }, why) => {
  assert.equal(h.status(root), 'waiting_children', why);
  assert.equal(checkers(h, id).length, 1, why);
  assert.equal(result(h, id), undefined, `${why}: 검증이 끝나기 전에는 보고를 보이지 않는다`);
};
const pass = (h, verifier) => { h.ok(verifier, 'report', { rules: [{ id: 'R1', kept: 'yes', why: '봄' }], findings: [] }); h.end(verifier); };
const next = (h, id, text) => { h.advance(1000); sendMessage(h.hub, id, { text }); };

test('작은 수정은 검증자 없이 보고가 바로 나가고, 건너뛴 것과 까닭이 결과에 실린다', () => {
  const at = once();
  skipped(at);
  const { h, id, root } = at;
  assert.match(SMALL_TEXT, /자동 검증을 건너뛰었습니다$/);
  assert.equal(lastVerification(h.hub, id), null, '검증한 기록을 남기지 않는다');
  assert.equal(h.live(root), null, '오너를 다시 깨우지 않는다');
  assert.deepEqual([issueView(h.hub, id).mark, issueView(h.hub, id).todos.map((item) => item.kind)], ['review', ['done']]);
  assert.ok(trainsView(h.hub).trains.every((item) => !item.checking));
});

test('정해 둔 확인을 모두 채워야 하고 그중 통과한 시험이 있어야 한다', () => {
  const note = { id: 'C2', what: '글이 자연스럽다', minLevel: '판단' };
  const said = (...list) => list.map(([id, level, command]) => ({ id, level, ...(command && { command, exitCode: 0 }) }));
  const free = { id: 'C1', what: '시험이 통과한다', minLevel: '검사됨' };
  // 건너뛴다
  skipped(once({ give: { checks: [C1, note] }, checks: said(['C1', '검사됨', TEST], ['C2', '판단']) }), '읽고 판단하는 확인이 섞여 있다');
  skipped(once({ give: { checks: [free] }, command: 'npm test' }), '명령을 정해 두지 않았다');
  skipped(once({ level: '실행됨' }), '실행됨 으로 적었어도 요구한 등급은 채웠다');
  skipped(once({ command: `cd . && ${TEST}`, checks: said(['C1', '검사됨', TEST]) }), '폴더를 옮긴 뒤 돌렸다');
  // 검증한다
  verified(once({ give: { checks: [] }, command: null }), '정해 둔 확인이 없다');
  verified(once({ give: { checks: [] }, checks: said(['C1', '검사됨', TEST]) }), '담당이 스스로 더한 확인뿐이다');
  verified(once({ give: { checks: [note] }, command: null, checks: said(['C2', '판단']) }), '시험이 아닌 확인뿐이다');
  verified(once({ code: 1 }), '시험이 실패했다');
  verified(once({ command: null, checks: said(['C1', '검사됨', TEST]) }), '돌린 기록이 없다');
  verified(once({ give: { checks: [C1, { ...C1, id: 'C2', minLevel: '실행됨', command: 'node src/run.js' }] }, checks: said(['C1', '검사됨', TEST], ['C2', '판단']) }), '하나가 요구한 등급에 못 미친다');
  verified(once({ give: { checks: [{ ...C1, minLevel: '판단' }] }, command: null, checks: said(['C1', '판단']) }), '판단만 요구했어도 시험을 돌리지 않았다');
  verified(once({ command: 'node --test test/other.test.js' }), '정해 둔 것과 다른 명령을 돌렸다');
  for (const command of ['npm run build', 'npx tsc --noEmit', 'npx eslint test', 'node --check test/cart.test.js', 'test -f src/cart.js', 'npm install jest', 'node src/run.js']) verified(once({ give: { checks: [free] }, command }), `시험이 아니다: ${command}`);
});

test('담당이든 오너든 끝냄으로 보고하지 않았으면 검증하고, 오너가 막힘이면 지금처럼 검증도 표시도 없다', () => {
  verified(once({ owner: { result: 'partial' } }), '오너가 일부만 끝냄');
  verified(once({ extra: { result: 'partial', cause: 'other' } }), '담당이 일부만 끝냄');
  const at = once({ owner: { result: 'blocked' } });
  assert.deepEqual([at.h.status(at.root), checkers(at.h, at.id), result(at.h, at.id).verified], ['reported', [], null]);
});

test('빠뜨린 파일, 경로 밖 변경, 그대로인 파일, 누구 것인지 모르는 변경, 합치지 못한 것이 있으면 검증한다', () => {
  verified(once({ changes: [edit('a', 'b'), edit('a', 'b', 'src/extra.js')] }), '보고에 빠진 파일');
  verified(once({ changes: [edit('a', 'b'), edit('a', 'b', 'other/x.js')], said: [FILE, 'other/x.js'] }), '경로 밖 변경');
  verified(once({ said: [FILE, 'src/same.js'] }), '바꿨다고 했으나 그대로인 파일');

  const unsure = room();
  const [lead] = give(unsure);
  finish(unsure.h, lead);
  unsure.h.store.run('UPDATE snapshots SET unsure_json = ? WHERE assignment_id = ?', JSON.stringify([999]), lead);
  tell(unsure.h, unsure.root, [lead]);
  verified(unsure, '누구 것인지 확실하지 않은 변경');

  const unmerged = room();
  const [other] = give(unmerged);
  finish(unmerged.h, other);
  const report = unmerged.h.store.one('SELECT * FROM reports WHERE assignment_id = ?', other);
  unmerged.h.store.update('reports', report.id, { files: { ...report.files, unmerged: { why: '겹침' } } });
  tell(unmerged.h, unmerged.root, [other]);
  verified(unmerged, '합치지 못한 것');
});

test('L1 이 아니거나 맡긴 배정이 둘이면(작업자, 뒤에 더한 말, 멈춘 배정 포함) 검증한다', async () => {
  const high = room();
  const [one] = give(high);
  finish(high.h, one);
  high.h.store.update('issues', high.id, { level: 'L2' });
  tell(high.h, high.root, [one]);
  verified(high, 'L2');

  const two = room();
  const pair = give(two, { count: 2 });
  finish(two.h, pair[0]);
  finish(two.h, pair[1], { changes: [], said: [] });
  tell(two.h, two.root, pair);
  verified(two, '배정이 둘이다. 하나는 고친 것이 없어도 센다');

  const split = room();
  const [lead] = give(split);
  split.h.ok(lead, 'delegate', { assignments: [job('손', ['src'], { checks: [C1] })] }); split.h.end(lead);
  const worker = split.h.child(lead, '손');
  finish(split.h, worker);
  split.h.ok(lead, 'accept', { id: worker });
  finish(split.h, lead, { changes: [] });
  tell(split.h, split.root, [lead]);
  verified(split, '작업자까지 둘이다');

  const more = room();
  const [first] = give(more);
  sendMessage(more.h.hub, more.id, { text: '이름도 바꿔 줘' });
  const [second] = give(more, { goal: '이름을 바꾼다' });
  finish(more.h, first);
  finish(more.h, second, { changes: [edit('a', 'b', 'src/name.js')], said: ['src/name.js'] });
  tell(more.h, more.root, [first, second]);
  verified(more, '보고하기 전에 말이 더해져 둘이 됐다');

  const halted = room();
  const [dead] = give(halted);
  stop(halted.h.hub, dead);
  halted.h.end(dead, { changes: [edit('a', 'half', 'src/half.js')] });
  await later();
  assert.equal(halted.h.status(dead), 'cancelled');
  next(halted.h, halted.id, '이어서 해 줘');
  if (!halted.h.prompt(halted.root).includes('이어서 해 줘')) halted.h.end(halted.root); // 턴이 끝나야 오너가 그 말을 받는다
  const [again] = give(halted, { goal: '다시 고친다' });
  finish(halted.h, again);
  tell(halted.h, halted.root, [again]);
  verified(halted, '멈춘 배정이 파일을 고쳐 두었다');
});

test('실패한 배정이 고쳐 둔 것만 있거나, 실패한 뒤 새로 맡겼으면 검증한다', () => {
  const fail = (h, lead) => { for (let turn = 0; h.live(lead) && turn < 9; turn += 1) { h.end(lead, { code: 1, outcome: { error: { message: '모델 오류' } }, changes: turn ? [] : [edit('a', 'half', 'src/half.js')] }); h.advance(120_000); } assert.equal(h.status(lead), 'failed'); };
  const only = room();
  const [dead] = give(only);
  fail(only.h, dead);
  tell(only.h, only.root, []);
  verified(only, '실패한 배정의 변경만 남았다');

  const both = room();
  const [first] = give(both);
  fail(both.h, first);
  const [again] = give(both, { goal: '다시 고친다' });
  finish(both.h, again);
  tell(both.h, both.root, [again]);
  verified(both, '실패한 배정과 새 배정');
});

test('되돌려 보냈다가 다시 보고한 것은 마지막 보고로 본다', () => {
  const back = (first, second) => {
    const at = room();
    const [lead] = give(at);
    finish(at.h, lead, first);
    at.h.ok(at.root, 'send_back', { id: lead, reason: '다시' }); at.h.end(at.root);
    finish(at.h, lead, { changes: [edit('b\n', 'c\n')], ...second });
    tell(at.h, at.root, [lead]);
    return at;
  };
  skipped(back({ code: 1 }, {}), '처음에는 실패했지만 고쳐서 통과했다');
  verified(back({}, { extra: { result: 'partial', cause: 'other' } }), '마지막 보고가 끝냄이 아니다');
  verified(back({}, { code: 1 }), '마지막 보고의 시험이 실패했다');
});

test('건너뛴 뒤에 바뀐 것이 없으면 그대로 두고, 더 고쳤으면 새로 한 일만으로 가리되 검증자는 건너뛴 변경까지 본다', () => {
  const at = once();
  const { h, id, root } = at;
  next(h, id, '왜 그렇게 했어?');
  h.ok(root, 'report', { result: 'done', summary: '이래서 했습니다', commitMessage: '쿠폰 추가' }); h.end(root);
  assert.deepEqual([h.status(root), checkers(h, id), result(h, id).verified], ['reported', [], null], '건너뛴 변경 때문에 뒤늦게 검증하지도, 앞의 표시를 다시 붙이지도 않는다');

  next(h, id, '색도 바꿔 줘');
  const [second] = give(at, { goal: '색을 바꾼다' });
  finish(h, second, { changes: [edit('빨강\n', '파랑\n', 'src/color.js')], said: ['src/color.js'] });
  tell(h, root, [second]);
  skipped(at, '새로 한 일도 작은 수정이다');
  assert.equal(issueView(h.hub, id).messages.filter((message) => message.result?.verified?.small).length, 2);

  next(h, id, '크기도 바꿔 줘');
  const [third] = give(at, { goal: '크기를 바꾼다', checks: [] });
  finish(h, third, { command: null, changes: [edit('1\n', '2\n', 'src/size.js')], said: ['src/size.js'] });
  tell(h, root, [third]);
  const [verifier] = checkers(h, id);
  assert.deepEqual([h.status(root), h.status(verifier)], ['waiting_children', 'running']);
  for (const file of [FILE, 'src/color.js', 'src/size.js']) assert.ok(h.prompt(verifier).includes(`--- ${file}`), `검증자가 받는 변경: ${file}`);
  assert.deepEqual(trainsView(h.hub).trains.filter((item) => item.checking).map((item) => item.id), [at.lead, second, third]);
  pass(h, verifier);
  assert.deepEqual([result(h, id).verified.done, result(h, id).verified.assignmentId, 'small' in result(h, id).verified], [true, verifier, false]);

  next(h, id, '글꼴도 바꿔 줘');
  const [fourth] = give(at, { goal: '글꼴을 바꾼다' });
  finish(h, fourth, { changes: [edit('1\n', '2\n', 'src/font.js')], said: ['src/font.js'] });
  tell(h, root, [fourth]);
  assert.deepEqual([h.status(root), checkers(h, id), result(h, id).verified], ['reported', [verifier], SMALL], '검증한 뒤의 작은 수정도 건너뛴다');
});

test('막힘으로 지나갔거나 보고가 나가기 전에 검증한 일이 남아 있으면, 새로 한 일이 작아도 검증한다', () => {
  const blocked = once({ owner: { result: 'blocked' } });
  next(blocked.h, blocked.id, '색도 바꿔 줘');
  const [color] = give(blocked, { goal: '색을 바꾼다' });
  finish(blocked.h, color, { changes: [edit('1', '2', 'src/color.js')], said: ['src/color.js'] });
  tell(blocked.h, blocked.root, [color]);
  assert.equal(checkers(blocked.h, blocked.id).length, 1, '검증하지도 건너뛰지도 않은 변경이 남았다');

  // 검증하는 동안 말이 더해져 들고 있던 보고를 버렸다. 앞의 검증을 새로 고친 것까지 본 것처럼 붙이면 안 된다
  const held = once({ give: { checks: [] }, command: null });
  sendMessage(held.h.hub, held.id, { text: '색도 바꿔 줘' });
  pass(held.h, checkers(held.h, held.id)[0]);
  const [late] = give(held, { goal: '색을 바꾼다' });
  finish(held.h, late, { changes: [edit('1', '2', 'src/color.js')], said: ['src/color.js'] });
  if (!held.h.live(held.root)) held.h.advance(1000);
  tell(held.h, held.root, [late]);
  assert.equal(checkers(held.h, held.id).length, 2);
});

test('검증자를 끄면 가리지 않고 지금처럼 표시가 없고, 검증자가 멈춘 것은 작은 수정과 섞이지 않는다', async () => {
  const off = once({}, room('off'));
  assert.deepEqual([off.h.status(off.root), checkers(off.h, off.id), result(off.h, off.id).verified], ['reported', [], null]);
  assert.equal(off.h.store.one('SELECT files_json FROM reports WHERE assignment_id = ?', off.root).files.small, undefined);

  const at = once({ give: { checks: [] }, command: null });
  const [verifier] = checkers(at.h, at.id);
  stop(at.h.hub, verifier);
  await later();
  assert.deepEqual(result(at.h, at.id).verified, { assignmentId: verifier, done: false, text: '사용자가 검증을 멈춤' });
});

// 사본에서 일하는 담당 하나. 프로젝트는 저장소 안의 app 폴더다
async function copied(t) {
  const h = await copyRoom(t, { 'app/a.txt': '1\n', 'app/b.txt': '1\n', '밖.txt': '1\n' });
  setRoles(h.hub, { owner: pick, lead: pick, worker: pick, verifier: pick });
  h.store.update('projects', h.project, { path: path.join(h.source, 'app') });
  const { id, root, ids: [lead] } = await h.give(['고친다'], { checks: [C1] });
  const fix = async (text) => {
    h.edit(lead, 'a.txt', text);
    h.shell(lead, TEST);
    await h.finish(lead, { changedFiles: ['a.txt'], checks: [{ id: 'C1', level: '검사됨', command: TEST, exitCode: 0 }] });
  };
  const wrap = async () => { tell(h, root, [lead]); await h.calm(); };
  const back = async () => { h.ok(root, 'send_back', { id: lead, reason: '다시' }); h.end(root); await h.calm(); };
  const outer = () => fs.writeFileSync(path.join(h.copy(lead).root, '..', '밖.txt'), '2\n');
  return { h, id, root, lead, fix, wrap, back, outer };
}

test('사본에서 고친 것이 모두 프로젝트 폴더에 들어간 작은 수정은 건너뛴다. 되돌려 보냈거나 합치다 한 번 돌아왔어도 같다', async (t) => {
  const at = await copied(t);
  await at.fix('2\n');
  assert.equal(at.h.read('app/a.txt'), '2\n');
  await at.back();
  await at.fix('3\n');
  await at.wrap();
  skipped(at, '되돌려 보낸 뒤 다시 합쳤다');

  const retried = await copied(t);
  retried.h.put({ 'app/b.txt': '2\n' }); // 원본이 바뀌어 합치기 전에 확인을 다시 돌린다
  retried.h.runner.checks = async () => ({ code: 1, output: '틀린 곳' });
  await retried.fix('2\n');
  assert.equal(retried.h.read('app/a.txt'), '1\n');
  retried.h.runner.checks = async () => ({ code: 0 });
  await retried.fix('3\n');
  assert.equal(retried.h.read('app/a.txt'), '3\n');
  await retried.wrap();
  skipped(retried, '확인이 실패해 돌아왔다가 합쳐졌다');
});

test('사본에서 고친 것 가운데 프로젝트 폴더에 합치지 않은 것이 있거나 가릴 수 없으면 검증한다', async (t) => {
  const outside = await copied(t);
  outside.outer();
  await outside.fix('2\n');
  assert.deepEqual(outside.h.report(outside.lead).files.merged.outside, ['밖.txt']);
  assert.deepEqual([outside.h.read('app/a.txt'), outside.h.read('밖.txt')], ['2\n', '1\n']);
  await outside.wrap();
  verified(outside, '프로젝트 폴더 밖의 변경이 사본에만 남았다');

  const before = await copied(t);
  before.outer();
  await before.fix('2\n');
  await before.back();
  await before.fix('3\n');
  assert.equal(before.h.report(before.lead).files.merged.outside, undefined, '두 번째 보고에는 다시 나오지 않는다');
  await before.wrap();
  verified(before, '되돌려 보내기 전에 남은 폴더 밖의 변경');

  const named = await copied(t);
  await named.fix('2\n');
  const report = named.h.report(named.lead);
  named.h.store.update('reports', report.id, { files: { ...report.files, merged: { ...report.files.merged, unnamed: ['A.txt'] } } });
  await named.wrap();
  verified(named, '바꾸지 못한 이름');

  const cut = await copied(t);
  const { copying } = cut.h.hub;
  const landing = copying.landing.bind(copying);
  copying.landing = async (copy) => { const plan = await landing(copy); copying.landing = landing; post(cut.h.hub, cut.lead, 'resume', { by: 'user' }); return plan; };
  cut.outer();
  await cut.fix('2\n');
  assert.deepEqual([cut.h.read('app/a.txt'), cut.h.report(cut.lead)], ['2\n', null], '합쳤지만 보고는 나가지 않았다');
  await cut.fix('3\n');
  assert.equal(cut.h.report(cut.lead).files.merged.outside, undefined);
  await cut.wrap();
  verified(cut, '합치는 사이 새 말이 와 무엇을 넣지 않았는지 남지 않았다');
});
