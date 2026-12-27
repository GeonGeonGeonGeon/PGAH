// 새 버전 준비: 올리면 안 되는 것이 섞였으면 멈추고, 준비가 끝나도 커밋하지 않는다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Store } from '../server/store/db.js';

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('비밀값·개인 경로·프로젝트 이름이 있으면 멈추고, 없으면 번호를 맞춘 뒤 칠 명령만 보인다', { timeout: 60_000 }, (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 시험 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(base, name)), { recursive: true }); fs.writeFileSync(path.join(base, name), text); };
  const git = (...args) => spawnSync('git', ['-c', 'user.name=시험', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: base, encoding: 'utf8' }).stdout.trim();
  const release = (...args) => { const { HUB_DATA, HUB_PORT, NODE_TEST_CONTEXT, ...env } = process.env; const result = spawnSync(process.execPath, ['scripts/release.js', ...args], { cwd: base, encoding: 'utf8', env }); return { code: result.status, text: result.stdout + result.stderr }; };
  const version = (name) => JSON.parse(fs.readFileSync(path.join(base, name), 'utf8')).version;
  for (const name of ['scripts/release.js', 'scripts/changelog.js', 'scripts/launch.js', 'config/defaults.json']) write(name, fs.readFileSync(path.join(SOURCE, name)));
  write('.gitignore', 'data/\nnode_modules/\n');
  write('package.json', '{"version":"0.1.0","type":"module"}');
  write('package-lock.json', '{"version":"0.1.0","packages":{"":{"version":"0.1.0"}}}');
  write('CHANGELOG.md', '# 바뀐 점\r\n\r\n## 0.2.0\r\n\r\n- 새 기능\r\n\r\n## 0.1.0\r\n\r\n- 처음\r\n');
  write('node_modules/vite/bin/vite.js', '');
  write('test/a.test.js', "import { test } from 'node:test';\ntest('a', () => {});\n");
  const store = new Store(path.join(base, 'data', 'hub.db'));
  store.tx(() => store.insert('projects', { name: '비밀 쇼핑몰', path: 'D:\\일\\shop', created_at: 1 }));
  store.close();
  git('init', '-q', '-b', 'main');

  assert.match(release('0.2').text, /1\.2\.3 처럼/);
  const token = `gh${'p'}_${'a1B2'.repeat(9)}`;
  for (const [text, what] of [[`const key = '${token}';`, /몰래\.txt:1 {2}비밀값 {2}ghp_/], [`x\nC:\\${'Users'}\\kim\\work`, /몰래\.txt:2 {2}개인 경로/], ['비밀 쇼핑몰의 주문', /프로젝트 이름/], ['"D:/일/shop/a.js"', /프로젝트 경로/], [`${'kim'}@${'some'}.com`, /메일 주소/], [base, /설치 폴더/]]) {
    write('몰래.txt', text);
    const stopped = release('0.2.0');
    assert.equal(stopped.code, 1, text);
    assert.match(stopped.text, what);
    assert.ok(!stopped.text.includes(token), '비밀값을 다시 적지 않는다');
  }
  assert.equal(version('package.json'), '0.1.0', '걸리면 번호를 바꾸지 않는다');
  write('몰래.txt', '괜찮은 글');
  assert.match(release('0.3.0').text, /`## 0\.3\.0` 제목과 바뀐 점을/);

  const done = release('0.2.0');
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /- 새 기능[\s\S]*✓ 자동 시험[\s\S]*git commit -m "v0\.2\.0"\n {2}git tag v0\.2\.0\n {2}git push --atomic origin main v0\.2\.0/);
  assert.deepEqual([version('package.json'), version('package-lock.json')], ['0.2.0', '0.2.0']);
  assert.equal(git('log', '--oneline'), '', '커밋은 사용자가 한다');
  git('add', '-A'); git('commit', '-qm', 'v0.2.0'); git('tag', 'v0.2.0');
  assert.match(release('0.2.0').text, /이미 v0\.2\.0 이 있습니다/);
});
