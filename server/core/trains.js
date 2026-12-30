// 순환선 화면에 보낼 배정(/api/trains). 제거하지 않은 모든 프로젝트의 열린 문제에 든 배정이 지금 어떤 모습인지만 준다. 기차로 묶는 일은 화면이 한다.
import { SHOWN, statusView } from './view.js';
import { labelsOf } from './states.js';
import { issueState } from './todo.js';
import { netChanges } from './diff.js';
import { lastVerification } from './verify.js';
import { askedToUser } from './questions.js';
import { waitOf } from './limits.js';

const firstLine = (text) => String(text ?? '').split('\n').find((line) => line.trim())?.trim() ?? '';

// 사용자가 답하거나 봐야 하는 배정. '내가 답할 것' 에서 끌어내 둘이 어긋나지 않게 한다. 보류한 문제의 것은 거기서도 빠진다.
// 완료 대기는 할 일이 끝난 것이고, 기억을 정리할지는 배정이 아니라 담당의 일이라 넣지 않는다
function needsOf(hub, issue, { all, todos }) {
  if (issue.held_at) return new Set();
  return new Set(todos.flatMap((todo) => {
    if (todo.approvalId) {
      const { kind, body, assignment_id: by } = hub.store.get('approvals', todo.approvalId);
      return kind === 'failure' ? [by, body.failedId] : [by]; // 실패를 올린 오너와 실패한 배정 둘 다
    }
    if (todo.kind === 'question') return askedToUser(hub, issue.id).map((item) => item.from_id);
    if (todo.kind === 'login') return all.filter((item) => waitOf(hub, item)?.kind === 'login').map((item) => item.id);
    return todo.kind !== 'done' && todo.assignmentId ? [todo.assignmentId] : [];
  }));
}

// 검증자가 지금 보고 있는 변경을 만든 배정. 작업자가 고친 것은 그 위 담당의 일이기도 하다
function checkingOf(hub, issue, rows) {
  const verification = lastVerification(hub, issue.id);
  if (verification?.status !== 'running') return new Set();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const found = new Set();
  for (const change of netChanges(hub, issue.id).flatMap((entry) => entry.rows)) {
    if (change.id > verification.upto) continue;
    for (let item = byId.get(change.assignment_id); item && item.role !== 'owner'; item = byId.get(item.parent_id)) found.add(item.id);
  }
  return found;
}

// 웹으로 보낸 문제에는 이 PC 에서 도는 배정이 없어 기차도 없다
export function trainsView(hub) {
  const issues = hub.store.all(`SELECT * FROM issues WHERE status = 'open' AND ${SHOWN} AND id NOT IN (SELECT issue_id FROM clouds)`);
  const trains = issues.flatMap((issue) => {
    const state = issueState(hub, issue);
    const names = labelsOf(hub, issue.id);
    const needs = needsOf(hub, issue, state);
    const checking = checkingOf(hub, issue, state.all);
    return state.all.map((row) => {
      const { status, statusLabel, mark, hold, line, since, stall, resetsAt } = statusView(hub, row);
      return {
        id: row.id, issueId: issue.id, issueTitle: issue.title, heldAt: issue.held_at, projectId: issue.project_id, agentId: row.agent_id, parentId: row.parent_id, role: row.role,
        agentName: row.name, name: names.get(row.id), goal: row.parent_id ? firstLine(row.goal) : null,
        status, statusLabel, mark, hold, line, since, stall, resetsAt, checking: checking.has(row.id), needsMe: needs.has(row.id),
      };
    });
  });
  return { trains: trains.sort((a, b) => a.id - b.id) };
}
