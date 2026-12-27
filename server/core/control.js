// 사용자가 화면에서 하는 일: 프로젝트 등록, 요청, 말 보내기, 중단, 다시 시도, 완료.
import fs from 'node:fs';
import path from 'node:path';
import { RuleError, descendantsOf, isActive, move, rootOf } from './states.js';
import { pending, post, wake } from './inbox.js';
import { pendingOf, withdraw } from './approvals.js';
import { attach, deliverMessage } from './issues.js';
import { modelFor, rolesReady } from './models.js';
import { answerFromUser, askedBy, askedToUser } from './questions.js';
import { parseAnswers } from '../shared/answers.js';
import { normalizePaths } from './paths.js';
import { profileOf, renameProfiles } from './memory.js';
import { skipVerifier, verificationOf } from './verify.js';

export function addProject(hub, { name, path: folder, consent }) {
  const root = path.resolve(String(folder ?? ''));
  if (!folder || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new RuleError(`폴더가 없습니다: ${folder ?? ''}`);
  // 대상 폴더의 훅과 MCP 는 확인 없이 실행되므로 동의가 먼저다(7장)
  if (consent !== true) throw new RuleError('이 폴더에 있는 훅과 MCP 설정이 확인 없이 실행됩니다. 동의해야 등록할 수 있습니다');
  if (hub.store.one('SELECT id FROM projects WHERE path = ?', root)) throw new RuleError('이미 등록한 폴더입니다');
  return hub.store.insert('projects', { name: String(name || path.basename(root)).trim(), path: root, consent_at: hub.now(), created_at: hub.now() });
}

export function addAgent(hub, projectId, { name, area, paths = [], model = null }) {
  const project = hub.store.get('projects', projectId);
  const id = hub.store.insert('agents', { project_id: projectId, name: name.trim(), area, paths: normalizePaths(paths, project.path), model: model && hub.models.check(model, 'lead'), created_at: hub.now() });
  profileOf(hub, hub.store.get('agents', id));
  return id;
}

// 다른 PC 로 data/ 를 옮겼을 때 폴더만 다시 지정한다
export function setProject(hub, id, { name, path: folder, consent }) {
  const root = folder === undefined ? undefined : path.resolve(String(folder));
  if (root !== undefined) {
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new RuleError(`폴더가 없습니다: ${folder}`);
    if (consent !== true) throw new RuleError('이 폴더의 훅과 MCP 설정을 함께 켜는 데 동의해 주세요');
    if (hub.store.one('SELECT id FROM projects WHERE path = ? AND id <> ?', root, id)) throw new RuleError('이미 등록한 폴더입니다');
  }
  if (name !== undefined && !String(name).trim()) throw new RuleError('이름을 적어 주세요');
  hub.store.tx(() => {
    hub.store.update('projects', id, { name: name && String(name).trim(), path: root, ...(root && { consent_at: hub.now() }) });
    if (name) renameProfiles(hub, id, String(name).trim());
  });
  hub.touch(null);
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

export function createIssue(hub, { projectId, text, models = null, files = [] }) {
  if (!rolesReady(hub)) throw new RuleError('먼저 역할별 모델을 골라 주세요');
  if (!hub.store.get('projects', projectId)) throw new RuleError('프로젝트를 골라 주세요');
  const request = textOrFiles(text, files, '요청이 비어 있습니다');
  const chosen = checkModels(hub, models);
  return hub.store.tx(() => {
    const now = hub.now();
    const issueId = hub.store.insert('issues', { project_id: projectId, title: request.split('\n')[0].slice(0, 40), request, models: chosen, created_at: now, updated_at: now });
    const rootId = hub.store.insert('assignments', { issue_id: issueId, role: 'owner', name: '오너', goal: '요청을 처리해 보고한다', read_only: 1, ready_at: now, created_at: now, updated_at: now });
    const messageId = hub.store.insert('messages', { issue_id: issueId, sender: 'user', text: request, created_at: now });
    attach(hub, issueId, messageId, files);
    post(hub, rootId, 'message', { messageId });
    hub.touch(issueId);
    hub.store.after(() => hub.tick());
    return issueId;
  });
}

// 기다리는 질문에 번호로 답한 글이면 답으로 받고, 아니면 오너에게 그대로 전한다
export function sendMessage(hub, issueId, { text, files = [] }) {
  const body = textOrFiles(text, files, '보낼 말이 비어 있습니다');
  const answers = files.length ? null : parseAnswers(body, askedToUser(hub, issueId));
  if (answers) return { answered: answerFromUser(hub, issueId, answers) };
  return hub.store.tx(() => { const id = deliverMessage(hub, issueId, body, null, files); hub.store.after(() => hub.tick()); return { id }; });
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
const runningRuns = (hub, ids) => ids.flatMap((id) => hub.store.all("SELECT * FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running')", id));

// 멈춘 배정의 실행이 모두 끝나 바뀐 파일이 정해지면 위에 한 번 알린다
export function announceStop(hub, assignmentId) {
  let top = hub.store.get('assignments', assignmentId);
  while (top && top.cancelled_by !== 'user') top = top.parent_id ? hub.store.get('assignments', top.parent_id) : null;
  if (!top?.parent_id) return;
  if (runningRuns(hub, [top.id, ...descendantsOf(hub, top.id).map((item) => item.id)]).length) return;
  if (hub.store.one("SELECT id FROM inbox WHERE assignment_id = ? AND kind = 'cancelled' AND json_extract(body_json, '$.id') = ?", top.parent_id, top.id)) return;
  if (top.role === 'verifier') { if (verificationOf(hub, top.id).status === 'running') skipVerifier(hub, top, '사용자가 검증을 멈춤'); return; }
  post(hub, top.parent_id, 'cancelled', { id: top.id, reason: top.reason });
  wake(hub, top.parent_id);
}

export function stop(hub, assignmentId) {
  return hub.store.tx(() => {
    const top = hub.store.get('assignments', assignmentId);
    if (!top) throw new RuleError('없는 배정입니다');
    if (!isActive(top) && !descendantsOf(hub, top.id).some(isActive)) throw new RuleError('이미 끝난 배정입니다');
    const targets = [top, ...descendantsOf(hub, top.id)].filter(isActive);
    for (const target of targets) {
      withdraw(hub, target.id);
      hub.store.run("UPDATE questions SET status = 'withdrawn' WHERE from_id = ? AND status = 'open' AND kind = 'question'", target.id);
      move(hub, target.id, 'cancelled', { reason: '사용자가 멈춤', cancelled_by: target.id === top.id ? 'user' : 'parent' });
    }
    if (!top.parent_id) hub.store.insert('messages', { issue_id: top.issue_id, sender: 'system', text: '사용자가 멈췄습니다. 말을 보내면 이어서 합니다.', meta: { kind: 'stopped' }, created_at: hub.now() });
    const runs = runningRuns(hub, targets.map((target) => target.id));
    hub.store.after(() => { for (const run of runs) hub.runner.stop(run); hub.tick(); });
    announceStop(hub, top.id);
    return targets.length;
  });
}
export const stopIssue = (hub, issueId) => stop(hub, rootOf(hub, issueId).id);

// ── 다시 시도 ── 멈춘 대화를 잇는다. 모델은 지금 고른 것으로 다시 정한다
export function retry(hub, assignmentId) {
  return hub.store.tx(() => {
    const target = hub.store.get('assignments', assignmentId);
    if (target?.status !== 'failed') throw new RuleError('실패한 배정만 다시 시도할 수 있습니다');
    const parent = target.parent_id && hub.store.get('assignments', target.parent_id);
    if (parent && parent.role !== 'owner' && !isActive(parent)) throw new RuleError(`위의 배정 #${parent.id} 이 끝났습니다. 그쪽을 다시 시도하세요`);
    const issue = hub.store.get('issues', target.issue_id);
    const pick = modelFor(hub, issue, target);
    if (!pending(hub, target.id).some((item) => item.kind === 'resume')) post(hub, target.id, 'resume', { why: 'retry' });
    move(hub, target.id, 'queued', { errors: 0, error_key: null, nudges: 0, reason: null, provider: pick?.provider ?? null, model: pick?.model ?? null, effort: pick?.effort ?? null });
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
    const busy = descendantsOf(hub, root.id).filter(isActive);
    if (busy.length || ['queued', 'running', 'waiting_limit'].includes(root.status)) throw new RuleError('아직 진행 중입니다. 끝난 뒤에 완료하거나 먼저 중단하세요');
    if (root.status === 'reported') move(hub, root.id, 'accepted');
    else if (isActive(root)) { withdraw(hub, root.id); move(hub, root.id, 'cancelled', { reason: '사용자가 완료함', cancelled_by: 'complete' }); }
    hub.store.run("UPDATE questions SET status = 'withdrawn' WHERE issue_id = ? AND status = 'open' AND kind = 'question'", issueId);
    hub.store.update('issues', issueId, { status: 'done', closed_at: hub.now(), updated_at: hub.now(), held_at: null });
    hub.touch(issueId);
  });
}
export function undoComplete(hub, issueId) {
  return hub.store.tx(() => {
    const root = rootOf(hub, issueId);
    if (hub.store.get('issues', issueId).status !== 'done') throw new RuleError('완료한 문제가 아닙니다');
    hub.store.update('issues', issueId, { status: 'open', closed_at: null, updated_at: hub.now() });
    if (root.status === 'accepted') move(hub, root.id, 'reported');
    hub.touch(issueId);
  });
}
