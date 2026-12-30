// 클로드 코드 웹으로 보내기: 한 번만 시작하고, 시작됐는지 모르면 모른다고 하고, 토큰을 드러내지 않고, GitHub 와 다르면 막는다.
// 서버·CLI·GitHub 는 모두 흉내 낸 것이다. 진짜 API 로는 보내지 않는다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SAVED_PROMPT, checkCloud, cloudBranch, cloudText, fireCloud, sayCloud, validFireUrl } from '../server/runner/cloud.js';

const URL_OK = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABCdef/fire';
const TOKEN = 'my-secret';
const DONE = { type: 'routine_fire', claude_code_session_id: 'session_01XYZ', claude_code_session_url: 'https://claude.ai/code/session_01XYZ' };

function folder(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), '웹 시험 ')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return dir;
}
async function listen(t, server) {
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  return server.address().port;
}
// 흉내 낸 API. handle 이 답한다. seen 에 받은 요청이 쌓인다
async function api(t, handle) {
  const seen = [];
  const port = await listen(t, http.createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    seen.push({ method: request.method, url: request.url, headers: request.headers, body });
    handle(response, request);
  }));
  const request = (url, options) => http.request({ ...options, host: '127.0.0.1', port, path: new URL(url).pathname });
  return { seen, port, fire: (more = {}, options = {}) => fireCloud({ url: URL_OK, token: TOKEN, text: '할 일', ...more }, { request, ...options }) };
}
const reply = (status, body, headers = {}) => (response) => { response.writeHead(status, headers); response.end(typeof body === 'string' ? body : JSON.stringify(body)); };
const errorOf = (message) => ({ type: 'error', error: { type: 'x', message } });

test('예약 작업을 시작하고 세션 번호와 링크를 받는다', async (t) => {
  const { seen, fire } = await api(t, reply(200, DONE));
  assert.deepEqual(await fire({ text: '한글 "따옴표"\n둘째 줄' }), { ok: true, sessionId: 'session_01XYZ', url: 'https://claude.ai/code/session_01XYZ' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].url, '/v1/claude_code/routines/trig_01ABCdef/fire');
  assert.equal(seen[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(seen[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(seen[0].headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(seen[0].body), { text: '한글 "따옴표"\n둘째 줄' });
});

test('웹 링크가 claude.ai 가 아니면 세션 번호로 만든다', async (t) => {
  const { fire } = await api(t, reply(200, { ...DONE, claude_code_session_url: 'javascript:alert(1)' }));
  assert.equal((await fire()).url, 'https://claude.ai/code/session_01XYZ');
});

test('오류마다 종류를 나누고, 다시 보내지 않고, 토큰을 드러내지 않는다', async (t) => {
  const leak = errorOf(`token ${TOKEN} is bad`);
  for (const [status, body, kind] of [
    [401, leak, 'auth'], [403, leak, 'auth'], [404, leak, 'notfound'], [429, leak, 'limit'], [400, errorOf('This routine is paused'), 'paused'], [400, leak, 'invalid'], [413, '', 'invalid'],
    [408, '', 'unsure'], [500, leak, 'unsure'], [503, leak, 'unsure'], [200, '이상한 답', 'unsure'], [200, {}, 'unsure'], [200, { ...DONE, claude_code_session_id: '../x' }, 'unsure'], [204, '', 'unsure'],
  ]) {
    const { seen, fire } = await api(t, reply(status, body));
    const answer = await fire();
    assert.equal(answer.ok, false);
    assert.equal(answer.kind, kind, `${status}`);
    assert.ok(answer.message);
    assert.ok(!JSON.stringify(answer).includes('secret'), `${status}`);
    assert.equal(seen.length, 1, `${status}`);
  }
});

test('한도에 걸리면 풀리는 때를 알린다', async (t) => {
  const before = Date.now();
  const seconds = await (await api(t, reply(429, '', { 'retry-after': '120' }))).fire();
  assert.ok(seconds.retryAt >= before + 120_000 && seconds.retryAt <= Date.now() + 120_000);
  const date = await (await api(t, reply(429, '', { 'retry-after': 'Wed, 30 Dec 2099 10:00:00 GMT' }))).fire();
  assert.equal(date.retryAt, Date.UTC(2099, 11, 30, 10));
  assert.ok(!('retryAt' in await (await api(t, reply(429, ''))).fire()));
});

test('다른 곳으로 가라는 답은 따라가지 않는다', async (t) => {
  const other = await api(t, reply(200, DONE));
  const { seen, fire } = await api(t, reply(307, '', { location: `http://127.0.0.1:${other.port}/` }));
  assert.equal((await fire()).kind, 'unsure');
  assert.equal(seen.length, 1);
  assert.equal(other.seen.length, 0);
});

test('보낸 뒤 끊기거나 늦으면 시작됐는지 모른다고 하고 다시 보내지 않는다', async (t) => {
  const cut = await api(t, (_response, request) => request.socket.destroy());
  assert.equal((await cut.fire()).kind, 'unsure');
  const half = await api(t, (response) => { response.writeHead(200, { 'content-length': '500' }); response.write('{"type":'); setTimeout(() => response.destroy(), 50); });
  assert.equal((await half.fire()).kind, 'unsure');
  const silent = await api(t, () => {});
  assert.equal((await silent.fire({}, { timeoutMs: 300 })).kind, 'unsure');
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  for (const { seen } of [cut, half, silent]) assert.equal(seen.length, 1);
});

test('요청이 나가지 않은 것이 확실할 때만 연결 실패라고 한다', async (t) => {
  const send = (port, options) => fireCloud({ url: URL_OK, token: TOKEN, text: '할 일' }, { request: (_url, more) => https.request({ ...more, host: '127.0.0.1', port }), ...options });
  const closed = net.createServer();
  const port = await listen(t, closed);
  await new Promise((resolve) => { closed.close(resolve); });
  assert.equal((await send(port)).kind, 'network');
  // 암호화 연결을 맺다가 끊기거나 멈추면 토큰도 요청도 아직 나가지 않았다
  let got = '';
  const drop = await listen(t, net.createServer((socket) => { socket.on('error', () => {}); socket.once('data', (data) => { got += data.toString('latin1'); socket.destroy(); }); }));
  assert.equal((await send(drop)).kind, 'network');
  const open = [];
  t.after(() => open.forEach((socket) => socket.destroy()));
  const stuck = await listen(t, net.createServer((socket) => { open.push(socket); socket.on('error', () => {}); socket.on('data', (data) => { got += data.toString('latin1'); }); }));
  assert.equal((await send(stuck, { timeoutMs: 300 })).kind, 'network');
  assert.ok(got && !got.includes('secret'));
});

test('주소·토큰·글이 틀리면 보내지 않는다', async (t) => {
  assert.ok(validFireUrl(URL_OK));
  for (const url of [
    'http://api.anthropic.com/v1/claude_code/routines/trig_1/fire', 'https://api.anthropic.com.evil.test/v1/claude_code/routines/trig_1/fire', 'https://a@evil.test/v1/claude_code/routines/trig_1/fire',
    'https://api.anthropic.com:444/v1/claude_code/routines/trig_1/fire', 'https://api.anthropic.com/v1/claude_code/routines/abc/fire', 'https://api.anthropic.com/v1/claude_code/routines/trig_1/../x/fire',
    `${URL_OK}?a=1`, `${URL_OK}\n`, ` ${URL_OK}`, '', null, undefined, { toString: () => URL_OK },
  ]) assert.equal(validFireUrl(url), false, String(url));
  const { seen, fire } = await api(t, reply(200, DONE));
  assert.equal((await fire({ url: 'https://evil.test/' })).kind, 'invalid');
  for (const token of ['', undefined, `${TOKEN}\r\nx: y`, `${TOKEN} `, '토큰']) {
    const answer = await fire({ token });
    assert.equal(answer.kind, 'auth');
    assert.ok(!answer.message.includes('secret'));
  }
  assert.equal((await fire({ text: ' ' })).kind, 'invalid');
  assert.equal((await fire({ text: 'a'.repeat(65_537) })).kind, 'invalid');
  assert.equal(seen.length, 0);
  assert.equal((await fire({ text: 'a'.repeat(65_536) })).ok, true);
});

test('덧붙인 말을 빈 폴더에서 stdin 으로 넣고, 실패의 까닭을 나눈다', async (t) => {
  const dir = folder(t);
  const log = path.join(dir, 'log.json');
  const script = path.join(dir, 'cli.mjs');
  const say = async (mode, more = {}, options = {}) => {
    fs.writeFileSync(script, `import fs from 'node:fs';
const text = fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), text, cwd: process.cwd(), files: fs.readdirSync('.') }));
${mode}`);
    return sayCloud({ sessionId: 'session_01XYZ', text: '한 줄 더\n"고쳐" & 줘', ...more }, { cli: [process.execPath, script], ...options });
  };
  const fail = (error) => `console.log(JSON.stringify({ ok: false, session_id: 'session_01XYZ', error: ${JSON.stringify(error)} })); console.error('Error: failed ${TOKEN}'); process.exitCode = 1;`;
  assert.deepEqual(await say("console.log('알림'); console.log(JSON.stringify({ ok: true, session_id: 'session_01XYZ', url: 'x' }));"), { ok: true });
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.deepEqual(seen.args, ['-p', '--cloud', 'session_01XYZ', '--output-format', 'json']);
  assert.equal(seen.text, '한 줄 더\n"고쳐" & 줘');
  assert.deepEqual(seen.files, []);
  assert.equal(fs.existsSync(seen.cwd), false);

  for (const [mode, kind] of [
    [fail('Session not found: session_01XYZ'), 'notfound'], [fail('cloud session session_01XYZ is archived and cannot accept new messages'), 'notfound'], [fail('socket hang up'), 'unsure'],
    ["console.error('Error: Cloud sessions need a claude.ai sign-in. Run `claude auth login`'); process.exitCode = 1;", 'auth'], ["console.error('모르는 오류'); process.exitCode = 1;", 'unsure'], ["console.log('OK');", 'unsure'],
  ]) {
    const answer = await say(mode);
    assert.equal(answer.ok, false);
    assert.equal(answer.kind, kind, mode);
    assert.ok(answer.message && !answer.message.includes('secret'));
  }
  assert.equal((await say('setInterval(() => {}, 1000);', {}, { timeoutMs: 1500 })).kind, 'unsure');
  fs.rmSync(log);
  for (const more of [{ sessionId: '--help' }, { sessionId: 'session_1 x' }, { sessionId: undefined }, { text: '' }]) assert.equal((await say('', more)).kind, 'invalid');
  assert.equal(fs.existsSync(log), false);
  assert.equal((await say('', {}, { cli: [path.join(dir, '없음.exe')] })).kind, 'invalid');
});

// 허브가 켠 AI 가 시험을 돌리면 커밋을 막는 설정(GIT_CONFIG_*)이 물려 온다. 임시 저장소에서 도는 것에만 빼고 준다
const tempEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
// github.com 의 ssh 를 흉내 낸다. 받은 인자를 적고, 같은 이름의 로컬 저장소로 잇는다. down 파일이 있으면 로그인에 실패한다
const SSH = `import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const root = import.meta.dirname;
fs.appendFileSync(path.join(root, 'ssh.log'), JSON.stringify(process.argv.slice(2)) + '\\n');
if (fs.existsSync(path.join(root, 'down'))) { console.error('Permission denied (publickey).'); process.exit(255); }
const [, command, repo] = /^git-(upload-pack|receive-pack) '\\/?(.+)'$/.exec(process.argv.at(-1));
process.exit(spawnSync('git', [command, path.join(root, 'github', repo)], { stdio: 'inherit', windowsHide: true }).status);
`;
function lab(t, { url = 'git@github.com:acme/shop.git' } = {}) {
  const root = folder(t);
  const bare = path.join(root, 'github', 'acme', 'shop.git');
  const ssh = `node "${path.join(root, 'ssh.mjs').replaceAll('\\', '/')}"`;
  fs.writeFileSync(path.join(root, 'ssh.mjs'), SSH);
  const git = (cwd, ...args) => {
    const done = spawnSync('git', ['-c', 'user.name=시험', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', `core.sshCommand=${ssh}`, '-c', 'ssh.variant=ssh', ...args], { cwd, encoding: 'utf8', windowsHide: true, env: tempEnv });
    if (done.status !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr}`);
    return done.stdout.trim();
  };
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  const at = path.join(root, '프로젝트');
  const other = path.join(root, '다른 PC');
  const write = (name, text, dir = at) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
  const commit = (name, dir = at) => { write(name, `${name}\n`, dir); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', name); return git(dir, 'rev-parse', 'HEAD'); };
  fs.mkdirSync(at);
  git(at, 'init', '-q', '-b', 'main');
  git(at, 'config', 'core.sshCommand', ssh);
  git(at, 'config', 'ssh.variant', 'ssh');
  git(at, 'remote', 'add', 'origin', url);
  write('.gitignore', '.env\nnode_modules/\n');
  write('.env', 'SECRET=1\n');
  const first = commit('a.txt');
  git(at, 'push', '-q', '-u', 'origin', 'main');
  // 다른 PC 에서 올린 커밋. 이 PC 는 아직 모른다
  const elsewhere = (name, branch = 'main') => {
    if (!fs.existsSync(other)) git(root, 'clone', '-q', 'git@github.com:acme/shop.git', other);
    git(other, 'switch', '-q', '-C', branch);
    const sha = commit(name, other);
    git(other, 'push', '-q', '-f', 'origin', branch);
    return sha;
  };
  return { root, at, first, write, commit, elsewhere, other, git: (...args) => git(at, ...args), gitAt: git, down: () => fs.writeFileSync(path.join(root, 'down'), ''), log: () => fs.readFileSync(path.join(root, 'ssh.log'), 'utf8') };
}
const kinds = ({ problems }) => problems.map(({ kind }) => kind);
// 폴더 안 모든 파일의 이름과 내용. .git 도 담는다
const picture = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).map((item) => path.join(item.parentPath, item.name)).sort()
  .map((file) => [path.relative(dir, file), crypto.hash('sha256', fs.readFileSync(file))]));

test('GitHub 와 같으면 보낼 수 있고, 무시하는 파일은 따지지 않는다', async (t) => {
  const it = lab(t);
  const before = picture(it.at);
  assert.deepEqual(await checkCloud({ path: it.at }), { ok: true, repo: 'acme/shop', branch: 'main', sha: it.first, problems: [] });
  assert.deepEqual(picture(it.at), before);
  // 로그인을 묻는 창을 띄우지 않는다
  assert.match(it.log().trim().split('\n').at(-1), /"BatchMode=yes"/);
});

test('커밋하지 않은 수정, 새 파일, 스테이징한 파일을 모두 알린다', async (t) => {
  const it = lab(t);
  it.write('a.txt', '고침');
  it.write('새 폴더/새 파일.txt', '새것');
  it.write('담음.txt', '담음');
  it.git('add', '담음.txt');
  it.git('config', 'status.showUntrackedFiles', 'no');
  fs.mkdirSync(path.join(it.at, 'sub'));
  const before = picture(it.at);
  for (const where of [it.at, path.join(it.at, 'sub')]) {
    const result = await checkCloud({ path: where });
    assert.equal(result.ok, false);
    assert.deepEqual(kinds(result), ['changes']);
    assert.deepEqual(result.problems[0].files.toSorted(), ['a.txt', '담음.txt', '새 폴더/새 파일.txt'].toSorted());
    assert.match(result.problems[0].text, /3개/);
  }
  assert.deepEqual(picture(it.at), before);
});

test('올리지 않은 커밋과 브랜치를 막는다', async (t) => {
  const it = lab(t);
  it.commit('b.txt');
  it.commit('c.txt');
  const ahead = await checkCloud({ path: it.at });
  assert.deepEqual(kinds(ahead), ['commits']);
  assert.match(ahead.problems[0].text, /2개/);
  assert.equal(ahead.sha, it.first);
  it.git('switch', '-q', '-c', 'feature/새것');
  const branch = await checkCloud({ path: it.at });
  assert.deepEqual(kinds(branch), ['branch']);
  assert.match(branch.problems[0].text, /feature\/새것/);
  it.git('push', '-q', 'origin', 'feature/새것');
  assert.deepEqual(await checkCloud({ path: it.at }), { ok: true, repo: 'acme/shop', branch: 'feature/새것', sha: it.git('rev-parse', 'HEAD'), problems: [] });
  it.git('switch', '-q', '--detach');
  assert.deepEqual(kinds(await checkCloud({ path: it.at })), ['branch']);
});

test('GitHub 가 앞서기만 하면 막지 않고, 갈라졌으면 막는다. 프로젝트의 .git 은 그대로다', async (t) => {
  const it = lab(t);
  const sha = it.elsewhere('b.txt');
  let before = picture(it.at);
  assert.deepEqual(await checkCloud({ path: it.at }), { ok: true, repo: 'acme/shop', branch: 'main', sha, problems: [] });
  assert.deepEqual(picture(it.at), before);
  it.commit('c.txt');
  before = picture(it.at);
  const split = await checkCloud({ path: it.at });
  assert.deepEqual(kinds(split), ['commits']);
  assert.match(split.problems[0].text, /1개/);
  assert.deepEqual(picture(it.at), before);
});

test('GitHub 에 물어보지 못하면 막는다', async (t) => {
  const it = lab(t);
  it.down();
  const result = await checkCloud({ path: it.at });
  assert.deepEqual(kinds(result), ['remote']);
  assert.equal(result.ok, false);
  assert.ok(!result.problems[0].text.includes('publickey'));
  assert.equal((await cloudBranch({ path: it.at, branch: 'main' })).ok, false);
});

test('git 이 아니거나 GitHub 가 아니면 막는다', async (t) => {
  const plain = folder(t);
  assert.deepEqual(kinds(await checkCloud({ path: plain })), ['git']);
  assert.deepEqual(kinds(await checkCloud({ path: path.join(plain, '없음') })), ['git']);
  assert.equal((await cloudBranch({ path: plain, branch: 'main' })).ok, false);
  spawnSync('git', ['init', '-q', '-b', 'main', plain], { env: tempEnv });
  assert.deepEqual(kinds(await checkCloud({ path: plain })), ['commits', 'github']);
  const it = lab(t);
  for (const url of ['https://gitlab.com/acme/shop.git', 'https://github.com.evil.test/acme/shop.git', 'https://evil.test/github.com/acme/shop.git', it.root]) {
    it.git('remote', 'set-url', 'origin', url);
    assert.deepEqual(kinds(await checkCloud({ path: it.at })), ['github'], url);
  }
  // origin 이 GitHub 가 아니면 다른 원격에서 찾는다
  it.git('remote', 'add', 'hub', 'ssh://git@github.com/acme/shop');
  assert.equal((await checkCloud({ path: it.at })).repo, 'acme/shop');
});

test('결과 브랜치가 올라왔는지 이름이 똑같은 것만 본다', async (t) => {
  const it = lab(t);
  const branch = 'claude/pgah-12';
  it.elsewhere('x.txt', `other/refs/heads/${branch}`);
  assert.deepEqual(await cloudBranch({ path: it.at, branch }), { ok: true, sha: null });
  const sha = it.elsewhere('y.txt', branch);
  const before = picture(it.at);
  assert.deepEqual(await cloudBranch({ path: it.at, branch }), { ok: true, sha });
  assert.deepEqual(picture(it.at), before);
  assert.equal((await cloudBranch({ path: it.at, branch: '' })).ok, false);
});

test('전하는 글과 저장해 두는 지시문의 이름이 서로 맞는다', () => {
  const text = cloudText({ request: '장바구니를 고쳐 줘\n둘째 줄', repo: 'acme/shop', base: 'main', branch: 'claude/pgah-12' });
  assert.equal(text, '저장소: acme/shop\n시작할 브랜치: main\n결과를 올릴 브랜치: claude/pgah-12\n\n[요청]\n장바구니를 고쳐 줘\n둘째 줄\n');
  for (const word of ['저장소', '시작할 브랜치', '결과를 올릴 브랜치', '[요청]', 'claude/pgah-', 'routine-fire-payload', 'main']) assert.ok(SAVED_PROMPT.includes(word), word);
});
