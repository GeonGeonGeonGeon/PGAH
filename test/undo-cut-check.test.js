// 되돌리기 거부와 끊긴 뒤 다시 모으기를 진짜 서버와 중계로 따로 확인한다. 토큰을 쓰지 않고, 끝내는 프로세스는 이 시험이 띄운 것뿐이다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, sleep, until } from './lab.js';

// '일 <경로>' 마다 배정 하나. 담당은 편집 도구로 <경로>/edit.txt 를 고친 뒤 base 의 표시대로 한다.
// many: 파일 여럿을 훅을 거치지 않고(스크립트처럼) 바꾼다. broken: 견줄 바탕을 없앤다. hold: go 가 생길 때까지 기다린다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const has = (name) => fs.existsSync(path.join(base, name));
export async function owner(api) {
  for (const m of api.prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(m[1]) });
  const word = /\\[사용자 · M\\d+\\]\\n일 ([^\\n]+)/.exec(api.prompt)?.[1];
  if (word && !/\\[하위 배정\\]/.test(api.prompt)) {
    await api.tool('save_issue', { title: word, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    await api.tool('delegate', { assignments: [{ to: '화면', goal: '고친다 ' + word, rules: ['R1'], paths: [word], readOnly: false, checks: [] }] });
    return;
  }
  if ((await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' })).isError) api.say('기다립니다');
}
export async function lead(api) {
  const done = () => api.tool('report', { result: 'done', summary: '끝', changedFiles: [], checks: [], unverified: [] });
  const found = /목표: 고친다 (\\S+)/.exec(api.prompt);
  if (!found) return void await done(); // 끊긴 뒤 이어진 턴
  const at = found[1];
  await api.edit(at + '/edit.txt', '고침 ' + /배정 #(\\d+)/.exec(api.prompt)[1] + '\\r\\n');
  if (has('many')) {
    for (const name of fs.readdirSync(at)) {
      const n = Number(/^(\\d+)\\./.exec(name)?.[1] ?? NaN);
      if (Number.isNaN(n)) continue;
      if (n % 10 === 0) fs.rmSync(path.join(at, name)); else fs.writeFileSync(path.join(at, name), '바뀜 ' + n + '\\r\\n끝');
      if (n % 10 === 1) fs.writeFileSync(path.join(at, '새것 ' + n + '.txt'), Buffer.from([0, n % 256, 13, 10, 255]));
    }
  }
  if (has('broken')) fs.rmSync(path.join(process.env.HUB_RUN_DIR, 'tree.index'));
  fs.writeFileSync(path.join(base, 'ready ' + at.replaceAll('/', '-')), '');
  while (has('hold') && !has('go')) await api.sleep(50);
  await done();
}`;

async function hub(t, options = {}) {
  const lab = await makeLab(t, { script: SCRIPT, ...options });
  await lab.setup();
  const x = {
    lab,
    put: (name) => fs.writeFileSync(path.join(lab.base, name), ''),
    drop: (name) => fs.rmSync(path.join(lab.base, name)),
    dir: (runId, name = '') => path.join(lab.data, 'runs', String(runId), name),
    state: (runId) => JSON.parse(fs.readFileSync(x.dir(runId, 'state.json'), 'utf8')),
    row: (runId) => lab.db('SELECT * FROM runs WHERE id = ?', runId)[0],
    ended: (runId) => until(() => x.row(runId).ended_at, '실행이 끝남', 120_000),
    // 일을 맡기고 담당이 파일을 다 고칠 때까지 기다린다
    async begin(at) {
      const issueId = await lab.ask(`일 ${at}`);
      const ready = path.join(lab.base, `ready ${at.replaceAll('/', '-')}`);
      await until(() => fs.existsSync(ready), '담당이 고침', 60_000);
      fs.rmSync(ready);
      const run = lab.db("SELECT r.* FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.issue_id = ? AND a.role = 'lead' ORDER BY r.id", issueId)[0];
      return { issueId, id: run.assignment_id, runId: run.id };
    },
    // 끝까지 마친 일
    async whole(at) { const work = await x.begin(at); await lab.waitFor(work.issueId, '오너', 'reported', 60_000); return work; },
    stop: (work) => lab.api(`/api/assignments/${work.id}/stop`, {}),
    undo: (work) => lab.api('/api/undo', { issueId: work.issueId }),
    revert: (undo) => lab.api(`/api/undo/${undo.id}/revert`, {}),
    text: (file) => lab.read(file)?.toString() ?? null,
  };
  return x;
}

const BUSY = /실행 중인 배정 #\d+ .*다시 해 주세요/;

describe('되돌리기 거부', { concurrency: 2 }, () => {
  test('멈춘 배정이 아직 끝나지 않은 동안 그 경로의 되돌리기와 취소만 거부하고, 서버를 껐다 켜도 그대로이며, 끝나면 된다', { timeout: 240_000 }, async (t) => {
    const files = { 'src/a/edit.txt': '처음 a\n', 'src/b/edit.txt': '처음 b\n' };
    const x = await hub(t, { files });
    const { lab } = x;
    const one = await x.whole('src/a');
    const [fixed, first] = [x.text('src/a/edit.txt'), files['src/a/edit.txt']];
    const undone = await x.undo(one);
    assert.equal(x.text('src/a/edit.txt'), first);
    const two = await x.whole('src/b'); // 다른 경로
    x.put('hold');
    // 같은 폴더를 맡은 배정. 같은 파일을 또 고치므로 되돌리기 취소는 그것까지 되돌린 뒤에 된다
    const slow = await x.begin('src/a');
    assert.notEqual(x.text('src/a/edit.txt'), first);
    await assert.rejects(x.revert(undone), BUSY, '도는 중');
    process.kill(x.state(slow.runId).relayPid); // 멈춘 뒤 끝났다고 적힐 때까지 20초쯤 걸리게 한다
    await x.stop(slow);
    const refused = async (when) => {
      const before = x.text('src/a/edit.txt');
      assert.equal(x.row(slow.runId).ended_at, null, `${when}: 아직 끝나지 않았다`);
      await assert.rejects(x.revert(undone), BUSY, `${when}: 취소`);
      await assert.rejects(lab.api('/api/undo', { issueId: one.issueId, file: 'src/a/edit.txt', force: true }), /되돌릴 변경이 없습니다/, `${when}: 이미 되돌린 것`);
      assert.equal(x.text('src/a/edit.txt'), before);
    };
    await refused('멈춘 직후');
    // 겹치지 않는 경로는 막지 않는다
    const other = await x.undo(two);
    assert.equal(x.text('src/b/edit.txt'), files['src/b/edit.txt']);
    await x.revert(other);
    await lab.down();
    await lab.up();
    await refused('서버를 껐다 켠 뒤');
    await x.ended(slow.runId);
    assert.deepEqual((await x.undo(slow)).restored, ['src/a/edit.txt']);
    assert.equal(x.text('src/a/edit.txt'), first);
    await x.revert(undone);
    assert.equal(x.text('src/a/edit.txt'), fixed);
  });

  test('평소 멈추기: 되돌리기가 처음 받아들여진 때에는 실행이 이미 끝나 있다', { timeout: 120_000 }, async (t) => {
    const x = await hub(t, { files: { 'src/a/edit.txt': '처음\n' } });
    await x.whole('src/a');
    const before = x.text('src/a/edit.txt');
    x.put('hold');
    const work = await x.begin('src/a');
    const { cliPid } = x.state(work.runId);
    await x.stop(work);
    let refused = 0;
    const seen = await until(async () => {
      try { await x.undo(work); return { ended: x.row(work.runId).ended_at, alive: (() => { try { process.kill(cliPid, 0); return true; } catch { return false; } })() }; } catch (error) {
        if (!BUSY.test(error.message) && !/되돌릴 변경이 없습니다/.test(error.message)) throw error;
        refused += 1;
        return null;
      }
    }, '되돌리기가 됨');
    t.diagnostic(`그 전에 ${refused}번 거부`);
    assert.ok(refused > 0, '멈춘 직후에는 거부한다');
    assert.ok(seen.ended && !seen.alive);
    assert.equal(x.text('src/a/edit.txt'), before);
  });
});

// 고치기 전 파일. 줄바꿈이 섞이고 .gitattributes 가 줄바꿈을 바꾸려 해도 한 글자도 달라지면 안 된다
const COUNT = 200;
const original = (n) => (n % 7 === 3 ? Buffer.from([n % 256, 0, 13, 10, 200]) : Buffer.from(n % 2 ? `원본 ${n}\r\n둘째\r\n` : `원본 ${n}\n둘째\n`));
const FILES = { '.gitattributes': '* text=auto\n', 'src/a/edit.txt': '처음\r\n', ...Object.fromEntries(Array.from({ length: COUNT }, (_, n) => [`src/a/${n}.txt`, original(n)])) };

describe('모으는 도중 끊김', { concurrency: 1 }, () => {
  const spin = async (check, what) => { const end = Date.now() + 60_000; while (!check()) { if (Date.now() > end) throw new Error(`시간 안에 되지 않음: ${what}`); await new Promise(setImmediate); } };
  const MOMENTS = [
    ['git 이 담는 순간 중계가 죽음', { wait: 0 }],
    ['내용을 꺼내는 중에 중계가 죽음', { wait: 700 }],
    ['멈춘 배정을 모으는 중에 중계가 죽음', { wait: 300, stop: true }],
    ['중계가 죽고, 서버도 다시 모으다가 죽음', { wait: 300, server: true }],
  ];
  for (const [name, { wait, stop, server }] of MOMENTS) {
    test(name, { timeout: 240_000 }, async (t) => {
      const x = await hub(t, { files: FILES });
      const { lab } = x;
      const list = () => Object.fromEntries(fs.readdirSync(path.join(lab.project, 'src/a')).sort().map((file) => [file, lab.read(`src/a/${file}`).toString('hex')]));
      const first = list();
      for (const flag of ['many', 'hold']) x.put(flag);
      const work = await x.begin('src/a');
      const { relayPid } = x.state(work.runId);
      const changed = list();
      const [index, exit] = [x.dir(work.runId, 'after.index'), x.dir(work.runId, 'exit.json')];
      if (stop) await x.stop(work); else x.put('go');
      await spin(() => fs.existsSync(`${index}.lock`) || fs.existsSync(index), '모으기 시작');
      await sleep(wait);
      process.kill(relayPid);
      assert.ok(!fs.existsSync(exit), '모으는 도중에 끊었다');
      if (server) {
        const at = fs.existsSync(index) ? fs.statSync(index).mtimeMs : 0;
        const died = Date.now();
        // 서버가 다시 모으기 시작하면 색인을 새로 베낀다. 시각을 그대로 두고 베끼므로 만든 때로 본다
        await until(() => { try { const stat = fs.statSync(index); return stat.ctimeMs > died + 5000 || stat.mtimeMs > Math.max(at, died + 5000); } catch { return false; } }, '서버가 다시 모으기 시작', 60_000);
        await sleep(200);
        await lab.down();
        assert.equal(x.row(work.runId).ended_at, null, '서버도 모으는 도중에 끊었다');
        await lab.up();
      }
      await x.ended(work.runId);
      const names = [...new Set([...Object.keys(first), ...Object.keys(changed)])].filter((file) => first[file] !== changed[file]).map((file) => `src/a/${file}`).sort();
      assert.ok(names.length > COUNT);
      const rows = lab.db('SELECT path, lost FROM snapshots WHERE run_id = ?', work.runId);
      assert.deepEqual(rows.map((row) => row.path).sort(), names, '고친 파일이 빠짐없이, 한 번씩만 적힌다');
      assert.deepEqual(rows.filter((row) => row.lost), []);
      assert.ok(!/견주지 못/.test(lab.stderr), lab.stderr);
      // 이어서 돈 실행까지 끝난 뒤에 되돌려 본다
      await until(() => !lab.db("SELECT 1 AS x FROM runs WHERE ended_at IS NULL").length && !lab.db("SELECT 1 AS x FROM assignments WHERE status IN ('queued', 'running')").length, '모두 끝남', 60_000);
      const undo = await x.undo(work);
      assert.deepEqual(undo.lost, []);
      assert.deepEqual(list(), first, '되돌리면 처음과 한 글자도 다르지 않다');
      await x.revert(undo);
      assert.deepEqual(list(), changed, '취소하면 고친 것과 한 글자도 다르지 않다');
    });
  }

  test('끝내 모으지 못하면 까닭을 서버 기록에 남기고, 편집 도구로 고친 것은 남긴다', { timeout: 120_000 }, async (t) => {
    const x = await hub(t, { files: { 'src/a/edit.txt': '처음\n' } });
    x.put('broken');
    const work = await x.whole('src/a');
    assert.match(x.lab.stderr, new RegExp(`실행 #${work.runId} 의 바뀐 파일을 견주지 못함: .*tree\\.index`));
    assert.deepEqual(x.lab.db('SELECT path, lost FROM snapshots WHERE run_id = ?', work.runId).map((row) => [row.path, Boolean(row.lost)]), [['src/a/edit.txt', false]]);
    await x.undo(work);
    assert.equal(x.text('src/a/edit.txt'), '처음\n');
  });
});
