// 실행이 바꾼 파일. 서버가 작업 전후를 직접 비교한 결과라 보고보다 앞선다(6장, 부록 B).
import { covers } from './paths.js';
import { descendantsOf } from './states.js';

// 같은 시간에 같은 프로젝트에서 고치던 다른 배정
function neighbours(hub, run, projectId) {
  return hub.store.all(`SELECT DISTINCT a.* FROM assignments a JOIN issues i ON i.id = a.issue_id JOIN runs r ON r.assignment_id = a.id
    WHERE i.project_id = ? AND a.read_only = 0 AND a.id <> ? AND r.started_at <= ? AND (r.ended_at IS NULL OR r.ended_at >= ?)`,
  projectId, run.assignment_id, hub.now(), run.started_at);
}

// 전체 보관은 폴더 전체를 비교하므로, 남이 맡은 경로의 변경은 이 배정의 것으로 세지 않는다
export function recordChanges(hub, run, assignment, projectId, changes) {
  if (!changes?.length) return;
  const others = neighbours(hub, run, projectId);
  for (const change of changes) {
    const own = covers(assignment.paths, change.path);
    if (!change.touched && others.some((other) => covers(other.paths, change.path) && (!own || other.parent_id === assignment.id))) continue;
    hub.store.insert('snapshots', {
      issue_id: run.issue_id, assignment_id: assignment.id, run_id: run.id, path: change.path,
      before_hash: change.before, after_hash: change.after, lost: Boolean(change.lost), outside: !own, created_at: hub.now(),
    });
  }
}

export const changesOf = (hub, where, id) => hub.store.all(`SELECT * FROM snapshots WHERE ${where} = ? AND undo_id IS NULL ORDER BY id`, id);

// 배정이 바꾼 파일을 보고와 대조. 바뀐 파일에는 아래 배정이 바꾼 것도 들어가고, 빠뜨렸는지는 자기가 바꾼 것만 본다
export function compareFiles(hub, assignment, reported) {
  const own = changesOf(hub, 'assignment_id', assignment.id);
  const rows = [...own, ...descendantsOf(hub, assignment.id).flatMap((item) => changesOf(hub, 'assignment_id', item.id))];
  const files = [...new Set(rows.map((row) => row.path))];
  // 폴더째 지웠을 때처럼 폴더로 적은 보고도 인정한다. 프로젝트 전체를 뜻하는 '.' 은 뺀다
  const clean = (list) => list.map((file) => file.replace(/\\/g, '/').replace(/^\.\/|\/+$/g, '')).filter((file) => file && file !== '.');
  const said = clean(reported);
  // 다시 낸 보고에는 이번에 고친 것만 적기도 한다. 앞 보고에 적은 파일은 빠뜨린 것으로 보지 않는다
  const before = hub.store.all('SELECT body_json FROM reports WHERE assignment_id = ?', assignment.id).flatMap((report) => clean(report.body.changedFiles ?? []));
  return {
    changed: files,
    outside: [...new Set(rows.filter((row) => row.outside).map((row) => row.path))],
    unreported: assignment.role === 'owner' ? [] : [...new Set(own.map((row) => row.path))].filter((file) => !covers([...said, ...before], file)),
    unfounded: said.filter((file) => !files.some((real) => covers([file], real))),
  };
}
