// 허브를 재시작해야만 이어 할 수 있는 일. 담당은 할 수 있는 데까지 마치고 보고에 까닭과 남은 일을 적고(report 의 afterRestart), 오너는 받아들인 뒤 남은 일을
// 새 배정으로 남긴다(delegate 의 afterRestart). 그 배정은 AI 없이 기다리다가 필요한 코드가 돌면 시작한다. 재시작은 사용자만 한다.
// 앞 배정을 재워 두지 않고 새로 만드는 것은, 보고해야 고친 것이 원본에 합쳐지고 쥔 파일도 놓기 때문이다.
// 무엇이 돌고 있는지는 hub.code(api/stale.js)가 안다. 없으면 재시작할 것이 없는 것으로 본다. 기다림은 아직 전하지 않은 배정 글(inbox 의 assign)에 적어 둔다.
import { childrenOf } from './states.js';
import { pending } from './inbox.js';
import { lastReport } from './evidence.js';
import { heldBack } from './landing.js';

const cut = (text, size) => { const flat = String(text).replace(/\s+/g, ' ').trim(); return flat.length > size ? `${flat.slice(0, size)}…` : flat; };
const oldPlaces = (hub) => hub.code?.old() ?? [];
const isOn = (hub, places) => !hub.code || hub.code.passed(places);

// ── 담당의 보고 ── 재시작해야 적용되는 것이 있는가. 제 사본에서 고친 것은 아직 원본에 없으므로 곧 합칠 파일로 가린다
export function needsRestart(hub, assignment, project, files) {
  if (oldPlaces(hub).length) return true;
  return Boolean(assignment.copy_id && hub.code?.isMine(project.path, [...files, ...heldBack(hub, assignment)]));
}
// 보고에 함께 적을 것. 지금 돌고 있는 코드를 적어 두어, 오너가 남기기 전에 사용자가 재시작했어도 알아본다. 합친 뒤에 부른다(reporting.js)
export const restartMark = (hub, assignment, body, landed) => (assignment.role === 'lead' && body.afterRestart && !landed.unmerged ? { restart: { places: oldPlaces(hub), left: false } } : {});

// 재시작해야 이어 할 수 있다고 한 보고인데 아직 재시작하지 않았는가. 되돌려 보내면 같은 곳에서 또 막힌다
export function isStuck(hub, assignmentId) {
  const mark = lastReport(hub, assignmentId)?.files.restart;
  return Boolean(mark) && !isOn(hub, mark.places);
}

// ── 오너가 남기기 ── 재시작 뒤에 할 일이 있다고 했는데 아직 배정으로 남기지 않은 보고
export const unleft = (hub, ownerId) => childrenOf(hub, ownerId).filter((item) => ['reported', 'accepted'].includes(item.status)).map((item) => lastReport(hub, item.id)).filter((report) => report?.files.restart?.left === false);
export function settleLeft(hub, reports) {
  for (const { id, files } of reports) hub.store.update('reports', id, { files: { ...files, restart: { ...files.restart, left: true } } });
}

// 새 배정이 기다릴 것(hub.js). 보고에 적힌 것이 있으면 그때 돌던 코드와 견주고, 없으면 지금 재시작해야 적용되는 것을 기다린다
export function restartFor(hub, ownerId) {
  const reports = unleft(hub, ownerId);
  settleLeft(hub, reports);
  return { boot: hub.startedAt, places: reports.length ? reports.flatMap(({ files }) => files.restart.places) : oldPlaces(hub) };
}

// ── 기다리기 ── 배정 글을 전하면 끝난다. 그 뒤에 또 재시작해도 다시 시작하지 않는다
const waitingOn = (hub, assignment) => pending(hub, assignment.id).find((item) => item.kind === 'assign')?.body.restart ?? null;
export function restartHold(hub, assignment) {
  const restart = waitingOn(hub, assignment);
  return restart && !isOn(hub, restart.places) ? { hold: 'restart' } : null;
}
export function restartWhy(hub, assignment) {
  const restart = waitingOn(hub, assignment);
  if (!restart) return null;
  const how = restart.boot === hub.startedAt ? "허브 재시작을 기다림 · 왼쪽 아래 '서버 재시작'을 누르면 저절로 이어서 함" : "재시작했지만 필요한 코드가 아직 적용되지 않음 · '서버 재시작'을 한 번 더 누르면 저절로 이어서 함";
  return `${how} · 까닭: ${cut(restart.why, 100)}`;
}

// ── AI 에게 전하는 글 ──
// 기다리던 배정이 시작할 때. 앞의 코드로 다시 켜졌거나 고친 것이 되돌려졌을 수도 있어, 먼저 한 번 보게 한다
export const startText = (hub, { why, boot }) => `[재시작 뒤에 이어서 하는 일]
${boot === hub.startedAt ? '필요한 코드가 이미 돌고 있거나 재시작할 것이 없어 기다리지 않고 시작한다' : '사용자가 허브를 재시작해 시작한다'}. 재시작이 필요했던 까닭: ${why}
필요한 것이 적용됐는지 먼저 한 번 확인하고 이어서 한다. 적용되지 않았으면 같은 확인을 되풀이하지 말고 본 것을 적어 보고한다.`;

// 오너가 받는 보고에 붙는다. 전부터 이어 온 대화는 새 지시문을 모르므로 할 일을 여기에 적는다
export const askText = (id, { why, todo }, unmerged) => `[재시작해야 이어 할 수 있음 #${id}]
까닭: ${why}
재시작 뒤에 할 일: ${todo}
${unmerged ? '고친 것이 프로젝트 폴더에 합쳐지지 않아 재시작해도 적용되지 않는다. 합치지 못한 것부터 풀게 send_back 한다.'
    : '되돌려 보내거나 같은 확인을 또 시키지 않는다. accept 하고, 재시작 뒤에 할 일을 delegate 로 맡기며 afterRestart 에 까닭을 적는다. 그런 다음 사용자에게 재시작을 눌러야 하는 까닭을 한두 문장으로 알리고 턴을 끝낸다. 사용자가 재시작하면 허브가 그 배정을 저절로 시작한다.'}`;
