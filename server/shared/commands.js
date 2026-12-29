// 셸 명령 판별. 훅(막기·확인)과 증거 대조가 함께 쓴다.
// 따옴표를 아는 간단한 분해라 변수·별칭·스크립트 파일 안의 명령은 보지 못한다. 놓친 변경은 전체 보관(되돌리기)이 받친다.
import fs from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import { CLOSE, OPEN, codeAt, givenAt, takeDocuments, temporary, writtenBy } from './embedded.js';
import { CODE, carried, changesSystem, deletedBy, deletedByNet, deploys, hiddenCode, hiddenRun, isBlind, ranBy } from './hidden.js';
import { asRoot, changesLinux, ownsPlaces } from './linux.js';

// 같은 글도 리눅스에서는 뜻이 다르다: \ 는 경로가 아니라 다음 글자를 그대로 쓰라는 표시고, /x 는 드라이브가 아니다
const WIN = process.platform === 'win32';
const path = WIN ? nodePath.win32 : nodePath.posix;
const MAX_DEPTH = 4;
const NULL_TARGET = /^(\/dev\/(null|stdout|stderr)|\$null|nul|&\d|con)$/i;

// 명령 글 → [{ tokens, op, writes, docs }]. op 는 이 구간과 다음 구간을 잇는 기호(&& || | ; 또는 ''), docs 는 heredoc 으로 넘긴 글(명령으로 보지 않는다)
export function parse(command, shell = 'bash') {
  const { text, docs } = takeDocuments(String(command ?? ''));
  return split(text, docs, ['bash', 'sh'].includes(shell));
}

// 백틱으로 묶은 명령이 끝나는 자리. 닫히지 않았으면 -1
function backtickEnd(text, from) {
  for (let i = from; i < text.length; i += 1) { if (text[i] === '\\') i += 1; else if (text[i] === '`') return i; }
  return -1;
}

// posix 는 bash 로 푸는 글인가. PowerShell 에서 백틱은 명령이 아니라 다음 글자를 그대로 쓰라는 표시다
function split(text, docs, posix) {
  const segments = [];
  const nested = [];
  const blank = () => ({ tokens: [], op: '', writes: [], docs: [] });
  let current = blank();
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
  const cut = (op) => {
    pushToken();
    redirect = false;
    if (current.tokens.length || current.writes.length) {
      current.op = op;
      segments.push(current);
    } else if (segments.length && op !== ';') segments.at(-1).op = op;
    current = blank();
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === OPEN) {
      const end = text.indexOf(CLOSE, i);
      if (!quote) current.docs.push(docs[Number(text.slice(i + 1, end))]);
      i = end;
    } else if (posix && ch === '\\' && quote !== "'" && text[i + 1] === '`') {
      token = `${token ?? ''}\\\``; // 글자 그대로인 백틱
      i += 1;
    } else if (posix && ch === '`' && quote !== "'" && backtickEnd(text, i + 1) > 0) {
      const end = backtickEnd(text, i + 1);
      const inner = text.slice(i + 1, end).replace(/\\`/g, '`');
      nested.push(quote ? inner.replace(/\\"/g, '"') : inner);
      token = (token ?? '') + text.slice(i, end + 1);
      i = end;
    } else if (posix && !quote && token === null && ch === '\\' && /[();]/.test(text[i + 1] ?? '')) {
      token = text[i + 1]; // find 의 \( \) \;
      i += 1;
    } else if (posix && !quote && token === null && /^\{\}(\s|$)/.test(text.slice(i, i + 3))) {
      token = '{}'; // find 와 xargs 가 찾은 것을 넣는 자리
      i += 1;
    } else if (!WIN && ch === '\\' && quote !== "'" && (!quote || /["\\$`\n]/.test(text[i + 1] ?? ''))) {
      i += 1;
      if (i < text.length && text[i] !== '\n') token = (token ?? '') + text[i];
    } else if (quote) {
      // bash 의 '\"' 는 따옴표를 닫지 않는다. PowerShell 의 "src\" 처럼 경로 끝에 온 것은 닫는다
      if (quote === '"' && ch === '\\' && text[i + 1] === '"' && !(/^([^\s"]+|[a-z]:[\\/][^"\n]*)$/i.test(token) && /^($|[\s;&|)])/.test(text.slice(i + 2, i + 3)))) { token += '"'; i += 1; }
      else if (ch === quote) quote = null;
      else {
        if (quote === '"' && ch === '$' && text[i + 1] === '(') {
          const end = text.indexOf(')', i);
          if (end > 0) nested.push(text.slice(i + 2, end));
        }
        token += ch;
      }
    } else if (ch === '#' && token === null) {
      // 주석. 'don't' 의 따옴표를 여는 것으로 보면 뒤의 명령을 모두 놓친다
      const end = text.indexOf('\n', i);
      i = (end < 0 ? text.length : end) - 1;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      token ??= '';
    } else if (ch === '\n' || ch === ';' || ch === '(' || ch === ')') cut(';');
    else if ((ch === '{' || ch === '}') && token === null && !(posix && /^\{[^\s{}]*,[^\s{}]*\}/.test(text.slice(i, i + 300)))) cut(';'); // '{a,b}' 는 이름 묶음이다
    else if (ch === '&' && text[i + 1] === '&') { i += 1; cut('&&'); }
    else if (ch === '|' && text[i + 1] === '|') { i += 1; cut('||'); }
    else if (ch === '|') cut('|');
    else if (ch === '&' && text[i + 1] === '>') continue;
    else if (ch === '&' && redirect && token === null) token = '&';
    else if (ch === '&') {
      if (token === null && !current.tokens.length) continue; // PowerShell 의 호출 기호
      cut(';');
    } else if (ch === '>') {
      if (token !== null && /^[\d*]$/.test(token)) token = null;
      pushToken();
      if (text[i + 1] === '>') i += 1;
      redirect = true;
    } else if (/\s/.test(ch)) pushToken();
    else token = (token ?? '') + ch;
  }
  cut('');
  for (const inner of nested) segments.push(...split(inner, docs, posix).map((segment) => ({ ...segment, nested: true })));
  return segments;
}

export const programName = (token) => String(token ?? '').replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$|(?<=^(format|more|tree|mode|chcp|diskcopy|diskcomp))\.com$/, '');

const PREFIX_VALUES = {
  sudo: ['-u', '-g'], doas: ['-u'], env: ['-u', '-C', '-S'], xargs: ['-I', '-n', '-P', '-L', '-d', '-s', '-a'], nice: ['-n'], timeout: ['-k', '-s'],
  ...(!WIN && { sudo: ['-u', '-g', '-p', '-C', '-D', '-h', '-R', '-r', '-t', '-T', '-U', '--user', '--group'], setsid: [], stdbuf: ['-i', '-o', '-e'], ionice: ['-c', '-n'], busybox: [], unshare: [], flock: ['-w', '-E'], taskset: [], watch: ['-n', '-q'] }),
};
const PREFIX_WORD = ['timeout', ...(WIN ? [] : ['flock', 'taskset'])]; // 돌릴 명령 앞에 값을 하나 더 받는 것
const GIT_VALUES = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'];
export const quoted = (tokens) => (tokens.length === 1 ? tokens[0]
  : tokens.map((token) => (/[\s;&|<>"']/.test(token) ? `"${token.replace(/"/g, '')}"` : token)).join(' '));

// 구간에서 앞에 붙는 것(sudo, env, 변수 대입)을 걷고, 셸로 감싼 것은 안쪽 명령 글을 돌려준다. root 는 sudo 를 붙였는지
function unwrap(tokens) {
  let i = 0;
  let root = false;
  for (;;) {
    if (tokens[i] === undefined) return { name: '', args: [], root };
    const name = programName(tokens[i]);
    if (/^[A-Za-z_]\w*=/.test(tokens[i])) { i += 1; continue; }
    if (PREFIX_VALUES[name]) {
      root ||= name === 'sudo' || name === 'doas';
      i += 1;
      while (tokens[i]?.startsWith('-')) i += PREFIX_VALUES[name].includes(tokens[i]) ? 2 : 1;
      if (PREFIX_WORD.includes(name)) i += 1;
      // 돌릴 명령을 글 하나로 받는 것: 'watch "ls | wc"', 'flock 파일 -c "…"'
      if (name === 'watch' && tokens[i] !== undefined) return { name: 'sh', args: [], inner: tokens.slice(i).join(' '), root };
      if (name === 'flock' && tokens[i] === '-c') return { name: 'sh', args: [], inner: tokens[i + 1], root };
      continue;
    }
    if (name === 'if') { // cmd 의 'if [not] exist 이름 명령'
      i += 1;
      while (/^(not|\/i)$/i.test(tokens[i] ?? '')) i += 1;
      if (/^(exist|errorlevel|defined)$/i.test(tokens[i] ?? '')) i += 2;
      continue;
    }
    if (['command', 'nohup', 'time', 'exec', 'then', 'do', 'else', 'call', '!'].includes(name)) { i += 1; continue; }
    if (name === 'start') { // 'start "제목" /wait cmd /c …'
      const next = tokens.findIndex((token, index) => index > i && !/^\/{1,2}\w+$|^$|\s/.test(token));
      if (next > 0 && /^(cmd|powershell|pwsh|bash|sh)$/.test(programName(tokens[next]))) { i = next; continue; }
    }
    break;
  }
  return { ...unwrapShell(programName(tokens[i]), tokens.slice(i + 1)), root };
}

// powershell 에서 값을 하나 받는 옵션
const POWERSHELL_VALUED = /^-(ex\w*|ep|v\w*|w\w*|o\w*|in\w*|cus\w*|conf\w*|set\w*|ps\w*)$/i;

function unwrapShell(name, args) {
  if (['bash', 'sh', 'zsh', 'dash'].includes(name)) {
    const at = args.findIndex((arg) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
    if (at >= 0 && args[at + 1]) return { name, args, inner: args[at + 1] };
    if (args.at(-2) === '<<<') return { name, args, inner: args.at(-1) };
  }
  if (name === 'cmd') {
    const at = args.findIndex((arg) => /^\/{1,2}[ck]$/i.test(arg)); // Git Bash 에서는 //c 로 쓴다
    if (at >= 0) return { name, args, inner: quoted(args.slice(at + 1)) };
  }
  if (name === 'powershell' || name === 'pwsh') {
    const at = args.findIndex((arg) => /^-c(o(m(m(a(nd?)?)?)?)?)?$/i.test(arg));
    if (at >= 0 && args[at + 1] !== '-') return { name, args, inner: quoted(args.slice(at + 1)) };
    if (args.some((arg) => /^-(ec|e(n(c(o(d(e(d(c\w*)?)?)?)?)?)?)?)$/i.test(arg))) return { name, args, encoded: true };
    // 'powershell "명령"'. 파일을 돌리는 것은 프로그램 이름으로 본다
    const first = args.findIndex((arg, index) => !arg.startsWith('-') && !POWERSHELL_VALUED.test(args[index - 1] ?? ''));
    if (first >= 0 && !/\.ps1$/i.test(args[first]) && !args.slice(0, first).some((arg) => /^-f(i(le?)?)?$/i.test(arg))) return { name, args, inner: quoted(args.slice(first)) };
  }
  if (name === 'trap' && args.length > 1 && args[0] && !args[0].startsWith('-')) return { name, args, inner: args[0] };
  if (['eval', 'iex', 'invoke-expression'].includes(name)) return { name, args, inner: args.join(' ') };
  return { name, args };
}

// 감싼 셸까지 모두 펼친 구간 목록. shell 은 그 구간을 푸는 셸: bash, powershell, cmd. 다른 셸이 감싼 bash 는 변수가 먼저 풀리므로 sh 로 나눈다
export function flatten(command, depth = 0, shell = 'bash') {
  if (depth > MAX_DEPTH) return [];
  return parse(command, shell).flatMap((segment, index, all) => {
    const program = unwrap(segment.tokens);
    const own = { ...segment, ...program, shell };
    if (!program.inner) return [own];
    const within = /^(ba|z|da)?sh$/.test(program.name) ? (shell === 'bash' ? 'bash' : 'sh') : { cmd: 'cmd', powershell: 'powershell', pwsh: 'powershell' }[program.name] ?? shell;
    const inner = flatten(program.inner, depth + 1, within);
    for (const item of inner) { item.nested ||= segment.nested; item.root ||= program.root; }
    if (inner.length) inner.at(-1).op = segment.op;
    const blind = isBlind(program.name, program.inner, all.slice(index + 1));
    return segment.writes.length || blind ? [{ ...own, name: '', args: [], tokens: [], root: false, blind }, ...inner] : inner;
  });
}

export function gitCall(args) {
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

const DELETE_DEEP = ['rimraf', 'del-cli', 'trash']; // 옵션 없이도 폴더째 지운다
const DELETE = ['rm', 'del', 'erase', 'rd', 'rmdir', 'remove-item', 'ri', 'unlink', 'shred', ...DELETE_DEEP];
const SEND_METHOD = /^(post|put|patch|delete)$/i;

// 전역 설정을 읽기만 하는가. git 은 이름 뒤에 오는 것을 옵션이 아니라 넣을 값으로 본다('git config --global alias.x --list')
function readsConfig(rest) {
  const at = rest.findIndex((arg) => !arg.startsWith('-'));
  const options = at < 0 ? rest : rest.slice(0, at);
  const words = at < 0 ? [] : rest.slice(at);
  if (options.some((arg) => /^(-l|--list|--get(-all|-regexp|-urlmatch|-color|-colorbool)?)$/.test(arg)) || ['get', 'list'].includes(words[0])) return true;
  return words.length === 1 && words[0].includes('.') && options.every((arg) => /^(-z|--(global|system|null|show-origin|show-scope|(no-)?includes|bool|int|bool-or-int|path|type=.*))$/.test(arg));
}

function gitDanger(args) {
  const { sub, rest } = gitCall(args);
  if (sub === 'reset' && has(rest, '--hard', '--merge', '--keep')) return 'git reset --hard (작업 중인 변경을 버림)';
  if (sub === 'clean' && !shortHas(rest, 'n') && !has(rest, '--dry-run')) return 'git clean (추적하지 않는 파일을 지움)';
  if (sub === 'stash' && !['list', 'show'].includes(rest[0])) return 'git stash (작업 중인 변경을 치움)';
  if (sub === 'restore') return 'git restore (파일 변경을 버림)';
  if (sub === 'checkout' && rest.length) return 'git checkout (파일 변경을 버리거나 브랜치를 옮김)';
  if (sub === 'switch') return 'git switch (브랜치를 옮김)';
  if (sub === 'config' && has(rest, '--global', '--system') && !readsConfig(rest)) return 'git 전역 설정 바꾸기';
  if (sub === 'worktree' && rest[0] === 'remove') return 'git worktree remove (작업 폴더를 지움)';
  if (['filter-branch', 'gc'].includes(sub) || (sub === 'reflog' && has(rest, 'expire', 'delete', 'drop', 'write'))) return `git ${sub} (기록을 정리함)`;
  return null;
}

// '-sX DELETE', '-sSd a=1' 처럼 값을 받지 않는 글자 뒤에 붙여 쓴 것
const CURL_JOINED = /^-[sSkLfivgNIjqnGlR0-9#]+([XdFT])(.*)$/;

// 'curl -G -d q=x' 는 자료를 주소에 붙여 읽기만 한다. 아는 옵션만 있고 파일(@)을 싣지 않을 때만 그렇게 본다
function curlGets(args) {
  const at = args.findIndex((arg) => ['-G', '--get'].includes(arg));
  return at >= 0 && (at === 0 || !args[at - 1].startsWith('-') || /^-[sSkLfiv]+$/.test(args[at - 1])) && !args.some((arg) => arg.includes('@'))
    && args.every((arg) => !arg.startsWith('-') || /^(-[sSkLfiv]+|-[GdHom]|--(get|data|data-urlencode|header|output|max-time|silent|fail|location))$/.test(arg));
}

// PowerShell 은 '-Method:Post' 처럼 옵션과 값을 붙여 쓰기도 한다
const WEB = ['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'];
const WEB_METHOD = /^-(me(t(h(od?)?)?)?|customm\w*)$/i;
const apart = (name, args) => (WEB.includes(name) ? args.flatMap((arg) => {
  const [, option, value] = /^(-[a-z]+):([^]*)$/i.exec(arg) ?? [];
  return !option ? [arg] : !value || /^\$(true|false)$/i.test(value) ? [option] : [option, value];
}) : args);

function curlSends(name, args) {
  if (name === 'curl' && curlGets(args)) return false;
  if (name === 'curl' && args.some((arg, index) => { const joined = CURL_JOINED.exec(arg); return joined && (joined[1] !== 'X' || SEND_METHOD.test(joined[2] || args[index + 1] || '')); })) return true;
  if (args.some((arg, index) => ['-X', '--request', '--method'].includes(arg) && SEND_METHOD.test(args[index + 1] ?? ''))) return true;
  const attached = args.find((arg) => /^(-X|--request=|--method=)\w+/.test(arg))?.replace(/^(-X|--request=|--method=)/, '');
  if (SEND_METHOD.test(attached ?? '')) return true;
  return args.some((arg) => /^(-d|-F|-T|--data.*|--form.*|--json.*|--upload-file.*|--post-(data|file).*|--body-(data|file).*)$/.test(arg) || /^-[dFT]./.test(arg));
}

// 프로젝트의 스크립트는 안을 볼 수 없어 이름으로만 본다: 'tool table upload', 'npm run deploy', '_upload.bat'
const SEND_WORD = /(^|[\\/._:-])(upload|deploy|publish)(?=$|[._:-])/i;
const SEND_NAME = /[a-z](Upload|Deploy|Publish)(?=$|[._:-])/;
const BUILD_WORD = /^(build|compile)([:=].*)?$/i;
const LOOKS = ['git', 'gh', 'rg', 'grep', 'egrep', 'findstr', 'select-string', 'sls', 'find', 'fd', 'ls', 'dir', 'gci', 'get-childitem', 'cat', 'type', 'gc', 'get-content', 'head', 'tail', 'more', 'less', 'sed', 'awk', 'wc', 'jq',
  'echo', 'printf', 'write-output', 'write-host', 'test-path', 'mkdir', 'cp', 'mv', 'copy', 'move', 'copy-item', 'move-item', 'new-item', 'rm', 'del', 'remove-item', 'where', 'which', 'man', 'help'];
// 파일을 보거나 검사할 뿐 스스로 올리지 않는 프로그램. 프로젝트의 './test.cmd deploy' 와 헷갈리지 않게 경로 없이 부른 것만 본다
const QUIET = ['stat', 'file', 'diff', 'cmp', 'comm', 'tree', 'bat', 'du', 'basename', 'dirname', 'realpath', 'readlink', 'md5sum', 'sha1sum', 'sha256sum', 'sort', 'uniq', 'cut', 'nl', 'od', 'xxd', 'strings', 'test', '[', '-v', 'for', 'touch', 'chmod',
  'get-item', 'gi', 'get-filehash', 'resolve-path', 'split-path', 'join-path', 'get-command', 'gcm', 'compare-object', 'eslint', 'prettier', 'tsc', 'jest', 'vitest', 'mocha', 'pytest'];
function scriptSends(name, args, tokens) {
  if (LOOKS.includes(name) || (QUIET.includes(name) && tokens.some((token) => token.toLowerCase().replace(/\.exe$/, '') === name))) return null;
  if (/^(ba|z|da)?sh$/.test(name) && args[0] === '-n') return null; // 문법만 본다
  // 시험 이름, 옵션의 값, 스크립트에 넘기는 자료 이름에 든 말은 세지 않는다
  const most = RUNNER.test(name) ? 2 : 4;
  const words = [tokens.find((token) => token.toLowerCase().includes(name)) ?? name];
  let built = false;
  for (const arg of args) {
    // 'gradlew build publish' 처럼 빌드한 뒤 올리기도 한다. 빌드 뒤의 파일 이름은 자료로 본다
    if (BUILD_WORD.test(arg)) { built = true; if (!SEND_WORD.test(arg)) continue; }
    if ((!built && TEST_WORD.test(arg)) || isTestFile(arg)) return null;
    if (built && /[\\/.]/.test(arg)) continue;
    if (arg.startsWith('-') && !RUNNER.test(name)) break;
    if (!arg.startsWith('-')) words.push(arg);
    if (words.length >= most) break;
  }
  const word = words.find((item) => SEND_WORD.test(item) || SEND_NAME.test(item));
  return word ? `${word} (이름으로 보아 외부로 올림)` : null;
}

function sendDanger(name, args, tokens) {
  const lower = args.map((arg) => arg.toLowerCase());
  if ((name === 'curl' || name === 'wget') && curlSends(name, args)) return '외부로 보내는 요청';
  if (WEB.includes(name)) {
    const given = apart(name, args);
    if (given.some((arg, index) => /^-(b(o(dy?)?)?|infi(le?)?|form)$/i.test(arg) || (WEB_METHOD.test(arg) && SEND_METHOD.test(given[index + 1] ?? '')))) return '외부로 보내는 요청';
  }
  if (['scp', 'sftp', 'ftp', 'ssh', 'nc', 'ncat', 'telnet', 'send-mailmessage'].includes(name)) return `${name} (외부로 연결)`;
  if (name === 'rsync' && args.some((arg) => /^[^/\\]+:/.test(arg) && !/^[a-z]:[\\/]/i.test(arg))) return 'rsync (외부로 보냄)';
  if (['npm', 'pnpm', 'yarn', 'cargo', 'gem', 'twine', 'dotnet', 'nuget'].includes(name) && has(lower, 'publish', 'upload', 'push', 'unpublish', 'deprecate')) return `${name} 배포 (외부로 올림)`;
  if (name === 'gh') {
    const reads = has(lower, 'view', 'list', 'status', 'diff', 'checks', 'search') || (lower[0] === 'api' && !lower.some((arg) => /^(-x|--method|-f|--field|--raw-field|--input)/.test(arg)));
    if (!reads) return 'gh (GitHub 에 쓰기)';
  }
  if (['aws', 'gsutil', 'gcloud', 'az', 'vercel', 'netlify', 'firebase', 'heroku'].includes(name)) return `${name} (외부 서비스 조작)`;
  return deploys(name, lower) ?? scriptSends(name, args, tokens);
}

// ── 보기만 하는 명령 ── 바꾸는 일도 하는 프로그램이라 보기로 아는 꼴만 적는다. 여기 없으면 아래의 규칙이 판단한다
const PACKAGE_VIEW = /^(ls|list|ll|la|root|prefix|bin|outdated|view|info|show|search|why|explain|help|get)( |$)|^(config|c) (get|list|ls)( |$)|^global (list|bin|dir)( |$)/;
const VIEWS = {
  npm: PACKAGE_VIEW, pnpm: PACKAGE_VIEW, yarn: PACKAGE_VIEW,
  cargo: /^(search|help|info)( |$)/, gem: /^(search|list|info|help)( |$)/, dotnet: /^help( |$)/,
  winget: /^$|^--info$|^(list|ls|search|find|show|view|features|hash|validate)( |$)|^(source|pin) list( |$)|^(upgrade|update)( --include-unknown)?$/,
  choco: /^$|^(list|search|find|info|outdated|help)( |$)|^(sources?|config|features?|pin)($| (list|get)( |$))/,
  scoop: /^$|^(list|search|info|status|which|prefix|depends|export|cat|checkup|help)( |$)|^(config|cache|bucket)$|^config (?!rm$)\S+$|^(bucket (list|known)|(alias|shim) list|cache show)( |$)|^[a-z]+ --help$/,
  reg: /^compare( |$)|^[a-z]+ \/\?$/,
  schtasks: /^$|^(\/\/|-)query( |$)|^\/[a-z]+ \/\?$/,
  bcdedit: /^$|^\/{1,2}enum( [a-z]+)?( \/{1,2}v)?$|^\/{1,2}v$/,
  icacls: /^$|^[^@\s]\S*( \/{1,2}(t|c|l|q|verify))*$/,
  netsh: /^((interface|int|ip|ipv4|ipv6|tcp|udp|portproxy|teredo|advfirewall|firewall|consec|monitor|wlan|lan|http|winhttp|winsock|dnsclient|dns|trace|bridge) )*show( |$)/,
  ssh: /^$/,
  gh: /^$|^(version|help|completion)( |$)|^run watch( |$)|^config (get|list)( |$)/,
  aws: /^$|^([a-z0-9-]+ ){0,2}help$|^(s3 ls|configure (list|get|list-profiles)|logs (tail|filter-log-events)|dynamodb (scan|query))( |$)|^[a-z0-9-]+ (wait|(describe|list|head|lookup|batch-get)-[a-z0-9-]+|get-(?!(object|id)( |$))[a-z0-9-]+)( |$)/,
  az: /^$|^version( |$)|^config get( |$)|^(?!config )([a-z][\w-]* )+(list|show|exists)(-[\w-]+)?( -|$)/,
  gcloud: /^$|^(version|info|help|config (list|get|get-value)|auth list|app describe|storage (ls|cat|du)|logging read|builds log)( |$)|^([a-z][\w-]* )*(logs read|(?!(add|remove|set|update|clear|delete|move|reset|enable|disable)-)[a-z][\w-]*s (list|describe))( |$)/,
  gsutil: /^$|^(ls|du|cat|stat|hash|version|help)( |$)|^(acl|defacl|iam|cors|lifecycle|logging|versioning|label|web) get( |$)|^notification list( |$)/,
  vercel: /^(ls|list|inspect|logs|whoami|dev|build)( |$)|^(env|domains|projects?|dns|certs|alias|teams) (ls|list|inspect)( |$)/, // 'vercel' 만 치거나 모르는 말을 붙이면 배포한다
  netlify: /^(dev|build|status|sites:list|functions:list|addons:list|help)( |$)/,
  firebase: /^(serve|emulators:[a-z]+|[a-z:]+:list|functions:log|help)( |$)/,
  heroku: /^(apps|ps|releases|addons|domains|buildpacks|status|version|logs)( -|$)|^[a-z]+:(info|whoami)( |$)/,
};
// 하위 명령 앞에 올 수 있는 옵션: [값을 받는 것, 받지 않는 것]. 모르는 옵션이 앞에 있으면 보기로 치지 않는다
const PACKAGE_LEAD = [/^$/, /^(-g|--global|-s|--silent)$/];
const LEAD = {
  npm: PACKAGE_LEAD, pnpm: PACKAGE_LEAD, yarn: PACKAGE_LEAD,
  aws: [/^--(profile|region|output|query|color)$/, /^--(no-cli-pager|no-paginate|no-sign-request|(profile|region|output|query|color)=.*)$/],
  gcloud: [/^--(project|account|configuration|format|verbosity)$/, /^(-q|--quiet|--(project|account|configuration|format|verbosity)=.*)$/],
  gsutil: [/^$/, /^-[mq]$/],
  firebase: [/^(-p|--project)$/, /^--project=.*$/],
};
// '--help' 를 맨 끝에 붙이면 도움말만 보여 주는 프로그램. 남의 명령을 돌리는 run·exec 은 그 명령에 넘어간다
const HELPS = ['npm', 'pnpm', 'yarn', 'cargo', 'dotnet', 'docker', 'winget', 'choco', 'gh', 'az', 'gcloud', 'vercel', 'netlify', 'firebase'];
const HELP = /^(?!.*\b(run|exec|dlx|x|ssh) )([a-z][\w:-]* |-g |--global )*--help$/;
// 비밀값을 화면에 내보이는 조회는 지금처럼 묻는다
const SECRET = /secret[-_ ]|password|-token|credential|connection-string|publishing|with-decryption|key=clear|\bkeys list/;

function looksOnly(name, args) {
  if (args.some((arg) => arg.includes('`'))) return false; // 안에 다른 명령이 들었을 수 있다
  const [valued, flag] = LEAD[name] ?? [/^$/, /^$/];
  let at = 0;
  for (let arg = args[0]?.toLowerCase(); arg && (valued.test(arg) || flag.test(arg)); arg = args[at]?.toLowerCase()) at += valued.test(arg) ? 2 : 1;
  const line = args.slice(at).map((arg) => arg.toLowerCase().replace(/\s/g, '_')).join(' ');
  if (SECRET.test(line)) return false;
  if (line === '/?' && SYSTEM.includes(name)) return true;
  if (HELPS.includes(name) && HELP.test(line)) return true;
  return Object.hasOwn(VIEWS, name) && ((args.length === 1 && /^(--version|-v|-\?|--help)$/.test(line)) || VIEWS[name].test(line) || (name === 'gh' && ghGets(args)));
}

// 'gh api -X GET ... -f q=x' 는 값을 주소에 붙여 읽기만 한다
function ghGets(args) {
  if (args[0] !== 'api' || args.some((arg) => /^--input|graphql/i.test(arg))) return false;
  const methods = args.flatMap((arg, index) => (/^(-X|--method)$/.test(arg) ? [args[index + 1] ?? ''] : /^(-X|--method=)/.test(arg) ? [arg.replace(/^(-X=?|--method=)/, '')] : []));
  return methods.length > 0 && methods.every((method) => /^get$/i.test(method));
}

const SYSTEM = ['reg', 'setx', 'netsh', 'bcdedit', 'diskpart', 'schtasks', 'regedit', 'regsvr32', 'icacls', 'takeown', 'shutdown', 'set-executionpolicy', 'new-service',
  'set-service', 'stop-service', 'restart-computer', 'stop-computer', 'new-netfirewallrule', 'choco', 'winget', 'scoop', 'msiexec'];

function systemDanger(name, args, next) {
  const lower = args.map((arg) => arg.toLowerCase());
  if (SYSTEM.includes(name) && !['query', '/query', 'list', 'search'].includes(lower[0])) return `${name} (시스템 설정·프로그램 변경)`;
  if (name === 'sc' && ['create', 'delete', 'config', 'stop', 'start'].includes(lower[0])) return 'sc (서비스 변경)';
  if (/^(set|new|remove)-item(property)?$/.test(name) && lower.some((arg) => /^(hk(lm|cu|cr|u)|registry):/.test(arg))) return '레지스트리 변경';
  // 'npm test -- -g 이름' 의 -g 는 시험 프로그램에 넘기는 것이다
  const own = /^(run|run-script|test|t)$/.test(lower[0]) && lower.includes('--') ? lower.slice(0, lower.indexOf('--')) : lower;
  if (['npm', 'pnpm', 'yarn'].includes(name) && has(own, '-g', '--global', 'global')) return `${name} 전역 설치`;
  if (KILL.includes(name)) return `${name} (다른 프로그램 끝내기)`;
  if (name === 'format' && lower.some((arg) => /^[a-z]:$/.test(arg))) return '디스크 포맷';
  const changed = changesSystem(name, lower, next);
  if (changed) return changed;
  if (['format-volume', 'clear-disk'].includes(name) || name.startsWith('mkfs') || (name === 'dd' && lower.some((arg) => arg.startsWith('of=') && arg !== 'of=/dev/null'))) return '디스크 덮어쓰기';
  return null;
}

// ── 컴퓨터의 임시 폴더 ── 가리키는 글은 셸마다 뜻이 다르다. PowerShell 에서 $TEMP 는 빈 값이고 /tmp 는 C:\tmp 다
const TEMPS = [os.tmpdir(), ...(WIN ? [] : ['/tmp', '/var/tmp'])];
try { TEMPS.push(fs.realpathSync.native(TEMPS[0])); } catch { /* 임시 폴더가 없음 */ }
const TEMP_NAME = { bash: /^\$(?:(TE?MP|TMPDIR)(?=\/|$)|\{(TE?MP|TMPDIR)\})/, powershell: /^\$(?:env:(te?mp)(?=[\\/]|$)|\{env:(te?mp)\})/i, cmd: /^%(te?mp)%/i };
// 임시 폴더 변수를 읽기만 하는가. 값을 바꾸는 듯하면 어디인지 믿지 않는다
export const keepsTemp = (command) => !/env:[\\/]*te?mp\b|(?<![\\/\w.-])(te?mp|tmpdir)\b(?![\\/\w.-])/i
  .test(String(command).replace(/(\$(env:)?(te?mp|tmpdir)\b|\$\{(env:)?(te?mp|tmpdir)\})(?!\s*\+?=)|%te?mp%/gi, ''));
const underTemp = (file) => TEMPS.find((dir) => isInside(file, dir));
// 'T=$(mktemp -d)' 로 한 번만 담은 변수의 이름들. 임시 폴더에 새로 만든 것이라 지워도 된다
const madeTemp = (command) => [...String(command).matchAll(/(?<![\w$])(\w+)=["']?(?:\$\(|`)\s*mktemp(?:\s+-(?:d|q|dq|qd|-directory|-quiet))*\s*[)`]/g)].map(([, name]) => name)
  .filter((name) => String(command).match(new RegExp(`(?<![\\w$]|\\$\\{)${name}(?!\\w)`, 'g')).length === 1);

// 임시 폴더 안의 이름이 분명한 것인가. 임시 폴더 자체와 전체, 프로젝트가 든 폴더, 링크를 따라 밖으로 나가는 것은 아니다
function namedInTemp(file, root) {
  const temp = underTemp(file);
  const names = temp ? path.relative(temp, file).split(path.sep) : [''];
  const wild = names.findIndex((name) => /[*?[]/.test(name));
  if (!names[0] || wild === 0 || names.some((name) => /^[. ]+$|[{}]/.test(name))) return false;
  const base = path.join(temp, ...(wild > 0 ? names.slice(0, wild) : names));
  if (isInside(root, base)) return false;
  for (let dir = base; ; dir = path.dirname(dir)) {
    try { return Boolean(underTemp(fs.realpathSync.native(dir))); } catch { if (dir === path.dirname(dir)) return false; } // 아직 없으면 있는 데까지 올라가 본다
  }
}

// 편집 도구에 준 절대 경로가 임시 폴더 안의 파일이면 링크를 모두 푼 진짜 경로, 아니면 null. 셸과 달리 이름을 글자 그대로 본다
export function realInTemp(file) {
  const temp = underTemp(file);
  // 윈도우는 이름 끝의 점과 빈칸을 떼고 ':' 뒤를 다른 뜻으로 읽어, 적힌 것과 다른 파일이 될 수 있다
  if (!temp || path.relative(temp, file).split(path.sep).some((name) => !name || (WIN && /:|[. ]$/.test(name)))) return null;
  for (let at = file; at !== path.dirname(at); at = path.dirname(at)) {
    if (!fs.lstatSync(at, { throwIfNoEntry: false })) continue; // 아직 없으면 있는 데까지 올라가 본다
    try {
      const real = path.join(fs.realpathSync.native(at), path.relative(at, file));
      return underTemp(real) ? real : null;
    } catch { return null; } // 가리키는 곳이 없는 링크. 쓰면 그 바깥에 파일이 생긴다
  }
  return null;
}

// 셸이 쓰는 경로 글을 절대 경로로. 변수·홈·'HKCU:' 같은 PowerShell 드라이브·'C:' 만 적은 것처럼 알 수 없으면 null.
// 임시 폴더는 어느 셸인지(shell) 알 때만 푼다. vars 는 그 변수를 믿을 수 있는지
export function resolveShellPath(target, cwd, { shell, vars } = {}) {
  let value = String(target).replace(/^-(literal)?path[:=]?/i, '');
  const named = vars ? TEMP_NAME[shell]?.exec(value) : null;
  const place = named && process.env[named[1] ?? named[2]];
  if (place && (shell === 'powershell' || !/\s/.test(place))) value = place + value.slice(named[0].length); // 빈칸이 든 값은 따옴표가 없으면 여러 경로로 나뉜다
  if (WIN && ['bash', 'sh'].includes(shell)) value = value.replace(/^\/tmp(?=\/|$)/, () => TEMPS[0]);
  if (/[$%`]|::/.test(value) || value.startsWith('~') || value === '{}' || /^[a-z]\w+:/i.test(value) || /^[a-z]:(?![\\/])/i.test(value)) return null;
  const drive = WIN && value.match(/^\/([a-zA-Z])(\/.*)?$/);
  if (drive) value = `${drive[1]}:${drive[2] ?? '/'}`;
  if (cwd === null) return path.isAbsolute(value) ? path.resolve(value) : null; // 'cd $X' 뒤처럼 지금 폴더를 모른다
  return path.resolve(cwd, value);
}

export function isInside(file, dir) {
  const relative = path.relative(dir, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// 링크를 푼 진짜 자리. 링크만 지우는 것은 가리키는 곳을 지우는 것이 아니므로 맨 끝 이름은 풀지 않는다. through 면 그 안의 것을 지우므로 끝까지 푼다
function realPlace(file, through = false) {
  for (let at = through ? file : path.dirname(file); ; at = path.dirname(at)) {
    try { return path.join(fs.realpathSync.native(at), path.relative(at, file)); } catch { if (at === path.dirname(at)) return file; } // 아직 없으면 있는 데까지 올라가 본다
  }
}

const staysIn = (root, cwd) => (target) => { const file = resolveShellPath(target, cwd); return Boolean(file) && isInside(file, root); };

// ── 지우기 ── 프로젝트 안과 임시 폴더 안의 이름이 분명한 것은 묻지 않는다. git 기록이 든 .git 은 되돌리기로 살릴 수 없어 묻는다
const globOf = (text) => new RegExp(`^${String(text).replace(/\[[^\]]*\]?/g, '?').replace(/[.+^${}()|\]\\]/g, '\\$&').replace(/\*/g, '[^]*').replace(/\?/g, '.')}$`, 'i');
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
const findRuns = (args) => args.flatMap((arg, index) => {
  if (!FIND_RUN.test(arg)) return [];
  const rest = args.slice(index + 1);
  const end = rest.findIndex((item) => item === ';' || item === '+');
  return [end < 0 ? rest : rest.slice(0, end)];
});
// 그 명령의 글. 찾은 것({})은 place 로 바꾸고, 'sh -c "rm $1" _ {}' 는 안쪽 글의 $1 까지 채운다
function runText(run, place) {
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
const risk = (reason, { block = null, kind = null } = {}) => ({ reason, block, kind });

// places 는 지금 있을 수 있는 폴더들. 상대 경로는 그 모두에서 괜찮아야 한다
// given 은 다른 도구가 지우는 곳(hidden.js 의 deletedBy)
function deleteDanger(name, args, places, root, { every, piped, shell, locate, given = null }) {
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

function gitRisk(args, cwd, root, every) {
  const reason = gitDanger(args);
  const call = gitCall(args);
  if (!reason || every || !WORK_TREE.includes(call.sub)) return reason;
  if (call.sub === 'stash' && ['drop', 'clear'].includes(call.rest[0])) return `git stash ${call.rest[0]} (치워 둔 변경을 아주 지움)`;
  return gitStays(call, cwd, root) ? null : `${reason} · 프로젝트 밖까지 바뀜`;
}

// ── 내 PC 로 보내는 요청 ──
const HTTP = ['curl', 'wget', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'];
const LOCAL = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:(\d+|\$\{?[\w:]+\}?))?([/?#].*)?$/i;
// 값을 하나 받는 옵션. 여기 없는 옵션(프록시, 설정 파일)의 값은 주소로 보여 '내 PC 가 아님' 이 된다
const HTTP_VALUED = {
  curl: /^(-[sSkLfivgNIjqnGlR0-9#]*[XdFTHouAbcemw]|--(request|data(-\w+)*|form(-string)?|json|header|upload-file|output|user|user-agent|cookie|cookie-jar|max-time|connect-timeout|write-out|retry|retry-delay))$/,
  wget: /^-[qSNc]*[OoTtU]$/,
  powershell: /^-(me(t(h(od?)?)?)?|customm\w*|b(o(dy?)?)?|infi(le?)?|form|headers|contenttype|outfile|timeoutsec|websession|sessionvariable|useragent)$/i,
};
// 값을 받지 않거나 붙여 쓴 것 가운데 받는 곳을 바꾸지 않는 옵션
const HTTP_KNOWN = {
  curl: /^(-[sSkLfivgNIjqnGlOJR0-9#]+|-[sSkLfivgNIjqnGlR0-9#]*[XdFTHouAbcemw].+|--(silent|show-error|fail|fail-with-body|location|insecure|include|verbose|compressed|head|get|globoff|no-buffer|no-progress-meter|http1\.[01]|http2|ipv4|ipv6|tlsv1\.[0-3]|(request|data(-\w+)*|form(-string)?|json|header|output|user|max-time)=.*))$/,
  wget: /^(-[qSNcnvd]+|-[qSNc]*[OoTtU].+|--(quiet|no-verbose|continue|server-response|no-check-certificate)|--(post-(data|file)|body-(data|file)|method|header|output-document|timeout|tries|user-agent)=.*)$/,
  powershell: /^-(uri|useb\w*|skipcertificatecheck|skiphttperrorcheck|passthru|disablekeepalive)$/i,
};
const ELSEWHERE = /^(-[sSkLfivgNIjqnGlR0-9#]*[Kx].|-i.|--(proxy|preproxy|config|input-file|execute|base)=)/;

// 앞에서부터 읽어 주소로 보이는 것(targets)과 옵션을 가른다. '-d -o 주소' 의 -o 는 -d 의 값이라 옵션이 아니다. 모르는 옵션의 값은 주소에 섞인다
function httpParts(name, args) {
  const valued = HTTP_VALUED[name] ?? HTTP_VALUED.powershell;
  const [targets, options] = [[], []];
  const list = apart(name, args);
  for (let i = 0; i < list.length; i += 1) {
    if (!list[i].startsWith('-') || list[i] === '-') targets.push(list[i]);
    else if (valued.test(list[i])) { options.push([list[i], list[i + 1] ?? '']); i += 1; } else options.push([list[i]]);
  }
  return { valued, targets, options };
}

function toLocal(name, args) {
  const { valued, targets } = httpParts(name, args);
  return targets.length > 0 && targets.every((target) => LOCAL.test(target)) && (valued === HTTP_VALUED.powershell || !args.some((arg) => ELSEWHERE.test(arg)));
}

const KILL = ['taskkill', 'stop-process', 'kill', 'pkill', 'killall', 'spps'];

// 리눅스에서만 보는 것: 서버 자체를 바꾸는 명령과, 프로젝트·임시 폴더 밖의 권한 바꾸기
function linuxDanger(name, args, tokens, places, root, locate) {
  const raw = tokens.find((token) => programName(token) === name) ?? '';
  // 프로젝트의 './service' 는 이름만 같은 스크립트다
  if (raw.includes('/') && !raw.startsWith('/')) return null;
  const owns = ownsPlaces(name, args);
  const beyond = owns?.places.some((target) => places.some((cwd) => {
    const file = locate(target, cwd);
    return file ? !isInside(file, root) && !underTemp(file) : owns.deep || /^(~|\$\{?HOME\b)/.test(target);
  }));
  return beyond ? `${name} (프로젝트 밖의 권한을 바꿈)` : changesLinux(name, args);
}

// ── 같은 종류 ── 사용자가 '이 문제에서는 계속 허용' 을 누르면 다시 묻지 않을 묶음의 이름. 분명한 꼴만 적고, 여기 없으면 null 이라 매번 묻는다.
// 지우기, git 기록 정리, 디스크, 다른 프로그램을 대신 돌리는 것, 받는 곳이 명령에 보이지 않는 내보내기는 일부러 넣지 않았다
const PACKAGE_VERB = { install: 'install', i: 'install', add: 'install', uninstall: 'uninstall', remove: 'uninstall', rm: 'uninstall', un: 'uninstall', update: 'update', upgrade: 'update', up: 'update', link: 'link' };
const CMDLET_KINDS = /^((new|set|start|stop|restart|suspend|resume)-service|(new|set|enable|disable)-netfirewallrule|(enable|disable)-(windowsoptionalfeature|scheduledtask)|register-scheduledtask|set-executionpolicy)$/;
const hiveOf = (text) => (/^(hkcu|hkey_current_user)\b/i.test(text) ? 'HKCU' : /^(hklm|hkey_local_machine)\b/i.test(text) ? 'HKLM' : null);

function systemKind(name, args) {
  const lower = args.map((arg) => arg.toLowerCase().replace(/^\/\//, '/'));
  const [first = ''] = lower;
  if (lower.some((arg) => /^-(computername|cimsession)/.test(arg))) return null; // 다른 컴퓨터
  if (['npm', 'pnpm', 'yarn'].includes(name)) {
    const verb = lower.find((arg) => !/^(-g|--global|global)$/.test(arg)) ?? '';
    return Object.hasOwn(PACKAGE_VERB, verb) ? `${name} -g ${PACKAGE_VERB[verb]}` : null;
  }
  if (['winget', 'choco', 'scoop'].includes(name)) return /^(install|upgrade|update|uninstall)$/.test(first) ? `${name} ${first}` : null;
  if (name === 'msiexec') return /^[-/](i|package)$/.test(first) ? 'msiexec install' : /^[-/](x|uninstall)$/.test(first) ? 'msiexec uninstall' : null;
  if (name === 'reg') return first === 'add' && hiveOf(args[1] ?? '') ? `reg add ${hiveOf(args[1])}` : null;
  if (/^(set|new)-item(property)?$/.test(name)) {
    const hives = new Set(lower.filter((arg) => /^(hk\w+|registry):/.test(arg)).map(hiveOf));
    return hives.size === 1 && !hives.has(null) ? `${name} ${[...hives][0]}` : null;
  }
  if (name === 'setx') return lower.some((arg) => /^[-/][sup]$/.test(arg)) ? null : `setx${lower.some((arg) => /^[-/]m$/.test(arg)) ? ' /m' : ''}`;
  if (name === 'sc' || name === 'net') return /^(start|stop)$/.test(first) ? `${name} ${first}` : null;
  if (name === 'schtasks') return /^\/(create|change|run|end)$/.test(first) && !lower.some((arg) => /^\/[su]$/.test(arg)) ? `schtasks ${first}` : null;
  if (name === 'netsh') { const words = /^((?:[a-z0-9]+ )*?(?:add|set))( |$)/.exec(lower.join(' ')); return words ? `netsh ${words[1]}` : null; }
  return CMDLET_KINDS.test(name) ? name : null;
}

// 리눅스 서버: 패키지 설치와 서비스 켜고 끄기만. sudo 로 돌리는 나머지는 매번 묻는다
function linuxKind(name, args) {
  const [verb = '', ...rest] = args.filter((arg) => arg !== '-y');
  const known = /^(apt|apt-get|dnf|yum|snap)$/.test(name) ? /^(install|update|upgrade)$/ : name === 'systemctl' ? /^(start|stop|restart|reload)$/ : null;
  return known?.test(verb) && !rest.some((arg) => /^(-[^y-]|--(?!yes$|no-install-recommends$))/.test(arg)) ? `${name} ${verb}` : null;
}

// 받는 곳이나 접속하는 길을 명령 밖에서 바꾸는 변수
const REROUTES = /proxy|\bGH_|RSYNC_|CURL_HOME|WGETRC|DOCKER_/i;
const isDrive = (place) => /^[a-z]:[\\/]/i.test(place);
const isRemote = (place) => /^([\w.-]+@)?[\w.-]+:[^$`*?[\]{}]*$/.test(place) && !isDrive(place);

// '방법 주소' 또는 null. 주소가 하나로 분명할 때만 그것을 받는 곳으로 본다
function httpKind(name, args) {
  const { valued, targets, options } = httpParts(name, args);
  const windows = valued === HTTP_VALUED.powershell;
  const [target] = targets;
  if (options.some(([option, value]) => value === undefined && !(HTTP_KNOWN[name] ?? HTTP_KNOWN.powershell).test(option))) return null; // 모르는 옵션이 다음 것을 값으로 먹으면 주소를 잘못 읽는다
  if (targets.length !== 1 || !/^(https?:\/\/)?[\w.-]+(:\d+)?([/?][^\s$`{}[\]\\*#]*)?$/i.test(target) || /%(?![0-9a-f]{2})/i.test(target)) return null;
  if ((!windows && args.some((arg) => ELSEWHERE.test(arg))) || args.some((arg) => /^(-H)?\s*host\s*:/i.test(arg))) return null;
  const methods = new Set(options.flatMap(([arg, next = '']) => {
    if (windows) return WEB_METHOD.test(arg) ? [next.toUpperCase()] : [];
    const joined = name === 'curl' ? CURL_JOINED.exec(arg) : null;
    if (joined?.[1] === 'X') return [(joined[2] || next).toUpperCase()];
    if (/^(-X|--request|--method)$/.test(arg)) return [next.toUpperCase()];
    const attached = /^(?:-X|--request=|--method=)(.+)$/.exec(arg);
    return attached ? [attached[1].toUpperCase()] : [];
  }));
  const uploads = !windows && args.some((arg) => /^(-T|--upload-file)/.test(arg) || CURL_JOINED.exec(arg)?.[1] === 'T');
  const [method = uploads ? 'PUT' : 'POST'] = methods;
  const url = URL.parse(/^https?:/i.test(target) ? target : `http://${target}`);
  return url && methods.size < 2 && /^[A-Z]+$/.test(method) ? `${method} ${url.href}` : null;
}

// 외부로 보내는 명령은 받는 곳까지 넣는다. whole 은 앞에서 바꾼 변수까지 보려는 전체 명령
function sendKind(name, args, whole) {
  if (REROUTES.test(whole)) return null;
  if (HTTP.includes(name)) return httpKind(name, args);
  if (name === 'scp' || name === 'rsync') {
    const plain = name === 'scp' ? /^-[rpqCv]+$/ : /^(-[avzrltpgoDhPqc]+|--(progress|stats|partial|verbose|archive|compress|recursive|(exclude|include)=.*))$/;
    const from = args.filter((arg) => !plain.test(arg));
    const to = from.pop() ?? '';
    return from.length && isRemote(to) && from.every((arg) => !/^-|[$`]/.test(arg) && (isDrive(arg) || !arg.includes(':'))) ? `${name} ${to}` : null;
  }
  // 저쪽에서 돌릴 명령까지 글자 그대로 같아야 한다. 표준 입력으로 넘기는 글은 보이지 않으므로 뺀다
  if (name === 'ssh') return args.length > 1 && /^([\w.-]+@)?\w[\w.-]*$/.test(args[0]) && !/[$`<|]/.test(whole) ? `ssh ${JSON.stringify(args)}` : null;
  if (name === 'docker') return args.length === 2 && args[0] === 'push' && /^\w[\w./:@-]*$/.test(args[1]) ? `docker push ${args[1]}` : null;
  if (name === 'gh') {
    const [group = '', verb = ''] = args;
    const at = args.findIndex((arg) => /^(-R|--repo)(=|$)/.test(arg));
    const repo = at < 0 ? '' : args[at].split('=')[1] ?? args[at + 1] ?? '';
    // 앞의 옵션이 '-R' 을 값으로 먹거나, 뒤에 또 적은 것이나 주소가 저장소를 바꿀 수 있다
    const clear = (at === 2 || !args[at - 1]?.startsWith('-')) && !args.some((arg, index) => index !== at && /^(https?:|-R|--repo)/i.test(arg));
    if (!clear || !/^(pr|issue|release|run|workflow|label)$/.test(group) || !/^(?!delete)[a-z-]+$/.test(verb) || !/^[\w.-]+(\/[\w.-]+){1,2}$/.test(repo)) return null;
    const kind = `gh ${group} ${verb} ${repo.toLowerCase()}`;
    // -R 말고도 다른 저장소를 적는 것. 옮기기는 옮겨 갈 곳까지 같아야 하고, 나머지는 매번 묻는다
    if (/^(clone|develop)$/.test(verb)) return null;
    if (verb !== 'transfer') return kind;
    const [issue, to = '', ...more] = args.filter((arg, index) => index > 1 && index !== at && !(index === at + 1 && !args[at].includes('=')));
    return /^\d+$/.test(issue) && /^[\w.-]+(\/[\w.-]+){1,2}$/.test(to) && !more.length ? `${kind} → ${to.toLowerCase()}` : null;
  }
  return null;
}

const gitKind = (args) => { const { sub, rest } = gitCall(args); return sub === 'config' ? `git config ${has(rest, '--system') ? '--system' : '--global'}` : null; };

// 명령에 든 위험을 모두 찾는다. 앞의 것을 허용했어도 뒤의 것은 따로 판단해야 하므로 처음 것에서 멈추지 않는다.
// every 면 묻지 않고 두는 것(프로젝트 안 지우기, 작업 폴더를 바꾸는 git, 프로세스 끝내기, 내 PC 로 보내기)까지 찾는다
function scan(command, root, start, every, outer, whole = command) {
  const found = [];
  const add = (reason, more) => { if (reason) found.push(risk(reason, more)); };
  const stack = [];
  const vars = keepsTemp(command);
  const made = vars ? madeTemp(whole) : [];
  let cwd = start; // 어디인지 모르면 null
  // 임시 폴더로 옮기기 전의 폴더. cd 가 실패하거나 괄호 안에서만 옮겼으면 뒤의 명령은 여기서 돈다
  let before = start;
  const segments = flatten(command, 0, outer);
  for (const [index, { name, args, tokens, encoded, shell, root: sudo }] of segments.entries()) {
    const locate = (target, from) => (shell === 'bash' && made.includes(/^\$\{?(\w+)\}?\/?$/.exec(target)?.[1]) ? path.join(TEMPS[0], 'made-by-mktemp') : resolveShellPath(target, from, { shell, vars }));
    if (cwd === null || isInside(cwd, root) || !underTemp(cwd)) before = cwd;
    if (encoded) { add('내용을 볼 수 없게 부호화한 명령', { block: 'hidden' }); continue; }
    const hidden = hiddenRun(segments, index);
    if (hidden?.reason) { add(hidden.reason, { block: 'hidden' }); continue; }
    const piped = tokens.some((token) => programName(token) === 'xargs');
    if (!WIN) {
      const given = piped ? [...args, '$'] : args; // 앞 명령이 넘긴 것이 뒤에 붙는다
      add((sudo ? asRoot(name, given, tokens) : null) ?? linuxDanger(name, given, tokens, [cwd, before], root, locate), { kind: piped ? null : linuxKind(name, args) });
    }
    if (name === 'popd') { cwd = stack.pop() ?? null; continue; }
    if (['cd', 'set-location', 'sl', 'pushd', 'chdir'].includes(name)) {
      if (name === 'pushd') stack.push(cwd);
      const target = args.find((arg) => !arg.startsWith('-') && !/^\/d$/i.test(arg));
      cwd = target ? locate(target, cwd) : null;
      continue;
    }
    if (!every && (KILL.includes(name) || (HTTP.includes(name) && toLocal(name, args)))) continue;
    // npx·shx·wsl 이 대신 돌리는 명령과, echo 가 셸에 넘긴 글
    const inner = hidden ?? { text: carried(name, args, quoted), shell };
    if (inner.text) { found.push(...scan(piped ? `xargs ${inner.text}` : inner.text, root, cwd, every, inner.shell, whole)); continue; }
    if (!piped && looksOnly(name, args)) continue; // xargs 는 앞 명령이 넘긴 것을 뒤에 붙이므로 보기인지 모른다
    const kind = (make) => (piped ? null : make());
    if (name === 'git') add(gitRisk(args, cwd, root, every), { kind: kind(() => gitKind(args)) });
    add(hiddenCode(name, args), { block: 'hidden' });
    for (const text of ranBy(name, args, quoted)) found.push(...scan(text, root, cwd, every, 'bash', whole)); // "os.system('rm …')"
    if (name === 'find') for (const run of findRuns(args)) if (!DELETE.includes(programName(run[0]))) found.push(...scan(runText(run, './found'), root, cwd, every, shell, whole));
    // 'rsync --delete … host:/x' 의 받는 곳은 이 컴퓨터가 아니라, 지울 곳을 모르는 것이 아니다
    const given = (deletedBy(name, args) ?? deletedByNet(segments, index))?.filter((place) => name !== 'rsync' || !isRemote(place));
    const deleted = given && !given.length ? null : deleteDanger(name, args, [cwd, before], root, { every, piped, shell, locate, given });
    if (deleted) found.push(deleted);
    add(sendDanger(name, args, tokens), { kind: kind(() => sendKind(name, args, whole)) });
    add(systemDanger(name, args, segments[index + 1]), { kind: kind(() => systemKind(name, args)) });
  }
  return found;
}

// 실행 직전에 멈출 위험을 모두. [{ reason, block, kind }] 이고 block 이 있으면 묻지 않고 돌려보낸다. cwd 는 명령을 시작하는 폴더, shell 은 명령을 푸는 셸(bash, powershell)
export const risks = (command, root, cwd = root, shell = 'bash') => scan(command, root, cwd, false, shell);
// 그 가운데 처음 것의 이유 또는 null
export const danger = (command, root, cwd = root, shell = 'bash') => risks(command, root, cwd, shell)[0]?.reason ?? null;
// 묻지는 않아도 무언가를 바꾸므로 허브가 멋대로 다시 돌리면 안 되는 명령(검증)
export const hasEffect = (command, root) => scan(command, root, root, true)[0]?.reason ?? null;

const WRITERS = ['set-content', 'add-content', 'out-file', 'tee-object', 'sc', 'ac', 'tee', 'clear-content', 'sponge'];
const NET_WRITE = /(?:\[(?:System\.)?IO\.File\]::(?:AppendAll\w+|AppendText|CreateText|OpenWrite|Create)|\[(?:System\.)?IO\.StreamWriter\]::new|New-Object\s+(?:System\.)?IO\.StreamWriter)[\s(]*['"]?([^'",)]*)/gi;

// 셸로 파일 내용을 쓰는 명령이면 그 대상. 편집 도구를 쓰게 막는 데 쓴다(복사·이동·폴더 만들기는 막지 않음)
export function shellWrite(command) {
  if (/\bWriteAll(Text|Lines|Bytes)\s*\(/i.test(command)) return 'WriteAllText';
  const net = [...String(command).matchAll(NET_WRITE)].find((match) => !temporary(match[1]));
  if (net) return net[1] || net[0];
  let away = false; // 앞에서 임시 폴더로 옮겼으면 코드가 상대 경로로 쓰는 곳도 임시 폴더다
  const segments = flatten(command);
  for (const [index, { name, args, writes }] of segments.entries()) {
    const target = writes.find((item) => !temporary(item));
    if (target) return target;
    if (['cd', 'set-location', 'sl', 'pushd', 'chdir'].includes(name)) away = temporary(`${args.find((arg) => !arg.startsWith('-')) ?? ''}/`);
    const code = codeAt(segments, index);
    const written = code && writtenBy(code, { given: givenAt(segments, index), perl: name === 'perl', away });
    if (written) return `${name} 코드의 ${written}`;
    if (name === 'new-item' && powershellFlag(args, 'value') && !args.some((arg) => /^(symboliclink|junction|hardlink)$/i.test(arg)) && !args.some(temporary)) return args.find((arg) => !arg.startsWith('-')) ?? name;
    if (['cp', 'install'].includes(name) && args.includes('/dev/stdin') && !temporary(args.at(-1))) return args.at(-1);
    if (WRITERS.includes(name) && !(name === 'sc' && ['query', 'create', 'delete', 'config', 'stop', 'start'].includes(args[0]))) {
      const file = args.find((arg) => !arg.startsWith('-')) ?? name;
      if (!NULL_TARGET.test(file) && !temporary(file)) return file;
    }
    if (name === 'patch' || (name === 'git' && gitCall(args).sub === 'apply' && !has(args, '--check', '--stat', '--numstat', '--summary'))) return name === 'git' ? 'git apply' : name;
    // 'find src -exec sed -i …' 처럼 다른 명령이 대신 돌리기도 한다
    const [program, given] = name === 'find' ? [programName(args[args.findIndex((arg) => /^-(exec|ok)(dir)?$/.test(arg)) + 1]), args.slice(args.findIndex((arg) => /^-(exec|ok)(dir)?$/.test(arg)) + 2)] : [name, args];
    if ((program === 'sed' || program === 'perl') && given.some((arg) => /^-[a-z]*i/.test(arg) || arg.startsWith('--in-place'))) return args.at(-1);
    if (/^g?awk$/.test(name) && args.some((arg) => arg === 'inplace' || /\bprintf?\b[^;}|\n]*>\s*"(?!\/(tmp|dev)\/)/.test(arg))) return name;
    if (!(CODE.test(name) && code) && args.some((arg) => /\b(writeFile|appendFile)(Sync)?\s*\(/.test(arg))) return name;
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
const TEST_WORD = /^(-{0,2}(test|tests|runtests|lint|build|compile|typecheck|check)([:=].*)?|tsc|jest|vitest|mocha|pytest|eslint|msbuild)$/i;
// 'node cart.test.js' 나 'powershell -File RunUnityTests.ps1' 처럼 시험 파일을 바로 돌리는 것도 친다
const RUNNER = /^(node|deno|bun|tsx|ts-node|python3?|py|ruby|php|perl|sh|bash|pwsh|powershell)$/i;
const TEST_FILE = /(^|[\\/._-])(tests?|spec)([._-][^\\/]*)?$/i;
const TEST_SCRIPT = /[a-z](Tests?|Spec)(\.\w+)?$/;
const isTestFile = (arg) => TEST_FILE.test(arg) || TEST_SCRIPT.test(arg);
// 'ls test', 'git diff -- test' 처럼 보거나 옮기기만 하는 명령은 이름이 겹쳐도 시험이 아니다
export const isTestCommand = (command) => flatten(command).some((segment) => !LOOKS.includes(segment.name)
  && ([segment.name, ...segment.args].some((token) => TEST_WORD.test(token)) || (RUNNER.test(segment.name) && segment.args.some(isTestFile))));

// 파일 하나를 보여 주기만 하는 명령이면 그 파일. 같은 것을 다시 읽는지 볼 때 쓴다
export function readTarget(command, cwd) {
  const [segment, ...others] = flatten(command);
  if (others.length || !segment || segment.writes.length || !/^(type|cat|more|head|tail|sed|get-content|gc)$/.test(segment.name)) return null;
  if (segment.name === 'sed' && !segment.args.includes('-n')) return null;
  const files = segment.args.filter((arg) => !/^-/.test(arg)).map((arg) => path.resolve(cwd, arg)).filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  return files.length === 1 ? files[0] : null;
}
