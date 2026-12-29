// 되돌리기와 되돌리기 취소는 그 경로를 고칠 수 있는 프로세스가 모두 끝난 뒤에만 된다. 끝나면 반드시 풀린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sendMessage, stop } from '../server/core/control.js';
import { applyUndo, previewUndo, revertUndo } from '../server/core/undo.js';
import { Blobs } from '../server/store/blobs.js';
import { makeHub, job, done } from './helpers.js';

// 끝난 배정이 src/a.txt 를 '원래' 에서 '새것' 으로 바꿨고, 오너가 다음 일을 나눠 줄 차례다
function changed(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '허브 되돌림 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'));
  const h = makeHub({}, { folder: root });
  h.hub.blobs = new Blobs(path.join(root, '창고'));
  h.agent('화면');
  const { id, root: owner } = h.issue('고쳐 줘');
  h.card(owner, 'L1');
  h.ok(owner, 'delegate', { assignments: [job('화면', ['src'])] }); h.end(owner);
  const first = h.child(owner, '화면');
  const run = h.live(first).run.id;
  h.ok(first, 'report', done()); h.end(first);
  h.ok(owner, 'accept', { id: first });
  const file = path.join(root, 'src', 'a.txt');
  fs.writeFileSync(file, '새것');
  h.store.insert('snapshots', { issue_id: id, assignment_id: first, run_id: run, path: 'src/a.txt', before_hash: h.hub.blobs.put(Buffer.from('원래')), after_hash: h.hub.blobs.put(Buffer.from('새것')), created_at: 1 });
  const next = (paths) => { sendMessage(h.hub, id, { text: '더 해 줘' }); h.ok(owner, 'delegate', { assignments: [job('화면', paths)] }); h.end(owner); return h.child(owner, '화면'); };
  return { h, id, next, read: () => fs.readFileSync(file, 'utf8') };
}

test('멈추는 중이면 되돌리기 취소를 미루고 까닭과 다시 할 때를 알리며, 끝나면 된다', (t) => {
  const { h, id, next, read } = changed(t);
  const undo = applyUndo(h.hub, { issueId: id });
  assert.equal(read(), '원래');
  const second = next(['src']);
  assert.throws(() => revertUndo(h.hub, undo.id), new RegExp(`실행 중인 배정 #${second} .*끝나거나 멈춘 뒤에 다시 해 주세요`));
  stop(h.hub, second);
  assert.ok(h.live(second), '프로세스는 아직 살아 있다');
  assert.throws(() => revertUndo(h.hub, undo.id), new RegExp(`src/a\\.txt 는 실행 중인 배정 #${second} .*되돌리기를 취소할 수 없습니다\\. .*잠시 뒤에 다시 해 주세요`));
  assert.equal(read(), '원래');
  h.end(second, { code: 1 });
  revertUndo(h.hub, undo.id);
  assert.equal(read(), '새것');
});

test('멈추는 중이면 되돌리기도 미루고, 실행이 사라진 것으로 끝나도 풀린다', (t) => {
  const { h, id, next, read } = changed(t);
  const second = next(['src/a.txt']);
  stop(h.hub, second);
  assert.deepEqual(previewUndo(h.hub, { issueId: id }).items.map((item) => [item.state, item.busyId]), [['busy', second]]);
  assert.throws(() => applyUndo(h.hub, { issueId: id, force: true }), /되돌릴 수 없습니다\. .*잠시 뒤에/, '또 바뀐 파일까지 되돌리겠다고 해도 기다린다');
  assert.equal(read(), '새것');
  h.end(second, { code: null, lost: true });
  assert.deepEqual(applyUndo(h.hub, { issueId: id }).restored, ['src/a.txt']);
});

test('보고만 하고 턴이 아직 끝나지 않은 배정도 끝날 때까지 기다린다', (t) => {
  const { h, id, next } = changed(t);
  const second = next(['src']);
  h.ok(second, 'report', done());
  assert.throws(() => applyUndo(h.hub, { issueId: id }), /실행 중인 배정/);
  h.end(second);
  assert.equal(h.status(second), 'reported');
  assert.deepEqual(applyUndo(h.hub, { issueId: id }).restored, ['src/a.txt']);
});

test('겹치지 않는 경로의 배정이 멈추는 중이면 막지 않는다', (t) => {
  const { h, id, next } = changed(t);
  const second = next(['web']);
  stop(h.hub, second);
  assert.ok(h.live(second));
  assert.deepEqual(applyUndo(h.hub, { issueId: id }).restored, ['src/a.txt']);
});
