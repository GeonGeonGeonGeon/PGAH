// 보고 확정. 도구 호출 때는 형식만 보고, 실제 등급과 바뀐 파일은 턴이 끝나 기록이 다 모인 뒤 여기서 정한다(4장).
import { move, rootOf } from './states.js';
import { hasUrgent, pending, post, wake } from './inbox.js';
import { levelOf, verifyChecks } from './evidence.js';
import { addItem, openItems, settleItem } from './questions.js';
import { compareFiles } from './changes.js';
import { askLeftFindings, finishVerifier, verificationFor, verifyFirst } from './verify.js';
import { beginLanding, heldBack } from './landing.js';
import { restartMark } from './restart.js';

// 보고하고 끝난 턴. 검증자의 것은 따로 받고, 오너의 것은 먼저 검증을 거친다(작은 수정은 verifyFirst 가 바로 내보낸다). 사본에서 일한 담당의 것은 원본에 합친 뒤에 확정한다(landing.js)
export function takeReport(hub, run, assignment) {
  if (assignment.role === 'verifier') finishVerifier(hub, run, assignment);
  else if (assignment.role === 'owner' ? !verifyFirst(hub, run, assignment) : !beginLanding(hub, run, assignment)) finalizeReport(hub, run, assignment, assignment.role === 'lead' && heldBack(hub, assignment).length ? { unmerged: { why: '막힘으로 보고해 합치지 않음' } } : {});
}

// landed: 사본에서 한 일을 원본에 합쳤는지 { merged } 또는 { unmerged }. 오너의 보고면 자동 검증을 건너뛰었는지 { small }(verify.js)
export function finalizeReport(hub, run, assignment, landed = {}) {
  const body = run.report;
  const now = hub.now();
  for (const { id, by } of body.resolved ?? []) settleItem(hub, hub.store.get('questions', id), by, assignment.name);
  // 다시 낸 보고는 앞 보고의 미확인·질문을 대신한다. 사용자에게 물은 것은 답이 올 때까지 남긴다
  for (const item of openItems(hub, assignment.id)) {
    if (item.from_id !== assignment.id || item.created_at >= run.started_at || (item.kind === 'question' && item.to_id === null)) continue;
    hub.store.update('questions', item.id, { status: 'withdrawn' });
  }
  for (const text of body.unverified ?? []) addItem(hub, assignment, 'unverified', { text }, assignment.parent_id);
  for (const question of body.questions ?? []) addItem(hub, assignment, 'question', question, assignment.parent_id);

  if (assignment.role === 'owner') askLeftFindings(hub, assignment);

  const checks = verifyChecks(hub, assignment, body.checks ?? []);
  const reportId = hub.store.insert('reports', {
    assignment_id: assignment.id, run_id: run.id, result: body.result, summary: body.summary, body, checks,
    level: levelOf(hub, assignment, checks), files: { ...compareFiles(hub, assignment, body.changedFiles ?? []), ...landed, ...restartMark(hub, assignment, body, landed) },
    open: openItems(hub, assignment.id).map((item) => item.id), verification_id: assignment.role === 'owner' ? verificationFor(hub, assignment.issue_id) : null, created_at: now,
  });
  move(hub, assignment.id, 'reported', { nudges: 0, reason: null, limit_at: null });
  hub.store.update('issues', assignment.issue_id, { updated_at: now });
  if (assignment.parent_id) {
    post(hub, assignment.parent_id, 'report', { id: assignment.id, reportId });
    wake(hub, assignment.parent_id);
    return;
  }
  hub.store.insert('messages', { issue_id: assignment.issue_id, sender: 'owner', text: body.summary, meta: { reportId }, created_at: now });
  if (hasUrgent(pending(hub, assignment.id))) wake(hub, rootOf(hub, assignment.issue_id).id);
}
