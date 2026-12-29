// 같은 담당의 배정 여럿이 함께 도는 중에 하나는 실패하고, 하나는 멈추고, 서버까지 꺼지는 경우.
// 진짜 서버·중계·훅·도구 다리를 띄운다. CLI 만 대본이라 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, sleep, until } from './lab.js';

// 대본의 CLI 는 대화마다 처음 받은 목표를 파일에 적어 두고, 이어진 턴에서는 그것만 보고 일한다. 대화가 섞이면 엉뚱한 파일을 고친다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const log = (value) => fs.appendFileSync(path.join(base, 'log.jsonl'), JSON.stringify(value) + '\\n');
const job = (at) => ({ to: '화면', goal: at + ' 를 고친다', rules: ['R1'], paths: [at], readOnly: false, checks: [] });
export async function owner(api) {
  const reports = [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
  for (const id of reports) await api.tool('accept', { id });
  if (/src\\/b 끝/.test(api.prompt)) return void await api.tool('report', { result: 'partial', summary: '일부만 끝났습니다', commitMessage: '시험' });
  if (reports.length || /\\[(실패|취소) #/.test(api.prompt)) return;
  await api.tool('save_issue', { title: '동시', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
  await api.tool('delegate', { assignments: ['src/a', 'src/b', 'src/c', 'src/d'].map(job) });
}
export async function lead(api) {
  const memory = path.join(base, 'talk-' + api.session);
  const told = [...new Set([...api.prompt.matchAll(/목표: (src\\/[a-d]) 를 고친다/g)].map((m) => m[1]))];
  const again = fs.existsSync(memory);
  const mine = again ? fs.readFileSync(memory, 'utf8') : told[0];
  if (!again) fs.writeFileSync(memory, String(mine));
  log({ mine, told, again, session: api.session });
  api.say(mine + ' 시작');
  await api.edit(mine + '/x.txt', mine);
  if (mine === 'src/a') api.crash('늘 죽는다');
  if (mine === 'src/c') await api.sleep(60000);
  if (mine === 'src/d' && !again) api.crash('한 번만 죽는다');
  if (mine === 'src/b') while (!fs.existsSync(path.join(base, 'go'))) await api.sleep(50);
  await api.tool('report', { result: 'done', summary: mine + ' 끝', changedFiles: [mine + '/x.txt'], checks: [], unverified: [] });
}`;

test('같은 담당의 배정이 실패하고 멈추고 서버가 꺼져도 다른 배정과 대화가 섞이지 않는다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { script: SCRIPT });
  await lab.setup();
  const id = await lab.ask('넷 다 해 줘');
  const jobs = () => lab.db("SELECT id, status, paths_json FROM assignments WHERE role = 'lead' ORDER BY id");
  const status = (at) => jobs().find((item) => item.paths[0] === at)?.status;
  await until(() => jobs().length === 4, '배정 넷');
  const [a, b, c, d] = jobs().map((item) => item.id);
  await until(() => lab.read('src/b/x.txt') && lab.read('src/c/x.txt'), '둘이 함께 돈다');

  await lab.api(`/api/assignments/${c}/stop`, {});
  await until(() => status('src/a') === 'failed', '하나는 거듭 죽어 실패');
  await until(() => status('src/d') === 'accepted', '한 번 죽은 것은 이어서 끝냄');
  assert.equal(status('src/c'), 'cancelled');
  assert.equal(status('src/b'), 'running', '남은 하나는 그대로 돈다');

  // 서버가 꺼진 동안 남은 하나가 보고까지 간다
  await lab.down();
  fs.writeFileSync(path.join(lab.base, 'go'), '');
  const [{ id: runId }] = lab.db('SELECT id FROM runs WHERE assignment_id = ?', b);
  await until(() => fs.readFileSync(path.join(lab.data, 'runs', String(runId), 'out.jsonl'), 'utf8').includes('mcp__hub__report'), '서버 없이 보고까지 감');
  await sleep(300);
  await lab.up();
  await lab.waitFor(id, '오너', 'reported');

  const runs = lab.db("SELECT r.assignment_id AS who, count(*) AS turns, count(DISTINCT r.session_id) AS talks, min(r.session_id) AS talk FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.role = 'lead' GROUP BY r.assignment_id ORDER BY r.assignment_id");
  assert.deepEqual(runs.map((run) => run.talks), [1, 1, 1, 1], '배정마다 대화 하나');
  assert.equal(new Set(runs.map((run) => run.talk)).size, 4, '대화를 나눠 쓰지 않는다');
  assert.equal(runs.find((run) => run.who === b).turns, 1, '서버가 꺼졌다고 다시 돌리지 않는다');
  assert.equal(runs.find((run) => run.who === d).turns, 2);
  const said = fs.readFileSync(path.join(lab.base, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  for (const turn of said) assert.ok(turn.told.every((at) => at === turn.mine), `다른 배정의 목표가 섞임: ${JSON.stringify(turn)}`);
  for (const at of ['a', 'b', 'c', 'd']) assert.equal(lab.read(`src/${at}/x.txt`)?.toString(), `src/${at}`);
  assert.deepEqual((await lab.api(`/api/issues/${id}/changes`)).files.map((file) => [file.path, file.by.map((by) => by.id)]), [['src/a/x.txt', [a]], ['src/b/x.txt', [b]], ['src/c/x.txt', [c]], ['src/d/x.txt', [d]]]);
  assert.equal(lab.db('SELECT count(*) AS n FROM reports WHERE assignment_id = ?', b)[0].n, 1, '보고는 한 번만 도착한다');
  assert.equal(lab.stderr, '');
});
