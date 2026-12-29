// 새 버전 준비: node scripts/release.js 0.2.0 [--ok=괜찮은 글,…]
// 저장소에 올라갈 파일을 점검하고(scan.js), 바뀐 점과 버전 번호를 맞추고, 시험까지 돌린 뒤 멈춘다.
// 커밋·태그·push 는 사용자가 한다. 칠 명령만 보여 준다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { notesOf } from './changelog.js';
import { base } from './launch.js';
import { cleanText, fineArgs, git, scan } from './scan.js';

const stop = (text) => { console.error(`\n멈췄습니다. ${text}`); process.exit(1); };
const version = process.argv[2] ?? '';
if (!/^\d+\.\d+\.\d+$/.test(version)) stop('버전을 1.2.3 처럼 적어 주세요: node scripts/release.js 0.2.0');

const { problem, count, notes: seen } = scan(fineArgs());
if (problem) stop(problem);
console.log(cleanText(count, seen));

const notes = notesOf(base, version);
if (!notes) stop(`CHANGELOG.md 에 \`## ${version}\` 제목과 바뀐 점을 적어 주세요. 업데이트한 화면에 그대로 보입니다`);
const tag = `v${version}`;
const tags = `${git('tag')}\n${git('ls-remote', '--tags', '--refs', 'origin').replace(/^.*refs\/tags\//gm, '')}`.split('\n').filter((item) => /^v\d+\.\d+\.\d+$/.test(item));
const order = (a, b) => a.localeCompare(b, 'en', { numeric: true });
const top = tags.sort(order).at(-1);
if (top && order(tag, top) <= 0) stop(`이미 ${top} 이 있습니다. 더 높은 번호로 해 주세요`);
console.log(`✓ 바뀐 점\n${notes.replace(/^/gm, '    ')}`);

for (const name of ['package.json', 'package-lock.json']) {
  const file = path.join(base, name);
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  json.version = version;
  if (json.packages) json.packages[''].version = version;
  fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}
console.log(`✓ 버전 번호 ${version}`);
const run = (what, args) => { const result = spawnSync(process.execPath, args, { cwd: base, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28 }); if (result.status !== 0) stop(`${what} 실패\n${`${result.stdout}\n${result.stderr}`.trim().slice(-4000)}`); console.log(`✓ ${what}`); };
run('화면 빌드', ['scripts/prepare.js', '--page']); // vite 를 바로 부르면 빌드 표시가 지워져, 켜져 있는 허브가 화면이 옛것이라고 알린다
run('자동 시험', ['--test', 'test/*.test.js']);

console.log(`
준비됐습니다. git status 로 확인한 뒤 직접 실행하세요. 마지막 줄을 실행하면 설치된 허브들이 하루 안에 저절로 업데이트합니다.

  git add -A
  git commit -m "${tag}"
  git tag ${tag}
  git push --atomic origin ${git('branch', '--show-current') || 'main'} ${tag}`);
