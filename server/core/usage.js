// 토큰 사용량과 사용 금액(달러)을 하루·주별로 모은다. 날짜는 이 컴퓨터의 현지 시각이고 주는 월요일에 시작한다.
// 실행마다의 몫(tokens, cost)만 더한다. tokens_total 과 cost_total 은 대화 누적이라 더하면 겹친다. input 에는 cached 가 이미 들어 있다.
// 제거한 프로젝트의 실행도 이미 쓴 것이라 센다.
import { moneyOf } from './prices.js';
import { ROLE_LABEL } from './states.js';

export const UNITS = { day: { count: 30, days: 1 }, week: { count: 12, days: 7 } };
const ROLES = { ...ROLE_LABEL, tidy: '기억 정리' };

// 칸마다의 시작 시각. now 가 든 칸이 마지막이다. 서머타임이 있는 곳은 하루가 24시간이 아닐 수 있어 ms 가 아니라 날짜로 센다
function startsOf(unit, now) {
  const { count, days } = UNITS[unit];
  const today = new Date(now);
  const sinceMonday = unit === 'week' ? (today.getDay() + 6) % 7 : 0;
  const midnight = (shift) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - sinceMonday + shift * days).getTime();
  return { starts: Array.from({ length: count }, (_, index) => midnight(index + 1 - count)), end: midnight(1) };
}

// before 가 든 칸의 바로 앞 칸에서 끝나는 기간. 숫자가 아니거나 앞날이면 없는 것으로 보고 지금까지를 준다
function rangeOf(unit, now, before) {
  const latest = startsOf(unit, now);
  if (!/^\d{1,15}$/.test(before ?? '') || Number(before) >= latest.end) return latest;
  return startsOf(unit, startsOf(unit, Number(before)).starts.at(-1) - 1);
}

// 실행은 끝난 때(없으면 시작한 때)에 통째로 넣는다. 토큰은 끝날 때 한 번만 기록돼 날짜로 나눌 근거가 없다
const RUN_AT = 'coalesce(r.ended_at, r.started_at)';
const RECORDED = '(r.tokens_json IS NOT NULL OR r.cost IS NOT NULL)';

// from 부터 to 앞까지 쓴 것. 실행과 기억 정리를 같은 모양으로 준다. 기억 정리는 끝난 시각을 적지 않아 만든 때에 넣는다(decided_at 은 사용자가 승인한 때다)
function recordsIn(hub, from, to) {
  const runs = hub.store.all(`SELECT ${RUN_AT} AS at, r.started_at, r.provider, r.model, r.tokens_json, r.cost, i.project_id AS project, a.role
    FROM runs r JOIN issues i ON i.id = r.issue_id JOIN assignments a ON a.id = r.assignment_id WHERE ${RECORDED} AND ${RUN_AT} >= ? AND ${RUN_AT} < ?`, from, to);
  const tidies = hub.store.all(`SELECT t.created_at AS at, t.cost, i.project_id AS project, 'tidy' AS role
    FROM tidies t JOIN issues i ON i.id = t.issue_id WHERE t.cost IS NOT NULL AND t.created_at >= ? AND t.created_at < ?`, from, to);
  return [
    ...runs.map((run) => ({ ...run, ...moneyOf(hub, run), runs: run.tokens ? 1 : 0 })),
    ...tidies.map((tidy) => ({ ...tidy, started_at: tidy.at, tokens: null, estimated: 0, unpriced: 0, runs: 0 })),
  ];
}
const hasOlder = (hub, from) => Boolean(hub.store.one(`SELECT EXISTS (SELECT 1 FROM runs r WHERE ${RECORDED} AND ${RUN_AT} < ?) OR EXISTS (SELECT 1 FROM tidies WHERE cost IS NOT NULL AND created_at < ?) AS found`, from, from).found);

const addMoney = (cell, record) => { for (const key of ['runs', 'cost', 'unpriced', 'estimated']) cell[key] += record[key]; };
// 0 인 estimated·crossed 는 뺀다
const trim = ({ estimated, crossed, ...cell }) => ({ ...cell, ...(estimated && { estimated }), ...(crossed && { crossed }) });

function groupsOf(hub, split, records, count) {
  const groups = new Map();
  for (const record of records) {
    const key = record[split];
    if (!groups.has(key)) groups.set(key, Array.from({ length: count }, () => ({ runs: 0, cost: 0, unpriced: 0, estimated: 0 })));
    addMoney(groups.get(key)[record.index], record);
  }
  const named = [...groups].map(([key, cells]) => {
    if (split === 'role') return { key, name: ROLES[key] ?? key, cells };
    const { name, removed_at: removedAt } = hub.store.get('projects', key);
    return { key, name, ...(removedAt && { removed: true }), cells };
  });
  // 역할은 늘 같은 순서로, 프로젝트는 많이 쓴 것부터
  const paid = ({ cells }) => cells.reduce((sum, cell) => sum + cell.cost + cell.estimated, 0);
  const rank = Object.keys(ROLES);
  named.sort(split === 'role' ? (a, b) => rank.indexOf(a.key) - rank.indexOf(b.key) : (a, b) => paid(b) - paid(a) || a.key - b.key);
  return named.map((group) => ({ ...group, cells: group.cells.map(trim) }));
}

// before(시각 ms)와 split(project·role)은 주소에 적힌 글자 그대로다
export function usageView(hub, asked, { before = null, split = null } = {}) {
  const unit = Object.hasOwn(UNITS, asked ?? '') ? asked : 'day';
  const { starts, end } = rangeOf(unit, hub.now(), before);
  const items = starts.map((start) => ({ start, input: 0, cached: 0, output: 0, runs: 0, cost: 0, unpriced: 0, estimated: 0, crossed: 0 }));
  const records = recordsIn(hub, starts[0], end).map((record) => ({ ...record, index: starts.findLastIndex((start) => start <= record.at) }));
  for (const record of records) {
    const item = items[record.index];
    addMoney(item, record);
    for (const key of ['input', 'cached', 'output']) item[key] += record.tokens?.[key] ?? 0;
    if (record.started_at < item.start) item.crossed += 1;
  }
  return { unit, items: items.map(trim), ...(hasOlder(hub, starts[0]) && { older: true }), ...(['project', 'role'].includes(split) && { groups: groupsOf(hub, split, records, starts.length) }) };
}

// 지금 든 하루 또는 한 주의 시작과 그동안 쓴 금액(budget.js)
export const periodStart = (hub, unit) => startsOf(unit, hub.now()).starts.at(-1);
export function spentNow(hub, unit) {
  const { starts, end } = startsOf(unit, hub.now());
  const sum = { runs: 0, cost: 0, unpriced: 0, estimated: 0 };
  for (const record of recordsIn(hub, starts.at(-1), end)) addMoney(sum, record);
  const { runs: _, ...paid } = trim(sum);
  return paid;
}
