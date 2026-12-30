// 로그인된 CLI 확인. 모델은 부르지 않는다. 계정 정보는 읽어도 남기지 않고 됐는지만 돌려준다.
import { execFile } from 'node:child_process';
import { claudeCommand, claudeUpgrade, codexScript } from './installed.js';

// 리눅스 서버에는 브라우저가 없다. Codex 는 다른 기기의 브라우저에서 코드를 넣는 방식으로, 설치는 sudo 없이 내 계정에 한다
export const FIX = process.platform === 'win32'
  ? { claude: 'winget install --id Anthropic.ClaudeCode -e', codex: 'npm install -g @openai/codex', codexLogin: 'codex login' }
  : { claude: 'curl -fsSL https://claude.ai/install.sh | bash', codex: 'npm install -g @openai/codex --prefix ~/.local', codexLogin: 'codex login --device-auth' };

const run = (file, args, options) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, encoding: 'utf8', timeout: 20_000, ...options }, (error, stdout, stderr) => resolve({ ok: !error, missing: error?.code === 'ENOENT', text: `${stdout}${stderr}` }));
});

// Opus 5.6 을 쓸 수 있는 가장 낮은 Claude Code(공식 문서 model-config). 이보다 낮으면 별칭 opus 가 옛 모델로 돈다
const NEEDED = [2, 1, 354];

// 버전이 낮다는 안내. 낮지 않거나 버전을 모르면 null 이다. 낮아도 쓸 수는 있으므로 로그인 여부는 바꾸지 않는다
function outdated({ ok, text }) {
  const found = ok && /^(\d+)\.(\d+)\.(\d+)\b/m.exec(text);
  if (!found) return null;
  const now = found.slice(1).map(Number);
  const at = now.findIndex((part, index) => part !== NEEDED[index]);
  return at >= 0 && now[at] < NEEDED[at] ? { why: `버전이 낮아 Opus 5.6 을 쓸 수 없음(지금 ${found[0]})`, fix: claudeUpgrade() } : null;
}

async function claude(ask) {
  const command = claudeCommand();
  const [result, version] = await Promise.all([ask(command, ['auth', 'status']), ask(command, ['--version'])]);
  if (result.missing) return { ok: false, why: '설치되어 있지 않음', fix: FIX.claude };
  let loggedIn = result.ok;
  try { loggedIn = JSON.parse(result.text).loggedIn === true; } catch { /* 옛 버전은 글로 답한다. 종료 코드로 본다 */ }
  const old = outdated(version);
  // 로그인 전이면 로그인 명령이 먼저고, 버전 안내는 old 에 따로 담아 함께 보인다
  return loggedIn ? { ok: true, ...old } : { ok: false, why: '로그인되어 있지 않음', fix: 'claude auth login', ...(old && { old }) };
}

async function codex(ask) {
  let script;
  try { script = codexScript(); } catch { return { ok: false, why: '설치되어 있지 않음', fix: FIX.codex }; }
  const result = await ask(process.execPath, [script, 'login', 'status']);
  return result.ok && !/not logged in/i.test(result.text) ? { ok: true } : { ok: false, why: '로그인되어 있지 않음', fix: FIX.codexLogin };
}

// ask 는 시험이 CLI 의 답을 지어낼 때만 준다
export async function checkLogins(ask = run) {
  const [a, b] = await Promise.all([claude(ask), codex(ask)]);
  return { claude: a, codex: b, ...(process.env.HUB_FAKE && { fake: { ok: true } }) };
}
