// Claude Code 가 Opus 5.6 을 쓸 수 없는 옛 버전이면 로그인은 그대로 두고 까닭과, 설치한 방식에 맞는 올리는 명령을 알린다.
// CLI 의 답은 지어내고 설치된 모양은 임시 폴더에 만든다. PC 에 깔린 Claude Code 는 건드리지 않는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const REAL = process.platform;
const load = async (platform) => {
  Object.defineProperty(process, 'platform', { value: platform });
  try { return await import(`../server/runner/installed.js?${platform}`); } finally { Object.defineProperty(process, 'platform', { value: REAL }); }
};
const windows = await load('win32');
const linux = await load('linux');
const { FIX, checkLogins } = await import('../server/runner/logins.js');

const NPM = 'npm install -g @anthropic-ai/claude-code@latest';
const WINGET = 'winget upgrade Anthropic.ClaudeCode';
const PACKAGE = 'node_modules/@anthropic-ai/claude-code/bin';

// 빈 PC. put 은 파일을, link 는 폴더를 가리키는 링크를 만든다(윈도우의 junction 은 권한이 필요 없다)
function pc(t, name = 'pgah-claude-') {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)));
  const keys = ['PATH', 'APPDATA', 'USERPROFILE', 'HOME'];
  const before = keys.map((key) => process.env[key]);
  t.after(() => {
    keys.forEach((key, index) => { if (before[index] === undefined) delete process.env[key]; else process.env[key] = before[index]; });
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const at = (dir) => path.join(home, dir);
  Object.assign(process.env, { PATH: '', APPDATA: at('AppData/Roaming'), USERPROFILE: home, HOME: home });
  return {
    at,
    put: (file) => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); fs.writeFileSync(at(file), ''); },
    link: (dir, target) => { fs.mkdirSync(path.dirname(at(dir)), { recursive: true }); fs.symlinkSync(at(target), at(dir), 'junction'); },
    path: (...dirs) => { process.env.PATH = dirs.map(at).join(path.delimiter); },
  };
}

const cli = (version, auth = { ok: true, text: '{"loggedIn":true}' }) => async (file, args) => (args[0] === '--version' ? version : args[0] === 'auth' ? auth : { ok: false, text: '' });
const says = (text) => ({ ok: true, text: `${text} (Claude Code)\n` });
const claude = async (...answers) => (await checkLogins(cli(...answers))).claude;

test('2.1.354 보다 낮을 때만 까닭과 올리는 명령을 함께 준다. 로그인은 된 그대로다', async (t) => {
  pc(t);
  for (const version of ['2.1.353', '2.1.99', '2.0.999', '1.9.400']) {
    assert.deepEqual(await claude(says(version)), { ok: true, why: `버전이 낮아 Opus 5.6 을 쓸 수 없음(지금 ${version})`, fix: 'claude update' });
  }
  for (const version of ['2.1.354', '2.1.355', '2.1.1000', '2.2.0', '3.0.0']) assert.deepEqual(await claude(says(version)), { ok: true }, version);
});

test('버전을 모르면 아무 말도 하지 않는다', async (t) => {
  pc(t);
  for (const answer of [{ ok: false, text: '' }, { ok: false, text: '2.1.1 (Claude Code)' }, { ok: true, text: '' }, { ok: true, text: '알 수 없음' }, { ok: true, text: '(node:1) v18.1.0 경고' }]) {
    assert.deepEqual(await claude(answer), { ok: true }, JSON.stringify(answer));
  }
});

test('로그인 전이면 로그인 명령이 먼저고, 버전이 낮을 때만 까닭과 올리는 명령을 old 에 함께 준다', async (t) => {
  const it = pc(t);
  const login = { ok: false, why: '로그인되어 있지 않음', fix: 'claude auth login' };
  const why = '버전이 낮아 Opus 5.6 을 쓸 수 없음(지금 2.1.353)';
  // 새 버전은 JSON 으로, 옛 버전은 글과 종료 코드로 답한다
  for (const auth of [{ ok: true, text: '{"loggedIn":false}' }, { ok: false, text: '{"loggedIn":false}' }, { ok: false, text: 'Not logged in' }]) {
    assert.deepEqual(await claude(says('2.1.353'), auth), { ...login, old: { why, fix: 'claude update' } }, auth.text);
    for (const version of ['2.1.354', '2.2.0']) assert.deepEqual(await claude(says(version), auth), login, version);
    for (const unknown of [{ ok: false, text: '' }, { ok: false, text: '2.1.1 (Claude Code)' }, { ok: true, text: '알 수 없음' }]) assert.deepEqual(await claude(unknown, auth), login, JSON.stringify(unknown));
  }
  await t.test('winget 으로 설치했을 때', { skip: REAL !== 'win32' && 'winget 은 윈도우에만 있다' }, async () => {
    it.put('AppData/Local/Microsoft/WinGet/Links/claude.exe');
    it.path('AppData/Local/Microsoft/WinGet/Links');
    assert.deepEqual((await claude(says('2.1.353'), { ok: false, text: '' })).old, { why, fix: WINGET }, '올리는 명령은 설치한 방식을 따른다');
  });
});

test('설치되지 않았으면 설치 명령만 준다', async (t) => {
  pc(t);
  const none = { ok: false, missing: true, text: '' };
  assert.deepEqual(await claude(none, none), { ok: false, why: '설치되어 있지 않음', fix: FIX.claude });
});

test('윈도우: winget 은 링크든 패키지 폴더든 알아본다', (t) => {
  const it = pc(t);
  const links = 'AppData/Local/Microsoft/WinGet/Links';
  const box = 'AppData/Local/Microsoft/WinGet/Packages/Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe';
  for (const dir of [links, box]) {
    it.put(`${dir}/claude.exe`);
    it.path('빈 폴더', dir);
    assert.equal(windows.claudeUpgrade(), WINGET, dir);
  }
  it.link('links', box);
  it.path('links');
  assert.equal(windows.claudeUpgrade(), WINGET, '다른 곳의 링크');
});

test('윈도우: 여럿이 깔려 있으면 실제로 띄우는 것을 따른다', (t) => {
  const it = pc(t);
  const links = 'AppData/Local/Microsoft/WinGet/Links';
  for (const file of [`${links}/claude.exe`, '.local/bin/claude.exe', `AppData/Roaming/npm/${PACKAGE}/claude.exe`]) it.put(file);
  it.path('.local/bin', links);
  assert.equal(windows.claudeUpgrade(), 'claude update');
  it.path(links, '.local/bin');
  assert.equal(windows.claudeUpgrade(), WINGET);
  it.path('AppData/Roaming/npm');
  assert.equal(windows.claudeUpgrade(), NPM, 'PATH 에 claude.exe 가 없으면 npm 것을 띄운다');
});

test('윈도우: 공식 설치 파일이 PATH 에 없으면 그 파일을 바로 가리킨다. 모르는 곳이면 claude update 다', (t) => {
  const it = pc(t, 'pgah-claude 빈칸-');
  it.put('.local/bin/claude.exe');
  assert.equal(windows.claudeUpgrade(), `& "${it.at('.local/bin/claude.exe')}" update`);
  it.put('tools/claude.exe');
  it.path('tools');
  assert.equal(windows.claudeUpgrade(), 'claude update');
});

test('리눅스: npm 과 공식 설치 파일을 링크가 가리키는 곳으로 가린다', (t) => {
  const it = pc(t);
  it.put(`usr/lib/${PACKAGE}/claude`);
  it.link('usr/bin', `usr/lib/${PACKAGE}`);
  it.path('usr/bin');
  assert.equal(linux.claudeUpgrade(), NPM);

  it.put('.local/share/claude/versions/2.1.300/claude');
  it.link('.local/bin', '.local/share/claude/versions/2.1.300');
  it.path('.local/bin', 'usr/bin');
  assert.equal(linux.claudeUpgrade(), 'claude update');
  it.path();
  assert.equal(linux.claudeUpgrade(), '~/.local/bin/claude update');
});

test('리눅스: 내 계정(~/.local)에 npm 으로 깔았으면 같은 곳에 올린다', (t) => {
  const it = pc(t);
  it.put(`.local/lib/${PACKAGE}/claude`);
  it.link('.local/bin', `.local/lib/${PACKAGE}`);
  it.path('.local/bin');
  assert.equal(linux.claudeUpgrade(), `${NPM} --prefix ~/.local`);
});
