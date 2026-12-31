// 내용을 숨긴 명령과, 다른 도구를 거쳐 밖을 바꾸는 명령 알아보기. commands.js 의 danger 가 쓴다.
// 넓히면 평소 명령까지 묻게 되므로, 모르는 것은 지나가게 두고 아는 꼴만 적는다.
import os from 'node:os';

const SHELL = /^(ba|z|da)?sh$/;
const POWERSHELL = /^(powershell|pwsh)$/;
const EXPRESSION = /^(iex|invoke-expression)$/;
export const CODE = /^(node|deno|bun|python\d*(\.\d+)?|py|ruby|perl|php)$/;
// 받아 온 것이나 부호를 푼 것을 내놓는 프로그램
const SOURCE = /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|downloaddata|base64|base32|frombase64string|xxd|openssl|certutil|uudecode|gunzip|zcat)\b/i;
// 그 출력을 셸에 넣으라고 만든 것과, 프로젝트 파일을 옮겨 적기만 하는 것
const READY = /^(ssh-agent|dircolors|brew|fnm|rbenv|pyenv|nodenv|direnv|conda|mamba|micromamba|mise|asdf|starship|zoxide|opam|minikube|kubectl|cat|grep|egrep|sed|head|tail|sort)$/;

const firstWords = (text) => text.split(/&&|\|\||[|;\n]/).map((part) => part.trim().split(/\s+/)[0]).filter(Boolean);
const isReady = (names) => names.length > 0 && names.every((name) => READY.test(name));

// from 부터 | 로 이어진 프로그램들
function onward(segments, from) {
  const names = [];
  for (let i = from; segments[i]; i += 1) { names.push(segments[i].name ?? segments[i].tokens[0] ?? ''); if (segments[i].op !== '|') break; }
  return names;
}

// 'bash -c "$(curl …)"', 'eval "$X"', 'iex $x' 처럼 돌릴 글이 명령에 적혀 있지 않은가. rest 는 뒤의 구간들('eval $(…)' 은 괄호에서 나뉜다)
export function isBlind(name, text, rest) {
  const inner = text.trim();
  if (/^(\$\{?[\w:@*]+\}?|\{\}|%)$/.test(inner)) return true;
  if (inner === '$') return !isReady(onward(rest, 0));
  const whole = /^(?:\$\(([^]*)\)|`([^]*)`)$/.exec(inner);
  if (whole) return !isReady(firstWords(whole[1] ?? whole[2]));
  return (EXPRESSION.test(name) || name === 'eval') && /\$\(|`|<\(/.test(inner) && SOURCE.test(inner);
}

// 넘겨받은 글을 명령으로 돌리는가
function runsInput({ name, args }) {
  if (SHELL.test(name)) return !args.includes('-n') && (args.includes('-s') || args.every((arg, index) => /^[-+]|^\/dev\/stdin$/.test(arg) || /^[-+]\w*o$/.test(args[index - 1] ?? '')));
  if (name === 'cmd') return !args.some((arg) => /^\/{1,2}[ck]$/i.test(arg));
  if (POWERSHELL.test(name)) return args.at(-1) === '-' || args.every((arg, index) => arg.startsWith('-') || /^-(ex|ep|v|w|o|i)/i.test(args[index - 1] ?? ''));
  return ['source', '.'].includes(name) && args[0] === '/dev/stdin';
}

const HIDDEN = '내용을 미리 볼 수 없는 명령을 실행';

// 이 구간이 명령에 적혀 있지 않은 것을 돌리면 { reason }, 앞의 echo 가 셸에 넘긴 글이 다 보이면 { text, shell }. 아니면 null
export function hiddenRun(segments, index) {
  const own = segments[index];
  const { name, args, tokens } = own;
  if (own.blind || tokens.some((token) => /\[scriptblock\]::create$|\.(invokescript|newscriptblock)$/i.test(token))) return { reason: HIDDEN };
  if (EXPRESSION.test(name) && !args.length) return { reason: HIDDEN }; // 'iwr … | iex', 'iex (irm …)'
  if (tokens.some((token) => /(^|[\\/])xargs$/.test(token)) && SHELL.test(name) && /^-\w*c$/.test(args.at(-1) ?? '')) return { reason: HIDDEN };
  if ((SHELL.test(name) || ['source', '.'].includes(name)) && args.at(-1) === '<' && segments[index + 1]) return isReady(onward(segments, index + 1)) ? null : { reason: HIDDEN }; // 'bash <(curl …)'
  const before = segments[index - 1];
  if (before?.op !== '|') return null;
  if (runsInput(own)) {
    if (before.name === 'cat' && !before.args.length && segments[index - 2]?.op !== '|') return null; // 'cat <<EOF | bash'. 글은 뒤에 풀려 있어 따로 본다
    if (['echo', 'printf', 'write-output'].includes(before.name) && !before.args.some((arg) => /[$`\\%]/.test(arg))) {
      return { text: before.args.filter((arg) => !/^-[neE]+$/.test(arg)).join(' '), shell: POWERSHELL.test(name) ? 'powershell' : name === 'cmd' ? 'cmd' : 'bash' };
    }
    return { reason: HIDDEN };
  }
  // 'cat data.json | node' 같은 것은 흔하다. 받아 온 것이나 부호를 푼 것을 돌릴 때만 본다
  if (!CODE.test(name) || !args.every((arg) => /^(-|\/dev\/stdin|-[uBIsS]+)$/.test(arg))) return null;
  for (let i = index - 1; i >= 0 && segments[i].op === '|'; i -= 1) if (segments[i].tokens.some((token) => SOURCE.test(token))) return { reason: HIDDEN };
  return null;
}

// 한 줄 코드(node -e, python -c, php -r)의 글
export const codeFlag = (name) => (name === 'php' ? /^-r$/ : /^(-[a-z]*[cep]|--eval|--print)$/i);
export function codeOf(name, args) {
  if (!CODE.test(name)) return '';
  const flag = codeFlag(name);
  return args.filter((_, index) => flag.test(args[index - 1] ?? '')).join('\n');
}
export function hiddenCode(name, args) {
  const code = codeOf(name, args);
  return /(?<![.\w])(exec|eval|Function)\s*\(/.test(code) && /b64decode|\batob\s*\(|['"`]base64['"`]|fromhex|urlopen|requests\.get|\bfetch\s*\(/.test(code) ? HIDDEN : null;
}

// ── 한 줄 코드가 지우거나 돌리는 것 ── 코드를 돌려 보지는 않고, 적힌 글과 그 글이 담긴 변수만 거슬러 본다
// 여는 괄호 뒤의 인자들. 따옴표와 괄호 속의 쉼표에서는 나누지 않는다. by 는 나눌 글자, ends 는 거기서 끝낼 글자들
export function partsAt(code, from, { by = ',', ends = '' } = {}) {
  const list = [''];
  let [depth, quote] = [0, null];
  for (let i = from; i < code.length; i += 1) {
    const ch = code[i];
    if (quote) { if (ch === quote && code[i - 1] !== '\\') quote = null; }
    else if (/['"`]/.test(ch) && code[i - 1] !== '\\') quote = ch;
    else if (/[([{]/.test(ch)) depth += 1;
    else if (/[)\]}]/.test(ch)) { if (!depth) break; depth -= 1; }
    else if (!depth && ends.includes(ch)) break;
    else if (ch === by && !depth) { list.push(''); continue; }
    list[list.length - 1] += ch;
  }
  return list.map((item) => item.trim());
}

// 글의 맨 끝에서 닫히는 괄호가 열린 자리
function lastOpen(text) {
  const open = [];
  let [quote, at] = [null, -1];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) { if (ch === quote && text[i - 1] !== '\\') quote = null; }
    else if (/['"`]/.test(ch)) quote = ch;
    else if (/[([{]/.test(ch)) open.push(i);
    else if (/[)\]}]/.test(ch)) at = open.pop() ?? -1;
  }
  return at;
}

const UNKNOWN = ['$'];
const glue = (left, right, make) => (left.length * right.length > 200 ? UNKNOWN : left.flatMap((a) => right.map((b) => (a === '$' || b === '$' ? '$' : make(a, b)))));
const under = (left, right) => glue(left, right, (a, b) => (/^([\\/~]|[a-z]:)/i.test(b) ? b : `${a}/${b}`));
const SAME = /^(Path|PurePath|normalize|abspath|realpath(Sync)?|expanduser|str|String|fspath|sorted|list|set|tuple|reversed|from|i?glob(Sync)?)$/; // 넘긴 것을 그대로 돌려주는 함수
const KEEPS = /^(filter|slice|sort|reverse|flat|absolute|resolve|trim|strip|toString)$/; // 앞의 것을 그대로 돌려주는 메서드
const TEMP_MAKER = /^(mkdtemp(Sync)?|mkstemp|mktemp|NamedTemporaryFile|TemporaryDirectory)$/;

// 이름에 담긴 글들. 코드에 한 번도 담지 않은 이름이면 빈 목록(돌리면 오류로 끝난다), 무엇이 담겼는지 알 수 없으면 null
function boundTo(name, code) {
  const own = `(?<![\\w.$-])${name.replace(/\$/g, '\\$')}(?![\\w$])`;
  if (new RegExp(`${own}\\s*(?:[+/|]=|\\.(?:push|append|unshift|extend|add|insert)\\()`).test(code)) return null;
  const found = [];
  const after = (pattern, ends, pick = (list) => list) => { for (const match of code.matchAll(new RegExp(pattern, 'g'))) found.push(...pick(partsAt(code, match.index + match[0].length, { ends }))); };
  after(`${own}\\s*=(?![=>])\\s*`, ';\n', (list) => list.slice(0, 1));
  after(`(?:^|[;\\n])[ \\t]*(?:(?:const|let|var)\\s+)?[[({]?(?:[\\w$]*\\s*,\\s*)*${own}(?:\\s*,\\s*[\\w$]+)*(?:(?<=,[^=;\\n]*)|\\s*[\\])}])\\s*=(?![=>])\\s*`, ';\n'); // 'a, b = …', '[a, b] = …'
  after(`\\bfor\\s*(?:await\\s*)?\\(?\\s*(?:(?:const|let|var)\\s+)?[[({]?[\\w$\\s,]*${own}[\\w$\\s,]*[\\])}]?\\s+(?:in|of)\\s+`, ';\n:', (list) => list.map((item) => item.replace(/\s+if\s[^]*$/, '')));
  for (const match of code.matchAll(new RegExp(`\\bwith\\s+([^\\n]+?)\\s+as\\s+${own}`, 'g'))) found.push(match[1]);
  for (const match of code.matchAll(new RegExp(`\\.(?:forEach|map|filter|some|every)\\(\\s*(?:async\\s*)?(?:function\\s*)?\\(?\\s*${own}`, 'g'))) found.push(code.slice(Math.max(code.lastIndexOf(';', match.index), code.lastIndexOf('\n', match.index)) + 1, match.index));
  if (found.length) return [...new Set(found)];
  return !name.startsWith('$') && code.match(new RegExp(own, 'g'))?.length === 1 ? [] : null;
}

// 코드의 식이 가리키는 곳들. '$' 는 알 수 없는 곳, '*' 는 폴더에서 읽은 이름이다. from 은 { code, given: 코드 뒤에 넘긴 인자, left: 더 거슬러 볼 횟수 }
function placesIn(text, from, depth = 0) {
  const { code, given } = from;
  const value = text.trim().replace(/^(\.\.\.|(await|new)\s+)/, '');
  if (!value) return [];
  from.left -= 1;
  if (depth > 6 || from.left < 0) return UNKNOWN;
  const again = (part) => placesIn(part, from, depth + 1);
  const literal = /^([rbuf]{0,2})(['"`])([^]*)\2$/i.exec(value);
  if (literal && !new RegExp(`(?<!\\\\)${literal[2]}`).test(literal[3])) {
    const hole = literal[2] === '`' ? /\$\{([^{}]+)\}/ : /f/i.test(literal[1]) ? /\{([^{}]+)\}/ : null;
    return literal[3].replace(/\\\\/g, '\\').split(hole ?? /(?!)/).reduce((left, part, index) => glue(left, index % 2 ? again(part) : [part], (a, b) => a + b), ['']);
  }
  const added = partsAt(value, 0, { by: '+' });
  if (added.length > 1) return added.map(again).reduce((left, right) => glue(left, right, (a, b) => a + b));
  const divided = partsAt(value, 0, { by: '/' });
  if (divided.length > 1) return divided.map(again).reduce(under);
  if (/^(process\.env|os\.(environ|getenv)|getenv)\b/.test(value)) return /\b(TE?MP|TMPDIR)\b/.test(value) ? [os.tmpdir()] : UNKNOWN;
  if (/^((process|sys)\.|\$)?argv\b/.test(value)) {
    const at = /argv\s*\[\s*(\d+)\s*\]$/.exec(value)?.[1];
    return at === undefined ? (given.length ? given : UNKNOWN) : [given[at - 1] ?? '$'];
  }
  if (/^[\w$]+$/.test(value)) return value === '__dirname' ? ['.'] : boundTo(value, code)?.flatMap(again) ?? UNKNOWN;
  const part = /^([^]*)\.(name|parent)$/.exec(value);
  if (part) return part[2] === 'name' ? again(part[1]).map((place) => place.split(/[\\/]/).pop()) : under(again(part[1]), ['..']);
  const open = /[)\]]$/.test(value) ? lastOpen(value) : -1;
  if (open < 0) return UNKNOWN;
  const inside = partsAt(value, open + 1);
  const before = value.slice(0, open).trim();
  if (!before) return inside.flatMap(again);
  if (value.endsWith(']')) return again(before);
  const call = /^(?:([^]*)\.)?([\w$]+)$/.exec(before);
  if (!call) return UNKNOWN;
  const [, owner = '', name] = call;
  const library = !owner || /^(path|os|os\.path|p|glob|fs|fsp|pathlib|shutil|tempfile|Array|process|fs\.promises|require\([^()]*\)(\.promises)?)$/.test(owner);
  if (/^(tmpdir|gettempdir)$/.test(name)) return [os.tmpdir()];
  if (TEMP_MAKER.test(name)) {
    const dir = inside.find((arg) => /^dir\s*=/.test(arg));
    if (dir) return under(again(dir.replace(/^dir\s*=/, '')), ['made']);
    return inside[0] && !/^\w+\s*=/.test(inside[0]) ? glue(again(inside[0]), ['made'], (a, b) => a + b) : [`${os.tmpdir()}/made`];
  }
  if (/^(cwd|getcwd)$/.test(name)) return ['.'];
  if (/^(readdir(Sync)?|listdir)$/.test(name)) return ['*'];
  if (name === 'walk' || name === 'iterdir') return under(again(name === 'walk' ? inside[0] : owner), ['*']);
  if (name === 'dirname') return under(again(inside[0]), ['..']);
  if (library && /^(join|resolve)$/.test(name)) return inside.map(again).reduce(under, ['.']);
  if (!library && /^r?glob$/.test(name)) return under(again(owner), name === 'glob' ? again(inside[0]) : under(['**'], again(inside[0])));
  if (library && SAME.test(name)) return again(inside[0]);
  return !library && KEEPS.test(name) ? again(owner) : UNKNOWN;
}

// '"…"' 안에서 \` 와 \${ 로 적은 것은 셸을 지나며 풀리고, 그냥 적은 ${ 는 셸의 변수다
const asWritten = (code) => (code.includes('\\`') ? code.replace(/(?<!\\)\$\{[^{}]*\}/g, '$').replace(/\\(`|\$\{)/g, '$1') : code);

const DELETES = /(?<![\w$])(?:os\.(?:remove|unlink|rmdir|removedirs)|rmtree|(?:rm|rmdir|unlink)(?:Sync)?|rimraf)\s*\(/g;
// 코드가 지우는 곳들. 지우지 않거나 담긴 적 없는 이름이면 빈 목록
function deletedIn(text, given) {
  const code = asWritten(text);
  // 이 컴퓨터의 임시 폴더를 윈도우 경로로 바꿔 넘긴 것은 어디인지 안다
  const from = { code, given: given.map((arg) => arg.replace(/^\$\(cygpath -\w+ (\/tmp(?:\/[\w.-]+)*)\/?\)/, '$1')), left: 300 };
  const found = [];
  for (const match of code.matchAll(DELETES)) {
    const head = code.slice(0, match.index);
    if (/\b(function|def)\s+$/.test(head)) continue;
    const [first] = partsAt(code, match.index + match[0].length);
    const plain = /^(rm|rmdir|unlink)\s*\($/.test(match[0]);
    const owner = head.endsWith('.') ? /(?:[\w$.]|\((?:[^()]|\([^()]*\))*\))+$/.exec(head)?.[0].slice(0, -1) ?? '' : '';
    if (plain && owner && (!first || /^missing_ok/.test(first))) found.push(...placesIn(owner, from)); // Path(p).unlink()
    // 'docker.rm(id)' 처럼 이름만 같은 것이 있다
    else if (!plain || !owner || /^[rbu]?['"`]/.test(first) || /^(fs\w*|promises|require\(.*fs.*\)|.*\.promises)$/.test(owner)) found.push(...placesIn(first.replace(/^path\s*=/, ''), from));
  }
  const moved = [...code.matchAll(/\bchdir\(\s*/g)].flatMap((match) => placesIn(partsAt(code, match.index + match[0].length)[0], from));
  // 폴더에서 읽은 이름을 그대로 지우면 .git 도 그 안에 있을 수 있다
  return [...new Set((moved.length ? [...found, ...under(moved, found)] : found).map((place) => (/^(\.\/)*\*$/.test(place) ? '$' : place)))];
}

const RUNS = /(?<![\w$])(?:os\.(?:system|popen)|subprocess\.\w+|Popen|check_(?:call|output)|(?:exec|spawn|execFile)Sync|(?:child_process['"]\)|child_process|cp)\.(?:exec|spawn|execFile)|shell_exec|passthru|system)\s*\(/g;
// 코드가 셸에 넘기는 명령의 글들. 글자로 적힌 것만 본다. join 은 낱말들을 명령 글로 잇는 함수
export function ranBy(name, args, join) {
  const code = asWritten(codeOf(name, args));
  const words = (text = '') => {
    if (/^[[(]/.test(text)) return partsAt(text, 1).filter(Boolean).flatMap((item) => (words(item).length ? words(item) : UNKNOWN));
    const literal = /^([rbuf]{0,2})(['"`])([^]*)\2$/i.exec(text);
    return literal ? [literal[3].replace(/\\(["'\\])/g, '$1').replace(literal[2] === '`' ? /\$\{[^{}]*\}/g : /f/i.test(literal[1]) ? /\{[^{}]*\}/g : /(?!)/, '$X')] : [];
  };
  return [...code.matchAll(RUNS)].map((match) => partsAt(code, match.index + match[0].length)).map(([first, second = '']) => [...words(first), ...(words(first).length && second.startsWith('[') ? words(second) : [])])
    .filter((list) => list.length).map(join);
}

// ── 다른 명령을 대신 돌려 주는 것 ── 안쪽 명령의 글을 돌려준다. join 은 낱말들을 명령 글로 잇는 함수
const BINS = /^(rimraf|del-cli|shx|vercel|netlify|firebase|wrangler|gh-pages|surge)$/; // 'yarn rimraf …' 처럼 바로 부르기도 한다
const NPX_VALUED = /^(-p|--package|-w|--workspace|--prefix|--registry|--cache)$/;
const WSL_VALUED = /^(-d|-u|--distribution|--user|--cd)$/;
export function carried(name, args, join) {
  const from = (at) => {
    const [first, ...rest] = args.slice(at).filter((arg, index) => arg !== '--' || index > 1);
    return first ? join([first.replace(/(?<=.)@[^@\\/]*$/, ''), ...rest]) : null; // 'rimraf@5' 의 버전을 뗀다
  };
  const skip = (at, valued) => { while (args[at]?.startsWith('-')) at += valued.test(args[at]) ? 2 : 1; return at; };
  if (name === 'shx') return from(0);
  if (name === 'wsl') return args.includes('--unregister') ? null : from(skip(0, WSL_VALUED));
  if (name === 'cross-env') { const at = args.findIndex((arg) => !/^\w+=/.test(arg)); return at < 0 ? null : from(at); }
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name) && BINS.test(args[0] ?? '')) return from(0);
  const starts = ['npx', 'pnpx', 'bunx'].includes(name) ? 0 : (['npm', 'pnpm', 'yarn'].includes(name) && ['exec', 'x', 'dlx'].includes(args[0])) || (name === 'bun' && args[0] === 'x') ? 1 : -1;
  if (starts < 0) return null;
  const call = args.findIndex((arg, index) => index >= starts && /^(-c|--call)$/.test(arg));
  const at = skip(starts, NPX_VALUED);
  return call >= 0 && call < at ? args[call + 1] ?? null : from(at);
}

// ── 다른 도구로 지우기 ── 지워지는 곳의 목록. 지우는 것이 아니면 null. '$' 는 알 수 없는 곳이다
const isOption = (arg) => /^\/{1,2}[a-z]+(:\S*)?$/i.test(arg);
export function deletedBy(name, args) {
  if (name === 'robocopy') {
    const has = (...words) => args.some((arg) => words.includes(arg.replace(/^\/+/, '').toLowerCase()) && arg.startsWith('/'));
    if (has('l')) return null; // 목록만 보인다
    const places = args.filter((arg) => !isOption(arg));
    const targets = [...(has('mir', 'purge') ? [places[1] ?? '$'] : []), ...(has('move', 'mov') ? [places[0] ?? '$'] : [])];
    return targets.length ? targets : null;
  }
  if (name === 'rsync') {
    if (args.some((arg) => /^(--dry-run|-\w*n\w*)$/.test(arg))) return null;
    const places = args.filter((arg) => !arg.startsWith('-'));
    return args.some((arg) => /^--del(ete.*)?$/.test(arg)) ? places.slice(-1) : args.includes('--remove-source-files') ? places.slice(0, -1) : null;
  }
  if (!CODE.test(name)) return null;
  const flag = codeFlag(name);
  const found = deletedIn(codeOf(name, args), args.slice(args.findIndex((arg) => flag.test(arg)) + 2).filter((arg) => arg !== '--'));
  return found.length ? found : null;
}

// "[IO.Directory]::Delete('C:\x', $true)" 와 '(Get-Item x).Delete()'. 괄호에서 나뉘어 있어 옆의 구간에서 위치를 읽는다
export function deletedByNet(segments, index) {
  const [first = ''] = segments[index].tokens;
  if (/\[(system\.)?(io|microsoft\.visualbasic\.fileio)\.\w+\]::delete(file|directory)?$/i.test(first)) {
    const given = segments[index + 1]?.tokens ?? [];
    const target = given.join(' ').split(',')[0].trim();
    return [!target || (given.length > 1 && !given[0].includes(',') && !given[1].startsWith(',')) ? '$' : target];
  }
  const before = segments[index - 1];
  return /^\.delete$/i.test(first) && ['get-item', 'gi', 'get-childitem', 'gci'].includes(before?.name) ? before.args.filter((arg) => !arg.startsWith('-')) : null;
}

// ── 외부 배포 ── 여기 없는 'deploy'·'publish'·'upload' 는 commands/send.js 가 이름으로 본다
const ALWAYS = /^(gh-pages|surge|semantic-release|np)$/;
const DEPLOYS = {
  terraform: /^(apply|destroy|import|taint|untaint|state (rm|mv|push)|workspace delete)( |$)/,
  kubectl: /^(apply|create|delete|replace|patch|edit|scale|autoscale|set|expose|run|drain|cordon|uncordon|taint|label|annotate|rollout (restart|undo|pause|resume))( |$)/,
  helm: /^(install|upgrade|uninstall|delete|rollback|push)( |$)/,
  pulumi: /^(up|update|destroy|import)( |$)/,
  railway: /^(up|down|redeploy|delete)( |$)/,
  eas: /^(submit|update|build(?!.* --local))( |$)/,
  fly: /^(launch|destroy|scale|secrets (set|unset)|apps (create|destroy))( |$)/,
  cdk: /^destroy( |$)/, sst: /^remove( |$)/, amplify: /^(push|delete)( |$)/,
  wrangler: /^(rollback|delete|secret (put|delete|bulk))( |$)| --remote( |$)/,
  docker: /^((image|compose|manifest) )?push( |$)|^(buildx )?build .*--push( |$)/,
};
Object.assign(DEPLOYS, { tofu: DEPLOYS.terraform, flyctl: DEPLOYS.fly, 'eas-cli': DEPLOYS.eas });
export function deploys(name, lower) {
  if (lower.some((arg) => /^(--help|--version|--dry-?run(=.*)?)$/.test(arg)) || /^-[hv]$/.test(lower.join(' '))) return null;
  if (ALWAYS.test(name)) return lower[0] === 'list' ? null : `${name} (외부로 올림)`;
  if (!Object.hasOwn(DEPLOYS, name)) return null;
  // 'kubectl -n 이름 delete' 처럼 앞에 옵션이 오면 그 값을 건너뛴 자리에서도 본다
  const words = lower.slice(Math.max(0, lower.findIndex((arg) => !arg.startsWith('-'))));
  return [0, ...(lower[0]?.startsWith('-') ? [1] : [])].some((at) => DEPLOYS[name].test(words.slice(at).join(' '))) ? `${name} (외부 서비스를 바꿈)` : null;
}

// ── 시스템 변경 ──
const CMDLETS = /^((new|set|remove|enable|disable|rename|add)-(local(user|group|groupmember)|netadapter\w*|netipaddress|netfirewall\w+|dnsclientserveraddress|smbshare|mppreference|service|windowsoptionalfeature|windowscapability|bitlocker\w*|computer|partition|scheduledtask|appxpackage|printer\w*)|(un)?register-scheduledtask|(start|restart|suspend|resume)-service|clear-(recyclebin|eventlog)|initialize-disk|resize-partition|(disable|enable)-computerrestore|restore-computer|remove-eventlog|uninstall-(package|windowsfeature)|mshta|runas)$/;
const COMMANDS = {
  vssadmin: /^(delete|resize|create|add)( |$)/, wbadmin: /^(?!get|help)[a-z]/, wmic: /(^| )(delete|call|create|set)( |$)/, wevtutil: /^(cl|clear-log|sl|set-log|im|um)( |$)/,
  fsutil: /^(behavior set|usn (delete|create)|dirty set|volume dismount)/, pnputil: /^[-/]+(a|d|add|delete|remove|disable|enable)/, powercfg: /^[-/]+(x|h|s|d|set|change|hibernate|delete|import|restore)/,
  dism: /[-/](enable|disable|add|remove|cleanup|apply|set)-/, certutil: /[-/](addstore|delstore|importpfx)/, cipher: /[-/]w/, wsl: /--unregister/,
};
export function changesSystem(name, lower, next) {
  const why = `${name} (시스템 설정·프로그램 변경)`;
  if (CMDLETS.test(name)) return lower.includes('-whatif') ? null : why;
  if (Object.hasOwn(COMMANDS, name)) return COMMANDS[name].test(lower.join(' ')) ? why : null;
  if (name === 'net') {
    const [sub, ...rest] = lower;
    const plain = rest.filter((arg) => !isOption(arg));
    if (rest.some((arg) => isOption(arg) && !/^\/+(domain|help|all|cache|y|yes)$/.test(arg))) return why;
    const changes = ['start', 'stop', 'pause', 'continue'].includes(sub) ? plain.length > 0 : sub === 'share' ? plain.some((arg) => arg.includes('=')) : ['user', 'use', 'localgroup', 'group'].includes(sub) && plain.length > 1;
    return changes ? why : null;
  }
  if (['start-process', 'saps'].includes(name) && lower.includes('runas')) return `${name} (관리자 권한으로 실행)`;
  if (/^\[(system\.)?environment\]::setenvironmentvariable$/.test(name) && /\b(user|machine)\b/i.test(next?.tokens.join(' ') ?? '')) return '사용자 환경변수 바꾸기';
  return null;
}
