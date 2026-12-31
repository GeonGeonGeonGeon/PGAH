// 설정의 담당·기억 화면에서 하는 일: 기억 한 줄 고치기·지우기·되돌리기, 담당 지우기·되돌리기. 이름 바꾸기는 control.js 의 editAgent 를 쓴다.
// 기억 번호는 내용에서 나오므로(files/profiles.js 의 itemsOf) 보는 사이 줄이 바뀌었으면 번호가 맞지 않는다. 이때는 엉뚱한 줄을 건드리지 않고 거절한다.
import { RuleError } from './states.js';
import { TEXT_LIMIT, agentLabel, callAgent, checkText, profileOf, profileView, writable, writeProfiles } from './memory.js';
import { withdrawTidies } from './tidy.js';
import { SHOWN } from './view.js';
import { idOf, itemsOf, putItems, replaceItem, takeItems } from '../files/profiles.js';

const CLOSED = "('reported', 'accepted', 'failed', 'cancelled')";

// 끝나지 않은 배정의 수. 담당은 끝났어도 그 아래 작업자가 돌고 있으면 끝나지 않은 것이다
const busyOf = (hub, id) => hub.store.one(`SELECT count(*) AS n FROM assignments a WHERE agent_id = ?
  AND (status NOT IN ${CLOSED} OR EXISTS (SELECT 1 FROM assignments b WHERE b.parent_id = a.id AND b.status NOT IN ${CLOSED}))`, id).n;

// ── 보기 ──
export function profilesView(hub) {
  const agents = hub.store.all(`SELECT * FROM agents WHERE ${SHOWN} AND removed_at IS NULL ORDER BY project_id, id`).map((agent) => ({ ...profileView(hub, agent), busy: busyOf(hub, agent.id) }));
  const holders = new Map();
  const keyOf = (agent, item) => `${agent.projectId}/${item.id}`;
  for (const agent of agents) for (const item of agent.sections.flatMap((section) => section.items)) holders.set(keyOf(agent, item), (holders.get(keyOf(agent, item)) ?? new Set()).add(agent));
  const shared = (agent, item) => [...holders.get(keyOf(agent, item))].filter((other) => other !== agent).map((other) => other.name);
  return agents.map((agent) => ({ ...agent, sections: agent.sections.map((section) => ({ ...section, items: section.items.map((item) => ({ ...item, shared: shared(agent, item) })) })) }));
}

export function removedView(hub) {
  return {
    memories: hub.store.all(`SELECT * FROM forgotten WHERE restored_at IS NULL AND ${SHOWN} ORDER BY created_at DESC, id DESC`).map(({ id, text, kind, where, held, project_id: projectId, created_at: at }) => ({
      id, text, kind, where, names: held.map((item) => agentLabel(hub.store.get('agents', item.agent))), projectId, at,
    })),
    agents: hub.store.all(`SELECT * FROM agents WHERE removed_at IS NOT NULL AND ${SHOWN} ORDER BY removed_at DESC, id DESC`).map((agent) => {
      const { rule, fact, unreadable } = profileOf(hub, agent);
      return { id: agent.id, name: agentLabel(agent), projectId: agent.project_id, at: agent.removed_at, rules: rule.length, facts: fact.length, ...(unreadable && { unreadable }) };
    }),
  };
}

// ── 기억 한 줄 ── 파일 쓰기는 늘 트랜잭션의 맨 마지막이다(memory.js 의 writeProfiles)
// 앞에 쓰다 만 것이 남은 동안에는 되돌릴 기록 없이 쓰게 되므로 하지 않는다
function open(hub, agent) {
  const profile = writable(hub, agent);
  if (!hub.profiles.settled) throw new RuleError('앞에 쓰다 만 담당 파일을 아직 정리하지 못했습니다. 아무것도 바꾸지 않았으니 잠시 뒤 다시 해 보세요');
  return { ...profile, text: hub.profiles.read(profile.file) };
}
// 이 기억을 바꿀 담당들. all 이면 함께 갖는 담당 모두다
function holdersOf(hub, agentId, itemId, all) {
  const agent = hub.store.get('agents', agentId);
  const agents = all ? hub.store.all('SELECT * FROM agents WHERE project_id = ? AND removed_at IS NULL ORDER BY id', agent.project_id) : [agent];
  const list = agents.map((one) => open(hub, one)).map((one) => ({ ...one, item: itemsOf(one.text).find((item) => item.id === itemId) }));
  if (!list.find((one) => one.id === agentId)?.item) throw new RuleError('그사이 이 기억이 바뀌었거나 없어졌습니다. 아무것도 바꾸지 않았으니 목록을 다시 보고 해 주세요');
  return list.filter((one) => one.item);
}
const idsOf = (text) => itemsOf(text).map((item) => item.id);
const namesOf = (agents) => agents.map((agent) => callAgent(agent.name));
// 쓸 글을 다시 읽어 있어야 할 기억만 그대로 있는지 본다. 하나라도 다르면 아무것도 쓰지 않는다
function checked({ file }, text, wanted) {
  const shape = (ids) => [...new Set(ids)].sort().join();
  if (shape(idsOf(text)) !== shape(wanted)) throw new RuleError('담당 파일의 모양이 달라 다른 기억까지 바뀔 수 있습니다. 아무것도 바꾸지 않았으니 파일을 직접 고쳐 주세요');
  return { file, text };
}

export function editMemory(hub, agentId, itemId, { text, all = false }) {
  const next = typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : '';
  if (!next) throw new RuleError('기억할 글을 적어 주세요. 없애려면 지우기를 눌러 주세요');
  if ([...next].length > TEXT_LIMIT) throw new RuleError(`기억 하나는 ${TEXT_LIMIT}자까지 적을 수 있습니다(지금 ${[...next].length}자)`);
  checkText({ text: next, where: [] });
  return hub.store.tx(() => {
    const held = holdersOf(hub, agentId, itemId, all);
    const id = idOf({ ...held[0].item, text: next });
    if (id === itemId) return { id, names: namesOf(held) };
    const changes = held.map((agent) => {
      const ids = idsOf(agent.text);
      if (ids.includes(id)) throw new RuleError(`${callAgent(agent.name)}에게 이미 같은 기억이 있습니다. 하나만 남기려면 이 기억을 지워 주세요`);
      return checked(agent, replaceItem(agent.text, itemId, next), ids.map((old) => (old === itemId ? id : old)));
    });
    withdrawTidies(hub, held.map((agent) => agent.id), '사용자가 기억을 고쳐 목록이 달라짐');
    hub.touch(null);
    writeProfiles(hub, changes);
    return { id, names: namesOf(held) };
  });
}

// 지운 기억은 갖고 있던 담당과 파일의 줄 그대로를 DB 에 남겨 되돌릴 수 있게 한다
export function removeMemory(hub, agentId, itemId, { all = false } = {}) {
  return hub.store.tx(() => {
    const held = holdersOf(hub, agentId, itemId, all);
    const changes = held.map((agent) => checked(agent, takeItems(agent.text, [itemId]), idsOf(agent.text).filter((id) => id !== itemId)));
    const [{ item, project_id: projectId }] = held;
    const removed = hub.store.insert('forgotten', { project_id: projectId, kind: item.kind, text: item.text, where: item.where, held: held.map((agent) => ({ agent: agent.id, raw: agent.item.raw })), created_at: hub.now() });
    withdrawTidies(hub, held.map((agent) => agent.id), '사용자가 기억을 지워 목록이 달라짐');
    hub.touch(null);
    writeProfiles(hub, changes);
    return { removed };
  });
}

// 갖고 있던 담당 모두에게 되돌린다. 그 가운데 지운 담당의 파일에도 적어 두어, 나중에 그 담당을 되돌렸을 때 이 기억만 빠지지 않게 한다
export function restoreMemory(hub, id) {
  return hub.store.tx(() => {
    const { kind, text, where, held, restored_at: restored } = hub.store.get('forgotten', id);
    if (restored) throw new RuleError('이미 되돌린 기억입니다');
    const owners = held.map((item) => ({ raw: item.raw, row: hub.store.get('agents', item.agent) }));
    const live = owners.map(({ row }) => row).filter((row) => !row.removed_at);
    if (!live.length) throw new RuleError(`이 기억을 갖고 있던 ${owners.map(({ row }) => agentLabel(row)).join(', ')}이 지워져 있습니다. 담당을 먼저 되돌려 주세요`);
    const itemId = idOf({ kind, text, where });
    const changes = owners.map(({ row, raw }) => {
      const agent = open(hub, row);
      return { before: agent.text, ...checked(agent, putItems(agent.text, [{ id: itemId, kind, raw }]), [...idsOf(agent.text), itemId]) };
    }).filter((change) => change.text !== change.before);
    hub.store.update('forgotten', id, { restored_at: hub.now() });
    hub.touch(null);
    if (changes.length) writeProfiles(hub, changes.map((change) => ({ file: change.file, text: change.text })));
    return { names: namesOf(live) };
  });
}

// ── 담당 지우기 ── 표시만 하고 담당 파일과 옛 기록은 그대로 둔다.
// (project_id, name) 은 겹칠 수 없어, name 뒤에 번호를 빈칸과 탭으로 적은 한 줄을 붙여 비켜 두고 본래 이름은 removed_name 에 둔다.
// 이름으로 담당을 찾는 곳에서 저절로 빠지고, 같은 이름을 새로 만들 수 있다. 앞뒤 빈칸을 떼면 본래 이름이라 옛 배정의 단계(todo.js 의 isChecker)도 그대로다
const asideName = ({ id, name }) => `${name}\n${id.toString(2).replaceAll('0', ' ').replaceAll('1', '\t')}`;
export function removeAgent(hub, id) {
  return hub.store.tx(() => {
    const agent = hub.store.get('agents', id);
    if (agent.removed_at) throw new RuleError('이미 지운 담당입니다');
    const name = callAgent(agent.name);
    const busy = busyOf(hub, id);
    if (busy) throw new RuleError(`${name}에게 아직 끝나지 않은 일이 ${busy}개 있어 지울 수 없습니다. 일이 끝나거나 멈춘 뒤에 다시 지워 주세요`);
    const card = hub.store.all("SELECT * FROM approvals WHERE status = 'pending' AND kind IN ('plan', 'failure')")
      .find(({ body }) => body.assignments?.some((item) => item.agentId === id) || (body.failedId && hub.store.get('assignments', body.failedId)?.agent_id === id));
    if (card) throw new RuleError(`${name}에게 맡길 일이 문제 #${card.issue_id} '${hub.store.get('issues', card.issue_id).title}' 에서 승인을 기다리고 있어 지울 수 없습니다. 그 문제에서 ${card.kind === 'plan' ? '계획을' : '실패한 일을 어떻게 할지'} 먼저 정한 뒤에 지워 주세요`);
    withdrawTidies(hub, [id], '담당을 지움', ['running', 'waiting', 'pending']);
    hub.store.update('agents', id, { removed_at: hub.now(), removed_name: agent.name, name: asideName(agent) });
    touchAsked(hub, id);
  });
}
export function restoreAgent(hub, id) {
  return hub.store.tx(() => {
    const { removed_at: removed, removed_name: name, project_id: projectId } = hub.store.get('agents', id);
    if (!removed) throw new RuleError('지운 담당이 아닙니다. 이미 되돌렸는지 확인해 주세요');
    if (hub.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', projectId, name)) throw new RuleError(`그사이 같은 이름의 ${callAgent(name)}이 새로 생겼습니다. 새 담당의 이름을 바꾼 뒤에 되돌려 주세요`);
    hub.store.update('agents', id, { removed_at: null, removed_name: null, name });
    touchAsked(hub, id);
    return { name: callAgent(name) };
  });
}
// 아직 정하지 않은 기억 제안은 담당과 함께 카드에서 빠지고 함께 돌아온다
function touchAsked(hub, id) {
  for (const { issue_id: issueId } of hub.store.all("SELECT DISTINCT issue_id FROM memories WHERE agent_id = ? AND status = 'pending'", id)) hub.touch(issueId);
  hub.touch(null);
}
