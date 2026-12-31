// 기본 방식(사본을 쓰지 않는 방식)의 되돌리기: 고른 일이 바꾼 것만 빠지고 뒤나 사이에 남이 고친 것은 남는지, 떼어 낼 수 없으면 아무것도 바꾸지 않고 까닭과 고를 길을 주는지, 미리 보기가 실제와 같은지. 임시 폴더의 진짜 파일로 본다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { changesView } from '../server/core/diff.js';
import { landedUndo } from '../server/core/landed.js';
import { applyUndo, previewUndo, revertUndo, undoDiff } from '../server/core/undo.js';
import { Blobs } from '../server/store/blobs.js';
import { makeHub, job, done } from './helpers.js';

const LINES = `${Array.from({ length: 12 }, (_, index) => `줄 ${index + 1}`).join('\n')}\n`;
const line = (number, text) => (old) => old.replace(new RegExp(`^줄 ${number}( .*)?$`, 'm'), `줄 ${number} ${text}`);
const text = (...changes) => changes.reduce((old, change) => change(old), LINES);
const USER = { assignmentId: null, issueId: null, name: null, goal: null };
const TIME = { timeout: 240_000 };
const [A, B] = ['src/a.txt', 'src/b.txt'];
const ids = (owners) => owners.map((item) => item.assignmentId);

// 배정들은 먼저 모두 끝내 두고, 저마다 고친 것은 work 로 차례대로 파일에 쓰고 적는다. 한 번이 실행 하나다
function room(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '허브 골라 되돌림 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const h = makeHub({}, { folder: root, blobs: new Blobs(path.join(root, '창고')) });
  h.agent('화면');
  const at = (name) => path.join(root, name);
  const read = (name) => { try { return fs.readFileSync(at(name), 'utf8'); } catch { return null; } };
  // 내용이나, 지금 내용을 받아 고치는 함수. null 이면 지운다
  const put = (name, value) => {
    const next = typeof value === 'function' ? value(read(name)) : value;
    if (next === null) { fs.rmSync(at(name), { force: true }); return; }
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), next);
  };
  const hash = (name) => (fs.existsSync(at(name)) ? h.hub.blobs.put(fs.readFileSync(at(name))) : null);
  for (const [name, value] of Object.entries(files)) put(name, value);
  const x = {
    h, read, put, hash,
    give(...goals) {
      const { id, root: owner } = h.issue();
      h.card(owner, 'L1');
      h.ok(owner, 'delegate', { assignments: goals.map((goal) => job('화면', ['src'], { goal })) }); h.end(owner);
      const made = h.store.all("SELECT id FROM assignments WHERE issue_id = ? AND role = 'lead' ORDER BY id", id).map((item) => item.id);
      for (const one of made) { h.ok(one, 'report', done()); h.end(one); }
      return { id, ids: made };
    },
    work(id, name, value, more = {}) {
      h.advance(1000);
      const { issue_id, provider, model, status } = h.store.one('SELECT * FROM runs WHERE assignment_id = ? ORDER BY id LIMIT 1', id);
      const run = h.store.insert('runs', { issue_id, assignment_id: id, token: `시험 ${h.hub.now()}`, provider, model, status, started_at: h.hub.now(), ended_at: h.hub.now() });
      const before = hash(name);
      put(name, value);
      h.store.insert('snapshots', { issue_id, assignment_id: id, run_id: run, path: name, before_hash: before, after_hash: hash(name), created_at: h.hub.now(), ...more });
      h.advance(1000);
    },
    scope: (id) => ({ issueId: h.get(id).issue_id, assignmentId: id }),
    async undo(scope) { h.advance(1000); const made = applyUndo(h.hub, scope, await landedUndo(h.hub, scope)); h.advance(1000); return made; },
    revert(id) { revertUndo(h.hub, id); h.advance(1000); },
    preview: async (scope) => previewUndo(h.hub, scope, await landedUndo(h.hub, scope)).items,
    diff: (scope, name, side) => undoDiff(h.hub, { ...scope, path: name, side }),
    // 거절해야 하고, 파일과 기록이 모두 그대로여야 한다
    async refuses(scope, why, names = [A]) {
      const look = () => JSON.stringify([names.map(hash), h.store.all('SELECT id, undo_id FROM snapshots'), h.store.all('SELECT id FROM undos')]);
      const before = look();
      await assert.rejects(x.undo(scope), why);
      assert.equal(look(), before, '아무것도 바뀌지 않는다');
    },
  };
  return x;
}

test('뒤에 다른 배정과 사용자가 다른 곳을 고쳤으면 이 일의 줄만 빠지고, 미리 보기가 그대로 알려 준다', TIME, async (t) => {
  const x = room(t, { [A]: LINES });
  const { id: issueId, ids: [a] } = x.give('하나'); const { id: other, ids: [b] } = x.give('둘');
  x.work(a, A, line(2, '가')); x.work(b, A, line(6, '나')); x.put(A, line(10, '사용자'));
  const now = x.read(A);
  const [item] = await x.preview({ issueId });
  assert.deepEqual([item.state, item.why, item.out, item.by, item.choices], ['ready', null, { added: 1, removed: 1 }, [], []]);
  assert.deepEqual(item.stays, [{ assignmentId: b, issueId: other, name: '화면', goal: '둘' }, USER]);
  const after = text(line(6, '나'), line(10, '사용자'));
  assert.deepEqual(await x.diff({ issueId }, A, 'out'), { before: now, after });
  assert.deepEqual(await x.diff({ issueId }, A, 'stay'), { before: LINES, after });
  assert.equal(x.read(A), now, '보기만 해서는 바뀌지 않는다');
  const { id } = await x.undo({ issueId });
  assert.equal(x.read(A), after);
  x.revert(id);
  assert.equal(x.read(A), now, '취소하면 그대로 돌아온다');
  // 앞의 일을 되돌린 뒤 뒤의 일을 되돌려도 앞의 일이 되살아나지 않는다
  await x.undo({ issueId });
  assert.deepEqual((await x.preview({ issueId: other }))[0].stays, [USER]);
  assert.deepEqual(await x.diff({ issueId: other }, A, 'stay'), { before: LINES, after: text(line(10, '사용자')) }, '되돌린 앞의 일은 작업 전 내용에도 들지 않는다');
  await x.undo({ issueId: other });
  assert.equal(x.read(A), text(line(10, '사용자')));
});

test('이 일 사이에 남이 고친 것은, 파일이 이 일의 마지막 내용 그대로여도 남긴다', TIME, async (t) => {
  for (const who of ['배정', '사용자']) {
    const x = room(t, { [A]: LINES });
    const { ids: [a, b] } = x.give('하나', '둘');
    x.work(a, A, line(2, '가'));
    if (who === '배정') x.work(b, A, line(6, '나')); else x.put(A, line(6, '나'));
    x.work(a, A, line(10, '가'));
    const [item] = await x.preview(x.scope(a));
    assert.deepEqual([item.state, ids(item.stays), item.out], ['ready', [who === '배정' ? b : null], { added: 2, removed: 2 }]);
    await x.undo(x.scope(a));
    assert.equal(x.read(A), text(line(6, '나')), who);
  }
  // 이 일이 덮어쓴 남의 줄도 되살아나고, 남는 것으로 알린다
  const x = room(t, { [A]: LINES });
  const { ids: [a, b] } = x.give('하나', '둘');
  x.work(a, A, line(2, '가')); x.work(b, A, line(6, '나')); x.work(a, A, line(6, '가가 덮음'));
  assert.deepEqual(ids((await x.preview(x.scope(a)))[0].stays), [b]);
  await x.undo(x.scope(a));
  assert.equal(x.read(A), text(line(6, '나')));
});

test('두 일을 어느 차례로 되돌려도, 문제 전체를 한 번에 되돌려도 처음 내용이 된다', TIME, async (t) => {
  for (const order of [[0, 1], [1, 0], null]) {
    const x = room(t, { [A]: LINES });
    const { id: issueId, ids: both } = x.give('하나', '둘');
    x.work(both[0], A, line(2, '가')); x.work(both[1], A, line(6, '나')); x.work(both[0], A, line(10, '가'));
    if (order) for (const index of order) await x.undo(x.scope(both[index])); else await x.undo({ issueId });
    assert.equal(x.read(A), LINES, String(order));
    assert.ok(changesView(x.h.hub, issueId).files.every((file) => file.state === 'undone'));
  }
});

test('같은 곳이나 바로 옆을 또 고쳤으면 어떤 파일도 바꾸지 않고, 누구와 겹쳤는지와 고를 길을 준다', TIME, async (t) => {
  const x = room(t, { [A]: LINES, [B]: LINES });
  const { id: issueId, ids: [a] } = x.give('하나'); const { id: other, ids: [b, c] } = x.give('둘', '셋');
  x.work(a, A, line(3, '가')); x.work(a, B, line(3, '가'));
  x.work(c, A, line(11, '다')); x.work(b, A, line(4, '나'));
  const [one, two] = await x.preview({ issueId });
  assert.deepEqual([one.state, one.out, one.stays, one.choices], ['stuck', null, [], ['whole', 'skip']]);
  assert.deepEqual(one.by, [{ assignmentId: b, issueId: other, name: '화면', goal: '둘' }], '먼 줄을 고친 셋은 들지 않는다');
  assert.match(one.why, /이 작업이 고친 곳을 다른 작업이나 사용자가 또 고쳐, 이것만 되돌릴 수 없습니다.*뒤에 고친 작업을 먼저 되돌리거나 이 파일만 직접 고쳐 주세요$/);
  assert.equal(two.state, 'ready');
  assert.deepEqual((await x.preview({ issueId, file: A }))[0].choices, ['whole'], '함께 되돌릴 다른 파일이 없으면 뺄 수도 없다');
  const why = /이것만 되돌릴 수 없습니다[^]*아무 파일도 바꾸지 않았습니다[^]*고를 수 있는 길: 이 파일만 빼고 나머지를 되돌리기, 뒤에 고친 것까지 함께 작업 전으로 되돌리기/;
  for (const force of [false, true]) await x.refuses({ issueId, force }, why, [A, B]);
  assert.match((await x.diff({ issueId }, A, 'out')).why, /이것만 되돌릴 수 없습니다/);
  // 겹친 일을 먼저 되돌리면 된다
  await x.undo(x.scope(b)); await x.undo({ issueId });
  assert.deepEqual([x.read(A), x.read(B)], [text(line(11, '다')), LINES]);
});

test('사용자가 같은 줄을 또 고친 것은 사용자의 것으로 알린다', TIME, async (t) => {
  const x = room(t, { [A]: LINES });
  const { id: issueId, ids: [a] } = x.give('하나');
  x.work(a, A, line(3, '가')); x.put(A, line(3, '사용자'));
  const [item] = await x.preview({ issueId });
  assert.deepEqual([item.state, item.by, item.choices], ['stuck', [USER], ['whole']]);
  assert.doesNotMatch(item.why, /먼저 되돌리거나/, '되돌릴 뒤의 작업이 없다');
});

test('skip 한 파일은 그대로 두고 되돌린 것으로 적지 않아, 나중에 다시 되돌릴 수 있다', TIME, async (t) => {
  const x = room(t, { [A]: LINES, [B]: LINES });
  const { id: issueId, ids: [a, b] } = x.give('하나', '둘');
  x.work(a, A, line(3, '가')); x.work(a, B, line(3, '가')); x.work(b, A, line(3, '나'));
  const scope = x.scope(a);
  const { id, restored } = await x.undo({ ...scope, skip: [A] });
  assert.deepEqual([restored, x.read(A), x.read(B)], [[B], text(line(3, '나')), LINES]);
  assert.deepEqual((await x.preview(scope)).map((item) => [item.path, item.state]), [[A, 'stuck']], '뺀 파일만 아직 되돌릴 것으로 남는다');
  x.revert(id);
  assert.deepEqual([x.read(A), x.read(B)], [text(line(3, '나')), text(line(3, '가'))]);
  await x.undo({ ...scope, skip: [A] }); await x.undo(x.scope(b)); await x.undo(scope);
  assert.equal(x.read(A), LINES);
  assert.deepEqual(changesView(x.h.hub, issueId).files.map((file) => file.state), ['undone', 'undone']);

  const y = room(t, { [A]: LINES });
  const { ids: [only] } = y.give('하나');
  y.work(only, A, line(3, '가'));
  await y.refuses({ ...y.scope(only), skip: [A] }, /모두 빼서/);
  await y.refuses({ ...y.scope(only), skip: ['src/없음.txt'] }, /든 파일이 아닙니다/);
  await y.refuses({ ...y.scope(only), skip: A }, /skip 은/);
});

test('whole 은 본 내용 그대로일 때만 작업 전으로 돌리고, 취소하면 모두 돌아오며, 함께 사라진 일을 되돌려도 되살아나지 않는다', TIME, async (t) => {
  const x = room(t, { [A]: LINES, [B]: LINES });
  const { id: issueId, ids: [a] } = x.give('하나'); const { id: other, ids: [b] } = x.give('둘');
  x.work(a, A, line(3, '가')); x.work(a, B, line(3, '가')); x.work(b, A, line(3, '나')); x.put(A, line(9, '사용자'));
  const seen = (await x.preview({ issueId }))[0].now;
  assert.deepEqual(await x.diff({ issueId }, A, 'whole'), { before: x.read(A), after: LINES });
  x.put(A, line(9, '사용자가 또'));
  await x.refuses({ issueId, whole: { [A]: seen } }, /본 뒤에 또 바뀐 파일이 있습니다: src\/a\.txt/, [A, B]);
  const [{ now }] = await x.preview({ issueId });
  const before = x.read(A);
  const { id } = await x.undo({ issueId, whole: { [A]: now } });
  assert.deepEqual([x.read(A), x.read(B)], [LINES, LINES]);
  assert.deepEqual(changesView(x.h.hub, other).files.map((file) => file.state), ['undone'], '함께 사라진 뒤의 일도 되돌린 것으로 보인다');
  await assert.rejects(x.undo({ issueId: other }), /되돌릴 변경이 없습니다/);
  assert.equal(x.read(A), LINES);
  x.revert(id);
  assert.deepEqual([x.read(A), x.read(B)], [before, text(line(3, '가'))]);
  assert.deepEqual([issueId, other].flatMap((one) => changesView(x.h.hub, one).files.map((file) => file.state)), ['changed', 'changed', 'changed']);
});

test('앞의 일을 되돌린 뒤에 뒤의 일을 통째로 되돌려도 앞의 일이 되살아나지 않는다', TIME, async (t) => {
  const x = room(t, { [A]: LINES });
  const { ids: [a, b] } = x.give('하나', '둘');
  x.work(a, A, line(2, '가')); x.work(b, A, line(6, '나'));
  await x.undo(x.scope(a)); x.put(A, line(6, '사용자'));
  const [item] = await x.preview(x.scope(b));
  assert.deepEqual([item.state, item.choices], ['stuck', ['whole']]);
  await x.undo({ ...x.scope(b), whole: { [A]: item.now } });
  assert.equal(x.read(A), LINES);
});

test('새로 만든 파일을 남이 고쳤거나, 지운 파일을 남이 다시 만들었거나, 글이 아닌 파일은 겹친 것으로 본다', TIME, async (t) => {
  const bin = (byte) => Buffer.from([0, 1, 2, byte]);
  for (const [name, first, mine, theirs] of [
    ['새 파일', null, LINES, line(9, '나')], ['지운 파일', LINES, null, '다시 만듦\n'], ['글이 아닌 파일', bin(3), bin(4), bin(5)], ['남이 지운 파일', LINES, line(2, '가'), null],
  ]) {
    const x = room(t, { [A]: first });
    const { ids: [a, b] } = x.give('하나', '둘');
    const start = x.hash(A);
    x.work(a, A, mine);
    const [plain] = await x.preview(x.scope(a));
    assert.deepEqual([plain.state, plain.stays], ['ready', []], name);
    if (first instanceof Buffer) assert.deepEqual([plain.out, await x.diff(x.scope(a), A, 'out')], [null, { why: '글이 아닌 파일입니다' }]);
    if (first === null) assert.deepEqual([plain.out, plain.original, await x.diff(x.scope(a), A, 'out')], [{ added: 0, removed: 12 }, null, { before: LINES, after: null }]);
    x.work(b, A, theirs);
    const [item] = await x.preview(x.scope(a));
    assert.deepEqual([item.state, ids(item.by), item.choices], ['stuck', [b], ['whole']], name);
    await x.refuses({ ...x.scope(a), force: true }, /이것만 되돌릴 수 없습니다/);
    const now = x.hash(A);
    const { id } = await x.undo({ ...x.scope(a), whole: { [A]: now } });
    assert.equal(x.hash(A), start, name);
    x.revert(id);
    assert.equal(x.hash(A), now, name);
  }
});

test('중간 내용의 보관본이 없으면 바꾸지 않고 까닭과 고를 길을 준다', TIME, async (t) => {
  const x = room(t, { [A]: LINES, [B]: LINES });
  const { ids: [a, b] } = x.give('하나', '둘');
  x.work(a, A, line(2, '가')); const middle = x.hash(A); x.work(b, A, line(8, '나')); x.work(a, B, line(2, '가다'));
  fs.rmSync(x.h.hub.blobs.file(middle));
  const [item, plain] = await x.preview(x.scope(a));
  assert.deepEqual([item.state, item.choices, ids(item.by), plain.state], ['stuck', ['whole', 'skip'], [b], 'ready']);
  assert.match(item.why, /중간 내용이 정리되어/);
  await x.refuses(x.scope(a), /중간 내용이 정리되어/, [A, B]);
  await x.undo({ ...x.scope(a), whole: { [A]: item.now } });
  assert.deepEqual([x.read(A), x.read(B)], [LINES, LINES]);
});

const NO_GIT = 'git 을 쓸 수 없으면 뒤에 고친 것이 없는 파일만 되돌리고, 있으면 바꾸지 않고 까닭을 알린다';
test(NO_GIT, TIME, async (t) => {
  if (!process.env.UNDO_NO_GIT) {
    // merge.js 는 켜질 때의 환경에서 git 을 찾는다. 그래서 git 이 없는 환경의 프로세스에서 이 시험만 다시 돈다
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH' && key !== 'NODE_TEST_CONTEXT'));
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--test-name-pattern', NO_GIT, import.meta.filename], { env: { ...env, PATH: '', UNDO_NO_GIT: '1' }, encoding: 'utf8' });
    assert.equal(status, 0, stdout + stderr);
    assert.match(stdout, /git 없이 돌았음/);
    return;
  }
  const x = room(t, { [A]: LINES, [B]: LINES });
  const { ids: [a] } = x.give('하나');
  x.work(a, A, line(2, '가')); x.work(a, B, line(2, '가')); x.put(A, line(8, '사용자'));
  const [item] = await x.preview(x.scope(a));
  assert.deepEqual([item.state, item.choices, item.by], ['stuck', ['whole', 'skip'], [USER]]);
  await x.refuses(x.scope(a), /git\)을 쓸 수 없어/, [A, B]);
  await x.undo({ ...x.scope(a), skip: [A] });
  assert.equal(x.read(B), LINES);
  t.diagnostic('git 없이 돌았음');
});

test('셈하는 동안 파일이 바뀌면 기본 방식도 거절한다', TIME, async (t) => {
  const x = room(t, { [A]: LINES, [B]: LINES });
  const { ids: [a] } = x.give('하나');
  x.work(a, A, line(2, '가')); x.work(a, B, line(2, '가')); x.put(A, line(8, '사용자'));
  const scope = x.scope(a);
  const found = await landedUndo(x.h.hub, scope);
  x.put(A, line(10, '방금'));
  const now = x.read(A);
  assert.throws(() => applyUndo(x.h.hub, scope, found), /살피는 동안 바뀐 파일이 있습니다: src\/a\.txt/);
  // 셈할 때는 그대로여서 셈할 것이 없다가, 그사이 바뀐 파일도
  const again = await landedUndo(x.h.hub, { ...scope, file: B });
  assert.equal(again.size, 0);
  x.put(B, line(8, '방금'));
  assert.throws(() => applyUndo(x.h.hub, { ...scope, file: B, force: true }, again), /살피는 동안 바뀐 파일/);
  assert.deepEqual([x.read(A), x.read(B)], [now, text(line(2, '가'), line(8, '방금'))]);
});

test('켜 둔 프로그램이 계속 바꾸는 파일이 있어도, 그 파일만 까닭을 알리고 나머지는 되돌릴 수 있다', TIME, async (t) => {
  const x = room(t, { [A]: LINES, [B]: LINES });
  const { ids: [a] } = x.give('하나');
  x.work(a, A, line(2, '가')); x.work(a, B, line(2, '가')); x.put(A, line(2, '돌고 있음'));
  const scope = x.scope(a);
  const found = await landedUndo(x.h.hub, scope);
  x.put(A, line(2, '또 돌고 있음')); // 셈한 뒤에는 늘 바뀌어 있다
  const { items: [moving, plain] } = previewUndo(x.h.hub, scope, found);
  assert.deepEqual([moving.state, moving.by, moving.choices, moving.out, moving.stays, plain.state], ['stuck', [USER], ['skip'], null, [], 'ready']);
  assert.match(moving.why, /살피는 동안 바뀐 파일이 있습니다: src\/a\.txt\. 이 파일을 쓰는 프로그램이 있으면 끄고 다시 해 주세요$/);
  assert.throws(() => applyUndo(x.h.hub, { ...scope, whole: { [A]: moving.now } }, found), /살피는 동안 바뀐 파일/, '셈하지 못한 채 통째로 돌리지 않는다');
  const { restored } = applyUndo(x.h.hub, { ...scope, skip: [A] }, found);
  assert.deepEqual([restored, x.read(A), x.read(B)], [[B], text(line(2, '또 돌고 있음')), LINES]);
});

test('함께 돌던 배정이 바꿨을 수도 있는 파일은 changed 로 묻고, force 로 받아들여도 뒤에 고친 것은 남는다', TIME, async (t) => {
  const x = room(t, { [A]: LINES });
  const { ids: [a, b] } = x.give('하나', '둘');
  x.work(a, A, line(2, '가'), { unsure: [b] }); x.put(A, line(8, '사용자'));
  const [item] = await x.preview(x.scope(a));
  assert.equal(item.state, 'changed'); assert.match(item.why, /누구의 변경인지 확실하지 않습니다/);
  await x.refuses(x.scope(a), /다른 배정이 바꿨을 수도 있는 파일/);
  await x.undo({ ...x.scope(a), force: true });
  assert.equal(x.read(A), text(line(8, '사용자')));
});

test('이 범위에 든 파일만 앞뒤 내용을 준다', TIME, async (t) => {
  const x = room(t, { [A]: LINES, [B]: LINES });
  const { ids: [a, b] } = x.give('하나', '둘');
  x.work(a, A, line(2, '가')); x.work(b, B, line(2, '나'));
  for (const [scope, name] of [[x.scope(a), B], [{ ...x.scope(a), file: A }, B], [x.scope(a), undefined], [x.scope(a), '../밖.txt']]) await assert.rejects(x.diff(scope, name, 'out'), /든 파일이 아닙니다/);
  await assert.rejects(x.diff(x.scope(a), A, 'all'), /side 는/);
});

test('설명 문서의 겹침도 stuck 이고, 통째로 돌리는 길은 주지 않는다', TIME, async (t) => {
  const DOC = 'README.md';
  const x = room(t, { [DOC]: LINES, [B]: LINES });
  const { ids: [a, b] } = x.give('하나', '둘');
  x.work(a, DOC, line(3, '가')); x.work(a, B, line(3, '가')); x.work(b, DOC, line(3, '나'));
  const item = (await x.preview(x.scope(a))).find((one) => one.path === DOC);
  assert.deepEqual([item.state, ids(item.by), item.choices], ['stuck', [b], ['skip']]);
  await x.refuses({ ...x.scope(a), whole: { [DOC]: item.now } }, /이 작업이 쓴 글을 다른 작업이나 사용자가 또 고쳐/, [DOC, B]);
  await x.undo({ ...x.scope(a), skip: [DOC] });
  assert.deepEqual([x.read(DOC), x.read(B)], [text(line(3, '나')), LINES]);
});

// 무작위로 번갈아 고친다. 고칠 때마다 다른 글을 써서, 되돌린 일의 글은 모두 빠지고 남의 글은 하나도 사라지지 않는지 본다. UNDO_SEEDS 는 돌 횟수, UNDO_FROM 은 시작할 씨앗이다
test('어떤 차례로 고치고 되돌려도 남의 글이 사라지지 않고, 취소하면 그대로 돌아온다', TIME, async (t) => {
  const from = Number(process.env.UNDO_FROM ?? 1);
  const seeds = Array.from({ length: Number(process.env.UNDO_SEEDS ?? 12) }, (_, n) => from + n);
  const x = room(t, {});
  const { id: issueId, ids: works } = x.give('하나', '둘', '셋');
  let [clean, stuck] = [0, 0];
  for (const seed of seeds) {
    let state = seed * 7919;
    const pick = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 65536) % n; };
    const name = `src/r${seed}.txt`;
    const first = `${Array.from({ length: 14 }, (_, n) => `처음${n}`).join('\n')}\n`;
    x.put(name, first);
    const words = new Map([...works, null].map((who) => [who, []]));
    for (let n = 0; n < 5; n += 1) {
      const who = [...works, null][pick(4)];
      const word = `글${seed}_${n}_`;
      // 한 줄 끼우기, 한 줄 갈아 쓰기, 두 줄을 하나로 바꾸기
      const edit = (old) => { const lines = old.split('\n'); lines.splice(pick(lines.length - 2), pick(3), word); return lines.join('\n'); };
      if (who === null) x.put(name, edit); else x.work(who, name, edit);
      words.get(who).push(word);
    }
    for (const who of works) {
      if (!words.get(who).length) continue;
      const scope = { ...x.scope(who), file: name };
      const before = x.read(name);
      const [item] = await x.preview(scope);
      if (item.state === 'stuck') { stuck += 1; assert.ok(item.by.length, `씨앗 ${seed}`); await x.refuses(scope, /바꾸지 않았습니다/, [name]); continue; }
      clean += 1;
      const shown = await x.diff(scope, name, 'out');
      const { id } = await x.undo(scope);
      const after = x.read(name);
      assert.deepEqual(shown, { before, after }, `씨앗 ${seed}: 미리 본 것과 같다`);
      for (const word of words.get(who)) assert.ok(!after.includes(word), `씨앗 ${seed}: 되돌린 일의 ${word} 가 남았다`);
      for (const [one, list] of words) {
        if (one === who) continue;
        for (const word of list) assert.ok(!before.includes(word) || after.includes(word), `씨앗 ${seed}: 남의 ${word} 가 사라졌다`);
        // 이 일보다 먼저 고친 것은 작업 전 내용이라 '남는 변경' 이 아니다
        const isLater = (word) => Number(word.split('_')[1]) > Number(words.get(who)[0].split('_')[1]);
        if (list.some((word) => isLater(word) && after.includes(word))) assert.ok(ids(item.stays).includes(one), `씨앗 ${seed}: 글이 남은 ${one} 을 알리지 않았다`);
      }
      x.revert(id);
      assert.equal(x.read(name), before, `씨앗 ${seed}: 취소하면 그대로다`);
    }
    // 사용자가 고친 것이 없으면 문제 전체는 처음으로 돌아간다
    if (words.get(null).length) continue;
    await x.undo({ issueId, file: name });
    assert.equal(x.read(name), first, `씨앗 ${seed}`);
  }
  t.diagnostic(`떼어 낸 것 ${clean}, 겹친 것 ${stuck}`);
  if (!process.env.UNDO_FROM) assert.ok(clean && stuck, '두 경우를 모두 보았다');
});
