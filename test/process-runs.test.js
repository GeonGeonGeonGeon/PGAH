// 진짜 서버·중계·훅·도구 다리를 띄우는 시험. CLI 만 대본이라 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

test('실행 도중 서버를 껐다 켜도 이어지고, 보고는 한 번만 도착한다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { port: 4510, files: { 'src/a.js': 'a\n' }, script: `${OWNER}
export async function lead(api) {
  api.say('시작');
  for (let i = 0; i < 20; i += 1) { await api.shell('echo ' + i); if (i === 5) await api.sleep(500); }
  await api.edit('src/a.js', 'b\\n');
  await api.tool('report', done('고침', { changedFiles: ['src/a.js'] }));
}` });
  await lab.setup();
  const id = await lab.ask('고쳐 줘');
  await until(() => lab.db("SELECT count(*) AS n FROM events WHERE command LIKE 'echo%' AND kind = 'tool'")[0].n >= 3, '담당이 일을 시작');
  await lab.down();
  const before = lab.db("SELECT count(*) AS n FROM events WHERE kind = 'tool'")[0].n;
  // 서버가 없는 동안 담당은 끝까지 가서 보고를 붙들고 기다린다
  const out = path.join(lab.data, 'runs', '2', 'out.jsonl');
  await until(() => fs.readFileSync(out, 'utf8').includes('mcp__hub__report'), '서버 없이 보고까지 감');
  await sleep(500);
  assert.ok(!fs.existsSync(path.join(lab.data, 'runs', '2', 'exit.json')));
  await lab.up();
  const lead = await lab.waitFor(id, '화면', 'accepted');
  await lab.waitFor(id, '오너', 'reported');
  assert.ok(before < 20);
  assert.equal((await lab.api(`/api/assignments/${lead.id}`)).reports[0].files.changed.join(), 'src/a.js');
  assert.deepEqual(lab.db("SELECT command, count(*) AS n FROM events WHERE kind = 'tool' AND command LIKE 'echo%' GROUP BY command").map((row) => row.n), Array(20).fill(1), '기록이 빠지거나 겹치지 않는다');
  assert.equal(lab.db('SELECT count(*) AS n FROM reports')[0].n, 2);
  assert.equal(lab.db("SELECT count(*) AS n FROM calls WHERE tool = 'report'")[0].n, 2);
  assert.equal(lab.stderr, '');
});

test('가짜 한도에 걸린 배정 3개가 충전 뒤 저절로 이어져 끝난다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { port: 4511, script: `import fs from 'node:fs';
const job = (to) => ({ to, goal: to, rules: ['R1'], paths: [to], readOnly: false, checks: [] });
export async function owner(api) {
  const reports = [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
  if (reports.length) { for (const id of reports) await api.tool('accept', { id }); return void await api.tool('report', { result: 'done', summary: '셋 다 끝' }); }
  await api.tool('save_issue', { title: '한도', level: 'L3', levelReason: '여럿', rules: [{ kind: 'must', text: 'x' }] });
  await api.tool('propose_plan', { level: 'L3', reason: '여럿', text: '계획', assignments: ['가', '나', '다'].map(job) });
}
export async function lead(api) {
  if (!/충전됐다/.test(api.prompt)) { api.say('하다가'); const file = process.env.HUB_FAKE_SCRIPT + '.reset'; if (!fs.existsSync(file)) fs.writeFileSync(file, String(Date.now() + 3000)); await api.sleep(200); api.limit(Number(fs.readFileSync(file, 'utf8'))); }
  fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.log', Date.now() + ' ' + api.session + '\\n');
  await api.tool('report', { result: 'done', summary: '이어서 끝냄', changedFiles: [], checks: [], unverified: [] });
}` });
  await lab.setup({ 가: ['가'], 나: ['나'], 다: ['다'] });
  const id = await lab.ask('셋이 해 줘');
  const approval = await until(async () => (await lab.view(id)).approvals[0], '계획 승인 요청');
  await lab.waitFor(id, '오너', 'waiting_answer');
  await lab.api(`/api/approvals/${approval.id}`, { approve: true });
  for (const name of ['가', '나', '다']) await lab.waitFor(id, name, 'waiting_limit');
  assert.ok((await lab.find(id, '가')).resetsAt > Date.now());
  await lab.waitFor(id, '오너', 'reported');
  const resumed = fs.readFileSync(path.join(lab.base, 'script.mjs.log'), 'utf8').trim().split('\n').map((line) => line.split(' '));
  assert.equal(resumed.length, 3);
  const sessions = lab.db("SELECT assignment_id, count(*) AS n, count(DISTINCT session_id) AS s FROM runs WHERE assignment_id > 1 GROUP BY assignment_id");
  assert.deepEqual(sessions.map((row) => [row.n, row.s]), Array(3).fill([2, 1]), '배정마다 두 번 돌고 대화는 하나다');
});
