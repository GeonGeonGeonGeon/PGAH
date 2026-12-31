// 화면에 보낼 모양. 상태 이름은 한국어로 바꿔 함께 보낸다. 큰 것(보고 원문, 기록, 변경 내용)은 누를 때 따로 준다.
import { LABEL, ROLE_LABEL, descendantsOf, isActive, labelsOf } from './states.js';
import { waitReason } from './schedule.js';
import { lastReport } from './evidence.js';
import { askedToUser, liveRules, openItems, tag } from './questions.js';
import { WAIT as ENV_WAIT, pickOf, probeView, waitOf } from './limits.js';
import { isOffline, isStopped, issueState } from './todo.js';
import { describeTool, nowText } from './describe.js';
import { countFiles } from './diff.js';
import { projectsView } from './projects.js';
import { uiSettings } from './settings.js';
import { modelsView } from './models.js';
import { callAgent, pendingMemories } from './memory.js';
import { changesOf, pendingTidies } from './tidy.js';
import { verificationView } from './verify.js';
import { spentIn } from './spent.js';
import { overBudget } from './budget.js';
import { CLOUD_LABEL, cloudOf, cloudView } from './cloud.js';
import { canSwitch, whyNoRetry } from './control.js';
import { rerunOf } from './foreign.js';

const PAGE = 30;
const LOG_PAGE = 200;

// ── 배정 한 줄(조직도) ──
const MARK = { queued: 'wait', returned: 'wait', running: 'run', waiting_children: 'run', waiting_answer: 'ask', waiting_limit: 'lim', reported: 'ok', accepted: 'ok', failed: 'fail', cancelled: 'wait' };
const WAIT = { waiting_children: '하위 결과를 기다림', reported: '보고함', accepted: '보고함' };

function liveOf(hub, assignment) {
  const run = assignment.status === 'running' && hub.store.one("SELECT * FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running') ORDER BY id DESC LIMIT 1", assignment.id);
  if (!run) return null;
  const last = hub.store.one("SELECT kind, name, command, data_json FROM events WHERE run_id = ? AND kind IN ('tool', 'text') ORDER BY id DESC LIMIT 1", run.id);
  const asking = hub.store.one("SELECT id FROM approvals WHERE run_id = ? AND kind = 'danger' AND status = 'pending'", run.id);
  const offline = isOffline(hub, assignment);
  return { text: asking ? '명령 확인을 기다림' : offline ? ENV_WAIT.network.label : nowText(last), asking: Boolean(asking), offline, since: run.started_at, stall: run.stall && !run.stall.kept ? run.stall.text : null };
}

function lineOf(assignment, live, wait, reason = null) {
  if (live) return live.text;
  if (assignment.status === 'waiting_answer') return assignment.parent_id ? '답을 기다림' : '내 답을 기다림';
  if (wait) return ENV_WAIT[wait.kind].line(assignment.provider);
  if (isStopped(assignment)) return '중단함';
  // 중단이 아닌 취소는 까닭(완료함, 다른 문제로 옮김)을 그대로 적는다
  if (assignment.status === 'failed' || (assignment.status === 'cancelled' && assignment.reason)) return assignment.reason;
  if (assignment.status === 'queued' || assignment.status === 'returned') return reason?.why ?? '곧 시작';
  return WAIT[assignment.status] ?? LABEL[assignment.status];
}

// 막고 있는 작업(schedule.js 의 waitReason). 다른 작업 때문에 기다리는 것이 아니면 null
function blockerView(hub, reason) {
  if (!reason?.by) return null;
  const item = hub.store.get('assignments', reason.by);
  return {
    assignmentId: item.id, issueId: item.issue_id, title: hub.store.get('issues', item.issue_id).title, name: labelsOf(hub, item.issue_id).get(item.id),
    line: isActive(item) ? lineOf(item, liveOf(hub, item), waitOf(hub, item), waitReason(hub, item)) : '멈추는 중', needsMe: reason.needsMe,
  };
}

const belowIn = (all, id) => all.filter((item) => item.parent_id === id).flatMap((child) => [child, ...belowIn(all, child.id)]);

// 배정 하나의 지금 모습. 조직도와 순환선(trains.js)이 함께 써서 둘이 어긋나지 않는다
export function statusView(hub, assignment) {
  const cloud = cloudOf(hub, assignment.issue_id);
  if (cloud) {
    const { mark } = issueState(hub, hub.store.get('issues', assignment.issue_id));
    return { status: assignment.status, statusLabel: CLOUD_LABEL[cloud.state], mark, hold: null, line: CLOUD_LABEL[cloud.state], blocker: null, since: null, stall: null, resetsAt: null };
  }
  const live = liveOf(hub, assignment);
  const wait = waitOf(hub, assignment);
  const reason = waitReason(hub, assignment);
  // 충전 표시(lim)를 보면 화면이 '사용량이 다 찼습니다' 카드를 띄운다. 다른 까닭의 기다림에는 쓰지 않는다
  const mark = wait ? (wait.kind === 'limit' ? 'lim' : 'wait') : live?.asking ? 'ask' : live?.offline ? 'wait' : isStopped(assignment) ? 'stop' : MARK[assignment.status];
  return {
    status: assignment.status, statusLabel: wait ? ENV_WAIT[wait.kind].label : live?.offline ? ENV_WAIT.network.label : isStopped(assignment) ? '중단' : LABEL[assignment.status], mark, hold: assignment.hold,
    line: lineOf(assignment, live, wait, reason), blocker: blockerView(hub, reason), since: live?.since ?? null, stall: live?.stall ?? null, resetsAt: wait?.resetsAt ?? null,
  };
}

// sums: 이 배정과 모든 하위 배정의 { spent, paid }(spent.js)
function assignmentView(hub, assignment, { names, sums }) {
  const report = lastReport(hub, assignment.id);
  const probe = probeView(hub, assignment);
  return {
    id: assignment.id, parentId: assignment.parent_id, role: assignment.role, name: names.get(assignment.id), goal: assignment.parent_id ? assignment.goal : null,
    ...statusView(hub, assignment), probe, ...sums,
    // 시작하지 않은 배정은 회사가 비어 있다. 시험하는 동안에는 채워, 화면이 같은 한도의 배정을 한 묶음으로 보인다
    provider: assignment.provider ?? (probe?.trying ? pickOf(hub, assignment)?.provider : null) ?? null,
    level: report && assignment.role !== 'verifier' && ['reported', 'accepted'].includes(assignment.status) ? report.level : null, canStop: assignment.status !== 'cancelled' && isActive(assignment), canRetry: whyNoRetry(hub, assignment) === null, canSwitch: canSwitch(hub, assignment),
  };
}

// ── 결과 보고에 붙는 것: 확인한 항목, 미확인, 커밋 메시지 ──
function resultView(hub, reportId) {
  const report = hub.store.get('reports', reportId);
  const below = descendantsOf(hub, report.assignment_id);
  const accepted = below.filter((item) => item.status === 'accepted').map((item) => ({ item, report: lastReport(hub, item.id) })).filter((entry) => entry.report && entry.report.created_at <= report.created_at);
  const { outside } = report.files;
  const names = labelsOf(hub, hub.store.get('assignments', report.assignment_id).issue_id);
  return {
    reportId, result: report.result, details: report.body.details ?? null, level: accepted.some(({ item }) => item.role !== 'verifier') ? report.level : null, commitMessage: report.body.commitMessage ?? null,
    checks: accepted.flatMap(({ item, report: own }) => own.checks.map((check) => ({ reportId: own.id, by: names.get(item.id), id: check.id, what: check.what || check.command || check.id, level: check.level, command: check.command ?? null, reason: check.reason ?? null }))),
    // 여러 사람이 같은 것을 적었으면 하나로 보인다. 하나라도 남아 있으면 미확인이다. byUser 는 사용자가 '직접 확인함' 으로 닫은 것이다(questions.js 의 confirmUnverified)
    unverified: [...Map.groupBy(report.open.map((id) => hub.store.get('questions', id)).filter((item) => item.kind === 'unverified'), (item) => item.text)].map(([text, items]) => {
      const isDone = items.every((item) => item.status !== 'open');
      return { tag: tag(items[0]), text, done: isDone, byUser: isDone && items.some((item) => item.answered_by === 'user') };
    }),
    originals: accepted.filter(({ item }) => item.role !== 'verifier').map(({ item }) => ({ id: item.id, name: names.get(item.id) })),
    verified: verificationView(hub, report),
    // 허브가 파일을 직접 견줘 찾은 것. 보고에는 없어도 사용자에게 보인다
    files: { outside, unreported: [...new Set(accepted.flatMap(({ report: own }) => own.files.unreported))].filter((file) => !outside.includes(file)) },
  };
}

function messagesView(hub, issueId) {
  const messages = hub.store.all('SELECT * FROM messages WHERE issue_id = ? ORDER BY id', issueId);
  const files = Map.groupBy(hub.store.all('SELECT id, message_id, hash, name, mime, size FROM attachments WHERE issue_id = ? ORDER BY id', issueId), (file) => file.message_id);
  return messages.map((message) => {
    const { id, sender, text, meta, created_at: at } = message;
    const approval = meta?.approvalId ? hub.store.get('approvals', meta.approvalId) : null;
    const rerun = rerunOf(hub, message);
    return {
      id, sender, text, at, kind: meta?.kind ?? null, files: (files.get(id) ?? []).map(({ message_id: _, hash, ...file }) => ({ ...file, gone: !hub.attachments.info(hash) })), into: meta?.into ?? null, fromIssue: meta?.fromIssue ?? null,
      approval: approval && { kind: approval.kind, title: approval.title, text: approval.body.text ?? null, status: approval.status },
      result: meta?.reportId ? resultView(hub, meta.reportId) : null,
      rerun: rerun?.target ? { assignmentId: rerun.target.id } : null, // 이 멈춤 알림에서 지금 다시 실행할 수 있는 배정
    };
  });
}

// 도구 기록은 앞의 말마다 묶어 수만 보낸다
const logCounts = (hub, issueId) => hub.store.all(`SELECT coalesce((SELECT max(m.id) FROM messages m WHERE m.issue_id = ? AND m.created_at <= e.at), 0) AS after,
    sum(e.kind = 'tool') AS count, sum(e.kind = 'tool_result' AND e.is_error = 1) AS failed
  FROM events e JOIN runs r ON r.id = e.run_id WHERE r.issue_id = ? AND e.kind IN ('tool', 'tool_result') GROUP BY after ORDER BY after`, issueId, issueId);

export function issueView(hub, issueId) {
  const issue = hub.store.get('issues', issueId);
  const { root, all, todos, mark, progress, why, first, step, skipped } = issueState(hub, issue);
  const names = labelsOf(hub, issueId);
  const sums = spentIn(hub, issueId);
  const assignments = all.map((assignment) => assignmentView(hub, assignment, { names, sums: sums.of([assignment, ...belowIn(all, assignment.id)]) }));
  const pending = hub.store.all("SELECT * FROM approvals WHERE issue_id = ? AND status = 'pending' ORDER BY id", issueId);
  return {
    issue: { id: issue.id, projectId: issue.project_id, title: issue.title, status: issue.status, mergedInto: issue.merged_into, level: issue.level, models: issue.models, heldAt: issue.held_at, closedAt: issue.closed_at, ...sums.total },
    cloud: cloudView(hub, issueId), mark, progress, why, blocker: blockerView(hub, first), step, skipped, todos, assignments, rootId: root.id, canStop: all.some(isActive),
    messages: messagesView(hub, issueId), logs: logCounts(hub, issueId),
    questions: askedToUser(hub, issueId).map(({ id, text, why, options }) => ({ id, text, why, options })),
    memories: root.status === 'reported' || issue.status === 'done' ? pendingMemories(hub, issueId).map((item) => ({ id: item.id, kind: item.kind, text: item.text, why: item.why, where: item.where, by: callAgent(hub.store.get('agents', item.agent_id).name) })) : [],
    tidies: pendingTidies(hub, issueId).map((tidy) => ({ id: tidy.id, by: callAgent(tidy.name), ...tidy.body, changes: changesOf(tidy.body) })),
    approvals: pending.map(({ id, kind, title, body, assignment_id: by, created_at: at }) => ({ id, kind, title, body, at, by: names.get(by) })),
    fileCount: countFiles(hub, issueId), cost: hub.store.one('SELECT sum(cost) AS usd FROM runs WHERE issue_id = ?', issueId).usd,
  };
}

// 배정의 모델 이름. 돌았으면 그때 실제로 쓴 버전이다. 기록이 없는 옛 배정에 지금 버전을 붙이면 틀릴 수 있어 버전 없이 보인다
function modelLabel(hub, assignment, model) {
  const run = hub.store.one('SELECT id FROM runs WHERE assignment_id = ? AND provider = ? AND model = ? LIMIT 1', assignment.id, assignment.provider, assignment.model);
  if (!run) return hub.models.label(model);
  const used = hub.store.one(`SELECT e.name FROM events e JOIN runs r ON r.id = e.run_id WHERE e.assignment_id = ? AND e.kind = 'model' AND r.provider = ? AND r.model = ? ORDER BY e.id DESC LIMIT 1`, assignment.id, assignment.provider, assignment.model);
  return hub.models.label(model, used?.name ?? null);
}

// ── 배정 하나 자세히 ── 볼 수만 있다. 말은 오너에게만 건다(9장)
export function assignmentDetail(hub, id) {
  const assignment = hub.store.get('assignments', id);
  const issue = hub.store.get('issues', assignment.issue_id);
  const mine = (rule) => !assignment.parent_id || assignment.rules.includes(rule.id);
  const rules = [...liveRules(issue), ...issue.rules.filter((rule) => rule.retracted).map((rule) => ({ ...rule, text: `거둔 규칙 · ${rule.text} · 까닭: ${rule.retracted.why}` }))].filter(mine);
  const model = hub.models.of(assignment.provider, assignment.model);
  return {
    ...assignmentView(hub, assignment, { names: labelsOf(hub, issue.id), sums: spentIn(hub, issue.id).of([assignment, ...descendantsOf(hub, id)]) }), roleLabel: ROLE_LABEL[assignment.role], context: assignment.context, paths: assignment.paths, readOnly: Boolean(assignment.read_only), checks: assignment.checks,
    model: model ? { label: modelLabel(hub, assignment, model), effort: assignment.effort } : null, sendBacks: assignment.send_backs, reason: assignment.reason, rules,
    card: assignment.parent_id ? null : { level: issue.level, levelReason: issue.level_reason, request: issue.request, repro: issue.repro, tried: issue.tried },
    reports: hub.store.all('SELECT * FROM reports WHERE assignment_id = ? ORDER BY id DESC', id).map((report) => ({ id: report.id, at: report.created_at, result: report.result, summary: report.summary, level: assignment.role === 'verifier' ? null : report.level, checks: report.checks, files: report.files, body: report.body })),
    open: openItems(hub, id).filter((item) => item.from_id === id).map((item) => ({ tag: tag(item), kind: item.kind, text: item.text })),
  };
}

// 진행 기록. 한 말과 다음 말 사이(after) 또는 배정 하나(assignmentId)
export function logView(hub, { issueId = null, after = 0, assignmentId = null }) {
  const from = hub.store.get('messages', after)?.created_at ?? 0;
  const to = (issueId && hub.store.one('SELECT min(created_at) AS at FROM messages WHERE issue_id = ? AND id > ?', issueId, after).at) ?? Number.MAX_SAFE_INTEGER;
  // 조건을 하나만 적어야 색인을 쓴다. '? IS NULL OR …' 로 묶으면 다른 문제의 기록까지 모두 훑는다
  const [scope, id] = assignmentId ? ['t.assignment_id = ?', assignmentId] : ['t.assignment_id IN (SELECT id FROM assignments WHERE issue_id = ?)', issueId];
  const rows = hub.store.all(`SELECT t.id, t.at, t.kind, t.name, t.command, t.data_json, r.is_error, r.exit_code, r.data_json AS result_json, t.assignment_id
    FROM events t LEFT JOIN events r ON r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result'
    WHERE ${scope} AND t.kind IN ('tool', 'text', 'notice') AND t.at >= ? AND t.at < ? ORDER BY t.id DESC LIMIT ${LOG_PAGE + 1}`, id, from, to);
  const names = labelsOf(hub, issueId ?? hub.store.get('assignments', assignmentId)?.issue_id ?? null);
  const items = rows.slice(0, LOG_PAGE).reverse().map((row) => {
    const { done, target } = row.kind === 'tool' ? describeTool(row) : { done: row.kind === 'text' ? '생각' : '알림', target: row.data?.text ?? '' };
    return { id: row.id, at: row.at, who: names.get(row.assignment_id), act: done, target: String(target).slice(0, 400), failed: row.is_error === 1, output: row.is_error === 1 ? String(row.result?.text ?? '').slice(0, 1500) : null };
  });
  return { items, more: rows.length > LOG_PAGE };
}

// ── 목록 ── 제거한 프로젝트의 것은 보이지 않는다
export const SHOWN = 'project_id IN (SELECT id FROM projects WHERE removed_at IS NULL)';
const summary = (hub, issue) => {
  const { all, todos, mark, progress, why, first, waiting } = issueState(hub, issue);
  const working = all.slice(1).filter(isActive);
  // 일하는 것이 있으면 그것을 적는다. 인터넷을 기다리는 것을 적으면 상태와 어긋난다
  const lives = all.filter((item) => item.status === 'running').map((item) => liveOf(hub, item));
  const live = lives.findLast((item) => item && !item.offline) ?? lives.at(-1);
  const leads = working.filter((item) => item.role === 'lead');
  const people = new Set(leads.map((item) => item.name)).size;
  const lead = leads.length > 1 ? `${leads[0].name}의 일 ${leads.length}개` : leads[0]?.name;
  const helpers = working.length - leads.length;
  const cloud = cloudView(hub, issue.id);
  return {
    id: issue.id, projectId: issue.project_id, title: issue.title, status: issue.status, cloud, mark, progress, why, blocker: blockerView(hub, first), heldAt: issue.held_at, updatedAt: issue.updated_at, ...spentIn(hub, issue.id).total,
    who: !leads.length ? null : people > 1 ? `담당 ${people}명` : `${lead}${helpers ? ` + 작업자 ${helpers}명` : leads.length > 1 ? '' : ' 혼자'}`,
    now: cloud ? { text: CLOUD_LABEL[cloud.state] } : live ? { text: live.text, since: live.since } : mark === 'stop' ? { text: '중단함' } : waiting ? { text: ENV_WAIT[waiting.kind].line(waiting.provider) } : null, todos,
  };
};

// SQLite 의 lower 처럼 영문만 소문자로 바꾼다. 글자 수가 그대로라 찾은 자리를 원래 글에 쓸 수 있다
const lower = (text) => text.replace(/[A-Z]+/g, (part) => part.toLowerCase());
const CLIP = 80;
const LEAD = 24;

// 맞은 말의 앞뒤를 자른 한 줄. 그림 글자가 반으로 잘리지 않게 글자 단위로 센다
function clip(text, search) {
  const at = Math.max(0, lower(text).indexOf(lower(search)));
  const line = (part) => [...part.replace(/\s+/g, ' ')];
  const before = line(text.slice(0, at).trimStart());
  const rest = line(text.slice(at).trimEnd());
  const lead = before.slice(-LEAD);
  const shown = rest.slice(0, CLIP - lead.length);
  return `${lead.length < before.length ? '…' : ''}${lead.join('')}${shown.join('')}${shown.length < rest.length ? '…' : ''}`;
}

const PLACE = ['number', 'title', 'message'];

// 번호가 똑같은 문제, 제목, 대화 차례로 찾는다. 대화는 사용자와 오너의 말만 보고 허브의 안내(system)는 보지 않는다
function findIssues(hub, { projectId, search, offset }) {
  const number = Number(/^#?([1-9]\d{0,14})$/.exec(search)?.[1] ?? 0);
  // 말은 한 번만 훑어 문제마다 맞은 마지막 말을 얻는다. 문제마다 따로 찾으면 말이 많을 때 느리다
  return hub.store.all(`WITH said AS (SELECT issue_id, max(id) AS message_id FROM messages WHERE sender IN ('user', 'owner') AND instr(lower(text), lower(?)) > 0 GROUP BY issue_id),
      found AS (SELECT issues.*, message_id, CASE WHEN id = ? THEN 0 WHEN instr(lower(title), lower(?)) > 0 THEN 1 WHEN message_id IS NOT NULL THEN 2 END AS place FROM issues LEFT JOIN said ON issue_id = id)
    SELECT * FROM found WHERE place IS NOT NULL AND status <> 'merged' AND ${SHOWN} AND (? IS NULL OR project_id = ?)
    ORDER BY place, updated_at DESC, id DESC LIMIT ${PAGE + 1} OFFSET ?`, search, number, search, projectId, projectId, offset);
}

// 찾을 때만 found 를 더해 어디서 맞았는지 알린다. text 는 대화에서 맞았을 때만 있다
export function listIssues(hub, { projectId = null, search = null, offset = 0 } = {}) {
  const words = search?.trim();
  const rows = words ? findIssues(hub, { projectId, search: words, offset })
    : hub.store.all(`SELECT * FROM issues WHERE status <> 'merged' AND ${SHOWN} AND (? IS NULL OR project_id = ?) ORDER BY updated_at DESC, id DESC LIMIT ${PAGE + 1} OFFSET ?`, projectId, projectId, offset);
  const items = rows.slice(0, PAGE).map((issue) => {
    const { todos, who, now, ...item } = summary(hub, issue);
    if (words) item.found = { in: PLACE[issue.place], text: issue.place === 2 ? clip(hub.store.get('messages', issue.message_id).text, words) : null };
    return item;
  });
  return { items, more: rows.length > PAGE };
}

export function stateView(hub) {
  const open = hub.store.all(`SELECT * FROM issues WHERE status = 'open' AND ${SHOWN} ORDER BY updated_at DESC, id DESC`).map((issue) => summary(hub, issue));
  // 완료한 뒤에 남은 것: 기억할지, 정리할지
  const later = hub.store.all(`SELECT * FROM issues WHERE status = 'done' AND ${SHOWN} AND id IN (SELECT issue_id FROM memories WHERE status = 'pending' UNION SELECT issue_id FROM tidies WHERE status = 'pending')`).flatMap((issue) => issueState(hub, issue).todos);
  return {
    ...projectsView(hub),
    agents: hub.store.all(`SELECT id, project_id, name, area, paths_json, model_json FROM agents WHERE ${SHOWN} AND removed_at IS NULL ORDER BY id`).map(({ project_id: projectId, ...agent }) => ({ projectId, ...agent })),
    tools: hub.store.all('SELECT * FROM tools ORDER BY name'),
    issues: open.map(({ todos, ...issue }) => issue),
    todos: [...open.filter((issue) => !issue.heldAt).flatMap((issue) => issue.todos), ...later].sort((a, b) => a.at - b.at),
    roles: hub.store.setting('roles'), models: modelsView(hub), settings: uiSettings(hub),
    usage: hub.store.all('SELECT * FROM usage ORDER BY provider, window').map(({ provider, window, used, resets_at: resetsAt, observed_at: at }) => ({ provider, window, used, resetsAt, at })),
    limits: hub.store.all('SELECT provider, scope, window, resets_at FROM limits WHERE active = 1 AND kind = \'limit\'').map(({ resets_at: resetsAt, ...limit }) => ({ ...limit, resetsAt })),
    // 도구 검사가 지금 코드(new)로 도는지, 고장 나 앞의 사본(old)으로 도는지, 쓸 것이 없는지(none)
    guard: hub.runner.copy ? { state: hub.runner.copy.state, at: hub.runner.copy.at, why: hub.runner.copy.why } : null,
    ...overBudget(hub),
  };
}
