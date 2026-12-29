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
export const LINUX = process.platform !== 'win32';
// 사용자에게 알려 줄 명령. 리눅스에서는 systemd 가 켜 두므로 켜기는 서비스에 맡긴다(scripts/linux)
export const how = LINUX
  ? { setup: 'bash scripts/linux/setup.sh', start: 'sudo systemctl restart pgah', stop: 'bash scripts/linux/stop.sh' }
  : { setup: 'setup.bat', start: 'start.bat', stop: 'stop.bat' };
// 사용자가 일부러 껐다는 표시. 꺼진 허브를 다시 켜는 서비스(scripts/linux/keep.js)가 본다
export const stopped = path.join(data, 'stopped');
// 리눅스의 npm 은 node 옆이 아니라 ../lib 에 있다. prepare.js 가 이 환경변수로 찾는다
export const npmScript = path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
if (LINUX && fs.existsSync(npmScript)) process.env.HUB_NPM ??= npmScript;
// Claude Code 는 root 에서 허브가 쓰는 권한 방식(bypassPermissions)을 거부한다(문서). 켜 두고 일이 모두 실패하기 전에 멈춘다
export function refuseRoot() {
  if (!LINUX || process.getuid() !== 0 || process.env.HUB_FAKE) return;
  console.error('root 나 sudo 로는 켤 수 없습니다. 일반 계정으로 로그인해 sudo 없이 다시 실행해 주세요(README 의 "서버에 설치")');
  process.exit(1);
}
export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
export async function health() { try { return await (await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) })).json(); } catch { return null; } }

export function launch() {
  fs.mkdirSync(path.dirname(startLog), { recursive: true });
  const out = fs.openSync(startLog, 'a');
  // 허브가 켠 AI 가 켰더라도 그 실행에 딸린 것이 아니다. 리눅스에서는 그 실행을 멈출 때 이 표시로 찾아 끝낸다(server/runner/proc.js)
  const { HUB_RUN_DIR, ...env } = process.env;
  const child = spawn(process.execPath, [path.join(base, 'server', 'index.js')], { cwd: base, detached: true, stdio: ['ignore', out, out], windowsHide: true, env: LINUX ? env : process.env });
  child.unref();
  return child;
}
