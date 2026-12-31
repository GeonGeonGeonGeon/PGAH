// 기억 정리(8장). 기억이 3번 더해질 때마다 겹치거나 낡은 것을 줄인 안을 보조 AI 에게 만들게 하고, 사용자가 승인하면 파일에 옮긴다.
import { createHash } from 'node:crypto';
import { RuleError } from './states.js';
import { block, limitFor, waitMs } from './limits.js';
import { applyTidy, checkText, profileOf, staleWhy } from './memory.js';
import { RULES_LIMIT } from '../files/profiles.js';

const EVERY = 3;
const SYSTEM = `너는 기억 목록을 정리한다. 도구는 없다. 목록에 없는 사실을 지어내지 않는다.
- 겹치는 항목은 하나로 합치고, 긴 항목은 뜻을 지키며 줄인다. 서로 다른 내용은 합치지 않는다.
- '낡음' 이 붙은 항목은 뺀다. 근거가 여럿이고 일부만 없어졌으면 남은 근거로 고쳐 남긴다.
- 고칠 필요가 없는 항목은 글자와 근거를 그대로 옮긴다. 근거(where)는 목록에 있던 것만 쓴다. 줄 번호는 쓰지 않는다.
- 항목마다 from 에 그 내용이 나온 항목의 id 를 빠짐없이 적는다. 여럿을 합쳤으면 합친 것 모두, 그대로 옮겼으면 그 항목 하나다. 사용자는 이것을 보고 바뀌는 것마다 고른다.
- 규칙 전체는 ${RULES_LIMIT}자를 넘기지 않는다.
- 답은 다른 말 없이 JSON 하나로만 한다: {"rule":[{"from":["id"],"text":"…","where":["파일: 심볼"]}],"fact":[{"from":["id"],"text":"…","where":["파일: 심볼"]}]}`;

const pick = ({ text, where }) => ({ text, where });
// 차례가 아니라 내용에서 만든다. 답을 기다리는 사이 목록이 바뀌어도 엉뚱한 항목을 가리키지 않는다
const idOf = (kind, { text, where }) => createHash('sha256').update(JSON.stringify([kind, text, where])).digest('hex').slice(0, 8);
function promptOf(profile) {
  const list = (kind) => profile[kind].map((item) => { const why = staleWhy(profile.root, item); return JSON.stringify({ id: idOf(kind, item), ...pick(item), ...(why && { 낡음: why }) }); }).join('\n') || '(없음)';
  return `[rule · 지켜야 할 규칙]\n${list('rule')}\n\n[fact · 알아낸 사실]\n${list('fact')}`;
}

// 빼는 줄과 더하는 줄을 함께 골라야 하는 것끼리 묶는다. origins 는 added 마다 그것이 나온 항목의 id 이고, 모르면 null 이다.
// 어디서 나왔는지 모르는 것이 하나라도 있으면, 이어지지 않은 빼는 줄이 그리로 합쳐졌을 수 있다. 따로 고르면 기억을 잃으므로 모두 한 묶음으로 둔다
function groupChanges(removed, added, origins) {
  const groups = [];
  // 고른 줄이 이미 든 묶음은 하나로 합친다
  const join = (lines) => {
    const parts = groups.filter((group) => lines.some((line) => group.has(line)));
    for (const part of parts) groups.splice(groups.indexOf(part), 1);
    groups.push(new Set([...parts.flatMap((part) => [...part]), ...lines]));
  };
  const from = (ids) => removed.filter((item) => ids.includes(idOf(item.kind, item)));
  added.forEach((item, index) => { if (origins[index]) join([item, ...from(origins[index])]); });
  const loose = removed.filter((item) => !groups.some((group) => group.has(item)));
  const unknown = added.filter((_, index) => !origins[index]);
  // 똑같은 줄이 둘이면 뺄 때 함께 빠지므로 함께 고른다
  if (unknown.length) join([...loose, ...unknown]); else for (const item of loose) join(from([idOf(item.kind, item)]));
  const order = [...removed, ...added];
  const first = (group) => order.findIndex((item) => group.has(item));
  return groups.sort((a, b) => first(a) - first(b)).map((group) => ({ removed: removed.filter((item) => group.has(item)), added: added.filter((item) => group.has(item)) }));
}
// 묶음을 적기 전에 만든 옛 정리안은 어디서 나왔는지 모두 모르는 것으로 본다
export const changesOf = ({ removed, added, changes }) => changes ?? groupChanges(removed, added, added.map(() => null));

// 모델의 답을 앞의 목록과 견줘 빼고 더할 것만 남긴다
export function compareTidy(before, text) {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  let after;
  try { after = JSON.parse(json); } catch { throw new RuleError('JSON 하나로만 답하세요'); }
  const files = (where) => where.map((value) => value.split(/:\s/)[0].trim());
  const known = new Set([...before.rule, ...before.fact].flatMap((item) => files(item.where)));
  const ids = new Set(['rule', 'fact'].flatMap((kind) => before[kind].map((item) => idOf(kind, item))));
  // 목록에 없는 id 가 하나라도 섞였으면 무엇을 합쳤는지 다 아는 것이 아니다
  const originOf = ({ from }) => (Array.isArray(from) && from.length && from.every((id) => ids.has(id)) ? from : null);
  const origins = [];
  const out = { removed: [], added: [] };
  for (const kind of ['rule', 'fact']) {
    if (!Array.isArray(after[kind]) || after[kind].some((item) => typeof item?.text !== 'string' || !item.text.trim() || !Array.isArray(item.where ?? []))) throw new RuleError(`${kind} 은 {"text","where"} 의 목록이어야 합니다`);
    const next = after[kind].map((item) => ({ text: item.text.trim().replace(/\s+/g, ' '), where: (item.where ?? []).map(String) }));
    for (const item of next) {
      checkText(item);
      const strange = files(item.where).find((file) => !known.has(file));
      if (strange) throw new RuleError(`목록에 없던 근거입니다: ${strange}`);
    }
    const key = (item) => `${item.text}\n${item.where.join(';')}`;
    const [old, fresh] = [new Set(before[kind].map(key)), new Set(next.map(key))];
    out.removed.push(...before[kind].filter((item) => !fresh.has(key(item))).map((item) => ({ kind, ...pick(item) })));
    for (const [index, item] of next.entries()) if (!old.has(key(item))) { out.added.push({ kind, ...item }); origins.push(originOf(after[kind][index])); }
  }
  if (after.rule.length + after.fact.length > before.rule.length + before.fact.length) throw new RuleError('항목이 늘었습니다. 줄이거나 그대로 두세요');
  if (after.rule.reduce((size, item) => size + item.text.length, 0) > RULES_LIMIT) throw new RuleError(`규칙이 ${RULES_LIMIT}자를 넘습니다`);
  return { ...out, changes: groupChanges(out.removed, out.added, origins) };
}

// 저장한 문제가 3개 모였거나 규칙이 한 번에 넣을 양을 넘으면 정리안을 만든다. 실패한 것은 세지 않아 다음에 저장할 때 다시 한다
export function maybeTidy(hub, agentId, issueId) {
  const last = hub.store.one("SELECT * FROM tidies WHERE agent_id = ? AND status <> 'failed' ORDER BY id DESC LIMIT 1", agentId);
  if (last && ['running', 'waiting', 'pending'].includes(last.status)) return;
  const { n } = hub.store.one("SELECT count(DISTINCT issue_id) AS n FROM memories WHERE agent_id = ? AND status = 'saved' AND decided_at > ?", agentId, last?.created_at ?? 0);
  const profile = profileOf(hub, hub.store.get('agents', agentId));
  if (n < EVERY && !(n && profile.rule.reduce((size, item) => size + item.text.length, 0) > RULES_LIMIT)) return;
  const id = hub.store.insert('tidies', { agent_id: agentId, issue_id: issueId, created_at: hub.now() });
  hub.store.after(() => runTidy(hub, id));
}

export async function runTidy(hub, id) {
  const tidy = hub.store.get('tidies', id);
  const live = () => hub.store.get('tidies', id).status === 'running';
  // 도는 사이에 거뒀으면(withdrawTidies) 쓴 금액만 남긴다
  const finish = (patch) => hub.store.tx(() => { hub.store.update('tidies', id, live() ? patch : { cost: patch.cost }); hub.touch(tidy.issue_id); });
  const agent = hub.store.get('agents', tidy.agent_id);
  const profile = profileOf(hub, agent);
  const choice = agent.model ?? hub.store.setting('roles')?.lead;
  const model = hub.models.find(choice?.id);
  if (!model) { finish({ status: 'failed', error: '담당의 모델을 고르지 않음' }); return; }
  let problem = null;
  for (let turn = 1; turn <= 2; turn += 1) {
    try {
      const prompt = `${promptOf(profile)}${problem ? `\n\n앞의 답은 쓸 수 없었다: ${problem}` : ''}`;
      const { text, cost } = await hub.runner.once(`tidy-${id}-${turn}`, { provider: model.provider, model: model.model, effort: choice.effort ?? null, system: SYSTEM, prompt });
      const body = compareTidy(profile, text);
      const count = profile.rule.length + profile.fact.length;
      const isSame = !body.removed.length && !body.added.length;
      finish({ status: isSame ? 'same' : 'pending', body: { ...body, before: count, after: count - body.removed.length + body.added.length }, cost });
      return;
    } catch (error) {
      if (!live()) return;
      problem = error.message;
      if (error.wait && waitTidy(hub, tidy, model, error)) return;
      if (!(error instanceof RuleError)) break;
    }
  }
  finish({ status: 'failed', error: problem });
}

const MAX_WAITS = 8;
// 한도나 인터넷 때문에 멈췄으면 기다렸다가 다시 한다. 기다리는 동안 body 에는 몇 번째인지와 다음에 할 시각을 적는다.
// 서비스 오류만 끝없이 되풀이되면 그만둔다. 다음에 기억을 저장할 때 다시 만든다
function waitTidy(hub, { id, body }, model, { message, wait }) {
  const tries = body?.tries ?? 0;
  if (wait.kind === 'service' && tries >= MAX_WAITS) return false;
  hub.store.tx(() => {
    // 한도와 로그인은 다른 배정도 막힌 것이다. 인터넷과 서비스는 배정이 스스로 겪어 보게 둔다.
    // 서버가 꺼진 동안 이미 충전된 한도로는 막지 않는다. 시각을 모르는 한도로 적혀 멀쩡한 새 일까지 기다리게 된다
    const charged = wait.resetsAt && wait.resetsAt <= hub.now();
    if (['limit', 'login'].includes(wait.kind) && !charged) block(hub, model, wait);
    hub.store.update('tidies', id, { status: 'waiting', error: message, body: { tries: tries + 1, at: hub.now() + waitMs(hub, wait.kind, tries) } });
  });
  return true;
}

// 환경이 돌아왔으면 기다리던 정리를 다시 한다. 부른 쪽의 트랜잭션 안에서 돈다
export function retryTidies(hub) {
  for (const { id, agent_id: agentId, body } of hub.store.all("SELECT * FROM tidies WHERE status = 'waiting'")) {
    const agent = hub.store.get('agents', agentId);
    const model = hub.models.find((agent.model ?? hub.store.setting('roles')?.lead)?.id);
    if (hub.now() < body.at || (model && limitFor(hub, model.provider, model.model))) continue;
    hub.store.update('tidies', id, { status: 'running' });
    hub.store.after(() => runTidy(hub, id));
  }
}

// 서버가 꺼진 사이에 끝났거나 아직 도는 호출을 잇는다
export function resumeTidies(hub) { for (const { id } of hub.store.all("SELECT id FROM tidies WHERE status = 'running'")) runTidy(hub, id); }

// 담당끼리 기억을 옮겼거나 사용자가 고치거나 지웠으면 앞의 목록으로 만든 안은 거둔다. 뒤늦게 반영하면 옮기거나 지운 기억이 되살아나거나 겹친다. 실패로 적어 다음에 저장할 때 새로 만든다.
// 기다리는(waiting) 것은 다시 할 때 목록을 새로 읽으므로 두고, 담당을 지울 때만 함께 거둔다. 승인을 기다리던 것의 수를 돌려준다
export function withdrawTidies(hub, agentIds, why = '담당끼리 기억을 옮겨 목록이 달라짐', statuses = ['running', 'pending']) {
  const open = agentIds.flatMap((id) => hub.store.all('SELECT * FROM tidies WHERE agent_id = ? AND status IN (SELECT value FROM json_each(?))', id, JSON.stringify(statuses)));
  for (const { id, issue_id: issueId } of open) { hub.store.update('tidies', id, { status: 'failed', error: why, decided_at: hub.now() }); hub.touch(issueId); }
  return open.filter((tidy) => tidy.status === 'pending').length;
}

// 고른 묶음만 남긴다. picked 는 changesOf 의 차례이고, 없으면 전부다
function pickChanges(body, picked) {
  if (picked === undefined) return body;
  const changes = changesOf(body);
  if (!Array.isArray(picked) || !picked.length) throw new RuleError('정리할 것을 하나 이상 고르세요');
  if (picked.some((index) => !Number.isInteger(index) || !changes[index])) throw new RuleError('정리안에 없는 번호입니다');
  const chosen = changes.filter((_, index) => picked.includes(index));
  return { removed: chosen.flatMap((change) => change.removed), added: chosen.flatMap((change) => change.added) };
}

export function decideTidy(hub, id, approve, picked) {
  return hub.store.tx(() => {
    const tidy = hub.store.get('tidies', id);
    if (tidy?.status !== 'pending') throw new RuleError('이미 정한 정리안입니다');
    if (approve) applyTidy(hub, tidy.agent_id, pickChanges(tidy.body, picked));
    hub.store.update('tidies', id, { status: approve ? 'applied' : 'dropped', decided_at: hub.now() });
    hub.touch(tidy.issue_id);
  });
}
export const pendingTidies = (hub, issueId) => hub.store.all("SELECT t.*, a.name FROM tidies t JOIN agents a ON a.id = t.agent_id WHERE t.issue_id = ? AND t.status = 'pending' ORDER BY t.id", issueId);
