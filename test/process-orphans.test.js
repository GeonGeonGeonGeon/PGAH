// 다른 문제에서 시켜 멈춘 소식이 그 문제의 오너에게 한 번만 가는지 진짜 서버와 프로세스로 본다. CLI 만 대본이라 토큰을 쓰지 않는다.
// 담당이 이미 실패해 작업자만 돌 때가 가장 까다롭다. 소식을 읽을 담당이 없어 허브가 오너에게 따로 알린다(control.js 의 announceOrphans)
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, nodesWith, sleep, until } from './lab.js';

const WAIT = 60_000;
const why = '급한 일이 먼저';

// '실패' 로 시작하는 요청의 담당은 작업자 둘이 일하기 시작한 뒤에 죽는다. '도는' 이면 담당도 살아서 기다린다. 오너가 받은 글은 모두 적어 둔다
const script = (mark) => `
import fs from 'node:fs';
const beside = (name) => process.env.HUB_FAKE_SCRIPT + '.' + name;
const job = (to, goal, place) => ({ to, goal, rules: ['R1'], paths: [place], readOnly: false, checks: [] });
const done = (summary) => ({ result: 'done', summary, changedFiles: [], checks: [], unverified: [] });
export async function owner(api) {
  const issue = /문제 카드 #(\\d+)/.exec(api.prompt)[1];
  fs.appendFileSync(beside('told'), JSON.stringify({ issue: Number(issue), prompt: api.prompt }) + '\\n');
  const [, word, said] = /\\[사용자 · (M\\d+)\\]\\n([^\\n]*)/.exec(api.prompt) ?? [];
  const reports = [...api.prompt.matchAll(/^\\[보고 #(\\d+)/gm)].map((m) => Number(m[1]));
  for (const id of reports) await api.tool('accept', { id });
  const target = Number(/^배정 (\\d+)번을 멈춰/.exec(said ?? '')?.[1]);
  if (target) await api.tool('stop_assignment', { id: target, why: '${why}', message: word });
  if (/^(실패|도는)/.test(said ?? '')) {
    await api.tool('save_issue', { title: said, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    return void await api.tool('delegate', { assignments: [job('화면', said, 'src/' + issue)] });
  }
  if (/^다시 해/.test(said ?? '')) return void await api.tool('rerun_assignment', { id: Number(said.split(' ')[2]), why: '사용자가 말함' });
  await api.tool('report', { result: 'done', summary: '끝났습니다', commitMessage: '시험' });
}
export async function lead(api) {
  const [, goal, place] = /목표: ([^\\n]*)[^]*고칠 수 있는 경로: (\\S+)/.exec(api.prompt) ?? [];
  if (!goal) return void await api.tool('report', done('이어서 끝냄'));
  await api.tool('delegate', { assignments: ['가', '나'].map((name) => job('일꾼' + name, goal, place + '/' + name)) });
  if (!goal.startsWith('실패')) return;
  while (!['가', '나'].every((name) => fs.existsSync(beside(place.replace('/', '-') + name)))) await api.sleep(50);
  api.crash('죽음', 'fatal');
}
export async function worker(api) {
  const place = /고칠 수 있는 경로: (\\S+)/.exec(api.prompt)[1];
  await api.edit(place + '/a.txt', '고침');
  fs.writeFileSync(beside(place.replace('/', '-').replace('/', '')), '');
  await api.shell('node -e "setTimeout(()=>{},${mark})"');
}`;

async function setup(t) {
  const mark = String(5_200_000 + Math.floor(Math.random() * 800_000));
  const lab = await makeLab(t, { files: { 'src/a.txt': '원본' }, script: script(mark) });
  t.after(async () => { for (const pid of await nodesWith(mark)) process.kill(pid); });
  await lab.setup();
  const jobs = (id, role) => lab.db('SELECT * FROM assignments WHERE issue_id = ? AND role = ? ORDER BY id', id, role);
  // 두 작업자가 긴 명령을 돌리고, 담당은 요청한 대로 실패했거나 기다린다
  const begin = async (text) => {
    const id = await lab.ask(text);
    for (const name of ['일꾼가', '일꾼나']) await until(async () => (await lab.find(id, name))?.line?.includes(mark), `${text} ${name}: 긴 명령을 돌림`, WAIT);
    await lab.waitFor(id, '화면', text.startsWith('실패') ? 'failed' : 'waiting_children', WAIT);
    await lab.waitFor(id, '오너', text.startsWith('실패') ? 'reported' : 'waiting_children', WAIT);
    return { id, lead: jobs(id, 'lead')[0].id, workers: jobs(id, 'worker').map((item) => item.id) };
  };
  const told = (id) => fs.readFileSync(path.join(lab.base, 'script.mjs.told'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((item) => item.issue === id).map((item) => item.prompt);
  const news = (id) => lab.db("SELECT i.* FROM inbox i JOIN assignments a ON a.id = i.assignment_id WHERE a.issue_id = ? AND a.role = 'owner' AND i.kind IN ('cancelled', 'stopped', 'outside')", id);
  const lines = async (id) => (await lab.view(id)).messages.filter((item) => item.kind === 'order').map((item) => item.text);
  const live = (ids) => lab.db("SELECT assignment_id AS id FROM runs WHERE status IN ('starting', 'running')").filter((run) => ids.includes(run.id)).length;
  return { lab, mark, jobs, begin, told, news, lines, live };
}
// 소식 하나가 오너의 턴 하나로 전해졌고, 시간이 지나도 또 오지 않는다
async function once({ lab, told, news, live }, { id, lead, workers }, pattern) {
  await until(() => told(id).some((prompt) => pattern.test(prompt)), '오너가 소식을 받음', WAIT);
  const { ended } = lab.db(`SELECT max(ended_at) AS ended FROM runs WHERE assignment_id IN (${workers.join()})`)[0];
  await lab.waitFor(id, '오너', 'reported', WAIT);
  await sleep(2500);
  assert.equal(live(workers), 0);
  const [item, ...more] = news(id);
  assert.deepEqual([item.kind, item.body.id, more.length], ['cancelled', lead, 0]);
  assert.ok(item.created_at >= ended, '작업자가 모두 꺼진 뒤에 알린다');
  const heard = told(id).filter((prompt) => pattern.test(prompt));
  assert.equal(heard.length, 1);
  return heard[0];
}
const orphaned = (lead) => new RegExp(`이미 실패한 배정 #${lead} `);
function whole(prompt, { id, workers }, mine) {
  for (const worker of workers) assert.ok(prompt.includes(`#${worker} `), `작업자 #${worker}`);
  for (const name of ['가', '나']) assert.ok(prompt.includes(`src/${id}/${name}/a.txt`), `고친 파일 ${name}`);
  assert.match(prompt, new RegExp(`문제 #${mine} `));
  assert.ok(prompt.includes(why));
}

describe('다른 문제에서 멈춘 소식 · 진짜 서버', { concurrency: 3 }, () => {
  test('담당이 이미 실패하고 작업자 둘만 돌 때 담당 번호로 멈추면, 모두 꺼진 뒤 한 번 알리고 사용자가 말하면 이어진다', { timeout: 200_000 }, async (t) => {
    const all = await setup(t);
    const { lab } = all;
    const theirs = await all.begin('실패 하나');
    const mine = await lab.ask(`배정 ${theirs.lead}번을 멈춰`);
    whole(await once(all, theirs, orphaned(theirs.lead)), theirs, mine);
    assert.deepEqual(await nodesWith(all.mark), []);
    for (const id of [mine, theirs.id]) { const texts = await all.lines(id); assert.equal(texts.length, 1); assert.match(texts[0], /^사용자의 지시로 .*멈췄습니다.*까닭: 급한 일이 먼저/); }
    await lab.api(`/api/issues/${theirs.id}/messages`, { text: `다시 해 ${theirs.lead}` });
    await lab.waitFor(theirs.id, '화면', 'accepted', WAIT);
    await lab.waitFor(theirs.id, '오너', 'reported', WAIT);
    assert.equal(all.news(theirs.id).length, 1);
  });

  test('작업자가 꺼지는 중에 허브가 꺼졌다 켜져도 한 번 알리고, 또 껐다 켜도 다시 알리지 않는다', { timeout: 200_000 }, async (t) => {
    const all = await setup(t);
    const { lab } = all;
    const theirs = await all.begin('실패 둘');
    const mine = await lab.ask(`배정 ${theirs.lead}번을 멈춰`);
    await until(() => all.jobs(theirs.id, 'worker').every((item) => item.status === 'cancelled'), '작업자를 멈춤', WAIT);
    await lab.down();
    assert.ok(all.live(theirs.workers) > 0, '아직 꺼지는 중이다');
    assert.equal(all.news(theirs.id).length, 0);
    await lab.up();
    whole(await once(all, theirs, orphaned(theirs.lead)), theirs, mine);
    await lab.down();
    await lab.up();
    await sleep(2500);
    assert.equal(all.news(theirs.id).length, 1);
    assert.equal(all.told(theirs.id).filter((prompt) => orphaned(theirs.lead).test(prompt)).length, 1);
    assert.deepEqual(await nodesWith(all.mark), []);
    assert.equal(lab.stderr, '');
  });

  test('살아 있는 담당은 다른 문제에서 멈추든 사용자가 화면에서 멈추든 한 번만 알린다', { timeout: 200_000 }, async (t) => {
    const all = await setup(t);
    const { lab } = all;
    const [ordered, byUser] = await Promise.all([all.begin('도는 하나'), all.begin('도는 둘')]);
    await Promise.all([lab.ask(`배정 ${ordered.lead}번을 멈춰`), lab.api(`/api/assignments/${byUser.lead}/stop`, {})]);
    await Promise.all([ordered, byUser].map((item) => once(all, item, new RegExp(`\\[취소 #${item.lead} `))));
    for (const [item, by] of [[ordered, ['order', 'above', 'above']], [byUser, ['user', 'parent', 'parent']]]) {
      assert.deepEqual([...all.jobs(item.id, 'lead'), ...all.jobs(item.id, 'worker')].map((entry) => [entry.status, entry.cancelled_by]), by.map((name) => ['cancelled', name]));
      assert.ok(!all.told(item.id).some((prompt) => /이미 실패한 배정/.test(prompt)));
    }
    assert.equal((await lab.detail(byUser.id, '화면')).reason, '사용자가 멈춤');
    assert.deepEqual(await all.lines(byUser.id), [], '사용자가 멈춘 것은 오너가 한 일로 적지 않는다');
    assert.deepEqual(await nodesWith(all.mark), []);
  });
});
