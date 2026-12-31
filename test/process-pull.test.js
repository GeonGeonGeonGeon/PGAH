// 다른 PC: git pull 로 새 코드를 받고 start.bat 만 누른다. 임시 저장소와 진짜 bat·git·서버로 돌리고, npm 과 빌드만 대역이다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { clear, until } from './lab.js';
import { OWNER } from './scripts.js';
import { makeInstall } from './update-lab.js';

const SCRIPT = `${OWNER}
import fs from 'node:fs';
export async function lead(api) {
  while (fs.existsSync(process.env.HUB_FAKE_SCRIPT + '.wait')) await new Promise((r) => setTimeout(r, 100));
  await api.tool('report', done('끝'));
}`;
const more = (text) => `${text}\n// 새 기능\n`;

async function install(t) {
  // 다른 시험이 만든 것과 섞이지 않게 임시 폴더를 따로 준다
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pull-'));
  const it = await makeInstall(t, { script: SCRIPT, env: { HUB_UPDATE: '', TEMP: temp, TMP: temp } });
  t.after(() => clear(temp));
  it.publish('0.1.0', '처음');
  it.clone();
  assert.equal((await it.bat('setup.bat')).code, 0);
  // 태그 없이 커밋만 올린 것을 받는다. 그사이 한 설치와 빌드만 돌려준다
  const pull = (notes, change) => { it.publish('0.1.0', notes, change, { tag: false }); it.git('pull', '-q', '--ff-only'); };
  // stopped: 읽을 글이 있어 창이 바로 닫히지 않는다(pause). bat 의 종료 코드는 pause 를 거치면 늘 0 이다
  const start = async () => { const from = it.work().length; const { text } = await it.bat('start.bat'); return { stopped: /Press any key|계속하려면/.test(text), text, work: it.work().slice(from) }; };
  return { ...it, temp, pull, start };
}

// 이미 든 자료 때문에 구조를 바꾸지 못하는 새 코드. 빈 DB 로는 드러나지 않는다. 앞의 것은 되고 뒤의 것이 실패한다
const GOOD = '`CREATE TABLE extra (id INTEGER);`';
const BAD = '`CREATE UNIQUE INDEX one_run ON messages ((1));`';
const structure = (...items) => ({ edit }) => edit('server/store/schema.js', (text) => text.replace(/\];\s*$/, `, ${items.join(', ')}];\n`));
const repaired = ({ edit }) => edit('server/store/schema.js', (text) => text.replace(`, ${BAD}`, ''));

async function filled(t) {
  const it = await install(t);
  await it.start();
  await it.api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: 'off' });
  const { id: projectId } = await it.api('/api/projects', { name: '예제', path: it.project, consent: true });
  await it.api(`/api/projects/${projectId}/agents`, { name: '화면', area: '화면 영역', paths: ['src'] });
  const { id } = await it.api('/api/issues', { projectId, text: '남아야 하는 말' });
  await until(async () => (await it.api(`/api/issues/${id}`)).assignments.find((item) => item.role === 'owner').status === 'reported', '일이 끝남');
  const rows = (file) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try { return ['projects', 'agents', 'issues', 'messages', 'schema_version'].map((table) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row }))); } finally { db.close(); }
  };
  const folder = path.join(it.data, 'backups');
  const saved = () => { try { return fs.readdirSync(folder).sort(); } catch { return []; } };
  const live = () => rows(path.join(it.data, 'hub.db'));
  assert.ok(live()[3].length >= 2, '대화가 여러 개다');
  return { ...it, live, saved, inBackup: (name) => rows(path.join(folder, name, 'hub.db')), fill: (names) => names.forEach((name) => fs.mkdirSync(path.join(folder, name), { recursive: true })) };
}

test('켜져 있을 때 이 PC의 자료로는 켜지지 않을 코드를 받으면 앞 서버와 자료를 그대로 두고, 되는 코드면 백업하고 바꾼다', { timeout: 170_000 }, async (t) => {
  const it = await filled(t);
  const { pid, schema } = await it.health();
  const before = it.live();
  it.pull('구조', structure(GOOD, BAD));
  const failed = await it.start();
  assert.deepEqual([failed.stopped, failed.work], [true, []], failed.text);
  assert.match(failed.text, /허브는 앞의 코드로 계속 켜져 있습니다[^]*이 PC에 있는 자료로는 켜지지 않습니다[^]*자료는 바꾸기 전 그대로입니다[^]*UNIQUE constraint failed/);
  // 화면의 빌드 후 재시작도 같은 확인을 거친다. 소식은 화면으로만 가므로, 끝날 때까지 기다려 그대로인지 본다
  await it.api('/api/system/restart', {});
  await until(async () => !(await it.api('/api/system/code')).building, '재시작이 그만둠', 40_000);
  assert.deepEqual([(await it.health()).pid, it.live(), it.saved(), it.work()], [pid, before, [], ['설치', '빌드']]);
  assert.deepEqual(fs.readdirSync(it.temp).filter((name) => name.startsWith('pgah-check-')), [], '자료의 사본을 남기지 않는다');

  it.pull('고침', repaired);
  const done = await it.start();
  assert.equal(done.stopped, false, done.text);
  const now = await it.health();
  assert.deepEqual([now.pid === pid, now.schema], [false, schema + 1]);
  assert.equal(it.saved().length, 1);
  assert.match(it.saved()[0], new RegExp(`-db${schema}$`));
  assert.deepEqual(it.inBackup(it.saved()[0]), before, '바꾸기 전의 자료가 온전하다');
  assert.ok(fs.existsSync(path.join(it.data, 'backups', it.saved()[0], 'agents', '예제', '화면.md')));
  assert.deepEqual(it.live().slice(0, 4), before.slice(0, 4));
});

test('꺼진 채 받아 구조를 바꾸지 못하면 까닭과 백업 위치를 알리고 자료를 그대로 두며, 백업은 최근 5개만 남는다', { timeout: 170_000 }, async (t) => {
  const it = await filled(t);
  const { schema } = await it.health();
  await it.bat('stop.bat');
  const before = it.live();
  const old = ['1', '2', '3', '4', '5'].map((n) => `20200101-00000${n}-v0.0.1`);
  it.fill(old);
  it.pull('구조', structure(GOOD, BAD));
  for (const turn of [1, 2]) {
    const failed = await it.start();
    assert.equal(failed.stopped, true);
    const names = it.saved();
    assert.deepEqual(names.slice(0, -1), old, `${turn}번째: 실패가 되풀이돼도 앞의 백업을 밀어내지 않는다`);
    assert.match(failed.text, /허브가 켜지지 않았습니다[^]*자료는 바꾸기 전 그대로입니다[^]*UNIQUE constraint failed/);
    assert.ok(failed.text.includes(path.join(it.data, 'backups', names.at(-1))), failed.text);
    assert.doesNotMatch(failed.text, /\n\s+at /, '안쪽 기록은 보이지 않는다');
    assert.deepEqual([await it.health(), it.live(), it.inBackup(names.at(-1))], [null, before, before]);
  }

  // 구조는 바꿨는데 그 뒤에 켜지지 않아도 백업 위치를 알린다
  const dying = "throw new TypeError('dies');\n";
  it.pull('구조를 바꾼 뒤에 죽음', (at) => { repaired(at); at.edit('server/api/main.js', (text) => text.replace(/const store = .*\n/, (line) => line + dying)); });
  const dies = await it.start();
  const names = it.saved();
  assert.deepEqual([names.length, names.slice(0, 4)], [5, old.slice(1)], '바꾸고 나면 최근 5개만 남는다');
  assert.deepEqual(it.inBackup(names.at(-1)), before);
  assert.match(dies.text, /TypeError: dies[^]*바꾸기 전 백업: /);
  assert.ok(dies.text.includes(path.join(it.data, 'backups', names.at(-1))), dies.text);

  it.pull('고침', ({ edit }) => edit('server/api/main.js', (text) => text.replace(dying, '')));
  const done = await it.start();
  assert.equal(done.stopped, false, done.text);
  assert.deepEqual([(await it.health()).schema, it.saved()], [schema + 1, names], '구조가 바뀌지 않으면 백업하지 않는다');
  assert.deepEqual(it.live().slice(0, 4), before.slice(0, 4));
});

test('허브가 꺼져 있을 때: 바뀐 것만 준비하고, 실패하면 까닭을 보이고 다음에 다시 한다', { timeout: 170_000 }, async (t) => {
  const it = await install(t);
  assert.deepEqual(it.work(), ['설치', '빌드']);
  assert.deepEqual((await it.start()).work, [], 'setup.bat 이 한 것을 되풀이하지 않는다');
  await it.bat('stop.bat');
  assert.deepEqual((await it.start()).work, [], '바뀐 것이 없다');
  await it.bat('stop.bat');

  const library = (name) => (text) => { const lock = JSON.parse(text); lock.packages[`node_modules/${name}`] = { version: '1.0.0' }; return JSON.stringify(lock, null, 2); };
  it.pull('의존성', ({ edit, write }) => { edit('package-lock.json', library('one')); write('npm-fail'); });
  for (const turn of [1, 2]) {
    const { stopped, text, work } = await it.start();
    assert.deepEqual([stopped, work], [true, []], `${turn}번째`);
    assert.match(text, /의존성을 설치하지 못했습니다[^]*받지 못함[^]*허브를 켜지 않았습니다/);
    assert.equal(await it.health(), null);
  }
  it.pull('화면이 깨짐', ({ remove, write }) => { remove('npm-fail'); write('web/build-fail'); });
  const half = await it.start();
  assert.deepEqual([half.stopped, half.work], [true, ['설치']]);
  assert.match(half.text, /화면을 만들지 못했습니다/);
  const again = await it.start();
  assert.deepEqual([/화면을 만들지 못했습니다/.test(again.text), again.work], [true, []], '끝난 설치는 두고 화면만 다시 한다');

  it.pull('고침', ({ edit, remove }) => { remove('web/build-fail'); edit('package-lock.json', library('two')); });
  const from = it.work().length;
  const both = await Promise.all([it.bat('start.bat'), it.bat('start.bat')]);
  assert.deepEqual(it.work().slice(from), ['설치', '빌드'], '두 번 눌러도 한 번만 준비한다');
  for (const { text } of both) assert.match(text, /허브 v0\.1\.0/);
  assert.ok(await it.health());
});

test('설치하는 도중에 꺼지면 남는 것이 없고, 다시 켜면 처음부터 준비한다', { timeout: 170_000, skip: process.platform !== 'win32' && '윈도우 전용: start.bat 이 꺼지면 npm 도 함께 끝나는 것을 본다. 리눅스에서는 부모가 꺼져도 자식이 따로 산다' }, async (t) => {
  const it = await install(t);
  it.pull('의존성', ({ edit, write }) => { edit('package-lock.json', (text) => text.replace(/^\{/, '{"extra": 1,')); write('npm-hang'); });
  fs.rmSync(path.join(it.install, 'node_modules', 'version'));
  const first = it.bat('start.bat');
  await until(() => fs.existsSync(path.join(it.install, 'node_modules', 'version')), '설치하는 중', 60_000);
  const npm = () => spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(it.root)}*npm.mjs*' }).ParentProcessId -join ','`], { encoding: 'utf8', windowsHide: true }).stdout.trim();
  process.kill(Number(npm()), 'SIGKILL'); // start.js. 창을 닫거나 PC 가 꺼진 것과 같다
  await first;
  await until(() => npm() === '', '설치도 함께 끝남');
  assert.ok(!fs.existsSync(path.join(it.install, 'node_modules', '.prepared')), '끝나지 않은 것을 끝났다고 적지 않는다');
  fs.rmSync(path.join(it.install, 'npm-hang'));
  assert.deepEqual((await it.start()).work, ['설치', '빌드']);
  assert.ok(await it.health());
  assert.ok(!fs.existsSync(path.join(it.data, 'prepare.lock')));
});

test('허브가 켜져 있을 때: 일을 끊지 않고 새 코드로 다시 켜고, 연달아 눌러도 같다',{ timeout: 170_000 }, async (t) => {
  const it = await install(t);
  await it.start();
  await it.api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: 'off' });
  const { id: projectId } = await it.api('/api/projects', { name: '예제', path: it.project, consent: true });
  await it.api(`/api/projects/${projectId}/agents`, { name: '화면', area: '화면 영역', paths: ['src'] });
  const kept = async () => { const { projects, agents, roles } = await it.api('/api/state'); return { projects: projects.map(({ id, name, path: folder }) => [id, name, folder]), agents: agents.map(({ id, name }) => [id, name]), roles, memory: it.read('data/agents/예제/화면.md'), talk: it.db('SELECT id, issue_id, text FROM messages') }; };
  const wait = path.join(it.root, 'script.mjs.wait');
  fs.writeFileSync(wait, '');
  const { id: issue } = await it.api('/api/issues', { projectId, text: '오래 걸리는 일' });
  const lead = () => it.db("SELECT r.id, r.status FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.role = 'lead'");
  await until(() => lead()[0]?.status === 'running', '담당이 일하는 중');
  const before = await kept();

  const { pid } = await it.health();
  it.pull('새 기능', ({ edit }) => { edit('server/core/hub.js', more); edit('web/src/App.jsx', more); });
  const applied = await it.start();
  assert.deepEqual([applied.stopped, applied.work], [false, ['빌드']], applied.text);
  assert.match(applied.text, /새 코드가 있어 켜져 있는 허브에 적용합니다/);
  const now = await it.health();
  assert.notEqual(now.pid, pid, '새 서버로 바뀐다');
  assert.deepEqual(await kept(), before, '프로젝트·담당·기억·대화가 그대로다');

  it.pull('또 새 기능', ({ edit }) => { edit('server/core/hub.js', more); edit('web/src/App.jsx', more); });
  const from = it.work().length;
  for (const { text } of await Promise.all([it.bat('start.bat'), it.bat('start.bat')])) assert.match(text, /허브 v0\.1\.0/);
  assert.deepEqual(it.work().slice(from), ['빌드'], '연달아 눌러도 한 번만 준비한다');
  assert.notEqual((await it.health())?.pid, now.pid, '새 서버로 바뀐다');
  assert.deepEqual((await it.start()).work, []);
  assert.deepEqual(await kept(), before);
  fs.rmSync(wait);
  await until(async () => (await it.api(`/api/issues/${issue}`)).assignments.find((item) => item.role === 'owner').status === 'reported', '하던 일이 끝남');
  assert.equal(lead().length, 1, '하던 일을 처음부터 다시 하지 않는다');
});

test('허브가 켜져 있을 때 적용할 수 없는 것은 앞 서버를 그대로 두고 알린다', { timeout: 170_000 }, async (t) => {
  const it = await install(t);
  await it.start();
  const { pid } = await it.health();
  const same = async (what) => assert.equal((await it.health()).pid, pid, what);
  it.pull('문서', ({ edit }) => edit('README.md', more));
  const plain = await it.start();
  assert.deepEqual([plain.stopped, plain.work], [false, []]);
  await same('문서만 바뀌면 그대로 둔다');

  it.pull('깨진 코드', ({ edit }) => { edit('server/core/hub.js', (text) => `${text}\nconst 깨짐 = ;\n`); edit('web/src/App.jsx', more); });
  const broken = await it.start();
  assert.deepEqual([broken.stopped, broken.work], [true, []], '켜지지 않을 서버를 두고 화면만 바꾸지 않는다');
  assert.match(broken.text, /새 코드를 적용하지 못했습니다. 허브는 앞의 코드로 계속 켜져 있습니다[^]*hub\.js/);
  await same('깨진 코드로 바꾸지 않는다');

  it.pull('고침', ({ edit }) => edit('server/core/hub.js', (text) => text.replace('\nconst 깨짐 = ;\n', '')));
  fs.appendFileSync(path.join(it.install, 'server', 'core', 'hub.js'), '// 고치는 중\n');
  const editing = await it.start();
  assert.deepEqual([editing.stopped, editing.work], [true, []], '창이 닫히지 않게 한다');
  assert.match(editing.text, /고치는 중인 코드가 있어[^]*Alt\+B/);
  await same('손으로 고치는 중인 코드는 저절로 넣지 않는다');

  // 빌드 후 재시작이 만든 화면은 start.bat 이 다시 만들지 않는다
  const from = it.work().length;
  await it.api('/api/system/restart', {});
  const next = await until(async () => { const found = await it.health(); return found && found.pid !== pid ? found : null; }, '빌드 후 재시작', 40_000);
  assert.deepEqual(it.work().slice(from), ['빌드']);
  assert.deepEqual([(await it.start()).work, (await it.health()).pid], [[], next.pid]);
});
