// 쥔 파일 지키기의 판단: 무엇을 바꿀지 모르는 명령이 옆 배정의 파일을 바꿨을 때 되돌릴지, 그대로 두고 앞 내용을 남길지, 자리를 누구에게 줄지. 메모리 안의 허브로 본다.
// 훅이 진짜 파일을 다루는 것은 process-keep.test.js 가 본다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { done, job, makeHub } from './helpers.js';
import { applyUndo, previewUndo } from '../server/core/undo.js';
import { effectOf } from '../server/shared/effects.js';
import { patchedFiles } from '../server/shared/patch.js';
import { touches } from '../server/shared/touches.js';

const X = 'src/x.js';
const NEW = 'src/new.js';

function given(goals = ['하나', '둘'], options) {
  const h = makeHub({}, options);
  h.agent('화면', ['src']);
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: goals.map((goal) => job('화면', ['src'], { goal })) }); h.end(root);
  let calls = 0;
  Object.assign(h, {
    // 편집 도구로 고친다. 훅이 앞뒤에 하는 일
    edit(me, file, before, after) {
      const got = h.seats(me, [file], false, { edit: true, seen: { [file]: { hash: before, at: before === null ? null : 1 } } });
      assert.ok(got.ok, got.reason);
      h.track(me, 'edited', { files: [{ path: file, hash: after }] });
      return got;
    },
    begin(me, effect = 'any') { const callId = `w${calls += 1}`; h.track(me, 'start', { callId, effect }); return callId; },
    // 명령이 끝난 뒤 훅이 본 것. found: { 파일: [내용, 시각] }
    finish(me, callId, found = {}) { h.track(me, 'end', { callId }); return h.track(me, 'found', { callId, found: Object.entries(found).map(([file, [hash, at]]) => ({ path: file, hash, at })) }); },
    lost: (me) => h.store.all("SELECT path, by_id AS by, name FROM seat_notes WHERE assignment_id = ? AND kind = 'lost' ORDER BY id", me),
    seat: (file) => h.store.one('SELECT * FROM seats WHERE path = ? AND released_at IS NULL', file),
  });
  return { h, id, root, ids: h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").map((item) => item.id) };
}
const recorded = (h, me) => h.store.all('SELECT path, unsure_json FROM snapshots WHERE assignment_id = ? ORDER BY path', me).map((item) => [item.path, item.unsure]);
const change = (file, extra = {}) => ({ path: file, before: null, after: '뒤', touched: false, at: null, ...extra });

test('옆이 쥔 파일을 스크립트가 바꾸거나 지우면 쥔 쪽의 마지막 내용으로 되돌리게 하고, 바꾼 쪽에는 할 일과 제 내용이 있는 곳을 알린다', () => {
  for (const [hash, lag] of [['b 가 덮음', 500], [null, null]]) {
    const { h, ids: [a, b] } = given();
    h.edit(a, X, '원본', 'a 가 고침');
    h.advance(1000);
    const call = h.begin(b);
    h.advance(1000);
    const said = h.finish(b, call, { [X]: [hash, lag && h.hub.now() - lag] });
    assert.deepEqual(said.restore.map((item) => [item.path, item.hash, item.now]), [[X, 'a 가 고침', hash]]);
    assert.match(said.notes, new RegExp(`되돌려 놓았습니다[^]*${X}: #${a} 화면 이 고치는 중[^]*자리가 나면 허브가 깨웁니다`));
    assert.deepEqual(said.copies.map((item) => [item.hash, item.to]), hash ? [[hash, b]] : [], '덮으려던 내용도 잃지 않는다');
    assert.equal(h.seat(X).assignment_id, a);
    // 그 파일만 남아 턴을 끝내면, 자리가 날 때 저절로 깨어난다
    h.end(b);
    assert.deepEqual([h.status(b), h.get(b).hold], ['queued', 'paths']);
    h.ok(a, 'report', done()); h.end(a);
    assert.equal(h.status(b), 'running');
  }
});

test('옆의 명령이 아직 도는 동안 쥔 쪽이 다시 고치려 하면, 고치기 전에 제 내용부터 되돌린다', () => {
  const { h, ids: [a, b] } = given();
  h.edit(a, X, '원본', 'a 가 고침');
  h.advance(1000); h.begin(b); h.advance(1000);
  const got = h.seats(a, [X], false, { edit: true, seen: { [X]: { hash: 'b 가 덮음', at: h.hub.now() - 100 } } });
  assert.deepEqual([got.ok, got.restore.map((item) => item.hash)], [true, ['a 가 고침']]);
});

test('사용자나 쥔 배정이 스스로 바꾼 것은 되돌리지 않고, 새 내용을 지킨다', () => {
  // 명령이 돌기 전에 사용자가 고쳤다
  let { h, ids: [a, b] } = given();
  h.edit(a, X, '원본', 'a 가 고침');
  h.advance(2000);
  const byUser = h.hub.now();
  h.advance(2000);
  let call = h.begin(b); h.advance(1000);
  assert.deepEqual(h.finish(b, call, { [X]: ['사용자가 고침', byUser] }).restore, []);
  assert.equal(h.seat(X).kept_hash, '사용자가 고침');
  // 쥔 배정의 스크립트가 바꿨다
  ({ h, ids: [a, b] } = given());
  h.edit(a, X, '원본', 'a 가 고침');
  h.advance(1000); call = h.begin(a); h.advance(1000);
  assert.deepEqual(h.finish(a, call, { [X]: ['a 의 스크립트', h.hub.now() - 100] }), { restore: [], copies: [], notes: '' });
  assert.equal(h.seat(X).kept_hash, 'a 의 스크립트');
  // 쥔 배정이 편집 도구로 고치는 도중이다
  ({ h, ids: [a, b] } = given());
  call = h.begin(b); h.advance(1000);
  h.seats(a, [X], false, { edit: true, seen: { [X]: { hash: '원본', at: 1 } } });
  h.advance(100);
  assert.deepEqual(h.finish(b, call, { [X]: ['a 가 막 고침', h.hub.now()] }).restore, []);
  // 고치지 못하고 끝났으면 그 뒤로는 다시 지킨다
  h.track(a, 'failed', { files: [{ path: X }] });
  h.advance(1000); call = h.begin(b); h.advance(1000);
  assert.deepEqual(h.finish(b, call, { [X]: [null, null] }).restore.map((item) => item.hash), ['원본']);
});

test('누가 바꿨는지 모르면 그대로 두고, 앞 내용을 쥔 쪽에 남기고 알린다. 보고하기 전에는 반드시 듣는다', () => {
  for (const [mine, theirs] of [['any', 'any'], [null, 'check']]) {
    const { h, ids: [a, b] } = given();
    h.edit(a, X, '원본', 'a 가 고침');
    h.advance(1000);
    const [own, call] = [mine && h.begin(a, mine), h.begin(b, theirs)];
    h.advance(1000);
    const said = h.finish(b, call, { [X]: ['누군가의 것', h.hub.now() - 100] });
    assert.deepEqual([said.restore, said.copies.map((item) => [item.hash, item.to])], [[], [['a 가 고침', a]]]);
    assert.match(said.notes, /누가 바꿨는지 알 수 없어/);
    h.refused(a, 'report', done(), new RegExp(`${X}: 그때 #${b} 화면 의 명령이 돌았음\\. 앞 내용은 .*x\\.js[^]*report 를 다시 부르세요`));
    if (own) assert.match(h.finish(a, own).notes, /지금 내용을 다시 읽고/, '제 명령이 끝날 때도 듣는다');
    h.ok(a, 'report', done());
  }
});

test('스크립트가 바꾼 파일의 자리는 명령이 끝나면 바로 받고, 도는 중에도 옆이 앞질러 고치지 못한다', () => {
  const { h, ids: [a, b] } = given();
  let call = h.begin(a); h.advance(1000);
  h.finish(a, call, { [X]: ['a 가 만듦', h.hub.now() - 100] });
  h.blocked(b, X, new RegExp(`#${a} 화면`));
  // 아직 도는 스크립트가 방금 만든 파일
  call = h.begin(a); h.advance(1000);
  const at = h.hub.now() - 100;
  const edit = { edit: true, seen: { [NEW]: { hash: '만드는 중', at } } };
  assert.match(h.seats(b, [NEW], false, edit).reason, new RegExp(`${NEW}: #${a} 화면`));
  // 옛날에 바뀐 파일과, 옆이 시험만 돌리는 동안 바뀐 파일은 바로 고친다
  assert.ok(h.seats(b, ['src/old.js'], false, { edit: true, seen: { 'src/old.js': { hash: '', at: 5 } } }).ok);
  h.finish(a, call);
  h.begin(a, 'check'); h.advance(1000);
  assert.ok(h.seats(b, ['src/z.js'], false, { edit: true, seen: { 'src/z.js': { hash: '', at: h.hub.now() - 100 } } }).ok);
});

test('둘이 함께 돌린 스크립트 가운데 누구 것인지 모르면 불확실하다고 적고, 한쪽만 되돌릴 때는 묻는다', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 불확실 '));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, NEW);
  fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, '만듦');
  const { h, id, ids: [a, b] } = given(['하나', '둘'], { folder });
  const kept = new Map();
  h.hub.blobs = { has: (key) => kept.has(key), read: (key) => kept.get(key), put: (data) => { const key = createHash('sha256').update(data).digest('hex'); kept.set(key, Buffer.from(data)); return key; } };
  const row = change(NEW, { after: h.hub.blobs.put('만듦') });
  const calls = [h.begin(a), h.begin(b)];
  h.advance(1000); row.at = h.hub.now() - 100;
  h.finish(b, calls[1], { [NEW]: [row.after, row.at] }); h.finish(a, calls[0], {});
  for (const me of [b, a]) { h.ok(me, 'report', done()); h.end(me, { changes: [row] }); }
  assert.deepEqual([recorded(h, a), recorded(h, b)], [[], [[NEW, [a]]]]);
  assert.equal(previewUndo(h.hub, { issueId: id, assignmentId: b }).items[0].state, 'changed');
  assert.throws(() => applyUndo(h.hub, { issueId: id, assignmentId: b }), /다른 배정이 바꿨을 수도 있는 파일/);
  assert.ok(fs.existsSync(file));
  assert.match(h.ok(h.store.one("SELECT id FROM assignments WHERE role = 'owner'").id, 'read_report', { id: b }), /누구의 것인지 확실하지 않음\): src\/new\.js/);
  // 문제를 통째로 되돌리면 둘 가운데 누구의 것이든 함께 되돌아간다
  applyUndo(h.hub, { issueId: id });
  assert.ok(!fs.existsSync(file));
});

test('확실하지 않게 받은 자리는, 옆이 그 파일을 혼자 또 바꾸면 옆으로 넘어간다', () => {
  const { h, ids: [a, b] } = given();
  const long = h.begin(a); const short = h.begin(b);
  h.advance(1000);
  h.finish(b, short, { [NEW]: ['1', h.hub.now() - 100] });
  assert.deepEqual([h.seat(NEW).assignment_id, h.seat(NEW).unsure], [b, [a]]);
  h.advance(5000);
  assert.deepEqual(h.finish(a, long, { [NEW]: ['1 2', h.hub.now() - 100] }).restore, [], '만들던 것을 되돌려 망치지 않는다');
  assert.equal(h.seat(NEW).assignment_id, a);
});

// 명령은 끝났어도 그것이 뒤에 띄워 둔 스크립트는 계속 파일을 바꾼다
const MADE = 'src/a/made.js';
function apart(command) {
  const got = given();
  const { h, ids: [a, b] } = got;
  h.store.update('assignments', a, { paths: ['src/a'] }); h.store.update('assignments', b, { paths: ['src/b'] });
  if (command) {
    h.events(a, [{ kind: 'tool', callId: 'w1', name: 'Bash', command, signature: command }]);
    const call = h.begin(a); h.advance(1000); h.finish(a, call);
  }
  h.advance(60_000);
  return got;
}
const LAUNCHES = ['(bash gen.sh >/dev/null 2>&1 &); true', 'node gen.js &', 'nohup ./gen.sh', "Start-Process node -ArgumentList 'gen.js'"];

test('뒤에 띄워 둔 스크립트가 제 맡은 파일을 쓰는 동안 옆이 명령을 돌려도, 그 파일은 띄운 배정의 것이고 되돌려 놓지 않는다', () => {
  for (const command of LAUNCHES) {
    const { h, ids: [a, b] } = apart(command);
    for (const hash of ['1', '1 2']) {
      const call = h.begin(b); h.advance(1000);
      assert.deepEqual(h.finish(b, call, { [MADE]: [hash, h.hub.now() - 100] }), { restore: [], copies: [], notes: '' }, command);
      assert.deepEqual([h.seat(MADE).assignment_id, h.seat(MADE).kept_hash], [a, hash], command);
    }
  }
  // 자리를 받지 못한 채(훅이 살피지 못함) 끝나도 두 배정의 기록이 같은 답을 낸다
  const { h, ids: [a, b] } = apart(LAUNCHES[0]);
  const call = h.begin(b); h.advance(1000);
  const row = change(MADE, { at: h.hub.now() - 100 });
  h.finish(b, call);
  for (const me of [b, a]) { h.ok(me, 'report', done()); h.end(me, { changes: [row] }); }
  assert.deepEqual([recorded(h, a), recorded(h, b)], [[[MADE, [b]]], []]);
});

test('뒤에 띄워 둔 것이 있는 배정이 직접 고친 파일을 맡지 않은 옆이 덮으면, 그대로 두되 고친 내용을 남기고 양쪽에 알린다', () => {
  for (const command of LAUNCHES) {
    const { h, ids: [a, b] } = apart(command);
    const over = (hash) => { const call = h.begin(b); h.advance(1000); return h.finish(b, call, { [MADE]: [hash, hash && h.hub.now() - 100] }); };
    h.edit(a, MADE, '원본', 'a 가 고침'); h.advance(40_000);
    const said = over('덮음');
    assert.deepEqual([said.restore, said.copies.map((item) => [item.hash, item.to])], [[], [['a 가 고침', a]]], command);
    assert.match(said.notes, new RegExp(`누가 바꿨는지 알 수 없어[^]*${MADE}: #${a} `));
    assert.deepEqual([h.seat(MADE).assignment_id, h.lost(a)], [a, [{ path: MADE, by: b, name: said.copies[0].name }]]);
    // 스크립트가 거듭 쓰는 것일 수 있어 같은 일을 다시 알리지 않고, 아직 듣지 못한 앞 내용도 잃지 않는다. 지운 것도 같다
    for (const hash of ['또 덮음', null]) assert.deepEqual(over(hash), { restore: [], copies: [], notes: '' }, command);
    assert.deepEqual(h.lost(a).map((item) => item.name), [said.copies[0].name]);
    // 보고하기 전에 듣고, 되살린 것을 또 덮으면 다시 알린다
    assert.match(h.refused(a, 'report', done()), new RegExp(`앞 내용은 .*${said.copies[0].name}`));
    h.edit(a, MADE, null, 'a 가 되살림'); h.advance(40_000);
    assert.deepEqual(over('덮음').copies.map((item) => item.hash), ['a 가 되살림'], command);
    assert.deepEqual(h.lost(a).map((item) => item.by), [b]);
  }
});

test('제 스크립트가 만든 파일이 옆이 명령을 돌리는 동안 바뀌면, 앞 내용을 남기고 알리되 보고는 되묻지 않고 받는다', () => {
  const { h, ids: [a, b] } = apart(LAUNCHES[0]);
  const own = h.begin(a); h.advance(1000); h.finish(a, own, { [MADE]: ['1', h.hub.now() - 100] }); h.advance(60_000);
  const call = h.begin(b); h.advance(1000);
  assert.deepEqual(h.finish(b, call, { [MADE]: ['1 2', h.hub.now() - 100] }).copies.map((item) => [item.hash, item.to]), [['1', a]]);
  assert.match(h.ok(a, 'report', done()), new RegExp(`^보고를 받았습니다[^]*${MADE}: 그때 #${b} [^]*앞 내용은 `));
  h.end(a);
  assert.notEqual(h.status(a), 'running');
});

test('뒤에 띄워 둔 것이 있어도, 같은 파일을 함께 맡은 옆이 덮은 것은 쥔 쪽의 내용으로 되돌린다', () => {
  const { h, ids: [a, b] } = apart(LAUNCHES[0]);
  h.store.update('assignments', b, { paths: ['src'] });
  h.edit(a, MADE, '원본', 'a 가 고침'); h.advance(40_000);
  const call = h.begin(b); h.advance(1000);
  const said = h.finish(b, call, { [MADE]: ['덮음', h.hub.now() - 100] });
  assert.deepEqual([said.restore.map((item) => item.hash), said.copies.map((item) => [item.hash, item.to])], [['a 가 고침'], [['덮음', b], ['덮음', a]]]);
  assert.match(h.refused(a, 'report', done()), new RegExp(`네 마지막 내용으로 되돌려 놓았습니다[^]*${MADE}`), '제 스크립트가 쓴 것이었을 수도 있어 쥔 쪽도 듣는다');
});

test('옆이 뒤에 띄운 것이 없으면 명령을 돌린 배정의 것이고,스크립트 안에서 띄웠을 수도 있으면 확실하지 않다고 적는다', () => {
  for (const [command, unsure] of [[null, (a) => null], ['bash gen.sh', (a) => [a]], ['curl "http://x/?a=1&b=2" -o x', (a) => [a]]]) {
    const { h, ids: [a, b] } = apart(command);
    const call = h.begin(b); h.advance(1000);
    const row = change(MADE, { at: h.hub.now() - 100 });
    h.finish(b, call, { [MADE]: [row.after, row.at] });
    assert.deepEqual([h.seat(MADE).assignment_id, h.seat(MADE).unsure], [b, unsure(a)], String(command));
    h.ok(b, 'report', done()); h.end(b, { changes: [row] });
    assert.deepEqual(recorded(h, b), [[MADE, unsure(a)]], String(command));
  }
  // 띄워 둔 것이 있어도 제가 맡은 파일은 제 것이다
  const { h, ids: [, b] } = apart(LAUNCHES[0]);
  const call = h.begin(b); h.advance(1000);
  h.finish(b, call, { 'src/b/x.js': ['b', h.hub.now() - 100] });
  assert.deepEqual([h.seat('src/b/x.js').assignment_id, h.seat('src/b/x.js').unsure], [b, null]);
});

test('도는 동안 사용자가 되돌린 파일은 AI 의 자리도 변경도 아니고, 그 뒤에 AI 가 또 고친 것만 되돌린 내용에서부터 적는다', () => {
  const { h, id, ids: [a, b] } = given();
  const call = h.begin(b); h.advance(1000);
  h.store.insert('undos', { issue_id: id, scope: {}, items: [{ path: X, from: '고침', to: '원본' }, { path: NEW, from: '고침', to: '원본' }], created_at: h.hub.now() });
  const at = h.hub.now();
  h.advance(1000);
  h.finish(b, call, { [X]: ['원본', at] });
  assert.equal(h.seat(X), null, '되돌린 파일을 AI 가 쥐지 않는다');
  h.ok(b, 'report', done()); h.end(b, { changes: [change(X, { before: '고침', after: '원본', at }), change(NEW, { before: '고침', after: '또 고침', at: at + 500 })] });
  assert.deepEqual(h.store.all('SELECT path, before_hash, after_hash FROM snapshots WHERE assignment_id = ?', b), [{ path: NEW, before_hash: '원본', after_hash: '또 고침' }]);
  // 되돌리기를 취소한 것도 사용자가 한 일이다
  h.advance(1000);
  h.store.run('UPDATE undos SET reverted_at = ?', h.hub.now());
  h.ok(a, 'report', done()); h.end(a, { changes: [change(X, { before: '원본', after: '고침', at: h.hub.now() })] });
  assert.deepEqual(recorded(h, a), []);
});

test('옆의 스크립트가 도는 동안 끝난 배정의 파일을 덮으면, 그 내용을 덮은 쪽에 남기고 알린다. 그대로면 덮은 쪽의 것으로 적지 않는다', () => {
  for (const hash of ['b 가 덮음', 'a 가 고침']) {
    const { h, ids: [a, b] } = given();
    const call = h.begin(b); h.advance(1000);
    h.edit(a, X, '원본', 'a 가 고침');
    h.ok(a, 'report', done()); h.end(a); h.advance(1000);
    const said = h.finish(b, call, { [X]: [hash, h.hub.now() - 100] });
    if (hash === 'a 가 고침') { assert.deepEqual([said, h.seat(X)], [{ restore: [], copies: [], notes: '' }, null]); continue; }
    assert.deepEqual([said.restore, said.copies.map((item) => [item.hash, item.to])], [[], [['a 가 고침', b]]]);
    assert.match(said.notes, new RegExp(`${X}: #${a} 화면 이 고치고 끝냄\\. 그쪽의 내용은 .*x\\.js`));
    assert.equal(h.seat(X).assignment_id, b);
  }
});

test('누가 만들었는지 모르는 파일도, 쥔 쪽이 고쳤거나 스크립트를 돌리는 중이면 다른 후보가 가져가지 못한다', () => {
  for (const busy of [true, false]) {
    const { h, ids: [a, b] } = given();
    const long = h.begin(a); const short = h.begin(b);
    h.advance(1000);
    h.finish(b, short, { [NEW]: ['만듦', h.hub.now() - 100] }); h.finish(a, long);
    if (busy) h.begin(b); else h.edit(b, NEW, '만듦', 'b 가 고침');
    h.advance(1000);
    assert.match(h.seats(a, [NEW], false, { edit: true, seen: { [NEW]: { hash: h.seat(NEW).kept_hash, at: 1 } } }).reason, new RegExp(`#${b} 화면`));
  }
});

// 셋이 아무 순서로나 직접 고치고, 스크립트로 덮고, 뒤에 띄워 두고, 끝낸다. 파일의 진짜 내용도 함께 흉내 낸다
test('아무 순서로 섞어도, 직접 고친 내용은 남의 스크립트가 덮은 뒤에도 파일이나 남긴 사본에 있고 허브가 오류를 내지 않는다', () => {
  for (let seed = 1; seed <= Number(process.env.KEEP_SEEDS ?? 120); seed += 1) {
    let state = seed * 7919;
    const random = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
    const { h, ids } = given(['하나', '둘', '셋']);
    const disk = new Map(); // 파일 → { text, at }
    const precious = new Map(); // 파일 → 마지막으로 직접 고친 { text, by }
    const saved = new Set(); const running = []; const behind = []; const trace = []; const ended = new Map();
    let made = 0;
    const now = () => h.hub.now();
    const look = (name) => ({ hash: disk.get(name)?.text ?? null, at: disk.get(name)?.at ?? null });
    const obey = ({ restore = [], copies = [] }) => {
      for (const item of copies) saved.add(item.hash);
      for (const item of restore) if (look(item.path).hash === item.now) { if (item.hash === null) disk.delete(item.path); else disk.set(item.path, { text: item.hash, at: now() }); }
    };
    // 스크립트가 쓴다. 제가 고친 것을 제 스크립트가 덮거나, 끝난 배정의 것을 그 뒤에 시작한 명령이 이어 바꾼 것은 잃은 것이 아니다(변경 기록에 남아 있다)
    const script = (me, name, since) => {
      const old = precious.get(name);
      if (old && ended.get(old.by) <= since && look(name).hash === old.text) precious.delete(name);
      made += 1; trace.push(`${now()} #${me} 스크립트 → ${name} s${made}`);
      disk.set(name, { text: `s${made}`, at: now() });
      if (precious.get(name)?.by === me) precious.delete(name);
    };
    const over = (at) => {
      const [{ me, call }] = running.splice(at, 1);
      trace.push(`${now()} #${me} ${call} 끝`);
      h.track(me, 'end', { callId: call });
      const kept = new Map(h.store.all('SELECT path, kept_hash FROM seats WHERE released_at IS NULL AND kept_at IS NOT NULL').map((seat) => [seat.path, seat.kept_hash]));
      obey(h.track(me, 'found', { callId: call, found: [X, NEW].filter((name) => !kept.has(name) || kept.get(name) !== look(name).hash).map((name) => ({ path: name, ...look(name) })) }));
    };
    const direct = (me, name) => {
      const got = h.seats(me, [name], false, { edit: true, seen: { [name]: look(name) } });
      assert.equal(typeof got.ok, 'boolean'); obey(got);
      if (!got.ok) return;
      h.advance(random(200));
      made += 1; trace.push(`${now()} #${me} 직접 → ${name} e${made}`);
      const old = precious.get(name);
      if (old && old.by !== me && look(name).hash !== old.text) assert.ok(saved.has(old.text), `씨앗 ${seed}: ${old.text}\n${trace.join('\n')}`);
      disk.set(name, { text: `e${made}`, at: now() }); precious.set(name, { text: `e${made}`, by: me });
      obey(h.track(me, 'edited', { files: [{ path: name, hash: `e${made}` }] }));
    };
    for (let step = 0; step < 40; step += 1) {
      h.advance(50 + random(3000));
      const me = ids[random(3)]; const name = [X, NEW][random(2)];
      if (!h.live(me)) continue;
      const mine = running.filter((item) => item.me === me);
      const act = random(10);
      if (act < 3) direct(me, name);
      else if (act < 5 && !mine.length) running.push({ me, since: now(), call: h.begin(me, ['any', 'any', 'check'][random(3)]) });
      else if (act < 7) {
        const any = running[random(running.length || 1)];
        if (any && h.store.one('SELECT effect FROM works WHERE call_id = ? AND run_id = ?', any.call, h.live(any.me).run.id).effect === 'any') script(any.me, name, any.since ?? now());
      } else if (act === 7 && behind.length) script(behind[0], name, now());
      else if (act === 8 && !mine.length && random(3) === 0) {
        const call = h.begin(me);
        h.events(me, [{ kind: 'tool', callId: call, name: 'Bash', command: 'node gen.js &', signature: 'x' }]);
        running.push({ me, call }); behind.push(me);
      } else if (act === 9 && !mine.length && !behind.includes(me) && step > 20 && random(2)) {
        running.push({ me, call: h.begin(me, 'check') }); over(running.length - 1); // 실행이 끝날 때 서버가 살피는 것 대신
        if (!h.call(me, 'report', done()).isError || !h.call(me, 'report', done()).isError) { trace.push(`${now()} #${me} 보고`); h.end(me); ended.set(me, now()); }
      } else if (running.length) over(random(running.length));
    }
    while (running.length) { h.advance(700); over(0); }
    h.advance(5000);
    // 뒤에 띄워 둔 것이 마지막에 덮은 것은 다음 명령이 끝날 때 본다
    for (const me of ids) if (h.live(me)) { running.push({ me, call: h.begin(me, 'check') }); h.advance(1000); over(0); }
    for (const [name, item] of precious) assert.ok(look(name).hash === item.text || saved.has(item.text), `씨앗 ${seed}: ${name} 의 ${item.text} 가 사라짐\n${trace.join('\n')}`);
  }
});

test('위의 담당이 쥔 파일은 작업자가 바꿔도 되돌리지 않고, 작업자가 쥔 파일은 위의 담당도 바꾸지 못한다', () => {
  const { h, ids: [a] } = given(['하나']);
  h.edit(a, X, '원본', 'a 가 고침');
  h.ok(a, 'delegate', { assignments: [job('일꾼', ['src'])] });
  const worker = h.child(a, '일꾼');
  h.advance(1000);
  let call = h.begin(worker); h.advance(1000);
  assert.deepEqual(h.finish(worker, call, { [X]: ['일꾼이 고침', h.hub.now() - 100] }).restore, []);
  assert.ok(h.store.one('SELECT 1 AS x FROM seats WHERE assignment_id = ? AND path = ?', worker, X), '작업자가 이어 쥔다');
  h.edit(worker, NEW, null, '일꾼의 것');
  h.advance(1000);
  call = h.begin(a); h.advance(1000);
  assert.deepEqual(h.finish(a, call, { [NEW]: ['담당이 덮음', h.hub.now() - 100] }).restore.map((item) => item.hash), ['일꾼의 것']);
});

// 남의 글이 사라졌을 때 되살리는 것은 doc-keep.test.js 가 본다
test('여럿이 번갈아 고치는 설명 문서는 스크립트가 바꿔도 자리를 주지 않고, 아무도 고친 적이 없으면 그대로 둔다', () => {
  const { h, ids: [a, b] } = given();
  const call = h.begin(b); h.advance(1000);
  assert.deepEqual(h.finish(b, call, { 'README.md': ['b 의 스크립트가 씀', h.hub.now() - 100] }).restore, []);
  assert.equal(h.store.one("SELECT count(*) AS n FROM seats WHERE path = 'README.md'").n, 0);
  h.track(a, 'edited', { files: [{ path: 'README.md', hash: 'a 가 고침' }] });
  assert.equal(h.store.one("SELECT count(*) AS n FROM seats WHERE path = 'README.md'").n, 0);
});

test('명령이 파일을 바꿀 수 있는지 가린다. 모르는 것은 바꿀 수 있다고 본다', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), '허브 효과 ')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', format: 'prettier --write .', lint: 'eslint .', dev: 'vite', gen: 'node gen.js', prelook: 'node gen.js', look: 'ls' } }));
  const check = (wanted, commands, shell = 'bash') => assert.deepEqual(commands.filter((command) => effectOf(command, { cwd: root, shell }) !== wanted), [], wanted);
  check('view', ['ls src', 'cd src && cat a.js | head -5', 'git status', 'git diff HEAD~1 -- a | wc -l', 'rg -n x | sort | uniq -c', 'for f in a b; do cat "$f"; done', 'find . -name x', 'git stash list', 'curl -s http://localhost/x', 'uniq a', 'xxd a', 'yq .a b', "awk '$1 > 2 { print $1 }' a", 'git config a.b', 'npm audit', 'node --version', 'npm ls', 'sleep 3', 'A=1 echo $A']);
  check('check', ['npm test', 'npm run lint', 'npm run dev', 'node --test test/a.test.js 2>&1 | tail -5', 'npx tsc --noEmit', 'pytest -q', 'node -e "console.log(1)"', 'mkdir -p a']);
  check('any', ['node make.js', 'node make.js && npm test', 'npm run format', 'npm run gen', 'npm run look', 'yarn prettier --write a.js', 'npx eslint --fix', 'tar xf a.tar', 'unzip a.zip', 'curl -so a http://x', 'git checkout -f', 'rm a', 'find . -delete', 'sort -o a b', 'bash x.sh', './run', 'python -c "open(\'a\', \'w\')"', 'npx vitest -u', 'ls | xargs rm', 'npm run build', 'npx vite build', 'npm audit --fix', 'xxd a b', 'fd a -X rm', "awk '{ print > \"b\" }' a"]);
  check('view', ['Get-Content a | Select-Object -First 3', '$x = Get-Content a', 'rg --files a', 'cmd /c type "a\\b"'], 'powershell');
  check('any', ['Expand-Archive a.zip', '$x = node make.js', '$doc.Save("a")'], 'powershell');
});

test('셸 명령이 바꿀 파일을 돌리기 전에 읽는다. 읽을 수 없는 것은 끝난 뒤에 살핀다', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), '허브 명령 ')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['src/a.js', 'src/b.txt', 'src/x/y.txt', 'docs/d.md', 'other/b.txt', 'other/x/y.txt']) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), ''); }
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { format: 'prettier --write .', fix: 'eslint --fix src/a.js', test: 'node --test' } }));
  // 왼쪽은 파일, 오른쪽은 통째로 바뀔 수 있는 곳
  const look = (command, shell) => { const found = touches(command, root, root, shell); return [found.files, found.scopes].map((list) => list.map((file) => path.relative(root, file).replace(/\\/g, '/') || '.').join(' ')).join('|'); };
  const same = (shell, table) => assert.deepEqual(table.map(([command]) => [command, look(command, shell)]), table);
  same('bash', [
    ['rm {src/a,docs/d}.x', 'src/a.x docs/d.x|'], ['rm src/f{1..3}.txt', 'src/f1.txt src/f2.txt src/f3.txt|'], ['rm "src/{a}.js"', 'src/{a}.js|'],
    ['for f in src/a.js src/b.txt; do mv "$f" "$f.bak"; done', 'src/a.js src/a.js.bak src/b.txt src/b.txt.bak|'], ['F=src/a.js; rm "$F"', 'src/a.js|'],
    ['ln -f other/b.txt src/b.txt', 'src/b.txt|'], ['sort -o src/b.txt other/b.txt', 'src/b.txt|'], ['gzip -f src/b.txt', 'src/b.txt|'], ['gzip -c src/b.txt', '|'],
    ['cp -r other/. src', 'src/b.txt src/x/y.txt|'], ['cp -r other src', 'src/other|'], ['rsync -a other/ src/', 'src/b.txt src/x/y.txt|'], ['xcopy other src //e //y', 'src/b.txt src/x/y.txt|'],
    ['git checkout -f', '|.'], ['git checkout -b x', '|'], ['git checkout-index -f src/b.txt', 'src/b.txt|'], ['git checkout-index -fa', '|.'],
    ['curl -sLo src/b.txt http://a/b', 'src/b.txt|'], ['cd src && wget http://a/b.txt', 'src/b.txt|'], ['wget -qO- http://x', '|'], ['tar czf src/b.tgz docs', 'src/b.tgz|'],
    ['yarn prettier --write src/a.js', 'src/a.js|'], ['npm run format', '|.'], ['npm run fix', 'src/a.js|'], ['npm test', '|'],
    // 무엇을 바꿀지 알 수 없다
    ['tar xzf a.tgz', '|'], ['node make.js', '|'], ['find . -name x | xargs rm', '|'], ['echo {1..3}', '|'],
  ]);
  same('powershell', [["foreach ($f in 'src/a.js','src/b.txt') { Remove-Item $f }", 'src/a.js src/b.txt|'], ['$f = "src/a.js"; Remove-Item $f', 'src/a.js|'], ['$x = Get-Content a', '|'], ['Copy-Item other\\* src', 'src/b.txt src/x|']]);
});

test('apply_patch 의 머리줄은 적용기가 받아 주는 꼴 그대로 읽는다', () => {
  const wrap = (body) => `*** Begin Patch\n${body}\n*** End Patch`;
  const same = (table) => { for (const [body, names] of table) assert.deepEqual(patchedFiles(wrap(body)), names, JSON.stringify(body)); };
  same([
    ['*** Update File: a\n@@\n-a\n+b\n*** Delete File: b\n*** Add File: c\n+x', ['a', 'b', 'c']],
    ['*** Update File: a\n*** Move to: b\n@@\n-a\n+b', ['a', 'b']],
    ...[' ', '\t', '\u00a0', '\u3000', '\u0085', '\u000b'].map((gap) => [`*** Add File: a\n+x\n${gap}*** Update File: b \n@@\n-a\n+b`, ['a', 'b']]),
    ['*** Delete File: a\n  *** Delete File: b', ['a', 'b']], ['*** Add File: a\r\n+x\r\n*** Delete File: b\r', ['a', 'b']], ['*** Environment ID: x\n*** Delete File: a', ['a']],
    // 본문에 적힌 것은 고칠 파일이 아니다
    ['*** Update File: a\n@@\n *** Delete File: b\n+*** Add File: c', ['a']], ['*** Add File: a\n+*** Delete File: b', ['a']],
  ]);
});
