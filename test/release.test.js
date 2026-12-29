// 새 버전 준비: 올리면 안 되는 것이 섞였으면 멈추고, 준비가 끝나도 커밋하지 않는다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { markPrepared, pending } from '../scripts/prepare.js';
import { Store } from '../server/store/db.js';

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// 허브가 켠 AI 가 시험을 돌리면 커밋을 막는 설정(GIT_CONFIG_*)이 물려 온다. 임시 저장소에서 도는 것에만 빼고 준다
const tempEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_CONFIG_/i.test(key)));

// 화면 빌드의 대역. 진짜 vite 처럼 dist 를 비우고 새로 쓴다
const VITE = "const fs = require('fs'); fs.rmSync('web/dist', { recursive: true, force: true }); fs.mkdirSync('web/dist'); fs.writeFileSync('web/dist/index.html', '새 화면');";

// 프로젝트가 등록된 허브 저장소를 임시 폴더에 만든다
function makeBase(t, projects) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 시험 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(base, name)), { recursive: true }); fs.writeFileSync(path.join(base, name), text); };
  const git = (...args) => spawnSync('git', ['-c', 'user.name=시험', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: base, encoding: 'utf8', env: tempEnv }).stdout.trim();
  const run = (script, ...args) => { const { HUB_DATA, HUB_PORT, NODE_TEST_CONTEXT, ...env } = tempEnv; const result = spawnSync(process.execPath, [`scripts/${script}.js`, ...args], { cwd: base, encoding: 'utf8', env }); return { code: result.status, text: result.stdout + result.stderr }; };
  const release = (...args) => run('release', ...args);
  const version = (name) => JSON.parse(fs.readFileSync(path.join(base, name), 'utf8')).version;
  for (const name of ['scripts/release.js', 'scripts/scan.js', 'scripts/changelog.js', 'scripts/launch.js', 'scripts/prepare.js', 'config/defaults.json']) write(name, fs.readFileSync(path.join(SOURCE, name)));
  write('.gitignore', 'data/\nnode_modules/\n');
  write('package.json', '{"version":"0.1.0","type":"module"}');
  write('package-lock.json', '{"version":"0.1.0","packages":{"":{"version":"0.1.0"}}}');
  write('CHANGELOG.md', '# 바뀐 점\r\n\r\n## 0.2.0\r\n\r\n- 새 기능\r\n\r\n## 0.1.0\r\n\r\n- 처음\r\n');
  write('web/src/main.jsx', '1');
  write('node_modules/vite/package.json', '{"type":"commonjs"}');
  write('node_modules/vite/bin/vite.js', VITE);
  write('test/a.test.js', "import { test } from 'node:test';\ntest('a', () => {});\n");
  const store = new Store(path.join(base, 'data', 'hub.db'));
  store.tx(() => { for (const [name, folder] of projects) store.insert('projects', { name, path: folder, created_at: 1 }); });
  store.close();
  git('init', '-q', '-b', 'main');
  return { base, write, git, run, release, version };
}

test('비밀값·개인 경로·프로젝트 이름이 있으면 멈추고, 없으면 번호를 맞춘 뒤 칠 명령만 보인다', { timeout: 60_000 }, (t) => {
  const { base, write, git, run, release, version } = makeBase(t, [['비밀 쇼핑몰', 'D:\\일\\shop']]);

  assert.match(release('0.2').text, /1\.2\.3 처럼/);
  const token = `gh${'p'}_${'a1B2'.repeat(9)}`;
  for (const [text, what] of [[`const key = '${token}';`, /몰래\.txt:1 {2}비밀값 {2}ghp_/], [`x\nC:\\${'Users'}\\kim\\work`, /몰래\.txt:2 {2}개인 경로/], ['비밀 쇼핑몰의 주문', /프로젝트 이름/], ['"D:/일/shop/a.js"', /프로젝트 경로/], [`${'kim'}@${'some'}.com`, /메일 주소/], [base, /설치 폴더/]]) {
    write('몰래.txt', text);
    const stopped = release('0.2.0');
    assert.equal(stopped.code, 1, text);
    assert.match(stopped.text, what);
    assert.ok(!stopped.text.includes(token), '비밀값을 다시 적지 않는다');
    const looked = run('scan');
    assert.deepEqual([looked.code, looked.text.trim()], [1, stopped.text.replace('멈췄습니다. ', '').trim()], '커밋만 할 때의 점검도 같은 것을 찾는다');
  }
  assert.equal(version('package.json'), '0.1.0', '걸리면 번호를 바꾸지 않는다');
  write('몰래.txt', '괜찮은 글');
  assert.match(release('0.3.0').text, /`## 0\.3\.0` 제목과 바뀐 점을/);
  const clean = run('scan');
  assert.deepEqual([clean.code, version('package.json'), version('package-lock.json')], [0, '0.1.0', '0.1.0'], clean.text);
  assert.match(clean.text, /✓ 올라갈 파일 \d+개/);

  // Git Bash 꼴로 적은 경로. 이 시험 파일이 점검에 걸리지 않게 나눠 적는다
  const bash = base.replace(/^(\w):/, (_, drive) => `/${drive.toLowerCase()}`).replaceAll('\\', '/');
  const [users, shop] = [`/c/${'Users'}/kim`, '/d/일/shop'];
  const caught = [[`cd ${users}/work`, '개인 경로'], [`PATH=/usr/bin:${users}/bin`, '개인 경로'], [`/mnt${users}`, '개인 경로'], [`file://${users}/a.html`, '개인 경로'], [`'cd x\\n${users.toUpperCase()}'`, '개인 경로'],
    [`cd ${shop} && ls`, '프로젝트 경로'], [`"${shop.toUpperCase()}/a.js"`, '프로젝트 경로'], [`${shop}에서 돌린다`, '프로젝트 경로'], [`/cygdrive${shop}`, '프로젝트 경로'],
    [`cd "${bash}/server"`, '설치 폴더'], [`cd ${bash.replaceAll(' ', '\\ ')}/server`, '설치 폴더']];
  write('몰래.txt', caught.map(([text]) => text).join('\n'));
  const seen = run('scan').text;
  for (const [index, [text, what]] of caught.entries()) assert.ok(seen.includes(`몰래.txt:${index + 1}  ${what}  `), `${text}\n${seen}`);
  assert.equal(release('0.2.0').text.replace('멈췄습니다. ', '').trim(), seen.trim(), '새 버전 준비도 같은 것을 찾는다');
  // 주소, 다른 경로의 가운데, 이름이 더 긴 폴더, 자리만 적은 것
  write('몰래.txt', [`https://example.com${users}`, `https://example.com${shop}`, `src${users}`, `.${shop}/a.js`, `$ROOT${shop}`, `${shop}ping/a.js`, `${shop}-old`, '/c/Users/<이름>/a', '/c/Users/$USER/a', '/c/Users/...', '/c/Users 아래', 'cmd /d /s /c dir', '/a/b/c /d/일', 's/c/d/g'].join('\n'));
  const plain = run('scan');
  assert.equal(plain.code, 0, plain.text);

  // git add 한 뒤 폴더의 것만 고치면 커밋에는 앞의 내용이 들어간다
  write('몰래.txt', `const key = '${token}';`);
  git('add', '몰래.txt');
  write('몰래.txt', '괜찮은 글');
  assert.match(run('scan').text, /몰래\.txt:1 \(git add 해 둔 내용\) {2}비밀값 {2}ghp_/);
  git('add', '몰래.txt');
  assert.equal(run('scan').code, 0);
  // 이 PC 의 자료를 억지로 더하거나 .gitignore 에서 빠뜨린 것
  write('data/agents/가게/화면.md', '기억');
  git('add', '-f', 'data/agents');
  assert.match(run('scan').text, /data\/agents\/가게\/화면\.md {2}이 PC 의 자료/);
  git('rm', '-rq', '--cached', 'data');
  write('.gitignore', 'node_modules/\n');
  assert.match(run('scan').text, /data\/hub\.db {2}이 PC 의 자료/);
  write('.gitignore', 'data/\nnode_modules/\n');

  const done = release('0.2.0');
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /- 새 기능[\s\S]*✓ 자동 시험[\s\S]*git commit -m "v0\.2\.0"\n {2}git tag v0\.2\.0\n {2}git push --atomic origin main v0\.2\.0/);
  assert.deepEqual([version('package.json'), version('package-lock.json')], ['0.2.0', '0.2.0']);
  assert.equal(git('log', '--oneline'), '', '커밋은 사용자가 한다');
  git('add', '-A'); git('commit', '-qm', 'v0.2.0'); git('tag', 'v0.2.0');
  assert.match(release('0.2.0').text, /이미 v0\.2\.0 이 있습니다/);
});

test('준비가 끝나면 화면이 새것으로 적혀 재시작 알림이 뜨지 않고, 화면이나 시험이 실패하면 까닭을 보이고 멈춘다', { timeout: 60_000 }, (t) => {
  const { base, write, git, release, version } = makeBase(t, []);
  write('.gitignore', 'data/\nnode_modules/\nweb/dist/\n');
  fs.mkdirSync(path.join(base, 'web', 'dist'));
  markPrepared(base);
  write('web/src/main.jsx', '2');
  assert.equal(pending(base).page, true, '고친 화면을 아직 빌드하지 않았다');

  write('node_modules/vite/bin/vite.js', "console.error('못 만드는 까닭'); process.exit(3);");
  const broken = release('0.2.0');
  assert.equal(broken.code, 1);
  assert.match(broken.text, /멈췄습니다\. 화면 빌드 실패[^]*못 만드는 까닭/);
  assert.doesNotMatch(broken.text, /자동 시험|git tag/, '시험까지 가지 않는다');

  write('node_modules/vite/bin/vite.js', VITE);
  write('test/b.test.js', "throw new Error('틀린 까닭');\n");
  const wrong = release('0.2.0');
  assert.equal(wrong.code, 1);
  assert.match(wrong.text, /✓ 화면 빌드[^]*멈췄습니다\. 자동 시험 실패[^]*틀린 까닭/);
  assert.doesNotMatch(wrong.text, /git tag/);
  fs.rmSync(path.join(base, 'test', 'b.test.js'));

  const done = release('0.2.0');
  assert.equal(done.code, 0, done.text);
  assert.equal(version('package.json'), '0.2.0');
  assert.equal(fs.readFileSync(path.join(base, 'web', 'dist', 'index.html'), 'utf8'), '새 화면');
  assert.deepEqual(pending(base), { libraries: false, page: false }, '빌드한 화면은 새것이다');
  assert.doesNotMatch(git('status', '--porcelain', '-uall'), /prepared|prepare\.lock|dist/, '올라갈 파일이 늘지 않는다');
});

// 아래의 보기 글은 이 시험 파일이 점검에 걸리지 않게 나눠 적는다
const [AT, PW, KEY] = ['@', `hunter${22}!x`, 'a1B2c3D4'.repeat(4)];

test('점검은 여러 꼴의 메일·개인 경로·비밀값을 찾고, 비밀값 원문은 보이지 않는다', { timeout: 60_000 }, (t) => {
  const { write, run } = makeBase(t, []);
  const [pass, api, secret, bearer] = ['PASSWORD', 'API_KEY', 'SECRET', 'Bearer'];
  const caught = [
    ...['shop.co.kr', 'mail.shop.com', 'univ.ac.kr', 'univ.edu'].map((host) => [`문의는 kim${AT}${host} 로`, '메일 주소']),
    [`cd /home/${'kim'}/work`, '개인 경로'], [`cd /Users/${'kim'}/work`, '개인 경로'], [`PATH=/usr/bin:/home/${'kim'}/bin`, '개인 경로'],
    [`DB_${pass}=${PW}`, '비밀번호'], [`  ${pass.toLowerCase()}: ${PW}`, '비밀번호'], [`${pass.toLowerCase()}: ${'super'}secret`, '비밀번호'], [`export ${api}=${KEY}`, '비밀번호'], [`비밀번호: ${PW}`, '비밀번호'],
    [`const db${'Password'} = "${PW}";`, '비밀번호'], [`MY_${secret} = '${PW}'`, '비밀번호'], [`{"${api.toLowerCase()}": "${PW}"}`, '비밀번호'], [`'{\\"${pass.toLowerCase()}\\": \\"${PW}\\"}'`, '비밀번호'],
    [`curl -H "Authorization: ${bearer} ${KEY}"`, '비밀값'], [`postgres://kim:${PW}${AT}db.shop.com:5432/app`, '비밀번호'],
    [`sk_live_${KEY}`, '비밀값'], [`npm_${KEY}${KEY}`, '비밀값'], [`glpat-${KEY}`, '비밀값'],
    [`x = "YOUR_TOKEN_HERE"; kim${AT}example.com 말고 lee${AT}shop.com`, '메일 주소'],
  ];
  write('몰래.txt', caught.map(([text]) => text).join('\n'));
  write('src/몰래.js', `run("DB_${pass}=${PW} npm start");\nconst ${'token'} = \`${PW}\`;\n`);
  write(`열쇠 glpat-${KEY}.txt`, '이름에 든 것');
  const { code, text } = run('scan');
  assert.equal(code, 1);
  for (const [index, [line, what]] of caught.entries()) assert.ok(text.includes(`  몰래.txt:${index + 1}  ${what}  `), `${line}\n${text}`);
  for (const line of [1, 2]) assert.ok(text.includes(`  src/몰래.js:${line}  비밀번호  `), text);
  assert.match(text, /열쇠 {2}… \.txt \(파일 이름\) {2}비밀값 {2}glpa…/);
  for (const hidden of [PW, KEY, `${'super'}secret`]) assert.ok(!text.includes(hidden), `원문이 보인다: ${hidden}\n${text}`);
});

test('점검은 프로젝트 이름을 낱말로 찾고 옛 글자 꼴의 파일도 읽으며, 평범한 글과 코드는 걸지 않는다', { timeout: 60_000 }, (t) => {
  const { write, run } = makeBase(t, [['Moon', 'D:\\일\\Moon'], ['비밀 쇼핑몰', 'D:\\일\\shop'], ['달', 'D:\\일\\달빛']]);
  // 옛 한글(CP949). 윈도우의 메모장이나 bat 이 이렇게 저장한 것이 있다
  const old = new Map();
  for (let a = 0xb0; a <= 0xc8; a += 1) for (let b = 0xa1; b <= 0xfe; b += 1) old.set(new TextDecoder('euc-kr').decode(Buffer.from([a, b])), [a, b]);
  const wide = (text) => Buffer.from(text, 'utf16le');
  const names = { '낱말.txt': 'a\nMoon의 주문\nmoon-app\nMoonApp\nMOON_DIR\n"\\nmoon"\n\\\\D:\\일\\Moon\\a\n비밀 쇼핑몰은',
    '메모장.txt': wide('\ufeff제목\r\n비밀 쇼핑몰의 주문'), '거꾸로.txt': wide('\ufeff제목\r\n비밀 쇼핑몰의 주문').swap16(), '표시 없음.txt': wide('order of Moon today'),
    '옛 한글.bat': Buffer.from([...'비밀 쇼핑몰'].flatMap((letter) => old.get(letter) ?? [letter.charCodeAt(0)])), '그림.png': Buffer.concat([Buffer.from([0x89, 0, 0, 0, 1, 0xff]), Buffer.from('비밀 쇼핑몰')]) };
  for (const [name, content] of Object.entries(names)) write(name, content);
  const { text } = run('scan');
  for (let line = 2; line <= 8; line += 1) assert.ok(text.includes(`  낱말.txt:${line}  프로젝트 `), `${line}\n${text}`);
  assert.ok(!text.includes('낱말.txt:1 '));
  for (const place of ['메모장.txt:2', '거꾸로.txt:2', '표시 없음.txt:1', '옛 한글.bat:1', '그림.png (글이 아닌 파일)']) assert.ok(text.includes(`  ${place}  프로젝트 이름  `), `${place}\n${text}`);
  assert.match(text, /한 글자인 프로젝트 이름\(달\)은 [^\n]*찾지 않았습니다/);
  for (const name of Object.keys(names)) write(name, '');

  write('평범.txt', ['moonlight honeymoon MOONLIGHT', '달라진 달력', 'git@github.com:kim/app.git', 'ssh://git@github.com/kim/app', `kim${AT}mail.example.com`, 'https://site.com/home/kim', 'PageUp/PageDown/Home/End', '/home/me/work', '/home/$USER/a', '/home/<이름>/a', 'react@19.3.1 a@b',
    'token = "YOUR_TOKEN_HERE"', "`url-token`: `url('./icon.png')`", 'API_KEY=<여기에 적기>', 'API_KEY=your-api-key', 'DB_PASSWORD=${DB_PASSWORD}', 'DB_PASSWORD=$PW', 'password: ********', 'password: required', '비밀번호: 여덟 글자 이상', 'MAX_TOKEN=4096', 'PWD=/usr/local/app1', 'postgres://user:password@localhost/app', 'http://localhost:3000/@a', 'Authorization: Bearer <token>', 'Authorization: Bearer YOUR_TOKEN', 'Bearer authentication 을 쓴다', 'npm_config_registry_and_cache_folder', 'ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'].join('\n'));
  write('src/평범.js', ['const token = tokenOf(request);', 'const token = makeToken2(a);', 'const apiKey = process.env.API_KEY2;', 'const API_KEY=process.env.KEY1;', 'let password = user2.password1;', 'send({ token: run2.token, secret: state1 });', 'token = null;', 'if (token === other2token) a();', 'const secret = crypto.randomBytes(24);', "const header = { token: 'x-hub-token', password: 'password', accesskey: 'accessKey' };", 'const auth = `Bearer ${token2}`;', "/^Bearer (\\w+)$/.exec(token1234567);", 'const tokens = { input: 123456 };', "token: `${run.id1234}`,", 'password: string,'].join('\n'));
  const plain = run('scan');
  assert.equal(plain.code, 0, plain.text);
  assert.match(plain.text, /^✓ 올라갈 파일[^\n]*\n! 한 글자인 프로젝트 이름\(달\)/, '찾지 않은 것이 있다고 알린다');

  write('평범.txt', 'Moon 과 moon');
  assert.equal(run('scan').code, 1);
  for (const fine of ['Moon', 'moon', 'MOON']) assert.equal(run('scan', `--ok=${fine}`).code, 0, fine);
  write('평범.txt', `Moon 과 D:/일/Moon 과 lee${AT}shop.com`);
  assert.match(run('scan', '--ok=moon').text, /메일 주소[^]*프로젝트 경로/, '풀어 준 글만 지나간다');
});

test('읽지 못하는 것이 있으면 까닭을 쉬운 말로 알리고 통과시키지 않는다', { timeout: 60_000 }, (t) => {
  const { base, write, git, run, release } = makeBase(t, []);
  const clear = (name) => fs.rmSync(path.join(base, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const blocked = (what) => {
    for (const { code, text } of [run('scan'), release('0.2.0')]) {
      assert.equal(code, 1, text);
      assert.match(text, /점검하지 못한 것이 있어 통과시키지 않았습니다/);
      assert.match(text, what);
      assert.doesNotMatch(text, /\n\s+at |node:|EISDIR/, 'node 의 오류를 그대로 보이지 않는다');
    }
  };
  // 커밋이 있는 안쪽 저장소와, git init 만 한 것
  write('안쪽/a.txt', 'a');
  git('init', '-q', '안쪽');
  blocked(/안쪽\/ 는 안에 따로 만든 git 저장소[^\n]*밖으로 옮기거나[^\n]*\.gitignore/);
  git('-C', '안쪽', 'add', '-A');
  git('-C', '안쪽', 'commit', '-qm', 'a');
  blocked(/안쪽\/ 는 안에 따로 만든 git 저장소/);
  write('.gitignore', 'data/\nnode_modules/\n안쪽/\n');
  assert.equal(run('scan').code, 0, '올리지 않는 것은 막지 않는다');
  clear('안쪽');

  const saved = fs.readFileSync(path.join(base, 'data', 'hub.db'));
  for (const tail of ['-wal', '-shm']) clear(`data/hub.db${tail}`);
  for (const broken of ['깨진 파일 '.repeat(500), '']) {
    write('data/hub.db', broken);
    blocked(/hub\.db 를 읽지 못해 프로젝트 이름과 경로가 섞였는지 보지 못했습니다\(파일이 깨졌거나/);
  }
  write('data/hub.db', saved);
  assert.equal(run('scan').code, 0);
});
