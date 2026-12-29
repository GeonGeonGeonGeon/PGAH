// 바깥 환경 때문에 멈춘 배정(7장): 사용량 한도, 인터넷 끊김, AI 서비스 오류, 로그인 풀림. 실패로 끝내지 않고 대화 번호를 지킨 채 기다린다(waiting_limit).
// 환경이 돌아오면 멈춘 순서대로 몇 초씩 띄워 이어 간다. 돌아왔는지 모를 때는 하나만 시험하고, 안 되면 다음 시험까지의 간격을 늘린다.
import { move } from './states.js';
import { postResume } from './inbox.js';
import { seatHold } from './seats.js';
import { sessionHolder } from './runs.js';

const AI = { claude: ['Claude', 'claude auth login'], codex: ['Codex', 'codex login'] };
const nameOf = (provider) => AI[provider]?.[0] ?? provider;
const loginOf = (provider) => AI[provider]?.[1] ?? '로그인 명령';

// 까닭마다 화면에 보일 말. say 는 대화에 한 번 남긴다
export const WAIT = {
  limit: { label: '한도 충전 기다림', progress: '충전 대기', line: () => '충전되면 이어서',
    say: (provider) => `${nameOf(provider)} 사용량이 다 찼는데 언제 충전되는지는 알 수 없습니다. 멈춘 자리를 저장했고, 가끔 하나만 시험해 보다가 되면 저절로 이어서 합니다. 크레딧을 다 쓴 것이면 충전해 주세요.` },
  network: { label: '인터넷 연결 기다림', progress: '인터넷 기다림', line: () => '인터넷이 연결되면 이어서',
    say: () => '인터넷이 끊겨 멈췄습니다. 멈춘 자리를 저장했고, 연결되면 저절로 이어서 합니다. 이 컴퓨터의 인터넷 연결을 확인해 주세요.' },
  service: { label: 'AI 서비스 기다림', progress: 'AI 서비스 기다림', line: () => 'AI 서비스가 돌아오면 이어서',
    say: (provider) => `${nameOf(provider)} 서비스가 붐비거나 고장 나 멈췄습니다. 멈춘 자리를 저장했고, 돌아오면 저절로 이어서 합니다. 하실 일은 없습니다.` },
  login: { label: '로그인 기다림', progress: '로그인 필요', line: (provider) => `다시 로그인하면 이어서 · 터미널에서 ${loginOf(provider)}`,
    say: (provider) => `${nameOf(provider)} 로그인이 풀려 멈췄습니다. 터미널에서 ${loginOf(provider)} 을 실행해 다시 로그인해 주세요. 멈춘 자리를 저장했고, 로그인하면 몇 분 안에 저절로 이어서 합니다.` },
};
// 한도 말고 바깥 환경 탓인 까닭
export const ENV = Object.keys(WAIT).filter((kind) => kind !== 'limit');

const ENV_PROBE_MS = 30_000;
const QUICK_MS = 5 * 60_000;
// 다음 시험까지의 간격. 한도는 15분마다, 나머지는 30초에서 두 배씩 늘린다. 인터넷과 로그인은 시험해도 토큰이 들지 않아 5분까지만 늘린다
export const waitMs = (hub, kind, tries) => {
  const { limitProbeMs: slow, envProbeMs: first = ENV_PROBE_MS } = hub.config;
  return kind === 'limit' ? slow : Math.min(first * 2 ** Math.min(tries, 10), kind === 'service' ? slow : Math.min(QUICK_MS, slow));
};

const active = (hub) => hub.store.all('SELECT * FROM limits WHERE active = 1 ORDER BY id');
const matches = (hub, limit, provider, model) => limit.provider === provider && (limit.scope === '*' || limit.scope === hub.models.family(provider, model));

// 이 제공자·모델의 새 실행을 막는 것
export const limitFor = (hub, provider, model) => active(hub).find((limit) => matches(hub, limit, provider, model)) ?? null;

// 이 배정이 지금 기다리는 환경 { kind, resetsAt }. 기다리지 않으면 null
export function waitOf(hub, assignment) {
  const alone = assignment.hold === 'delay' && /^wait:(\w+)$/.exec(assignment.error_key ?? '')?.[1];
  if (alone) return { kind: alone, resetsAt: null };
  if (assignment.status !== 'waiting_limit' && assignment.hold !== 'limit') return null;
  const limit = assignment.hold === 'limit' ? hub.store.get('limits', assignment.hold_ref) : limitFor(hub, assignment.provider, assignment.model);
  return { kind: limit?.kind ?? 'limit', resetsAt: limit?.resets_at ?? null };
}

// 이 제공자의 새 실행을 막는다. 막힌 것의 번호를 돌려준다. by 는 여기서 멈춘 배정.
// charged: 실행이 끝난 뒤 지금까지 사이에 충전 시각이 지났다(서버가 꺼져 있었다). 풀렸을 것이므로 간격을 기다리지 않고 바로 하나를 시험한다
export function block(hub, { provider, model }, { kind = 'limit', scope = '*', window = null, resetsAt = null, charged = false }, by = null) {
  const now = hub.now();
  // 막힌 것은 이 실행의 모델이다. 글에서 읽은 다른 이름을 그대로 적으면 풀릴 때 이 배정을 찾지 못한다
  const area = scope === '*' ? '*' : hub.models.family(provider, model);
  const known = resetsAt > now ? resetsAt : null;
  const rows = active(hub).filter((limit) => limit.provider === provider);
  const old = rows.find((limit) => limit.scope === area);
  // 이 배정으로 시험하던 다른 막힘도 아직 풀렸는지 모른다
  for (const row of rows) if (by && row !== old && row.probe_id === by.id) hub.store.update('limits', row.id, { probe_id: null, probe_at: now + waitMs(hub, row.kind, row.tries), tries: row.tries + 1 });
  if (old?.resets_at > now && !known) return old.id; // 어차피 그때까지는 돌지 못한다
  const failed = Boolean(old && by && old.probe_id === by.id);
  // 함께 돌던 배정이 잇따라 멈춘 것은 새 시험이 아니다. 시험하는 중이면 그 답을 기다린다
  if (old?.kind === kind && !known && !old.resets_at && !failed) {
    if (charged && !old.probe_id && !old.tries) hub.store.update('limits', old.id, { probe_at: now }); // 이미 시험해 떨어졌으면 그 간격을 지킨다
    return old.id;
  }
  // 풀리자마자 또 막혔으면 간격을 처음부터 다시 세지 않는다
  const last = old ? null : hub.store.one('SELECT tries FROM limits WHERE provider = ? AND scope = ? AND kind = ? AND active = 0 AND cleared_at > ? ORDER BY id DESC LIMIT 1', provider, area, kind, now - hub.config.limitProbeMs);
  const tries = old ? (old.kind === kind && failed ? old.tries + 1 : 0) : last ? last.tries + 1 : 0;
  const patch = { kind, window, tries, resets_at: known, probe_at: known ? null : charged ? now : now + waitMs(hub, kind, tries), probe_id: failed ? null : old?.probe_id ?? null };
  if (old) { hub.store.update('limits', old.id, patch); return old.id; }
  return hub.store.insert('limits', { provider, scope: area, created_at: now, ...patch });
}

// 무엇을 기다리는지 대화에 한 번 적는다. 충전 시각을 아는 한도는 화면의 카드가 알린다
function tell(hub, assignment, provider, limitId) {
  const { kind, resets_at: at } = hub.store.get('limits', limitId);
  if (kind === 'limit' && at) return;
  const text = WAIT[kind].say(provider);
  const { issue_id: issueId } = assignment;
  if (hub.store.one("SELECT id FROM messages WHERE issue_id = ? AND json_extract(meta_json, '$.limitId') = ? AND text = ?", issueId, limitId, text)) return;
  if (hub.store.one('SELECT text FROM messages WHERE issue_id = ? ORDER BY id DESC LIMIT 1', issueId)?.text === text) return;
  hub.store.insert('messages', { issue_id: issueId, sender: 'system', text, meta: { kind: 'waiting', limitId }, created_at: hub.now() });
}

// 환경 때문에 멈춘 실행의 배정을 기다리게 한다
export function holdRun(hub, run, assignment, wait) {
  const now = hub.now();
  // 끝날 때는 충전 전이었는데 지금은 지났다. 충전된 뒤에 또 막힌 것은 여기 들지 않아, 서버를 자주 껐다 켜도 시험이 잦아지지 않는다
  const charged = wait.kind === 'limit' && wait.resetsAt > hub.store.get('runs', run.id).ended_at && wait.resetsAt <= now;
  const limitId = block(hub, run, { ...wait, charged }, assignment);
  // 서비스·인터넷 시험에 떨어졌으면 줄 뒤로 보내 다음에는 다른 배정으로 시험한다. 이 배정만의 문제로 모두가 기다리지 않게 한다
  const last = assignment.probe && ['network', 'service'].includes(wait.kind);
  move(hub, assignment.id, 'waiting_limit', { limit_at: last ? now : assignment.limit_at ?? now, probe: 0, ...(assignment.error_key?.startsWith('wait:') && { errors: 0, error_key: null }) });
  if (!charged) tell(hub, assignment, run.provider, limitId); // 곧 시험하므로 언제 충전되는지 모른다고 알리지 않는다. 또 막히면 그때 알린다
}

// 같은 제공자의 다른 실행은 이 실행이 멈춘 뒤에도 답을 받고 있는가. 그러면 환경이 아니라 이 배정만의 문제다
const ANSWERED_MS = 60_000;
export const othersAnswered = (hub, { id = 0, provider, progress_at: since = 0 }) => Boolean(hub.store.one('SELECT id FROM runs WHERE provider = ? AND id <> ? AND progressed = 1 AND progress_at > ? AND progress_at >= ? LIMIT 1', provider, id, since, hub.now() - ANSWERED_MS));

// 제공자마다 창(5시간·주간)별로 마지막에 본 사용량만 둔다
export function saveUsage(hub, provider, { window, used, resetsAt = null }) {
  hub.store.run('INSERT INTO usage (provider, window, used, resets_at, observed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (provider, window) DO UPDATE SET used = excluded.used, resets_at = excluded.resets_at, observed_at = excluded.observed_at',
    provider, window, used, resetsAt, hub.now());
}

function resume(hub, assignment, why, patch) {
  postResume(hub, assignment.id, { why });
  move(hub, assignment.id, 'queued', patch);
}

// 일하다 멈춘 것부터, 멈춘 순서대로 잇는다. 아직 시작하지 않은 것은 그 뒤에 선다
function release(hub, limit) {
  hub.store.update('limits', limit.id, { active: 0, cleared_at: hub.now() });
  const held = hub.store.all("SELECT * FROM assignments WHERE status = 'waiting_limit' OR (status IN ('queued', 'returned') AND hold = 'limit')")
    .filter((item) => matches(hub, limit, item.provider ?? limit.provider, item.model) && !limitFor(hub, item.provider ?? limit.provider, item.model))
    .sort((a, b) => (a.status !== 'waiting_limit') - (b.status !== 'waiting_limit') || (a.limit_at ?? a.ready_at) - (b.limit_at ?? b.ready_at) || a.id - b.id);
  held.forEach((item, index) => {
    const notBefore = hub.now() + index * hub.config.limitStaggerMs;
    if (item.status === 'waiting_limit') resume(hub, item, limit.kind, { not_before: notBefore });
    else hub.store.update('assignments', item.id, { hold: null, not_before: notBefore });
  });
}

// 시험해 볼 배정 하나. 멈춘 것이 없으면 시작을 기다리는 것 가운데 막힐 다른 까닭이 없는 것
function candidate(hub, limit) {
  const others = active(hub).filter((item) => item.id !== limit.id && item.resets_at);
  const free = (item, provider) => matches(hub, limit, provider, item.model) && !others.some((other) => matches(hub, other, provider, item.model));
  return hub.store.all("SELECT * FROM assignments WHERE status = 'waiting_limit' ORDER BY limit_at, id").find((item) => free(item, item.provider))
    ?? hub.store.all("SELECT a.*, i.project_id FROM assignments a JOIN issues i ON i.id = a.issue_id WHERE i.status = 'open' AND a.status IN ('queued', 'returned') AND a.hold = 'limit' AND a.hold_ref = ? ORDER BY a.ready_at, a.id", limit.id).find((item) => !seatHold(hub, item) && !sessionHolder(hub, item, item.provider));
}

// 주기 점검: 충전 시각이 지났으면 풀고, 언제 돌아올지 모르면 하나만 시험 삼아 이어 본다
export function sweepLimits(hub) {
  const now = hub.now();
  for (const limit of active(hub)) {
    if (limit.resets_at) { if (now >= limit.resets_at + hub.config.limitSlackMs) release(hub, limit); continue; }
    const probing = limit.probe_id && hub.store.get('assignments', limit.probe_id);
    if (probing?.probe && ['queued', 'returned', 'running'].includes(probing.status)) {
      // 대화를 쥔 배정도 이 시험이 끝나기를 기다리고 있으면 서로 기다려 영영 풀리지 않는다. 멈추는 중인 실행 때문이면 곧 시작한다
      const stuck = ['paths', 'model', 'copies', 'copy', 'nocopy', 'merge', 'landing'].includes(probing.hold) || (probing.hold === 'session' && sessionHolder(hub, probing, probing.provider));
      if (!stuck) continue;
      // 다른 까닭으로 시작하지 못하는 배정을 기다리느라 모두가 막히지 않게 한다
      hub.store.update('assignments', probing.id, { probe: 0 });
      hub.store.update('limits', limit.id, { probe_id: null, probe_at: now + waitMs(hub, limit.kind, limit.tries) });
      continue;
    }
    if (now < limit.probe_at) continue;
    const first = candidate(hub, limit);
    if (!first) { release(hub, limit); continue; }
    if (first.status === 'waiting_limit') resume(hub, first, limit.kind, { probe: 1 });
    else hub.store.update('assignments', first.id, { hold: null, hold_ref: null, probe: 1 });
    hub.store.update('limits', limit.id, { probe_id: first.id });
  }
  // 막던 것이 없는데 남아 있으면 아무도 깨우지 못한다
  for (const item of hub.store.all("SELECT * FROM assignments WHERE status = 'waiting_limit'")) if (!limitFor(hub, item.provider, item.model)) resume(hub, item, 'limit', {});
}

// 모델이 실제로 답하기 시작했다 = 환경이 돌아왔다
export function limitProven(hub, assignment) {
  if (assignment.limit_at || assignment.probe) hub.store.update('assignments', assignment.id, { limit_at: null, probe: 0 });
  if (!assignment.probe) return;
  for (const limit of active(hub)) if (limit.probe_id === assignment.id) release(hub, limit);
}

export const isWaitingFor = (hub, kind) => active(hub).some((limit) => limit.kind === kind);

// 환경이 바뀌었을 만한 때(서버를 켬, 다시 로그인함): 남은 간격을 기다리지 않고 바로 하나를 시험한다
export function probeNow(hub, kinds, provider = null) {
  for (const limit of active(hub)) if (kinds.includes(limit.kind) && !limit.resets_at && (!provider || limit.provider === provider)) hub.store.update('limits', limit.id, { probe_at: hub.now(), tries: 0 });
}
