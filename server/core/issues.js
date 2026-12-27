// 문제 찾기와 합치기(3-1). 같은 증상은 새 문제를 만들지 않고 기존 문제를 잇는다.
import { RuleError, childrenOf, move, rootOf } from './states.js';
import { post, wake } from './inbox.js';
import { lastReport } from './evidence.js';
import { withdraw } from './approvals.js';
import { grams, likeness } from '../shared/words.js';

function searchIssues(hub, projectId, query, { exclude = null, limit = 5 } = {}) {
  const wanted = grams(query);
  if (!wanted.size) return [];
  return hub.store.all("SELECT * FROM issues WHERE project_id = ? AND id <> ? AND status <> 'merged'", projectId, exclude ?? 0).map((issue) => {
    const own = [issue.title, issue.request, ...issue.rules.map((rule) => rule.text), ...issue.tried.map((item) => item.what)].join(' ');
    return { issue, score: likeness(wanted, own) };
  }).filter((item) => item.score >= 0.3).sort((a, b) => b.score - a.score || b.issue.updated_at - a.issue.updated_at).slice(0, limit);
}

export function findIssues(hub, issue, query) {
  const found = searchIssues(hub, issue.project_id, query, { exclude: issue.id });
  if (!found.length) return '비슷한 문제가 없습니다. 이 문제로 계속하세요';
  return `${found.map(({ issue: item, score }) => {
    const report = lastReport(hub, rootOf(hub, item.id).id);
    return `#${item.id} ${item.title} · ${item.status === 'done' ? '완료함' : '진행 중'} · 비슷함 ${Math.round(score * 100)}%\n  요청: ${item.request.slice(0, 120)}${report ? `\n  마지막 보고: ${report.summary.slice(0, 160)}` : ''}`;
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

// 사용자의 말을 대화에 남기고 오너에게 전한다. 오너가 일하는 중이면 턴이 끝난 뒤 전해진다(3-5)
export function deliverMessage(hub, issueId, text, meta = null, files = []) {
  const issue = hub.store.get('issues', issueId);
  reopen(hub, issue);
  const messageId = hub.store.insert('messages', { issue_id: issueId, sender: 'user', text, meta, created_at: hub.now() });
  attach(hub, issueId, messageId, files);
  hub.store.update('issues', issueId, { updated_at: hub.now(), held_at: null });
  const root = rootOf(hub, issueId);
  post(hub, root.id, 'message', { messageId });
  wake(hub, root.id);
  hub.touch(issueId);
  return messageId;
}

export function mergeInto(hub, { issue, root, targetId }) {
  const target = hub.store.get('issues', targetId);
  if (!target || target.project_id !== issue.project_id || target.id === issue.id || target.status === 'merged') throw new RuleError(`#${targetId} 로 옮길 수 없습니다`);
  if (childrenOf(hub, root.id).length) throw new RuleError('이미 배정을 시작한 문제는 옮길 수 없습니다');
  for (const message of hub.store.all("SELECT * FROM messages WHERE issue_id = ? AND sender = 'user' ORDER BY id", issue.id)) {
    if (message.meta?.approvalId) continue;
    deliverMessage(hub, target.id, message.text, { ...message.meta, fromIssue: issue.id }, hub.store.all('SELECT hash, name FROM attachments WHERE message_id = ? ORDER BY id', message.id));
  }
  hub.store.insert('messages', { issue_id: target.id, sender: 'system', text: `같은 문제라 새 요청 #${issue.id} 을 여기로 옮겼습니다.`, meta: { kind: 'merged-in', from: issue.id }, created_at: hub.now() });
  hub.store.insert('messages', { issue_id: issue.id, sender: 'system', text: `기존 문제 #${target.id} '${target.title}' 과 같아 그쪽으로 옮겼습니다.`, meta: { kind: 'merged', into: target.id }, created_at: hub.now() });
  withdraw(hub, root.id);
  hub.store.update('issues', issue.id, { status: 'merged', merged_into: target.id, closed_at: hub.now() });
  move(hub, root.id, 'cancelled', { reason: `#${target.id} 로 옮김`, cancelled_by: 'merge' });
  return `#${target.id} 로 옮겼습니다. 그쪽 대화에서 이어집니다. 아무것도 더 하지 말고 턴을 끝내세요`;
}
