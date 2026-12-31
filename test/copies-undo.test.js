// 사본에서 합쳐 넣은 변경의 되돌리기: 하나만 빼도 다른 작업과 사용자의 수정이 남고, 떼어 낼 수 없으면 아무것도 바꾸지 않고 알리는지. 폴더와 git 은 진짜다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyRoom } from './helpers.js';
import { changesView } from '../server/core/diff.js';
import { gapOf, keptDocs, leaveDocs, takeDoc } from '../server/core/doc-seats.js';
import { landedUndo } from '../server/core/landed.js';
import { applyUndo, previewUndo, revertUndo } from '../server/core/undo.js';

const LINES = `${Array.from({ length: 12 }, (_, index) => `줄 ${index + 1}`).join('\n')}\n`;
const line = (number, text) => (old) => old.replace(new RegExp(`^줄 ${number}( .*)?$`, 'm'), `줄 ${number} ${text}`);
const undo = async (h, scope) => applyUndo(h.hub, scope, await landedUndo(h.hub, scope));
const preview = async (h, scope) => previewUndo(h.hub, scope, await landedUndo(h.hub, scope)).items;
const text = (...changes) => changes.reduce((old, change) => change(old), LINES);

test('합쳐 넣은 두 배정 가운데 하나만 되돌려도 다른 쪽과 사용자가 고친 것이 남고, 되돌리기도 취소된다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'b.txt': 'b\n' });
  const { id: issueId, root, ids: [a, b] } = await h.give(['하나', '둘']);
  h.edit(a, 'a.txt', line(2, '가')); h.edit(a, 'new.txt', '새것\n'); h.edit(b, 'a.txt', line(10, '나')); h.edit(b, 'b.txt', '나\n');
  await h.finish(a); await h.finish(b);
  h.put({ 'a.txt': line(6, '사용자')(h.read('a.txt')) });
  assert.deepEqual((await preview(h, { issueId, assignmentId: a })).map((item) => [item.path, item.state]), [['a.txt', 'ready'], ['new.txt', 'ready']]);
  const { id } = await undo(h, { issueId, assignmentId: a });
  assert.deepEqual([h.read('a.txt'), h.read('b.txt'), h.read('new.txt')], [text(line(10, '나'), line(6, '사용자')), '나\n', null]);
  revertUndo(h.hub, id);
  assert.deepEqual([h.read('a.txt'), h.read('new.txt')], [text(line(2, '가'), line(10, '나'), line(6, '사용자')), '새것\n']);
  await undo(h, { issueId, assignmentId: b });
  assert.deepEqual([h.read('a.txt'), h.read('b.txt')], [text(line(2, '가'), line(6, '사용자')), 'b\n']);

  // 되돌린 뒤에 그 배정이 이어서 일해도 되돌린 것이 살아나지 않는다
  h.ok(root, 'send_back', { id: b, reason: '다시' }); h.end(root); await h.calm();
  assert.equal(h.inCopy(b, 'a.txt'), text(line(2, '가'), line(6, '사용자')), '되돌린 원본을 받아 이어 한다');
  h.edit(b, 'a.txt', line(12, '다시'));
  await h.finish(b);
  assert.equal(h.read('a.txt'), text(line(2, '가'), line(6, '사용자'), line(12, '다시')));
  await undo(h, { issueId });
  assert.deepEqual([h.read('a.txt'), h.read('b.txt'), h.read('new.txt')], [text(line(6, '사용자')), 'b\n', null], '문제 전체를 되돌려도 사용자의 것은 남는다');
});

test('뒤에 다른 작업이 같은 곳을 또 고쳤거나 똑같이 고친 줄이 있으면 아무것도 바꾸지 않고 알린다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'b.txt': LINES, 'c.txt': 'c\n' });
  const { id: issueId, ids: [a, b] } = await h.give(['하나', '둘']);
  h.edit(a, 'a.txt', line(2, '같음')); h.edit(b, 'a.txt', (old) => line(10, '나')(line(2, '같음')(old)));
  h.edit(a, 'c.txt', '하나\n');
  await h.finish(a); await h.finish(b);
  const merged = text(line(2, '같음'), line(10, '나'));
  assert.equal(h.read('a.txt'), merged);
  const [item, other] = await preview(h, { issueId, assignmentId: a });
  assert.deepEqual([item.state, item.by.map((owner) => owner.assignmentId), item.choices, other.state], ['stuck', [b], ['skip'], 'ready'], '사본에서 합친 파일은 통째로 돌리는 길을 주지 않는다');
  assert.match(item.why, new RegExp(`뒤에 합친 배정 #${b} 화면 도 똑같이 고친 줄`));
  await assert.rejects(undo(h, { issueId, assignmentId: a, whole: { 'a.txt': item.now } }), /똑같이 고친 줄/);
  await assert.rejects(undo(h, { issueId, assignmentId: a, force: true }), /똑같이 고친 줄/);
  assert.deepEqual([h.read('a.txt'), h.read('c.txt')], [merged, '하나\n'], '함께 되돌리려던 다른 파일도 그대로다');
  await undo(h, { issueId, assignmentId: b });
  assert.equal(h.read('a.txt'), text(line(2, '같음')), '뒤 작업만 빼면 앞 작업의 줄은 남는다');
  await undo(h, { issueId, assignmentId: a });
  assert.deepEqual([h.read('a.txt'), h.read('c.txt')], [LINES, 'c\n'], '뒤 작업을 먼저 되돌리면 앞의 것도 된다');

  const { id: next, ids: [c] } = await h.give(['셋']);
  h.edit(c, 'b.txt', line(4, '다')); await h.finish(c);
  h.put({ 'b.txt': line(4, '사용자가 또 고침')(h.read('b.txt')) });
  await assert.rejects(undo(h, { issueId: next, force: true }), /또 고쳐, 이것만 되돌릴 수 없습니다/);
  assert.equal(h.read('b.txt'), text(line(4, '사용자가 또 고침')));
});

// a 만 되돌리면 아무것도 바뀌지 않고 까닭을 알리며, b 부터 되돌리면 둘 다 된다. 되돌리기는 거꾸로 취소할 수 있다
async function keepsBoth(h, [a, b], why, { file = 'a.txt', start = LINES, middle }) {
  const merged = h.read(file);
  const { issue_id: first } = h.get(a); const { issue_id: second } = h.get(b);
  await assert.rejects(undo(h, { issueId: first, assignmentId: a, force: true }), why);
  assert.equal(h.read(file), merged, '아무것도 바뀌지 않는다');
  const later = await undo(h, { issueId: second, assignmentId: b });
  assert.equal(h.read(file), middle, 'a 도 고친 줄이라 남는다');
  const last = await undo(h, { issueId: first, assignmentId: a });
  assert.equal(h.read(file), start);
  assert.throws(() => revertUndo(h.hub, later.id), /되돌린 뒤 또 바뀐 파일/, 'a 가 빠진 채로는 b 만 되살릴 수 없다');
  revertUndo(h.hub, last.id);
  assert.equal(h.read(file), middle);
  revertUndo(h.hub, later.id);
  assert.equal(h.read(file), merged);
}

test('똑같이 고친 줄이 있으면, 그 뒤에 사용자가 다른 줄을 또 고쳤어도 말없이 지우지 않는다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'b.txt': LINES });
  const { id: issueId, ids } = await h.give(['하나', '둘']);
  for (const id of ids) h.edit(id, 'a.txt', line(2, '같음'));
  h.edit(ids[1], 'a.txt', line(10, '나'));
  const cut = (old) => old.replace('줄 2\n', '');
  for (const id of ids) h.edit(id, 'b.txt', cut);
  h.edit(ids[1], 'b.txt', line(10, '나'));
  for (const id of ids) await h.finish(id);
  h.put({ 'a.txt': line(10, '사용자')(h.read('a.txt')), 'b.txt': line(10, '사용자')(h.read('b.txt')) });
  const now = [h.read('a.txt'), h.read('b.txt')];
  assert.deepEqual(now, [text(line(2, '같음'), line(10, '사용자')), cut(text(line(10, '사용자')))]);
  for (const file of ['a.txt', 'b.txt']) await assert.rejects(undo(h, { issueId, assignmentId: ids[0], file }), /똑같이 고친 줄/);
  assert.deepEqual([h.read('a.txt'), h.read('b.txt')], now);
});

test('겹친 것을 AI 가 풀어 합쳤어도, 똑같이 고친 줄은 말없이 지우지 않는다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES });
  const { ids: [a, b] } = await h.give(['하나', '둘']);
  h.edit(a, 'a.txt', line(2, '같음')); h.edit(a, 'a.txt', line(8, '가'));
  h.edit(b, 'a.txt', line(2, '같음')); h.edit(b, 'a.txt', line(8, '나'));
  await h.finish(a); await h.finish(b);
  assert.match(h.inCopy(b, 'a.txt'), /<<<<<<</);
  // a 가 고친 줄 8 은 원래대로 두고 b 의 것은 아래 줄로 옮겨 푼다. 그래야 a 의 변경이 겹치지 않고 빠진다
  h.edit(b, 'a.txt', () => text(line(2, '같음'), line(8, '가'), line(11, '나'))); await h.finish(b);
  assert.equal(h.read('a.txt'), text(line(2, '같음'), line(8, '가'), line(11, '나')));
  await keepsBoth(h, [a, b], /똑같이 고친 줄/, { middle: text(line(2, '같음'), line(8, '가')) });
});

test('이미 똑같아서 뒤 배정이 넣을 것이 없었어도, 그 배정도 고친 줄은 말없이 지우지 않는다', { timeout: 240_000, concurrency: 3 }, async (all) => {
  // 같은 문제의 두 배정, 다른 문제의 두 배정, 똑같이 만든 파일.
  // 저장소를 셋 만들어 git 을 300번쯤 띄운다. 차례로 돌리면 PC 가 바쁠 때 제한 시간을 넘으므로, 서로 상관없는 셋을 함께 돌린다
  await Promise.all(['같은 문제', '다른 문제', '새 파일'].map((kind) => all.test(kind, async (t) => {
    const h = await copyRoom(t, kind === '새 파일' ? { 'x.txt': 'x\n' } : { 'a.txt': LINES });
    const one = await h.give(kind === '다른 문제' ? ['하나'] : ['하나', '둘']);
    const [a, b] = kind === '다른 문제' ? [one.ids[0], (await h.give(['둘'])).ids[0]] : one.ids;
    for (const id of [a, b]) h.edit(id, 'a.txt', kind === '새 파일' ? LINES : line(2, '같음'));
    if (kind !== '새 파일') h.edit(a, 'a.txt', line(8, '가'));
    await h.finish(a); await h.finish(b);
    const middle = h.read('a.txt');
    assert.deepEqual(changesView(h.hub, h.get(b).issue_id).files.map((file) => file.path), kind === '다른 문제' ? [] : ['a.txt']);
    await keepsBoth(h, [a, b], kind === '다른 문제' ? /똑같이 고친 줄[^]*직접 고쳐 주세요/ : /똑같이 고친 줄[^]*뒤에 고친 작업을 먼저/, { middle, start: kind === '새 파일' ? null : LINES });
    assert.deepEqual(h.rows(b).map((row) => row.before_hash === row.after_hash), [true], '바뀐 것은 없어도 고쳤다는 것은 적힌다');
    if (kind === '다른 문제') return;
    await undo(h, { issueId: one.id });
    assert.equal(h.read('a.txt'), kind === '새 파일' ? null : LINES, '문제 전체는 한 번에 된다');
  })));
});

test('뒤 배정이 같은 파일의 다른 줄을 고쳤거나, 똑같이 고쳤던 줄을 버렸으면 막지 않는다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'b.txt': LINES });
  const { id: issueId, ids: [a, b] } = await h.give(['하나', '둘']);
  // 다른 곳에 저마다 넣은 같은 글은 함께 고친 것이 아니다
  h.edit(a, 'a.txt', (old) => old.replace('줄 3\n', '줄 3\n}\n끝\n')); h.edit(b, 'a.txt', (old) => old.replace('줄 9\n', '줄 9\n}\n끝\n'));
  h.edit(a, 'b.txt', line(8, '가')); h.edit(b, 'b.txt', line(8, '나'));
  await h.finish(a); await h.finish(b);
  h.edit(b, 'b.txt', () => text(line(8, '가'), line(2, '나'))); await h.finish(b);
  h.put({ 'a.txt': line(12, '사용자')(h.read('a.txt')) });
  await undo(h, { issueId, assignmentId: a });
  assert.deepEqual([h.read('a.txt'), h.read('b.txt')], [text(line(12, '사용자')).replace('줄 9\n', '줄 9\n}\n끝\n'), text(line(2, '나'))]);
});

test('맨 위 설명 문서도 저마다 제 사본에서 고친 것만 적히고, 하나만 되돌리면 다른 쪽이 남는다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'README.md': LINES });
  const { id: issueId, ids: [a, b] } = await h.give(['하나', '둘']);
  h.edit(a, 'README.md', line(2, '가')); h.edit(b, 'README.md', line(10, '나'));
  await h.finish(a); await h.finish(b);
  assert.equal(h.read('README.md'), text(line(2, '가'), line(10, '나')));
  const read = (hash) => h.hub.blobs.read(hash).toString();
  const [first, second] = [h.rows(a)[0], h.rows(b)[0]];
  assert.deepEqual([read(first.before_hash), read(first.after_hash), read(second.before_hash), read(second.after_hash)], [LINES, text(line(2, '가')), text(line(2, '가')), h.read('README.md')]);
  await undo(h, { issueId, assignmentId: a });
  assert.equal(h.read('README.md'), text(line(10, '나')));
});

const DOC = 'README.md';
const both = (...changes) => (old) => changes.reduce((now, change) => change(now), old);

test('두 배정이 설명 문서의 같은 줄을 똑같이 고쳤으면 하나만 되돌려도 줄이 남고, 둘 다 되돌려야 사라진다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { [DOC]: LINES });
  const { id: issueId, ids: [a, b] } = await h.give(['하나', '둘']);
  h.edit(a, DOC, line(2, '같음')); h.edit(b, DOC, both(line(2, '같음'), line(10, '나')));
  await h.finish(a); await h.finish(b);
  const merged = text(line(2, '같음'), line(10, '나'));
  const only = (id) => undo(h, { issueId, assignmentId: id });
  assert.equal(h.read(DOC), merged);
  // 앞의 것을 되돌리고 취소하기
  const first = await only(a);
  assert.equal(h.read(DOC), merged, 'b 도 고친 줄이라 남는다');
  revertUndo(h.hub, first.id);
  assert.equal(h.read(DOC), merged);
  // 뒤의 것부터
  const later = await only(b);
  assert.equal(h.read(DOC), text(line(2, '같음')), 'a 도 고친 줄이라 남는다');
  const last = await only(a);
  assert.equal(h.read(DOC), LINES);
  // 되돌린 차례 그대로 취소해도, 저마다 고친 것이 돌아온다
  revertUndo(h.hub, later.id);
  assert.equal(h.read(DOC), merged, 'b 는 줄 2 도 고쳤다');
  revertUndo(h.hub, last.id);
  assert.equal(h.read(DOC), merged);
  // 앞의 것부터 둘 다. 사이에 사용자가 고친 것은 남는다
  await only(a);
  h.put({ [DOC]: line(6, '사용자')(h.read(DOC)) });
  await only(b);
  assert.equal(h.read(DOC), text(line(6, '사용자')));
});

test('넣을 것이 없을 만큼 똑같이 고친 배정이 다른 문제에 있거나 이미 닫혔어도 그 줄이 남고, 그 배정도 되돌릴 수 있다', { timeout: 240_000 }, async (t) => {
  for (const closed of [false, true]) {
    const h = await copyRoom(t, { [DOC]: LINES });
    const one = await h.give(['하나']); const two = await h.give(['둘']);
    const [[a], [b]] = [one.ids, two.ids];
    h.edit(a, DOC, both(line(2, '같음'), line(5, '가'))); h.edit(b, DOC, line(2, '같음'));
    await h.finish(a); h.advance(1000); await h.finish(b); h.advance(1000);
    assert.equal(h.read(DOC), text(line(2, '같음'), line(5, '가')));
    if (closed) for (const { id } of [one, two]) h.store.update('issues', id, { status: 'done', closed_at: h.hub.now() });
    // 다른 일이 문서를 또 고치면 닫은 문제의 조각은 정리된다
    const three = await h.give(['셋']);
    h.edit(three.ids[0], DOC, line(12, '다')); await h.finish(three.ids[0]); h.advance(1000);
    await undo(h, { issueId: one.id });
    assert.equal(h.read(DOC), text(line(2, '같음'), line(12, '다')), `b 도 고친 줄이라 남는다(${closed})`);
    await undo(h, { issueId: two.id });
    assert.equal(h.read(DOC), text(line(12, '다')), `임자가 모두 되돌려졌다(${closed})`);
    if (!closed) continue;
    // 되돌리기에 쓰려고 남긴 닫은 문제의 조각은, 문서가 지금 어떤 내용이어야 하는지 볼 때는 쓰지 않는다
    h.store.update('issues', three.id, { status: 'done', closed_at: h.hub.now() });
    for (const run of h.store.all("SELECT id, assignment_id FROM runs WHERE status IN ('starting', 'running')")) h.end(run.assignment_id); // 보고를 받아 깨어난 오너들
    await h.calm();
    h.advance(1000);
    const { run } = h.live((await h.give(['넷'])).ids[0]);
    takeDoc(h.hub, run, h.project, DOC, '나'); leaveDocs(h.hub, run, h.project, [DOC], '나');
    assert.ok(h.store.setting(`doc:${h.project}:${DOC}`).log.length > 0);
    assert.deepEqual(keptDocs(h.hub, h.project), []);
    assert.equal(gapOf(h.hub, h.project, DOC), null);
  }
});

test('똑같이 고친 줄 곁이 겹쳐 AI 가 풀었으면, 말없이 지우지 않고 뒤의 것부터 되돌리게 한다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { [DOC]: LINES });
  const { id: issueId, ids: [a, b] } = await h.give(['하나', '둘']);
  h.edit(a, DOC, both(line(2, '같음'), line(3, '가'))); h.edit(b, DOC, both(line(2, '같음'), line(3, '나')));
  await h.finish(a); h.advance(1000); await h.finish(b); h.advance(1000);
  assert.match(h.inCopy(b, DOC), /<<<<<<</);
  h.edit(b, DOC, () => text(line(2, '같음'), line(3, '가 나'))); await h.finish(b);
  const merged = text(line(2, '같음'), line(3, '가 나'));
  assert.equal(h.read(DOC), merged);
  await assert.rejects(undo(h, { issueId, assignmentId: a, force: true }), /뒤에 고친 작업을 먼저 되돌리거나/);
  assert.equal(h.read(DOC), merged);
  await undo(h, { issueId, assignmentId: b });
  assert.equal(h.read(DOC), text(line(2, '같음'), line(3, '가')));
  await undo(h, { issueId, assignmentId: a });
  assert.equal(h.read(DOC), LINES);
});

test('원본에서 고친 배정과 사본에서 합친 배정이 똑같이 고친 줄도 하나만 되돌리면 남는다', { timeout: 240_000 }, async (t) => {
  for (const order of [[0, 1], [1, 0]]) {
    const h = await copyRoom(t, { [DOC]: LINES });
    const two = await h.give(['사본에서']);
    h.store.update('projects', h.project, { copies: 0 });
    const one = await h.give(['원본에서']); // 끈 뒤에 시작해 사본의 배정과 함께 돈다
    h.edit(two.ids[0], DOC, both(line(2, '같음'), line(10, '나')));
    h.edit(one.ids[0], DOC, both(line(2, '같음'), line(5, '가')));
    await h.finish(one.ids[0]); h.advance(1000); await h.finish(two.ids[0]);
    assert.equal(h.read(DOC), text(line(2, '같음'), line(5, '가'), line(10, '나')));
    const issues = [one.id, two.id];
    const done = await undo(h, { issueId: issues[order[0]] });
    assert.equal(h.read(DOC), text(line(2, '같음'), order[0] ? line(5, '가') : line(10, '나')));
    revertUndo(h.hub, done.id);
    assert.equal(h.read(DOC), text(line(2, '같음'), line(5, '가'), line(10, '나')));
    for (const index of order) await undo(h, { issueId: issues[index] });
    assert.equal(h.read(DOC), LINES);
  }
});

test('똑같이 지운 줄과 똑같이 만든 문서도 둘 다 되돌려야 돌아온다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { [DOC]: LINES });
  const { id: issueId, ids: [a, b] } = await h.give(['하나', '둘']);
  const cut = (old) => old.replace('줄 2\n', '');
  h.edit(a, DOC, cut); h.edit(b, DOC, both(cut, line(10, '나')));
  for (const id of [a, b]) h.edit(id, 'ARCHITECTURE.md', '# 구조\n');
  await h.finish(a); await h.finish(b);
  await undo(h, { issueId, assignmentId: a });
  assert.deepEqual([h.read(DOC), h.read('ARCHITECTURE.md')], [cut(text(line(10, '나'))), '# 구조\n']);
  await undo(h, { issueId, assignmentId: b });
  assert.deepEqual([h.read(DOC), h.read('ARCHITECTURE.md')], [LINES, null]);
});

test('사본 방식을 켜기 전에 적힌 변경도 그것만 빠지고, 겹치면 뒤에 고친 것이 사라지는 것을 보고 골라야 통째로 돌아간다', { timeout: 60_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES }, { on: false });
  const { id: issueId, ids: [a] } = await h.give(['하나']);
  h.edit(a, 'a.txt', line(2, '가')); await h.finish(a);
  h.store.update('projects', h.project, { copies: 1 });
  assert.equal((await landedUndo(h.hub, { issueId })).size, 0, '뒤에 고친 것이 없으면 셈할 것이 없다');
  h.put({ 'a.txt': line(6, '사용자')(h.read('a.txt')) });
  const { id } = await undo(h, { issueId });
  assert.equal(h.read('a.txt'), text(line(6, '사용자')));
  revertUndo(h.hub, id);
  h.put({ 'a.txt': line(2, '사용자')(h.read('a.txt')) });
  const now = h.read('a.txt');
  for (const force of [false, true]) await assert.rejects(undo(h, { issueId, force }), /이것만 되돌릴 수 없습니다/);
  assert.equal(h.read('a.txt'), now);
  const [item] = await preview(h, { issueId });
  assert.deepEqual(item.choices, ['whole']);
  await undo(h, { issueId, whole: { 'a.txt': item.now } });
  assert.equal(h.read('a.txt'), LINES);
});

test('원본에서 고친 배정 뒤에 사본에서 똑같이 고쳐 합쳤으면, 파일이 그대로여도 그 줄을 말없이 지우지 않는다', { timeout: 120_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES });
  const two = await h.give(['사본에서']);
  h.store.update('projects', h.project, { copies: 0 });
  const one = await h.give(['원본에서']);
  h.edit(two.ids[0], 'a.txt', line(2, '같음')); h.edit(one.ids[0], 'a.txt', line(2, '같음'));
  await h.finish(one.ids[0]); h.advance(1000); await h.finish(two.ids[0]);
  assert.deepEqual(h.rows(two.ids[0]).map((row) => row.before_hash === row.after_hash), [true]);
  const [item] = await preview(h, { issueId: one.id });
  assert.deepEqual([item.state, item.by.map((owner) => owner.assignmentId), item.choices], ['stuck', two.ids, ['whole']]);
  await assert.rejects(undo(h, { issueId: one.id, force: true }), /똑같이 고친 줄/);
  assert.equal(h.read('a.txt'), text(line(2, '같음')));
});
