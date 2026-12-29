// 총 진행시간(spent)과 쓴 금액(paid). 시간은 AI 실행(runs)이 돌던 시간의 합이고, 실행과 실행 사이에 기다린 시간은 들지 않는다.
// 화면이 since 부터 스스로 센다. 지금 시각이나 지금까지의 합을 넣으면 바뀐 것이 없어도 자료가 달라져 화면이 헛되이 다시 그려진다.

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

// cost: 달러 합. unpriced: 토큰은 썼는데 금액을 알려 주지 않은 실행(Codex)의 수로, 사용량 화면(usage.js)과 같게 센다.
// 실행마다의 몫(cost)만 더한다. cost_total 은 대화 누적이라 더하면 겹친다
export function sumPaid(runs) {
  return { cost: runs.reduce((sum, run) => sum + (run.cost ?? 0), 0), unpriced: runs.filter((run) => run.unpriced).length };
}

const sums = (runs) => ({ spent: sumRuns(runs), paid: sumPaid(runs) });

// 문제 하나의 실행을 한 번만 읽어 문제와 배정의 { spent, paid } 를 낸다. of 에는 배정과 그 모든 하위 배정을 준다
export function spentIn(hub, issueId) {
  const runs = hub.store.all('SELECT assignment_id, cost, (cost IS NULL AND tokens_json IS NOT NULL) AS unpriced, started_at, ended_at FROM runs WHERE issue_id = ? ORDER BY started_at, id', issueId);
  return {
    total: sums(runs),
    of: (assignments) => { const ids = new Set(assignments.map((item) => item.id)); return sums(runs.filter((run) => ids.has(run.assignment_id))); },
  };
}
