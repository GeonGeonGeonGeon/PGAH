// 도는 턴 없이 멈춘 배정(하위나 답을 기다리던 것)이 뒤에 띄워 둔 스크립트 끝내기. 끝날 때까지 그 배정은 꺼지는 중으로 보고 파일을 놓지 않는다.
// 무엇을 끝내는 중인지 settings 에 적어, 그 사이 허브가 꺼졌다 켜져도 잇는다. 적힌 실행이 띄운 것만 끝내므로, 그 배정을 다시 실행한 새 턴이나 다른 프로그램은 건드리지 않는다.
const KEY = 'sweeping'; // [{ ids: 배정들, runs: 그 배정들의 끝난 실행들 }]
const listed = (hub) => hub.store.setting(KEY, []);

export const sweepingIds = (hub) => [...new Set(listed(hub).flatMap((item) => item.ids))];

// 끝내기를 시작한다. 살필 수 없는 PC 에서도 실행기가 정한 만큼만 해 보고 돌아오므로 영영 막히지 않는다. 허브가 꺼지는 중이면 돌아오지 않아 적은 것이 남는다
function begin(hub, item) {
  const over = () => hub.store.tx(() => hub.store.setSetting(KEY, listed(hub).filter((other) => String(other.runs) !== String(item.runs))));
  const work = hub.runner.sweep(item.runs);
  if (!work) { over(); return; }
  work.catch((error) => console.error('남은 명령을 끝내지 못함', error)).then(() => { over(); hub.tick(); });
}

// 배정을 멈추는 트랜잭션 안에서 부른다. 멈춘 것과 함께 적혀야 곧바로 꺼져도 잃지 않는다
export function sweepQuiet(hub, ids, runs) {
  if (!runs.length) return;
  const item = { ids, runs };
  hub.store.setSetting(KEY, [...listed(hub), item]);
  hub.store.after(() => begin(hub, item));
}

// 허브가 켜질 때, 끝내다 만 것을 잇는다
export function resumeSweeps(hub) { for (const item of listed(hub)) begin(hub, item); }
