// AI 곁에서 따로 도는 코드(훅, 중계, 도구 다리, 출력 줄이기, git 훅)의 사본. 허브의 코드를 고치는 도중에 저장해도 AI 가 멈추거나 검사가 빠지지 않게 한다.
// 서버가 켜질 때 server/ 를 통째로 베껴 실제로 돌려 본 뒤 쓴다. 불러오는 파일을 골라 베끼면 나중에 하나가 늘었을 때 빠뜨린다.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const NAME = /^(\d+)-([0-9a-f]{12})$/;
const KEEP = 5;
const STEP_MS = 30_000;

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const slash = (file) => file.replace(/\\/g, '/');

// server/ 의 모든 파일과 내용의 해시
function load(base) {
  const server = path.join(base, 'server');
  const files = fs.readdirSync(server, { recursive: true, withFileTypes: true }).filter((item) => item.isFile())
    .map((item) => path.join(item.parentPath, item.name)).sort().map((file) => ({ name: slash(path.relative(server, file)), data: fs.readFileSync(file) }));
  const hash = crypto.createHash('sha256');
  for (const { name, data } of files) hash.update(`${name}\0${data.length}\0`).update(data);
  return { files, hash: hash.digest('hex') };
}

function save(dir, base, files) {
  fs.mkdirSync(dir, { recursive: true });
  // hub 는 문법 검사기 같은 패키지를 찾을 곳이다(syntax.js)
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module', hub: base }));
  for (const { name, data } of files) {
    const file = path.join(dir, 'server', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // 리눅스의 git 은 실행 권한이 없는 훅을 말없이 건너뛴다. 저장소에는 권한 없이 들어 있어 여기서 준다
    fs.writeFileSync(file, data, { mode: name.startsWith('runner/git-hooks/') ? 0o755 : 0o644 });
  }
}

function run(command, args, { input = '', cwd, env }) {
  return new Promise((resolve) => {
    let [out, err] = ['', ''];
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { err += `${STEP_MS / 1000}초 안에 끝나지 않음`; child.kill(); }, STEP_MS);
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.stdin.on('error', () => {});
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: -1, out, err: error.message, missing: error.code === 'ENOENT' }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    child.stdin.end(input);
  });
}

export const gitGuard = (runner) => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: slash(path.join(runner, 'git-hooks')) });

// 사본을 실제로 돌려 본다. 틀린 것의 목록을 돌려준다. 명령은 훅에게 판단만 시키고 실행하지 않는다
async function problemsOf(dir, work) {
  const at = (...names) => path.join(work, ...names);
  const runner = path.join(dir, 'server', 'runner');
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  for (const folder of ['runs/1', 'runs/2', 'project/src', 'repo']) fs.mkdirSync(at(folder), { recursive: true });
  const write = (name, value) => fs.writeFileSync(at(name), typeof value === 'string' ? value : JSON.stringify(value));
  // 허브 대신 답하는 곳. 되돌릴 수 없는 명령은 안 된다고 하고, 파일 자리는 busy.js 만 다른 배정이 쥔 것으로 한다. 명령이 끝난 뒤 바뀐 파일을 알리면 돌려놓았다고 한다
  const hub = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    response.setHeader('content-type', 'application/json');
    if (request.url === '/agent/work') {
      const { phase, found = [] } = JSON.parse(body);
      response.end(JSON.stringify(phase === 'end' ? { since: 1, held: [{ path: 'src/kept.js', hash: 'x', at: 1 }] } : { notes: found.some((item) => item.path === 'src/kept.js') ? '시험 알림' : '' }));
      return;
    }
    if (request.url !== '/agent/seats') { response.end('{"decision":"deny","message":"시험"}'); return; }
    response.end(JSON.stringify(JSON.parse(body).files.includes('src/busy.js') ? { ok: false, reason: '시험 자리' } : { ok: true }));
  });
  await new Promise((resolve, reject) => { hub.once('error', reject); hub.listen(0, '127.0.0.1', resolve); });
  const trim = slash(path.join(runner, 'trim.js'));
  write('runs/1/guard.json', {
    url: `http://127.0.0.1:${hub.address().port}`, token: 'x', root: at('project'), readOnly: false, seats: true, paths: ['src'], denyPaths: [], editTool: 'Edit', holdMs: null, shell: 'bash',
    trim, output: slash(at('outputs')), open: [], off: [],
  });
  write('runs/1/tools.json', [{ name: 'report' }]);
  for (const name of ['a', 'busy', 'kept']) write(`project/src/${name}.js`, 'const a = 1;\n');
  write('output.txt', '확인\n');
  write('runs/2/spec.json', { command: process.execPath, args: ['-e', "console.log('확인')"], cwd: at('project'), env: {} });
  for (const name of ['prompt.txt', 'out.jsonl']) write(`runs/2/${name}`, '');

  const env = { ...process.env, HUB_RUN_DIR: at('runs/1') };
  const node = (args, input) => run(process.execPath, args, { input, cwd: at('project'), env });
  const found = [];
  const step = async (what, trial, good) => {
    const done = await trial;
    let right = false;
    try { right = good(done); } catch { /* 알아볼 수 없는 답 */ }
    if (!right) found.push(`${what}: ${(done.err || done.out).trim().split('\n').filter((line) => line.trim() && !/^\s+at |^Node\.js v/.test(line)).join('\n').slice(0, 800) || `종료 코드 ${done.code}`}`);
  };
  const hook = (event, tool, input, id) => node([path.join(runner, 'hook.js')], JSON.stringify({ hook_event_name: event, session_id: '확인', tool_name: tool, tool_use_id: id, tool_input: input, cwd: at('project') }));
  const denies = (reason) => ({ code, out }) => { const said = JSON.parse(out).hookSpecificOutput; return code === 0 && said.permissionDecision === 'deny' && reason.test(said.permissionDecisionReason); };
  const passes = ({ code, out }) => code === 0 && out === '';
  const shell = (command) => hook('PreToolUse', 'Bash', { command });
  const edit = (file) => hook('PreToolUse', 'Edit', { file_path: at('project', file) });
  const after = async () => { const command = 'node make.js'; const before = await hook('PreToolUse', 'Bash', { command }, '1'); return passes(before) ? hook('PostToolUse', 'Bash', { command }, '1') : before; };
  const git = async () => {
    const option = { cwd: at('repo'), env: { ...env, ...gitGuard(runner) } };
    const made = await run('git', ['init', '-q', at('repo')], option);
    if (made.missing) return { code: 1, out: '', err: 'hub:' }; // git 이 없으면 막을 것도 없다
    if (made.code !== 0) return made;
    const done = await run('git', [`--git-dir=${at('repo', '.git')}`, '-c', 'user.name=x', '-c', 'user.email=x@example.com', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-q', '-m', 'x'], option);
    return done.code === 0 ? { ...done, err: 'git 훅이 커밋을 막지 못함' } : done;
  };
  try {
    await Promise.all([
      step('훅의 시작 신호', hook('SessionStart'), (done) => passes(done) && fs.existsSync(at('runs/1/hook-ready'))),
      step('커밋 막기', shell('git commit -m x'), denies(/사용자가 직접/)),
      step('셸로 파일 쓰기 막기', shell('echo a > src/a.js'), denies(/셸로 쓰지 말고/)),
      step('되돌릴 수 없는 명령 묻기', shell('npm publish'), denies(/사용자가 거부했습니다: 시험/)),
      step('평범한 명령 통과', shell('git status'), passes),
      step('경로 밖 수정 막기', edit('docs/a.md'), denies(/배정받은 경로 밖/)),
      // 허브가 임시 폴더에 있으면 바로 옆은 고칠 수 있는 곳이라, 어디서나 바깥인 드라이브의 맨 위로 본다
      step('프로젝트 밖 수정 막기', hook('PreToolUse', 'Edit', { file_path: path.join(path.parse(work).root, 'a.js') }), denies(/고칠 수 없는 위치/)),
      step('경로 안 수정 통과', edit('src/a.js'), passes),
      step('다른 배정이 고치는 파일 막기', edit('src/busy.js'), denies(/^시험 자리$/)),
      step('다른 배정이 고치는 파일을 셸로 지우기 막기', shell('rm src/busy.js'), denies(/^시험 자리$/)),
      step('명령이 끝난 뒤 살피기', after(), ({ code, out }) => code === 0 && JSON.parse(out).hookSpecificOutput.additionalContext === '시험 알림'),
      step('고친 뒤의 검사', hook('PostToolUse', 'Edit', { file_path: at('project/src/a.js') }), passes),
      step('읽기 통과', hook('PreToolUse', 'Read', { file_path: at('project/src/a.js') }), passes),
      step('긴 출력 줄이기', node([trim, 'show', at('output.txt')]), ({ code, out }) => code === 0 && out.trim() === '확인'),
      step('허브 도구 다리', node([path.join(dir, 'server', 'mcp', 'bridge.js'), at('runs/1')], '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n'), ({ out }) => /"serverInfo"/.test(out) && /"name":"report"/.test(out)),
      step('중계', node([path.join(runner, 'relay.js'), at('runs/2')]), () => readJson(at('runs/2/exit.json'))?.code === 0 && fs.readFileSync(at('runs/2/out.jsonl'), 'utf8').trim() === '확인'),
      step('git 의 커밋 막기', git(), ({ code, err }) => code !== 0 && err.includes('hub:')),
    ]);
  } finally { hub.close(); hub.closeAllConnections(); }
  return found;
}

// 끝나지 않은 실행이 쓰는 사본. 실행이 어느 사본을 쓰는지는 spec.json 의 code 에 적혀 있다
function used(dataDir) {
  return new Set(['runs', 'helper'].flatMap((kind) => {
    let names = [];
    try { names = fs.readdirSync(path.join(dataDir, kind)); } catch { /* 아직 없음 */ }
    return names.map((name) => path.join(dataDir, kind, name)).filter((dir) => !fs.existsSync(path.join(dir, 'exit.json'))).map((dir) => readJson(path.join(dir, 'spec.json'))?.code).filter(Boolean).map((dir) => path.basename(dir));
  }));
}

// 쓸 사본을 정한다. { state: 'new' | 'old' | 'none', dir, at: 사본을 만든 시각, why: 지금 코드를 못 쓰는 까닭 }
export async function prepareCopy({ dataDir, base }) {
  const home = path.join(dataDir, 'copies');
  const work = path.join(home, `확인-${process.pid}`);
  fs.mkdirSync(home, { recursive: true });
  // 바쁜 PC 에서 한 번 늦은 것을 고장으로 보지 않게, 틀리면 한 번 더 본다
  const check = async (dir) => { const first = await problemsOf(dir, work); return first.length ? problemsOf(dir, work) : first; };
  const drop = (name) => { try { fs.rmSync(path.join(home, name), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* 다음에 켤 때 치운다 */ } };
  const list = () => fs.readdirSync(home).filter((name) => NAME.test(name)).sort((a, b) => Number(NAME.exec(b)[1]) - Number(NAME.exec(a)[1]));
  // 확인을 통과했고 그 뒤로 바뀌지 않은 사본인가
  const whole = (name) => { try { const { hash } = readJson(path.join(home, name, 'ok.json')); return hash === load(path.join(home, name)).hash && hash; } catch { return false; } };
  const result = (state, name, why = null) => ({ state, dir: name && path.join(home, name), at: name ? Number(NAME.exec(name)[1]) : null, why });
  const busy = used(dataDir);
  for (const name of fs.readdirSync(home)) if (name.startsWith('확인-') || (NAME.test(name) && !busy.has(name) && !fs.existsSync(path.join(home, name, 'ok.json')))) drop(name);

  const choose = async () => {
    let why;
    const kept = list();
    let failed = null;
    try {
      const { files, hash } = load(base);
      const same = kept.find((name) => NAME.exec(name)[2] === hash.slice(0, 12) && whole(name) === hash);
      const name = same ?? `${Date.now()}-${hash.slice(0, 12)}`;
      const dir = path.join(home, name);
      if (!same) save(dir, base, files);
      const problems = await check(dir);
      if (!problems.length) {
        fs.writeFileSync(path.join(dir, 'ok.json'), JSON.stringify({ hash, at: Date.now() }));
        return result('new', name);
      }
      if (same) failed = same; else drop(name);
      why = problems.join('\n');
    } catch (error) { why = error.message; }
    for (const name of kept) if (name !== failed && whole(name) && !(await check(path.join(home, name)).catch(() => ['돌리지 못함'])).length) return result('old', name, why);
    return result('none', null, why);
  };
  const chosen = await choose();
  drop(path.basename(work));
  const spare = list().filter((name) => name !== (chosen.dir && path.basename(chosen.dir)) && !busy.has(name));
  for (const name of spare.slice(KEEP - 1)) drop(name);
  return chosen;
}
