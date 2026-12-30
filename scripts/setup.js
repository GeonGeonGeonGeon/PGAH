// 설치(setup.bat, scripts/linux/setup.sh): 필요한 것을 점검해 고치는 명령을 보이고, 의존성 설치와 화면 빌드를 한 뒤 data/ 를 만든다.
// 로그인이나 저장소 접근은 나중에 고쳐도 되므로 설치는 끝까지 한다.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { LINUX, base, data, health, how, npmScript, refuseRoot } from './launch.js';
import { prepare } from './prepare.js';

const MIN_NODE = 26;
const MIN_MEMORY = 3.5 * 1024 ** 3; // Claude Code 가 요구하는 4GB(문서). 4GB 서버는 조금 모자라게 보인다
const FIX = LINUX
  ? { node: 'curl -fsSL https://deb.nodesource.com/setup_26.x | sudo -E bash - && sudo apt install -y nodejs', git: 'sudo apt install -y git', again: '다시 실행하세요' }
  : { node: 'winget install --id OpenJS.NodeJS.LTS -e', git: 'winget install --id Git.Git -e', again: '새 창에서 다시 실행하세요' };
const bad = [];
const line = (mark, name, text, fix, label = '고치는 명령') => { console.log(`  ${mark} ${name}: ${text}${fix ? `\n      ${label}  ${fix}` : ''}`); if (mark === '✗') bad.push(name); };
const ask = (file, args) => new Promise((resolve) => {
  execFile(file, args, { cwd: base, windowsHide: true, encoding: 'utf8', timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }, (error, stdout, stderr) => resolve({ ok: !error, text: (stdout || stderr || error?.message || '').trim() }));
});
const stop = (text) => { console.error(`\n${text}`); process.exit(1); };

refuseRoot();
console.log('필요한 것을 점검합니다');
if (Number(process.versions.node.split('.')[0]) < MIN_NODE) {
  line('✗', 'Node.js', `v${process.versions.node} · ${MIN_NODE} 이상이 필요합니다`, FIX.node);
  stop(`Node.js 를 올리고 ${how.setup} 을 ${FIX.again}.`);
}
line('✓', 'Node.js', `v${process.versions.node}`);
if (LINUX && !process.env.HUB_NPM) {
  line('✗', 'npm', `찾을 수 없음(${npmScript})`, FIX.node);
  stop(`npm 이 함께 든 Node.js 를 설치하고 ${how.setup} 을 ${FIX.again}.`);
}
if (LINUX && os.totalmem() < MIN_MEMORY) line('-', '메모리', `${(os.totalmem() / 1024 ** 3).toFixed(1)}GB · AI 를 함께 돌리기에 모자랍니다. 8GB 를 권합니다`);

const { checkLogins } = await import('../server/runner/logins.js');
const [git, logins] = await Promise.all([ask('git', ['--version']), checkLogins()]);
if (git.ok) line('✓', 'git', git.text.replace('git version ', '')); else line('✗', 'git', '설치되어 있지 않음', FIX.git);
// 버전이 낮으면 로그인됐을 때는 까닭(why)이, 로그인 전에는 old 가 함께 온다. 그대로 쓸 수 있으므로 고칠 것(bad)에 넣지 않고 알리기만 한다
const { claude } = logins;
const old = claude.ok ? (claude.why ? claude : null) : claude.old ?? null;
if (claude.ok && old) line('!', 'Claude', `로그인됨 · ${old.why}`, old.fix, '올리는 명령');
else line(claude.ok ? '✓' : '✗', 'Claude', claude.ok ? '로그인됨' : claude.why, claude.fix);
if (!claude.ok && old) line('!', 'Claude 버전', old.why, old.fix, '올리는 명령');
line(logins.codex.ok ? '✓' : '-', 'Codex(선택)', logins.codex.ok ? '로그인됨' : logins.codex.why, logins.codex.fix);
if (LINUX && logins.codex.ok) {
  // 리눅스의 Codex 는 읽기 전용 배정(오너, 검증자)을 bubblewrap 으로 가둔다. 없거나 막혀 있으면 그 배정의 명령이 모두 실패한다(문서)
  const cage = await ask('bwrap', ['--unshare-user', '--unshare-net', '--ro-bind', '/', '/', '/bin/true']);
  line(cage.ok ? '✓' : '✗', 'Codex 샌드박스', cage.ok ? 'bubblewrap 이 됨' : 'bubblewrap 이 없거나 막혀 있음. 설치해도 안 되면 README 의 "서버에 설치" 를 보세요', 'sudo apt install -y bubblewrap');
}
if (git.ok) {
  const source = await ask('git', ['ls-remote', '--tags', 'origin']);
  if (source.ok) line('✓', '베이스 저장소', '새 버전을 확인할 수 있음');
  else line('✗', '베이스 저장소', `접근할 수 없어 자동 업데이트가 되지 않음. 아래 명령을 실행하고 로그인 창이 뜨면 로그인하세요\n      ${(/^fatal: .*/m.exec(source.text)?.[0] ?? source.text).slice(0, 200)}`, `git -C "${base}" ls-remote origin`);
}

if (await health()) stop(`허브가 켜져 있습니다. ${how.stop} 으로 끄고 다시 실행하세요.`);
try { await prepare({ force: true, show: true, say: (text) => console.log(`\n${text}`) }); } catch (error) { stop(`${error.message}\n위의 오류를 확인하고 ${how.setup} 을 다시 실행하세요.`); }
fs.mkdirSync(data, { recursive: true });
console.log(`\n설치했습니다.${bad.length ? ` 먼저 고칠 것: ${bad.join(', ')}. 위의 명령을 실행하세요.` : ''}${LINUX ? '' : ' start.bat 을 실행하면 허브가 켜집니다.'}`);
// 위의 안내는 설치 기록에 밀려 올라가므로 끝에 한 번 더 보인다
if (old) console.log(`\n! Claude: ${old.why}\n  ${claude.ok ? '지금 그대로 써도 됩니다.' : '로그인만 하면 이 버전으로도 쓸 수 있습니다.'}${old.fix ? ` 올리려면 아래 명령을 실행하세요. 허브를 켠 뒤에 올렸으면 화면의 로그인 목록에서 '다시 확인' 을 누르세요.\n      ${old.fix}` : ''}`);
