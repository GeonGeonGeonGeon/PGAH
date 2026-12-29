// 로그인된 CLI 확인. 모델은 부르지 않는다. 계정 정보는 읽어도 남기지 않고 됐는지만 돌려준다.
import { execFile } from 'node:child_process';
import { claudeCommand, codexScript } from './installed.js';

// 리눅스 서버에는 브라우저가 없다. Codex 는 다른 기기의 브라우저에서 코드를 넣는 방식으로, 설치는 sudo 없이 내 계정에 한다
export const FIX = process.platform === 'win32'
  ? { claude: 'winget install --id Anthropic.ClaudeCode -e', codex: 'npm install -g @openai/codex', codexLogin: 'codex login' }
  : { claude: 'curl -fsSL https://claude.ai/install.sh | bash', codex: 'npm install -g @openai/codex --prefix ~/.local', codexLogin: 'codex login --device-auth' };

const run = (file, args, options) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, encoding: 'utf8', timeout: 20_000, ...options }, (error, stdout, stderr) => resolve({ ok: !error, missing: error?.code === 'ENOENT', text: `${stdout}${stderr}` }));
});

async function claude() {
  const result = await run(claudeCommand(), ['auth', 'status']);
  if (result.missing) return { ok: false, why: '설치되어 있지 않음', fix: FIX.claude };
  let loggedIn = result.ok;
  try { loggedIn = JSON.parse(result.text).loggedIn === true; } catch { /* 옛 버전은 글로 답한다. 종료 코드로 본다 */ }
  return loggedIn ? { ok: true } : { ok: false, why: '로그인되어 있지 않음', fix: 'claude auth login' };
}

async function codex() {
  let script;
  try { script = codexScript(); } catch { return { ok: false, why: '설치되어 있지 않음', fix: FIX.codex }; }
  const result = await run(process.execPath, [script, 'login', 'status']);
  return result.ok && !/not logged in/i.test(result.text) ? { ok: true } : { ok: false, why: '로그인되어 있지 않음', fix: FIX.codexLogin };
}

export async function checkLogins() {
  const [a, b] = await Promise.all([claude(), codex()]);
  return { claude: a, codex: b, ...(process.env.HUB_FAKE && { fake: { ok: true } }) };
}
