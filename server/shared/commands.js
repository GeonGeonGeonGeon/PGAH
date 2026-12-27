// 셸 명령 판별. 훅(막기·확인)과 증거 대조가 함께 쓴다.
// 따옴표를 아는 간단한 분해라 변수·별칭·스크립트 파일 안의 명령은 보지 못한다. 놓친 변경은 전체 보관(되돌리기)이 받친다.
import fs from 'node:fs';
import path from 'node:path';

const MAX_DEPTH = 4;
const NULL_TARGET = /^(\/dev\/(null|stdout|stderr)|\$null|nul|&\d|con)$/i;

// 문서 속 글(heredoc, PowerShell here-string)은 명령이 아니므로 뺀다. 셸에 바로 넣는 heredoc 만 남긴다
function stripDocuments(text) {
  return text
    .replace(/(^|\n)([^\n]*?)<<-?\s*(['"]?)(\w+)\3([^\n]*)\n([\s\S]*?)\n\s*\4(?=\n|$)/g, (_, start, head, _quote, _tag, tail, body) =>
      `${start}${head}${tail}${/\b(ba|z|da)?sh\s*$/.test(head) ? `\n${body}` : ''}`)
    .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "''");
}

// 명령 글 → [{ tokens, op, writes }]. op 는 이 구간과 다음 구간을 잇는 기호(&& || | ; 또는 '')
export function parse(command) {
  const text = stripDocuments(String(command ?? ''));
  const segments = [];
  const nested = [];
  let current = { tokens: [], op: '', writes: [] };
  let token = null;
  let quote = null;
  let redirect = false;
  const pushToken = () => {
    if (token === null) return;
    if (redirect) {
      if (!NULL_TARGET.test(token)) current.writes.push(token);
      redirect = false;
    } else current.tokens.push(token);
    token = null;
  };
  const split = (op) => {
    pushToken();
    redirect = false;
    if (current.tokens.length || current.writes.length) {
      current.op = op;
      segments.push(current);
    } else if (segments.length && op !== ';') segments.at(-1).op = op;
    current = { tokens: [], op: '', writes: [] };
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else {
        if (quote === '"' && ch === '$' && text[i + 1] === '(') {
          const end = text.indexOf(')', i);
          if (end > 0) nested.push(text.slice(i + 2, end));
        }
        token += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      token ??= '';
    } else if (ch === '\n' || ch === ';' || ch === '(' || ch === ')') split(';');
    else if ((ch === '{' || ch === '}') && token === null) split(';');
    else if (ch === '&' && text[i + 1] === '&') { i += 1; split('&&'); }
    else if (ch === '|' && text[i + 1] === '|') { i += 1; split('||'); }
    else if (ch === '|') split('|');
    else if (ch === '&' && text[i + 1] === '>') continue;
    else if (ch === '&' && redirect && token === null) token = '&';
    else if (ch === '&') {
      if (token === null && !current.tokens.length) continue; // PowerShell 의 호출 기호
      split(';');
    } else if (ch === '>') {
      if (token !== null && /^[\d*]$/.test(token)) token = null;
      pushToken();
      if (text[i + 1] === '>') i += 1;
      redirect = true;
    } else if (/\s/.test(ch)) pushToken();
    else token = (token ?? '') + ch;
  }
  split('');
  for (const inner of nested) segments.push(...parse(inner).map((segment) => ({ ...segment, nested: true })));
  return segments;
}

const programName = (token) => String(token ?? '').replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');

const PREFIX_VALUES = {
  sudo: ['-u', '-g'], doas: ['-u'], env: ['-u', '-C', '-S'], xargs: ['-I', '-n', '-P', '-L', '-d', '-s', '-a'], nice: ['-n'], timeout: ['-k', '-s'],
};
const GIT_VALUES = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'];
const quoted = (tokens) => (tokens.length === 1 ? tokens[0]
  : tokens.map((token) => (/[\s;&|<>"']/.test(token) ? `"${token.replace(/"/g, '')}"` : token)).join(' '));

// 구간에서 앞에 붙는 것(sudo, env, 변수 대입)을 걷고, 셸로 감싼 것은 안쪽 명령 글을 돌려준다
function unwrap(tokens) {
  let i = 0;
  for (;;) {
    if (tokens[i] === undefined) return { name: '', args: [] };
    const name = programName(tokens[i]);
    if (/^[A-Za-z_]\w*=/.test(tokens[i])) { i += 1; continue; }
    if (PREFIX_VALUES[name]) {
      i += 1;
      while (tokens[i]?.startsWith('-')) i += PREFIX_VALUES[name].includes(tokens[i]) ? 2 : 1;
      if (name === 'timeout') i += 1;
      continue;
    }
    if (['command', 'nohup', 'time', 'exec', 'then', 'do', 'else', 'if', '!'].includes(name)) { i += 1; continue; }
    break;
  }
  const name = programName(tokens[i]);
  const args = tokens.slice(i + 1);
  if (['bash', 'sh', 'zsh', 'dash'].includes(name)) {
    const at = args.findIndex((arg) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
    if (at >= 0 && args[at + 1]) return { name, args, inner: args[at + 1] };
  }
  if (name === 'cmd') {
    const at = args.findIndex((arg) => /^\/[ck]$/i.test(arg));
    if (at >= 0) return { name, args, inner: quoted(args.slice(at + 1)) };
  }
  if (name === 'powershell' || name === 'pwsh') {
    const at = args.findIndex((arg) => /^-(c|command)$/i.test(arg));
    if (at >= 0) return { name, args, inner: quoted(args.slice(at + 1)) };
    if (args.some((arg) => /^-e(nc|ncodedcommand)?$/i.test(arg))) return { name, args, encoded: true };
  }
  if (['eval', 'iex', 'invoke-expression'].includes(name)) return { name, args, inner: args.join(' ') };
  return { name, args };
}

// 감싼 셸까지 모두 펼친 구간 목록
export function flatten(command, depth = 0) {
  if (depth > MAX_DEPTH) return [];
  return parse(command).flatMap((segment) => {
    const program = unwrap(segment.tokens);
    const own = { ...segment, ...program };
    if (!program.inner) return [own];
    const inner = flatten(program.inner, depth + 1);
    if (segment.nested) for (const item of inner) item.nested = true;
    if (inner.length) inner.at(-1).op = segment.op;
    return segment.writes.length ? [{ ...own, name: '', args: [], tokens: [] }, ...inner] : inner;
  });
}

function gitCall(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) i += GIT_VALUES.includes(args[i]) ? 2 : 1;
  return { sub: args[i], rest: args.slice(i + 1), global: args.slice(0, i) };
}
const has = (args, ...names) => args.some((arg) => names.includes(arg));
const shortHas = (args, letter) => args.some((arg) => /^-[a-zA-Z]{1,5}$/.test(arg) && arg.slice(1).toLowerCase().includes(letter));
const powershellFlag = (args, name) => args.some((arg) => /^-[a-z]+$/i.test(arg) && name.startsWith(arg.slice(1).toLowerCase()));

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

// 확인도 받지 않고 막는 명령. 이유 또는 null
export function forbidden(command) {
  for (const { name, args } of flatten(command)) {
    if (name !== 'git') continue;
    const { sub, rest, global } = gitCall(args);
    if ([...global, ...(sub === 'config' ? rest : [])].some((arg) => /hookspath/i.test(arg))) return '허브가 건 git 훅 설정 바꾸기';
    if (GIT_RECORDS[sub]) return `git ${sub} (${GIT_RECORDS[sub]})`;
    const staging = stages(sub, rest);
    if (staging) return staging;
    if (sub === 'tag' && rest.length && !has(rest, '-l', '--list', '--contains', '--points-at', '-n')) return 'git tag (태그)';
    if (sub === 'branch' && rest.some((arg) => !arg.startsWith('-')) && !has(rest, '--list', '-l', '--contains', '--merged')) return 'git branch (브랜치 만들기·지우기)';
    if ((sub === 'switch' && shortHas(rest, 'c')) || (sub === 'checkout' && shortHas(rest, 'b'))) return `git ${sub} (브랜치 만들기)`;
  }
  return null;
}

const DELETE = ['rm', 'del', 'erase', 'rd', 'rmdir', 'remove-item', 'ri', 'unlink'];
const SEND_METHOD = /^(post|put|patch|delete)$/i;

function gitDanger(args) {
  const { sub, rest } = gitCall(args);
  if (sub === 'reset' && has(rest, '--hard', '--merge', '--keep')) return 'git reset --hard (작업 중인 변경을 버림)';
  if (sub === 'clean' && !shortHas(rest, 'n') && !has(rest, '--dry-run')) return 'git clean (추적하지 않는 파일을 지움)';
  if (sub === 'stash' && !['list', 'show'].includes(rest[0])) return 'git stash (작업 중인 변경을 치움)';
  if (sub === 'restore') return 'git restore (파일 변경을 버림)';
  if (sub === 'checkout' && rest.length) return 'git checkout (파일 변경을 버리거나 브랜치를 옮김)';
  if (sub === 'switch') return 'git switch (브랜치를 옮김)';
  if (sub === 'config' && has(rest, '--global', '--system')) return 'git 전역 설정 바꾸기';
  if (sub === 'worktree' && rest[0] === 'remove') return 'git worktree remove (작업 폴더를 지움)';
  if (['filter-branch', 'gc', 'reflog'].includes(sub)) return `git ${sub} (기록을 정리함)`;
  return null;
}

function curlSends(args) {
  const at = args.findIndex((arg) => ['-X', '--request', '--method'].includes(arg));
  const attached = args.find((arg) => /^(-X|--request=|--method=)\w+/.test(arg))?.replace(/^(-X|--request=|--method=)/, '');
  if (SEND_METHOD.test((at >= 0 ? args[at + 1] : attached) ?? '')) return true;
  return args.some((arg) => /^(-d|-F|-T|--data.*|--form.*|--json.*|--upload-file.*|--post-(data|file).*|--body-(data|file).*)$/.test(arg) || /^-[dFT]./.test(arg));
}

function sendDanger(name, args) {
  const lower = args.map((arg) => arg.toLowerCase());
  if ((name === 'curl' || name === 'wget') && curlSends(args)) return '외부로 보내는 요청';
  if (['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'].includes(name)) {
    const at = lower.findIndex((arg) => /^-me(t(h(o(d)?)?)?)?$/.test(arg));
    if ((at >= 0 && SEND_METHOD.test(args[at + 1] ?? '')) || lower.some((arg) => /^-(body|infile|form)$/.test(arg))) return '외부로 보내는 요청';
  }
  if (['scp', 'sftp', 'ftp', 'ssh', 'nc', 'ncat', 'telnet', 'send-mailmessage'].includes(name)) return `${name} (외부로 연결)`;
  if (name === 'rsync' && args.some((arg) => /^[^/\\]+:/.test(arg) && !/^[a-z]:[\\/]/i.test(arg))) return 'rsync (외부로 보냄)';
  if (['npm', 'pnpm', 'yarn', 'cargo', 'gem', 'twine', 'dotnet', 'nuget'].includes(name) && has(lower, 'publish', 'upload', 'push', 'unpublish', 'deprecate')) return `${name} 배포 (외부로 올림)`;
  if (name === 'docker' && lower[0] === 'push') return 'docker push (외부로 올림)';
  if (name === 'gh') {
    const reads = has(lower, 'view', 'list', 'status', 'diff', 'checks', 'search') || (lower[0] === 'api' && !lower.some((arg) => /^(-x|--method|-f|--field|--raw-field|--input)/.test(arg)));
    if (!reads) return 'gh (GitHub 에 쓰기)';
  }
  if (['aws', 'gsutil', 'gcloud', 'az', 'vercel', 'netlify', 'firebase', 'heroku'].includes(name)) return `${name} (외부 서비스 조작)`;
  return null;
}

const SYSTEM = ['reg', 'setx', 'netsh', 'bcdedit', 'diskpart', 'schtasks', 'regedit', 'regsvr32', 'icacls', 'takeown', 'shutdown', 'set-executionpolicy', 'new-service',
  'set-service', 'stop-service', 'restart-computer', 'stop-computer', 'new-netfirewallrule', 'choco', 'winget', 'scoop', 'msiexec'];

function systemDanger(name, args) {
  const lower = args.map((arg) => arg.toLowerCase());
  if (SYSTEM.includes(name) && !['query', '/query', 'list', 'search'].includes(lower[0])) return `${name} (시스템 설정·프로그램 변경)`;
  if (name === 'sc' && ['create', 'delete', 'config', 'stop', 'start'].includes(lower[0])) return 'sc (서비스 변경)';
  if (/^(set|new|remove)-item(property)?$/.test(name) && lower.some((arg) => /^(hk(lm|cu|cr|u)|registry):/.test(arg))) return '레지스트리 변경';
  if (['npm', 'pnpm', 'yarn'].includes(name) && has(lower, '-g', '--global', 'global')) return `${name} 전역 설치`;
  if (['taskkill', 'stop-process', 'kill', 'pkill', 'killall', 'spps'].includes(name)) return `${name} (다른 프로그램 끝내기)`;
  if (name === 'format' && lower.some((arg) => /^[a-z]:$/.test(arg))) return '디스크 포맷';
  if (['format-volume', 'clear-disk'].includes(name) || name.startsWith('mkfs') || (name === 'dd' && lower.some((arg) => arg.startsWith('of=')))) return '디스크 덮어쓰기';
  return null;
}

// 셸이 쓰는 경로 글을 절대 경로로. 변수처럼 알 수 없으면 null
function resolveShellPath(target, cwd) {
  let value = String(target).replace(/^-(literal)?path[:=]?/i, '');
  if (/[$%`]/.test(value) || value.startsWith('~')) return null;
  const drive = value.match(/^\/([a-zA-Z])(\/.*)?$/);
  if (drive) value = `${drive[1]}:${drive[2] ?? '/'}`;
  return path.resolve(cwd, value);
}

export function isInside(file, dir) {
  const relative = path.relative(dir, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function deleteDanger(name, args, cwd, root) {
  if (name === 'find') return has(args, '-delete') ? 'find -delete (찾은 파일을 모두 지움)' : null;
  if (!DELETE.includes(name)) return null;
  const isSwitch = (arg) => /^\/[a-z]$/i.test(arg) && ['del', 'erase', 'rd', 'rmdir'].includes(name);
  const flags = args.filter((arg) => !/^-(fo|fi|p|l|er)/i.test(arg)); // -Force, -Filter, -Path, -LiteralPath, -ErrorAction 의 글자를 세지 않는다
  if (shortHas(flags, 'r') || has(args, '--recursive') || powershellFlag(flags, 'recurse') || args.some((arg) => isSwitch(arg) && /s$/i.test(arg))) return `${name} (폴더를 통째로 지움)`;
  for (const target of args.filter((arg) => !arg.startsWith('-') && !isSwitch(arg))) {
    const file = resolveShellPath(target, cwd);
    if (!file) return `${name} (지울 위치를 미리 알 수 없음)`;
    if (!isInside(file, root)) return `${name} (프로젝트 밖을 지움)`;
  }
  return null;
}

// 실행 직전에 사용자에게 확인받을 명령. 이유 또는 null
export function danger(command, root) {
  let cwd = root;
  for (const { name, args, encoded } of flatten(command)) {
    if (encoded) return '내용을 볼 수 없게 부호화한 명령';
    if (['cd', 'set-location', 'sl', 'pushd', 'chdir'].includes(name)) {
      const target = args.find((arg) => !arg.startsWith('-') && !/^\/d$/i.test(arg)) ?? '.';
      cwd = resolveShellPath(target, cwd) ?? path.parse(root).root;
      continue;
    }
    const reason = (name === 'git' ? gitDanger(args) : null) ?? deleteDanger(name, args, cwd, root) ?? sendDanger(name, args) ?? systemDanger(name, args);
    if (reason) return reason;
  }
  return null;
}

const WRITERS = ['set-content', 'add-content', 'out-file', 'tee-object', 'sc', 'ac', 'tee', 'clear-content'];
const temporary = (target) => /^(\/tmp\/|\$env:te?mp|\$\{?te?mp|%te?mp%)/i.test(target);

// 셸로 파일 내용을 쓰는 명령이면 그 대상. 편집 도구를 쓰게 막는 데 쓴다(복사·이동·폴더 만들기는 막지 않음)
export function shellWrite(command) {
  if (/\bWriteAll(Text|Lines|Bytes)\s*\(/i.test(command)) return 'WriteAllText';
  for (const { name, args, writes } of flatten(command)) {
    const target = writes.find((item) => !temporary(item));
    if (target) return target;
    if (WRITERS.includes(name) && !(name === 'sc' && ['query', 'create', 'delete', 'config', 'stop', 'start'].includes(args[0]))) {
      const file = args.find((arg) => !arg.startsWith('-')) ?? name;
      if (!NULL_TARGET.test(file) && !temporary(file)) return file;
    }
    if (name === 'patch' || (name === 'git' && gitCall(args).sub === 'apply' && !has(args, '--check', '--stat', '--numstat', '--summary'))) return name === 'git' ? 'git apply' : name;
    if ((name === 'sed' || name === 'perl') && args.some((arg) => /^-[a-z]*i/.test(arg) || arg.startsWith('--in-place'))) return args.at(-1);
    if (args.some((arg) => /\b(writeFile|appendFile)(Sync)?\s*\(/.test(arg))) return name;
  }
  return null;
}

// 실패해도 확인 결과를 가리지 않는, 이동이나 보여 주기뿐인 명령
const PASSIVE = /^(|cd|chdir|set-location|sl|pushd|popd|pwd|get-location|echo|printf|write-output|write-host|cat|type|get-content|gc|ls|dir|get-childitem|gci|get-item|gi|export|set|sleep|start-sleep)$/;
const passive = ({ name, op }) => PASSIVE.test(name) || (name === 'git' && op === '|');

// 증거 대조: 실행 기록 안에 보고한 명령이 그대로 있는지.
// null = 없음, proven = 기록의 종료 코드를 이 명령의 것으로 믿을 수 있는지. 종료 코드는 맨 뒤 명령의 것이라 | || ; 로 이어지면 앞의 실패가 가려진다
export function matchCommand(recorded, claimed) {
  const shape = (command) => flatten(command).filter((segment) => segment.tokens.length)
    .map((segment) => ({ ...segment, key: segment.tokens.map((token) => token.replace(/\\/g, '/')).join('\u0001') }));
  const record = shape(recorded).filter((segment) => !segment.nested);
  const claimAll = shape(claimed);
  const claim = claimAll.filter((segment) => !segment.nested);
  if (!claim.length || claim.length > record.length) return null;
  const hidden = claim.slice(0, -1).some((segment) => segment.op !== '&&' && !passive(segment)) || claimAll.some((segment) => segment.nested && !passive(segment));
  let found = null;
  for (let start = 0; start + claim.length <= record.length; start += 1) {
    if (!claim.every((segment, index) => segment.key === record[start + index].key)) continue;
    const last = start + claim.length - 1;
    if (!hidden && record.slice(last, -1).every((segment) => segment.op === '&&')) return { proven: true };
    found = { proven: false };
  }
  return found;
}

// ── 테스트·빌드인가 ──
const TEST_WORD = /^(-{0,2}(test|tests|lint|build|compile|typecheck|check)([:=].*)?|tsc|jest|vitest|mocha|pytest|eslint|msbuild)$/i;
// 'node cart.test.js' 처럼 시험 파일을 바로 돌리는 것도 친다
const RUNNER = /^(node|deno|bun|tsx|ts-node|python3?|py|ruby|php|perl|sh|bash|pwsh|powershell)$/i;
const TEST_FILE = /(^|[\\/._-])(tests?|spec)([._-][^\\/]*)?$/i;
export const isTestCommand = (command) => flatten(command).some((segment) => [segment.name, ...segment.args].some((token) => TEST_WORD.test(token)) || (RUNNER.test(segment.name) && segment.args.some((arg) => TEST_FILE.test(arg))));

// 파일 하나를 보여 주기만 하는 명령이면 그 파일. 같은 것을 다시 읽는지 볼 때 쓴다
export function readTarget(command, cwd) {
  const [segment, ...others] = flatten(command);
  if (others.length || !segment || segment.writes.length || !/^(type|cat|more|head|tail|sed|get-content|gc)$/.test(segment.name)) return null;
  if (segment.name === 'sed' && !segment.args.includes('-n')) return null;
  const files = segment.args.filter((arg) => !/^-/.test(arg)).map((arg) => path.resolve(cwd, arg)).filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  return files.length === 1 ? files[0] : null;
}
