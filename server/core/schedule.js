// 준비된 배정을 바로 시작한다. 동시 실행 수는 제한하지 않고, 아래 이유가 있을 때만 기다리게 한다(7장).
import { LOCKING } from './states.js';
import { limitFor } from './limits.js';
import { modelFor } from './models.js';
import { pathBlocker } from './paths.js';
import { launch } from './runs.js';

export const HOLD_LABEL = { delay: '차례 기다림', limit: '한도 충전 기다림', paths: '같은 파일을 고치는 배정을 기다림', session: '앞의 대화가 끝나기를 기다림', model: '모델을 고르지 않음' };
const locking = LOCKING.map((status) => `'${status}'`).join(',');

function holdOf(hub, assignment, issue, pick, earlier) {
  if (assignment.not_before > hub.now()) return { hold: 'delay' };
  if (!pick) return { hold: 'model' };
  const limit = assignment.probe ? null : limitFor(hub, pick.provider, pick.model);
  if (limit) return { hold: 'limit', hold_ref: limit.id };
  // 같은 담당은 문제 하나에서 대화가 하나다. 멈추는 중인 앞 실행도 끝나기를 기다린다
  const twin = hub.store.one(`SELECT a.id FROM assignments a WHERE a.issue_id = ? AND a.id <> ? AND a.agent_id = ? AND a.status IN (${locking})`, issue.id, assignment.id, assignment.agent_id)
    ?? hub.store.one("SELECT assignment_id AS id FROM runs WHERE status IN ('starting', 'running') AND (assignment_id = ? OR assignment_id IN (SELECT id FROM assignments WHERE issue_id = ? AND agent_id = ?))", assignment.id, issue.id, assignment.agent_id);
  if (twin) return { hold: 'session', hold_ref: twin.id };
  const blocker = pathBlocker(hub, assignment, issue.project_id, earlier);
  return blocker ? { hold: 'paths', hold_ref: blocker.id } : null;
}

export function schedule(hub) {
  if (hub.paused) return;
  const ready = hub.store.all("SELECT a.* FROM assignments a JOIN issues i ON i.id = a.issue_id WHERE a.status IN ('queued', 'returned') AND i.status = 'open' ORDER BY a.ready_at, a.id");
  const earlier = [];
  for (const assignment of ready) {
    const issue = hub.store.get('issues', assignment.issue_id);
    // 시작한 배정은 처음 고른 모델로 끝까지 간다. 오너는 문제와 함께 사니, 이번 문제의 모델을 바꾸면 다음 턴부터 따른다
    const fixed = assignment.provider && !(assignment.role === 'owner' && issue.models);
    const pick = fixed ? { provider: assignment.provider, model: assignment.model, effort: assignment.effort } : modelFor(hub, issue, assignment);
    const wait = holdOf(hub, assignment, issue, pick, earlier);
    if (!wait) { launch(hub, assignment, issue, pick); continue; }
    if (wait.hold === 'paths') earlier.push(assignment);
    if (wait.hold !== assignment.hold || (wait.hold_ref ?? null) !== assignment.hold_ref) {
      hub.store.update('assignments', assignment.id, { hold: wait.hold, hold_ref: wait.hold_ref ?? null });
      hub.touch(issue.id);
    }
  }
}
