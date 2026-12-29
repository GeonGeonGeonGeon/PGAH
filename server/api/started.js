// 서버가 어떤 코드로 켜졌는지. index.js 가 나머지 코드를 불러오기 전에 이것부터 열어, 켜지는 도중에 바뀐 파일도 stale.js 가 알아보게 한다.
// 이 파일을 불러오는 것은 이 파일이 적기 전에 읽히므로 node 기본 모듈만 쓴다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 서버가 켜질 때 읽는 것. 서버가 scripts/ 의 다른 파일을 불러오게 되면 더한다(test/stale.test.js 가 빠진 것을 찾는다).
// scripts/ 의 나머지는 부를 때마다 새로 열리므로 재시작과 상관없다
export const SERVER = ['server', 'prompts', 'config', 'package.json', 'scripts/changelog.js', 'scripts/launch.js', 'scripts/prepare.js'];

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

// 줄바꿈만 바뀐 것과, package.json 에서 서버가 쓰지 않는 칸은 바뀐 것으로 보지 않는다
export function hashOf(name, data) {
  const text = data.toString('latin1').replaceAll('\r\n', '\n');
  if (name !== 'package.json') return sha(text);
  try { const { scripts, description, engines, devDependencies, ...rest } = JSON.parse(text); return sha(JSON.stringify(rest)); } catch { return sha(text); }
}
// files 는 [이름, 해시] 목록
export const sumOf = (files) => sha(files.map(([name, hash]) => `${name} ${hash}`).sort().join('\n'));

// 지금 폴더의 서버 코드. 잠기거나 지워지는 중이라 읽지 못했으면 null
function filesNow(base) {
  const files = [];
  const add = (name) => {
    const full = path.join(base, name);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (stat?.isDirectory()) for (const child of fs.readdirSync(full)) add(`${name}/${child}`);
    else if (stat) files.push([name, hashOf(name, fs.readFileSync(full))]);
  };
  try { SERVER.forEach(add); } catch { return null; }
  return files;
}
export function codeNow(base) { const files = filesNow(base); return files && sumOf(files); }

const BASE = path.join(import.meta.dirname, '..', '..');
const before = filesNow(BASE);
const known = new Map(before);
let changed = false;
// 그 뒤에 불러오는 코드가 적은 것과 다른지 본다. 고쳤다가 되돌린 것은 앞뒤만 견주면 보이지 않는다. 들여다보기만 하므로 이 기능이 없거나 틀려도 서버는 그대로 켜진다
const watch = module.registerHooks?.({
  load(url, context, next) {
    const result = next(url, context);
    try {
      const name = path.relative(BASE, fileURLToPath(url)).replaceAll('\\', '/');
      if (known.has(name) && hashOf(name, Buffer.from(result.source)) !== known.get(name)) changed = true;
    } catch { /* node 의 모듈처럼 파일이 아닌 것 */ }
    return result;
  },
});

// 불러오기 전의 모습. 다른 내용을 불러왔으면 어떤 폴더의 모습과도 같지 않은 값이다. 모두 불러온 뒤에 한 번 부른다
export function startedWith() {
  watch?.deregister();
  return changed ? '바뀜' : before && sumOf(before);
}
