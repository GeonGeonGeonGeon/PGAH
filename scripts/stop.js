// 서버를 끈다(stop.bat, scripts/linux/stop.sh). 실행 중인 AI 는 중계가 붙들고 있어 끝까지 돌고, 다시 켜면 이어서 받는다.
import fs from 'node:fs';
import path from 'node:path';
import { LINUX, data, health, sleep, stopped, url } from './launch.js';

// 리눅스의 서비스가 고장으로 보고 다시 켜지 않게 적어 둔다(scripts/linux/keep.js). start.js 가 새 코드를 넣으려고 잠깐 끌 때(--again)는 적지 않는다
if (LINUX && fs.existsSync(data) && !process.argv.includes('--again')) fs.writeFileSync(stopped, '');
if (!await health()) { console.log('허브가 꺼져 있습니다'); process.exit(0); }
const answer = await fetch(`${url}/api/system/stop`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-key': fs.readFileSync(path.join(data, 'ui-key'), 'utf8').trim() }, body: '{}' });
if (!answer.ok) { fs.rmSync(stopped, { force: true }); console.error(`끄지 못했습니다: ${(await answer.json()).error}`); process.exit(1); }
for (const end = Date.now() + 10_000; await health() && Date.now() < end;) await sleep(200);
console.log('허브를 껐습니다. 실행 중이던 AI 는 끝까지 돌고, 다시 켜면 결과를 받습니다');
