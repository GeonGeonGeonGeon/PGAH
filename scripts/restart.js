// 앞 서버가 꺼지기를 기다렸다가 새 서버를 켠다. 서버와 떨어져 돌아야 하므로 따로 띄운다(server/api/system.js).
import { alive } from '../server/runner/processes.js';
import { launch, sleep } from './launch.js';

// 앞 서버는 이 스크립트가 제대로 열렸다는 말을 듣고서야 꺼진다
process.send?.('ready');
if (process.connected) process.disconnect();

const old = Number(process.argv[2]);
const end = Date.now() + 30_000;
while (old && alive(old) && Date.now() < end) await sleep(100);
launch();
