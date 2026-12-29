// 실행이 바꾼 파일. 서버가 작업 전후를 직접 비교한 결과라 보고보다 앞선다(6장, 부록 B).
// 비교는 폴더 전체를 보므로 함께 돈 다른 배정의 변경도 섞여 온다. 고친 배정 하나에만 적는다.
// 사본에서 바꾼 것은 copy_changes 에 적고, 원본에 합칠 때 문제의 변경(snapshots)이 된다(landing.js).
import { covers } from './paths.js';
import { seatsSince } from './seats.js';
import { keepAtExit } from './keep.js';
import { ancestorIds, descendantsOf } from './states.js';
import { docOf, recordDoc } from './doc-seats.js';
import { actorsAt, groupsSince, lastPut, leftovers } from './works.js';
import { copyIdOf, tableOf } from './areas.js';

const [NO, SURE] = [{ mine: false }, { mine: true }];
const lengthOf = (item) => item.until - item.since;

// 이 변경이 이 배정의 것인지 가리는 함수. { mine, unsure } 로 답한다. unsure 는 그 변경을 했을 수도 있는 다른 배정들이고, 비었으면 확실하다.
// 확실한 것(훅의 기록, 파일 자리)부터 보고, 스크립트가 바꿔 자리가 없는 파일만 시각과 맡은 경로로 가린다
function judge(hub, run, assignment, area) {
  const below = new Set(descendantsOf(hub, assignment.id).map((item) => item.id));
  const above = new Set(ancestorIds(hub, assignment));
  const seats = seatsSince(hub, area, run.started_at);
  const near = groupsSince(hub, area, run.started_at);
  const rivals = near.filter((item) => item.id !== assignment.id && !below.has(item.id) && !above.has(item.id));
  const all = near.filter((item) => item.id === assignment.id || rivals.includes(item));
  const busy = near.some((item) => item.id === assignment.id && item.commands.length);
  const busyRivals = rivals.some((item) => item.commands.length);
  const seatOf = (test, file) => seats.find((seat) => test(seat.id) && covers([seat.path], file));
  const placed = (ids, file) => near.some((item) => ids.has(item.id) && covers(item.paths, file));
  const leftBy = leftovers(hub, area);
  const isOther = (id) => id !== assignment.id && !below.has(id) && !above.has(id);

  // 그 시각에 명령을 돌리던 배정으로 가린다. 그때 아무도 돌리지 않았으면 null
  function byTime(file, at, own, theirs) {
    const actors = actorsAt(all, at);
    const mine = actors.find((item) => item.id === assignment.id);
    const others = actors.filter((item) => item !== mine);
    if (!actors.length) return null;
    // 내가 뒤에 띄워 둔 스크립트가 내 파일을 쓰는 동안 옆이 명령을 돌렸다
    if (!mine) return own && !theirs && leftBy(file, at, (id) => id === assignment.id)?.likely ? { mine: true, unsure: others.map((item) => item.id) } : NO;
    // 거꾸로, 내가 맡지 않은 파일을 옆이 띄워 둔 스크립트가 썼다
    const left = own ? null : leftBy(file, at, isOther);
    if (left?.likely) return NO;
    if (!others.length) return left ? { mine: true, unsure: [left.id] } : SURE;
    // 여럿이 돌렸으면 가장 그럴듯한 쪽에 적되 확실하지 않다고 남긴다: 바꿀 만한 명령, 맡은 경로, 짧게 돈 명령 순
    const unsure = others.map((item) => item.id);
    const [other] = others.sort((a, b) => b.rank - a.rank || lengthOf(a) - lengthOf(b));
    if (mine.rank !== other.rank) return { mine: mine.rank > other.rank, unsure };
    if (own !== theirs) return { mine: own, unsure };
    // 둘 다 끝을 모르는 명령이면 길이는 허브가 언제 알아챘는지일 뿐이다. 늦게 시작한 쪽으로 본다
    if (mine.cut && other.cut) return mine.since === other.since ? null : { mine: mine.since > other.since, unsure };
    return lengthOf(mine) === lengthOf(other) ? null : { mine: lengthOf(mine) < lengthOf(other), unsure };
  }

  return (change) => {
    const file = change.path;
    const own = covers(assignment.paths, file);
    if (change.touched) return SURE;
    if (seatOf((id) => below.has(id), file) || placed(below, file)) return NO;
    const seat = seatOf((id) => id === assignment.id, file);
    if (seat) return { mine: true, unsure: seat.unsure };
    if (seatOf((id) => !above.has(id), file) || (!own && placed(above, file))) return NO;
    if (!rivals.length) return SURE;
    const theirs = rivals.some((item) => covers(item.paths, file));
    const timed = change.at == null ? null : byTime(file, change.at, own, theirs);
    if (timed) return timed;
    if (own !== theirs) return { mine: own };
    if (!busy && busyRivals) return NO;
    if (busy && !busyRivals && change.at == null) return SURE;
    // 가릴 것이 없으면 먼저 끝난 쪽에 적고, 같은 내용을 두 번 적지 않는다
    const told = hub.store.one(`SELECT 1 AS x FROM ${tableOf(area)} WHERE path = ? AND after_hash IS ? AND run_id IN (${rivals.flatMap((item) => item.runs.map(({ id }) => id)).join(',')})`, file, change.after);
    return { mine: !told, unsure: rivals.filter((item) => covers(item.paths, file) === own).map((item) => item.id) };
  };
}

// 그 시각에 이 실행의 명령이 돌았고, 함께 돌던 다른 배정의 명령보다 짧은가
function ranAt(hub, run, area) {
  const groups = groupsSince(hub, area, run.started_at);
  return (at) => {
    const actors = actorsAt(groups, at);
    const mine = actors.find((item) => item.id === run.assignment_id);
    return Boolean(mine) && actors.every((item) => item === mine || mine.rank > item.rank || (mine.rank === item.rank && lengthOf(mine) < lengthOf(item)));
  };
}

// 실행이 도는 동안 사용자가 되돌린(되돌리기를 취소한) 것과 사본에서 합쳐 들어온 것은 AI 의 변경이 아니다. 적으면 문제 전체를 되돌릴 때 AI 가 고친 내용이 되살아난다.
// 그 뒤에 AI 가 더 고쳤으면 되돌린 내용에서 고친 것으로 적는다
const withoutPuts = (hub, run, area, changes) => changes.flatMap((change) => {
  const put = docOf(change.path) ? null : lastPut(hub, area, change.path, run.started_at);
  if (!put) return [change];
  return put.hash === change.after ? [] : [{ ...change, before: put.hash, lost: false }];
});

// 적은 파일을 돌려준다
export function recordChanges(hub, run, assignment, area, found) {
  const changes = withoutPuts(hub, run, area, keepAtExit(hub, run, found ?? []));
  if (!changes.length) return [];
  const owned = judge(hub, run, assignment, area);
  // 설명 문서는 여럿이 번갈아 고쳐, 견준 결과 대신 고칠 때마다 적은 조각으로 가린다(doc-seats.js)
  const docs = new Map(changes.filter((change) => docOf(change.path)).map((change) => [change, recordDoc(hub, run, area, change, { whole: (item) => owned(item).mine, ran: ranAt(hub, run, area) })]));
  const mine = changes.map((change) => ({ ...change, ...(docs.has(change) ? { mine: docs.get(change) === 'lost' } : owned(change)) })).filter((change) => change.mine);
  const copyId = copyIdOf(area);
  for (const change of mine) {
    hub.store.insert(tableOf(area), {
      ...(copyId && { copy_id: copyId }), issue_id: run.issue_id, assignment_id: assignment.id, run_id: run.id, path: change.path, unsure: change.unsure?.length ? change.unsure : null,
      before_hash: change.before, after_hash: change.after, lost: Boolean(change.lost), outside: !covers(assignment.paths, change.path), created_at: hub.now(),
    });
  }
  return [...mine, ...[...docs.keys()].filter((change) => docs.get(change) === true)].filter((change) => !change.path.startsWith('(')).map((change) => change.path);
}

// 배정이 고친 것. 사본에서 일한 배정이면 사본에서 고친 것이다
const changesOf = (hub, { id, copy_id: copyId }) => hub.store.all(`SELECT * FROM ${copyId ? 'copy_changes' : 'snapshots'} WHERE assignment_id = ? AND undo_id IS NULL ORDER BY id`, id);

// 배정이 바꾼 파일을 보고와 대조. 바뀐 파일에는 아래 배정이 바꾼 것도 들어가고, 빠뜨렸는지는 자기가 바꾼 것만 본다
export function compareFiles(hub, assignment, reported) {
  const own = changesOf(hub, assignment);
  const rows = [...own, ...descendantsOf(hub, assignment.id).flatMap((item) => changesOf(hub, item))];
  const files = [...new Set(rows.map((row) => row.path))];
  // 폴더째 지웠을 때처럼 폴더로 적은 보고도 인정한다. 프로젝트 전체를 뜻하는 '.' 은 뺀다
  const clean = (list) => list.map((file) => file.replace(/\\/g, '/').replace(/^\.\/|\/+$/g, '')).filter((file) => file && file !== '.');
  const said = clean(reported);
  // 다시 낸 보고에는 이번에 고친 것만 적기도 한다. 앞 보고에 적은 파일은 빠뜨린 것으로 보지 않는다
  const before = hub.store.all('SELECT body_json FROM reports WHERE assignment_id = ?', assignment.id).flatMap((report) => clean(report.body.changedFiles ?? []));
  return {
    changed: files,
    outside: [...new Set(rows.filter((row) => row.outside).map((row) => row.path))],
    ...(rows.some((row) => row.unsure) && { unsure: [...new Set(rows.filter((row) => row.unsure).map((row) => row.path))] }), // 함께 돈 배정이 바꿨을 수도 있는 것
    unreported: assignment.role === 'owner' ? [] : [...new Set(own.map((row) => row.path))].filter((file) => !covers([...said, ...before], file)),
    unfounded: said.filter((file) => !files.some((real) => covers([file], real))),
  };
}
