// 프로젝트의 작업 사본: 커밋 안 한 변경까지 담아 만들고, 시작점과 견주고, 지운다. 허브 서버가 부른다. 원본에서는 읽기만 한다.
// 사본 하나는 <자리>/<이름> 폴더와 그 옆의 <이름>.json 표시다. 표시가 ready 일 때만 쓰고, 아니면 만들다 끊긴 것이라 지우고 다시 만든다.
// 시작점은 사본의 .git 에 담은 트리이고 refs/pgah/start 가 가리킨다. 견줄 때는 .git/pgah 의 따로 된 색인을 써서 원본과 사본의 스테이징을 건드리지 않는다.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInside } from '../shared/commands.js';
import { replaceFile } from '../shared/replace.js';

const WIN = process.platform === 'win32';
const AT_ONCE = 16;
const FOLDER = WIN ? 'pgah-copies' : '.pgah-copies';
const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const BUSY = ['EPERM', 'EBUSY', 'EACCES'];
const GONE = ['ENOENT', 'ENOTDIR'];
const START = 'refs/pgah/start';
const PATHS = ['--pathspec-from-file=-', '--pathspec-file-nul'];
// 허브가 AI 에 건 커밋 막기(GIT_CONFIG_*)를 서버가 물려받으면 사본의 브랜치도 못 만든다. 켤 때 물려받은 것은 모두 뺀다
const cleanGit = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const CONFIG = ['core.quotepath=off', 'core.longpaths=true', 'core.fsmonitor=false', 'core.untrackedCache=false', 'core.hooksPath=/dev/null'].flatMap((item) => ['-c', item]);
const RAW = ['core.autocrlf=false', 'core.safecrlf=false', 'advice.addEmbeddedRepo=false'].flatMap((item) => ['-c', item]);
// 저장소의 .gitattributes 보다 앞선다. 줄바꿈 변환과 LFS 같은 필터 없이 파일을 한 글자도 바꾸지 않고 담는다
const RAW_ATTRIBUTES = '* -text -ident -filter !eol !working-tree-encoding\n';
// 사본에서도 git status·diff 가 원본과 같게 나오게 가져올 설정. 원격 주소는 가져오지 않아 원본이나 서버로 push 할 길이 없다
const CARRIED = /^(core\.(autocrlf|eol|safecrlf|filemode|ignorecase|symlinks|precomposeunicode|excludesfile|attributesfile)|(filter|diff|merge)\..+)$/;

function run(cwd, args, { env = {}, input = '', encoding = 'utf8' } = {}) {
  return new Promise((resolve) => {
    const child = execFile('git', [...CONFIG, ...args], { cwd, env: { ...cleanGit, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...env }, encoding, maxBuffer: 1 << 30, windowsHide: true },
      (error, out, err) => resolve({ code: error ? error.code ?? -1 : 0, out, err: String(err).trim() || error?.message || '' }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
async function git(cwd, args, options) {
  const { code, out, err } = await run(cwd, args, options);
  if (code !== 0) throw new Error(`git ${args.find((item) => /^[a-z]/.test(item) && !item.includes('='))}: ${err.slice(0, 500)}`);
  return out;
}
const names = (text) => text.split('\0').filter(Boolean);
const slashed = (file) => file.replaceAll(path.sep, '/');
const look = (file) => fs.promises.lstat(file).catch((error) => { if (GONE.includes(error.code)) return null; throw error; });

async function each(list, work, count = AT_ONCE) {
  let next = 0;
  await Promise.all(Array.from({ length: count }, async () => { while (next < list.length) await work(list[next++]); }));
}

// 한 사본의 일은 한 번에 하나씩 한다
const turns = new Map();
function inTurn(key, work) {
  const mine = (turns.get(key) ?? Promise.resolve()).then(work);
  const end = mine.then(() => {}, () => {}).then(() => { if (turns.get(key) === end) turns.delete(key); });
  turns.set(key, end);
  return mine;
}

// 링크를 푼 진짜 경로. 아직 없는 폴더는 있는 데까지만 푼다
function real(file) {
  const full = path.resolve(file);
  try { return fs.realpathSync.native(full); } catch { return path.dirname(full) === full ? full : path.join(real(path.dirname(full)), path.basename(full)); }
}

// ── 둘 곳 ──

// 사용자 폴더가 먼저다. 드라이브 맨 위는 이 PC 의 다른 계정도 읽을 수 있다
function candidates(top) {
  const above = [];
  for (let dir = path.dirname(top); ; dir = path.dirname(dir)) { above.unshift(dir); if (path.dirname(dir) === dir) break; }
  return [path.join(os.homedir(), '.pgah-copies'), ...(WIN ? above.slice(0, 1) : above).map((dir) => path.join(dir, FOLDER))];
}

function whyNot(dir, top, avoid) {
  if (!path.isAbsolute(dir)) return '전체 경로가 아님';
  if (/\s/.test(dir)) return '경로에 빈칸이 있음';
  const place = real(dir);
  if (/\s/.test(place)) return '경로에 빈칸이 있음';
  for (const [other, label] of avoid) {
    if (isInside(place, other)) return `${label} 안임`;
    if (isInside(other, place)) return `그 안에 ${label} 있음`;
  }
  let near = place;
  while (!fs.existsSync(near) && path.dirname(near) !== near) near = path.dirname(near);
  if (!fs.existsSync(near)) return '없는 드라이브임';
  if (fs.statSync(near).dev !== fs.statSync(top).dev) return '프로젝트와 다른 드라이브임';
  try {
    fs.mkdirSync(place, { recursive: true, mode: 0o700 });
    const probe = path.join(place, `probe-${process.pid}.tmp`);
    fs.writeFileSync(probe, '');
    fs.rmSync(probe);
  } catch (error) { return `쓸 수 없음(${error.code})`; }
  return '';
}

// 사본을 둘 폴더. places 를 주면 그 폴더들만 보고, 임시 폴더도 된다(사용자가 고른 자리, 시험). → { ok: true, dir } | { ok: false, why }
export async function placeFor({ project, data, places }) {
  const found = await run(project, ['rev-parse', '--show-toplevel']);
  const top = real(found.code === 0 ? found.out.trim() : project);
  const avoid = [[top, '프로젝트'], [real(data), '허브의 data'], ...(places ? [] : [[real(os.tmpdir()), '임시 폴더']])];
  const hub = crypto.createHash('sha256').update(real(data).toLowerCase()).digest('hex').slice(0, 8); // 한 PC 의 다른 허브와 섞이지 않게
  const tried = [];
  for (const base of new Set(places ?? candidates(top))) {
    const dir = path.join(base, hub);
    const why = whyNot(dir, top, avoid);
    if (!why) return { ok: true, dir };
    tried.push(`${base}: ${why}`);
  }
  return { ok: false, why: `사본을 둘 곳이 없음 · ${tried.join(' · ')}` };
}

// ── 쓸 수 있는 프로젝트인가 ──

// → { ok: true, top: 저장소의 맨 위, prefix: 그 안의 프로젝트 폴더('' 또는 '앱/') } | { ok: false, why }
export async function usable(project) {
  const no = (why) => ({ ok: false, why });
  if (!fs.existsSync(project)) return no('프로젝트 폴더가 없음');
  const found = await run(project, ['rev-parse', '--show-toplevel', '--show-prefix', '--is-shallow-repository', '--git-path', 'objects/info/alternates']);
  if (found.code === 'ENOENT') return no('git 이 설치되어 있지 않음');
  if (found.code !== 0) return no(/not a git repository|must be run in a work tree/.test(found.err) ? 'git 저장소가 아님' : `git 이 이 폴더를 읽지 못함: ${found.err.slice(0, 200)}`);
  const [head, prefix, shallow, alternates] = found.out.split('\n');
  const top = path.resolve(head);
  if (shallow === 'true') return no('일부 기록만 받은 저장소(shallow clone)임');
  if (fs.existsSync(path.resolve(project, alternates))) return no('다른 저장소의 git 객체를 빌려 쓰는 저장소임');
  const [config, staged, list] = await Promise.all([['config', '-z', '--list'], ['ls-files', '-z', '-s'], ['ls-files', '-z', '-co', '--exclude-standard']].map((args) => git(top, args)));
  if (names(config).some((item) => /^core\.sparsecheckout\ntrue$|^extensions\.partialclone\n|^remote\..+\.promisor\ntrue$/i.test(item))) return no('일부 파일만 받은 저장소(sparse·partial clone)임');
  if (names(staged).some((item) => item.startsWith('160000 '))) return no('하위 저장소(submodule)가 있음');
  const nested = names(list).filter((name) => name.endsWith('/'));
  if (nested.length) return no(`안에 다른 git 저장소가 있음: ${nested.slice(0, 3).join(', ')}`);
  const seen = names(list).some((name) => name.startsWith(prefix) && !/^\.git(ignore|attributes)$/.test(name.slice(prefix.length)));
  if (!seen && fs.readdirSync(project).some((name) => !/^\.git(ignore|attributes)?$/.test(name))) return no('저장소가 이 폴더를 통째로 무시함');
  return { ok: true, top, prefix };
}

// ── 표시 ──

const markOf = (place, name) => path.join(place, `${name}.json`);
function readMark(place, name) {
  if (!NAME.test(name)) throw new Error(`사본 이름으로 쓸 수 없음: ${name}`);
  let text;
  try { text = fs.readFileSync(markOf(place, name), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  try { const mark = JSON.parse(text); return mark?.kind === 'pgah-copy' ? mark : null; } catch { return null; }
}
function writeMark(place, name, mark) {
  const temp = `${markOf(place, name)}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ kind: 'pgah-copy', ...mark }), { flush: true }); // 이름만 바뀌고 내용이 빈 채 PC 가 꺼지지 않게
  replaceFile(temp, markOf(place, name));
}
// 폴더의 고유 번호. 같은 이름의 다른 폴더를 내 것으로 여기지 않는다
const idOf = (dir) => { const stat = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false }); return stat?.isDirectory() ? String(stat.ino) : null; };
const copyOf = (place, name, { source, top, prefix, made, skipped, left }) => ({ place, name, dir: path.join(place, name), root: path.join(place, name, prefix), source, top, prefix, made, skipped, left });

// 다 만들어진 사본. 없거나 만들다 끊긴 것이면 null
export function open({ place, name }) {
  const mark = readMark(place, name);
  return mark?.state === 'ready' && idOf(path.join(place, name)) === mark.id ? copyOf(place, name, mark) : null;
}
function must(copy) {
  const now = open(copy);
  if (!now) throw new Error(`사본이 없거나 온전하지 않음: ${copy.name}`);
  return now;
}

// 이 자리의 사본 모두. 만들거나 지우다 끊긴 것도 나온다. → [{ name, dir, state: 'making'|'ready'|'removing', source, made }]
export function list(place) {
  if (!fs.existsSync(place)) return [];
  return fs.readdirSync(place).filter((file) => file.endsWith('.json') && NAME.test(file.slice(0, -5))).map((file) => file.slice(0, -5))
    .map((name) => ({ name, mark: readMark(place, name) })).filter(({ mark }) => mark)
    .map(({ name, mark: { state, source, made } }) => ({ name, dir: path.join(place, name), state, source, made }));
}

// ── 베끼기 ──

// 다른 프로그램이 잠근 파일은 잠깐 기다려 보고, 끝내 못 읽으면 skipped 에 적는다
async function copyFile(from, to, job) {
  for (let turn = 1; ; turn += 1) {
    try { await fs.promises.copyFile(from, to, fs.constants.COPYFILE_FICLONE); return; } catch (error) {
      if (GONE.includes(error.code) && !fs.existsSync(from)) return; // 그 사이 지워짐
      if (!BUSY.includes(error.code)) throw error;
      if (turn === 5) { await fs.promises.rm(to, { force: true }); job.skipped.push(slashed(path.relative(job.top, from))); return; }
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  }
}

// 원본 안을 가리키는 전체 경로 링크를 그대로 두면 사본에서 고친 것이 원본에 쓰인다. 사본 안의 같은 곳으로 돌린다.
// git 이 담는 링크(tracked)는 내용이 바뀌면 안 되므로 돌리지 않고 뺀다
async function copyLink(from, to, job, tracked) {
  const skip = () => { job.skipped.push(slashed(path.relative(job.top, from))); };
  const text = await fs.promises.readlink(from);
  const full = path.resolve(path.dirname(from), text);
  const inside = [[full, job.top], [real(full), real(job.top)]].find(([file, top]) => isInside(file, top));
  let target = text;
  if (path.isAbsolute(text)) { if (inside) { if (tracked) return skip(); target = path.join(job.dir, path.relative(inside[1], inside[0])); } } else if (!inside && !tracked) target = full;
  const stat = await fs.promises.stat(from).catch(() => null);
  try { await fs.promises.symlink(target, to, WIN ? (stat?.isDirectory() ? 'junction' : 'file') : undefined); } catch (error) {
    if (error.code === 'EEXIST') return undefined;
    if (WIN && error.code === 'EPERM' && stat?.isFile() && !tracked) return copyFile(from, to, job); // 윈도우는 권한이 없으면 파일 링크를 못 만든다
    return skip();
  }
  return undefined;
}

async function copyOne(from, to, job, tracked) {
  const stat = await look(from);
  if (stat?.isSymbolicLink()) await copyLink(from, to, job, tracked);
  else if (stat?.isFile()) await copyFile(from, to, job);
}

async function copyTree(from, to, job) {
  const files = [];
  for (let level = [[from, to]]; level.length;) {
    const below = [];
    await each(level, async ([source, target]) => {
      await fs.promises.mkdir(target, { recursive: true });
      for (const item of await fs.promises.readdir(source, { withFileTypes: true })) (item.isDirectory() ? below : files).push([path.join(source, item.name), path.join(target, item.name)]);
    });
    level = below;
  }
  await each(files, ([source, target]) => copyOne(source, target, job));
}

// 색인을 옮길 때 고친 시각도 지킨다. git 이 "색인과 같은 때 고친 파일"을 다시 살피는 기준이다
async function copyKept(from, to) {
  if (!fs.existsSync(from)) return;
  const { atime, mtime } = await fs.promises.stat(from);
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  await fs.promises.copyFile(from, to);
  await fs.promises.utimes(to, atime, mtime);
}

// git 설정 파일의 한 항목. 'filter.이름.clean' 처럼 가운데 이름이 있으면 따옴표로 묶는다. 하나씩 git config 로 쓰면 git 을 띄우는 시간이 사본 만드는 시간의 반이다
function configLine(key, value) {
  const quoted = (text) => `"${text.replace(/[\\"]/g, '\\$&').replaceAll('\n', '\\n')}"`;
  const [first, last] = [key.indexOf('.'), key.lastIndexOf('.')];
  return `[${key.slice(0, first)}${last > first ? ` ${quoted(key.slice(first + 1, last))}` : ''}]\n\t${key.slice(last + 1)} = ${quoted(value)}\n`;
}

async function copyGit({ top, dir }) {
  const to = path.join(dir, '.git');
  // --local 은 객체를 하드링크로 가져온다. 빌려 쓰면(--shared) 원본의 git gc 뒤 시작점이 사라진다
  await git(dir, ['clone', '-q', '--mirror', '--local', '--template=', top, to]);
  const [head, index, exclude, attributes] = (await git(top, ['rev-parse', ...['HEAD', 'index', 'info/exclude', 'info/attributes'].flatMap((name) => ['--git-path', name])])).split('\n').map((file) => path.resolve(top, file));
  const shared = fs.readdirSync(path.dirname(index)).filter((name) => name.startsWith('sharedindex.')).map((name) => path.join(path.dirname(index), name));
  for (const [from, name] of [[head, 'HEAD'], [exclude, 'info/exclude'], [exclude, 'pgah/info/exclude'], [attributes, 'info/attributes'], ...shared.map((file) => [file, path.basename(file)]), [index, 'index']]) await copyKept(from, path.join(to, name));
  await git(dir, ['config', '--remove-section', 'remote.origin']);
  // 사본에서 저절로 도는 gc 는 함께 쓰는 객체를 정리하며 원본 객체의 읽기 전용 표시를 푼다
  const own = [['core.bare', 'false'], ['core.longpaths', 'true'], ['gc.auto', '0'], ['maintenance.auto', 'false']];
  const carried = names(await git(top, ['config', '--local', '-z', '--list'])).map((item) => { const cut = item.indexOf('\n'); return cut < 0 ? [item, 'true'] : [item.slice(0, cut), item.slice(cut + 1)]; }).filter(([key]) => CARRIED.test(key));
  await fs.promises.appendFile(path.join(to, 'config'), [...own, ...carried].map(([key, value]) => configLine(key, value)).join(''));
  // 견줄 때만 쓰는 git 폴더. 객체는 사본의 것을 쓴다
  const beside = path.join(to, 'pgah');
  for (const name of ['info', 'objects', 'refs']) await fs.promises.mkdir(path.join(beside, name), { recursive: true });
  await fs.promises.copyFile(path.join(to, 'config'), path.join(beside, 'config'));
  await fs.promises.writeFile(path.join(beside, 'HEAD'), 'ref: refs/heads/none\n');
  await fs.promises.writeFile(path.join(beside, 'info', 'attributes'), RAW_ATTRIBUTES);
}

async function copyFiles({ top, dir, prefix, carry }, job) {
  const [files, ignored] = (await Promise.all([['-co'], ['-o', '-i', '--directory']].map((args) => git(top, ['ls-files', '-z', ...args, '--exclude-standard'])))).map((text) => [...new Set(names(text))]);
  // 이름이 UTF-8 이 아니면 여기서 읽지 못한다. 지운 파일로 여기지 않게 알린다
  job.skipped.push(...files.filter((name) => name.includes('\uFFFD')));
  for (const folder of new Set(files.map((name) => path.dirname(name)))) if (fs.existsSync(path.join(top, folder))) await fs.promises.mkdir(path.join(dir, folder), { recursive: true });
  await fs.promises.mkdir(path.join(dir, prefix), { recursive: true });
  await each(files, (name) => copyOne(path.join(top, name), path.join(dir, name), job, true));
  const packages = new Set(ignored.map((name) => name.match(/^(?:.*?\/)?node_modules(?=\/|$)/)?.[0]).filter(Boolean));
  const asked = carry.map((name) => slashed(path.normalize(path.join(prefix, name))).replace(/\/$/, ''));
  if (asked.some((name) => path.isAbsolute(name) || /^\.\.?(\/|$)|^\.git(\/|$)/i.test(name))) throw new Error(`사본에 담을 수 없는 경로: ${carry.join(', ')}`);
  for (const name of [...packages, ...asked]) {
    const [from, to] = [path.join(top, name), path.join(dir, name)];
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    const stat = await look(from);
    // node_modules 자체가 밖으로 이어진 링크면 안의 것을 베낀다. 이어 두면 사본에서 설치할 때 원본 것이 바뀐다
    const outside = stat?.isSymbolicLink() && fs.existsSync(from) && !isInside(real(from), real(top));
    if (stat?.isDirectory() || (outside && fs.statSync(from).isDirectory())) await copyTree(outside ? real(from) : from, to, job); else await copyOne(from, to, job);
  }
  job.left = notCarried(ignored, asked);
}

const notCarried = (ignored, asked) => ignored.map((name) => name.replace(/\/$/, '')).filter((name) => !/(^|\/)node_modules(\/|$)/.test(name) && !asked.includes(name));
// 지금 사본을 만들면 담기지 않을 것(프로젝트 기준). 만들기 전에 사용자가 보고 고르게 한다
export const leftOf = async (project, carry = []) => notCarried([...new Set(names(await git(project, ['ls-files', '-z', '-o', '-i', '--directory', '--exclude-standard'])))], carry);

// ── 만들기 ──

// 이미 다 만들어진 같은 프로젝트의 사본이 있으면 그것을 돌려준다(reused). 반쪽은 지우고 다시 만든다. 못 만들면 만들던 것을 지우고 던진다.
// carry: 저장소가 무시하지만 함께 가져갈 것(예: ['.env']). node_modules 는 늘 베낀다.
// → { place, name, dir: 사본 폴더, root: 그 안의 프로젝트 폴더(AI 의 작업 폴더), source, top, prefix, made, skipped: 잠겨서 못 담은 파일, left: 무시되어 담지 않은 것, reused }
export function make({ project, place, name, carry = [] }) {
  return inTurn(path.join(place, name), async () => {
    const source = path.resolve(project);
    const ready = open({ place, name });
    if (ready && ready.source !== source) throw new Error(`${name} 은 다른 프로젝트의 사본임`);
    if (ready) return { ...ready, reused: true };
    const fit = await usable(source);
    if (!fit.ok) throw new Error(fit.why);
    const why = whyNot(place, fit.top, [[real(fit.top), '프로젝트']]);
    if (why) throw new Error(`사본을 둘 수 없음: ${why}`);
    await drop(place, name);
    const dir = path.join(place, name);
    const mark = { state: 'making', source, top: fit.top, prefix: fit.prefix, made: Date.now() };
    const job = { top: fit.top, dir, skipped: [], left: [] };
    writeMark(place, name, mark); // 폴더보다 먼저 적는다. 어디서 끊겨도 반쪽인 줄 안다
    try {
      await fs.promises.mkdir(dir);
      mark.id = idOf(dir);
      writeMark(place, name, mark);
      await copyGit({ ...fit, dir });
      await copyFiles({ ...fit, dir, carry }, job);
      const { tree, skipped } = await treeOf({ dir, top: fit.top }, 'copy');
      await git(dir, ['update-ref', START, tree], { env: { GIT_DIR: path.join(dir, '.git') } });
      Object.assign(mark, { state: 'ready', skipped: [...new Set([...job.skipped, ...skipped])], left: job.left });
      writeMark(place, name, mark);
    } catch (error) {
      await drop(place, name).catch(() => {}); // 못 지워도 표시가 반쪽이라고 말한다
      throw error;
    }
    return { ...copyOf(place, name, mark), reused: false };
  });
}

// ── 견주기 ──

// 폴더의 지금 내용을 사본의 .git 에 트리로 담는다. which 는 'copy'(사본) 또는 'source'(원본)이고 색인이 따로다. skipped 는 못 읽은 파일과 안에 새로 생긴 저장소
async function treeOf({ dir, top }, which) {
  const root = which === 'copy' ? dir : top;
  if (!fs.existsSync(path.join(root, '.git'))) throw new Error(`git 저장소가 없음: ${root}`); // 빠진 드라이브를 모두 지운 것으로 여기지 않는다
  const real = which === 'copy' ? { GIT_DIR: path.join(dir, '.git'), GIT_WORK_TREE: dir } : {};
  const index = path.join(dir, '.git', 'pgah', `${which}.index`);
  const env = { GIT_DIR: path.dirname(index), GIT_WORK_TREE: root, GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: path.join(dir, '.git', 'objects') };
  const take = async () => {
    await fs.promises.rm(`${index}.lock`, { force: true }); // 도중에 꺼진 허브가 남긴 것
    // 시작점에 있던 파일은 나중에 무시 목록에 들어가도 이어서 본다
    if (!fs.existsSync(index)) { const start = await run(dir, ['rev-parse', '--verify', '-q', START], { env: { GIT_DIR: path.join(dir, '.git') } }); if (start.code === 0) await git(root, ['read-tree', start.out.trim()], { env }); }
    const nested = names(await git(root, ['ls-files', '-z', '-o', '--exclude-standard'], { env })).filter((name) => name.endsWith('/')).map((name) => name.slice(0, -1));
    const forced = names(await git(root, ['ls-files', '-z', '-c', '-i', '--exclude-standard'], { env: real })).filter((name) => fs.existsSync(path.join(root, name))); // 무시 목록에 있지만 저장소에 담긴 것
    const skipped = [...nested];
    for (const [args, paths, more] of [[[], ['.', ...nested.map((name) => `:(exclude,literal)${name}`)], {}], [['-f'], forced, { GIT_LITERAL_PATHSPECS: '1' }]]) {
      if (!paths.length) continue;
      const done = await run(root, [...RAW, 'add', '-A', '--ignore-errors', ...args, ...PATHS], { env: { ...env, ...more }, input: paths.join('\0') });
      const unread = [...done.err.matchAll(/^error: unable to index file '(.*)'$/gm)].map((match) => match[1]);
      if (done.code !== 0 && !unread.length) throw new Error(`git add: ${done.err.slice(0, 500)}`);
      skipped.push(...unread);
    }
    return { tree: (await git(root, ['write-tree'], { env })).trim(), skipped: [...new Set(skipped)] };
  };
  // 색인이 깨졌거나 색인이 믿는 객체가 사라졌으면(사본에서 돌린 gc) 처음부터 다시 담는다
  try { return await take(); } catch { await fs.promises.rm(index, { force: true }); return take(); }
}

async function compare(copy, which) {
  const { dir, top, prefix } = must(copy);
  const env = { GIT_DIR: path.join(dir, '.git') };
  const { tree, skipped } = await treeOf({ dir, top }, which);
  await git(dir, ['update-ref', `refs/pgah/${which}`, tree], { env }); // 합치는 동안 gc 가 치우지 않게
  const parts = names(await git(dir, ['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', START, tree], { env }));
  const all = Array.from({ length: parts.length / 2 }, (_, i) => {
    const [oldMode, mode, oldId, id, status] = parts[i * 2].slice(1).split(' ');
    return { path: parts[i * 2 + 1], kind: { A: 'added', D: 'deleted' }[status] ?? 'changed', before: status === 'A' ? null : { id: oldId, mode: oldMode }, after: status === 'D' ? null : { id, mode } };
  });
  const [mine, outside] = [true, false].map((want) => all.filter((item) => item.path.startsWith(prefix) === want));
  return { tree, files: mine.map((item) => ({ ...item, path: item.path.slice(prefix.length) })), outside, skipped };
}

// 시작점 뒤로 달라진 것. changes 는 사본, drift 는 원본의 지금을 본다. 원본에서는 읽기만 한다.
// → { tree, files: [{ path: 프로젝트 기준, kind: 'added'|'changed'|'deleted', before: { id, mode }|null, after: { id, mode }|null }], outside: 저장소 안이지만 프로젝트 폴더 밖(경로는 저장소 기준), skipped: 못 읽은 것 }
export const changes = (copy) => inTurn(path.join(copy.place, copy.name), () => compare(copy, 'copy'));
export const drift = (copy) => inTurn(path.join(copy.place, copy.name), () => compare(copy, 'source'));

// before·after 의 id 로 내용을 읽는다 → Buffer. 없으면 던진다
export const read = (copy, id) => git(must(copy).dir, ['cat-file', 'blob', id], { env: { GIT_DIR: path.join(copy.dir, '.git') }, encoding: 'buffer' });

// 시작점의 파일 내용 → Buffer, 시작점에 없던 파일이면 null. file 은 프로젝트 기준
export async function startAt(copy, file) {
  const { dir, prefix } = must(copy);
  const found = names(await git(dir, ['ls-tree', '-z', '--full-tree', START, '--', prefix + slashed(file)], { env: { GIT_DIR: path.join(dir, '.git') } }))[0]?.match(/^\d+ blob ([0-9a-f]+)\t/);
  return found ? read(copy, found[1]) : null;
}

// 시작점에 이 이름(대소문자까지)의 파일이나 폴더가 있었는가
export const hadAtStart = async (copy, name) => names(await git(must(copy).dir, ['ls-tree', '-z', '--full-tree', '--name-only', START, '--', copy.prefix + slashed(name)], { env: { GIT_DIR: path.join(copy.dir, '.git') } })).length > 0;

// 시작점을 원본의 새 내용으로 옮긴다. 원본의 변경을 사본에 합쳐 쓴 다음, 그때 쓴 drift 의 tree 로 부른다. 그 뒤 원본이 또 바뀌었어도 다음 drift 에 나온다
export const moveStart = (copy, tree) => inTurn(path.join(copy.place, copy.name), async () => {
  const { dir } = must(copy);
  const env = { GIT_DIR: path.join(dir, '.git') };
  if (!/^[0-9a-f]{40,64}$/.test(tree) || (await run(dir, ['cat-file', '-t', tree], { env })).out.trim() !== 'tree') throw new Error('시작점으로 쓸 수 없음: drift 가 돌려준 tree 가 아님');
  await git(dir, ['update-ref', START, tree], { env });
});

// ── 크기와 지우기 ──

// 링크 안으로는 들어가지 않는다. 다른 드라이브가 걸린 폴더가 있으면 던진다
async function walk(dir, { onFile = () => {}, onLink = () => {} }) {
  const { dev } = await fs.promises.lstat(dir);
  for (let level = [dir]; level.length;) {
    const below = [];
    await each(level, async (folder) => {
      const stat = await look(folder);
      if (!stat) return;
      if (stat.dev !== dev) throw new Error(`다른 드라이브가 이어져 있음: ${folder}`);
      for (const item of await fs.promises.readdir(folder, { withFileTypes: true })) {
        const file = path.join(folder, item.name);
        if (item.isSymbolicLink()) await onLink(file); else if (item.isDirectory()) below.push(file); else await onFile(file);
      }
    });
    level = below;
  }
}

// → { files, bytes: 사본이 따로 차지하는 크기, shared: 원본과 하드링크로 함께 쓰는 git 객체의 크기 }
export async function sizeOf(copy) {
  const size = { files: 0, bytes: 0, shared: 0 };
  await walk(must(copy).dir, { onFile: async (file) => { const stat = await look(file); if (stat) { size.files += 1; size[stat.nlink > 1 ? 'shared' : 'bytes'] += stat.size; } } });
  return size;
}

async function drop(place, name) {
  const dir = path.join(place, name);
  const mark = readMark(place, name);
  const there = await look(dir);
  if (!mark && there) throw new Error(`이 허브가 만든 사본이 아니라서 지우지 않음: ${dir}`);
  if (!mark) return { removed: false, links: 0 };
  let links = 0;
  if (there) {
    if (!mark.id) { // 폴더를 만든 직후 끊김. 비어 있을 때만 내 것이다
      try { await fs.promises.rmdir(dir); } catch { throw new Error(`이 허브가 만든 사본인지 알 수 없어 지우지 않음: ${dir}`); }
    } else {
      if (idOf(dir) !== mark.id) throw new Error(`이 허브가 만든 사본이 아니라서 지우지 않음: ${dir}`);
      writeMark(place, name, { ...mark, state: 'removing' });
      // 밖으로 이어진 링크부터 끊는다. 링크만 지우고 가리키는 곳은 건드리지 않는다
      await walk(dir, { onLink: async (file) => { await fs.promises.unlink(file); links += 1; } });
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }
  await fs.promises.rm(markOf(place, name), { force: true });
  return { removed: Boolean(there), links };
}

// 표시와 폴더 번호가 맞는 사본만 지운다. 아니면 던진다. 지우다 끊기면 다시 부른다. → { removed: 지운 것이 있었나, links: 끊은 링크 수 }
export const remove = ({ place, name }) => inTurn(path.join(place, name), () => drop(place, name));
