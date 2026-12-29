// 사용자의 말과 멈춤 가운데 무엇이 뒤인지 견준다. PC 시계는 뒤로 가기도 하고 둘이 같은 1ms 에 오기도 해서, 시각이 아니라 말(messages)의 번호로 본다.
// 끝난 배정의 hold_ref 에는 끝날 때 마지막으로 있던 말의 번호가 있다(states.js 의 move). 앞 버전에서 끝난 배정에는 없어 시각으로 본다.
import { isActive } from './states.js';

// 사용자가 처음 말한 때의 번호. 합치거나 떼어 내며 옮겨 적은 말은 원래 말의 번호(said)를 물려받는다
export const saidOf = (message) => message.meta?.said ?? message.id;
export const isAfter = (message, ended) => (ended.hold_ref === null ? message.created_at > ended.ended_at : saidOf(message) > ended.hold_ref);

// 사용자가 문제를 통째로 멈춘 마지막 기록. 오너의 배정은 다시 일하면 멈춘 자취가 지워지므로 대화에 남긴 것으로 본다
export const wholeStop = (hub, issueId) => hub.store.one("SELECT * FROM messages WHERE issue_id = ? AND sender = 'system' AND json_extract(meta_json, '$.kind') = 'stopped' ORDER BY id DESC LIMIT 1", issueId);
// 오너가 끝난 뒤에 문제를 통째로 멈췄고, 그 뒤로 오너가 일한 적이 없으면 그 기록
export function haltOf(hub, root) {
  const stop = isActive(root) ? null : wholeStop(hub, root.issue_id);
  return stop && isAfter(stop, root) ? stop : null;
}
