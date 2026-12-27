// 사용자 승인: 계획, 새 담당, 나누기(L1→L2), 위험 명령, 실패 뒤 다시 하기. 승인은 화면에서 누른 기록만 인정한다(11장).
import { RuleError, move } from './states.js';
import { post, wake } from './inbox.js';
import { normalizePaths } from './paths.js';
import { retry } from './control.js';
import { callAgent, profileOf } from './memory.js';

export const pendingOf = (hub, assignmentId) => hub.store.all("SELECT * FROM approvals WHERE assignment_id = ? AND status = 'pending' ORDER BY id", assignmentId);

export function requestApproval(hub, { assignment, run, kind, title, body }) {
  const id = hub.store.insert('approvals', { issue_id: assignment.issue_id, assignment_id: assignment.id, run_id: run?.id ?? null, kind, title, body, created_at: hub.now() });
  hub.touch(assignment.issue_id);
  return id;
}
export function withdraw(hub, assignmentId, kinds) {
  for (const approval of pendingOf(hub, assignmentId)) if (!kinds || kinds.includes(approval.kind)) hub.store.update('approvals', approval.id, { status: 'withdrawn', decided_at: hub.now() });
}

const PLAN_KINDS = ['plan', 'split'];

// 내가 누른 것을 대화에 남긴다. 위험 명령은 말이 아니라 허락이라 작은 안내로 남긴다
function noteDecision(hub, approval, { approve, choice, text }) {
  const { kind, body } = approval;
  const said = kind === 'danger' ? `명령을 ${approve ? '한 번 허용함' : '거부함'}: ${body.command}`
    : !approve ? { plan: '이 계획은 안 됩니다', split: '나누지 마세요', agent: `${callAgent(body.name)}은 만들지 마세요`, failure: '여기서 멈춥니다' }[kind]
      : { plan: '이대로 진행', split: '이대로 나눠서 진행', agent: `${callAgent(body.name)}을 만드세요`, failure: choice === 'smaller' ? '범위를 줄여 다시' : '다시 시도' }[kind];
  hub.store.insert('messages', {
    issue_id: approval.issue_id, sender: kind === 'danger' ? 'system' : 'user', text: text ? `${said}\n${text}` : said,
    meta: { approvalId: approval.id, kind: 'decision' }, created_at: hub.now(),
  });
  hub.store.update('issues', approval.issue_id, { updated_at: hub.now(), held_at: null });
}

// choice: 실패 카드에서 고른 것(retry | smaller). edit: 새 담당을 고쳐서 승인한 내용
export function decide(hub, approvalId, { approve, note = '', choice = null, edit = null }) {
  return hub.store.tx(() => {
    const approval = hub.store.get('approvals', approvalId);
    if (!approval) throw new RuleError('없는 승인 요청입니다');
    if (approval.status !== 'pending') throw new RuleError('이미 처리한 승인 요청입니다');
    const assignment = hub.store.get('assignments', approval.assignment_id);
    const text = String(note ?? '').trim();
    const { project_id: projectId } = hub.store.get('issues', approval.issue_id);
    hub.store.update('approvals', approvalId, { status: approve ? 'approved' : 'rejected', note: text || null, decided_at: hub.now() });
    let started = false;
    if (approve && approval.kind === 'agent') {
      const given = { ...approval.body, ...edit };
      const name = String(given.name).trim();
      const area = String(given.area).trim();
      if (!name || !area) throw new RuleError('담당의 이름과 맡을 영역을 적어 주세요');
      if (hub.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', projectId, name)) throw new RuleError(`'${name}' 담당은 이미 있습니다`);
      const paths = normalizePaths(given.paths, hub.store.get('projects', projectId).path);
      if (edit) hub.store.update('approvals', approvalId, { body: { ...approval.body, name, area, paths, edited: true } });
      profileOf(hub, hub.store.get('agents', hub.store.insert('agents', { project_id: projectId, name, area, paths, created_at: hub.now() })));
    }
    if (approve && PLAN_KINDS.includes(approval.kind)) {
      hub.store.update('issues', approval.issue_id, { level: approval.body.level, level_reason: approval.body.reason, plan: { approvalId, level: approval.body.level, paths: approval.body.paths } });
      // 덧붙인 말이 없으면 계획에 적힌 배정을 바로 시작한다. 있으면 세운 쪽이 먼저 반영한다
      if (!text && approval.body.assignments.length) { hub.createAssignments(assignment, approval.body.assignments); started = true; }
    }
    if (approve && approval.kind === 'failure') {
      if (choice === 'smaller') hub.createAssignments(assignment, approval.body.assignments);
      else retry(hub, approval.body.failedId);
      started = true;
    }
    noteDecision(hub, hub.store.get('approvals', approvalId), { approve, choice, text });
    if (approval.kind === 'danger') {
      if (approval.run_id) hub.store.update('runs', approval.run_id, { progress_at: hub.now() });
      if (approval.detached) post(hub, assignment.id, 'approval', { approvalId });
    } else if (!started) post(hub, assignment.id, 'approval', { approvalId });
    if (started && hub.store.get('assignments', assignment.id).status === 'waiting_answer' && !pendingOf(hub, assignment.id).length) move(hub, assignment.id, 'waiting_children');
    wake(hub, assignment.id);
    hub.touch(approval.issue_id);
    hub.store.after(() => { hub.emit('decided', approvalId); hub.tick(); });
    return hub.store.get('approvals', approvalId);
  });
}

// ── 위험 명령 확인(훅이 부른다) ──
const sameCommand = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

// 확인 요청을 만들거나, 같은 명령의 앞선 요청을 잇는다. 허용은 한 번만 쓴다
export function askDanger(hub, run, { command, reason }) {
  return hub.store.tx(() => {
    const assignment = hub.store.get('assignments', run.assignment_id);
    const same = hub.store.all("SELECT * FROM approvals WHERE assignment_id = ? AND kind = 'danger' AND used_at IS NULL AND status IN ('pending', 'approved', 'rejected') ORDER BY id DESC", assignment.id)
      .find((item) => sameCommand(item.body.command, command));
    if (same) {
      if (same.status === 'pending') hub.store.update('approvals', same.id, { run_id: run.id, detached: 0 });
      return same.id;
    }
    return requestApproval(hub, { assignment, run, kind: 'danger', title: reason, body: { command, reason } });
  });
}
// 결정을 훅에 넘긴다. 넘긴 결정은 다시 쓰지 않는다
export function takeDanger(hub, approvalId) {
  return hub.store.tx(() => {
    const approval = hub.store.get('approvals', approvalId);
    if (approval.status === 'pending') return { decision: 'pending' };
    if (!approval.used_at) hub.store.update('approvals', approvalId, { used_at: hub.now() });
    return approval.status === 'approved' ? { decision: 'allow' } : { decision: 'deny', message: approval.note ?? '' };
  });
}
// 오래 붙들 수 없는 CLI(Codex)는 턴을 끝내고, 답이 오면 이어서 깨운다
export function detachDanger(hub, approvalId) {
  return hub.store.tx(() => {
    if (hub.store.get('approvals', approvalId).status !== 'pending') return false;
    hub.store.update('approvals', approvalId, { detached: 1 });
    return true;
  });
}
