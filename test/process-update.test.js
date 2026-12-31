// 설치 → 켜기 → 자동 업데이트 → 깨진 버전에서 되돌리기. 임시 저장소와 진짜 bat·git·서버로 한 바퀴 돈다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { sleep, until } from './lab.js';
import { OWNER } from './scripts.js';
import { makeInstall } from './update-lab.js';

const SCRIPT = `${OWNER}
import fs from 'node:fs';
export async function lead(api) {
  while (fs.existsSync(process.env.HUB_FAKE_SCRIPT + '.wait')) await new Promise((r) => setTimeout(r, 100));
  await api.tool('suggest_memory', { items: [{ kind: 'rule', text: '합계는 cartTotal 로만 구한다', where: ['src/cart.js: cartTotal'] }] });
  await api.tool('report', done('끝'));
}`;

test('빈 폴더에 설치하고, 새 버전으로 저절로 바뀌고, 깨진 버전은 되돌린다', { timeout: 170_000 }, async (t) => {
  const it = await makeInstall(t, { script: SCRIPT });
  it.publish('0.1.0', '처음');
  it.clone();
  assert.match((await it.bat('start.bat')).text, process.platform === 'win32' ? /setup\.bat 을 먼저 실행/ : /scripts\/linux\/setup\.sh 을 먼저 실행/);
  const setup = await it.bat('setup.bat');
  assert.match(setup.text, /✓ Node\.js[\s\S]*✓ git[\s\S]*Claude[\s\S]*Codex\(선택\)[\s\S]*✓ 베이스 저장소[\s\S]*설치했습니다/);
  assert.ok(fs.existsSync(it.data));
  const started = await it.bat('start.bat');
  assert.ok(started.text.includes(`허브 v0.1.0 · ${it.url}`), started.text);
  assert.match((await it.bat('start.bat')).text, /허브 v0\.1\.0/, '이미 켜져 있으면 그대로 연다');
  assert.match((await it.bat('setup.bat')).text, /허브가 켜져 있습니다/);
  assert.equal(await (await fetch(it.url)).text(), '<title>화면 0.1.0</title>');

  // 담당·기억·기록을 만든다
  await it.api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: 'off' });
  const { id: projectId } = await it.api('/api/projects', { name: '예제', path: it.project, consent: true });
  await it.api(`/api/projects/${projectId}/agents`, { name: '화면', area: '화면 영역', paths: ['src'] });
  const ask = async (text) => (await it.api('/api/issues', { projectId, text })).id;
  const owner = async (id) => (await it.api(`/api/issues/${id}`)).assignments.find((item) => item.role === 'owner').status;
  const first = await ask('합계를 봐 줘');
  await until(async () => await owner(first) === 'reported', '첫 요청');
  const [memory] = (await it.api(`/api/issues/${first}`)).memories;
  await it.api(`/api/issues/${first}/memories`, { save: [memory.id], drop: [] });
  const kept = async () => {
    const { projects, agents, roles, issues } = await it.api('/api/state');
    const { messages, assignments } = await it.api(`/api/issues/${first}`);
    return JSON.parse(JSON.stringify({ projects, agents, roles, issue: issues.find((item) => item.id === first), messages, assignments, profile: it.read('data/agents/예제/화면.md') }));
  };
  const before = await kept();
  assert.match(before.profile, /합계는 cartTotal 로만 구한다/);

  // 일이 도는 동안에는 기다린다
  fs.writeFileSync(path.join(it.root, 'script.mjs.wait'), '');
  const second = await ask('한 번 더');
  await until(async () => it.db("SELECT id FROM runs WHERE status = 'running'").length, '실행 중');
  const schema = (await it.health()).schema;
  it.publish('0.2.0', '구조를 바꿈', ({ edit }) => edit('server/store/schema.js', (text) => text.replace(/\];\s*$/, ", `ALTER TABLE projects ADD COLUMN color TEXT DEFAULT '파랑';`];\n")));
  const waiting = await it.api('/api/system/update', {});
  assert.deepEqual([waiting.state, waiting.tag], ['waiting', 'v0.2.0']);
  await sleep(2500);
  assert.equal((await it.health()).version, '0.1.0', '도는 일이 있으면 미룬다');
  fs.rmSync(path.join(it.root, 'script.mjs.wait'));
  await it.settled('v0.2.0', 'done');
  const now = await it.health();
  assert.deepEqual([now.version, now.schema], ['0.2.0', schema + 1]);
  assert.equal(it.git('describe', '--tags'), 'v0.2.0');
  assert.equal(it.git('status', '--porcelain'), '');
  assert.equal(await (await fetch(it.url)).text(), '<title>화면 0.2.0</title>');
  assert.equal(it.db('SELECT color FROM projects')[0].color, '파랑');
  assert.deepEqual(await kept(), before, '담당·기억·기록이 그대로다');
  assert.equal(await owner(second), 'reported', '기다리던 일은 끝까지 돌았다');
  const { update } = await it.api('/api/state');
  assert.deepEqual([update.state, update.news, update.notes, update.last.from], ['latest', true, '- 구조를 바꿈', '0.1.0']);
  await it.api('/api/system/update/seen', {});
  assert.equal((await it.api('/api/state')).update.news, false, '소식은 한 번만 보인다');
  assert.ok(!fs.existsSync(path.join(it.install, '.update')));
  const work = it.work();
  assert.deepEqual(work, ['설치', '빌드', '설치', '빌드']);
  assert.equal((await it.bat('start.bat')).code, 0);
  assert.deepEqual([it.work(), (await it.health()).pid], [work, now.pid], '업데이트가 준비한 것을 되풀이하지 않는다');

  // 깨진 버전: 서버가 켜지지 않는다. DB 구조까지 바꾼 뒤다
  it.publish('0.3.0', '깨짐', ({ edit }) => {
    edit('server/index.js', (text) => `throw new Error('일부러 깨뜨림');\n${text}`);
    edit('server/store/schema.js', (text) => text.replace(/\];\s*$/, ', `DROP TABLE memories;`];\n'));
  });
  const failed = await it.update('v0.3.0', 'failed');
  assert.equal(failed.step, '상태 확인');
  assert.match(failed.output, /일부러 깨뜨림/);
  assert.deepEqual([(await it.health()).version, (await it.health()).schema], ['0.2.0', schema + 1]);
  assert.equal(it.git('describe', '--tags'), 'v0.2.0');
  assert.equal(it.git('status', '--porcelain'), '');
  assert.deepEqual([it.read('node_modules/version'), it.read('web/dist/index.html')], ['0.2.0', '<title>화면 0.2.0</title>']);
  assert.deepEqual(await kept(), before);
  assert.equal(it.db('SELECT status FROM memories')[0].status, 'saved', '구조 변경이 지운 표도 돌아온다');
  assert.equal((await it.api('/api/system/update', {})).state, 'failed', '실패한 버전은 다시 하지 않는다');
  await sleep(1500);
  assert.equal(it.read('data/logs/update.log').match(/업데이트 v0\.2\.0 → v0\.3\.0/g).length, 1);

  assert.match((await it.bat('stop.bat')).text, /허브를 껐습니다/);
  assert.equal(await it.health(), null);
});
