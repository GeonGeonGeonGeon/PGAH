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
  // 이미 닫힌 미확인은 앞의 기록을 둔다. 아직 나가지 않은 보고가 풀었다고 적은 것을 그사이 사용자가 직접 닫았을 수 있다
  if (item.kind === 'unverified' && item.status === 'answered') return;
  hub.store.update('questions', item.id, { status: 'answered', answer, answered_by: by, answered_at: hub.now() });
  hub.touch(item.issue_id);
}

// 사용자가 결과의 미확인을 직접 확인했다고 누른 것. 결과에는 글이 같은 것이 하나로 묶여 보이므로(view.js 의 resultView) 함께 닫는다.
// 닫기만 한다. 오너를 깨우거나 완료한 문제를 다시 열지 않는다
export function confirmUnverified(hub, reportId, wanted) {
  hub.store.tx(() => {
    const items = hub.store.get('reports', reportId).open.map((id) => hub.store.get('questions', id)).filter((item) => item.kind === 'unverified');
    const picked = items.find((item) => tag(item) === wanted);
    if (!picked) throw new RuleError('이 결과에 있는 미확인이 아닙니다. 화면을 새로 고친 뒤 다시 눌러 주세요');
    for (const item of items) if (item.status === 'open' && item.text === picked.text) settleItem(hub, item, '직접 확인함', 'user');
  });
}

// 답을 질문한 배정에 전한다
export function answerItem(hub, item, answer, by) {
  settleItem(hub, item, answer, by);
  post(hub, item.from_id, 'answer', { questionId: item.id });
  hub.store.after(() => hub.tick());
  wake(hub, item.from_id);
}

// 사용자의 답은 저절로 규칙이 되지 않는다. 앞으로 지킬 것만 오너가 save_issue 로 적는다. 답은 질문에 남아 카드에 '사용자의 답' 으로 보인다
export const ANSWERED = "저절로 규칙이 되지 않고 카드에 '사용자의 답' 으로 남는다. 앞으로 지킬 것만 save_issue 의 rules 에 적고, 담당이 알아야 하면 맡기는 배정의 규칙이나 context 에 적는다(이미 맡긴 일이면 edit_assignment). 남은 검증 지적을 고칠지 묻는 질문의 답은 규칙으로 적지 않는다";

// 사용자가 단추 대신 말로 답했을 때 오너가 그 말로 질문을 닫는다
export const closeByWords = (hub, item, answer) => settleItem(hub, item, answer, 'user');

// 이 문제에서 사용자가 한 답 모두. 말로 답한 것을 오너가 옮겨 적은 것도 든다
export const userAnswers = (hub, issueId) => hub.store.all("SELECT * FROM questions WHERE issue_id = ? AND to_id IS NULL AND kind = 'question' AND status = 'answered' AND answered_by = 'user' ORDER BY id", issueId);

// 사용자의 답. 한 번에 받아 질문에 적고 오너에게 전한다
export function answerFromUser(hub, issueId, answers) {
  return hub.store.tx(() => {
    const open = askedToUser(hub, issueId);
    const items = answers.map(({ id, answer }) => {
      const item = open.find((question) => question.id === id);
      if (!item) throw new RuleError(`이미 답했거나 없는 질문입니다: Q${id}`);
      if (!String(answer ?? '').trim()) throw new RuleError(`Q${id} 의 답이 비어 있습니다`);
      return { item, answer: String(answer).trim() };
    });
    for (const { item, answer } of items) {
      settleItem(hub, item, answer, 'user');
      post(hub, item.from_id, 'answer', { questionId: item.id });
    }
    hub.store.update('issues', issueId, { updated_at: hub.now(), held_at: null });
    const text = items.map(({ item, answer }, index) => `${index + 1}. ${item.text} → ${answer}`).join('\n');
    hub.store.insert('messages', { issue_id: issueId, sender: 'user', text, meta: { answers: items.map(({ item }) => item.id) }, created_at: hub.now() });
    for (const id of new Set(items.map(({ item }) => item.from_id))) wake(hub, id);
    if (!items.some(({ item }) => item.from_id === rootOf(hub, issueId)?.id)) wake(hub, rootOf(hub, issueId).id);
    hub.store.after(() => hub.tick());
    return items.length;
  });
}

// ── 카드의 규칙 ── 거둔 규칙은 지우지 않고 retracted({ why, at })를 적어 남긴다. 지우면 그 번호를 새 규칙이 다시 써서, 옛 번호를 든 배정과 보고가 다른 규칙을 가리킨다
export const liveRules = (issue) => issue.rules.filter((rule) => !rule.retracted);
export const nextRuleId = (rules) => `R${Math.max(0, ...rules.map((rule) => Number(rule.id.slice(1)) || 0)) + 1}`;
