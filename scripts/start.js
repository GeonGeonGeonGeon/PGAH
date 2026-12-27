// 서버를 켜고 브라우저를 연다(start.bat). 이미 켜져 있으면 브라우저만 연다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { base, health, launch, sleep, startLog, url } from './launch.js';

const WAIT_MS = 30_000;
if (!fs.existsSync(path.join(base, 'node_modules')) || !fs.existsSync(path.join(base, 'web', 'dist', 'index.html'))) {
  console.error('아직 설치하지 않았습니다. setup.bat 을 먼저 실행해 주세요');
  process.exit(1);
}
let now = await health();
if (!now?.ok) {
  const from = fs.statSync(startLog, { throwIfNoEntry: false })?.size ?? 0;
  launch();
  for (const end = Date.now() + WAIT_MS; !now?.ok && Date.now() < end; now = await health()) await sleep(200);
  if (!now?.ok) {
    console.error(`허브가 켜지지 않았습니다. 기록: ${startLog}\n${fs.readFileSync(startLog).subarray(from).toString('utf8').slice(-2000)}`);
    process.exit(1);
  }
}
console.log(`허브 v${now.version} · ${url}\n끄려면 stop.bat 을 실행하세요`);
if (!process.env.HUB_NO_BROWSER) spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref();
