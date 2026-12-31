// 명령 글을 구간으로 나누고, 감싼 셸(bash -c, cmd /c, powershell)까지 펼친다. 다른 규칙은 모두 여기서 나눈 [이름, 인자] 를 본다.
import nodePath from 'node:path';
import { CLOSE, OPEN, takeDocuments } from '../embedded.js';
import { isBlind } from '../hidden.js';

// 같은 글도 리눅스에서는 뜻이 다르다: \ 는 경로가 아니라 다음 글자를 그대로 쓰라는 표시고, /x 는 드라이브가 아니다
export const WIN = process.platform === 'win32';
export const path = WIN ? nodePath.win32 : nodePath.posix;
const MAX_DEPTH = 4;
export const NULL_TARGET = /^(\/dev\/(null|stdout|stderr)|\$null|nul|&\d|con)$/i;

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

// ── 인자 보기 ──
export const has = (args, ...names) => args.some((arg) => names.includes(arg));
export const shortHas = (args, letter) => args.some((arg) => /^-[a-zA-Z]{1,5}$/.test(arg) && arg.slice(1).toLowerCase().includes(letter));
export const powershellFlag = (args, name) => args.some((arg) => /^-[a-z]+$/i.test(arg) && name.startsWith(arg.slice(1).toLowerCase()));
