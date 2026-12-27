// 서버를 콘솔 없이 뒤에서 켠다. 출력은 data/logs/start.log 에 쌓인다. 켜기(start.js)와 다시 켜기(restart.js)가 함께 쓴다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const base = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const data = path.resolve(process.env.HUB_DATA ?? path.join(base, 'data'));
export const port = Number(process.env.HUB_PORT ?? JSON.parse(fs.readFileSync(path.join(base, 'config', 'defaults.json'), 'utf8')).port);
export const url = `http://127.0.0.1:${port}`;
export const startLog = path.join(data, 'logs', 'start.log');
export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
export async function health() { try { return await (await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) })).json(); } catch { return null; } }

export function launch() {
  fs.mkdirSync(path.dirname(startLog), { recursive: true });
  const out = fs.openSync(startLog, 'a');
  spawn(process.execPath, [path.join(base, 'server', 'index.js')], { cwd: base, detached: true, stdio: ['ignore', out, out], windowsHide: true }).unref();
}
