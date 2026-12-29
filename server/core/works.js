// 배정들이 명령을 돌리던 동안. 훅을 거치지 않고 바뀐 파일이 누구의 것인지 시각으로 가리는 데 쓴다(changes.js, seats.js, keep.js).
// 시각은 훅이 제 시계로 적는다(works 표). 허브가 꺼져 있어도 맞는다. 앞 버전이 시작한 실행과 MCP 도구는 허브가 기록을 읽은 때를 쓴다.
import { effectOf, rankOf } from '../shared/effects.js';
import { covers } from './paths.js';
import { copyIdOf, projectIdOf } from './areas.js';
import { LOCKING } from './states.js';

export const SLACK_MS = 500; // 파일에 적힌 시각과 실행 기록의 시각은 조금 어긋난다
export const ANY = rankOf('any');
const MCP_WRITES = /use_tool$|write|edit|create|save|move|rename|delete|replace|insert|apply/i;

function commandsOf(hub, run) {
  const works = hub.store.all(`SELECT w.effect, w.since, coalesce(w.until, (SELECT min(r.at) FROM events r WHERE r.run_id = w.run_id AND r.call_id = w.call_id AND r.kind = 'tool_result')) AS until FROM works w WHERE w.run_id = ?`, run.id);
  const told = hub.store.all(`SELECT t.command, t.name, t.at AS since, (SELECT min(r.at) FROM events r WHERE r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result') AS until
    FROM events t WHERE t.run_id = ? AND t.kind = 'tool' AND ((t.command IS NOT NULL AND ? = 0) OR (t.name LIKE 'mcp\\_\\_%' ESCAPE '\\' AND (t.name NOT LIKE 'mcp\\_\\_hub\\_\\_%' ESCAPE '\\' OR t.name = 'mcp__hub__use_tool')))`, run.id, works.length)
    .map((item) => ({ effect: item.command === null ? (MCP_WRITES.test(item.name) ? 'any' : 'check') : effectOf(item.command), since: item.since - SLACK_MS, until: item.until && item.until + SLACK_MS }));
  return [...works, ...told].filter((item) => item.effect !== 'view')
    .map(({ effect, since, until }) => ({ rank: rankOf(effect), since, until: until ?? run.closed_at ?? hub.now(), cut: until === null }));
}

// from 뒤로 이 폴더(areas.js)에서 돌던 실행들을 배정마다 묶는다. closed_at 은 파일을 고칠 수 있었던 마지막 때다. 앞 버전이 적은 실행에는 없다
export function groupsSince(hub, area, from) {
  const runs = hub.store.all(`SELECT r.id, r.assignment_id, r.started_at, r.ended_at, coalesce(r.closed_at, r.ended_at) AS closed_at, a.paths_json FROM runs r JOIN assignments a ON a.id = r.assignment_id JOIN issues i ON i.id = a.issue_id
    WHERE i.project_id = ? AND r.copy_id IS ? AND a.read_only = 0 AND r.started_at <= ? AND (r.ended_at IS NULL OR coalesce(r.closed_at, r.ended_at) >= ?)`, projectIdOf(hub, area), copyIdOf(area), hub.now(), from);
  return [...Map.groupBy(runs, (run) => run.assignment_id)].map(([id, list]) => ({ id, runs: list, paths: list[0].paths, live: list.some((run) => run.ended_at === null), commands: list.flatMap((run) => commandsOf(hub, run)) }));
}

// ── 뒤에 띄워 둔 것 ── 명령은 끝났어도 그것이 띄운 스크립트는 계속 파일을 바꾼다. 스크립트가 도는지는 적히지 않아 명령의 글과 맡은 경로로 짐작한다
// 'x &', '(x &)', nohup, Start-Process, Claude 의 run_in_background. 'a&b' 같은 주소와 PowerShell 의 호출 기호는 아니다
const BEHIND = /[^\s;|({&>=<][ \t]*(?<=[\s)"'])&(?![&>\d])|\b(nohup|setsid|disown|start-process|start-job)\b|\bstart\s+(\/b\b|"")/i;
const isBehind = ({ command, data }) => BEHIND.test(command ?? '') || /"run_in_background":\s*true/.test(data?.input ?? '');

// file 이 at 에 바뀌었을 때, 앞서 끝난 명령이 띄워 둔 것으로 그 파일을 바꿨을 만한 배정을 찾는 함수를 준다. 그 파일을 맡은 배정만 본다. anywhere 면 뒤에 띄운 것이 있는 배정은 맡지 않았어도 본다.
// likely 는 뒤에 띄우는 명령을 돌렸고 그때 턴이 돌고 있었는지. 아니면 스크립트가 안에서 띄웠을 수도 있다는 것뿐이다. 없으면 null
export function leftovers(hub, area) {
  const memo = new Map();
  const ended = (id) => memo.get(id) ?? memo.set(id, hub.store.all(`SELECT w.effect, w.until, t.command, t.data_json FROM works w JOIN runs r ON r.id = w.run_id LEFT JOIN events t ON t.run_id = w.run_id AND t.call_id = w.call_id AND t.kind = 'tool'
    WHERE r.assignment_id = ? AND w.until IS NOT NULL`, id).map((item) => ({ until: item.until, any: item.effect === 'any', behind: isBehind(item) }))).get(id);
  return (file, at, isOther, { anywhere = false } = {}) => {
    const found = hub.store.all(`SELECT a.id, a.paths_json, EXISTS (SELECT 1 FROM runs r WHERE r.assignment_id = a.id AND r.started_at <= ? AND (r.ended_at IS NULL OR coalesce(r.closed_at, r.ended_at) >= ?)) AS live, a.status
      FROM assignments a JOIN issues i ON i.id = a.issue_id WHERE i.project_id = ? AND a.copy_id IS ? AND a.read_only = 0 AND a.started_at <= ?`, at, at, projectIdOf(hub, area), copyIdOf(area), at)
      .filter((item) => (item.live || LOCKING.includes(item.status)) && isOther(item.id) && (anywhere || covers(item.paths, file)))
      .flatMap(({ id, live, paths }) => { const before = ended(id).filter((item) => item.until <= at && (item.any || item.behind)); const likely = Boolean(live) && before.some((item) => item.behind); return before.length && (likely || covers(paths, file)) ? [{ id, likely }] : []; });
    return found.find((item) => item.likely) ?? found[0] ?? null;
  };
}

// 허브가 되돌리기나 그 취소로, 또는 사본에서 합치며 원본의 이 파일에 마지막으로 적은 내용 { hash }. from 뒤로 없으면 null. 거기서 돌던 AI 가 바꾼 것이 아니다
export function lastPut(hub, area, file, from) {
  if (copyIdOf(area)) return null; // 사본에는 AI 가 도는 동안 허브가 쓰지 않는다
  const same = (item) => item.path.toLowerCase() === file.toLowerCase();
  const puts = hub.store.all('SELECT u.* FROM undos u JOIN issues i ON i.id = u.issue_id WHERE i.project_id = ? AND (u.created_at >= ? OR u.reverted_at >= ?) ORDER BY u.id', area, from, from)
    .flatMap((undo) => undo.items.filter(same).flatMap((item) => [{ at: undo.created_at, hash: item.to }, ...undo.reverted_at ? [{ at: undo.reverted_at, hash: item.from }] : []]));
  const landed = hub.store.all('SELECT s.path, s.after_hash AS hash, s.created_at AS at FROM snapshots s JOIN issues i ON i.id = s.issue_id WHERE i.project_id = ? AND s.copy_id IS NOT NULL AND s.created_at >= ? ORDER BY s.id', area, from).filter(same);
  return [...landed, ...puts].filter((item) => item.at >= from).sort((a, b) => a.at - b.at).at(-1) ?? null;
}

// 그때(from 부터 to 까지) 파일을 바꿀 수 있는 명령을 돌리던 배정과 그 명령. 한 배정에서는 바꿀 만한 것, 그다음 짧은 것 하나만 본다
export function actorsAt(groups, from, to = from) {
  for (const slack of [0, SLACK_MS]) {
    const found = groups.flatMap(({ id, commands }) => {
      const [best] = commands.filter((item) => item.since - slack <= to && item.until + slack >= from).sort((a, b) => b.rank - a.rank || (a.until - a.since) - (b.until - b.since));
      return best ? [{ id, ...best }] : [];
    });
    if (found.length) return found;
  }
  return [];
}
