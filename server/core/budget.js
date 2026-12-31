// 사용자가 정한 금액(하루 또는 한 주). 넘으면 화면이 기간마다 한 번 알린다. 알리기만 하고 AI 의 일을 멈추거나 막지 않는다.
import { RuleError } from './states.js';
import { UNITS, periodStart, spentNow } from './usage.js';

// amount 가 null 이면 꺼진 것이다. 처음에는 꺼져 있다
const saved = (hub) => hub.store.setting('budget', { unit: 'day', amount: null });

export function budgetView(hub) {
  const { unit, amount } = saved(hub);
  return { unit, amount, start: periodStart(hub, unit), spent: spentNow(hub, unit) };
}

export function setBudget(hub, { unit, amount }) {
  if (typeof unit !== 'string' || !Object.hasOwn(UNITS, unit)) throw new RuleError('하루와 한 주 가운데 하나를 골라 주세요');
  if (amount !== null && !(Number.isFinite(amount) && amount > 0)) throw new RuleError('금액은 0보다 큰 숫자로 적어 주세요');
  hub.store.setSetting('budget', { unit, amount });
  hub.touch(null);
  return budgetView(hub);
}

// 넘었을 때만 { overBudget }. 쓴 금액은 계속 바뀌어 화면이 헛되이 다시 그려지므로 넣지 않는다
export function overBudget(hub) {
  const { unit, amount } = saved(hub);
  if (amount === null) return {};
  const { cost, estimated = 0 } = spentNow(hub, unit);
  // 소수를 더하며 생긴 끝자리 차이는 넘은 것이 아니다
  return cost + estimated > amount + 1e-9 ? { overBudget: { unit, amount, start: periodStart(hub, unit) } } : {};
}
