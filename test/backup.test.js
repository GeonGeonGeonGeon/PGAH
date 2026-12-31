// 하루 한 번의 백업과 복구. 임시 폴더의 자료로만 한다. 서버까지 띄우는 것은 process-backup.test.js 가 본다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Backups } from '../server/api/backups.js';
import { backUp, settleBackup } from '../server/store/backup.js';
import { backUpDaily } from '../server/store/daily.js';
import { Store } from '../server/store/db.js';
import { readState, rootOf } from '../server/store/places.js';
import { restore, settleRestore } from '../server/store/restore.js';
import { until } from './lab.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

function makeData(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '백업 시험 '));
  const data = path.join(base, 'data');
  const store = new Store(path.join(data, 'hub.db'));
  let open = true;
  t.after(() => { if (open) store.close(); fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const say = (text) => store.setSetting('말', text);
  const remember = (text) => put(path.join(data, 'agents', '예제', '화면.md'), text);
  say('처음');
  remember('첫 기억');
  return { base, data, store, say, remember, close: () => { store.close(); open = false; } };
}
const said = (folder) => { const db = new DatabaseSync(path.join(folder, 'hub.db')); try { return JSON.parse(db.prepare("SELECT value_json FROM settings WHERE key = '말'").get().value_json); } finally { db.close(); } };
const both = (folder) => [said(folder), fs.readFileSync(path.join(folder, 'agents', '예제', '화면.md'), 'utf8')];
const names = (folder) => fs.readdirSync(folder).filter((name) => /^\d/.test(name)).sort();

function makeBackups(it, config = {}) {
  let clock = Date.now();
  const told = [];
  const logs = [];
  const hub = { store: it.store, config: { backupEveryMs: DAY, backupRetryMs: HOUR, ...config }, now: () => clock, touch: (id) => told.push(id) };
  const install = path.join(it.base, '설치 폴더');
  fs.mkdirSync(install, { recursive: true });
  const make = () => new Backups({ hub, dataDir: it.data, base: install, log: (text) => logs.push(String(text)) });
  const backups = make();
  const done = (which = backups) => until(() => !which.running, '백업이 끝남');
  return { backups, make, done, told, logs, install, pass: (ms) => { clock += ms; } };
}

test('DB 가 생기고 하루가 지나면 DB 와 담당 파일을 백업하고 화면에 알린다', async (t) => {
  const it = makeData(t);
  const { backups, done, told, pass } = makeBackups(it);
  backups.look();
  assert.equal(backups.running, false, '막 생긴 DB 다');
  const empty = await backups.view();
  assert.deepEqual([empty.folder, empty.defaultFolder, empty.running, empty.last, empty.failed, empty.list], [path.join(it.data, 'backups'), path.join(it.data, 'backups'), false, null, null, []]);
  assert.match(empty.restoreCommand, /^node ".*restore\.js"$/);

  pass(DAY);
  backups.look();
  assert.equal(backups.running, true);
  told.length = 0;
  await done();
  assert.deepEqual(told, [null], '끝나면 화면에 알린다');
  const view = await backups.view();
  assert.deepEqual(view.list, [{ name: view.list[0].name, at: view.last.at, bytes: view.last.bytes, kind: 'daily' }]);
  assert.ok(view.last.bytes > 0 && Math.abs(view.last.at - Date.now()) < 60_000);
  assert.deepEqual(both(path.join(it.data, 'backups', view.list[0].name)), ['처음', '첫 기억'], 'WAL 에만 있던 것까지 담긴다');
});

test('목록을 읽는 사이에 백업이 끝나도, 마지막 백업이 목록에 없는 답을 내지 않는다', async (t) => {
  const it = makeData(t);
  const { backups } = makeBackups(it);
  backups.run();
  t.mock.timers.enable({ apis: ['setTimeout'] }); // 목록을 기다리는 시간이 다 되어 넘어가지 않게 한다
  // 백업이 생기기 전에 읽은 것을, 백업이 끝난 뒤에야 돌려준다
  t.mock.method(fs.promises, 'readdir', () => new Promise((resolve) => { const timer = setInterval(() => { if (!backups.running) { clearInterval(timer); resolve([]); } }, 20); }), { times: 1 });
  const view = await backups.view();
  assert.deepEqual([view.running, view.list.map((item) => item.at)], [false, [view.last.at]]);
});

test('마지막 백업에서 하루가 지나야 다시 하고, 껐다 켜도 이어서 센다', async (t) => {
  const it = makeData(t);
  const { backups, make, done, pass } = makeBackups(it);
  backups.run();
  await done();
  backups.stop();
  pass(DAY - 120_000);
  const early = make();
  t.after(() => early.stop());
  early.start();
  assert.equal(early.running, false);
  early.stop();
  pass(240_000);
  const later = make();
  t.after(() => later.stop());
  later.start();
  assert.equal(later.running, true, '꺼져 있던 동안 하루가 지났다');
  await done(later);
  assert.equal((await later.view()).list.length, 2);
});

test('매일 백업은 7개, 구조와 업데이트의 백업은 5개를 따로 세어 서로 밀어내지 않는다', (t) => {
  const it = makeData(t);
  const root = path.join(it.data, 'backups');
  const daily = ['1', '2', '3', '4', '5', '6', '7'].map((n) => `2020010${n}-000000-daily`);
  const others = ['1', '2', '3', '4', '5'].map((n) => `2020020${n}-000000-${n % 2 ? 'v0.0.1' : 'db3'}`);
  const future = '20990101-000000-daily';
  for (const name of [...daily, ...others, future]) fs.mkdirSync(path.join(root, name), { recursive: true });
  const made = backUpDaily(it.data, root);
  assert.deepEqual(names(root), [...daily.slice(1), ...others, made.name, future], '시계가 앞서 있을 때 만든 것 때문에 새것이 지워지지 않는다');
  const folder = backUp(path.join(it.data, 'hub.db'), 9);
  settleBackup(path.join(it.data, 'hub.db'), folder, true);
  const left = names(root);
  assert.deepEqual(left.filter((name) => /-daily$/.test(name)), [...daily.slice(1), made.name, future]);
  assert.deepEqual(left.filter((name) => !/-daily$/.test(name)), [...others.slice(1), path.basename(folder)]);
});

test('백업할 곳을 바꾸면 그곳에 이 허브의 폴더를 만들어 백업하고, 빈 글이면 기본 자리로 돌아간다', async (t) => {
  const it = makeData(t);
  const { backups, done, pass } = makeBackups(it);
  const other = path.join(it.base, '다른 드라이브');
  put(path.join(other, '내 파일.txt'), '그대로');
  pass(DAY);
  await backups.setFolder(`"${other}"`);
  assert.equal(backups.running, true, '하루가 지났고 새 자리에는 아직 없다');
  await done();
  const view = await backups.view();
  assert.deepEqual([view.folder, view.list.length, view.failed], [other, 1, null]);
  assert.deepEqual(both(path.join(rootOf(it.data, other), view.list[0].name)), ['처음', '첫 기억']);
  assert.deepEqual(fs.readdirSync(other).sort(), [path.basename(rootOf(it.data, other)), '내 파일.txt'].sort());
  assert.notEqual(rootOf(it.data, other), rootOf(path.join(it.base, '다른 자료'), other), '허브마다 폴더가 다르다');

  await backups.setFolder('');
  await done();
  const home = await backups.view();
  assert.deepEqual([home.folder, readState(it.data).folder], [home.defaultFolder, '']);
  await backups.setFolder(home.defaultFolder);
  assert.equal(readState(it.data).folder, '', '기본 자리를 적어도 같다');
});

test('쓸 수 없는 폴더는 까닭과 함께 거절하고 앞의 자리를 그대로 쓴다', async (t) => {
  const it = makeData(t);
  const { backups, install } = makeBackups(it);
  const project = path.join(it.base, '예제 저장소');
  for (const place of [path.join(project, 'src'), path.join(it.data, 'logs'), path.join(install, '안')]) fs.mkdirSync(place, { recursive: true });
  it.store.insert('projects', { name: '예제', path: project, consent_at: 1, created_at: 1 });
  put(path.join(it.base, '파일.txt'), 'x');
  for (const [folder, why] of [
    ['백업', /전체 경로/], [path.join(it.base, '없는 폴더'), /없거나 드라이브가 빠져/], [path.join(it.base, '파일.txt'), /폴더가 아닙니다/],
    [path.join(project, 'src'), /프로젝트 '예제' 안에는/], [path.join(it.data, 'logs'), /자료 폴더 안에는/], [path.join(install, '안'), /설치한 폴더 안에는/],
  ]) await assert.rejects(backups.setFolder(folder), why, folder);
  assert.equal(readState(it.data).folder, '');
  assert.equal(fs.existsSync(path.join(it.base, '없는 폴더')), false);
});

test('드라이브가 빠지면 까닭을 남기고, 정한 시간 뒤에 다시 하며, 돌아오면 실패가 지워진다', async (t) => {
  const it = makeData(t);
  const { backups, done, told, logs, pass } = makeBackups(it);
  const other = path.join(it.base, '다른 드라이브');
  fs.mkdirSync(other);
  await backups.setFolder(other);
  fs.renameSync(other, `${other} 빠짐`);
  pass(DAY);
  backups.look();
  told.length = 0;
  await done();
  const { failed, last, list } = await backups.view();
  assert.match(failed.reason, /드라이브가 빠져 있습니다/);
  assert.deepEqual([typeof failed.at, last, list, told, logs.length], ['number', null, [], [null], 1]);
  assert.equal(fs.existsSync(other), false, '빠진 자리에 폴더를 만들지 않는다');
  pass(HOUR - 1000);
  backups.look();
  assert.equal(backups.running, false, '너무 자주 해 보지 않는다');
  fs.renameSync(`${other} 빠짐`, other);
  pass(1000);
  backups.look();
  await done();
  const again = await backups.view();
  assert.deepEqual([again.failed, again.list.length, again.last.at], [null, 1, again.list[0].at]);
});

test('도중에 실패한 백업은 남지 않고 앞의 백업은 그대로다', async (t) => {
  const it = makeData(t);
  const root = path.join(it.data, 'backups');
  const made = backUpDaily(it.data, root);
  fs.mkdirSync(path.join(root, '.20200101-000000-daily.part'));
  it.close();
  fs.renameSync(path.join(it.data, 'hub.db'), path.join(it.data, 'hub.good'));
  put(path.join(it.data, 'hub.db'), '깨진 DB '.repeat(1000));
  assert.throws(() => backUpDaily(it.data, root));
  assert.deepEqual(fs.readdirSync(root), [made.name], '만들다 만 것은 치운다');
  assert.deepEqual(both(path.join(root, made.name)), ['처음', '첫 기억']);
});

// 백업한 뒤에 바뀐 자료. 백업에는 배정 1 까지 들었고 실행은 없다
function changed(t) {
  const it = makeData(t);
  const { store, data } = it;
  const at = { created_at: 1, updated_at: 1 };
  const project = store.insert('projects', { name: '예제', path: it.base, consent_at: 1, created_at: 1 });
  const issue = store.insert('issues', { project_id: project, title: '문제', request: '문제', ...at });
  const assignment = () => store.insert('assignments', { issue_id: issue, role: 'owner', name: '오너', goal: '끝', ready_at: 1, ...at });
  assignment();
  put(path.join(data, 'outputs', '1', 'a.txt'), '배정 1');
  const { name } = backUpDaily(data, path.join(data, 'backups'));
  it.say('나중');
  it.remember('나중 기억');
  put(path.join(data, 'agents', '예제', '새 담당.md'), '새 담당');
  assignment();
  put(path.join(data, 'outputs', '2', 'a.txt'), '배정 2');
  put(path.join(data, 'runs', '1', 'exit.json'), '{}');
  put(path.join(data, 'helper', 'tidy-1', 'spec.json'), '{}');
  it.close();
  // 백업 폴더 말고 자료의 모든 것
  const all = () => [both(data), fs.readdirSync(data, { recursive: true }).filter((file) => !/^(backups|hub\.db-)/.test(file) && fs.statSync(path.join(data, file)).isFile()).sort()];
  return { ...it, all, from: path.join(data, 'backups', name) };
}
const failing = (at) => { let turn = 0; return (from, to) => { turn += 1; if (turn === at) throw Object.assign(new Error('디스크 오류'), { code: 'EIO' }); fs.renameSync(from, to); }; };

test('DB 와 담당 파일을 함께 복구하고, 복구를 되돌리면 모두 돌아오며, 되돌린 것도 다시 되돌린다', (t) => {
  const it = changed(t);
  const now = it.all();
  const before = restore({ data: it.data, from: it.from });
  assert.deepEqual(it.all(), [['처음', '첫 기억'], ['agents/예제/화면.md', 'hub.db', 'outputs/1/a.txt'].map((name) => path.normalize(name))], '뒤에 생긴 담당·실행·배정의 폴더도 비킨다');
  assert.deepEqual(both(before), ['나중', '나중 기억']);
  assert.deepEqual(both(it.from), ['처음', '첫 기억'], '백업은 그대로다');

  // 복구한 뒤에 같은 번호로 새로 한 일
  put(path.join(it.data, 'runs', '1', 'out.jsonl'), '복구한 뒤의 실행');
  const old = it.all();
  const again = restore({ data: it.data, from: before, exact: true });
  assert.deepEqual(it.all(), now);
  assert.equal(fs.existsSync(path.join(it.data, 'runs', '1', 'out.jsonl')), false, '번호가 같은 다른 실행과 섞이지 않는다');
  restore({ data: it.data, from: again, exact: true });
  assert.deepEqual(it.all(), old);
  restore({ data: it.data, from: it.from });
  assert.equal(names(path.join(it.data, 'backups')).filter((name) => /-before$/.test(name)).length, 3, '최근 3개만 남긴다');
  assert.deepEqual(fs.readdirSync(path.join(it.data, 'backups')).filter((name) => !/^\d/.test(name)), []);
});

test('복구가 어느 단계에서 실패해도 원래 자료는 그대로다', (t) => {
  const it = changed(t);
  const now = it.all();
  let failed = 0;
  for (; failed < 30; failed += 1) {
    try { restore({ data: it.data, from: it.from, rename: failing(failed + 1) }); break; } catch (error) { assert.match(error.message, /자료는 복구하기 전 그대로입니다\n까닭: 디스크 오류/); }
    assert.deepEqual(it.all(), now, `${failed + 1}번째 옮기기에서 실패`);
    assert.deepEqual(fs.readdirSync(path.join(it.data, 'backups')), [path.basename(it.from)], '남는 것이 없다');
  }
  assert.ok(failed >= 7, `옮긴 것이 ${failed}개뿐이다`);
  assert.deepEqual(both(it.data), ['처음', '첫 기억']);
});

test('복구하다 프로세스가 갑자기 끝나도 다음에 볼 때 원래대로 돌린다', { timeout: 120_000 }, (t) => {
  const it = changed(t);
  const now = it.all();
  const url = pathToFileURL(path.join(import.meta.dirname, '..', 'server', 'store', 'restore.js')).href;
  let cut = 0;
  for (; cut < 30; cut += 1) {
    const code = `const { restore } = await import(${JSON.stringify(url)}); const fs = await import('node:fs'); let turn = 0;
      restore({ data: process.argv[1], from: process.argv[2], rename: (a, b) => { if (turn++ === ${cut}) process.exit(9); fs.renameSync(a, b); } });`;
    const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', code, it.data, it.from], { encoding: 'utf8', windowsHide: true });
    if (status === 0) break;
    assert.equal(status, 9, stderr);
    assert.equal(settleRestore(it.data), true);
    assert.deepEqual(it.all(), now, `${cut}개를 옮기고 끊김`);
    assert.equal(settleRestore(it.data), false);
  }
  assert.ok(cut >= 7);
});

test('쓸 수 없는 백업과 복구하면 안 되는 때에는 까닭을 알리고 아무것도 바꾸지 않는다', (t) => {
  const it = changed(t);
  const now = it.all();
  const refused = (why, from = it.from) => { assert.throws(() => restore({ data: it.data, from }), why); assert.deepEqual(it.all(), now); };
  const bad = (name, change) => { const folder = path.join(it.base, name); fs.cpSync(it.from, folder, { recursive: true }); change(path.join(folder, 'hub.db')); return folder; };
  const sql = (text) => (file) => { const db = new DatabaseSync(file); db.exec(text); db.close(); };
  refused(/백업을 찾을 수 없습니다/, path.join(it.base, '없음'));
  refused(/깨져 있어/, bad('깨짐', (file) => fs.writeFileSync(file, 'x'.repeat(5000))));
  refused(/깨져 있어/, bad('잘림', (file) => fs.truncateSync(file, Math.floor(fs.statSync(file).size / 2))));
  refused(/새 버전에서 만들었습니다/, bad('새것', sql('INSERT INTO schema_version VALUES (9999, 1)')));
  refused(/허브의 백업이 아닙니다/, bad('남의 것', sql('PRAGMA foreign_keys = OFF; DROP TABLE runs')));

  const running = path.join(it.data, 'runs', '7');
  put(path.join(running, 'alive'), String(Date.now()));
  assert.throws(() => restore({ data: it.data, from: it.from }), /아직 AI 가 일하고 있습니다/);
  fs.rmSync(running, { recursive: true });
  put(path.join(it.data, 'update', 'running.json'), '{}');
  assert.throws(() => restore({ data: it.data, from: it.from }), /업데이트가 끝나지 않았습니다/);
  fs.rmSync(path.join(it.data, 'update'), { recursive: true });

  const user = new Store(path.join(it.data, 'hub.db'), { backup: false });
  try { assert.throws(() => restore({ data: it.data, from: it.from }), /다른 프로그램이 허브의 자료를 쓰고 있습니다/); } finally { user.close(); }
  assert.deepEqual(it.all(), now);
  restore({ data: it.data, from: it.from });
  assert.deepEqual(both(it.data), ['처음', '첫 기억']);
});

test('지금 DB 가 깨졌거나 없어도 복구되고, 깨진 것도 그대로 남긴다', (t) => {
  const it = changed(t);
  put(path.join(it.data, 'hub.db'), '깨짐');
  const before = restore({ data: it.data, from: it.from });
  assert.deepEqual(both(it.data), ['처음', '첫 기억']);
  assert.equal(fs.readFileSync(path.join(before, 'hub.db'), 'utf8'), '깨짐');
  restore({ data: it.data, from: before, exact: true });
  assert.equal(fs.readFileSync(path.join(it.data, 'hub.db'), 'utf8'), '깨짐', '복구를 되돌리면 있던 그대로다');
  // 새 PC: 자료 폴더가 비어 있다
  const fresh = path.join(it.base, '새 PC');
  fs.mkdirSync(fresh);
  restore({ data: fresh, from: it.from });
  assert.deepEqual(both(fresh), ['처음', '첫 기억']);
});
