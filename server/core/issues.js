// 문제 만들기·찾기·합치기·떼어 내기(3-1). 같은 증상은 새 문제를 만들지 않고 기존 문제를 잇는다.
import { LABEL, RuleError, childrenOf, descendantsOf, isActive, move, rootOf } from './states.js';
import { post, wake } from './inbox.js';
import { haltOf, saidOf } from './after.js';
import { lastReport } from './evidence.js';
import { pendingOf, withdraw } from './approvals.js';
import { askedBy, liveRules } from './questions.js';
import { CLOUD_LABEL, cloudOf } from './cloud.js';
import { grams, likeness } from '../shared/words.js';

// 이 문제에 남은 사용자의 말. 떼어 낸 부분은 빠지고, 통째로 떼어 냈으면 빈 글이다
export const leftOf = (message) => message.meta?.left ?? message.text;
// 위와 같은 뜻의 SQL 조건: 통째로 떼어 낸 말은 이 문제에서 한 말로 치지 않는다
export const STAYED = "coalesce(json_extract(meta_json, '$.left'), '-') <> ''";

const wordsOf = (hub, issueId) => hub.store.all("SELECT * FROM messages WHERE issue_id = ? AND sender = 'user' ORDER BY id", issueId).filter((message) => !message.meta?.approvalId);
const filesOf = (hub, messageId) => hub.store.all('SELECT hash, name FROM attachments WHERE message_id = ? ORDER BY id', messageId);
// 이 문제의 말을 떼어 낸 적이 있는 문제들. 그쪽으로 되돌려 합치면 떼어 내기가 되풀이된다
const originsOf = (hub, issueId) => new Set(wordsOf(hub, issueId).flatMap((message) => message.meta?.splitFrom ?? []));

function searchIssues(hub, projectId, query, { exclude, limit = 5 }) {
  const wanted = grams(query);
  if (!wanted.size) return [];
  return hub.store.all("SELECT * FROM issues WHERE project_id = ? AND status <> 'merged'", projectId).filter((issue) => !exclude.has(issue.id)).map((issue) => {
    const own = [issue.title, issue.request, ...liveRules(issue).map((rule) => rule.text), ...issue.tried.map((item) => item.what)].join(' ');
    return { issue, score: likeness(wanted, own) };
  }).filter((item) => item.score >= 0.3).sort((a, b) => b.score - a.score || b.issue.updated_at - a.issue.updated_at).slice(0, limit);
}

// 사용자가 웹으로 보내기로 고른 말만 웹으로 간다. 그래서 다른 문제의 말을 웹에서 도는 문제로 옮기지 않는다(mergeInto)
function webNote(hub, issueId) {
  const cloud = cloudOf(hub, issueId);
  return cloud ? ` · 클로드 코드 웹에서 도는 일(${CLOUD_LABEL[cloud.state]}), sameAs 로 옮길 수 없음` : '';
}

const MAX_JOBS = 8;
const jobLine = (job) => `배정 #${job.id} ${job.name} · ${LABEL[job.status]} · ${job.goal.replace(/\s+/g, ' ').slice(0, 80)}`;
// 아직 다룰 수 있는 배정: 끝나지 않았거나, 실패했거나, 멈춘 것
function jobLines(hub, issue) {
  if (issue.status !== 'open') return '';
  const jobs = descendantsOf(hub, rootOf(hub, issue.id).id).filter((job) => job.role !== 'verifier' && (isActive(job) || ['failed', 'cancelled'].includes(job.status)));
  // 많으면 끝나지 않은 것부터 보인다
  const shown = [...jobs.filter(isActive), ...jobs.filter((job) => !isActive(job)).reverse()].slice(0, MAX_JOBS);
  return [...shown.map(jobLine), jobs.length > shown.length && `그 밖의 배정 ${jobs.length - shown.length}개`].filter(Boolean).map((line) => `\n  ${line}`).join('');
}

// 사용자가 '#81 멈춰' 처럼 번호로 부른 배정이나 문제. 같은 번호의 배정과 문제가 함께 있을 수 있다
function byNumber(hub, issue, query) {
  const numbers = [...new Set([...query.matchAll(/#(\d+)/g)].map((match) => Number(match[1])))].slice(0, 5);
  return numbers.flatMap((id) => {
    const job = hub.store.get('assignments', id);
    const home = job && hub.store.get('issues', job.issue_id);
    const named = hub.store.get('issues', id);
    return [
      job && job.role !== 'owner' && home.project_id === issue.project_id && `${jobLine(job)}\n  ${home.id === issue.id ? '이 문제' : `문제 #${home.id} ${home.title}${home.status === 'open' ? '' : ' · 끝난 문제'}`}의 배정`,
      named && named.id !== issue.id && named.project_id === issue.project_id && named.status !== 'merged' && `문제 #${id} ${named.title} · ${named.status === 'done' ? '완료함' : '진행 중'}${webNote(hub, named.id)}${jobLines(hub, named)}`,
    ].filter(Boolean);
  });
}

export function findIssues(hub, issue, query) {
  const numbered = byNumber(hub, issue, query);
  const head = numbered.length ? `[번호로 찾은 것]\n${numbered.join('\n')}\n\n` : '';
  const found = searchIssues(hub, issue.project_id, query, { exclude: originsOf(hub, issue.id).add(issue.id) });
  if (!found.length) return `${head}비슷한 문제가 없습니다. 이 문제로 계속하세요`;
  return `${head}${found.map(({ issue: item, score }) => {
    const report = lastReport(hub, rootOf(hub, item.id).id);
    return `#${item.id} ${item.title} · ${item.status === 'done' ? '완료함' : '진행 중'} · 비슷함 ${Math.round(score * 100)}%${webNote(hub, item.id)}\n  요청: ${item.request.slice(0, 120)}${report ? `\n  마지막 보고: ${report.summary.slice(0, 160)}` : ''}${jobLines(hub, item)}`;
  }).join('\n')}\n같은 증상을 다시 말했거나 그 결과를 고쳐 달라는 것이면 save_issue 의 sameAs 로 옮깁니다. 같은 파일이라도 새 기능이나 다른 증상이면 새 문제로 둡니다. 헷갈리면 ask_user 로 묻습니다`;
}

export function reopen(hub, issue) {
  if (issue.status === 'done') hub.store.update('issues', issue.id, { status: 'open', closed_at: null });
}

// 말에 붙인 파일. 내용은 이미 올라와 있고 여기서는 어느 말에 붙었는지만 적는다
export function attach(hub, issueId, messageId, files) {
  for (const file of files) {
    const info = hub.attachments.info(file.hash);
    if (!info) throw new RuleError(`올린 파일을 찾을 수 없습니다: ${file.name}`);
    hub.store.insert('attachments', { issue_id: issueId, message_id: messageId, hash: file.hash, name: String(file.name).slice(0, 200), mime: info.mime, size: info.size, created_at: hub.now() });
  }
}

// 새 문제와 오너 배정을 만든다. 부른 쪽의 트랜잭션 안에서 돈다
export function openIssue(hub, { projectId, request, title = request.split('\n')[0].slice(0, 40), models = null, files = [], meta = null }) {
  const now = hub.now();
  const issueId = hub.store.insert('issues', { project_id: projectId, title, request, models, created_at: now, updated_at: now });
  const rootId = hub.store.insert('assignments', { issue_id: issueId, role: 'owner', name: '오너', goal: '요청을 처리해 보고한다', read_only: 1, ready_at: now, created_at: now, updated_at: now });
  const messageId = hub.store.insert('messages', { issue_id: issueId, sender: 'user', text: request, meta, created_at: now });
  attach(hub, issueId, messageId, files);
  post(hub, rootId, 'message', { messageId });
  hub.touch(issueId);
  hub.store.after(() => hub.tick());
  return issueId;
}

// 사용자의 말을 대화에 남기고 오너에게 전한다. 오너가 일하는 중이면 턴이 끝난 뒤 전해진다(3-5)
export function deliverMessage(hub, issueId, text, meta = null, files = []) {
  const issue = hub.store.get('issues', issueId);
  reopen(hub, issue);
  const messageId = hub.store.insert('messages', { issue_id: issueId, sender: 'user', text, meta, created_at: hub.now() });
  attach(hub, issueId, messageId, files);
  hub.store.update('issues', issueId, { updated_at: hub.now(), held_at: null });
  const root = rootOf(hub, issueId);
  post(hub, root.id, 'message', { messageId });
  // 통째로 멈추기 전에 다른 문제에서 한 말을 옮겨 온 것이면 멈춘 채로 둔다. 다음에 말할 때 함께 전한다
  const halt = haltOf(hub, root);
  if (!halt || saidOf(hub.store.get('messages', messageId)) > halt.id) wake(hub, root.id);
  hub.touch(issueId);
  return messageId;
}

// 이 문제의 일을 지금 맡고 있는 문제. 합쳐진 문제면 합친 쪽을 끝까지 따라간다
export function homeOf(hub, issueId) {
  const issue = hub.store.get('issues', issueId);
  return issue.status === 'merged' ? homeOf(hub, issue.merged_into) : issueId;
}

export function mergeInto(hub, { issue, root, targetId }) {
  const target = hub.store.get('issues', targetId);
  if (!target || target.project_id !== issue.project_id || target.id === issue.id || target.status === 'merged') throw new RuleError(`#${targetId} 로 옮길 수 없습니다`);
  if (cloudOf(hub, target.id)) throw new RuleError(`#${target.id} 은 클로드 코드 웹에서 도는 일이라 옮길 수 없습니다. 이 문제로 계속하세요. 그쪽에서 이어야 할 일이면 사용자에게 #${target.id} 의 대화에 직접 말해 달라고 하세요`);
  if (childrenOf(hub, root.id).length) throw new RuleError('이미 배정을 시작한 문제는 옮길 수 없습니다');
  if (originsOf(hub, issue.id).has(target.id)) throw new RuleError(`#${target.id} 에서 상관없는 일이라 떼어 낸 말이라 되돌려 옮길 수 없습니다. 이 문제로 계속하세요`);
  // 다른 문제로 떼어 낸 말은 그쪽이 맡았으므로 남은 말만 옮긴다
  for (const message of wordsOf(hub, issue.id).filter(leftOf)) {
    const { left, splitTo, ...meta } = message.meta ?? {};
    deliverMessage(hub, target.id, leftOf(message), { ...meta, fromIssue: issue.id, said: saidOf(message) }, filesOf(hub, message.id));
  }
  const halted = haltOf(hub, rootOf(hub, target.id)) ? ' 멈춘 문제라 아직 시작하지 않았습니다. 말을 보내면 이어서 합니다.' : '';
  hub.store.insert('messages', { issue_id: target.id, sender: 'system', text: `같은 문제라 새 요청 #${issue.id} 을 여기로 옮겼습니다.${halted}`, meta: { kind: 'merged-in', from: issue.id }, created_at: hub.now() });
  hub.store.insert('messages', { issue_id: issue.id, sender: 'system', text: `기존 문제 #${target.id} '${target.title}' 과 같아 그쪽으로 옮겼습니다.`, meta: { kind: 'merged', into: target.id }, created_at: hub.now() });
  withdraw(hub, root.id);
  // 이 문제의 오너는 다시 깨어나지 않으므로 물어 둔 것에 답해도 전할 곳이 없다
  hub.store.run("UPDATE questions SET status = 'withdrawn' WHERE issue_id = ? AND status = 'open' AND kind = 'question'", issue.id);
  hub.store.update('issues', issue.id, { status: 'merged', merged_into: target.id, closed_at: hub.now() });
  move(hub, root.id, 'cancelled', { reason: `#${target.id} 로 옮김`, cancelled_by: 'merge' });
  return `#${target.id} 로 옮겼습니다. 그쪽 대화에서 이어집니다. 아무것도 더 하지 말고 턴을 끝내세요`;
}

// 오너가 받았고 아직 보고로 답하지 않은 사용자의 말. 이미 처리한 말을 떼어 내면 같은 일을 두 번 한다
function openWord(hub, issue, root, tag) {
  const id = Number(/^M?(\d+)$/i.exec(tag.trim())?.[1]);
  const message = wordsOf(hub, issue.id).find((item) => item.id === id && !item.meta?.answers);
  const got = message && hub.store.one("SELECT max(run_id) AS id FROM inbox WHERE assignment_id = ? AND kind = 'message' AND json_extract(body_json, '$.messageId') = ?", root.id, id).id;
  if (!got) throw new RuleError(`${tag} 은 떼어 낼 수 있는 사용자의 말이 아닙니다. [사용자 · M12] 처럼 말 앞에 적힌 번호를 쓰세요`);
  if (!leftOf(message)) throw new RuleError(`${tag} 은 이미 #${message.meta.splitTo.join(', #')} 로 떼어 냈습니다`);
  if ((lastReport(hub, root.id)?.run_id ?? 0) >= got) throw new RuleError(`${tag} 은 이미 보고로 답한 말입니다. 새로 할 일이 아니면 떼어 내지 마세요`);
  return message;
}

// 띄어쓰기와 줄바꿈만 다르게 옮겨 적은 것은 같은 글로 본다. 옮기는 것은 사용자가 쓴 글자 그대로다
// 정규식으로 찾으면 수만 자에서 '정규식이 너무 큼' 오류가 나므로, 빈칸을 하나로 줄인 글에서 찾아 원래 자리로 되돌린다
function findPart(text, part) {
  const places = [];
  let flat = '';
  for (const { 0: piece, index } of text.matchAll(/\s+|\S+/g)) {
    places.push({ at: flat.length, index });
    flat += /^\s/.test(piece) ? ' ' : piece;
  }
  const wanted = part.trim().replace(/\s+/g, ' ');
  const from = flat.indexOf(wanted);
  if (from < 0) return null;
  // 줄인 글의 자리 → 원래 글의 자리. part 는 빈칸으로 시작하거나 끝나지 않는다
  const original = (at) => { const place = places.findLast((item) => item.at <= at); return place.index + at - place.at; };
  return text.slice(original(from), original(from + wanted.length - 1) + 1);
}

const cut = (text, max = 1000) => (text.length > max ? `${text.slice(0, max)}… (모두 ${text.length}자)` : text);

// 지금 일과 상관없는 말을 새 문제로 떼어 낸다. 이 문제의 배정은 건드리지 않는다
export function splitOff(hub, { issue, root, message: tag, part, title, context }) {
  const message = openWord(hub, issue, root, tag);
  const now = leftOf(message);
  const request = part ? findPart(now, part) : now;
  if (!request) throw new RuleError(`part 가 ${tag} 에 남은 글에 없습니다. 사용자가 쓴 글자 그대로 옮겨 적거나, 말 전체면 part 를 빼세요. 남은 글: ${cut(now)}`);
  const left = now.replace(request, () => '').trim();
  if (!left && wordsOf(hub, issue.id)[0].id === message.id) throw new RuleError('이 문제를 시작한 말은 통째로 떼어 낼 수 없습니다. 이 문제에서 처리하거나, 상관없는 부분만 part 로 떼어 내세요');
  const newId = openIssue(hub, {
    projectId: issue.project_id, request, title, files: filesOf(hub, message.id),
    meta: { splitFrom: [issue.id, ...(message.meta?.splitFrom ?? [])], said: saidOf(message), ...(context && { context }) },
  });
  hub.store.update('messages', message.id, { meta: { ...message.meta, left, splitTo: [...(message.meta?.splitTo ?? []), newId] } });
  hub.store.insert('messages', { issue_id: newId, sender: 'system', text: `#${issue.id} '${issue.title}' 에서 떼어 낸 요청입니다.`, meta: { kind: 'split-from', from: issue.id }, created_at: hub.now() });
  hub.store.insert('messages', { issue_id: issue.id, sender: 'system', text: `지금 일과 따로 할 수 있어 새 문제 #${newId} '${title}' 로 떼어 냈습니다.`, meta: { kind: 'split', to: newId }, created_at: hub.now() });
  hub.touch(issue.id);
  const waiting = childrenOf(hub, root.id).some(isActive) || pendingOf(hub, root.id).length || askedBy(hub, root.id).length;
  return [`새 문제 #${newId} 로 떼어 냈습니다. 그쪽 오너가 바로 시작하니 여기서는 그 일을 하지 마세요`,
    left && `${tag} 에서 이 문제에 남은 말: ${cut(left)}`,
    waiting ? '진행 중인 것은 그대로입니다. 더 할 것이 없으면 떼어 냈다고 한 문장으로 적고 턴을 끝내세요. 결과가 오면 허브가 깨웁니다' : '이 문제에 할 일이 남지 않았으면 떼어 냈다고 report 로 알리세요'].filter(Boolean).join('. ');
}
