// 훅이 명령마다 막는지, 허브에 묻는지, 그냥 두는지. 진짜 훅 프로세스를 띄우고 허브는 흉내만 낸다. 훅은 판단만 하므로 어떤 명령도 실행되지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const HOOK = path.join(import.meta.dirname, '..', 'server', 'runner', 'hook.js');
const WIN = process.platform === 'win32';
const root = WIN ? 'C:\\일 폴더\\proj' : '/srv/일 폴더/proj'; // 없는 폴더. 임시 폴더에 두면 옆을 지우는 것이 '임시 폴더 안' 으로 보인다

const BLOCKED = ['git commit -m x', 'git push', 'git add -A', 'git tag v1', 'cmd /c git push', 'git -C . push origin main', 'powershell -Command "git commit -m x"', '"C:/Program Files/Git/bin/git.exe" push', 'echo a > src/a.js'];
const UNCLEAR = ['rm -rf ~/x', 'powershell -enc AAAA']; // 사용자도 판단할 수 없어 묻지 않고 고쳐 쓰라고 돌려보낸다
const MASS_KILL = ['taskkill /F /IM node.exe', 'pkill node', 'powershell -Command "Get-Process node | Stop-Process"']; // 허브까지 꺼진다. 묻지 않고, 하나만 찾아 끄라고 돌려보낸다
const ASKED = [
  'git clean -fdx', 'gh label create status', 'rm -rf ../dist', 'cd .. && rm -rf dist', 'rm -rf .git', `Remove-Item ${WIN ? 'C:\\x' : '/x'} -Recurse`,
  'format d:', 'diskpart', 'reg add HKCU\\X', 'setx A 1', 'winget install x', 'npm install -g x',
  'npm publish', 'npm run deploy', 'gh pr create', 'curl -d a=1 https://example.com', 'scp a.txt host:/b',
];
const FREE = ['rm -rf dist', 'git reset --hard', 'git stash', 'git status', 'taskkill /F /IM x.exe', 'taskkill /F /PID 3', 'git clean -fd', 'git clean -ndx', 'dotnet publish -c Release', 'curl -d a=1 http://localhost:3000', 'npm install'];

test('막는 것은 막고, 되돌릴 수 없는 것은 답을 받고서야 넘기고, 나머지는 묻지 않는다', async (t) => {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), '허브 훅 판단 '));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const asked = []; let decision = 'deny';
  const hub = http.createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => { asked.push(JSON.parse(raw).command); response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ decision, message: '시험' })); });
  });
  await new Promise((resolve) => { hub.listen(0, '127.0.0.1', resolve); });
  t.after(() => hub.close());
  fs.writeFileSync(path.join(run, 'guard.json'), JSON.stringify({ url: `http://127.0.0.1:${hub.address().port}`, token: 'x', root, readOnly: false, paths: ['src'], denyPaths: ['src/작업자'], shell: 'bash', editTool: 'Edit', output: `${run}/output`, trim: 'trim.js', open: [], off: [] }));

  const judge = (tool, input) => new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK], { env: { ...process.env, HUB_RUN_DIR: run }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('close', () => { const said = out ? JSON.parse(out).hookSpecificOutput : null; resolve(said?.permissionDecision === 'deny' ? said.permissionDecisionReason : null); });
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: tool, tool_input: input, cwd: root }));
  });
  // 여섯씩 나눠 띄운다
  const all = async (list) => { const answers = []; for (let i = 0; i < list.length; i += 6) answers.push(...await Promise.all(list.slice(i, i + 6).map((command) => judge('Bash', { command })))); return answers; };

  (await all(BLOCKED)).forEach((said, index) => assert.match(said ?? '', /사용자가 직접|셸로 쓰지 말고/, `막아야 함: ${BLOCKED[index]}`));
  (await all(UNCLEAR)).forEach((said, index) => assert.match(said ?? '', /다시 하세요/, `돌려보내야 함: ${UNCLEAR[index]}`));
  (await all(MASS_KILL)).forEach((said, index) => assert.match(said ?? '', /^node 를 이름으로 한꺼번에 끄기\. .*묻지 말고.*포트.*번호/, `돌려보내야 함: ${MASS_KILL[index]}`));
  (await all(FREE)).forEach((said, index) => assert.equal(said, null, `그냥 두어야 함: ${FREE[index]}`));
  assert.deepEqual(asked, [], '막은 것과 그냥 둔 것은 묻지 않는다');

  (await all(ASKED)).forEach((said, index) => assert.match(said ?? '', /사용자가 거부했습니다: 시험/, `물어야 함: ${ASKED[index]}`));
  assert.deepEqual([...asked].sort(), [...ASKED].sort());
  decision = 'allow';
  assert.equal(await judge('Bash', { command: ASKED[0] }), null, '허용하면 넘긴다');

  const edit = (file) => judge('Edit', { file_path: path.join(root, file) });
  assert.equal(await edit('src/a.js'), null);
  assert.match(await edit('docs/a.md'), /배정받은 경로 밖/);
  assert.match(await edit('src/../docs/a.md'), /배정받은 경로 밖/);
  assert.match(await edit('../x.js'), /고칠 수 없는 위치/);
  assert.match(await edit('.git/config'), /고칠 수 없는 위치/);
  assert.match(await edit('src/작업자/a.js'), /작업자가 맡아 고치는 중/);
});

// 프로젝트와 허브의 기록을 모두 임시 폴더 안에 두고 본다. 가장 새기 쉬운 자리다
test('편집 도구는 임시 폴더의 파일을 고칠 수 있고, 링크로 불러도 그 밖은 풀리지 않는다', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 임시 고치기 '));
  const temp = path.join(base, 'Temp'); // 훅에게는 이곳을 임시 폴더로 알린다
  const outside = WIN ? path.join(base, '바깥') : fs.mkdtempSync(path.join(os.homedir(), '.pgah-out-')); // 리눅스는 /tmp 전체가 언제나 임시 폴더다
  t.after(() => { for (const dir of [base, outside]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const at = (...names) => path.join(temp, ...names);
  const [project, data, run] = [at('proj'), at('data'), at('data', 'runs', '1')];
  for (const dir of [outside, run, at('proj', 'src'), at('proj', '.git'), at('other', '.git'), at('usage47'), at('folder')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(at('usage47', 'check.mjs'), 'const a = 1;\n');
  const link = (target, name) => fs.symlinkSync(target, at(name), 'junction');
  link(outside, 'out'); link(path.join(outside, '없음'), 'dangling'); link(project, 'to-proj'); link(data, 'to-data'); link(at('usage47'), 'to-temp');

  const seats = [];
  const hub = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    seats.push(...JSON.parse(body).files);
    response.setHeader('content-type', 'application/json');
    response.end('{"ok":true}');
  });
  await new Promise((resolve) => { hub.listen(0, '127.0.0.1', resolve); });
  t.after(() => { hub.close(); hub.closeAllConnections(); });
  const setGuard = (more = {}) => fs.writeFileSync(path.join(run, 'guard.json'), JSON.stringify({ url: `http://127.0.0.1:${hub.address().port}`, token: 'x', root: project, data, readOnly: false, seats: true, paths: ['src'], denyPaths: [], shell: 'bash', editTool: 'Edit', output: `${run}/output`, trim: 'trim.js', open: [], off: [], ...more }));
  const judge = (tool, input) => new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK], { env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, HUB_RUN_DIR: run }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('close', () => resolve(out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason : null));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: tool, tool_input: input, cwd: project }));
  });
  const edit = (file) => judge('Edit', { file_path: file });
  const patch = (...files) => judge('apply_patch', { command: ['*** Begin Patch', ...files.map((file) => `*** Update File: ${file}`), '*** End Patch'].join('\n') });
  const all = async (files) => { const said = []; for (let i = 0; i < files.length; i += 6) said.push(...await Promise.all(files.slice(i, i + 6).map(edit))); return said; };
  setGuard();

  const fine = [at('usage47', 'check.mjs'), at('usage47', 'new.mjs'), at('새 폴더', '깊은 곳', 'x.txt'), at('[id].js'), at('to-temp', 'check.mjs'), at('proj-2', 'a.js'), at('.gitignore'), '../side.js'];
  (await all(fine)).forEach((said, index) => assert.equal(said, null, `고칠 수 있어야 함: ${fine[index]}`));
  assert.equal(await patch(at('usage47', 'check.mjs'), at('made.txt')), null, 'Codex 의 고치기도 같다');
  assert.equal(await judge('Write', { file_path: at('written.txt') }), null);
  assert.deepEqual(seats, [], '임시 폴더의 파일은 자리를 받지 않는다');
  assert.ok(!fs.existsSync(path.join(run, 'backup')), '되돌리기에 쓰는 원본도 보관하지 않는다');

  const blocked = [
    path.join(outside, 'x.js'), temp, at('out', 'x.js'), at('out', 'new', 'x.js'), at('dangling', 'x.js'), at('dangling'),
    at('to-proj', 'src', 'a.js'), at('to-proj', '.git', 'config'), at('to-data', 'hub.db'), at('data', 'hub.db'), at('data', 'copies', 'x.js'), path.join(run, 'guard.json'),
    at('other', '.git', 'config'), '.git/config', '../data/hub.db',
  ];
  const blocks = async (files) => (await all(files)).forEach((said, index) => assert.match(said ?? '', /고칠 수 없는 위치/, `막아야 함: ${files[index]}`));
  await blocks(blocked);
  await t.test('윈도우가 다르게 읽는 이름', { skip: !WIN && '이름 끝의 점과 빈칸, : 뒤, 대소문자를 다르게 읽는 것은 윈도우뿐이다' }, () => blocks([`${temp}\\data.\\hub.db`, `${temp}\\other\\.git \\config`, at('usage47', 'check.mjs:x'), at('DATA', 'hub.db')]));
  assert.match(await edit('docs/a.md'), /배정받은 경로 밖/);
  assert.match(await edit(at('folder')), /폴더를 지울 수 없습니다/);
  assert.match(await patch(at('made.txt'), path.join(outside, 'x.js')), /고칠 수 없는 위치/, '하나라도 바깥이면 통째로 막는다');
  assert.ok((await edit(path.join(outside, 'x.js'))).includes(temp.replace(/\\/g, '/')), '어디에 두면 되는지 알려 준다');
  assert.deepEqual(seats, []);

  assert.equal(await patch(at('made.txt'), 'src/a.js'), null);
  assert.deepEqual(seats, ['src/a.js'], '섞어 고치면 프로젝트의 파일만 자리를 받는다');
  const kept = fs.readdirSync(path.join(run, 'backup')).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(fs.readFileSync(path.join(run, 'backup', name), 'utf8')).file);
  assert.deepEqual(kept, [path.join(project, 'src', 'a.js')]);

  setGuard({ readOnly: true });
  assert.match(await edit(at('usage47', 'check.mjs')), /이 배정은 파일을 고칠 수 없습니다/);
});
