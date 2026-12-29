// 트레이 아이콘(tray.ps1)을 콘솔 없이 띄운다. 서버나 이 프로그램이 끝나도 남는다. 이미 떠 있으면 새로 띄운 것이 스스로 물러난다.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { base, data, port } from './launch.js';

export const script = path.join(import.meta.dirname, 'tray.ps1');
export const trayId = crypto.createHash('sha256').update(`${data.toLowerCase()}|${port}`).digest('hex').slice(0, 16);
const WAIT_MS = 10_000;

// 띄웠으면 true. 트레이는 덤이라 뜨지 못해도 서버를 켜는 일은 그대로 이어진다. 시험은 HUB_NO_TRAY 로 끈다.
// PowerShell 은 콘솔이 아예 없으면(detached) 바로 끝나므로 숨은 콘솔로 띄우고, 그것이 진짜 트레이를 띄울 때까지 기다린다
export function openTray() {
  if (process.env.HUB_NO_TRAY || process.platform !== 'win32') return Promise.resolve(false);
  const shell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve) => {
    // 오래 사는 프로그램이라 설치 폴더를 작업 폴더로 쥐지 않는다. 그래서 HUB_DATA 는 절대 경로로 바꿔 준다
    const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Launch', '-Base', path.resolve(base), '-Data', data, '-Port', String(port), '-Node', process.execPath, '-Id', trayId],
      { cwd: os.tmpdir(), stdio: 'ignore', windowsHide: true, timeout: WAIT_MS, env: { ...process.env, ...(process.env.HUB_DATA && { HUB_DATA: data }) } });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}
