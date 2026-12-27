// 5단계: 닫은 지 30일 지난 문제의 첨부와 보관본 정리. 진짜 파일로 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { makeHub, job, done } from './helpers.js';
import { complete, createIssue, sendMessage } from '../server/core/control.js';
import { cleanUp, cleanupView } from '../server/core/cleanup.js';
import { changesView, fileDiff } from '../server/core/diff.js';
import { applyUndo, previewUndo, revertUndo } from '../server/core/undo.js';
import { issueView } from '../server/core/view.js';
import { Attachments } from '../server/files/attachments.js';
import { Blobs } from '../server/store/blobs.js';

const DAY = 86_400_000;

function makeDisk(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 정리 시험 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const folder = path.join(base, '저장소');
  fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
  const h = makeHub({}, { folder });
  const at = (...parts) => path.join(base, 'data', ...parts);
  h.hub.blobs = new Blobs(at('snapshots', 'blobs'));
  h.hub.attachments = new Attachments(at('attachments'));
  h.runner.dir = (id) => at('runs', String(id));
  h.runner.outputDir = (id) => at('outputs', String(id));
  h.agent('화면');
  const count = (...parts) => { try { return fs.readdirSync(at(...parts), { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).length; } catch { return 0; } };
  // 담당이 파일 하나를 고치고 완료한 문제. 실행마다 폴더도 만든다
  async function finished(text, { before, after, file = 'src/a.js', attach = null }) {
    const files = attach ? [{ hash: (await h.hub.attachments.save(Readable.from([Buffer.from(attach)]), '화면.png')).hash, name: '화면.png' }] : [];
    const id = createIssue(h.hub, { projectId: h.project, text, files });
    const root = h.store.one('SELECT id FROM assignments WHERE issue_id = ? AND parent_id IS NULL', id).id;
    h.card(root, 'L1');
    h.ok(root, 'delegate', { assignments: [job('화면')] });
    h.end(root);
    const lead = h.child(root, '화면');
    fs.writeFileSync(path.join(folder, file), after);
    h.ok(lead, 'report', done('고침', { changedFiles: [file] }));
    h.end(lead, { changes: [{ path: file, before: h.hub.blobs.put(Buffer.from(before)), after: h.hub.blobs.put(Buffer.from(after)), touched: true }] });
    h.ok(root, 'accept', { id: lead });
    h.ok(root, 'report', { result: 'done', summary: '끝', commitMessage: '고침' });
    h.end(root);
    complete(h.hub, id);
    for (const run of h.store.all('SELECT id FROM runs WHERE issue_id = ?', id)) { fs.mkdirSync(h.runner.dir(run.id), { recursive: true }); fs.writeFileSync(path.join(h.runner.dir(run.id), 'out.jsonl'), 'x'); }
    return id;
  }
  return { h, folder, at, count, finished };
}

test('같은 첨부를 두 번 넣어도 한 벌이고, 30일이 지나야 정리 대상이 되며, 다른 문제가 쓰는 것은 남는다', async (t) => {
  const { h, count, at, finished } = makeDisk(t);
  const old = await finished('버튼 색', { before: '가', after: '나', attach: '함께 쓰는 그림' });
  const lone = await finished('글자 크기', { before: '나', after: '다', attach: '혼자 쓰는 그림' });
  assert.equal(count('attachments'), 2);
  h.advance(20 * DAY);
  const fresh = await finished('줄 간격', { before: '다', after: '라', attach: '함께 쓰는 그림' });
  assert.equal(count('attachments'), 2, '같은 그림은 한 벌이다');
  assert.equal(h.store.all('SELECT DISTINCT hash FROM attachments').length, 2);
  assert.deepEqual([cleanupView(h.hub).issues, cleanupView(h.hub).bytes], [[], 0]);

  h.advance(11 * DAY);
  fs.mkdirSync(at('snapshots', 'git', String(h.project)), { recursive: true });
  fs.writeFileSync(at('snapshots', 'git', String(h.project), 'index'), 'git');
  const view = cleanupView(h.hub);
  assert.deepEqual(view.issues.map((issue) => issue.id), [old, lone]);
  assert.ok(view.bytes > 0);
  assert.equal(view.bytes, view.issues.reduce((sum, issue) => sum + issue.bytes, 0));
  assert.equal(count('snapshots', 'blobs'), 4, '보여 주기만 하고 지우지 않는다');

  const runs = h.store.all('SELECT id FROM runs WHERE issue_id = ?', fresh).length;
  assert.deepEqual(cleanUp(h.hub, view.issues.map((issue) => issue.id)), { bytes: view.bytes });
  assert.equal(count('attachments'), 1, '새 문제도 쓰는 그림은 남는다');
  assert.equal(count('snapshots', 'blobs'), 2, "'다' 와 '라' 만 남는다");
  assert.equal(count('snapshots', 'git'), 0);
  assert.equal(count('runs'), runs);
  assert.deepEqual(cleanupView(h.hub).issues, [], '정리한 문제는 다시 나오지 않는다');

  assert.deepEqual(issueView(h.hub, old).messages[0].files.map((file) => file.gone), [false]);
  assert.deepEqual(issueView(h.hub, lone).messages[0].files.map((file) => file.gone), [true]);
  assert.equal(changesView(h.hub, old).files[0].state, 'gone');
  assert.match(fileDiff(h.hub, old, 'src/a.js').why, /보관본을 정리/);
  assert.equal(previewUndo(h.hub, { issueId: old }).items[0].state, 'lost', '없는 보관본으로 되돌리지 않는다');
  assert.equal(applyUndo(h.hub, { issueId: fresh }).restored[0], 'src/a.js', '남은 문제는 그대로 되돌릴 수 있다');
});

test('되돌리기를 취소할 때 쓰는 보관본도 정리하고, 일이 도는 동안에는 지우지 않는다', async (t) => {
  const { h, folder, count, finished } = makeDisk(t);
  const id = await finished('버튼 색', { before: '가', after: '나' });
  const { id: undo } = applyUndo(h.hub, { issueId: id });
  assert.equal(fs.readFileSync(path.join(folder, 'src/a.js'), 'utf8'), '가');
  h.advance(31 * DAY);
  const other = createIssue(h.hub, { projectId: h.project, text: '다른 일' });
  assert.equal(cleanupView(h.hub).busy, true);
  assert.throws(() => cleanUp(h.hub, [id]), /도는 동안에는/);
  assert.equal(count('snapshots', 'blobs'), 2);
  const root = h.store.one('SELECT id FROM assignments WHERE issue_id = ?', other).id;
  h.card(root, 'L0'); h.ok(root, 'report', { result: 'done', summary: '답' }); h.end(root);

  assert.throws(() => cleanUp(h.hub, []), /정리할 문제가 없습니다/);
  assert.deepEqual(cleanUp(h.hub, [other]), { bytes: 0 }, '오래되지 않은 문제는 번호를 줘도 지우지 않는다');
  cleanUp(h.hub, [id]);
  assert.equal(count('snapshots', 'blobs'), 0);
  assert.throws(() => revertUndo(h.hub, undo), /정리해 취소할 수 없습니다/);
  assert.equal(fs.readFileSync(path.join(folder, 'src/a.js'), 'utf8'), '가', '프로젝트 파일은 건드리지 않는다');
});

test('다시 연 문제는 정리하지 않는다', async (t) => {
  const { h, count, finished } = makeDisk(t);
  const id = await finished('버튼 색', { before: '가', after: '나' });
  h.advance(31 * DAY);
  sendMessage(h.hub, id, { text: '하나 더' });
  h.end(h.store.one('SELECT id FROM assignments WHERE issue_id = ? AND parent_id IS NULL', id).id);
  h.store.run("UPDATE runs SET status = 'ended'");
  assert.deepEqual(cleanUp(h.hub, [id]), { bytes: 0 });
  assert.equal(count('snapshots', 'blobs'), 2);
});
