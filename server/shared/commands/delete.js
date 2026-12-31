// 지우기: rm·del·Remove-Item·rimraf 와 찾아서 지우는 find, 그리고 다른 도구(robocopy, rsync, 한 줄 코드)가 지우는 곳.
import { flatten, has, path, powershellFlag, programName, quoted, shortHas } from './parse.js';
import { globOf, isInside, namedInTemp, realPlace } from './places.js';

const DELETE_DEEP = ['rimraf', 'del-cli', 'trash']; // 옵션 없이도 폴더째 지운다
export const DELETE = ['rm', 'del', 'erase', 'rd', 'rmdir', 'remove-item', 'ri', 'unlink', 'shred', ...DELETE_DEEP];

// ── 지우기 ── 프로젝트 안과 임시 폴더 안의 이름이 분명한 것은 묻지 않는다. git 기록이 든 .git 은 되돌리기로 살릴 수 없어 묻는다
// 하위 폴더의 것도 그 저장소의 기록이다. '*' 는 숨긴 이름까지 지우는 셸(hidden)일 때 맨 앞에서만 센다
function holdsGit(file, root, hidden) {
  const names = path.relative(root, file).split(path.sep).map((name) => name.replace(/[. ]+$/, ''));
  return !names[0] || names.some((name, index) => /^(\.git|git~\d)$/i.test(name) || (/[*?[]/.test(name) && (name.startsWith('.') || (hidden && !index && names.length === 1)) && globOf(name).test('.git')));
}

// 값을 하나 받는 PowerShell 옵션. 그 값은 지울 대상이 아니다
const DELETE_VALUED = /^-(ea|ev|err\w*|exc\w*|inc\w*|fi\w*|cred\w*|str\w*)$/i;
// 파일이 아닌 PowerShell 드라이브. 레지스트리와 인증서는 시스템 변경이고, 나머지는 그 셸이 끝나면 사라진다
const STORES = /^(hk(lm|cu|cr|u)|registry|cert):/i;
const SESSION = /^(env|function|variable|alias):/i;

const deleteSwitch = (name, arg) => /^\/{1,2}[a-z]$/i.test(arg) && ['del', 'erase', 'rd', 'rmdir'].includes(name);
// '{a,b}' 를 풀어 쓴 것들. 너무 많으면 알 수 없는 곳으로 본다
function braces(text) {
  if ((text.match(/\{/g) ?? []).length > 6) return ['$'];
  const found = /^([^]*?)\{([^{}]*,[^{}]*)\}([^]*)$/.exec(text);
  return found ? found[2].split(',').flatMap((name) => braces(found[1] + name + found[3])) : [text];
}
// 지우는 명령이 지울 대상의 글. 지우는 명령이 아니면 null
export const deleteTargets = (name, args) => (DELETE.includes(name) && !(DELETE_DEEP.includes(name) && has(args, '--help', '--version'))
  ? args.filter((arg, index) => !arg.startsWith('-') && !deleteSwitch(name, arg) && !DELETE_VALUED.test(args[index - 1] ?? '')).flatMap((arg) => [...new Set([arg, ...braces(arg)])]).flatMap((arg) => arg.split(',')).filter(Boolean) : null); // 적힌 그대로도 본다

// ── find ──
const FIND_RUN = /^-(exec|ok)(dir)?$/;
const FIND_ALONE = /^-(delete|print0?|prune|empty|depth|d|mount|xdev|follow|ls|quit|readable|writable|executable|true|false|daystart|nouser|nogroup|noleaf)$/;
// find 가 찾은 것마다 돌리는 명령의 낱말들
export const findRuns = (args) => args.flatMap((arg, index) => {
  if (!FIND_RUN.test(arg)) return [];
  const rest = args.slice(index + 1);
  const end = rest.findIndex((item) => item === ';' || item === '+');
  return [end < 0 ? rest : rest.slice(0, end)];
});
// 그 명령의 글. 찾은 것({})은 place 로 바꾸고, 'sh -c "rm $1" _ {}' 는 안쪽 글의 $1 까지 채운다
export function runText(run, place) {
  const words = run.map((word) => word.replaceAll('{}', () => place));
  const at = /^(ba|z|da)?sh$/.test(programName(words[0])) ? words.findIndex((word) => /^-\w*c$/.test(word)) : -1;
  if (at < 0) return quoted(words);
  const given = words.slice(at + 2);
  return (words[at + 1] ?? '').replace(/\$(?:\{([\d@*])\}|([\d@*]))/g, (all, one, two) => (/\d/.test(one ?? two) ? given[one ?? two] ?? all : given.slice(1).join(' ')));
}
const runDeletes = (run) => DELETE.includes(programName(run[0])) || flatten(runText(run, 'found')).some(({ name }) => DELETE.includes(name));

// 조건을 '또는' 으로 이은 갈래들로 푼다. 갈래는 모두 맞아야 하는 조건 [{ word, value, not }] 이다
function findBranches(args) {
  let at = 0;
  const cross = (left, right) => (left.length * right.length > 64 ? [[{ word: '-delete' }]] : left.flatMap((a) => right.map((b) => [...a, ...b])));
  const one = () => {
    const word = args[at];
    at += 1;
    if (word === '!' || word === '-not') return (at < args.length ? one() : [[]]).reduce((all, branch) => cross(all, branch.map((term) => [{ ...term, not: !term.not }])), [[]]);
    if (word === '(') { const inside = any(); at += 1; return inside; }
    if (FIND_RUN.test(word)) {
      const [run] = findRuns(args.slice(at - 1));
      at += run.length + 1;
      return [[{ word, run }]];
    }
    if (!FIND_ALONE.test(word)) at += 1;
    return [[{ word, value: FIND_ALONE.test(word) ? null : args[at - 1] ?? '' }]];
  };
  const all = () => {
    let list = [[]];
    while (at < args.length && ![')', '-o', '-or'].includes(args[at])) { if (['-a', '-and'].includes(args[at])) at += 1; else list = cross(list, one()); }
    return list;
  };
  const any = () => {
    const list = all();
    while (['-o', '-or'].includes(args[at])) { at += 1; list.push(...all()); }
    return list;
  };
  return any();
}

// find 가 from 아래의 .git 이나 그 안의 것을 지우는가. top 은 from 이 프로젝트 자체인가. 아니면 .git 을 가리켜 찾을 때만 센다
function findTakesGit(args, from, top) {
  const limit = (word, none) => (args.includes(word) ? Number(args[args.indexOf(word) + 1]) : none);
  const base = from.replace(/(?<=.)[\\/]+$/, '');
  const [least, most] = [limit('-mindepth', 0), limit('-maxdepth', Infinity)];
  let open = [...(least < 2 && most > 0 ? [{ file: `${base}/.git`, folder: true }] : []), ...(most > 1 ? [{ file: `${base}/.git/0a1b2c` }] : [])];
  const isName = (word) => /^-i?(name|path|wholename|regex)$/.test(word);
  const fits = ({ word, value, not }, { file, folder }) => {
    if (word === '-type') return !folder || value.includes('d') !== Boolean(not);
    if (!isName(word)) return true;
    let same = !not && /path|whole/.test(word) && /(^|\/)\.git(\/|$)/.test(value);
    if (/name$/.test(word) && !/whole/.test(word)) same = globOf(value).test(file.split('/').pop());
    else if (/regex/.test(word)) { try { same = new RegExp(`^(?:${value.replace(/\\([(){}|])/g, '$1')})$`, 'i').test(file); } catch { same = !not; } }
    else same ||= globOf(value).test(file);
    return same !== Boolean(not);
  };
  const points = (branch) => branch.some(({ word, value, not }) => isName(word) && !not && !/^\**$/.test(value)); // 이름을 적어 찾는가
  for (const branch of findBranches(args.slice(args.findIndex((arg) => /^[-!(]/.test(arg) && !/^-[HLP]$/.test(arg))))) {
    const removes = branch.some(({ run }) => run && runDeletes(run));
    const hit = open.some((item) => branch.every((term) => fits(term, item)) && (removes || !item.folder || points(branch))); // -delete 는 빈 폴더만 지운다
    if (hit && (top || points(branch)) && (removes || branch.some(({ word }) => word === '-delete'))) return true;
    if (!has(args, '-depth') && branch.some(({ word, not }) => word === '-prune' && !not) && open.some((item) => item.folder && branch.every((term) => fits(term, item)))) open = [];
  }
  return false;
}

// 찾아서 지우는 find 가 뒤지기 시작하는 폴더. 지우지 않으면 null
export function findDeletes(args) {
  if (!has(args, '-delete') && !findRuns(args).some(runDeletes)) return null;
  const at = args.findIndex((arg) => /^[-!(]/.test(arg) && !/^-[HLP]$/.test(arg));
  const from = args.slice(0, at).filter((arg) => !arg.startsWith('-'));
  return from.length ? from : ['.'];
}

// 찾은 위험 하나. block 은 묻지 않고 돌려보낼 까닭(place: 지울 곳을 모름, hidden: 내용을 못 봄), kind 는 '계속 허용' 할 종류(없으면 매번 묻는다)
export const risk = (reason, { block = null, kind = null } = {}) => ({ reason, block, kind });

// places 는 지금 있을 수 있는 폴더들. 상대 경로는 그 모두에서 괜찮아야 한다
// given 은 다른 도구가 지우는 곳(hidden.js 의 deletedBy)
export function deleteDanger(name, args, places, root, { every, piped, shell, locate, given = null }) {
  const deep = ['del', 'erase'].includes(name) && args.some((arg) => /^\/{1,2}s$/i.test(arg)); // 아래 폴더마다 같은 이름을 찾아 지운다
  const unknown = risk(`${name} (지울 위치를 미리 알 수 없음)`, { block: 'place' });
  // 하나라도 모르는 곳이 있으면 나머지가 어디든 그것을 알린다. through 는 적은 곳이 아니라 그 안의 것을 지우는가
  const outside = (targets, takesGit, through = () => false) => {
    const realRoot = realPlace(root, true);
    // 링크로 들어가 있으면 '..' 은 링크가 가리키는 곳의 위다
    const starts = places.flatMap((place) => { const real = place && isInside(place, root) ? realPlace(place, true) : place; return real && !isInside(real, realRoot) && real !== place ? [place, real] : [place]; });
    let found = null;
    for (const [target, cwd] of targets.flatMap((item) => starts.map((place) => [item, place]))) {
      const written = locate(target, cwd);
      if (!written) return unknown;
      const real = written === root ? realRoot : realPlace(written, through(target));
      const file = isInside(written, root) ? real : written;
      const inside = isInside(written, root) && isInside(real, realRoot);
      if (found || (!every && !inside && namedInTemp(deep ? path.dirname(file) : file, root))) continue;
      if (!inside) found = risk(`${name} (프로젝트 밖을 지움)`);
      else if (takesGit(file, realRoot, target)) found = risk(`${name} (git 기록까지 지움)`);
    }
    return found;
  };
  if (given) return outside(given, holdsGit, () => ['robocopy', 'rsync'].includes(name)) ?? (every ? risk(`${name} (지움)`) : null);
  if (name === 'find') {
    const from = findDeletes(args);
    if (!from) return null;
    const takesGit = (file, top, target) => { const at = path.relative(top, file); return (at !== '' && holdsGit(file, top)) || findTakesGit(args, target, at === ''); };
    return outside(from, takesGit, (target) => /[\\/]$/.test(target) || has(args, '-L', '-H', '-follow')) ?? (every ? risk('find -delete (찾은 파일을 모두 지움)') : null);
  }
  const targets = deleteTargets(name, args);
  if (!targets) return null;
  // 대상이 없으면 앞 명령이 넘긴 것을 지운다
  if (piped || !targets.length) return unknown;
  const files = targets.filter((target) => !STORES.test(target) && !(shell === 'powershell' && SESSION.test(target)));
  const hidden = args.some((arg) => /^-fo/i.test(arg));
  const found = outside(files, (file, top) => holdsGit(file, top, hidden), () => ['del', 'erase'].includes(name)) ?? (targets.some((target) => STORES.test(target)) ? risk('레지스트리·인증서 지우기') : null);
  if (found || !every || !files.length) return found;
  const flags = args.filter((arg) => !/^-(fo|fi|p|l|er)/i.test(arg)); // -Force, -Filter, -Path, -LiteralPath, -ErrorAction 의 글자를 세지 않는다
  const folder = DELETE_DEEP.includes(name) || shortHas(flags, 'r') || has(args, '--recursive') || powershellFlag(flags, 'recurse') || args.some((arg) => deleteSwitch(name, arg) && /s$/i.test(arg));
  return folder ? risk(`${name} (폴더를 통째로 지움)`) : null;
}
