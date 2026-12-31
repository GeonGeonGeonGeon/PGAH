// 바깥 환경 때문에 멈춘 배정(7장): 사용량 한도, 인터넷 끊김, AI 서비스 오류, 로그인 풀림. 실패로 끝내지 않고 대화 번호를 지킨 채 기다린다(waiting_limit).
// 환경이 돌아오면 멈춘 순서대로 몇 초씩 띄워 이어 간다. 돌아왔는지 모를 때는 하나만 시험하고, 안 되면 다음 시험까지의 간격을 늘린다.
import { RuleError, move } from './states.js';
import { postResume } from './inbox.js';
import { modelFor } from './models.js';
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
// 설치된 CLI 의 버전이 바뀌어 기다리는 배정의 말(hold 가 cli-check:claude, cli-bad:codex 꼴. schedule.js 가 쓴다). trouble 은 runner/precheck.js 가 찾은 문제다
export const cliHold = (hold) => /^cli-(check|bad):(\w+)$/.exec(hold ?? '')?.slice(1) ?? [];
export const CLI = {
  check: (provider) => `${nameOf(provider)} 의 새 버전을 점검하는 중 · 끝나면 시작`,
  bad: ({ name, version, why, fix }) => `${name} ${version} 버전이 허브와 맞지 않아 시작하지 않음(${why}) · 허브를 업데이트하거나 터미널에서 ${fix}`,
  say: ({ name, version, why, clue, good, fix }) => `${name} ${version} 버전을 점검했더니 허브와 맞지 않아 ${name} 의 일을 시작하지 않고 기다립니다.\n무엇이 문제인지: ${why}. 이대로 맡기면 일이 멈추거나 위험한 명령을 막지 못할 수 있습니다.\n하실 일: 허브의 새 버전이 있으면 먼저 업데이트해 주세요. 없으면 터미널에서 ${fix} 을 실행해 ${good ? `잘되던 ${good} 버전으로 되돌려` : '다른 버전으로 바꿔'} 주세요. 버전이 바뀌면 저절로 다시 점검하고 이어서 합니다. 다른 AI 의 일은 그대로 합니다.\n알아낸 것: ${clue}`,
};
// '지금 다시 해 보기' 가 떨어진 까닭. 카드에 그대로 보인다
const FELL = {
  limit: (provider) => `아직 ${nameOf(provider)} 사용량이 다 찬 상태입니다`,
  network: () => '인터넷이 끊겨 확인하지 못했습니다. 이 컴퓨터의 인터넷 연결을 확인해 주세요',
  service: (provider) => `${nameOf(provider)} 서비스가 붐비거나 고장 나 확인하지 못했습니다`,
  login: (provider) => `${nameOf(provider)} 로그인이 풀려 확인하지 못했습니다. 터미널에서 ${loginOf(provider)} 을 실행해 다시 로그인해 주세요`,
};
const REST_MS = 60_000; // 떨어진 뒤 다시 누를 수 있을 때까지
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

// 이 막힘을 시험하는 중인 배정. 시험하던 배정이 끝났거나 다른 모델로 옮겨 갔으면 없다
function testerOf(hub, limit) {
  const item = limit.probe_id && hub.store.get('assignments', limit.probe_id);
  return item?.probe && ['queued', 'returned', 'running'].includes(item.status) && (!item.provider || matches(hub, limit, item.provider, item.model)) ? item : null;
}

// 시험이 떨어진 막힘에 적을 것. 사용자가 누른 시험(asked)이면 까닭을 남기고, 충전 시각과 다음 시험 시각은 원래대로 둔다
function fallen(hub, limit, why, next = waitMs(hub, limit.kind, limit.tries)) {
  const now = hub.now();
  const rest = { probe_id: null, asked: 0, again_at: now + REST_MS };
  if (!limit.asked) return rest;
  return { ...rest, failed: { at: now, why }, probe_at: limit.resets_at ? null : limit.probe_at > now + REST_MS ? limit.probe_at : now + next };
}

// 한 한도를 여러 문제가 함께 기다린다. 시험의 시작과 결과를 그 화면 모두에 알린다
function showWaiting(hub) {
  for (const { id } of hub.store.all("SELECT DISTINCT issue_id AS id FROM assignments WHERE status = 'waiting_limit' OR (status IN ('queued', 'returned') AND hold = 'limit')")) hub.touch(id);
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
  const why = FELL[kind](provider);
  // 이 배정으로 시험하던 다른 막힘도 아직 풀렸는지 모른다
  for (const row of rows) if (by && row !== old && row.probe_id === by.id) hub.store.update('limits', row.id, { probe_at: row.resets_at ? null : now + waitMs(hub, row.kind, row.tries), tries: row.tries + 1, ...fallen(hub, row, why) });
  const failed = Boolean(old && by && old.probe_id === by.id);
  const fell = failed ? fallen(hub, old, why) : null;
  if (by && rows.some((row) => row.asked && row.probe_id === by.id)) showWaiting(hub);
  // 어차피 그때까지는 돌지 못한다. 누른 시험이 떨어지는 사이에 충전 시각이 지났으면 곧 풀리므로 그대로 둔다
  if (!known && (old?.resets_at > now || (fell && old.asked && old.resets_at))) { if (fell) hub.store.update('limits', old.id, fell); return old.id; }
  // 함께 돌던 배정이 잇따라 멈춘 것은 새 시험이 아니다. 시험하는 중이면 그 답을 기다린다
  if (old?.kind === kind && !known && !old.resets_at && !failed) {
    if (charged && !old.probe_id && !old.tries) hub.store.update('limits', old.id, { probe_at: now }); // 이미 시험해 떨어졌으면 그 간격을 지킨다
    return old.id;
  }
  // 풀리자마자 또 막혔으면 간격을 처음부터 다시 세지 않는다
  const last = old ? null : hub.store.one('SELECT tries FROM limits WHERE provider = ? AND scope = ? AND kind = ? AND active = 0 AND cleared_at > ? ORDER BY id DESC LIMIT 1', provider, area, kind, now - hub.config.limitProbeMs);
  const tries = old ? (old.kind === kind && failed ? old.tries + 1 : 0) : last ? last.tries + 1 : 0;
  const patch = { kind, window, tries, resets_at: known, probe_at: known ? null : charged ? now : now + waitMs(hub, kind, tries), probe_id: old?.probe_id ?? null, ...fell };
  if (fell && (known || kind !== old.kind)) patch.probe_at = known ? null : now + waitMs(hub, kind, tries);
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

// 새 버전에 문제가 있어 시작하지 못하는 까닭과 할 일을 그 문제의 대화에 한 번 적는다
export function tellCli(hub, issueId, trouble) {
  const text = CLI.say(trouble);
  if (hub.store.one('SELECT id FROM messages WHERE issue_id = ? AND text = ?', issueId, text)) return;
  hub.store.insert('messages', { issue_id: issueId, sender: 'system', text, meta: { kind: 'waiting' }, created_at: hub.now() });
}

// 환경 때문에 멈춘 실행의 배정을 기다리게 한다
export function holdRun(hub, run, assignment, wait) {
  const now = hub.now();
  // 끝날 때는 충전 전이었는데 지금은 지났다. 충전된 뒤에 또 막힌 것은 여기 들지 않아, 서버를 자주 껐다 켜도 시험이 잦아지지 않는다
  // 충전 전에 누른 시험의 답이 충전 시각을 넘겨 온 것도 같다. 그 사이 풀린 한도를 다시 막지 않는다
  const late = assignment.probe && !(wait.resetsAt > now) && hub.store.one('SELECT id FROM limits WHERE probe_id = ? AND active = 0 AND resets_at > ? AND resets_at <= ? LIMIT 1', assignment.id, run.started_at, now);
  const charged = wait.kind === 'limit' && Boolean(late || (wait.resetsAt > hub.store.get('runs', run.id).ended_at && wait.resetsAt <= now));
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
  const tester = testerOf(hub, limit);
  if (tester) hub.touch(tester.issue_id); // 답이 오기 전에 충전 시각이 지나 풀렸으면 '해 보는 중' 을 거둔다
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

// 시작을 기다리는 배정이 쓸 모델. 시작한 배정은 처음 고른 모델로 간다(schedule.js)
export function pickOf(hub, item) {
  const issue = hub.store.get('issues', item.issue_id);
  return item.provider && !(item.role === 'owner' && issue.models) ? item : modelFor(hub, issue, item);
}
const blocksOf = (hub, pick) => (pick ? active(hub).filter((limit) => matches(hub, limit, pick.provider, pick.model)) : []);

// 다른 까닭으로 시작하지 못하는 시험인가. 대화를 쥔 배정도 이 시험이 끝나기를 기다리고 있으면 서로 기다려 영영 풀리지 않는다. 멈추는 중인 실행 때문이면 곧 시작한다.
// 누른 시험은 새 배정의 사본을 만들거나 CLI 의 새 버전을 점검하는 동안은 기다리고, 그 버전에 문제가 있으면(cli-bad) 그만둔다
const STUCK = ['paths', 'model', 'copies', 'nocopy', 'merge', 'landing'];
const isStuck = (hub, item, asked) => [...STUCK, ...(asked ? ['restart', 'guard'] : ['copy'])].includes(item.hold) || (asked && cliHold(item.hold)[0] === 'bad') ||(item.hold === 'session' && Boolean(sessionHolder(hub, item, item.provider)));

// 누른 시험이 답을 받지 못하고 끝난 까닭. 아직 하고 있으면 null
function endedWhy(hub, limit) {
  const tester = testerOf(hub, limit);
  if (tester) return isStuck(hub, tester, true) ? '시험하려던 일이 다른 까닭으로 시작하지 못해 확인하지 못했습니다' : null;
  const item = hub.store.get('assignments', limit.probe_id);
  if (item?.status === 'failed') return `시험하던 일이 다른 까닭으로 멈춰 확인하지 못했습니다: ${item.reason}`;
  return item?.status === 'cancelled' ? '시험하던 일을 중단해 확인하지 못했습니다' : '시험하던 일이 바뀌어 확인하지 못했습니다';
}

// 답 없이 끝난 누른 시험을 원래의 기다림으로 돌린다. 한 배정이 여러 막힘을 함께 시험할 수 있어 까닭을 모두 본 뒤에 바꾼다
function settleAsked(hub) {
  const ended = active(hub).filter((limit) => limit.asked).map((limit) => ({ limit, why: endedWhy(hub, limit) })).filter(({ why }) => why);
  for (const { limit, why } of ended) {
    hub.store.update('assignments', limit.probe_id, { probe: 0 });
    hub.store.update('limits', limit.id, fallen(hub, limit, why, REST_MS));
  }
  if (ended.length) showWaiting(hub);
}

// 주기 점검: 충전 시각이 지났으면 풀고, 언제 돌아올지 모르면 하나만 시험 삼아 이어 본다
export function sweepLimits(hub) {
  const now = hub.now();
  settleAsked(hub);
  for (const limit of active(hub)) {
    if (limit.resets_at) { if (now >= limit.resets_at + hub.config.limitSlackMs) release(hub, limit); continue; }
    const probing = testerOf(hub, limit);
    if (probing) {
      if (limit.asked || !isStuck(hub, probing, false)) continue;
      // 다른 까닭으로 시작하지 못하는 배정을 기다리느라 모두가 막히지 않게 한다
      hub.store.update('assignments', probing.id, { probe: 0 });
      hub.store.update('limits', limit.id, { probe_id: null, probe_at: now + waitMs(hub, limit.kind, limit.tries) });
      continue;
    }
    if (now < limit.probe_at) continue;
    // 겹친 다른 한도를 사용자가 시험하는 중이면 그 답을 먼저 기다린다
    if (active(hub).some((other) => other.asked && other.id !== limit.id && other.provider === limit.provider && [limit.scope, other.scope].includes('*'))) continue;
    const first = candidate(hub, limit);
    if (!first) { release(hub, limit); continue; }
    if (first.status === 'waiting_limit') resume(hub, first, limit.kind, { probe: 1 });
    else hub.store.update('assignments', first.id, { hold: null, hold_ref: null, probe: 1 });
    hub.store.update('limits', limit.id, { probe_id: first.id });
  }
  // 막던 것이 없는데 남아 있으면 아무도 깨우지 못한다
  for (const item of hub.store.all("SELECT * FROM assignments WHERE status = 'waiting_limit'")) if (!limitFor(hub, item.provider, item.model)) resume(hub, item, 'limit', {});
}

// ── 지금 다시 해 보기 ── 사용자가 누르면 충전 시각을 알더라도 기다리는 일 하나로 바로 시험한다.
// 시험하는 동안에도 충전 시각(resets_at)은 그대로 두어, 떨어지거나 허브가 꺼져도 원래의 기다림이 남는다
// 이 배정을 막는 것들. 사용량을 기다리는 배정이 아니면 빈 배열
function heldBy(hub, item) {
  if (waitOf(hub, item)?.kind !== 'limit') return [];
  const list = blocksOf(hub, item.status === 'waiting_limit' ? item : pickOf(hub, item));
  const first = item.hold === 'limit' ? hub.store.get('limits', item.hold_ref) : null;
  return first?.active && !list.some((limit) => limit.id === first.id) ? [first, ...list] : list;
}

// 화면의 probe 칸: 시험 중인지, 다시 누를 수 있는 시각, 마지막으로 눌러 떨어진 까닭.
// 시험하는 배정은 기다림에서 빠지지만 될지 알 때까지 준다. 비우면 기다리는 일이 하나뿐인 문제에서 카드가 사라져 된 것처럼 보인다
export function probeView(hub, item) {
  const tested = item.probe ? active(hub).filter((limit) => limit.kind === 'limit' && testerOf(hub, limit)?.id === item.id) : [];
  if (!tested.length && waitOf(hub, item)?.kind !== 'limit') return null;
  const limits = tested.length ? tested : heldBy(hub, item);
  const againAt = Math.max(0, ...limits.map((limit) => limit.again_at ?? 0));
  return { trying: limits.some((limit) => testerOf(hub, limit)), againAt: againAt > hub.now() ? againAt : null, failed: limits.map((limit) => limit.failed).filter(Boolean).sort((a, b) => b.at - a.at)[0] ?? null };
}

// { started, why }. 이미 시험 중이거나 쉬는 중이면 새로 시험하지 않고 까닭만 답한다
export function tryNow(hub, assignmentId) {
  return hub.store.tx(() => {
    const no = (why) => ({ started: false, why });
    const TRYING = '이미 시험하고 있습니다. 결과가 나오면 바로 보입니다';
    const item = hub.store.get('assignments', assignmentId);
    if (active(hub).some((limit) => limit.kind === 'limit' && testerOf(hub, limit)?.id === item.id)) return no(TRYING); // 시험하는 배정을 잇따라 눌렀다
    const own = heldBy(hub, item);
    if (!own.length) throw new RuleError('사용량이 충전되기를 기다리는 배정이 아닙니다');
    const refusal = (limits) => {
      if (limits.some((limit) => testerOf(hub, limit))) return TRYING;
      const rest = Math.max(...limits.map((limit) => limit.again_at ?? 0)) - hub.now();
      return rest > 0 ? `방금 시험했습니다. ${Math.ceil(rest / 1000)}초 뒤에 다시 누를 수 있습니다` : null;
    };
    const why = refusal(own);
    if (why) return no(why);
    // 누른 배정으로 시험한다. 다른 까닭으로 시작하지 못하면 같은 한도를 기다리는 다른 것으로 한다
    const waiting = hub.store.all(`SELECT a.* FROM assignments a JOIN issues i ON i.id = a.issue_id JOIN projects p ON p.id = i.project_id
      WHERE i.status = 'open' AND p.removed_at IS NULL AND (a.status = 'waiting_limit' OR (a.status IN ('queued', 'returned') AND a.hold = 'limit')) ORDER BY a.id = ? DESC, a.status <> 'waiting_limit', a.limit_at, a.ready_at, a.id`, item.id);
    for (const first of waiting) {
      const pick = pickOf(hub, first);
      const limits = blocksOf(hub, pick);
      if (!limits.some((limit) => own.some(({ id }) => id === limit.id)) || refusal(limits)) continue;
      if (sessionHolder(hub, first, pick.provider) || (first.status !== 'waiting_limit' && seatHold(hub, first))) continue;
      if (first.status === 'waiting_limit') resume(hub, first, 'limit', { probe: 1 });
      else hub.store.update('assignments', first.id, { hold: null, hold_ref: null, probe: 1 });
      for (const limit of limits) hub.store.update('limits', limit.id, { probe_id: first.id, asked: 1 });
      hub.touch(first.issue_id);
      showWaiting(hub);
      hub.store.after(() => hub.tick());
      return { started: true, why: null };
    }
    return no('기다리는 일이 모두 다른 까닭으로도 시작하지 못해 지금은 시험할 수 없습니다');
  });
}

// 모델이 실제로 답하기 시작했다 = 환경이 돌아왔다
export function limitProven(hub, assignment) {
  if (assignment.limit_at || assignment.probe) hub.store.update('assignments', assignment.id, { limit_at: null, probe: 0 });
  if (!assignment.probe) return;
  for (const limit of active(hub)) if (limit.probe_id === assignment.id && matches(hub, limit, assignment.provider, assignment.model)) release(hub, limit);
}

// 시험하던 배정을 사용자가 다른 모델로 옮겼다. 남은 배정이 그 결과를 기다리지 않게 바로 다른 것으로 시험한다
export const leaveProbe = (hub, assignmentId) => hub.store.run('UPDATE limits SET probe_id = NULL, probe_at = CASE WHEN resets_at IS NULL THEN ? END WHERE active = 1 AND probe_id = ?', hub.now(), assignmentId);

export const isWaitingFor = (hub, kind) => active(hub).some((limit) => limit.kind === kind);

// 환경이 바뀌었을 만한 때(서버를 켬, 다시 로그인함): 남은 간격을 기다리지 않고 바로 하나를 시험한다
export function probeNow(hub, kinds, provider = null) {
  for (const limit of active(hub)) if (kinds.includes(limit.kind) && !limit.resets_at && (!provider || limit.provider === provider)) hub.store.update('limits', limit.id, { probe_at: hub.now(), tries: 0 });
}
