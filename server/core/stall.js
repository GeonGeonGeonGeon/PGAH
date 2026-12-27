// 헛돌기 판정(7장). 알리기만 하고 멈추지 않는다. 하위 결과·답변·충전을 기다리는 배정은 실행 중이 아니므로 세지 않는다.
const WINDOW = 12;
const SAME_CALLS = 4;
const SAME_ERRORS = 3;

const most = (values) => {
  const counts = new Map();
  let best = { value: null, count: 0 };
  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);
    if (count > best.count) best = { value, count };
  }
  return best;
};
const short = (text) => { const flat = String(text ?? '').replace(/\s+/g, ' ').trim(); return flat.length > 100 ? `${flat.slice(0, 100)}…` : flat; };
// 숫자만 다른 오류는 같은 오류로 본다
export const errorKey = (text) => String(text ?? '').slice(0, 300).replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

export function detectStall(calls, { now, progressAt, idleMs }) {
  const recent = calls.slice(-WINDOW);
  const call = most(recent.map((item) => item.signature));
  if (call.count >= SAME_CALLS) return { kind: 'repeat', text: `같은 호출을 최근 ${recent.length}번 중 ${call.count}번 되풀이함: ${short(recent.findLast((item) => item.signature === call.value).label)}` };
  const errors = recent.filter((item) => item.error !== null);
  const error = most(errors.map((item) => errorKey(item.error)));
  if (error.count >= SAME_ERRORS) return { kind: 'error', text: `같은 오류가 ${error.count}번 나옴: ${short(errors.findLast((item) => errorKey(item.error) === error.value).error)}` };
  if (now - progressAt >= idleMs) return { kind: 'idle', text: `${Math.round((now - progressAt) / 60000)}분째 진척이 없음` };
  return null;
}

export function sweepStalls(hub) {
  for (const run of hub.store.all("SELECT * FROM runs WHERE status = 'running'")) {
    // 위험 명령 확인을 기다리는 동안은 사용자의 차례다
    const asking = hub.store.one("SELECT max(created_at) AS at FROM approvals WHERE run_id = ? AND kind = 'danger' AND status = 'pending' AND detached = 0", run.id).at;
    const calls = asking ? [] : hub.store.all(`SELECT t.signature, coalesce(t.command, t.name) AS label, CASE WHEN r.is_error = 1 THEN r.data_json END AS error_json
      FROM events t LEFT JOIN events r ON r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result'
      WHERE t.run_id = ? AND t.kind = 'tool' ORDER BY t.id DESC LIMIT ${WINDOW}`, run.id).reverse().map((row) => ({ ...row, error: row.error?.text ?? null }));
    const found = asking ? null : detectStall(calls, { now: hub.now(), progressAt: run.progress_at ?? run.started_at, idleMs: hub.config.stallIdleMs });
    if ((found?.text ?? null) === (run.stall?.text ?? null)) continue;
    // 사용자가 '그대로 두기' 를 누른 까닭은 이어지는 동안 다시 알리지 않는다
    const same = found && run.stall?.kind === found.kind;
    hub.store.update('runs', run.id, { stall: found ? { ...found, at: same ? run.stall.at : hub.now(), kept: Boolean(same && run.stall.kept) } : null });
    hub.touch(run.issue_id);
  }
}
