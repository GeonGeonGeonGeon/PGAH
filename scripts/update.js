// 업데이트를 적용하고, 하나라도 실패하면 되돌린다(10장). 서버와 떨어져 돈다.
// 코드가 바뀌는 동안에도 같은 것이 돌아야 하므로 서버가 data/update/update.mjs 로 베껴 띄운다. 그래서 node 기본 모듈만 쓴다.
//   node update.mjs <running.json>            적용
//   node update.mjs <running.json> recover    도중에 끊긴 것을 되돌린다(start.bat 과 서버가 부른다)
// running.json 은 할 일이자 어디까지 했는지의 기록이다. 끝나면 지우고 result.json 을 남긴다.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const file = path.resolve(process.argv[2]);
const recover = process.argv[3] === 'recover';
const job = JSON.parse(fs.readFileSync(file, 'utf8'));
const { base, data, port, from, to } = job;
const beside = (name) => path.join(path.dirname(file), name);
const db = path.join(data, 'hub.db');
const backups = path.join(data, 'backups');
const KEEP_BACKUPS = 5;
const TOUCH_MS = 2000;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const readJson = (name, fallback) => { try { return JSON.parse(fs.readFileSync(name, 'utf8')); } catch { return fallback; } };
const write = async (name, value) => { fs.writeFileSync(`${name}.tmp`, JSON.stringify(value, null, 1)); await patiently(() => fs.renameSync(`${name}.tmp`, name)); };
const touched = () => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
const save = (patch) => { Object.assign(job, patch); return write(file, job); };
fs.mkdirSync(path.join(data, 'logs'), { recursive: true });
const log = (text) => fs.appendFileSync(path.join(data, 'logs', 'update.log'), `${new Date().toISOString()} ${text}\n`);

function run(command, args, { timeout = 10 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd: base, windowsHide: true, encoding: 'utf8', timeout, maxBuffer: 1 << 26 }, (error, stdout, stderr) => {
      if (!error) { resolve(stdout.trim()); return; }
      reject(new Error(`${stdout}\n${stderr}`.trim().slice(-3000) || error.message));
    });
  });
}
const git = (...args) => run('git', args);
// 리눅스의 npm 은 node 옆이 아니라 ../lib 에 있다
const npm = process.env.HUB_NPM ?? path.join(path.dirname(process.execPath), ...(process.platform === 'win32' ? [] : ['..', 'lib']), 'node_modules', 'npm', 'bin', 'npm-cli.js');

// 방금 끝난 프로그램이나 파일을 읽던 프로그램(윈도우는 읽히는 파일을 바꾸지 못한다)이 잠깐 쥐고 있을 때가 있어 조금 기다리며 다시 해 본다
async function patiently(work) {
  for (let turn = 0; ; turn += 1) {
    try { return await work(); } catch (error) { if (!['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(error.code) || turn >= 20) throw error; await sleep(500); }
  }
}
// 되돌릴 때 인터넷이 없어도 되게 앞의 것을 옆에 두고 새로 만든다
const KEPT = [['node_modules', 'node_modules'], ['web/dist', 'dist']];
async function setAside(name) {
  const [place, kept] = [path.join(base, name), path.join(base, '.update', KEPT.find(([key]) => key === name)[1])];
  if (!fs.existsSync(place)) return;
  fs.mkdirSync(path.dirname(kept), { recursive: true });
  await patiently(() => fs.renameSync(place, kept));
}

const remove = (place) => patiently(() => fs.promises.rm(place, { recursive: true, force: true }));
const copy = (a, b) => fs.promises.cp(a, b, { recursive: true });

async function health() { try { return await (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) })).json(); } catch { return null; } }
const startLog = path.join(data, 'logs', 'start.log');
let logFrom = 0;
function startServer(env = {}) {
  const out = fs.openSync(startLog, 'a');
  logFrom = fs.fstatSync(out).size;
  const child = spawn(process.execPath, [path.join(base, 'server', 'index.js')], { cwd: base, detached: true, windowsHide: true, stdio: ['ignore', out, out], env: { ...process.env, ...env } });
  child.on('error', () => {});
  child.unref();
  return child.pid;
}
async function waitFor(version, pid, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const now = await health();
    if (now?.ok && now.version === version) return now;
    if (!alive(pid)) throw new Error(`서버가 켜지지 않고 끝났습니다\n${fs.readFileSync(startLog).subarray(logFrom).toString('utf8').trim().slice(-2000)}`);
    if (Date.now() > end) throw new Error(`${ms / 1000}초 안에 응답하지 않았습니다`);
    await sleep(300);
  }
}

const STEPS = [
  ['서버 끄기', async () => {
    const end = Date.now() + 30_000;
    while (alive(job.serverPid)) { if (Date.now() > end) throw new Error('앞의 서버가 꺼지지 않습니다'); await sleep(100); }
  }],
  ['변경 확인', async () => {
    if (await git('rev-parse', 'HEAD') !== from.sha || await git('status', '--porcelain')) throw new Error('그 사이 설치 폴더의 코드가 바뀌었습니다');
    await remove(path.join(base, '.update'));
  }],
  ['백업', async () => {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const folder = path.join(backups, `${stamp}-v${from.version}`);
    fs.mkdirSync(folder, { recursive: true });
    const store = new DatabaseSync(db);
    try { store.prepare('VACUUM INTO ?').run(path.join(folder, 'hub.db')); } finally { store.close(); }
    if (fs.existsSync(path.join(data, 'agents'))) await copy(path.join(data, 'agents'), path.join(folder, 'agents'));
    await save({ backup: folder });
  }],
  ['새 버전 받기', async () => {
    await save({ code: true });
    await git('merge', '--ff-only', '--quiet', to.tag);
    const { version } = readJson(path.join(base, 'package.json'), {});
    if (version !== to.version) throw new Error(`태그는 ${to.tag} 인데 package.json 의 버전은 ${version} 입니다`);
  }],
  ['의존성 설치', async () => { await setAside('node_modules'); await run(process.execPath, [npm, 'ci', '--ignore-scripts', '--include=dev', '--no-audit', '--no-fund']); }],
  ['화면 빌드', async () => {
    await setAside('web/dist');
    await run(process.execPath, [path.join(base, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web']);
    if (!fs.existsSync(path.join(base, 'web', 'dist', 'index.html'))) throw new Error('빌드한 화면이 없습니다');
    // start.bat 이 같은 준비를 되풀이하지 않게 적어 둔다. 적지 못하면 다음에 켤 때 한 번 더 준비할 뿐이다
    await run(process.execPath, [path.join(base, 'scripts', 'prepare.js'), '--mark']).catch((error) => log(`준비한 것을 적지 못함: ${error.message}`));
  }],
  ['DB 구조 변경', async () => { await save({ touched: true }); await run(process.execPath, [path.join(base, 'server', 'store', 'migrate.js'), db]); }],
  // 확인이 끝날 때까지 새 서버는 일을 시작하지 않는다(server/index.js 의 HUB_TRIAL)
  ['새 서버 켜기', () => save({ child: startServer({ HUB_TRIAL: file }) })],
  ['상태 확인', async () => {
    await waitFor(to.version, job.child, 40_000);
    const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) });
    if (!page.ok) throw new Error(`첫 화면이 ${page.status} 로 답했습니다`);
  }],
];

async function rollBack() {
  const now = await health();
  // PC 를 껐다 켠 뒤라면 그 번호를 다른 프로그램이 쓰고 있을 수 있다
  if (job.child && (now?.pid === job.child || (!recover && alive(job.child)))) { process.kill(job.child); while (alive(job.child)) await sleep(100); }
  if (job.code) {
    if (recover) await remove(path.join(base, '.git', 'index.lock'));
    await git('reset', '--hard', '--quiet', from.sha);
    for (const [name, key] of KEPT) {
      const kept = path.join(base, '.update', key);
      if (!fs.existsSync(kept)) continue;
      await remove(path.join(base, name));
      await patiently(() => fs.renameSync(kept, path.join(base, name)));
    }
  }
  if (job.touched) {
    for (const tail of ['', '-wal', '-shm']) await remove(db + tail);
    await patiently(() => fs.copyFileSync(path.join(job.backup, 'hub.db'), db));
    if (fs.existsSync(path.join(job.backup, 'agents'))) await patiently(() => copy(path.join(job.backup, 'agents'), path.join(data, 'agents')));
  }
}

// 결과를 끝내 적지 못해도 서버는 켜야 한다
const note = (name, value) => write(beside(name), value).catch((error) => log(`${name} 을 적지 못함: ${error.message}`));
async function finish(result) {
  await note('result.json', { from: from.version, tag: to.tag, version: to.version, at: Date.now(), ...result });
  await remove(file);
}

async function main() {
  // 업데이트가 살아 있으면 파일의 시각이 계속 바뀐다. 멈춘 것만 되돌린다
  if (recover) {
    console.log('끝나지 않은 업데이트가 있어 확인합니다');
    for (let last = touched(); ;) { await sleep(TOUCH_MS * 4); const now = touched(); if (!now) return; if (now === last) break; last = now; }
  }
  const touch = () => { try { fs.utimesSync(file, new Date(), new Date()); } catch { /* 끝남 */ } };
  touch();
  setInterval(touch, TOUCH_MS).unref();
  log(`${recover ? '끊긴 업데이트 되돌리기' : '업데이트'} v${from.version} → ${to.tag}`);
  let problem = recover ? new Error('업데이트하는 도중에 꺼졌습니다') : null;
  if (!recover) {
    for (const [name, work] of STEPS) {
      log(name);
      try { await save({ step: name, pid: process.pid }); await work(); } catch (error) { problem = error; break; }
    }
  }
  if (!problem) {
    await finish({ status: 'done' });
    // db 로 이어지는 것은 풀을 받고 켤 때 남긴 것이다(server/store/backup.js)
    for (const name of fs.readdirSync(backups).filter((item) => /^\d{8}-\d{6}-(v|db)/.test(item)).sort().slice(0, -KEEP_BACKUPS)) await remove(path.join(backups, name));
    await remove(path.join(base, '.update'));
    log('끝남');
    return;
  }
  log(`실패: ${job.step}\n${problem.message}`);
  await rollBack();
  // 손으로 고친 코드나 PC 가 꺼진 것은 버전의 잘못이 아니다. 나머지는 다시 시도하지 않는다
  if (!recover && job.step !== '변경 확인') await note('failed.json', [...new Set([...readJson(beside('failed.json'), []), to.tag])]);
  await finish({ status: 'failed', step: job.step, output: problem.message.slice(-3000) });
  await waitFor(from.version, startServer(), 40_000);
  log(`v${from.version} 으로 되돌림`);
  await remove(path.join(base, '.update'));
}

main().then(() => process.exit(0), (error) => { log(`되돌리지 못함: ${error.stack}`); console.error(`업데이트를 되돌리지 못했습니다. ${path.join(data, 'logs', 'update.log')} 를 봐 주세요\n${error.message}`); process.exit(1); });
