// 두 CLI 가 함께 쓰는 훅. 파일 자리 받기, 고치기 직전 보관, 경로 밖 수정 막기, 커밋 막기, 위험 명령 확인(8·11장).
// 토큰 절약과 문법 검사도 여기서 한다: 다시 읽기 안내, 긴 테스트 출력 줄이기, 고친 직후 검사(7장).
// 무엇을 허용할지는 실행 폴더의 guard.json 에 있다. 훅 안에서 오류가 나면 통과가 아니라 거부로 끝낸다.
import crypto from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { flatten, forbidden, isInside, isTestCommand, readTarget, realInTemp, risks, shellWrite } from '../shared/commands.js';
import { effectOf } from '../shared/effects.js';
import { ALREADY_READ } from '../shared/notices.js';
import { runsPairing } from '../shared/pairing.js';
import { patched, patchedFiles } from '../shared/patch.js';
import { touches } from '../shared/touches.js';
import { covers } from '../core/paths.js';
import { docOf } from '../core/doc-seats.js';
import { KeptFiles } from '../core/kept-files.js';
import { Blobs } from '../store/blobs.js';
import { askHub } from './client.js';
import { quoteSh } from './shell.js';
import { canCheck, syntaxError } from './syntax.js';

const RUN = process.env.HUB_RUN_DIR;
const EDIT = /^(Edit|Write|MultiEdit|NotebookEdit|apply_patch)$/;
const say = (value) => process.stdout.write(JSON.stringify(value));
const log = (entry) => fs.appendFileSync(path.join(RUN, 'hook.jsonl'), `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
// 리눅스의 Codex 는 훅을 로그인 셸로 돌린다. 셸 설정이 글을 찍으면 답(JSON)에 섞이고, Codex 는 그런 답을 버리고 통과시킨다. 그래서 막을 때는 종료 코드 2 로 알린다
const LOGIN_SHELL = Boolean(process.env.HUB_LOGIN_SHELL);
const deny = (reason) => {
  log({ deny: reason });
  if (LOGIN_SHELL) { process.stderr.write(reason); process.exitCode = 2; return; }
  say({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
};
// 리눅스에서 a.txt 와 A.txt 는 다른 파일이다
const sameName = (text) => (process.platform === 'win32' ? text.toLowerCase() : text);

function editedFiles({ tool_name: tool, tool_input: input = {}, cwd }) {
  const names = tool === 'apply_patch'
    ? patchedFiles(input.command ?? input.input ?? input.patch)
    : [input.file_path ?? input.notebook_path].filter(Boolean);
  return names.map((name) => path.resolve(cwd, name));
}

// 통째로 쓰거나 지우거나 옮기는 파일
function wholeFiles({ tool_name: tool, tool_input: input = {}, cwd }) {
  if (tool === 'Write') return [path.resolve(cwd, input.file_path ?? '')];
  if (tool !== 'apply_patch') return [];
  return patched(input.command ?? input.input ?? input.patch).filter((item) => item.whole).map((item) => path.resolve(cwd, item.name));
}

const backupKey = (file) => path.join(RUN, 'backup', crypto.createHash('sha1').update(sameName(file)).digest('hex'));

function backup(file) {
  const key = backupKey(file);
  if (fs.existsSync(`${key}.json`)) return;
  fs.mkdirSync(path.dirname(key), { recursive: true });
  const existed = fs.existsSync(file);
  if (existed) fs.copyFileSync(file, `${key}.bak`);
  fs.writeFileSync(`${key}.json`, JSON.stringify({ file, existed }));
}

// ── 파일 자리 ── 고치기 직전에 허브에서 받는다. 다른 배정이 고치는 중이면 까닭이 온다(core/seats.js)
const MANY = 300;
const MAX_COPY = 64 * 1024 * 1024; // 이보다 큰 파일은 되돌리기도 보관하지 않는다(snapshot.js)

const realOf = (file) => { try { return fs.realpathSync.native(file); } catch { const up = path.dirname(file); return up === file ? file : path.join(realOf(up), path.basename(file)); } };
// 링크나 짧은 이름으로 불러도 같은 파일은 같은 글이 되게 한다
function placeOf(guard, file) {
  const [root, real] = [realOf(guard.root), realOf(file)];
  return (isInside(real, root) ? path.relative(root, real) : path.relative(guard.root, file)).replace(/\\/g, '/') || '.';
}
// 허브가 꺼진 동안에도 일이 멈추지 않게, 허브와 같은 규칙(core/seats.js)으로 DB 에서 바로 받는다. 한 트랜잭션이라 허브가 켜지는 순간과 겹쳐도 어긋나지 않는다
async function withoutHub(guard, route, body) {
  const file = path.join(guard.data, 'hub.db');
  if (!fs.existsSync(file)) return null;
  const [{ Store }, keep] = await Promise.all([import('../store/db.js'), import('../core/keep.js')]);
  const store = new Store(file);
  try {
    const run = store.one('SELECT * FROM runs WHERE token = ?', guard.token);
    return run && (route === '/agent/work' ? keep.track : keep.claim)({ store, blobs: new Blobs(path.join(guard.data, 'snapshots', 'blobs')), now: Date.now }, run, body);
  } finally { store.close(); }
}
const askSeats = (guard, body, route = '/agent/seats') => askHub(guard, route, body, { offline: () => withoutHub(guard, route, body).catch((error) => { log({ seats: error.message }); return null; }) });

// 설명 문서(core/doc-seats.js)는 고칠 때마다 자리를 받고 고친 직후 놓는다. 받은 것을 실행 폴더에 적어 두었다가, 고친 뒤의 훅이나 같은 AI 의 다음 도구 호출에서 놓는다
const DOC_WAIT_MS = 40_000; // 남이 고치는 순간이면 이만큼은 기다린다
let who = 'main'; // 하위 에이전트는 따로 고친다
const docNote = () => path.join(RUN, `doc-${who}.json`);
async function leaveDocs(guard) {
  let files;
  try { files = JSON.parse(fs.readFileSync(docNote(), 'utf8')); } catch { return; } // 받은 것이 없다
  // 놓지 못해도 일은 이어지게 한다. 허브가 잠시 뒤 스스로 놓는다
  try { await askSeats(guard, { files, who, done: true }); } catch (error) { log({ seats: error.message }); }
  fs.rmSync(docNote(), { force: true });
}

// whole: 내용의 일부가 아니라 통째로 바꾸는 파일
async function takeSeats(guard, files, { scope = false, edit = false, whole = [] } = {}) {
  if (!guard.seats || !files.length) return null;
  const names = (list) => [...new Set(list.map((file) => placeOf(guard, file)))];
  const body = { files: names(files), scope, edit, ...(!scope && { who, whole: names(whole).filter(docOf) }) };
  const docs = scope ? [] : body.files.filter(docOf);
  const until = Date.now() + DOC_WAIT_MS;
  // 지금 내용을 함께 적어 두면, 옆 배정의 명령이 이 파일을 바꿔도 되돌려 놓을 수 있다
  const seen = () => Object.fromEntries(files.flatMap((file) => { const place = placeOf(guard, file); const now = docOf(place) ? null : keptFiles(guard).stateOf(file); return now ? [[place, now]] : []; }));
  for (;;) {
    const answer = await askSeats(guard, { ...body, ...(!scope && { seen: seen() }), ...(docs.length && { poll: Date.now() < until }) });
    if (answer.ok && docs.length) fs.writeFileSync(docNote(), JSON.stringify(docs));
    putBack(guard, answer);
    if (!answer.retry) return answer.ok ? null : answer.reason;
    await new Promise((resolve) => { setTimeout(resolve, 200); });
  }
}
// 이 실행에서 이미 고친 파일은 자리도 이미 있다. 설명 문서는 고치고 나면 놓으므로 늘 다시 묻고, 도구 호출을 가리는 번호가 있으면 그사이 바뀌었는지까지 다시 본다
const toAsk = (guard, files) => (guard.callId ? files : files.filter((file) => docOf(placeOf(guard, file)) || !fs.existsSync(`${backupKey(file)}.json`)));

// ── 쥔 파일 지키기 ── 무엇을 바꿀지 모르는 명령은 돌린 뒤에 살핀다. 무엇을 할지는 허브가 정하고(core/keep.js) 파일은 여기서 다룬다(core/kept-files.js)
const keptFiles = (guard) => new KeptFiles({ root: guard.root, runs: path.join(RUN, '..'), runId: path.basename(RUN), outputs: path.join(guard.output, '..'), pool: guard.data && new Blobs(path.join(guard.data, 'snapshots', 'blobs')) });
const putBack = (guard, answer) => keptFiles(guard).putBack(answer, (text) => log({ keep: text }));

const markOf = (callId) => path.join(RUN, 'works', crypto.createHash('sha1').update(callId).digest('hex'));

async function beginWork(guard, command, cwd) {
  if (!guard.seats || guard.readOnly || !guard.callId) return;
  const effect = effectOf(command, { cwd, shell: guard.shell });
  if (effect === 'view') return;
  await askSeats(guard, { phase: 'start', callId: guard.callId, effect, at: Date.now() }, '/agent/work');
  fs.mkdirSync(path.join(RUN, 'works'), { recursive: true });
  fs.writeFileSync(markOf(guard.callId), '');
}

// 실행을 시작한 뒤로, 그리고 since 뒤에 바뀐 파일의 절대 경로. 시작할 때 만든 색인과 시각만 견줘 빠르다. git 저장소가 아니면 볼 수 없다
async function changedSince(guard, since) {
  let before;
  try { before = JSON.parse(fs.readFileSync(path.join(RUN, 'before.json'), 'utf8')); } catch { return []; }
  if (!before.git) return [];
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))), GIT_INDEX_FILE: before.index, GIT_OPTIONAL_LOCKS: '0', GIT_OBJECT_DIRECTORY: before.objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: [before.pool, before.realObjects].filter(Boolean).join(path.delimiter) };
  const git = (args, input = '') => new Promise((resolve, reject) => {
    const child = execFile('git', [...before.raw ?? [], '-c', 'core.quotepath=off', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args], { cwd: guard.root, env, encoding: 'utf8', windowsHide: true, maxBuffer: MAX_COPY, timeout: 30_000 }, (error, out, err) => (error ? reject(new Error(String(err || error.message).slice(0, 300))) : resolve(out)));
    child.stdin.on('error', () => {}); // git 이 먼저 끝났다. 까닭은 위에서 받는다
    child.stdin.end(input);
  });
  const at = (name) => path.join(guard.root, name);
  const late = (name) => { const stat = fs.statSync(at(name), { throwIfNoEntry: false }); return !stat || (stat.isFile() && Math.ceil(stat.ctimeMs) >= since); };
  // 'ls-files -m' 은 파일이 3만 개면 2초쯤 걸려 diff-files 를 쓴다. 이것은 시각만 달라진 파일도 주므로, since 뒤의 것만 내용을 견준다
  const [diff, made] = await Promise.all([git(['diff-files', '--raw', '--abbrev=64', '--no-renames', '--relative', '-z']), git(['ls-files', '-o', '--exclude-standard', '-z'])]);
  const parts = diff.split('\0');
  const touched = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (late(parts[i + 1])) touched.push({ name: parts[i + 1], old: parts[i].split(' ')[2] });
  const there = touched.filter(({ name }) => !name.includes('\n') && fs.existsSync(at(name)));
  const now = there.length ? (await git(['hash-object', '--no-filters', '--stdin-paths'], there.map(({ name }) => `${at(name)}\n`).join('')).catch(() => '')).split('\n') : []; // 그사이 없어진 파일이 있으면 모두 바뀐 것으로 본다
  const kept = new Set(there.filter(({ old }, index) => old === now[index]).map(({ name }) => name));
  return [...touched.map(({ name }) => name).filter((name) => !kept.has(name)), ...made.split('\0').filter((name) => name && late(name))].map(at);
}

// 명령이 끝난 직후. 옆 배정이 쥔 파일이 바뀌었는지 보고, 이 명령이 바꾼 파일의 자리를 받는다. AI 에게 알릴 글을 돌려준다
async function endWork(guard) {
  if (!guard.callId || !fs.existsSync(markOf(guard.callId))) return '';
  fs.rmSync(markOf(guard.callId), { force: true });
  const { since, held } = await askSeats(guard, { phase: 'end', callId: guard.callId, at: Date.now() }, '/agent/work');
  if (since == null) return '';
  const files = keptFiles(guard);
  const known = new Set(held.map((seat) => sameName(seat.path)));
  const fresh = (await changedSince(guard, since).catch((error) => { log({ keep: `바뀐 파일을 찾지 못함: ${error.message}` }); return []; })).map((file) => [placeOf(guard, file), file]).filter(([place]) => !known.has(sameName(place)));
  if (fresh.length > MANY) log({ keep: `한 명령이 ${fresh.length}개를 바꿔 ${MANY}개만 자리를 받음` });
  const found = [...files.changed(held), ...fresh.slice(0, MANY).flatMap(([place, file]) => { const now = files.stateOf(file); return now ? [{ path: place, ...now }] : []; })];
  return tellAfter(guard, await askSeats(guard, { phase: 'found', callId: guard.callId, found }, '/agent/work'));
}

function tellAfter(guard, answer) {
  const failed = putBack(guard, answer);
  return [answer.notes?.replaceAll('<출력>', guard.output), failed.length && `되돌려 놓지 못한 것이 있습니다: ${failed.join(', ')}. 다시 바꾸지 말고 보고에 적으세요`].filter(Boolean).join('\n\n');
}

// 편집 도구가 끝난 직후. 고쳤으면 새 내용을 적어 둔다
async function endEdit(guard, edited, failed) {
  if (!guard.seats || guard.readOnly || !guard.callId) return '';
  const files = edited.filter((file) => !isScratch(guard, file)).flatMap((file) => { const now = keptFiles(guard).stateOf(file); return now ? [{ path: placeOf(guard, file), hash: now.hash }] : []; });
  return files.length ? tellAfter(guard, await askSeats(guard, { phase: failed ? 'failed' : 'edited', files }, '/agent/work')) : '';
}

function filesUnder(folder, found = []) {
  for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
    if (found.length > MANY) break;
    const file = path.join(folder, item.name);
    if (!item.isDirectory()) found.push(file); else if (!['.git', 'node_modules'].includes(item.name)) filesUnder(file, found);
  }
  return found;
}

// 폴더와 글롭을 파일로 펼친다. git 이 무시하는 것(빌드 결과, 받은 패키지)은 되돌리기도 보지 않으므로 뺀다. 너무 많으면 폴더 하나로 둔다
function spread(guard, places) {
  const git = (args, input = '') => spawnSync('git', args, { cwd: guard.root, input, encoding: 'utf8', windowsHide: true, maxBuffer: MAX_COPY });
  const nameOf = (file) => path.relative(guard.root, file).replace(/\\/g, '/');
  const found = places.flatMap((file) => (/[*?[]/.test(file) && !fs.existsSync(file) ? fs.globSync(nameOf(file), { cwd: guard.root }).map((name) => path.join(guard.root, name)) : [file]));
  if (!found.length) return { files: [], folders: [] };
  const ignored = git(['check-ignore', '-z', '--stdin'], ['.', ...found.map(nameOf)].join('\0'));
  const skip = new Set(String(ignored.stdout ?? '').split('\0'));
  const tracked = [0, 1].includes(ignored.status) && !skip.has('.'); // git 저장소가 아니거나, 저장소가 이 폴더를 통째로 무시하면 파일을 직접 센다
  const left = tracked ? found.filter((file) => !skip.has(nameOf(file))) : found;
  const [files, folders] = [new Set(), []];
  for (const file of left) {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) { files.add(file); continue; }
    const inside = tracked ? git(['ls-files', '-co', '--exclude-standard', '-z', '--', `:(literal)${nameOf(file)}`]).stdout.split('\0').filter(Boolean).map((name) => path.join(guard.root, name)).filter((name) => fs.existsSync(name)) : filesUnder(file);
    if (inside.length > MANY) folders.push(file); else inside.forEach((name) => files.add(name));
  }
  return files.size > MANY ? { files: [], folders: left } : { files: [...files], folders };
}

// 셸로 지우고 옮기는 파일도 편집 도구로 고칠 때처럼 자리를 받고 원본을 보관한다
async function claimShell(guard, command, cwd) {
  if (!guard.seats || guard.readOnly) return null;
  const found = touches(command, guard.root, cwd, guard.shell);
  const outside = found.files.find((file) => isSource(guard, file));
  if (outside) return sourceText(guard, outside);
  const { files, folders } = spread(guard, found.files);
  const reason = await takeSeats(guard, found.scopes, { scope: true }) ?? await takeSeats(guard, toAsk(guard, [...folders, ...files]), { whole: files });
  if (!reason) files.filter((file) => { const stat = fs.statSync(file, { throwIfNoEntry: false }); return !stat || (stat.isFile() && stat.size <= MAX_COPY); }).forEach(backup);
  return reason;
}

// ── 사본에서 일하는 배정 ── 원본(source)은 보기만 한다. 고친 것은 허브가 합친다(core/landing.js)
const isSource = (guard, file) => Boolean(guard.source) && [[file, guard.source], [realOf(file), realOf(guard.source)]].some(([name, dir]) => isInside(name, dir));
function sourceText(guard, file) {
  const place = path.relative(isInside(file, guard.source) ? guard.source : realOf(guard.source), isInside(file, guard.source) ? file : realOf(file));
  return `원본 프로젝트의 파일은 여기서 바꾸지 않습니다. 작업 폴더는 사본(${guard.root.replace(/\\/g, '/')})이니 ${path.join(guard.root, place).replace(/\\/g, '/')} 를 쓰세요. 보고하면 허브가 원본에 합칩니다`;
}
// 명령에 원본의 경로가 적혀 있는가. '/c/일' 처럼 적어도 같고, '/c/일감' 은 다른 폴더다
function namesSource(guard, command) {
  const flat = command.replace(/[\\/]+/g, '/').toLowerCase();
  const dir = guard.source.replace(/\\/g, '/').toLowerCase();
  return [dir, dir.replace(/^([a-z]):/, '/$1')].some((name) => flat.split(name).slice(1).some((rest) => !/^[\p{L}\p{N}_.-]/u.test(rest)));
}

// 시험용으로 고쳐도 되는 임시 폴더의 파일인가. 프로젝트나 허브의 기록이 임시 폴더 안에 있어도, 링크로 불러도 그 안은 아니다
function isScratch(guard, file) {
  const real = realInTemp(file);
  const kept = [guard.root, guard.source, guard.data].filter(Boolean).flatMap((dir) => [dir, realOf(dir)]);
  return Boolean(real) && ![file, real].some((name) => /[\\/]\.git([\\/]|$)/i.test(name) || kept.some((dir) => isInside(name, dir)));
}

async function checkEdit(guard, edited, whole = []) {
  if (guard.readOnly) return '이 배정은 파일을 고칠 수 없습니다';
  if (!edited.length) return '고칠 파일을 알 수 없는 수정입니다. 파일 경로를 적어 다시 하세요';
  // 임시 폴더의 파일은 프로젝트의 것이 아니라 자리를 받지도, 되돌리기에 쓸 원본을 보관하지도 않는다
  const files = edited.filter((file) => !isScratch(guard, file));
  for (const file of files) {
    const relative = path.relative(guard.root, file).replace(/\\/g, '/');
    if (isSource(guard, file)) return sourceText(guard, file);
    if (!isInside(file, guard.root)) return `고칠 수 없는 위치입니다: ${file.replace(/\\/g, '/')}. 프로젝트 밖에서는 임시 폴더만 고칠 수 있으니 같은 곳에 다시 하지 마세요. 시험용 파일은 ${os.tmpdir().replace(/\\/g, '/')} 안에 새 이름으로 두세요. 그 안이라도 밖으로 이어진 링크, .git, 프로젝트와 허브의 기록 폴더는 안 됩니다`;
    // 허브 자신을 고치는 프로젝트에서도 허브의 기록과 도구 검사의 사본은 고치지 못한다
    if (/^\.git(\/|$)/i.test(relative) || (guard.data && isInside(file, guard.data))) return `고칠 수 없는 위치입니다: ${relative}`;
    if (!covers(guard.paths, relative)) return `배정받은 경로 밖입니다: ${relative}. 고칠 수 있는 경로: ${guard.paths.join(', ')}. 꼭 필요하면 위로 물으세요`;
    if (covers(guard.denyPaths, relative)) return `작업자가 맡아 고치는 중인 파일입니다: ${relative}. 보고가 온 뒤에 고치세요`;
  }
  if (edited.some((file) => fs.statSync(file, { throwIfNoEntry: false })?.isDirectory())) return '편집 도구로 폴더를 지울 수 없습니다. 폴더째 지워야 하면 셸 명령으로 지우세요';
  const taken = await takeSeats(guard, toAsk(guard, files), { edit: true, whole });
  if (!taken) files.forEach(backup);
  return taken;
}

// 허용이면 null, 아니면 거부 이유. 허브가 꺼져 있으면 돌아올 때까지 기다린다
async function confirm(guard, command, found) {
  const reason = [...new Set(found.map((item) => item.reason))].join(' · ');
  const kinds = found.map((item) => item.kind);
  const started = Date.now();
  for (;;) {
    const answer = await askHub(guard, '/agent/confirm', { command, reason, kinds });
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
  const store = path.join(RUN, '..', '..', 'reads', `${String(session).replace(/\W/g, '-')}${agent ? `-${String(agent).replace(/\W/g, '-')}` : ''}.jsonl`);
  // 여러 파일을 한꺼번에 읽으면 훅도 동시에 돈다. 통째로 바꿔 쓰면 막히거나 서로의 기록을 지우므로 한 줄씩 덧붙이고, 같은 것은 뒤의 줄을 쓴다
  const seen = new Map();
  try { for (const line of fs.readFileSync(store, 'utf8').split('\n')) { try { const [name, at, told] = JSON.parse(line); seen.set(name, { version: at, told }); } catch { /* 빈 줄 */ } } } catch { /* 처음 읽음 */ }
  const version = `${stat.mtimeMs}:${stat.size}`;
  const whole = sameName(`${file}|`);
  const key = input.command ? sameName(`${file}|${input.command}`) : `${whole}${[input.offset, input.limit, input.pages].filter((value) => value != null).join(',')}`;
  const known = seen.get(key)?.version === version ? seen.get(key) : stat.size < SMALL && seen.get(whole)?.version === version ? { version } : null;
  const tell = Boolean(known) && !known.told;
  try {
    fs.mkdirSync(path.dirname(store), { recursive: true });
    fs.appendFileSync(store, `${JSON.stringify([key, version, tell])}\n`);
  } catch (error) { log({ reads: error.message }); return null; } // 적지 못했으면 아끼지 않고 그대로 보여 준다
  return tell ? `${ALREADY_READ}: ${path.relative(cwd, file).replace(/\\/g, '/')}. 앞에서 읽은 뒤로 바뀌지 않았으니 그 내용을 쓰세요. 앞의 내용이 보이지 않으면 똑같이 한 번 더 부르세요. 그때는 그대로 보여 줍니다` : null;
}

// ── 긴 출력 ── 전체는 파일에 남기고 앞·오류·끝만 보이게 명령을 감싼다. Bash 는 같은 셸에서 돌려 cd 가 이어지게 한다
function trimmed(guard, { command, run_in_background: background }) {
  // 뒤에서 도는 명령은 나오는 대로 봐야 하고, exit 가 든 명령은 감싸면 출력을 보이기 전에 끝난다
  if (!isTestCommand(command) || command.includes(guard.trim) || background || /--watch\b|\b(exit|exec)\b/.test(command)) return null;
  const folder = guard.output;
  const node = process.execPath.replace(/\\/g, '/');
  const encoded = Buffer.from(command).toString('base64');
  if (guard.shell === 'powershell') return `& "${node}" "${guard.trim}" run "${folder}" ${encoded}`;
  // Codex 는 바뀐 명령을 기록에 남기므로 원래 글로 되돌릴 수 있는 꼴로 감싼다(adapters/codex.js 의 innerCommand)
  if (LOGIN_SHELL) return `${[process.execPath, guard.trim].map(quoteSh).join(' ')} run ${quoteSh(folder)} ${encoded} bash`;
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

// 사용자도 보고 판단할 수 없는 명령은 묻지 않고, 분명하게 고쳐 쓰라고 돌려보낸다
const REWRITE = {
  place: '무엇을 지우는지 알 수 없어 실행하지 않았습니다. 사용자에게 묻지 말고, 변수·~·앞 명령이 넘긴 목록 대신 지울 것의 정확한 경로를 적어 다시 하세요. 모르면 먼저 목록을 보고 경로를 확인하세요',
  hidden: '무엇을 돌리는지 볼 수 없어 실행하지 않았습니다. 사용자에게 묻지 말고, 부호화하거나 다른 명령의 출력을 셸에 넘기는 대신 돌릴 명령을 그대로 풀어 적어 다시 하세요',
  node: `허브와 다른 AI 도 node 로 돌아 함께 꺼지므로 실행하지 않았습니다. 사용자에게 묻지 말고, 네가 켠 것 하나만 포트나 명령줄로 찾아 번호로 끄세요(${process.platform === 'win32' ? '예: netstat -ano 에서 그 포트를 찾아 taskkill /F /PID 번호' : '예: ss -ltnp 에서 그 포트를 찾아 kill 번호'})`,
};

// 고친 것 없이 거듭 실패한 명령인지 허브에 묻는다(core/repeats.js). 명령마다 묻는 것이라 한 번만 묻고, 답을 듣지 못하면 막지 않고 돌게 둔다
const REPEAT_WAIT_MS = 5000;
async function repeated(guard, command) {
  if (!guard.url || !guard.callId) return null;
  try {
    const response = await fetch(`${guard.url}/agent/repeat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${guard.token}` }, body: JSON.stringify({ command, shell: guard.shell }), signal: AbortSignal.timeout(REPEAT_WAIT_MS) });
    if (!response.ok) throw new Error(`허브의 답 ${response.status}`);
    const answer = await response.json();
    return answer.ok === false && typeof answer.reason === 'string' ? answer.reason : null;
  } catch (error) { log({ repeat: error.message }); return null; }
}

async function checkShell(guard, command, cwd) {
  const blocked = forbidden(command);
  if (blocked) return `${blocked} 는 사용자가 직접 합니다. 다른 방법으로 시도하지 말고, 필요하면 보고에 적으세요`;
  if (runsPairing(command, cwd, guard.shell)) return '기기 등록과 외부 접속 설정(scripts/pair.js)은 사용자가 직접 합니다. 다른 방법으로 시도하지 말고, 필요하면 보고에 적으세요. 이 파일을 읽고 검색하는 것은 됩니다';
  if (touchesHub(guard, command)) return HUB_OFF;
  if (guard.source && (isSource(guard, cwd) || namesSource(guard, command)) && effectOf(command, { cwd, shell: guard.shell }) !== 'view') return `원본 프로젝트 폴더(${guard.source.replace(/\\/g, '/')})에서는 보기만 할 수 있습니다. 작업 폴더인 사본으로 옮겨(cd "${guard.root.replace(/\\/g, '/')}") 원본의 경로 없이 다시 하세요. 보고하면 허브가 원본에 합칩니다`;
  // 자리를 받거나 사용자에게 묻기 전에 본다
  const again = await repeated(guard, command);
  if (again) return again;
  // Codex 는 셸로 부른 apply_patch 도 돌린다. 고칠 파일을 알 수 있을 때만 편집 도구처럼 본다
  const segments = /patch/i.test(command) ? flatten(command, 0, guard.shell) : [];
  if (segments.some(({ name, args }) => /^apply_?patch$/.test(name) || args.includes('--codex-run-as-apply-patch'))) {
    const names = patchedFiles(command);
    if (!names.length || !/^apply_?patch$/.test(segments[0].name)) return `apply_patch 는 셸이 아니라 ${guard.editTool} 로 부르세요. 그래야 무엇을 고치는지 보고 원본을 보관할 수 있습니다`;
    const reason = await checkEdit(guard, names.map((name) => path.resolve(cwd, name)), wholeFiles({ tool_name: 'apply_patch', tool_input: { command }, cwd }));
    if (reason) return reason;
  }
  const target = shellWrite(command);
  if (target) return `파일은 셸로 쓰지 말고 ${guard.editTool} 로 고치세요(${target}). 그래야 원본을 보관해 되돌릴 수 있습니다. node -e 나 python 코드로 쓰는 것도 같습니다. 임시 출력은 /tmp 아래에, 그 경로를 명령에 그대로 적어 쓰세요`;
  const found = risks(command, guard.root, cwd, guard.shell);
  const unclear = found.find((item) => item.block);
  if (unclear) return `${unclear.reason}. ${REWRITE[unclear.block]}`;
  const taken = await claimShell(guard, command, cwd);
  if (taken || !found.length) return taken;
  // 답을 기다리는 동안 설명 문서의 자리는 풀렸을 수 있어 다시 받는다
  return await confirm(guard, command, found) ?? (fs.existsSync(docNote()) ? claimShell(guard, command, cwd) : null);
}

async function main(raw) {
  const input = JSON.parse(raw);
  const guard = { ...JSON.parse(fs.readFileSync(path.join(RUN, 'guard.json'), 'utf8')), callId: input.tool_use_id };
  const event = input.hook_event_name;
  log({ event, tool: input.tool_name });
  if (event === 'SessionStart') { fs.writeFileSync(path.join(RUN, 'hook-ready'), ''); return; }
  if (event === 'PermissionRequest') {
    // 앞의 PreToolUse 를 지난 것만 온다. 읽기 전용이면 샌드박스 밖으로 나가는 요청도 거부한다
    say({ hookSpecificOutput: { hookEventName: event, decision: { behavior: guard.readOnly ? 'deny' : 'allow' } } });
    return;
  }
  if (input.agent_id) who = String(input.agent_id).replace(/\W/g, '-');
  // 한 AI 는 고치기를 하나씩 하므로, 다음 도구를 부르면 앞의 고치기는 되었든 안 되었든 끝난 것이다
  if (/^(Pre|Post)ToolUse/.test(event)) await leaveDocs(guard);
  if (event === 'PostToolUse' || event === 'PostToolUseFailure') {
    // 명령과 고치기는 이미 끝났다. 살피다 고장 나도 일은 이어지게 한다
    const quiet = (what) => (error) => { log({ [what]: error.message }); return ''; };
    const [isEdit, failed] = [EDIT.test(input.tool_name), event === 'PostToolUseFailure'];
    const notes = await (isEdit ? endEdit(guard, editedFiles(input), failed) : endWork(guard)).catch(quiet('keep'));
    const problem = isEdit && !failed ? await checkSyntax(editedFiles(input)).catch(quiet('syntaxCheck')) : null;
    if (problem) log({ syntax: problem });
    if (notes) log({ notes });
    if (problem || notes) say({ ...(problem && { decision: 'block', reason: problem }), ...(notes && { hookSpecificOutput: { hookEventName: event, additionalContext: notes } }) });
    return;
  }
  if (event !== 'PreToolUse') return;
  // 허브가 모르는 도구로 보일 때만 이 인자를 붙여 부른다(adapters/claude.js). 인자 없이 부르는 옛 허브의 세션과 Codex 는 전처럼 지나가고 tools.js 도 불러오지 않는다
  if (process.argv[2] === 'unknown-tool') { if ((await import('../shared/tools.js')).isUnknown(input.tool_name)) deny(`허브가 모르는 도구라 실행하지 않았습니다: ${input.tool_name}. 새로 생긴 도구는 파일이나 명령을 어떻게 다루는지 허브가 검사할 수 없습니다. 다시 부르지 말고, 읽기는 Read, 고치기는 ${guard.editTool}, 찾기는 Grep·Glob, 명령은 Bash 로 하세요. 이 도구가 꼭 필요하면 도구 이름과 까닭을 보고에 적으세요`); return; }
  if (EDIT.test(input.tool_name)) { const reason = await checkEdit(guard, editedFiles(input), wholeFiles(input)); if (reason) deny(reason); return; }
  const command = input.tool_input?.command;
  if (typeof command !== 'string') {
    // 읽기 도구(Read, Grep, Glob)
    const place = input.tool_input?.file_path ?? input.tool_input?.path;
    const reason = place && touchesHub(guard, path.resolve(input.cwd, place)) ? HUB_OFF : input.tool_name === 'Read' ? readAgain(input) : null;
    if (reason) deny(reason);
    return;
  }
  // 앞의 명령에서 옮긴 폴더가 이어지기도 한다. 어디를 지우는지는 명령을 시작하는 폴더로 정해진다
  const cwd = path.resolve(guard.root, input.cwd ?? '', typeof input.tool_input.workdir === 'string' ? input.tool_input.workdir : '');
  const reason = await checkShell(guard, command, cwd) ?? readAgain(input);
  if (reason) { deny(reason); return; }
  await beginWork(guard, command, cwd).catch((error) => log({ keep: error.message })); // 적지 못해도 명령은 돌게 둔다
  const shorter = trimmed(guard, input.tool_input);
  if (shorter) say({ hookSpecificOutput: { hookEventName: event, permissionDecision: 'allow', updatedInput: { ...input.tool_input, command: shorter } } });
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => main(raw).catch((error) => deny(`허브 훅 오류로 막았습니다: ${error.message}`)));
