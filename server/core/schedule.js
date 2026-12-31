// 준비된 배정을 바로 시작한다. 동시 실행 수는 제한하지 않고, 맡은 경로가 겹쳐도 함께 돈다. 아래 이유가 있을 때만 기다리게 한다(7장).
import { childrenOf, isActive, labelsOf } from './states.js';
import { CLI, WAIT, cliHold, limitFor, tellCli, waitOf } from './limits.js';
import { modelFor } from './models.js';
import { seatHold } from './seats.js';
import { launch, sessionHolder } from './runs.js';
import { pending } from './inbox.js';
import { askedBy } from './questions.js';
import { pendingOf } from './approvals.js';
import { copyOf } from './areas.js';
import { copyHold } from './workcopies.js';
import { landingHold } from './landing.js';
import { restartHold, restartWhy } from './restart.js';

function holdOf(hub, assignment, issue, pick) {
  const landing = landingHold(hub, assignment) ?? restartHold(hub, assignment); // 앞의 것은 시작을 기다리는 것이 아니라, 보고한 뒤 사본의 일을 원본에 합치는 중이다
  if (landing) return landing;
  if (assignment.not_before > hub.now()) return { hold: 'delay' };
  if (!pick) return { hold: 'model' };
  const limit = assignment.probe ? null : limitFor(hub, pick.provider, pick.model);
  if (limit) return { hold: 'limit', hold_ref: limit.id };
  // 같은 담당의 배정도 함께 돈다. 다만 멈추는 중인 앞 실행은 몇 초면 끝나니 기다렸다 그 대화를 잇고, 한 대화를 둘이 함께 잇지 않는다.
  // 담당은 멈춘 작업자가 모두 꺼진 뒤에 시작한다. 담당이 먼저 실패했으면 작업자가 직접 멈춘 것으로 적히므로 누가 멈췄는지는 가리지 않는다
  const busy = hub.store.one("SELECT a.id FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE r.status IN ('starting', 'running') AND (a.id = ? OR (a.issue_id = ? AND a.agent_id = ? AND a.status <> 'running') OR (a.parent_id = ? AND a.status = 'cancelled'))", assignment.id, issue.id, assignment.agent_id, assignment.role === 'lead' ? assignment.id : null)
    ?? sessionHolder(hub, assignment, pick.provider);
  if (busy) return { hold: 'session', hold_ref: busy.id };
  return copyHold(hub, assignment, hub.store.get('projects', issue.project_id)) ?? seatHold(hub, assignment) ?? hub.runner.blocked?.(pick.provider) ?? null; // 도구 검사 없이 돌리지 않고, 새 버전의 CLI 는 점검한 뒤에 돌린다
}

export function schedule(hub) {
  if (hub.paused) return;
  const ready = hub.store.all("SELECT a.* FROM assignments a JOIN issues i ON i.id = a.issue_id JOIN projects p ON p.id = i.project_id WHERE a.status IN ('queued', 'returned') AND i.status = 'open' AND p.removed_at IS NULL ORDER BY a.ready_at, a.id");
  for (const assignment of ready) {
    const issue = hub.store.get('issues', assignment.issue_id);
    // 시작한 배정은 처음 고른 모델로 끝까지 간다. 오너는 문제와 함께 사니, 이번 문제의 모델을 바꾸면 다음 턴부터 따른다
    const fixed = assignment.provider && !(assignment.role === 'owner' && issue.models);
    const pick = fixed ? { provider: assignment.provider, model: assignment.model, effort: assignment.effort } : modelFor(hub, issue, assignment);
    const wait = holdOf(hub, assignment, issue, pick);
    if (!wait) { launch(hub, hub.store.get('assignments', assignment.id), issue, pick); continue; }
    if (wait.hold !== assignment.hold || (wait.hold_ref ?? null) !== assignment.hold_ref) {
      hub.store.update('assignments', assignment.id, { hold: wait.hold, hold_ref: wait.hold_ref ?? null });
      const [state, provider] = cliHold(wait.hold);
      if (state === 'bad') tellCli(hub, issue.id, hub.runner.trouble(provider));
      hub.touch(issue.id);
    }
  }
}

// ── 왜 기다리는지(화면용) ── 위에서 적어 둔 까닭(hold, hold_ref)을 읽어 말로 바꾸기만 한다. 시작하는 조건에는 쓰지 않는다
const RESUME = { error: '오류로 멈춰 잠깐 쉬는 중 · 잠시 뒤 저절로 다시 시작', lost: '실행이 갑자기 끊겨 잠깐 쉬는 중 · 잠시 뒤 저절로 다시 시작' };
const READY = ['queued', 'returned'];
const BEHIND = ['paths', 'session', 'copies', 'landing']; // hold_ref 가 배정을 가리키는 까닭. limit 이면 limits 의 번호다

const outage = (kind, provider) => ({ why: `${WAIT[kind].label} · ${WAIT[kind].line(provider)}`, by: null, needsMe: false });
const isLive = (hub, id) => Boolean(hub.store.one("SELECT id FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running') LIMIT 1", id));

// 이 배정이 끝나려면 사용자가 답하거나 승인해야 하는가. 그렇다면 답할 곳을 준다. 줄을 따라가다 만난 마지막 막는 배정(at)이다.
// 질문은 위로 올라가 오너가 묻고, 위는 아래가 끝나야 끝나므로 위아래를 모두 따라간다. 한 번 본 배정은 다시 보지 않아 돌고 도는 줄에서도 끝난다
function askingAt(hub, id, at, seen) {
  const item = seen.has(id) ? null : hub.store.get('assignments', id);
  seen.add(id);
  if (!item || !isActive(item)) return null;
  if (item.hold === 'model' || pendingOf(hub, id).length) return at;
  if (BEHIND.includes(item.hold)) return askingAt(hub, item.hold_ref, item.hold_ref, seen);
  if (item.status === 'waiting_answer') {
    const asked = askedBy(hub, id);
    if (asked.some((question) => question.to_id === null)) return at;
    for (const question of asked) { const found = askingAt(hub, question.to_id, at, seen); if (found) return found; }
  }
  if (!['waiting_answer', 'waiting_children'].includes(item.status)) return null;
  for (const child of childrenOf(hub, id)) { const found = askingAt(hub, child.id, at, seen); if (found) return found; }
  return null;
}

const calledFrom = (hub, item, other) => (other.issue_id === item.issue_id ? `이 문제의 '${labelsOf(hub, other.issue_id).get(other.id)}' 배정` : `'${hub.store.get('issues', other.issue_id).title}' 작업`);

function behind(hub, item) {
  if (item.hold_ref === item.id) return isLive(hub, item.id) ? { why: '앞의 실행이 끝나는 중 · 끝나면 바로 시작', by: null, needsMe: false } : null;
  const other = hub.store.get('assignments', item.hold_ref);
  if (!other || !(isActive(other) || isLive(hub, other.id))) return null; // 이미 끝났으면 곧 다시 정해진다. 낡은 까닭을 보이지 않는다
  const who = calledFrom(hub, item, other);
  if (!isActive(other)) return { why: `${who}이 멈추는 중 · 완전히 끝나면 시작`, by: other.id, needsMe: false };
  const doing = { paths: '같은 파일을 고치', session: '같은 대화를 이어 쓰', copies: '프로젝트 폴더에서 바로 일하', landing: '합칠 파일을 프로젝트 폴더에서 고치' }[item.hold];
  const then = { copies: '끝나면 사본을 만들어 시작', landing: '끝나면 합침' }[item.hold] ?? '끝나면 시작';
  const end = askingAt(hub, other.id, other.id, new Set([item.id]));
  if (end === other.id) return { why: `${who}이 ${doing}다 내 답을 기다리는 중 · 답하면 이어 가고, ${then}`, by: end, needsMe: true };
  if (end) return { why: `${who}이 ${doing}다 멈춤 · ${calledFrom(hub, item, hub.store.get('assignments', end))}이 내 답을 기다리는 중 · 답하면 차례로 풀림`, by: end, needsMe: true };
  return { why: `${who}이 ${doing}${['running', 'waiting_children'].includes(other.status) ? '는 중' : '다 기다리는 중'} · ${then}`, by: other.id, needsMe: false };
}

// 시작하지 못한 배정의 까닭 { why: 까닭과 풀리는 조건, by: 막고 있는 배정, needsMe: 내가 답하면 풀리는지 }. 기다리지 않거나 까닭을 모르면 null
export function waitReason(hub, item) {
  if (item.status !== 'waiting_limit' && !READY.includes(item.status)) return null;
  if (BEHIND.includes(item.hold)) return behind(hub, item);
  if (item.hold === 'model') return { why: '쓸 모델이 정해지지 않음 · 모델을 고르면 시작', by: null, needsMe: true };
  if (item.hold === 'checking') return { why: '도구 검사를 확인하는 중 · 끝나면 시작', by: null, needsMe: false };
  if (item.hold === 'guard') return { why: '도구 검사 코드가 고장 나 시작하지 않음 · data/logs/server.log 를 보고 고친 뒤 재시작', by: null, needsMe: false };
  const [cli, provider] = cliHold(item.hold);
  if (cli) {
    const trouble = cli === 'bad' && hub.runner.trouble?.(provider); // 서버를 다시 켰으면 아직 없다. 다시 점검하는 중이다
    return { why: trouble ? CLI.bad(trouble) : CLI.check(provider), by: null, needsMe: Boolean(trouble) };
  }
  if (item.hold === 'copy') return { why: '일할 사본을 준비하는 중 · 끝나면 바로 시작', by: null, needsMe: false };
  if (item.hold === 'nocopy') return { why: `사본에서 시작하지 못함(${copyOf(hub, item)?.why}) · 잠시 뒤 저절로 다시 해 봄. 풀리지 않으면 설정에서 사본 방식을 끌 수 있음`, by: null, needsMe: false };
  if (item.hold === 'merge') return { why: copyOf(hub, item)?.why ?? '고친 것을 프로젝트 폴더에 합치는 중 · 끝나면 보고가 나감', by: null, needsMe: false };
  if (item.hold === 'restart') { const why = restartWhy(hub, item); return why && { why, by: null, needsMe: true }; }
  if (item.hold === 'delay') {
    const alone = waitOf(hub, item);
    if (alone) return outage(alone.kind, item.provider);
    const last = pending(hub, item.id).find((entry) => entry.kind === 'resume')?.body.why;
    return { why: RESUME[last] ?? '한꺼번에 몰리지 않게 차례로 시작하는 중 · 잠시 뒤 저절로 시작', by: null, needsMe: false };
  }
  const limit = item.hold === 'limit' ? hub.store.get('limits', item.hold_ref) : item.status === 'waiting_limit' ? limitFor(hub, item.provider, item.model) : null;
  return limit?.active ? outage(limit.kind, limit.provider) : null;
}

// 이 문제의 배정이 끝나기를 기다리는 다른 문제들. 줄이 이어지면 그 뒤까지. 막는 쪽이 바뀌면 이들의 화면도 바뀐다
export function issuesBehind(hub, issueId) {
  const found = new Set([issueId]);
  for (const id of found) for (const row of hub.store.all(`SELECT DISTINCT a.issue_id AS id FROM assignments a JOIN assignments b ON b.id = a.hold_ref WHERE a.status IN ('queued', 'returned') AND a.hold IN (${BEHIND.map((hold) => `'${hold}'`).join(',')}) AND b.issue_id = ?`, id)) found.add(row.id);
  found.delete(issueId);
  return [...found];
}
