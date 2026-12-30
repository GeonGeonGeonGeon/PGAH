// 다른 문제의 배정을 다뤄도 되는지 본다. 사용자가 시켰을 때만 되고, 시킨 말의 번호를 허브가 확인한다.
// 말의 뜻이 정말 그 지시인지는 허브가 알 수 없어 오너 지침에 맡긴다.
import { RuleError } from './states.js';
import { lastReport } from './evidence.js';
import { leftOf } from './issues.js';
import { cloudOf } from './cloud.js';

const HOW = '[사용자 · M12] 의 M12 나, 물어서 받은 답이면 [답 Q3 · 사용자] 의 Q3 을 적으세요. 사용자가 시킨 적이 없으면 하지 말고 ask_user 로 물으세요';

// 이 문제의 오너가 받은 사용자의 글. { message: 그 말, run: 전한 실행 }. 오너가 answer 로 옮겨 적은 답은 사용자의 글이 아니라서 근거가 되지 않는다
function wordOf(hub, issue, root, given) {
  const [, kind, digits] = /^([MQ])(\d+)$/i.exec(given.trim()) ?? [];
  if (!kind) return null;
  const id = Number(digits);
  const said = kind.toUpperCase() === 'M';
  const message = said
    ? hub.store.one("SELECT * FROM messages WHERE id = ? AND issue_id = ? AND sender = 'user'", id, issue.id)
    : hub.store.one("SELECT m.* FROM messages m, json_each(m.meta_json, '$.answers') a WHERE m.issue_id = ? AND m.sender = 'user' AND a.value = ?", issue.id, id);
  // 승인에 덧붙인 말과 통째로 떼어 낸 말은 여기서 받은 지시가 아니다. 단추로 한 답은 Q 번호로만 전해진다
  if (!message || (said && (message.meta?.approvalId || message.meta?.answers || !leftOf(message)))) return null;
  const run = hub.store.one(`SELECT max(run_id) AS id FROM inbox WHERE assignment_id = ? AND kind = ? AND json_extract(body_json, '$.${said ? 'messageId' : 'questionId'}') = ?`, root.id, said ? 'message' : 'answer', id).id;
  return run && { message, run };
}

// 다른 문제의 배정, 그 문제, 사용자가 시킨 말을 돌려준다. 안 되면 까닭을 던진다
export function orderedTarget(hub, { issue, root, id, message }) {
  const target = hub.store.get('assignments', id);
  const home = target && hub.store.get('issues', target.issue_id);
  if (home?.project_id !== issue.project_id) throw new RuleError(`#${id} 은 이 프로젝트의 배정이 아닙니다`);
  if (home.status !== 'open') throw new RuleError(`#${id} 은 ${home.status === 'done' ? '완료한' : '다른 문제로 합친'} 문제 #${home.id} 의 배정이라 다룰 수 없습니다`);
  if (cloudOf(hub, home.id)) throw new RuleError(`문제 #${home.id} 은 클로드 코드 웹에서 도는 일이라 여기서 멈추거나 고칠 수 없습니다. 사용자에게 웹에서 직접 하라고 알리세요`);
  if (!['lead', 'worker'].includes(target.role)) throw new RuleError(`#${id} 은 문제 #${home.id} 의 ${target.role === 'owner' ? '오너' : '검증자'}입니다. 담당과 작업자의 배정만 다룰 수 있습니다`);
  if (!message) throw new RuleError(`#${id} 은 다른 문제 #${home.id} 의 배정이라 사용자가 시켰을 때만 다룹니다. message 에 ${HOW}`);
  const word = wordOf(hub, issue, root, message);
  if (!word) throw new RuleError(`${message} 은 이 문제에서 받은 사용자의 말이 아닙니다. ${HOW}`);
  // 옛 지시를 근거로 뒤늦게 남의 일을 건드리지 않게 한다
  if ((lastReport(hub, root.id)?.run_id ?? 0) >= word.run) throw new RuleError(`${message} 은 이미 보고로 답한 말입니다. 사용자가 새로 시킨 말이 있어야 합니다`);
  return { target, home, said: word.message };
}
