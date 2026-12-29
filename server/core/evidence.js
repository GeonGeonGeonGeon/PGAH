// 증거 등급(4장). 보고에 적힌 등급은 실행 기록에서 확인된 만큼만 인정한다.
import { isTestCommand, matchCommand } from '../shared/commands.js';
import { childrenOf } from './states.js';

const LEVELS = ['판단', '검사됨', '실행됨', '사용자 확인'];
export const CLAIMABLE = LEVELS.slice(0, 3);
const rank = (level) => LEVELS.indexOf(level);
const lowest = (levels) => levels.reduce((low, level) => (low === null || rank(level) < rank(low) ? level : low), null);

const recordsOf = (hub, assignmentId, since = 0) => hub.store.all(`SELECT t.name, t.command, r.is_error, r.exit_code
  FROM events t LEFT JOIN events r ON r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result'
  WHERE t.assignment_id = ? AND t.id > ? AND t.kind IN ('tool', 'exec') ORDER BY t.id`, assignmentId, since);

// 보고한 명령을 실행 기록에서 찾아 { ok, note }
function prove(records, check) {
  if (!check.command) return { ok: false, note: '실행한 명령이 없음' };
  const command = check.command.trim();
  let piped = false;
  let failed = null;
  for (const record of records.toReversed()) {
    // 종료 코드가 없는 MCP 도구는 오류 없이 끝난 기록으로 인정한다
    if (!record.command) {
      if (record.name !== command.split(/[\s(]/)[0] || record.is_error === null) continue;
      return record.is_error ? { ok: false, note: '그 도구가 오류로 끝남' } : { ok: true };
    }
    const match = matchCommand(record.command, command);
    if (!match) continue;
    if (!match.proven) { piped = true; continue; }
    if (record.is_error === null) { failed ??= '끝난 기록이 없음'; continue; }
    const code = record.exit_code ?? (record.is_error ? 1 : 0);
    return code === 0 ? { ok: true } : { ok: false, note: `실제 종료 코드 ${code}` };
  }
  if (failed) return { ok: false, note: failed };
  return { ok: false, note: piped ? '| 나 ; 로 이어져 확인 명령의 종료 코드를 알 수 없음. 그 명령만 따로 돌려야 함' : '실행 기록에 없는 명령' };
}

// 이 번호 뒤의 실행 기록에서 그 명령이 통과했는가 → { ok, note }. 앞의 기록은 치지 않는다(landing.js)
export const passedSince = (hub, assignmentId, command, since) => prove(recordsOf(hub, assignmentId, since), { command });

// 보고의 확인 항목 → 서버가 인정한 등급을 붙인 항목
export function verifyChecks(hub, assignment, checks) {
  const records = recordsOf(hub, assignment.id);
  return checks.map((check) => {
    const wanted = assignment.checks.find((item) => item.id === check.id);
    const base = { ...check, what: wanted?.what ?? check.what ?? '', claimed: check.level, minLevel: wanted?.minLevel ?? null };
    const done = (level, reason = null) => ({ ...base, level, reason, short: Boolean(base.minLevel) && rank(level) < rank(base.minLevel) });
    if (check.level === '판단') return done('판단');
    if ((check.exitCode ?? 0) !== 0) return done('판단', `보고한 종료 코드 ${check.exitCode}`);
    const proof = prove(records, check);
    if (!proof.ok) return done('판단', proof.note);
    // 테스트·빌드·문법 검사는 프로그램을 켜서 본 것이 아니다
    if (check.level === '실행됨' && isTestCommand(check.command)) return done('검사됨', '테스트·빌드 명령은 검사됨까지만 인정함');
    return done(check.level);
  });
}

export const lastReport = (hub, assignmentId) => hub.store.one('SELECT * FROM reports WHERE assignment_id = ? ORDER BY id DESC LIMIT 1', assignmentId);

// 등급 = 자기 확인 항목과 받아들인 하위 보고 중 가장 낮은 것
export function levelOf(hub, assignment, checks) {
  const below = childrenOf(hub, assignment.id).filter((child) => child.status === 'accepted')
    .map((child) => ({ child, report: lastReport(hub, child.id) }))
    .filter(({ child, report }) => report && !(child.read_only && !report.checks.length))
    .map(({ report }) => report.level);
  return lowest([...checks.map((check) => check.level), ...below]) ?? '판단';
}

// 사용자가 화면에서 직접 확인했다고 누른 항목. 위의 등급도 다시 계산한다
export function confirmCheck(hub, reportId, checkId) {
  const report = hub.store.get('reports', reportId);
  const checks = report.checks.map((check) => (check.id === checkId ? { ...check, level: '사용자 확인', short: false, reason: null } : check));
  hub.store.update('reports', reportId, { checks });
  for (let id = report.assignment_id; id;) {
    const assignment = hub.store.get('assignments', id);
    const latest = lastReport(hub, id);
    if (latest) hub.store.update('reports', latest.id, { level: levelOf(hub, assignment, latest.checks) });
    id = assignment.parent_id;
  }
}
