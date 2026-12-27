// 설치된 CLI 찾기. npm 은 PATH 에 .cmd 만 두는데 셸 없이는 .cmd 를 띄울 수 없어, 패키지 안의 본체를 찾는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const folders = () => (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
const inNpm = (file) => [path.join(process.env.APPDATA ?? '', 'npm'), ...folders()].map((dir) => path.join(dir, 'node_modules', file)).find((item) => fs.existsSync(item));

export function claudeCommand() {
  if (folders().some((dir) => fs.existsSync(path.join(dir, 'claude.exe')))) return 'claude';
  const local = path.join(os.homedir(), '.local', 'bin', 'claude.exe');
  return inNpm('@anthropic-ai/claude-code/bin/claude.exe') ?? (fs.existsSync(local) ? local : 'claude');
}

export function codexScript() {
  const script = inNpm('@openai/codex/bin/codex.js');
  if (!script) throw new Error('Codex CLI 가 설치되어 있지 않습니다(npm install -g @openai/codex)');
  return script;
}
