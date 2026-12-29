// 지금 폴더의 서버 코드가 켜지는지 본다. 재시작은 이것이 통과한 뒤에만 앞 서버를 끈다(server/api/system.js 와 트레이).
// 이 PC 의 DB 를 임시 데이터 폴더에 베끼고, 비어 있는 포트로 진짜 서버를 켰다 끈다. 쓰고 있는 허브의 포트와 자료는 바꾸지 않는다.
//   node scripts/check.js
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { copyDb } from '../server/store/backup.js';
import { base, data, sleep } from './launch.js';

const WAIT_MS = 20_000;
const TOGETHER = 8;
const DETAIL = 3000;
class DataProblem extends Error {} // 코드는 켜지지만 이 PC 의 자료로는 켜지지 않는다

// 훅·중계·도구 다리는 서버가 따로 띄우므로 서버를 켜 보는 것만으로는 드러나지 않는다. 그래서 모든 파일의 문법도 본다
async function checkSyntax() {
  const files = ['server', 'scripts'].flatMap((dir) => fs.readdirSync(path.join(base, dir), { recursive: true }).filter((name) => name.endsWith('.js')).map((name) => path.join(base, dir, name)));
  const problems = [];
  const look = (file) => new Promise((resolve) => {
    execFile(process.execPath, ['--check', file], { windowsHide: true }, (error, _out, text) => { if (error) problems.push(text.trim() || error.message); resolve(); });
  });
  await Promise.all(Array.from({ length: TOGETHER }, async () => { while (files.length) await look(files.pop()); }));
  if (problems.length) throw new Error(problems.join('\n\n'));
}

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

// DB 구조를 이 코드에 맞춰 본다. file 이 :memory: 면 빈 DB 다
const migrate = (file) => new Promise((resolve, reject) => {
  execFile(process.execPath, [path.join(base, 'server', 'store', 'migrate.js'), file], { windowsHide: true, encoding: 'utf8' }, (error, _out, text) => { if (error) reject(new Error(text.trim() || error.message)); else resolve(); });
});

// 이 PC 의 DB 를 folder 에 베껴 새 구조로 바꿔 본다. 빈 DB 로는 이미 든 자료 때문에 실패하는 것이 드러나지 않는다
async function tryData(folder) {
  const [real, copy] = [data, folder].map((dir) => path.join(dir, 'hub.db'));
  if (!fs.existsSync(real)) return;
  try { copyDb(real, copy); } catch (error) { throw new DataProblem(`자료를 베끼지 못해 확인하지 못했습니다: ${error.message}`); }
  try { await migrate(copy); } catch (error) { throw new DataProblem(error.message); }
}

// folder 를 데이터 폴더로 켜 본다. HUB_TRIAL 의 파일이 있는 동안 서버는 아무 일도 시작하지 않는다(server/api/main.js).
// 진짜 자료의 사본이라 이 스크립트가 도중에 죽어도 홀로 남아 일을 시작하면 안 된다. stdin 이 닫히면 스스로 끝나게 한다
const LEASH = `data:text/javascript,${encodeURIComponent("process.stdin.on('close', () => process.exit(1)).resume()")}`;
async function tryServer(folder) {
  const trial = path.join(folder, 'trial');
  fs.writeFileSync(trial, '');
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', LEASH, path.join(base, 'server', 'index.js')], { cwd: base, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'], env: { ...process.env, HUB_DATA: folder, HUB_PORT: String(port), HUB_TRIAL: trial } });
  const gone = new Promise((resolve) => { child.once('close', resolve); child.once('error', resolve); });
  let ended = false;
  let said = '';
  gone.then(() => { ended = true; });
  child.stderr.on('data', (chunk) => { said += chunk; });
  try {
    for (const end = Date.now() + WAIT_MS; ;) {
      if (ended) throw new Error(said.trim() || `서버가 종료 코드 ${child.exitCode} 로 끝났습니다`);
      const now = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((response) => response.json(), () => null);
      if (now?.ok) return;
      if (Date.now() > end) throw new Error(`${said}\n${WAIT_MS / 1000}초 안에 켜지지 않았습니다`.trim());
      fs.utimesSync(trial, new Date(), new Date()); // 멈춘 업데이트로 보이지 않게 한다
      await sleep(100);
    }
  } finally {
    child.kill();
    await gone;
  }
}

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-check-'));
// 치우지 못해도 켜지는지의 답은 그대로다
const clear = () => { try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 임시 폴더에 남는다 */ } };
try {
  await checkSyntax();
  await migrate(':memory:');
  await tryData(folder);
  await tryServer(folder);
  clear();
  process.exit(0);
} catch (error) {
  clear();
  // 트레이 알림은 앞부분만 보이므로 결론부터 적고, node 안쪽의 줄은 뺀다
  const detail = error.message.split('\n').filter((line) => line.trim() && !/^\s+at .*\(?node:|^Node\.js v/.test(line)).join('\n').slice(0, DETAIL);
  console.error(`${error instanceof DataProblem ? '새 코드가 이 PC에 있는 자료로는 켜지지 않습니다' : '서버 코드에 문제가 있어 새 서버가 켜지지 않습니다'}\n${detail}`);
  process.exit(1);
}
