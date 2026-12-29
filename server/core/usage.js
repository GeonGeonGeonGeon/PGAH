// 토큰 사용량과 사용 금액(달러)을 하루·주별로 모은다. 날짜는 이 컴퓨터의 현지 시각이고 주는 월요일에 시작한다.
// 실행마다의 몫(tokens, cost)만 더한다. tokens_total 과 cost_total 은 대화 누적이라 더하면 겹친다. input 에는 cached 가 이미 들어 있다.
// 제거한 프로젝트의 실행도 이미 쓴 것이라 센다.
const UNITS = { day: { count: 30, days: 1 }, week: { count: 12, days: 7 } };

// 칸마다의 시작 시각. 서머타임이 있는 곳은 하루가 24시간이 아닐 수 있어 ms 가 아니라 날짜로 센다
function startsOf(unit, now) {
  const { count, days } = UNITS[unit];
  const today = new Date(now);
  const sinceMonday = unit === 'week' ? (today.getDay() + 6) % 7 : 0;
  const midnight = (shift) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - sinceMonday + shift * days).getTime();
  return { starts: Array.from({ length: count }, (_, index) => midnight(index + 1 - count)), end: midnight(1) };
}

export function usageView(hub, asked) {
  const unit = Object.hasOwn(UNITS, asked ?? '') ? asked : 'day';
  const { starts, end } = startsOf(unit, hub.now());
  const items = starts.map((start) => ({ start, input: 0, cached: 0, output: 0, runs: 0, cost: 0, unpriced: 0 }));
  const itemAt = (at) => items.findLast(({ start }) => start <= at);
  const runs = hub.store.all('SELECT coalesce(ended_at, started_at) AS at, tokens_json, cost FROM runs WHERE (tokens_json IS NOT NULL OR cost IS NOT NULL) AND coalesce(ended_at, started_at) >= ? AND coalesce(ended_at, started_at) < ?', starts[0], end);
  for (const { at, tokens, cost } of runs) {
    const item = itemAt(at);
    item.cost += cost ?? 0;
    if (!tokens) continue;
    for (const key of ['input', 'cached', 'output']) item[key] += tokens[key] ?? 0;
    item.runs += 1;
    // 금액을 알려 주지 않는 CLI(Codex)도 있다. 0달러로 쓴 것처럼 보이지 않게 따로 센다
    if (cost == null) item.unpriced += 1;
  }
  // 기억 정리는 끝난 시각을 적지 않아 만든 때에 넣는다. decided_at 은 사용자가 승인한 때다
  for (const { at, cost } of hub.store.all('SELECT created_at AS at, cost FROM tidies WHERE cost IS NOT NULL AND created_at >= ? AND created_at < ?', starts[0], end)) itemAt(at).cost += cost;
  return { unit, items };
}
