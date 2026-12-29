// 되돌려 놓기(core/keep.js)가 거꾸로 해를 끼치는 경우를 일부러 만들어 본다: 엉뚱한 배정을 탓하거나, 덮은 쪽이 모르거나, 쥔 쪽의 최신 수정을 옛 내용으로 되돌리는 경우.
// 메모리 안의 허브로 본다. 알림을 듣기 전에 끝난 배정과 그 위가 무엇을 듣는지도 여기서 본다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { done, job, later, makeHub } from './helpers.js';
import { KeptFiles } from '../server/core/kept-files.js';
import { retry, sendMessage, stop, stopIssue } from '../server/core/control.js';
import { effectOf } from '../server/shared/effects.js';
import { patchedFiles } from '../server/shared/patch.js';
import { MIGRATIONS } from '../server/store/schema.js';
import { Store } from '../server/store/db.js';

const X = 'src/x.js';
const NEW = 'src/new.js';

function given(goals = ['하나', '둘']) {
  const h = makeHub();
  h.agent('화면', ['src']);
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: goals.map((goal) => job('화면', ['src'], { goal })) }); h.end(root);
  let calls = 0;
  const seen = (hash, at) => ({ [X]: { hash, at } });
  Object.assign(h, {
    claim: (me, file, hash, at = 1) => h.seats(me, [file], false, { edit: true, seen: { [file]: { hash, at } } }),
    edit(me, file, before, after, at) { const got = h.claim(me, file, before, at); assert.ok(got.ok, got.reason); h.track(me, 'edited', { files: [{ path: file, hash: after }] }); return got; },
    begin(me, effect = 'any') { const callId = `w${calls += 1}`; h.track(me, 'start', { callId, effect }); return callId; },
    finish(me, callId, found = {}) { h.track(me, 'end', { callId }); return h.track(me, 'found', { callId, found: Object.entries(found).map(([file, [hash, at]]) => ({ path: file, hash, at })) }); },
    seat: (file) => h.store.one('SELECT * FROM seats WHERE path = ? AND released_at IS NULL', file),
    ago: (ms) => h.hub.now() - ms,
    seen,
  });
  return { h, ids: h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").map((item) => item.id) };
}

test('덮은 명령보다 다른 명령이 먼저 끝나 그때 되돌려도, 덮은 쪽은 제 명령이 끝날 때 듣는다', () => {
  const { h, ids: [a, b] } = given();
  h.edit(a, X, '원본', 'a 가 고침');
  h.advance(1000);
  const own = h.begin(a, 'check'); // 쥔 쪽은 시험을 돌리고 있다
  const call = h.begin(b);
  h.advance(1000);
  const early = h.finish(a, own, { [X]: ['b 가 덮음', h.ago(500)] });
  assert.deepEqual(early.restore.map((item) => item.hash), ['a 가 고침']);
  h.advance(3000);
  // 훅은 지금 내용이 적어 둔 것과 같으면 보내지 않는다
  assert.match(h.finish(b, call).notes, new RegExp(`되돌려 놓았습니다[^]*${X}`), 'b 는 제 수정이 사라진 것을 모른다');
});

test('셋이 돌 때, 덮지 않은 배정을 탓하지 않거나 적어도 덮은 배정이 듣는다', () => {
  const { h, ids: [a, b, c] } = given(['하나', '둘', '셋']);
  h.edit(a, X, '원본', 'a 가 고침');
  h.advance(1000);
  const long = h.begin(b); h.advance(1000);
  const short = h.begin(c); h.advance(200);
  const at = h.hub.now(); // b 가 X 를 덮음
  h.advance(200);
  const early = h.finish(c, short, { [X]: ['b 가 덮음', at] });
  h.advance(2000);
  const late = h.finish(b, long);
  assert.match(late.notes, new RegExp(X.replace('.', '\\.')), `덮은 b 는 듣지 못하고, c 가 들은 말: ${early.notes.slice(0, 120)}`);
});

test('확실하지 않게 받은 파일을 그 뒤에 직접 고쳤으면, 옆의 명령이 덮어도 고친 내용이 남는다', () => {
  const { h, ids: [a, b] } = given();
  const long = h.begin(a); const short = h.begin(b);
  h.advance(1000);
  h.finish(b, short, { [NEW]: ['b 가 만듦', h.ago(100)] });
  h.advance(1000);
  h.edit(b, NEW, 'b 가 만듦', 'b 가 직접 고침', h.ago(1100));
  h.advance(60_000);
  const said = h.finish(a, long, { [NEW]: ['a 가 덮음', h.ago(100)] });
  const saved = [...said.restore, ...said.copies].map((item) => item.hash);
  assert.ok(saved.includes('b 가 직접 고침'), `b 가 고친 내용이 아무 데도 남지 않음: ${JSON.stringify(said)}, 자리는 ${h.seat(NEW).assignment_id === a ? 'a' : 'b'}`);
});

test('제 스크립트가 만든 파일을, 옆의 다른 명령이 먼저 끝났다고 고치지 못하게 되지 않는다', () => {
  const { h, ids: [a, b] } = given();
  const long = h.begin(a); h.advance(1000);
  const short = h.begin(b); h.advance(500);
  const at = h.hub.now(); h.advance(500);
  h.finish(b, short, { [NEW]: ['a 가 만듦', at] });
  h.advance(1000);
  h.finish(a, long, {}); // 내용은 b 의 자리에 적힌 것과 같다
  const got = h.claim(a, NEW, 'a 가 만듦', at);
  assert.ok(got.ok, got.reason);
});

test('셸로 부른 apply_patch 로 고친 내용도, 옆이 덮으면 옛 내용이 아니라 고친 내용으로 돌아온다', () => {
  const { h, ids: [a, b] } = given();
  // 훅: 고치기 전에 자리를 받고(edit), 명령으로 시작과 끝을 적는다. 편집 도구가 아니라 edited 는 오지 않는다
  h.advance(1000);
  assert.ok(h.claim(a, X, '원본').ok);
  const patch = h.begin(a); h.advance(100);
  h.finish(a, patch, { [X]: ['a 가 고침', h.ago(50)] });
  h.advance(5000);
  let call = h.begin(b); h.advance(1000);
  let said = h.finish(b, call, { [X]: ['b 가 덮음', h.ago(500)] });
  if (!said.restore.length) { h.advance(60_000); call = h.begin(b); h.advance(1000); said = h.finish(b, call, { [X]: ['b 가 덮음', h.ago(61_500)] }); }
  assert.deepEqual(said.restore.map((item) => item.hash), ['a 가 고침']);
});

test('쥔 쪽의 빌드가 그 파일을 바꾸고 있을 때 옆이 다른 명령을 돌려도, 빌드 결과를 말없이 옛 내용으로 되돌리지 않는다', () => {
  const { h, ids: [a, b] } = given();
  h.edit(a, X, '원본', 'a 가 고침');
  h.advance(1000);
  const other = h.begin(b); // 이 파일과 상관없는 스크립트
  const own = h.begin(a, effectOf('npm run build')); h.advance(1000);
  const said = h.finish(a, own, { [X]: ['a 의 빌드가 씀', h.ago(100)] });
  h.finish(b, other);
  assert.ok(!said.restore.length || /되돌/.test(said.notes), `a 의 빌드 결과를 되돌리고도 a 에게 말하지 않음: ${JSON.stringify(said)}`);
});

test('뒤에서 도는 명령이 쥔 파일을 덮어도, 되돌리거나 적어도 앞 내용을 남기고 알린다', () => {
  const { h, ids: [a, b] } = given();
  h.edit(a, X, '원본', 'a 가 고침');
  h.advance(1000);
  const call = h.begin(b); h.advance(50); h.finish(b, call); // 뒤에서 돌리면(run_in_background) 도구는 바로 끝난다
  h.advance(5000);
  const at = h.hub.now(); h.advance(1000);
  const next = h.begin(a, 'check'); h.advance(500);
  const said = h.finish(a, next, { [X]: ['b 의 뒤 명령이 덮음', at] });
  const saved = [...said.restore, ...said.copies].map((item) => item.hash);
  assert.ok(saved.includes('a 가 고침') || said.notes, 'a 의 수정이 말없이 사라지고, 덮은 내용이 a 의 것으로 적힘');
});

test('되돌리라는 답을 받은 훅이 되돌리기 전에 죽어도, 다음 명령이 끝날 때 다시 되돌린다', () => {
  const { h, ids: [a, b] } = given();
  h.edit(a, X, '원본', 'a 가 고침');
  h.advance(1000);
  const call = h.begin(b); h.advance(1000);
  const at = h.ago(500);
  h.finish(b, call, { [X]: ['b 가 덮음', at] }); // 답만 받고 죽었다
  h.advance(5000);
  const next = h.begin(a, 'check'); h.advance(1000);
  assert.deepEqual(h.finish(a, next, { [X]: ['b 가 덮음', at] }).restore.map((item) => item.hash), ['a 가 고침']);
});

test('제 수정이 덮였다는 말을 듣기 전에 실패로 끝난 배정을 다시 시도하면, 이어서 하면서 듣는다', () => {
  const { h, ids: [a, b] } = given();
  h.edit(a, X, '원본', 'a 가 고침');
  h.advance(1000);
  h.begin(a); const call = h.begin(b); h.advance(1000);
  assert.deepEqual(h.finish(b, call, { [X]: ['b 가 덮음', h.ago(100)] }).copies.map((item) => item.hash), ['a 가 고침']);
  h.end(a, { code: 1, outcome: { error: { kind: 'fatal', message: '못 이음' } } });
  assert.equal(h.status(a), 'failed');
  retry(h.hub, a);
  assert.match(h.prompt(a) + h.call(a, 'report', done()).text, /src\/x\.js: [^]*앞 내용은 /);
});

// ── 듣기 전에 끝난 배정 ── a 가 고친 X 를, a 도 명령을 돌리는 동안 b 의 명령이 덮었다. a 는 아직 듣지 못했다
const HEARD = /src\/x\.js: [^]*앞 내용은 /;
const FATAL = { code: 1, outcome: { error: { kind: 'fatal', message: '못 이음' } } };
function covered(goals) {
  const { h, ids } = given(goals);
  const [a, b] = ids;
  h.edit(a, X, '원본', 'a 가 고침');
  h.advance(1000);
  h.begin(a); const call = h.begin(b); h.advance(1000);
  const [copy] = h.finish(b, call, { [X]: ['b 가 덮음', h.ago(100)] }).copies;
  const root = h.get(a).parent_id;
  const chat = () => h.store.all("SELECT text FROM messages WHERE issue_id = ? AND json_extract(meta_json, '$.kind') = 'restored'", h.get(a).issue_id).map((item) => item.text);
  const place = `data/outputs/${a}/${copy.name}`;
  return { h, ids, a, b, root, chat, place };
}

test('실패한 배정이 다시 시도로 들은 알림은 되풀이하지 않고, 덮은 쪽이나 상관없는 배정에는 가지 않는다', () => {
  const { h, a, b, ids: [, , c], chat, place } = covered(['하나', '둘', '셋']);
  h.end(a, FATAL);
  assert.equal(chat().length, 1);
  assert.ok(chat()[0].includes(`${X}: 그때 #${b} `) && chat()[0].includes(place), chat()[0]);
  retry(h.hub, a);
  assert.match(h.prompt(a), HEARD);
  assert.match(h.prompt(a), /\[멈추기 전에 알리지 못한 것\]/);
  const said = [h.finish(a, h.begin(a)).notes, h.ok(a, 'report', done())];
  h.end(a);
  for (const id of [b, c]) said.push(h.prompt(id), h.finish(id, h.begin(id)).notes, h.ok(id, 'report', done()));
  for (const text of said) assert.doesNotMatch(text, /앞 내용은/);
  assert.equal(chat().length, 1);
  assert.equal(h.store.one('SELECT count(*) AS n FROM seat_notes').n, 0);
});

test('다시 시도한 실행이 모델에 닿기 전에 또 끊기면, 그다음 실행에서 듣는다', () => {
  const { h, a } = covered();
  h.end(a, FATAL);
  retry(h.hub, a);
  h.end(a, FATAL); // 아무것도 하지 못했다
  assert.equal(h.status(a), 'failed');
  retry(h.hub, a);
  assert.match(h.prompt(a), HEARD);
});

test('사용자가 멈춘 배정이 듣지 못한 것은 오너와 대화가 알고, 오너가 다시 실행하면 그 배정도 한 번 듣는다', async () => {
  const { h, a, b, root, chat, place } = covered();
  stop(h.hub, a); await later();
  assert.equal(h.status(a), 'cancelled');
  assert.match(h.prompt(root), new RegExp(`\\[취소 #${a} [^]*#${a} 화면\\n- src/x\\.js: 그때 #${b} 화면 의 명령이 돌았음\\. 앞 내용은 허브의 ${place.replaceAll('.', '\\.')}`));
  assert.equal(chat().length, 1);
  h.end(root);
  sendMessage(h.hub, h.get(a).issue_id, { text: '이어서 해 줘' });
  assert.doesNotMatch(h.prompt(root), /앞 내용은/, '오너도 한 번만 듣는다');
  h.ok(root, 'rerun_assignment', { id: a, why: '사용자가 이어서 하라고 함' });
  h.end(root);
  assert.match(h.prompt(a), HEARD);
  assert.doesNotMatch(h.finish(a, h.begin(a)).notes + h.ok(a, 'report', done()), /앞 내용은/);
  assert.equal(chat().length, 1);
});

test('실패한 배정의 일을 새 배정에 맡겨도, 오너는 어느 파일이 덮였고 앞 내용이 어디 있는지 안다', () => {
  const { h, a, root, place } = covered();
  h.end(a, FATAL);
  assert.match(h.prompt(root), /\[실패 #/);
  assert.ok(h.prompt(root).includes(place), h.prompt(root));
});

test('문제를 통째로 멈춰 이어받을 배정이 없어도, 어느 파일이 덮였고 앞 내용이 어디 있는지 대화에 한 번 남는다', async () => {
  const { h, a, chat, place } = covered();
  stopIssue(h.hub, h.get(a).issue_id); await later();
  for (let n = 0; n < 3; n += 1) h.advance(60_000);
  assert.equal(chat().length, 1);
  assert.ok(chat()[0].includes(X) && chat()[0].includes(place), chat()[0]);
  assert.equal(h.store.one("SELECT count(*) AS n FROM runs WHERE status IN ('starting', 'running')").n, 0, '알림 때문에 다시 시작하지 않는다');
});

test('보고하려다 이미 들은 것은, 보고한 뒤 되돌려 보내거나 멈췄다 다시 해도 또 알리지 않는다', () => {
  const { h, a, b, root, chat } = covered();
  h.refused(a, 'report', done(), HEARD);
  assert.doesNotMatch(h.ok(a, 'report', done()), /앞 내용은/);
  h.end(a); h.ok(b, 'report', done()); h.end(b);
  assert.equal(h.status(a), 'reported');
  h.ok(root, 'send_back', { id: a, reason: '다시' });
  h.end(root);
  assert.doesNotMatch(h.prompt(a), /앞 내용은/);
  assert.deepEqual(chat(), []);
});

test('보고하려다 들은 뒤 실패해도 또 알리지 않지만, 그 뒤에 새로 덮인 것은 알린다', () => {
  const { h, a, b, chat } = covered();
  h.refused(a, 'report', done(), HEARD);
  h.edit(a, NEW, null, 'a 가 새로 고침');
  h.advance(1000);
  const call = h.begin(b); h.advance(1000);
  h.finish(b, call, { [NEW]: ['b 가 덮음', h.ago(100)] });
  h.end(a, FATAL);
  retry(h.hub, a);
  assert.match(h.prompt(a), /- src\/new\.js: [^]*앞 내용은/);
  assert.doesNotMatch(h.prompt(a), /- src\/x\.js/);
  assert.equal(chat().length, 1);
});

test('담당과 함께 멈춘 작업자가 듣지 못한 것은 되살아난 담당이 듣는다', async () => {
  const { h, ids: [a, b] } = given();
  h.ok(a, 'delegate', { assignments: [job('손', ['src'], { rules: ['R1'] })] }); h.end(a);
  const worker = h.child(a, '손');
  h.edit(worker, X, '원본', '작업자가 고침');
  h.advance(1000);
  h.begin(worker); const call = h.begin(b); h.advance(1000);
  h.finish(b, call, { [X]: ['b 가 덮음', h.ago(100)] });
  const root = h.get(a).parent_id;
  stop(h.hub, a); await later();
  assert.ok(h.prompt(root).includes(`data/outputs/${worker}/`), h.prompt(root));
  h.end(root);
  sendMessage(h.hub, h.get(a).issue_id, { text: '이어서 해 줘' });
  h.ok(root, 'rerun_assignment', { id: a, why: '사용자가 이어서 하라고 함' });
  assert.match(h.prompt(a), new RegExp(`함께 멈춘 작업자 #${worker} 손 [^]*src/x\\.js`));
});

// 담당 a 가 고친 X 를 작업자가 이어 고친다. 그동안 옆 배정 b 의, X 와 상관없는 스크립트가 돈다
test('담당이 고친 파일을 작업자가 이어 고쳤으면, 옆의 상관없는 스크립트가 끝나도 담당의 옛 내용으로 되돌리지 않는다', () => {
  for (const over of [false, true]) { // 작업자가 아직 일하는 중, 작업자가 끝난 뒤
    const { h, ids: [a, b] } = given();
    h.edit(a, X, '원본', '담당이 고침');
    h.advance(60_000);
    h.ok(a, 'delegate', { assignments: [job('손', ['src'], { rules: ['R1'] })] }); h.end(a);
    const worker = h.child(a, '손');
    h.advance(1000);
    const call = h.begin(b); h.advance(1000);
    h.edit(worker, X, '담당이 고침', '작업자가 고침');
    const at = h.hub.now(); h.advance(1000);
    if (over) { h.ok(worker, 'report', done()); h.end(worker); h.advance(1000); }
    const said = h.finish(b, call, { [X]: ['작업자가 고침', at] });
    assert.deepEqual([said.restore, said.notes], [[], ''], over ? '작업자가 끝난 뒤' : '작업자가 일하는 중');
  }
});

// b 의 스크립트가, 그동안 끝난 a 의 X 를 덮었다. 훅이 끝을 적지 못하고 b 의 실행이 끊기면 서버가 살핀다. 디스크만 가짜다
for (const third of [false, true]) test(`끝난 배정의 파일을 덮은 스크립트가 도중에 끊겨도 앞 내용이 남는다${third ? ' · 그 전에 셋째가 고치려다 막혔을 때' : ''}`, (t) => {
  const real = Object.fromEntries(['changed', 'stateOf', 'read', 'putBack'].map((name) => [name, KeptFiles.prototype[name]]));
  t.after(() => Object.assign(KeptFiles.prototype, real));
  let disk; const saved = [];
  Object.assign(KeptFiles.prototype, { changed: () => [], stateOf: () => disk, read: (run, hash) => hash, putBack({ copies }) { saved.push(...copies.map((item) => item.hash)); return []; } });
  const { h, ids: [a, b, c] } = given(['하나', '둘', '셋']);
  h.runner.dir = (id) => path.join(os.tmpdir(), '없는 폴더', 'runs', String(id)); h.runner.outputDir = (id) => path.join(os.tmpdir(), '없는 폴더', 'outputs', String(id));
  h.begin(b); h.advance(1000);
  h.edit(a, X, '원본', 'a 가 고침');
  h.end(a, FATAL); h.advance(1000);
  disk = { hash: 'b 가 덮음', at: h.hub.now() }; h.advance(1000);
  if (third) assert.equal(h.claim(c, X, disk.hash, disk.at).ok, false);
  h.end(b, { lost: true, changes: [{ path: X, before: '원본', after: disk.hash, touched: false, at: disk.at }] });
  assert.deepEqual(saved, ['a 가 고침']);
});

// 작업자가 끝나면 그 파일은 담당의 자리로 옮겨 간다. 옆 배정 b 의 명령이 먼저 끝나면, 덮은 내용을 담당 줄기가 스스로 바꾼 것으로 적어 덮은 작업자의 명령이 끝날 때는 바뀐 것이 보이지 않는다
for (const between of [false, true]) test(`먼저 끝난 작업자의 파일을 같은 담당의 다른 작업자가 돌리던 스크립트가 덮어도 앞 내용이 남는다${between ? ' · 그 사이 옆 배정의 명령이 끝났을 때' : ''}`, between ? { todo: '아주 드묾. 알림도 사본도 없다. 앞 내용은 먼저 끝난 작업자의 변경 기록에 있다' } : {}, () => {
  const { h, ids: [a, b] } = given();
  h.ok(a, 'delegate', { assignments: ['먼저', '나중'].map((name) => job(name, ['src'], { rules: ['R1'] })) }); h.end(a);
  const [early, late] = ['먼저', '나중'].map((name) => h.child(a, name));
  const call = h.begin(late); h.advance(1000);
  h.edit(early, X, '원본', '먼저 가 고침'); h.advance(1000);
  h.ok(early, 'report', done());
  h.end(early, { changes: [{ path: X, before: '원본', after: '먼저 가 고침', touched: true, at: h.ago(1000) }] });
  assert.equal(h.store.one('SELECT after_hash FROM snapshots WHERE assignment_id = ? AND path = ?', early, X).after_hash, '먼저 가 고침', '되살릴 내용은 변경 기록에 있다');
  h.advance(1000);
  const at = h.hub.now(); h.advance(1000); // 나중 의 스크립트가 덮었다
  const now = { [X]: ['덮음', at] };
  const said = [];
  if (between) { const other = h.begin(b, 'check'); h.advance(500); said.push(h.finish(b, other, now)); h.advance(500); }
  said.push(h.finish(late, call, h.seat(X).kept_hash === '덮음' ? {} : now)); // 훅은 적어 둔 것과 같으면 보내지 않는다
  assert.ok(said.some(({ restore, copies }) => [...restore, ...copies].some((item) => item.hash === '먼저 가 고침')), '앞 내용이 남지 않음');
});

test('이미 들은 작업자의 옛 소식을, 담당이 그 뒤에 멈출 때마다 오너에게 되풀이하지 않는다', async () => {
  const { h, ids: [a, b] } = given();
  const root = h.get(a).parent_id;
  h.ok(a, 'delegate', { assignments: [job('손', ['src'], { rules: ['R1'] })] }); h.end(a);
  const worker = h.child(a, '손');
  h.edit(worker, X, '원본', '작업자가 고침'); h.advance(1000);
  h.begin(worker); const call = h.begin(b); h.advance(1000);
  h.finish(b, call, { [X]: ['b 가 덮음', h.ago(100)] });
  stop(h.hub, worker); await later();
  assert.match(h.prompt(a), HEARD);
  const heard = [];
  for (let n = 0; n < 2; n += 1) {
    h.events(a, [{ kind: 'text', text: '일하는 중' }]);
    stop(h.hub, a); await later();
    heard.push(HEARD.test(h.prompt(root)));
    h.end(root);
    sendMessage(h.hub, h.get(a).issue_id, { text: '이어서 해 줘' });
    h.ok(root, 'rerun_assignment', { id: a, why: '사용자가 이어서 하라고 함' }); h.end(root);
  }
  assert.equal(heard[1], false, `오너가 들었는지: ${heard}`);
});

test('확실하지 않게 받은 파일을 옆이 또 바꾼 뒤에 고치려 해도, 허브가 오류를 내지 않고 고치거나 기다리게 한다', () => {
  const { h, ids: [a, b] } = given();
  const long = h.begin(a); const short = h.begin(b);
  h.advance(1000);
  h.finish(b, short, { [NEW]: ['1', h.ago(100)] });
  h.advance(5000);
  const at = h.hub.now(); h.advance(100); // a 의 스크립트가 또 썼다
  const got = h.claim(b, NEW, '2', at);
  assert.equal(typeof got.ok, 'boolean');
  void long;
});

test('파일을 바꾸는 명령을 보기만 하는 것으로 여기지 않는다', () => {
  const missed = ['yq -i .a=1 src/a.yml', 'fd -e bak -x rm', 'uniq src/a.txt src/b.txt', 'xxd -r src/a.hex src/a.bin', 'git config --file src/x.ini a.b c', 'npm audit fix', 'ls src | while read f; do node fix.mjs $f; done', 'git submodule update', 'npm version patch', 'npx prettier -w src', 'make', 'git stash pop', 'time node make.js', 'env node make.js', 'exec node make.js', 'sort src/a.txt | uniq - src/b.txt', 'xxd -r - src/a.bin', 'xxd - src/a.hex'].filter((command) => effectOf(command) === 'view');
  assert.deepEqual(missed, []);
  for (const command of ['sort src/a.txt | uniq -', 'sort src/a.txt | uniq -c', 'cat src/a.bin | xxd -']) assert.equal(effectOf(command), 'view', command);
});

// 설치된 적용기(codex 0.180)는 줄 끝이 CRLF 인 패치도 받아 파일을 옮긴다
test('줄 끝이 CRLF 인 apply_patch 에서도 옮겨 가는 파일을 본다', () => {
  assert.deepEqual(patchedFiles('*** Begin Patch\r\n*** Update File: a\r\n*** Move to: b\r\n@@\r\n-a\r\n+b\r\n*** End Patch'), ['a', 'b']);
});

test('앞의 어느 구조로 된 DB 를 열어도 자료가 한 글자도 바뀌지 않는다', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 앞 구조 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (let from = 1; from < MIGRATIONS.length; from += 1) {
    const file = path.join(base, String(from), 'hub.db');
    fs.mkdirSync(path.dirname(file));
    const old = new DatabaseSync(file);
    old.exec('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    for (let n = 0; n < from; n += 1) { old.exec(MIGRATIONS[n]); old.prepare('INSERT INTO schema_version VALUES (?, 1)').run(n + 1); }
    old.exec('PRAGMA foreign_keys = OFF');
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('schema_version', 'sqlite_sequence')").all().map((item) => item.name);
    for (const table of tables) for (let n = 1; n <= 3; n += 1) {
      const row = Object.fromEntries(old.prepare(`PRAGMA table_info(${table})`).all().map(({ name, type, dflt_value: basic }) => [name, name === 'paths_json' ? `["src/${n}"]` : name.endsWith('_json') ? `{"가":${n}}` : name === 'status' && basic ? basic.replaceAll("'", '') : /INT|REAL/i.test(type) ? n : `글 ${name} ${n}`]));
      if (table === 'runs') row.status = 'ended';
      if (table === 'assignments') Object.assign(row, { role: 'lead', status: ['running', 'queued', 'accepted'][n - 1], read_only: 0 });
      try { old.prepare(`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row)); } catch (error) { if (!/CHECK|UNIQUE/.test(error.message)) throw error; }
    }
    const dump = (db) => Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => ({ ...row }))]));
    const before = dump(old);
    assert.ok(tables.filter((table) => !before[table].length).length <= 2, `${from}번: 빈 표가 많음`);
    old.close();
    for (let turn = 0; turn < 2; turn += 1) { const store = new Store(file); assert.equal(store.version, MIGRATIONS.length); store.close(); }
    const now = new DatabaseSync(file);
    const after = dump(now);
    now.close();
    for (const table of tables) assert.deepEqual(after[table].map((row, n) => Object.fromEntries(Object.keys(before[table][n] ?? {}).map((key) => [key, row[key]]))), before[table], `${from}번 구조의 ${table}`);
  }
});

// ── 담당과 작업자가 이어 고친 파일 ── 담당 a 가 X 를 고치고 작업자에게 나눈다. b 는 옆 배정이다
function shared() {
  const { h, ids: [a, b] } = given();
  const hire = () => { h.ok(a, 'delegate', { assignments: [job('손', ['src'])] }); if (h.live(a)) h.end(a); return h.child(a, '손'); };
  const over = (worker) => { h.ok(worker, 'report', done()); h.end(worker); h.advance(1000); };
  // b 의 스크립트가 X 를 덮고 끝난다
  const cover = () => { h.advance(40_000); const call = h.begin(b); h.advance(1000); const said = h.finish(b, call, { [X]: ['b 가 덮음', h.ago(100)] }); return said.restore.map((item) => item.hash); };
  const holders = () => h.store.all('SELECT assignment_id AS id FROM seats WHERE path = ? AND released_at IS NULL ORDER BY id', X).map((item) => item.id);
  h.edit(a, X, '원본', '담당이 고침');
  h.advance(1000);
  return { h, a, b, hire, over, cover, holders };
}

test('줄기에서 누가 이어 고쳤든, 옆의 스크립트가 덮으면 마지막에 고친 내용으로 돌아온다', async () => {
  const orders = {
    '작업자가 일하는 중': ({ h, hire }) => h.edit(hire(), X, '담당이 고침', '마지막'),
    '작업자가 끝냄': ({ h, hire, over }) => { const one = hire(); h.edit(one, X, '담당이 고침', '마지막'); over(one); },
    '작업자가 고친 뒤 담당이 이어 고침': ({ h, a, hire, over }) => { const one = hire(); h.edit(one, X, '담당이 고침', '작업자가 고침'); over(one); h.ok(a, 'accept', { id: one }); h.edit(a, X, '작업자가 고침', '마지막'); },
    '작업자 둘이 차례로 고침': ({ h, a, hire, over }) => { const one = hire(); h.edit(one, X, '담당이 고침', '첫째가 고침'); over(one); h.ok(a, 'accept', { id: one }); const two = hire(); h.edit(two, X, '첫째가 고침', '마지막'); over(two); },
    '작업자가 스크립트로 바꾸고 끝냄': ({ h, hire, over }) => { const one = hire(); const call = h.begin(one); h.advance(1000); h.finish(one, call, { [X]: ['마지막', h.ago(100)] }); over(one); },
    '작업자가 실패함': ({ h, hire }) => { const one = hire(); h.edit(one, X, '담당이 고침', '마지막'); h.end(one, FATAL); assert.equal(h.status(one), 'failed'); },
    '작업자를 멈춤': async ({ h, hire }) => { const one = hire(); h.edit(one, X, '담당이 고침', '마지막'); stop(h.hub, one); await later(); assert.equal(h.status(one), 'cancelled'); },
  };
  for (const [name, play] of Object.entries(orders)) {
    const all = shared();
    await play(all);
    assert.deepEqual(all.cover(), ['마지막'], name);
    assert.ok(!all.holders().includes(all.b), name);
  }
});

test('담당이 고친 파일을 옆의 스크립트가 덮은 뒤 작업자가 이어 고치려 하면, 담당의 내용부터 되살리고 고치게 한다', () => {
  const { h, b, hire } = shared();
  const worker = hire();
  h.advance(40_000);
  const call = h.begin(b); h.advance(1000);
  const got = h.claim(worker, X, 'b 가 덮음', h.ago(100));
  assert.ok(got.ok, got.reason);
  assert.deepEqual(got.restore.map((item) => [item.hash, item.now]), [['담당이 고침', 'b 가 덮음']]);
  h.track(worker, 'edited', { files: [{ path: X, hash: '작업자가 고침' }] });
  h.advance(1000);
  const said = h.finish(b, call);
  assert.deepEqual(said.restore, []);
  assert.match(said.notes, /되돌려 놓았습니다[^]*src\/x\.js/);
});

test('담당과 작업자가 함께 쥔 파일은 옆으로 넘어가지 않아, 상관없는 둘이 함께 쥐지 않는다', () => {
  for (const direct of [false, true]) { // b 의 스크립트가 또 바꿈, b 가 직접 고치려 함
    const { h, a, b, hire, holders } = shared();
    const worker = hire();
    h.advance(40_000);
    const [long, short] = [h.begin(b), h.begin(worker)]; h.advance(1000);
    h.finish(worker, short, { [X]: ['둘 가운데 하나', h.ago(100)] });
    assert.deepEqual(holders(), [a, worker]);
    h.advance(1000);
    if (direct) { h.finish(b, long); assert.equal(h.claim(b, X, '둘 가운데 하나', h.ago(1100)).ok, false); } else h.finish(b, long, { [X]: ['b 가 또 바꿈', h.ago(100)] });
    assert.deepEqual(holders(), [a, worker], direct ? '직접' : '스크립트');
  }
});

test('담당과 작업자가 모두 끝난 뒤 옆의 스크립트가 덮어도, 담당의 옛 내용이 아니라 작업자가 마지막에 고친 내용을 남긴다', async () => {
  const { h, a, b, hire } = shared();
  const call = h.begin(b); h.advance(1000);
  h.edit(hire(), X, '담당이 고침', '작업자가 고침');
  stop(h.hub, a); await later(); h.advance(1000);
  assert.deepEqual(h.finish(b, call, { [X]: ['b 가 덮음', h.ago(100)] }).copies.map((item) => item.hash), ['작업자가 고침']);
});

// ── 담당과 작업자 ── 디스크만 가짜로 두고, 실행이 끝날 때 서버가 살피는 것(keepAtExit)까지 돌린다
const ENDED = ['reported', 'accepted', 'failed', 'cancelled'];
function fakeDisk(t, fake) {
  const real = Object.fromEntries(['changed', 'stateOf', 'read', 'putBack'].map((name) => [name, KeptFiles.prototype[name]]));
  t.after(() => Object.assign(KeptFiles.prototype, real));
  Object.assign(KeptFiles.prototype, fake);
}
const withFolders = (h) => { h.runner.dir = (id) => path.join(os.tmpdir(), '없는 폴더', 'runs', String(id)); h.runner.outputDir = (id) => path.join(os.tmpdir(), '없는 폴더', 'outputs', String(id)); };

// 담당 셋과 그 작업자들이 아무 순서로나 고치고, 스크립트로 덮고, 끝내고, 실패하고, 멈추고, 다시 한다
test('담당과 작업자가 아무 순서로 섞여도, 한 파일을 상관없는 둘이 함께 쥐지 않고 직접 고친 내용은 파일이나 남긴 사본에 있다', (t) => {
  let disk; let saved; let clock;
  const look = (name) => ({ hash: disk.get(name)?.text ?? null, at: disk.get(name)?.at ?? null });
  const nameOf = (file) => [X, NEW].find((name) => file.replaceAll('\\', '/').endsWith(name));
  const obey = ({ restore = [], copies = [] }) => {
    for (const item of copies) saved.add(item.hash);
    for (const item of restore) if (look(item.path).hash === item.now) { if (item.hash === null) disk.delete(item.path); else disk.set(item.path, { text: item.hash, at: clock() }); }
    return [];
  };
  fakeDisk(t, { changed: (held) => held.filter((item) => look(item.path).hash !== item.hash).map((item) => ({ path: item.path, ...look(item.path) })), stateOf: (file) => look(nameOf(file)), read: (run, hash) => hash, putBack: obey });
  for (let seed = 1; seed <= Number(process.env.KEEP_SEEDS ?? 150); seed += 1) {
    let state = seed * 7919;
    const random = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
    disk = new Map([[X, { text: '원본', at: 1 }]]); saved = new Set();
    const { h } = given(['하나', '둘', '셋']);
    withFolders(h);
    clock = () => h.hub.now();
    const precious = new Map(); // 파일 → 마지막으로 직접 고친 { text, by, over: by 가 끝나 자리를 놓은 때 }
    const running = new Map(); const before = new Map(); const trace = [];
    let made = 0;
    const say = (text) => trace.push(`${clock()} ${text}`);
    const every = () => h.store.all("SELECT * FROM assignments WHERE role IN ('lead', 'worker') ORDER BY id");
    const kin = (a, b) => a === b || h.get(a).parent_id === b || h.get(b).parent_id === a;
    const told = (text) => `씨앗 ${seed}: ${text}\n${trace.join('\n')}`;
    const check = () => {
      for (const name of [X, NEW]) {
        const holders = h.store.all('SELECT assignment_id AS id FROM seats WHERE path = ? AND released_at IS NULL', name).map((item) => item.id);
        assert.ok(new Set(holders).size === holders.length && holders.every((a) => holders.every((b) => kin(a, b))), told(`${name} 을 ${holders} 가 함께 쥠`));
      }
      // 끝난 작업자가 고친 것은 담당이 이어 쥔다
      for (const item of precious.values()) { const by = h.get(item.by); if (by.role === 'worker' && !h.live(by.id) && ENDED.includes(by.status) && !ENDED.includes(h.status(by.parent_id))) item.by = by.parent_id; else if (!h.live(by.id) && ENDED.includes(by.status)) item.over ??= clock(); }
      for (const { id } of every()) if (h.live(id) && before.get(id)?.run !== h.live(id).run.id) before.set(id, { run: h.live(id).run.id, files: new Map([X, NEW].map((name) => [name, look(name).hash])) });
    };
    const lost = (name, item) => told(`${name} 의 ${item.text}(#${item.by}) 가 사라짐`);
    const finish = (me) => {
      const { call } = running.get(me);
      running.delete(me); say(`#${me} 명령 끝`);
      h.track(me, 'end', { callId: call });
      obey(h.track(me, 'found', { callId: call, found: [X, NEW].map((name) => ({ path: name, ...look(name) })).filter((item) => item.hash !== null || h.store.one('SELECT 1 AS x FROM seats WHERE path = ? AND released_at IS NULL AND kept_hash IS NOT NULL', item.path)) }));
    };
    const quit = (me, info) => {
      running.delete(me);
      const { files } = before.get(me);
      h.end(me, { ...info, changes: [X, NEW].filter((name) => files.get(name) !== look(name).hash).map((name) => ({ path: name, before: files.get(name), after: look(name).hash, touched: false, at: look(name).at })) });
    };
    for (let step = 0; step < 50; step += 1) {
      check();
      h.advance(50 + random(3000));
      const all = every();
      const { id: me, role, parent_id: parent } = all[random(all.length)];
      const name = [X, NEW][random(2)];
      if (!h.live(me)) {
        if (h.status(me) === 'failed' && (role === 'lead' || !ENDED.includes(h.status(parent))) && random(3) === 0) { say(`#${me} 다시 시도`); retry(h.hub, me); }
        continue;
      }
      const act = random(12);
      const below = all.filter((item) => item.parent_id === me);
      if (act < 4) {
        if (below.some((item) => !ENDED.includes(item.status))) continue; // 나눠 준 동안 담당은 그 경로를 고치지 못한다
        const got = h.seats(me, [name], false, { edit: true, seen: { [name]: look(name) } });
        obey(got);
        if (!got.ok) { say(`#${me} ${name} 막힘`); continue; }
        h.advance(random(200));
        const old = precious.get(name);
        made += 1; say(`#${me} 직접 → ${name} e${made}`);
        if (old && look(name).hash !== old.text) assert.ok(saved.has(old.text), lost(name, old));
        disk.set(name, { text: `e${made}`, at: clock() }); precious.set(name, { text: `e${made}`, by: me });
        obey(h.track(me, 'edited', { files: [{ path: name, hash: `e${made}` }] }));
      } else if (act < 6) {
        if (running.has(me)) continue;
        const effect = ['any', 'any', 'check'][random(3)];
        say(`#${me} 명령 시작 ${effect}`);
        running.set(me, { call: h.begin(me, effect), effect, since: clock() });
      } else if (act < 8) {
        const work = running.get(me);
        if (work?.effect !== 'any') continue;
        const old = precious.get(name);
        made += 1; say(`#${me} 스크립트 → ${name} s${made}`);
        // 제 것이나 위의 담당 것을 쓰거나, 끝난 배정의 것을 그 뒤에 시작한 명령이 이어 바꾼 것은 잃은 것이 아니다(변경 기록에 남아 있다)
        if (old && (old.by === me || parent === old.by || (old.over <= work.since && look(name).hash === old.text))) precious.delete(name);
        disk.set(name, { text: `s${made}`, at: clock() });
      } else if (act === 8) { if (running.has(me)) finish(me); } else if (act === 9) {
        if (role === 'lead' && below.filter((item) => !ENDED.includes(item.status)).length < 2) { say(`#${me} 나눔`); h.call(me, 'delegate', { assignments: [job('손', ['src'])] }); }
      } else if (act === 10) {
        if (running.has(me)) finish(me);
        for (const item of below) if (item.status === 'reported') h.call(me, 'accept', { id: item.id });
        say(`#${me} 보고나 턴 끝`);
        if (h.call(me, 'report', done()).isError) h.call(me, 'report', done());
        quit(me, {});
      } else if (random(3) === 0) {
        if (random(2)) { say(`#${me} 실패`); quit(me, FATAL); continue; }
        say(`#${me} 멈춤`);
        stop(h.hub, me);
        for (const id of [me, ...below.map((item) => item.id)]) if (h.live(id)) quit(id, { code: 1 });
      }
    }
    check();
    for (const me of [...running.keys()]) if (h.live(me)) { h.advance(700); finish(me); check(); }
    for (const [name, item] of precious) assert.ok(look(name).hash === item.text || saved.has(item.text), lost(name, item));
  }
});
