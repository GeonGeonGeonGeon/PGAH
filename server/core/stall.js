// 헛돌기 판정(7장). 알리기만 하고 멈추지 않는다. 하위 결과·답변·충전을 기다리는 배정은 실행 중이 아니므로 세지 않는다.
// 고치고 다시 시험하기, 이미 풀린 오류, 오래 걸리는 명령은 정상이다. 그것과 진짜 헛돌기를 여기서 가린다.
import crypto from 'node:crypto';
import { flatten } from '../shared/commands.js';
import { effectOf } from '../shared/effects.js';
import { patchedFiles } from '../shared/patch.js';
import { touches } from '../shared/touches.js';

const WINDOW = 12;
const WIDE = 20; // 글자만 바꾼 되풀이는 사이에 읽기가 끼므로 조금 더 넓게 본다
const SAME_CALLS = 4;
const SAME_ERRORS = 3;
const QUIET = 1 / 3; // 기준 시간의 마지막 이만큼 동안 CPU 도 출력도 그대로면 멈춘 명령으로 본다
const EARLY = 2 / 3; // 기준 시간이 되기 전이라도 이만큼 지났고 LONG_QUIET 만큼 내내 조용했으면 알린다
const LONG_QUIET = 8 / 15;
const USUAL = 3; // 전에 이만큼 성공한 명령이면 얼마나 걸리는지 안다
const MUCH_SLOWER = 5; // 재지 못해도 그때 걸린 시간의 이 배를 넘기면 더 긴 기준까지 기다리지 않는다
const SILENT_MS = 60 * 60_000; // CPU 만 쓰고 아무것도 내보내지 않으면 끝나지 않는 반복일 수 있다
const SLOWER = 1.5; // 같은 명령이 전에 걸린 시간의 이 배까지는 기다린다
const LONGEST_MS = 2 * 60 * 60_000; // Claude 의 명령은 길어야 이만큼이다. 더 긴 기록은 앞 버전이 허브가 꺼진 시간까지 센 것이다
const AWAY_MS = 10 * 60_000; // 허브는 몇 초마다 점검한다. 이만큼 건너뛰었으면 PC 가 잠들었던 것이다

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
const short = (text) => { const flat = String(text ?? '').replace(/\s+/g, ' ').trim(); return flat.length > 100 ? `${flat.slice(0, 100)}…` : flat; };
// 숫자만 다른 오류는 같은 오류로 본다
export const errorKey = (text) => String(text ?? '').slice(0, 300).replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

// 호출 하나: { signature, command, label, edit, moved, ended, error, failure }. ended 는 끝난 시각(도는 중이면 null), error 는 실패했을 때의 글,
// moved 는 셸로 파일을 바꾸는 명령인지(changesFiles), failure 는 자르기 전의 글로 만든 오류의 표식(failureOf)
const succeeded = (item) => item.error === null && item.ended != null;
const editDone = (item) => Boolean(item.edit || item.moved) && succeeded(item);
const nameOf = (item) => item.command ?? item.signature;

// 셸로 프로젝트의 파일을 옮기거나 지우거나 되돌리거나 다듬는 명령인가. 내용을 셸로 쓰는 것은 훅이 막는다
export function changesFiles(command, root) {
  try {
    if (/^\s*apply_?patch\b/.test(command) && patchedFiles(command).length) return true;
    const { files, scopes } = touches(command, root);
    return files.length + scopes.length > 0;
  } catch { return false; } // 읽을 수 없는 명령이다. 고친 것으로 보지 않는다
}

const NUMBER = /\d+(\.\d+)*/g;
const NOISE = /\x1b\[[\d;]*m|\b0x[\da-f]+\b|\b(?=[\da-f-]*\d)[\da-f]{8,}(?:-[\da-f]{4,})*\b/gi; // 색, 주소, 돌릴 때마다 새로 짓는 번호
const TIME = /\(?\b\d+(\.\d+)? ?(ms|µs|s|m|sec(ond)?s?|min(ute)?s?)\b\)?/gi;
const PASSED = /^([✔✓√]|ok \d|PASS\b)/;
// 실패한 시험의 이름을 적은 줄. '시험 1' 과 '시험 2' 는 다른 시험이므로 숫자를 남기고, 걸린 시간과 순서 번호만 없앤다
const NAMED = /^([✖✗✘✕×⨯●]|not ok \d|FAIL|-+ FAIL|\d+\) )/;
const FAILED = /error|fail|not ok|assert|expected|received|오류|실패/i;

// 같은 오류인지 견주는 표식. 시험 출력은 앞부분이 늘 같고 실패는 뒤에 적히므로 전체에서 실패를 적은 줄을 모두 모은다.
// 통과한 줄과 줄의 순서는 돌릴 때마다 달라질 수 있어 보지 않는다. 실패를 적은 줄을 알아보지 못하면 글 전체가 같아야 같은 오류다
export function failureOf(text) {
  const [named, failed, others] = [new Set(), new Set(), []];
  for (const raw of String(text ?? '').replace(NOISE, '#').split(/[\r\n]+/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line || PASSED.test(line)) continue;
    if (NAMED.test(line)) named.add(line.replace(/^(not ok )?\d+\)? /, '$1').replace(TIME, '').trim());
    else if (FAILED.test(line)) failed.add(line.replace(NUMBER, '#'));
    else others.push(line.replace(NUMBER, '#'));
  }
  // 이름이 있으면 어느 시험인지 안다. 이름 없이 'SyntaxError' 만 있으면 어디인지 적힌 앞부분도 본다
  const rest = named.size ? '' : failed.size ? others.join('\n').slice(0, 300) : others.join('\n');
  return crypto.createHash('sha256').update([rest, ...[...named, ...failed].sort()].join('\n')).digest('hex').slice(0, 16);
}
// 표식이 없는 앞 버전의 기록은 2000자에서 잘려 있다. 걸린 시간의 자릿수만 달라도 잘린 곳이 밀리므로, 숫자를 없앤 뒤 같은 길이에서 다시 자르고 잘린 마지막 줄은 뺀다
const failureIn = (text) => failureOf(text.length < 2000 ? text : text.replace(NUMBER, '#').slice(0, 1600).replace(/\n[^\n]*$/, ''));

function repeatedError(recent, edited) {
  const list = recent.flatMap((item, index) => {
    // 뒤에 같은 명령이 성공했으면 풀린 오류다
    if (item.error === null || recent.slice(index + 1).some((later) => succeeded(later) && nameOf(later) === nameOf(item))) return [];
    if (item.error.replace(/^Exit code \d+/, '').trim()) return [{ item, key: `글 ${item.failure ?? failureIn(item.error)}` }];
    // 글이 없으면 무슨 오류인지 모른다. 고친 것 없이 같은 명령이 또 실패했을 때만 같은 것으로 본다
    return index > edited ? [{ item, key: `명령 ${nameOf(item)}`, silent: true }] : [];
  });
  const { value, count } = most(list.map((entry) => entry.key));
  if (count < SAME_ERRORS) return null;
  const { item, silent } = list.findLast((entry) => entry.key === value);
  return { kind: 'error', text: silent ? `같은 명령이 ${count}번 말없이 실패함: ${short(item.label)}` : `같은 오류가 ${count}번 나옴: ${short(item.error)}` };
}

// ── 글자만 조금씩 바꾼 되풀이 ── 잘못 알리는 것이 놓치는 것보다 나쁘다. 대상(파일·이름·코드)이 다르면 다른 일로 본다
const WAITS = /^(sleep|start-sleep)$/;
const SAYS = /^(echo|printf|write-output|write-host|true)$/;
const COPIES = /^tee(-object)?$/;
const TRIMS = /^(head|tail|cat|more|less|select-object|out-string|out-host)$/;
const COSMETIC = /^(-[a-z]|--?(verbose|quiet|silent|color|colour|no-color|reporter|format|loglevel|debug|trace|progress|no-progress|stack-trace|full-trace)(=.*)?)$/i;
const CODE_FLAG = /^(-[a-z]*[cep]|--eval|--print|-command)$/i;
const isFlag = (arg) => /^-./.test(arg);

// 일을 하는 구간만. 기다리기, 말하기, 출력의 앞뒤를 자르거나 옮겨 적기는 뺀다. 'echo x | node a.js' 의 echo 는 넘겨주는 값이라 남긴다
const working = (command) => flatten(command).filter(({ name, args, op }, index, all) => {
  if (!name || WAITS.test(name) || (SAYS.test(name) && op !== '|')) return false;
  const filters = all[index - 1]?.op === '|';
  return !(filters && (COPIES.test(name) || (TRIMS.test(name) && args.every((arg) => isFlag(arg) || /^\d+$/.test(arg)))));
});
const shapeOf = (command, keep = () => true) => {
  const parts = working(command).map(({ name, args, tokens, docs }) => [tokens.filter((token) => /^\w+=/.test(token) && !args.includes(token)), name, args.filter(keep), docs]);
  return parts.length ? JSON.stringify(parts) : null;
};

// 하는 일은 같고 출력을 보는 방법만 다른 명령. 보기만 하는 명령은 조금씩 나아가며 읽는 것일 수 있어 세지 않는다
const sameRun = (item) => (item.command && effectOf(item.command) !== 'view' ? shapeOf(item.command) : null);

// 보이는 모양을 정하는 옵션만 다르고 결과가 똑같은 호출. 기다리며 묻는 것과, 결과가 잘렸거나 없어 같은지 모르는 것은 세지 않는다
function sameAnswer(item) {
  if (!succeeded(item) || item.edit || !item.text || item.text.length >= 2000) return null;
  const answer = item.text.replace(NOISE, '#').replace(TIME, '').replace(/\s+/g, ' ').trim();
  if (!answer) return null;
  if (!item.command) return /^(Read|Grep|Glob) /.test(item.signature) ? `${item.signature.replace(/"[\w-]+":(\d+|true|false),?/g, '').replace(/,}/g, '}')} ${answer}` : null;
  if (flatten(item.command).some(({ name }) => WAITS.test(name))) return null;
  const shape = shapeOf(item.command, (arg) => !COSMETIC.test(arg));
  return shape && `${shape} ${answer}`;
}

// 오류가 명령의 글자를 탓하는 줄. 'a.ts:3: Cannot find name' 처럼 자리를 적은 것은 그 파일 안의 문제이지 파일 이름을 탓하는 것이 아니다
const BLAMES = /unknown|unrecogni[sz]ed|unexpected|invalid|missing|not (found|recognized|supported|a valid)|no such|cannot find|can't (find|open)|could not (find|resolve)|does not exist|ENOENT|did not match|찾을 수 없|알 수 없|잘못된|존재하지 않/i;
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentionOf = (arg) => {
  const word = arg.replace(/^-+/, '').split(/[\\/]/).at(-1);
  return word.length > 1 ? new RegExp(String.raw`(?:[^\s'"(\[]*[\\/:=@])?(?<![\w-])(?:--?)?${literal(word)}(?![\w-])(?![:(]\d)`, 'g') : null;
};
// 바꿔 넣은 글자나 코드만 다르고 까닭은 같은 실패. 시험이 돌아서 실패했으면 어느 시험인지가 까닭이므로 세지 않는다
function sameWall(item) {
  if (item.error === null || !item.command || effectOf(item.command) === 'view') return null;
  const parts = working(item.command);
  const lines = item.error.replace(NOISE, '#').split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  if (!parts.length || lines.some((line) => NAMED.test(line))) return null;
  const names = parts.map(({ name }) => name);
  const codes = parts.flatMap(({ args, docs }) => [...args.filter((_, index) => CODE_FLAG.test(args[index - 1] ?? '')), ...docs]);
  // '--port=1' 은 옵션과 값으로 나눈다
  const args = parts.flatMap((part) => part.args).filter((arg) => arg !== '--' && !codes.includes(arg)).flatMap((arg) => /^(--?[\w-]+)=(.+)$/s.exec(arg)?.slice(1) ?? [arg]);
  if (codes.length) {
    if (item.error.length >= 2000) return null;
    // 오류가 되비쳐 보인 코드는 뺀다
    const rest = lines.filter((line) => !/^([\^~\s]+|Exit code \d+)$/.test(line) && !codes.some((code) => code.includes(line)));
    return rest.length ? JSON.stringify([names, args, failureOf(rest.join('\n'))]) : null;
  }
  const blaming = lines.filter((line) => BLAMES.test(line));
  const blamed = args.map((arg) => ({ arg, mention: mentionOf(arg) })).filter(({ mention }) => mention && blaming.some((line) => line.search(mention) >= 0));
  if (!blamed.length) return null;
  const masked = blaming.map((line) => blamed.reduce((text, { mention }) => text.replace(mention, '〈〉'), line)).filter((line) => line.includes('〈〉')).map((line) => line.replace(NUMBER, '#'));
  return JSON.stringify([names, args.filter((arg) => !isFlag(arg) && !blamed.some((other) => other.arg === arg)), [...new Set(masked)].sort()]);
}
const programOf = (item) => (item.command ? working(item.command).at(-1)?.name ?? null : null);

// since 는 마지막으로 파일을 고친 뒤의 호출
function variedRepeat(since) {
  const ended = since.filter((item) => item.ended != null);
  if (ended.length < SAME_CALLS) return null;
  const find = (keyOf) => {
    const keys = ended.map((item, index) => { try { return keyOf(item, index); } catch { return null; } }); // 읽을 수 없는 명령은 견주지 않는다
    const { value, count } = most(keys.filter((key) => key !== null));
    return count >= SAME_CALLS ? { count, item: ended[keys.lastIndexOf(value)] } : null;
  };
  const edit = find((item) => (item.edit && item.error !== null && item.files ? item.files : null));
  if (edit) return { kind: 'error', text: `같은 파일 고치기가 ${edit.count}번 실패함: ${short(JSON.parse(edit.item.files).join(', '))}` };
  // 뒤에 같은 프로그램이 성공했으면 맞는 방법을 찾은 것이다
  const solved = (item, index) => ended.slice(index + 1).some((later) => succeeded(later) && programOf(later) === programOf(item));
  const wall = find((item, index) => { const key = sameWall(item); return key && !solved(item, index) ? key : null; });
  if (wall) return { kind: 'error', text: `조금씩 바꿔 가며 같은 까닭으로 ${wall.count}번 실패함: ${short(wall.item.label)}` };
  const same = find(sameRun) ?? find(sameAnswer);
  return same && { kind: 'repeat', text: `고친 것 없이 글자만 바꾼 같은 호출을 ${same.count}번 되풀이함: ${short(same.item.label)}` };
}

const minutes = (ms) => Math.round(ms / 60_000);

// 일을 다른 PC 나 따로 도는 서버가 하거나 일부러 기다리는 명령. 일하는 중에도 여기서는 조용하므로 앞당겨 알리지 않는다
const ELSEWHERE = /^(sleep|start-sleep|wait|wait-process|wait-job|ssh|scp|sftp|rsync|docker|docker-compose|podman|wsl|kubectl|helm|gh|az|aws|gcloud|terraform|vercel|netlify|firebase|wrangler|adb|gradle|gradlew|mvnd|bazel|bazelisk|dotnet|msbuild)$/;
const worksElsewhere = ({ command }) => { try { return flatten(command).some(({ name, args }) => ELSEWHERE.test(name) || (name === 'npx' && args.some((arg) => ELSEWHERE.test(arg)))); } catch { return true; } };

// 일하는지 잰 값(work)이 있는 명령. 걸린 시간이 아니라 CPU 와 출력으로 가린다. longest 는 같은 명령이 전에 걸린 시간
// 조용한 시간은 마지막으로 잰 때(work.at)까지만 센다. 그 뒤로 재지 못한 사이에는 일했을 수도 있다
function hungCommand(commands, { now, work, quietMs }) {
  const at = work.at ?? now;
  const quiet = at - work.activeAt >= quietMs;
  if (!quiet && at - work.outputAt < SILENT_MS) return null;
  const why = quiet ? `${minutes(at - work.activeAt)}분째 출력도 CPU 사용도 없음` : `${minutes(at - work.outputAt)}분째 출력 없이 CPU 만 씀`;
  return { kind: 'command', text: `${why}: ${short(commands[0].label)}` };
}

// waiting 은 지금 끝나기를 기다리는 호출. 있으면 일하는지 잰 값(work)으로 가리고, 재지 못했으면 더 긴 기준(commandMs)으로 본다. 그 기준은 일하는 것을 마지막으로 본 때(workedAt)부터 센다.
// usual 은 여러 번 성공해 얼마나 걸리는지 아는 명령이 가장 오래 걸린 시간. 모르면 0 이다.
// repeated 는 앞서 성공한 것과 똑같은 수정인지. 고쳤다 되돌리기를 되풀이하는 것은 고친 것으로 보지 않는다
export function detectStall(calls, { now, progressAt, idleMs, waiting = [], commandMs = idleMs, work = null, workedAt = 0, longest = () => 0, usual = () => 0, repeated = () => false }) {
  const recent = calls.slice(-WINDOW);
  // 'rm -rf dist' 처럼 똑같이 되풀이하는 셸 명령은 고쳐 가는 것이 아니라 시험의 준비다
  const again = (item, list) => Boolean(item.moved) && list.some((other) => other !== item && other.signature === item.signature);
  const lastEdit = (list) => list.findLastIndex((item) => editDone(item) && !again(item, list) && !repeated(item));
  const edited = lastEdit(recent);
  // 파일을 고친 뒤에 다시 하는 것은 되풀이가 아니다
  const since = recent.slice(edited + 1);
  const call = most(since.map((item) => item.signature));
  if (call.count >= SAME_CALLS) return { kind: 'repeat', text: `같은 호출을 최근 ${since.length}번 중 ${call.count}번 되풀이함: ${short(since.findLast((item) => item.signature === call.value).label)}` };
  const error = repeatedError(recent, edited);
  if (error) return error;
  const wide = calls.slice(-WIDE);
  const varied = variedRepeat(wide.slice(lastEdit(wide) + 1));
  if (varied) return varied;
  const quiet = now - progressAt;
  const commands = commandsOf(waiting);
  const early = quiet < idleMs;
  if (early && !(work && commands.length && quiet >= idleMs * EARLY && !commands.some(worksElsewhere))) return null;
  if (commands.some((item) => now - item.at < longest(item) * SLOWER)) return null;
  if (work && commands.length) return hungCommand(commands, { now, work, quietMs: Math.round(idleMs * (early ? LONG_QUIET : QUIET)) });
  // 재지 못해도, 늘 금방 끝나던 명령이 그보다 훨씬 오래 돌고 있으면 멈춘 것이다
  const slow = (item) => usual(item) > 0 && now - Math.max(item.at, workedAt) >= Math.max(idleMs, usual(item) * MUCH_SLOWER);
  if (commands.length && commands.length === waiting.length && commands.every(slow)) return { kind: 'command', text: `늘 ${Math.max(1, Math.ceil(usual(commands[0]) / 60_000))}분 안에 끝나던 명령이 ${minutes(quiet)}분째 도는 중: ${short(commands[0].label)}` };
  if (waiting.length) return now - Math.max(progressAt, workedAt) >= commandMs ? { kind: 'command', text: `명령이 ${minutes(quiet)}분째 도는 중: ${short(waiting.at(-1).label)}` } : null;
  return { kind: 'idle', text: `${minutes(quiet)}분째 진척이 없음` };
}
const commandsOf = (waiting) => waiting.filter((item) => item.command !== null);

const callsSql = (more = '') => `SELECT t.id, t.at, t.command, coalesce(t.command, t.name) AS label, json_extract(t.data_json, '$.edit') AS edit, json_extract(t.data_json, '$.moved') AS moved, r.at AS ended, t.signature,
    CASE WHEN r.is_error = 1 THEN coalesce(json_extract(r.data_json, '$.text'), '') END AS error, json_extract(r.data_json, '$.failure') AS failure${more}
  FROM events t LEFT JOIN events r ON r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result'
  WHERE t.run_id = ? AND t.kind = 'tool' ORDER BY t.id DESC LIMIT ?`;
const CALLS = callsSql();
const FULL_CALLS = callsSql(", json_extract(r.data_json, '$.text') AS text, nullif(json_extract(t.data_json, '$.files'), '[]') AS files");
const callsOf = (hub, runId) => hub.store.all(CALLS, runId, -1).reverse();
const lastCalls = (hub, runId) => hub.store.all(FULL_CALLS, runId, WIDE).reverse(); // 결과의 글까지 읽으므로 마지막 것만

// 끝난 기록이 없어도, 다른 결과를 받고 다음 말이나 호출로 넘어갔으면 그것을 기다리는 것이 아니다. 하위 에이전트의 말과 호출은 넘어간 것으로 보지 않는다
const waitsFor = (hub, runId, call) => !hub.store.one(`SELECT 1 AS x FROM events r JOIN events e ON e.run_id = r.run_id AND e.id > r.id
  WHERE r.run_id = ? AND r.id > ? AND r.kind = 'tool_result' AND e.kind IN ('tool', 'text') AND coalesce(json_extract(e.data_json, '$.sub'), 0) = 0 LIMIT 1`, runId, call.id);

// 명령이 실제로 돌기 시작한 때. 위험 명령은 사용자가 허락한 뒤에야 돈다
const plain = (command) => String(command ?? '').replace(/\s+/g, ' ').trim();
const begunAt = (hub, runId, call) => Math.max(call.at, ...hub.store.all("SELECT decided_at, body_json FROM approvals WHERE run_id = ? AND kind = 'danger' AND status = 'approved' AND decided_at > ?", runId, call.at)
  .filter((item) => plain(item.body.command) === plain(call.command)).map((item) => item.decided_at));

// 마지막으로 나아간 때를, 막 끝난 명령과 도는 명령까지 넣어 다시 잡는다.
// runs.progress_at 은 AI 서비스가 답한 때로도 쓰여(limits.js) 명령의 결과로 바꾸면 안 되므로 여기서만 계산한다.
// 고친 것 없이 SAME_CALLS 번째부터의 같은 호출은 나아간 것으로 보지 않는다. 여러 호출을 돌아가며 되풀이하는 것도 놓치지 않기 위해서다
function progressOf(hub, run) {
  let at = run.progress_at ?? run.started_at;
  const waiting = [];
  if (!isNear(hub, at)) return { progressAt: at, waiting };
  const counts = new Map();
  const edits = new Set();
  for (const call of callsOf(hub, run.id)) {
    if (editDone(call)) { if (!edits.has(call.signature)) counts.clear(); edits.add(call.signature); }
    const count = (counts.get(call.signature) ?? 0) + 1;
    counts.set(call.signature, count);
    if (count >= SAME_CALLS) continue;
    if (call.ended === null) { if (!waitsFor(hub, run.id, call)) continue; waiting.push({ ...call, at: begunAt(hub, run.id, call) }); }
    at = Math.max(at, call.ended ?? call.at);
  }
  return { progressAt: at, waiting };
}
// 재기는 알릴 때보다 LONG_QUIET 만큼 먼저 시작해야 그동안 내내 조용했는지 답할 수 있다
const isNear = (hub, progressAt) => hub.now() - progressAt >= hub.config.stallIdleMs * (EARLY - LONG_QUIET);

const DONE = "JOIN events r ON r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result' AND r.is_error IS NOT 1";
const repeatedEdit = (hub, runId, call) => Boolean(hub.store.one(`SELECT 1 AS x FROM events t ${DONE} WHERE t.run_id = ? AND t.kind = 'tool' AND t.signature = ? AND t.id < ? LIMIT 1`, runId, call.signature, call.id));

// 허브가 쉬지 않고 지켜보기 시작한 때. 켜졌거나 PC 가 잠에서 깬 때다. 이보다 먼저 시작한 호출은 걸린 시간을 알 수 없다(runs.js 의 record 가 결과에 gap 으로 적는다)
const watched = new WeakMap();
export function awakeSince(hub) {
  const now = hub.now();
  const last = watched.get(hub) ?? { at: hub.startedAt, since: hub.startedAt };
  const since = now - last.at > AWAY_MS ? now : last.since;
  watched.set(hub, { at: now, since });
  return since;
}

// 이 프로젝트의 최근 실행에서 같은 명령이 성공하기까지 가장 오래 걸린 시간(ms)과 성공한 횟수(count). 사용자의 허락을 기다린 것과 허브가 지켜보지 못한 사이가 낀 것은 뺀다.
// 기다리는 동안 5초마다 찾지 않게 적어 둔다
const RUNS = 200;
const remembered = new WeakMap();
function longestOf(hub, run, call) {
  if (!remembered.has(hub)) remembered.set(hub, new Map());
  const known = remembered.get(hub);
  if (!known.has(call.id)) {
    if (known.size >= 100) known.clear();
    known.set(call.id, hub.store.one(`SELECT coalesce(max(r.at - t.at), 0) AS ms, count(*) AS count FROM events t ${DONE} WHERE t.kind = 'tool' AND t.command = ? AND json_extract(r.data_json, '$.gap') IS NULL AND r.at - t.at <= ${LONGEST_MS}
      AND t.run_id IN (SELECT o.id FROM runs o JOIN issues i ON i.id = o.issue_id WHERE i.project_id = (SELECT project_id FROM issues WHERE id = ?) ORDER BY o.id DESC LIMIT ${RUNS})
      AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.run_id = t.run_id AND a.kind = 'danger' AND a.created_at BETWEEN t.at AND r.at)`, call.command, run.issue_id));
  }
  return known.get(call.id);
}

// 실행마다 마지막으로 잰 명령이 일한 때. 재지 못하게 되면 그때부터 센다
const worked = new WeakMap();
function workedAt(hub, run, command, work) {
  if (!worked.has(hub)) worked.set(hub, new Map());
  const known = worked.get(hub);
  if (work) { if (known.size >= 100) known.clear(); known.set(run.id, { call: command.id, at: work.activeAt }); }
  const last = known.get(run.id);
  return command && last?.call === command.id ? last.at : 0;
}

function judge(hub, run) {
  const { stallIdleMs: idleMs, stallCommandMs } = hub.config;
  const { progressAt, waiting } = progressOf(hub, run);
  const commands = commandsOf(waiting);
  // 시험용 실행기에는 재는 것이 없다
  const work = commands.length && isNear(hub, progressAt) && hub.runner.activity ? hub.runner.activity(run.id, Math.min(...commands.map((item) => item.at))) : null;
  const found = detectStall(lastCalls(hub, run.id), {
    now: hub.now(), progressAt, idleMs, waiting, commandMs: Math.max(idleMs, stallCommandMs), work, workedAt: workedAt(hub, run, commands[0], work),
    longest: (call) => longestOf(hub, run, call).ms, usual: (call) => { const { ms, count } = longestOf(hub, run, call); return count >= USUAL ? ms : 0; }, repeated: (call) => repeatedEdit(hub, run.id, call),
  });
  if (found && found.kind !== 'command') return found;
  // 앞에 알린 그 명령을 아직 기다리는가. 앞 버전의 표시에는 call 이 없다
  const same = run.stall?.kind === 'command' && waiting.some((item) => [undefined, item.id].includes(run.stall.call));
  // 서버를 막 켰거나 PC 가 막 깨어 아직 재는 중이면 앞의 판정을 그대로 둔다
  if (work === undefined) return same ? run.stall : null;
  // 새로 재기 시작하면 얼마 동안은 조용한지 알 수 없다. 그 사이에 표시를 지우면 '그대로 두기' 를 누른 것까지 잊는다
  if (!found) return same && run.stall.kept ? run.stall : null;
  return { ...found, call: (commands[0] ?? waiting.at(-1)).id };
}

export function sweepStalls(hub) {
  awakeSince(hub);
  for (const run of hub.store.all("SELECT * FROM runs WHERE status = 'running'")) {
    // 위험 명령 확인을 기다리는 동안은 사용자의 차례다
    const asking = hub.store.one("SELECT max(created_at) AS at FROM approvals WHERE run_id = ? AND kind = 'danger' AND status = 'pending' AND detached = 0", run.id).at;
    const found = asking ? null : judge(hub, run);
    if ((found?.text ?? null) === (run.stall?.text ?? null)) continue;
    // 사용자가 '그대로 두기' 를 누른 까닭은 이어지는 동안 다시 알리지 않는다
    const same = found && run.stall?.kind === found.kind;
    hub.store.update('runs', run.id, { stall: found ? { ...found, at: same ? run.stall.at : hub.now(), kept: Boolean(same && run.stall.kept) } : null });
    hub.touch(run.issue_id);
  }
}
