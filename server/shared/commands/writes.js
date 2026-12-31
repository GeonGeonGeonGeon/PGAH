// 셸로 파일 내용을 쓰는 명령 찾기.
import { codeAt, givenAt, temporary, writtenBy } from '../embedded.js';
import { CODE } from '../hidden.js';
import { gitCall } from './git.js';
import { NULL_TARGET, flatten, has, powershellFlag, programName } from './parse.js';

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
