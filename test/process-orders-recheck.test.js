// 진짜 서버로 본 재확인: 통째로 멈춘 문제와 사용자의 말, 허브가 꺼졌다 켜질 때. CLI 만 대본이라 토큰을 쓰지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLab, nodesWith, sleep, until } from './lab.js';

const WAIT = 60_000;
const newMark = () => String(7_000_000 + Math.floor(Math.random() * 900_000));

// 담당 둘이 긴 명령을 돌린다. '이어서' 라고 말하면 오너가 멈춘 배정을 모두 다시 실행하고, 다시 실행된 담당은 끝낸다
const script = (mark) => `
const done = (summary) => ({ result: 'done', summary, changedFiles: [], checks: [], unverified: [] });
export async function owner(api) {
  const said = [...api.prompt.matchAll(/\\[사용자 · M\\d+\\]\\n([^\\n]*)/g)].map((m) => m[1]);
  if (said.some((text) => /^천천히/.test(text))) await api.sleep(3000);
  if (said.some((text) => /^이어서/.test(text))) {
    const { text } = await api.tool('project_status', { issue: Number(/문제 카드 #(\\d+)/.exec(api.prompt)[1]) });
    for (const [, id] of text.matchAll(/배정 #(\\d+) 화면[^\\n]* · 중단/g)) await api.tool('rerun_assignment', { id: Number(id), why: '사용자가 이어서 하라고 함' });
    return;
  }
  const reports = [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
  if (reports.length) { for (const id of reports) await api.tool('accept', { id }); return void await api.tool('report', { result: 'done', summary: '끝났습니다' }); }
  if (/\\[취소 #/.test(api.prompt)) return void await api.tool('report', { result: 'blocked', summary: '멈췄습니다' });
  if (!/^시작/m.test(said.join('\\n'))) return void await api.tool('report', { result: 'done', summary: '답했습니다' });
  await api.tool('save_issue', { title: '시험', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
  await api.tool('delegate', { assignments: ['src/a', 'src/b'].map((place) => ({ to: '화면', goal: place + ' 일', rules: ['R1'], paths: [place], readOnly: false, checks: [] })) });
}
export async function lead(api) {
  if (/다시 실행시켰다/.test(api.prompt)) return void await api.tool('report', done('끝'));
  api.say('시작'); await api.shell('node -e "setTimeout(()=>{},${mark})"');
}`;

async function busyLab(t) {
  const mark = newMark();
  const lab = await makeLab(t, { files: { 'src/a.txt': '원본' }, script: script(mark) });
  t.after(async () => { for (const pid of await nodesWith(mark)) process.kill(pid); });
  await lab.setup();
  const id = await lab.ask('시작');
  await until(async () => (await lab.view(id)).assignments.filter((item) => item.name.startsWith('화면') && item.line?.includes(mark)).length === 2, '담당 둘이 긴 명령을 돌림', WAIT);
  await lab.waitFor(id, '오너', 'waiting_children', WAIT);
  return { lab, id, mark };
}
const say = (lab, id, text) => lab.api(`/api/issues/${id}/messages`, { text });
const halt = (lab, id) => lab.api(`/api/issues/${id}/stop`, {});
const states = (lab, id) => lab.db('SELECT role, status FROM assignments WHERE issue_id = ? ORDER BY id', id).map((item) => item.status);
const settled = (lab) => until(() => !lab.db("SELECT id FROM runs WHERE status IN ('starting', 'running')").length, '실행이 모두 꺼짐', WAIT);
// 한 배정의 실행이 서로 겹치지 않았는지
function apart(lab) {
  const runs = lab.db('SELECT * FROM runs ORDER BY assignment_id, id');
  for (const [index, run] of runs.entries()) if (index && runs[index - 1].assignment_id === run.assignment_id) assert.ok(run.started_at >= runs[index - 1].ended_at, `#${run.assignment_id} 이 둘 함께 돎`);
}

describe('통째로 멈춘 문제의 재확인 · 진짜 서버', { concurrency: 3 }, () => {
  test('못 전한 말이 남은 채 멈춘 문제는 허브를 껐다 켜도 멈춰 있고, 말하면 앞의 말까지 받아 끝까지 간다', { timeout: 180_000 }, async (t) => {
    const { lab, id, mark } = await busyLab(t);
    await say(lab, id, '천천히 생각해 봐');
    await lab.waitFor(id, '오너', 'running', WAIT);
    await lab.api(`/api/assignments/${(await lab.find(id, '화면')).id}/stop`, {});
    await say(lab, id, '못 전한 말');
    await halt(lab, id);
    await lab.down(); // 실행들이 꺼지는 중이다
    await lab.up();
    await settled(lab);
    await sleep(1500);
    assert.deepEqual(states(lab, id), ['cancelled', 'cancelled', 'cancelled']);
    assert.deepEqual(await nodesWith(mark), []);
    await say(lab, id, '이어서 해');
    await until(() => states(lab, id).join() === 'reported,accepted,accepted', '모두 끝남', WAIT);
    assert.equal(lab.db("SELECT id FROM inbox WHERE assignment_id = (SELECT id FROM assignments WHERE role = 'owner') AND run_id IS NULL").length, 0, '전하지 못한 말이 없다');
    apart(lab);
  });

  test('멈춤과 말이 거의 동시에 와도, 말이 뒤면 이어지고 멈춤이 뒤면 멈춰 있으며 다시 말하면 끝난다', { timeout: 180_000 }, async (t) => {
    const { lab, id } = await busyLab(t);
    const seen = [];
    for (let i = 0; i < 6; i += 1) {
      // 앞의 것이 꺼지기를 기다리지 않고 곧바로 또 보낸다. 앞뒤는 허브가 받은 차례다
      await Promise.all(i % 2 ? [say(lab, id, `가벼운 말 ${i}`), halt(lab, id).catch(() => {})] : [halt(lab, id).catch(() => {}), say(lab, id, `가벼운 말 ${i}`)]);
      const last = lab.db("SELECT sender FROM messages WHERE issue_id = ? AND (sender = 'user' OR json_extract(meta_json, '$.kind') = 'stopped') ORDER BY id DESC LIMIT 1", id)[0].sender;
      seen.push(last === 'user' ? '말' : '멈춤');
      if (i % 3 === 2) {
        await settled(lab);
        const [root] = states(lab, id);
        if (last === 'user') assert.equal(root, 'reported', `${i}: 말이 뒤인데 이어지지 않음`); else assert.notEqual(root, 'running', `${i}: 멈춤이 뒤인데 이어짐`);
      }
    }
    t.diagnostic(`마지막에 온 것: ${seen.join(', ')}`);
    await sleep(20);
    await say(lab, id, '이어서 해');
    await until(() => states(lab, id).join() === 'reported,accepted,accepted', '모두 끝남', WAIT);
    apart(lab);
  });
});
