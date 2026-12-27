// 배정마다 하나씩 있는 우편함. 다음 턴에 전할 것을 모으고, 언제 깨울지 정한다(3-5).
import { childrenOf, isActive, move } from './states.js';

const URGENT = new Set(['assign', 'returned', 'question', 'failed', 'cancelled', 'answer', 'message', 'approval', 'nudge', 'resume']);

export function post(hub, assignmentId, kind, body = {}) {
  return hub.store.insert('inbox', { assignment_id: assignmentId, kind, body, created_at: hub.now() });
}
export const pending = (hub, assignmentId) => hub.store.all('SELECT * FROM inbox WHERE assignment_id = ? AND run_id IS NULL ORDER BY id', assignmentId);
export const deliver = (hub, items, runId) => { for (const item of items) hub.store.update('inbox', item.id, { run_id: runId }); };
// 모델이 받기도 전에 끊긴 실행이면 전한 것을 되돌려 다음 턴에 다시 준다
export const redeliver = (hub, runId) => hub.store.run('UPDATE inbox SET run_id = NULL WHERE run_id = ?', runId);

const canWake = (assignment, items) => {
  if (['waiting_children', 'waiting_answer'].includes(assignment.status)) return true;
  if (assignment.role !== 'owner') return false;
  if (['reported', 'failed'].includes(assignment.status)) return true;
  return ['cancelled', 'accepted'].includes(assignment.status) && items.some((item) => item.kind === 'message');
};

// 급한 것이 있거나, 하위가 모두 끝났으면 깨운다
export function wake(hub, assignmentId) {
  const assignment = hub.store.get('assignments', assignmentId);
  const items = pending(hub, assignmentId);
  if (!items.length || !canWake(assignment, items)) return false;
  if (!items.some((item) => URGENT.has(item.kind)) && childrenOf(hub, assignmentId).some(isActive)) return false;
  move(hub, assignmentId, 'queued');
  return true;
}
export const hasUrgent = (items) => items.some((item) => URGENT.has(item.kind));
