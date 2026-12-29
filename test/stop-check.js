// AI 가 명령을 막 시작하는 순간에 멈춰도 그 명령이 남지 않는지 잰다: node test/stop-check.js
// 우연에 기대는 측정이고 프로세스를 수백 개 띄우므로 npm test 에는 넣지 않는다. 1분쯤 걸린다. 놓친 것은 세고 나서 모두 끝낸다.
import { execFileSync, spawn } from 'node:child_process';
import { killTree } from '../server/runner/processes.js';
import { sleep } from './lab.js';

const TRIES = 300;
const TOGETHER = 10; // 전체 시험을 돌릴 때처럼 바쁘게 한다
const START = 1200; // CLI 흉내가 켜지고 이만큼 뒤에 셸 명령을 시작한다
const SPREAD = 1400; // 멈추라고 한 뒤 실제로 끝날 때까지 0.4~1초가 걸린다. 끝나는 순간이 명령의 시작에 걸리도록 그보다 넓게 흩는다
const mark = 4_000_000 + Math.floor(Math.random() * 900) * 1000; // 이 측정이 띄운 것만 찾는 표시
const cli = (index) => `process.stdout.write('go'); setTimeout(() => require('child_process').spawnSync('bash', ['-c', 'node -e "setTimeout(()=>{},${mark + index})"'], { windowsHide: true }), ${START});`;

// 남은 명령의 [프로세스 번호, 시도 번호]
function left() {
  const list = execFileSync('powershell.exe', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | Where-Object { $_.CommandLine -notlike '*spawnSync*' } | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"], { encoding: 'utf8' });
  return [...list.matchAll(/^(\d+) .*setTimeout\(\(\)=>\{\},(\d+)\)/gm)].map(([, pid, at]) => [Number(pid), Number(at) - mark]).filter(([, index]) => index >= 0 && index < TRIES);
}

const when = Array.from({ length: TRIES }, (_, index) => (index / TRIES) * SPREAD);
for (let from = 0; from < TRIES; from += TOGETHER) {
  await Promise.all(when.slice(from, from + TOGETHER).map(async (wait, offset) => {
    const child = spawn(process.execPath, ['-e', cli(from + offset)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const gone = new Promise((resolve) => { child.once('exit', resolve); });
    await new Promise((resolve) => { child.stdout.once('data', resolve); });
    await sleep(wait);
    await killTree(child.pid);
    await gone;
  }));
}
await sleep(1000);
const missed = left();
for (const [pid] of missed) try { process.kill(pid); } catch { /* 그사이 끝남 */ }
console.log(`멈춘 뒤에도 남은 명령 ${missed.length}/${TRIES}`);
if (missed.length) {
  console.log(`명령을 시작한 때를 0 으로 볼 때 멈춘 시각(ms): ${missed.map(([, index]) => Math.round(when[index] - START)).sort((a, b) => a - b).join(', ')}`);
  process.exitCode = 1;
}
