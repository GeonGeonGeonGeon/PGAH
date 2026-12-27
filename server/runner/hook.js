// 두 CLI 가 함께 쓰는 훅. 고치기 직전 보관, 경로 밖 수정 막기, 커밋 막기, 위험 명령 확인(8·11장).
// 토큰 절약과 문법 검사도 여기서 한다: 다시 읽기 안내, 긴 테스트 출력 줄이기, 고친 직후 검사(7장).
// 무엇을 허용할지는 실행 폴더의 guard.json 에 있다. 훅 안에서 오류가 나면 통과가 아니라 거부로 끝낸다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { danger, forbidden, isInside, isTestCommand, readTarget, shellWrite } from '../shared/commands.js';
import { ALREADY_READ } from '../shared/notices.js';
import { covers } from '../core/paths.js';
import { askHub } from './client.js';
import { canCheck, syntaxError } from './syntax.js';

const RUN = process.env.HUB_RUN_DIR;
const EDIT = /^(Edit|Write|MultiEdit|NotebookEdit|apply_patch)$/;
const say = (value) => process.stdout.write(JSON.stringify(value));
const log = (entry) => fs.appendFileSync(path.join(RUN, 'hook.jsonl'), `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
const deny = (reason) => { log({ deny: reason }); say({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }); };

function editedFiles({ tool_name: tool, tool_input: input = {}, cwd }) {
  const names = tool === 'apply_patch'
    ? [...String(input.command ?? input.input ?? input.patch ?? '').matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$/gm)].map((match) => match[1])
    : [input.file_path ?? input.notebook_path].filter(Boolean);
  return names.map((name) => path.resolve(cwd, name));
}

const backupKey = (file) => path.join(RUN, 'backup', crypto.createHash('sha1').update(file.toLowerCase()).digest('hex'));

function backup(file) {
  const key = backupKey(file);
  if (fs.existsSync(`${key}.json`)) return;
  fs.mkdirSync(path.dirname(key), { recursive: true });
  const existed = fs.existsSync(file);
  if (existed) fs.copyFileSync(file, `${key}.bak`);
  fs.writeFileSync(`${key}.json`, JSON.stringify({ file, existed }));
}

function checkEdit(guard, files) {
  if (guard.readOnly) return '이 배정은 파일을 고칠 수 없습니다';
  if (!files.length) return '고칠 파일을 알 수 없는 수정입니다. 파일 경로를 적어 다시 하세요';
  for (const file of files) {
    const relative = path.relative(guard.root, file).replace(/\\/g, '/');
    if (!isInside(file, guard.root) || /^\.git(\/|$)/i.test(relative)) return `고칠 수 없는 위치입니다: ${relative}`;
    if (!covers(guard.paths, relative)) return `배정받은 경로 밖입니다: ${relative}. 고칠 수 있는 경로: ${guard.paths.join(', ')}. 꼭 필요하면 위로 물으세요`;
    if (covers(guard.denyPaths, relative)) return `작업자가 맡아 고치는 중인 파일입니다: ${relative}. 보고가 온 뒤에 고치세요`;
  }
  if (files.some((file) => fs.statSync(file, { throwIfNoEntry: false })?.isDirectory())) return '편집 도구로 폴더를 지울 수 없습니다. 폴더째 지워야 하면 셸 명령으로 지우세요. 사용자 확인은 허브가 받습니다';
  files.forEach(backup);
  return null;
}

// 허용이면 null, 아니면 거부 이유. 허브가 꺼져 있으면 돌아올 때까지 기다린다
async function confirm(guard, command, reason) {
  const started = Date.now();
  for (;;) {
    const answer = await askHub(guard, '/agent/confirm', { command, reason });
    if (answer.decision === 'allow') return null;
    if (answer.decision === 'deny') return `사용자가 거부했습니다${answer.message ? `: ${answer.message}` : ''}. 다른 방법으로 우회하지 말고 보고에 적으세요`;
    if (guard.holdMs && Date.now() - started >= guard.holdMs) {
      const { detached } = await askHub(guard, '/agent/detach', { approvalId: answer.approvalId });
      if (detached) return `사용자 확인을 기다립니다(${reason}). 이 명령을 다시 시도하거나 우회하지 말고 지금 턴을 끝내세요. 답이 오면 허브가 깨웁니다`;
    }
  }
}

const HUB_OFF = '허브의 내부 주소와 폴더에는 접근할 수 없습니다';

// 허브 폴더 가운데 사용자가 붙인 파일과 이 배정의 긴 출력만 읽게 한다. '..' 로 빠져나가는 경로는 예외로 보지 않는다
function touchesHub(guard, text) {
  const flat = text.replace(/\\/g, '/').toLowerCase();
  const rest = flat.includes('..') ? flat : guard.open.reduce((left, dir) => left.replaceAll(dir, ''), flat);
  return guard.off.some((word) => rest.includes(word));
}

// ── 다시 읽기 ── 같은 대화에서 읽은 뒤 바뀌지 않은 파일이면 한 번은 안내로 대신하고, 또 부르면 그대로 보여 준다
const SMALL = 60_000; // 이보다 크면 통째로 읽어도 도구가 자를 수 있어, 일부를 다시 읽는 것을 막지 않는다

function readAgain({ session_id: session, agent_id: agent, cwd, tool_input: input }) {
  const file = input.file_path ? path.resolve(cwd, input.file_path) : readTarget(String(input.command), cwd);
  const stat = file && fs.statSync(file, { throwIfNoEntry: false });
  if (!session || !stat?.isFile()) return null;
  const store = path.join(RUN, '..', '..', 'reads', `${String(session).replace(/\W/g, '-')}${agent ? `-${String(agent).replace(/\W/g, '-')}` : ''}.json`);
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(store, 'utf8')); } catch { /* 처음 읽음 */ }
  const version = `${stat.mtimeMs}:${stat.size}`;
  const whole = `${file}|`.toLowerCase();
  const key = input.command ? `${file}|${input.command}`.toLowerCase() : `${whole}${[input.offset, input.limit, input.pages].filter((value) => value != null).join(',')}`;
  const known = seen[key]?.version === version ? seen[key] : stat.size < SMALL && seen[whole]?.version === version ? { version } : null;
  const tell = Boolean(known) && !known.told;
  seen[key] = { version, told: tell };
  fs.mkdirSync(path.dirname(store), { recursive: true });
  fs.writeFileSync(`${store}.${process.pid}`, JSON.stringify(seen));
  fs.renameSync(`${store}.${process.pid}`, store);
  return tell ? `${ALREADY_READ}: ${path.relative(cwd, file).replace(/\\/g, '/')}. 앞에서 읽은 뒤로 바뀌지 않았으니 그 내용을 쓰세요. 앞의 내용이 보이지 않으면 똑같이 한 번 더 부르세요. 그때는 그대로 보여 줍니다` : null;
}

// ── 긴 출력 ── 전체는 파일에 남기고 앞·오류·끝만 보이게 명령을 감싼다. Bash 는 같은 셸에서 돌려 cd 가 이어지게 한다
function trimmed(guard, { command, run_in_background: background }) {
  // 뒤에서 도는 명령은 나오는 대로 봐야 하고, exit 가 든 명령은 감싸면 출력을 보이기 전에 끝난다
  if (!isTestCommand(command) || command.includes(guard.trim) || background || /--watch\b|\b(exit|exec)\b/.test(command)) return null;
  const folder = guard.output;
  const node = process.execPath.replace(/\\/g, '/');
  if (guard.shell === 'powershell') return `& "${node}" "${guard.trim}" run "${folder}" ${Buffer.from(command).toString('base64')}`;
  fs.mkdirSync(folder, { recursive: true });
  const file = `${folder}/${Date.now()}-${process.pid}.txt`;
  return `{ ${command}\n} > "${file}" 2>&1; __hub=$?; "${node}" "${guard.trim}" show "${file}"; (exit $__hub)`;
}

// ── 고친 직후 ── 고치기 전부터 있던 오류는 알리지 않는다
async function checkSyntax(files) {
  const found = [];
  for (const file of files.filter((name) => canCheck(name) && fs.existsSync(name))) {
    const error = await syntaxError(file, fs.readFileSync(file, 'utf8'));
    if (!error) continue;
    const old = `${backupKey(file)}.bak`;
    if (fs.existsSync(old) && await syntaxError(file, fs.readFileSync(old, 'utf8'))) continue;
    found.push(`${path.basename(file)}\n${error}`);
  }
  return found.length ? `방금 고친 파일에 문법 오류가 있습니다. 지금 고치세요.\n${found.join('\n\n')}` : null;
}

async function checkShell(guard, command) {
  const blocked = forbidden(command);
  if (blocked) return `${blocked} 는 사용자가 직접 합니다. 다른 방법으로 시도하지 말고, 필요하면 보고에 적으세요`;
  if (touchesHub(guard, command)) return HUB_OFF;
  const target = shellWrite(command);
  if (target) return `파일은 셸로 쓰지 말고 ${guard.editTool} 로 고치세요(${target}). 그래야 원본을 보관해 되돌릴 수 있습니다. 임시 출력은 /tmp 아래에 쓰세요`;
  const reason = danger(command, guard.root);
  return reason ? confirm(guard, command, reason) : null;
}

async function main(raw) {
  const input = JSON.parse(raw);
  const guard = JSON.parse(fs.readFileSync(path.join(RUN, 'guard.json'), 'utf8'));
  const event = input.hook_event_name;
  log({ event, tool: input.tool_name });
  if (event === 'SessionStart') { fs.writeFileSync(path.join(RUN, 'hook-ready'), ''); return; }
  if (event === 'PermissionRequest') {
    // 앞의 PreToolUse 를 지난 것만 온다. 읽기 전용이면 샌드박스 밖으로 나가는 요청도 거부한다
    say({ hookSpecificOutput: { hookEventName: event, decision: { behavior: guard.readOnly ? 'deny' : 'allow' } } });
    return;
  }
  if (event === 'PostToolUse') {
    // 검사기가 고장 나도 일은 이어지게 한다
    const problem = await checkSyntax(editedFiles(input)).catch((error) => { log({ syntaxCheck: error.message }); return null; });
    if (problem) { log({ syntax: problem }); say({ decision: 'block', reason: problem }); }
    return;
  }
  if (event !== 'PreToolUse') return;
  if (EDIT.test(input.tool_name)) { const reason = checkEdit(guard, editedFiles(input)); if (reason) deny(reason); return; }
  const command = input.tool_input?.command;
  if (typeof command !== 'string') {
    // 읽기 도구(Read, Grep, Glob)
    const place = input.tool_input?.file_path ?? input.tool_input?.path;
    const reason = place && touchesHub(guard, path.resolve(input.cwd, place)) ? HUB_OFF : input.tool_name === 'Read' ? readAgain(input) : null;
    if (reason) deny(reason);
    return;
  }
  const reason = await checkShell(guard, command) ?? readAgain(input);
  if (reason) { deny(reason); return; }
  const shorter = trimmed(guard, input.tool_input);
  if (shorter) say({ hookSpecificOutput: { hookEventName: event, permissionDecision: 'allow', updatedInput: { ...input.tool_input, command: shorter } } });
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => main(raw).catch((error) => deny(`허브 훅 오류로 막았습니다: ${error.message}`)));
