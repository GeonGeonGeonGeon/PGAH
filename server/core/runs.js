// 실행(run) 한 번의 일생: 시작 → 기록 받기 → 끝난 뒤 다음 상태 정하기. 턴이 끝날 때마다 새 실행이 된다.
import crypto from 'node:crypto';
import { LOCKING, childrenOf, isActive, move, unsettledOf } from './states.js';
import { deliver, hasUrgent, pending, post, postResume, redeliver, wake } from './inbox.js';
import { ENV, holdRun, limitProven, othersAnswered, saveUsage, waitMs } from './limits.js';
import { awakeSince, changesFiles, errorKey } from './stall.js';
import { ALREADY_READ } from '../shared/notices.js';
import { lockedByChildren } from './paths.js';
import { endWait, keepChanged, waitsOf } from './seats.js';
import { recordChanges } from './changes.js';
import { takeReport } from './reporting.js';
import { askedBy, askedTo } from './questions.js';
import { halfDecided, pendingOf } from './approvals.js';
import { isNewOrder, markNewOrder } from './repeats.js';
import { announceStop, earlierRuns, isStopping } from './control.js';
import { buildPrompt, systemText } from './prompt.js';
import { toolsFor } from './tools.js';
import { hasMemory } from './memory.js';
import { skipVerifier, verifierCommands } from './verify.js';
import { homeOf } from './issues.js';
import { areaOf, folderOf } from './areas.js';

// 이 실행(r) 뒤에 같은 배정을 다른 회사의 AI 가 이어 했다. 그 대화는 그 사이의 일을 모르므로, 되돌아와도 잇지 않고 새 대화로 시작한다(prompt.js 의 handoverText)
const OUTDATED = 'EXISTS (SELECT 1 FROM runs n WHERE n.assignment_id = r.assignment_id AND n.id > r.id AND n.provider <> r.provider AND n.progressed = 1)';
const ownSession = (hub, assignment, provider) => hub.store.one(`SELECT r.session_id AS id FROM runs r WHERE r.assignment_id = ? AND r.provider = ? AND r.session_id IS NOT NULL AND NOT ${OUTDATED} ORDER BY r.id DESC LIMIT 1`, assignment.id, provider)?.id ?? null;

const CLOSED = "('accepted', 'failed', 'cancelled')";
// 같은 담당이 이 문제에서 앞서 끝낸 배정의 대화. 다른 배정이 쓰고 있거나, 되돌려 보내면 다시 쓸 대화는 주지 않는다
const leftSession = (hub, assignment, provider) => hub.store.one(`SELECT r.session_id AS id FROM runs r JOIN assignments a ON a.id = r.assignment_id
  WHERE a.issue_id = ? AND a.agent_id = ? AND a.id <> ? AND a.status IN ${CLOSED} AND r.provider = ? AND r.session_id IS NOT NULL AND NOT ${OUTDATED}
    AND NOT EXISTS (SELECT 1 FROM assignments b JOIN runs o ON o.assignment_id = b.id WHERE b.issue_id = a.issue_id AND b.id <> ? AND b.status NOT IN ${CLOSED} AND o.session_id = r.session_id)
  ORDER BY r.id DESC LIMIT 1`, assignment.issue_id, assignment.agent_id, assignment.id, provider, assignment.id)?.id ?? null;

// 이어 갈 대화. 배정은 자기 대화를 끝까지 잇는다. 담당이 새로 받은 배정은 앞 배정의 대화를 잇고, 함께 도는 배정이면 새 대화로 시작한다.
// 앞 대화에는 이 배정의 내용이 없으므로, 배정 글을 함께 전할 때만 잇는다
function sessionFor(hub, assignment, provider, items) {
  return ownSession(hub, assignment, provider) ?? (items.some((item) => item.kind === 'assign') ? leftSession(hub, assignment, provider) : null);
}

// 내 대화를 이어받아 쓰고 있는 다른 배정. 실패한 배정을 다시 시도할 때 생긴다. 한 대화를 둘이 함께 이을 수는 없다
export function sessionHolder(hub, assignment, provider) {
  const session = ownSession(hub, assignment, provider);
  return session && hub.store.one(`SELECT a.id FROM assignments a JOIN runs r ON r.assignment_id = a.id
    WHERE a.issue_id = ? AND a.id <> ? AND a.status IN (${LOCKING.map((status) => `'${status}'`).join(',')}) AND r.session_id = ? AND NOT ${OUTDATED} LIMIT 1`, assignment.issue_id, assignment.id, session);
}

export function launch(hub, assignment, issue, pick) {
  const now = hub.now();
  const project = hub.store.get('projects', issue.project_id);
  endWait(hub, assignment, areaOf(hub, assignment));
  const items = pending(hub, assignment.id);
  const session = sessionFor(hub, assignment, pick.provider, items);
  const prompt = buildPrompt(hub, { assignment, issue, project, items, fresh: !session, session, provider: pick.provider });
  const cwd = folderOf(hub, assignment); // 원본이거나 이 배정의 사본
  const ordered = isNewOrder(hub, assignment, items); // 앞의 실행과 견주므로 새 실행을 적기 전에 본다
  const runId =hub.store.insert('runs', {
    issue_id: issue.id, assignment_id: assignment.id, token: crypto.randomBytes(24).toString('hex'),
    provider: pick.provider, model: pick.model, effort: pick.effort, session_id: session, resumed: Boolean(session), copy_id: assignment.copy_id, started_at: now, progress_at: now,
  });
  deliver(hub, items, runId);
  if (ordered) markNewOrder(hub, assignment, runId);
  move(hub, assignment.id, 'running', { provider: pick.provider, model: pick.model, effort: pick.effort, started_at: assignment.started_at ?? now });
  const run = hub.store.get('runs', runId);
  const spec = {
    role: assignment.role, projectId: project.id, cwd, ...(assignment.copy_id && { source: project.path, pool: `copy-${assignment.copy_id}` }), readOnly: Boolean(assignment.read_only), paths: assignment.paths, denyPaths: lockedByChildren(hub, assignment.id),
    system: systemText(hub, assignment), prompt, session, provider: pick.provider, model: pick.model, effort: pick.effort,
    tools: assignment.role === 'owner' ? [] : toolsFor(hub, project.id), memory: assignment.role === 'lead' && hasMemory(hub, assignment.agent_id),
    // 받기도 전에 끊긴 검증자에게는 확인 명령의 결과도 다시 준다
    commands: assignment.role === 'verifier' && (!session || items.some((item) => item.kind === 'assign')) ? verifierCommands(hub, issue) : [],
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
  // 헛돌기 판정(stall.js)이 쓴다. moved: 셸로 파일을 바꾸는 명령. gap: 허브가 꺼졌거나 PC 가 잠든 사이가 끼어 걸린 시간을 알 수 없다
  if (event.kind === 'tool' && event.command && changesFiles(event.command, folderOf(hub, hub.store.get('assignments', run.assignment_id)))) data.moved = true;
  if (event.kind === 'tool_result' && hub.store.one("SELECT min(at) AS at FROM events WHERE run_id = ? AND call_id = ? AND kind = 'tool'", run.id, event.callId).at < awakeSince(hub)) data.gap = true;
  hub.store.insert('events', {
    run_id: run.id, assignment_id: run.assignment_id, at: event.at ?? hub.now(), kind: event.kind, call_id: event.callId ?? null, name: event.name ?? null,
    command: event.command ?? null, signature: event.signature ?? null, is_error: isError, exit_code: event.exitCode ?? null, data,
  });
}

// 이 실행이 실제로 쓰는 모델. 배정에는 별칭만 남으므로, 나중에 CLI 가 새로워져도 그때의 버전을 보이게 기록해 둔다(view.js 의 modelLabel)
function takeModel(hub, run, model) {
  if (hub.store.one("SELECT name FROM events WHERE run_id = ? AND kind = 'model' ORDER BY id DESC LIMIT 1", run.id)?.name !== model) record(hub, run, { kind: 'model', name: model });
  // 알던 것과 다르면 서버가 켜진 동안 CLI 가 새로워진 것이다
  if (!hub.models.runs(run.provider, run.model, model)) hub.store.after(() => { hub.refreshVersions().catch(() => {}); });
}

function takeCost(hub, run, event) {
  const last = (known) => hub.store.one(`SELECT cost_total, tokens_total_json FROM runs WHERE session_id = ? AND id < ? AND ${known} ORDER BY id DESC LIMIT 1`, run.session_id, run.id);
  const before = last('(cost_total IS NOT NULL OR tokens_total_json IS NOT NULL)');
  // 갑자기 죽은 실행은 누적 금액을 0으로 알리지만 CLI 의 누적은 이어진다. 0은 건너뛰고 그 앞의 값과 견준다
  const paid = last('cost_total > 0');
  // 이어 간 대화의 값은 누적이라 앞 실행과의 차이만 센다. 줄었으면 새로 센 값이다
  const since = (now, then) => (then == null || now < then ? now : now - then);
  const tokens = event.tokens && Object.fromEntries(Object.entries(event.tokens).map(([key, value]) => [key, event.tokensCumulative ? since(value, before?.tokens_total?.[key]) : value]));
  hub.store.update('runs', run.id, {
    ...(event.cost != null && { cost_total: event.cost, cost: since(event.cost, paid?.cost_total) }),
    ...(tokens && { tokens_total: event.tokens, tokens }),
  });
}

// 실행이 끝난 뒤에 남은 명령을 그 문제의 대화에 알린다. 실행마다 한 번이다. 서버가 꺼졌다 켜지면 runner.js 가 같은 것을 다시 알려 올 수 있다
function tellLeft(hub, run, kind, text) {
  if (hub.store.one("SELECT 1 AS x FROM messages WHERE json_extract(meta_json, '$.kind') = ? AND json_extract(meta_json, '$.runId') = ?", kind, run.id)) return;
  const issueId = homeOf(hub, run.issue_id);
  const { id, name } = hub.store.get('assignments', run.assignment_id);
  hub.store.insert('messages', { issue_id: issueId, sender: 'system', text: `#${id} ${name} ${text}`, meta: { kind, runId: run.id }, created_at: hub.now() });
  hub.touch(issueId);
}
const tellRunning = (hub, run, commands) => tellLeft(hub, run, 'left-running', `이 시켜 둔 명령이 일을 마친 뒤에도 아직 돌고 있습니다: ${commands.join(', ')}. 개발 서버처럼 일부러 켜 둔 것일 수 있어 끄지 않았습니다. 필요 없으면 직접 꺼 주세요.`);
const tellUnsure = (hub, run) => tellLeft(hub, run, 'left-unsure', '이 시켜 둔 명령이 모두 끝났는지는 확인하지 못했습니다. 남은 명령이 있으면 다음 작업이 고치는 파일을 덮어쓸 수 있습니다. PC 를 다시 켜면 남은 명령이 모두 꺼집니다.');

// offset 이 null 이면 CLI 의 출력이 아니라 runner.js 가 알려 온 것이라 읽은 곳을 적지 않는다
export function onEvents(hub, runId, events, offset) {
  hub.store.tx(() => {
    for (const event of events) {
      const run = hub.store.get('runs', runId);
      if (event.kind === 'left') { tellRunning(hub, run, event.commands); continue; }
      if (event.kind === 'left-unsure') { tellUnsure(hub, run); continue; }
      if (event.kind === 'session') {
        hub.store.update('runs', runId, { session_id: event.id, status: 'running' });
        if (event.model) takeModel(hub, run, event.model);
        continue;
      }
      if (event.kind === 'usage') { saveUsage(hub, run.provider, event); continue; }
      if (event.kind === 'result') takeCost(hub, run, event);
      if (event.kind === 'tool' || event.kind === 'text') {
        const seen = event.kind === 'tool' && !event.edit && hub.store.one("SELECT 1 AS x FROM events WHERE run_id = ? AND kind = 'tool' AND signature = ?", runId, event.signature);
        hub.store.update('runs', runId, { progressed: 1, ...(!seen && { progress_at: hub.now() }) });
        limitProven(hub, hub.store.get('assignments', run.assignment_id));
      }
      record(hub, run, event);
    }
    if (offset !== null) hub.store.update('runs', runId, { read_offset: offset });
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
const MAX_ALONE = 8;

function again(hub, assignment, body, delay) {
  postResume(hub, assignment.id, body);
  move(hub, assignment.id, 'queued', { not_before: hub.now() + delay });
}
// 같은 까닭으로 잇따라 멈춘 횟수를 적고 돌려준다
function countError(hub, assignment, key, goesOn = assignment.error_key === key) {
  const errors = goesOn ? assignment.errors + 1 : 1;
  hub.store.update('assignments', assignment.id, { errors, error_key: key });
  return errors;
}

function onError(hub, run, assignment, { kind = 'error', message }) {
  if (kind === 'session') hub.store.run('UPDATE runs SET session_id = NULL WHERE session_id = ?', run.session_id);
  if (kind === 'fatal') { fail(hub, assignment.id, message); return; }
  const errors = countError(hub, assignment, errorKey(message));
  if (errors >= MAX_SAME_ERRORS) { fail(hub, assignment.id, `같은 이유로 ${errors}번 멈춤: ${message}`); return; }
  again(hub, assignment, { why: 'error', message }, errors * hub.config.retryDelayMs);
}

// 실행이 말없이 사라졌다. 서버도 함께 꺼졌다 켜졌으면 PC 나 서버가 꺼진 것이라 세지 않고 바로 잇는다.
// 서버는 그대로인데 사라졌으면 센다. 일이 나아가고 있었으면 실패로 끝내지 않되, 되풀이되면 간격을 늘려 토큰을 쓰지 않게 한다
function onLost(hub, run, assignment, message) {
  if (run.started_at < hub.startedAt) { again(hub, assignment, { why: 'lost' }, 0); return; }
  const errors = countError(hub, assignment, run.progressed ? 'cut' : 'lost');
  if (!run.progressed && errors >= MAX_SAME_ERRORS) { fail(hub, assignment.id, `같은 이유로 ${errors}번 멈춤: ${message}`); return; }
  again(hub, assignment, { why: 'lost' }, errors === 1 ? 0 : Math.min(hub.config.retryDelayMs * 2 ** Math.min(errors - 1, 20), hub.config.limitProbeMs));
}

// 바깥 환경 때문에 멈췄다. 다른 배정은 같은 서비스에서 답을 받고 있으면 모두를 세우지 않고 이 배정만 간격을 늘려 기다린다.
// 그래도 잇따라 나아가지 못하면 환경이 아니라 이 배정의 문제이므로 알린다.
// 나아가다 멈춘 것은 실패로 끝내지 않되, 다시 할 때마다 토큰이 들므로 간격은 똑같이 늘린다. 한참(15분) 잘 돌다 멈췄을 때만 처음부터 센다
function onOutage(hub, run, assignment, wait, message) {
  if (!['network', 'service'].includes(wait.kind) || assignment.probe || !othersAnswered(hub, run)) { holdRun(hub, run, assignment, wait); return; }
  const wentWell = run.progressed && hub.now() - run.started_at >= hub.config.limitProbeMs;
  const errors = countError(hub, assignment, `wait:${wait.kind}`, Boolean(assignment.error_key?.startsWith('wait:')) && !wentWell);
  const stuck = () => hub.store.all('SELECT progressed FROM runs WHERE assignment_id = ? ORDER BY id DESC LIMIT ?', assignment.id, MAX_ALONE).every((item) => !item.progressed);
  if (errors >= MAX_ALONE && stuck()) { fail(hub, assignment.id, `다른 일은 답을 받는데 이 일만 ${errors}번 멈춤: ${message}`); return; }
  again(hub, assignment, { why: wait.kind }, waitMs(hub, 'service', errors - 1));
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
  const busy = children.some((child) => busyChild(hub, child, assignment.id)) || (assignment.role === 'owner' && isStopping(hub, assignment.id));
  const items = pending(hub, assignment.id);
  const again = !halfDecided(hub, assignment.id, items) && (hasUrgent(items) || (items.length && !busy));
  const next = again ? 'queued' : askedBy(hub, assignment.id).length || pendingOf(hub, assignment.id).length ? 'waiting_answer'
    : busy ? 'waiting_children' : waitsOf(hub, assignment.id).length ? 'queued' : null; // 남이 고치는 파일만 남았으면 자리가 날 때까지 잔다(schedule.js)
  if (next) {
    if (assignment.role === 'owner') noteOwner(hub, run);
    move(hub, assignment.id, next, { nudges: 0 });
    return;
  }
  if (assignment.nudges >= 1) { fail(hub, assignment.id, '다시 요청해도 보고 없이 턴을 끝냄'); return; }
  post(hub, assignment.id, 'nudge', { reports: children.filter((child) => child.status === 'reported').map((child) => child.id), questions: askedTo(hub, assignment.id).map((question) => question.id) });
  move(hub, assignment.id, 'queued', { nudges: assignment.nudges + 1 });
}

// info: { code, lost, outcome: { limit | error }, changes, endedAt, unsure }. unsure 는 시켜 둔 명령이 모두 끝났는지 확인하지 못한 채 넘어왔다는 뜻이다
// endedAt 은 실제로 끝난 시각. 서버가 꺼진 동안 끝났으면 지금보다 한참 앞이라, 지금으로 적으면 꺼져 있던 시간까지 일한 시간으로 센다
export function onExit(hub, runId, info) {
  hub.store.tx(() => {
    const run = hub.store.get('runs', runId);
    if (run.ended_at) return;
    if (info.unsure) tellUnsure(hub, run);
    const { limit, error } = info.outcome ?? {};
    const assignment = hub.store.get('assignments', run.assignment_id);
    const area = areaOf(hub, assignment);
    keepChanged(hub, assignment, area, recordChanges(hub, run, assignment, area, info.changes));
    const stopped = assignment.status !== 'running';
    // 보고한 뒤 위험 명령을 물어보고 끝난 턴이면, 답을 받아 마친 다음 다시 보고받는다
    const asking = pendingOf(hub, assignment.id).filter((approval) => approval.kind === 'danger');
    // 보고한 뒤 턴이 끝나기 전에 사용자가 실패한 하위를 다시 시도했을 수도 있다. 그 결과까지 받고 다시 보고받는다. 오너가 멈춘 일이 꺼지는 중일 때도 같다
    const settled = !asking.length && !unsettledOf(hub, assignment.id).length && !(assignment.role === 'owner' && isStopping(hub, assignment.id));
    const outcome = stopped ? 'stopped' : run.report && settled ? 'reported' : limit ? 'limit' : info.lost || error?.kind === 'lost' ? 'lost' : ENV.includes(error?.kind) ? 'wait' : error ? 'error' : 'done';
    const endedAt = Math.max(run.started_at, Math.min(info.endedAt ?? Infinity, hub.now()));
    // 사라진 실행은 마지막 신호 뒤에도 파일을 고쳤을 수 있어, 알아챈 때까지 돌던 것으로 본다(changes.js)
    hub.store.update('runs', runId, { status: 'ended', outcome, error: error?.message ?? null, ended_at: endedAt, closed_at: info.lost ? hub.now() : endedAt, stall: null });
    hub.touch(run.issue_id);
    if (stopped) {
      // 모델이 받기도 전에 멈춘 실행이면 전한 것을 되돌려, 고치거나 다시 실행했을 때 함께 준다. 오너에게는 사용자가 다음에 말할 때 함께 간다
      if (!run.progressed && assignment.role !== 'verifier') redeliver(hub, runId);
      announceStop(hub, assignment.id);
      return;
    }
    for (const approval of asking) hub.store.update('approvals', approval.id, { detached: 1 });
    if (['limit', 'wait', 'lost', 'error'].includes(outcome)) {
      if (!run.progressed) redeliver(hub, runId);
      if (outcome === 'limit' || outcome === 'wait') onOutage(hub, run, assignment, limit ? { ...limit, kind: 'limit' } : { kind: error.kind }, error?.message);
      else if (outcome === 'lost') onLost(hub, run, assignment, '실행이 도중에 사라짐(PC 꺼짐 등)');
      else onError(hub, run, assignment, error);
      return;
    }
    limitProven(hub, assignment);
    hub.store.update('assignments', assignment.id, { errors: 0, error_key: null });
    if (outcome === 'reported') { takeReport(hub, run, assignment); return; }
    settle(hub, run, hub.store.get('assignments', assignment.id));
  });
  hub.tick();
}

// 서버가 다시 켜졌을 때: 살아 있는 실행은 읽던 곳부터 잇고, 사라진 실행은 대화를 이어 다시 돌린다
export function recoverRuns(hub) {
  for (const run of hub.store.all("SELECT * FROM runs WHERE status IN ('starting', 'running') ORDER BY id")) {
    const { id, status } = hub.store.get('assignments', run.assignment_id);
    hub.runner.attach(run, { cancelled: status !== 'running', earlier: status === 'cancelled' ? earlierRuns(hub, id, run.id) : [] });
  }
}
