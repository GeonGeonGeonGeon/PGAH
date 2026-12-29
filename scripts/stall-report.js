// 임시 도구(문제 #4). '헛도는 것 같음' 이 언제 어느 배정에 왜 떴을지 기록에서 추려 글 파일 하나로 남긴다. 원인을 가리면 지운다.
// 실행: node scripts/stall-report.js
// 판정은 server/core/stall.js 와 runs.js 의 규칙을 옮겨 적었다. 그쪽을 고쳐도 예전에 왜 떴는지가 달라지지 않게, 불러다 쓰지 않는다.
// 명령·글·오류의 원문은 남기지 않는다. 아는 낱말만 적고 나머지는 이 파일 안에서만 견줄 수 있는 해시로 바꾼다. 토큰과 세션 번호는 조회하지 않는다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BASE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.resolve(process.env.HUB_DATA ?? path.join(BASE, 'data'));
const FILE = path.join(DATA, 'hub.db');
const FOCUS = 78; // 이 배정은 날짜와 상관없이 모두 본다
const DAYS = 7;
const MAX_RUNS = 400;
const MAX_CHARS = 45_000;

// ── 옮겨 적은 판정 규칙 ──
const WINDOW = 12;
const SAME_CALLS = 4;
const SAME_ERRORS = 3;
const SIGNATURE_CUT = 600;
const INPUT_CUT = 1500;
const DEFAULTS = { stallIdleMs: 900_000, sweepMs: 5000, codexHoldMs: 60_000 };
const errorKey = (text) => String(text ?? '').slice(0, 300).replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const most = (values) => {
  const counts = new Map();
  let best = { value: null, count: 0 };
  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);
    if (count > best.count) best = { value, count };
  }
  return best;
};
// 되풀이와 같은 오류만 본다. 진척 없음은 시각의 문제라 replay 가 따로 본다
function detect(window) {
  const call = most(window.map((item) => item.signature));
  if (call.count >= SAME_CALLS) return { kind: 'repeat', group: window.filter((item) => item.signature === call.value) };
  const errors = window.filter((item) => item.error !== null);
  const error = most(errors.map((item) => errorKey(item.error)));
  if (error.count >= SAME_ERRORS) return { kind: 'error', group: errors.filter((item) => errorKey(item.error) === error.value) };
  return null;
}
const KINDS = { repeat: '같은 호출 되풀이', error: '같은 오류', idle: '진척 없음' };

// ── 읽기 ──
class Told extends Error {}

function readAll(DatabaseSync) {
  if (!fs.existsSync(FILE)) throw new Told('허브의 기록 파일이 없습니다. 허브가 설치된 폴더에서 실행했는지 확인해 주세요');
  // 허브가 꺼져 있으면 곁 파일(-wal)이 없다. 그때 보통으로 열면 곁 파일이 새로 생기므로, 파일 하나만 보는 방식으로 연다
  const sidecar = () => fs.existsSync(`${FILE}-wal`);
  for (let left = 3; ; left -= 1) {
    const alone = !sidecar();
    const url = pathToFileURL(FILE);
    if (alone) url.searchParams.set('immutable', '1');
    let db;
    try {
      db = new DatabaseSync(alone ? url : FILE, { readOnly: true, timeout: 10_000 });
      db.exec('BEGIN'); // 읽는 동안 허브가 써도 한 시점의 기록만 본다. 허브의 쓰기는 막지 않는다
      const found = query(db);
      if (!left || !alone || !sidecar()) return found; // 읽는 사이 허브가 켜졌으면 다시 읽는다
    } catch (error) {
      if (left && alone && sidecar()) continue;
      const code = error.errcode ?? 0;
      if ([5, 6].includes(code & 255)) throw new Told('허브가 기록을 쓰는 중이라 읽지 못했습니다. 잠시 뒤에 다시 실행해 주세요');
      if ([11, 26].includes(code & 255)) throw new Told('기록 파일이 손상됐거나 허브의 기록이 아닙니다');
      if (/no such (table|column)/.test(error.message)) throw new Told('기록 파일에 필요한 내용이 없습니다. 허브를 한 번 켰다가 다시 실행해 주세요');
      throw new Told(`기록 파일을 열지 못했습니다(번호 ${code || error.code || '없음'})`);
    } finally { try { db?.close(); } catch { /* 이미 닫힘 */ } }
  }
}

function query(db) {
  const now = Date.now();
  const saved = db.prepare(`SELECT json_extract(value_json, '$.stallIdleMs') AS stallIdleMs, json_extract(value_json, '$.sweepMs') AS sweepMs,
    json_extract(value_json, '$.codexHoldMs') AS codexHoldMs FROM settings WHERE key = 'config'`).get() ?? {};
  const config = Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) => [key, Number(saved[key]) || value]));
  const since = now - DAYS * 86_400_000;
  const wanted = '(r.assignment_id = ? OR r.stall_json IS NOT NULL OR coalesce(r.ended_at, r.started_at) >= ?)';
  const total = db.prepare(`SELECT count(*) AS n FROM runs r WHERE ${wanted}`).get(FOCUS, since).n;
  const runs = db.prepare(`SELECT r.id, r.issue_id, r.assignment_id, r.provider, r.outcome, r.started_at, r.ended_at,
      json_extract(r.stall_json, '$.kind') AS stall_kind, json_extract(r.stall_json, '$.at') AS stall_at, json_extract(r.stall_json, '$.kept') AS stall_kept, a.role
    FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE ${wanted}
    ORDER BY (r.assignment_id = ?) DESC, (r.stall_json IS NOT NULL) DESC, r.id DESC LIMIT ${MAX_RUNS}`).all(FOCUS, since, FOCUS);
  const events = db.prepare(`SELECT id, at, kind, call_id, name, command, signature, is_error, exit_code,
      json_extract(data_json, '$.edit') AS edit, json_extract(data_json, '$.sub') AS sub, json_extract(data_json, '$.input') AS input,
      CASE WHEN kind = 'tool_result' THEN json_extract(data_json, '$.text') END AS text
    FROM events WHERE run_id = ? AND kind IN ('tool', 'tool_result', 'text') ORDER BY id`);
  const asks = db.prepare("SELECT status, detached, created_at, decided_at FROM approvals WHERE run_id = ? AND kind = 'danger' ORDER BY id");
  for (const run of runs) { run.events = events.all(run.id); run.asks = asks.all(run.id); }
  return { now, config, total, runs };
}

// ── 다시 돌려 보기 ──
function replay(run, { now, config }) {
  const end = run.ended_at ?? now;
  const calls = [];
  const byId = new Map();
  const seen = new Set();
  // 위험 명령 확인을 기다린 구간. 오래 붙들지 못하는 CLI(Codex)는 정해진 시간 뒤 턴을 끝낸다
  const asks = run.asks.map((ask) => ({
    from: Math.max(run.started_at, ask.created_at),
    to: Math.min(end, ask.decided_at ?? end, ask.detached && run.provider === 'codex' ? ask.created_at + config.codexHoldMs : end),
  })).filter((ask) => ask.to > ask.from);
  const points = [
    { at: run.started_at, order: -1 },
    ...run.events.map((event) => ({ at: event.at, order: event.id, event })),
    // 허용이나 거부를 누르면 진척으로 친다
    ...run.asks.filter((ask) => ['approved', 'rejected'].includes(ask.status)).map((ask) => ({ at: ask.decided_at, order: Infinity, progress: true })),
    ...asks.flatMap((ask) => [{ at: ask.from, order: Infinity }, { at: ask.to, order: Infinity }]),
  ].filter((point) => point.at <= end).sort((a, b) => a.at - b.at || (a.order === b.order ? 0 : a.order - b.order));

  let progressAt = run.started_at;
  const spans = [];
  const add = (found, from, to) => {
    const last = spans.at(-1);
    // 점검은 5초마다 하므로 그보다 짧게 풀린 것은 이어진 것으로 본다
    if (last?.kind === found.kind && from - last.to < config.sweepMs) { last.to = to; last.idleMs = Math.max(last.idleMs ?? 0, found.idleMs ?? 0); } else spans.push({ ...found, from, to });
  };
  points.forEach((point, i) => {
    const { event } = point;
    if (point.progress || event?.kind === 'text') progressAt = point.at;
    if (event?.kind === 'tool') {
      const isNew = !seen.has(event.signature);
      if (event.edit || isNew) progressAt = point.at;
      seen.add(event.signature);
      const call = { ...event, n: calls.length, error: null, result: null, isNew };
      calls.push(call);
      byId.set(event.call_id, call);
    }
    if (event?.kind === 'tool_result' && byId.has(event.call_id)) {
      const call = byId.get(event.call_id);
      call.result = event;
      if (event.is_error) call.error = event.text;
      // Codex 는 끝날 때 같은 호출을 한 번 더 알린다. 수정이면 그때도 진척으로 친다
      if (run.provider === 'codex' && call.edit) progressAt = point.at;
    }
    const next = points[i + 1]?.at ?? end;
    if (next <= point.at || asks.some((ask) => ask.from <= point.at && point.at < ask.to)) return;
    const window = calls.slice(-WINDOW);
    const found = detect(window);
    if (found) { add({ ...found, window, last: calls.length }, point.at, next); return; }
    const from = Math.max(point.at, progressAt + config.stallIdleMs);
    if (from < next) add({ kind: 'idle', progressAt, idleMs: next - progressAt, last: calls.length }, from, next);
  });
  return { calls, spans: spans.map((item) => ({ ...item, run, calls, brief: item.to - item.from < config.sweepMs })) };
}

// ── 가려서 적기 ──
const salt = crypto.randomBytes(32); // 실행마다 달라서, 해시를 보고 원문을 맞혀 볼 수 없다
const hash = (text) => crypto.createHmac('sha256', salt).update(String(text ?? '')).digest('hex').slice(0, 6);
const words = (text) => new Set(text.split(' '));

const TOOLS = words('Bash PowerShell Read Write Edit MultiEdit NotebookEdit Grep Glob WebSearch WebFetch Agent Task TodoWrite ToolSearch Skill BashOutput KillShell Monitor SendMessage StructuredOutput TaskCreate TaskUpdate TaskList TaskGet TaskOutput TaskStop shell apply_patch');
const HUB = words('accept answer ask_up ask_user delegate find_issues find_memory propose_agent propose_plan raise_failure read_report report save_issue send_back split_issue suggest_memory use_tool');
function toolName(name) {
  if (TOOLS.has(name)) return name;
  const hub = /^mcp__hub__(\w+)$/.exec(name ?? '')?.[1];
  if (hub) return `허브 도구 ${HUB.has(hub) ? hub : hash(hub)}`;
  return `${/^mcp__/.test(name ?? '') ? '연결된 도구' : '그 밖의 도구'} ${hash(name)}`;
}

const PROGRAMS = words('git node npm npx pnpm yarn python python3 py pip cargo go dotnet java mvn gradle docker gh curl wget ls cat head tail sed awk grep rg find sort uniq wc echo printf cd pwd cp mv rm mkdir rmdir touch chmod diff tee xargs sleep timeout true false for while do done if then else fi kill taskkill tasklist ps start cmd bash sh powershell pwsh where which type dir vite eslint tsc prettier jest vitest pytest make sqlite3 jq tr cut stat du df env export cygpath ssh scp tar unzip zip seq date read wait codex claude get-content select-string get-childitem get-item get-process get-date get-command test-path remove-item copy-item move-item new-item set-content add-content out-file out-null out-string write-output write-host start-process stop-process start-sleep wait-process select-object where-object foreach-object sort-object measure-object invoke-webrequest invoke-restmethod convertto-json convertfrom-json join-path resolve-path set-location format-table format-list get-ciminstance get-nettcpconnection');
const VERBS = {
  git: words('status diff log show add commit push pull fetch checkout switch branch stash reset clean restore ls-files rev-parse blame init config worktree merge rebase tag grep cat-file'),
  npm: words('test run install ci exec start ls view pack audit build'), pnpm: words('test run install exec build'), yarn: words('test run install build'),
  npx: words('vite eslint tsc prettier jest vitest'), vite: words('build preview'), docker: words('build run ps logs exec compose'), gh: words('pr issue run api release'),
  cargo: words('build test run check'), go: words('build test run'), dotnet: words('build test run'), node: words('--test --check -c -e -p'), python: words('-m -c'), python3: words('-m -c'),
};
const SCRIPT = /(\.test)?\.(js|mjs|cjs|ts|tsx|jsx|py|ps1|sh|json|md|css|html|sql|db|txt|log)$/i;

function commandKind(command) {
  const [body, ...rest] = String(command).split('<<'); // 뒤는 파일에 넣을 내용이다
  const flat = body.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, (whole, a, b) => {
    const text = a ?? b;
    const name = text.split(/[\\/]/).at(-1).replace(/\.(exe|cmd)$/i, '');
    return PROGRAMS.has(name.toLowerCase()) ? name : `x${SCRIPT.exec(text)?.[0] ?? ''}`;
  });
  const parts = flat.split(/&&|\|\||[;|\n&(){}]/).map((part) => part.trim()).filter(Boolean).map((part) => {
    const tokens = part.split(/\s+/);
    while (tokens.length && /^[\w$:]+=/.test(tokens[0])) tokens.shift();
    if (!tokens.length) return null;
    const name = tokens[0].split(/[\\/]/).at(-1).replace(/\.(exe|cmd)$/i, '').toLowerCase();
    if (!PROGRAMS.has(name)) return '(그 밖의 명령)';
    const verb = tokens.slice(1).find((token) => VERBS[name]?.has(token));
    const number = ['sleep', 'timeout'].includes(name) && /^\d{1,5}[smh]?$/.test(tokens[1] ?? '') ? tokens[1] : null;
    const file = tokens.slice(1).map((token) => SCRIPT.exec(token)?.[0].toLowerCase()).find(Boolean);
    return [name, verb, number, file && `*${file}`].filter(Boolean).join(' ');
  }).filter(Boolean);
  const kinds = [...new Set(parts)];
  return `${kinds.slice(0, 5).join(' + ') || '(그 밖의 명령)'}${kinds.length > 5 ? ` 외 ${kinds.length - 5}가지` : ''}${rest.length ? ' (긴 입력 붙음)' : ''}`;
}

const ERRORS = [
  [/허브 훅 오류/, '허브 훅 오류'], [/사용자가 거부/, '사용자가 거부함'], [/사용자 확인을 기다/, '사용자 확인을 기다림'], [/작업자가 맡아/, '작업자가 맡은 파일이라 막음'], [/경로 밖|고칠 수 없는 위치/, '경로 밖이라 막음'],
  [/셸로 쓰지 말고/, '셸로 파일을 써서 막음'], [/는 사용자가 직접 합니다/, '커밋 따위라 막음'], [/허브의 내부 주소/, '허브 폴더라 막음'], [/알 수 없어 실행하지 않았|볼 수 없어 실행하지 않았/, '알 수 없는 명령이라 막음'], [/문법 오류가 있습니다/, '고친 파일에 문법 오류'],
  [/has not been read|must (be )?read/i, '읽지 않은 파일을 고치려 함'], [/String to replace not found/i, '바꿀 글을 못 찾음'], [/modified since/i, '그 사이 파일이 바뀜'], [/does not exist|No such file|cannot find (the )?(path|file)|찾을 수 없/i, '파일이 없음'],
  [/exceeds maximum|too large/i, '너무 큼'], [/timed? ?out|시간 초과/i, '시간 초과'], [/InputValidationError|invalid (arguments|input)/i, '입력 모양이 틀림'], [/not recognized|command not found|인식되지 않/i, '없는 명령'],
  [/permission denied|access is denied|액세스가 거부/i, '권한 없음'], [/AssertionError|ERR_ASSERTION/, '시험 확인 실패'], [/^(# |ℹ )?fail [1-9]/m, '시험 실패가 있음'], [/^\s*(✖|not ok) /m, '시험 실패 표시'], [/^(▶|✔|TAP version|ok \d|ℹ)/m, '시험 출력'],
  ...['SyntaxError', 'TypeError', 'ReferenceError', 'RangeError', 'ERR_MODULE_NOT_FOUND', 'ParserError', 'CommandNotFoundException', 'ENOENT', 'EPERM', 'EACCES', 'EBUSY', 'EEXIST', 'ENOTEMPTY', 'EADDRINUSE', 'ECONNREFUSED', 'ETIMEDOUT', 'SQLITE_BUSY'].map((name) => [new RegExp(`\\b${name}\\b`), name]),
];
const errorKind = (text) => {
  const found = ERRORS.filter(([pattern]) => pattern.test(text ?? '')).map(([, label]) => label);
  const rest = String(text ?? '').replace(/^Exit code \d+/, '').trim();
  return found.length ? found.slice(0, 4).join(', ') : rest ? '분류하지 못한 오류' : '내용 없는 오류';
};

const two = (value) => String(value).padStart(2, '0');
const clock = (at) => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
const day = (at) => { const d = new Date(at); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const lasting = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}초` : s < 3600 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`; };
const ROLES = { owner: '오너', lead: '담당', worker: '작업자', verifier: '검증자' };
const PROVIDERS = { claude: 'Claude', codex: 'Codex' };
const OUTCOMES = { reported: '보고함', done: '턴을 끝냄', stopped: '멈춰짐', limit: '한도', lost: '도중에 사라짐', wait: '바깥 문제로 기다림', error: '오류' };

const callName = (call) => `${toolName(call.name)}${call.command ? ` · ${commandKind(call.command)}` : ''}`;
function callLine(call, mark = ' ') {
  const { result } = call;
  const ended = !result ? '결과 없음'
    : `${lasting(result.at - call.at)} 뒤 ${result.is_error ? `실패${result.exit_code != null ? `(종료 ${result.exit_code})` : ''}: ${errorKind(result.text)}` : '성공'} · 결과 ${hash(result.text)}`;
  return `  ${mark} ${clock(call.at)} ${callName(call)}${call.edit ? ' [수정]' : ''}${call.sub ? ' [하위 AI]' : ''} · 호출 ${hash(call.signature)} · ${ended}`;
}

// ── 원인을 가릴 단서 ──
const distinct = (values) => new Set(values).size;
const samePrefix = (texts) => { let n = 0; while (n < texts[0].length && texts.every((text) => text[n] === texts[0][n])) n += 1; return n; };

function clues({ kind, group, run, calls, from, progressAt, idleMs }, { edits, beats }) {
  const lines = [];
  if (group) {
    const gaps = group.slice(1).map((call, i) => edits.filter((edit) => edit.at > group[i].at && edit.at < call.at));
    const counts = (own) => gaps.map((gap) => gap.filter((edit) => (edit.runId === run.id) === own).length).join(', ');
    lines.push(`되풀이 사이마다 이 실행이 파일을 고친 횟수: ${counts(true)} / 다른 실행이 고친 횟수: ${counts(false)}`);
  }
  if (kind === 'repeat') {
    const inputs = group.map((call) => call.input ?? '');
    lines.push(group[0].signature.length < SIGNATURE_CUT ? '입력이 짧아 끝까지 견줬고, 정말 같은 호출임'
      : distinct(inputs) > 1 ? `앞 ${SIGNATURE_CUT}자만 같고 뒤는 다름: 실제로는 서로 다른 입력 ${distinct(inputs)}가지`
        : `${SIGNATURE_CUT}자에서 잘렸지만 ${inputs.some((input) => input.length >= INPUT_CUT) ? `${INPUT_CUT}자까지는 같음(그 뒤는 기록이 없어 모름)` : '남은 입력까지 모두 같음'}`);
    const results = group.filter((call) => call.result).map((call) => call.result);
    lines.push(`끝난 ${results.length}번의 결과는 ${distinct(results.map((result) => result.text))}가지, 그중 실패 ${results.filter((result) => result.is_error).length}번`);
  }
  if (kind === 'error') {
    const texts = group.map((call) => String(call.error));
    lines.push(`오류를 낸 호출은 ${distinct(group.map((call) => call.signature))}가지, 오류 글 전체는 ${distinct(texts)}가지(길이 ${texts.map((text) => text.length).join(', ')}자. 기록은 2000자까지)`);
    lines.push(distinct(texts) === 1 ? '오류 글이 끝까지 같음' : `글자 그대로 같은 것은 앞 ${samePrefix(texts)}자. 판정이 보는 앞 300자는 ${distinct(texts.map((text) => text.slice(0, 300))) > 1 ? '숫자나 띄어쓰기만 다름' : '똑같고 그 뒤가 다름'}`);
  }
  if (kind === 'idle') {
    lines.push(`마지막 진척 ${clock(progressAt)}, 진척 없이 가장 길게 ${lasting(idleMs)}`);
    const waiting = calls.filter((call) => call.at <= from && (!call.result || call.result.at > from));
    for (const call of waiting.slice(-3)) lines.push(`결과를 기다리던 호출: ${callName(call)}, ${clock(call.at)} 시작, ${call.result ? `${lasting(call.result.at - call.at)} 걸려 ${call.result.is_error ? '실패로' : '정상으로'} 끝남` : '끝난 기록 없음'}`);
    if (!waiting.length) lines.push('결과를 기다리던 호출 없음(AI 가 생각 중이었거나 멈춰 있었음)');
    lines.push(`마지막 진척 뒤, 앞서 한 것과 같아서 진척으로 치지 않은 호출: ${calls.filter((call) => call.at > progressAt && call.at <= from && !call.isNew && !call.edit).length}번`);
    lines.push(`그동안 다른 실행의 기록: ${beats.filter((beat) => beat.runId !== run.id && beat.at > progressAt && beat.at < progressAt + idleMs).length}개(0개면 PC 가 잠들었거나 다른 일이 없었음)`);
  }
  return lines;
}

function detail(item, all) {
  const { run, calls, last } = item;
  const before = calls.slice(Math.max(0, last - (item.group ? WINDOW : 6)), last);
  return [
    `■ ${day(item.from)} ${clock(item.from)} · 배정 #${run.assignment_id}(${ROLES[run.role] ?? '기타'}, 문제 #${run.issue_id}) · 실행 #${run.id} · ${KINDS[item.kind]}`,
    `  떠 있던 시간: ${lasting(item.to - item.from)}${item.brief ? '(너무 짧아 화면에는 안 보였을 수 있음)' : ''} · ${PROVIDERS[run.provider] ?? '기타'} · 실행의 끝: ${run.ended_at ? OUTCOMES[run.outcome] ?? '기타' : '아직 도는 중으로 적혀 있음'}`,
    ...clues(item, all).map((line) => `  - ${line}`),
    '  앞뒤 호출(* 는 판정에 걸린 것, ─ 는 표시가 뜬 때):',
    ...before.map((call) => callLine(call, item.group?.some((one) => one.n === call.n) ? '*' : ' ')),
    `  ─ ${clock(item.from)}`,
    ...calls.slice(last, last + 3).map((call) => callLine(call)),
  ].join('\n');
}

// ── 결과 글 ──
function write({ now, config, total, runs }) {
  const done = runs.map((run) => ({ run, ...replay(run, { now, config }) }));
  const all = {
    edits: done.flatMap(({ run, calls }) => calls.filter((call) => call.edit).map((call) => ({ runId: run.id, at: call.at }))),
    beats: runs.flatMap((run) => run.events.map((event) => ({ runId: run.id, at: event.at }))),
  };
  const items = done.flatMap((one) => one.spans).sort((a, b) => b.from - a.from);
  const count = (list) => Object.keys(KINDS).map((kind) => `${KINDS[kind]} ${list.filter((item) => item.kind === kind).length}번`).join(' · ');
  const focus = done.filter(({ run }) => run.assignment_id === FOCUS);
  const live = runs.filter((run) => run.stall_kind);
  const flagged = done.filter((one) => one.spans.length).sort((a, b) => b.run.id - a.run.id);
  const lines = [
    "'헛도는 것 같음' 표시를 살펴본 결과",
    `만든 때: ${day(now)} ${clock(now)}`,
    `범위: 최근 ${DAYS}일의 실행과 배정 #${FOCUS} 의 모든 실행, 모두 ${runs.length}개${total > runs.length ? `(너무 많아 오래된 ${total - runs.length}개는 뺌)` : ''}`,
    `기준: 최근 ${WINDOW}번 중 같은 호출 ${SAME_CALLS}번, 같은 오류 ${SAME_ERRORS}번, 진척 없이 ${lasting(config.stallIdleMs)}`,
    "원문은 담지 않았습니다. '호출'과 '결과' 뒤의 여섯 글자는 같은 것인지 가리는 표시입니다.",
    '', '[까닭별 횟수]', count(items), `이 가운데 너무 짧아 화면에 안 보였을 수 있는 것: ${items.filter((item) => item.brief).length}번`,
    '', '[지금 떠 있는 표시]', ...(live.length ? live.map((run) => {
      const same = items.some((item) => item.run === run && item.kind === run.stall_kind && item.to === now);
      return `배정 #${run.assignment_id} · 실행 #${run.id} · ${KINDS[run.stall_kind] ?? '기타'} · ${day(run.stall_at)} ${clock(run.stall_at)} 부터${run.stall_kept ? ' · 그대로 두기를 누름' : ''} · 다시 돌려 본 결과와 ${same ? '같음' : '다름'}`;
    }) : ['없음']),
    '', `[배정 #${FOCUS}]`, focus.length ? `실행 ${focus.length}개 · ${count(focus.flatMap((one) => one.spans))}` : '기록이 없음',
    '', '[표시가 떴을 실행]', ...(flagged.length ? flagged.slice(0, 80).map(({ run, calls, spans }) => `배정 #${run.assignment_id} · 실행 #${run.id} · ${day(run.started_at)} ${clock(run.started_at)} 시작, ${lasting((run.ended_at ?? now) - run.started_at)} · 호출 ${calls.length}번 · ${count(spans)}`) : ['없음']),
    ...(flagged.length > 80 ? [`외 ${flagged.length - 80}개`] : []),
    '', '[자세히]',
  ];

  // #78 과 지금 떠 있는 것을 먼저, 나머지는 까닭마다 고르게 최근 것부터 담는다
  const first = items.filter((item) => item.run.assignment_id === FOCUS || item.run.stall_kind);
  const groups = Object.keys(KINDS).map((kind) => items.filter((item) => item.kind === kind && !first.includes(item)));
  const mixed = Array.from({ length: Math.max(...groups.map((group) => group.length)) }, (_, i) => groups.map((group) => group[i]).filter(Boolean)).flat();
  let size = lines.join('\n').length;
  let shown = 0;
  for (const item of [...first, ...mixed]) {
    const text = detail(item, all);
    if (size + text.length > MAX_CHARS) break;
    lines.push(text, '');
    size += text.length + 2;
    shown += 1;
  }
  if (!items.length) lines.push('없음');
  if (shown < items.length) lines.push(`파일이 너무 길어져 ${items.length - shown}건은 자세히 적지 않았습니다.`);
  return { text: `${lines.join('\n').trimEnd()}\n`, count: items.length };
}

// 프로젝트와 data 폴더 밖의 찾기 쉬운 곳에 둔다
function save(text, now) {
  const inside = (dir) => [BASE, DATA].some((root) => { const relative = path.relative(root, dir); return !relative || (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative)); });
  const name = `헛돎-기록-${day(now).replaceAll('-', '')}-${clock(now).replaceAll(':', '')}.txt`;
  const home = os.homedir();
  for (const dir of [path.join(home, 'Downloads'), path.join(home, 'Desktop'), home]) {
    if (!fs.existsSync(dir) || inside(dir)) continue;
    for (let i = 1; i < 10; i += 1) {
      const file = path.join(dir, i === 1 ? name : name.replace('.txt', `-${i}.txt`));
      try { fs.writeFileSync(file, text, { flag: 'wx' }); return file; } catch (error) { if (error.code !== 'EEXIST') break; }
    }
  }
  throw new Told('결과 파일을 둘 곳을 찾지 못했습니다. 다운로드 폴더에 파일을 만들 수 있는지 확인해 주세요');
}

try {
  const sqlite = await import('node:sqlite').catch(() => { throw new Told('Node.js 가 오래됐습니다. Node.js 26 이상을 설치한 뒤 다시 실행해 주세요'); });
  console.log('기록을 읽고 있습니다. 잠시만 기다려 주세요…');
  const found = readAll(sqlite.DatabaseSync);
  if (!found.runs.length) throw new Told(`허브에 최근 ${DAYS}일 동안 일한 기록이 없습니다`);
  const { text, count } = write(found);
  const file = save(text, found.now);
  console.log(`\n끝났습니다. 표시가 떴을 때를 ${count}번 찾았습니다.\n결과 파일: ${file}\n이 파일을 허브의 이 문제에 붙여 주세요. 명령과 글의 원문, 비밀번호 같은 것은 담지 않았습니다.`);
} catch (error) {
  const why = error instanceof Told ? error.message : `프로그램에 문제가 있습니다. 이 글을 허브의 이 문제에 붙여 주세요(${error.name}, ${/stall-report\.js:\d+/.exec(error.stack ?? '')?.[0] ?? '자리 모름'})`;
  console.error(`\n결과를 만들지 못했습니다: ${why}`);
  process.exitCode = 1;
}
