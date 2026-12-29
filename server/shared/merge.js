// 세 내용(시작점, 원본의 지금, 사본)을 합치고, 같은 방법으로 앞서 합친 변경 하나만 지금 내용에서 뺀다. 줄을 견주는 일은 git merge-file 이 한다.
// 내용은 바이트(Buffer)로 주고받고 null 은 없는 파일이다. 결과를 돌려줄 뿐 원본에도 사본에도 쓰지 않는다. 쓸지는 부르는 쪽이 정한다.
// 보통 파일의 내용만 안다. 링크, 하위 저장소, 실행 권한은 부르는 쪽이 가린다.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const AT_ONCE = 6; // 함께 띄우는 git
const TIMEOUT_MS = 60_000;
const cleanGit = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const WHY = {
  lines: '같은 줄이나 바로 옆 줄을 서로 다르게 고침',
  deleted: '한쪽은 지우고 한쪽은 고침',
  created: '같은 이름의 파일을 서로 다르게 만듦',
  binary: '글이 아닌 파일을 서로 다르게 고침',
  eol: '한쪽이 줄바꿈 방식을 통째로 바꿈',
  path: '이름이 다른 파일과 부딪힘',
};

// git 이 없거나 실패해 합쳐지는지 알 수 없음. 겹침과 다르다
export class MergeError extends Error { name = 'MergeError'; }

const same = (a, b) => (a === null || b === null ? a === b : a.equals(b));
// git 은 앞의 8000바이트만 보고 가려서, 뒤쪽에만 0 이 있는 파일을 줄로 합쳐 깨뜨린다. 그래서 끝까지 본다. UTF-16 글도 0 이 있어 여기에 든다
function isBinary(data) {
  if (data.includes(0)) return true;
  // 0 이 없어도 UTF-8 이 아니면서 글에 없는 제어 문자가 있으면 글이 아니다. CP949 글에는 그런 문자가 없다
  return data.some((byte) => byte < 7 || (byte > 13 && byte < 27)) && !Buffer.from(data.toString('utf8')).equals(data);
}
const flat = (data) => data.toString('latin1').replaceAll('\r\n', '\n');
const onlyEol = (a, b) => !a.equals(b) && flat(a) === flat(b);

function runMerge({ git, names, labels, cwd }) {
  return new Promise((resolve, reject) => {
    // 표시 모양을 사용자의 git 설정과 상관없이 같게 한다
    const args = ['-c', 'merge.conflictStyle=merge', 'merge-file', '-p', ...labels.flatMap((label) => ['-L', label]), ...names];
    execFile(git, args, { cwd, encoding: 'buffer', maxBuffer: 1 << 30, windowsHide: true, timeout: TIMEOUT_MS, env: { ...cleanGit, GIT_CEILING_DIRECTORIES: path.dirname(cwd) } }, (error, out, err) => {
      const code = error ? error.code : 0;
      // 0 은 합쳐짐, 1~127 은 겹친 곳의 수다. 다른 까닭으로 실패해도 작은 수가 올 수 있어 내용까지 맞아야 믿는다
      if (code === 0 && out.length) resolve({ clash: false, out });
      else if (Number.isInteger(code) && code > 0 && code < 128 && out.includes('<<<<<<<')) resolve({ clash: true, out });
      else reject(new MergeError(`git 으로 합치지 못함(${code ?? error?.signal ?? '알 수 없음'}): ${String(err).trim().slice(0, 300) || error?.message.slice(0, 300) || '결과가 비어 있음'}`));
    });
  });
}

const clash = (name, kind, text = null) => ({ name, state: 'clash', kind, why: WHY[kind], text });

async function mergeOne({ name, base, ours, theirs }, index, { dir, git, labels }) {
  if (same(ours, theirs) || same(base, theirs)) return { name, state: 'same', data: ours };
  if (same(base, ours)) return { name, state: 'merged', data: theirs };
  if (ours === null || theirs === null) return clash(name, 'deleted');
  const all = [ours, base ?? Buffer.alloc(0), theirs];
  if (all.some(isBinary)) return clash(name, 'binary');
  const names = ['ours', 'base', 'theirs'].map((side) => `${index}-${side}`);
  await Promise.all(names.map((file, i) => fs.promises.writeFile(path.join(dir, file), all[i])));
  const done = await runMerge({ git, names, labels, cwd: dir });
  if (base === null) return clash(name, 'created', done.clash ? done.out : null);
  if (!done.clash) return same(done.out, ours) ? { name, state: 'same', data: ours } : { name, state: 'merged', data: done.out };
  return clash(name, onlyEol(base, ours) || onlyEol(base, theirs) ? 'eol' : 'lines', done.out);
}

// 하나씩은 합쳐져도 함께는 쓸 수 없는 이름들: 한쪽의 파일 'a' 와 다른 쪽의 'a/b'. 윈도우에서 'A' 와 'a' 는 같은 파일이라 하나를 지우면 다른 하나도 사라진다
function findCrossed(results) {
  const key = (name) => (process.platform === 'win32' ? name.toLowerCase() : name);
  const count = new Map();
  for (const { name } of results) count.set(key(name), (count.get(key(name)) ?? 0) + 1);
  const stays = new Set(results.filter((item) => item.data !== null).map((item) => key(item.name)));
  const crossed = new Set(results.filter((item) => count.get(key(item.name)) > 1).map((item) => item.name));
  for (const { name } of results.filter((item) => item.data !== null)) {
    for (let up = path.posix.dirname(name); up !== '.' && up !== '/'; up = path.posix.dirname(up)) {
      if (!stays.has(key(up))) continue;
      for (const item of results) if (item.name === name || key(item.name) === key(up)) crossed.add(item.name);
    }
  }
  return crossed;
}

function check(files) {
  const seen = new Set();
  for (const file of files) {
    if (typeof file.name !== 'string' || !file.name || file.name.includes('\\')) throw new TypeError(`파일 이름은 '/' 로 적은 상대 경로여야 함: ${file.name}`);
    if (seen.has(file.name)) throw new TypeError(`같은 파일이 두 번 있음: ${file.name}`);
    seen.add(file.name);
    // 읽지 못한 것(undefined)을 지운 것으로 보면 파일이 사라진다
    for (const side of ['base', 'ours', 'theirs']) if (file[side] !== null && !Buffer.isBuffer(file[side])) throw new TypeError(`${file.name} 의 내용은 Buffer 나 null 이어야 함(${side})`);
  }
}

// files: [{ name, base: 시작점, ours: 원본의 지금, theirs: 사본 }]
// 돌려주는 것: { ok, files } 이고 files 는 받은 차례 그대로다. ok 는 겹친 파일이 하나도 없을 때만 true 다.
//   { name, state: 'same', data }                그대로 둔다. data 는 ours
//   { name, state: 'merged', data }              ours 대신 data 를 쓴다. null 이면 지운다
//   { name, state: 'clash', kind, why, text }    겹침. kind 는 WHY 의 이름, text 는 겹친 곳을 표시한 글이거나 null
// 하나라도 git 이 실패하면 아무 결과도 주지 않고 MergeError 를 던진다
export async function mergeFiles(files, { git = 'git', labels = ['원본', '시작점', '사본'] } = {}) {
  check(files);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hub-merge-'));
  try {
    const results = [];
    const left = [...files.entries()];
    let failed = null;
    // 하나가 실패해도 이미 띄운 git 이 모두 끝난 뒤에 폴더를 지운다
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      while (left.length && !failed) {
        const [index, file] = left.shift();
        try { results[index] = await mergeOne(file, index, { dir, git, labels }); } catch (error) { failed ??= error; }
      }
    }));
    if (failed) throw failed;
    const crossed = findCrossed(results);
    const all = results.map((item) => (crossed.has(item.name) && item.state !== 'clash' ? clash(item.name, 'path') : item));
    return { ok: all.every((item) => item.state !== 'clash'), files: all };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}); // 못 지워도 합친 결과는 맞다
  }
}

// 앞서 합친 변경 하나만 뺀다. 그 뒤에 남이 고친 것은 남는다.
// files: [{ name, before: 합치기 직전 원본의 내용, after: 합친 직후 원본의 내용, now: 지금 내용 }]. before·after 는 사본의 내용이 아니다
// 돌려주는 것은 mergeFiles 와 같다. 'same' 은 뺄 것이 이미 없는 것, 'merged' 의 data 는 그 변경이 없는 지금 내용이다
export const removeChange = (files, options = {}) => mergeFiles(
  files.map(({ name, before, after, now }) => ({ name, base: after, ours: now, theirs: before })),
  { labels: ['지금', '되돌릴 변경의 뒤', '되돌릴 변경의 앞'], ...options },
);
