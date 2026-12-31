// 자료나 작업 사본을 설치 폴더 안에 두면(HUB_DATA, HUB_COPIES) 허브 저장소에 새 파일로 보이고 업데이트도 막힌다. git 이 그것만 보지 않게 한다.
// 허브만 쓰는 폴더면 그 안의 .gitignore 로 통째로 가린다. 저장소의 파일이 함께 있는 폴더(설치 폴더 자체도)면 허브가 만드는 이름만
// 이 클론에만 있는 .git/info/exclude 에 적는다. 추적하는 파일은 고치지 않고, 나중에 더한 코드는 그대로 보인다.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// 자료 폴더의 맨 위에 생기는 것. 새로 만들게 되면 더한다(test/repo-clean.test.js 가 빠진 것을 찾는다)
export const DATA = ['hub.db*', 'ui-key', 'stopped', 'prepare.lock', 'codex-hooks.json',
  ...['agents', 'attachments', 'backups', 'copies', 'helper', 'left', 'logs', 'outputs', 'reads', 'runs', 'snapshots', 'update'].map((name) => `${name}/`)];
// 작업 사본의 자리에 생기는 폴더의 이름(runner/workcopy.js 의 placeFor)
const COPIES = `${'[0-9a-f]'.repeat(8)}/`;

// git 이 없거나 저장소가 아니면 null. 허브가 AI 에 건 git 설정은 물려받지 않는다
function git(base, ...args) {
  try {
    return execFileSync('git', ['-C', base, ...args], {
      encoding: 'utf8', windowsHide: true, timeout: 10_000, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
    });
  } catch { return null; }
}
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };

function exclude(base, inner, names) {
  const found = git(base, 'rev-parse', '--show-prefix', '--git-path', 'info/exclude');
  if (found === null) return;
  const [prefix, name] = found.split(/\r?\n/);
  const folder = `/${prefix}${inner && `${inner}/`}`.replace(/[\\*?[\]]/g, '\\$&');
  const file = path.resolve(base, name);
  const text = read(file) ?? '';
  const known = new Set(text.split(/\r?\n/));
  const missing = names.map((item) => folder + item).filter((line) => !known.has(line));
  if (!missing.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}# PGAH: 설치 폴더 안에 둔 이 PC 의 자료\n${missing.join('\n')}\n`);
}

function hide(base, folder, namesFor) {
  const place = path.relative(base, path.resolve(folder));
  const inner = place.replaceAll(path.sep, '/');
  if (path.isAbsolute(place) || ['..', 'data'].includes(inner.split('/')[0])) return; // 바깥이거나, 저장소의 .gitignore 에 이미 있다
  const own = path.join(base, place, '.gitignore');
  const tracked = (git(base, 'ls-files', '-z', '--', inner ? `:(literal,icase)${inner}` : '.') ?? '').split('\0').filter(Boolean);
  if (inner && !tracked.length && read(own) === null) {
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.writeFileSync(own, '*\n');
  } else if (!inner || read(own)?.trim() !== '*') exclude(base, inner, namesFor(tracked.map((name) => name.slice(inner && inner.length + 1))));
}

export function keepUnseen({ base, data, copies = null }) {
  hide(base, data, () => DATA);
  // 코드 폴더가 안에 있으면 사본의 이름만, 없으면 폴더를 모두 가린다
  if (copies) hide(base, copies, (tracked) => [tracked.some((name) => name.includes('/')) ? COPIES : '*/']);
}
