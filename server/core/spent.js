// 총 진행시간(spent)과 쓴 금액(paid). 시간은 AI 실행(runs)이 돌던 시간의 합이고, 실행과 실행 사이에 기다린 시간은 들지 않는다.
// 화면이 since 부터 스스로 센다. 지금 시각이나 지금까지의 합을 넣으면 바뀐 것이 없어도 자료가 달라져 화면이 헛되이 다시 그려진다.
import { moneyOf } from './prices.js';

// ms: 끝난 구간의 합. since: 지금 도는 실행까지 끊김 없이 이어진 구간의 시작(ms 에는 넣지 않는다). 겹친 실행은 한 번만 센다. runs 는 시작 순서다
export function sumRuns(runs) {
  let ms = 0;
  let last = null;
  for (const run of runs) {
    const to = run.ended_at ?? Infinity;
    if (last && run.started_at <= last.to) { last.to = Math.max(last.to, to); continue; }
    if (last) ms += last.to - last.from;
    last = { from: run.started_at, to: Math.max(run.started_at, to) };
  }
  if (!last) return { ms, since: null };
  return last.to === Infinity ? { ms, since: last.from } : { ms: ms + last.to - last.from, since: null };
}

// cost: AI 가 알려 준 달러 합. estimated: 단가로 추정한 합으로, 0이면 뺀다. unpriced: 토큰은 썼는데 둘 다 모르는 실행의 수. 사용량 화면(usage.js)과 같게 센다.
// 실행마다의 몫(cost)만 더한다. cost_total 은 대화 누적이라 더하면 겹친다. runs 에는 moneyOf 의 답이 들어 있다
export function sumPaid(runs) {
  const sum = (key) => runs.reduce((total, run) => total + run[key], 0);
  const estimated = sum('estimated');
  return { cost: sum('cost'), unpriced: sum('unpriced'), ...(estimated && { estimated }) };
}

const sums = (runs) => ({ spent: sumRuns(runs), paid: sumPaid(runs) });

// 문제 하나의 실행을 한 번만 읽어 문제와 배정의 { spent, paid } 를 낸다. of 에는 배정과 그 모든 하위 배정을 준다
export function spentIn(hub, issueId) {
  // 자주 읽으므로 토큰은 추정할 실행의 것만 푼다
  const runs = hub.store.all('SELECT assignment_id, provider, model, cost, CASE WHEN cost IS NULL THEN tokens_json END AS tokens_json, started_at, ended_at FROM runs WHERE issue_id = ? ORDER BY started_at, id', issueId)
    .map((run) => ({ ...run, ...moneyOf(hub, run) }));
  return {
    total: sums(runs),
    of: (assignments) => { const ids = new Set(assignments.map((item) => item.id)); return sums(runs.filter((run) => ids.has(run.assignment_id))); },
  };
}
