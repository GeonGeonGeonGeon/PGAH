// 사용자 승인: 잘되던 기능을 망가뜨릴 수 있는 계획, 되돌릴 수 없는 명령, 실패 뒤 다시 하기. 승인은 화면에서 누른 기록만 인정한다(11장).
// 새 담당(agent)과 나누기(split)는 더는 묻지 않는다. 앞 버전이 올려 둔 카드만 처리한다.
import { RuleError, childrenOf, isActive, move } from './states.js';
import { pending, post, wake } from './inbox.js';
import { normalizePaths } from './paths.js';
import { agentName, retry } from './control.js';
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
// 이 문제에서 이미 시작한 계획들. 최근 것부터. 승인을 기다리거나 거절당하거나 거둔 계획은 들지 않는다
export const startedPlans = (hub, issueId) => hub.store.all(`SELECT * FROM approvals WHERE issue_id = ? AND kind IN (${PLAN_KINDS.map((kind) => `'${kind}'`).join(',')}) AND status IN ('approved', 'auto') ORDER BY decided_at DESC, id DESC`, issueId);
// 파일을 고치는 담당이 여럿인가. 읽기만 하는 조사는 단계의 담당 수에 세지 않는다. 새로 맡길 배정(readOnly)과 있던 배정(read_only)을 함께 받는다
export const writesOf = (list) => list.filter((item) => !(item.readOnly ?? item.read_only));
export const manyLeads = (list) => new Set(writesOf(list).map((item) => item.to ?? item.name)).size > 1;

// 계획의 단계와 경로를 카드에 적는다. 파일을 고치는 앞의 일이 아직 돌고 있으면 그 경로도 남겨, 덧붙이는 배정이 막히지 않게 한다
function applyPlan(hub, { id, kind, issue_id: issueId, assignment_id: by, body }, auto) {
  const issue = hub.store.get('issues', issueId);
  const busy = kind === 'plan' ? writesOf(childrenOf(hub, by).filter((item) => item.role === 'lead' && isActive(item))) : [];
  const before = busy.length ? issue.plan : null;
  const level = busy.length && (issue.level === 'L3' || manyLeads([...busy, ...body.assignments])) ? 'L3' : body.level;
  const paths = [...new Set([...body.paths, ...(before?.paths ?? []), ...busy.flatMap((item) => item.paths)])];
  hub.store.update('issues', issueId, { level, level_reason: body.reason, plan: { approvalId: id, level, paths, ...(auto && (!before || before.auto) && { auto: true }) } });
}

// 위험이 없는 계획은 묻지 않고 시작하고 대화에 알린다. 누른 기록이 아니므로 승인(approved)과 따로 적는다
export function startPlan(hub, request) {
  const id = requestApproval(hub, { ...request, kind: 'plan' });
  hub.store.update('approvals', id, { status: 'auto', decided_at: hub.now() });
  const plan = hub.store.get('approvals', id);
  applyPlan(hub, plan, true);
  hub.store.insert('messages', { issue_id: plan.issue_id, sender: 'system', text: `이 계획대로 시작했습니다.\n${plan.body.text.replaceAll('**', '')}`, meta: { approvalId: id, kind: 'plan' }, created_at: hub.now() });
  return hub.createAssignments(request.assignment, plan.body.assignments);
}

// 새 담당을 여럿 제안했으면 모두 정해진 뒤에 깨운다. 반만 알고 이어 가면 나머지를 다시 제안하거나 빼고 계획을 세운다. 다른 급한 것이 있으면 기다리지 않는다
export function halfDecided(hub, assignmentId, items) {
  const agents = items.length && items.every((item) => item.kind === 'approval' && hub.store.get('approvals', item.body.approvalId).kind === 'agent');
  return Boolean(agents) && pendingOf(hub, assignmentId).some((approval) => approval.kind === 'agent');
}

// 내가 누른 것을 대화에 남긴다. 위험 명령은 말이 아니라 허락이라 작은 안내로 남긴다
function noteDecision(hub, approval, { approve, choice, text }) {
  const { kind, body } = approval;
  const said = kind === 'danger' ? `명령을 ${!approve ? '거부함' : body.remembered ? '허용하고, 이 문제에서는 같은 종류를 계속 허용함' : '한 번 허용함'}: ${body.command}`
    : !approve ? { plan: '이 계획은 안 됩니다', split: '나누지 마세요', agent: `${callAgent(body.name)}은 만들지 마세요`, failure: '여기서 멈춥니다' }[kind]
      : { plan: '이대로 진행', split: '이대로 나눠서 진행', agent: `${callAgent(body.name)}을 만드세요`, failure: choice === 'smaller' ? '범위를 줄여 다시' : '다시 시도' }[kind];
  hub.store.insert('messages', {
    issue_id: approval.issue_id, sender: kind === 'danger' ? 'system' : 'user', text: text ? `${said}\n${text}` : said,
    meta: { approvalId: approval.id, kind: 'decision' }, created_at: hub.now(),
  });
  hub.store.update('issues', approval.issue_id, { updated_at: hub.now(), held_at: null });
}

// choice: 실패 카드에서 고른 것(retry | smaller). edit: 새 담당을 고쳐서 승인한 내용. remember: 위험 명령을 이 문제에서는 계속 허용
export function decide(hub, approvalId, { approve, note = '', choice = null, edit = null, remember = false }) {
  return hub.store.tx(() => {
    const approval = hub.store.get('approvals', approvalId);
    if (!approval) throw new RuleError('없는 승인 요청입니다');
    if (approval.status !== 'pending') throw new RuleError('이미 처리한 승인 요청입니다');
    if (remember && (remember !== true || !approve || approval.kind !== 'danger' || approval.body.canRemember !== true)) throw new RuleError('계속 허용할 수 없는 요청입니다. 이번 한 번만 허용하거나 거부해 주세요');
    if (remember) hub.store.update('approvals', approvalId, { body: { ...approval.body, remembered: true } });
    const assignment = hub.store.get('assignments', approval.assignment_id);
    const text = String(note ?? '').trim();
    const { project_id: projectId } = hub.store.get('issues', approval.issue_id);
    hub.store.update('approvals', approvalId, { status: approve ? 'approved' : 'rejected', note: text || null, decided_at: hub.now() });
    let started = false;
    if (approve && approval.kind === 'agent') {
      const given = { ...approval.body, ...edit };
      const area = String(given.area).trim();
      if (!String(given.name).trim() || !area) throw new RuleError('담당의 이름과 맡을 영역을 적어 주세요');
      const name = agentName(given.name);
      if (hub.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', projectId, name)) throw new RuleError(`'${name}' 담당은 이미 있습니다`);
      const paths = normalizePaths(given.paths, hub.store.get('projects', projectId).path);
      if (edit) hub.store.update('approvals', approvalId, { body: { ...approval.body, name, area, paths, edited: true } });
      profileOf(hub, hub.store.get('agents', hub.store.insert('agents', { project_id: projectId, name, area, paths, created_at: hub.now() })));
    }
    if (approve && PLAN_KINDS.includes(approval.kind)) {
      applyPlan(hub, approval, false);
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
    if (!halfDecided(hub, assignment.id, pending(hub, assignment.id))) wake(hub, assignment.id);
    hub.touch(approval.issue_id);
    hub.store.after(() => { hub.emit('decided', approvalId); hub.tick(); });
    return hub.store.get('approvals', approvalId);
  });
}

// ── 위험 명령 확인(훅이 부른다) ──
const sameCommand = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

// 이 문제에서 사용자가 '계속 허용' 을 누른 종류. 누른 기록에서만 읽으므로 허브를 다시 켜도 남고, 다른 문제에는 쓰이지 않는다
const rememberedKinds = (hub, issueId) => new Set(hub.store.all("SELECT * FROM approvals WHERE issue_id = ? AND kind = 'danger' AND status = 'approved'", issueId)
  .filter((item) => item.body.remembered === true).flatMap((item) => item.body.kinds));

// 확인 요청을 만들거나, 같은 명령의 앞선 요청을 잇는다. 허용은 한 번만 쓴다.
// kinds 는 명령에 든 위험마다 그 종류(commands.js 의 kind). 하나라도 null 이면 계속 허용할 수 없다. 앞 버전의 훅은 보내지 않는다
export function askDanger(hub, run, { command, reason, kinds = null }) {
  return hub.store.tx(() => {
    const canRemember = Array.isArray(kinds) && kinds.length > 0 && kinds.every((kind) => typeof kind === 'string' && kind !== '');
    const assignment = hub.store.get('assignments', run.assignment_id);
    // 멈추거나 고쳐서 꺼지는 중인 실행이면 묻지 않고 거절한다. 답을 받을 곳이 없는 카드가 남으면 새 실행의 보고가 막힌다
    if (assignment.status !== 'running') {
      const dead = requestApproval(hub, { assignment, run, kind: 'danger', title: reason, body: { command, reason, canRemember: false } });
      hub.store.update('approvals', dead, { status: 'withdrawn', note: '멈추는 중인 실행이라 묻지 않았습니다', decided_at: hub.now() });
      return dead;
    }
    const same =hub.store.all("SELECT * FROM approvals WHERE assignment_id = ? AND kind = 'danger' AND used_at IS NULL AND status IN ('pending', 'approved', 'rejected') ORDER BY id DESC", assignment.id)
      .find((item) => sameCommand(item.body.command, command));
    if (same) {
      if (same.status === 'pending') hub.store.update('approvals', same.id, { run_id: run.id, detached: 0 });
      return same.id;
    }
    const body = { command, reason, canRemember, ...(canRemember && { kinds: [...new Set(kinds)] }) };
    const id = requestApproval(hub, { assignment, run, kind: 'danger', title: reason, body });
    const allowed = canRemember ? rememberedKinds(hub, assignment.issue_id) : null;
    // 묻지 않고 지나가도 기록과 대화에 남긴다. 누른 것이 아니므로 approved 가 아니라 auto 로 적는다
    if (allowed && body.kinds.every((kind) => allowed.has(kind))) {
      hub.store.update('approvals', id, { status: 'auto', decided_at: hub.now() });
      hub.store.insert('messages', { issue_id: assignment.issue_id, sender: 'system', text: `계속 허용한 종류라 묻지 않고 실행함: ${command}`, meta: { approvalId: id, kind: 'decision' }, created_at: hub.now() });
    }
    return id;
  });
}
// 결정을 훅에 넘긴다. 넘긴 결정은 다시 쓰지 않는다
export function takeDanger(hub, approvalId) {
  return hub.store.tx(() => {
    const approval = hub.store.get('approvals', approvalId);
    if (approval.status === 'pending') return { decision: 'pending' };
    if (!approval.used_at) hub.store.update('approvals', approvalId, { used_at: hub.now() });
    return ['approved', 'auto'].includes(approval.status) ?{ decision: 'allow' } : { decision: 'deny', message: approval.note ?? '' };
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
