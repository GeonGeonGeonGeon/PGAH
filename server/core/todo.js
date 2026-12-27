// 문제마다 내가 답할 것과 지금 모습(상태 모양, 진행 단계)을 계산한다. 따로 저장하지 않고 그때그때 DB 에서 뽑는다.
import { descendantsOf, isActive, rootOf } from './states.js';
import { askedToUser } from './questions.js';
import { lastReport } from './evidence.js';
import { callAgent, pendingMemories } from './memory.js';
import { pendingTidies } from './tidy.js';

// 목록에 한 줄로 보일 글. 답변에 쓰는 꾸밈 기호는 뺀다
const firstLine = (text) => (String(text ?? '').split('\n').find((line) => line.trim())?.trim() ?? '').replace(/^(#{1,6}|[-*>])\s+/, '').replace(/\*\*|`/g, '');

const APPROVAL = {
  agent: (body) => ['새 담당 승인', `${callAgent(body.name)}을 만들까요?`],
  plan: (body) => ['계획 승인', body.reason],
  split: (body) => ['계획 승인', firstLine(body.text)],
  danger: (body) => ['명령 확인', body.command],
  failure: (body) => ['실패', body.cause],
};

function todosOf(hub, issue, root, all) {
  const list = hub.store.all("SELECT * FROM approvals WHERE issue_id = ? AND status = 'pending' ORDER BY id", issue.id).map((approval) => {
    const [label, text] = APPROVAL[approval.kind](approval.body);
    return { key: `approval:${approval.id}`, kind: approval.kind, label, text, at: approval.created_at, approvalId: approval.id };
  });
  const questions = askedToUser(hub, issue.id);
  if (questions.length) list.push({ key: `questions:${questions[0].id}`, kind: 'question', label: `질문 ${questions.length}개`, text: `${questions[0].text}${questions.length > 1 ? ` 외 ${questions.length - 1}개` : ''}`, at: questions[0].created_at });
  for (const assignment of all) {
    if (assignment.hold === 'model') list.push({ key: `model:${assignment.id}`, kind: 'model', label: '모델 없음', text: `${assignment.name} 에게 쓸 모델을 골라 주세요`, at: assignment.updated_at, assignmentId: assignment.id });
    const run = assignment.status === 'running' && hub.store.one("SELECT id, stall_json FROM runs WHERE assignment_id = ? AND status = 'running' AND stall_json IS NOT NULL ORDER BY id DESC LIMIT 1", assignment.id);
    if (run && !run.stall.kept) list.push({ key: `stall:${run.id}:${run.stall.kind}`, kind: 'stall', label: '헛도는 것 같음', text: `${assignment.name} · ${run.stall.text}`, at: run.stall.at, assignmentId: assignment.id });
  }
  if (root.status === 'failed') list.push({ key: `failed:${root.id}:${root.ended_at}`, kind: 'failure', label: '실패', text: root.reason, at: root.ended_at, assignmentId: root.id });
  if (root.status === 'reported' && !list.length && !all.some(isActive)) {
    const report = lastReport(hub, root.id);
    list.push({ key: `done:${report?.id ?? root.id}`, kind: 'done', label: '완료 확인', text: firstLine(report?.summary), at: root.ended_at });
  }
  return list.sort((a, b) => a.at - b.at).map((item) => ({ ...item, issueId: issue.id, issue: issue.title }));
}

// 결과를 받은 뒤에 정할 것. 완료한 문제에도 남는다. 완료 전의 기억 제안은 결과와 함께 보이므로 따로 세지 않는다
function laterOf(hub, issue) {
  const list = pendingTidies(hub, issue.id).map((tidy) => ({ key: `tidy:${tidy.id}`, kind: 'tidy', label: '기억 정리', text: `${callAgent(tidy.name)}의 기억 ${tidy.body.before}개를 ${tidy.body.after}개로`, at: tidy.created_at }));
  const memories = issue.status === 'done' ? pendingMemories(hub, issue.id) : [];
  if (memories.length) list.push({ key: `memory:${issue.id}`, kind: 'memory', label: `기억할 것 ${memories.length}개`, text: memories[0].text, at: issue.closed_at });
  return list.map((item) => ({ ...item, issueId: issue.id, issue: issue.title }));
}

// 화면의 진행 점: 0 요청 정리 · 1 계획 승인 · 2 진행 · 3 검증 · 4 결과 보고 · 5 완료(6 이면 모두 끝)
function stepOf(issue, root, all, todos) {
  if (issue.status === 'done') return 6;
  if (root.status === 'reported' && !all.some(isActive)) return 4;
  if (all.some((item) => item.role === 'verifier' && isActive(item))) return 3;
  if (todos.some((item) => ['plan', 'split', 'agent'].includes(item.kind)) && !all.slice(1).some(isActive)) return 1;
  return all.length > 1 ? 2 : 0;
}

// 거치지 않은 단계. 한 것처럼 보이지 않게 화면이 비워 둔다
const skippedOf = (issue, all) => [...(issue.plan ? [] : [1]), ...(all.some((item) => item.role === 'verifier') ? [] : [3])];

function markOf(issue, all, todos) {
  if (issue.status !== 'open') return 'ok';
  if (todos.some((item) => item.kind === 'failure')) return 'fail';
  if (todos.length) return 'ask';
  if (all.some((item) => item.status === 'running')) return 'run';
  if (all.some((item) => item.status === 'waiting_limit' || item.hold === 'limit')) return 'lim';
  return 'wait';
}

export function issueState(hub, issue) {
  const root = rootOf(hub, issue.id);
  const all = [root, ...descendantsOf(hub, root.id)];
  const now = issue.status === 'open' ? todosOf(hub, issue, root, all) : [];
  const todos = [...now, ...laterOf(hub, issue)];
  return { root, all, todos, mark: markOf(issue, all, now), step: stepOf(issue, root, all, now), skipped: skippedOf(issue, all) };
}
