// 다른 프로그램이 파일을 쥐고 있을 때(윈도우에서는 덮어쓰기가 EPERM 으로 막힌다)와, 도중에 끊긴 것.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { uiRoutes } from '../server/api/ui.js';
import { applyUndo, revertUndo } from '../server/core/undo.js';
import { readLimits } from '../server/runner/codex-server.js';
import { collectChanges, takeBefore } from '../server/runner/snapshot.js';
import { replaceFile } from '../server/shared/replace.js';
import { Blobs } from '../server/store/blobs.js';
import { makeHub } from './helpers.js';

const folder = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), '허브 쥔 파일 ')); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })); return dir; };

test('읽히고 있는 파일은 놓을 때까지 잠깐 기다렸다가 바꾼다', async (t) => {
  const file = path.join(folder(t), 'a.json');
  fs.writeFileSync(file, '앞'); fs.writeFileSync(`${file}.tmp`, '뒤');
  const holder = spawn(process.execPath, ['-e', "require('fs').openSync(process.argv[1], 'r'); console.log('쥠'); setTimeout(() => {}, 150)", file], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => { holder.stdout.once('data', resolve); });
  replaceFile(`${file}.tmp`, file);
  assert.equal(fs.readFileSync(file, 'utf8'), '뒤');
});

test('나란히 끝난 실행이 색인 사본을 쥐고 있어도 바뀐 파일을 잃지 않는다', async (t) => {
  const base = folder(t);
  const [cwd, dir, store] = ['repo', 'run', 'store'].map((name) => path.join(base, name));
  for (const place of [cwd, dir]) fs.mkdirSync(place);
  for (let i = 0; i < 60; i += 1) fs.writeFileSync(path.join(cwd, `${i} [글].txt`), `${i}\r\n둘째 줄\r\n`);
  spawnSync('git', ['init', '-q'], { cwd });
  const snapshot = { cwd, dir, store, projectId: 1 };
  const before = await takeBefore(snapshot);
  fs.writeFileSync(before.shared, '앞의 사본');
  const held = fs.openSync(before.shared, 'r');
  t.after(() => fs.closeSync(held));
  for (let i = 0; i < 60; i += 1) fs.writeFileSync(path.join(cwd, `${i} [글].txt`), '바뀜');
  const changes = await collectChanges({ ...snapshot, before });
  const blobs = new Blobs(path.join(store, 'blobs'));
  assert.equal(changes.length, 60);
  for (const change of changes) assert.equal(blobs.read(change.before).toString('utf8'), `${Number.parseInt(change.path, 10)}\r\n둘째 줄\r\n`, change.path);
});

test('되돌리다가 한 파일에서 막히면 앞서 바꾼 것도 돌려놓고, 풀리면 다시 할 수 있다', (t) => {
  const root = folder(t);
  const h = makeHub({}, { folder: root });
  const { id, root: owner } = h.issue('되돌리기');
  const runId = h.live(owner).run.id;
  h.end(owner);
  const at = (name) => path.join(root, name);
  const now = () => ['a.txt', 'b.txt'].map((name) => fs.readFileSync(at(name), 'utf8'));
  h.hub.blobs = new Blobs(path.join(root, '창고'));
  for (const name of ['a.txt', 'b.txt']) {
    fs.writeFileSync(at(name), `새 ${name}`);
    h.store.insert('snapshots', { issue_id: id, assignment_id: owner, run_id: runId, path: name, before_hash: h.hub.blobs.put(Buffer.from(`원래 ${name}`)), after_hash: h.hub.blobs.put(Buffer.from(`새 ${name}`)), created_at: 1 });
  }
  h.store.update('assignments', owner, { status: 'reported' });
  fs.chmodSync(at('b.txt'), 0o444);
  assert.throws(() => applyUndo(h.hub, { issueId: id }), /b\.txt 를 바꿀 수 없어 아무것도 바꾸지 않았습니다/);
  assert.deepEqual(now(), ['새 a.txt', '새 b.txt']);
  assert.deepEqual(h.store.all('SELECT * FROM undos'), []);
  fs.chmodSync(at('b.txt'), 0o666);
  const undo = applyUndo(h.hub, { issueId: id });
  assert.deepEqual(now(), ['원래 a.txt', '원래 b.txt']);
  fs.chmodSync(at('b.txt'), 0o444);
  assert.throws(() => revertUndo(h.hub, undo.id), /아무것도 바꾸지 않았습니다/);
  assert.deepEqual(now(), ['원래 a.txt', '원래 b.txt']);
  fs.chmodSync(at('b.txt'), 0o666);
  revertUndo(h.hub, undo.id);
  assert.deepEqual(now(), ['새 a.txt', '새 b.txt']);
});

test('첨부를 받다가 끊어도 서버가 파일을 쥐고 있지 않는다', async (t) => {
  const file = path.join(folder(t), 'file.bin');
  fs.writeFileSync(file, Buffer.alloc(40 * 1024 * 1024)); fs.writeFileSync(`${file}.tmp`, '새것');
  const hub = { store: { get: () => ({ hash: 'h', name: '큰 파일.bin' }) }, attachments: { info: () => ({ path: file, size: fs.statSync(file).size, mime: null }) } };
  const route = uiRoutes(hub, null).find((item) => item.method === 'GET' && item.pattern.test('/api/attachments/1'));
  const server = http.createServer((request, response) => route.handle({ params: ['1'], response }));
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  await new Promise((resolve) => { http.get({ port: server.address().port, host: '127.0.0.1' }, (response) => { response.once('data', () => { response.destroy(); resolve(); }); }); });
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  fs.renameSync(`${file}.tmp`, file);
  assert.equal(fs.readFileSync(file, 'utf8'), '새것');
});

test('Codex 가 답하지 않고 끝나면 바로 알린다', { timeout: 15_000 }, async (t) => {
  const base = folder(t);
  // npm 이 전역으로 까는 자리. 윈도우는 APPDATA 아래, 리눅스는 PATH 에 든 bin 옆의 lib 다
  const [key, value, home] = process.platform === 'win32' ? ['APPDATA', base, 'npm'] : ['PATH', path.join(base, 'bin'), 'lib'];
  const bin = path.join(base, home, 'node_modules', '@openai', 'codex', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'codex.js'), 'process.exit(3);');
  const before = process.env[key];
  process.env[key] = value;
  t.after(() => { process.env[key] = before; });
  await assert.rejects(readLimits(), /답하지 않고 끝남\(종료 코드 3\)/);
});
