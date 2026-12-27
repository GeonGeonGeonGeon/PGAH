// 실행(run) 한 번의 일생: 시작 → 기록 받기 → 끝난 뒤 다음 상태 정하기. 턴이 끝날 때마다 새 실행이 된다.
import crypto from 'node:crypto';
import { childrenOf, isActive, move, projectOf } from './states.js';
import { deliver, hasUrgent, pending, post, redeliver, wake } from './inbox.js';
import { hitLimit, limitProven, saveUsage } from './limits.js';
import { errorKey } from './stall.js';
import { ALREADY_READ } from '../shared/notices.js';
import { lockedByChildren } from './paths.js';
import { recordChanges } from './changes.js';
import { takeReport } from './reporting.js';
import { askedBy, askedTo } from './questions.js';
import { pendingOf } from './approvals.js';
import { announceStop } from './control.js';
import { buildPrompt, systemText } from './prompt.js';
import { toolsFor } from './tools.js';
import { hasMemory } from './memory.js';
import { skipVerifier, verifierCommands } from './verify.js';

// 이어 갈 대화. 담당은 같은 문제 안에서 배정이 바뀌어도 대화를 잇는다
function sessionFor(hub, assignment, provider) {
  return hub.store.one(`SELECT r.session_id AS id FROM runs r JOIN assignments a ON a.id = r.assignment_id
    WHERE r.provider = ? AND r.session_id IS NOT NULL AND (a.id = ? OR (a.issue_id = ? AND a.agent_id = ?)) ORDER BY r.id DESC LIMIT 1`,
  provider, assignment.id, assignment.issue_id, assignment.agent_id)?.id ?? null;
}

export function launch(hub, assignment, issue, pick) {
  const now = hub.now();
  const project = hub.store.get('projects', issue.project_id);
  const session = sessionFor(hub, assignment, pick.provider);
  const items = pending(hub, assignment.id);
  const prompt = buildPrompt(hub, { assignment, issue, project, items, fresh: !session });
  const runId = hub.store.insert('runs', {
    issue_id: issue.id, assignment_id: assignment.id, token: crypto.randomBytes(24).toString('hex'),
    provider: pick.provider, model: pick.model, effort: pick.effort, session_id: session, resumed: Boolean(session), started_at: now, progress_at: now,
  });
  deliver(hub, items, runId);
  move(hub, assignment.id, 'running', { provider: pick.provider, model: pick.model, effort: pick.effort, started_at: assignment.started_at ?? now });
  const run = hub.store.get('runs', runId);
  const spec = {
    role: assignment.role, projectId: project.id, cwd: project.path, readOnly: Boolean(assignment.read_only), paths: assignment.paths, denyPaths: lockedByChildren(hub, assignment.id),
    system: systemText(hub, assignment), prompt, session, provider: pick.provider, model: pick.model, effort: pick.effort,
    tools: assignment.role === 'owner' ? [] : toolsFor(hub, project.id), memory: assignment.role === 'lead' && hasMemory(hub, assignment.agent_id),
    commands: assignment.role === 'verifier' && !session ? verifierCommands(hub, issue) : [],
  };
  hub.store.after(() => hub.runner.start(run, spec));
}

// ── 실행 기록 ──
function record(hub, run, event) {
  const data = { ...event };
  for (const key of ['kind', 'callId', 'name', 'command', 'signature', 'isError', 'exitCode', 'at']) delete data[key];
  // 시작과 끝에 같은 호출을 두 번 알리는 CLI 가 있다
  if (event.kind === 'tool' && hub.store.one("SELECT 1 AS x FROM events WHERE run_id = ? AND call_id = ? AND kind = 'tool'", run.id, event.callId)) return;
  // 이미 읽은 파일이라고 알려 준 것은 실패가 아니다
  const isError = event.isError && event.text?.includes(ALREADY_READ) ? false : event.isError ?? null;
  hub.store.insert('events', {
    run_id: run.id, assignment_id: run.assignment_id, at: event.at ?? hub.now(), kind: event.kind, call_id: event.callId ?? null, name: event.name ?? null,
    command: event.command ?? null, signature: event.signature ?? null, is_error: isError, exit_code: event.exitCode ?? null, data,
  });
}

function takeCost(hub, run, event) {
  const before = hub.store.one('SELECT cost_total, tokens_total_json FROM runs WHERE session_id = ? AND id < ? AND (cost_total IS NOT NULL OR tokens_total_json IS NOT NULL) ORDER BY id DESC LIMIT 1', run.session_id, run.id);
  // 이어 간 대화의 값은 누적이라 앞 실행과의 차이만 센다. 줄었으면 새로 센 값이다
  const since = (now, then) => (then == null || now < then ? now : now - then);
  const tokens = event.tokens && Object.fromEntries(Object.entries(event.tokens).map(([key, value]) => [key, event.tokensCumulative ? since(value, before?.tokens_total?.[key]) : value]));
  hub.store.update('runs', run.id, {
    ...(event.cost != null && { cost_total: event.cost, cost: since(event.cost, before?.cost_total) }),
    ...(tokens && { tokens_total: event.tokens, tokens }),
  });
}

export function onEvents(hub, runId, events, offset) {
  hub.store.tx(() => {
    for (const event of events) {
      const run = hub.store.get('runs', runId);
      if (event.kind === 'session') { hub.store.update('runs', runId, { session_id: event.id, status: 'running' }); continue; }
      if (event.kind === 'usage') { saveUsage(hub, run.provider, event); continue; }
      if (event.kind === 'result') takeCost(hub, run, event);
      if (event.kind === 'tool' || event.kind === 'text') {
        const seen = event.kind === 'tool' && !event.edit && hub.store.one("SELECT 1 AS x FROM events WHERE run_id = ? AND kind = 'tool' AND signature = ?", runId, event.signature);
        hub.store.update('runs', runId, { progressed: 1, ...(!seen && { progress_at: hub.now() }) });
        limitProven(hub, run, hub.store.get('assignments', run.assignment_id));
      }
      record(hub, run, event);
    }
    hub.store.update('runs', runId, { read_offset: offset });
    if (events.length) hub.touch(hub.store.get('runs', runId).issue_id);
  });
}

// ── 실행이 끝난 뒤 ──
export function fail(hub, assignmentId, reason) {
  const assignment = move(hub, assignmentId, 'failed', { reason });
  if (!assignment.parent_id) {
    hub.store.insert('messages', { issue_id: assignment.issue_id, sender: 'system', text: `오너가 멈췄습니다: ${reason}`, meta: { kind: 'failed', assignmentId }, created_at: hub.now() });
    return;
  }
  if (assignment.role === 'verifier') { skipVerifier(hub, assignment, `검증자가 멈춤: ${reason}`); return; }
  post(hub, assignment.parent_id, 'failed', { id: assignmentId, reason });
  wake(hub, assignment.parent_id);
}

const MAX_SAME_ERRORS = 3;

function onError(hub, run, assignment, { kind = 'error', message }) {
  if (kind === 'session') hub.store.run('UPDATE runs SET session_id = NULL WHERE session_id = ?', run.session_id);
  if (kind === 'fatal') { fail(hub, assignment.id, message); return; }
  const key = kind === 'lost' ? 'lost' : errorKey(message);
  const errors = assignment.error_key === key ? assignment.errors + 1 : 1;
  hub.store.update('assignments', assignment.id, { errors, error_key: key });
  if (errors >= MAX_SAME_ERRORS) { fail(hub, assignment.id, `같은 이유로 ${errors}번 멈춤: ${message}`); return; }
  post(hub, assignment.id, 'resume', { why: kind === 'lost' ? 'lost' : 'error', message });
  move(hub, assignment.id, 'queued', { not_before: hub.now() + (kind === 'lost' ? 0 : errors * hub.config.retryDelayMs) });
}

// 이 배정의 다음 손길을 기다리는 것뿐인 하위는 '바쁘다'고 보지 않는다. 그런 것만 남으면 깨워 줄 일이 없다
function busyChild(hub, child, assignmentId) {
  if (!isActive(child)) return false;
  return !(child.status === 'waiting_answer' && askedTo(hub, assignmentId).some((question) => question.from_id === child.id) && !pendingOf(hub, child.id).length);
}

const NOTE_LIMIT = 1200;

// 맡기거나 물은 턴의 마지막 말은 사용자에게 하는 말이다. 보고가 아니라서 여기서 대화에 남긴다
function noteOwner(hub, run) {
  const said = hub.store.one("SELECT data_json FROM events WHERE run_id = ? AND kind = 'text' ORDER BY id DESC LIMIT 1", run.id)?.data;
  if (!said?.text?.trim() || said.sub) return;
  const text = said.text.trim();
  hub.store.insert('messages', { issue_id: run.issue_id, sender: 'owner', text: text.length > NOTE_LIMIT ? `${text.slice(0, NOTE_LIMIT)}…` : text, meta: { kind: 'note' }, created_at: hub.now() });
}

// 보고 없이 턴이 끝났을 때: 기다릴 것이 있으면 기다리고, 없으면 한 번만 다시 요청한다
function settle(hub, run, assignment) {
  const children = childrenOf(hub, assignment.id);
  const busy = children.some((child) => busyChild(hub, child, assignment.id));
  const items = pending(hub, assignment.id);
  const again = hasUrgent(items) || (items.length && !busy);
  const next = again ? 'queued' : askedBy(hub, assignment.id).length || pendingOf(hub, assignment.id).length ? 'waiting_answer'
    : busy ? 'waiting_children' : null;
  if (next) {
    if (assignment.role === 'owner') noteOwner(hub, run);
    move(hub, assignment.id, next, { nudges: 0 });
    return;
  }
  if (assignment.nudges >= 1) { fail(hub, assignment.id, '다시 요청해도 보고 없이 턴을 끝냄'); return; }
  post(hub, assignment.id, 'nudge', { reports: children.filter((child) => child.status === 'reported').map((child) => child.id), questions: askedTo(hub, assignment.id).map((question) => question.id) });
  move(hub, assignment.id, 'queued', { nudges: assignment.nudges + 1 });
}

// info: { code, lost, outcome: { limit | error }, changes }
export function onExit(hub, runId, info) {
  hub.store.tx(() => {
    const run = hub.store.get('runs', runId);
    if (run.ended_at) return;
    const { limit, error } = info.outcome ?? {};
    const assignment = hub.store.get('assignments', run.assignment_id);
    recordChanges(hub, run, assignment, projectOf(hub, run.issue_id).id, info.changes);
    const stopped = assignment.status !== 'running';
    // 보고한 뒤 위험 명령을 물어보고 끝난 턴이면, 답을 받아 마친 다음 다시 보고받는다
    const asking = pendingOf(hub, assignment.id).filter((approval) => approval.kind === 'danger');
    const outcome = stopped ? 'stopped' : run.report && !asking.length ? 'reported' : limit ? 'limit' : info.lost ? 'lost' : error ? 'error' : 'done';
    hub.store.update('runs', runId, { status: 'ended', outcome, error: error?.message ?? null, ended_at: hub.now(), stall: null });
    hub.touch(run.issue_id);
    if (stopped) { announceStop(hub, assignment.id); return; }
    for (const approval of asking) hub.store.update('approvals', approval.id, { detached: 1 });
    if (['limit', 'lost', 'error'].includes(outcome)) {
      if (!run.progressed) redeliver(hub, runId);
      if (outcome === 'limit') hitLimit(hub, run, assignment, limit);
      else onError(hub, run, assignment, outcome === 'lost' ? { kind: 'lost', message: '실행이 도중에 사라짐(PC 꺼짐 등)' } : error);
      return;
    }
    hub.store.update('assignments', assignment.id, { errors: 0, error_key: null });
    if (outcome === 'reported') { takeReport(hub, run, assignment); return; }
    settle(hub, run, hub.store.get('assignments', assignment.id));
  });
  hub.tick();
}

// 서버가 다시 켜졌을 때: 살아 있는 실행은 읽던 곳부터 잇고, 사라진 실행은 대화를 이어 다시 돌린다
export function recoverRuns(hub) {
  for (const run of hub.store.all("SELECT * FROM runs WHERE status IN ('starting', 'running') ORDER BY id")) {
    hub.runner.attach(run, { cancelled: hub.store.get('assignments', run.assignment_id).status !== 'running' });
  }
}
