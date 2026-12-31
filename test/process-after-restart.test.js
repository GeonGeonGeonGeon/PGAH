// 허브의 코드를 고친 일이 진짜 재시작을 기다렸다 이어지는지. 허브를 임시 폴더에 베껴 그 폴더를 프로젝트로 맡기고 껐다 켠다. CLI 만 대본이라 토큰을 쓰지 않는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { copyHub } from './copy.js';
import { makeLab, sleep, until } from './lab.js';

const SCRIPT = `
import fs from 'node:fs';
const log = (text) => fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.log', text + '\\n');
const job = (extra) => ({ to: '화면', goal: '고치기', rules: ['R1'], paths: ['server'], readOnly: false, checks: [], ...extra });
export async function owner(api) {
  log('owner');
  const reports = [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
  for (const id of reports) await api.tool('accept', { id });
  if (/\\[재시작해야 이어 할 수 있음/.test(api.prompt)) {
    await api.tool('delegate', { assignments: [job({ goal: '재시작 뒤 확인', afterRestart: '고친 허브 코드가 재시작해야 적용됨' })] });
    return void api.say('왼쪽 아래의 서버 재시작을 눌러 주세요');
  }
  if (reports.length) return void await api.tool('report', { result: 'done', summary: '끝났습니다', commitMessage: '시험' });
  await api.tool('save_issue', { title: '시험', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
  await api.tool('delegate', { assignments: [job()] });
}
export async function lead(api) {
  const report = { result: 'done', summary: '확인함', changedFiles: [], checks: [], unverified: [] };
  if (/재시작 뒤에 이어서 하는 일/.test(api.prompt)) { log('after'); return void await api.tool('report', report); }
  log('lead');
  await api.edit('server/core/new-note.js', 'export const note = 1;');
  const { isError, text } = await api.tool('report', { ...report, result: 'partial', cause: 'restart', summary: '고침', changedFiles: ['server/core/new-note.js'], afterRestart: { why: '고친 허브 코드가 재시작해야 적용됨', todo: '확인' } });
  if (isError) log('refused ' + text);
}`;

const SLOW = 120_000;

test('허브의 코드를 고친 뒤 남긴 일은 AI 없이 기다리다가, 허브를 껐다 켜면 한 번만 이어진다', { timeout: 400_000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), '허브 이어 하기 '));
  copyHub(home);
  const lab = await makeLab(t, { script: SCRIPT, home });
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
  const log = () => { try { return fs.readFileSync(path.join(lab.base, 'script.mjs.log'), 'utf8').trim().split('\n'); } catch { return []; } };
  await lab.api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: 'off' });
  const { id: projectId } = await lab.api('/api/projects', { name: '허브', path: home, consent: true });
  await lab.api(`/api/projects/${projectId}/agents`, { name: '화면', area: '서버', paths: ['server'] });
  const { id } = await lab.api('/api/issues', { projectId, text: '고쳐 줘' });

  const held = await until(async () => (await lab.view(id)).assignments.find((item) => item.hold === 'restart'), '재시작을 기다림', SLOW);
  await lab.waitFor(id, '오너', 'waiting_children', SLOW);
  await sleep(2500);
  assert.deepEqual(log(), ['owner', 'lead', 'owner'], '기다리는 동안 AI 를 돌리지 않는다');
  const view = await lab.view(id);
  assert.equal(view.progress, '대기');
  assert.match(view.why, /허브 재시작을 기다림 · 왼쪽 아래 '서버 재시작'을 누르면 저절로 이어서 함/);
  assert.ok(view.messages.some((message) => message.sender === 'owner' && /재시작을 눌러 주세요/.test(message.text)));
  assert.deepEqual((await lab.api('/api/state')).restartNeeded?.areas, ['server'], '재시작 알림 막대도 그대로 뜬다');

  await lab.down(); await lab.up();
  await lab.waitFor(id, '오너', 'reported', SLOW);
  assert.deepEqual(log(), ['owner', 'lead', 'owner', 'after', 'owner']);
  assert.equal((await lab.view(id)).progress, '완료대기');

  await lab.down(); await lab.up();
  await sleep(2500);
  assert.equal(log().length, 5, '또 재시작해도 다시 시작하지 않는다');
  assert.equal(lab.db('SELECT count(*) AS n FROM runs WHERE assignment_id = ?', held.id)[0].n, 1);
  assert.equal(lab.stderr, '');
});
