// 증거 등급(4장). 보고에 적힌 등급은 실행 기록에서 확인된 만큼만 인정한다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { flatten, isTestCommand, matchCommand, quoted } from '../shared/commands.js';
import { effectOf, scriptOf } from '../shared/effects.js';
import { touches } from '../shared/touches.js';
import { folderOf } from './areas.js';
import { childrenOf, descendantsOf, projectOf } from './states.js';

const LEVELS = ['판단', '검사됨', '실행됨', '사용자 확인'];
export const CLAIMABLE = LEVELS.slice(0, 3);
const rank = (level) => LEVELS.indexOf(level);
const lowest = (levels) => levels.reduce((low, level) => (low === null || rank(level) < rank(low) ? level : low), null);

const recordsOf = (hub, assignmentId, since = 0) => hub.store.all(`SELECT t.id, t.run_id, t.at, t.name, t.command, r.is_error, r.exit_code, w.since
  FROM events t LEFT JOIN events r ON r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result' LEFT JOIN works w ON w.run_id = t.run_id AND w.call_id = t.call_id
  WHERE t.assignment_id = ? AND t.id > ? AND t.kind IN ('tool', 'exec') ORDER BY t.id`, assignmentId, since);

// 보고한 명령을 실행 기록에서 찾아 { ok, note }. 통과했으면 그 기록(record)도 준다
function prove(records, check) {
  if (!check.command) return { ok: false, note: '실행한 명령이 없음' };
  const command = check.command.trim();
  let piped = false;
  let failed = null;
  for (const record of records.toReversed()) {
    // 종료 코드가 없는 MCP 도구는 오류 없이 끝난 기록으로 인정한다
    if (!record.command) {
      if (record.name !== command.split(/[\s(]/)[0] || record.is_error === null) continue;
      return record.is_error ? { ok: false, note: '그 도구가 오류로 끝남' } : { ok: true, record };
    }
    const match = matchCommand(record.command, command);
    if (!match) continue;
    if (!match.proven) { piped = true; continue; }
    if (record.is_error === null) { failed ??= '끝난 기록이 없음'; continue; }
    const code = record.exit_code ?? (record.is_error ? 1 : 0);
    return code === 0 ? { ok: true, record } : { ok: false, note: `실제 종료 코드 ${code}` };
  }
  if (failed) return { ok: false, note: failed };
  return { ok: false, note: piped ? '| 나 ; 로 이어져 확인 명령의 종료 코드를 알 수 없음. 그 명령만 따로 돌려야 함' : '실행 기록에 없는 명령' };
}

// 이 번호 뒤의 실행 기록에서 그 명령이 통과했는가 → { ok, note }. 앞의 기록은 치지 않는다. 통과한 뒤에 고쳤는지는 보지 않는다(landing.js)
export function passedSince(hub, assignmentId, command, since) {
  const { record, ...proof } = prove(recordsOf(hub, assignmentId, since), { command });
  return proof;
}

// ── 통과한 뒤에 고쳤는가 ── 이 배정과 그 아래가 고친 것만 본다. 상관있는지 애매하면 고친 것으로 보아 다시 돌리게 한다.
// 확인 명령과 빌드가 스스로 만든 파일, 확인이 읽지 않는 맨 위의 설명 문서는 치지 않는다
const LISTED = 5;
const marks = (list) => list.map(() => '?').join(',');
const lower = (file) => file.toLowerCase();
const inside = (root, file) => { const name = root && path.relative(root, path.resolve(root, file)).replace(/\\/g, '/'); return name && !name.startsWith('../') && !path.isAbsolute(name) ? name : null; };
const MCP_WRITES = /write|edit|create|save|move|rename|delete|remove|replace|insert|apply|update|import|generate/i;
const FIXES = /^(--fix(=.*)?|--write|-w|--update(-?snapshots?)?|-u|--apply|--in-place)$/i; // 확인하면서 소스까지 다듬는다
const OUTPUTS = /^(dist|build|out|output|coverage|obj|tmp|temp|\.cache|\.next|\.turbo|\.vite|__pycache__|\.pytest_cache|test-results)$/i;
const DELETES = /^(rm|rmdir|rd|del|erase|ri|remove-item|rimraf)$/;
const isOutput = (file) => OUTPUTS.test(path.posix.basename(file.replace(/\/\*+$/, ''))); // 폴더를 통째로 다룰 때만. 'src/build/a.js' 는 소스일 수 있다
const isGit = (folder) => { if (!folder) return false; for (let dir = folder; ; dir = path.dirname(dir)) { if (fs.existsSync(path.join(dir, '.git'))) return true; if (dir === path.dirname(dir)) return false; } };
const keyOf = (tokens) => tokens.map((token) => token.replace(/\\/g, '/')).join('\u0001');
const shellOf = (provider) => (provider === 'codex' && process.platform === 'win32' ? 'powershell' : 'bash');

// 명령의 구간마다 { risky: 파일을 고쳤을 수 있는가, isCheck, fixes }. 확인으로 적은 명령과 시험·빌드는 고치는 명령으로 보지 않되, 소스를 다듬는 옵션이 있으면 본다
function partsOf(command, root, shell, claimed) {
  return flatten(command, 0, shell).filter((segment) => segment.tokens.length || segment.blind).map((segment) => {
    if (segment.blind) return { name: '', risky: true, isCheck: false, fixes: false };
    const { name, args, tokens } = segment;
    const text = quoted(tokens);
    const fixes = !/^py(thon)?[\d.]*$/.test(name) && [text, scriptOf(name, args, root) ?? ''].some((part) => flatten(part, 0, shell).some((item) => item.args.some((arg) => FIXES.test(arg))));
    const isCheck = claimed.has(keyOf(tokens)) || isTestCommand(text);
    return { name, isCheck, fixes, risky: effectOf(text, { cwd: root, shell }) === 'any' && !(isCheck && !fixes) };
  });
}

// from { id, at } 뒤로 배정과 그 아래가 고친 것들 [{ id, run, end, at, files, edit, late }]. files 가 null 이면 무엇을 고쳤는지 모른다. late 는 한 명령 안에서 확인보다 뒤에 고쳤는지
function changesAfter(hub, assignment, checks, from) {
  const below = descendantsOf(hub, assignment.id);
  const ids = [assignment.id, ...below.map((item) => item.id)];
  const project = projectOf(hub, assignment.issue_id).path;
  const commands = [...[assignment, ...below].flatMap((item) => item.checks), ...below.flatMap((item) => lastReport(hub, item.id)?.checks ?? []), ...checks].map((check) => check.command?.trim()).filter(Boolean);
  const claimed = new Set(commands.flatMap((command) => flatten(command)).filter((segment) => segment.tokens.length).map((segment) => keyOf(segment.tokens)));
  const tools = new Set(commands.map((command) => command.split(/[\s(]/)[0]));
  const rootOf = (call) => (call.copy_id ? hub.store.get('copies', call.copy_id).root : project);
  const inRoot = (call) => (call.data?.files ?? []).map((file) => inside(rootOf(call), file));
  const calls = hub.store.all(`SELECT t.id, t.run_id AS run, t.assignment_id, t.at AS began, t.name, t.kind, t.command, t.data_json, u.provider, u.copy_id, w.id AS work, w.until, r.id AS end_id, r.at AS ended, r.is_error, r.exit_code, json_extract(r.data_json, '$.declined') AS declined
    FROM events t JOIN runs u ON u.id = t.run_id LEFT JOIN events r ON r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result' LEFT JOIN works w ON w.run_id = t.run_id AND w.call_id = t.call_id
    WHERE t.assignment_id IN (${marks(ids)}) AND t.kind IN ('tool', 'exec') AND (coalesce(r.id, t.id) >= ? OR coalesce(r.at, t.at) > ?) ORDER BY t.id`, ...ids, from.id, from.at);
  let byHand = null;
  const isByHand = (file) => (byHand ??= new Set(hub.store.all(`SELECT t.data_json, u.copy_id FROM events t JOIN runs u ON u.id = t.run_id WHERE t.assignment_id IN (${marks(ids)}) AND t.kind = 'tool' AND json_extract(t.data_json, '$.edit') = 1`, ...ids).flatMap(inRoot).filter(Boolean).map(lower))).has(lower(file));
  // 명령이 끝난 직후의 훅이 바뀐 것을 보고 적은 자리(keep.js). 결과가 기록되기 전까지 적은 것만 이 명령의 것이다
  const seen = (call) => (call.until == null ? [] : hub.store.all(`SELECT DISTINCT s.path FROM seats s JOIN runs u ON u.id = s.kept_run WHERE s.assignment_id IN (${marks(ids)}) AND u.assignment_id IN (${marks(ids)}) AND s.kept_at BETWEEN ? AND ?`, ...ids, ...ids, call.until, call.ended ?? hub.now()).map((seat) => seat.path));

  // 셸 명령이 고친 것 { files, late }. 고치지 않았으면 null
  function byShell(call) {
    const [root, shell] = [rootOf(call), shellOf(call.provider)];
    const parts = partsOf(call.command, root, shell, claimed);
    const late = parts.findLastIndex((part) => part.risky) > parts.findLastIndex((part) => part.isCheck);
    const risky = parts.filter((part) => part.risky);
    if (!risky.length) { const files = seen(call).filter(isByHand); return files.length ? { files, late: false } : null; }
    if (call.data?.moved && !risky.every((part) => part.fixes)) {
      let found;
      try { found = touches(call.command, root, root, shell); } catch { return { files: null, late }; }
      const files = [...found.files, ...found.scopes].map((file) => inside(root, file) ?? '.').filter((file) => !isOutput(file));
      if (files.length) return { files: files.includes('.') ? null : files, late };
      if (risky.every((part) => DELETES.test(part.name))) return null; // 만들어 낸 폴더를 지웠을 뿐이다
    }
    if (call.until == null || !isGit(root)) return { files: null, late }; // 훅이 살펴보지 못했다
    const files = seen(call);
    return files.length ? { files, late } : null;
  }

  function changeOf(call) {
    const base = { id: call.id, run: call.run, end: call.end_id ?? call.id, at: call.ended ?? call.began };
    if (call.data?.edit) {
      if (call.is_error) return null;
      const all = rootOf(call) ? inRoot(call) : []; // 폴더를 모르면 무엇을 고쳤는지도 모른다
      const files = all.filter(Boolean);
      return all.length && !files.length ? null : { ...base, edit: true, files: files.length ? files : null };
    }
    if (call.is_error && !call.work && (call.declined || call.exit_code === null)) return null; // 거부되어 돌지 않았다
    if (call.command) {
      if (call.kind === 'exec' && tools.has('mcp__hub__use_tool')) return null;
      const found = byShell(call);
      return found && { ...base, ...found, label: call.command };
    }
    const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(call.name) ?? [];
    return tool && server !== 'hub' && !tools.has(call.name) && MCP_WRITES.test(tool) ? { ...base, files: null, label: tool } : null;
  }
  return calls.map(changeOf).filter(Boolean);
}

// 이 고침이 통과한 기록보다 뒤인가. 도는 동안 고친 것도 뒤로 본다
function isAfter(hub, ids, change, proof) {
  if (change.id === proof.id) return change.late;
  // 다른 실행의 기록과는 읽은 순서가 바뀔 수 있어 시각도 본다. 훅이 적은 시작 시각이 허브가 읽은 때보다 정확하다
  if (change.end < proof.id) return change.run !== proof.run_id && change.at > (proof.since ?? proof.at);
  if (!change.edit || change.id > proof.id || change.run !== proof.run_id || !change.files || proof.since == null) return true;
  // 편집과 시험을 한 번에 불렀다. 편집이 끝난 뒤에 시험이 시작했음을 훅이 적어 두었으면 앞의 것이다
  const keptAt = (file) => hub.store.one(`SELECT max(kept_at) AS at FROM seats WHERE lower(path) = ? AND assignment_id IN (${marks(ids)})`, lower(file), ...ids).at;
  return !change.files.every((file) => { const at = keptAt(file); return at !== null && at < proof.since; });
}

// ── 설명 문서 ── 확장자로 정하지 않는다. 사람이 읽는 이름으로 맨 위에 있고, 그 확인이 도는 시험과 제품의 코드가 읽지 않는 것만 상관없다고 본다
const DOC = /^(readme|architecture|changelog|contributing|code_of_conduct|security|authors|license|licence)([._-][\w-]+)?(\.(md|markdown|rst|adoc|txt))?$/i;
const LOOKS_AT_DOCS = /prettier|markdown|remark|textlint|\bvale\b|spell|typos|lychee|\.mdx?\b|\bdocs?\b|\bpack\b|publish/i;
const TEST_PLACE = /(^|\/)(tests?|__tests__|specs?|e2e)\//i;
const TEST_NAME = /[._-](test|spec)\.\w+$|(^|\/)test_[^/]*$/i;
const READS = /\b(read|open|load|import|require|include|fetch|stat|exists|copy|cp|cat|resolve|join|url)\w*\b|=\s*(['"`])[^'"`]*\2\s*[;,)]?\s*$/i;
const COMMENT = /^\s*(\/\/|\/?\*|#|<!--|--\s)/;
const ANY_DOC = ['*.md', "'.md'", '".md"', '`.md`', '\\.md$'];

// 이 글이 적힌 줄들 [{ file, text }]. 찾을 수 없으면 null
function linesWith(root, name) {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))), GIT_OPTIONAL_LOCKS: '0' };
  const { status, stdout } = spawnSync('git', ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', 'grep', '-n', '-z', '-I', '-i', '--untracked', '-F', ...[name, ...ANY_DOC].flatMap((text) => ['-e', text]), '--', ':!*.md', ':!*.markdown', ':!*.rst'],
    { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
  if (status === 1) return [];
  return status === 0 ? stdout.split('\n').filter(Boolean).map((line) => { const [file, , ...text] = line.split('\0'); return { file, text: text.join('') }; }) : null;
}

// 시험 파일들과, 그것이 상대 경로로 부르는 시험 폴더의 도우미들
function withHelpers(root, files) {
  const found = new Set();
  const look = (file) => {
    if (found.has(file)) return;
    found.add(file);
    let text;
    try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch { return; }
    for (const [, to] of text.matchAll(/(?:from|import|require)\s*\(?\s*['"`](\.{1,2}\/[^'"`]+)['"`]/g)) {
      const next = ['', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '/index.js', '/index.ts'].map((end) => path.posix.join(path.posix.dirname(file), to) + end).find((name) => fs.statSync(path.join(root, name), { throwIfNoEntry: false })?.isFile());
      if (next && (TEST_PLACE.test(next) || TEST_NAME.test(next))) look(next);
    }
  };
  files.forEach(look);
  return found;
}

function readsDoc(root, command, doc, memo) {
  if (!isTestCommand(command)) return true;
  const segments = flatten(command).filter((segment) => segment.tokens.length);
  const cwd = segments[0].name === 'cd' && segments[0].args.length === 1 ? path.resolve(root, segments[0].args[0]) : root;
  const scripts = segments.map((segment) => scriptOf(segment.name, segment.args, cwd) ?? '');
  if ([command, ...scripts].some((text) => LOOKS_AT_DOCS.test(text) || text.toLowerCase().includes(doc.toLowerCase()))) return true;
  if (!memo.has(doc)) memo.set(doc, linesWith(root, doc));
  const lines = memo.get(doc);
  if (!lines) return true;
  // JS 시험 파일만 하나하나 적었으면 그 파일들과 도우미만 돈다. 폴더나 이름의 일부를 적었으면 무엇이 도는지 모른다
  const given = segments.filter((segment) => segment.name !== 'cd').flatMap((segment) => segment.args.filter((arg) => !arg.startsWith('-')));
  const isScript = (arg) => /\.[cm]?[jt]sx?$/.test(arg) && fs.statSync(path.resolve(cwd, arg), { throwIfNoEntry: false })?.isFile();
  const ran = given.length && given.every(isScript) ? withHelpers(root, given.map((arg) => inside(root, path.resolve(cwd, arg))).filter(Boolean)) : null;
  return lines.some(({ file, text }) => {
    if (TEST_PLACE.test(file) || TEST_NAME.test(file)) return !ran || ran.has(file);
    // 문서의 이름(README)을 읽는다는 낱말로 보지 않게 빼고 본다. 꾸러미 정보의 'readme = …' 는 결과를 바꾸지 않는다
    return text.toLowerCase().includes(doc.toLowerCase()) && READS.test(text.replace(/[\w.-]+\.\w+(?=['"`])/g, '')) && !COMMENT.test(text) && !/^\s*"?readme"?\s*[:=]/i.test(text);
  });
}

// 통과한 기록 뒤에 고친 것이 있으면 그 까닭을, 없으면 null 을 주는 함수. passed 는 견줄 기록 모두
function staleness(hub, assignment, checks, passed) {
  if (!passed.length) return () => null;
  const changes = changesAfter(hub, assignment, checks, { id: Math.min(...passed.map((record) => record.id)), at: Math.min(...passed.map((record) => record.since ?? record.at)) });
  const memo = new Map();
  const root = folderOf(hub, assignment);
  const ids = [assignment.id, ...descendantsOf(hub, assignment.id).map((item) => item.id)];
  const isApart = (files, command) => Boolean(root) && files.every((file) => DOC.test(file) && !readsDoc(root, command, file, memo));
  return (proof, command) => {
    const found = changes.filter((change) => isAfter(hub, ids, change, proof) && !(change.files && isApart(change.files, command)));
    if (!found.length) return null;
    const names = [...new Set(found.flatMap((change) => change.files ?? [String(change.label ?? '무엇인지 알 수 없음').replace(/\s+/g, ' ').slice(0, 60)]))];
    return `통과한 뒤에 고친 것이 있음(${names.slice(0, LISTED).join(', ')}${names.length > LISTED ? ` 밖 ${names.length - LISTED}개` : ''}). 고친 뒤의 내용으로 다시 돌려 통과해야 함`;
  };
}

// 보고의 확인 항목 → 서버가 인정한 등급을 붙인 항목
export function verifyChecks(hub, assignment, checks) {
  const records = recordsOf(hub, assignment.id);
  const proofs = checks.map((check) => (check.level === '판단' || check.exitCode ? null : prove(records, check)));
  const staleOf = staleness(hub, assignment, checks, proofs.flatMap((proof) => proof?.record ?? []));
  return checks.map((check, index) => {
    const wanted = assignment.checks.find((item) => item.id === check.id);
    const base = { ...check, what: wanted?.what ?? check.what ?? '', claimed: check.level, minLevel: wanted?.minLevel ?? null };
    const done = (level, reason = null) => ({ ...base, level, reason, short: Boolean(base.minLevel) && rank(level) < rank(base.minLevel) });
    if (check.level === '판단') return done('판단');
    if ((check.exitCode ?? 0) !== 0) return done('판단', `보고한 종료 코드 ${check.exitCode}`);
    const proof = proofs[index];
    if (!proof.ok) return done('판단', proof.note);
    const stale = staleOf(proof.record, check.command.trim());
    if (stale) return done('판단', stale);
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
