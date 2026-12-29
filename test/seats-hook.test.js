// 파일 자리의 훅 쪽: 어떤 도구와 명령이 어느 파일의 자리를 묻는지, 막히면 어떻게 되는지. 진짜 훅 프로세스를 띄우고 허브는 흉내만 낸다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { touches } from '../server/shared/touches.js';
import { Store } from '../server/store/db.js';
import { freePort } from './port.js';

const HOOK = path.join(import.meta.dirname, '..', 'server', 'runner', 'hook.js');
const WIN = process.platform === 'win32';

// busy 에 든 파일은 다른 배정이 쥐고 있다. asked 는 허브가 받은 것
async function start(t, { git = true, guard = {}, busy = [] } = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), '허브 자리 ')));
  const [root, run] = [path.join(base, '저장소'), path.join(base, 'run')];
  fs.mkdirSync(run);
  for (const name of ['src/a.js', 'src/b.js', 'src/deep/c.js', 'docs/d.md', 'dist/out.js']) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), `${name}\n`); }
  fs.writeFileSync(path.join(root, '.gitignore'), 'dist/\n');
  if (git) { spawnSync('git', ['init', '-q'], { cwd: root }); spawnSync('git', ['add', '-A'], { cwd: root }); }
  const asked = [];
  const hub = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { files, scope } = JSON.parse(body);
    asked.push(scope ? { scope: files } : files.toSorted());
    const hit = files.find((file) => busy.includes(file) || (scope && busy.length));
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(hit ? { ok: false, reason: `막힘 ${hit}` } : { ok: true }));
  });
  await new Promise((resolve) => { hub.listen(0, '127.0.0.1', resolve); });
  hub.unref(); // 정리하지 못해도 이 서버 때문에 시험이 끝나지 않는 일이 없게 한다
  t.after(() => { hub.close(); hub.closeAllConnections(); fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  fs.writeFileSync(path.join(run, 'guard.json'), JSON.stringify({ url: `http://127.0.0.1:${hub.address().port}`, token: 'x', root, readOnly: false, seats: true, paths: ['.'], denyPaths: [], shell: 'bash', editTool: 'Edit', output: `${run}/output`, trim: 'trim.js', open: [], off: [], ...guard }));
  const hook = (tool, input) => new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK], { env: { ...process.env, HUB_RUN_DIR: run }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    // 훅이 허브를 끝없이 기다리면 시험도 끝나지 않으므로 끊고 실패로 본다
    const timer = setTimeout(() => { out = ''; child.kill(); resolve(`훅이 끝나지 않음: ${fs.readFileSync(path.join(run, 'hook.jsonl'), 'utf8')}`); }, 20_000);
    child.on('close', () => clearTimeout(timer));
    child.on('close', () => resolve(out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason ?? null : null));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: tool, tool_input: input, cwd: root }));
  });
  return {
    root, asked, hook, shell: (command) => hook('Bash', { command }), edit: (file) => hook('Edit', { file_path: path.join(root, file) }),
    kept: () => { try { return fs.readdirSync(path.join(run, 'backup')).filter((name) => name.endsWith('.json')).map((name) => path.relative(root, JSON.parse(fs.readFileSync(path.join(run, 'backup', name), 'utf8')).file).replace(/\\/g, '/')).sort(); } catch { return []; } },
  };
}

describe('훅이 묻는 자리', { concurrency: 4 }, () => {
  test('고치기 전에 묻고, 받은 파일은 원본을 보관하고 다시 묻지 않는다. 막히면 보관하지 않는다', async (t) => {
    const x = await start(t, { busy: ['src/b.js'] });
    assert.equal(await x.edit('src/a.js'), null);
    assert.equal(await x.edit(WIN ? 'SRC/A.js' : 'src/a.js'), null);
    assert.equal(await x.edit('src/b.js'), '막힘 src/b.js');
    assert.equal(await x.hook('apply_patch', { command: '*** Begin Patch\n*** Update File: src/deep/c.js\n*** Add File: src/new.js\n*** End Patch' }), null, 'Codex 의 고치기는 파일을 한꺼번에 묻는다');
    assert.deepEqual(x.asked, [['src/a.js'], ['src/b.js'], ['src/deep/c.js', 'src/new.js']]);
    assert.deepEqual(x.kept(), ['src/a.js', 'src/deep/c.js', 'src/new.js']);
  });

  test('셸로 지우고 옮기는 파일도 묻고 보관하며, 빌드 결과와 임시 폴더는 묻지 않는다', async (t) => {
    const x = await start(t, { busy: ['src/b.js'] });
    assert.equal(await x.shell('rm -rf dist && rm -rf /tmp/abc && git status'), null);
    assert.deepEqual(x.asked, []);
    assert.equal(await x.shell('rm -rf src'), '막힘 src/b.js', '폴더째 지우면 안의 파일을 모두 묻는다');
    assert.deepEqual(x.kept(), []);
    assert.equal(await x.shell('cd src && mv deep/c.js ../docs/'), null);
    assert.equal(await x.shell('rm docs/*.md'), null);
    assert.deepEqual(x.asked, [['src/a.js', 'src/b.js', 'src/deep/c.js'], ['docs/c.js', 'src/deep/c.js'], ['docs/d.md']]);
    assert.deepEqual(x.kept(), ['docs/c.js', 'docs/d.md', 'src/deep/c.js']);
  });

  test('git stash 처럼 어디까지 바꿀지 모르는 명령은 남이 고치는 것이 있으면 막는다', async (t) => {
    const [busy, free] = await Promise.all([start(t, { busy: ['src/b.js'] }), start(t)]);
    for (const command of ['git stash', 'git reset --hard', 'npx prettier --write .']) {
      assert.equal(await busy.shell(command), '막힘 .', command);
      assert.equal(await free.shell(command), null, command);
    }
    assert.deepEqual(free.asked, Array(3).fill({ scope: ['.'] }));
    assert.deepEqual(free.kept(), []);
  });

  test('git 저장소가 아니어도 폴더 안의 파일을 묻고 보관한다', async (t) => {
    const x = await start(t, { git: false });
    assert.equal(await x.shell('rm -rf src'), null);
    assert.deepEqual(x.asked, [['src/a.js', 'src/b.js', 'src/deep/c.js']]);
    assert.deepEqual(x.kept(), ['src/a.js', 'src/b.js', 'src/deep/c.js']);
  });

  test('파일이 아주 많은 폴더는 폴더 하나로 묻는다', async (t) => {
    const x = await start(t);
    fs.mkdirSync(path.join(x.root, 'many'));
    for (let n = 0; n < 320; n += 1) fs.writeFileSync(path.join(x.root, 'many', `${n}.txt`), '');
    assert.equal(await x.shell('rm -rf many'), null);
    assert.deepEqual(x.asked, [['many']]);
  });

  test('경로 밖과 커밋은 자리를 묻기 전에 막고, 앞 버전이 시작한 실행은 묻지 않는다', async (t) => {
    const [x, old] = await Promise.all([start(t, { guard: { paths: ['src'] } }), start(t, { guard: { seats: undefined } })]);
    assert.match(await x.edit('docs/d.md'), /배정받은 경로 밖/);
    assert.match(await x.shell('git commit -m x'), /사용자가 직접/);
    assert.deepEqual(x.asked, []);
    assert.equal(await old.edit('src/a.js'), null);
    assert.equal(await old.shell('rm src/b.js'), null);
    assert.deepEqual([old.asked, old.kept()], [[], ['src/a.js']]);
  });
});

test('허브가 꺼져 있어도 멈추지 않고, 같은 규칙으로 자리를 받는다', { timeout: 30_000 }, async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), '허브 자료 '));
  const store = new Store(path.join(data, 'hub.db'));
  t.after(() => { store.close(); fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const url = `http://127.0.0.1:${await freePort()}`; // 아무도 듣지 않는다
  const [a, b] = await Promise.all(['가', '나'].map((token) => start(t, { guard: { url, token, data } })));
  const project = store.insert('projects', { name: 'p', path: a.root, created_at: 1 });
  const issue = store.insert('issues', { project_id: project, title: 't', request: 'r', created_at: 1, updated_at: 1 });
  const [first, second] = ['가', '나'].map((token) => {
    const id = store.insert('assignments', { issue_id: issue, role: 'lead', name: '화면', goal: `${token} 일`, paths: ['src'], status: 'running', ready_at: 1, started_at: 1, created_at: 1, updated_at: 1 });
    store.insert('runs', { issue_id: issue, assignment_id: id, token, provider: 'fake', model: 'fake', status: 'running', started_at: 1 });
    return id;
  });
  assert.equal(await a.edit('src/a.js'), null);
  assert.match(await b.edit('src/a.js'), new RegExp(`#${first} 화면 이 고치는 중\\(목표: 가 일\\)`));
  assert.equal(await b.edit('src/b.js'), null);
  assert.deepEqual(store.all('SELECT assignment_id AS id, path FROM seats ORDER BY id').map((seat) => [seat.id, seat.path]), [[first, 'src/a.js'], [second, 'src/b.js']]);
  assert.deepEqual(store.all('SELECT assignment_id AS id, path FROM seat_waits').map((item) => [item.id, item.path]), [[second, 'src/a.js']]);
});

test('명령이 바꾸는 파일과 폴더를 찾는다', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), '허브 명령 ')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['src/a.js', 'docs/d.md', 'README.md']) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), ''); }
  const look = (command, shell = 'bash') => { const found = touches(command, root, root, shell); const names = (list) => list.map((file) => path.relative(root, file).replace(/\\/g, '/') || '.').join(' '); return `${names(found.files)}|${names(found.scopes)}`; };
  const same = (table, shell) => { for (const [command, wanted] of Object.entries(table)) assert.equal(look(command, shell), wanted, command); };
  same({
    'rm src/a.js': 'src/a.js|', 'cd src && rm a.js': 'src/a.js|', 'mv README.md docs/': 'README.md docs/README.md|', 'mv src/a.js src/b.js': 'src/a.js src/b.js|',
    'cp README.md docs/x.md': 'docs/x.md|', 'cp -t docs README.md': 'docs/README.md|', 'truncate -s 0 README.md': 'README.md|', 'bash -c "rm README.md"': 'README.md|',
    'git checkout -- README.md': 'README.md|', 'git checkout README.md': 'README.md|', 'git checkout HEAD README.md': 'README.md|', 'git checkout main': '|.', 'git restore src': '|src', 'git restore .': '|.',
    'git reset --hard': '|.', 'git reset HEAD': '|', 'git stash': '|.', 'git stash list': '|', 'git clean -fd': '|.', 'git clean -fd src': '|src', 'git clean -nd': '|', 'git pull': '|.',
    'find src -name "*.js" -delete': '|src', 'find src -name "*.js"': '|', 'npx prettier --write src/a.js': 'src/a.js|', 'npx prettier --write "src/**/*.js"': '|src', 'npx prettier --check .': '|', 'npx eslint --fix': '|.', 'cargo fmt': '|.',
    'npm test': '|', 'git diff': '|', 'mkdir -p src/x': '|', 'rm -rf .git': '|', 'rm -rf ../밖': '|', 'rm "$X"': '|', 'cat README.md': '|',
  });
  if (WIN) same({
    'Remove-Item -Recurse -Force src\\a.js': 'src/a.js|', 'Move-Item -Path README.md -Destination docs': 'README.md docs/README.md|', 'Rename-Item src\\a.js b.js': 'src/a.js src/b.js|', 'Copy-Item README.md,src\\a.js docs': 'docs/README.md docs/a.js|', 'cmd /c "del /q README.md"': 'README.md|',
  }, 'powershell');
});
