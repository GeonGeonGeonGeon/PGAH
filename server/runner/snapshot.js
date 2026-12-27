// 작업 전후 폴더를 통째로 견줘 바뀐 파일의 앞뒤 내용을 보관한다. 중계(relay.js) 안에서 돈다.
// git 저장소면 임시 색인과 data/ 의 객체 폴더를 써서 대상 저장소의 .git 을 건드리지 않는다. 저장소가 아니면 훅이 보관한 파일만 견준다.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Blobs } from '../store/blobs.js';

const MAX_FILE = 64 * 1024 * 1024;
const MAX_CHANGES = 3000;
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
  fs.renameSync(temp, to);
}

async function writeTree(cwd, index, repo) {
  const env = { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: repo.objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: repo.realObjects };
  // 다른 프로그램이 잠근 파일이 있어도 나머지는 담는다
  await git(cwd, [...repo.raw, ...ADD_CONFIG, 'add', '-A', '--ignore-errors', '--', '.'], env).catch((error) => { if (/not a git repository/i.test(error.message)) throw error; });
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
  const repo = { objects: path.join(area, 'objects'), realObjects: path.resolve(cwd, info[2]), prefix: info[0], shared: path.join(area, 'index'), raw: await rawOption(cwd) };
  fs.mkdirSync(repo.objects, { recursive: true });
  const index = path.join(dir, 'tree.index');
  const seed = [repo.shared, path.resolve(cwd, info[1])].find((file) => fs.existsSync(file));
  if (seed) copyIndex(seed, index);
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
const readNow = (file) => { try { const stat = fs.statSync(file); return stat.isFile() ? { size: stat.size, data: stat.size > MAX_FILE ? null : fs.readFileSync(file) } : { data: null }; } catch { return { data: null }; } };

// 바뀌기 전 내용을 한 글자도 다르지 않게 꺼낸다. 대상 저장소의 색인에서 온 항목은 줄바꿈이 바뀌어 저장됐을 수 있어,
// 색인에 적힌 원래 파일 크기와 맞는 것을 고른다. 맞는 것이 없으면(줄바꿈이 섞인 파일) 되돌릴 수 없다고 본다
async function readOriginal({ cwd, dir, before, env, file }) {
  const name = `${before.tree}:${before.prefix}${file}`;
  const stored = await git(cwd, ['cat-file', 'blob', name], env, 'buffer');
  const entry = await git(cwd, ['ls-files', '--debug', '--', `:(literal)${file}`], { ...env, GIT_INDEX_FILE: path.join(dir, 'tree.index') });
  const size = Number(/size: (\d+)/.exec(entry)?.[1] ?? 0);
  if (!size || stored.length === size) return stored;
  const filtered = await git(cwd, ['cat-file', '--filters', name], env, 'buffer');
  if (filtered.length === size) return filtered;
  const crlf = Buffer.from(stored.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1');
  if (crlf.length === size) return crlf;
  throw new Error('원래 내용을 정확히 알 수 없음');
}

async function treeChanges({ cwd, dir, before }) {
  const index = path.join(dir, 'after.index');
  copyIndex(before.index, index);
  const env = { GIT_OBJECT_DIRECTORY: before.objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: before.realObjects };
  const tree = await writeTree(cwd, index, before);
  copyIndex(index, before.shared);
  const parts = (await git(cwd, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', '--relative', before.tree, tree], env)).split('\0');
  const changes = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ status: parts[i], path: parts[i + 1] });
  return { changes, read: (file) => readOriginal({ cwd, dir, before, env, file }) };
}

// 바뀐 파일 목록 [{ path, before, after, touched, lost }]. before/after 는 보관본 해시, null 은 파일이 없던(없어진) 것
export async function collectChanges({ cwd, dir, store, before }) {
  const blobs = new Blobs(path.join(store, 'blobs'));
  const found = new Map();
  for (const backup of readBackups(dir)) {
    const relative = path.relative(cwd, backup.file).replace(/\\/g, '/');
    found.set(relative.toLowerCase(), { path: relative, original: backup.before, touched: true });
  }
  if (before?.git) {
    const { changes, read } = await treeChanges({ cwd, dir, before });
    for (const change of changes.slice(0, MAX_CHANGES)) {
      const key = change.path.toLowerCase();
      if (found.has(key)) continue; // 훅이 남긴 원본이 한 글자도 다르지 않은 원본이다
      let original = null;
      let lost = false;
      if (change.status !== 'A') { try { original = await read(change.path); } catch { lost = true; } }
      found.set(key, { path: change.path, original, lost });
    }
    if (changes.length > MAX_CHANGES) found.set('*', { path: `(그 밖에 ${changes.length - MAX_CHANGES}개)`, original: null, lost: true });
  }
  const out = [];
  for (const item of found.values()) {
    const now = item.path.startsWith('(') ? { data: null } : readNow(path.join(cwd, item.path));
    const lost = Boolean(item.lost) || now.size > MAX_FILE;
    if (!lost && (item.original === null ? now.data === null : now.data !== null && item.original.equals(now.data))) continue;
    out.push({ path: item.path, before: item.original && !lost ? blobs.put(item.original) : null, after: now.data ? blobs.put(now.data) : null, touched: Boolean(item.touched), lost });
  }
  for (const name of ['tree.index', 'after.index']) fs.rmSync(path.join(dir, name), { force: true });
  return out;
}
