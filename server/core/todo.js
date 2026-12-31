// 문제마다 내가 답할 것과 지금 모습(상태 모양, 진행 단계, 기다리는 까닭)을 계산한다. 따로 저장하지 않고 그때그때 DB 에서 뽑는다.
import { isActive, labelsOf, rootOf } from './states.js';
import { askedToUser } from './questions.js';
import { lastReport } from './evidence.js';
import { callAgent, pendingMemories } from './memory.js';
import { pendingTidies } from './tidy.js';
import { WAIT, waitOf } from './limits.js';
import { waitReason } from './schedule.js';
import { cloudOf } from './cloud.js';

// 목록에 한 줄로 보일 글. 답변에 쓰는 꾸밈 기호는 뺀다
const firstLine = (text) => (String(text ?? '').split('\n').find((line) => line.trim())?.trim() ?? '').replace(/^(#{1,6}|[-*>])\s+/, '').replace(/\*\*|`/g, '');

const APPROVAL = {
  agent: (body) => ['새 담당 승인', `${callAgent(body.name)}을 만들까요?`],
  plan: (body) => ['계획 승인', firstLine(body.risk ?? body.reason)],
  split: (body) => ['계획 승인', firstLine(body.text)],
  danger: (body) => ['명령 확인', body.command],
  failure: (body) => ['실패', body.cause],
};

// 이 문제가 지금 기다리는 환경 하나. 사용자가 할 일이 있는 로그인을 먼저 보인다
const ORDER = ['login', 'limit', 'network', 'service'];
function waitingOf(hub, issue, all) {
  if (issue.status !== 'open') return null;
  const list = all.flatMap((assignment) => { const wait = waitOf(hub, assignment); return wait ? [{ kind: wait.kind, provider: assignment.provider, at: assignment.limit_at ?? assignment.updated_at }] : []; });
  return list.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.at - b.at)[0] ?? null;
}

function todosOf(hub, issue, root, all, waiting) {
  const list = hub.store.all("SELECT * FROM approvals WHERE issue_id = ? AND status = 'pending' ORDER BY id", issue.id).map((approval) => {
    const [label, text] = APPROVAL[approval.kind](approval.body);
    return { key: `approval:${approval.id}`, kind: approval.kind, label, text, at: approval.created_at, approvalId: approval.id };
  });
  const questions = askedToUser(hub, issue.id);
  if (questions.length) list.push({ key: `questions:${questions[0].id}`, kind: 'question', label: `질문 ${questions.length}개`, text: `${questions[0].text}${questions.length > 1 ? ` 외 ${questions.length - 1}개` : ''}`, at: questions[0].created_at });
  const nameOf = (assignment) => labelsOf(hub, issue.id).get(assignment.id);
  for (const assignment of all) {
    if (assignment.hold === 'model') list.push({ key: `model:${assignment.id}`, kind: 'model', label: '모델 없음', text: `${nameOf(assignment)} 에게 쓸 모델을 골라 주세요`, at: assignment.updated_at, assignmentId: assignment.id });
    const run = assignment.status === 'running' && hub.store.one("SELECT id, stall_json FROM runs WHERE assignment_id = ? AND status = 'running' AND stall_json IS NOT NULL ORDER BY id DESC LIMIT 1", assignment.id);
    if (run && !run.stall.kept) list.push({ key: `stall:${run.id}:${run.stall.kind}`, kind: 'stall', label: '헛도는 것 같음', text: `${nameOf(assignment)} · ${run.stall.text}`, at: run.stall.at, assignmentId: assignment.id });
  }
  if (waiting?.kind === 'login') list.push({ key: `login:${issue.id}:${waiting.provider}`, kind: 'login', label: WAIT.login.progress, text: WAIT.login.line(waiting.provider), at: waiting.at });
  if (root.status === 'failed') list.push({ key: `failed:${root.id}:${root.ended_at}`, kind: 'failure', label: '실패', text: root.reason, at: root.ended_at, assignmentId: root.id });
  if (root.status === 'reported' && !list.length && !all.some(isActive)) {
    const report = lastReport(hub, root.id);
    list.push({ key: `done:${report?.id ?? root.id}`, kind: 'done', label: '완료대기', text: firstLine(report?.summary), at: root.ended_at });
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

// ── 단계 ── 화면의 진행 점과 같은 자리. OVER 는 모두 끝난 것이다
const [IDLE, PLAN, WORK, CHECK, RESULT, OVER] = [0, 1, 2, 3, 4, 5];
const STAGE = { [PLAN]: '계획', [WORK]: '작업', [CHECK]: '검증' };

// 검증을 맡은 담당인가. 이름이 검증을 뜻하거나, 영역의 첫머리가 검증이면서 맡은 경로가 모두 시험 자리일 때다.
// '구현과 시험' 처럼 만드는 일도 함께 맡으면 아니다. '입력값 검증' 같은 기능을 맡은 담당은 경로로 걸러진다
const CHECKER = /^(테스트|테스터|시험|검증|검수|qa|test(s|er|ing)?|verif(y|ier|ication))(\s*담당)?$/i;
const MAKES = /(구현|개발|제작|수정)\s*(과|와|및|하고|하며|·|,|\/)/;
const TESTS = /(^|\/)(tests?|specs?|__tests__|e2e|시험|테스트)(\/|$)|\.(test|spec)\./i;
function isChecker({ name, area, paths }) {
  const head = String(area ?? '').split(/[:.\n]/)[0];
  if (MAKES.test(head)) return false;
  return CHECKER.test(name.trim()) || (/검증|검수|\bQA\b/i.test(head) && paths.length > 0 && paths.every((item) => TESTS.test(item)));
}

// 배정이 작업인지 검증인지. 작업자는 일을 나눠 준 담당을 따른다
function stagesOf(hub, all) {
  const byId = new Map(all.map((item) => [item.id, item]));
  const checkers = new Set(hub.store.all('SELECT * FROM agents WHERE id IN (SELECT agent_id FROM assignments WHERE issue_id = ?)', all[0].issue_id).filter(isChecker).map((agent) => agent.id));
  const stage = (item) => {
    if (item.role === 'verifier') return CHECK;
    const above = item.role === 'worker' && byId.get(item.parent_id);
    if (above && above.role !== 'owner') return stage(above);
    return checkers.has(item.agent_id) ? CHECK : WORK;
  };
  return new Map(all.slice(1).map((item) => [item.id, stage(item)]));
}

// 도는 채로 인터넷을 기다리는 배정인가. Codex 는 인터넷이 끊기면 끝나지 않고 스스로 붙들고 기다린다. 새 기록이 오면 저절로 풀린다.
// 답이 그 말을 옮겨 적은 것(text)은 세지 않고, 명령 확인을 기다리는 실행은 내 답을 기다리는 것으로 본다
export function isOffline(hub, assignment) {
  const run = assignment.status === 'running' && hub.store.one("SELECT id FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running') ORDER BY id DESC LIMIT 1", assignment.id);
  if (!run) return false;
  const last = hub.store.one("SELECT kind, json_extract(data_json, '$.text') AS text FROM events WHERE run_id = ? AND kind <> 'result' ORDER BY id DESC LIMIT 1", run.id);
  return last?.kind === 'notice' && /waiting for network/i.test(last.text ?? '') && !hub.store.one("SELECT id FROM approvals WHERE run_id = ? AND kind = 'danger' AND status = 'pending'", run.id);
}

// 온 자리. 담당이 돌면 그 일을 따르고, 아니면 마지막 결과 뒤에 맡긴 마지막 배정의 자리에 머문다. 그래서 오너가 보고를 살피는 동안 뒤로 튀지 않는다
function stepOf(hub, issue, root, all, stages, working) {
  if (issue.status !== 'open') return OVER;
  if (root.status === 'reported' && !all.some(isActive)) return RESULT;
  const below = all.slice(1);
  // 일부만 인터넷을 기다리면 실제로 일하는 것을 따르고, 모두 기다리면 있던 자리에 머문다
  const active = below.filter((item) => working.includes(item));
  const busy = active.length ? active : below.filter((item) => item.status === 'running');
  if (busy.length) return busy.every((item) => stages.get(item.id) === CHECK) ? CHECK : WORK;
  // 앞서 실패한 배정을 결과 뒤에 다시 시도한 것도 들게 만든 시각이 아니라 바뀐 시각을 본다
  const since = lastReport(hub, root.id)?.created_at ?? -1;
  const last = below.filter((item) => item.updated_at > since).sort((a, b) => a.id - b.id).at(-1);
  if (last) return stages.get(last.id);
  return hub.store.one('SELECT id FROM runs WHERE assignment_id = ? LIMIT 1', root.id) ? PLAN : IDLE;
}

// 거치지 않은 단계. 한 것처럼 보이지 않게 화면이 비워 둔다. 계획은 오너가 늘 한다
const skippedOf = (stages) => [WORK, CHECK].filter((step) => ![...stages.values()].includes(step));

// ── 모양과 글 ── 결과가 나왔고 더 정할 것이 없으면 완료대기(review)다. 완료는 사용자가 누를 때만 된다
// 사용자가 중단한 배정인가. 함께 멈춘 아래 배정(parent)도 든다. 완료(complete)나 합침(merge)으로 닫힌 것은 중단이 아니다
export const isStopped = (assignment) => assignment.status === 'cancelled' && ['user', 'parent'].includes(assignment.cancelled_by);

function markOf(issue, all, todos, later, waiting, running, working) {
  if (issue.status !== 'open') return 'ok';
  // 중단하면 프로세스가 꺼지는 중이어도, 기억 정리처럼 정할 것이 남았어도 중단이다. 그 뒤 실패한 배정을 다시 시도했으면 그 일을 따른다
  if (isStopped(all[0]) && !all.some(isActive)) return 'stop';
  if (todos.some((item) => item.kind === 'failure')) return 'fail';
  if (todos.length) return !later.length && todos.every((item) => item.kind === 'done') ? 'review' : 'ask';
  if (running.length) return working.length ? 'run' : 'wait';
  return waiting?.kind === 'limit' ? 'lim' : 'wait';
}

// 모양에서 끌어내 둘이 어긋나지 않게 한다
const PROGRESS = { ok: '완료', review: '완료대기', ask: '응답대기', fail: '응답대기', lim: '대기', wait: '대기', stop: '중단' };
const progressOf = (mark, step) => (mark === 'run' ? STAGE[step] : PROGRESS[mark]);

// ── 까닭 ── 응답대기면 무엇에 답할지, 대기면 무엇을 기다리는지, 중단이면 어떻게 잇는지. 나머지는 null
const RESUME = '말을 보내면 이어서 함';
function askWhy(todos) {
  const labels = Map.groupBy(todos.filter((item) => item.kind !== 'done'), (item) => item.label);
  return [...labels].map(([label, items]) => (items.length > 1 ? `${label} ${items.length}개` : label)).join(' · ');
}

// 기다리는 배정이 여럿이면 내가 풀 수 있는 것을, 그다음 먼저 줄 선 것을 문제의 까닭으로 삼는다
function firstWait(hub, all) {
  const since = (item) => (item.status === 'waiting_limit' ? item.limit_at ?? item.updated_at : item.ready_at);
  const list = all.map((item) => ({ item, reason: waitReason(hub, item) })).filter(({ reason }) => reason);
  return list.sort((a, b) => b.reason.needsMe - a.reason.needsMe || since(a.item) - since(b.item) || a.item.id - b.item.id)[0]?.reason ?? null;
}

const envWhy = ({ kind, provider }) => `${WAIT[kind].label} · ${WAIT[kind].line(provider)}`;
function waitWhy(hub, root, all, waiting, first) {
  if (root.status === 'cancelled' && !all.some(isActive)) return root.cancelled_by === 'complete' ? `완료를 취소함 · ${RESUME}` : RESUME;
  if (first) return first.why;
  if (waiting) return envWhy(waiting);
  if (!all.some((item) => ['queued', 'returned'].includes(item.status))) return '멈춘 일이 정리되기를 기다림'; // 멈춘 배정의 프로세스가 끝나야 위로 알린다
  return hub.paused ? '업데이트가 끝나기를 기다림' : '곧 시작'; // 막던 배정이 끝났으면 다음 점검 때 시작한다
}

// ── 웹으로 보낸 문제 ── 배정이 아니라 보낸 상태(cloud.js)를 따른다. 할 일의 종류가 failure 면 화면이 배정을 다시 시도하는 카드를 띄워서 cloud 로 따로 둔다
const CLOUD = {
  sending: { mark: 'run', step: WORK }, sent: { mark: 'run', step: WORK },
  failed: { mark: 'fail', step: IDLE, kind: 'cloud', label: '웹에서 시작하지 못함', text: (row) => row.error },
  unsure: { mark: 'ask', step: IDLE, kind: 'cloud', label: '웹에서 시작됐는지 확인', text: (row) => row.error },
  arrived: { mark: 'review', step: RESULT, kind: 'done', label: '완료대기', text: () => '결과 브랜치가 올라옴. 웹에서 모두 끝났는지 확인해 주세요' },
};
function cloudState(issue, root, row) {
  const isOpen = issue.status === 'open';
  const { kind, label, text, ...now } = CLOUD[row.state];
  const { mark, step } = isOpen ? now : { mark: 'ok', step: OVER };
  // 화면은 열쇠가 done: 으로 시작하는 것을 눌러 들어오면 '완료' 단추로 데려간다(web/src/Issue.jsx)
  const todos = isOpen && kind ? [{ key: `${kind}:cloud:${row.id}:${row.branch}:${row.state}`, kind, label, text: firstLine(text(row)), at: row.arrived_at ?? issue.updated_at, issueId: issue.id, issue: issue.title }] : [];
  const progress = progressOf(mark, step);
  return { root, all: [root], cloud: row, waiting: null, todos, mark, progress, why: progress === '응답대기' ? label : null, first: null, step, skipped: [CHECK] };
}

// 오너와 그 아래 모두. 차례는 states.js 의 descendantsOf 와 같다. 열린 문제마다 부르므로 배정마다 따로 묻지 않고 한 번에 읽는다
function treeOf(hub, issueId) {
  const rows = hub.store.all('SELECT * FROM assignments WHERE issue_id = ? ORDER BY id', issueId);
  const children = Map.groupBy(rows, (item) => item.parent_id);
  const below = (id) => (children.get(id) ?? []).flatMap((item) => [item, ...below(item.id)]);
  const root = rows.find((item) => item.parent_id === null && item.role === 'owner');
  return [root, ...below(root.id)];
}

// cloud 는 클로드 코드 웹으로 보낸 기록이다. 보낸 문제가 아니면 null
export function issueState(hub, issue) {
  const cloud = cloudOf(hub, issue.id);
  if (cloud) return cloudState(issue, rootOf(hub, issue.id), cloud);
  const all = treeOf(hub, issue.id);
  const [root] = all;
  const waiting = waitingOf(hub, issue, all);
  const now = issue.status === 'open' ? todosOf(hub, issue, root, all, waiting) : [];
  const later = laterOf(hub, issue);
  const todos = [...now, ...later];
  const stages = stagesOf(hub, all);
  const running = all.filter((item) => item.status === 'running');
  const working = running.filter((item) => !isOffline(hub, item));
  const mark = markOf(issue, all, now, later, waiting, running, working);
  const step = stepOf(hub, issue, root, all, stages, working);
  const progress = progressOf(mark, step);
  const offline = progress === '대기' && running.length > 0; // 대기인데 도는 것이 있으면 모두 인터넷을 기다리는 것이다
  const first = !offline && ['응답대기', '대기'].includes(progress) ? firstWait(hub, all) : null;
  const why = mark === 'stop' ? RESUME : progress === '응답대기' ? askWhy(todos) : offline ? envWhy({ kind: 'network' }) : progress === '대기' ? waitWhy(hub, root, all, waiting, first) : null;
  return { root, all, cloud, waiting, todos, mark, progress, why, first, step, skipped: skippedOf(stages) };
}
