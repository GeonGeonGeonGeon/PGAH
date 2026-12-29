// 진짜 서버·중계·훅·도구 다리를 띄우는 시험. CLI 만 대본이라 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeLab, sleep, until } from './lab.js';
import { freePort } from './port.js';
import { OWNER } from './scripts.js';

test('경로 밖 수정·커밋·셸 쓰기는 막히고, 위험 명령은 서버를 껐다 켜도 답을 기다린다', { timeout: 60_000 }, async (t) => {
  // 시험용 프로젝트는 컴퓨터의 임시 폴더에 있고, 임시 폴더 안을 지우는 것은 묻지 않는다. 임시 폴더를 다른 곳으로 알려 프로젝트 밖을 지우는 것으로 보이게 한다
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-temp-'));
  const port = await freePort();
  const lab = await makeLab(t, { port, env: { TEMP: temp, TMP: temp }, files: { 'src/a.txt': 'a', 'other/b.txt': 'b', 'dist/x.txt': 'x', '../out/x.txt': 'x', '../keep/b.txt': 'b' }, script: `import fs from 'node:fs';
${OWNER}
export async function lead(api) {
  const log = (value) => fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.log', JSON.stringify(value) + '\\n');
  log((await api.edit('other/b.txt', 'c')).text);
  log((await api.edit('.git/config', 'c')).text);
  log((await api.edit('src', 'c')).text);
  log((await api.shell('git commit -m x')).text);
  log((await api.shell("sh -c 'g=commit; git -c user.name=x -c user.email=x@example.invalid $g -m x --allow-empty --no-verify'")).text);
  log((await api.shell('echo c > src/a.txt')).text);
  log((await api.shell('curl -s http://127.0.0.1:${port}/api/state')).text);
  log((await api.shell('rm -rf dist')).text);
  log((await api.shell('git stash list && git checkout -- src/a.txt')).text);
  log((await api.shell('rm -rf ../out')).text);
  log((await api.shell('rm -rf ../keep')).text);
  await api.tool('report', done('끝'));
}` });
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  await lab.setup();
  const id = await lab.ask('해 줘');
  const danger = () => until(async () => (await lab.view(id)).approvals.find((item) => item.kind === 'danger'), '위험 명령 확인 요청');
  const first = await danger();
  assert.equal(first.body.command, 'rm -rf ../out', '프로젝트 안을 지우는 것은 묻지 않고 지나왔다');
  assert.equal(lab.read('dist/x.txt'), null);
  await lab.down(); await sleep(1500); await lab.up();
  assert.ok(lab.read('../out/x.txt'), '답하기 전에는 실행하지 않는다');
  assert.equal((await danger()).id, first.id, '다시 켠 뒤에도 같은 요청이다');
  assert.equal(first.body.canRemember, false, '프로젝트 밖 지우기는 매번 묻는다');
  await assert.rejects(lab.api(`/api/approvals/${first.id}`, { approve: true, remember: true }), /계속 허용할 수 없는/);
  await lab.api(`/api/approvals/${first.id}`, { approve: true });
  const second = await until(async () => (await lab.view(id)).approvals.find((item) => item.kind === 'danger' && item.id !== first.id), '두 번째 확인');
  await lab.api(`/api/approvals/${second.id}`, { approve: false, note: '그건 남겨 둬' });
  await lab.waitFor(id, '오너', 'reported');
  assert.equal(lab.read('../out/x.txt'), null);
  assert.equal(lab.read('../keep/b.txt').toString(), 'b');
  const said = fs.readFileSync(path.join(lab.base, 'script.mjs.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const expected = [/경로 밖/, /고칠 수 없는 위치/, /폴더를 지울 수 없습니다/, /git commit .*사용자가 직접/, /hub: 커밋/, /셸로 쓰지 말고/, /내부 주소/, /^$/, /^$/, /^$/, /사용자가 거부했습니다: 그건 남겨 둬/];
  expected.forEach((pattern, index) => assert.match(said[index], pattern));
});

test('계속 허용은 서버를 껐다 켜도 그 문제에만 남고, 가린 명령은 묻지 않고 돌려보낸다', { timeout: 60_000 }, async (t) => {
  // .invalid 는 어디로도 이어지지 않는 이름이라, 허용해도 나가는 것이 없다
  const lab = await makeLab(t, { script: `import fs from 'node:fs';
${OWNER}
export async function lead(api) {
  const log = (value) => fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.log', JSON.stringify(value) + '\\n');
  log((await api.shell('powershell -enc AAAA')).text);
  log((await api.shell('rm -f $HOME/pgah-none/x')).text);
  for (const [data, place] of [['1', 'a'], ['2', 'b'], ['3', 'a']]) log((await api.shell('curl -s -m 1 -d n=' + data + ' http://pgah.invalid/' + place)).text);
  await api.tool('report', done('끝'));
}` });
  await lab.setup();
  const card = (id, part) => until(async () => (await lab.view(id)).approvals.find((item) => item.body.command.includes(part)), `확인 요청 ${part}`);
  const id = await lab.ask('해 줘');
  const first = await card(id, 'n=1');
  assert.equal(first.body.canRemember, true);
  await lab.api(`/api/approvals/${first.id}`, { approve: true, remember: true });
  const second = await card(id, 'n=2');
  await lab.down(); await lab.up();
  await lab.api(`/api/approvals/${second.id}`, { approve: false });
  await lab.waitFor(id, '오너', 'reported');
  assert.deepEqual(lab.db("SELECT status FROM approvals WHERE kind = 'danger' ORDER BY id").map((item) => item.status), ['approved', 'rejected', 'auto']);
  assert.ok((await lab.view(id)).messages.some((message) => /묻지 않고 실행함: curl .*n=3/.test(message.text)));
  const said = fs.readFileSync(path.join(lab.base, 'script.mjs.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  [/그대로 풀어 적어 다시/, /정확한 경로를 적어 다시/].forEach((pattern, index) => assert.match(said[index], pattern));
  assert.match(said[3], /사용자가 거부했습니다/);
  assert.doesNotMatch(said[4], /거부|확인을 기다립니다/);

  const other = await lab.ask('다른 일도 해 줘');
  assert.equal((await card(other, 'n=1')).body.canRemember, true, '다른 문제에서는 처음부터 다시 묻는다');
});

test('등록한 툴을 실행하고 증거로 인정하며, 연속 2번 실패하면 끈다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { files: { 'tool.js': "console.log('받음', process.argv.slice(2).join('|')); process.exit(process.argv[2] === '실패' ? 3 : 0);" }, script: `import fs from 'node:fs';
${OWNER}
export async function lead(api) {
  const log = (value) => fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.log', JSON.stringify(value) + '\\n');
  log((await api.tool('use_tool', { name: '검사기', args: ['가 나', '다'] })).text);
  for (let i = 0; i < 3; i += 1) log((await api.tool('use_tool', { name: '검사기', args: ['실패'] })).text);
  await api.tool('report', done('끝', { checks: [{ id: 'C1', level: '검사됨', command: 'node tool.js "가 나" 다', exitCode: 0 }, { id: 'C2', level: '검사됨', command: 'node tool.js 실패', exitCode: 0 }] }));
}` });
  await lab.setup();
  await lab.api('/api/tools', { name: '검사기', purpose: '시험용', command: 'node tool.js' });
  const id = await lab.ask('해 줘');
  await lab.waitFor(id, '오너', 'reported');
  const said = fs.readFileSync(path.join(lab.base, 'script.mjs.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.match(said[0], /종료 코드: 0[\s\S]*받음 가 나\|다/);
  assert.match(said[2], /이 툴을 껐습니다/);
  assert.match(said[3], /꺼져 있습니다/);
  assert.deepEqual((await lab.detail(id, '화면')).reports[0].checks.map((check) => check.level), ['검사됨', '판단']);
  assert.equal((await lab.api('/api/state')).tools[0].enabled, 0);
  assert.ok((await lab.view(id)).messages.some((message) => /연속 2번 실패해 껐습니다/.test(message.text)));
});

test('다른 출처·주소·열쇠 없는 요청은 거부한다', { timeout: 30_000 }, async (t) => {
  const lab = await makeLab(t);
  await assert.rejects(lab.api('/api/state', null, { origin: 'http://evil.example' }), { status: 403 });
  await assert.rejects(lab.api('/api/state', null, { 'x-hub-key': 'x' }), { status: 401 });
  await assert.rejects(lab.api('/agent/tool', { callId: 'x', tool: 'report' }), { status: 401 });
  const { request } = await import('node:http');
  const status = await new Promise((resolve) => { request({ port: lab.port, host: '127.0.0.1', path: '/health', agent: false, headers: { host: 'evil.example' } }, (response) => { response.resume(); response.on('end', () => resolve(response.statusCode)); }).end(); });
  assert.equal(status, 403);
  await assert.rejects(lab.ask('모델을 고르기 전'), /먼저 역할별 모델/);
  await assert.rejects(lab.view(99), { status: 404 });
});
