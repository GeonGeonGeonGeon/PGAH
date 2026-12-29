// 진짜 서버·중계·훅·도구 다리로 오너의 고치기와 다시 실행을 본다. CLI 만 대본이라 토큰을 쓰지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLab, nodesWith, until } from './lab.js';
import { OWNER } from './scripts.js';

const WAIT = 60_000; // 다른 시험이 함께 돌면 멈추는 데 20초까지 걸린다

// 긴 명령을 돌리는 담당에게, 사용자의 새 말을 받은 오너가 turn 을 한다. 담당은 again 이 보이면 끝낸다
async function between(t, { turn, again }) {
  const mark = String(5_500_000 + Math.floor(Math.random() * 400_000));
  const lab = await makeLab(t, { files: { 'src/a.txt': '원본' }, script: `${OWNER.replace('export async function owner', 'async function first')}
export async function owner(api) {
  const id = Number(/#(\\d+) 화면: /.exec(api.prompt)?.[1]);
  if (/바꿔 줘/.test(api.prompt)) { ${turn} return; }
  await first(api);
}
export async function lead(api) {
  if (${again}.test(api.prompt)) return void await api.tool('report', done('끝'));
  api.say('시작');
  await api.shell('node -e "setTimeout(()=>{},${mark})"');
}` });
  t.after(async () => { for (const pid of await nodesWith(mark)) process.kill(pid); });
  await lab.setup();
  const id = await lab.ask('해 줘');
  await until(async () => (await lab.find(id, '화면'))?.line.includes(mark), '담당이 긴 명령을 돌림', WAIT);
  await lab.waitFor(id, '오너', 'waiting_children', WAIT);
  await lab.api(`/api/issues/${id}/messages`, { text: '바꿔 줘' });
  await lab.waitFor(id, '오너', 'reported', WAIT);
  const [before, after, ...more] = lab.db("SELECT r.* FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.role = 'lead' ORDER BY r.id");
  assert.deepEqual([before.outcome, after.outcome, more.length], ['stopped', 'reported', 0]);
  assert.ok(after.started_at >= before.ended_at, '앞 실행이 끝난 뒤에 시작한다');
  assert.equal(after.session_id, before.session_id, '같은 대화를 잇는다');
  assert.deepEqual(await nodesWith(mark), [], '멈춘 실행이 남긴 프로세스가 없다');
  return { lab, id };
}

describe('오너의 고치기와 다시 실행 · 진짜 서버', { concurrency: true }, () => {
  test('일하는 중에 고치면 앞 실행이 꺼진 뒤 고친 내용으로 잇는다', { timeout: 180_000 }, async (t) => {
    const { lab, id } = await between(t, { turn: "await api.tool('edit_assignment', { id, why: '방향이 바뀜', goal: '새 목표' });", again: '/배정이 바뀜[^]*목표: 새 목표/' });
    assert.equal((await lab.detail(id, '화면')).goal, '새 목표');
  });

  test('멈추자마자 다시 실행해도 앞 실행과 함께 돌지 않는다', { timeout: 180_000 }, async (t) => {
    const { lab, id } = await between(t, { turn: "await api.tool('stop_assignment', { id, why: '잠깐 멈춤' }); await api.tool('rerun_assignment', { id, why: '다시 필요함' });", again: '/다시 실행시켰다/' });
    const texts = (await lab.view(id)).messages.filter((item) => item.kind === 'order').map((item) => item.text);
    assert.deepEqual(texts.map((text) => /멈췄습니다|다시 실행시켰습니다/.exec(text)[0]), ['멈췄습니다', '다시 실행시켰습니다']);
  });
});
