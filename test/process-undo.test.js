// 멈춘 AI 가 아직 살아서 같은 파일을 계속 쓰는 동안의 되돌리기를 진짜 서버·중계로 본다. CLI 만 대본이라 토큰을 쓰지 않는다.
// 거절하지 않으면 되돌린 파일을 그 AI 가 다시 덮어쓴다. 끝난 뒤에는 어떤 경우에도 풀려야 한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Runner } from '../server/runner/runner.js';
import { makeLab, sleep, until } from './lab.js';

const FIRST = '원본\r\n';
// 첫 일은 a.txt 를 고쳐 보고한다. 다음 일('계속')은 같은 파일을 50ms 마다 덮어쓰며 끝나지 않는다. 끊긴 뒤 이어진 턴은 바로 보고한다
const SCRIPT = `import fs from 'node:fs';
export async function owner(api) {
  for (const m of api.prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(m[1]) });
  const word = /\\[사용자 · M\\d+\\]\\n(고쳐|계속)/.exec(api.prompt)?.[1];
  if (word) {
    if (word === '고쳐') await api.tool('save_issue', { title: '되돌리기', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    await api.tool('delegate', { assignments: [{ to: '화면', goal: word, rules: ['R1'], paths: ['src'], readOnly: false, checks: [] }] });
    return;
  }
  if ((await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' })).isError) api.say('기다립니다');
}
export async function lead(api) {
  if (/목표: 계속/.test(api.prompt)) {
    await api.edit('src/a.txt', '계속 0');
    for (let n = 1; ; n += 1) { try { fs.writeFileSync('src/a.txt', '계속 ' + n); } catch { /* 시험이 읽는 중 */ } await api.sleep(50); }
  }
  if (/목표: 고쳐/.test(api.prompt)) await api.edit('src/a.txt', '고침');
  await api.tool('report', { result: 'done', summary: '끝', changedFiles: ['src/a.txt'], checks: [], unverified: [] });
}`;

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// 고친 일 하나가 끝났고, 같은 담당의 다음 일이 같은 파일을 계속 쓰고 있다
async function writing(t) {
  const lab = await makeLab(t, { files: { 'src/a.txt': FIRST, 'web/b.txt': FIRST }, script: SCRIPT });
  await lab.setup();
  const id = await lab.ask('고쳐');
  await lab.waitFor(id, '오너', 'reported');
  await lab.api(`/api/issues/${id}/messages`, { text: '계속' });
  const text = () => lab.read('src/a.txt')?.toString();
  await until(() => /^계속 [1-9]/.test(text() ?? ''), '계속 쓰는 중', 60_000);
  const run = await until(() => lab.db("SELECT r.* FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.role = 'lead' AND r.status = 'running' ORDER BY r.id DESC")[0], '실행 기록');
  const dir = path.join(lab.data, 'runs', String(run.id));
  const x = {
    lab, id, run, text, dir,
    pids: JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')),
    stop: () => lab.api(`/api/assignments/${run.assignment_id}/stop`, {}),
    undo: () => lab.api('/api/undo', { issueId: id, force: true }),
    ended: () => lab.db('SELECT ended_at FROM runs WHERE id = ?', run.id)[0].ended_at,
    async refused(when) {
      await assert.rejects(x.undo(), (error) => {
        assert.match(error.message, new RegExp(`^src/a\\.txt 는 실행 중인 배정 #${run.assignment_id} .*멈춘 AI 가 아직 꺼지는 중이라 .*잠시 뒤에 다시 해 주세요$`), when);
        return true;
      }, when);
      assert.notEqual(text(), FIRST, `${when}: 거절했으면 파일도 그대로다`);
    },
    // 풀릴 때까지 되풀이해 누른다. 받아들여진 순간 쓰던 프로세스가 없어야 하고, 되돌린 내용이 그대로 남아야 한다
    async opened(ms) {
      const done = await until(async () => { try { return await x.undo(); } catch (error) { if (!/잠시 뒤에 다시/.test(error.message)) throw error; return null; } }, '되돌리기가 다시 됨', ms);
      assert.ok(x.ended(), '끝난 것으로 적힌 뒤에 받는다');
      assert.ok(!alive(x.pids.cliPid), '쓰던 AI 가 남아 있지 않다');
      assert.deepEqual(done.restored, ['src/a.txt']);
      for (let n = 0; n < 30; n += 1) { assert.equal(text(), FIRST, '되돌린 파일이 다시 바뀌었다'); await sleep(100); }
    },
  };
  return x;
}

test('멈춘 AI 가 같은 파일을 계속 쓰는 동안은 force 로도 거절하고, 꺼지면 되돌린 채로 남는다', { timeout: 180_000 }, async (t) => {
  const x = await writing(t);
  await assert.rejects(x.undo(), /실행 중인 배정 #\d+ .*끝나거나 멈춘 뒤에 다시 해 주세요/, '도는 중에는 지금까지처럼 거절한다');
  await x.stop();
  await x.refused('멈춘 직후');
  await x.opened(60_000);
});

test('멈추는 도중 서버를 껐다 켜고 중계까지 사라져도, AI 가 살아 있는 동안만 막고 스스로 풀린다', { timeout: 240_000 }, async (t) => {
  const x = await writing(t);
  process.kill(x.pids.relayPid); // 끝을 적을 중계가 없다. 윈도우와 리눅스 모두 CLI 는 남는다
  await x.stop();
  await x.refused('멈춘 직후');
  const [item] = (await x.lab.api('/api/undo/preview', { issueId: x.id })).items;
  assert.equal(item.state, 'busy');
  assert.match(item.why, /멈춘 AI 가 아직 꺼지는 중/, '확인 창에서 보일 까닭');
  await x.lab.down();
  await x.lab.up();
  if (!x.ended()) await x.refused('서버를 다시 켠 뒤');
  await x.opened(120_000);
});

test('턴이 저절로 끝나는 순간에 멈춰 중계가 듣지 못했어도, 이 배정의 실행들이 남긴 것만 끝낸 뒤에 끝났다고 알린다', { timeout: 120_000 }, async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), '허브 끝나는 순간 '));
  t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
  const runner = new Runner({ dataDir: data, config: {}, port: 0 });
  t.after(() => runner.close());
  // 1 은 앞 턴, 2 는 멈춘 턴, 3 은 다른 배정의 실행이다
  const left = [1, 2, 3].map((id) => {
    fs.mkdirSync(runner.dir(id), { recursive: true });
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, env: { ...process.env, HUB_RUN_DIR: runner.dir(id) } });
    t.after(() => child.kill());
    return child;
  });
  fs.writeFileSync(path.join(runner.dir(2), 'out.jsonl'), '');
  fs.writeFileSync(path.join(runner.dir(2), 'exit.json'), JSON.stringify({ code: 0, changes: [], at: Date.now() }));
  const exits = [];
  runner.connect({ events: () => {}, exit: (id) => exits.push([id, ...left.map((child) => alive(child.pid))]) });
  runner.attach({ id: 2, provider: 'claude', read_offset: 0 }, { cancelled: true, earlier: [1] });
  await until(() => exits.length, '끝났다고 알림', 90_000);
  assert.deepEqual(exits, [[2, false, false, true]]);
});

test('서버가 꺼진 사이 프로세스가 모두 사라져 끝 기록이 없어도, 켜면 스스로 풀린다', { timeout: 240_000 }, async (t) => {
  const x = await writing(t);
  await x.stop();
  await x.lab.down();
  for (const pid of [x.pids.relayPid, x.pids.cliPid]) try { process.kill(pid); } catch { /* 멈추기가 먼저 끝냄 */ }
  await until(() => !alive(x.pids.relayPid) && !alive(x.pids.cliPid), '모두 사라짐');
  fs.rmSync(path.join(x.dir, 'exit.json'), { force: true }); // 적기 전에 꺼진 것과 같게 한다
  assert.equal(x.ended(), null);
  await x.lab.up();
  await x.opened(120_000);
});
