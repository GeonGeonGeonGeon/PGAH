// 진짜 서버와 중계로, 여러 문제가 함께 기다리는 동안 서버를 끄고 멈추고 말을 건다. CLI 만 대본이라 토큰을 쓰지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

const SLOW = 120_000; // 다른 시험이 함께 돌아 PC 가 붐비면 단계 하나에 30초를 넘기기도 한다

// 담당은 gate 가 생길 때까지 기다렸다가 env 에 적힌 까닭으로 멈춘다. slow 가 있으면 멈추기 전에 시간을 끈다
const LEAD = `${OWNER}
import fs from 'node:fs';
const read = (name) => { try { return fs.readFileSync(process.env.HUB_FAKE_SCRIPT + '.' + name, 'utf8'); } catch { return ''; } };
export async function lead(api) {
  if (!/이어서 하기/.test(api.prompt)) { api.say('시작'); while (!read('gate')) await api.sleep(50); }
  if (read('slow')) await api.sleep(2500);
  if (read('env')) api.crash('환경 탓', read('env'));
  await api.tool('report', done('이어서 끝냄'));
}`;

// 문제 count 개의 담당이 일하다가 인터넷이 끊겨 모두 멈춘 상태
async function start(t, count) {
  const lab = await makeLab(t, { script: LEAD, config: { envProbeMs: 1500, limitProbeMs: 3000 } });
  await lab.setup();
  const put = (name, text = '1') => fs.writeFileSync(path.join(lab.base, `script.mjs.${name}`), text);
  const ids = [];
  for (let n = 0; n < count; n += 1) ids.push(await lab.ask(`일 ${n}`));
  const leads = () => lab.db("SELECT id, issue_id, status FROM assignments WHERE role = 'lead' ORDER BY id");
  await until(() => lab.db("SELECT count(*) AS n FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.role = 'lead' AND r.progressed = 1")[0].n === count, '모두 일하는 중', SLOW);
  put('env', 'network'); put('gate');
  await until(() => leads().every((item) => item.status !== 'running'), '모두 멈춤', SLOW);
  return { lab, put, ids, leads };
}
function clean(lab) {
  for (const { id } of lab.db('SELECT id FROM assignments')) {
    const runs = lab.db('SELECT started_at, ended_at, session_id FROM runs WHERE assignment_id = ? ORDER BY id', id);
    assert.ok(runs.every((run, index) => !index || run.started_at >= runs[index - 1].ended_at), `#${id} 이 겹쳐 돌았다`);
    assert.equal(new Set(runs.map((run) => run.session_id).filter(Boolean)).size, 1, `#${id} 의 대화가 바뀌었다`);
  }
  assert.equal(lab.db("SELECT count(*) AS n FROM assignments WHERE status = 'failed'")[0].n, 0);
}

describe('기다리는 동안 괴롭히기 · 진짜 서버', { concurrency: true }, () => {
  test('문제 셋이 기다리는 중, 시험하는 중, 막 풀린 순간에 서버를 껐다 켜도 모두 한 번씩 끝난다', { timeout: 400_000 }, async (t) => {
    const { lab, put, ids, leads } = await start(t, 3);
    await lab.down(); await lab.up(); // 기다리는 중
    put('slow');
    await until(() => leads().some((item) => item.status === 'running'), '시험하는 중', SLOW);
    await lab.down(); await lab.up();
    await sleep(1000);
    put('slow', ''); put('env', '');
    await until(() => leads().some((item) => ['reported', 'accepted'].includes(item.status)), '하나가 끝남', SLOW);
    await lab.down(); await lab.up(); // 막 풀린 순간
    for (const id of ids) await lab.waitFor(id, '오너', 'reported', SLOW);
    clean(lab);
    assert.equal(lab.stderr, '');
  });

  test('기다리는 중에 멈춘 문제는 환경이 돌아오고 서버를 다시 켜도 되살아나지 않고, 완료는 거절된다', { timeout: 400_000 }, async (t) => {
    const { lab, put, ids: [stopped, kept], leads } = await start(t, 2);
    await lab.api(`/api/issues/${stopped}/stop`, {});
    await assert.rejects(lab.api(`/api/issues/${kept}/complete`, {}), /진행 중/);
    await lab.api(`/api/issues/${kept}/messages`, { text: '덧붙이는 말' });
    const count = () => lab.db('SELECT count(*) AS n FROM runs WHERE issue_id = ?', stopped)[0].n;
    await sleep(500);
    const before = count();
    put('env', '');
    await lab.down(); await lab.up();
    await lab.waitFor(kept, '오너', 'reported', SLOW);
    await sleep(3000); // 다른 일이 모두 끝난 뒤에도 그대로인지
    assert.equal(count(), before);
    assert.equal(leads().find((item) => item.issue_id === stopped).status, 'cancelled');
    clean(lab);
  });
});
