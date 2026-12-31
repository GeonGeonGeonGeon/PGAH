// 사용자가 화면에서 하는 일: 요청, 말 보내기, 중단, 다시 시도, 완료. 프로젝트 추가와 제거는 projects.js 에 있다.
import { LABEL, RuleError, ancestorIds, childrenOf, descendantsOf, isActive, labelsOf, move, rootOf } from './states.js';
import { pending, post, postResume, wake } from './inbox.js';
import { haltOf, isAfter } from './after.js';
import { pendingOf, withdraw } from './approvals.js';
import { deliverMessage, homeOf, openIssue } from './issues.js';
import { modelFor, rolesReady } from './models.js';
import { leaveProbe, waitOf } from './limits.js';
import { answerFromUser, askedBy, askedToUser } from './questions.js';
import { parseAnswers } from '../shared/answers.js';
import { normalizePaths } from './paths.js';
import { callAgent, headText, newFile, profileOf, rewriteProfile, whyAbsent, writable, writeProfiles } from './memory.js';
import { withdrawTidies } from './tidy.js';
import { blank, itemsOf, putItems, takeItems } from '../files/profiles.js';
import { sweepQuiet } from './sweeps.js';
import { skipVerifier, verificationOf } from './verify.js';
import { tidyCopies } from './workcopies.js';
import { cannotStop, cloudOf, createCloudIssue, messageCloud } from './cloud.js';
import { copyOf } from './areas.js';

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

// ── 방향 보내기 ── 헛도는 배정에 사용자가 직접 하는 말. 중단이 아니라 돌던 턴만 끊고 같은 대화에서 잇는다. 나눠 준 아래 작업자는 그대로 돈다.
// 도는 턴이 있으면 멈추고, 다 꺼지면 다시 시작한다(schedule.js 의 holdOf 가 기다린다). 기다리던 배정이면 깨운다
export function cutTurn(hub, target) {
  if (target.status !== 'running') { wake(hub, target.id); return; }
  const runs = runningRuns(hub, [target.id]);
  move(hub, target.id, 'queued', { nudges: 0 });
  hub.store.after(() => { for (const run of runs) hub.runner.stop(run); });
}

// 두 번 눌러 같은 말이 또 왔는가. 아직 전하는 중이거나, 그 말을 받은 턴이 헛돌지 않고 있으면 그렇다. 그 턴이 또 헛돌면 새로 한 말이다
function sentAlready(hub, target, text) {
  const last = hub.store.one("SELECT id, text FROM messages WHERE issue_id = ? AND json_extract(meta_json, '$.kind') = 'steer' AND json_extract(meta_json, '$.to') = ? ORDER BY id DESC LIMIT 1", target.issue_id, target.id);
  if (last?.text !== text) return false;
  const item = hub.store.one("SELECT run_id FROM inbox WHERE assignment_id = ? AND (json_extract(body_json, '$.steer') = ? OR (kind = 'message' AND json_extract(body_json, '$.messageId') = ?))", target.id, last.id, last.id);
  if (item.run_id === null) return true;
  const run = hub.store.one('SELECT * FROM runs WHERE assignment_id = ? ORDER BY id DESC LIMIT 1', target.id);
  return run.id === item.run_id && !run.stall;
}

export function steer(hub, assignmentId, { text } = {}) {
  const body = typeof text === 'string' ? text.trim() : '';
  if (!body) throw new RuleError('어떻게 하면 좋을지 적어 주세요');
  return hub.store.tx(() => {
    const target = hub.store.get('assignments', assignmentId);
    if (!target) throw new RuleError('없는 배정입니다');
    if (cloudOf(hub, target.issue_id)) throw new RuleError('클로드 코드 웹에서 도는 일입니다. 아래 대화에 적어 보내 주세요');
    // 사본에서 한 일을 합치는 중이면 이미 보고를 마친 것이다. 다시 일하지 않으므로 받아도 전할 곳이 없다
    const landing = target.role === 'lead' && target.status === 'queued' && copyOf(hub, target)?.stage === 'merging';
    if (!isActive(target) || landing) throw new RuleError('이미 끝난 일이라 방향을 보낼 수 없습니다. 더 할 말은 아래 대화에 적어 보내 주세요');
    if (sentAlready(hub, target, body)) return;
    const meta = { kind: 'steer', to: target.id };
    if (target.role === 'owner') deliverMessage(hub, target.issue_id, body, meta);
    else {
      // answers 가 있는 말은 오너에게 새로 시킨 일로 치지 않는다: 검증을 또 돌리거나(verify.js), 떼어 내거나(issues.js), 다른 문제를 다룰 근거로 쓰지(foreign.js) 않는다
      const messageId = hub.store.insert('messages', { issue_id: target.issue_id, sender: 'user', text: body, meta: { ...meta, answers: [] }, created_at: hub.now() });
      hub.store.insert('messages', { issue_id: target.issue_id, sender: 'system', text: `위의 말을 '${labelsOf(hub, target.issue_id).get(target.id)}' 의 일(#${target.id})에 전했습니다. 하던 대화에서 이어서 합니다.`, meta: { kind: 'steer-sent', to: target.id, messageId }, created_at: hub.now() });
      hub.store.update('issues', target.issue_id, { updated_at: hub.now(), held_at: null });
      // 배정에 새 지시가 붙은 것이라 edited 로 전한다. 그래야 막혔던 명령도 처음부터 다시 센다(repeats.js 의 ORDERS)
      post(hub, target.id, 'edited', { steer: messageId });
      for (const id of ancestorIds(hub, target)) post(hub, id, 'steered', { id: target.id, messageId });
    }
    // 끊긴 턴이 물어 둔 위험 명령은 거둔다. 남겨 두면 답할 때까지 보고가 막힌다
    withdraw(hub, target.id, ['danger']);
    cutTurn(hub, hub.store.get('assignments', target.id));
    hub.touch(target.issue_id);
    hub.store.after(() => hub.tick());
  });
}

// ── 중단 ──
// cancelled_by 는 누가 멈췄는지다. user 와 owner 는 직접 멈춘 것, parent 와 above 는 저마다 그 위와 함께 멈춘 것이다.
// order 는 사용자가 시켜서 다른 문제의 오너가 멈춘 것이다. 이 문제의 오너에게는 사용자가 멈춘 것과 똑같이 알리고 막는다
export const runningRuns = (hub, ids) => ids.flatMap((id) => hub.store.all("SELECT * FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running')", id));
const runsUnder = (hub, id) => runningRuns(hub, [id, ...descendantsOf(hub, id).map((item) => item.id)]);

// 오너가 멈춘 배정 가운데 아직 꺼지는 중인 것이 있는가. 바뀐 파일이 정해지기 전이라 오너의 보고를 내보내지 않고 기다린다
export const isStopping = (hub, assignmentId) => childrenOf(hub, assignmentId).some((item) => item.role === 'lead' && item.cancelled_by === 'owner' && runsUnder(hub, item.id).length > 0);

// 사용자의 지시로 다른 문제의 오너가 이 배정을 멈춘 마지막 기록. 담당이 이미 실패해 작업자만 멈췄으면 그 번호가 workers 에 있다(orders.js 의 announce)
// issueId 로 멈추라고 시킨 문제를 주면 그 대화에 남은 기록을 찾는다
export const stopNote = (hub, target, issueId = target.issue_id) => hub.store.one("SELECT * FROM messages WHERE issue_id = ? AND sender = 'system' AND json_extract(meta_json, '$.kind') = 'order' AND json_extract(meta_json, '$.what') = 'stop' AND json_extract(meta_json, '$.target') = ? ORDER BY id DESC LIMIT 1", issueId, target.id);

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

// 다시 시도할 수 없는 까닭. 할 수 있으면 null 이다. 화면에 주는 canRetry(view.js)도 이것으로 정해 단추와 거절이 어긋나지 않는다. stopped 는 retry 의 것과 같다
export function whyNoRetry(hub, target, stopped = false) {
  if (target?.status !== 'failed' && !(stopped && target?.status === 'cancelled')) return '실패한 배정만 다시 시도할 수 있습니다';
  if (cloudOf(hub, target.issue_id)) return '클로드 코드 웹으로 보낸 일은 여기서 다시 시도할 수 없습니다';
  // 끝난 문제의 배정은 시작하지 않으므로(schedule.js) 받아 주면 대기에 묶인다
  if (hub.store.get('issues', target.issue_id).status !== 'open') return '끝난 문제의 일은 다시 시도할 수 없습니다. 문제를 다시 연 뒤에 하세요';
  // 검증자가 실패하면 허브가 검증 없이 보고를 이미 내보냈다(verify.js 의 skipVerifier)
  if (target.role === 'verifier') return '검증 없이 결과가 이미 나갔습니다. 검증이 필요하면 오너에게 말해 주세요';
  const absent = whyAbsent(hub, target.agent_id);
  if (absent) return absent;
  const parent = target.parent_id && hub.store.get('assignments', target.parent_id);
  return parent && parent.role !== 'owner' && !isActive(parent) ? `위의 배정 #${parent.id} 이 끝났습니다. 그쪽을 다시 시도하세요` : null;
}

// ── 다시 시도 ── 멈춘 대화를 잇는다. 모델은 지금 고른 것으로 다시 정한다
// 멈춘 배정은 stopped 를 줄 때만 된다. 오너가 다시 실행할 때와 사용자가 멈춤 알림에서 누를 때뿐이고, 해도 되는지는 orders.js(checkRevive, rerunStopped)가 먼저 본다
// moved 는 사용자가 이 배정만 옮긴 모델이다(switchModel)
export function retry(hub, assignmentId, { by = 'user', reason = null, stopped = by === 'owner', moved = null } = {}) {
  return hub.store.tx(() => {
    const target = hub.store.get('assignments', assignmentId);
    const refused = whyNoRetry(hub, target, stopped);
    if (refused) throw new RuleError(refused);
    const parent = target.parent_id && hub.store.get('assignments', target.parent_id);
    const issue = hub.store.get('issues', target.issue_id);
    const pick = moved ?? movedPick(hub, issue, target);
    if (moved) postResume(hub, target.id, { why: 'switch' });
    else if (stopped) postResume(hub, target.id, by === 'owner' ? { why: 'rerun', reason } : { why: 'retry', reason, by });
    else if (!pending(hub, target.id).some((item) => item.kind === 'resume')) post(hub, target.id, 'resume', { why: 'retry' });
    move(hub, target.id, 'queued', { errors: 0, error_key: null, nudges: 0, reason: null, cancelled_by: null, provider: pick?.provider ?? null, model: pick?.model ?? null, effort: pick?.effort ?? null });
    // 같은 실패를 알리는 카드가 남아 있으면 거둔다. 위는 이제 답이 아니라 하위 결과를 기다린다
    for (const card of parent ? pendingOf(hub, parent.id) : []) if (card.kind === 'failure' && card.body.failedId === target.id) hub.store.update('approvals', card.id, { status: 'withdrawn', decided_at: hub.now() });
    if (parent?.status === 'waiting_answer' && !pendingOf(hub, parent.id).length && !askedBy(hub, parent.id).length) move(hub, parent.id, 'waiting_children');
    hub.store.after(() => hub.tick());
  });
}

// ── 다른 모델로 이어 가기 ── 기다리거나 실패한 배정을 사용자가 고른 모델로 옮긴다. 허브가 스스로 부르는 곳은 없다.
// 같은 회사면 대화를 잇고, 다른 회사면 새 대화가 앞의 기록을 이어받는다(runs.js 의 sessionFor, prompt.js 의 handoverText). 사본(copy_id)은 건드리지 않아 고친 것이 남는다
const pickOf = (hub, choice) => { const { provider, model } = hub.models.find(choice.id); return { provider, model, effort: choice.effort ?? null }; };
const keyOf = (pick) => (pick ? [pick.provider, pick.model, pick.effort].join('/') : null);

// 다시 실행할 때 쓸 모델. 옮긴 뒤로 설정에서 고른 모델이 그대로면 옮긴 모델을 지킨다. 그 뒤에 설정을 바꿨으면 나중에 고른 것을 따른다
function movedPick(hub, issue, target) {
  const pick = modelFor(hub, issue, target);
  const last = hub.store.all("SELECT * FROM messages WHERE issue_id = ? AND sender = 'system' AND json_extract(meta_json, '$.kind') = 'switched' ORDER BY id DESC", issue.id).find(({ meta }) => target.id in meta.before)?.meta;
  return last && last.before[target.id] === keyOf(pick) && hub.models.find(last.model.id) ? pickOf(hub, last.model) : pick;
}

// 지금 이 배정을 기다리게 한 까닭. 시험할 차례가 됐지만 아직 시작하지 못한 것도 기다리는 것이다
const waitKind = (hub, item) => waitOf(hub, item)?.kind
  ?? (item.probe && ['queued', 'returned'].includes(item.status) ? hub.store.one('SELECT kind FROM limits WHERE active = 1 AND probe_id = ?', item.id)?.kind : null) ?? null;

// 옮길 수 없는 까닭. 옮길 수 있으면 null
function cannotSwitch(hub, item) {
  const issue = hub.store.get('issues', item.issue_id);
  if (issue.status !== 'open') return '이미 끝난 문제의 일입니다. 이어서 하려면 대화에 말을 보내 주세요';
  if (cloudOf(hub, issue.id)) return '클로드 코드 웹에서 도는 일이라 여기서 모델을 바꿀 수 없습니다';
  if (item.status === 'cancelled') return '멈춘 일이라 모델을 바꿔도 다시 시작하지 않습니다. 이어서 하려면 대화에 말을 보내 주세요';
  if (item.status === 'failed') {
    if (item.role === 'verifier') return '검증은 이미 건너뛰었습니다';
    if (haltOf(hub, rootOf(hub, issue.id))) return '멈춘 문제의 일입니다. 이어서 하려면 대화에 말을 보내 주세요';
    const parent = item.parent_id && hub.store.get('assignments', item.parent_id);
    return parent && parent.role !== 'owner' && !isActive(parent) ? `이 일을 나눠 준 #${parent.id} 이 끝났습니다. 그쪽을 먼저 옮겨 주세요` : null;
  }
  const kind = waitKind(hub, item);
  if (kind === 'network') return '인터넷이 끊겨 기다리는 일입니다. 다른 AI 도 인터넷이 있어야 하니 연결을 확인해 주세요';
  if (kind) return null;
  if (item.status === 'running' && item.probe) return '지금 다시 해 보는 중입니다. 결과가 나온 뒤에 옮길 수 있습니다';
  return `기다리거나 실패한 일만 옮길 수 있습니다(지금: ${LABEL[item.status]})`;
}
export const canSwitch = (hub, item) => cannotSwitch(hub, item) === null;

// 하나라도 옮길 수 없으면 아무것도 바꾸지 않는다
export function switchModel(hub, issueId, { model, assignmentIds } = {}) {
  if (!model?.id) throw new RuleError('이어서 할 모델을 골라 주세요');
  if (!Array.isArray(assignmentIds) || !assignmentIds.length || !assignmentIds.every(Number.isInteger)) throw new RuleError('옮길 일을 골라 주세요');
  const choice = hub.models.check(model, 'lead');
  const pick = pickOf(hub, choice);
  return hub.store.tx(() => {
    const issue = hub.store.get('issues', issueId);
    const names = labelsOf(hub, issueId);
    const list = [...new Set(assignmentIds)].map((id) => {
      const item = hub.store.get('assignments', id);
      if (item?.issue_id !== issueId) throw new RuleError(`#${id} 은 이 문제의 일이 아닙니다. 아무것도 바꾸지 않았습니다`);
      const setting = modelFor(hub, issue, item);
      const now = item.provider ? item : setting;
      const why = cannotSwitch(hub, item) ?? (item.status !== 'failed' && now?.provider === pick.provider && now.model === pick.model ? '이미 그 모델로 기다리고 있습니다. 다른 모델을 골라 주세요' : null);
      if (why) throw new RuleError(`'${names.get(id)}' 의 일(#${id})을 옮길 수 없습니다: ${why}. 아무것도 바꾸지 않았습니다`);
      return { item, setting, apart: Boolean(item.started_at && item.provider && item.provider !== pick.provider) };
    });
    for (const { item } of list) {
      // 오너는 이번 문제에 고른 모델을 턴마다 따르므로(schedule.js) 거기에도 적는다
      if (item.role === 'owner') hub.store.update('issues', issueId, { models: { ...hub.store.get('issues', issueId).models, owner: choice } });
      leaveProbe(hub, item.id);
      if (item.status === 'failed') { retry(hub, item.id, { moved: pick }); continue; }
      const patch = { ...pick, hold: null, hold_ref: null, not_before: null, probe: 0, limit_at: null, errors: 0, error_key: null };
      if (item.status === 'waiting_limit' || pending(hub, item.id).some((entry) => entry.kind === 'resume')) postResume(hub, item.id, { why: 'switch' });
      if (item.status === 'waiting_limit') move(hub, item.id, 'queued', patch);
      else hub.store.update('assignments', item.id, { ...patch, updated_at: hub.now() });
    }
    const who = list.map(({ item }) => `'${names.get(item.id)}' 의 일(#${item.id})`).join(', ');
    hub.store.insert('messages', {
      issue_id: issueId, sender: 'system', text: `사용자가 ${who}을 ${hub.models.label(hub.models.find(choice.id))} 모델로 옮겨 이어서 합니다.${list.some(({ apart }) => apart) ? ' 다른 회사의 AI 라 새 대화로 시작하고, 지금까지 한 일과 고친 파일을 이어받습니다.' : ''}`,
      meta: { kind: 'switched', model: choice, before: Object.fromEntries(list.map(({ item, setting }) => [item.id, keyOf(setting)])) }, created_at: hub.now(),
    });
    hub.touch(issueId);
    hub.store.after(() => hub.tick());
    return { switched: list.length };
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
