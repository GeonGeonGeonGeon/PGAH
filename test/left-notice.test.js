// 남은 명령 알림: 멈췄는데 남은 명령을 확인하지 못했을 때와, 스스로 끝난 뒤에도 명령이 돌고 있을 때 그 문제의 대화에 한 번 알린다.
// 진짜 서버·중계를 띄우고 CLI 만 대본이라 토큰을 쓰지 않는다. 끝내는 프로세스는 이 시험이 띄운 것뿐이다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeInto } from '../server/core/issues.js';
import { alive, argsOf, commandName, leftBehind, namesOf } from '../server/runner/processes.js';
import { makeHub } from './helpers.js';
import { makeLab, sleep, until } from './lab.js';

// ── 대화에 남기기 ──
const told = (h, kind) => h.store.all("SELECT issue_id, sender, text FROM messages WHERE json_extract(meta_json, '$.kind') = ?", kind);

test('확인하지 못한 채 넘어온 실행은 한 번만 알리고, 확인된 실행은 알리지 않는다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  const run = h.live(root).run.id;
  h.runner.handlers.exit(run, { code: null, lost: true, outcome: {}, changes: [], unsure: true });
  h.runner.handlers.exit(run, { code: null, lost: true, outcome: {}, changes: [], unsure: true });
  const [notice, ...more] = told(h, 'left-unsure');
  assert.deepEqual([notice.issue_id, notice.sender, more.length], [id, 'system', 0]);
  assert.match(notice.text, /모두 끝났는지는 확인하지 못했습니다.*덮어쓸 수 있습니다/);
  const { id: other, root: calm } = h.issue();
  h.runner.handlers.exit(h.live(calm).run.id, { code: 0, outcome: {}, changes: [], unsure: false });
  assert.ok(!told(h, 'left-unsure').some((item) => item.issue_id === other));
});

test('돌고 있는 명령은 실행마다 한 번 알리고, 끝난 실행의 기록은 바꾸지 않는다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  const run = h.live(root).run.id;
  h.end(root);
  const before = h.store.get('runs', run);
  const left = [{ kind: 'left', commands: ['npm run dev(번호 12)', 'python server.py(번호 34)'] }];
  h.runner.handlers.events(run, left, null);
  h.runner.handlers.events(run, left, null);
  assert.deepEqual(told(h, 'left-running').map((item) => item.issue_id), [id]);
  assert.match(told(h, 'left-running')[0].text, /아직 돌고 있습니다: npm run dev\(번호 12\), python server\.py\(번호 34\)\. .*끄지 않았습니다/);
  assert.deepEqual(h.store.get('runs', run), before);
});

test('그 사이 다른 문제로 합쳐졌으면 합친 쪽의 대화에 알린다', () => {
  const h = makeHub();
  const { id: target } = h.issue();
  const { id, root } = h.issue();
  const run = h.live(root).run.id;
  h.store.tx(() => mergeInto(h.hub, { issue: h.store.get('issues', id), root: h.store.get('assignments', root), targetId: target }));
  h.runner.handlers.events(run, [{ kind: 'left', commands: ['node a.js(번호 1)'] }], null);
  assert.deepEqual(told(h, 'left-running').map((item) => item.issue_id), [target]);
});

// ── 명령의 이름 ──
test('명령의 이름에 비밀값이 들지 않는다', () => {
  const S = 'hunter2-비밀';
  const cases = [
    [{ name: 'node', args: ['C:\\일 폴더\\node_modules\\vite\\bin\\vite.js', '--port', '3000', '--token', S] }, 'node vite.js'],
    [{ name: 'node', args: ['--env-file', '.env', 'src/server.mjs', `--password=${S}.js`] }, 'node server.mjs'],
    [{ name: 'node', args: ['C:\\nodejs\\node_modules\\npm\\bin\\npm-cli.js', 'run', 'dev', '--', S] }, 'npm run dev'],
    [{ name: 'node', args: ['/usr/lib/npm-cli.js', 'config', 'set', `//registry/:_authToken=${S}`] }, 'npm'],
    [{ name: 'node', args: ['-e', `fetch("${S}/a.js")`, `${S}.js`] }, 'node'],
    [{ name: 'python3', args: ['-m', 'http.server', '8000'] }, 'python3 -m http.server'],
    [{ name: 'python', args: ['-c', `x='${S}'`] }, 'python'],
    [{ name: 'python', args: ['manage.py', 'runserver', S] }, 'python manage.py'],
    [{ name: 'bash', args: ['-c', `curl -u me:${S} https://a/b.sh`] }, 'bash'],
    [{ name: 'bash', args: ['/c/일/loop.sh', S] }, 'bash loop.sh'],
    [{ name: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\일\\켜기.ps1', '-Key', S] }, 'powershell 켜기.ps1'],
    [{ name: 'powershell', args: ['-Command', `$env:KEY='${S}'; ./a.ps1`] }, 'powershell'],
    [{ name: 'curl', args: ['-u', `me:${S}`, `https://a/${S}.js`] }, 'curl'],
    [{ name: 'mysql', args: [`-p${S}`] }, 'mysql'],
  ];
  for (const [item, want] of cases) { assert.equal(commandName(item), want); assert.ok(!commandName(item).includes('hunter2')); }
});

test('한 명령이 띄운 것은 맨 위의 것만 적고, 많으면 줄이며, git 이 스스로 띄운 것은 뺀다', () => {
  const item = (pid, parent, name, ...args) => ({ pid, parent, born: 1, name, args });
  assert.deepEqual(namesOf([item(1, 0, 'bash', '-c', 'x'), item(2, 1, 'node', 'C:\\npm\\npm-cli.js', 'run', 'dev'), item(3, 2, 'cmd', '/c', 'vite'), item(4, 3, 'node', 'vite.js'), item(5, 4, 'esbuild')]), ['npm run dev(번호 2)']);
  assert.deepEqual(namesOf([item(1, 0, 'bash', '-c', 'x')]), ['bash(번호 1)']);
  assert.deepEqual(namesOf([1, 2, 3, 4, 5].map((pid) => item(pid, 0, 'node', `${pid}.js`))), ['node 1.js(번호 1)', 'node 2.js(번호 2)', 'node 3.js(번호 3)', '그 밖에 2개']);
  assert.deepEqual(namesOf([item(1, 0, 'git', 'fsmonitor--daemon', 'run', '--detach')]), []);
  assert.deepEqual(namesOf([]), []);
});

test('윈도우의 명령줄을 나눠도 따옴표 안의 비밀값이 이름에 섞이지 않는다', () => {
  assert.deepEqual(argsOf(String.raw`"C:\Program Files\nodejs\node.exe" "C:\일 폴더\vite.js"  --key "a \"b\" c" "" C:\끝\ `), ['C:\\Program Files\\nodejs\\node.exe', 'C:\\일 폴더\\vite.js', '--key', 'a "b" c', '', 'C:\\끝\\']);
  assert.deepEqual(argsOf(String.raw`x "C:\폴더\\" y`), ['x', 'C:\\폴더\\', 'y']);
  assert.deepEqual(argsOf(''), []);
  const name = (line) => commandName({ name: 'node', args: argsOf(line).slice(1) });
  assert.equal(name(String.raw`node -e "fetch(\"hunter2 a.js\")" hunter2.js`), 'node');
  assert.equal(name('node "C:\\a b\\server.js" "hunter2 x.js"'), 'node server.js');
});

test('그 실행이 띄운 것만 고르고, 다른 실행의 것과 도구 서버에서 나온 것은 뺀다', () => {
  const item = (pid, ppid, more = {}) => ({ pid, ppid, console: 0, born: pid, mark: null, helper: false, ...more });
  const list = [
    item(1, 0, { mark: 'C:\\data\\runs\\7' }), item(2, 1), item(3, 99, { console: 1 }), // 표시가 있는 것, 그 자식, 그 콘솔에 붙은 것
    item(4, 0, { mark: 'C:\\data\\runs\\70' }), item(5, 0), // 다른 실행의 것, 사용자의 것
    item(6, 0, { mark: 'C:\\data\\runs\\7', helper: true }), item(7, 6, { mark: 'C:\\data\\runs\\7' }), item(8, 7),
  ];
  assert.deepEqual(leftBehind(list, 'C:\\data\\runs\\7').map(({ pid }) => pid), [1, 2, 3]);
});

test('도는 턴이 없는 배정을 멈췄는데 확인하지 못해도 한 번 알린다', () => {
  const h = makeHub();
  const { id, root } = h.issue();
  const run = h.live(root).run.id;
  h.end(root);
  for (let again = 0; again < 2; again += 1) h.runner.handlers.events(run, [{ kind: 'left-unsure' }], null);
  assert.deepEqual(told(h, 'left-unsure').map((item) => item.issue_id), [id]);
});

// ── 진짜 서버 ──
// 담당은 base/run 에 적힌 명령을 셸로 돌리고 보고한다. base/hold 가 있으면 멈출 때까지 기다린다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
const at = (name) => path.join(path.dirname(process.env.HUB_FAKE_SCRIPT), name);
export async function owner(api) {
  for (const m of api.prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(m[1]) });
  if (!/\\[(보고|취소) #/.test(api.prompt)) {
    await api.tool('save_issue', { title: '일', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    await api.tool('delegate', { assignments: [{ to: '화면', goal: '고친다', rules: ['R1'], paths: ['src/a.txt'], readOnly: false, checks: [] }] });
    return;
  }
  await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' });
}
export async function lead(api) {
  await api.edit('src/a.txt', String(Date.now()));
  if (fs.existsSync(at('run'))) { const command = fs.readFileSync(at('run'), 'utf8'); fs.rmSync(at('run')); await api.shell(command); }
  if (fs.existsSync(at('tool'))) { fs.rmSync(at('tool')); spawn(process.execPath, [at('serve.js'), at('pid')], { detached: true, windowsHide: true, stdio: 'ignore', env: { ...process.env, HUB_HELPER: '1' } }).unref(); await api.sleep(500); }
  if (fs.existsSync(at('hold'))) { fs.rmSync(at('hold')); fs.writeFileSync(at('held'), ''); await api.sleep(60000); }
  await api.tool('report', { result: 'done', summary: '끝', changedFiles: ['src/a.txt'], checks: [], unverified: [] });
}`;
// 번호를 적고 계속 도는 개발 서버. 둘째 인자가 있으면 그만큼만 돌고 스스로 끝난다
const SERVE = "require('fs').writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => process.exit(), Number(process.argv[3]) || 240000);";
const LOOK_MS = 3000;

async function start(t, { env, more = {} } = {}) {
  const lab = await makeLab(t, { script: SCRIPT, env, config: { leftLookMs: LOOK_MS, ...more } });
  await lab.setup();
  const at = (name) => path.join(lab.base, name).replaceAll('\\', '/');
  fs.writeFileSync(at('serve.js'), SERVE);
  const x = {
    lab, at,
    put: (name, text = '') => fs.writeFileSync(at(name), text),
    background: (tail = '') => `nohup node "${at('serve.js')}" "${at('pid')}" ${tail} >/dev/null 2>&1 & disown; sleep 1`,
    pid: () => { try { return Number(fs.readFileSync(at('pid'), 'utf8')); } catch { return 0; } },
    told: (kind) => lab.db("SELECT issue_id, text FROM messages WHERE json_extract(meta_json, '$.kind') = ?", kind),
    // 살필 것이 모두 끝날 때까지
    looked: () => until(() => { try { return !fs.readdirSync(path.join(lab.data, 'left')).length; } catch { return false; } }, '남은 명령 살피기가 끝남', 60_000),
  };
  t.after(() => { try { if (x.pid()) process.kill(x.pid()); } catch { /* 이미 끝남 */ } }); // 0 을 주면 이 시험 자신이 끝난다
  return x;
}

describe('남은 명령 알림 · 진짜 서버', { concurrency: 3 }, () => {
  test('일을 마친 뒤에도 도는 명령은 끄지 않고 한 번 알린다. 살피는 도중과 뒤에 서버를 다시 켜도 빠지거나 겹치지 않는다', { timeout: 180_000 }, async (t) => {
    const x = await start(t);
    const { lab } = x;
    x.put('run', x.background('0 --token hunter2'));
    const id = await lab.ask('해 줘');
    await lab.waitFor(id, '오너', 'reported', 60_000);
    assert.deepEqual(x.told('left-running'), [], '살피느라 보고가 늦어지지 않는다');
    await lab.down();
    await lab.up();
    await x.looked();
    const [notice, ...more] = x.told('left-running');
    assert.equal(more.length, 0);
    assert.equal(notice.issue_id, id);
    assert.ok(notice.text.includes(`node serve.js(번호 ${x.pid()})`), notice.text);
    assert.ok(!notice.text.includes('hunter2'));
    assert.ok(alive(x.pid()), '명령을 끄지 않는다');
    await lab.down();
    await lab.up();
    await sleep(LOOK_MS * 2);
    assert.equal(x.told('left-running').length, 1);
    assert.ok((await lab.view(id)).messages.some((message) => message.text === notice.text), '화면용 자료에 들어 있다');
    assert.deepEqual(x.told('left-unsure'), []);
    assert.ok(alive(x.pid()));
  });

  test('남은 명령이 없거나 곧 스스로 끝나면 알리지 않는다', { timeout: 180_000 }, async (t) => {
    const x = await start(t);
    x.put('run', x.background(String(LOOK_MS + 2500))); // 처음 살필 때는 돌고 있을 수 있지만 다시 볼 때는 없다
    await x.lab.waitFor(await x.lab.ask('해 줘'), '오너', 'reported', 60_000);
    assert.ok(x.pid());
    await x.looked();
    assert.deepEqual([...x.told('left-running'), ...x.told('left-unsure')], []);
    assert.equal(x.lab.stderr, '');
  });

  test('도구 서버가 띄워 둔 상주 프로세스는 명령이 아니라서 알리지 않는다', { timeout: 180_000 }, async (t) => {
    const x = await start(t);
    x.put('tool');
    await x.lab.waitFor(await x.lab.ask('해 줘'), '오너', 'reported', 60_000);
    await x.looked();
    assert.ok(alive(x.pid()), '정말 돌고 있다');
    assert.deepEqual(x.told('left-running'), []);
  });

  test('멈추면 시켜 둔 명령까지 끝내고, 다 끝난 것을 확인했으면 알리지 않는다', { timeout: 180_000 }, async (t) => {
    const x = await start(t);
    x.put('run', x.background()); x.put('hold');
    const id = await x.lab.ask('해 줘');
    await until(() => fs.existsSync(x.at('held')), '담당이 명령을 켜 둠');
    const lead = await x.lab.find(id, '화면');
    await x.lab.api(`/api/assignments/${lead.id}/stop`, {});
    await until(() => x.lab.db('SELECT ended_at FROM runs WHERE assignment_id = ?', lead.id)[0].ended_at, '멈춘 실행이 끝남', 60_000);
    assert.ok(!alive(x.pid()));
    await x.lab.waitFor(id, '오너', 'reported', 60_000);
    await x.looked();
    assert.deepEqual([...x.told('left-running'), ...x.told('left-unsure')], []);
  });

  const WINDOWS = { skip: process.platform !== 'win32' && '리눅스에는 살필 길이 막히는 일이 없다' };
  test('멈췄는데 이 PC 에서 살필 길이 없으면, 덮어쓸 수 있다고 한 번 알리고 넘어간다', { ...WINDOWS, timeout: 180_000 }, async (t) => {
    // 곧바로 실패하는 powershell.exe 를 앞에 두고, csc.exe 를 찾는 폴더도 없는 곳으로 바꾼다
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '허브 가짜 '));
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -TypeDefinition 'public static class P { public static int Main() { return 1; } }' -OutputAssembly '${path.join(dir, 'powershell.exe')}' -OutputType ConsoleApplication`]);
    const key = (name) => Object.keys(process.env).find((item) => item.toLowerCase() === name) ?? name;
    const x = await start(t, { env: { [key('path')]: `${dir}${path.delimiter}${process.env[key('path')]}`, [key('windir')]: path.join(dir, '없음') } });
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
    x.put('hold');
    const id = await x.lab.ask('해 줘');
    await until(() => fs.existsSync(x.at('held')), '담당이 일하는 중');
    const lead = await x.lab.find(id, '화면');
    await x.lab.api(`/api/assignments/${lead.id}/stop`, {});
    await until(() => x.lab.db('SELECT ended_at FROM runs WHERE assignment_id = ?', lead.id)[0].ended_at, '멈춘 실행이 끝남', 60_000);
    assert.deepEqual(x.told('left-unsure').map((item) => item.issue_id), [id]);
    assert.match(x.told('left-unsure')[0].text, /덮어쓸 수 있습니다/);
    await x.lab.waitFor(id, '오너', 'reported', 60_000);
    await x.looked(); // 스스로 끝난 오너의 실행은 살피지 못했다. 있는지 모르므로 아무 말도 하지 않는다
    assert.deepEqual([x.told('left-unsure').length, x.told('left-running').length], [1, 0]);
  });
});
