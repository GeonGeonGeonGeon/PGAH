// 명령에 함께 적힌 글(heredoc, PowerShell here-string)과 코드(python -c, node -e, 'python - <<EOF'). commands.js 가 쓴다.
// 글은 명령이 아니라서 빼되, 프로그램이 돌릴 코드일 수 있어 어디에 넘겼는지와 함께 남긴다.
import { CODE, codeOf, codeFlag, partsAt } from './hidden.js';

// 뺀 자리에 남기는 표시: OPEN 번호 CLOSE. 명령에 쓰이지 않는 글자다
export const OPEN = '\uE000';
export const CLOSE = '\uE001';
const mark = (docs, body) => `${OPEN}${docs.push(body) - 1}${CLOSE}`;
const unmark = (text) => text.replace(/\uE000\d+\uE001/g, '');

const START = /<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?(\w[\w.-]*))/y;
const SHELL = /\b(ba|z|da)?sh(\s+-(?!\w*c)\w*)*\s*$/;

// 여는 표시 뒤의 글을 찾는다. from 은 줄의 처음. 끝 표시가 없으면 null
function bodyAt(text, from, { tag, dash }) {
  const lines = text.slice(from).split('\n');
  let at = lines.findIndex((line) => (dash ? line.replace(/^\t+/, '') : line).replace(/\r$/, '') === tag);
  if (at < 0) at = lines.findIndex((line) => line.trim() === tag);
  if (at < 0) return null;
  return { body: lines.slice(0, at).join('\n'), next: from + lines.slice(0, at + 1).join('\n').length };
}

// 따옴표 안의 줄바꿈은 명령 줄의 끝이 아니다. 거기서부터 글로 보면 'python - <<E || node -e "⏎코드"' 의 코드를 통째로 놓친다
function takeHeredocs(text, docs) {
  if (!/<<-?[ \t]*['"\\\w]/.test(text)) return text;
  const inside = []; // 지금 들어와 있는 것: ' " $' (
  let waiting = [];
  let line = 0; // 지금 줄이 시작한 곳(out 기준)
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const top = inside.at(-1);
    if (top === "'") { if (ch === "'") inside.pop(); out += ch; continue; }
    if (ch === '\\') { out += ch + (text[i + 1] ?? ''); i += 1; continue; }
    if (top === "$'") { if (ch === "'") inside.pop(); out += ch; continue; }
    if (ch === '"') { if (top === '"') inside.pop(); else inside.push('"'); out += ch; continue; }
    if (ch === '$' && text[i + 1] === '(') { inside.push('('); out += '$('; i += 1; continue; }
    if (top === '"') { out += ch; continue; }
    if (ch === "'") inside.push(text[i - 1] === '$' ? "$'" : "'");
    else if (ch === '(') inside.push('(');
    else if (ch === ')') { if (top === '(') inside.pop(); }
    else if (ch === '#' && /^$|[\s;(]/.test(text[i - 1] ?? '')) {
      const end = text.indexOf('\n', i);
      out += text.slice(i, end < 0 ? text.length : end);
      i = (end < 0 ? text.length : end) - 1;
      continue;
    } else if (ch === '<' && text[i + 1] === '<') {
      START.lastIndex = i;
      const found = text[i + 2] === '<' ? null : START.exec(text);
      if (found) { waiting.push({ tag: found[2] ?? found[3] ?? found[4], dash: Boolean(found[1]), at: out.length, id: docs.length }); out += mark(docs, ''); i += found[0].length - 1; continue; }
      const same = /^<+/.exec(text.slice(i))[0];
      out += same; i += same.length - 1;
      continue;
    } else if (ch === '\n') {
      let run = '';
      for (const item of waiting) {
        const found = bodyAt(text, i + 1, item);
        if (!found) continue;
        i = found.next;
        // 셸에 바로 넣는 글은 명령이다
        const [head, tail] = [unmark(out.slice(line, item.at)), unmark(out.slice(item.at))];
        if (SHELL.test(head) || (/\|/.test(tail) && SHELL.test(tail.slice(tail.lastIndexOf('|') + 1)))) run += `\n${takeHeredocs(found.body, docs)}`;
        else docs[item.id] = found.body;
      }
      waiting = [];
      out += run;
      if (i < text.length) out += '\n';
      line = out.length;
      continue;
    }
    out += ch;
  }
  return out;
}

export function takeDocuments(command) {
  const docs = [];
  const text = takeHeredocs(command, docs).replace(/@(['"])\r?\n([\s\S]*?)\r?\n\1@/g, (_, quote, body) => `''${mark(docs, body)}`);
  return { text, docs };
}

// ── 코드가 파일을 쓰는가 ── 코드를 읽어 낼 수는 없으므로 파일을 쓰는 함수의 이름과, 쓰려고 여는 것만 본다
const Q = '(?:\\\\?[\'"`]|\\\\)'; // 셸을 거치며 따옴표가 '\"' 나 '\' 로 남기도 한다
const TEMP_PLACE = /^(\/tmp\/|\$env:te?mp|\$\{?te?mp|%te?mp%)/i;
const CODE_PLACE = /^(\/dev\/|nul$|\$\{?tmpdir\b|[a-z]:[\\/].*[\\/]appdata[\\/]+local[\\/]+temp[\\/])/i;
const TEMP_WORD = new RegExp(`${Q}(/tmp/|/dev/)|\\btmpdir\\s*\\(|\\btempfile\\b|gettempdir|mkdtemp|mkstemp|(Named)?Temporary(File|Directory)|\\b(TE?MP|TMPDIR)\\b|\\bdevnull\\b`);
const TEMP_MADE = /^\$\((mktemp\b|cygpath [^)]*(\/tmp\b|\$\{?te?mp))/i; // "$(cygpath -m /tmp)/x"
const climbs =(place) => /(^|[\\/])\.\.([\\/]|$)/.test(place);
export const temporary = (place) => TEMP_PLACE.test(place) && !climbs(place);

const WRITE_CALL = /(?<![\w$])(writeFile(?:Sync)?|appendFile(?:Sync)?|writeTextFile(?:Sync)?|createWriteStream|file_put_contents|(?:Bun|File|IO)\.(?:bin)?write|write_text|write_bytes|openSync|fopen|open)\s*\(/g;
const MODE = new RegExp(`^(?:(?:mode|flags?)\\s*[=:]\\s*)?${Q}[rbtU]*[wax+][wrbtxU+]*${Q}$`);
const PERL_OPEN = /\bopen\b[^;\n]*?,\s*['"]\+?>{1,2}\s*([^'"\n]*)['"](?:\s*,\s*([^;)\n]+))?/;

// 그 자리가 임시 폴더인가. 변수면 코드 안에서 무엇을 넣었는지 거슬러 본다.
// away 는 임시 폴더로 옮긴 뒤 돌린 코드인가. 그러면 상대 경로와 무엇인지 모르는 이름도 임시 폴더로 본다
function isTemporary(place, code, { given, away }, depth = 0) {
  const literal = new RegExp(`^[rbuf]?${Q}([^'"\`]*?)${Q}$`).exec(place);
  if (literal && !/[{$]/.test(literal[1])) return !climbs(literal[1]) && (temporary(literal[1]) || CODE_PLACE.test(literal[1]) || (away && !/^([\\/~]|[a-z]:)/i.test(literal[1])));
  if (/\.\.[\\/]/.test(place)) return false;
  if (TEMP_WORD.test(place)) return true;
  if (/\bargv\b/i.test(place)) return given.some((arg) => !climbs(arg) && (TEMP_PLACE.test(arg) || TEMP_MADE.test(arg)));
  if (depth > 3) return false;
  // `${dir}/a` 와 f'{dir}/a' 는 안에 든 이름을 본다
  const filled = [...place.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]).join(' ');
  const names = new Set([...`${place.replace(/(['"`])(?:(?!\1).)*\1/g, '')} ${filled}`.matchAll(/(?<![\w.$])[A-Za-z_$][\w$]*/g)].map(([name]) => name));
  if (!names.size) return away && !new RegExp(`${Q}([\\\\/~]|[A-Za-z]:)`).test(place);
  return [...names].some((name) => {
    const own = name.replace(/\$/g, '\\$');
    const from = [`(?<![\\w.$])${own}\\s*=(?![=>])\\s*([^;\\n]+)`, `[[{][^=\\n;]*(?<![\\w.$])${own}(?![\\w$])[^=\\n;]*[\\]}]\\s*=(?![=>])\\s*([^;\\n]+)`, `\\bwith\\s+([^\\n]+?)\\s+as\\s+${own}\\b`]
      .flatMap((pattern) => [...code.matchAll(new RegExp(pattern, 'g'))].map((match) => match[1]));
    return from.length ? from.every((value) => isTemporary(value.trim(), code, { given, away }, depth + 1)) : away && names.size === 1;
  });
}

// 코드가 쓰는 곳의 글. 쓰지 않거나 임시 폴더에만 쓰면 null
export function writtenBy(code, { given = [], perl = false, away = false } = {}) {
  const outside = (place) => place && !isTemporary(place, code, { given, away });
  for (const match of code.matchAll(WRITE_CALL)) {
    const args = partsAt(code, match.index + match[0].length);
    const before = code.slice(code.lastIndexOf('\n', match.index) + 1, match.index);
    const owner = before.slice(before.lastIndexOf(';') + 1).replace(/\.$/, '').trim();
    let place = args[0];
    if (/^write_/.test(match[1])) place = owner;
    else if (/open/i.test(match[1])) {
      const mode = args.findIndex((arg) => MODE.test(arg));
      if (mode < 0 || (mode === 0 && !before.endsWith('.'))) continue;
      if (mode === 0) place = owner; // Path(p).open('w')
    }
    if (outside(place)) return `${match[1]}(${place.slice(0, 60)})`;
  }
  if (/\bfileinput\b[^\n]*\binplace\s*=\s*(True|1)/.test(code)) return 'fileinput(inplace=True)';
  const opened = perl ? PERL_OPEN.exec(code) : null;
  const place = opened && (opened[2]?.trim() || `'${opened[1]}'`);
  return outside(place) ? `open(${place.slice(0, 60)})` : null;
}

// 코드에 넘긴 인자. 'D=$(mktemp -d); python - "$D"' 처럼 셸 변수면 앞에서 넣은 값으로 바꾼다
export function givenAt(segments, index) {
  return segments[index].args.map((arg) => {
    const id = /^\$\{?(\w+)\}?/.exec(arg)?.[1];
    const at = id ? segments.slice(0, index).findLastIndex(({ tokens }) => tokens.length && tokens.every((token) => /^\w+=/.test(token)) && tokens.some((token) => token.startsWith(`${id}=`))) : -1;
    if (at < 0) return arg;
    const value = segments[at].tokens.find((token) => token.startsWith(`${id}=`)).slice(id.length + 1);
    return value === '$' ? `$(${segments[at + 1].tokens.join(' ')})` : value; // 따옴표가 없으면 괄호에서 나뉜다
  });
}

// 이 구간의 프로그램이 돌리는 코드 가운데 명령에 적혀 있는 것
export function codeAt(segments, index) {
  const { name, args, docs = [] } = segments[index];
  if (!CODE.test(name)) return '';
  // '$code = @'…'@; python -c $code' 처럼 앞에서 넣어 둔 것
  const kept = (text) => [...text.matchAll(/\$\{?(\w+)/g)].flatMap(([, id]) => segments.slice(0, index).filter(({ tokens }) => tokens[0] === `$${id}` || tokens[0]?.startsWith(`$${id}=`) || tokens[0]?.startsWith(`${id}=`)))
    .flatMap((segment) => [segment.tokens.join(' '), ...(segment.docs ?? [])]);
  const flag = codeFlag(name);
  if (args.some((arg) => flag.test(arg))) {
    const code = codeOf(name, args);
    // 'python -c "$(cat <<EOF …)"'. 괄호 안의 구간은 뒤에 풀려 있다
    const inner = code.includes('$(') ? segments.filter((segment) => segment.nested).flatMap((segment) => segment.docs ?? []) : [];
    return [code, ...docs, ...inner, ...kept(code)].join('\n');
  }
  // 파일 이름이 있으면 넘겨받은 것은 코드가 아니라 자료다
  if (!args.some((arg) => arg === '-' || arg === '/dev/stdin') && !args.every((arg, at) => arg.startsWith('-') || /^(-[XWr]|--input-type|--import|--require)$/.test(args[at - 1] ?? ''))) return '';
  const found = [...docs];
  for (let at = index - 1; segments[at]?.op === '|'; at -= 1) {
    const from = segments[at];
    found.push(...(from.docs ?? []), ...kept(from.tokens[0] ?? ''));
    if (/^(echo|printf|write-output)$/.test(from.name)) found.push(from.args.join(' '), ...kept(from.args.join(' ')));
    else if (!from.name || /^\$|\s/.test(from.tokens[0])) found.push(from.tokens.join(' ')); // PowerShell 은 글만 적어도 넘긴다
  }
  return found.join('\n');
}
