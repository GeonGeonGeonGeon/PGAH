// 배정이 고칠 수 있는 경로. 프로젝트 기준 상대 경로로 맞춘다. 경로가 겹치는 배정도 함께 돌고, 같은 파일은 seats.js 가 차례를 지킨다(3-6).
import path from 'node:path';
import { LOCKING, RuleError, descendantsOf } from './states.js';
import { sweepingIds } from './sweeps.js';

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

// 지금 원본의 파일을 고칠 수 있는 배정. 제 사본에서 일하는 배정은 원본을 고치지 않는다. 멈춘 배정도 프로세스가 끝날 때까지는 파일을 고칠 수 있어 자리를 지킨 것으로 본다
export const holdersOf = (hub, projectId) => hub.store.all(`SELECT a.* FROM assignments a JOIN issues i ON i.id = a.issue_id
    WHERE i.project_id = ? AND a.copy_id IS NULL AND a.read_only = 0 AND (a.status IN (${LOCKING.map((status) => `'${status}'`).join(',')})
      OR a.id IN (SELECT assignment_id FROM runs WHERE status IN ('starting', 'running'))
      OR a.id IN (SELECT value FROM json_each(?))) ORDER BY a.id`, projectId, JSON.stringify(sweepingIds(hub)));

// 실행 중인 하위 배정이 맡은 경로. 위의 담당은 그동안 여기를 고치지 못한다
export const lockedByChildren = (hub, id) => descendantsOf(hub, id)
  .filter((item) => !item.read_only && [...LOCKING, 'queued', 'returned'].includes(item.status)).flatMap((item) => item.paths);
