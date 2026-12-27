// 질문과 미확인 항목, 검증자의 지적. 중간 단계에서 사라지지 않게 서버가 들고 있다(4-4, 5장).
import { RuleError, descendantsOf, rootOf } from './states.js';
import { post, wake } from './inbox.js';

export const tag = (item) => `${{ question: 'Q', finding: 'V' }[item.kind] ?? 'U'}${item.id}`;
export const parseTag = (value) => Number(String(value).trim().replace(/^[QUV#]/i, ''));

export function addItem(hub, assignment, kind, item, toId) {
  const id = hub.store.insert('questions', {
    issue_id: assignment.issue_id, from_id: assignment.id, to_id: toId, kind,
    text: item.text, why: item.why ?? null, options: item.options ?? [], created_at: hub.now(),
  });
  return hub.store.get('questions', id);
}

// 이 배정과 그 아래에서 아직 풀리지 않은 것
export function openItems(hub, assignmentId, { below = false } = {}) {
  const ids = [...(below ? [] : [assignmentId]), ...descendantsOf(hub, assignmentId).filter((item) => item.status !== 'cancelled').map((item) => item.id)];
  if (!ids.length) return [];
  return hub.store.all(`SELECT * FROM questions WHERE status = 'open' AND from_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`, ...ids);
}
export const askedTo = (hub, assignmentId) => hub.store.all("SELECT * FROM questions WHERE to_id = ? AND kind = 'question' AND status = 'open' ORDER BY id", assignmentId);
export const askedToUser = (hub, issueId) => hub.store.all("SELECT * FROM questions WHERE issue_id = ? AND to_id IS NULL AND kind = 'question' AND status = 'open' ORDER BY id", issueId);
export const askedBy = (hub, assignmentId) => hub.store.all("SELECT * FROM questions WHERE from_id = ? AND kind = 'question' AND status = 'open' ORDER BY id", assignmentId);

export function settleItem(hub, item, answer, by) {
  hub.store.update('questions', item.id, { status: 'answered', answer, answered_by: by, answered_at: hub.now() });
  hub.touch(item.issue_id);
}

// 답을 질문한 배정에 전한다
export function answerItem(hub, item, answer, by) {
  settleItem(hub, item, answer, by);
  post(hub, item.from_id, 'answer', { questionId: item.id });
  hub.store.after(() => hub.tick());
  wake(hub, item.from_id);
}

const asRule = (rules, item, answer) => [...rules, { id: nextRuleId(rules), kind: 'must', text: `${item.text} → ${answer}`, from: `Q${item.id}` }];

// 사용자가 단추 대신 말로 답했을 때 오너가 그 말로 질문을 닫는다
export function closeByWords(hub, item, answer) {
  const { rules } = hub.store.get('issues', item.issue_id);
  hub.store.update('issues', item.issue_id, { rules: asRule(rules, item, answer) });
  settleItem(hub, item, answer, 'user');
}

// 사용자의 답. 한 번에 받아 카드의 규칙으로 남긴다
export function answerFromUser(hub, issueId, answers) {
  return hub.store.tx(() => {
    const issue = hub.store.get('issues', issueId);
    const open = askedToUser(hub, issueId);
    const items = answers.map(({ id, answer }) => {
      const item = open.find((question) => question.id === id);
      if (!item) throw new RuleError(`이미 답했거나 없는 질문입니다: Q${id}`);
      if (!String(answer ?? '').trim()) throw new RuleError(`Q${id} 의 답이 비어 있습니다`);
      return { item, answer: String(answer).trim() };
    });
    let rules = issue.rules;
    for (const { item, answer } of items) {
      rules = asRule(rules, item, answer);
      settleItem(hub, item, answer, 'user');
      post(hub, item.from_id, 'answer', { questionId: item.id });
    }
    hub.store.update('issues', issueId, { rules, updated_at: hub.now(), held_at: null });
    const text = items.map(({ item, answer }, index) => `${index + 1}. ${item.text} → ${answer}`).join('\n');
    hub.store.insert('messages', { issue_id: issueId, sender: 'user', text, meta: { answers: items.map(({ item }) => item.id) }, created_at: hub.now() });
    for (const id of new Set(items.map(({ item }) => item.from_id))) wake(hub, id);
    if (!items.some(({ item }) => item.from_id === rootOf(hub, issueId)?.id)) wake(hub, rootOf(hub, issueId).id);
    hub.store.after(() => hub.tick());
    return items.length;
  });
}

export const nextRuleId = (rules) => `R${Math.max(0, ...rules.map((rule) => Number(rule.id.slice(1)) || 0)) + 1}`;
