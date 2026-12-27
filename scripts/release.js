// 새 버전 준비: node scripts/release.js 0.2.0 [--ok=괜찮은 글,…]
// 저장소에 올라갈 파일에 비밀값·개인 경로·프로젝트 이름이 섞였는지 보고, 바뀐 점과 버전 번호를 맞추고, 시험까지 돌린 뒤 멈춘다.
// 커밋·태그·push 는 사용자가 한다. 칠 명령만 보여 준다.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { notesOf } from './changelog.js';
import { base, data } from './launch.js';

const stop = (text) => { console.error(`\n멈췄습니다. ${text}`); process.exit(1); };
const git = (...args) => { try { return execFileSync('git', ['-C', base, '-c', 'core.quotepath=off', ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const version = process.argv[2] ?? '';
const fine = (process.argv.find((arg) => arg.startsWith('--ok=')) ?? '--ok=').slice(5).split(',').filter(Boolean);
if (!/^\d+\.\d+\.\d+$/.test(version)) stop('버전을 1.2.3 처럼 적어 주세요: node scripts/release.js 0.2.0');

const SECRETS = [
  ['비밀값', /\b(sk-(ant-|proj-)?[\w-]{20,}|gh[pousr]_\w{30,}|github_pat_\w{30,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{10,}|AIza[\w-]{30,}|eyJ[\w-]{20,}\.[\w-]{20,}\.[\w-]{10,})/],
  ['비밀 열쇠', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['비밀번호', /\b(password|passwd|secret|api[_-]?key|token)\b["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i],
  ['개인 경로', /\b[A-Za-z]:[\\/]+Users[\\/]+(?!<|\.\.\.|…)[^\\/\s"'`<>|]+/i],
  ['메일 주소', /[\w.+-]+@(?!example\.|users\.noreply\.)[\w-]+\.(com|net|org|io|dev|kr)\b/i],
];
// 이 PC 의 것. 글자 그대로 찾는다
function mine() {
  const list = [['설치 폴더', path.resolve(base)], ['개인 폴더', os.homedir()], ['git 이름', git('config', 'user.name')], ['git 메일', git('config', 'user.email')]];
  try { list.push(['화면 열쇠', fs.readFileSync(path.join(data, 'ui-key'), 'utf8').trim()]); } catch { /* 아직 켠 적 없음 */ }
  const file = path.join(data, 'hub.db');
  if (fs.existsSync(file)) {
    const db = new DatabaseSync(file, { readOnly: true });
    try { for (const project of db.prepare('SELECT name, path FROM projects').all()) if (path.resolve(project.path).toLowerCase() !== path.resolve(base).toLowerCase()) list.push(['프로젝트 이름', project.name], ['프로젝트 경로', project.path]); } finally { db.close(); }
  }
  return list.filter(([, text]) => text?.length > 1).flatMap(([what, text]) => [...new Set([text, text.replaceAll('\\', '/'), text.replaceAll('\\', '\\\\')])].map((form) => [what, form.toLowerCase()]));
}

const files = git('ls-files', '-co', '--exclude-standard').split('\n').filter((name) => name && fs.existsSync(path.join(base, name)));
if (!files.length) stop('git 저장소의 파일을 읽지 못했습니다');
const own = mine();
const found = [];
for (const name of files) {
  const text = fs.readFileSync(path.join(base, name));
  if (text.includes(0)) continue;
  for (const [index, line] of [name, ...text.toString('utf8').split('\n')].entries()) {
    const hits = [...SECRETS.map(([what, pattern]) => [what, pattern.exec(line)?.[0]]), ...own.map(([what, value]) => [what, line.toLowerCase().includes(value) ? value : null])];
    for (const [what, hit] of hits) if (hit && !fine.includes(hit)) found.push(`  ${name}${index ? `:${index}` : ' (파일 이름)'}  ${what}  ${/비밀|열쇠/.test(what) ? `${hit.slice(0, 8)}…` : hit}`);
  }
}
if (found.length) stop(`올리면 안 되는 것이 ${files.length}개 파일 중에 있습니다.\n${[...new Set(found)].slice(0, 40).join('\n')}\n지우거나, 올려도 되는 글이면 --ok=글 을 붙여 다시 실행하세요`);
console.log(`✓ 올라갈 파일 ${files.length}개에 비밀값·개인 경로·프로젝트 이름이 없습니다`);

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
run('화면 빌드', ['node_modules/vite/bin/vite.js', 'build', 'web']);
run('자동 시험', ['--test', 'test/*.test.js']);

console.log(`
준비됐습니다. git status 로 확인한 뒤 직접 실행하세요. 마지막 줄을 실행하면 설치된 허브들이 하루 안에 저절로 업데이트합니다.

  git add -A
  git commit -m "${tag}"
  git tag ${tag}
  git push --atomic origin ${git('branch', '--show-current') || 'main'} ${tag}`);
