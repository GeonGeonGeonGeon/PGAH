// 셸 명령이 바꾸거나 지우는 프로젝트의 파일. 훅이 고치기 전에 파일 자리를 받고 원본을 보관하는 데 쓴다(hook.js).
// 내용을 셸로 쓰는 명령은 commands.js 의 shellWrite 가 막으므로 여기서는 지우기, 옮기기, 덮어쓰기, git, 정리 도구만 본다.
// 스크립트 안에서 바꾸는 것은 보이지 않는다. 그런 명령은 끝난 직후에 살펴 옆 배정의 파일이면 되돌려 놓는다(core/keep.js).
import fs from 'node:fs';
import path from 'node:path';
import { deleteTargets, findDeletes, flatten, gitCall, isInside, keepsTemp, programName, quoted, resolveShellPath } from './commands.js';
import { lent, scriptOf } from './effects.js';
import { carried, deletedBy, deletedByNet } from './hidden.js';

const MOVE = ['mv', 'move', 'ren', 'rename', 'move-item', 'mi', 'rename-item', 'rni'];
const COPY = ['cp', 'copy', 'copy-item', 'cpi', 'install', 'ln', 'rsync', 'xcopy', 'robocopy'];
const RENAME = ['ren', 'rename', 'rename-item', 'rni'];
const PACK = /^(gzip|gunzip|bzip2|bunzip2|xz|unxz|zstd|unzstd|lz4)$/;
const GLOB = /[*?[]/;
const MANY = 300; // 이보다 많으면 파일마다 보지 않고 폴더로 본다
const MAX_DEPTH = 4;
const has = (args, ...names) => args.some((arg) => names.includes(arg));
const isFolder = (file) => Boolean(fs.statSync(file, { throwIfNoEntry: false })?.isDirectory());

// 파일을 그 자리에서 다듬는 도구. 파일을 적지 않으면 어디까지 바꿀지 모른다
const FORMATS = {
  prettier: (args) => has(args, '--write', '-w'), eslint: (args) => has(args, '--fix'), stylelint: (args) => has(args, '--fix'), black: (args) => !has(args, '--check', '--diff'),
  isort: (args) => !has(args, '--check', '--check-only', '-c', '--diff'), rustfmt: (args) => !has(args, '--check'), gofmt: (args) => has(args, '-w'), goimports: (args) => has(args, '-w'),
  ruff: (args) => (args[0] === 'format' && !has(args, '--check', '--diff')) || has(args, '--fix'), biome: (args) => has(args, '--write', '--fix', '--apply'),
  'clang-format': (args) => has(args, '-i'), cargo: (args) => args[0] === 'fmt' && !has(args, '--check'), dotnet: (args) => args[0] === 'format' && !has(args, '--verify-no-changes'), dos2unix: () => true, unix2dos: () => true,
};

// ── 셸이 펼치는 것 ── 'src/{a,b}.js' → 'src/a.js', 'src/b.js'. 따옴표 안과 '${…}' 는 펼치지 않는다
function braces(word) {
  let [quote, open, depth] = [null, -1, 0];
  let cuts = [];
  for (let i = 0; i < word.length; i += 1) {
    const ch = word[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '{') { if (open < 0 && word[i - 1] === '$') return [word]; if (open < 0) { open = i; cuts = []; } depth += 1; } else if (ch === ',' && depth === 1) cuts.push(i);
    else if (ch === '}' && depth && (depth -= 1) === 0) {
      const inner = word.slice(open + 1, i);
      const range = /^(-?\d+)\.\.(-?\d+)$/.exec(inner);
      const parts = cuts.length ? [open, ...cuts].map((from, n) => word.slice(from + 1, cuts[n] ?? i))
        : range && Math.abs(range[2] - range[1]) < MANY ? Array.from({ length: Math.abs(range[2] - range[1]) + 1 }, (_, n) => String(Number(range[1]) + n * Math.sign(range[2] - range[1]))) : null;
      if (!parts) { open = -1; continue; }
      return parts.flatMap((part) => braces(word.slice(0, open) + part + word.slice(i + 1))).slice(0, MANY);
    }
  }
  return [word];
}
const spelled = (text) => (/\{[^\s{}]*(,|\.\.)/.test(text) ? text.replace(/(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s;|&()<>"'])+/g, (word) => (word.includes('{') ? braces(word).join(' ') : word)) : text);

// 'for f in a b' 와 'F=a' 로 정해진 값을 넣은 인자들. 값이 여럿이면 하나씩 따로 본다
function filled(args, values) {
  const used = [...values.keys()].filter((name) => args.some((arg) => arg.includes(`$${name}`) || arg.includes(`\${${name}}`)));
  return used.reduce((list, name) => list.flatMap((item) => values.get(name).map((value) => item.map((arg) => arg.replaceAll(`\${${name}}`, value).replace(new RegExp(`\\$${name}(?!\\w)`, 'g'), () => value)))).slice(0, MANY), [args]);
}

// 옵션의 값. 'sort -o F', '-oF', '--output=F'
function valueOf(args, short, ...long) {
  for (const [index, arg] of args.entries()) {
    if (long.includes(arg) || new RegExp(`^-\\w*${short}$`).test(arg)) return args[index + 1];
    const joined = long.find((name) => arg.startsWith(`${name}=`));
    if (joined) return arg.slice(joined.length + 1);
    const close = new RegExp(`^-[a-zA-Z]*?${short}(.+)$`).exec(arg);
    if (close) return close[1] === '-' ? null : close[1];
  }
  return null;
}
const nameInUrl = (args) => { const url = args.find((arg) => /^\w+:\/\//.test(arg)); return url ? url.split(/[?#]/)[0].split('/').slice(3).pop() : null; };
// 결과를 파일로 내놓는 도구가 쓰는 파일
function outputsOf(name, args) {
  if (name === 'sort') return [valueOf(args, 'o', '--output')];
  if (name === 'curl') return [valueOf(args, 'o', '--output') ?? (args.some((arg) => /^-\w*O|^--remote-name$/.test(arg)) ? nameInUrl(args) : null)];
  if (name === 'wget') { const dir = valueOf(args, 'P', '--directory-prefix'); const file = args.some((arg) => /^-\w*O|^--output-document/.test(arg)) ? valueOf(args, 'O', '--output-document') : nameInUrl(args); return [file && dir ? `${dir}/${file}` : file]; }
  if (name === 'tar') return args.some((arg, index) => /^(-?\w*c\w*|--create)$/.test(arg) && (index === 0 || arg.startsWith('-'))) ? [valueOf(args, 'f', '--file') ?? (/^\w*f$/.test(args[0]) ? args[1] : null)] : [];
  if (PACK.test(name)) return has(args, '-c', '--stdout', '-l', '--list', '-t', '--test') ? [] : args.filter((arg) => !arg.startsWith('-')).flatMap((arg) => [arg, arg.replace(/\.(gz|bz2|xz|zst|lz4)$/, '')]);
  return [];
}

// 옮기거나 복사하는 명령의 [보내는 것들, 받는 곳]
function ends(name, args) {
  const options = args.map((arg) => arg.toLowerCase());
  const at = name === 'rsync' ? -1 : options.findIndex((arg) => /^(-t|--target-directory|-dest(ination)?|-newname)$/.test(arg));
  const attached = args.find((arg) => /^--target-directory=/.test(arg));
  const dos = ['copy', 'move', 'ren', 'rename', 'xcopy', 'robocopy'].includes(name);
  const valued = name === 'ln' ? /^(--suffix)$/ : name === 'rsync' ? /^(-e|--exclude|--include|--rsh|--filter|-f)$/ : /^(-m|-o|-g|-s|--mode|--suffix|-filter|-include|-exclude|-erroraction|-ea)$/;
  const plain = args.filter((arg, index) => !arg.startsWith('-') && !(dos && /^\/{1,2}-?[a-z]+(:\S*)?$/i.test(arg)) && !(at >= 0 && index === at + 1) && !valued.test(options[index - 1] ?? '')).flatMap((arg) => (/-item$|^(mi|cpi|rni)$/.test(name) ? arg.split(',') : [arg])).filter(Boolean);
  if (attached) return [plain, attached.slice(attached.indexOf('=') + 1)];
  if (name === 'robocopy') return [plain.slice(0, 1), plain[1]];
  if (name === 'ln' && plain.length === 1) return [plain, '.'];
  return at >= 0 ? [plain, args[at + 1]] : [plain.slice(0, -1), plain.at(-1)];
}

// 폴더 안의 파일들(상대 경로). 너무 많으면 null
function filesIn(folder) {
  const found = [];
  const look = (dir) => fs.readdirSync(dir, { withFileTypes: true }).every((item) => {
    if (found.length > MANY) return false;
    const file = path.join(dir, item.name);
    if (item.isDirectory()) return ['.git', 'node_modules'].includes(item.name) || look(file);
    found.push(path.relative(folder, file));
    return true;
  });
  return look(folder) && found.length <= MANY ? found : null;
}

// git 이 바꾸는 곳. { paths: 적힌 곳, whole: 작업 폴더 전체 }
function gitTouches({ sub, rest }, isPath) {
  const at = rest.indexOf('--');
  const plain = (list) => list.filter((arg, index) => !arg.startsWith('-') && !/^(-s|--source|--pathspec-from-file|-b|-B|--conflict)$/.test(list[index - 1] ?? ''));
  const after = at >= 0 ? rest.slice(at + 1) : null;
  if (sub === 'restore') return { paths: after ?? plain(rest) };
  if (sub === 'checkout') {
    const [first, ...more] = plain(rest);
    const paths = after ?? (first && isPath(first) ? [first, ...more] : more);
    return paths.length ? { paths } : { whole: Boolean(first) || has(rest, '-f', '--force') };
  }
  if (sub === 'checkout-index') return rest.some((arg) => /^(-\w*a\w*|--all|--stdin)$/.test(arg)) ? { whole: !rest.some((arg) => arg.startsWith('--prefix')) } : { paths: after ?? plain(rest) };
  if (sub === 'read-tree') return { whole: has(rest, '-u', '--reset') };
  if (sub === 'reset') return { whole: has(rest, '--hard', '--merge', '--keep') };
  if (sub === 'clean') { const paths = after ?? plain(rest); return has(rest, '--dry-run') || rest.some((arg) => /^-[a-z]*n/.test(arg)) ? {} : paths.length ? { folders: paths } : { whole: true }; }
  if (sub === 'stash') return { whole: !['list', 'show', 'create', 'store', 'drop', 'clear'].includes(rest[0]) };
  return { whole: ['switch', 'pull'].includes(sub) };
}

// { files, scopes } 절대 경로. files 는 바꾸거나 지우는 파일·폴더·글롭, scopes 는 그 아래의 무엇을 바꿀지 미리 알 수 없는 폴더
export function touches(command, root, start = root, shell = 'bash') {
  const files = new Set();
  const scopes = new Set();
  walk(command, start, shell);
  return { files: [...files], scopes: [...scopes] };

  function add(file, into = files) {
    if (!file || !isInside(file, root) || /^\.git([\\/]|$)/i.test(path.relative(root, file))) return;
    if (path.relative(root, file) === '') scopes.add(root); else into.add(file);
  }
  // 저장소가 프로젝트보다 크면 전체를 바꾸는 명령은 프로젝트를 모두 바꾼다
  function broad(file) { if (file && isInside(root, file)) scopes.add(root); else add(file, scopes); }

  function walk(text, from, outer, depth = 0) {
    if (depth > MAX_DEPTH) return;
    const vars = keepsTemp(text);
    const stack = [];
    const values = new Map();
    let cwd = from;
    const segments = flatten(outer === 'bash' ? spelled(text) : text, 0, outer);
    for (const [index, segment] of segments.entries()) {
      const { name, tokens, shell: inner } = segment;
      if (!name && tokens.length && tokens.every((token) => /^\w+=/.test(token))) { for (const token of tokens) values.set(token.slice(0, token.indexOf('=')), [token.slice(token.indexOf('=') + 1)]); continue; }
      if (name === 'for' && segment.args[1] === 'in') { values.set(segment.args[0], segment.args.slice(2)); continue; }
      if (/^\$\w+$/.test(tokens[0] ?? '') && ['=', 'in'].includes(tokens[1])) { values.set(tokens[0].slice(1), tokens.slice(2).flatMap((token) => token.split(',')).filter(Boolean)); if (tokens[1] === 'in') continue; }
      const locate = (target, dir = cwd) => resolveShellPath(target, dir, { shell: inner, vars });
      if (name === 'popd') { cwd = stack.pop() ?? null; continue; }
      if (['cd', 'set-location', 'sl', 'pushd', 'chdir'].includes(name)) {
        if (name === 'pushd') stack.push(cwd);
        const target = segment.args.find((arg) => !arg.startsWith('-') && !/^\/d$/i.test(arg));
        cwd = target ? locate(target) : null;
        continue;
      }
      const other = scriptOf(name, segment.args, cwd) ?? carried(name, segment.args, quoted);
      if (other) { walk(other, cwd, inner, depth + 1); continue; }
      const piped = tokens.some((token) => programName(token) === 'xargs');
      for (const args of filled(segment.args, values)) one(name, args, { segments, index, locate, piped, cwd });
    }
  }

  function one(name, args, { segments, index, locate, piped, cwd }) {
    const deleted = deletedBy(name, args) ?? deletedByNet(segments, index) ?? deleteTargets(name, args);
    if (deleted) deleted.forEach((target) => add(locate(target)));
    if (MOVE.includes(name) || COPY.includes(name)) carry(name, args, locate);
    else if (deleted) return;
    else if (name === 'find') findDeletes(args)?.forEach((target) => broad(locate(target)));
    else if (['touch', 'truncate', 'new-item', 'ni', 'clear-content', 'clc'].includes(name)) {
      if (!args.some((arg) => /^(directory|dir)$/i.test(arg))) args.filter((arg, at) => !arg.startsWith('-') && !/^-([drts]|date|reference|size|type|itemtype|value)$/i.test(args[at - 1] ?? '')).forEach((target) => add(locate(target)));
    } else if (name === 'git') git(args, locate);
    else if (Object.hasOwn(FORMATS, name)) {
      if (!FORMATS[name](args)) return;
      const given = args.filter((arg) => !arg.startsWith('-')).map((arg) => locate(arg)).filter((file) => file && (GLOB.test(file) || fs.existsSync(file)));
      if (piped || !given.length) broad(cwd ?? root);
      for (const file of given) { if (GLOB.test(file)) broad(file.slice(0, file.search(GLOB)).replace(/[^\\/]*$/, '').replace(/(?<=.)[\\/]$/, '')); else if (isFolder(file)) broad(file); else add(file); }
    } else {
      outputsOf(name, args).forEach((target) => { if (target) add(locate(target)); });
      const other = lent(name, args);
      if (other) one(...other, { segments: [{ name: '', args: [], tokens: [] }], index: 0, locate, piped, cwd });
    }
  }

  function carry(name, args, locate) {
    const [sources, target] = ends(name, args);
    const from = sources.map((source) => locate(source));
    if (MOVE.includes(name)) from.forEach((file) => add(file));
    if (!target) return;
    const to = RENAME.includes(name) && from[0] ? path.resolve(path.dirname(from[0]), target) : locate(target);
    if (!to) return;
    const contents = (source) => ['xcopy', 'robocopy'].includes(name) || (name === 'rsync' ? /[\\/]\.?$/ : /[\\/]\.$/).test(source); // 폴더가 아니라 그 안의 것을 옮긴다
    for (const [index, file] of from.entries()) {
      if (file && contents(sources[index]) && isFolder(file)) {
        const inside = filesIn(file);
        if (inside) inside.forEach((item) => add(path.join(to, item))); else broad(to);
      } else if (!isFolder(to)) add(to);
      // 있는 폴더로 옮기면 그 안에 같은 이름으로 들어간다
      else if (file) (GLOB.test(file) && !fs.existsSync(file) ? fs.globSync(file.replace(/\\/g, '/')) : [file]).forEach((item) => add(path.join(to, path.basename(item))));
    }
  }

  function git(args, locate) {
    const call = gitCall(args);
    const at = call.global.findIndex((arg) => arg === '-C');
    const dir = at < 0 ? undefined : locate(call.global[at + 1] ?? '');
    const place = (target) => (target.startsWith(':') ? root : locate(target, dir));
    const { paths = [], folders = [], whole } = gitTouches(call, (target) => { const file = place(target); return Boolean(file) && (GLOB.test(target) || fs.existsSync(file)); });
    if (whole) scopes.add(root);
    folders.forEach((target) => broad(place(target)));
    for (const target of paths) { const file = place(target); if (file && (isFolder(file) || GLOB.test(file))) broad(GLOB.test(file) ? root : file); else add(file); }
  }
}
