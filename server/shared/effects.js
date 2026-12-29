// 셸 명령이 프로젝트의 파일을 바꿀 수 있는가. 누가 바꿨는지 가리고(core/works.js) 옆 배정의 파일을 지키는 데 쓴다(hook.js).
// view: 보기만 한다. check: 시험·검사처럼 바꿀 수도 있지만 바꾸는 것이 일은 아니다. any: 무엇을 바꿀지 모른다. 결과 파일을 쓰는 빌드와 모르는 명령은 any 다
import fs from 'node:fs';
import path from 'node:path';
import { flatten, gitCall, isTestCommand, programName, quoted } from './commands.js';
import { CODE, carried, codeOf } from './hidden.js';

const words = (text) => new Set(text.trim().split(/\s+/));
const VIEW = words(`cd chdir set-location sl pushd popd pwd get-location echo printf write-output write-host cat type get-content gc more less head tail bat ls dir tree get-childitem gci get-item gi test-path
  rg grep egrep fgrep ag findstr select-string sls fd sed awk gawk wc jq yq cut tr uniq nl od xxd strings column fold paste join comm cmp diff compare-object stat file du df basename dirname realpath readlink resolve-path split-path join-path
  md5sum sha1sum sha256sum get-filehash which where where-object get-command gcm select-object select sort-object measure-object foreach-object group-object format-table ft format-list fl out-string out-null out-host convertfrom-json convertto-json
  for while until do done if then else elif fi case esac in function return break continue true false exit wait read trap set unset shopt export local declare let eval [ [[ test sleep start-sleep seq date time whoami id uname hostname env printenv
  ps kill taskkill stop-process get-process tasklist netstat ping cygpath expr yes tput clear man help get-help get-member get-date ssh-add tee`);
const GIT_VIEW = words('status diff log show rev-parse ls-files ls-tree blame describe remote config cat-file shortlog grep reflog for-each-ref fetch check-ignore check-attr merge-base rev-list count-objects hash-object show-ref symbolic-ref var version help add commit push tag');
const PACKAGES = words('npm pnpm yarn bun');
const PACKAGE_VIEW = /^(ls|list|ll|la|root|prefix|bin|outdated|view|info|show|search|why|explain|help|config|--version|-v|audit|ping|whoami)$/;
const SERVES = /^(dev|start|serve|preview|watch|storybook)([:._-]|$)/; // 켜 두는 것
const FIXES = /^(--fix(=.*)?|--write|-w|--update(-?snapshots?)?|-u|--apply|--in-place)$/i;
// 파일을 바꾸는 글이 한 줄 코드에 있는가
const CODE_WRITES = /write|append|unlink|remove|rename|copy|move|mkdir|truncate|\brm|rmtree|open\s*\(|spawn|exec|system|subprocess|shutil|import\s*\(\s*['"`]\.|require\s*\(\s*['"`]\./i;
const BUILDS = /^(build|compile|bundle)(:[\w:-]+)?$/;
// 보기만 하는 프로그램이 파일을 바꾸는 꼴
const plain = (args) => args.filter((arg) => arg === '-' || !arg.startsWith('-')); // '-' 하나는 표준 입력이라 파일 자리를 차지한다
const LOOKS_BUT_WRITES = {
  uniq: (args) => plain(args).length > 1,
  xxd: (args) => args.some((arg) => /^-(r|revert)/.test(arg)) || plain(args).length > 1,
  yq: (args) => args.some((arg) => /^(-\w*i\w*|--in-?place.*)$/.test(arg)),
  fd: (args) => args.some((arg) => /^(-[xX]|--exec(-batch)?(=.*)?)$/.test(arg)),
  tree: (args) => args.includes('-o'),
  awk: (args) => args.includes('inplace') || args.some((arg) => /print[^;}]*>|system\s*\(/.test(arg)),
};
LOOKS_BUT_WRITES.gawk = LOOKS_BUT_WRITES.awk;
const MAX_DEPTH = 4;
const RANK = { view: 0, check: 1, any: 2 };
export const rankOf = (effect) => RANK[effect] ?? RANK.any;

// 'npm run format', 'yarn format', 'npm test' 가 돌리는 글. package.json 에 없으면 null
export function scriptOf(name, args, cwd) {
  if (!PACKAGES.has(name) || !cwd) return null;
  const at = args.findIndex((arg) => !arg.startsWith('-'));
  if (at < 0 || args.slice(0, at).some((arg) => /^(--prefix|-C|--cwd|--dir|-w|--workspace|--filter|-F)/.test(arg))) return null; // 다른 폴더의 것이다
  const run = ['run', 'run-script'].includes(args[at]);
  const script = run ? args[at + 1] : args[at];
  if (!script || (!run && name === 'npm' && !['test', 't', 'start', 'stop', 'restart'].includes(script))) return null;
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    let scripts;
    try { ({ scripts } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))); } catch { if (dir === path.dirname(dir)) return null; continue; }
    const key = script === 't' ? 'test' : script;
    if (typeof scripts?.[key] !== 'string') return null;
    const rest = args.slice(at + (run ? 2 : 1)).filter((arg) => arg !== '--');
    return [scripts[`pre${key}`], [scripts[key], rest.length ? quoted(['', ...rest]) : ''].join(''), scripts[`post${key}`]].filter(Boolean).join(' && ');
  }
}
// 'yarn prettier …', 'python -m black …', 'uv run ruff …' 처럼 다른 프로그램을 대신 돌리는 것의 [이름, 인자]
export function lent(name, args) {
  if (/^python\d*(\.\d+)?$|^py$/.test(name)) { const at = args.indexOf('-m'); return at >= 0 && args[at + 1] ? [args[at + 1], args.slice(at + 2)] : null; }
  if (['uv', 'poetry', 'pipenv', 'pdm', 'rye'].includes(name) && args[0] === 'run' && args[1]) return [programName(args[1]), args.slice(2)];
  if (['yarn', 'pnpm', 'bun'].includes(name) && args[0] && !args[0].startsWith('-')) return [programName(args[0]), args.slice(1)];
  return null;
}

function effectOfSegment({ name, args, tokens, blind }, cwd, depth) {
  if (blind) return 'any';
  if (/^\$/.test(tokens[0] ?? '')) { // PowerShell 의 변수
    if (!/^\$([\w:]+|_\.\w+)$/.test(tokens[0])) return 'any';
    if (tokens[1] !== '=' || !tokens[2] || /^[$\d[@]/.test(tokens[2]) || tokens.length === 3) return 'view';
    return effectOfSegment({ name: programName(tokens[2]), args: tokens.slice(3), tokens: tokens.slice(2) }, cwd, depth);
  }
  if (!name) return 'view';
  if (args.length === 1 && /^(--version|-v|-V|--help|-h|version|help)$/.test(args[0])) return 'view';
  if (name === 'tee') return args.some((arg) => !arg.startsWith('-') && !/^\/(tmp|dev)\//.test(arg)) ? 'any' : 'view';
  if (VIEW.has(name)) return LOOKS_BUT_WRITES[name]?.(args) ? 'any' : 'view';
  if (name === 'sort') return args.some((arg) => /^(-\w*o|--output)/.test(arg)) ? 'any' : 'view';
  if (name === 'find') return args.some((arg) => /^-(delete|exec|execdir|ok|okdir|fprint\w*|fls)$/.test(arg)) ? 'any' : 'view';
  if (name === 'curl') return args.some((arg) => /^-\w*[oOJ]|^--(output|remote-name)/.test(arg)) ? 'any' : 'view';
  if (name === 'mkdir' || name === 'chmod') return 'check';
  if (name === 'gh') return /^(pr checkout|(run|release) download|repo (clone|sync)|codespace)/.test(args.filter((arg) => !arg.startsWith('-')).join(' ')) ? 'any' : 'view';
  if (name === 'git') { const { sub, rest } = gitCall(args); if (sub === 'config' && rest.some((arg) => /^(-f|--file(=.*)?)$/.test(arg))) return 'any'; return !sub || GIT_VIEW.has(sub) || (sub === 'stash' && ['list', 'show'].includes(rest[0])) || (['branch', 'worktree'].includes(sub) && (!rest.length || rest[0] === 'list' || rest[0].startsWith('-'))) ? 'view' : 'any'; }
  if (PACKAGES.has(name)) {
    const [first = '', second = ''] = args.filter((arg) => !arg.startsWith('-'));
    if (PACKAGE_VIEW.test(first || args[0] || '')) return first === 'audit' && (second === 'fix' || args.includes('--fix')) ? 'any' : 'view';
    if (SERVES.test(['run', 'run-script'].includes(first) ? second : first)) return 'check';
  }
  if (depth < MAX_DEPTH) {
    const inner = scriptOf(name, args, cwd) ?? carried(name, args, quoted);
    if (inner) return effectOf(inner, { cwd }, depth + 1);
    const other = lent(name, args);
    if (other) { const [program, given] = other; return effectOfSegment({ name: program, args: given, tokens: [program, ...given] }, cwd, depth + 1); }
  }
  if (args.some((arg) => FIXES.test(arg) || BUILDS.test(arg))) return 'any';
  const code = codeOf(name, args);
  if (CODE.test(name) && code) return CODE_WRITES.test(code) ? 'any' : 'check';
  return isTestCommand(quoted(tokens)) ? 'check' : 'any';
}

// 이어 쓴 명령이면 가장 센 것. cwd 를 알면 package.json 의 스크립트 안도 본다
export function effectOf(command, { cwd = null, shell = 'bash' } = {}, depth = 0) {
  let strongest = 'view';
  for (const segment of flatten(command, 0, shell)) {
    const effect = effectOfSegment(segment, cwd, depth);
    if (rankOf(effect) > rankOf(strongest)) strongest = effect;
  }
  return strongest;
}
