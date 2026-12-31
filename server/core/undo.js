// 되돌리기(8장). 파일 하나, 배정 하나(아래 배정 포함), 문제 전체가 바꾼 것만 지금 파일에서 빼고, 되돌리기도 취소할 수 있다. 무엇이 빠지는지는 landed.js 가 셈한다. 커밋과 스테이징은 건드리지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { RuleError, isActive, labelsOf, projectOf } from './states.js';
import { covers, holdersOf } from './paths.js';
import { seatOver } from './seats.js';
import { docOf, docRedo, docUndo, noteDocUndo } from './doc-seats.js';
import { pairOf } from './diff.js';
import { gather, isPlain, landedUndo, ownersOf, startOf } from './landed.js';
import { hashFile } from '../store/blobs.js';
import { countLines } from '../shared/line-diff.js';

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
  const why = original === undefined ? `${entry.path} 는 이 작업이 쓴 글을 다른 작업이나 사용자가 또 고쳐, 이것만 되돌리면 그 내용까지 지워집니다` : null;
  return { ...entry, original, now, busy, why, state: why ? 'stuck' : original === now && !shared ? 'same' : 'ready' };
}

// found: 이 변경만 뺀 결과를 미리 셈한 것(landed.js 의 landedUndo). 앞 내용으로 돌리면 되는 파일에는 없다
function fileEntry(hub, project, entry, found) {
  const now = hashFile(path.join(project.path, entry.path));
  if (entry.lost) return { ...entry, now, state: 'lost' };
  const busy = lockedBy(hub, project.id, entry.path) ?? (entry.landed ? null : closingOver(hub, project, entry.path, { now, expected: entry.expected }));
  if (isPlain(hub, project, entry, now)) return { ...entry, start: entry.original, now, busy, state: now === entry.original ? 'same' : entry.unsure ? 'changed' : 'ready' };
  // 셈하는 동안 바뀌었다. 끝난 일이 켜 둔 프로그램이 계속 쓰는 파일일 수도 있어, 모두 막지 않고 이 파일만 빼고 되돌릴 수 있게 한다
  if (!found || found.now !== now) return { ...entry, original: undefined, now, busy, state: 'stuck', isMoving: true, by: [null], why: `되돌릴 내용을 살피는 동안 바뀐 파일이 있습니다: ${entry.path}. 이 파일을 쓰는 프로그램이 있으면 끄고 다시 해 주세요` };
  const state = found.why ? 'stuck' : found.original === now && !entry.shared ? 'same' : entry.unsure && !entry.landed ? 'changed' : 'ready';
  return { ...entry, ...found, original: found.original, busy, state };
}

// 파일마다 무엇을 할 수 있는지. original 은 되돌린 뒤의 내용(셈할 수 없으면 undefined), start 는 작업 전의 내용이다.
// ready: 이 일의 변경만 빠진다. changed: 함께 돌던 다른 배정이 바꿨을 수도 있어 사용자가 보고 골라야 한다. busy: 기다리면 풀린다. stuck: 겹쳐서 떼어 낼 수 없다
function plan(hub, scope, landed) {
  const project = projectOf(hub, scope.issueId);
  if (!project) throw new RuleError('없는 문제입니다');
  const items = gather(hub, scope).map((entry) => {
    // 여럿이 번갈아 고치는 설명 문서는 적어 둔 조각에서 이 변경만 뺀다
    const { busy = null, why = null, ...item } = docOf(entry.path) && !entry.lost ? docEntry(hub, project, entry) : fileEntry(hub, project, entry, landed.get(entry.path.toLowerCase()));
    if (busy) return { ...item, state: 'busy', busyId: busy.id, why: busyText(hub, entry.path, busy.id, '되돌릴') };
    if (item.state === 'changed') return { ...item, busyId: null, why: `${entry.path} 는 함께 돌던 다른 작업이 바꿨을 수도 있어 누구의 변경인지 확실하지 않습니다. 되돌리면 그쪽의 변경이 빠질 수 있습니다` };
    return { ...item, busyId: null, why };
  });
  const canWhole = (item) => item.state === 'stuck' && !item.landed && !docOf(item.path) && item.start !== undefined && (item.start === null || hub.blobs.has(item.start));
  for (const item of items.filter((one) => one.state === 'stuck')) {
    item.by ??= ownersOf(hub, project, item, { now: item.now }).by;
    if (!item.isMoving) item.why += `. ${item.by.some((id) => id !== null) && !item.isHidden ? '뒤에 고친 작업을 먼저 되돌리거나 ' : ''}이 파일만 직접 고쳐 주세요`;
    const canSkip = items.some((other) => other !== item && (['ready', 'changed'].includes(other.state) || canWhole(other)));
    item.choices = [canWhole(item) && 'whole', canSkip && 'skip'].filter(Boolean);
  }
  return { project, items };
}

// 되돌리면 파일에 생기는 줄과 없어지는 줄의 수. 글이 아니면 null
function countOut(hub, { now, original }) {
  if (original === undefined) return null;
  if (now === original) return { added: 0, removed: 0 };
  const { before, after, why } = pairOf(hub, now, original);
  return why ? null : countLines(before ?? '', after ?? '');
}

// 지금 내용이 창고에 없으면 넣는다. 그사이 바뀌었으면 견줄 수 없는 것으로 보인다
function keepNow(hub, project, item) {
  if (item.now !== null && !hub.blobs.has(item.now)) hub.blobs.put(fs.readFileSync(path.join(project.path, item.path)));
}

// 되돌리기 전에 보일 것. out 은 빠지는 것, stays 는 되돌려도 변경이 남는 주인들, by 는 겹친 주인들, choices 는 겹쳤을 때 고를 수 있는 것이다
export function previewUndo(hub, scope, landed = new Map()) {
  const { project, items } = plan(hub, scope, landed);
  const names = new Map();
  const ownerOf = (id) => {
    if (id === null) return { assignmentId: null, issueId: null, name: null, goal: null }; // 사용자가 직접 고쳤거나 누구인지 모른다
    const { issue_id: issueId, goal } = hub.store.get('assignments', id);
    if (!names.has(issueId)) names.set(issueId, labelsOf(hub, issueId));
    return { assignmentId: id, issueId, name: names.get(issueId).get(id), goal };
  };
  return {
    items: items.map((item) => {
      const isKnown = item.state !== 'lost' && item.original !== undefined;
      if (isKnown) keepNow(hub, project, item);
      const stays = isKnown ? ownersOf(hub, project, item, { now: item.now, result: item.original, start: item.start }).stays : [];
      return { ...item, out: isKnown ? countOut(hub, item) : null, stays: stays.map(ownerOf), by: (item.by ?? []).map(ownerOf), choices: item.choices ?? [] };
    }),
  };
}

const sameFile = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const SIDES = ['out', 'stay', 'whole'];
// 미리 보기에서 파일 하나의 앞뒤 내용. out: 지금 → 되돌린 뒤. stay: 작업 전 → 되돌린 뒤, 곧 남는 남의 변경. whole: 지금 → 작업 전
export async function undoDiff(hub, { path: file, side, ...scope }) {
  if (!SIDES.includes(side)) throw new RuleError(`side 는 ${SIDES.join('·')} 가운데 하나여야 합니다`);
  const only = { ...scope, file: String(file ?? '') };
  const { project, items: [item] } = scope.file && !sameFile(scope.file, only.file) ? { items: [] } : plan(hub, only, await landedUndo(hub, only));
  if (!only.file || !item) throw new RuleError('이 되돌리기에 든 파일이 아닙니다');
  if (item.state === 'lost') return { why: '고치기 전 내용을 보관하지 못해 보일 수 없습니다' };
  if (item.isMoving || (side !== 'whole' && item.original === undefined)) return { why: item.why };
  const start = side === 'out' ? null : docOf(item.path) ? await startOf(hub, project, item) : item.start;
  if (start === undefined || (side === 'whole' && (item.landed || docOf(item.path)))) return { why: `${item.path} 의 작업 전 내용을 알 수 없어 보일 수 없습니다` };
  keepNow(hub, project, item);
  const { why, ...pair } = pairOf(hub, side === 'stay' ? start : item.now, side === 'whole' ? start : item.original);
  return why ? { why } : pair;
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

// 뒤에 고친 것까지 통째로 돌리면 그 변경들도 파일에서 사라진다. 함께 되돌린 것으로 적어야, 나중에 그쪽을 되돌릴 때 이 일의 변경이 되살아나지 않고 취소하면 모두 돌아온다
const laterRows = (hub, projectId, item) => hub.store.all('SELECT s.id, s.issue_id FROM snapshots s JOIN issues i ON i.id = s.issue_id WHERE i.project_id = ? AND lower(s.path) = lower(?) AND s.id > ? AND s.undo_id IS NULL', projectId, item.path, item.rows[0]);

// 겹친 파일이 남았으면 까닭과 고를 길을 알린다
function refuseStuck(items) {
  const ways = [
    items.every((item) => item.choices.includes('skip')) && '이 파일만 빼고 나머지를 되돌리기',
    items.every((item) => item.choices.includes('whole')) && '뒤에 고친 것까지 함께 작업 전으로 되돌리기',
  ].filter(Boolean);
  throw new RuleError(`${items.map((item) => item.why).join('. ')}. 아무 파일도 바꾸지 않았습니다${ways.length ? `. 되돌리기 창에서 고를 수 있는 길: ${ways.join(', ')}` : ''}`);
}

// force: 함께 돌던 다른 배정이 바꿨을 수도 있는 파일도 되돌린다. whole: 겹친 파일을 뒤에 고친 것까지 통째로 작업 전으로 { 경로: 미리 보기에서 본 now }. skip: 그대로 둘 파일들. 모두 사용자가 미리 보기에서 고른 것이다
export function applyUndo(hub, { force = false, whole = {}, skip = [], ...scope }, landed = new Map()) {
  if (!Array.isArray(skip) || !whole || typeof whole !== 'object' || Array.isArray(whole)) throw new RuleError('whole 은 { 경로: 본 내용 }, skip 은 [경로] 여야 합니다');
  const { project, items: all } = plan(hub, scope, landed);
  if (!all.length) throw new RuleError('되돌릴 변경이 없습니다');
  const unknown = [...skip, ...Object.keys(whole)].find((file) => !all.some((item) => sameFile(item.path, file)));
  if (unknown !== undefined) throw new RuleError(`이 되돌리기에 든 파일이 아닙니다: ${unknown}. 다시 확인해 주세요`);
  const items = all.filter((item) => !skip.some((file) => sameFile(item.path, file)));
  if (!items.length) throw new RuleError('파일을 모두 빼서 되돌릴 것이 없습니다');
  const busy = items.find((item) => item.state === 'busy');
  if (busy) throw new RuleError(busy.why);
  const seen = new Map(Object.entries(whole).map(([file, now]) => [file.toLowerCase(), now]));
  const again = items.filter((item) => seen.has(item.path.toLowerCase()) && seen.get(item.path.toLowerCase()) !== item.now);
  if (again.length) throw new RuleError(`미리 보기에서 본 뒤에 또 바뀐 파일이 있습니다: ${again.map((item) => item.path).join(', ')}. 아무 파일도 바꾸지 않았습니다. 다시 확인해 주세요`);
  const stuck = items.filter((item) => item.state === 'stuck');
  const wholes = stuck.filter((item) => seen.has(item.path.toLowerCase()) && item.choices.includes('whole'));
  if (stuck.length > wholes.length) refuseStuck(stuck.filter((item) => !wholes.includes(item)));
  const changed = items.filter((item) => item.state === 'changed');
  if (changed.length && !force) throw new RuleError(`함께 돌던 다른 배정이 바꿨을 수도 있는 파일이 있습니다: ${changed.map((item) => item.path).join(', ')}`);
  const root = project.path;
  const targets = items.filter((item) => ['ready', 'changed', 'stuck'].includes(item.state));
  // 지금 내용도 먼저 보관해야 되돌리기를 취소할 수 있다
  const done = targets.map((item) => ({ path: item.path, from: item.now === null ? null : hub.blobs.put(fs.readFileSync(path.join(root, item.path))), to: item.state === 'stuck' ? item.start : item.original }));
  putAll(hub, root, done, 'to');
  return hub.store.tx(() => {
    const undoId = hub.store.insert('undos', { issue_id: scope.issueId, scope, items: done, created_at: hub.now() });
    for (const item of items) if (item.state !== 'lost') for (const row of item.rows) hub.store.update('snapshots', row, { undo_id: undoId });
    const later = wholes.flatMap((item) => laterRows(hub, project.id, item));
    for (const row of later) hub.store.update('snapshots', row.id, { undo_id: undoId });
    noteDocUndo(hub, project.id, scope.issueId, undoId, done.map((item) => ({ path: item.path, before: item.from, after: item.to })), 'hide');
    for (const id of new Set([scope.issueId, ...later.map((row) => row.issue_id)])) hub.touch(id);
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
    const issues = hub.store.all('SELECT DISTINCT issue_id AS id FROM snapshots WHERE undo_id = ?', undoId);
    hub.store.update('undos', undoId, { reverted_at: hub.now() });
    hub.store.run('UPDATE snapshots SET undo_id = NULL WHERE undo_id = ?', undoId);
    noteDocUndo(hub, project.id, undo.issue_id, undoId, redo.map((item) => ({ path: item.path, before: item.to, after: item.from })), 'show');
    for (const id of new Set([undo.issue_id, ...issues.map((issue) => issue.id)])) hub.touch(id);
  });
}
