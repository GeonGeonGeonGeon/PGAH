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

// 윈도우에서 'claude' 로 띄우면 실제로 도는 파일
const inPath = () => folders().map((dir) => path.join(dir, 'claude.exe')).find((item) => fs.existsSync(item));

export function claudeCommand() {
  if (LINUX) return places().map((dir) => path.join(dir, 'claude')).find((item) => fs.existsSync(item)) ?? 'claude';
  if (inPath()) return 'claude';
  const local = path.join(localBin(), 'claude.exe');
  return inNpm('@anthropic-ai/claude-code/bin/claude.exe') ?? (fs.existsSync(local) ? local : 'claude');
}

// 실제로 도는 파일. 찾지 못하면 undefined
export function claudeFile() {
  const command = claudeCommand();
  return command === 'claude' ? inPath() : command;
}

// 띄우는 Claude Code 를 설치한 방식에 맞는 올리는 명령(공식 문서). winget 것에 claude update 를 하면 올리지 않고 최신이라고만 답한다.
// 방식을 모르면 문서가 두루 권하는 claude update 다. winget 이나 npm 명령은 Claude Code 를 하나 더 깔거나 실패할 수 있다
export function claudeUpgrade() {
  const file = claudeFile();
  if (!file) return 'claude update';
  let real = file;
  try { real = fs.realpathSync(file); } catch { /* 링크를 못 읽으면 보이는 경로로만 본다 */ }
  // winget 은 Links 에 링크를 두고, 링크를 못 만드는 PC 에서는 Packages 안의 폴더를 PATH 에 넣는다
  if ([file, real].some((item) => /[\\/]WinGet[\\/](Links|Packages)[\\/]|[\\/]Anthropic\.ClaudeCode_/i.test(item))) return 'winget upgrade Anthropic.ClaudeCode';
  if (/[\\/]node_modules[\\/]@anthropic-ai[\\/]claude-code[\\/]/i.test(real)) return `npm install -g @anthropic-ai/claude-code@latest${LINUX && path.dirname(file) === localBin() ? ' --prefix ~/.local' : ''}`;
  // 공식 설치 파일은 PATH 에 없을 수 있다. 그러면 이름만으로는 터미널에서 켜지지 않아 파일을 바로 가리킨다
  if (folders().some((dir) => path.relative(dir, path.dirname(file)) === '')) return 'claude update';
  if (LINUX) return '~/.local/bin/claude update';
  return `${/[^\w\\:.-]/.test(file) ? `& "${file}"` : file} update`;
}

// 정한 버전으로 바꾸는 명령. 새 버전이 허브와 맞지 않을 때 앞 버전으로 되돌리라고 알린다(precheck.js)
export function claudeInstall(version) {
  const upgrade = claudeUpgrade();
  if (upgrade.startsWith('winget')) return `winget install --id Anthropic.ClaudeCode -e --version ${version} --force`;
  return upgrade.startsWith('npm') ? upgrade.replace('@latest', `@${version}`) : upgrade.replace(/ update$/, ` install ${version}`);
}
export const codexInstall = (version) => `npm install -g @openai/codex@${version}${LINUX ? ' --prefix ~/.local' : ''}`;

export function codexScript() {
  const script = inNpm('@openai/codex/bin/codex.js');
  if (!script) throw new Error('Codex CLI 가 설치되어 있지 않습니다(npm install -g @openai/codex)');
  return script;
}
