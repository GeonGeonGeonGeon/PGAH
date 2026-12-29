// 셸 명령 하나를 끝까지 돌린다. AI 가 쓰던 셸 그대로(Claude 는 Git Bash, Codex 는 PowerShell. 리눅스에서는 둘 다 bash) 돌려야 같은 결과가 나온다.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { killTree } from './processes.js';

// POSIX 셸(sh, bash)이 글 그대로 받게 감싼다
export const quoteSh = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

// 윈도우에서는 PATH 의 bash 가 WSL 것일 수 있어 git 에 딸린 것을 찾는다
function bashPath() {
  if (process.platform !== 'win32') return 'bash';
  if (process.env.CLAUDE_CODE_GIT_BASH_PATH) return process.env.CLAUDE_CODE_GIT_BASH_PATH;
  try {
    const found = path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '../../../bin/bash.exe');
    if (fs.existsSync(found)) return found;
  } catch { /* 아래로 */ }
  return 'bash';
}

export function commandOf(shell, command) {
  if (shell !== 'powershell') return [bashPath(), ['-c', command]];
  // 마지막 프로그램의 종료 코드를 그대로 내보낸다. 프로그램을 부르지 않았으면 마지막 명령의 성패를 쓴다
  const script = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'\n${command}\n$ok=$?; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $ok) { exit 1 }`;
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]];
}

// → { code, output, ms, timedOut }. stopped() 가 참이 되면 도중에 끝낸다
export function runShell({ shell, command, cwd, env = process.env, timeoutMs = 0, stopped = () => false }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const [file, args] = commandOf(shell, command);
    const child = spawn(file, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    let killed = null;
    for (const stream of [child.stdout, child.stderr]) { stream.setEncoding('utf8'); stream.on('data', (chunk) => { output += chunk; }); }
    const watch = setInterval(() => {
      timedOut ||= Boolean(timeoutMs) && Date.now() - started > timeoutMs;
      if (timedOut || stopped()) { clearInterval(watch); killed = killTree(child.pid); }
    }, 250);
    const finish = (code) => { clearInterval(watch); resolve({ code, output, ms: Date.now() - started, timedOut }); };
    child.on('error', (error) => { output += error.message; finish(-1); });
    child.on('close', async (code) => { await killed; finish(code ?? -1); });
  });
}
