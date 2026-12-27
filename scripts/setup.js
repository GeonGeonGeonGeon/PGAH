// 설치(setup.bat): 필요한 것을 점검해 고치는 명령을 보이고, 의존성 설치와 화면 빌드를 한 뒤 data/ 를 만든다.
// 로그인이나 저장소 접근은 나중에 고쳐도 되므로 설치는 끝까지 한다.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { base, data, health } from './launch.js';

const MIN_NODE = 26;
const bad = [];
const line = (mark, name, text, fix) => { console.log(`  ${mark} ${name}: ${text}${fix ? `\n      고치는 명령  ${fix}` : ''}`); if (mark === '✗') bad.push(name); };
const ask = (file, args) => new Promise((resolve) => {
  execFile(file, args, { cwd: base, windowsHide: true, encoding: 'utf8', timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }, (error, stdout, stderr) => resolve({ ok: !error, text: (stdout || stderr || error?.message || '').trim() }));
});
const work = (args) => new Promise((resolve) => { spawn(process.execPath, args, { cwd: base, stdio: 'inherit' }).on('close', (code) => resolve(code === 0)); });
const stop = (text) => { console.error(`\n${text}`); process.exit(1); };

console.log('필요한 것을 점검합니다');
if (Number(process.versions.node.split('.')[0]) < MIN_NODE) {
  line('✗', 'Node.js', `v${process.versions.node} · ${MIN_NODE} 이상이 필요합니다`, 'winget install --id OpenJS.NodeJS.LTS -e');
  stop('Node.js 를 올리고 새 창에서 setup.bat 을 다시 실행하세요.');
}
line('✓', 'Node.js', `v${process.versions.node}`);

const { checkLogins } = await import('../server/runner/logins.js');
const [git, logins] = await Promise.all([ask('git', ['--version']), checkLogins()]);
if (git.ok) line('✓', 'git', git.text.replace('git version ', '')); else line('✗', 'git', '설치되어 있지 않음', 'winget install --id Git.Git -e');
line(logins.claude.ok ? '✓' : '✗', 'Claude', logins.claude.ok ? '로그인됨' : logins.claude.why, logins.claude.fix);
line(logins.codex.ok ? '✓' : '-', 'Codex(선택)', logins.codex.ok ? '로그인됨' : logins.codex.why, logins.codex.fix);
if (git.ok) {
  const source = await ask('git', ['ls-remote', '--tags', 'origin']);
  if (source.ok) line('✓', '베이스 저장소', '새 버전을 확인할 수 있음');
  else line('✗', '베이스 저장소', `접근할 수 없어 자동 업데이트가 되지 않음. 아래 명령을 실행하고 로그인 창이 뜨면 로그인하세요\n      ${(/^fatal: .*/m.exec(source.text)?.[0] ?? source.text).slice(0, 200)}`, `git -C "${base}" ls-remote origin`);
}

if (await health()) stop('허브가 켜져 있습니다. stop.bat 으로 끄고 다시 실행하세요.');
console.log('\n의존성을 설치합니다');
if (!await work([process.env.HUB_NPM ?? path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'ci', '--ignore-scripts', '--include=dev', '--no-audit', '--no-fund'])) stop('의존성을 설치하지 못했습니다. 인터넷 연결을 확인하고 setup.bat 을 다시 실행하세요.');
console.log('\n화면을 만듭니다');
if (!await work([path.join(base, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--logLevel', 'warn'])) stop('화면을 만들지 못했습니다. 위의 오류를 확인해 주세요.');
fs.mkdirSync(data, { recursive: true });
console.log(`\n설치했습니다.${bad.length ? ` 먼저 고칠 것: ${bad.join(', ')}. 위의 명령을 실행하세요.` : ''} start.bat 을 실행하면 허브가 켜집니다.`);
