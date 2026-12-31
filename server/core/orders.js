// 오너가 자기 문제의 배정을 멈추고, 고치고, 다시 실행시킨다. 사용자에게 묻지 않는 대신 무엇을 왜 했는지 대화에 한 줄씩 남긴다.
// 사용자가 시켰으면 다른 문제의 배정도 된다. 그때는 from({ issue: 시킨 말을 받은 문제, said: 시킨 말, word: 오너가 댄 번호 })이 온다. 시켰는지는 foreign.js 가 본다.
// 고친 내용이 규칙·경로·계획에 맞는지는 도구 쪽(mcp/handlers.js)이 새로 맡길 때와 똑같이 본다.
import { LABEL, RuleError, descendantsOf, isActive, labelsOf, move, rootOf } from './states.js';
import { pending, post } from './inbox.js';
import { startedPlans, withdraw } from './approvals.js';
import { isAfter, saidOf, wholeStop } from './after.js';
import { announceOrphans, cutTurn, retry, runningRuns, stop, stopNote } from './control.js';
import { lockedByChildren, outsideOf } from './paths.js';
import { STAYED } from './issues.js';
import { rerunOf } from './foreign.js';
import { checkPresent } from './memory.js';

export const cut = (text, size) => { const flat = String(text).replace(/\s+/g, ' ').trim(); return flat.length > size ? `${flat.slice(0, size)}…` : flat; };

// 대화에 남기는 한 줄
export function tellUser(hub, issueId, text, why, meta = {}) {
  hub.store.insert('messages', { issue_id: issueId, sender: 'system', text: `${text} · 까닭: ${cut(why, 200)}`, meta: { kind: 'order', ...meta }, created_at: hub.now() });
  hub.touch(issueId);
}
const nameOf = (hub, target) => `'${labelsOf(hub, target.issue_id).get(target.id)}' 의 일(#${target.id})`;

const issueName = (issue) => `문제 #${issue.id} '${cut(issue.title, 40)}'`;

// 한 일을 대화에 남긴다. 다른 문제의 배정이면 두 문제의 대화에 남기고 그 문제의 오너에게도 전한다. 모르면 같은 일을 또 맡기거나 옛 목표로 보고를 살핀다
function announce(hub, target, { what, did, name, goal, why, from, workers = null }) {
  const line = `${name}을 ${did}: ${cut(goal, 80)}`;
  if (!from) { tellUser(hub, target.issue_id, `오너가 ${line}`, why); return; }
  const home = hub.store.get('issues', target.issue_id);
  const root = rootOf(hub, home.id);
  tellUser(hub, home.id, `사용자의 지시로 ${issueName(from.issue)}의 오너가 ${line}`, why, { what, target: target.id, from: from.issue.id, word: from.word, ...(workers && { workers }) });
  tellUser(hub, from.issue.id, `사용자의 지시로 오너가 ${issueName(home)}에 있는 ${line}`, why, { what, target: target.id, word: from.word });
  // 멈춘 담당의 소식은 실행이 다 꺼진 뒤 바뀐 파일과 함께 간다(control.js 의 announceStop). 이미 실패한 담당이면 멈춘 작업자들의 소식이 그렇게 간다. 꺼질 실행이 없으면 지금 보낸다
  if (workers) announceOrphans(hub, target);
  else if (what !== 'stop' || target.parent_id !== root.id) post(hub, root.id, 'outside', { id: target.id, what, why, from: from.issue.id });
  if (what === 'rerun') reviveOwner(hub, root);
}
// 통째로 멈춘 문제의 오너는 하위가 보고해도 깨어나지 않으므로 함께 다시 일하게 한다
const reviveOwner = (hub, root) => { if (root.status === 'cancelled') move(hub, root.id, 'queued'); };

// 사용자의 마지막 말. 오너에게 전해진 것만 센다. 오너가 읽기 전에는 '하지 마' 인지 '다시 해' 인지 모른다.
// 전해진 번호를 먼저 모아 한 번만 훑는다. 말마다 우편함을 뒤지면 말이 많은 문제에서 허브 전체가 멈칫한다
const got = (kind, key) => `SELECT json_extract(body_json, '$.${key}') FROM inbox WHERE assignment_id = :root AND run_id IS NOT NULL AND kind = '${kind}'`;
const LAST_WORD = `SELECT * FROM messages m WHERE issue_id = :issue AND sender = 'user' AND json_extract(meta_json, '$.approvalId') IS NULL AND ${STAYED}
  AND (id IN (${got('message', 'messageId')}) OR EXISTS (SELECT 1 FROM json_each(m.meta_json, '$.answers') a WHERE a.value IN (${got('answer', 'questionId')})))
  ORDER BY coalesce(json_extract(meta_json, '$.said'), id) DESC LIMIT 1`;
// 이 문제에서 멈춤과 말의 앞뒤를 가릴 것. 배정이 여럿이어도 한 번만 찾는다
const lookBack = (hub, issueId) => ({ halt: wholeStop(hub, issueId), word: hub.store.one(LAST_WORD, { root: rootOf(hub, issueId).id, issue: issueId }) });
// 사용자가 이 배정만 골라 멈췄는가. 아니면 위나 문제와 함께 멈춘 것이다
export const stoppedAlone = (target) => ['user', 'order'].includes(target.cancelled_by);

// 사용자가 멈췄고 그 뒤로 새로 말하지 않은 배정인가. 사용자가 시켜서 다른 문제의 오너가 멈춘 것도 같다. 다른 문제에서 시켰으면(from) 그 말도 새로 한 말이다.
// 실패했거나 오너가 멈췄거나 보고해 둔 것도 그 뒤에 문제를 통째로 멈췄으면 함께 멈춘 것이다
export function heldByUser(hub, target, from = null, { halt, word } = lookBack(hub, target.issue_id)) {
  const words = [word, from?.said].filter(Boolean);
  if (halt && isAfter(halt, target)) return !words.some((item) => saidOf(item) > halt.id);
  if (!stoppedAlone(target) && target.cancelled_by !== 'parent') return false;
  // 멈추라고 시킨 그 문제는 같은 말로 다시 실행할 수 있다("멈췄다가 이것이 끝나면 다시 돌려")
  if (from && target.cancelled_by === 'order' && stopNote(hub, target)?.meta.from === from.issue.id) return false;
  return !words.some((item) => isAfter(item, target));
}
// 함께 멈춘 작업자는 담당을 되살리면 다시 나누므로 담당만 센다
export function stoppedByUser(hub, issueId, from = null) {
  const seen = lookBack(hub, issueId);
  return hub.store.all("SELECT * FROM assignments WHERE issue_id = ? AND status IN ('cancelled', 'failed', 'reported') AND (role = 'lead' OR (role = 'worker' AND cancelled_by IN ('user', 'order')))", issueId).filter((item) => heldByUser(hub, item, from, seen));
}

// 끝난 배정을 다시 실행시켜도 되는가. 실패했거나, 오너가 멈췄거나, 사용자가 멈춘 뒤 새로 말했을 때만 된다
export function checkRevive(hub, target, from = null) {
  if (!['failed', 'cancelled'].includes(target.status)) throw new RuleError(`#${target.id} 은 '${LABEL[target.status]}' 상태입니다. 실패했거나 멈춘 배정만 다시 실행합니다`);
  checkPresent(hub, target.agent_id);
  if (target.role === 'worker' && ['parent', 'above'].includes(target.cancelled_by)) throw new RuleError(`#${target.id} 은 위의 배정 #${target.parent_id} 과 함께 멈춘 작업자입니다. 그쪽을 다시 실행하면 담당이 필요한 만큼 다시 나눕니다`);
  if (heldByUser(hub, target, from)) throw new RuleError(`#${target.id} 은 ${target.cancelled_by === 'order' ? '사용자가 시켜서' : '사용자가'} 멈춘 일입니다. 사용자가 새로 지시하기 전에는 고치거나 다시 실행할 수 없습니다`);
}

// 작업자의 일을 오너가 바꿨으면 그 일을 나눠 준 담당도 알아야 하고, 담당이 고치지 못하는 경로도 달라진다
function tellLead(hub, target, body) {
  const parent = hub.store.get('assignments', target.parent_id);
  if (parent.role !== 'lead' || !isActive(parent)) return;
  post(hub, parent.id, 'order', { id: target.id, ...body });
  const [running] = runningRuns(hub, [parent.id]);
  if (running) hub.store.after(() => hub.runner.deny(running.id, lockedByChildren(hub, parent.id)));
}

export function stopOrder(hub, target, why, from = null) {
  const by = from ? { by: 'order', reason: `사용자의 지시로 ${issueName(from.issue)}의 오너가 멈춤: ${cut(why, 200)}` } : { by: 'owner', reason: `오너가 멈춤: ${cut(why, 200)}` };
  const workers = isActive(target) ? null : descendantsOf(hub, target.id).filter(isActive).map((item) => item.id);
  const count = stop(hub, target.id, by);
  announce(hub, target, { what: 'stop', did: '멈췄습니다', name: nameOf(hub, target), goal: target.goal, why, from, workers });
  return count;
}

// 아직 전하지 않은 실패·멈춤 소식은 다시 실행하면 틀린 말이다
const dropNews = (hub, target) => hub.store.run("DELETE FROM inbox WHERE assignment_id = ? AND run_id IS NULL AND kind IN ('failed', 'cancelled', 'stopped') AND json_extract(body_json, '$.id') = ?", target.parent_id, target.id);

export function rerunOrder(hub, target, why, from = null) {
  dropNews(hub, target);
  withdraw(hub, target.id, ['danger']); // 실패하기 전에 물어 둔 것. 고칠 때와 같은 까닭으로 거둔다
  retry(hub, target.id, { by: 'owner', reason: why });
  tellLead(hub, target, { what: 'rerun', why });
  announce(hub, target, { what: 'rerun', did: '다시 실행시켰습니다', name: nameOf(hub, target), goal: target.goal, why, from });
}

// ── 사용자가 멈춤 알림의 단추로 다시 실행하기 ── 오너의 도구에서는 부르지 않는다. 할 수 있는지는 foreign.js 의 rerunOf 가 보고, 누른 때에 다시 본다
const PRESSED = '사용자가 멈춤 알림에서 다시 실행을 누름';
const RESUMED = '다른 문제의 지시로 멈췄던 일을 사용자가 다시 실행했다. 파일의 지금 상태를 먼저 확인한다. 함께 멈춘 작업자의 일은 되살아나지 않으니, 남았으면 다시 나누거나 직접 한다';
export function rerunStopped(hub, assignmentId, messageId) {
  return hub.store.tx(() => {
    const note = Number.isInteger(messageId) ? hub.store.get('messages', messageId) : null;
    const state = note?.meta?.target === assignmentId ? rerunOf(hub, note) : null;
    if (!state) throw new RuleError('이 배정을 멈춘 알림이 아닙니다. 화면을 새로 고친 뒤 다시 눌러 주세요');
    if (state.why) throw new RuleError(state.why);
    const { target } = state;
    const home = hub.store.get('issues', target.issue_id);
    const root = rootOf(hub, home.id);
    const from = stopNote(hub, target).meta.from; // 멈추라고 시킨 문제
    dropNews(hub, target);
    hub.store.run("DELETE FROM inbox WHERE assignment_id = ? AND run_id IS NULL AND kind = 'outside' AND json_extract(body_json, '$.what') = 'stop' AND json_extract(body_json, '$.id') = ?", root.id, target.id);
    retry(hub, target.id, { reason: RESUMED, stopped: true });
    tellLead(hub, target, { what: 'rerun', why: PRESSED, by: 'user' });
    post(hub, root.id, 'outside', { id: target.id, what: 'rerun', why: PRESSED, from, by: 'user' });
    const meta = { what: 'rerun', target: target.id, by: 'user' };
    const line = `${nameOf(hub, target)}을 다시 실행시켰습니다: ${cut(target.goal, 80)}`;
    tellUser(hub, home.id, `사용자가 ${line}`, PRESSED, { ...meta, from });
    tellUser(hub, from, `사용자가 ${issueName(home)}에 있는 ${line}`, PRESSED, meta);
    reviveOwner(hub, root);
  });
}

// 고친 경로가 이 배정에 적어 둔 계획을 벗어났으면, 그 경로를 담은 계획으로 바꿔 적는다(hub.js 의 createAssignments 와 같은 규칙)
function replan(hub, target, paths) {
  const given = hub.store.one("SELECT * FROM inbox WHERE assignment_id = ? AND kind = 'assign' ORDER BY id LIMIT 1", target.id);
  const plan = given?.body.planId && hub.store.get('approvals', given.body.planId);
  if (!plan || !outsideOf(plan.body.paths, paths).length) return;
  const next = startedPlans(hub, target.issue_id).find((item) => !outsideOf(item.body.paths, paths).length);
  if (next) hub.store.update('inbox', given.id, { body: { ...given.body, planId: next.id } });
}

const FIELD = { goal: '목표', rules: '규칙', context: '알아 둘 것', paths: '경로', readOnly: '조사인지', checks: '확인 방법' };

// 일하는 중이면 지금 실행을 멈추고, 다 꺼지면 같은 대화에서 고친 내용으로 잇는다(schedule.js 의 holdOf 가 기다린다)
export function editOrder(hub, target, item, { why, fields, from = null }) {
  const outside = descendantsOf(hub, target.id).filter((below) => isActive(below) && !below.read_only && outsideOf(item.paths, below.paths).length);
  if (outside.length) throw new RuleError(`아래 작업자가 고친 경로 밖을 맡고 있습니다: ${outside.map((below) => `#${below.id} ${below.name}(${below.paths.join(', ')})`).join(', ')}. 그 경로도 넣거나, 먼저 stop_assignment 로 그 작업자를 멈추세요`);
  hub.store.update('assignments', target.id, { goal: item.goal, rules: item.rules, context: item.context ?? null, paths: item.paths, read_only: item.readOnly, checks: item.checks, updated_at: hub.now() });
  replan(hub, target, item.paths);
  const names = fields.map((field) => FIELD[field]);
  // 배정 글을 아직 전하지 않았으면 고친 것이 그대로 나간다. 전했으면 바뀌었다고 따로 알린다
  const items = pending(hub, target.id);
  const old = items.find((entry) => entry.kind === 'edited' && !entry.body.steer); // steer 는 사용자가 보낸 방향이라 따로 전한다(control.js)
  if (old) hub.store.update('inbox', old.id, { body: { why, names: [...new Set([...old.body.names, ...names])] } });
  else if (!items.some((entry) => entry.kind === 'assign')) post(hub, target.id, 'edited', { why, names });
  // 앞의 내용으로 일하다 물어 둔 위험 명령은 거둔다. 남겨 두면 답할 때까지 새 내용의 보고가 막힌다. 고친 내용에도 필요하면 다시 묻는다
  withdraw(hub, target.id, ['danger']);
  cutTurn(hub, target);
  tellLead(hub, target, { what: 'edit', why });
  announce(hub, target, { what: 'edit', did: `고쳤습니다(${names.join(', ')})`, name: nameOf(hub, target), goal: item.goal, why, from });
  hub.touch(target.issue_id);
  hub.store.after(() => hub.tick());
}
