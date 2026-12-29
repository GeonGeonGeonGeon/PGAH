// 배정마다 하나씩 있는 우편함. 다음 턴에 전할 것을 모으고, 언제 깨울지 정한다(3-5).
import { childrenOf, isActive, move } from './states.js';
import { isAfter } from './after.js';

const URGENT = new Set(['assign', 'returned', 'question', 'failed', 'cancelled', 'answer', 'message', 'approval', 'nudge', 'resume', 'seats', 'edited', 'merge']);

export function post(hub, assignmentId, kind, body = {}) {
  return hub.store.insert('inbox', { assignment_id: assignmentId, kind, body, created_at: hub.now() });
}
export const pending = (hub, assignmentId) => hub.store.all('SELECT * FROM inbox WHERE assignment_id = ? AND run_id IS NULL ORDER BY id', assignmentId);
export const deliver = (hub, items, runId) => { for (const item of items) hub.store.update('inbox', item.id, { run_id: runId }); };
// 이어서 하라는 말. 전하지 못한 채 여러 번 멈췄어도 마지막 까닭 하나만 남긴다
export function postResume(hub, assignmentId, body) {
  const old = pending(hub, assignmentId).find((item) => item.kind === 'resume');
  if (old) hub.store.update('inbox', old.id, { body }); else post(hub, assignmentId, 'resume', body);
}
// 모델이 받기도 전에 끊긴 실행이면 전한 것을 되돌려 다음 턴에 다시 준다
export const redeliver = (hub, runId) => hub.store.run('UPDATE inbox SET run_id = NULL WHERE run_id = ?', runId);

const canWake = (hub, assignment, items) => {
  if (['waiting_children', 'waiting_answer'].includes(assignment.status)) return true;
  if (assignment.role !== 'owner') return false;
  if (['reported', 'failed'].includes(assignment.status)) return true;
  // 멈춘 오너는 멈춘 뒤에 한 말로만 깨어난다. 멈추기 전에 한 말이 아직 남아 있어도 다른 소식에 딸려 다시 시작하지 않는다. 완료로 끝난 것은 멈춘 것이 아니다
  const halted = assignment.status === 'cancelled' && assignment.cancelled_by !== 'complete';
  return ['cancelled', 'accepted'].includes(assignment.status) && items.some((item) => item.kind === 'message' && (!halted || isAfter(hub.store.get('messages', item.body.messageId), assignment)));
};

// 급한 것이 있거나, 하위가 모두 끝났으면 깨운다
export function wake(hub, assignmentId) {
  const assignment = hub.store.get('assignments', assignmentId);
  const items = pending(hub, assignmentId);
  if (items.every((item) => item.kind === 'kept') || !canWake(hub, assignment, items)) return false;
  if (!items.some((item) => URGENT.has(item.kind)) && childrenOf(hub, assignmentId).some(isActive)) return false;
  move(hub, assignmentId, 'queued');
  return true;
}
export const hasUrgent = (items) => items.some((item) => URGENT.has(item.kind));
