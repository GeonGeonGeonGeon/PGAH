// 쥔 파일 지키기. 스크립트처럼 무엇을 바꿀지 미리 알 수 없는 명령은 막지 않고 돌린 뒤, 끝난 직후에 훅이 바뀐 파일을 살펴 여기에 묻는다.
// 옆 배정이 쥔 파일을 바꿨으면 그쪽의 마지막 내용으로 되돌려 놓고, 아무도 쥐지 않은 파일이면 바꾼 배정이 바로 자리를 받는다.
// 누가 바꿨는지 모르면 그대로 두고 앞 내용을 남긴다. 어느 쪽이든 두 내용이 모두 남고, 알릴 것은 배정마다 적어 두었다가(seat_notes) 그 배정의 다음 훅이나 보고 때 전한다.
// 설명 문서는 여럿이 번갈아 고쳐 쥐는 배정이 없다. 고칠 때마다 적은 조각으로 누구의 글이 사라졌는지 보고, 되살리는 것도 doc-seats.js 가 문서에 바로 쓴다(guardDoc).
// 다른 파일은 훅이나 서버가 다룬다(kept-files.js). 여기는 DB 만 보고 { restore, copies, notes } 로 답한다. 허브가 꺼져 있으면 훅이 같은 함수를 직접 부른다.
import path from 'node:path';
import { ancestorIds, descendantsOf } from './states.js';
import { areaOf, copyIdOf, folderOf, projectIdOf } from './areas.js';
import { covers, overlaps } from './paths.js';
import { docOf, gapOf, isBusy, keptDocs, mendDoc, passDoc } from './doc-seats.js';
import { KeptFiles } from './kept-files.js';
import { pending, post } from './inbox.js';
import { LIVE, give, heldIn, takeSeats } from './seats.js';
import { ANY, SLACK_MS, actorsAt, groupsSince, lastPut, leftovers } from './works.js';

const EDIT_MS = 30_000; // 편집 도구가 고치기 시작하고 이만큼은 끝났다는 말이 없어도 고치는 중으로 본다
export const OUTPUT = '<출력>'; // 받는 쪽이 제 배정의 출력 폴더로 바꿔 적는다
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
// 너무 커서 내용을 보관하지 않은 파일의 이름표(kept-files.js)
const isBig = (hash) => String(hash).startsWith('big:');
// 사본으로 남길 이름. 남길 내용이 없으면 null
const nameOf = (hash, file) => (hash === null || isBig(hash) ? null : `${String(hash).slice(0, 8)}-${path.posix.basename(file)}`);
// projectId 자리에는 함께 일하는 폴더의 번호를 넣는다. 사본에서 일하지 않으면 프로젝트 번호다(areas.js)
const context = (hub, run) => { const me = hub.store.get('assignments', run.assignment_id); return { hub, run, me, projectId: areaOf(hub, me) }; };
const label = (hub, id) => `#${id} ${hub.store.get('assignments', id).name}`;

// ── 알릴 것 ──
const WAIT = '같은 명령을 다시 돌리거나 다른 방법으로 바꾸지 마세요. 이 파일을 빼고 나머지를 먼저 하고, 남은 일이 이것뿐이면 보고하지 말고 턴을 끝내세요. 자리가 나면 허브가 깨웁니다';
const saved = (name, what) => (name ? `. ${what} ${OUTPUT}/${name}` : '');
const LOST = { line: (by, name) => `그때 ${by} 의 명령이 돌았음${saved(name, '앞 내용은')}`,
  text: (lines) => `네가 고치던 파일이 다른 배정의 명령이 도는 동안 바뀌었습니다. 누가 바꿨는지 알 수 없어 그대로 두었으니 지금 내용을 다시 읽고, 네 수정이 사라졌으면 앞 내용을 보고 되살리세요.\n${lines}` };
const DOC_AGAIN = '이 문서를 통째로 쓰는 명령은 다시 돌리지 마세요. 더 넣을 글이 있으면 지금 내용을 읽고 고칠 곳만 편집 도구로 고치세요';
// urgent 는 듣지 못한 채 보고하려 하면 한 번 되묻는 것, onReport 는 되묻지는 않고 보고를 받으며 알리는 것, shown 은 일어난 때 대화에도 알리는 것(show)
const NOTES = {
  undone: { urgent: true, shown: true, line: (by, name) => `${by} 이 고치는 중${saved(name, '네 명령이 쓴 내용은')}`,
    text: (lines) => `네 명령이 다른 배정이 고치는 중인 파일을 바꿔서, 그쪽의 내용으로 되돌려 놓았습니다.\n${lines}\n${WAIT}` },
  maybe: { urgent: true, shown: true, line: (by, name) => `${by} 이 고치는 중${saved(name, '되돌리기 전의 내용은')}`,
    text: (lines) => `네 명령이 도는 동안 다른 배정이 고치는 중인 파일이 바뀌어, 그쪽의 내용으로 되돌려 놓았습니다. 함께 돌던 다른 배정의 명령이 바꿨을 수도 있습니다.\n${lines}\n네 명령이 바꾸지 않는 파일이면 그대로 이어서 하세요. 네가 바꾼 것이면 ${WAIT}` },
  mine: { urgent: true, shown: true, line: (by, name) => `그때 ${by} 의 명령이 돌았음${saved(name, '되돌리기 전의 내용은')}`,
    text: (lines) => `네 명령이 도는 동안 네가 고치던 파일이 바뀌었는데, 다른 배정의 명령이 바꾼 것으로 보고 네 마지막 내용으로 되돌려 놓았습니다. 네 명령이 쓴 것이었으면 다시 돌리거나 그 내용을 보고 되살리세요.\n${lines}` },
  lost: { urgent: true, ...LOST },
  made: { onReport: true, ...LOST },
  late: { urgent: true, shown: true, line: (by, name) => `${by} 이 고치고 끝냄${saved(name, '그쪽의 내용은')}`,
    text: (lines) => `다른 배정이 고치고 끝낸 파일을 네 명령이나 그때 함께 돌던 명령이 덮었습니다. 이제 네가 쥔 파일이니 그쪽의 내용과 견줘 사라진 것이 있으면 합치세요.\n${lines}` },
  unclear: { line: (by) => `${by} 이 고치는 중`,
    text: (lines) => `네 명령이 도는 동안 다른 배정이 고치는 파일이 바뀌었습니다. 누가 바꿨는지 알 수 없어 그대로 두고 그쪽에 알립니다. 네가 바꾼 것이면 다시 바꾸지 말고 보고에 적으세요.\n${lines}` },
  moved: { line: (by, name) => `${by} 이 이어 고침${saved(name, '그때의 내용은')}`,
    text: (lines) => `누가 만들었는지 몰라 네가 쥔 것으로 해 두었던 파일을, 그때 함께 스크립트를 돌린 배정이 이어 고칩니다. 네가 만든 것이면 보고에 적으세요.\n${lines}` },
  // 여럿이 번갈아 고치는 설명 문서(guardDoc). 자리를 기다릴 일이 없어 고칠 곳만 다시 고치면 된다
  docUndone: { urgent: true, shown: true, line: (by, name) => `${by} 이 쓴 글${saved(name, '네 명령이 쓴 내용은')}`,
    text: (lines) => `네 명령이 도는 동안 여럿이 함께 고치는 설명 문서를 덮어 다른 배정이 쓴 글이 사라져서, 덮기 전 내용으로 되돌려 놓았습니다.\n${lines}\n${DOC_AGAIN}` },
  docMerged: { urgent: true, shown: true, line: (by, name) => `${by} 이 쓴 글${saved(name, '되살리기 전의 내용은')}`,
    text: (lines) => `네 명령이 도는 동안 여럿이 함께 고치는 설명 문서를 덮어 다른 배정이 쓴 글이 사라져서, 사라진 글만 되살리고 명령이 새로 쓴 것은 남겼습니다. 지금 내용이 맞는지 보세요.\n${lines}\n${DOC_AGAIN}` },
  docBack: { line: (by) => `그때 ${by} 의 명령이 돌았음`,
    text: (lines) => `설명 문서에 네가 쓴 글을 다른 배정의 명령이 지워, 허브가 되살렸습니다. 다시 고칠 것은 없습니다.\n${lines}` },
  docLost: { urgent: true, line: LOST.line,
    text: (lines) => `설명 문서에 네가 쓴 글이 다른 배정의 명령이 도는 동안 사라졌습니다. 누가 바꿨는지 알 수 없어 그대로 두었으니 지금 내용을 다시 읽고, 필요한 글이면 앞 내용을 보고 고칠 곳만 편집 도구로 되살리세요.\n${lines}` },
  docGone: { onReport: true, line: (by, name) => `그때 돌던 다른 명령이 없었음${saved(name, '앞 내용은')}`,
    text: (lines) => `설명 문서에 네가 쓴 글이 사라졌습니다. 사용자가 직접 고친 것일 수 있어 그대로 두었습니다. 마음대로 되살리지 말고, 꼭 있어야 하는 글이면 보고에 적으세요.\n${lines}` },
  docLate: { urgent: true, shown: true, line: (by, name) => `${by} 이 고치고 끝냄${saved(name, '앞 내용은')}`,
    text: (lines) => `다른 배정이 설명 문서에 쓰고 끝낸 글이 네 명령이 도는 동안 사라졌습니다. 일부러 지운 것이 아니면 앞 내용을 보고 고칠 곳만 편집 도구로 되살리세요.\n${lines}` },
};
function tell({ hub }, id, kind, file, by, name = null) {
  const row = { assignment_id: id, kind, path: file, by_id: by, name };
  const old = hub.store.one('SELECT id FROM seat_notes WHERE assignment_id = ? AND kind = ? AND path = ? AND by_id = ? AND name IS ?', id, kind, file, by, name);
  if (old) hub.store.update('seat_notes', old.id, { told: null }); else hub.store.insert('seat_notes', row); // 들은 뒤에 또 일어났으면 다시 듣는다
}
const notesOf = (hub, id) => hub.store.all('SELECT * FROM seat_notes WHERE assignment_id = ? ORDER BY id', id);
// 꼭 들어야 하는데 아직 듣지 못한 것
const unheardOf = (hub, id) => notesOf(hub, id).filter((row) => !row.told && (NOTES[row.kind].urgent || NOTES[row.kind].onReport));
const lineOf = (hub, row) => `${row.path}: ${NOTES[row.kind].line(label(hub, row.by_id), row.name)}`;
const notesText = (hub, rows) => Object.entries(NOTES).flatMap(([name, { text }]) => {
  const lines = rows.filter((row) => row.kind === name).map((row) => `- ${lineOf(hub, row)}`);
  return lines.length ? [text(lines.join('\n'))] : [];
}).join('\n\n');
// 보고할 때 들어야 하는 글. 없으면 ''
export const lostText = (hub, id) => notesText(hub, unheardOf(hub, id));
// 보고를 되물어서라도 먼저 들어야 하는가
export const mustHear = (hub, id) => unheardOf(hub, id).some((row) => NOTES[row.kind].urgent);
// 보고하면서 들었다. 배정이 이어지면 다음 훅에서 한 번 더 듣고, 끝나면 지운다
export const markTold = (hub, id) => hub.store.run('UPDATE seat_notes SET told = 1 WHERE assignment_id = ?', id);
function answer({ hub, me }, { restore = [], copies = [] } = {}) {
  const notes = notesText(hub, notesOf(hub, me.id));
  hub.store.run('DELETE FROM seat_notes WHERE assignment_id = ?', me.id);
  return { restore, copies, notes };
}
const show = ({ hub }, id, text) => hub.store.insert('messages', { issue_id: hub.store.get('assignments', id).issue_id, sender: 'system', text, meta: { kind: 'restored' }, created_at: hub.now() });

// ── 듣기 전에 끝난 배정 ── 다시 실행하면 듣도록 우편함으로 옮긴다. 이어받을 배정이 없을 수도 있으므로, 대화에 아직 알리지 않은 것은 사용자에게도 알린다
export function passNotes(hub) {
  const over = `SELECT a.id FROM assignments a WHERE a.status IN ('reported', 'accepted', 'failed', 'cancelled') AND NOT ${LIVE}`;
  for (const { id } of hub.store.all(`SELECT DISTINCT assignment_id AS id FROM seat_notes WHERE assignment_id IN (${over}) ORDER BY id`)) {
    const me = hub.store.get('assignments', id);
    const notes = unheardOf(hub, id);
    // 담당과 함께 멈춘 작업자는 다시 실행되지 않는다. 그 일은 되살아난 담당이 이어받는다
    if (notes.length && me.status !== 'accepted') post(hub, me.role === 'worker' && ['parent', 'above'].includes(me.cancelled_by) ? me.parent_id : id, 'kept', { id, notes });
    const quiet = notes.filter((row) => !NOTES[row.kind].shown);
    if (quiet.length) {
      show({ hub }, id, `${label(hub, id)} 이 고친 파일이 바뀌었는데, 그 배정이 알림을 듣기 전에 끝났습니다. 사라진 수정이 있는지 확인해 주세요.\n${quiet.map((row) => `- ${lineOf(hub, row)}`).join('\n').replaceAll(OUTPUT, `허브의 data/outputs/${id}`)}`);
      hub.touch(me.issue_id);
    }
    hub.store.run('DELETE FROM seat_notes WHERE assignment_id = ?', id);
  }
}
const othersLines = (hub, id, notes) => notes.map((row) => `- ${lineOf(hub, row)}`.replace('네 명령', '그 배정의 명령').replaceAll(OUTPUT, `허브의 data/outputs/${id}`)).join('\n');
// 우편함으로 옮긴 것을 전하는 글. to 는 받는 배정이다
export function keptText(hub, { id, notes }, to) {
  if (id === to) return `[멈추기 전에 알리지 못한 것]\n그 뒤에 또 바뀌었을 수 있으니 파일의 지금 내용을 먼저 본다.\n${notesText(hub, notes)}`.replaceAll(OUTPUT, hub.runner.outputDir?.(id) ?? OUTPUT);
  return `[함께 멈춘 작업자 ${label(hub, id)} 이 듣지 못한 것]\n그 일을 이어받으니 파일의 지금 내용을 먼저 본다. 허브 폴더의 파일은 네가 열 수 없으니, 거기 남은 내용이 꼭 필요하면 보고에 적는다.\n${othersLines(hub, id, notes)}`;
}
// 실패하거나 멈춘 배정과 그 아래가 듣지 못한 것. 위의 배정에 보내는 소식에 붙인다. 없으면 ''
export function unheardText(hub, id) {
  // 그 배정이 멈추거나 실패한 소식과 함께 바로 위가 이미 들었는가
  const heard = (one, { created_at: at }) => hub.store.one("SELECT 1 AS x FROM inbox i JOIN runs r ON r.id = i.run_id JOIN assignments a ON a.parent_id = i.assignment_id WHERE a.id = ? AND i.kind IN ('failed', 'cancelled', 'stopped') AND json_extract(i.body_json, '$.id') = a.id AND r.started_at >= ?", one, at);
  const lines = [id, ...descendantsOf(hub, id).map((item) => item.id)].flatMap((one) => [
    ...pending(hub, one).filter((item) => item.kind === 'kept' && !heard(one, item)).map((item) => item.body), { id: one, notes: unheardOf(hub, one) },
  ]).filter((item) => item.notes.length).map((item) => `${label(hub, item.id)}\n${othersLines(hub, item.id, item.notes)}`);
  return lines.length ? `\n다른 배정의 명령이 도는 동안 바뀐 파일을 알리기 전에 끝났다. 사라진 수정이 있는지 확인하게 한다. 허브 폴더에 남은 내용은 그 배정을 다시 실행해야 열 수 있다.\n${lines.join('\n')}` : '';
}

// ── 쥔 파일이 바뀌었다 ──
// 쥔 파일의 내용을 지금 것으로 새로 적는다
function settle({ hub, run }, seat, hash, more = {}) {
  const next = { kept_hash: hash, kept_run: run.id, kept_at: hub.now(), ...more };
  hub.store.update('seats', seat.id, next);
  Object.assign(seat, next);
}
// 담당과 작업자는 같은 파일을 함께 쥘 수 있다. 그 가운데 마지막에 적은 내용이 맞는 것이다. 내용을 적지 않은 자리는 맨 뒤로 친다
const latest = (seats) => seats.reduce((best, seat) => (best && (best.kept_at ?? -1) > (seat.kept_at ?? -1) ? best : seat), undefined);
// 이 파일을 쥔 것이 이 자리 하나뿐인가. 줄기의 다른 배정도 쥐고 있으면 자리를 옆으로 넘기지 않는다. 넘기면 상관없는 둘이 함께 쥔다
const isAlone = (hub, area, seat) => !heldIn(hub, area).some((item) => item.id !== seat.id && overlaps([item.path], [seat.path]));
// 쥔 쪽의 앞 내용을 그 배정의 출력 폴더에 남기고 이름을 돌려준다
function saveKept(seat, file, to, out) {
  const name = nameOf(seat.kept_hash, file);
  if (name) out.copies.push({ hash: seat.kept_hash, run: seat.kept_run, to, name });
  return name;
}
// 누가 만들었는지 몰랐던 파일의 자리를 다른 후보에게 넘긴다. 처음부터 그쪽의 것이었던 셈이라 새로 만들지 않고 임자만 바꾼다
function handOver({ hub, run }, seat, to, hash, more = {}) {
  const next = { assignment_id: to, kept_hash: hash, kept_run: run.id, kept_at: hub.now(), edit_at: null, unsure: null, ...more };
  hub.store.update('seats', seat.id, next);
  Object.assign(seat, next);
}

// 자리가 있는 파일의 내용이 쥔 쪽의 마지막 내용과 다르다. 그 배정이나 사용자가 바꾼 것이면 새 내용을 적고, 옆의 명령이 바꾼 것이면 되돌리거나 앞 내용을 남긴다
function changedUnder(ctx, seat, { path: file, hash, at }, out) {
  const { hub, me, projectId } = ctx;
  const now = hub.now();
  const owner = seat.assignment_id;
  const editing = Boolean(seat.edit_at) && now - seat.edit_at < EDIT_MS && (at == null || at >= seat.edit_at - SLACK_MS);
  if (editing && owner !== me.id) return; // 고치고 나면 쥔 쪽이 스스로 적는다
  const [from, to] = at == null ? [seat.kept_at, now] : [at, at];
  const family = new Set([owner, ...descendantsOf(hub, owner).map((item) => item.id)]);
  const actors = actorsAt(groupsSince(hub, projectId, from), from, to);
  const own = Math.max(0, ...actors.filter((item) => family.has(item.id)).map((item) => item.rank));
  const others = actors.filter((item) => !family.has(item.id)).sort((a, b) => b.rank - a.rank || (a.until - a.since) - (b.until - b.since));
  const writers = others.filter((item) => item.rank === ANY);
  const behind = leftovers(hub, projectId);
  const placed = (id) => covers(hub.store.get('assignments', id).paths, file);
  // 쥔 쪽이 뒤에 띄워 둔 스크립트가 제 파일을 계속 쓰는 것일 수도, 그 파일을 맡지 않은 옆이 덮은 것일 수도 있다. 되돌려 놓으면 그 스크립트의 일이 사라진다
  const ownBehind = Boolean(behind(file, to, (id) => id === owner)?.likely);
  const mine = own === ANY || editing; // 쥔 쪽도 그때 파일을 바꿀 수 있었다
  const done = owner === me.id && seat.edit_at ? { edit_at: 0 } : {}; // null 은 편집 도구로 고친 적이 없는 것이다
  const accept = () => settle(ctx, seat, hash, { ...done, ...(mine && { unsure: null }) });
  // 누구의 것인지 모른다. 그대로 두고 앞 내용을 쥔 쪽에 남긴다
  const keepBoth = (ids, { kind = 'lost', ...more } = {}) => {
    tell(ctx, owner, kind, file, ids[0], saveKept(seat, file, owner, out));
    for (const id of ids) tell(ctx, id, 'unclear', file, owner);
    settle(ctx, seat, hash, { ...done, ...more });
  };
  // 직접 고친 내용은 처음 덮였을 때 남긴다(그때 edit_at 을 지운다). 그 뒤로나 처음부터 스크립트가 쓴 것이면 한 번 알리고 그만 알리며, 보고를 되묻지도 않는다(made)
  const once = (ids) => {
    if (seat.edit_at === null && seat.unsure?.includes(ids[0])) accept();
    else keepBoth(ids, { kind: seat.edit_at === null ? 'made' : 'lost', edit_at: null, unsure: [...new Set([...seat.unsure ?? [], ...ids])] });
  };
  if (!others.length) {
    // 그때 도는 명령은 없었어도, 앞서 끝난 명령이 뒤에 띄워 둔 스크립트가 바꿨을 수 있다
    const left = behind(file, to, (id) => !family.has(id), { anywhere: true });
    if (!left || (!left.likely && (mine || ownBehind)) || (ownBehind && !placed(left.id) && seat.edit_at === null)) accept();
    else once([left.id]);
    return;
  }
  if (ownBehind && !others.some((item) => placed(item.id))) { once(others.map((item) => item.id)); return; }
  const doubted = writers.some((item) => seat.unsure?.includes(item.id));
  // 누가 만들었는지 몰랐던 파일을 다른 후보가 또 바꿨고 그때 쥔 쪽은 아무것도 돌리지 않았으면, 그쪽이 만든 것이다
  if (doubted && writers.length === 1 && !mine && !ownBehind && placed(writers[0].id) && isAlone(hub, projectId, seat)) {
    tell(ctx, owner, 'lost', file, writers[0].id, saveKept(seat, file, owner, out));
    handOver(ctx, seat, writers[0].id, hash);
    return;
  }
  if (!writers.length || mine || doubted || isBig(seat.kept_hash)) { keepBoth(others.map((item) => item.id)); return; }
  // 옆의 명령이 바꿨다. 되돌리고, 바꾼 내용은 바꿨을 만한 배정마다 남긴다
  const name = nameOf(hash, file);
  out.restore.push({ path: file, hash: seat.kept_hash, run: seat.kept_run, now: hash });
  const keep = (id, kind, by) => { if (name) out.copies.push({ hash, run: ctx.run.id, to: id, name }); tell(ctx, id, kind, file, by, name); };
  for (const { id } of writers) keep(id, writers.length === 1 ? 'undone' : 'maybe', owner);
  if (writers.length === 1) hub.store.run('INSERT OR IGNORE INTO seat_waits (assignment_id, path, created_at) VALUES (?, ?, ?)', writers[0].id, file, now);
  if (own || ownBehind) keep(owner, 'mine', writers[0].id); // 쥔 쪽의 시험이나 뒤에 띄워 둔 스크립트가 바꿨을 수도 있다
  // 그 순간 사용자가 고친 것일 수도 있어 화면에도 알린다
  show(ctx, owner, `${writers.map((item) => label(hub, item.id)).join(', ')} 의 명령이 도는 동안 ${label(hub, owner)} 이 고치던 ${file} 이 바뀌어, ${label(hub, owner)} 의 마지막 내용으로 되돌려 놓았습니다.${name ? ` 그때 직접 고치셨다면 그 내용은 허브의 data/outputs/${writers[0].id}/${name} 에 있습니다` : ''}`);
}

// 이 명령이 도는 동안 자리를 놓은(끝난) 배정이 마지막으로 남긴 내용
const endedSeat = ({ hub, projectId }, file, since) => hub.store.all('SELECT * FROM seats WHERE project_id = ? AND copy_id IS ? AND released_at >= ? AND kept_at IS NOT NULL ORDER BY kept_at DESC, id DESC', projectIdOf(hub, projectId), copyIdOf(projectId), since).find((seat) => same(seat.path, file));

const familyOf = (hub, me) => new Set([...ancestorIds(hub, me), ...descendantsOf(hub, me.id).map((item) => item.id)]);
// 아직 도는 스크립트가 시작한 때. 없으면 Infinity
const runningSince = ({ hub, projectId }) => hub.store.one("SELECT min(w.since) AS since FROM works w JOIN runs r ON r.id = w.run_id JOIN issues i ON i.id = r.issue_id WHERE i.project_id = ? AND r.copy_id IS ? AND r.ended_at IS NULL AND w.until IS NULL AND w.effect = 'any'", projectIdOf(hub, projectId), copyIdOf(projectId)).since ?? Infinity;

// id 가 처음 쥐는 파일이다. since 뒤에 끝난 배정이 고친 것을 그 뒤에 스크립트가 덮었으면, 그쪽의 내용을 이제 그 파일을 쥔 id 에게 남긴다
function tellLate(ctx, id, file, hash, since, out) {
  const { hub } = ctx;
  const ended = endedSeat(ctx, file, since);
  if (!ended || ended.kept_hash === hash || ended.assignment_id === id || familyOf(hub, hub.store.get('assignments', id)).has(ended.assignment_id)) return;
  const name = saveKept(ended, file, id, out);
  tell(ctx, id, 'late', file, ended.assignment_id, name);
  show(ctx, id, `${label(hub, ended.assignment_id)} 이 고치고 끝낸 ${file} 을 그동안 돌던 다른 명령이 덮었습니다. 지금은 ${label(hub, id)} 이 쥐고 있습니다.${name ? ` 덮기 전의 내용은 허브의 data/outputs/${id}/${name} 에 있습니다` : ''}`);
}

// 아무도 쥐지 않은 파일을 내 명령이 바꿨다. 배정이 끝나기를 기다리지 않고 바로 자리를 받는다
function claimScripted(ctx, work, { path: file, hash, at }, out) {
  const { hub, me, run, projectId } = ctx;
  if (at != null && at < work.since) return; // 이 명령보다 먼저 바뀌었다
  if (lastPut(hub, projectId, file, work.since)?.hash === hash) return; // 그동안 사용자가 되돌린 것이다
  const [from, to] = at == null ? [work.since, work.until ?? hub.now()] : [at, at];
  const actors = actorsAt(groupsSince(hub, projectId, from), from, to);
  const since = Math.min(work.since, ...actors.map((item) => item.since));
  if (endedSeat(ctx, file, since)?.kept_hash === hash) return; // 그동안 끝난 배정이 고친 그대로다
  const mine = actors.find((item) => item.id === me.id);
  const others = actors.filter((item) => item.id !== me.id);
  if (!mine || others.some((item) => item.rank > mine.rank)) return; // 그쪽 명령이 끝날 때 그쪽이 받는다
  // 내가 맡지 않은 파일이면, 그 파일을 맡은 옆이 뒤에 띄워 둔 스크립트가 쓴 것일 수 있다. 그쪽 명령은 이미 끝나 위에서는 보이지 않는다
  const left = covers(me.paths, file) ? null : leftovers(hub, projectId)(file, to, (id) => id !== me.id && !out.family.has(id));
  const kept = { kept_hash: hash, kept_run: run.id, kept_at: hub.now() };
  if (left?.likely && !out.held.some((seat) => overlaps([seat.path], [file]))) { give(hub, hub.store.get('assignments', left.id), projectId, [file], out.held, { ...kept, unsure: [me.id] }); return; }
  const unsure = [...new Set([...others.map((item) => item.id), ...left ? [left.id] : []])];
  give(hub, me, projectId, [file], out.held, { ...kept, unsure: unsure.length ? unsure : null });
  tellLate(ctx, me.id, file, hash, since, out);
}

// ── 설명 문서 ── 배정이 끝날 때까지 쥐지 않으므로 자리 대신, 고칠 때마다 적은 조각으로 누구의 글이 사라졌는지 본다. 누구의 명령이 끝났든, 누가 고치려 하든 본다.
// 남의 글을 지우지 않았으면 그대로 둔다. 다른 배정의 명령이 지웠으면 되살리고(doc-seats.js 가 문서에 바로 쓴다), 누가 지웠는지 모르거나 사용자가 고친 것이면 앞 내용만 남긴다
function guardDoc(ctx, file, out) {
  const { hub, projectId } = ctx;
  let gap;
  try { gap = gapOf(hub, projectId, file); } catch { return; } // 다른 프로그램이 문서를 쥐고 있다. 다음에 본다
  if (!gap) return;
  const { doc, before, now, lost } = gap;
  const [from, to] = now.at == null ? [before.at, hub.now()] : [now.at, now.at];
  const groups = groupsSince(hub, projectId, from);
  const actors = actorsAt(groups, from, to).sort((a, b) => b.rank - a.rank);
  const writers = actors.filter((item) => item.rank === ANY);
  const behind = leftovers(hub, projectId);
  const left = behind(doc, to, () => true, { anywhere: true });
  const own = (id) => writers.some((item) => item.id === id);
  const names = (list) => [...new Set(list.map((item) => item.id))].map((id) => label(hub, id)).join(', ');
  // 바꾼 것이 확실히 한 명령이면 그 실행
  const runId = actors.length === 1 && writers.length === 1 && !(left?.likely && left.id !== writers[0].id) ? groups.find((item) => item.id === writers[0].id).runs.findLast((run) => run.started_at <= to)?.id : null;
  if (lost.every((item) => own(item.id) && writers.length === 1)) { passDoc(hub, projectId, gap, runId); return; } // 아무도 글을 잃지 않았거나 제 글을 바꿨다

  const copy = (hash, id) => { const name = nameOf(hash, doc); if (name) out.copies.push({ hash, run: null, to: id, name }); return name; };
  // 끝난 배정의 글이 사라졌다. 그 배정은 들을 수 없으므로 지웠을 만한 쪽에 앞 내용을 준다
  const late = (gone, suspects) => {
    for (const { id } of suspects) for (const by of new Set(gone.map((item) => item.id))) if (by !== id) tell(ctx, id, 'docLate', doc, by, copy(before.hash, id));
    show(ctx, gone[0].id, `${names(suspects)} 의 명령이 도는 동안 ${names(gone)} 이 ${doc} 에 쓰고 끝낸 글이 사라졌습니다. 지운 것이 맞는지 그쪽에 확인하게 했습니다.${before.hash === null ? '' : ` 앞 내용은 허브의 data/outputs/${suspects[0].id}/${nameOf(before.hash, doc)} 에 있습니다`}`);
  };
  // 그때 저도 파일을 바꿀 수 있었거나 뒤에 띄워 둔 것이 있는 배정은 제 글을 스스로 지웠을 수 있다
  const hurt = lost.filter((item) => !own(item.id) && !behind(doc, to, (id) => id === item.id)?.likely);
  if (writers.length && hurt.length) {
    const since = Math.min(...writers.map((item) => item.since));
    // 끝난 배정의 글이라도 명령이 시작한 뒤에 쓴 것이면 명령은 그 글을 모르고 덮은 것이다
    if (!hurt.some((item) => isBusy(hub, hub.store.get('assignments', item.id)) || item.at >= since)) { passDoc(hub, projectId, gap, runId); late(hurt, writers); return; }
    const mended = mendDoc(hub, projectId, gap, { since, runId });
    if (mended) {
      for (const { id } of writers) for (const by of new Set(hurt.map((item) => item.id))) tell(ctx, id, mended.merged ? 'docMerged' : 'docUndone', doc, by, copy(now.hash, id));
      for (const id of new Set(hurt.map((item) => item.id))) if (isBusy(hub, hub.store.get('assignments', id))) tell(ctx, id, 'docBack', doc, writers[0].id);
      // 그 순간 사용자가 고친 것일 수도 있어 화면에도 알린다
      const name = nameOf(now.hash, doc);
      show(ctx, hurt[0].id, `${names(writers)} 의 명령이 도는 동안 ${names(hurt)} 이 ${doc} 에 쓴 글이 사라져, ${mended.merged ? '그 글만 되살리고 새로 쓰인 것은 남겼습니다' : '바뀌기 전 내용으로 되돌려 놓았습니다'}.${name ? ` 그때 직접 고치셨다면 그 내용은 허브의 data/outputs/${writers[0].id}/${name} 에 있습니다` : ''}`);
      return;
    }
  }
  // 누가 지웠는지 모른다. 그대로 두고 앞 내용을 글을 잃은 쪽에 남긴다
  const suspects = actors.length ? (writers.length ? writers : actors) : left ? [left] : [];
  passDoc(hub, projectId, gap);
  const over = [];
  for (const id of new Set(lost.map((item) => item.id))) {
    const by = suspects.find((item) => item.id !== id);
    if (!isBusy(hub, hub.store.get('assignments', id))) { if (by) over.push({ id }); continue; }
    if (!by && (own(id) || left?.id === id)) continue; // 제가 돌린 것이 바꾼 것이다
    tell(ctx, id, by ? 'docLost' : 'docGone', doc, by?.id ?? id, copy(before.hash, id));
    for (const item of suspects) if (item.id !== id) tell(ctx, item.id, 'unclear', doc, id);
  }
  if (over.length) late(over, suspects);
}

function look(ctx, found, work = null) {
  const { hub, me, projectId } = ctx;
  const out = { restore: [], copies: [], held: heldIn(hub, projectId), family: familyOf(hub, me), above: new Set(ancestorIds(hub, me)) };
  for (const item of found) lookAt(ctx, item, work, out);
  return out;
}
function lookAt(ctx, item, work, out) {
  if (docOf(item.path)) { guardDoc(ctx, item.path, out); return; }
  const seats = out.held.filter((seat) => overlaps([seat.path], [item.path]));
  const exact = latest(seats.filter((seat) => same(seat.path, item.path)));
  if (exact?.kept_at != null) { if (exact.kept_hash !== item.hash) changedUnder(ctx, exact, item, out); } else if (exact) {
    // 명령이 도는 동안 받은 자리라 내용은 이제 처음 적는다
    tellLate(ctx, exact.assignment_id, item.path, item.hash, Math.min(work?.since ?? Infinity, runningSince(ctx)), out);
    settle(ctx, exact, item.hash);
  }
  // 위의 담당이 쥔 것은 나눠 받은 일이라, 내 명령이 바꿨으면 나도 자리를 받는다
  if (work && seats.every((seat) => out.above.has(seat.assignment_id)) && !out.restore.some(({ path: file }) => same(file, item.path))) claimScripted(ctx, work, item, out);
}

// 함께 돈 스크립트 가운데 누가 만들었는지 몰라 옆이 쥐고 있던 파일을, 다른 후보인 내가 고치려 한다. 쥔 쪽이 직접 고친 적이 없고 지금 돌리는 것도 없으면 내가 받는다
function takeDoubted(ctx, files, seen) {
  const { hub, me, projectId } = ctx;
  for (const seat of heldIn(hub, projectId)) {
    const file = files.find((item) => same(item, seat.path));
    if (!file || !seen[file] || seat.assignment_id === me.id || seat.edit_at || !seat.unsure?.includes(me.id) || !covers(me.paths, file) || !isAlone(hub, projectId, seat)) continue;
    const owner = seat.assignment_id;
    if (hub.store.one("SELECT 1 AS x FROM works w JOIN runs r ON r.id = w.run_id WHERE r.assignment_id = ? AND r.ended_at IS NULL AND w.until IS NULL AND w.effect = 'any'", owner)) continue;
    handOver(ctx, seat, me.id, seen[file].hash, { unsure: [owner] });
    tell(ctx, owner, 'moved', file, me.id);
  }
}

// /agent/seats. 고치기 직전. seen 은 훅이 본 지금 파일 { 파일: { hash, at } }, edit 은 편집 도구인지
export function claim(hub, run, body) {
  return hub.store.tx(() => {
    const ctx = context(hub, run);
    // 아직 도는 명령이 이미 덮은 문서면 되살린 뒤에 고치게 한다
    const docs = { copies: [] };
    if (!body.scope && !body.done && !run.ended_at) for (const file of body.files.filter(docOf)) guardDoc(ctx, file, docs);
    const answered = claimFiles(ctx, body);
    return docs.copies.length ? { ...answered, copies: [...docs.copies, ...answered.copies ?? []] } : answered;
  });
}
function claimFiles(ctx, body) {
  const { hub, run } = ctx;
  return hub.store.tx(() => {
    if (!body.scope && body.seen && !run.ended_at && ctx.me.status === 'running') takeDoubted(ctx, body.files, body.seen);
    const taken = takeSeats(hub, run, body);
    if (!taken.ok || body.scope || !body.seen) return taken;
    const files = body.files.filter((file) => body.seen[file] && !docOf(file));
    const mineOf = (file) => heldIn(hub, ctx.projectId).find((seat) => seat.assignment_id === ctx.me.id && same(seat.path, file));
    const [since, late] = [runningSince(ctx), { restore: [], copies: [] }];
    const isBack = (file) => late.restore.some((item) => same(item.path, file));
    const above = ancestorIds(hub, ctx.me);
    for (const file of files) {
      const mine = mineOf(file);
      let kept = { kept_hash: body.seen[file].hash, kept_run: run.id };
      // 담당이 고친 것을 작업자가 처음 이어 고친다. 그 사이 옆의 명령이 덮었으면 담당의 내용부터 되살린다
      const given = mine?.kept_at == null ? latest(heldIn(hub, ctx.projectId).filter((seat) => above.includes(seat.assignment_id) && same(seat.path, file))) : null;
      if (given?.kept_at != null && given.kept_hash !== kept.kept_hash) {
        changedUnder(ctx, given, { path: file, ...body.seen[file] }, late);
        if (isBack(file)) kept = { kept_hash: given.kept_hash, kept_run: given.kept_run };
      }
      // 아직 도는 명령이, 그동안 끝난 배정의 파일을 이미 덮었다
      if (mine?.kept_at == null) tellLate(ctx, ctx.me.id, file, kept.kept_hash, since, late);
      // 폴더를 통째로 쥐고 있어도 내용은 파일마다 적는다
      if (!mine) hub.store.insert('seats', { project_id: projectIdOf(hub, ctx.projectId), copy_id: copyIdOf(ctx.projectId), assignment_id: ctx.me.id, path: file, created_at: hub.now(), ...kept, kept_at: hub.now() });
      else if (mine.kept_at === null) settle(ctx, mine, kept.kept_hash, kept);
    }
    const looked = look(ctx, files.filter((file) => !isBack(file)).map((file) => ({ path: file, ...body.seen[file] })));
    const [restore, copies] = [[...late.restore, ...looked.restore], [...late.copies, ...looked.copies]];
    // 확실하지 않게 쥐고 있던 파일을 옆이 또 바꿔 자리가 넘어갔다. 옆이 쥔 다른 파일처럼 기다린다
    if (files.some((file) => !mineOf(file))) return { ...takeSeats(hub, run, body), restore, copies };
    if (body.edit) for (const file of files) hub.store.update('seats', mineOf(file).id, { edit_at: hub.now() });
    return { ...taken, restore, copies };
  });
}

const PHASES = {
  // 바꿀 수 있는 셸 명령이 시작한다
  start({ hub, run }, { callId, effect, at }) { hub.store.run('INSERT OR IGNORE INTO works (run_id, call_id, effect, since) VALUES (?, ?, ?, ?)', run.id, callId, effect, at ?? hub.now()); return {}; },
  // 끝났다. 살펴볼 파일을 알려 준다: 누가 쥐었든 내용을 적어 둔 자리 모두
  end({ hub, run, projectId }, { callId, at }) {
    const work = hub.store.one('SELECT * FROM works WHERE run_id = ? AND call_id = ?', run.id, callId);
    if (!work) return {};
    hub.store.update('works', work.id, { until: at ?? hub.now() });
    return { since: work.since, held: keptOf(hub, projectId) };
  },
  // 훅이 살펴본 결과. found: [{ path, hash, at }]. 없어진 파일은 hash 와 at 이 null
  found: (ctx, { callId, found }) => answer(ctx, look(ctx, found, ctx.hub.store.one('SELECT * FROM works WHERE run_id = ? AND call_id = ?', ctx.run.id, callId))),
  // 편집 도구가 고치지 못했다. 그 사이 옆이 바꾼 것일 수도 있어 내용은 새로 적지 않는다
  failed(ctx, { files }) {
    for (const seat of heldIn(ctx.hub, ctx.projectId)) if (seat.edit_at && seat.assignment_id === ctx.me.id && files.some(({ path: file }) => same(file, seat.path))) ctx.hub.store.update('seats', seat.id, { edit_at: 0 });
    return answer(ctx);
  },
  // 편집 도구가 고치기를 마쳤다. 이제 확실히 이 배정의 것이다
  edited(ctx, { files }) {
    for (const { path: file, hash } of files.filter((item) => !docOf(item.path))) {
      const seat = heldIn(ctx.hub, ctx.projectId).find((item) => item.assignment_id === ctx.me.id && same(item.path, file));
      if (seat) settle(ctx, seat, hash, { edit_at: 0, unsure: null }); // null 은 편집 도구로 고친 적이 없는 것이다
    }
    return answer(ctx);
  },
};
const keptOf = (hub, projectId) => [...[...Map.groupBy(heldIn(hub, projectId).filter((seat) => seat.kept_at !== null), (seat) => seat.path.toLowerCase()).values()].map(latest).map((seat) => ({ path: seat.path, hash: seat.kept_hash, at: seat.kept_at })), ...keptDocs(hub, projectId)];

// /agent/work. 명령과 고치기의 시작과 끝
export const track = (hub, run, body) => hub.store.tx(() => (run.ended_at || !Object.hasOwn(PHASES, body.phase) ? {} : PHASES[body.phase](context(hub, run), body)));

// 실행이 끝났다. 멈추거나 끊긴 명령은 끝난 뒤의 훅이 없고, 덮은 스크립트가 아직 돌면 쥔 쪽이 먼저 끝나 자리를 놓을 수도 있어 서버가 직접 살핀다. 되돌려 놓은 것을 반영한 changes 를 돌려준다
export function keepAtExit(hub, run, changes) {
  if (!hub.runner.dir) return changes; // 메모리 안에서 도는 시험
  try { return lookAtExit(hub, run, changes); } catch (error) { console.error('쥔 파일을 살피지 못함', error); return changes; } // 실행을 마무리하는 일은 이어지게 한다
}
function lookAtExit(hub, run, changes) {
  const ctx = context(hub, run);
  const files = new KeptFiles({ root: folderOf(hub, ctx.me), runs: path.dirname(hub.runner.dir(run.id)), runId: run.id, outputs: path.dirname(hub.runner.outputDir(run.assignment_id)), pool: hub.blobs });
  const out = look(ctx, files.changed(keptOf(hub, ctx.projectId)));
  // 도중에 멈춘 내 명령이, 그동안 끝난 배정의 파일을 덮었을 수도 있다
  for (const work of hub.store.all("SELECT * FROM works WHERE run_id = ? AND until IS NULL AND effect = 'any'", run.id)) {
    for (const { path: file } of changes.filter((change) => !change.touched && !docOf(change.path) && endedSeat(ctx, change.path, work.since))) {
      const now = files.stateOf(path.join(files.root, file));
      // 내용을 적은 자리는 위에서 보았다
      if (now && !out.held.some((seat) => seat.kept_at !== null && overlaps([seat.path], [file]))) lookAt(ctx, { path: file, ...now }, work, out);
    }
  }
  const failed = files.putBack(out, (text) => console.error('되돌려 놓지 못함', text));
  const back = new Map(out.restore.filter((item) => !failed.includes(item.path)).map((item) => [item.path.toLowerCase(), item]));
  return changes.flatMap((change) => {
    const item = back.get(change.path.toLowerCase());
    if (!item) return [change];
    const after = item.hash === null ? null : hub.blobs.put(files.read(item.run, item.hash));
    return after === change.before && !change.lost ? [] : [{ ...change, after }];
  });
}
