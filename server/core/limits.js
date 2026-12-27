// 사용량 한도. 걸린 배정은 대화 번호를 지킨 채 기다리고, 충전되면 멈춘 순서대로 몇 초씩 띄워 이어 간다(7장).
import { move } from './states.js';
import { post } from './inbox.js';

const active = (hub) => hub.store.all('SELECT * FROM limits WHERE active = 1 ORDER BY id');
const matches = (hub, limit, provider, model) => limit.provider === provider && (limit.scope === '*' || limit.scope === hub.models.family(provider, model));

// 이 제공자·모델의 새 실행을 막는 한도
export const limitFor = (hub, provider, model) => active(hub).find((limit) => matches(hub, limit, provider, model)) ?? null;

export function hitLimit(hub, run, assignment, { scope = '*', window = null, resetsAt = null }) {
  const now = hub.now();
  const known = resetsAt && resetsAt > now ? resetsAt : null;
  const existing = active(hub).find((limit) => limit.provider === run.provider && limit.scope === scope);
  const patch = { window, resets_at: known, probe_at: known ? null : now + hub.config.limitProbeMs, probe_id: null };
  if (existing) hub.store.update('limits', existing.id, patch);
  else hub.store.insert('limits', { provider: run.provider, scope, created_at: now, ...patch });
  move(hub, assignment.id, 'waiting_limit', { limit_at: assignment.limit_at ?? now, probe: 0 });
}

// 제공자마다 창(5시간·주간)별로 마지막에 본 사용량만 둔다
export function saveUsage(hub, provider, { window, used, resetsAt = null }) {
  hub.store.run('INSERT INTO usage (provider, window, used, resets_at, observed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (provider, window) DO UPDATE SET used = excluded.used, resets_at = excluded.resets_at, observed_at = excluded.observed_at',
    provider, window, used, resetsAt, hub.now());
}

function release(hub, limit) {
  hub.store.update('limits', limit.id, { active: 0, cleared_at: hub.now() });
  const held = hub.store.all("SELECT * FROM assignments WHERE status = 'waiting_limit' OR (status IN ('queued', 'returned') AND hold = 'limit')")
    .filter((item) => matches(hub, limit, item.provider ?? limit.provider, item.model) && !limitFor(hub, item.provider ?? limit.provider, item.model))
    .sort((a, b) => (a.limit_at ?? a.ready_at) - (b.limit_at ?? b.ready_at) || a.id - b.id);
  held.forEach((item, index) => {
    const notBefore = hub.now() + index * hub.config.limitStaggerMs;
    if (item.status === 'waiting_limit') { post(hub, item.id, 'resume', { why: 'limit' }); move(hub, item.id, 'queued', { not_before: notBefore }); }
    else hub.store.update('assignments', item.id, { hold: null, not_before: notBefore });
  });
}

// 주기 점검: 충전 시각이 지났으면 풀고, 시각을 모르면 하나만 시험 삼아 이어 본다
export function sweepLimits(hub) {
  const now = hub.now();
  for (const limit of active(hub)) {
    if (limit.resets_at) { if (now >= limit.resets_at + hub.config.limitSlackMs) release(hub, limit); continue; }
    const probing = limit.probe_id && hub.store.get('assignments', limit.probe_id);
    if (probing && probing.probe && ['queued', 'running'].includes(probing.status)) continue;
    if (now < limit.probe_at) continue;
    const first = hub.store.all("SELECT * FROM assignments WHERE status = 'waiting_limit' ORDER BY limit_at, id").find((item) => matches(hub, limit, item.provider, item.model));
    if (!first) { release(hub, limit); continue; }
    post(hub, first.id, 'resume', { why: 'limit' });
    move(hub, first.id, 'queued', { probe: 1 });
    hub.store.update('limits', limit.id, { probe_id: first.id });
  }
}

// 모델이 실제로 답하기 시작했다 = 한도가 풀렸다
export function limitProven(hub, run, assignment) {
  if (assignment.limit_at || assignment.probe) hub.store.update('assignments', assignment.id, { limit_at: null, probe: 0 });
  if (!assignment.probe) return;
  const limit = active(hub).find((item) => item.probe_id === assignment.id);
  if (limit) release(hub, limit);
}
