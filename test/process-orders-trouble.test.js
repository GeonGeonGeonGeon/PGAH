// 진짜 서버·중계·훅·도구 다리로 오너의 멈추기·고치기·다시 실행을 꼬이게 한 실험. CLI 만 대본이라 토큰을 쓰지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, nodesWith, sleep, until } from './lab.js';
import { Store } from '../server/store/db.js';

const WAIT = 60_000; // 다른 시험이 함께 돌면 멈추는 데 20초까지 걸린다
const newMark = () => String(6_100_000 + Math.floor(Math.random() * 800_000));
const long = (mark) => `await api.shell('node -e "setTimeout(()=>{},${mark})"');`;

// 오너: 처음이면 맡기고, 보고가 오면 받아들여 보고한다. turn 은 그보다 먼저 볼 것이다
const script = ({ turn = '', lead, worker = 'await api.tool("report", done("끝"));' }) => `
import fs from 'node:fs';
const job = (to, paths) => ({ to, goal: to + ' 일', rules: ['R1'], paths, readOnly: false, checks: [] });
const done = (summary) => ({ result: 'done', summary, changedFiles: [], checks: [], unverified: [] });
const flag = (name) => process.env.HUB_FAKE_SCRIPT + '.' + name; // 프로젝트 밖에 두어 바뀐 파일로 잡히지 않게 한다
export async function owner(api) {
  const word = [...api.prompt.matchAll(/\\[사용자 · (M\\d+)\\]/g)].at(-1)?.[1];
  const lead = Number(/#(\\d+) 화면: /.exec(api.prompt)?.[1]);
  ${turn}
  const reports = [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
  if (reports.length) { for (const id of reports) await api.tool('accept', { id }); return void await api.tool('report', { result: 'done', summary: '끝났습니다', commitMessage: '시험' }); }
  if (/\\[(취소|실패) #/.test(api.prompt)) return void await api.tool('report', { result: 'blocked', summary: '멈췄습니다' });
  await api.tool('save_issue', { title: '시험', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
  await api.tool('delegate', { assignments: [job('화면', ['src'])] });
}
export async function lead(api) { ${lead} }
export async function worker(api) { ${worker} }`;

async function lab(t, marks, parts) {
  const made = await makeLab(t, { files: { 'src/a.txt': '원본' }, script: script(parts) });
  t.after(async () => { for (const mark of marks) for (const pid of await nodesWith(mark)) process.kill(pid); });
  await made.setup();
  return made;
}
const runsOf = (made, id, role) => made.db("SELECT r.*, a.name FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.issue_id = ? AND a.role = ? ORDER BY r.id", id, role);
const readFlag = (made, name) => fs.readFileSync(path.join(made.base, `script.mjs.${name}`), 'utf8');
const say = (made, id, text) => made.api(`/api/issues/${id}/messages`, { text });
const busy = (made, id, name, mark) => until(async () => (await made.find(id, name))?.line.includes(mark), `${name} 이 긴 명령을 돌림`, WAIT);
const orders = async (made, id) => (await made.view(id)).messages.filter((item) => item.kind === 'order').map((item) => item.text);

describe('오너의 멈추기·고치기·다시 실행을 꼬이게 한 실험 · 진짜 서버', { concurrency: 3 }, () => {
  test('고친 것을 적고 실행을 끄기 전에 서버가 꺼져도, 켜지면 앞 실행을 끄고 고친 내용으로 한 번만 잇는다', { timeout: 180_000 }, async (t) => {
    const mark = newMark();
    const made = await lab(t, [mark], { lead: `if (/배정이 바뀜[^]*목표: 새 목표/.test(api.prompt)) return void await api.tool('report', done('새로')); api.say('시작'); ${long(mark)}` });
    const id = await made.ask('해 줘');
    await busy(made, id, '화면', mark);
    await made.waitFor(id, '오너', 'waiting_children', WAIT);
    await made.down();
    // editOrder 가 적는 것까지만 되고 실행기에 멈추라고 하기 전에 꺼진 상태
    const store = new Store(path.join(made.data, 'hub.db'));
    const lead = store.one("SELECT id FROM assignments WHERE role = 'lead'").id;
    store.update('assignments', lead, { status: 'queued', goal: '새 목표' });
    store.insert('inbox', { assignment_id: lead, kind: 'edited', body: { why: '방향이 바뀜', names: ['목표'] }, created_at: Date.now() });
    store.close();
    await made.up();
    await made.waitFor(id, '오너', 'reported', WAIT);
    const [before, after, ...more] = runsOf(made, id, 'lead');
    assert.deepEqual([before.outcome, after.outcome, more.length], ['stopped', 'reported', 0]);
    assert.ok(after.started_at >= before.ended_at, '앞 실행이 끝난 뒤에 시작한다');
    assert.equal(after.session_id, before.session_id);
    assert.deepEqual(await nodesWith(mark), []);
  });

  test('작업자가 도는 중에 담당을 멈추고 바로 다시 실행하면 둘 다 꺼진 뒤에 시작한다', { timeout: 180_000 }, async (t) => {
    const mark = newMark();
    const made = await lab(t, [mark], {
      turn: "if (/다시 해/.test(api.prompt)) { await api.tool('stop_assignment', { id: lead, why: '멈춤' }); await api.tool('rerun_assignment', { id: lead, why: '다시' }); return; }",
      lead: "if (/다시 실행시켰다/.test(api.prompt)) return void await api.tool('report', done('끝')); await api.tool('delegate', { assignments: [job('일꾼', ['src/w'])] });",
      worker: long(mark),
    });
    const id = await made.ask('해 줘');
    await busy(made, id, '일꾼', mark);
    await made.waitFor(id, '화면', 'waiting_children', WAIT);
    await made.waitFor(id, '오너', 'waiting_children', WAIT);
    await say(made, id, '다시 해');
    await made.waitFor(id, '오너', 'reported', WAIT);
    const [worker] = runsOf(made, id, 'worker');
    assert.ok(runsOf(made, id, 'lead').at(-1).started_at >= worker.ended_at, '작업자가 꺼지기 전에 담당이 시작함');
    assert.deepEqual(await nodesWith(mark), []);
  });

  test('실패한 담당의 작업자를 멈추고 바로 다시 실행해도 작업자가 꺼진 뒤에 시작한다', { timeout: 180_000 }, async (t) => {
    const mark = newMark();
    const made = await lab(t, [mark], {
      turn: `if (/\\[실패 #/.test(api.prompt)) { const id = Number(/\\[실패 #(\\d+)/.exec(api.prompt)[1]); await Promise.all([api.tool('stop_assignment', { id, why: '멈춤' }), api.tool('rerun_assignment', { id, why: '다시' })]); return; }`,
      lead: `if (/다시 실행시켰다/.test(api.prompt)) return void await api.tool('report', done('끝')); await api.tool('delegate', { assignments: [job('일꾼', ['src/w'])] }); while (!fs.existsSync(flag('worker-on'))) await api.sleep(50); await api.sleep(500); api.crash('죽음', 'fatal');`,
      worker: `fs.writeFileSync(flag('worker-on'), ''); ${long(mark)}`,
    });
    const id = await made.ask('해 줘');
    await made.waitFor(id, '오너', 'reported', WAIT);
    const [worker] = runsOf(made, id, 'worker');
    const again = runsOf(made, id, 'lead').at(-1);
    assert.ok(again.started_at >= worker.ended_at, `작업자가 꺼지기 ${worker.ended_at - again.started_at}ms 앞서 담당이 시작함`);
  });

  test('담당이 보고하는 순간에 고쳐도 둘이 함께 돌지 않고, 고쳐졌으면 새 목표로 다시 보고한다', { timeout: 180_000 }, async (t) => {
    const made = await lab(t, [], {
      turn: `if (/바꿔 줘/.test(api.prompt)) {
        const wait = Number(/바꿔 줘 (\\d+)/.exec(api.prompt)[1]);
        fs.writeFileSync(flag('go-' + lead), ''); await api.sleep(wait);
        return void await api.tool('edit_assignment', { id: lead, why: '방향이 바뀜', goal: '새 목표' });
      }`,
      lead: `if (/목표: 새 목표/.test(api.prompt)) return void await api.tool('report', done('새 목표대로 함'));
        const me = /\\[배정 #(\\d+)\\]/.exec(api.prompt)[1];
        api.say('시작'); while (!fs.existsSync(flag('go-' + me))) await api.sleep(20);
        await api.tool('report', done('옛 목표대로 함'));`,
    });
    const seen = [];
    for (const waits of [[0, 60, 120], [200, 320, 480]]) seen.push(...await Promise.all(waits.map(async (wait) => {
      const id = await made.ask(`해 줘 ${wait}`);
      await made.waitFor(id, '오너', 'waiting_children', WAIT);
      await made.waitFor(id, '화면', 'running', WAIT);
      await say(made, id, `바꿔 줘 ${wait}`);
      // 고치기가 거부된 판에서는 오너가 다음 턴에 옛 보고를 받아 끝낸다
      await made.waitFor(id, '오너', 'reported', WAIT);
      const runs = runsOf(made, id, 'lead');
      for (const [index, run] of runs.entries()) if (index) assert.ok(run.started_at >= runs[index - 1].ended_at, `${wait}ms: 둘이 함께 돎`);
      const { goal } = await made.detail(id, '화면');
      const last = made.db('SELECT r.body_json FROM reports r JOIN assignments a ON a.id = r.assignment_id WHERE a.issue_id = ? AND a.role = ? ORDER BY r.id', id, 'lead').at(-1).body.summary;
      assert.equal(last, goal === '새 목표' ? '새 목표대로 함' : '옛 목표대로 함', `${wait}ms`);
      return goal === '새 목표' ? '고침' : '거부';
    })));
    t.diagnostic(`고치기의 결과: ${seen.join(', ')}`);
  });

  test('다른 문제에서 시켜 멈추고 다시 돌리면 두 대화에 남고, 틀린 번호로는 되지 않는다', { timeout: 180_000 }, async (t) => {
    const mark = newMark();
    const made = await lab(t, [mark], {
      // 멈춘 까닭에는 시킨 문제의 제목이 들어 있다. 사용자의 말에서만 찾는다
      turn: `const [, other, what] = (/\\[사용자 · M\\d+\\]\\n배정 (\\d+)번을 (멈춰|다시)/.exec(api.prompt) ?? []).map((item) => Number(item) || item);
        if (what === '멈춰') {
          const wrong = await api.tool('stop_assignment', { id: other, why: '급한 일이 먼저', message: 'M9999' });
          const none = await api.tool('stop_assignment', { id: other, why: '급한 일이 먼저' });
          fs.writeFileSync(flag('refused'), String(wrong.isError && none.isError));
          await api.tool('stop_assignment', { id: other, why: '급한 일이 먼저', message: word });
          return void await api.tool('report', { result: 'done', summary: '멈췄습니다' });
        }
        if (what === '다시') { await api.tool('rerun_assignment', { id: other, why: '이제 됨', message: word }); return void await api.tool('report', { result: 'done', summary: '돌렸습니다' }); }
        if (/다른 문제에서 바꾼 배정/.test(api.prompt) && !/\\[보고 #/.test(api.prompt)) return;`,
      lead: `if (/다시 실행시켰다/.test(api.prompt)) return void await api.tool('report', done('이어서 끝냄')); api.say('시작'); ${long(mark)}`,
    });
    const theirs = await made.ask('해 줘');
    await busy(made, theirs, '화면', mark);
    await made.waitFor(theirs, '오너', 'waiting_children', WAIT);
    const lead = (await made.find(theirs, '화면')).id;
    const mine = await made.ask(`배정 ${lead}번을 멈춰`);
    await made.waitFor(mine, '오너', 'reported', WAIT);
    await made.waitFor(theirs, '오너', 'reported', WAIT);
    assert.equal(readFlag(made, 'refused'), 'true');
    assert.equal((await made.find(theirs, '화면')).status, 'cancelled');
    assert.deepEqual(await nodesWith(mark), []);
    await say(made, mine, `배정 ${lead}번을 다시 돌려`);
    await made.waitFor(theirs, '화면', 'accepted', WAIT);
    await made.waitFor(theirs, '오너', 'reported', WAIT);
    for (const id of [mine, theirs]) {
      const texts = await orders(made, id);
      assert.equal(texts.length, 2);
      assert.match(texts[0], /^사용자의 지시로 .*멈췄습니다.*까닭: 급한 일이 먼저/);
      assert.match(texts[1], /다시 실행시켰습니다.*까닭: 이제 됨/);
    }
    assert.match((await orders(made, theirs))[0], new RegExp(`문제 #${mine} `));
  });

  test('사용자가 화면에서 멈춘 담당은 오너가 되살리지 못하고, 새로 말하면 된다', { timeout: 180_000 }, async (t) => {
    const mark = newMark();
    const made = await lab(t, [mark], {
      turn: `if (/\\[취소 #/.test(api.prompt)) {
          const id = Number(/\\[취소 #(\\d+)/.exec(api.prompt)[1]); fs.writeFileSync(flag('lead'), String(id));
          const tried = [await api.tool('rerun_assignment', { id, why: '다시' }), await api.tool('edit_assignment', { id, why: '다시', goal: '새 목표' }), await api.tool('delegate', { assignments: [job('화면', ['src'])] })];
          fs.writeFileSync(flag('refused'), tried.map((item) => item.isError && /사용자가 멈춘 일/.test(item.text)).join());
          return void await api.tool('report', { result: 'blocked', summary: '멈췄습니다' });
        }
        if (/이제 해도 돼/.test(api.prompt)) return void await api.tool('rerun_assignment', { id: Number(fs.readFileSync(flag('lead'), 'utf8')), why: '사용자가 말함' });`,
      lead: `if (/다시 실행시켰다/.test(api.prompt)) return void await api.tool('report', done('끝')); api.say('시작'); ${long(mark)}`,
    });
    const id = await made.ask('해 줘');
    await busy(made, id, '화면', mark);
    await made.waitFor(id, '오너', 'waiting_children', WAIT);
    await made.api(`/api/assignments/${(await made.find(id, '화면')).id}/stop`, {});
    await made.waitFor(id, '오너', 'reported', WAIT);
    assert.equal(readFlag(made, 'refused'), 'true,true,true');
    assert.equal((await made.detail(id, '화면')).reason, '사용자가 멈춤');
    await sleep(50);
    await say(made, id, '이제 해도 돼');
    await made.waitFor(id, '화면', 'accepted', WAIT);
  });
});
