// 금액을 알려 주지 않는 실행(Codex)의 추정 금액. 읽을 때 계산하고 runs.cost 에는 쓰지 않는다.
// 단가는 config/prices.json 에 있다(토큰 100만 개에 달러, 표준 처리, 짧은 문맥). 단가가 바뀌면 줄을 고치지 말고 새 줄을 더한다.
// 실행을 시작한 때에 맞는 줄을 쓰므로, 더하는 줄의 from 을 확인한 날(checked)보다 앞으로 적지 않으면 지난 추정이 바뀌지 않는다
import fs from 'node:fs';

export const PRICES = JSON.parse(fs.readFileSync(new URL('../../config/prices.json', import.meta.url), 'utf8'));
const PER = 1_000_000;

// from 은 UTC 자정으로 읽어 PC 의 시간대를 바꿔도 지난 추정이 같다
function priceAt(prices, { provider, model, started_at: at }) {
  let found = null;
  for (const price of prices) {
    if (price.provider !== provider || price.model !== model || Date.parse(price.from) > at) continue;
    if (!found || price.from > found.from) found = price;
  }
  return found;
}

// 단가나 토큰을 모르면 null. 0달러로 보이지 않게 한다
function estimate(prices, run) {
  const { input, cached, output } = run.tokens;
  if (![input, cached, output].every(Number.isFinite) || !(input + output > 0)) return null;
  const price = priceAt(prices, run);
  if (!price) return null;
  const reused = Math.min(cached, input); // input 에는 cached 가 이미 들어 있다
  return ((input - reused) * price.input + reused * price.cached + output * price.output) / PER;
}

// 실행 하나의 금액. run 은 { provider, model, started_at, cost, tokens }.
// cost: AI 가 알려 준 금액. estimated: 추정한 금액. unpriced: 토큰은 썼는데 둘 다 없으면 1
export function moneyOf(hub, run) {
  if (run.cost != null) return { cost: run.cost, estimated: 0, unpriced: 0 };
  const estimated = run.tokens ? estimate(hub.prices ?? PRICES, run) : 0;
  return { cost: 0, estimated: estimated ?? 0, unpriced: estimated === null ? 1 : 0 };
}
