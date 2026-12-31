// 되돌릴 내용 셈하기. 앞 내용으로 통째로 돌리지 않고, 고른 일의 변경만 지금 내용에서 뺀다. 그 뒤나 사이에 다른 작업이나 사용자가 고친 것은 남는다.
// 빼낼 수 없으면 까닭을 알린다. 누구의 변경이 남고 누구와 겹쳤는지도 여기서 가린다. 셈만 하고, 쓰는 것은 undo.js 가 한다.
import fs from 'node:fs';
import path from 'node:path';
import { descendantsOf, projectOf } from './states.js';
import { docOf } from './doc-seats.js';
import { hashFile } from '../store/blobs.js';
import { MergeError, mergeFiles, removeChange } from '../shared/merge.js';

const readNow = (file) => { try { return fs.readFileSync(file); } catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null; throw error; } };
const read = (hub, hash) => (hash === null ? null : hub.blobs.read(hash));
const isKept = (hub, hash) => hash === null || hub.blobs.has(hash);

// 대상 변경을 파일마다 묶는다. 처음 바뀌기 전 내용이 원본이고, 마지막에 바뀐 내용이 지금 있어야 할 내용이다.
// 사이에 남의 변경이 끼어 있을 수 있어, 이어진 것끼리 묶은 steps 를 하나씩 뺀다. landed 는 사본에서 합쳐 넣은 변경이 든 파일이다.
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

// 이 프로젝트에서 이 파일을 고친 기록 모두. 되돌린 것도 든다
const rowsOf = (hub, projectId, file) => hub.store.all('SELECT s.* FROM snapshots s JOIN issues i ON i.id = s.issue_id WHERE i.project_id = ? AND lower(s.path) = lower(?) ORDER BY s.id', projectId, file);
// 그 가운데 이 일의 뒤에, 사본이 원본과 똑같이 고친 것이 있는 남의 기록
const twinsOf = (hub, projectId, entry) => rowsOf(hub, projectId, entry.path).filter((row) => row.id > entry.rows[0] && !row.undo_id && row.own && !entry.rows.includes(row.id));

// ── 똑같이 고친 줄 ──
const MAX_EDITS = 600;
const hasWord = (line) => /[\p{L}\p{N}]/u.test(line);
const linesOf = (data) => { const lines = (data ?? '').toString('utf8').split('\n').map((line) => line.replace(/\r$/, '')); if (lines.at(-1) === '') lines.pop(); return lines; };

// a 의 줄마다 b 의 몇째 줄로 남아 있는지. 없으면 -1. 같은 글이 여러 곳에 있을 수 있어 자리까지 맞춰 본다(Myers). 너무 다르면 글만 본다
function placesIn(a, b) {
  const places = a.map(() => -1);
  const trace = [];
  const reach = new Map([[1, 0]]);
  for (let d = 0; d <= Math.min(a.length + b.length, MAX_EDITS); d += 1) {
    const step = new Map();
    trace.push(step);
    for (let k = -d; k <= d; k += 2) {
      const from = k === -d || (k !== d && reach.get(k - 1) < reach.get(k + 1)) ? k + 1 : k - 1;
      const start = from > k ? reach.get(from) : reach.get(from) + 1;
      let x = start;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x += 1;
      reach.set(k, x);
      step.set(k, { start, end: x, from });
      if (x < a.length || x - k < b.length) continue;
      for (let [at, line] = [d, k]; at >= 0; at -= 1) {
        const run = trace[at].get(line);
        for (let i = run.start; i < run.end; i += 1) places[i] = i - line;
        line = run.from;
      }
      return places;
    }
  }
  const first = new Map(b.map((line, index) => [line, index]));
  return a.map((line) => first.get(line) ?? -1);
}

// base 를 theirs 로 고치며 더한 줄이 now 에는 있는데 result 에서 없어지거나, 뺀 줄이 다시 생기는가. 그 뒤에 남이 고친 다른 줄은 상관하지 않는다
function losesLine([base, theirs, now, result]) {
  const places = placesIn(base, theirs);
  const stayed = new Set(places);
  const [had, left] = [placesIn(theirs, now), placesIn(theirs, result)];
  const isAdded = (index) => !stayed.has(index) && hasWord(theirs[index]);
  if (theirs.some((_, index) => isAdded(index) && had[index] >= 0 && left[index] < 0)) return true;
  const [hidden, back] = [placesIn(base, now), placesIn(base, result)];
  return base.some((line, index) => {
    if (places[index] >= 0 || !hasWord(line) || hidden[index] >= 0 || back[index] < 0) return false;
    // 다른 글로 갈아 쓴 줄이면 그 글이 남아 있을 때만 그 작업의 것이다. 겹친 것을 풀며 버렸을 수 있다
    const [from, to] = [places.findLast((place, at) => at < index && place >= 0) ?? -1, places.find((place, at) => at > index && place >= 0) ?? theirs.length];
    const fresh = theirs.map((_, at) => at).slice(from + 1, to).filter(isAdded);
    return !fresh.length || fresh.some((at) => had[at] >= 0);
  });
}

// 뒤에 합친 다른 작업도 같은 줄을 똑같이 고쳤는가. 합칠 때 하나로 합쳐져 뒤 작업의 변경에는 보이지 않으므로, 합치기 전 그 사본이 고친 것(own)이 결과에도 남는지 본다
async function sharedWith(hub, projectId, entry, now, result) {
  const later = twinsOf(hub, projectId, entry);
  for (const row of later) {
    for (const [base, theirs] of row.own) {
      if (![base, theirs].every((hash) => isKept(hub, hash))) continue;
      const has = async (data) => (await mergeFiles([{ name: entry.path, base: read(hub, base), ours: data, theirs: read(hub, theirs) }])).files[0].state === 'same';
      const all = [read(hub, base), read(hub, theirs), now, result];
      if ((await has(now) && !await has(result)) || (!all.some((data) => data?.includes(0)) && losesLine(all.map(linesOf)))) return row;
    }
  }
  return null;
}

// ── 변경만 빼기 ──
// 되돌릴 일을 시작하기 전의 내용. 앞서 있던 다른 작업을 이 일이 끝난 뒤에 되돌렸으면 그것도 뺀다. 안 그러면 되돌린 것이 되살아난다. 셈할 수 없으면 undefined
export async function startOf(hub, project, entry) {
  const all = rowsOf(hub, project.id, entry.path);
  const { created_at: at } = all.find((row) => row.id === entry.rows[0]);
  const first = docOf(entry.path) ? timelineOf(hub, project, entry).start : entry.steps[0].before;
  if (!isKept(hub, first)) return undefined;
  const gone = all.filter((row) => row.id < entry.rows[0] && row.undo_id && hub.store.get('undos', row.undo_id).created_at >= at);
  if (!gone.length) return first;
  try {
    let data = read(hub, first);
    for (const row of gone.toReversed()) {
      if (![row.before_hash, row.after_hash].every((hash) => isKept(hub, hash))) return undefined;
      const { files: [result] } = await removeChange([{ name: entry.path, before: read(hub, row.before_hash), after: read(hub, row.after_hash), now: data }]);
      if (result.state === 'clash') return undefined;
      data = result.data;
    }
    return data === null ? null : hub.blobs.put(data);
  } catch (error) { if (error instanceof MergeError) return undefined; throw error; }
}

// 셈할 것 없이 앞 내용으로 돌리면 되는가. 지금 내용이 이 일이 마지막으로 쓴 그대로이고 사이에 남이 고친 것도 없거나, 이미 앞 내용이다. 이때는 git 이 없어도 된다
export const isPlain = (hub, project, entry, now) => !entry.landed
  && (now === entry.original || (now === entry.expected && entry.steps.length === 1 && !twinsOf(hub, project.id, entry).length));

async function without(hub, project, entry) {
  const now = readNow(path.join(project.path, entry.path));
  const nowHash = now === null ? null : hub.blobs.put(now);
  const start = await startOf(hub, project, entry);
  if (!entry.landed && start === nowHash) return { now: nowHash, start, original: nowHash };
  // 뒤에 한 것부터 뺀다
  let data = now;
  for (const { before, after } of entry.steps.toReversed()) {
    if (!isKept(hub, before) || !isKept(hub, after)) return { now: nowHash, start, why: `${entry.path} 는 작업 뒤에 또 바뀌었는데, 견줄 중간 내용이 정리되어 이 작업의 변경만 가려낼 수 없습니다` };
    const { files: [result] } = await removeChange([{ name: entry.path, before: read(hub, before), after: read(hub, after), now: data }]);
    if (result.state === 'clash') return { now: nowHash, start, why: `${entry.path} 는 이 작업이 고친 곳을 다른 작업이나 사용자가 또 고쳐, 이것만 되돌릴 수 없습니다(${result.why})` };
    data = result.data;
  }
  const by = await sharedWith(hub, project.id, entry, now, data);
  if (by) {
    // 다른 문제에서 똑같이 고치기만 한 배정은 그 문제에 바뀐 파일로 보이지 않아 먼저 되돌릴 수 없다
    const isHidden = by.before_hash === by.after_hash && by.issue_id !== hub.store.get('snapshots', entry.rows[0]).issue_id;
    return { now: nowHash, start, by: [by.assignment_id], isHidden, why: `${entry.path} 에는 뒤에 합친 배정 #${by.assignment_id} ${hub.store.get('assignments', by.assignment_id).name} 도 똑같이 고친 줄이 있어, 이것만 되돌리면 그쪽의 수정까지 사라집니다` };
  }
  return { now: nowHash, start, original: data === null ? null : hub.blobs.put(data) };
}

// previewUndo 와 applyUndo 에 넘길 것: 파일(소문자) → { now, start, original } 또는 { now, start, why }. 앞 내용으로 돌리면 되는 파일은 들지 않는다
export async function landedUndo(hub, scope) {
  const project = projectOf(hub, scope.issueId);
  const found = new Map();
  if (!project) return found;
  for (const entry of gather(hub, scope)) {
    if (entry.lost || docOf(entry.path) || isPlain(hub, project, entry, hashFile(path.join(project.path, entry.path)))) continue;
    const add = (item) => found.set(entry.path.toLowerCase(), item);
    try { add(await without(hub, project, entry)); } catch (error) {
      if (!(error instanceof MergeError)) throw error;
      const now = readNow(path.join(project.path, entry.path));
      add({ now: now === null ? null : hub.blobs.put(now), start: await startOf(hub, project, entry), why: `${entry.path} 는 작업 뒤에 또 바뀌었는데, 줄을 견주는 프로그램(git)을 쓸 수 없어 이 작업의 변경만 가려내지 못했습니다` });
    }
  }
  return found;
}

// ── 누가 고친 줄인지 ──
const MAX_TEXT = 2 * 1024 * 1024;
const [BASE, MINE, BACK] = ['처음부터 있던 줄', '되돌릴 일', '되돌리기']; // 나머지는 배정 번호이고, 기록에 없는 변경은 null(사용자)이다

// 되돌릴 일의 첫 변경부터 이 파일이 바뀐 차례 { start, events: [{ before, after, who, twin }] }
function timelineOf(hub, project, entry) {
  const mine = new Set(entry.rows);
  const rows = rowsOf(hub, project.id, entry.path);
  const doc = docOf(entry.path);
  if (doc) {
    // 여럿이 번갈아 고치는 설명 문서는 고칠 때마다 적은 조각이 정확하다(doc-seats.js)
    const log = hub.store.setting(`doc:${project.id}:${doc}`)?.log ?? [];
    const runs = new Set(rows.filter((row) => mine.has(row.id)).map((row) => row.run_id));
    const whoOf = (run) => (runs.has(run) ? MINE : hub.store.get('runs', run ?? 0)?.assignment_id ?? null);
    const from = log.findIndex((item) => runs.has(item.run));
    if ([...runs].every((run) => log.some((item) => item.run === run))) return { start: log[from].before, events: log.slice(from).map((item) => ({ before: item.before, after: item.after, who: item.hide ? BACK : whoOf(item.run ?? item.show?.[0]), twin: Boolean(item.own) })) };
  }
  const events = rows.filter((row) => row.id >= entry.rows[0]).map((row) => ({ at: row.created_at, before: row.before_hash, after: row.after_hash, who: mine.has(row.id) ? MINE : row.assignment_id, twin: Boolean(row.own) }));
  // 취소한 되돌리기는 그사이의 일까지 없던 것과 같다
  const undos = hub.store.all('SELECT u.* FROM undos u JOIN issues i ON i.id = u.issue_id WHERE i.project_id = ? AND u.created_at >= ? ORDER BY u.id', project.id, events[0].at)
    .flatMap((undo) => undo.items.filter((item) => item.path.toLowerCase() === entry.path.toLowerCase()).map((item) => ({ at: undo.created_at, until: undo.reverted_at, before: item.from, after: item.to, who: BACK })));
  const reverted = undos.filter((item) => item.until);
  return { start: entry.steps[0].before, events: [...events, ...undos.filter((item) => !item.until)].filter((item) => !reverted.some(({ at, until }) => item.at > at && item.at < until)).sort((a, b) => a.at - b.at) };
}

// 줄마다 임자를 적은 글을 다음 내용으로 옮긴다. lines: [{ text, by, over }], over 는 앞의 줄을 갈아 쓴 줄. cuts 는 줄 사이마다 거기서 줄을 지운 임자들. dropped 는 없어진 줄의 임자
function follow({ lines, cuts, dropped }, next, by, hits) {
  const places = placesIn(lines.map((line) => line.text), next);
  const made = next.map((text) => ({ text, by: by === BACK ? dropped.get(text) ?? BACK : by, over: false }));
  const left = Array.from({ length: next.length + 1 }, () => new Set());
  let [i, j] = [0, 0];
  for (let at = 0; at <= lines.length; at += 1) {
    const to = at < lines.length ? places[at] : next.length;
    if (to < j) continue; // 없어진 줄. 너무 달라 글만 본 때에는 차례가 뒤바뀐 줄도 없어진 것으로 본다
    const gone = lines.slice(i, at);
    const near = cuts.slice(i, at + 1);
    for (const cut of near) for (const who of cut) left[j].add(who);
    if (gone.length || to > j) {
      // git 은 맞닿은 줄을 고친 것도 겹친 것으로 본다
      if (by !== MINE && by !== BACK && (lines.slice(Math.max(0, i - 1), at + 1).some((line) => line.by === MINE) || near.some((cut) => cut.has(MINE)))) hits.add(by);
      const isOver = gone.some((line) => line.over || line.by === BASE);
      if (to === j && (isOver || by === MINE)) left[j].add(by);
      for (const line of made.slice(j, to)) line.over = isOver;
      for (const line of gone) dropped.set(line.text, line.by);
    }
    if (at < lines.length) made[to] = lines[at];
    [i, j] = [at + 1, to + 1];
  }
  return { lines: made, cuts: left, dropped };
}

// by: 되돌릴 일 뒤에 그 줄이나 바로 옆을 고친 임자들. stays: result 로 되돌려도 변경이 남는 임자들. 배정 번호이고, 사용자이거나 모르면 null 이다.
// 글이 아니거나 보관본이 없어 줄을 볼 수 없으면 그 뒤에 고친 임자 모두로 답한다. start 는 작업 전의 내용이고, 모르면 주지 않는다
export function ownersOf(hub, project, entry, { now, result, start }) {
  const { start: first, events } = timelineOf(hub, project, entry);
  const isClean = result === undefined || result === (start === undefined ? first : start); // 남의 변경이 남지 않는다
  const live = new Set(rowsOf(hub, project.id, entry.path).filter((row) => !row.undo_id && !entry.rows.includes(row.id)).map((row) => row.assignment_id));
  const steps = [];
  let last = first;
  for (const { before, after, who, twin } of [...events, { before: now, after: now, who: BACK }]) {
    if (before !== last) steps.push({ after: before, who: null });
    steps.push({ after, who, twin, isSame: before === after });
    last = after;
  }
  const isOther = (who) => who === null || live.has(who);
  const others = new Set(steps.filter((step) => isOther(step.who) && (!step.isSame || step.twin)).map((step) => step.who));
  const textOf = (hash) => {
    if (!isKept(hub, hash)) return null;
    const data = read(hub, hash);
    return data && (data.length > MAX_TEXT || data.includes(0)) ? null : linesOf(data);
  };
  const [hits, owners] = [new Set(), new Set()];
  const texts = [first, ...steps.map((step) => step.after), ...(result === undefined ? [] : [result])].map(textOf);
  if (texts.every(Boolean)) {
    let state = { lines: texts[0].map((text) => ({ text, by: BASE, over: false })), cuts: Array.from({ length: texts[0].length + 1 }, () => new Set()), dropped: new Map() };
    for (const [index, { who }] of steps.entries()) state = follow(state, texts[index + 1], who, hits);
    if (result !== undefined) state = follow(state, texts.at(-1), BACK, hits);
    for (const who of [...state.lines.map((line) => line.by), ...state.cuts.flatMap((cut) => [...cut])]) owners.add(who);
    if (owners.has(MINE)) for (const step of steps) if (step.twin) owners.add(step.who); // 똑같이 고친 줄은 앞에 고친 쪽의 것으로 보인다
  }
  const isBack = steps.some((step) => step.who === BACK && !step.isSame);
  const pick = (found, none) => { const list = [...others].filter((who) => found.has(who)); return list.length ? list : others.size ? [...others] : none; };
  return { by: pick(hits, [null]), stays: isClean ? [] : pick(owners, isBack ? [] : [null]) };
}
