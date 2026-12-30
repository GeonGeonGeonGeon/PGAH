// 사용자가 화면에서 하는 일: 요청, 말 보내기, 중단, 다시 시도, 완료. 프로젝트 추가와 제거는 projects.js 에 있다.
import { RuleError, childrenOf, descendantsOf, isActive, move, rootOf } from './states.js';
import { pending, post, postResume, wake } from './inbox.js';
import { haltOf, isAfter } from './after.js';
import { pendingOf, withdraw } from './approvals.js';
import { deliverMessage, homeOf, openIssue } from './issues.js';
import { modelFor, rolesReady } from './models.js';
import { answerFromUser, askedBy, askedToUser } from './questions.js';
import { parseAnswers } from '../shared/answers.js';
import { normalizePaths } from './paths.js';
import { callAgent, headText, newFile, profileOf, rewriteProfile, writable, writeProfiles } from './memory.js';
import { withdrawTidies } from './tidy.js';
import { blank, itemsOf, putItems, takeItems } from '../files/profiles.js';
import { sweepQuiet } from './sweeps.js';
import { skipVerifier, verificationOf } from './verify.js';
import { tidyCopies } from './workcopies.js';
import { cannotStop, cloudOf, createCloudIssue, messageCloud } from './cloud.js';

// 담당의 이름은 한 줄이다. 줄바꿈이 들어가면 대화의 한 줄 기록과 명단이 깨진다
export function agentName(value) {
  const name = String(value).replace(/\s+/g, ' ').trim();
  if (!name) throw new RuleError('담당의 이름을 적어 주세요');
  return name;
}

export function addAgent(hub, projectId, { name, area, paths = [], model = null }) {
  const project = hub.store.get('projects', projectId);
  const id = hub.store.insert('agents', { project_id: projectId, name: agentName(name), area, paths: normalizePaths(paths, project.path), model: model && hub.models.check(model, 'lead'), created_at: hub.now() });
  profileOf(hub, hub.store.get('agents', id));
  return id;
}

// 이름·맡은 영역·경로를 고친다. 이름은 배정과 승인을 기다리는 계획에도 적혀 있어 함께 바꾼다. 어긋나면 같은 담당을 다른 사람으로 센다
export function editAgent(hub, id, change) {
  return hub.store.tx(() => {
    const { agent, next } = changeAgent(hub, id, change);
    rewriteProfile(hub, agent, next);
    hub.touch(null);
    return { before: { name: agent.name, area: agent.area, paths: agent.paths }, after: next };
  });
}
// DB 만 바꾼다. 담당 파일은 부른 쪽이 쓴다
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
function changeAgent(hub, id, { name, area, paths }) {
  const agent = writable(hub, hub.store.get('agents', id));
  const next = { name: name == null ? agent.name : agentName(name), area: area == null ? agent.area : oneLine(area), paths: paths ? normalizePaths(paths, agent.root) : agent.paths };
  if (next.name !== agent.name) {
    if (hub.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ? AND id <> ?', agent.project_id, next.name, id)) throw new RuleError(`'${next.name}' 담당은 이미 있습니다`);
    hub.store.run('UPDATE assignments SET name = ? WHERE agent_id = ?', next.name, id);
    for (const card of hub.store.all("SELECT * FROM approvals WHERE status = 'pending' AND kind IN ('plan', 'failure')")) {
      if (card.body.assignments?.some((item) => item.agentId === id)) hub.store.update('approvals', card.id, { body: { ...card.body, assignments: card.body.assignments.map((item) => (item.agentId === id ? { ...item, to: next.name } : item)) } });
    }
  }
  hub.store.update('agents', id, next);
  return { agent, next };
}

// ── 담당 나누기와 기억 옮기기 ── 기억 번호는 files/profiles.js 의 itemsOf 가 매긴다
function pickItems(name, items, ids) {
  const unknown = ids.filter((id) => !items.some((item) => item.id === id));
  if (unknown.length) throw new RuleError(`${callAgent(name)}에게 없는 기억 번호입니다: ${[...new Set(unknown)].join(', ')}. read_memories 로 다시 보세요`);
  return items.filter((item) => ids.includes(item.id));
}
// 쓸 글에 있어야 할 기억이 빠졌으면 아무것도 쓰지 않는다
function withItems(file, text, wanted) {
  const has = new Set(itemsOf(text).map((item) => item.id));
  if (wanted.some((item) => !has.has(item.id))) throw new RuleError('담당 파일의 모양이 달라 기억을 온전히 옮길 수 없습니다. 아무것도 바꾸지 않았습니다');
  return { file, text };
}

// 담당 하나를 여럿으로 나눈다. 원래 담당(keep)은 배정·계획·기억 제안을 그대로 갖고 남는다. 아무도 가져가지 않은 기억도 원래 담당에게 남는다
export function splitAgent(hub, id, { keep, others }) {
  return hub.store.tx(() => {
    const { agent, next } = changeAgent(hub, id, keep);
    const text = hub.profiles.read(agent.file);
    const items = itemsOf(text);
    const stay = pickItems(agent.name, items, keep.memories ?? []).map((item) => item.id);
    const files = [];
    const made = others.map((given) => {
      const name = agentName(given.name);
      if (name === agent.name || hub.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', agent.project_id, name)) throw new RuleError(`'${name}' 담당은 이미 있습니다. 나뉜 담당에게는 새 이름을 주세요`);
      const fresh = { project_id: agent.project_id, name, area: oneLine(given.area), paths: normalizePaths(given.paths, agent.root), model: agent.model, created_at: hub.now() };
      const file = newFile(hub, fresh, hub.store.get('projects', agent.project_id), files);
      files.push(file);
      hub.store.insert('agents', { ...fresh, file });
      const taken = pickItems(agent.name, items, given.memories ?? []);
      return { name, count: taken.length, taken: taken.map((item) => item.id), change: withItems(file, putItems(blank({ title: callAgent(name), area: fresh.area, paths: fresh.paths }), taken), taken) };
    });
    const gone = made.flatMap((item) => item.taken).filter((item) => !stay.includes(item));
    const left = items.filter((item) => !gone.includes(item.id));
    // 원래 담당의 파일을 맨 뒤에 쓴다. 도중에 끊겨도 기억이 두 곳에 있을 뿐 없어지지는 않는다
    writeProfiles(hub, [...made.map((item) => item.change), withItems(agent.file, takeItems(headText(text, agent, next), gone), left)]);
    hub.touch(null);
    return { before: agent.name, agents: [{ name: next.name, count: left.length }, ...made.map(({ name, count }) => ({ name, count }))], dropped: gone.length ? withdrawTidies(hub, [id]) : 0 };
  });
}

// 기억을 toIds 의 담당들이 갖게 한다. 지금 담당이 toIds 에 없으면 그 담당에게서는 빠진다
export function moveMemories(hub, fromId, toIds, ids) {
  return hub.store.tx(() => {
    const read = (id) => { const agent = writable(hub, hub.store.get('agents', id)); return { ...agent, text: hub.profiles.read(agent.file) }; };
    const from = read(fromId);
    const own = itemsOf(from.text);
    const items = pickItems(from.name, own, ids);
    const targets = [...new Set(toIds)].filter((id) => id !== fromId).map(read);
    if (!targets.length) throw new RuleError('기억을 받을 다른 담당을 to 에 적으세요');
    const shared = toIds.includes(fromId);
    const next = targets.map((agent) => ({ id: agent.id, before: agent.text, ...withItems(agent.file, putItems(agent.text, items), [...itemsOf(agent.text), ...items]) }));
    if (!shared) next.push({ id: fromId, before: from.text, ...withItems(from.file, takeItems(from.text, ids), own.filter((item) => !ids.includes(item.id))) });
    const changed = next.filter((item) => item.text !== item.before);
    if (changed.length) writeProfiles(hub, changed.map(({ file, text }) => ({ file, text })));
    hub.touch(null);
    return { changed: changed.length > 0, count: new Set(items.map((item) => item.id)).size, shared, from: from.name, to: targets.map((agent) => agent.name), dropped: withdrawTidies(hub, changed.map((item) => item.id)) };
  });
}

// 담당마다 다른 모델. null 이면 역할 기본값을 따른다
export function setAgentModel(hub, id, model) {
  hub.store.update('agents', id, { model: model && hub.models.check(model, 'lead') });
  hub.touch(null);
}

const textOrFiles = (text, files, empty) => {
  const body = String(text ?? '').trim();
  if (body) return body;
  if (files.length) return '붙인 파일을 봐 주세요';
  throw new RuleError(empty);
};

// cloud 면 이 PC 의 모델을 쓰지 않고 클로드 코드 웹으로 보낸다(cloud.js)
export function createIssue(hub, { projectId, text, models = null, files = [], cloud = false }) {
  if (cloud !== true && !rolesReady(hub)) throw new RuleError('먼저 역할별 모델을 골라 주세요');
  const project = hub.store.get('projects', projectId);
  if (!project || project.removed_at) throw new RuleError('프로젝트를 골라 주세요');
  const request = textOrFiles(text, files, '요청이 비어 있습니다');
  if (cloud === true) return createCloudIssue(hub, { project, request, files });
  const chosen = checkModels(hub, models);
  return hub.store.tx(() => openIssue(hub, { projectId, request, models: chosen, files }));
}

// 기다리는 질문에 번호로 답한 글이면 답으로 받고, 아니면 오너에게 그대로 전한다
export function sendMessage(hub, issueId, { text, files = [] }) {
  const body = textOrFiles(text, files, '보낼 말이 비어 있습니다');
  // 합쳐진 문제를 보던 화면에서 온 말은 합친 쪽 오너가 받는다. 그쪽의 질문은 보지 못하고 쓴 말이라 답으로 읽지 않는다
  const home = homeOf(hub, issueId);
  if (cloudOf(hub, home)) return { id: messageCloud(hub, home, { text: body, files }) };
  const answers = files.length || home !== issueId ? null : parseAnswers(body, askedToUser(hub, issueId));
  if (answers) return { answered: answerFromUser(hub, issueId, answers) };
  return hub.store.tx(() => { const id = deliverMessage(hub, home, body, home === issueId ? null : { fromIssue: issueId }, files); hub.store.after(() => hub.tick()); return { id }; });
}

export function hold(hub, issueId, held) {
  if (hub.store.get('issues', issueId).status !== 'open') throw new RuleError('완료한 문제는 보류할 수 없습니다');
  hub.store.update('issues', issueId, { held_at: held ? hub.now() : null });
  hub.touch(issueId);
}

// 이번 문제에만 쓸 모델. 이미 시작한 배정은 그대로 두고 아직 시작하지 않은 것부터 바뀐다
function checkModels(hub, models) {
  if (!models) return null;
  return Object.fromEntries(Object.entries(models).filter(([role, choice]) => choice && ['owner', 'lead', 'worker', 'verifier'].includes(role)).map(([role, choice]) => [role, hub.models.check(choice, role)]));
}
export function setIssueModels(hub, issueId, models) {
  hub.store.update('issues', issueId, { models: checkModels(hub, models ?? {}) });
  hub.touch(issueId);
  hub.tick();
}

// 헛돌기 알림을 그대로 두기. 같은 까닭이 이어지는 동안 이 실행에서는 다시 알리지 않는다
export function keepStall(hub, assignmentId) {
  const run = hub.store.one("SELECT * FROM runs WHERE assignment_id = ? AND status = 'running' AND stall_json IS NOT NULL ORDER BY id DESC LIMIT 1", assignmentId);
  if (!run) return;
  hub.store.update('runs', run.id, { stall: { ...run.stall, kept: true } });
  hub.touch(run.issue_id);
}

// ── 중단 ──
// cancelled_by 는 누가 멈췄는지다. user 와 owner 는 직접 멈춘 것, parent 와 above 는 저마다 그 위와 함께 멈춘 것이다.
// order 는 사용자가 시켜서 다른 문제의 오너가 멈춘 것이다. 이 문제의 오너에게는 사용자가 멈춘 것과 똑같이 알리고 막는다
export const runningRuns = (hub, ids) => ids.flatMap((id) => hub.store.all("SELECT * FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running')", id));
const runsUnder = (hub, id) => runningRuns(hub, [id, ...descendantsOf(hub, id).map((item) => item.id)]);

// 오너가 멈춘 배정 가운데 아직 꺼지는 중인 것이 있는가. 바뀐 파일이 정해지기 전이라 오너의 보고를 내보내지 않고 기다린다
export const isStopping = (hub, assignmentId) => childrenOf(hub, assignmentId).some((item) => item.role === 'lead' && item.cancelled_by === 'owner' && runsUnder(hub, item.id).length > 0);

// 사용자의 지시로 다른 문제의 오너가 이 배정을 멈춘 마지막 기록. 담당이 이미 실패해 작업자만 멈췄으면 그 번호가 workers 에 있다(orders.js 의 announce)
export const stopNote = (hub, target) => hub.store.one("SELECT * FROM messages WHERE issue_id = ? AND sender = 'system' AND json_extract(meta_json, '$.kind') = 'order' AND json_extract(meta_json, '$.what') = 'stop' AND json_extract(meta_json, '$.target') = ? ORDER BY id DESC LIMIT 1", target.issue_id, target.id);

// 급한 소식을 듣고 깨어날 오너인가. 오너가 끝난 뒤 사용자가 문제를 통째로 멈췄으면, 늦게 꺼진 일의 소식으로 다시 시작하지 않는다. 사용자가 말하면 그때 함께 전한다
const mayWake = (hub, parent) => parent.role !== 'owner' || !haltOf(hub, parent);

// 작업자를 멈춘 소식은 나눠 준 담당에게 가는데, 그 담당이 이미 실패했으면 읽을 사람이 없다. 다른 문제에서 담당 번호로 멈춘 것이면
// 함께 멈춘 작업자가 모두 꺼진 뒤 이 문제의 오너에게 한 번 알린다. 담당이 그 뒤에 다시 일했으면 옛 소식이라 알리지 않는다
export function announceOrphans(hub, lead) {
  const note = lead.status === 'failed' ? stopNote(hub, lead) : null;
  if (!note?.meta.workers || !isAfter(note, lead) || runningRuns(hub, note.meta.workers).length) return;
  if (hub.store.one("SELECT id FROM inbox WHERE assignment_id = ? AND kind = 'cancelled' AND json_extract(body_json, '$.note') = ?", lead.parent_id, note.id)) return;
  post(hub, lead.parent_id, 'cancelled', { id: lead.id, reason: hub.store.get('assignments', note.meta.workers[0]).reason, note: note.id });
  if (mayWake(hub, hub.store.get('assignments', lead.parent_id))) wake(hub, lead.parent_id);
}

// 멈춘 배정의 실행이 모두 끝나 바뀐 파일이 정해지면 위에 한 번 알린다
export function announceStop(hub, assignmentId) {
  let top = hub.store.get('assignments', assignmentId);
  while (top && !['user', 'owner', 'order'].includes(top.cancelled_by)) top = top.parent_id ? hub.store.get('assignments', top.parent_id) : null;
  if (!top?.parent_id) return;
  if (runsUnder(hub, top.id).length) return;
  // 다시 실행했다가 또 멈출 수 있어, 이번에 멈춘 것(after)을 알렸는지만 센다
  if (hub.store.one("SELECT id FROM inbox WHERE assignment_id = ? AND kind IN ('cancelled', 'stopped') AND json_extract(body_json, '$.id') = ? AND json_extract(body_json, '$.after') IS ?", top.parent_id, top.id, top.hold_ref)) return;
  if (top.role === 'verifier') { if (verificationOf(hub, top.id).status === 'running') skipVerifier(hub, top, '사용자가 검증을 멈춤'); return; }
  const parent = hub.store.get('assignments', top.parent_id);
  // 오너가 스스로 멈춘 것은 급한 소식이 아니다. 이것을 기다리던 오너만 깨운다
  const own = top.cancelled_by === 'owner' && parent.role === 'owner';
  post(hub, parent.id, own ? 'stopped' : 'cancelled', { id: top.id, reason: top.reason, after: top.hold_ref });
  if (mayWake(hub, parent) && (!own || parent.status === 'waiting_children')) wake(hub, parent.id);
  if (parent.role === 'lead' && top.cancelled_by === 'order') announceOrphans(hub, parent);
}

// 같은 배정의 끝난 실행들. 멈추면 이 턴들이 뒤에 띄워 둔 스크립트도 끝낸다. 다른 배정의 것은 넣지 않는다
const MAX_EARLIER = 200; // 명령줄에 싣는다. 표시는 턴마다 하나다
export const earlierRuns = (hub, assignmentId, except = 0) => hub.store.all('SELECT id FROM runs WHERE assignment_id = ? AND id <> ? AND ended_at IS NOT NULL ORDER BY id DESC LIMIT ?', assignmentId, except, MAX_EARLIER).map((run) => run.id);

// by 가 owner 면 오너가 자기 문제의 배정을, order 면 다른 문제의 배정을 멈추는 것이다(orders.js)
export function stop(hub, assignmentId, { by = 'user', reason = '사용자가 멈춤' } = {}) {
  return hub.store.tx(() => {
    const top = hub.store.get('assignments', assignmentId);
    if (!top) throw new RuleError('없는 배정입니다');
    if (cloudOf(hub, top.issue_id)) { cannotStop(hub, top.issue_id); return 0; }
    if (!isActive(top) && !descendantsOf(hub, top.id).some(isActive)) throw new RuleError('이미 끝난 배정입니다');
    const targets = [top, ...descendantsOf(hub, top.id)].filter(isActive);
    // 담당은 이미 끝났고 작업자만 남았으면 그 작업자들이 직접 멈춘 것이 된다. 아니면 누가 멈췄는지가 남지 않는다
    const direct = (target) => target.id === top.id || (top.parent_id && !isActive(top));
    for (const target of targets) {
      withdraw(hub, target.id);
      hub.store.run("UPDATE questions SET status = 'withdrawn' WHERE from_id = ? AND status = 'open' AND kind = 'question'", target.id);
      move(hub, target.id, 'cancelled', { reason, cancelled_by: direct(target) ? by : { user: 'parent', owner: 'above', order: 'above' }[by] });
    }
    if (!top.parent_id) hub.store.insert('messages', { issue_id: top.issue_id, sender: 'system', text: '사용자가 멈췄습니다. 말을 보내면 이어서 합니다.', meta: { kind: 'stopped' }, created_at: hub.now() });
    const runs = runningRuns(hub, targets.map((target) => target.id));
    const quiet = targets.map((target) => target.id).filter((id) => !runs.some((run) => run.assignment_id === id));
    sweepQuiet(hub, quiet, quiet.flatMap((id) => earlierRuns(hub, id)).slice(0, MAX_EARLIER));
    hub.store.after(() => { for (const run of runs) hub.runner.stop(run, earlierRuns(hub, run.assignment_id, run.id)); hub.tick(); });
    announceStop(hub, top.id);
    return targets.length;
  });
}
export const stopIssue = (hub, issueId) => stop(hub, rootOf(hub, issueId).id);

// ── 다시 시도 ── 멈춘 대화를 잇는다. 모델은 지금 고른 것으로 다시 정한다
// by 가 owner 면 멈춘 배정도 된다. 다시 실행해도 되는지는 orders.js 의 checkRevive 가 먼저 본다
export function retry(hub, assignmentId, { by = 'user', reason = null } = {}) {
  return hub.store.tx(() => {
    const target = hub.store.get('assignments', assignmentId);
    if (target?.status !== 'failed' && !(by === 'owner' && target?.status === 'cancelled')) throw new RuleError('실패한 배정만 다시 시도할 수 있습니다');
    const parent = target.parent_id && hub.store.get('assignments', target.parent_id);
    if (parent && parent.role !== 'owner' && !isActive(parent)) throw new RuleError(`위의 배정 #${parent.id} 이 끝났습니다. 그쪽을 다시 시도하세요`);
    const issue = hub.store.get('issues', target.issue_id);
    const pick = modelFor(hub, issue, target);
    if (by === 'owner') postResume(hub, target.id, { why: 'rerun', reason });
    else if (!pending(hub, target.id).some((item) => item.kind === 'resume')) post(hub, target.id, 'resume', { why: 'retry' });
    move(hub, target.id, 'queued', { errors: 0, error_key: null, nudges: 0, reason: null, cancelled_by: null, provider: pick?.provider ?? null, model: pick?.model ?? null, effort: pick?.effort ?? null });
    // 같은 실패를 알리는 카드가 남아 있으면 거둔다. 위는 이제 답이 아니라 하위 결과를 기다린다
    for (const card of parent ? pendingOf(hub, parent.id) : []) if (card.kind === 'failure' && card.body.failedId === target.id) hub.store.update('approvals', card.id, { status: 'withdrawn', decided_at: hub.now() });
    if (parent?.status === 'waiting_answer' && !pendingOf(hub, parent.id).length && !askedBy(hub, parent.id).length) move(hub, parent.id, 'waiting_children');
    hub.store.after(() => hub.tick());
  });
}

// ── 완료 ──
export function complete(hub, issueId) {
  return hub.store.tx(() => {
    const root = rootOf(hub, issueId);
    if (cloudOf(hub, issueId)?.state === 'sending') throw new RuleError('웹으로 보내는 중입니다. 잠시 뒤에 완료해 주세요');
    const busy =descendantsOf(hub, root.id).filter(isActive);
    if (busy.length || ['queued', 'running', 'waiting_limit'].includes(root.status)) throw new RuleError('아직 진행 중입니다. 끝난 뒤에 완료하거나 먼저 중단하세요');
    if (root.status === 'reported') move(hub, root.id, 'accepted');
    else if (isActive(root)) { withdraw(hub, root.id); move(hub, root.id, 'cancelled', { reason: '사용자가 완료함', cancelled_by: 'complete' }); }
    hub.store.run("UPDATE questions SET status = 'withdrawn' WHERE issue_id = ? AND status = 'open' AND kind = 'question'", issueId);
    hub.store.update('issues', issueId, { status: 'done', closed_at: hub.now(), updated_at: hub.now(), held_at: null });
    hub.touch(issueId);
    hub.store.after(() => tidyCopies(hub, issueId));
  });
}
export function undoComplete(hub, issueId) {
  return hub.store.tx(() => {
    const root = rootOf(hub, issueId);
    if (hub.store.get('issues', issueId).status !== 'done') throw new RuleError('완료한 문제가 아닙니다');
    hub.store.update('issues', issueId, { status: 'open', closed_at: null, updated_at: hub.now() });
    if (root.status === 'accepted' && !cloudOf(hub, issueId)) move(hub, root.id, 'reported');
    hub.touch(issueId);
  });
}
