// 기억 정리(8장). 기억이 3번 더해질 때마다 겹치거나 낡은 것을 줄인 안을 보조 AI 에게 만들게 하고, 사용자가 승인하면 파일에 옮긴다.
import { RuleError } from './states.js';
import { applyTidy, checkText, profileOf, staleWhy } from './memory.js';
import { RULES_LIMIT } from '../files/profiles.js';

const EVERY = 3;
const SYSTEM = `너는 기억 목록을 정리한다. 도구는 없다. 목록에 없는 사실을 지어내지 않는다.
- 겹치는 항목은 하나로 합치고, 긴 항목은 뜻을 지키며 줄인다. 서로 다른 내용은 합치지 않는다.
- '낡음' 이 붙은 항목은 뺀다. 근거가 여럿이고 일부만 없어졌으면 남은 근거로 고쳐 남긴다.
- 고칠 필요가 없는 항목은 글자와 근거를 그대로 옮긴다. 근거(where)는 목록에 있던 것만 쓴다. 줄 번호는 쓰지 않는다.
- 규칙 전체는 ${RULES_LIMIT}자를 넘기지 않는다.
- 답은 다른 말 없이 JSON 하나로만 한다: {"rule":[{"text":"…","where":["파일: 심볼"]}],"fact":[{"text":"…","where":["파일: 심볼"]}]}`;

const pick = ({ text, where }) => ({ text, where });
function promptOf(profile) {
  const list = (kind) => profile[kind].map((item) => { const why = staleWhy(profile.root, item); return JSON.stringify({ ...pick(item), ...(why && { 낡음: why }) }); }).join('\n') || '(없음)';
  return `[rule · 지켜야 할 규칙]\n${list('rule')}\n\n[fact · 알아낸 사실]\n${list('fact')}`;
}

// 모델의 답을 앞의 목록과 견줘 빼고 더할 것만 남긴다
export function compareTidy(before, text) {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  let after;
  try { after = JSON.parse(json); } catch { throw new RuleError('JSON 하나로만 답하세요'); }
  const files = (where) => where.map((value) => value.split(/:\s/)[0].trim());
  const known = new Set([...before.rule, ...before.fact].flatMap((item) => files(item.where)));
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
    out.added.push(...next.filter((item) => !old.has(key(item))).map((item) => ({ kind, ...item })));
  }
  if (after.rule.length + after.fact.length > before.rule.length + before.fact.length) throw new RuleError('항목이 늘었습니다. 줄이거나 그대로 두세요');
  if (after.rule.reduce((size, item) => size + item.text.length, 0) > RULES_LIMIT) throw new RuleError(`규칙이 ${RULES_LIMIT}자를 넘습니다`);
  return out;
}

// 저장한 문제가 3개 모였거나 규칙이 한 번에 넣을 양을 넘으면 정리안을 만든다. 실패한 것은 세지 않아 다음에 저장할 때 다시 한다
export function maybeTidy(hub, agentId, issueId) {
  const last = hub.store.one("SELECT * FROM tidies WHERE agent_id = ? AND status <> 'failed' ORDER BY id DESC LIMIT 1", agentId);
  if (last && ['running', 'pending'].includes(last.status)) return;
  const { n } = hub.store.one("SELECT count(DISTINCT issue_id) AS n FROM memories WHERE agent_id = ? AND status = 'saved' AND decided_at > ?", agentId, last?.created_at ?? 0);
  const profile = profileOf(hub, hub.store.get('agents', agentId));
  if (n < EVERY && !(n && profile.rule.reduce((size, item) => size + item.text.length, 0) > RULES_LIMIT)) return;
  const id = hub.store.insert('tidies', { agent_id: agentId, issue_id: issueId, created_at: hub.now() });
  hub.store.after(() => runTidy(hub, id));
}

export async function runTidy(hub, id) {
  const tidy = hub.store.get('tidies', id);
  const finish = (patch) => hub.store.tx(() => { hub.store.update('tidies', id, patch); hub.touch(tidy.issue_id); });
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
    } catch (error) { problem = error.message; if (!(error instanceof RuleError)) break; }
  }
  finish({ status: 'failed', error: problem });
}

// 서버가 꺼진 사이에 끝났거나 아직 도는 호출을 잇는다
export function resumeTidies(hub) { for (const { id } of hub.store.all("SELECT id FROM tidies WHERE status = 'running'")) runTidy(hub, id); }

export function decideTidy(hub, id, approve) {
  return hub.store.tx(() => {
    const tidy = hub.store.get('tidies', id);
    if (tidy?.status !== 'pending') throw new RuleError('이미 정한 정리안입니다');
    if (approve) applyTidy(hub, tidy.agent_id, tidy.body);
    hub.store.update('tidies', id, { status: approve ? 'applied' : 'dropped', decided_at: hub.now() });
    hub.touch(tidy.issue_id);
  });
}
export const pendingTidies = (hub, issueId) => hub.store.all("SELECT t.*, a.name FROM tidies t JOIN agents a ON a.id = t.agent_id WHERE t.issue_id = ? AND t.status = 'pending' ORDER BY t.id", issueId);
