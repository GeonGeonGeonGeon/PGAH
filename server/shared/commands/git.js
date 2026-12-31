// git. 막는 것(커밋, push, 스테이징), 묻는 것(전역 설정, 기록 정리, 프로젝트 밖까지 바꾸는 것, 무시하는 파일까지 지우는 clean), 나머지는 지나간다.
import fs from 'node:fs';
import { flatten, has, path, quoted, shortHas } from './parse.js';
import { isInside, resolveShellPath, staysIn } from './places.js';

const GIT_VALUES = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'];
export function gitCall(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) i += GIT_VALUES.includes(args[i]) ? 2 : 1;
  return { sub: args[i], rest: args.slice(i + 1), global: args.slice(0, i) };
}

// ── 막기 ──
const GIT_RECORDS = {
  commit: '커밋', push: 'push', merge: '병합', rebase: '리베이스', 'cherry-pick': '체리픽', revert: '되돌림 커밋', am: '패치 커밋', 'commit-tree': '커밋', 'update-ref': '참조 고치기',
};

// 스테이징을 바꾸는 명령. 사용자가 골라 둔 스테이징이 섞이고, 되돌리기로도 돌아오지 않는다
function stages(sub, rest) {
  const dry = has(rest, '-n', '--dry-run');
  if ((sub === 'add' || sub === 'stage') && !dry) return 'git add (스테이징)';
  if (sub === 'rm' && !dry) return 'git rm (스테이징까지 바꿈. 파일만 지우려면 rm)';
  if (sub === 'mv' && !dry) return 'git mv (스테이징까지 바꿈. 파일만 옮기려면 mv)';
  if (sub === 'reset' && !has(rest, '--hard', '--merge', '--keep')) return 'git reset (스테이징 풀기)';
  if (sub === 'restore' && has(rest, '--staged', '-S')) return 'git restore --staged (스테이징 풀기)';
  if (sub === 'apply' && has(rest, '--index', '--cached')) return 'git apply --index (스테이징)';
  if (['update-index', 'read-tree'].includes(sub)) return `git ${sub} (스테이징)`;
  return null;
}

// 확인도 받지 않고 막는 까닭 또는 null
export function gitForbidden(args) {
  const { sub, rest, global } = gitCall(args);
  if ([...global, ...(sub === 'config' ? rest : [])].some((arg) => /hookspath/i.test(arg))) return '허브가 건 git 훅 설정 바꾸기';
  if (GIT_RECORDS[sub]) return `git ${sub} (${GIT_RECORDS[sub]})`;
  const staging = stages(sub, rest);
  if (staging) return staging;
  if (sub === 'tag' && rest.length && !has(rest, '-l', '--list', '--contains', '--points-at', '-n')) return 'git tag (태그)';
  if (sub === 'branch' && rest.some((arg) => !arg.startsWith('-')) && !has(rest, '--list', '-l', '--contains', '--merged')) return 'git branch (브랜치 만들기·지우기)';
  if ((sub === 'switch' && shortHas(rest, 'c')) || (sub === 'checkout' && shortHas(rest, 'b'))) return `git ${sub} (브랜치 만들기)`;
  return null;
}

// ── 묻기 ──
// 전역 설정을 읽기만 하는가. git 은 이름 뒤에 오는 것을 옵션이 아니라 넣을 값으로 본다('git config --global alias.x --list')
function readsConfig(rest) {
  const at = rest.findIndex((arg) => !arg.startsWith('-'));
  const options = at < 0 ? rest : rest.slice(0, at);
  const words = at < 0 ? [] : rest.slice(at);
  if (options.some((arg) => /^(-l|--list|--get(-all|-regexp|-urlmatch|-color|-colorbool)?)$/.test(arg)) || ['get', 'list'].includes(words[0])) return true;
  return words.length === 1 && words[0].includes('.') && options.every((arg) => /^(-z|--(global|system|null|show-origin|show-scope|(no-)?includes|bool|int|bool-or-int|path|type=.*))$/.test(arg));
}

// git clean 의 옵션. -e 는 값을 하나 받아, '-e x' 와 '-enode' 의 글자는 옵션이 아니다. ignored 는 git 이 무시하는 파일까지 지우는가
function cleanOptions(rest) {
  const found = { dry: false, ignored: false };
  for (let i = 0; i < rest.length && rest[i] !== '--'; i += 1) {
    const arg = rest[i];
    if (arg.length > 2 && '--dry-run'.startsWith(arg)) found.dry = true; // git 은 '--dry' 처럼 줄여 쓴 것도 받는다
    else if (arg.length > 2 && '--exclude'.startsWith(arg)) i += 1;
    else if (/^-[^-]/.test(arg)) {
      const [letters, value] = arg.slice(1).split(/e([^]*)/);
      if (letters.includes('n')) found.dry = true;
      if (/x/i.test(letters)) found.ignored = true;
      if (value === '') i += 1;
    }
  }
  return found;
}
const cleansIgnored = ({ sub, rest }) => sub === 'clean' && cleanOptions(rest).ignored && !cleanOptions(rest).dry;
const CLEAN_IGNORED = 'git clean -x (git 이 무시하는 파일까지 지워 되살릴 수 없음)';

function gitDanger(args) {
  const { sub, rest } = gitCall(args);
  if (sub === 'reset' && has(rest, '--hard', '--merge', '--keep')) return 'git reset --hard (작업 중인 변경을 버림)';
  if (cleansIgnored({ sub, rest })) return CLEAN_IGNORED;
  if (sub === 'clean' && !cleanOptions(rest).dry) return 'git clean (추적하지 않는 파일을 지움)';
  // 'git submodule foreach git clean -fdx' 는 하위 저장소마다 돌린다
  if (sub === 'submodule' && rest.includes('foreach') && flatten(quoted(rest.slice(rest.indexOf('foreach') + 1).filter((arg, index) => index || arg !== '--recursive'))).some((segment) => segment.name === 'git' && cleansIgnored(gitCall(segment.args)))) return CLEAN_IGNORED;
  if (sub === 'stash' && !['list', 'show'].includes(rest[0])) return 'git stash (작업 중인 변경을 치움)';
  if (sub === 'restore') return 'git restore (파일 변경을 버림)';
  if (sub === 'checkout' && rest.length) return 'git checkout (파일 변경을 버리거나 브랜치를 옮김)';
  if (sub === 'switch') return 'git switch (브랜치를 옮김)';
  if (sub === 'config' && has(rest, '--global', '--system') && !readsConfig(rest)) return 'git 전역 설정 바꾸기';
  if (sub === 'worktree' && rest[0] === 'remove') return 'git worktree remove (작업 폴더를 지움)';
  if (['filter-branch', 'gc'].includes(sub) || (sub === 'reflog' && has(rest, 'expire', 'delete', 'drop', 'write'))) return `git ${sub} (기록을 정리함)`;
  return null;
}

// ── 작업 폴더를 바꾸는 git ── 프로젝트 안에서만 바뀌면 묻지 않는다
const WORK_TREE = ['reset', 'clean', 'stash', 'restore', 'checkout', 'switch', 'worktree'];

// 프로젝트가 더 큰 저장소의 하위 폴더인가. 그러면 저장소 전체를 바꾸는 명령은 프로젝트 밖까지 바꾼다
function insideBigger(root) {
  if (fs.existsSync(path.join(root, '.git'))) return false;
  for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

function gitStays({ sub, rest, global }, cwd, root) {
  if (global.some((arg) => /^--(work-tree|git-dir)/.test(arg))) return false;
  let dir = cwd;
  global.forEach((arg, index) => { if (arg === '-C') dir = dir && resolveShellPath(global[index + 1] ?? '', dir); });
  if (!dir || !isInside(dir, root)) return false;
  const inside = staysIn(root, dir);
  const plain = (list) => list.filter((arg) => !arg.startsWith('-'));
  if (sub === 'worktree') return plain(rest.slice(1)).every(inside);
  if (!insideBigger(root)) return true;
  const at = rest.indexOf('--');
  const paths = plain(at >= 0 ? rest.slice(at + 1) : ['restore', 'clean'].includes(sub) ? rest : []);
  return (paths.length > 0 || sub === 'clean') && paths.every((item) => !item.startsWith(':') && inside(item));
}

export function gitRisk(args, cwd, root, every) {
  const reason = gitDanger(args);
  const call = gitCall(args);
  if (!reason || every || !WORK_TREE.includes(call.sub)) return reason;
  if (call.sub === 'stash' && ['drop', 'clear'].includes(call.rest[0])) return `git stash ${call.rest[0]} (치워 둔 변경을 아주 지움)`;
  return !gitStays(call, cwd, root) ? `${reason} · 프로젝트 밖까지 바뀜` : cleansIgnored(call) ? reason : null;
}

// '계속 허용' 할 종류
export const gitKind = (args) => { const { sub, rest } = gitCall(args); return sub === 'config' ? `git config ${has(rest, '--system') ? '--system' : '--global'}` : null; };
