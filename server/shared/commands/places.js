// 셸이 쓰는 경로 글이 어디를 가리키는가: 프로젝트 안, 컴퓨터의 임시 폴더, 링크를 푼 진짜 자리.
import fs from 'node:fs';
import os from 'node:os';
import { WIN, path } from './parse.js';

// ── 컴퓨터의 임시 폴더 ── 가리키는 글은 셸마다 뜻이 다르다. PowerShell 에서 $TEMP 는 빈 값이고 /tmp 는 C:\tmp 다
export const TEMPS = [os.tmpdir(), ...(WIN ? [] : ['/tmp', '/var/tmp'])];
try { TEMPS.push(fs.realpathSync.native(TEMPS[0])); } catch { /* 임시 폴더가 없음 */ }
const TEMP_NAME = { bash: /^\$(?:(TE?MP|TMPDIR)(?=\/|$)|\{(TE?MP|TMPDIR)\})/, powershell: /^\$(?:env:(te?mp)(?=[\\/]|$)|\{env:(te?mp)\})/i, cmd: /^%(te?mp)%/i };
// 임시 폴더 변수를 읽기만 하는가. 값을 바꾸는 듯하면 어디인지 믿지 않는다
export const keepsTemp = (command) => !/env:[\\/]*te?mp\b|(?<![\\/\w.-])(te?mp|tmpdir)\b(?![\\/\w.-])/i
  .test(String(command).replace(/(\$(env:)?(te?mp|tmpdir)\b|\$\{(env:)?(te?mp|tmpdir)\})(?!\s*\+?=)|%te?mp%/gi, ''));
export const underTemp = (file) => TEMPS.find((dir) => isInside(file, dir));
// 'T=$(mktemp -d)' 로 한 번만 담은 변수의 이름들. 임시 폴더에 새로 만든 것이라 지워도 된다
export const madeTemp = (command) => [...String(command).matchAll(/(?<![\w$])(\w+)=["']?(?:\$\(|`)\s*mktemp(?:\s+-(?:d|q|dq|qd|-directory|-quiet))*\s*[)`]/g)].map(([, name]) => name)
  .filter((name) => String(command).match(new RegExp(`(?<![\\w$]|\\$\\{)${name}(?!\\w)`, 'g')).length === 1);

// 임시 폴더 안의 이름이 분명한 것인가. 임시 폴더 자체와 전체, 프로젝트가 든 폴더, 링크를 따라 밖으로 나가는 것은 아니다
export function namedInTemp(file, root) {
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
export function realPlace(file, through = false) {
  for (let at = through ? file : path.dirname(file); ; at = path.dirname(at)) {
    try { return path.join(fs.realpathSync.native(at), path.relative(at, file)); } catch { if (at === path.dirname(at)) return file; } // 아직 없으면 있는 데까지 올라가 본다
  }
}

export const staysIn = (root, cwd) => (target) => { const file = resolveShellPath(target, cwd); return Boolean(file) && isInside(file, root); };

// '*' 와 '?' 로 적은 이름이 무엇에 맞는지 보는 식
export const globOf = (text) => new RegExp(`^${String(text).replace(/\[[^\]]*\]?/g, '?').replace(/[.+^${}()|\]\\]/g, '\\$&').replace(/\*/g, '[^]*').replace(/\?/g, '.')}$`, 'i');
