// 되풀이한 실패 막기. 담당이나 작업자의 한 배정에서 같은 명령이 그 사이에 고친 파일이나 그 명령의 성공 없이 두 번 실패하면,
// 훅이 세 번째를 돌리기 전에 여기에 물어 막고 보고하게 한다. 강제로 끊지는 않는다. 알리기만 하는 헛돌기 판정(stall.js)과는 따로다.
import { flatten, gitCall } from '../shared/commands.js';
import { descendantsOf } from './states.js';

const MAX_FAILURES = 2;
const ROLES = ['lead', 'worker'];

// ── 새 지시 ── 되돌려 보내기, 내용 고치기, 다시 실행, 합치다 돌아온 일은 처음부터 센다.
// 우편함의 'resume' 은 다음에 멈춘 까닭으로 덮어써지므로, 전하는 순간 그 실행의 기록에 표시(fresh)를 남긴다
const ORDERS = ['returned', 'edited', 'merge'];
const AGAIN = ['rerun', 'retry'];
// 실패한 뒤에 도는 것은 위에서 다시 실행시킨 것이다. 전하지 못한 'resume' 이 남아 있었으면 까닭만으로는 알 수 없다
const revived = (hub, assignment) => Boolean(hub.store.one(`SELECT 1 AS x FROM inbox WHERE assignment_id = ? AND kind = 'failed' AND json_extract(body_json, '$.id') = ?
  AND created_at >= (SELECT started_at FROM runs WHERE assignment_id = ? ORDER BY id DESC LIMIT 1)`, assignment.parent_id, assignment.id, assignment.id));
export const isNewOrder = (hub, assignment, items) => ROLES.includes(assignment.role)
  && (items.some((item) => ORDERS.includes(item.kind) || (item.kind === 'resume' && AGAIN.includes(item.body.why))) || revived(hub, assignment));
export const markNewOrder = (hub, assignment, runId) => hub.store.insert('events', { run_id: runId, assignment_id: assignment.id, at: hub.now(), kind: 'fresh' });

// ── 실패인가 ──
// 한 줄이면 빈칸의 수만 다른 것은 같은 명령이다. 여러 줄이면 들여쓰기도 뜻이 있어 그대로 견준다
const sameText = (command) => { const text = String(command ?? '').replace(/\r\n/g, '\n').trim(); return text.includes('\n') ? text : text.replace(/\s+/g, ' '); };

const SEARCH = /^([efz]?grep|rg|ag|ack|findstr|select-string|sls|pgrep|diff|cmp|comm|fc|compare-object|test|\[{1,2}|which|where|get-command|gcm)$/;
const GIT_SEARCH = ['grep', 'diff', 'diff-index', 'diff-files', 'diff-tree', 'check-ignore', 'merge-base', 'show-ref', 'ls-files', 'config'];
const QUIET = /^(|cd|chdir|set-location|sl|pushd|popd|pwd|echo|printf|write-output|write-host|export|set|sleep|start-sleep|true)$/;
const CLOSERS = /^(done|fi|esac|\}|\))$/;
const searches = ({ name, args, tokens }) => SEARCH.test(name) || (name === 'git' && GIT_SEARCH.includes(gitCall(args).sub)) || (tokens[0] === 'command' && /^-[vV]$/.test(tokens[1] ?? ''));

// 찾는 것이 없거나 차이가 있어 1로 끝난 것인가. 종료 코드는 맨 뒤 명령의 것이고, && 로 이어졌으면 앞의 것일 수도 있다
export function onlyMissed(command, { code, text = '', shell = 'bash' }) {
  const list = flatten(command, 0, shell).filter((segment) => !segment.nested && segment.tokens.length && !CLOSERS.test(segment.name));
  const last = list.at(-1);
  if (!last || (code !== 1 && !(code === 123 && last.tokens.some((token) => /(^|[\\/])xargs$/.test(token))))) return false;
  const chain = [last];
  for (let at = list.length - 2; at >= 0 && list[at].op === '&&'; at -= 1) chain.unshift(list[at]);
  if (searches(last) && chain.every((segment) => searches(segment) || QUIET.test(segment.name))) return true;
  // 'grep … && npm test' 가 말없이 1로 끝났으면 찾는 것이 없어 거기서 그친 것이다
  return chain.some(searches) && !text.replace(/^Exit code 1\b/, '').trim();
}

// Ctrl+C, 종료 신호, 윈도우가 꺼지면서 끝난 것
const CUT = [130, 143, 3221225786, -1073741510, 1073807364];
// 훅이나 사용자가 거부한 명령에는 종료 코드가 없다. Codex 는 -1 과 까닭을 적는다
const REFUSED = /rejected by|blocked by|aborted by|declined/i;

function isFailure(hub, item, shell) {
  const { exit_code: code, run_id: runId } = item;
  const text = item.text ?? '';
  if (code === null || code === 0 || item.declined || (code === -1 && REFUSED.test(text))) return false;
  if (CUT.includes(code) && !/timed out/i.test(text)) return false;
  if (onlyMissed(item.command, { code, text, shell })) return false;
  // 실행이 중단·한도·재시작으로 끊겼고 그 뒤로 AI 가 말도 호출도 하지 않았으면, 명령도 함께 끊긴 것이다
  const run = hub.store.get('runs', runId);
  return !run.ended_at || ['reported', 'done'].includes(run.outcome)
    || Boolean(hub.store.one("SELECT 1 AS x FROM events WHERE run_id = ? AND id > ? AND kind IN ('tool', 'text') LIMIT 1", runId, item.id));
}

// ── 그 사이에 고친 것 ── 담당이 나눠 준 작업자가 고친 것도 친다. 셸로 옮기거나 지운 것은 'rm -rf dist' 처럼 되풀이하는 준비가 아닐 때만 친다
const CALL = "FROM events r JOIN events t ON t.run_id = r.run_id AND t.call_id = r.call_id AND t.kind = 'tool' WHERE r.kind = 'tool_result'";
function editedSince(hub, assignment, id) {
  const ids = [assignment.id, ...descendantsOf(hub, assignment.id).map((item) => item.id)];
  const done = hub.store.all(`SELECT r.id, r.run_id, t.signature, json_extract(t.data_json, '$.edit') AS edit ${CALL} AND r.id > ? AND r.is_error IS NOT 1
    AND (json_extract(t.data_json, '$.edit') = 1 OR json_extract(t.data_json, '$.moved') = 1) AND r.assignment_id IN (${ids.map(() => '?').join(',')})`, id, ...ids);
  return done.some((item) => item.edit || !hub.store.one(`SELECT 1 AS x ${CALL} AND r.run_id = ? AND r.id < ? AND r.is_error IS NOT 1 AND t.signature = ? LIMIT 1`, item.run_id, item.id, item.signature));
}

const STOP = `이 명령은 그 사이에 고친 것 없이 ${MAX_FAILURES}번 실패해 더 돌리지 않습니다. 더 시도하지 말고 보고하고 끝내세요. 글자만 바꿔 다시 하거나 다른 방법으로 우회하지도 마세요. `
  + '아직 도는 작업자가 있으면 그 결과까지 받은 뒤, 실패한 명령·오류 내용·짐작되는 원인·남은 일을 summary 에 적어 report 를 부릅니다. cause 는 repeat 이고, 된 것이 있으면 result: partial, 없으면 blocked 입니다. 위에서 새 지시가 오면 이 명령을 다시 돌릴 수 있습니다';

// 훅이 명령을 돌리기 직전에 묻는다. 막을 것이면 { ok: false, reason }
export function checkRepeat(hub, run, { command, shell = 'bash' }) {
  const assignment = hub.store.get('assignments', run.assignment_id);
  if (!ROLES.includes(assignment.role)) return { ok: true };
  // 바로 앞 명령의 결과가 아직 읽지 않은 출력에 있을 수 있다
  hub.runner.drain(run.id);
  const wanted = sameText(command);
  const from = hub.store.one("SELECT max(run_id) AS id FROM events WHERE assignment_id = ? AND kind = 'fresh'", assignment.id).id ?? 0;
  const ended = (where, ...values) => hub.store.all(`SELECT r.id, r.run_id, r.exit_code, t.command, json_extract(r.data_json, '$.text') AS text, json_extract(r.data_json, '$.declined') AS declined
    ${CALL} AND r.assignment_id = ? AND r.run_id >= ? AND t.command IS NOT NULL AND ${where} ORDER BY r.id`, assignment.id, from, ...values).filter((item) => sameText(item.command) === wanted);
  const failures = ended('r.is_error = 1').filter((item) => isFailure(hub, item, shell));
  if (failures.length < MAX_FAILURES) return { ok: true };
  // 마지막 두 번의 실패 가운데 앞의 것 뒤로 성공했거나 고쳤으면 두 번 잇따라 실패한 것이 아니다
  const { id } = failures.at(-MAX_FAILURES);
  if (ended('r.is_error IS NOT 1 AND r.exit_code = 0 AND r.id > ?', id).length || editedSince(hub, assignment, id)) return { ok: true };
  return { ok: false, reason: STOP };
}
