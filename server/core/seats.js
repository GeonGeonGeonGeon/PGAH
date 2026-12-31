// 파일 자리. 배정은 파일을 고치기 직전에 훅을 거쳐 그 파일의 자리를 받고, 배정이 끝나면 놓는다.
// 맡은 폴더가 겹쳐도 함께 돌고, 같은 파일만 먼저 받은 배정이 끝난 뒤에 고친다. 설명 문서 둘만은 고친 직후 놓는다(doc-seats.js). area 는 함께 일하는 폴더의 번호라, 저마다 제 사본에서 일하는 배정은 서로 막지 않는다(areas.js). 자리는 DB 에 있어 서버가 꺼졌다 켜져도 남는다.
import { LOCKING, ancestorIds, descendantsOf, isActive } from './states.js';
import { areaOf, copyIdOf, projectIdOf, seatArea, tableOf } from './areas.js';
import { covers, overlaps } from './paths.js';
import { pending, post } from './inbox.js';
import { docEditors, docExists, docHolder, docOf, docsIn, leaveDocs, sweepDocs, takeDoc } from './doc-seats.js';
import { ANY, actorsAt, groupsSince } from './works.js';
import { sweepingIds } from './sweeps.js';

const quoted = (list) => list.map((item) => `'${item}'`).join(',');
export const LIVE = "EXISTS (SELECT 1 FROM runs r WHERE r.assignment_id = a.id AND r.status IN ('starting', 'running'))";
const MAX_BESIDE = 12;
const cut = (text, size) => { const flat = String(text).replace(/\s+/g, ' ').trim(); return flat.length > size ? `${flat.slice(0, size)}…` : flat; };

export const heldIn = (hub, area) => hub.store.all('SELECT * FROM seats WHERE project_id = ? AND copy_id IS ? AND released_at IS NULL ORDER BY id', projectIdOf(hub, area), copyIdOf(area));
export const waitsOf = (hub, id) => hub.store.all('SELECT path FROM seat_waits WHERE assignment_id = ? ORDER BY path', id).map((item) => item.path);
const dropWaits = (hub, id) => hub.store.run('DELETE FROM seat_waits WHERE assignment_id = ?', id);

// 이 파일들을 쥔 다른 배정의 자리. 위의 담당이 쥔 것은 나눠 준 일이므로 작업자를 막지 않는다. 그동안 담당은 그 경로를 고치지 못한다(paths.js 의 lockedByChildren)
export function blockersOf(hub, assignment, files, held, free = new Set([assignment.id, ...ancestorIds(hub, assignment)])) {
  return files.flatMap((file) => {
    if (docOf(file)) { const by = docHolder(hub, areaOf(hub, assignment), file); return by && by !== assignment.id ? [{ file, by }] : []; }
    return held.filter((seat) => !free.has(seat.assignment_id) && overlaps([seat.path], [file])).map((seat) => ({ file, by: seat.assignment_id }));
  });
}

// 설명 문서는 고치는 순간에만 쥐므로 여기서 주지 않는다
export function give(hub, assignment, area, files, held, more = {}) {
  for (const file of files) {
    if (docOf(file) || covers(held.filter((seat) => seat.assignment_id === assignment.id).map((seat) => seat.path), file)) continue;
    held.push(hub.store.get('seats', hub.store.insert('seats', { project_id: projectIdOf(hub, area), copy_id: copyIdOf(area), assignment_id: assignment.id, path: file, created_at: hub.now(), ...more })));
  }
}

// 옆 배정이 아직 도는 스크립트로 방금 바꾼 파일은 자리가 없어도 그쪽의 것이다. 고치려는 쪽이 앞지르지 않게 먼저 그쪽에 준다. seen 은 훅이 본 지금 파일 { 파일: { hash, at } }
function yieldScripted(hub, me, area, files, seen, held) {
  for (const file of files) {
    const at = seen[file]?.at;
    if (docOf(file) || at == null || held.some((seat) => covers([seat.path], file))) continue;
    const actors = actorsAt(groupsSince(hub, area, at), at);
    const family = new Set([me.id, ...ancestorIds(hub, me), ...descendantsOf(hub, me.id).map((item) => item.id)]);
    const others = actors.filter((item) => !family.has(item.id) && item.rank === ANY && hub.store.one(`SELECT 1 AS x FROM assignments a WHERE a.id = ? AND ${LIVE}`, item.id)).sort((a, b) => (a.until - a.since) - (b.until - b.since));
    if (!others.length || actors.some((item) => item.id === me.id && item.rank === ANY)) continue;
    if (hub.store.all('SELECT path FROM seats WHERE project_id = ? AND copy_id IS ? AND created_at <= ? AND released_at >= ?', projectIdOf(hub, area), copyIdOf(area), at, at).some((seat) => covers([seat.path], file))) continue; // 이미 끝난 배정이 고친 것이다
    give(hub, hub.store.get('assignments', others[0].id), area, [file], held, { unsure: others.length > 1 ? others.slice(1).map((item) => item.id) : null });
  }
}

// ── 서로 기다리기 ── 누가 누구의 끝을 기다리는지: 막힌 파일을 쥔 배정, 그리고 끝나지 않은 하위 배정
function reachFrom(hub, area) {
  const [projectId, copyId] = [projectIdOf(hub, area), copyIdOf(area)];
  const held = heldIn(hub, area);
  const needs = new Map();
  const add = (from, to) => needs.set(from, [...needs.get(from) ?? [], to]);
  for (const child of hub.store.all(`SELECT a.id, a.parent_id FROM assignments a JOIN assignments p ON p.id = a.parent_id JOIN issues i ON i.id = a.issue_id
    WHERE i.project_id = ? AND a.copy_id IS ? AND p.role = 'lead' AND a.status IN (${quoted([...LOCKING, 'queued', 'returned'])})`, projectId, copyId)) add(child.parent_id, child.id);
  for (const waiting of hub.store.all('SELECT DISTINCT a.* FROM assignments a JOIN seat_waits w ON w.assignment_id = a.id JOIN issues i ON i.id = a.issue_id WHERE i.project_id = ? AND a.copy_id IS ?', projectId, copyId)) {
    for (const { by } of blockersOf(hub, waiting, waitsOf(hub, waiting.id).filter((file) => !docOf(file)), held)) add(waiting.id, by); // 문서는 곧 놓으므로 서로 물리지 않는다
  }
  return (id) => {
    const seen = new Set();
    const left = [...needs.get(id) ?? []];
    while (left.length) { const next = left.pop(); if (!seen.has(next)) { seen.add(next); left.push(...needs.get(next) ?? []); } }
    return seen;
  };
}

// 턴을 끝내고 자리만 기다리는 배정인가. 전할 것이 있으면 그것부터 하러 깨어난다
const sleeping = (hub, assignment) => assignment.status === 'queued' && waitsOf(hub, assignment.id).length > 0 && !pending(hub, assignment.id).length;

// 서로 물려 있고, 그 가운데 물러날 차례인가. 아직 움직일 수 있는 배정이 끼어 있으면 저절로 풀릴 수 있어 두고 보고, 모두 멈췄으면 가장 늦게 생긴 하나만 물러난다
function mustYield(hub, assignment, area) {
  const reach = reachFrom(hub, area);
  const loop = [...reach(assignment.id)].filter((id) => reach(id).has(assignment.id)).map((id) => hub.store.get('assignments', id));
  return loop.length > 0 && loop.every((item) => item.status === 'waiting_children' || sleeping(hub, item)) && !loop.some((item) => item.id > assignment.id && sleeping(hub, item));
}

export const listed = (hub, blocked) => [...Map.groupBy(blocked, (item) => item.by)].map(([id, items]) => {
  const { name, goal } = hub.store.get('assignments', id);
  return `- ${[...new Set(items.map((item) => item.file))].join(', ')}: #${id} ${name} 이 고치는 중(목표: ${cut(goal, 120)})`;
}).join('\n');

const WAIT = '그 배정이 끝나면 고칠 수 있습니다. 셸이나 사본으로 돌아가지 말고, 이 파일 없이 할 수 있는 나머지를 먼저 하세요. 여러 파일을 함께 고치려던 것이면 나머지만 따로 고치세요. 남은 일이 이것뿐이면 보고하지 말고 턴을 끝내세요. 자리가 나면 허브가 깨웁니다';
const YIELD = '이 파일은 기다리지 마세요. 지금까지 고친 것이 그 자체로 깨지지 않게 마무리하고, report 를 result: partial, cause: file 로 불러 summary 에 이 파일에서 남은 일을 적으세요. 보고하면 저쪽이 이어 가고, 남은 일은 위에서 다시 맡깁니다';
const LOOP = `저쪽도 내가 쥔 파일을 기다리고 있어, 서로 기다리면 둘 다 멈춥니다. ${YIELD}`;

const wholeText = (file, editors) => `${file} 는 지금 ${editors.slice(0, 3).map(({ id, name }) => `#${id} ${name}`).join(', ')}${editors.length > 3 ? ` 밖 ${editors.length - 3}개 배정` : ''} 도 함께 고치는 문서라, 통째로 쓰거나 지우거나 되돌리면 그쪽의 수정이 사라집니다. 지금 내용을 다시 읽고 고칠 곳만 편집 도구로 고치세요`;

// 훅이 고치기 직전에 부른다. 하나라도 남이 쥐고 있으면 아무것도 받지 않는다. scope 는 어디까지 바꿀지 모르는 명령(git stash 등)이라, 남의 자리가 들었는지만 보고 자리를 받지는 않는다.
// 설명 문서에만 쓰는 것: whole 은 통째로 바꾸는 파일, who 는 실행 안의 AI, poll 은 잠깐 기다렸다 다시 물을 수 있는지, done 은 고치기가 끝났다는 말
export function takeSeats(hub, run, { files, scope = false, whole = [], who = null, poll = false, done = false, seen = {} }) {
  return hub.store.tx(() => {
    const me = hub.store.get('assignments', run.assignment_id);
    const area = areaOf(hub, me);
    if (done) { leaveDocs(hub, run, area, files, who); return { ok: true }; }
    if (run.ended_at || me.status !== 'running') return { ok: false, reason: '이미 끝났거나 멈춘 배정입니다. 턴을 끝내세요' };
    const held = heldIn(hub, area);
    if (!scope) yieldScripted(hub, me, area, files, seen, held);
    // 위의 담당이 고친 것도 작업자가 통째로 되돌리면 사라진다
    const blocked = blockersOf(hub, me, files, held, scope ? new Set([me.id]) : undefined);
    const editors = (doc) => docEditors(hub, area, doc, me.id);
    if (scope) for (const doc of docsIn(files)) for (const { id } of editors(doc)) if (!blocked.some((item) => item.by === id)) blocked.push({ file: doc, by: id, doc });
    if (scope) return blocked.length ? { ok: false, reason: `이 명령은 다른 배정이 고치는 중인 파일까지 바꿉니다.\n${listed(hub, blocked.map((item) => ({ ...item, file: item.doc ?? held.find((seat) => seat.assignment_id === item.by && overlaps([seat.path], [item.file])).path })))}\n네가 고친 파일만 하나씩 적어 다시 하세요` } : { ok: true };
    for (const file of whole.filter(docOf)) { const others = editors(file); if (others.length && docExists(hub, area, file)) return { ok: false, reason: wholeText(file, others) }; }
    if (!blocked.length) {
      give(hub, me, area, files, held);
      for (const file of files) if (docOf(file)) takeDoc(hub, run, area, file, who);
      for (const file of files) hub.store.run('DELETE FROM seat_waits WHERE assignment_id = ? AND path = ?', me.id, file);
      return { ok: true };
    }
    // 문서는 곧 놓는다. 훅이 잠깐 뒤에 다시 묻는다
    if (poll && blocked.every((item) => docOf(item.file))) return { ok: false, retry: true };
    const text = `다른 배정이 고치는 중인 파일입니다.\n${listed(hub, blocked)}`;
    const reach = reachFrom(hub, area);
    if (blocked.some(({ file, by }) => !docOf(file) && reach(by).has(me.id))) return { ok: false, reason: `${text}\n${LOOP}` };
    for (const file of new Set(blocked.map((item) => item.file))) hub.store.run('INSERT OR IGNORE INTO seat_waits (assignment_id, path, created_at) VALUES (?, ?, ?)', me.id, file, hub.now());
    return { ok: false, reason: `${text}\n${WAIT}` };
  });
}

// ── 기다렸다 잇기 ── 자리를 기다리는 배정이면 까닭을, 시작해도 되면 null
export function seatHold(hub, assignment, area = areaOf(hub, assignment)) {
  if (!sleeping(hub, assignment)) return null;
  const [first] = blockersOf(hub, assignment, waitsOf(hub, assignment.id), heldIn(hub, area));
  return !first || mustYield(hub, assignment, area) ? null : { hold: 'paths', hold_ref: first.by };
}

// 다시 시작하기 직전. 기다리던 자리를 바로 받아 두어 남이 앞지르지 않게 하고, 물러날 차례면 그렇게 알린다. 못 고친 파일은 이번 턴에 다시 부딪히면 새로 적힌다
export function endWait(hub, assignment, area) {
  const files = waitsOf(hub, assignment.id);
  if (!files.length) return;
  if (sleeping(hub, assignment)) {
    const held = heldIn(hub, area);
    const blocked = blockersOf(hub, assignment, files, held);
    if (!blocked.length) give(hub, assignment, area, files, held);
    post(hub, assignment.id, 'seats', { files: blocked.length ? [...new Set(blocked.map((item) => item.file))] : files, loop: blocked.length > 0 });
  }
  dropWaits(hub, assignment.id);
}
export const seatsText = ({ files, loop }) => (loop
  ? `[서로 기다림]\n기다리던 파일(${files.join(', ')})을 쥔 배정도 내가 쥔 파일을 기다려, 이대로면 둘 다 멈춘다. ${YIELD}`
  : `[이어서 하기]\n기다리던 파일을 이제 고칠 수 있다: ${files.join(', ')}. 그 사이 다른 배정이 고쳤으니 지금 내용을 다시 읽고, 그쪽이 고친 것을 지우지 않으면서 남은 일을 이어서 한다.`);

// ── 놓기 ── 끝난 배정이라도 프로세스가 살아 있으면 아직 고칠 수 있어 쥐고 있는다. 작업자가 고친 파일은 위의 담당이 이어 쥔다. 담당이 살피고 다듬는 동안 남이 고치지 않게 한다
export function freeSeats(hub) {
  sweepDocs(hub);
  const sweeping = sweepingIds(hub);
  const over =`a.status NOT IN (${quoted([...LOCKING, 'queued', 'returned'])})`;
  for (const seat of hub.store.all(`SELECT s.*, a.parent_id FROM seats s JOIN assignments a ON a.id = s.assignment_id WHERE s.released_at IS NULL AND ${over} AND NOT ${LIVE} ORDER BY s.id`)) {
    if (sweeping.includes(seat.assignment_id)) continue; // 남은 스크립트를 끝내는 중이다
    hub.store.update('seats', seat.id, { released_at: hub.now() });
    const parent = seat.parent_id && hub.store.get('assignments', seat.parent_id);
    if (parent?.role !== 'lead' || !isActive(parent)) continue;
    const [held, kept] = [heldIn(hub, seatArea(seat)), { kept_hash: seat.kept_hash, kept_run: seat.kept_run, kept_at: seat.kept_at, edit_at: seat.edit_at === null ? null : 0 }];
    // 담당이 먼저 고친 파일이면 담당의 자리에 옛 내용이 남아 있다
    const old = held.find((item) => item.assignment_id === parent.id && item.path.toLowerCase() === seat.path.toLowerCase());
    if (!old) give(hub, parent, seatArea(seat), [seat.path], held, kept);
    else if (seat.kept_at !== null && seat.kept_at >= (old.kept_at ?? 0)) hub.store.update('seats', old.id, { ...kept, unsure: null });
  }
  hub.store.run(`DELETE FROM seat_waits WHERE assignment_id IN (SELECT a.id FROM assignments a WHERE ${over})`);
}

// 스크립트로 바꿔 자리를 받지 못한 파일도, 배정이 이어지는 동안은 남이 고치지 않게 쥔다
export function keepChanged(hub, assignment, area, files) {
  const held = heldIn(hub, area);
  for (const file of files) {
    if (blockersOf(hub, assignment, [file], held).length) continue;
    // 방금 적은 변경의 내용이 보관본 창고에 있다
    const last = hub.store.one(`SELECT after_hash, lost FROM ${tableOf(area)} WHERE assignment_id = ? AND path = ? ORDER BY id DESC LIMIT 1`, assignment.id, file);
    give(hub, assignment, area, [file], held, last && !last.lost ? { kept_hash: last.after_hash, kept_at: hub.now() } : {});
  }
}

// ── 누가 바꿨는지 ── from 뒤로 쥔 적이 있는 자리
export const seatsSince = (hub, area, from) => hub.store.all('SELECT assignment_id AS id, path, unsure_json FROM seats WHERE project_id = ? AND copy_id IS ? AND (released_at IS NULL OR released_at > ?)', projectIdOf(hub, area), copyIdOf(area), from);
export const seatOver = (hub, area, file) => { const seat = heldIn(hub, area).find((item) => overlaps([item.path], [file])); return seat ? hub.store.get('assignments', seat.assignment_id) : null; };

// ── 함께 도는 배정 ── 같은 프로젝트에서 지금 일하거나 곧 시작할 배정. 위와 아래의 배정은 뺀다
// 프롬프트에는 앞의 것만 싣고, who_else 는 모두(all) 보인다
export function besideText(hub, assignment, projectId, { all = false } = {}) {
  const family = new Set([assignment.id, ...ancestorIds(hub, assignment), ...descendantsOf(hub, assignment.id).map((item) => item.id)]);
  const others = hub.store.all(`SELECT a.* FROM assignments a JOIN issues i ON i.id = a.issue_id WHERE i.project_id = ? AND i.status = 'open' AND a.role IN ('lead', 'worker')
    AND (a.status IN (${quoted([...LOCKING, 'queued', 'returned'])}) OR ${LIVE}) ORDER BY a.id`, projectId).filter((item) => !family.has(item.id));
  if (!others.length) return '';
  const { copies } = hub.store.get('projects', projectId);
  // 아직 시작하지 않은 담당은 곧 제 사본을 받는다
  const placeOf = (item) => (copies && item.role === 'lead' && !item.read_only && !item.started_at && !item.copy_id ? null : areaOf(hub, item));
  const here = areaOf(hub, assignment);
  const held = Map.groupBy([...new Set(others.map((item) => areaOf(hub, item)))].flatMap((area) => heldIn(hub, area)), (seat) => seat.assignment_id);
  const [near, apart] = [others.filter((item) => placeOf(item) === here), others.filter((item) => placeOf(item) !== here)];
  const lineOf = (item) => {
    const files = (held.get(item.id) ?? []).map((seat) => seat.path);
    return `- #${item.id} ${item.name}: ${cut(item.goal, 200)} · ${item.read_only ? '읽기만 함' : `맡은 곳 ${item.paths.join(', ')}`}${files.length ? ` · 고치는 중 ${files.slice(0, 10).join(', ')}${files.length > 10 ? ` 밖 ${files.length - 10}개` : ''}` : ''}`;
  };
  const partOf = (title, note, list) => { const lines = list.slice(0, all ? undefined : MAX_BESIDE).map(lineOf); return list.length ? [title, note, ...lines, list.length > lines.length && `- 그 밖에 ${list.length - lines.length}개. who_else 로 모두 볼 수 있다`].filter(Boolean).join('\n') : ''; };
  return [partOf('[함께 도는 배정]', '같은 폴더에서 지금 함께 일한다. 그쪽 일은 그쪽에 맡긴다. 같은 파일은 허브가 차례로 고치게 하고, 막히면 까닭과 할 일을 알려 준다. 내가 고치지 않은 곳에서 시험이 실패하면 그쪽이 고치는 중일 수 있으니 잠시 뒤 다시 돌려 본다.', near),
    partOf('[다른 폴더에서 도는 배정]', '저마다 제 사본에서 일해 서로 막지 않고, 그쪽이 고친 것은 여기 보이지 않는다. 같은 파일을 고쳐도 된다. 끝나면 허브가 하나씩 원본에 합치며, 그때 같은 줄이 겹치면 뒤에 끝난 쪽이 맞춘다. 그쪽 일은 그쪽에 맡긴다.', apart)].filter(Boolean).join('\n\n');
}
