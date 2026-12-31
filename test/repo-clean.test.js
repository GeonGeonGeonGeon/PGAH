// PGAH 저장소에는 모든 PC 가 함께 쓰는 것만 있다. 프로젝트를 추가해 일해도 저장소가 그대로이고, PC 마다 자료가 따로 남는지 본다.
// PC 두 대를 임시 폴더의 클론 둘로 흉내 낸다. bat·git·서버·훅은 진짜이고 npm·빌드·AI 만 대역이다.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DATA, keepUnseen } from '../server/api/unseen.js';
import { copyHub } from './copy.js';
import { clear, until } from './lab.js';
import { freePort, ownHealth } from './port.js';
import { OWNER } from './scripts.js';
import { makeInstall } from './update-lab.js';

const SOURCE = path.join(import.meta.dirname, '..');
// 허브가 켠 AI 가 시험을 돌리면 커밋을 막는 설정이 물려 온다. 임시 저장소에서 도는 것에만 빼고 준다
const tempEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_CONFIG_/i.test(key)));

// 한 가지를 기다리는 가장 긴 시간. CPU 가 꽉 차면 3초 걸리던 일 시키기가 60초를 넘기도 한다. 시험 전체의 제한(280초)은 따로 있다
const WAIT = 120_000;

const SCRIPT = `${OWNER}
export async function lead(api) {
  const say = async (work) => { const { isError, text } = await work; if (isError) throw new Error(text); };
  await say(api.edit('src/cart.js', 'export const cartTotal = () => 1;\\n'));
  await say(api.edit('src/새 파일.js', '// 새로\\n'));
  await say(api.shell('cp src/cart.js src/copy.js'));
  await say(api.tool('suggest_memory', { items: [{ kind: 'rule', text: '합계는 cartTotal 로만 구한다', where: ['src/cart.js: cartTotal'] }] }));
  await say(api.tool('report', done('끝', { changedFiles: ['src/cart.js'] })));
}`;

// 폴더의 모든 것(.git 안까지)과 내용
const print = (root) => Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true }).map((item) => {
  const full = path.join(item.parentPath, item.name);
  return [path.relative(root, full), item.isDirectory() ? '폴더' : fs.readFileSync(full, 'latin1')];
}));

// 끝난 단계마다 걸린 시간과 그동안 이 컴퓨터의 CPU 를 남긴다. 멈춘 명령은 update-lab.js 가 이름을 대며 실패시킨다.
// 시험 전체가 시간을 넘겼으면 느려진 것이다. 시험 묶음 둘이 함께 돌아 CPU 가 100% 면 한가할 때의 일곱 배가 넘게 걸린 적이 있다
function steps(t, who) {
  const cpu = () => os.cpus().reduce(([idle, all], { times }) => [idle + times.idle, all + Object.values(times).reduce((sum, ms) => sum + ms, 0)], [0, 0]);
  const start = performance.now();
  let [at, used] = [start, cpu()];
  return (name) => {
    const [now, next] = [performance.now(), cpu()];
    const busy = 100 - 100 * (next[0] - used[0]) / Math.max(1, next[1] - used[1]);
    t.diagnostic(`${who} ${name}: ${((now - at) / 1000).toFixed(1)}초 (모두 ${((now - start) / 1000).toFixed(1)}초, CPU ${Math.round(busy)}%)`);
    [at, used] = [now, next];
  };
}

// 두 PC 의 일을 함께 한다. 하나가 실패해도 나머지가 끝나기를 기다려, 치우는 사이에 새로 뜨는 것이 없게 한다
async function together(...works) {
  const done = await Promise.allSettled(works);
  const failed = done.filter(({ status }) => status === 'rejected').map(({ reason }) => reason);
  if (failed.length > 1) throw new AggregateError(failed, failed.map(({ message }) => message).join('\n'));
  if (failed.length) throw failed[0];
  return done.map(({ value }) => value);
}

// PC 한 대. origin 을 주면 그 저장소를 클론한다
async function pc(t, origin = null) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-clean-')); // 사본의 경로에는 빈칸을 두지 않는다
  const it = await makeInstall(t, { script: SCRIPT, env: { HUB_UPDATE: '', TEMP: temp, TMP: temp, HUB_COPIES: path.join(temp, 'copies') } });
  t.after(() => clear(temp));
  if (origin) it.clone(origin); else { it.publish('0.1.0', '처음'); it.clone(); }
  // 저장소가 무시하는 것도 정해진 폴더에만 생긴다
  const clean = (when) => assert.deepEqual(it.git('status', '--porcelain', '--ignored').split('\n').filter((line) => line && !['!! data/', '!! node_modules/', '!! web/dist/'].includes(line)), [], when);
  // 읽을 글이 있으면 창이 바로 닫히지 않는다(pause)
  const start = async () => { const { text } = await it.bat('start.bat'); assert.doesNotMatch(text, /Press any key|계속하려면/, text); };
  const setup = async () => { const { code, text } = await it.bat('setup.bat'); assert.equal(code, 0, text); assert.match(text, /설치했습니다/); };
  const issue = (id) => it.api(`/api/issues/${id}`);
  // 이 PC 의 것 모두
  const kept = async () => {
    const { projects, agents, removed, roles } = await it.api('/api/state');
    const tables = ['projects', 'agents', 'issues', 'messages', 'assignments', 'reports', 'memories', 'attachments', 'undos'];
    return JSON.parse(JSON.stringify({ projects, agents, removed, roles, profiles: await it.api('/api/profiles'), settings: it.db("SELECT * FROM settings WHERE key IN ('config', 'roles', 'notify', 'shortcuts')"), rows: tables.map((name) => it.db(`SELECT * FROM ${name}`)) }));
  };
  const addProject = async (name, area) => {
    await it.api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: 'off' });
    const { id } = await it.api('/api/projects', { name, path: it.project, consent: true });
    await it.api(`/api/projects/${id}/agents`, { name: '화면', area, paths: ['src'] });
    return id;
  };
  const work = async (projectId, text, files = []) => {
    const { id } = await it.api('/api/issues', { projectId, text, files });
    await until(async () => (await issue(id)).assignments.find((item) => item.role === 'owner')?.status === 'reported', `'${text}' 이 끝남`, WAIT);
    return id;
  };
  return { ...it, clean, setup, start, issue, kept, addProject, work };
}

test('프로젝트를 추가해 일하고 되돌리고 다시 켜도 저장소가 그대로이고, 클론하고 풀받아도 PC 마다 제 자료만 남는다', { timeout: 280_000 }, async (t) => {
  const step = steps(t, '첫째 PC');
  const a = await pc(t);
  step('만들기');
  await a.setup();
  step('setup.bat');
  await a.start();
  step('start.bat');
  a.clean('설치하고 켠 뒤');

  const before = print(a.project);
  const id = await a.addProject('첫째 가게', '첫째 PC 의 영역');
  await a.api('/api/settings', { notify: { sound: false }, shortcuts: { 'new-issue': 'Alt+Q' } });
  await a.api('/api/remote', { address: 'https://first.example.ts.net' });
  await a.api('/api/devices/code', {});
  a.clean('프로젝트를 추가하고 설정을 바꾼 뒤');
  step('프로젝트 추가와 설정');

  // 첨부 → 문제 → 배정 → 보고 → 기억 → 되돌리기
  const { hash } = await a.api(`/api/uploads?name=${encodeURIComponent('메모.txt')}`, '붙인 내용');
  const first = await a.work(id, '첫째 PC 의 말', [{ hash, name: '메모.txt' }]);
  assert.ok(fs.existsSync(path.join(a.project, 'src', 'copy.js')), '일은 프로젝트 폴더에서 한다');
  const [memory] = (await a.issue(first)).memories;
  await a.api(`/api/issues/${first}/memories`, { save: [memory.id], drop: [] });
  assert.match(a.read('data/agents/첫째 가게/화면.md'), /합계는 cartTotal 로만 구한다/);
  a.clean('일하고 기억을 저장한 뒤');
  step('일 시키기');
  const undone = await a.api('/api/undo', { issueId: first });
  await a.api(`/api/undo/${undone.id}/revert`, {});
  await a.api('/api/undo', { issueId: first });
  a.clean('되돌린 뒤');
  assert.deepEqual(print(a.project), before, '프로젝트에 허브가 만든 것이 남지 않고 .git 도 처음과 같다');
  step('되돌리기');

  // 여기부터 두 PC 가 함께 일한다. 서로 기다릴 것이 없는 일을 차례로 하면 붐빌 때 시간을 넘긴다
  const later = steps(t, '둘째 PC');
  const firstPc = async () => {
    // 사본 방식
    assert.equal((await a.api(`/api/projects/${id}/copies`, { on: true })).on, true);
    const second = await a.work(id, '사본에서 하는 일');
    assert.ok(a.db('SELECT id FROM snapshots WHERE copy_id IS NOT NULL').length, '사본에서 일했다');
    assert.ok(fs.existsSync(path.join(a.project, 'src', 'copy.js')), '원본에 합쳤다');
    await a.api('/api/undo', { issueId: second });
    for (const done of [first, second]) await a.api(`/api/issues/${done}/complete`, {});
    await until(async () => !(await a.api(`/api/projects/${id}/copies`)).copies.length, '사본 지우기', WAIT);
    a.clean('사본에서 일한 뒤');
    assert.deepEqual(print(a.project), before, '사본으로 일해도 프로젝트에 남는 것이 없다');
    step('사본에서 일하고 되돌리기');

    // 이름 바꾸기, 빼고 다시 넣기, 빌드 후 재시작
    await a.api(`/api/projects/${id}`, { name: '새 이름' });
    await a.api(`/api/projects/${id}/remove`, {});
    await a.api(`/api/projects/${id}/restore`, {});
    const { pid } = await a.health();
    await a.api('/api/system/restart', {});
    await until(async () => { const now = await a.health(); return now && now.pid !== pid; }, '빌드 후 재시작', WAIT);
    a.clean('이름을 바꾸고 다시 켠 뒤');
    step('빌드 후 재시작');
  };
  // 다른 PC: 첫째 PC 가 일한 뒤에 클론해도 빈 채로 시작한다
  const secondPc = async () => {
    const it = await pc(t, path.join(a.root, '베이스.git'));
    assert.equal(fs.existsSync(it.data), false);
    later('만들기');
    await it.setup();
    await it.start();
    later('setup.bat 과 start.bat');
    const empty = await it.kept();
    assert.deepEqual([empty.projects, empty.agents, empty.removed, empty.profiles, empty.settings, empty.rows.flat()], [[], [], [], [], [], []], '남의 것이 따라오지 않는다');
    // 프로젝트와 담당의 이름이 같아도 제 것이다
    await it.work(await it.addProject('새 이름', '둘째 PC 의 영역'), '둘째 PC 의 말');
    it.clean('둘째 PC 에서 일한 뒤');
    later('일 시키기');
    return it;
  };
  const [, b] = await together(firstPc(), secondPc());

  // 허브의 변경만 오가고, 저마다 제 자료를 이어 쓴다
  const mine = [await a.kept(), await b.kept()];
  const more = (text) => `${text}\n// 새 기능\n`;
  a.publish('0.1.0', '새 기능', ({ edit }) => { edit('server/core/hub.js', more); edit('web/src/App.jsx', more); edit('config/defaults.json', (text) => text.replace('"tickMs": 1000', '"tickMs": 900')); }, { tag: false });
  await together(...[a, b].map(async (it, index) => {
    const old = (await it.health()).pid;
    it.git('pull', '-q', '--ff-only');
    await it.start();
    assert.notEqual((await it.health()).pid, old, '새 코드로 바뀐다');
    assert.deepEqual(await it.kept(), mine[index], '풀받기 전의 프로젝트·담당·기억·기록·설정이 그대로다');
    it.clean('풀받아 켠 뒤');
    [step, later][index]('풀받아 켜기');
  }));
  assert.equal(a.git('rev-parse', 'HEAD'), b.git('rev-parse', 'HEAD'));
  const [one, two] = mine.map((item) => JSON.stringify(item));
  assert.ok(one.includes('첫째 PC 의') && !one.includes('둘째 PC 의') && two.includes('둘째 PC 의') && !two.includes('첫째 PC 의'), '서로의 것이 섞이지 않는다');
  for (const [index, it] of [a, b].entries()) {
    await it.bat('stop.bat');
    it.clean('끈 뒤');
    const named = (name) => DATA.some((item) => path.matchesGlob(name, item.replace(/\/$/, '')));
    assert.deepEqual(fs.readdirSync(it.data).filter((name) => !named(name)), [], '자료 폴더에 생기는 이름은 모두 unseen.js 의 DATA 에 있다');
    [step, later][index]('stop.bat');
  }
});

// 허브 사본을 저장소로 만든다
function repo(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), '허브 저장소 '));
  t.after(() => clear(home));
  const hub = copyHub(home);
  hub.write('.gitignore', fs.readFileSync(path.join(SOURCE, '.gitignore'), 'utf8'));
  const git = (...args) => {
    const done = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.quotepath=off', ...args], { cwd: home, encoding: 'utf8', windowsHide: true, env: tempEnv });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.trim();
  };
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', '처음');
  return { ...hub, home, git };
}

test('자료와 작업 사본을 설치 폴더 안의 다른 이름으로 두고 켜도 저장소에 보이지 않는다', { timeout: 60_000 }, async (t) => {
  const { home, git } = repo(t);
  const port = await freePort();
  const [data, copies] = ['둘째 자료', '둘째-사본'].map((name) => path.join(home, name));
  const env = { ...tempEnv, HUB_DATA: data, HUB_COPIES: copies, HUB_PORT: String(port), HUB_FAKE: path.join(SOURCE, 'test', 'fake-cli.js') };
  for (const turn of ['처음', '다시']) {
    const server = spawn(process.execPath, [path.join(home, 'server', 'index.js')], { cwd: home, env, stdio: 'ignore', windowsHide: true });
    const ended = new Promise((resolve) => { server.once('exit', resolve); });
    await until(() => server.exitCode !== null || ownHealth(`http://127.0.0.1:${port}`, data), '서버 켜기');
    assert.equal(server.exitCode, null, `${turn}: 켜져 있다`);
    fs.mkdirSync(path.join(copies, 'x'), { recursive: true });
    fs.writeFileSync(path.join(copies, 'x', 'a.js'), '프로젝트의 파일');
    server.kill('SIGKILL');
    await ended;
    assert.ok(fs.existsSync(path.join(data, 'hub.db')));
    assert.equal(git('status', '--porcelain'), '', turn);
  }
});

test('저장소의 파일이 있는 폴더에 자료를 두면 허브가 만드는 이름만 가리고, 나중에 더한 코드는 보이며 추적하는 파일은 그대로다', { timeout: 60_000 }, (t) => {
  const { home, git, write, read } = repo(t);
  write('안 [쪽]/.gitignore', '*.log\n');
  git('add', '-A'); git('commit', '-q', '-m', '안쪽');
  const mine = path.join(home, '.git', 'info', 'exclude');
  fs.writeFileSync(mine, '# 내가 적은 것\n*.tmp'); // 끝에 줄바꿈이 없다
  const put = (folder) => DATA.forEach((name) => write(path.join(folder, name.endsWith('/') ? `${name}a.txt` : name.replace('*', '-wal')), '자료'));
  const seen = () => git('status', '--porcelain', '-uall').split('\n').filter(Boolean).map((line) => line.replace(/^\?\? "?|"$/g, '')).sort();
  for (const [data, copies, inside] of [['.', '.', '0a1b2c3d'], ['안 [쪽]', '안 [쪽]', '사본'], ['prompts', 'server', '0a1b2c3d']]) {
    const place = { base: home, data: path.join(home, data), copies: path.join(home, copies) };
    keepUnseen(place);
    put(data);
    write(path.join(copies, inside, 'x/a.js'), '사본의 파일');
    assert.deepEqual(seen(), [], data);
    const before = fs.readFileSync(mine, 'utf8');
    keepUnseen(place);
    assert.equal(fs.readFileSync(mine, 'utf8'), before, '켤 때마다 다시 적지 않는다');
  }
  assert.ok(fs.readFileSync(mine, 'utf8').startsWith('# 내가 적은 것\n*.tmp\n#'), '앞에 적혀 있던 것은 그대로다');
  assert.equal(read('안 [쪽]/.gitignore'), '*.log\n');
  const code = ['new.js', 'prompts/new.md', 'server/api/new.js', 'server/new/a.js', 'test/logs/a.js', '새 폴더/a.js', '안 [쪽]/new.js'];
  for (const name of code) write(name, '// 새 코드');
  assert.deepEqual(seen(), code.toSorted(), '새 코드는 보인다');
});

test('git 저장소가 아니거나 git 이 없어도 던지지 않고, 이미 든 자료를 건드리지 않는다', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), '허브 저장소 '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '자료'));
  for (const name of ['hub.db', '자료/hub.db', '자료/.gitignore']) fs.writeFileSync(path.join(home, name), '앞의 것');
  const before = print(home);
  const look = () => { for (const data of ['.', '자료']) keepUnseen({ base: home, data: path.join(home, data) }); assert.deepEqual(print(home), before); };
  look();
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH');
  const old = process.env[key];
  t.after(() => { process.env[key] = old; });
  process.env[key] = '';
  look();
  keepUnseen({ base: home, data: path.join(home, 'data') });
  keepUnseen({ base: home, data: path.join(home, '..', '바깥') });
  assert.deepEqual(print(home), before, '기본 자리와 바깥은 그대로 둔다');
});

test('올라갈 파일 점검은 me 처럼 보기로 적은 이름은 넘기고, 진짜 이름은 찾는다', { timeout: 60_000 }, (t) => {
  const { home, write } = repo(t);
  const { HUB_DATA, ...env } = tempEnv;
  const scan = () => { const done = spawnSync(process.execPath, ['scripts/scan.js'], { cwd: home, encoding: 'utf8', windowsHide: true, env }); return { code: done.status, text: done.stdout + done.stderr }; };
  // 이 시험 파일이 점검에 걸리지 않게 나눠 적는다
  const [win, twice, bash] = [`C:\\${'Users'}`, `C:\\\\${'Users'}`, `/c/${'Users'}`];
  write('보기.txt', [`${win}\\me\\work`, `'${twice}\\\\me\\\\.copies'`, `${win}\\user`, `C:/${'Users'}/you/a.js`, `${bash}/me/work`, `cd ${bash}/username`].join('\n'));
  const fine = scan();
  assert.equal(fine.code, 0, fine.text);
  const real = [`${win}\\kim\\work`, `${twice}\\\\kim`, `${win}\\me.kim\\work`, `${win}\\me김\\work`, `${win}\\mega`, `${bash}/kim/work`, `${bash}/me2/work`];
  write('보기.txt', real.join('\n'));
  const { code, text } = scan();
  assert.equal(code, 1);
  for (const [index, line] of real.entries()) assert.ok(text.includes(`보기.txt:${index + 1}  개인 경로  `), `${line}\n${text}`);
});
