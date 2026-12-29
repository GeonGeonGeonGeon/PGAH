// 업데이트하지 않아야 할 때와 도중에 실패하거나 끊긴 때. 되돌린 뒤에도 다음 버전으로는 바뀐다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { until } from './lab.js';
import { makeInstall } from './update-lab.js';

test('손으로 고친 폴더는 덮지 않고, 어느 단계에서 실패하거나 끊겨도 앞 버전으로 돌아간다', { timeout: 170_000 }, async (t) => {
  const it = await makeInstall(t, { script: '' });
  it.publish('0.1.0', '처음');
  it.clone();
  await it.bat('setup.bat');
  await it.bat('start.bat');
  const { schema } = await it.health();
  const same = async () => {
    assert.deepEqual([(await it.health()).version, (await it.health()).schema], ['0.1.0', schema]);
    assert.deepEqual([it.git('describe', '--tags'), it.git('status', '--porcelain')], ['v0.1.0', '']);
    assert.deepEqual([it.read('node_modules/version'), it.read('web/dist/index.html')], ['0.1.0', '<title>화면 0.1.0</title>']);
  };

  it.publish('0.1.1', '의존성', ({ write }) => write('npm-fail'));
  const install = await it.update('v0.1.1', 'failed');
  assert.deepEqual([install.step, /받지 못함/.test(install.output)], ['의존성 설치', true]);
  await same();
  it.publish('0.1.2', '화면', ({ write, remove }) => { remove('npm-fail'); write('web/build-fail'); });
  assert.equal((await it.update('v0.1.2', 'failed')).step, '화면 빌드');
  await same();
  it.publish('0.1.3', '구조', ({ edit, remove }) => { remove('web/build-fail'); edit('server/store/schema.js', (text) => text.replace(/\];\s*$/, ', `CREATE TABLE extra (id INTEGER);`, `ALTER TABLE 없는표 ADD COLUMN x TEXT;`];\n')); });
  assert.equal((await it.update('v0.1.3', 'failed')).step, 'DB 구조 변경');
  await same();
  assert.equal(it.db("SELECT name FROM sqlite_master WHERE name = 'extra'").length, 0);

  // 업데이트가 도중에 끊긴 뒤 start.bat 으로 켠다
  it.publish('0.1.4', '끊김', ({ edit, write }) => { write('npm-hang'); edit('server/store/schema.js', (text) => text.replace(', `ALTER TABLE 없는표 ADD COLUMN x TEXT;`', '')); });
  const begun = await it.api('/api/system/update', {});
  const running = path.join(it.data, 'update', 'running.json');
  const job = await until(() => { try { const now = JSON.parse(fs.readFileSync(running, 'utf8')); return now.step === '의존성 설치' && it.read('node_modules/version') === '0.1.4' ? now : null; } catch { return null; } }, '설치하는 중').catch((error) => { throw new Error(`${error.message}\n${JSON.stringify(begun)}\n${it.read('data/logs/update.log')}`); });
  process.kill(job.pid);
  fs.rmSync(path.join(it.install, 'npm-hang')); // 대역 npm 이 남지 않게 풀어 준다
  assert.match((await it.bat('start.bat')).text, /끝나지 않은 업데이트[\s\S]*허브 v0\.1\.0/);
  const cut = it.result();
  assert.deepEqual([cut.status, cut.step, cut.output], ['failed', '의존성 설치', '업데이트하는 도중에 꺼졌습니다']);

  // 손으로 고친 것과 태그에 없는 커밋
  fs.appendFileSync(path.join(it.install, 'README.md'), '\n내 메모\n');
  // 켜지면서 시작한 찾기가 아직 돌면 다음 물음이 그 답(0.1.4)을 함께 받으므로 끝나기를 기다린다
  await until(async () => (await it.api('/api/system/update', {})).state === 'blocked', '켜질 때의 찾기가 끝남');
  it.publish('0.2.0', '다음 버전', ({ remove }) => remove('npm-hang'));
  const edited = await it.api('/api/system/update', {});
  assert.deepEqual([edited.state, edited.tag, edited.why], ['blocked', 'v0.2.0', '설치 폴더의 코드를 손으로 고쳤습니다: README.md']);
  it.git('commit', '-qam', '내 커밋');
  const ahead = await it.api('/api/system/update', {});
  assert.deepEqual([ahead.state, ahead.why], ['blocked', '설치 폴더에 배포한 버전에 없는 커밋이 있습니다']);
  assert.equal((await it.health()).version, '0.1.0');
  it.git('reset', '-q', '--hard', 'v0.1.0');
  for (const name of ['1', '2', '3', '4']) fs.mkdirSync(path.join(it.data, 'backups', `20200101-00000${name}-v0.0.1`));
  // 다른 프로세스가 running.json 을 잠깐씩 열어 두면 그동안은 바꿀 수 없다. 그래도 멈추지 않고 끝까지 간다
  const reader = spawn(process.execPath, ['-e', `const fs = require('fs'); let held = 0;
    (function hold() { let fd = null; try { fd = fs.openSync(process.argv[1], 'r'); held += 1; } catch { /* 아직 없거나 끝남 */ } setTimeout(() => { if (fd !== null) fs.closeSync(fd); setTimeout(hold, fd === null ? 5 : 250); }, fd === null ? 0 : 400); })();
    process.on('message', () => process.send(held, () => process.exit()));`, running], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  t.after(() => reader.kill());
  await it.update('v0.2.0', 'done');
  const held = await new Promise((resolve) => { reader.once('message', resolve); reader.send('몇 번?'); });
  assert.ok(held >= 3, `running.json 을 ${held}번만 열어 두어 막힌 때를 보지 못함`);
  assert.deepEqual([(await it.health()).version, (await it.health()).schema], ['0.2.0', schema + 1]);
  const backups = await until(() => { const list = fs.readdirSync(path.join(it.data, 'backups')); return list.length === 5 ? list : null; }, '백업 5개');
  assert.ok(backups.at(-1).endsWith('-v0.1.0'));
});
