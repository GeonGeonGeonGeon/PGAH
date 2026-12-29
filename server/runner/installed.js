// 설치된 CLI 찾기. 윈도우의 npm 은 PATH 에 .cmd 만 두는데 셸 없이는 .cmd 를 띄울 수 없어, 패키지 안의 본체를 찾는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LINUX = process.platform !== 'win32';
const folders = () => (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
const localBin = () => path.join(os.homedir(), '.local', 'bin');
// 리눅스에서 서버는 systemd 가 켜므로 터미널의 PATH 를 받지 않는다. 설치 안내대로 깔리는 ~/.local/bin 도 본다
const places = () => (LINUX ? [...folders(), localBin()] : [path.join(process.env.APPDATA ?? '', 'npm'), ...folders()]);

// npm 으로 전역 설치한 패키지 안의 파일. 없으면 undefined. 리눅스는 실행 파일이 bin 에, 패키지는 그 옆의 lib/node_modules 에 있다
export const inNpm = (file) => places().map((dir) => path.join(dir, ...(LINUX ? ['..', 'lib'] : []), 'node_modules', file)).find((item) => fs.existsSync(item));

export function claudeCommand() {
  if (LINUX) return places().map((dir) => path.join(dir, 'claude')).find((item) => fs.existsSync(item)) ?? 'claude';
  if (folders().some((dir) => fs.existsSync(path.join(dir, 'claude.exe')))) return 'claude';
  const local = path.join(localBin(), 'claude.exe');
  return inNpm('@anthropic-ai/claude-code/bin/claude.exe') ?? (fs.existsSync(local) ? local : 'claude');
}

export function codexScript() {
  const script = inNpm('@openai/codex/bin/codex.js');
  if (!script) throw new Error('Codex CLI 가 설치되어 있지 않습니다(npm install -g @openai/codex)');
  return script;
}
