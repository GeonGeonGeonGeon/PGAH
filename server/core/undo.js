// 되돌리기(8장). 파일 하나, 배정 하나(아래 배정 포함), 문제 전체를 작업 전으로 돌리고, 되돌리기도 취소할 수 있다. 커밋과 스테이징은 건드리지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { RuleError, descendantsOf, isActive, projectOf } from './states.js';
import { covers, holdersOf } from './paths.js';
import { seatOver } from './seats.js';
import { docOf, docRedo, docUndo, noteDocUndo } from './doc-seats.js';
import { hashFile } from '../store/blobs.js';

// 대상 변경을 파일마다 묶는다. 처음 바뀌기 전 내용이 원본이고, 마지막에 바뀐 내용이 지금 있어야 할 내용이다.
// landed 는 사본에서 합쳐 넣은 변경이 든 파일이다. 사이에 남의 변경이 끼어 있을 수 있어 이어진 것끼리 묶은 steps 를 하나씩 뺀다(landed.js).
// shared 면 원본도 함께 고친 파일이다. 똑같이 고쳐 뺄 것이 없어도 되돌린 것으로 적어야, 앞의 작업까지 되돌린 뒤 이것만 되살리는 것을 막는다
export function gather(hub, { issueId, assignmentId, file }) {
  const ids = assignmentId ? [assignmentId, ...descendantsOf(hub, assignmentId).map((item) => item.id)] : null;
  const rows = hub.store.all('SELECT * FROM snapshots WHERE issue_id = ? AND undo_id IS NULL ORDER BY id', issueId)
    .filter((row) => (!ids || ids.includes(row.assignment_id)) && (!file || row.path.toLowerCase() === file.toLowerCase()));
  const within = (id) => (ids ? ids.includes(id) : hub.store.get('assignments', id).issue_id === issueId);
  const files = new Map();
  for (const row of rows) {
    const key = row.path.toLowerCase();
    const entry = files.get(key) ?? { path: row.path, original: row.before_hash, rows: [], lost: false, unsure: false, landed: false, shared: false, steps: [] };
    entry.rows.push(row.id);
    entry.landed ||= row.copy_id !== null;
    entry.shared ||= Boolean(row.own);
    const last = entry.steps.at(-1);
    if (last && last.after === row.before_hash) last.after = row.after_hash; else entry.steps.push({ before: row.before_hash, after: row.after_hash });
    entry.expected = row.after_hash;
    entry.unsure ||= Boolean(row.unsure?.some((id) => !within(id))); // 함께 되돌리는 배정끼리 헷갈린 것은 괜찮다
    entry.lost ||= Boolean(row.lost) || (row.before_hash !== null && entry.original === row.before_hash && !hub.blobs.has(row.before_hash))
      || (row.copy_id !== null && [row.before_hash, row.after_hash].some((hash) => hash !== null && !hub.blobs.has(hash)));
    files.set(key, entry);
  }
  return [...files.values()];
}

// 멈추라고 한 배정도 프로세스가 끝날 때까지는 되돌린 파일을 다시 고칠 수 있다. 차례를 기다리는 배정도 고치다 만 파일은 쥐고 있다
const lockedBy = (hub, projectId, file) => holdersOf(hub, projectId).find((assignment) => covers(assignment.paths, file)) ?? seatOver(hub, projectId, file);
// 멈춘 AI 의 스크립트는 맡은 경로 밖도 고친다. 지금 내용이 기록과 다르고 그 배정이 시작한 뒤에 바뀌었으면, 꺼질 때까지는 아직 고치는 중일 수 있다.
// 기록과 같은 파일은 상관없는 것으로 보아 막지 않는다. 언제 없어졌는지는 알 수 없으므로 없어진 파일은 막는다
function closingOver(hub, project, file, { now, expected }) {
  if (now === expected) return null;
  const closing = holdersOf(hub, project.id).filter((assignment) => !isActive(assignment));
  if (!closing.length) return null;
  const at = fs.statSync(path.join(project.path, file), { throwIfNoEntry: false })?.mtimeMs ?? null;
  return closing.find((assignment) => at === null || at >= assignment.started_at) ?? null;
}
// 왜 안 되는지와 언제 다시 하면 되는지. 멈춘 사용자는 이미 꺼진 줄 알므로 아직 꺼지는 중이라고 알린다
function busyText(hub, file, id, what) {
  const by = hub.store.get('assignments', id);
  const when = isActive(by) ? '그 일이 끝나거나 멈춘 뒤에' : by.status === 'cancelled' ? '멈춘 AI 가 아직 꺼지는 중이라 파일을 또 바꿀 수 있습니다. 저절로 꺼지니 잠시 뒤에' : '그 일을 마무리하는 중이니 잠시 뒤에';
  return `${file} 는 실행 중인 배정 #${id} 이 고칠 수 있어 지금은 ${what} 수 없습니다. ${when} 다시 해 주세요`;
}

function docEntry(hub, project, entry) {
  const { now, busy, original, shared } = docUndo(hub, project.id, entry.path, entry.rows);
  const tangled = original === undefined;
  const state = busy || tangled ? 'busy' : original === now && !shared ? 'same' : 'ready';
  return { ...entry, original: original ?? null, now, state, busyId: busy?.id ?? null, why: busy ? busyText(hub, entry.path, busy.id, '되돌릴') : tangled ? `${entry.path} 는 이 작업이 쓴 글을 다른 작업이나 사용자가 또 고쳐, 이것만 되돌리면 그 내용까지 지워집니다. 뒤에 고친 작업을 먼저 되돌리거나 이 파일만 직접 고쳐 주세요. 다른 파일은 하나씩 되돌릴 수 있습니다` : null };
}

function landedEntry(hub, project, entry, now, found) {
  if (!found || found.now !== now) throw new RuleError(`되돌릴 내용을 살피는 동안 바뀐 파일이 있습니다: ${entry.path}. 다시 해 주세요`);
  const busy = lockedBy(hub, project.id, entry.path);
  const state = busy || found.why ? 'busy' : found.original === now && !entry.shared ? 'same' : 'ready';
  return { ...entry, original: found.original ?? null, now, state, busyId: busy?.id ?? null, why: busy ? busyText(hub, entry.path, busy.id, '되돌릴') : found.why ?? null };
}

// landed: 합쳐 넣은 변경만 뺀 결과를 미리 셈한 것(landed.js 의 landedUndo)
export function previewUndo(hub, scope, landed = new Map()) {
  const project = projectOf(hub, scope.issueId);
  if (!project) throw new RuleError('없는 문제입니다');
  const items = gather(hub, scope).map((entry) => {
    // 여럿이 번갈아 고치는 설명 문서는 처음 내용으로 돌리지 않고, 이 변경만 지금 내용에서 뺀다
    if (docOf(entry.path) && !entry.lost) return docEntry(hub, project, entry);
    const now = hashFile(path.join(project.path, entry.path));
    if (entry.landed && !entry.lost) return landedEntry(hub, project, entry, now, landed.get(entry.path.toLowerCase()));
    const busy = lockedBy(hub, project.id, entry.path) ?? closingOver(hub, project, entry.path, { now, expected: entry.expected });
    const state = entry.lost ? 'lost' : busy ? 'busy' : now === entry.original ? 'same' : now === entry.expected && !entry.unsure ? 'ready' : 'changed'; // 다른 배정이 바꿨을 수도 있는 파일도 사용자가 보고 골라야 되돌린다
    return { ...entry, now, state, busyId: busy?.id ?? null, why: state === 'busy' ? busyText(hub, entry.path, busy.id, '되돌릴') : null };
  });
  return { items };
}

function put(hub, root, file, hash) {
  const target = path.join(root, file);
  if (hash === null) { fs.rmSync(target, { force: true }); return; }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, hub.blobs.read(hash));
}

// 여러 파일을 한꺼번에 바꾼다. 다른 프로그램이 쥔 파일에서 막히면 앞서 바꾼 것을 돌려놓는다. 반만 바뀐 채로는 기록이 남지 않아 취소할 수 없다
function putAll(hub, root, items, side) {
  for (const [index, item] of items.entries()) {
    try { put(hub, root, item.path, item[side]); } catch (error) {
      for (const done of items.slice(0, index + 1)) { try { put(hub, root, done.path, done[side === 'to' ? 'from' : 'to']); } catch { /* 막힌 그 파일은 그대로다 */ } }
      throw new RuleError(`${item.path} 를 바꿀 수 없어 아무것도 바꾸지 않았습니다. 이 파일을 쓰는 프로그램을 닫고 다시 해 주세요(${error.code ?? error.message})`);
    }
  }
}

// force: 보관한 뒤 다른 곳에서 또 바뀐 파일도 되돌린다(사용자가 알림을 보고 고른 경우)
export function applyUndo(hub, { force = false, ...scope }, landed) {
  const { items } = previewUndo(hub, scope, landed);
  if (!items.length) throw new RuleError('되돌릴 변경이 없습니다');
  const busy = items.find((item) => item.state === 'busy');
  if (busy) throw new RuleError(busy.why);
  const changed = items.filter((item) => item.state === 'changed');
  if (changed.length && !force) {
    const [unsure, again] = [changed.filter((item) => item.now === item.expected), changed.filter((item) => item.now !== item.expected)].map((list) => list.map((item) => item.path).join(', '));
    throw new RuleError([again && `보관한 뒤 다른 곳에서 또 바뀐 파일이 있습니다: ${again}`, unsure && `함께 돌던 다른 배정이 바꿨을 수도 있는 파일이 있습니다: ${unsure}`].filter(Boolean).join('. '));
  }
  const root = projectOf(hub, scope.issueId).path;
  const targets = items.filter((item) => item.state === 'ready' || item.state === 'changed');
  // 지금 내용도 먼저 보관해야 되돌리기를 취소할 수 있다
  const done = targets.map((item) => ({ path: item.path, from: item.now === null ? null : hub.blobs.put(fs.readFileSync(path.join(root, item.path))), to: item.original }));
  putAll(hub, root, done, 'to');
  return hub.store.tx(() => {
    const undoId = hub.store.insert('undos', { issue_id: scope.issueId, scope, items: done, created_at: hub.now() });
    for (const item of items) if (item.state !== 'lost') for (const row of item.rows) hub.store.update('snapshots', row, { undo_id: undoId });
    noteDocUndo(hub, projectOf(hub, scope.issueId).id, scope.issueId, undoId, done.map((item) => ({ path: item.path, before: item.from, after: item.to })), 'hide');
    hub.touch(scope.issueId);
    return { id: undoId, restored: done.map((item) => item.path), lost: items.filter((item) => item.state === 'lost').map((item) => item.path) };
  });
}

export function revertUndo(hub, undoId) {
  const undo = hub.store.get('undos', undoId);
  if (!undo || undo.reverted_at) throw new RuleError('취소할 수 없는 되돌리기입니다');
  const project = projectOf(hub, undo.issue_id);
  const redo = undo.items.map((item) => {
    const doc = docOf(item.path) ? docRedo(hub, project.id, undoId, item) : null;
    const now = doc ? null : hashFile(path.join(project.path, item.path));
    const busy = doc ? doc.busy : lockedBy(hub, project.id, item.path) ?? closingOver(hub, project, item.path, { now, expected: item.to });
    if (busy) throw new RuleError(busyText(hub, item.path, busy.id, '되돌리기를 취소할'));
    if (doc) {
      if (doc.from === undefined) throw new RuleError(`되돌린 뒤 또 바뀐 파일이 있습니다: ${item.path}`);
      return { path: item.path, from: doc.from, to: doc.now };
    }
    if (now !== item.to) throw new RuleError(`되돌린 뒤 또 바뀐 파일이 있습니다: ${item.path}`);
    return item;
  });
  const missing = undo.items.find((item) => item.from !== null && !hub.blobs.has(item.from));
  if (missing) throw new RuleError(`보관본을 정리해 취소할 수 없습니다: ${missing.path}`);
  putAll(hub, project.path, redo, 'from');
  hub.store.tx(() => {
    hub.store.update('undos', undoId, { reverted_at: hub.now() });
    hub.store.run('UPDATE snapshots SET undo_id = NULL WHERE undo_id = ?', undoId);
    noteDocUndo(hub, project.id, undo.issue_id, undoId, redo.map((item) => ({ path: item.path, before: item.to, after: item.from })), 'show');
    hub.touch(undo.issue_id);
  });
}
