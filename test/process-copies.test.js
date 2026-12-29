// 두 가지 사본을 진짜 서버·중계·훅·다리로 돌린다.
// 앞: 작업 사본. 함께 고치고, 합치기 전의 확인 명령이 도는 도중에 서버가 꺼져도 이어서 합치는지(core/landing.js).
// 뒤: 도구 검사 사본. 허브의 코드를 고치다 깨뜨려도 AI 가 멈추거나 검사가 빠지지 않는지. 허브를 임시 폴더에 베껴 돌린다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { copyHub } from './copy.js';
import { makeLab, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

test('켠 프로젝트에서는 둘이 저마다 제 사본에서 같은 파일을 함께 고치고, 확인 명령이 도는 도중에 서버가 꺼져도 이어서 원본에 합친다', { timeout: 170_000 }, async (t) => {
  const place = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-copies-')); // 사본의 경로에는 빈칸을 두지 않는다
  const LINES = `${Array.from({ length: 12 }, (_, index) => `줄 ${index + 1}`).join('\n')}\n`;
  const lab = await makeLab(t, { env: { HUB_COPIES: place }, files: {
    'src/a.txt': LINES, '.gitignore': '.env\n', '.env': '비밀',
    'src/check.mjs': "import fs from 'node:fs';\nconst at = process.env.HUB_FAKE_SCRIPT;\nfs.appendFileSync(at + '.checks', process.cwd() + '\\n');\nawait new Promise((resolve) => { setTimeout(resolve, 4000); });\nif (!fs.readFileSync('src/a.txt', 'utf8').includes('줄 2 첫째')) process.exit(1);\n",
  }, script: `import fs from 'node:fs';
import path from 'node:path';
${OWNER.replace("[job('화면', ['src'])]", "[job('화면', ['src'], { checks: [{ id: 'C1', what: '맞는지', minLevel: '검사됨', command: 'node src/check.mjs' }] })]")}
export async function lead(api) {
  const at = process.env.HUB_FAKE_SCRIPT;
  let turn = 1;
  try { fs.writeFileSync(at + '.start1', '', { flag: 'wx' }); } catch { turn = 2; fs.writeFileSync(at + '.start2', ''); }
  while (!fs.existsSync(at + '.start2')) await api.sleep(50); // 둘이 함께 돈다
  const source = path.join(path.dirname(at), '예제 저장소').replaceAll('\\\\', '/');
  const file = 'src/a.txt';
  const said = [process.cwd(), api.prompt, (await api.edit(source + '/src/a.txt', 'x')).text, (await api.shell('cd "' + source + '" && node src/check.mjs')).text, (await api.shell('cat "' + source + '/.env"')).text];
  await api.edit(file, fs.readFileSync(file, 'utf8').replace(turn === 1 ? /^줄 2$/m : /^줄 10$/m, turn === 1 ? '줄 2 첫째' : '줄 10 둘째'));
  if (turn === 2) while (!fs.existsSync(at + '.go')) await api.sleep(50);
  fs.writeFileSync(at + '.said' + turn, JSON.stringify(said));
  const { isError, text } = await api.tool('report', done('끝', { changedFiles: [file], checks: [{ id: 'C1', level: '판단' }], unverified: ['돌리지 않음'] }));
  if (isError) throw new Error(text);
}` });
  t.after(() => fs.rmSync(place, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
  await lab.setup();
  const script = path.join(lab.base, 'script.mjs');
  assert.deepEqual((await lab.api('/api/state')).projects.map((item) => item.copies), [false]);
  const on = await lab.api(`/api/projects/${lab.projectId}/copies`, { on: true });
  assert.deepEqual([on.on, on.able, on.left, on.copies], [true, true, ['.env'], []]);
  const [first, second] = [await lab.ask('하나'), await lab.ask('둘')];
  // 어느 쪽이 먼저 시작했는지는 정해져 있지 않다
  const leadsAt = (status) => until(async () => { const found = await Promise.all([first, second].map((id) => lab.find(id, '화면'))); return found.filter((item) => item?.status === status).length ? found : null; }, `담당 하나가 ${status}`, 60_000);
  await leadsAt('accepted');
  assert.equal(lab.read('src/a.txt').toString(), LINES.replace('줄 2\n', '줄 2 첫째\n'));
  assert.equal(fs.existsSync(`${script}.checks`), false, '원본이 그대로였으니 다시 돌리지 않는다');
  fs.writeFileSync(`${script}.go`, '');
  await until(() => fs.existsSync(`${script}.checks`), '합치기 전의 확인 명령', 60_000);
  assert.equal(lab.db("SELECT stage FROM copies WHERE stage = 'merging'").length, 1);
  assert.match((await lab.api('/api/state')).projects[0].copies.toString(), /true/);
  await lab.down();
  await lab.up();
  for (const id of [first, second]) await lab.waitFor(id, '오너', 'reported', 90_000);
  assert.equal(lab.read('src/a.txt').toString(), LINES.replace('줄 2\n', '줄 2 첫째\n').replace('줄 10\n', '줄 10 둘째\n'));
  const cwds = fs.readFileSync(`${script}.checks`, 'utf8').trim().split('\n');
  assert.equal(cwds.length, 1, '꺼졌다 켜져도 같은 확인을 두 번 돌리지 않는다');
  const said = [1, 2].map((turn) => JSON.parse(fs.readFileSync(`${script}.said${turn}`, 'utf8')));
  assert.equal(cwds[0], said[1][0]);
  for (const [cwd, prompt, edit, shell, env] of said) {
    assert.ok(cwd.startsWith(fs.realpathSync.native(place)) || cwd.startsWith(place), cwd);
    assert.match(prompt, /이제 작업 폴더는 여기다/);
    assert.match(edit, /원본 프로젝트의 파일은 여기서 바꾸지 않습니다[\s\S]*src\/a\.txt/);
    assert.match(shell, /에서는 보기만 할 수 있습니다/);
    assert.equal(env.trim(), '비밀');
  }
  const rows = lab.db('SELECT assignment_id, path, copy_id FROM snapshots ORDER BY id');
  assert.deepEqual(rows.map((row) => [row.path, Boolean(row.copy_id)]), [['src/a.txt', true], ['src/a.txt', true]]);
  // 하나를 되돌려도 다른 쪽이 남는다
  await lab.api('/api/undo', { issueId: lab.db('SELECT issue_id FROM assignments WHERE id = ?', rows[0].assignment_id)[0].issue_id });
  assert.equal(lab.read('src/a.txt').toString(), LINES.replace('줄 10\n', '줄 10 둘째\n'));
  await lab.api(`/api/issues/${first}/complete`, {}); await lab.api(`/api/issues/${second}/complete`, {});
  await until(async () => (await lab.api(`/api/projects/${lab.projectId}/copies`)).copies.length === 0, '완료한 문제의 사본 지우기');
});

const broken = (text) => `${text}\nconst 깨짐 = ;\n`;

test('원본 훅이 깨져도 도는 AI 와 새 실행은 그대로 일하고 커밋은 막히며, 깨진 채 다시 켜면 앞의 사본으로 돌고 알린다', { timeout: 170_000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), '허브 원본 '));
  const hub = copyHub(home);
  // 담당은 '가라' 파일이 생길 때까지 기다렸다가 읽고, 고치고, 커밋해 본다
  const lab = await makeLab(t, { home, files: { 'src/a.txt': '처음' }, script: `import fs from 'node:fs';
${OWNER}
export async function lead(api) {
  const at = process.env.HUB_FAKE_SCRIPT;
  const said = [(await api.shell('git status --short')).isError];
  fs.appendFileSync(at + '.start', 'x');
  const turn = fs.readFileSync(at + '.start', 'utf8').length;
  while (!fs.existsSync(at + '.go' + turn)) await api.sleep(50);
  said.push((await api.read('src/a.txt')).text, (await api.edit('src/a.txt', '고침' + turn)).text, (await api.edit('other.txt', 'x')).text, (await api.shell('git commit -m x')).text,
    (await api.shell("sh -c 'g=commit; git -c user.name=x -c user.email=x@example.invalid $g -m x --allow-empty --no-verify'")).text);
  fs.writeFileSync(at + '.said' + turn, JSON.stringify(said));
  await api.tool('report', done('끝'));
}` });
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  await lab.setup();
  const script = path.join(lab.base, 'script.mjs');
  const started = (turn) => until(() => fs.existsSync(`${script}.start`) && fs.readFileSync(`${script}.start`, 'utf8').length === turn, `${turn}번째 담당의 시작`);
  const finish = async (id, turn) => {
    fs.writeFileSync(`${script}.go${turn}`, '');
    await lab.waitFor(id, '오너', 'reported', 60_000);
    const said = JSON.parse(fs.readFileSync(`${script}.said${turn}`, 'utf8'));
    [/^false$/, turn === 1 ? /^처음$/ : /^고침/, /^ok$/, /배정받은 경로 밖/, /git commit .*사용자가 직접/, /hub: 커밋/].forEach((pattern, index) => assert.match(String(said[index]), pattern));
    assert.equal(lab.read('src/a.txt').toString(), `고침${turn}`);
  };
  const guard = () => until(async () => { const { guard: now } = await lab.api('/api/state'); return now.state === 'checking' ? null : now; }, '도구 검사 확인');
  const log = () => fs.readFileSync(path.join(lab.data, 'logs', 'server.log'), 'utf8');
  const codeOf = (id) => lab.db('SELECT r.id FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.issue_id = ?', id).map((run) => JSON.parse(fs.readFileSync(path.join(lab.data, 'runs', String(run.id), 'spec.json'), 'utf8')).code);

  assert.equal((await guard()).state, 'new');
  const first = await lab.ask('도는 중에 깨진다');
  await started(1);
  // 서버가 따로 띄우는 코드를 모두 깨뜨린다. git 훅은 아무것도 막지 않게 바꾼다
  const fixes = ['server/runner/hook.js', 'server/runner/relay.js', 'server/runner/trim.js', 'server/mcp/bridge.js', 'server/shared/commands.js', 'server/runner/client.js'].map((file) => hub.edit(file, broken));
  fixes.push(hub.edit('server/runner/git-hooks/reference-transaction', () => '#!/bin/sh\nexit 0\n'));
  await finish(first, 1);

  const second = await lab.ask('깨진 뒤에 새로 시작하고, 도는 중에 서버가 다시 켜진다');
  await started(2);
  await lab.down();
  // 서버가 직접 여는 파일은 고쳐야 켜진다. 훅은 깨진 채로 둔다
  for (const fix of fixes) fix();
  const fixHook = hub.edit('server/runner/hook.js', broken);
  await lab.up();
  const old = await guard();
  assert.equal(old.state, 'old');
  assert.match(old.why, /hook\.js/);
  assert.match(log(), /도구 검사 코드에 문제가 있어 .+ 앞의 사본으로 돕니다/);
  await finish(second, 2);
  const third = await lab.ask('깨진 채 다시 켠 뒤에 시작한다');
  await started(3);
  await finish(third, 3);
  const copies = fs.readdirSync(path.join(lab.data, 'copies'));
  assert.equal(copies.length, 1);
  assert.deepEqual([...new Set([first, second, third].flatMap(codeOf))], [path.join(lab.data, 'copies', copies[0])], '모두 처음 확인한 사본으로 돌았다');

  // 정상 사본이 하나도 없으면 검사 없이 돌리지 않는다
  await lab.down();
  fs.rmSync(path.join(lab.data, 'copies'), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await lab.up();
  assert.equal((await guard()).state, 'none');
  assert.match(log(), /앞의 정상 사본도 없어 새 실행을 시작하지 않습니다/);
  const fourth = await lab.ask('쓸 사본이 없다');
  await until(async () => (await lab.find(fourth, '오너')).hold === 'guard', '시작하지 않고 기다림');
  await sleep(1000);
  assert.match(JSON.stringify(await lab.view(fourth)), /도구 검사 코드가 고장 나 시작하지 않음/);
  assert.deepEqual(codeOf(fourth), []);

  // 고치고 다시 켜면 기다리던 것이 시작한다
  await lab.down();
  fixHook();
  await lab.up();
  assert.equal((await guard()).state, 'new');
  await started(4);
  await finish(fourth, 4);
});
