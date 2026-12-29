// 서비스(pgah.service)의 본체. 허브를 켜고, 꺼져 있으면 다시 켠다.
// 허브는 업데이트와 재시작 때 스스로 다른 프로세스로 바뀌므로 systemd 가 서버를 직접 지켜볼 수 없다. 그래서 /health 로 살핀다.
// 사용자가 끈 것(stop.js 가 남기는 표시)과, 업데이트하거나 준비하느라 꺼져 있는 것은 그대로 둔다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { base, data, health, sleep, stopped } from '../launch.js';

const LOOK_MS = Number(process.env.HUB_KEEP_MS ?? 10_000);
const MISSES = 3; // 다시 켜는 몇 초 동안은 답이 없다
const FRESH_MS = 15_000; // 업데이트와 준비는 도는 동안 2초마다 자기 파일의 시각을 바꾼다. 멈춘 것은 start.sh 가 마무리한다
const SLOWEST_MS = 10 * 60_000;

const busy = () => [path.join(data, 'update', 'running.json'), path.join(data, 'prepare.lock')]
  .some((file) => Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) < FRESH_MS);
// 켜졌으면 true. 까닭은 start.js 가 찍고, 서비스의 기록(journalctl -u pgah)에 남는다
const start = () => new Promise((resolve) => {
  const child = spawn('bash', [path.join(base, 'scripts', 'linux', 'start.sh')], { cwd: base, stdio: 'inherit', windowsHide: true });
  child.on('error', (error) => { console.error(error.message); resolve(false); });
  child.on('close', (code) => resolve(code === 0));
});

let wait = LOOK_MS;
fs.rmSync(stopped, { force: true });
for (let misses = MISSES; ; await sleep(wait)) {
  if (fs.existsSync(stopped) || busy() || (await health())?.ok) { misses = 0; wait = LOOK_MS; continue; }
  misses += 1;
  if (misses < MISSES) continue;
  console.log('허브를 켭니다');
  // 켜지 못하면 간격을 늘려 가며 다시 해 본다. 인터넷이 돌아오거나 사용자가 고치면 켜진다
  if (await start()) { misses = 0; wait = LOOK_MS; } else wait = Math.min(wait * 2, SLOWEST_MS);
}
