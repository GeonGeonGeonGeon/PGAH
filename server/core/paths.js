// 배정이 고칠 수 있는 경로. 프로젝트 기준 상대 경로로 맞추고, 겹치면 뒤의 배정이 기다린다(3-6).
import path from 'node:path';
import { LOCKING, RuleError, ancestorIds, descendantsOf } from './states.js';

// 'src/**', './src/', 절대 경로 → 'src'. 글롭이 중간에 있으면 그 앞 폴더까지로 넓혀 본다
export function normalizePath(value, root) {
  let text = String(value).trim().replace(/\\/g, '/');
  const glob = text.search(/[*?[{]/);
  if (glob >= 0) text = text.slice(0, text.lastIndexOf('/', glob) + 1);
  const relative = path.relative(root, path.resolve(root, text || '.')).replace(/\\/g, '/');
  if (relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) throw new RuleError(`프로젝트 밖 경로는 배정할 수 없습니다: ${value}`);
  return relative || '.';
}
export const normalizePaths = (values, root) => [...new Set((values ?? []).map((value) => normalizePath(value, root)))];

const key = (value) => value.toLowerCase();
const contains = (outer, inner) => outer === '.' || key(inner) === key(outer) || key(inner).startsWith(`${key(outer)}/`);
export const covers = (paths, file) => paths.some((item) => contains(item, file));
export const overlaps = (a, b) => a.some((x) => b.some((y) => contains(x, y) || contains(y, x)));
export const outsideOf = (allowed, wanted) => wanted.filter((item) => !covers(allowed, item));

// 이 배정보다 먼저 온, 경로가 겹치는 배정. earlier 는 이번에 먼저 줄 선(경로 때문에 멈춘) 배정들
export function pathBlocker(hub, assignment, projectId, earlier = []) {
  if (assignment.read_only || !assignment.paths.length) return null;
  const family = new Set([assignment.id, ...ancestorIds(hub, assignment), ...descendantsOf(hub, assignment.id).map((item) => item.id)]);
  const holders = hub.store.all(`SELECT a.* FROM assignments a JOIN issues i ON i.id = a.issue_id
    WHERE i.project_id = ? AND a.read_only = 0 AND a.status IN (${LOCKING.map((status) => `'${status}'`).join(',')}) ORDER BY a.id`, projectId);
  const blocker = holders.find((item) => !family.has(item.id) && overlaps(item.paths, assignment.paths));
  if (blocker) return blocker;
  // 앞에서 기다리는 배정을 뒤의 배정이 계속 앞지르지 않게 한다. 하위 배정은 위의 배정이 이미 자리를 잡았으므로 뺀다
  if (assignment.role !== 'lead') return null;
  return earlier.find((item) => !family.has(item.id) && overlaps(item.paths, assignment.paths)) ?? null;
}

// 실행 중인 하위 배정이 맡은 경로. 위의 담당은 그동안 여기를 고치지 못한다
export const lockedByChildren = (hub, id) => descendantsOf(hub, id)
  .filter((item) => !item.read_only && [...LOCKING, 'queued', 'returned'].includes(item.status)).flatMap((item) => item.paths);
