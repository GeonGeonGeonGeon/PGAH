// 진짜 서버와 중계를 띄워 일부러 끊어 본다. CLI 만 대본이라 토큰을 쓰지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

// 환경은 파일 하나(script.mjs.env)로 흉내 낸다. 적힌 까닭으로 멈추고, 비우면 돌아온 것이다
const LEAD = `${OWNER}
import fs from 'node:fs';
const read = (name) => { try { return fs.readFileSync(process.env.HUB_FAKE_SCRIPT + '.' + name, 'utf8'); } catch { return ''; } };
export async function lead(api) {
  fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.log', api.session + '\\n');
  if (!/이어서 하기/.test(api.prompt)) { api.say('시작'); await api.edit('src/a.txt', '반쯤'); }
  if (read('env')) api.crash('환경 탓', read('env'));
  if (read('slow')) { api.say('이어서'); await api.sleep(60000); }
  await api.tool('report', done('이어서 끝냄', { changedFiles: ['src/a.txt'] }));
}`;
const setup = async (t) => {
  const lab = await makeLab(t, { files: { 'src/a.txt': '원본' }, script: LEAD, config: { envProbeMs: 400, limitProbeMs: 1500 } });
  const file = (name) => path.join(lab.base, `script.mjs.${name}`);
  await lab.setup();
  return Object.assign(lab, { put: (name, text) => fs.writeFileSync(file(name), text), sessions: () => fs.readFileSync(file('log'), 'utf8').trim().split('\n') });
};

const SLOW = 120_000; // 다른 시험이 함께 돌아 PC 가 붐비면 단계 하나에 30초를 넘기기도 한다

// 서로 다른 서버와 폴더를 쓰므로 함께 돌린다
describe('일부러 끊어 보기', { concurrency: true }, () => {
test('인터넷·서비스·로그인이 차례로 끊기고 그 사이 서버를 껐다 켜도, 돌아오면 같은 대화로 끝낸다', { timeout: 400_000 }, async (t) => {
  const lab = await setup(t);
  lab.put('env', 'network');
  const id = await lab.ask('고쳐 줘');
  await lab.waitFor(id, '화면', 'waiting_limit', SLOW);
  assert.match((await lab.find(id, '화면')).line, /인터넷이 연결되면/);
  await until(() => lab.sessions().length >= 4, '세 번 넘게 시험함', SLOW);
  lab.put('env', 'login');
  await until(async () => (await lab.view(id)).todos.some((todo) => todo.kind === 'login'), '로그인이 필요하다고 알림', SLOW);
  await lab.down(); await lab.up();
  lab.put('env', 'service');
  await until(async () => (await lab.view(id)).messages.some((message) => /서비스가 붐비거나/.test(message.text)), '서비스를 기다림', SLOW);
  assert.equal(lab.db("SELECT count(*) AS n FROM assignments WHERE status = 'failed'")[0].n, 0);
  lab.put('env', '');
  await lab.waitFor(id, '오너', 'reported', SLOW);
  assert.equal(new Set(lab.sessions()).size, 1, '대화는 하나다');
  const runs = lab.db('SELECT started_at, ended_at FROM runs WHERE assignment_id = 2 ORDER BY id');
  assert.ok(runs.every((run, index) => !index || run.started_at >= runs[index - 1].ended_at), '겹쳐 돌지 않는다');
  assert.deepEqual((await lab.api(`/api/issues/${id}/changes`)).files.map((item) => item.path), ['src/a.txt']);
  assert.equal(lab.stderr, '');
});

test('서버가 꺼진 동안 한도로 끝나고 충전까지 됐으면, 켜자마자 이어서 끝낸다', { timeout: 400_000 }, async (t) => {
  // 서버가 꺼진 것을 본 뒤에 한도에 걸린다. 충전까지의 여유는 바쁜 PC 에서 중계가 끝난 시각을 적기까지보다 길어야 한다
  const lab = await makeLab(t, { script: `${OWNER}
import fs from 'node:fs';
export async function lead(api) {
  if (/이어서 하기/.test(api.prompt)) return void await api.tool('report', done('이어서 끝냄'));
  api.say('시작');
  while (!fs.existsSync(process.env.HUB_FAKE_SCRIPT + '.off')) await api.sleep(50);
  api.limit(Date.now() + 12000);
}`, config: { limitProbeMs: 3_600_000 } }); // 간격을 기다리면 시험이 끝나지 않는다
  await lab.setup();
  const id = await lab.ask('해 줘');
  const run = await until(() => lab.db("SELECT id FROM runs WHERE assignment_id = 2 AND progressed = 1 AND status = 'running'")[0], '담당이 일을 시작', SLOW);
  await lab.down();
  fs.writeFileSync(path.join(lab.base, 'script.mjs.off'), '');
  const file = (name) => path.join(lab.data, 'runs', String(run.id), name);
  await until(() => fs.existsSync(file('exit.json')), '서버 없이 끝남', SLOW);
  const { limit } = fs.readFileSync(file('out.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).findLast((event) => event.limit);
  t.diagnostic(`끝나고 ${limit.resetsAt - JSON.parse(fs.readFileSync(file('exit.json'), 'utf8')).at}ms 뒤 충전`);
  await sleep(Math.max(0, limit.resetsAt - Date.now()) + 100);
  await lab.up();
  await lab.waitFor(id, '오너', 'reported', SLOW);
  const runs = lab.db('SELECT outcome, session_id FROM runs WHERE assignment_id = 2 ORDER BY id');
  assert.deepEqual(runs.map((item) => item.outcome), ['limit', 'reported']);
  assert.equal(new Set(runs.map((item) => item.session_id)).size, 1);
});

test('PC 가 네 번 꺼져도 실패하지 않고 이어서 끝낸다', { timeout: 600_000 },async (t) => {
  const lab = await setup(t);
  lab.put('slow', '1');
  const id = await lab.ask('해 줘');
  let last = 0; // 켜진 직후에는 앞 실행이 아직 running 으로 남아 있으므로 새 실행만 기다린다
  for (let n = 1; n <= 4; n += 1) {
    const run = await until(() => lab.db("SELECT r.id FROM runs r WHERE r.assignment_id = 2 AND r.status = 'running' AND r.progressed = 1 AND r.id > ?", last)[0], `${n}번째 실행`, SLOW);
    last = run.id;
    const dir = path.join(lab.data, 'runs', String(run.id));
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    await lab.down();
    for (const pid of [state.relayPid, state.cliPid]) process.kill(pid);
    fs.writeFileSync(path.join(dir, 'alive'), String(Date.now() - 60_000));
    if (n === 4) lab.put('slow', '');
    await lab.up();
  }
  await lab.waitFor(id, '오너', 'reported', SLOW);
  assert.deepEqual(lab.db('SELECT outcome FROM runs WHERE assignment_id = 2 ORDER BY id').map((run) => run.outcome), ['lost', 'lost', 'lost', 'lost', 'reported']);
  assert.equal(new Set(lab.sessions()).size, 1);
});
});
