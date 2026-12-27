// 되돌리기(8장). 파일 하나, 배정 하나(아래 배정 포함), 문제 전체를 작업 전으로 돌리고, 되돌리기도 취소할 수 있다. 커밋과 스테이징은 건드리지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { LOCKING, RuleError, descendantsOf, projectOf } from './states.js';
import { covers } from './paths.js';
import { hashFile } from '../store/blobs.js';

// 대상 변경을 파일마다 묶는다. 처음 바뀌기 전 내용이 원본이고, 마지막에 바뀐 내용이 지금 있어야 할 내용이다
function gather(hub, { issueId, assignmentId, file }) {
  const ids = assignmentId ? [assignmentId, ...descendantsOf(hub, assignmentId).map((item) => item.id)] : null;
  const rows = hub.store.all('SELECT * FROM snapshots WHERE issue_id = ? AND undo_id IS NULL ORDER BY id', issueId)
    .filter((row) => (!ids || ids.includes(row.assignment_id)) && (!file || row.path.toLowerCase() === file.toLowerCase()));
  const files = new Map();
  for (const row of rows) {
    const key = row.path.toLowerCase();
    const entry = files.get(key) ?? { path: row.path, original: row.before_hash, rows: [], lost: false };
    entry.rows.push(row.id);
    entry.expected = row.after_hash;
    entry.lost ||= Boolean(row.lost) || (row.before_hash !== null && entry.original === row.before_hash && !hub.blobs.has(row.before_hash));
    files.set(key, entry);
  }
  return [...files.values()];
}

function lockedBy(hub, projectId, file) {
  return hub.store.all(`SELECT a.* FROM assignments a JOIN issues i ON i.id = a.issue_id WHERE i.project_id = ? AND a.read_only = 0 AND a.status IN (${LOCKING.map((status) => `'${status}'`).join(',')})`, projectId)
    .find((assignment) => covers(assignment.paths, file));
}

export function previewUndo(hub, scope) {
  const project = projectOf(hub, scope.issueId);
  if (!project) throw new RuleError('없는 문제입니다');
  const items = gather(hub, scope).map((entry) => {
    const now = hashFile(path.join(project.path, entry.path));
    const busy = lockedBy(hub, project.id, entry.path);
    const state = entry.lost ? 'lost' : busy ? 'busy' : now === entry.original ? 'same' : now === entry.expected ? 'ready' : 'changed';
    return { ...entry, now, state, busyId: busy?.id ?? null };
  });
  return { items };
}

function put(hub, root, file, hash) {
  const target = path.join(root, file);
  if (hash === null) { fs.rmSync(target, { force: true }); return; }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, hub.blobs.read(hash));
}

// force: 보관한 뒤 다른 곳에서 또 바뀐 파일도 되돌린다(사용자가 알림을 보고 고른 경우)
export function applyUndo(hub, { force = false, ...scope }) {
  const { items } = previewUndo(hub, scope);
  if (!items.length) throw new RuleError('되돌릴 변경이 없습니다');
  const busy = items.find((item) => item.state === 'busy');
  if (busy) throw new RuleError(`${busy.path} 는 실행 중인 배정 #${busy.busyId} 이 고칠 수 있어 되돌릴 수 없습니다`);
  const changed = items.filter((item) => item.state === 'changed');
  if (changed.length && !force) throw new RuleError(`보관한 뒤 다른 곳에서 또 바뀐 파일이 있습니다: ${changed.map((item) => item.path).join(', ')}`);
  const root = projectOf(hub, scope.issueId).path;
  const targets = items.filter((item) => item.state === 'ready' || item.state === 'changed');
  // 지금 내용도 먼저 보관해야 되돌리기를 취소할 수 있다
  const done = targets.map((item) => ({ path: item.path, from: item.now === null ? null : hub.blobs.put(fs.readFileSync(path.join(root, item.path))), to: item.original }));
  for (const item of done) put(hub, root, item.path, item.to);
  return hub.store.tx(() => {
    const undoId = hub.store.insert('undos', { issue_id: scope.issueId, scope, items: done, created_at: hub.now() });
    for (const item of items) if (item.state !== 'lost') for (const row of item.rows) hub.store.update('snapshots', row, { undo_id: undoId });
    hub.touch(scope.issueId);
    return { id: undoId, restored: done.map((item) => item.path), lost: items.filter((item) => item.state === 'lost').map((item) => item.path) };
  });
}

export function revertUndo(hub, undoId) {
  const undo = hub.store.get('undos', undoId);
  if (!undo || undo.reverted_at) throw new RuleError('취소할 수 없는 되돌리기입니다');
  const project = projectOf(hub, undo.issue_id);
  for (const item of undo.items) {
    if (lockedBy(hub, project.id, item.path)) throw new RuleError(`${item.path} 는 실행 중인 배정이 고칠 수 있어 지금은 취소할 수 없습니다`);
    if (hashFile(path.join(project.path, item.path)) !== item.to) throw new RuleError(`되돌린 뒤 또 바뀐 파일이 있습니다: ${item.path}`);
  }
  const missing = undo.items.find((item) => item.from !== null && !hub.blobs.has(item.from));
  if (missing) throw new RuleError(`보관본을 정리해 취소할 수 없습니다: ${missing.path}`);
  for (const item of undo.items) put(hub, project.path, item.path, item.from);
  hub.store.tx(() => {
    hub.store.update('undos', undoId, { reverted_at: hub.now() });
    hub.store.run('UPDATE snapshots SET undo_id = NULL WHERE undo_id = ?', undoId);
    hub.touch(undo.issue_id);
  });
}
