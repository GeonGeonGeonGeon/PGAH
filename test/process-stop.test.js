// 진짜 서버·중계·훅·도구 다리를 띄우는 시험. CLI 만 대본이라 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, nodesWith, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

test('한 명만 멈추면 프로세스가 사라지고 나머지는 계속된다', { timeout: 60_000 }, async (t) => {
  // 표시는 돌릴 때마다 다르다. 하나라도 남으면 이번 시험만 실패하고, 남은 것은 끝내서 다음 시험이 세지 않게 한다
  const mark = String(4_500_000 + Math.floor(Math.random() * 400_000));
  const lab = await makeLab(t, { files: { 'src/a.txt': '원본\r\n' }, script: `${OWNER}
export async function lead(api) {
  if (/\\[(보고|취소) #/.test(api.prompt)) { for (const m of api.prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(m[1]) }); if (/\\[보고 #/.test(api.prompt)) await api.tool('report', done('한 명은 멈춤')); return; }
  await api.tool('delegate', { assignments: [job('느린이', ['src/a.txt']), job('빠른이', ['src/b.txt'])] });
}
export async function worker(api) {
  if (/목표: 느린이 일/.test(api.prompt)) { await api.edit('src/a.txt', '바뀜'); await api.shell('node -e "setTimeout(()=>{},${mark})"'); return; }
  await api.sleep(2500); await api.edit('src/b.txt', '새로'); await api.tool('report', done('끝'));
}` });
  t.after(async () => { for (const pid of await nodesWith(mark)) process.kill(pid); });
  await lab.setup();
  const id = await lab.ask('나눠서');
  await lab.waitFor(id, '화면', 'waiting_children');
  const slow = await until(async () => { const found = await lab.find(id, '느린이'); return found?.line.includes(mark) ? found : null; }, '느린이가 긴 명령을 돌림');
  await lab.api(`/api/assignments/${slow.id}/stop`, {});
  assert.equal((await lab.find(id, '빠른이')).status, 'running');
  await until(() => fs.existsSync(path.join(lab.data, 'runs', String(lab.db('SELECT id FROM runs WHERE assignment_id = ?', slow.id)[0].id), 'exit.json')), '멈춤');
  assert.deepEqual(await nodesWith(mark), [], '멈춘 뒤에도 남은 프로세스');
  await lab.waitFor(id, '오너', 'reported');
  const notice = lab.db("SELECT body_json FROM inbox WHERE kind = 'cancelled'");
  assert.equal(notice.length, 1);
  assert.equal(notice[0].body.reason, '사용자가 멈춤');
  assert.deepEqual((await lab.api(`/api/issues/${id}/changes`)).files.map((file) => [file.path, file.by[0].id === slow.id]), [['src/a.txt', true], ['src/b.txt', false]]);
  assert.equal((await lab.find(id, '빠른이')).status, 'accepted');
});

test('중계와 CLI 가 함께 사라져도 대화를 이어 다시 돌린다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { files: { 'src/a.txt': '원본' }, script: `${OWNER}
export async function lead(api) {
  if (/도중에 끊겼다/.test(api.prompt)) return void await api.tool('report', done('이어서 끝냄'));
  await api.edit('src/a.txt', '반쯤'); await api.sleep(60000);
}` });
  await lab.setup();
  const id = await lab.ask('해 줘');
  await until(() => lab.read('src/a.txt')?.toString() === '반쯤', '고치기 시작');
  const run = await until(() => lab.db("SELECT * FROM runs WHERE status = 'running' AND assignment_id = 2")[0], '대화 번호가 기록됨');
  const state = JSON.parse(fs.readFileSync(path.join(lab.data, 'runs', String(run.id), 'state.json'), 'utf8'));
  await lab.down();
  for (const pid of [state.relayPid, state.cliPid]) process.kill(pid);
  const cutAt = Date.now();
  fs.writeFileSync(path.join(lab.data, 'runs', String(run.id), 'alive'), String(Date.now() - 60_000)); // PC 를 껐다 켠 것처럼 시간이 흐름
  await lab.up();
  await lab.waitFor(id, '오너', 'reported', 40_000);
  assert.deepEqual((await lab.api(`/api/issues/${id}/changes`)).files.map((file) => file.path), ['src/a.txt'], '끊긴 실행이 고친 파일도 기록된다');
  assert.deepEqual(lab.db('SELECT outcome, session_id FROM runs WHERE assignment_id = 2').map((row) => [row.outcome, row.session_id === run.session_id]), [['lost', true], ['reported', true]]);
  const [cut] = lab.db('SELECT started_at, ended_at FROM runs WHERE id = ?', run.id);
  assert.ok(cut.started_at <= cut.ended_at && cut.ended_at <= cutAt, '끊긴 뒤 다시 켜질 때까지는 일한 시간이 아니다');
});

test('서버가 꺼진 동안 끝난 실행은 실제로 끝난 시각까지만 일한 시간으로 센다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { script: `${OWNER}
export async function lead(api) {
  if (/다음 단계가 없다/.test(api.prompt)) return void await api.tool('report', done('끝'));
  api.say('시작'); await api.sleep(3000);
}` });
  await lab.setup();
  const id = await lab.ask('해 줘');
  const run = await until(() => lab.db("SELECT * FROM runs WHERE status = 'running' AND assignment_id = 2")[0], '담당이 일을 시작');
  await lab.down();
  const file = path.join(lab.data, 'runs', String(run.id), 'exit.json');
  await until(() => fs.existsSync(file), '서버 없이 끝남');
  const { at } = JSON.parse(fs.readFileSync(file, 'utf8'));
  await sleep(2000);
  await lab.up();
  const ended = await until(() => lab.db('SELECT ended_at FROM runs WHERE id = ? AND ended_at IS NOT NULL', run.id)[0], '끝난 것을 알아챔');
  assert.equal(ended.ended_at, at);
});
