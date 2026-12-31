// 변경 보기에 보낼 자료. 문제 하나에서 바뀐 파일마다 처음 내용과 마지막 내용을 견준다.
import { RuleError, labelsOf } from './states.js';
import { countLines } from '../shared/line-diff.js';

const MAX_TEXT = 2 * 1024 * 1024;
const counted = new Map(); // 보관본은 바뀌지 않으므로 센 값을 기억해 둔다

function readText(hub, hash) {
  if (hash === null) return { text: null };
  if (!hub.blobs.has(hash)) return { missing: true };
  const data = hub.blobs.read(hash);
  if (data.length > MAX_TEXT) return { big: true };
  if (data.subarray(0, 8000).includes(0)) return { binary: true };
  return { text: data.toString('utf8') };
}

export function pairOf(hub, before, after) {
  const [a, b] = [readText(hub, before), readText(hub, after)];
  const why = a.missing || b.missing ? '닫은 지 오래된 문제라 보관본을 정리했습니다' : a.big || b.big ? '너무 큰 파일입니다' : a.binary || b.binary ? '글이 아닌 파일입니다' : null;
  return { before: a.text ?? null, after: b.text ?? null, why };
}

function countOf(hub, before, after) {
  const key = `${before}:${after}`;
  if (!counted.has(key)) {
    const pair = pairOf(hub, before, after);
    if (counted.size > 5000) counted.clear();
    counted.set(key, pair.why ? null : countLines(pair.before ?? '', pair.after ?? ''));
  }
  return counted.get(key);
}

// 오래된 문제의 보관본은 정리됐을 수 있다
const isKept = (hub, hash) => hash === null || hub.blobs.has(hash);

// 파일마다 묶기. 되돌린 것은 남은 변경이 없을 때만 '되돌림' 으로 보인다
function gather(hub, issueId) {
  const files = new Map();
  for (const row of hub.store.all('SELECT * FROM snapshots WHERE issue_id = ? ORDER BY id', issueId)) {
    const key = row.path.toLowerCase();
    const entry = files.get(key) ?? { path: row.path, live: [], undone: [] };
    (row.undo_id ? entry.undone : entry.live).push(row);
    files.set(key, entry);
  }
  return [...files.values()].map((entry) => {
    const rows = entry.live.length ? entry.live : entry.undone;
    return { path: entry.path, before: rows[0].before_hash, after: rows.at(-1).after_hash, rows, state: rows.some((row) => row.lost) ? 'lost' : !entry.live.length ? 'undone' : isKept(hub, rows[0].before_hash) ? 'changed' : 'gone' };
  }).filter((entry) => entry.state !== 'changed' || entry.before !== entry.after).sort((a, b) => a.path.localeCompare(b.path));
}

export const netChanges = (hub, issueId) => gather(hub, issueId).filter((item) => item.state !== 'undone');
export const countFiles = (hub, issueId) => netChanges(hub, issueId).length;

export function changesView(hub, issueId) {
  const files = gather(hub, issueId);
  const names = labelsOf(hub, issueId);
  const goals = new Map(hub.store.all('SELECT id, goal FROM assignments WHERE issue_id = ?', issueId).map((item) => [item.id, item.goal]));
  // 바뀐 까닭으로 보일, 배정마다의 마지막 보고. 파일마다 읽지 않게 한 번에 읽는다
  const summaries = new Map(hub.store.all('SELECT assignment_id, summary FROM reports WHERE id IN (SELECT max(r.id) FROM reports r JOIN assignments a ON a.id = r.assignment_id WHERE a.issue_id = ? GROUP BY r.assignment_id)', issueId).map((item) => [item.assignment_id, item.summary]));
  const scopes = new Map();
  for (const file of files) if (file.state !== 'undone') for (const id of new Set(file.rows.map((row) => row.assignment_id))) scopes.set(id, (scopes.get(id) ?? 0) + 1);
  return {
    files: files.map(({ path, before, after, rows, state }) => ({
      path, state, kind: before === null ? 'added' : after === null ? 'deleted' : 'changed', outside: rows.some((row) => row.outside), unsure: rows.some((row) => row.unsure),
      count: state === 'lost' ? null : countOf(hub, before, after), by: [...new Set(rows.map((row) => row.assignment_id))].map((id) => ({ id, name: names.get(id), goal: goals.get(id), summary: summaries.get(id) ?? null })),
    })),
    scopes: [...scopes].map(([id, count]) => ({ id, name: names.get(id), count })),
    undos: hub.store.all('SELECT id, items_json, created_at FROM undos WHERE issue_id = ? AND reverted_at IS NULL ORDER BY id DESC', issueId).map((undo) => ({ id: undo.id, at: undo.created_at, files: undo.items.map((item) => item.path) })),
  };
}

export function fileDiff(hub, issueId, file) {
  const entry = gather(hub, issueId).find((item) => item.path === file);
  if (!entry) throw new RuleError('이 문제에서 바뀐 파일이 아닙니다');
  if (entry.state === 'lost') return { path: file, state: entry.state, before: null, after: null, why: '셸 명령으로 바뀌어 고치기 전 내용을 보관하지 못했습니다' };
  return { path: file, state: entry.state, ...pairOf(hub, entry.before, entry.after) };
}
