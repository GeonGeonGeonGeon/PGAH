// 커밋하기 전 점검: node scripts/scan.js [--ok=괜찮은 글,…]
// 저장소에 올라갈 파일에 비밀값·개인 경로·프로젝트 이름이나 이 PC 의 자료(data/)가 섞였는지 본다. 아무것도 고치지 않는다. 새 버전 준비(release.js)도 이것을 쓴다.
// 읽지 못한 것이 있으면 없는 것으로 치지 않고 까닭을 알리며 멈춘다.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { base, data } from './launch.js';

const SHOWN = 40;
const raw = (...args) => execFileSync('git', ['-C', base, '-c', 'core.quotepath=off', ...args], { windowsHide: true, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
export const git = (...args) => { try { return raw(...args).toString('utf8').trim(); } catch { return ''; } };
const list = (...args) => raw(...args, '-z').toString('utf8').split('\0').filter(Boolean);

// ── 비밀값 ── [무엇, 줄에서 찾은 것들을 { text: 원문, show: 보여 줄 글 } 로 돌려주는 함수]. 원문은 다시 적지 않는다
const head = (text) => `${text.slice(0, 4)}…`;
// YOUR_TOKEN_HERE, <비밀번호>, ${TOKEN}, ****, 'x-hub-token' 처럼 값이 아니라 자리나 이름을 적은 것
const WORDS = /^(required|optional|undefined|null|none|true|false|string|boolean|number|value|enabled|disabled|redacted|changeme|change[-_]me)$/i;
const NAMED = /^(?:[a-z]+[-_.\s])*(?:password|passwd|passphrase|pass|pwd|pw|secret|token|key|credentials?)$/i;
const blank = (value) => /\$\{|\{\{|\$\(|<[^>]*>|\.{3}|…|\*{3}|x{6}/i.test(value) || /^(.)\1*$/u.test(value) || !/[A-Za-z0-9]/.test(value) || /^[A-Za-z_][\w.]*\(.*\)$/.test(value) || WORDS.test(value) || NAMED.test(value)
  || (/^[a-z_\s-]+$/i.test(value) && /(^|[-_\s])(your|example|sample|dummy|placeholder|insert|replace|here)([-_\s]|$)|^your/i.test(value));
const each = (pattern, pick) => (line, name) => [...line.matchAll(pattern)].map((match) => pick(match, line, name)).filter(Boolean);

const CODE = /\.(m?[jt]sx?|c[jt]s|vue|svelte|html?|css|py|rb|go|rs|java|kt|cs|php|c|h|cpp|swift|ps1)$/i;
const KEY = String.raw`(?<![\w-])((?:[\w-]*?(?:password|passwd|passphrase|[_-]pwd|secret|token|credential|(?:api|access|private|secret)[_-]?key))|비밀번호)\\*["'${'`'}]?\]?(\s*(?::=|=>|[:=])\s*)`;
// accesskey: 'accessKey' 처럼 이름에 이름을 이은 것은 값이 아니다
const plain = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const assigned = (key, value) => (plain(value) === plain(key) ? null : { text: value, show: `${key}=…` });
const quoted = each(new RegExp(String.raw`${KEY}\\*(["'${'`'}])((?:(?!\3)\S)+?)\\*\3`, 'gi'), ([, key, , , value]) => ((value.length >= 8 || (value.length >= 6 && /\d/.test(value) && /[a-z]/i.test(value))) && !blank(value) ? assigned(key, value) : null));
// 따옴표 없는 값(.env, yml, 메모). 코드에서는 변수나 함수 이름일 수 있어 가려 본다
const bare = each(new RegExp(String.raw`${KEY}([^\s"'${'`'}<>(){}\[\],;]+)`, 'gi'), (match, line, name) => {
  const [all, key, sign, value] = match;
  const [before, after] = [line.slice(0, match.index), line.slice(match.index + all.length)];
  if (/^[=$%!*~.]|^\/[\w.-]+(\/|$)|:\/\/|^\d{4}-\d\d/.test(value) || /^[([{<"'`]/.test(after) || blank(value)) return null;
  const [digit, name_] = [/\d/.test(value), /^[A-Za-z_$][\w$]*(\??\.[A-Za-z_$][\w$]*)*$/.test(value)];
  if (/^\d+$/.test(value) && /token|key$/i.test(key)) return null; // MAX_TOKEN=4096
  if (/^(process|os|import|env|config|this|self|req|request|options|settings|args|ctx|props)\??\./.test(value) || (value.includes('.') && name_ && !digit)) return null;
  const env = sign === '=' && /^[A-Z][A-Z0-9_]*$/.test(key);
  if (env) return value.length >= 4 && !(CODE.test(name) && name_ && !digit) ? assigned(key, value) : null;
  if (CODE.test(name) || value.length < 6) return null;
  const alone = /^[\s>*-]*(export |set )?\s*\\*["']?$/i.test(before) && /^\s*(#.*|\/\/.*)?$/.test(after);
  return digit || !name_ || alone ? assigned(key, value) : null;
});
const SECRETS = [
  ['비밀값', each(/(?<![A-Za-z0-9])(sk-(ant-|proj-)?[\w-]{20,}|[sr]k_(live|test)_[A-Za-z0-9]{10,}|gh[pousr]_\w{30,}|github_pat_\w{30,}|glpat-[\w-]{16,}|npm_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{10,}|AIza[\w-]{30,}|eyJ[\w-]{20,}\.[\w-]{20,}\.[\w-]{10,})/g, ([text]) => (blank(text) ? null : { text, show: head(text) }))],
  ['비밀 열쇠', each(/-----BEGIN [A-Z ]*PRIVATE KEY-----/g, ([text]) => ({ text, show: '-----BEGIN…' }))],
  ['비밀번호', quoted],
  ['비밀번호', bare],
  ['비밀번호', each(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@"'`]*:([^\s/"'`]+)@[^\s"'`@]/gi, ([, scheme, value]) => (blank(value) ? null : { text: value, show: `${scheme}…` }))],
  ['비밀값', each(/(\bauthorization\\*["'`]?\s*[:=]\s*\\*["'`]?)?\b(Bearer|Basic)\s+([\w.~+/=-]{8,})/gi, ([, named, kind, value]) => (blank(value) || !(named || (value.length >= 16 && /\d/.test(value))) ? null : { text: value, show: `${kind} …` }))],
];

// ── 개인 정보의 모양 ──
// 유닉스 꼴 경로가 시작하는 자리. 주소나 다른 경로의 가운데(example.com/c/…, src/c/…)는 뺀다. 코드 속 글의 줄바꿈 표시(\n) 바로 뒤는 시작으로 본다
const START = String.raw`(?:(?<![\p{L}\p{N}_.~%/\\)\]}*$-])|(?<=\\[nrt]))(?:file://)?`;
// Git Bash 꼴(/c/폴더, WSL·Cygwin 의 /mnt/c·/cygdrive/c)
const BASH = `${START}(?:/(?:mnt|cygdrive))?`;
// me·user 처럼 보기로 쓰는 이름은 뺀다. 이 PC 의 진짜 이름이 그것이면 아래의 '개인 폴더' 가 찾는다
const SAMPLE = String.raw`(?!(?:me|you|user|username|yourname|name|example|Shared)(?![\p{L}\p{N}_.-]))`;
const PERSON = String.raw`${SAMPLE}(?!\.\.\.|…)[^\\/\s"'<>|$%*{` + '`]+';
const texts = (pattern) => each(pattern, ([text]) => ({ text, show: text }));
const SHAPES = [
  ['개인 경로', texts(new RegExp(String.raw`\b[A-Za-z]:[\\/]+Users[\\/]+${SAMPLE}(?!<|\.\.\.|…)[^\\/\s"'<>|` + '`]+', 'giu'))],
  ['개인 경로', texts(new RegExp(`${BASH}/[a-z]/+Users/+${PERSON}`, 'giu'))],
  // 리눅스와 맥
  ['개인 경로', texts(new RegExp(String.raw`(?<!(?<![A-Za-z])[A-Za-z]:)${START}/(?:home|Users)/+${SAMPLE}[^\\/\s"'<>|$%*{}()\[\],;:` + '`]+', 'gu'))],
  // git@github.com 은 사람이 아니고, 주소의 '이름:비밀번호@' 는 위에서 본다
  ['메일 주소', texts(/(?<![\p{L}\p{N}_.+-])(?<!:\/\/[^\s/@]*:[^\s/@]*)(?!git@)[\p{L}\p{N}_.+-]+@(?!(?:[\w-]+\.)*example\.|users\.noreply\.)(?:[\p{L}\p{N}_-]+\.)+(?:com|net|org|io|dev|kr|edu|gov|ai|app|co|me|info|biz|jp|cn|tw|uk|us|de|fr|eu|ca|au|in|xyz|tech|cloud|한국)(?![\p{L}\p{N}_-]*[A-Za-z0-9])/giu)],
];

// ── 이 PC 의 것 ──
// 이름과 경로를 글자 그대로 찾아 그 자리의 글을 돌려준다. 긴 낱말의 한 토막에 걸리지 않게 영문은 낱말이 끊기는 곳만 본다('이름-app', 대문자로 이어 붙인 것, 뒤에 한글이 붙은 것은 찾는다)
function whole(line, wanted, { start }) {
  const [text, low] = [line.toLowerCase(), wanted.toLowerCase()];
  const joined = (a, b) => (/[a-z]/i.test(a) && /[a-z]/i.test(b) && !(/[a-z]/.test(a) && /[A-Z]/.test(b))) || (/\d/.test(a) && /\d/.test(b));
  for (let at = text.indexOf(low); at >= 0; at = text.indexOf(low, at + 1)) {
    const found = line.slice(at, at + low.length);
    const free = !start || !joined(line[at - 1] ?? '', found[0]) || /\\[nrt]$/.test(line.slice(0, at));
    if (free && !joined(found.at(-1), line[at + low.length] ?? '')) return found;
  }
  return null;
}
// 'C:\일\내 가게' 를 Git Bash 꼴로 적은 것. 빈칸 앞에는 \ 가 붙기도 한다. 드라이브 전체는 /c/ 만 남아 아무 글이나 걸리므로 찾지 않는다
function bashForm(text) {
  const [, drive, rest] = /^([a-z]):[\\/]+(.*[^\\/])[\\/]*$/i.exec(text) ?? [];
  if (!drive) return null;
  const letters = (part) => [...part].map((letter) => `${/[\p{L}\p{N}_.-]/u.test(letter) ? '' : String.raw`\\*`}${RegExp.escape(letter)}`).join('');
  return new RegExp(`${BASH}/${drive}/+${rest.split(/[\\/]+/).map(letters).join('/+')}(?![A-Za-z0-9_-])`, 'iu');
}
// rules 는 [무엇, 줄에서 찾은 글을 돌려주는 함수, 글의 길이], stuck 은 읽지 못한 것, notes 는 알릴 것
function mine() {
  const found = [['설치 폴더', path.resolve(base)], ['개인 폴더', os.homedir()], ['git 이름', git('config', 'user.name')], ['git 메일', git('config', 'user.email')]];
  const [stuck, notes] = [[], []];
  try { found.push(['화면 열쇠', fs.readFileSync(path.join(data, 'ui-key'), 'utf8').trim()]); } catch (error) {
    if (error.code !== 'ENOENT') stuck.push(`${path.join(data, 'ui-key')} 를 읽지 못해 화면 열쇠가 섞였는지 보지 못했습니다(${reason(error)})`);
  }
  const file = path.join(data, 'hub.db');
  if (fs.existsSync(file)) {
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const projects = db.prepare('SELECT name, path FROM projects').all().filter((project) => path.resolve(project.path).toLowerCase() !== path.resolve(base).toLowerCase());
      for (const { name, path: folder } of projects) found.push(['프로젝트 이름', name], ['프로젝트 경로', folder]);
      const short = [...new Set(projects.map(({ name }) => name).filter((name) => [...name].length === 1))];
      if (short.length) notes.push(`한 글자인 프로젝트 이름(${short.join(', ')})은 평범한 글이 마구 걸려 찾지 않았습니다. 그 이름이 들어갔는지는 직접 봐 주세요`);
    } catch (error) {
      stuck.push(`${file} 를 읽지 못해 프로젝트 이름과 경로가 섞였는지 보지 못했습니다(${reason(error)}). 허브를 껐다 켠 뒤 다시 점검하고, 그래도 같으면 ${path.join(data, 'backups')} 의 것으로 되돌려 주세요`);
    } finally { db?.close(); }
  }
  const rules = found.filter(([, text]) => [...(text ?? '')].length > 1).flatMap(([what, text]) => {
    const forms = [...new Set([text, text.replaceAll('\\', '/'), text.replaceAll('\\', '\\\\')])];
    const bash = bashForm(text);
    return [...forms.map((form) => [what, (line) => whole(line, form, { start: /이름/.test(what) }), text.length]), ...(bash ? [[what, (line) => bash.exec(line)?.[0], text.length]] : [])];
  });
  return { rules, stuck, notes };
}

// ── 파일 읽기 ──
function reason(error) {
  if (['EACCES', 'EPERM', 'EBUSY'].includes(error.code)) return '다른 프로그램이 쓰고 있거나 볼 권한이 없습니다';
  if (error.code === 'ERR_SQLITE_ERROR') return error.errcode === 5 ? '다른 프로그램이 쓰고 있습니다' : '파일이 깨졌거나 허브의 자료가 아닙니다';
  return `오류 ${error.code ?? error.message}`;
}
// 글이면 { text }, 그림처럼 글이 아니면 { parts: 글로 읽어 본 것들 }. 메모장의 UTF-16 과 옛 한글(CP949) 파일도 글로 읽는다
function decode(buffer) {
  const wide = (bytes) => new TextDecoder('utf-16le').decode(bytes);
  const swapped = () => Buffer.from(buffer.subarray(0, buffer.length - (buffer.length % 2))).swap16();
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return { text: wide(buffer) };
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return { text: wide(swapped()) };
  if (!buffer.includes(0)) {
    try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer) }; } catch { return { text: new TextDecoder('euc-kr').decode(buffer) }; }
  }
  const zeros = [0, 0];
  const size = Math.min(buffer.length, 4096);
  for (let i = 0; i < size; i += 1) if (!buffer[i]) zeros[i % 2] += 1;
  if (zeros[1] > size / 10 && zeros[1] > zeros[0] * 8) return { text: wide(buffer) };
  if (zeros[0] > size / 10 && zeros[0] > zeros[1] * 8) return { text: wide(swapped()) };
  return { parts: [buffer.toString('utf8'), wide(buffer), wide(buffer.subarray(1))] };
}

// 걸리거나 보지 못한 것을 { problem: 보여 줄 글 | '', count: 본 파일 수, notes: 알릴 것 } 로 돌려준다
export function scan(fine = []) {
  let files;
  try { files = list('ls-files', '-co', '--exclude-standard'); } catch { files = []; }
  files = [...new Set(files)].filter((name) => fs.lstatSync(path.join(base, name), { throwIfNoEntry: false }));
  if (!files.length) return { problem: 'git 저장소의 파일을 읽지 못했습니다', count: 0, notes: [] };
  const { rules, stuck, notes } = mine();
  const allowed = new Set(fine.map((text) => text.toLowerCase()));
  const ok = (text) => allowed.has(text.toLowerCase());
  const found = new Set();

  // 비밀값은 다른 것을 찾기 전에 지운다. 그 안의 글이 메일이나 이름으로 걸려 원문이 보이지 않게 한다
  const hide = (line, name) => {
    const secrets = SECRETS.flatMap(([what, find]) => find(line, name).map((hit) => [what, hit]));
    return { secrets, rest: secrets.reduce((text, [, hit]) => text.replaceAll(hit.text, ' … '), line) };
  };
  const look = (name, buffer, where = '') => {
    const { text, parts } = decode(buffer);
    const place = hide(name, '').rest;
    const add = (at, what, show) => found.add(`  ${place}${at}${where}  ${what}  ${show}`);
    const check = (line, at) => {
      const { secrets, rest } = hide(line, name);
      for (const [what, hit] of secrets) if (!ok(hit.text)) add(at, what, hit.show);
      for (const [what, find] of SHAPES) for (const hit of find(rest, name)) if (!ok(hit.text)) add(at, what, hit.show);
      for (const [what, find] of rules) { const hit = find(rest); if (hit && !ok(hit)) add(at, what, /열쇠/.test(what) ? head(hit) : hit); }
    };
    check(name, ' (파일 이름)');
    if (text !== undefined) for (const [index, line] of text.split('\n').entries()) check(line, `:${index + 1}`);
    // 글이 아닌 파일에서는 이 PC 의 것만 찾는다. 짧은 글은 우연히 맞는다
    else for (const part of parts) for (const [what, find, length] of rules) { const hit = length >= 4 && find(part); if (hit && !ok(hit)) add(' (글이 아닌 파일)', what, /열쇠/.test(what) ? head(hit) : hit); }
  };
  const read = (name, work, where) => {
    let buffer;
    try { buffer = work(); } catch (error) { stuck.push(`${hide(name, '').rest}${where ?? ''} 를 읽지 못했습니다(${reason(error)})`); return; }
    look(name, buffer, where);
  };

  // 올리지 않기로 한 것이 억지로 더해졌거나, .gitignore 가 바뀌어 data/ 가 섞인 것
  const tracked = (...args) => { try { return list(...args); } catch { stuck.push(`git 이 답하지 않아 다 보지 못했습니다(git ${args[0]})`); return []; } };
  for (const name of new Set([...tracked('ls-files', '-ci', '--exclude-standard'), ...files.filter((item) => /^data\//i.test(item))])) found.add(`  ${name}  이 PC 의 자료(올리지 않는 폴더)`);
  const inner = new Set();
  for (const name of files) {
    const place = path.join(base, name);
    const stat = fs.lstatSync(place, { throwIfNoEntry: false });
    if (stat?.isDirectory()) { inner.add(name.replace(/\/$/, '')); continue; }
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i += 1) { const folder = parts.slice(0, i).join('/'); if (!inner.has(folder) && fs.existsSync(path.join(base, folder, '.git'))) inner.add(folder); }
    read(name, () => (stat?.isSymbolicLink() ? Buffer.from(fs.readlinkSync(place)) : fs.readFileSync(place)));
  }
  for (const folder of inner) stuck.push(`${folder}/ 는 안에 따로 만든 git 저장소라 다 볼 수 없습니다. 설치 폴더 밖으로 옮기거나, 올리지 않을 것이면 .gitignore 에 적어 주세요`);
  // git add 한 뒤 다시 고친 파일은 커밋되는 내용이 폴더의 것과 다르다
  const later = new Set(tracked('diff', '--name-only'));
  for (const name of tracked('diff', '--cached', '--name-only', '--diff-filter=d')) if (later.has(name) && !inner.has(name)) read(name, () => raw('show', `:${name}`), ' (git add 해 둔 내용)');

  const more = found.size > SHOWN ? `\n  … 외 ${found.size - SHOWN}곳` : '';
  const problem = [
    stuck.length ? `점검하지 못한 것이 있어 통과시키지 않았습니다.\n${stuck.map((text) => `  ${text}`).join('\n')}` : '',
    found.size ? `올리면 안 되는 것이 ${files.length}개 파일 중에 있습니다.\n${[...found].slice(0, SHOWN).join('\n')}${more}\n지우거나, 올려도 되는 글이면 --ok=글 을 붙여 다시 실행하세요` : '',
  ].filter(Boolean);
  return { count: files.length, notes, problem: problem.length ? [...problem, ...notes].join('\n') : '' };
}
export const fineArgs = () => (process.argv.find((arg) => arg.startsWith('--ok=')) ?? '--ok=').slice(5).split(',').filter(Boolean);
export const cleanText = (count, notes = []) => [`✓ 올라갈 파일 ${count}개에 비밀값·개인 경로·프로젝트 이름이 없습니다`, ...notes.map((text) => `! ${text}`)].join('\n');

if (import.meta.main) {
  const { problem, count, notes } = scan(fineArgs());
  if (problem) { console.error(problem); process.exitCode = 1; } else console.log(cleanText(count, notes));
}
