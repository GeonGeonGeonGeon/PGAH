// 화면에 보낼 모양. 상태 이름은 한국어로 바꿔 함께 보낸다. 큰 것(보고 원문, 기록, 변경 내용)은 누를 때 따로 준다.
import fs from 'node:fs';
import path from 'node:path';
import { LABEL, ROLE_LABEL, descendantsOf, isActive } from './states.js';
import { HOLD_LABEL } from './schedule.js';
import { lastReport } from './evidence.js';
import { askedToUser, openItems, tag } from './questions.js';
import { limitFor } from './limits.js';
import { issueState } from './todo.js';
import { describeTool, nowText } from './describe.js';
import { countFiles } from './diff.js';
import { uiSettings } from './settings.js';
import { callAgent, pendingMemories } from './memory.js';
import { pendingTidies } from './tidy.js';
import { verificationView } from './verify.js';

const PAGE = 30;
const LOG_PAGE = 200;

// ── 배정 한 줄(조직도) ──
const MARK = { queued: 'wait', returned: 'wait', running: 'run', waiting_children: 'run', waiting_answer: 'ask', waiting_limit: 'lim', reported: 'ok', accepted: 'ok', failed: 'fail', cancelled: 'wait' };
const WAIT = { waiting_children: '하위 결과를 기다림', reported: '보고함', accepted: '보고함', cancelled: '멈춤' };

function liveOf(hub, assignment) {
  const run = assignment.status === 'running' && hub.store.one("SELECT * FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running') ORDER BY id DESC LIMIT 1", assignment.id);
  if (!run) return null;
  const last = hub.store.one("SELECT kind, name, command, data_json FROM events WHERE run_id = ? AND kind IN ('tool', 'text') ORDER BY id DESC LIMIT 1", run.id);
  const asking = hub.store.one("SELECT id FROM approvals WHERE run_id = ? AND kind = 'danger' AND status = 'pending'", run.id);
  return { text: asking ? '명령 확인을 기다림' : nowText(last), asking: Boolean(asking), since: run.started_at, stall: run.stall && !run.stall.kept ? run.stall.text : null };
}

function lineOf(hub, assignment, live, limit) {
  if (live) return live.text;
  if (assignment.status === 'waiting_answer') return assignment.parent_id ? '답을 기다림' : '내 답을 기다림';
  if (limit) return '충전되면 이어서';
  if (assignment.status === 'failed') return assignment.reason;
  if (assignment.status === 'queued' || assignment.status === 'returned') return assignment.hold ? HOLD_LABEL[assignment.hold] : '곧 시작';
  return WAIT[assignment.status] ?? LABEL[assignment.status];
}

function assignmentView(hub, assignment) {
  const live = liveOf(hub, assignment);
  const report = lastReport(hub, assignment.id);
  const limited = assignment.status === 'waiting_limit' || assignment.hold === 'limit';
  const limit = assignment.hold === 'limit' ? hub.store.get('limits', assignment.hold_ref) : limited ? limitFor(hub, assignment.provider, assignment.model) : null;
  return {
    id: assignment.id, parentId: assignment.parent_id, role: assignment.role, name: assignment.name, goal: assignment.parent_id ? assignment.goal : null,
    status: assignment.status, statusLabel: LABEL[assignment.status], mark: limited ? 'lim' : live?.asking ? 'ask' : MARK[assignment.status], hold: assignment.hold,
    line: lineOf(hub, assignment, live, limit), since: live?.since ?? null, stall: live?.stall ?? null, resetsAt: limit?.resets_at ?? null, provider: assignment.provider,
    level: report && assignment.role !== 'verifier' && ['reported', 'accepted'].includes(assignment.status) ? report.level : null, canStop: assignment.status !== 'cancelled' && isActive(assignment), canRetry: assignment.status === 'failed',
  };
}

// ── 결과 보고에 붙는 것: 확인한 항목, 미확인, 커밋 메시지 ──
function resultView(hub, reportId) {
  const report = hub.store.get('reports', reportId);
  const below = descendantsOf(hub, report.assignment_id);
  const accepted = below.filter((item) => item.status === 'accepted').map((item) => ({ item, report: lastReport(hub, item.id) })).filter((entry) => entry.report && entry.report.created_at <= report.created_at);
  const { outside } = report.files;
  return {
    reportId, result: report.result, level: accepted.some(({ item }) => item.role !== 'verifier') ? report.level : null, commitMessage: report.body.commitMessage ?? null,
    checks: accepted.flatMap(({ item, report: own }) => own.checks.map((check) => ({ reportId: own.id, by: item.name, id: check.id, what: check.what || check.command || check.id, level: check.level, command: check.command ?? null, reason: check.reason ?? null }))),
    // 여러 사람이 같은 것을 적었으면 하나로 보인다. 하나라도 남아 있으면 미확인이다
    unverified: [...Map.groupBy(report.open.map((id) => hub.store.get('questions', id)).filter((item) => item.kind === 'unverified'), (item) => item.text)].map(([text, items]) => ({ tag: tag(items[0]), text, done: items.every((item) => item.status !== 'open') })),
    originals: accepted.filter(({ item }) => item.role !== 'verifier').map(({ item }) => ({ id: item.id, name: item.name })),
    verified: verificationView(hub, report.verification_id),
    // 허브가 파일을 직접 견줘 찾은 것. 보고에는 없어도 사용자에게 보인다
    files: { outside, unreported: [...new Set(accepted.flatMap(({ report: own }) => own.files.unreported))].filter((file) => !outside.includes(file)) },
  };
}

function messagesView(hub, issueId) {
  const messages = hub.store.all('SELECT * FROM messages WHERE issue_id = ? ORDER BY id', issueId);
  const files = Map.groupBy(hub.store.all('SELECT id, message_id, hash, name, mime, size FROM attachments WHERE issue_id = ? ORDER BY id', issueId), (file) => file.message_id);
  return messages.map(({ id, sender, text, meta, created_at: at }) => {
    const approval = meta?.approvalId ? hub.store.get('approvals', meta.approvalId) : null;
    return {
      id, sender, text, at, kind: meta?.kind ?? null, files: (files.get(id) ?? []).map(({ message_id: _, hash, ...file }) => ({ ...file, gone: !hub.attachments.info(hash) })), into: meta?.into ?? null, fromIssue: meta?.fromIssue ?? null,
      approval: approval && { kind: approval.kind, title: approval.title, text: approval.body.text ?? null, status: approval.status },
      result: meta?.reportId ? resultView(hub, meta.reportId) : null,
    };
  });
}

// 도구 기록은 앞의 말마다 묶어 수만 보낸다
const logCounts = (hub, issueId) => hub.store.all(`SELECT coalesce((SELECT max(m.id) FROM messages m WHERE m.issue_id = ? AND m.created_at <= e.at), 0) AS after,
    sum(e.kind = 'tool') AS count, sum(e.kind = 'tool_result' AND e.is_error = 1) AS failed
  FROM events e JOIN runs r ON r.id = e.run_id WHERE r.issue_id = ? AND e.kind IN ('tool', 'tool_result') GROUP BY after ORDER BY after`, issueId, issueId);

export function issueView(hub, issueId) {
  const issue = hub.store.get('issues', issueId);
  const { root, all, todos, mark, step, skipped } = issueState(hub, issue);
  const assignments = all.map((assignment) => assignmentView(hub, assignment));
  const pending = hub.store.all("SELECT * FROM approvals WHERE issue_id = ? AND status = 'pending' ORDER BY id", issueId);
  return {
    issue: { id: issue.id, projectId: issue.project_id, title: issue.title, status: issue.status, mergedInto: issue.merged_into, level: issue.level, models: issue.models, heldAt: issue.held_at, closedAt: issue.closed_at },
    mark, step, skipped, todos, assignments, rootId: root.id, canStop: all.some(isActive),
    messages: messagesView(hub, issueId), logs: logCounts(hub, issueId),
    questions: askedToUser(hub, issueId).map(({ id, text, why, options }) => ({ id, text, why, options })),
    memories: root.status === 'reported' || issue.status === 'done' ? pendingMemories(hub, issueId).map((item) => ({ id: item.id, kind: item.kind, text: item.text, where: item.where, by: callAgent(hub.store.get('agents', item.agent_id).name) })) : [],
    tidies: pendingTidies(hub, issueId).map((tidy) => ({ id: tidy.id, by: callAgent(tidy.name), ...tidy.body })),
    approvals: pending.map(({ id, kind, title, body, assignment_id: by, created_at: at }) => ({ id, kind, title, body, at, by: all.find((item) => item.id === by)?.name })),
    fileCount: countFiles(hub, issueId), cost: hub.store.one('SELECT sum(cost) AS usd FROM runs WHERE issue_id = ?', issueId).usd,
  };
}

// ── 배정 하나 자세히 ── 볼 수만 있다. 말은 오너에게만 건다(9장)
export function assignmentDetail(hub, id) {
  const assignment = hub.store.get('assignments', id);
  const issue = hub.store.get('issues', assignment.issue_id);
  const rules = assignment.parent_id ? issue.rules.filter((rule) => assignment.rules.includes(rule.id)) : issue.rules;
  const model = hub.models.list.find((item) => item.provider === assignment.provider && item.model === assignment.model);
  return {
    ...assignmentView(hub, assignment), roleLabel: ROLE_LABEL[assignment.role], context: assignment.context, paths: assignment.paths, readOnly: Boolean(assignment.read_only), checks: assignment.checks,
    model: model ? { label: model.label, effort: assignment.effort } : null, sendBacks: assignment.send_backs, reason: assignment.reason, rules,
    card: assignment.parent_id ? null : { level: issue.level, levelReason: issue.level_reason, request: issue.request, repro: issue.repro, tried: issue.tried },
    reports: hub.store.all('SELECT * FROM reports WHERE assignment_id = ? ORDER BY id DESC', id).map((report) => ({ id: report.id, at: report.created_at, result: report.result, summary: report.summary, level: assignment.role === 'verifier' ? null : report.level, checks: report.checks, files: report.files, body: report.body })),
    open: openItems(hub, id).filter((item) => item.from_id === id).map((item) => ({ tag: tag(item), kind: item.kind, text: item.text })),
  };
}

// 진행 기록. 한 말과 다음 말 사이(after) 또는 배정 하나(assignmentId)
export function logView(hub, { issueId = null, after = 0, assignmentId = null }) {
  const from = hub.store.get('messages', after)?.created_at ?? 0;
  const to = (issueId && hub.store.one('SELECT min(created_at) AS at FROM messages WHERE issue_id = ? AND id > ?', issueId, after).at) ?? Number.MAX_SAFE_INTEGER;
  const rows = hub.store.all(`SELECT t.id, t.at, t.kind, t.name, t.command, t.data_json, r.is_error, r.exit_code, r.data_json AS result_json, a.name AS who
    FROM events t JOIN assignments a ON a.id = t.assignment_id LEFT JOIN events r ON r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result'
    WHERE (? IS NULL OR a.issue_id = ?) AND (? IS NULL OR t.assignment_id = ?) AND t.kind IN ('tool', 'text', 'notice') AND t.at >= ? AND t.at < ? ORDER BY t.id DESC LIMIT ${LOG_PAGE + 1}`,
  issueId, issueId, assignmentId, assignmentId, from, to);
  const items = rows.slice(0, LOG_PAGE).reverse().map((row) => {
    const { done, target } = row.kind === 'tool' ? describeTool(row) : { done: row.kind === 'text' ? '생각' : '알림', target: row.data?.text ?? '' };
    return { id: row.id, at: row.at, who: row.who, act: done, target: String(target).slice(0, 400), failed: row.is_error === 1, output: row.is_error === 1 ? String(row.result?.text ?? '').slice(0, 1500) : null };
  });
  return { items, more: rows.length > LOG_PAGE };
}

// ── 목록 ──
const summary = (hub, issue) => {
  const { root, all, todos, mark } = issueState(hub, issue);
  const working = all.slice(1).filter(isActive);
  const busy = all.filter((item) => item.status === 'running').at(-1);
  const live = busy && liveOf(hub, busy);
  const leads = working.filter((item) => item.role === 'lead');
  return {
    id: issue.id, projectId: issue.project_id, title: issue.title, status: issue.status, mark, heldAt: issue.held_at, updatedAt: issue.updated_at,
    who: !leads.length ? null : leads.length > 1 ? `담당 ${leads.length}명` : `${leads[0].name}${working.length > 1 ? ` + 작업자 ${working.length - 1}명` : ' 혼자'}`,
    now: live ? { text: live.text, since: live.since } : root.status === 'cancelled' ? { text: '멈춤' } : mark === 'lim' ? { text: '충전되면 이어서' } : null, todos,
  };
};

export function listIssues(hub, { projectId = null, search = null, offset = 0 } = {}) {
  const rows = hub.store.all(`SELECT * FROM issues WHERE status <> 'merged' AND (? IS NULL OR project_id = ?) AND (? IS NULL OR instr(lower(title), lower(?)) > 0)
    ORDER BY updated_at DESC, id DESC LIMIT ${PAGE + 1} OFFSET ?`, projectId, projectId, search || null, search || null, offset);
  return { items: rows.slice(0, PAGE).map((issue) => { const { todos, who, now, ...item } = summary(hub, issue); return item; }), more: rows.length > PAGE };
}

export function stateView(hub) {
  const open = hub.store.all("SELECT * FROM issues WHERE status = 'open' ORDER BY updated_at DESC, id DESC").map((issue) => summary(hub, issue));
  // 완료한 뒤에 남은 것: 기억할지, 정리할지
  const later = hub.store.all("SELECT * FROM issues WHERE status = 'done' AND id IN (SELECT issue_id FROM memories WHERE status = 'pending' UNION SELECT issue_id FROM tidies WHERE status = 'pending')").flatMap((issue) => issueState(hub, issue).todos);
  return {
    projects: hub.store.all('SELECT * FROM projects ORDER BY id').map(({ id, name, path: folder }) => ({ id, name, path: folder, missing: !fs.existsSync(folder), codegraph: fs.existsSync(path.join(folder, '.codegraph')), isHub: path.resolve(folder) === path.resolve(hub.base ?? '') })),
    agents: hub.store.all('SELECT id, project_id, name, area, paths_json, model_json FROM agents ORDER BY id').map(({ project_id: projectId, ...agent }) => ({ projectId, ...agent })),
    tools: hub.store.all('SELECT * FROM tools ORDER BY name'),
    issues: open.map(({ todos, ...issue }) => issue),
    todos: [...open.filter((issue) => !issue.heldAt).flatMap((issue) => issue.todos), ...later].sort((a, b) => a.at - b.at),
    roles: hub.store.setting('roles'), models: hub.models.list.map(({ id, provider, label, efforts }) => ({ id, provider, label, efforts })), settings: uiSettings(hub),
    usage: hub.store.all('SELECT * FROM usage ORDER BY provider, window').map(({ provider, window, used, resets_at: resetsAt, observed_at: at }) => ({ provider, window, used, resetsAt, at })),
    limits: hub.store.all('SELECT provider, scope, window, resets_at FROM limits WHERE active = 1').map(({ resets_at: resetsAt, ...limit }) => ({ ...limit, resetsAt })),
  };
}
