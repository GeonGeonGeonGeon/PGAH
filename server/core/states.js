// 배정 상태와 허용하는 전환. 상태는 move() 로만 바꾼다.
export const LABEL = {
  queued: '대기', running: '실행 중', waiting_children: '하위 결과 기다림', waiting_answer: '답변 기다림', waiting_limit: '한도 충전 기다림',
  reported: '보고됨', accepted: '받아들임', returned: '되돌려 보냄', failed: '실패', cancelled: '취소',
};
export const ROLE_LABEL = { owner: '오너', lead: '담당', worker: '작업자', verifier: '검증자' };

const NEXT = {
  queued: ['running', 'reported', 'cancelled', 'failed'], // 사본에서 한 일을 원본에 합치는 동안 대기로 있다가 보고된다(landing.js)
  returned: ['running', 'cancelled', 'failed'],
  running: ['queued', 'waiting_children', 'waiting_answer', 'waiting_limit', 'reported', 'failed', 'cancelled'],
  waiting_children: ['queued', 'waiting_answer', 'failed', 'cancelled'],
  waiting_answer: ['queued', 'waiting_children', 'failed', 'cancelled'],
  waiting_limit: ['queued', 'failed', 'cancelled'],
  reported: ['accepted', 'returned', 'cancelled'],
  accepted: [],
  failed: ['queued', 'cancelled'],
  cancelled: ['queued'], // 오너가 다시 실행시킬 때만. 누가 멈춘 것인지는 orders.js 의 checkRevive 가 본다
};
// 오너의 배정은 문제와 함께 살아서, 사용자가 다시 말하면 이어진다. 검증을 기다리던 보고는 깨우지 않고 내보낸다
const OWNER_NEXT = { reported: ['queued'], accepted: ['queued', 'reported'], cancelled: ['queued'], waiting_children: ['reported'] };

const READY = ['queued', 'returned'];
export const LOCKING = ['running', 'waiting_children', 'waiting_answer', 'waiting_limit'];
const ACTIVE = [...READY, ...LOCKING];
export const isActive = (assignment) => ACTIVE.includes(assignment.status);

// 규칙에 어긋난 요청. AI 에게는 도구 오류로, 화면에는 안내로 돌아간다
export class RuleError extends Error {}

const canMove = (role, from, to) => NEXT[from]?.includes(to) || (role === 'owner' && OWNER_NEXT[from]?.includes(to)) || false;

export function move(hub, id, to, patch = {}) {
  const current = hub.store.get('assignments', id);
  if (!canMove(current.role, current.status, to)) throw new RuleError(`#${id} 은 '${LABEL[current.status]}' 에서 '${LABEL[to]}' 로 바꿀 수 없습니다`);
  const now = hub.now();
  hub.store.update('assignments', id, {
    status: to, hold: null, hold_ref: null, updated_at: now,
    ...(READY.includes(to) && { ready_at: now, not_before: null }),
    // 끝났으면 환경을 기다리던 자취를 지운다(limits.js). 기다릴 것이 없어 빈 hold_ref 에는 여기까지 나온 마지막 말의 번호를 적어, 사용자의 말과 어느 쪽이 뒤인지 가린다(after.js)
    ...(ACTIVE.includes(to) ? { ended_at: null } : { ended_at: now, limit_at: null, probe: 0, hold_ref: hub.store.one('SELECT max(id) AS id FROM messages').id ?? 0 }),
    ...patch,
  });
  hub.touch(current.issue_id);
  return hub.store.get('assignments', id);
}

export const childrenOf = (hub, id) => hub.store.all('SELECT * FROM assignments WHERE parent_id = ? ORDER BY id', id);
// 끝나지 않았거나 아직 받아들이지 않은 하위. 이것이 남아 있으면 위는 보고할 수 없다
export const unsettledOf = (hub, id) => childrenOf(hub, id).filter((child) => isActive(child) || child.status === 'reported');
export const descendantsOf = (hub, id) => childrenOf(hub, id).flatMap((child) => [child, ...descendantsOf(hub, child.id)]);
// 화면에 보일 이름. 한 담당이 여러 배정을 맡으면 '화면', '화면 (2)' 로 나눠 부른다
export const labelsOf = (hub, issueId) => new Map(hub.store.all('SELECT id, name, row_number() OVER (PARTITION BY name ORDER BY id) AS n FROM assignments WHERE issue_id = ?', issueId).map(({ id, name, n }) => [id, n > 1 ? `${name} (${n})` : name]));
export function ancestorIds(hub, assignment) {
  const ids = [];
  for (let id = assignment.parent_id; id; id = hub.store.get('assignments', id).parent_id) ids.push(id);
  return ids;
}
export const rootOf = (hub, issueId) => hub.store.one("SELECT * FROM assignments WHERE issue_id = ? AND parent_id IS NULL AND role = 'owner'", issueId);
export const projectOf = (hub, issueId) => hub.store.one('SELECT p.* FROM projects p JOIN issues i ON i.project_id = p.id WHERE i.id = ?', issueId);
