// 서버나 PC 가 꺼지며 남은 것(git 잠금 파일, 깨진 색인)이 있어도 바뀐 파일 기록이 빠지지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearTrees, collectChanges, collectLast, takeBefore } from '../server/runner/snapshot.js';
import { Blobs } from '../server/store/blobs.js';

const NAMES = ['a.txt', 'b.txt'];
// 한 저장소에서 실행을 하나씩 시작한다. 실행마다 폴더가 다르고 창고(store)는 함께 쓴다
function repo(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 다시 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const [cwd, store] = ['repo', 'store'].map((name) => path.join(base, name));
  fs.mkdirSync(cwd);
  spawnSync('git', ['init', '-q'], { cwd });
  const blobs = new Blobs(path.join(store, 'blobs'));
  const write = (text) => { for (const name of NAMES) fs.writeFileSync(path.join(cwd, name), `${text} ${name}\r\n`); };
  write('처음');
  return {
    base, cwd, write,
    async begin(name) { const run = { cwd, dir: path.join(base, name), store, projectId: 1 }; fs.mkdirSync(run.dir); return { ...run, before: await takeBefore(run) }; },
    check(changes, before, after) {
      assert.deepEqual(changes.map((item) => [item.path, item.lost, blobs.read(item.before).toString(), blobs.read(item.after).toString()]), NAMES.map((name) => [name, false, `${before} ${name}\r\n`, `${after} ${name}\r\n`]));
    },
  };
}

describe('끊긴 뒤 다시 견주기', { concurrency: true }, () => {
  test('잠금 파일이 남아 있어도 모두 기록하고, 다른 실행의 잠금은 건드리지 않는다', async (t) => {
    const { begin, write, check } = repo(t);
    const [mine, other] = [await begin('mine'), await begin('other')];
    write('뒤');
    const lock = (run) => path.join(run.dir, 'after.index.lock');
    for (const run of [mine, other]) fs.writeFileSync(lock(run), '');
    check(await collectChanges(mine), '처음', '뒤');
    assert.ok(!fs.existsSync(lock(mine)));
    assert.ok(fs.existsSync(lock(other)));
    clearTrees(mine.dir);
    check(await collectChanges(other), '처음', '뒤');
  });

  test('끊긴 git 이 아직 쥐고 있는 잠금은 놓을 때까지 기다렸다가 기록한다', { skip: process.platform !== 'win32' && '리눅스에서는 쥐고 있어도 지워진다', timeout: 40_000 }, async (t) => {
    const { begin, write, check } = repo(t);
    const run = await begin('run');
    write('뒤');
    const lock = path.join(run.dir, 'after.index.lock');
    // 삭제를 함께 열어 두지 않는 것은 git 과 같다
    const holder = spawn('powershell.exe', ['-NoProfile', '-Command', "$f = [IO.File]::Open($env:LOCK, 'Create', 'Write', 'ReadWrite'); 'held'; Start-Sleep 7; $f.Close()"], { env: { ...process.env, LOCK: lock }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const closed = new Promise((resolve) => { holder.once('close', resolve); });
    await new Promise((resolve) => { holder.stdout.once('data', resolve); });
    const { changes, error } = await collectLast(run);
    await closed;
    assert.equal(error, null);
    check(changes, '처음', '뒤');
  });

  test('다 견준 뒤 끝났다고 적기 전에 끊겨도 다시 견줄 수 있다', async (t) => {
    const { begin, write, check } = repo(t);
    const run = await begin('run');
    write('뒤');
    check(await collectChanges(run), '처음', '뒤');
    check(await collectChanges(run), '처음', '뒤');
    clearTrees(run.dir);
    assert.deepEqual(fs.readdirSync(run.dir), []);
  });

  test('함께 쓰는 색인이 깨졌거나 가리키는 객체가 없어도 다음 실행이 기록하고, 색인도 고쳐진다', async (t) => {
    const { begin, write, check } = repo(t);
    const first = await begin('first');
    write('하나');
    check(await collectChanges(first), '처음', '하나');
    fs.writeFileSync(first.before.shared, Buffer.alloc(fs.statSync(first.before.shared).size)); // 적는 순간 전원이 꺼지면 0 으로 찬다
    const second = await begin('second');
    write('둘');
    check(await collectChanges(second), '하나', '둘');
    fs.rmSync(second.before.pool, { recursive: true });
    const third = await begin('third');
    write('셋');
    check(await collectChanges(third), '둘', '셋');
    const fourth = await begin('fourth');
    write('넷');
    check(await collectChanges(fourth), '셋', '넷');
  });

  test('끝내 견줄 수 없으면 훅이 보관한 것이라도 까닭과 함께 남긴다', { timeout: 30_000 }, async (t) => {
    const { cwd, begin, write } = repo(t);
    const run = await begin('run');
    const backup = path.join(run.dir, 'backup');
    fs.mkdirSync(backup);
    fs.copyFileSync(path.join(cwd, 'a.txt'), path.join(backup, '1.bak'));
    fs.writeFileSync(path.join(backup, '1.json'), JSON.stringify({ file: path.join(cwd, 'a.txt'), existed: true }));
    write('뒤');
    fs.rmSync(run.before.index);
    const { changes, error } = await collectLast(run);
    assert.match(error, /tree\.index/);
    assert.deepEqual(changes.map((item) => [item.path, item.touched, item.lost]), [['a.txt', true, false]]);
  });
});
