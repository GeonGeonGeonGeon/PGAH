// 총 진행시간을 진짜 서버에서 본다: 겹쳐 도는 실행, 중단, 실패와 다시 시도, 답과 한도 기다림, 완료 뒤에 이어 말하기, 서버 껐다 켜기.
// 기대하는 값은 runs 표에서 따로 셈한다(spent.js 와 다른 방법). CLI 만 대본이라 토큰을 쓰지 않는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { makeLab, sleep, until } from './lab.js';

// 담당과 작업자는 요청에 적힌 낱말대로 움직이고, base 의 go 파일이 생길 때까지 일한다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const go = async (api, name = 'go') => { while (!fs.existsSync(path.join(base, name))) await api.sleep(50); };
const job = (to, at, goal) => ({ to, goal, rules: ['R1'], paths: [at], readOnly: false, checks: [] });
const done = (summary) => ({ result: 'done', summary, changedFiles: [], checks: [], unverified: [] });
const ids = (api) => [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
export async function owner(api) {
  const reports = ids(api);
  for (const id of reports) await api.tool('accept', { id });
  const word = /\\[사용자 · M\\d+\\]\\n(겹침|실패|질문|한도|꺼짐)/.exec(api.prompt)?.[1];
  if (word && !reports.length && !/\\[(취소|실패) #/.test(api.prompt)) {
    await api.tool('save_issue', { title: word, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '한다' }] });
    return void await api.tool('delegate', { assignments: [job('화면', 'src/' + word, word)] });
  }
  await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' });
}
export async function lead(api) {
  const word = /목표: (\\S+)/.exec(api.prompt)?.[1];
  if (ids(api).length || /\\[취소 #/.test(api.prompt)) {
    for (const id of ids(api)) await api.tool('accept', { id });
    return void await api.tool('report', done('모음'));
  }
  if (word === '겹침') { await api.tool('delegate', { assignments: [job('가', 'src/겹침/a', '짧게'), job('나', 'src/겹침/b', '길게')] }); return void await api.sleep(700); }
  if (word === '실패') api.crash('일부러 멈춤', 'fatal');
  if (word === '질문') return void await api.tool('ask_up', { questions: [{ text: '무엇?', why: '애매', options: ['가', '나'] }] });
  if (word === '한도') { api.say('하다가'); await api.sleep(300); api.limit(Date.now() + 9000); } // 바쁜 PC 에서도 기다리는 동안을 두 번 볼 만큼 길게
  // 서버가 꺼진 동안 끝나야 하므로 보고하지 않는다. 다시 켜진 서버가 한 번 더 깨운다
  if (word === '꺼짐') { api.say('일함'); return void await go(api); }
  await api.sleep(300);
  await api.tool('report', done('끝'));
}
export async function worker(api) {
  if (/목표: 짧게/.test(api.prompt)) { await api.sleep(600); return void await api.tool('report', done('끝')); }
  api.say('일함'); await go(api);
  await api.tool('report', done('끝'));
}`;

// 1ms 씩이 아니라 경계마다 나눠, 하나라도 도는 조각의 길이를 더한다
function covered(runs, now) {
  const edges = [...new Set([now, ...runs.flatMap((run) => [run.started_at, run.ended_at ?? now])])].sort((a, b) => a - b);
  return edges.slice(1).reduce((sum, to, index) => (runs.some((run) => run.started_at <= edges[index] && (run.ended_at ?? now) >= to) ? sum + to - edges[index] : sum), 0);
}

// 화면이 읽는 모든 자리의 값이 표에서 셈한 것과 같은지 본다. 읽는 사이에 실행이 바뀌면 다시 읽는다
async function look(lab, id) {
  const read = () => lab.db('SELECT assignment_id, started_at, ended_at FROM runs WHERE issue_id = ? ORDER BY id', id);
  for (;;) {
    const runs = read();
    const [view, state, list] = await Promise.all([lab.view(id), lab.api('/api/state'), lab.api('/api/issues?offset=0')]);
    const details = await Promise.all(view.assignments.map((item) => lab.api(`/api/assignments/${item.id}`)));
    if (JSON.stringify(runs) !== JSON.stringify(read())) continue;
    const now = Date.now();
    const same = (spent, own, what) => {
      assert.equal(spent.ms + (spent.since === null ? 0 : now - spent.since), covered(own, now), what);
      assert.equal(spent.since !== null, own.some((run) => run.ended_at === null), `${what}: 도는 중인지`);
    };
    const below = (at) => [at, ...view.assignments.filter((item) => item.parentId === at).flatMap((item) => below(item.id))];
    same(view.issue.spent, runs, '문제');
    assert.deepEqual(list.items.find((item) => item.id === id).spent, view.issue.spent, '최근 작업');
    if (view.issue.status === 'open') assert.deepEqual(state.issues.find((item) => item.id === id).spent, view.issue.spent, '상태');
    for (const [index, item] of view.assignments.entries()) {
      same(item.spent, runs.filter((run) => below(item.id).includes(run.assignment_id)), item.name);
      assert.deepEqual(details[index].spent, item.spent, `${item.name} 자세히`);
    }
    return { runs, spent: view.issue.spent, of: (name) => view.assignments.find((item) => item.name === name).spent };
  }
}
const start = async (t, word) => {
  const lab = await makeLab(t, { script: SCRIPT });
  await lab.setup();
  return { lab, id: await lab.ask(word), go: () => fs.writeFileSync(path.join(lab.base, 'go'), '') };
};
const ended = (lab, id) => until(() => lab.db('SELECT id FROM runs WHERE issue_id = ? AND ended_at IS NULL', id).length === 0, '모든 실행이 끝남');
// 기다리는 동안에는 늘지 않는다
async function still(lab, id, what) {
  const before = (await look(lab, id)).spent;
  assert.equal(before.since, null, what);
  await sleep(1200);
  assert.deepEqual((await look(lab, id)).spent, before, what);
  return before;
}

describe('총 진행시간 · 진짜 서버', { concurrency: 3 }, () => {
  test('겹쳐 도는 동안과 하나를 멈춘 뒤, 완료하고 다시 말한 뒤에도 맞다', { timeout: 90_000 }, async (t) => {
    const { lab, id } = await start(t, '겹침');
    await lab.waitFor(id, '나', 'running');
    await until(() => lab.db('SELECT id FROM runs WHERE issue_id = ? AND ended_at IS NULL', id).length >= 2, '둘 이상이 함께 돈다');
    await look(lab, id);
    await lab.waitFor(id, '가', ['reported', 'accepted']);
    const running = await look(lab, id);
    assert.notEqual(running.of('화면').since, null, '담당은 작업자가 도는 동안 늘어난다');
    assert.equal(running.of('가').since, null);
    // 바뀐 것이 없으면 시간이 흘러도 같은 자료다
    await sleep(700);
    assert.deepEqual((await look(lab, id)).spent, running.spent);
    await lab.api(`/api/assignments/${(await lab.find(id, '나')).id}/stop`, {});
    await lab.waitFor(id, '오너', 'reported', 40_000);
    await ended(lab, id);
    await lab.api(`/api/issues/${id}/complete`, {});
    const closed = await still(lab, id, '완료한 뒤');
    await lab.api(`/api/issues/${id}/messages`, { text: '하나 더' });
    await until(() => lab.db("SELECT id FROM runs WHERE issue_id = ? AND outcome = 'reported'", id).length >= 2, '다시 돌고 끝남');
    await until(async () => (await lab.find(id, '오너')).status === 'reported', '다시 보고함');
    await ended(lab, id);
    assert.ok((await look(lab, id)).spent.ms > closed.ms, '앞의 시간에 이어 더한다');
  });

  test('실패와 다시 시도 사이는 세지 않는다', { timeout: 90_000 }, async (t) => {
    const { lab, id } = await start(t, '실패');
    const failed = await lab.waitFor(id, '화면', 'failed');
    await lab.waitFor(id, '오너', ['reported', 'waiting_answer']);
    await ended(lab, id);
    const before = await still(lab, id, '실패한 뒤');
    await lab.api(`/api/assignments/${failed.id}/retry`, {});
    await until(() => lab.db('SELECT id FROM runs WHERE assignment_id = ? AND ended_at IS NOT NULL', failed.id).length === 2, '다시 돌고 끝남');
    await ended(lab, id);
    const after = await look(lab, id);
    assert.ok(after.spent.ms > before.ms);
  });

  test('답과 한도 충전을 기다린 시간은 세지 않는다', { timeout: 90_000 }, async (t) => {
    const { lab, id } = await start(t, '질문');
    await lab.waitFor(id, '화면', 'waiting_answer');
    await until(async () => { const owner = await lab.find(id, '오너'); return owner.status !== 'running' && owner.status !== 'queued'; }, '오너도 멈춤');
    await ended(lab, id);
    await still(lab, id, '답을 기다림');

    const other = await lab.ask('한도');
    await lab.waitFor(other, '화면', 'waiting_limit');
    await ended(lab, other);
    await still(lab, other, '충전을 기다림');
    await until(() => lab.db("SELECT r.id FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.issue_id = ? AND a.role = 'lead'", other).length >= 2, '충전 뒤 이어 감');
    await look(lab, other);
  });

  test('서버가 꺼졌다 켜져도 도는 실행은 이어서 세고, 그사이 끝난 실행은 끝난 때까지만 센다', { timeout: 90_000 }, async (t) => {
    const { lab, id, go } = await start(t, '꺼짐');
    const run = await until(() => lab.db("SELECT r.* FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.role = 'lead' AND r.status = 'running'")[0], '담당이 일함');
    const before = await look(lab, id);
    await lab.down();
    await sleep(1000);
    await lab.up();
    assert.equal((await look(lab, id)).of('화면').since, before.of('화면').since, '도는 채로 껐다 켬');
    await lab.down();
    go();
    const file = path.join(lab.data, 'runs', String(run.id), 'exit.json');
    await until(() => fs.existsSync(file), '서버 없이 끝남');
    await sleep(2000);
    await lab.up();
    await lab.waitFor(id, '오너', 'reported');
    await ended(lab, id);
    const { runs } = await look(lab, id);
    assert.equal(runs.find((item) => item.started_at === run.started_at).ended_at, JSON.parse(fs.readFileSync(file, 'utf8')).at);
  });
});
