// 작업 전후 폴더를 통째로 견줘 바뀐 파일의 앞뒤 내용을 보관한다. 중계(relay.js) 안에서 돈다.
// git 저장소면 임시 색인과 data/ 의 객체 폴더를 써서 대상 저장소의 .git 을 건드리지 않는다. 저장소가 아니면 훅이 보관한 파일만 견준다.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Blobs } from '../store/blobs.js';
import { replaceFile } from '../shared/replace.js';

const MAX_FILE = 64 * 1024 * 1024;
const MAX_CHANGES = 3000;
const AT_ONCE = 6; // 함께 띄우는 git
const PATHS_AT_ONCE = 50;
const TRIES = 3;
const RETRY_MS = 2000;
const cleanGit = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const ADD_CONFIG = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'advice.addEmbeddedRepo=false'];

function git(cwd, args, env = {}, encoding = 'utf8') {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-c', 'core.quotepath=off', ...args], { cwd, env: { ...cleanGit, GIT_OPTIONAL_LOCKS: '0', ...env }, encoding, maxBuffer: 1 << 30, windowsHide: true },
      (error, stdout, stderr) => (error ? reject(new Error(String(stderr || error.message).slice(0, 500))) : resolve(stdout)));
    child.stdin.end();
  });
}

// 색인을 옮길 때 고친 시각도 지킨다. git 이 "색인과 같은 때 고친 파일"을 다시 살피는 기준이기 때문이다
function copyIndex(from, to) {
  const { atime, mtime } = fs.statSync(from);
  const temp = `${to}.${process.pid}.tmp`;
  fs.copyFileSync(from, temp);
  fs.utimesSync(temp, atime, mtime);
  replaceFile(temp, to);
}

// 몇 개씩 함께 한다. 하나씩 하면 바뀐 파일이 많을 때 git 을 띄우는 시간만 몇 분이 된다
async function together(list, work) {
  const left = [...list];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (left.length) await work(left.shift()); }));
}

// 새 객체는 실행마다 따로 둔 폴더에 쓴다. 한 폴더에 git 둘이 같은 객체를 함께 쓰면 윈도우는 Permission denied 로 막고, 그 파일이 기록에서 빠진다
const objectEnv = (repo) => ({ GIT_OBJECT_DIRECTORY: repo.objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: [repo.pool, repo.realObjects].filter(Boolean).join(path.delimiter) });

// 다음 실행이 다시 담지 않게 새 객체를 함께 쓰는 창고로 옮긴다. 이름이 내용의 해시라 이미 있으면 같은 것이다. 링크는 있는 파일을 덮지 않고 한 번에 나타난다
function publish({ objects, pool }) {
  const names = fs.readdirSync(objects, { recursive: true, withFileTypes: true }).filter((item) => item.isFile() && !item.name.startsWith('tmp_'))
    .map((item) => path.relative(objects, path.join(item.parentPath, item.name))).sort((a, b) => a.endsWith('.idx') - b.endsWith('.idx'));
  for (const name of names) {
    const [from, to] = [path.join(objects, name), path.join(pool, name)];
    if (fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try { fs.linkSync(from, to); } catch (error) {
      if (error.code === 'EEXIST') continue;
      // 링크를 못 만드는 디스크
      const temp = `${to}.${process.pid}.tmp`;
      fs.copyFileSync(from, temp);
      replaceFile(temp, to);
    }
  }
}

async function writeTree(cwd, index, repo) {
  const env = { GIT_INDEX_FILE: index, ...objectEnv(repo) };
  // 다른 프로그램이 잠근 파일이 있어도 나머지는 담는다
  await git(cwd, [...repo.raw, ...ADD_CONFIG, 'add', '-A', '--ignore-errors', '--', '.'], env).catch((error) => { if (/not a git repository|(tree|after)\.index\.lock/i.test(error.message)) throw error; }); // 색인이 잠겼으면 하나도 담지 못한 것이다
  return (await git(cwd, ['write-tree'], env)).trim();
}

// 줄바꿈 변환과 LFS 같은 필터는 .gitattributes 가 켠다. 빈 트리를 속성 출처로 주면 파일을 한 글자도 바꾸지 않고 담는다(git 2.41부터)
async function rawOption(cwd) {
  try {
    const option = [`--attr-source=${(await git(cwd, ['hash-object', '-t', 'tree', '--stdin'])).trim()}`];
    await git(cwd, [...option, 'rev-parse', '--git-dir']);
    return option;
  } catch { return []; }
}

// store: data/snapshots. projectId 별로 객체 폴더와 마지막 색인을 이어 써서 두 번째부터 빠르다
export async function takeBefore({ cwd, dir, store, projectId }) {
  let info;
  try { info = (await git(cwd, ['rev-parse', '--show-prefix', '--git-path', 'index', '--git-path', 'objects'])).split('\n'); } catch (error) { return { git: false, why: error.message }; }
  const area = path.join(store, 'git', String(projectId));
  const repo = { objects: path.join(dir, 'objects'), pool: path.join(area, 'objects'), realObjects: path.resolve(cwd, info[2]), prefix: info[0], shared: path.join(area, 'index'), raw: await rawOption(cwd) };
  for (const folder of [repo.objects, repo.pool]) fs.mkdirSync(folder, { recursive: true });
  const index = path.join(dir, 'tree.index');
  // 색인은 빨리 하려고 가져올 뿐이라, 못 쓰면(없거나, 적는 순간 PC 가 꺼져 깨졌거나) 다음 것을 쓰고 모두 안 되면 처음부터 담는다
  for (const seed of [repo.shared, path.resolve(cwd, info[1])].filter((file) => fs.existsSync(file))) {
    try { copyIndex(seed, index); return { git: true, ...repo, index, tree: await writeTree(cwd, index, repo) }; } catch { fs.rmSync(index, { force: true }); }
  }
  return { git: true, ...repo, index, tree: await writeTree(cwd, index, repo) };
}

const readBackups = (dir) => {
  const folder = path.join(dir, 'backup');
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).filter((name) => name.endsWith('.json')).map((name) => {
    const { file, existed } = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
    return { file, before: existed ? fs.readFileSync(path.join(folder, name.replace(/json$/, 'bak'))) : null };
  });
};
const readNow = (file) => { try { const stat = fs.statSync(file); return stat.isFile() ? { size: stat.size, at: Math.round(stat.ctimeMs), data: stat.size > MAX_FILE ? null : fs.readFileSync(file) } : { data: null }; } catch { return { data: null }; } };

// 바뀌기 전 내용을 한 글자도 다르지 않게 꺼낸다. 대상 저장소의 색인에서 온 항목은 줄바꿈이 바뀌어 저장됐을 수 있어,
// 색인에 적힌 원래 파일 크기와 맞는 것을 고른다. 맞는 것이 없으면(줄바꿈이 섞인 파일) 되돌릴 수 없다고 본다
async function readOriginal({ cwd, before, env, file, size }) {
  const name = `${before.tree}:${before.prefix}${file}`;
  const stored = await git(cwd, ['cat-file', 'blob', name], env, 'buffer');
  if (!size || stored.length === size) return stored;
  const filtered = await git(cwd, ['cat-file', '--filters', name], env, 'buffer');
  if (filtered.length === size) return filtered;
  const crlf = Buffer.from(stored.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1');
  if (crlf.length === size) return crlf;
  throw new Error('원래 내용을 정확히 알 수 없음');
}

// 색인에 적힌 파일 크기. 파일마다 묻지 않고 묶어서 묻는다
async function indexedSizes({ cwd, dir, env, files }) {
  const sizes = new Map();
  const parts = Array.from({ length: Math.ceil(files.length / PATHS_AT_ONCE) }, (_, index) => files.slice(index * PATHS_AT_ONCE, (index + 1) * PATHS_AT_ONCE));
  await together(parts, async (part) => {
    const text = await git(cwd, ['ls-files', '--debug', '-z', '--', ...part.map((file) => `:(literal)${file}`)], { ...env, GIT_INDEX_FILE: path.join(dir, 'tree.index') });
    for (const [, file, size] of text.matchAll(/([^\0]+)\0 {2}ctime:[^\0]*? {2}size: (\d+)\tflags: \w+\n/g)) sizes.set(file, Number(size));
  });
  return sizes;
}

async function treeChanges({ cwd, dir, before }) {
  const index = path.join(dir, 'after.index');
  // 앞의 중계가 견주는 도중에 끊기며 남긴 것. 있으면 git 이 멈춘다. 끊긴 git 이 아직 끝나는 중이면 잠깐 쥐고 있다(다시 해 보기는 recursive 일 때만 된다)
  // 이 실행의 폴더에 있는 것이라 다른 실행의 잠금이 아니다
  await fs.promises.rm(`${index}.lock`,{ force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
  copyIndex(before.index, index);
  const env = objectEnv(before);
  const tree = await writeTree(cwd, index, before);
  // 다음 실행을 빠르게 하는 사본일 뿐이다. 나란히 끝난 다른 실행이 쥐고 있어 못 바꿔도 비교는 이어 간다.
  // 색인이 가리키는 객체가 창고에 없으면 다음 실행이 트리를 만들지 못하므로 객체를 모두 옮긴 뒤에만 바꾼다. pool 은 앞 버전이 시작한 실행에는 없다
  try { if (before.pool) publish(before); copyIndex(index, before.shared); } catch { /* 앞의 사본을 그대로 쓴다 */ }
  const parts = (await git(cwd, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', '--relative', before.tree, tree], env)).split('\0');
  const changes = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ status: parts[i], path: parts[i + 1] });
  // 바뀌기 전 내용을 entry.original 에 채운다. 정확히 알 수 없으면 lost
  const fill = async (entries) => {
    const sizes = await indexedSizes({ cwd, dir, env, files: entries.map((entry) => entry.path) });
    await together(entries, async (entry) => {
      try {
        if (!sizes.has(entry.path)) throw new Error('색인에 없음');
        entry.original = await readOriginal({ cwd, before, env, file: entry.path, size: sizes.get(entry.path) });
      } catch { entry.lost = true; }
    });
  };
  return { changes, fill };
}

// 리눅스에서 a.txt 와 A.txt 는 다른 파일이다
const sameName = (file) => (process.platform === 'win32' ? file.toLowerCase() : file);

// 바뀐 파일 목록 [{ path, before, after, touched, lost, at }]. before/after 는 보관본 해시, null 은 파일이 없던(없어진) 것. at 은 마지막으로 바뀐 시각이고, 없어진 파일은 null
export async function collectChanges({ cwd, dir, store, before }) {
  const blobs = new Blobs(path.join(store, 'blobs'));
  const found = new Map();
  for (const backup of readBackups(dir)) {
    const relative = path.relative(cwd, backup.file).replace(/\\/g, '/');
    found.set(sameName(relative), { path: relative, original: backup.before, touched: true });
  }
  if (before?.git) {
    const { changes, fill } = await treeChanges({ cwd, dir, before });
    const wanted = [];
    for (const change of changes.slice(0, MAX_CHANGES)) {
      const key = sameName(change.path);
      if (found.has(key)) continue; // 훅이 남긴 원본이 한 글자도 다르지 않은 원본이다
      const entry = { path: change.path, original: null, lost: false };
      found.set(key, entry);
      if (change.status !== 'A') wanted.push(entry);
    }
    await fill(wanted);
    if (changes.length > MAX_CHANGES) found.set('*', { path: `(그 밖에 ${changes.length - MAX_CHANGES}개)`, original: null, lost: true });
  }
  const out = [];
  for (const item of found.values()) {
    const now = item.path.startsWith('(') ? { data: null } : readNow(path.join(cwd, item.path));
    const lost = Boolean(item.lost) || now.size > MAX_FILE;
    if (!lost && (item.original === null ? now.data === null : now.data !== null && item.original.equals(now.data))) continue;
    out.push({ path: item.path, before: item.original && !lost ? blobs.put(item.original) : null, after: now.data ? blobs.put(now.data) : null, touched: Boolean(item.touched), lost, at: now.at ?? null });
  }
  return out;
}

// 실행이 끝날 때 쓴다. 끊긴 git 이 아직 쥐고 있는 것처럼 잠깐의 오류는 다시 해 보고, 끝내 안 되면 훅이 보관한 것이라도 남기고 까닭을 함께 돌려준다
export async function collectLast(options) {
  let why;
  for (let left = TRIES; left; left -= 1) {
    try { return { changes: await collectChanges(options), error: null }; } catch (error) { why = error.message; }
    if (left > 1) await new Promise((resolve) => { setTimeout(resolve, RETRY_MS); });
  }
  return { changes: await collectChanges({ ...options, before: null }).catch(() => []), error: why };
}

// 견줄 때만 쓰는 큰 것들. 결과를 적어 둔 뒤에 지운다. 먼저 지우면 그 사이에 끊겼을 때 다시 견줄 수 없다
export function clearTrees(dir) {
  for (const name of ['tree.index', 'after.index', 'after.index.lock', 'objects']) { try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch { /* 남아도 문제를 정리할 때 폴더째 지운다 */ } }
}
