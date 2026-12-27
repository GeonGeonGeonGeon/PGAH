// 프로세스 살피기와 끝내기(Windows).
import { execFile } from 'node:child_process';

const run = (file, args) => new Promise((resolve) => { execFile(file, args, { windowsHide: true, encoding: 'utf8' }, (error, stdout) => resolve(error ? null : stdout)); });

export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
export const killTree = (pid) => run('taskkill', ['/pid', String(pid), '/T', '/F']);

// 번호가 다른 프로그램에 다시 쓰였는지 시작 시각으로 가린다
export async function isSameProcess(pid, startedAt) {
  if (!pid || !alive(pid)) return false;
  const out = await run('powershell.exe', ['-NoProfile', '-Command', `[DateTimeOffset]::new((Get-Process -Id ${Number(pid)}).StartTime).ToUnixTimeMilliseconds()`]);
  return out !== null && Math.abs(Number(out.trim()) - startedAt) < 10_000;
}
