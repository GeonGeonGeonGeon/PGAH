// 사본에서 합쳐 넣은 변경의 되돌리기. 앞 내용으로 통째로 돌리지 않고 그 변경만 지금 내용에서 뺀다. 그 뒤에 다른 작업이나 사용자가 고친 것은 남는다.
// 빼낼 수 없으면 아무것도 바꾸지 않고 까닭을 알린다. 여기서는 셈만 하고, 쓰는 것은 undo.js 가 한다.
import fs from 'node:fs';
import path from 'node:path';
import { projectOf } from './states.js';
import { docOf } from './doc-seats.js';
import { gather } from './undo.js';
import { mergeFiles, removeChange } from '../shared/merge.js';

const ALONE = '이 파일만 직접 고쳐 주세요. 다른 파일은 하나씩 되돌릴 수 있습니다';
const HOW = `뒤에 고친 작업을 먼저 되돌리거나 ${ALONE}`;
const readNow = (file) => { try { return fs.readFileSync(file); } catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null; throw error; } };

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
  const later = hub.store.all('SELECT s.* FROM snapshots s JOIN issues i ON i.id = s.issue_id WHERE i.project_id = ? AND s.id > ? AND lower(s.path) = ? AND s.undo_id IS NULL AND s.own_json IS NOT NULL ORDER BY s.id', projectId, entry.rows[0], entry.path.toLowerCase())
    .filter((row) => !entry.rows.includes(row.id));
  const read = (hash) => (hash === null ? null : hub.blobs.read(hash));
  for (const row of later) {
    for (const [base, theirs] of row.own) {
      if ([base, theirs].some((hash) => hash !== null && !hub.blobs.has(hash))) continue;
      const has = async (data) => (await mergeFiles([{ name: entry.path, base: read(base), ours: data, theirs: read(theirs) }])).files[0].state === 'same';
      const all = [read(base), read(theirs), now, result];
      if ((await has(now) && !await has(result)) || (!all.some((data) => data?.includes(0)) && losesLine(all.map(linesOf)))) return row;
    }
  }
  return null;
}

async function without(hub, project, entry) {
  const now = readNow(path.join(project.path, entry.path));
  const read = (hash) => (hash === null ? null : hub.blobs.read(hash));
  const nowHash = now === null ? null : hub.blobs.put(now);
  let data = now;
  // 뒤에 한 것부터 뺀다
  for (const { before, after } of entry.steps.toReversed()) {
    const { files: [result] } = await removeChange([{ name: entry.path, before: read(before), after: read(after), now: data }]);
    if (result.state === 'clash') return { now: nowHash, why: `${entry.path} 는 이 작업이 고친 곳을 다른 작업이나 사용자가 또 고쳐, 이것만 되돌릴 수 없습니다(${result.why}). ${HOW}` };
    data = result.data;
  }
  const by = await sharedWith(hub, project.id, entry, now, data);
  if (by) {
    // 다른 문제에서 똑같이 고치기만 한 배정은 그 문제에 바뀐 파일로 보이지 않아 먼저 되돌릴 수 없다
    const how = by.before_hash === by.after_hash && by.issue_id !== hub.store.get('snapshots', entry.rows[0]).issue_id ? ALONE : HOW;
    return { now: nowHash, why: `${entry.path} 에는 뒤에 합친 배정 #${by.assignment_id} ${hub.store.get('assignments', by.assignment_id).name} 도 똑같이 고친 줄이 있어, 이것만 되돌리면 그쪽의 수정까지 사라집니다. ${how}` };
  }
  return { now: nowHash, original: data === null ? null : hub.blobs.put(data) };
}

// previewUndo 와 applyUndo 에 넘길 것: 파일(소문자) → { now, original } 또는 { now, why }. 합쳐 넣은 변경이 없으면 비어 있다
export async function landedUndo(hub, scope) {
  const project = projectOf(hub, scope.issueId);
  const found = new Map();
  if (!project) return found;
  for (const entry of gather(hub, scope)) if (entry.landed && !entry.lost && !docOf(entry.path)) found.set(entry.path.toLowerCase(), await without(hub, project, entry));
  return found;
}
