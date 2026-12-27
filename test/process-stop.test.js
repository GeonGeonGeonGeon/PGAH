// 진짜 서버·중계·훅·도구 다리를 띄우는 시험. CLI 만 대본이라 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

test('한 명만 멈추면 프로세스가 사라지고 나머지는 계속된다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { port: 4512, files: { 'src/a.txt': '원본\r\n' }, script: `${OWNER}
export async function lead(api) {
  if (/\\[(보고|취소) #/.test(api.prompt)) { for (const m of api.prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(m[1]) }); if (/\\[보고 #/.test(api.prompt)) await api.tool('report', done('한 명은 멈춤')); return; }
  await api.tool('delegate', { assignments: [job('느린이', ['src/a.txt']), job('빠른이', ['src/b.txt'])] });
}
export async function worker(api) {
  if (/느린이 일/.test(api.prompt)) { await api.edit('src/a.txt', '바뀜'); await api.shell('node -e "setTimeout(()=>{},4511234)"'); return; }
  await api.sleep(2500); await api.edit('src/b.txt', '새로'); await api.tool('report', done('끝'));
}` });
  await lab.setup();
  const id = await lab.ask('나눠서');
  await lab.waitFor(id, '화면', 'waiting_answer');
  await lab.api(`/api/approvals/${(await lab.view(id)).approvals[0].id}`, { approve: true });
  const slow = await until(async () => { const found = await lab.find(id, '느린이'); return found?.line.includes('4511234') ? found : null; }, '느린이가 긴 명령을 돌림');
  await lab.api(`/api/assignments/${slow.id}/stop`, {});
  assert.equal((await lab.find(id, '빠른이')).status, 'running');
  await until(() => fs.existsSync(path.join(lab.data, 'runs', String(lab.db('SELECT id FROM runs WHERE assignment_id = ?', slow.id)[0].id), 'exit.json')), '멈춤');
  const left = execFileSync('powershell.exe', ['-NoProfile', '-Command', "(Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | Where-Object { $_.CommandLine -like '*4511234*' } | Measure-Object).Count"], { encoding: 'utf8' }).trim();
  assert.equal(left, '0');
  await lab.waitFor(id, '오너', 'reported');
  const notice = lab.db("SELECT body_json FROM inbox WHERE kind = 'cancelled'");
  assert.equal(notice.length, 1);
  assert.equal(notice[0].body.reason, '사용자가 멈춤');
  assert.deepEqual((await lab.api(`/api/issues/${id}/changes`)).files.map((file) => [file.path, file.by[0].id === slow.id]), [['src/a.txt', true], ['src/b.txt', false]]);
  assert.equal((await lab.find(id, '빠른이')).status, 'accepted');
});

test('중계와 CLI 가 함께 사라져도 대화를 이어 다시 돌린다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { port: 4513, files: { 'src/a.txt': '원본' }, script: `${OWNER}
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
  fs.writeFileSync(path.join(lab.data, 'runs', String(run.id), 'alive'), String(Date.now() - 60_000)); // PC 를 껐다 켠 것처럼 시간이 흐름
  await lab.up();
  await lab.waitFor(id, '오너', 'reported', 40_000);
  assert.deepEqual((await lab.api(`/api/issues/${id}/changes`)).files.map((file) => file.path), ['src/a.txt'], '끊긴 실행이 고친 파일도 기록된다');
  assert.deepEqual(lab.db('SELECT outcome, session_id FROM runs WHERE assignment_id = 2').map((row) => [row.outcome, row.session_id === run.session_id]), [['lost', true], ['reported', true]]);
});
