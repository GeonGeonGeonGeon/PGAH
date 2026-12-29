// 허브가 띄운 AI 가 기기 등록 명령(scripts/pair.js)을 부르는지 알아본다. hook.js 가 묻지 않고 막는 데 쓴다.
// pair.js 도 환경변수로 스스로 거절하지만, 그 변수를 지우고 부르면 지나간다. 읽기·검색·문법 검사는 막지 않는다.
// 명령에 적힌 것만 본다. 이름을 이어 붙인 코드나, 따로 저장해 둔 스크립트 안에서 부르는 것은 보지 못한다.
import fs from 'node:fs';
import path from 'node:path';
import { flatten, gitCall, programName, quoted } from './commands.js';
import { codeAt } from './embedded.js';
import { CODE } from './hidden.js';

const WIN = process.platform === 'win32';
// 이 파일을 적어도 되는 프로그램. 여기 없으면 돌리거나 베끼는 것으로 본다
const LOOKS = new Set(('cat tac type bat less more head tail nl wc sort uniq cut column od xxd sed awk grep egrep rg findstr select-string sls get-content gc ls dir get-childitem gci get-item gi '
  + 'stat file diff cmp tree du find fd realpath readlink basename dirname md5sum sha1sum sha256sum get-filehash test-path resolve-path test [ [[ echo printf write-output write-host git gh rm del remove-item touch chmod '
  + 'eslint prettier tsc while done').split(' '));
const SHELL = /^((ba|z|da)?sh|cmd|powershell|pwsh)$/;
const MOVE = /^(cd|chdir|pushd|set-location|push-location|sl)$/;
const LOOP = /^(for|foreach|select)$/;
// 보기만 하는 스크립트. 'node …/eslint.js scripts/pair.js', 'node scripts/scan.js …'
const CHECKER = /(^|[\\/])(eslint|prettier|tsc|scan)(\.\w+)?$/;
// 돌리기 전에 먼저 불러오게 하는 옵션. 코드나 --check 와 함께 있어도 돈다
const PRELOAD = /^(-r|--require|--import|--(experimental-)?loader)(=|$)/;
// 코드 안에서 불러오거나 프로그램을 띄우는 것
const LOADS = /\b(import|require|from)\s*\(?\s*['"`][^'"`]*pair(\.js)?['"`]|\b(spawn|exec|fork|system|popen|subprocess|Worker|createRequire)\w*|\bimport\s*\(/i;
const VARIABLE = /\$(?:env:)?\{?(\w+)\}?|%(\w+)%/gi;

const sameName = (file) => (WIN ? file.toLowerCase() : file);
const real = (file) => { try { return fs.realpathSync.native(file); } catch { return file; } };
const drive = (text) => (WIN ? text.replace(/^\/([a-z])(?=\/|$)/i, '$1:/').replace(/^\/(?=[a-z]:\/)/i, '') : text);
const programOf = ({ name, args }) => (['npx', 'pnpx', 'bunx'].includes(name) ? programName(args.find((arg) => !arg.startsWith('-')) ?? name) : name);

// 훅은 사본으로 돈다. 사본의 package.json 에 원래 허브 폴더(hub)가 적혀 있다(copies.js)
function hubFolder() {
  const own = path.join(import.meta.dirname, '..', '..');
  return JSON.parse(fs.readFileSync(path.join(own, 'package.json'), 'utf8')).hub ?? own;
}

// 앞에서 담아 둔 변수의 값을 넣은 글들
function expand(token, vars) {
  let texts = [token];
  for (const [whole, a, b] of token.matchAll(VARIABLE)) {
    const values = vars.get((a ?? b).toLowerCase());
    if (values) texts = texts.flatMap((text) => values.map((value) => text.replace(whole, () => value))).slice(0, 50);
  }
  return texts;
}

// 담아 둔 값을 넣은 인자 목록들. 작은따옴표 안의 $e 는 변수가 아니므로 적힌 그대로인 것도 남긴다. "${f#a/}" 처럼 다듬는 것은 풀지 않는다
function variants(args, vars) {
  const filled = args.map((arg) => (/\$\{\w+[^\w}]/.test(arg) ? [arg] : expand(arg, vars)));
  const most = Math.max(0, ...filled.map((values) => values.length));
  return [args, ...Array.from({ length: most }, (_, at) => filled.map((values) => values[Math.min(at, values.length - 1)]))];
}

// 'F=a', 'export F=a', '$f = a', 'for f in a b'
function keep({ name, args, tokens }, vars) {
  const put = (id, values) => vars.set(id.toLowerCase(), values.flatMap((value) => expand(value, vars)));
  if (LOOP.test(name) && args[1] === 'in') return put(args[0], args.slice(2));
  if (/^\$\w+$/.test(tokens[0] ?? '') && tokens[1] === 'in') return put(tokens[0].slice(1), tokens.slice(2)); // PowerShell 의 'foreach ($f in a, b)'
  const [, own, first] = tokens.join(' ').match(/^\$(?:env:)?(\w+)\s*=\s*(.*)$/is) ?? [];
  if (own) return put(own, [first]);
  for (const token of tokens) {
    const [, id, value] = token.match(/^(\w+)=(.*)$/s) ?? [];
    if (id) put(id, [value]);
  }
}

// 이 글이 기기 등록 명령을 가리키는지. places 는 지금 있을 수 있는 폴더들, glob 은 '*' 를 풀어 볼지
function names(text, places, hub, glob = false) {
  const target = path.join(hub, 'scripts', 'pair.js');
  const same = (file) => [target, target.slice(0, -3)].some((one) => sameName(one) === sameName(path.normalize(file))) || sameName(real(file)) === sameName(real(target));
  const inHub = (place) => { const left = path.relative(real(hub), real(place)); return !left.startsWith('..') && !path.isAbsolute(left); };
  // 통째로, = 뒤, 빈칸·따옴표·쉼표로 나눈 조각
  return [text, text.slice(text.indexOf('=') + 1), ...text.split(/[\s'"`(),;=<>]+/)].some((piece) => {
    const file = drive(piece.replace(/\\/g, '/').replace(/^file:\/\/(?=\/)/i, ''));
    if (glob && /[*?[{]/.test(file.replace(/\$\{/g, ''))) return places.some((place) => path.matchesGlob(sameName(target), sameName(path.resolve(place, file))));
    if (!/(^|[/}])pair(\.js)?$/i.test(file)) return false;
    // 어디인지 모르는 폴더('$X/pair.js')와 괄호에서 나뉜 것('$(pwd)/scripts/pair.js')
    if (/[$%~]/.test(file) || /^\/(scripts\/+)?pair(\.js)?$/i.test(file)) return /(^|\/)scripts\/+pair(\.js)?$/i.test(file) || places.some(inHub);
    return places.some((place) => same(path.resolve(place, file)));
  });
}

function looksOnly(segment, code) {
  const name = programOf(segment);
  if (CODE.test(name)) return code ? !LOADS.test(code) : segment.args.some((arg) => /^(--check|-c)$/.test(arg)) || CHECKER.test(segment.args.find((arg) => !arg.startsWith('-')) ?? '');
  if (SHELL.test(name)) return segment.args[0] === '-n';
  if (name.startsWith('[') && name.includes('::')) return !/start|invoke|create|copy|move/.test(name);
  return LOOKS.has(name) || LOOP.test(name);
}

// ── 보기만 하는 프로그램이 다른 명령을 대신 돌리는 꼴 ── awk 의 system(), sed 의 e, git 의 별칭과 bisect run, 'rg --pre' 등
// 옵션이나 설정에 적은 명령도 보기만 하면 둔다(core.pager=cat). 아래는 그 자리에 자주 오지만 돌릴 것이 없는 값이다
const IDLE = /^(|true|false|on|off|auto|never|always|\d+|:|read|sleep|delta)$/;
// 명령을 값으로 받는 환경변수와, 옵션을 통째로 받는 환경변수
const RUN_ENV = /^(git_(pager|editor|sequence_editor|external_diff|ssh|ssh_command|askpass|proxy_command)|(gh_|bat_)?pager|(gh_)?(editor|browser)|visual|less(open|close))$/;
const TEXT_ENV = /^(git_config_(parameters|value_\d+)|less|more|node_options)$/;
// 명령을 값으로 받는 git 설정
const RUN_CONFIG = /^pager\.|\.(pager|editor|external|fsmonitor|askpass|gitproxy|(\w*command)|cmd|textconv|driver|clean|smudge|process|difffilter|helper|program|browser|path|uploadpack|receivepack)$/i;

// 옵션의 값들. option 의 첫 괄호가 붙여 쓴 값이고, 없으면 다음 인자다. '--' 뒤는 옵션이 아니다
function valuesOf(args, option) {
  const end = args.indexOf('--');
  return (end < 0 ? args : args.slice(0, end)).flatMap((arg, at) => { const found = option.exec(arg); return found ? [found[1] ?? args[at + 1] ?? ''] : []; });
}

const onlyLooks = (text) => flatten(text).every((segment) => IDLE.test(segment.name) || (looksOnly(segment, '') && !launches(segment)));

// awk 프로그램이 명령을 돌리는가: system(…), '… | "명령"', '"명령" | getline', 이름으로 함수 부르기(@f). 문자열과 정규식 안의 글은 뺀다
function awkRuns(code) {
  let before = ''; // 바로 앞의 낱말이나 기호. / 가 나누기인지 정규식을 여는지 가른다
  for (let i = 0; i < code.length; i += 1) {
    const rest = code.slice(i);
    if (/^\s/.test(rest)) continue;
    const word = /^\w+/.exec(rest)?.[0];
    if (/^(system\s*\(|@\s*\w+\s*[("]|\|(?!\|))/.test(rest)) return true;
    const divides = /^(\w+|[)\]"$]|\+\+|--)$/.test(before) && !/^(print|printf|return|in|else|do|case|getline)$/.test(before);
    const text = /^"(\\[\s\S]|[^"\\])*"/.exec(rest)?.[0] ?? /^#.*/.exec(rest)?.[0] ?? (divides ? undefined : /^\/(\\.|\[\^?\]?[^\]\n]*\]|[^/\\\n[])*\//.exec(rest)?.[0]);
    const taken = word ?? text ?? /^(\|\||\+\+|--)/.exec(rest)?.[0] ?? rest[0];
    if (rest[0] !== '#') before = text ? '"' : taken;
    i += taken.length - 1;
  }
  return false;
}

// sed 스크립트에 명령을 돌리는 것(e 명령, s 의 e 표시)이 있는가. 풀지 못한 글은 기기 등록 명령이 적혀 있을 때만 그렇다고 본다
function sedRuns(script) {
  const text = script.replace(/\$\{[^}]*\}|\$\([^)]*\)/g, '1'); // 셸이 채울 자리. 거의 줄 번호다
  let at = 0;
  const take = (pattern) => { const found = pattern.exec(text.slice(at))?.[0] ?? ''; at += found.length; return found; };
  const until = (mark) => { for (; at < text.length; at += 1) { if (text[at] === '\\') at += 1; else if (text[at] === mark) { at += 1; return true; } } return false; };
  const unknown = () => /pair/i.test(script);
  for (;;) {
    for (;;) { // 묶음과 줄 고르기: 12, $, /글/, \%글%, 1~2, 앞뒤를 잇는 , 와 !
      if (take(/^[\s;{}\d$,~+!]+/)) continue;
      const mark = take(/^(\/|\\[^\n])/);
      if (!mark) break;
      if (!until(mark.at(-1))) return unknown();
      take(/^[IM]+/);
    }
    if (at >= text.length) return false;
    const command = text[at];
    at += 1;
    if (command === 's' || command === 'y') {
      const mark = text[at];
      at += 1;
      if (!until(mark) || !until(mark)) return unknown();
      if (command === 's' && take(/^[\dgpiImMe]+/).includes('e')) return true;
      if (text[at] === 'w') take(/^.*/);
    } else if (command === 'e') {
      if (!/^[\s,\d$~+]*[pdq=]$/.test(take(/^.*/).trim())) return true; // '1,$e p' 의 $e 는 셸 변수다
    } else if (/[aic]/.test(command)) take(/^(\\[\s\S]|[^\\\n])*/);
    else if (/[rRwW#]/.test(command)) take(/^.*/);
    else if (/[btT:]/.test(command)) take(/^[^;\n}]*/);
    else if (!/[dDgGhHnNpPxzF=qQlL]/.test(command)) return unknown();
  }
}

// 표준 입력으로 받은 스크립트는 무엇인지 모르므로 돌리는 것으로 본다
const fed = (args, option) => valuesOf(args, option).some((from) => /^(-|\/dev\/stdin)$/.test(from));

function sedLaunches(args) {
  const file = /^(?:-[nrEsuz]*f|--fi[a-z]*=?)([\s\S]+)?$/;
  const scripts = valuesOf(args, /^(?:-[nrEsuz]*e|--ex[a-z]*=?)([\s\S]+)?$/);
  if (!scripts.length && !valuesOf(args, file).length) scripts.push(args.find((arg) => !arg.startsWith('-')) ?? '');
  return fed(args, file) || scripts.some(sedRuns);
}

function configRuns(key, value) {
  if (/^alias\./i.test(key)) return !onlyLooks(value.startsWith('!') ? value.slice(1) : `git ${value}`);
  return RUN_CONFIG.test(key) ? !onlyLooks(value.replace(/^!/, '')) : value.startsWith('!') || /pair(\.js)?\b/i.test(value);
}

function gitLaunches(args) {
  const { sub, rest, global } = gitCall(args);
  const setting = (text) => text.includes('=') && configRuns(text.slice(0, text.indexOf('=')), text.slice(text.indexOf('=') + 1));
  const runs = (option) => valuesOf(rest, option).some((text) => !onlyLooks(text));
  if (global.some((arg) => arg.startsWith('--config-env')) || valuesOf(global, /^-c$/).some(setting) || rest.some((arg) => arg.startsWith('ext::'))) return true;
  const at = rest.findIndex((arg) => (sub === 'config' ? /^[\w-]+\../.test(arg) : arg === 'foreach'));
  if (sub === 'config') return at >= 0 && configRuns(rest[at], rest[at + 1] ?? '');
  if (sub === 'submodule') return at >= 0 && !onlyLooks(quoted(rest.slice(at + 1).filter((arg) => !/^--(recursive|quiet)$/.test(arg))));
  if (sub === 'bisect') return rest[0] === 'run' && !onlyLooks(quoted(rest.slice(1)));
  if (sub === 'rebase') return runs(/^(?:-x|--exe?c?(?:=|$))([\s\S]+)?$/);
  if (sub === 'difftool') return runs(/^(?:-x|--ext\w*(?:=|$))([\s\S]+)?$/);
  if (sub === 'grep') return runs(/^(?:-[a-zA-Z]*?O|--op[a-z-]*=?)([\s\S]*)$/); // 값은 붙여서만 적는다
  if (sub === 'clone' && (valuesOf(rest, /^(?:-c|--config(?:=|$))([\s\S]+)?$/).some(setting) || runs(/^-u([\s\S]+)?$/))) return true;
  return sub === 'filter-branch' || runs(/^--(?:upload-pack|receive-pack|exec|[a-z]+-cmd)(?:=([\s\S]*))?$/);
}

function findLaunches(args, option) {
  return args.some((arg, at) => {
    if (!option.test(arg)) return false;
    const own = [...(arg.includes('=') ? [arg.slice(arg.indexOf('=') + 1)] : []), ...args.slice(at + 1)];
    const end = own.findIndex((one) => one === ';' || one === '+');
    const tokens = end < 0 ? own : own.slice(0, end);
    const inner = { name: programName(tokens[0]), args: tokens.slice(1), tokens };
    return !LOOKS.has(inner.name) || launches(inner);
  });
}

// 이 프로그램이 다른 명령을 돌리게 적혀 있는가. env 는 앞에서 정한 환경변수
function launches({ name, args, tokens }, env = envOf({ name, tokens })) {
  const program = programOf({ name, args });
  const runs = (option) => valuesOf(args, option).some((text) => !onlyLooks(text));
  if (program === 'awk') return fed(args, /^(?:-f|--file=?)([\s\S]+)?$/) || args.some((arg, at) => !/^(-[Fv]|--(field|assign))/.test(arg) && !/^(-[Fv]|--(field-separator|assign))$/.test(args[at - 1] ?? '') && awkRuns(arg));
  if (program === 'sed') return sedLaunches(args);
  if (program === 'while') return !onlyLooks(quoted(args));
  if (program === 'find') return findLaunches(args, /^-(exec|ok)(dir)?$/);
  if (program === 'fd') return findLaunches(args, /^(-[a-zA-Z]*[xX]|--exec(-batch)?)(=|$)/);
  if (program === 'sort') return runs(/^--co[a-z-]*(?:=([\s\S]*))?$/);
  if (program === 'rg') return runs(/^--(?:pre|hostname-bin)(?:=([\s\S]*))?$/);
  if (program === 'gh' && args[0] === 'alias' && /^(set|import)$/.test(args[1] ?? '')) return true;
  if (program === 'git' && gitLaunches(args)) return true;
  if (/^(less|more|bat)$/.test(program) && (args.some((arg) => /^\+[^/?]*[!|#]|^--lesskey-c/.test(arg)) || runs(/^--pager(?:=([\s\S]*))?$/))) return true;
  // 설정과 확장으로 적은 파일은 불러와 돌린다. prettier 의 -c 는 --check 다
  const checker = CODE.test(name) ? CHECKER.exec(args.find((arg) => !arg.startsWith('-')) ?? '')?.[2] : program;
  const loaded = { prettier: /^--(?:config|plugin)(?:=([\s\S]*))?$/, eslint: /^(?:-[cf]|--(?:config|format|parser|plugin|rulesdir))(?:=([\s\S]*))?$/ }[checker];
  if (loaded) return valuesOf(args, loaded).some((text) => /pair(\.js)?$/i.test(text));
  return /^(git|gh|less|more|bat)$/.test(program) && [...env].some(([id, value]) => (RUN_ENV.test(id) && !onlyLooks(value.replace(/^\|?-?/, '')))
    || (TEXT_ENV.test(id) && value.includes('!')) || (id.startsWith('git_config_key_') && configRuns(value, env.get(id.replace('key', 'value')) ?? '')));
}

// 이 구간이 정하는 환경변수: 'A=b 명령', 'env A=b 명령', 'export A=b', '$env:A = b'. 프로그램에 넘긴 인자는 아니다
function envOf({ name, tokens }) {
  const [, own, given] = /^\$env:(\w+)\s*=\s*(.*)$/is.exec(tokens.join(' ')) ?? [];
  if (own) return new Map([[own.toLowerCase(), given]]);
  const all = !name || /^(export|declare|typeset|set)$/.test(name);
  const before = all ? tokens : tokens.slice(0, Math.max(0, tokens.findIndex((token) => programName(token) === name)));
  return new Map(before.flatMap((token) => { const [, id, value] = /^(\w+)=([\s\S]*)$/.exec(token) ?? []; return id ? [[id.toLowerCase(), value]] : []; }));
}

// 다른 글에 붙어 names 가 나누지 못하는 이름을 앞을 하나씩 떼며 꺼낸다: 's|^|node scripts/pair.js|e', '!scripts/pair.js'
function written(text) {
  return [...text.replace(/\\\//g, '/').matchAll(/[\w.$~{}:\\/-]*pair(\.js)?(?![\w.-])/gi)].flatMap(([found]) => { const parts = found.split(/[\\/]+/); return parts.map((_, at) => parts.slice(at).join('/')); });
}

// 대신 돌리는 글이 기기 등록 명령을 부르는가. 그 안에서 옮겨 간 폴더('cd scripts; node pair.js')도 본다
function passes(text, places, hub) {
  const moved = [...text.matchAll(/\b(?:cd|pushd)\s+["']?([^\s"';&|)]+)/g)].flatMap(([, to]) => places.map((place) => path.resolve(place, drive(to))));
  return written(text).some((piece) => names(piece, [...places, ...moved], hub));
}

// ── 넘겨받은 글을 명령으로 돌리는 프로그램 ── 'make -f -' 에 heredoc 으로 적은 규칙, 'ssh 서버', 'at now' 등
const MAKE = /^([gbn]|mingw32-)?make$/;
const TAKES = /^(ssh|at|batch|crontab|parallel|busybox|docker|podman|wsl|script|tclsh|expect|just|(k|c|tc|a|fi)sh)$/;
// 줄 앞에 적은 것만 셸로 넘기는 것. ':!명령', '\! 명령', '.shell 명령'
const ESCAPES = /^(ed|ex|vim?|nvim|gdb|sqlite3|psql|mysql|s?ftp)$/;
const ESCAPED = /^\s*(?:[:\d.,$%]*(?:r|w)?\s*!|\\!|\.(?:shell|system)\s|shell\s)(.*)$/gm;

// 이 구간이 heredoc·파이프·<(…) 로 받는 글
function givenTo(segments, index) {
  const from = [];
  for (let at = index - 1; segments[at]?.op === '|'; at -= 1) from.push(segments[at]);
  if (segments[index].tokens.at(-1)?.endsWith('<') && segments[index + 1]) from.push(segments[index + 1]);
  const said = from.map(({ name, args, tokens }) => (/^(echo|printf|write-output)$/.test(name) ? args.join(' ').replace(/\\n/g, '\n').replace(/\\t/g, '\t') : /\s/.test(tokens[0] ?? '') ? tokens.join(' ') : ''));
  return [...segments[index].docs, ...from.flatMap(({ docs }) => docs), ...said].filter(Boolean);
}

// makefile 이 돌리는 명령들을 셸의 글로 옮긴다. 변수와 $(shell …), $< 같은 자동 변수도 푼다
function recipes(text) {
  const lines = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/).filter((line) => !/^\s*#/.test(line));
  const values = new Map();
  const auto = { '@': '', '<': '' };
  const fill = (line, depth = 0) => line.replace(/\$\$|\$[({]shell\s|\$[({]([\w.-]+)[)}]|\$([@<^+?])/g, (whole, id, sign) => {
    if (whole === '$$') return '$';
    if (sign) return auto[sign] ?? auto['<'];
    if (!id) return '$(';
    return values.has(id) && depth < 5 ? fill(values.get(id), depth + 1) : `\${${id}}`;
  });
  const commands = [];
  for (const line of lines) {
    const [, id, sign, value] = /^ *(?:(?:export|override) +)*([\w.-]+)\s*([:?+!]*=)\s*(.*)$/.exec(line) ?? [];
    if (!id) { commands.push(line); continue; }
    values.set(id, sign === '+=' ? `${values.get(id) ?? ''} ${value}` : value);
    if (sign === '!=') commands.push(value);
  }
  const shells = [...values.values(), ...commands].flatMap((line) => [...line.matchAll(/\$[({]shell\s+([^)}]*)/g)].map(([, inner]) => fill(inner)));
  const rules = commands.flatMap((line) => {
    const [, target, needs, own] = /^([^\s:=][^:=]*)::?(?!=)([^;]*)(?:;(.*))?$/.exec(line) ?? [];
    if (target) { auto['@'] = target.trim(); auto['<'] = fill(needs).trim(); }
    // $(NODE) 처럼 모르는 변수로 시작하면 이름만 남겨 프로그램으로 본다
    return target && !own ? [] : fill(own ?? line).replace(/^[\s@+>-]+/, '').replace(/^\$\{(\w+)\}/, '$1');
  });
  return [...rules, ...shells].join('\n');
}

// 받은 글에서 셸이 돌리게 될 명령들. 그런 프로그램이 아니면 없다
function handedCommands(segments, index, vars) {
  const { name, args } = segments[index];
  if (!MAKE.test(name) && !TAKES.test(name) && !ESCAPES.test(name)) return [];
  const texts = givenTo(segments, index).flatMap((text) => [text, ...expand(text, vars)]);
  if (MAKE.test(name)) return texts.map(recipes);
  if (ESCAPES.test(name)) return texts.map((text) => [...text.matchAll(ESCAPED)].map(([, inner]) => inner).join('\n'));
  if (name !== 'parallel') return texts;
  // 'parallel node' 는 받은 줄을 하나씩 뒤에 붙여 돌린다
  const own = args.slice(Math.max(0, args.findIndex((arg) => !arg.startsWith('-'))));
  return texts.map((text) => text.split('\n').map((line) => (args.length ? `${quoted(own)} ${line}` : line)).join('\n'));
}

// cwd 는 명령을 시작하는 폴더, shell 은 명령을 푸는 셸
export function runsPairing(command, cwd, shell = 'bash', hub = hubFolder()) {
  const segments = flatten(command, 0, shell);
  // bash 의 `…` 도 $(…) 처럼 푼다. 작은따옴표나 heredoc 안의 것은 글이다
  if (shell === 'bash') {
    const words = segments.map(({ tokens }) => tokens.join(' ')).join(' ');
    for (const [, inner] of command.replace(/'[^']*'/g, ' ').matchAll(/`([^`]+)`/g)) if (words.includes(`\`${inner.split(/\s+/)[0]}`) && runsPairing(inner, cwd, shell, hub)) return true;
  }
  const vars = new Map();
  const env = new Map();
  const places = [cwd];
  let handed = false; // 앞 명령이 이름이나 내용을 넘겼는가
  let last = []; // 다음 명령에서 $_ 가 될 것. bash 는 앞 명령의 마지막 인자, PowerShell 은 파이프로 넘긴 것
  for (const [index, segment] of segments.entries()) {
    const { name } = segment;
    const power = segment.shell === 'powershell';
    if (last.length) vars.set('_', last);
    // '$_.FullName' 도 넘어온 파일이다
    const tokens = power ? segment.tokens.map((token) => token.replace(/\$(_|PSItem)\b(\.(Full)?(Name|Path)\b)?/gi, '$$_')) : segment.tokens;
    const said = tokens.flatMap((token) => expand(token, vars));
    if (!power && name) last = expand(tokens.at(-1), vars);
    if (power && segment.op === '|') last = [...last, ...said.map((text) => (/^pair(\.js)?$/i.test(text) ? `scripts/${text}` : text))].slice(-50);
    const spoken = (glob) => said.some((text) => names(text, places, hub, glob));
    if (MOVE.test(name)) {
      const to = said.slice(1).findLast((arg) => !arg.startsWith('-') && !/^\/d$/i.test(arg)) ?? '$';
      // 어디인지 모르면 허브 폴더일 수 있다고 본다. 옮기지 못했을 수도 있어 앞의 폴더도 남긴다
      places.push(...(/[$%~]/.test(to) ? [hub, path.join(hub, 'scripts')] : places.map((place) => path.resolve(place, drive(to)))));
      continue;
    }
    // 'env -S "node …"' 는 글 하나로 받은 명령이다
    const split = tokens.findIndex((token) => /^(-\w*S|--split-string)/.test(token));
    if (split > 0 && tokens.slice(0, split).some((token) => programName(token) === 'env')) {
      const inner = [tokens[split].replace(/^(-\w*S|--split-string=?)/, ''), ...tokens.slice(split + 1)].join(' ');
      if (places.some((place) => runsPairing(inner, place, shell, hub))) return true;
    }
    keep(segment, vars);
    for (const [id, value] of envOf(segment)) {
      env.set(id, value);
      if ((RUN_ENV.test(id) && places.some((place) => runsPairing(value, place, 'bash', hub))) || (TEXT_ENV.test(id) && passes(value, places, hub))) return true;
    }
    // 변수에 담거나 글만 적은 것. PowerShell 의 '$x = node …' 와 '$p.Start(…)' 는 돌리는 것이다
    if (!name || tokens[0].startsWith('$')) {
      const text = tokens.join(' ');
      // bash 는 '$_' 나 '$N scripts/pair.js' 처럼 변수에 담긴 것을 명령으로 돌린다
      if (name && !power && variants(tokens, vars).map((all) => all.join(' ')).some((filled) => filled !== text && places.some((place) => runsPairing(filled, place, shell, hub)))) return true;
      if (spoken()&& (/^\$.*(start|invoke|create)\w*\(/i.test(text) || /^\$[\w:]+\s*=\s*(&\s*)?\S*(node|bun|deno)(\.exe)?['"]?\s/i.test(text))) return true;
      handed = segment.op === '|' && spoken();
      continue;
    }
    if (CODE.test(name) && said.some((text, at) => (PRELOAD.test(text) || PRELOAD.test(said[at - 1] ?? '')) && names(text, places, hub))) return true;
    const piped = tokens.some((token) => programName(token) === 'xargs');
    const code = piped ? '' : codeAt(segments, index);
    const inside = MAKE.test(name) ? valuesOf(segment.args, /^(?:-C|--directory(?:=|$))([\s\S]+)?$/).flatMap((to) => places.map((place) => path.resolve(place, drive(to)))) : []; // 'make -C 폴더'
    if (handedCommands(segments, index, vars).some((text) => [...places, ...inside].some((place) => runsPairing(text, place, 'bash', hub)))) return true;
    const launching = variants(segment.args, vars).some((args) => launches({ ...segment, args }, env));
    const runner = CODE.test(programOf(segment)) || SHELL.test(name) || piped || launching;
    const searched = /^(find|fd)$/.test(name) && tokens.some((token) => /^pair(\.js)?$/i.test(token));
    const uses = searched || (handed && runner) || spoken(runner) || (code && expand(code, vars).some((text) => names(text, places, hub)))
      || (launching && [...said, ...segment.docs].some((text) => passes(text, places, hub)))
      || (name === 'git' && said.some((text) => names(text.replace(/^[^:\s]*:/, ''), places, hub))); // 'HEAD:scripts/pair.js'
    // 'cat $(pwd)/scripts/pair.js', 'diff <(…) scripts/pair.js', '[IO.File]::ReadAllText(…)' 는 괄호에서 나뉜다. 앞의 프로그램으로 판단한다
    const before = tokens.length === 1 && segments.slice(0, index).findLast((item) => /[$<]$/.test(item.tokens.at(-1) ?? '') || /^\[.*::/.test(item.tokens[0] ?? ''));
    if (uses && (launching || !looksOnly(before || segment, before ? '' : code))) return true;
    handed = segment.op === '|' && (uses || handed);
  }
  return false;
}
