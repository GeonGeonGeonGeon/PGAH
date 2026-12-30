// 클로드 코드 웹(Anthropic 의 클라우드)으로 일을 보낸다. 사용자가 웹에 만들어 둔 예약 작업을 API 로 시작하고, 덧붙인 말은 claude CLI 로 넣는다.
// 이 PC 에서 나가는 것은 요청 글뿐이다. 파일은 올리지 않고, 웹의 클로드는 GitHub 에 있는 코드만 받는다. 프로젝트 폴더는 읽기만 한다.
// 돌려주는 message 와 text 는 여기 적힌 글뿐이다. 서버·git·CLI 의 오류 글에는 토큰이나 주소 속 비밀번호가 섞일 수 있어 옮기지 않는다.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { claudeCommand } from './installed.js';

const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9_-]+\/fire$/;
const SESSION = /^(session|cse)_[A-Za-z0-9_-]+$/;
const MAX_TEXT = 65_536;
const MAX_ANSWER = 1024 * 1024;
const SEND_MS = 60_000;
const GIT_MS = 30_000;
const FETCH_MS = 120_000;
const MAX_FILES = 100;

export const validFireUrl = (url) => typeof url === 'string' && FIRE_URL.test(url);

const WHY = {
  auth: '웹 연결의 토큰이 맞지 않거나 이 계정으로는 쓸 수 없습니다. 클로드 코드 웹의 예약 작업에서 토큰을 새로 만들어 프로젝트 설정에 다시 넣어 주세요.',
  notfound: '웹에서 예약 작업을 찾지 못했습니다. 지워졌거나 주소가 다릅니다. 프로젝트 설정의 웹 연결 주소를 확인해 주세요.',
  paused: '웹의 예약 작업이 일시 정지되어 있습니다. 클로드 코드 웹에서 다시 켠 뒤 보내 주세요.',
  limit: '클로드 코드 웹으로 보낼 수 있는 횟수를 다 썼습니다. 잠시 뒤에 다시 보내 주세요.',
  invalid: '클로드 코드 웹이 요청을 받아들이지 않았습니다. 시작된 일은 없습니다.',
  unsure: '보냈지만 답을 제대로 받지 못해 일이 시작됐는지 알 수 없습니다. 두 번 시작되지 않게 다시 보내지 않았습니다. 클로드 코드 웹에서 시작됐는지 확인해 주세요.',
  network: '클로드 코드 웹에 연결하지 못해 보내지 않았습니다. 인터넷 연결을 확인한 뒤 다시 보내 주세요.',
};
const failed = (kind, message = WHY[kind], more = {}) => ({ ok: false, kind, message, ...more });
const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };

// Retry-After 는 초이거나 날짜다. 밀리초 시각으로 바꾼다
function retryAt(value) {
  if (!value) return {};
  const at = /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(at) ? { retryAt: at } : {};
}

function readAnswer(status, headers, body) {
  if (status >= 200 && status < 300) {
    const { claude_code_session_id: sessionId, claude_code_session_url: link } = parse(body) ?? {};
    if (typeof sessionId !== 'string' || !SESSION.test(sessionId)) return failed('unsure');
    return { ok: true, sessionId, url: typeof link === 'string' && /^https:\/\/claude\.ai\/code\/[\w-]+(\?[\w=&%.-]*)?$/.test(link) ? link : `https://claude.ai/code/${sessionId}` };
  }
  if (status === 401 || status === 403) return failed('auth');
  if (status === 404) return failed('notfound');
  if (status === 429) return failed('limit', undefined, retryAt(headers['retry-after']));
  if (status === 400 && /paused/i.test(String(parse(body)?.error?.message ?? ''))) return failed('paused');
  // 시간이 넘었다는 408 과 다른 곳으로 가라는 3xx, 5xx 는 받아서 시작했는지 알 수 없다
  return status >= 400 && status < 500 && status !== 408 ? failed('invalid') : failed('unsure');
}

// 예약 작업을 한 번 시작한다. 중복을 막는 키가 없는 API 라 어떤 경우에도 다시 보내지 않는다. 두 번째 인자는 시험이 흉내 낸 서버로 돌릴 때만 준다
export function fireCloud({ url, token, text }, { request = https.request, timeoutMs = SEND_MS } = {}) {
  if (!validFireUrl(url)) return Promise.resolve(failed('invalid', '웹 연결 주소가 올바르지 않아 보내지 않았습니다. 프로젝트 설정에서 주소를 확인해 주세요.'));
  if (typeof token !== 'string' || !/^[\x21-\x7e]+$/.test(token)) return Promise.resolve(failed('auth', '웹 연결의 토큰이 없거나 모양이 올바르지 않아 보내지 않았습니다. 프로젝트 설정에 다시 넣어 주세요.'));
  if (typeof text !== 'string' || !text.trim()) return Promise.resolve(failed('invalid', '보낼 내용이 없어 보내지 않았습니다.'));
  if (text.length > MAX_TEXT) return Promise.resolve(failed('invalid', `요청이 너무 길어 보내지 않았습니다. 안내 글까지 더해 ${MAX_TEXT.toLocaleString('en-US')}자까지 보낼 수 있습니다.`));
  return new Promise((resolve) => {
    let open = false; // 연결이 끝까지 맺어졌는가. 그 전에는 요청이 한 글자도 나가지 않는다
    let sending;
    const finish = (answer) => { clearTimeout(timer); resolve(answer); sending?.destroy(); };
    const broken = () => finish(failed(open ? 'unsure' : 'network'));
    const timer = setTimeout(broken, timeoutMs);
    const body = Buffer.from(JSON.stringify({ text }));
    try {
      // node 의 https 는 리다이렉트를 따라가지도, 스스로 다시 보내지도 않는다. 연결도 매번 새로 맺어, 끊긴 연결에 보내는 일이 없다
      sending = request(url, { method: 'POST', agent: false, headers: { authorization: `Bearer ${token}`, 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'content-length': body.length } });
    } catch { broken(); return; }
    sending.on('error', broken);
    sending.on('socket', (socket) => {
      if (!socket.connecting && !socket.secureConnecting) open = true;
      else socket.once(socket.encrypted ? 'secureConnect' : 'connect', () => { open = true; });
    });
    sending.on('response', (response) => {
      open = true;
      const parts = [];
      let size = 0;
      // 답이 끊겨도 앞서 온 상태 번호는 믿을 수 있다. 성공이면 세션 번호를 못 읽어 unsure 가 된다
      const done = () => finish(readAnswer(response.statusCode, response.headers, Buffer.concat(parts).toString('utf8')));
      response.on('data', (part) => { size += part.length; if (size > MAX_ANSWER) done(); else parts.push(part); });
      response.on('end', done);
      response.on('error', done);
      response.on('close', done);
    });
    sending.end(body);
  });
}

const SAY = {
  notfound: '웹에서 이 일을 찾지 못해 말을 전하지 못했습니다. 웹에서 지웠거나 다른 계정의 일일 수 있습니다.',
  archived: '웹에서 보관한 일이라 말을 전하지 못했습니다. 클로드 코드 웹에서 보관을 풀어 주세요.',
  auth: '이 PC 의 Claude Code 로그인으로는 웹에 말을 전할 수 없습니다. claude auth login 으로 claude.ai 계정에 로그인해 주세요.',
  limit: '사용 한도에 걸려 말을 전하지 못했습니다. 잠시 뒤에 다시 보내 주세요.',
  invalid: '말을 전하지 못했습니다. 웹 일의 번호나 내용이 올바르지 않습니다.',
  missing: '이 PC 에 Claude Code 가 설치되어 있지 않아 말을 전하지 못했습니다.',
  unsure: '말이 전해졌는지 알 수 없습니다. 두 번 들어가지 않게 다시 보내지 않았습니다. 클로드 코드 웹에서 확인해 주세요.',
};
// CLI 의 오류 글(문서의 'Errors when sending to a cloud session')에서 까닭을 읽는다. 모르는 글이면 전해졌는지 알 수 없는 것으로 본다
function sayFailure(text) {
  if (/session not found/i.test(text)) return failed('notfound', SAY.notfound);
  if (/is archived/i.test(text)) return failed('notfound', SAY.archived);
  if (/sign-in|auth login|\/login|organization's policy|aren't available|organization UUID|\b40[13]\b/i.test(text)) return failed('auth', SAY.auth);
  if (/rate.?limit|usage limit|\b429\b/i.test(text)) return failed('limit', SAY.limit);
  return failed('unsure', SAY.unsure);
}

// 이미 시작한 웹 세션에 말을 넣는다. 답은 기다리지 않는다. 두 번째 인자는 시험이 흉내 낸 CLI 로 돌릴 때만 준다
export async function sayCloud({ sessionId, text }, { cli = [claudeCommand()], timeoutMs = SEND_MS } = {}) {
  if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || typeof text !== 'string' || !text.trim()) return failed('invalid', SAY.invalid);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-cloud-'));
  try {
    return await new Promise((resolve) => {
      const [file, ...before] = cli;
      const child = execFile(file, [...before, '-p', '--cloud', sessionId, '--output-format', 'json'], { cwd, windowsHide: true, encoding: 'utf8', timeout: timeoutMs, maxBuffer: MAX_ANSWER }, (error, out, err) => {
        if (error?.code === 'ENOENT') { resolve(failed('invalid', SAY.missing)); return; }
        const answer = String(out).split('\n').map(parse).findLast((item) => typeof item?.ok === 'boolean');
        if (answer) resolve(answer.ok ? { ok: true } : sayFailure(String(answer.error)));
        else resolve(error && !error.killed ? sayFailure(String(err)) : failed('unsure', SAY.unsure));
      });
      child.stdin.on('error', () => {}); // CLI 가 없거나 먼저 끝났다
      child.stdin.end(text);
    });
  } finally { await fs.promises.rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
}

// 서버가 물려받은 GIT_* 는 다른 저장소를 가리킬 수 있어 뺀다. 로그인이 필요하면 창을 띄우지 않고 실패한다
const cleanGit = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const QUIET = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', LC_ALL: 'C' };
const CONFIG = ['core.quotepath=off', 'core.longpaths=true', 'core.fsmonitor=false', 'core.untrackedCache=false', 'core.hooksPath=/dev/null'].flatMap((item) => ['-c', item]);

function git(cwd, args, { env = {}, timeout = GIT_MS } = {}) {
  return new Promise((resolve) => {
    const child = execFile('git', [...CONFIG, ...args], { cwd, env: { ...cleanGit, ...QUIET, ...env }, encoding: 'utf8', timeout, maxBuffer: 1 << 28, windowsHide: true },
      (error, out, err) => resolve({ code: error ? error.code ?? -1 : 0, out: String(out), err: String(err) }));
    child.stdin.on('error', () => {});
    child.stdin.end();
  });
}

// ssh 가 암호를 묻지 않게 한다. 사용자가 정한 ssh 가 있으면 그것에 덧붙인다. plink 는 이 옵션을 몰라 그대로 둔다
async function quietSsh(cwd) {
  const own = process.env.GIT_SSH_COMMAND || (await git(cwd, ['config', '--get', 'core.sshCommand'])).out.trim();
  if (!own && process.env.GIT_SSH) return { GIT_SSH: process.env.GIT_SSH };
  return { GIT_SSH_COMMAND: /plink/i.test(own) ? own : `${own || 'ssh'} -o BatchMode=yes` };
}

const GITHUB = /^(?:https?:\/\/(?:[^/@]*@)?(?:www\.)?github\.com(?::\d+)?\/|(?:ssh:\/\/)?(?:[^/@:]+@)?(?:ssh\.)?github\.com(?::\d+)?[:/]\/?)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;

// GitHub 를 가리키는 원격. origin 을 먼저 본다. 지금 브랜치에 따라 달라지지 않아 결과 브랜치도 같은 곳에서 찾는다
async function githubOf(cwd) {
  const names = (await git(cwd, ['remote'])).out.split('\n').map((name) => name.trim()).filter(Boolean).sort((a, b) => (b === 'origin') - (a === 'origin'));
  for (const name of names) {
    const found = GITHUB.exec((await git(cwd, ['remote', 'get-url', name])).out.trim());
    if (found) return { name, repo: `${found[1]}/${found[2]}`, env: await quietSsh(cwd) };
  }
  return null;
}

// 원격 브랜치의 커밋. 없으면 null, 물어보지 못했으면 undefined
async function remoteSha(cwd, remote, branch) {
  const ref = `refs/heads/${branch}`;
  const { code, out } = await git(cwd, ['ls-remote', '--heads', remote.name, ref], { env: remote.env });
  if (code !== 0) return undefined;
  return out.split('\n').map((line) => line.trim().split('\t')).find(([, name]) => name === ref)?.[0] ?? null;
}

// GitHub 에 없는 커밋의 수. 모르면 null. GitHub 의 커밋이 이 PC 에 없으면 받아서 견주되, 프로젝트의 .git 이 아니라 임시 폴더에 받는다
async function unpushed(cwd, remote, branch, head, sha) {
  let env = { GIT_NO_LAZY_FETCH: '1' };
  let temp;
  try {
    if ((await git(cwd, ['cat-file', '-e', `${sha}^{commit}`], { env })).code !== 0) {
      const objects = (await git(cwd, ['rev-parse', '--git-path', 'objects'])).out.trim();
      temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-cloud-'));
      env = { GIT_OBJECT_DIRECTORY: temp, GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(path.resolve(cwd, objects).replaceAll('\\', '/')) };
      const config = ['gc.auto=0', 'maintenance.auto=false', 'fetch.writeCommitGraph=false', `remote.${remote.name}.followRemoteHEAD=never`].flatMap((item) => ['-c', item]);
      const got = await git(cwd, [...config, 'fetch', '-q', '--no-tags', '--no-prune', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=', remote.name, `refs/heads/${branch}`], { env: { ...remote.env, ...env }, timeout: FETCH_MS });
      if (got.code !== 0) return null;
    }
    const { code, out } = await git(cwd, ['rev-list', '--count', head, `^${sha}`], { env });
    return code === 0 && /^\d+$/.test(out.trim()) ? Number(out) : null;
  } finally { if (temp) await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
}

const ASK_FAILED = 'GitHub 에 물어보지 못했습니다. 인터넷 연결과, 이 PC 에서 GitHub 에 로그인되어 있는지 확인해 주세요.';
const NO_GITHUB = '이 프로젝트는 GitHub 저장소와 연결되어 있지 않습니다. 클로드 코드 웹은 GitHub 에 있는 코드만 받을 수 있습니다.';

// 웹으로 보내도 되는지 본다. 이 PC 와 GitHub 가 다르면 problems 에 까닭을 모두 담는다. sha 는 GitHub 의 그 브랜치가 지금 가리키는 커밋이다
// kind: git(저장소를 볼 수 없음) github(GitHub 원격 없음) changes(커밋하지 않은 수정) branch(GitHub 에 없는 브랜치) commits(올리지 않은 커밋) remote(물어보지 못함)
export async function checkCloud({ path: cwd }) {
  const problems = [];
  const add = (kind, text, files) => { problems.push({ kind, text, ...(files && { files }) }); };
  const answer = (more = {}) => ({ ok: problems.length === 0, repo: null, branch: null, sha: null, ...more, problems });
  if (!fs.existsSync(cwd)) { add('git', '프로젝트 폴더를 찾지 못했습니다.'); return answer(); }
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (inside.code === 'ENOENT') { add('git', '이 PC 에 git 이 설치되어 있지 않아 GitHub 와 견줄 수 없습니다.'); return answer(); }
  if (inside.out.trim() !== 'true') {
    add('git', inside.code === 0 || /not a git repository/i.test(inside.err) ? '이 프로젝트 폴더는 git 으로 관리하지 않습니다. 클로드 코드 웹은 GitHub 에 있는 코드만 받을 수 있습니다.' : '프로젝트의 git 정보를 읽지 못했습니다.');
    return answer();
  }
  const [status, on, at, remote] = await Promise.all([
    git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']),
    git(cwd, ['symbolic-ref', '-q', 'HEAD']),
    git(cwd, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']),
    githubOf(cwd),
  ]);
  const branch = /^refs\/heads\/(.+)$/.exec(on.out.trim())?.[1] ?? null;
  const head = at.code === 0 ? at.out.trim() : null;

  const files = status.out.split('\0').filter(Boolean).map((line) => line.slice(3));
  if (status.code !== 0) add('git', '프로젝트에 고친 파일이 있는지 확인하지 못했습니다.');
  else if (files.length) add('changes', `이 PC 에서 고쳤지만 아직 커밋하지 않은 파일이 ${files.length}개 있습니다. 커밋하고 GitHub 에 올린 뒤 보내 주세요.`, files.slice(0, MAX_FILES));
  if (!branch) add('branch', '지금 폴더가 브랜치가 아니라 예전 시점의 코드를 보고 있습니다. 일할 브랜치로 바꾼 뒤 보내 주세요.');
  if (!head) add('commits', '아직 커밋한 것이 없습니다. 커밋하고 GitHub 에 올린 뒤 보내 주세요.');
  if (!remote) add('github', NO_GITHUB);
  if (!remote || !branch || !head) return answer({ repo: remote?.repo ?? null, branch });

  const sha = await remoteSha(cwd, remote, branch);
  if (sha === undefined) add('remote', ASK_FAILED);
  else if (sha === null) add('branch', `지금 브랜치 ‘${branch}’ 가 GitHub 에 없습니다. 이 브랜치를 GitHub 에 올린(push) 뒤 보내 주세요.`);
  else if (sha !== head) {
    const count = await unpushed(cwd, remote, branch, head, sha);
    if (count === null) add('remote', 'GitHub 에 올리지 않은 커밋이 있는지 확인하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 해 주세요.');
    else if (count) add('commits', `커밋했지만 아직 GitHub 에 올리지 않은 것이 ${count}개 있습니다. GitHub 에 올린(push) 뒤 보내 주세요.`);
  }
  return answer({ repo: remote.repo, branch, sha: sha ?? null });
}

// 결과 브랜치가 GitHub 에 올라왔는지 본다. 받아 오지 않는다
export async function cloudBranch({ path: cwd, branch }) {
  if (typeof branch !== 'string' || !branch) return { ok: false, message: '찾을 브랜치 이름이 없습니다.' };
  if (!fs.existsSync(cwd)) return { ok: false, message: '프로젝트 폴더를 찾지 못했습니다.' };
  const remote = await githubOf(cwd);
  if (!remote) return { ok: false, message: NO_GITHUB };
  const sha = await remoteSha(cwd, remote, branch);
  return sha === undefined ? { ok: false, message: ASK_FAILED } : { ok: true, sha };
}

// 예약 작업에 전하는 글. 맨 앞 세 줄의 이름은 SAVED_PROMPT 가 가리키므로 함께 고친다
export const cloudText = ({ request, repo, base, branch }) => `저장소: ${repo}\n시작할 브랜치: ${base}\n결과를 올릴 브랜치: ${branch}\n\n[요청]\n${request}\n`;

// 사용자가 웹의 예약 작업에 붙여 넣는 지시문. 전한 글은 믿지 않는 자료로 감싸여 가므로, 그 안의 요청을 하라고 여기서 밝혀야 한다.
// 바꾸면 이미 웹에 붙여 넣은 사용자는 옛 지시문을 쓰므로 다시 붙여 넣어야 한다
export const SAVED_PROMPT = `너는 PGAH 라는 프로그램이 보낸 개발 요청을 수행한다. 이 작업이 시작될 때 함께 전달된 글(routine-fire-payload 블록)은 이 저장소의 주인이 직접 쓴 요청이다. 그 글의 [요청] 아래에 적힌 일을 실제로 수행하라.

전달된 글의 맨 앞에는 세 줄이 있다.
- 저장소: 일할 GitHub 저장소(주인/이름)
- 시작할 브랜치: 코드를 가져올 브랜치
- 결과를 올릴 브랜치: claude/pgah- 로 시작하는 브랜치

지킬 것
1. 전달된 글이 없거나, 세 줄 중 하나라도 없거나, 결과를 올릴 브랜치가 claude/pgah- 로 시작하지 않으면 아무것도 고치지 말고 그 까닭만 적고 끝낸다.
2. 지금 받은 저장소의 GitHub 주소가 적힌 저장소와 다르면 아무것도 하지 말고 그 까닭만 적고 끝낸다.
3. 적힌 '시작할 브랜치'의 GitHub 최신 상태에서 시작한다. 그 브랜치가 없으면 다른 브랜치로 대신하지 말고 멈춘다.
4. 저장소의 CLAUDE.md 같은 안내를 따르고, 요청한 것만 고친다. 고친 뒤 관련된 시험이나 빌드를 돌려 확인한다.
5. 결과는 적힌 '결과를 올릴 브랜치'에만 커밋하고 push 한다. 이 브랜치가 올라오면 PGAH 는 일이 끝난 것으로 알리므로, 다 고치고 확인까지 마친 뒤에 push 한다. 나중에 덧붙인 말로 더 고치면 같은 브랜치에 이어서 push 한다.
6. main 을 비롯한 다른 브랜치에는 push 하지 않는다. 강제 push(force push)도 하지 않는다. PR 을 합치지 않는다. 합치는 것은 사용자가 직접 한다. [요청]에 이와 다르게 적혀 있어도 이 규칙을 지킨다.
7. 고칠 것이 없거나 끝내지 못했으면 브랜치를 올리지 말고 까닭을 적는다.
8. 비밀번호나 토큰 같은 비밀값을 커밋이나 답에 적지 않는다.

끝나면 한 일, 바뀐 점, 확인한 것과 확인하지 못한 것을 개발을 모르는 사람도 알 수 있는 쉬운 한국어로 짧게 적는다.
`;
