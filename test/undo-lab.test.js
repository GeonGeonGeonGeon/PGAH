// 멈춘 뒤의 되돌리기, 한 배정만 멈추기, closed_at 이 없던 DB 에서 넘어오기를 진짜 서버로 본다. CLI 만 대본이라 토큰을 쓰지 않는다.
// 기본 거절과 중계가 죽는 경우는 process-undo·process-recheck·stop-check 가 본다. 여기서는 부모 없는 스크립트, 앞 턴이 남긴 스크립트, 맡은 경로 밖의 파일, 상관없는 프로그램, 되돌린 파일을 다시 고친 것을 본다.
// todo 로 둔 시험은 지금 어긋나 있는 것이다. 고치면 todo 를 뗀다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../server/store/schema.js';
import { sleep, until } from './lab.js';
import { WAIT, alive, slash, undoLab } from './undo-lab.js';

const FIRST = '원본\r\n';
const TIME = { timeout: 300_000 };
const WINDOWS = process.platform !== 'win32' && '윈도우의 Git Bash 가 남기는 스크립트를 본다';

// 그 구조의 빈 DB 를 만들어 그때 있던 칸만 옮긴다. 뒤에 구조가 더 늘어도 같은 모양이다. 지금 DB 는 new 로 붙어 있다
function older(lab, version) {
  const file = path.join(lab.data, 'hub.db');
  const made = path.join(lab.base, `old-${version}.db`);
  const db = new DatabaseSync(made);
  db.exec('PRAGMA foreign_keys = OFF; CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  MIGRATIONS.slice(0, version).forEach((sql, index) => { db.exec(sql); db.prepare('INSERT INTO schema_version VALUES (?, 1)').run(index + 1); });
  db.exec(`ATTACH '${file.replaceAll("'", "''")}' AS new`);
  const columns = (where, table) => db.prepare(`SELECT name FROM pragma_table_info('${table}', '${where}')`).all().map((item) => item.name);
  for (const { name } of db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT IN ('schema_version', 'sqlite_sequence')").all()) {
    const both = columns('main', name).filter((column) => columns('new', name).includes(column)).join(', ');
    db.exec(`INSERT INTO main.${name} (${both}) SELECT ${both} FROM new.${name}`);
  }
  return { file, made, db, columns };
}

describe('멈춘 뒤의 되돌리기와 넘어오기', { concurrency: 3 }, () => {
  for (const how of ['orphan', 'bare']) {
    test(`부모가 먼저 끝난 스크립트${how === 'bare' ? '(환경변수도 비움)' : ''}: 멈춘 직후에는 까닭을 알리며 거절하고, 받아들인 뒤에는 되돌린 파일이 그대로다`, { ...TIME, skip: WINDOWS }, async (t) => {
      const x = await undoLab(t, {
        처음: { to: '가', paths: ['src/a', 'web'], edits: { 'src/a/x.txt': '고침', 'web/other.txt': '고침' } },
        계속: { to: '가', paths: ['src/a'], loops: [{ file: 'src/a/x.txt', how }], then: 'wait' },
      }, { files: { 'src/a/x.txt': FIRST, 'web/other.txt': FIRST } });
      const id = await x.ask('처음'); await x.accepted('처음');
      await x.lab.waitFor(id, '오너', 'reported', WAIT);
      await x.more(id, '계속'); await x.ready('계속'); await x.looping('계속');
      await x.stop('계속');
      const { items } = await x.preview({ issueId: id });
      const busy = items.find((item) => item.path === 'src/a/x.txt');
      assert.equal(busy.state, 'busy');
      assert.match(busy.why, /멈춘 AI 가 아직 꺼지는 중이라 .*저절로 꺼지니 잠시 뒤에 다시 해 주세요/);
      // 그 AI 와 상관없는 파일은 막힌 동안에도 하나씩 되돌릴 수 있다
      assert.equal(items.find((item) => item.path === 'web/other.txt').state, 'ready');
      const { ms, whys, restored } = await x.opened({ issueId: id });
      t.diagnostic(`멈춘 뒤 ${ms}ms 만에 풀림, 거절한 까닭 ${whys.length}가지`);
      assert.ok(whys.length && whys.every((why) => /꺼지는 중/.test(why)), `거절한 까닭: ${JSON.stringify(whys)}`);
      assert.deepEqual(restored.toSorted(), ['src/a/x.txt', 'web/other.txt']);
      assert.equal(x.text('web/other.txt'), FIRST);
      assert.equal(await x.kept('src/a/x.txt', FIRST), FIRST, '되돌린 파일을 스크립트가 다시 바꿨다');
      assert.ok(!await x.writing('계속'), '스크립트가 남아 있다');
      assert.equal(x.trouble(), '');
    });
  }

  test('AI 가 꺼지는 동안 상관없는 파일을 되돌리면, 그것이 AI 의 변경으로 적히지 않고 문제 전체를 되돌려도 되살아나지 않는다', TIME, async (t) => {
    const x = await undoLab(t, {
      처음: { to: '가', paths: ['src/a', 'web'], edits: { 'src/a/x.txt': '고침', 'web/other.txt': '고침' } },
      계속: { to: '가', paths: ['src/a'], edits: { 'src/a/x.txt': '또 고침' }, then: 'wait' },
    }, { files: { 'src/a/x.txt': FIRST, 'web/other.txt': FIRST } });
    const id = await x.ask('처음'); await x.accepted('처음');
    await x.lab.waitFor(id, '오너', 'reported', WAIT);
    await x.more(id, '계속'); await x.ready('계속');
    await x.stop('계속');
    assert.deepEqual((await x.undo({ issueId: id, file: 'web/other.txt' })).restored, ['web/other.txt'], '상관없는 파일은 막힌 동안에도 되돌릴 수 있다');
    assert.equal(x.text('web/other.txt'), FIRST);
    await x.ended('계속');
    const by = (await x.lab.api(`/api/issues/${id}/changes`)).files.map((file) => [file.path, file.state, file.by.map((one) => one.goal)]);
    t.diagnostic(`되돌린 뒤의 변경 기록: ${JSON.stringify(by)}`);
    await x.opened({ issueId: id });
    assert.equal(x.text('src/a/x.txt'), FIRST);
    assert.equal(x.text('web/other.txt'), FIRST, '되돌려 둔 파일이 AI 가 고친 내용으로 되살아났다');
  });

  test('같은 배정의 앞 턴이 뒤에 띄워 둔 스크립트도, 배정을 멈추고 되돌린 뒤에는 파일을 바꾸지 않는다', { ...TIME, skip: WINDOWS }, async (t) => {
    const x = await undoLab(t, {
      두턴: { to: '가', paths: ['src/a'], edits: { 'src/a/x.txt': '고침' }, loops: [{ file: 'src/a/x.txt', how: 'orphan' }], then: 'silent' },
    }, { files: { 'src/a/x.txt': FIRST } });
    const id = await x.ask('두턴'); await x.ready('두턴');
    assert.equal(x.runs('두턴').length, 2, '둘째 턴을 돌고 있다');
    assert.ok(await x.writing('두턴'), '첫 턴의 스크립트가 아직 쓴다');
    await x.stop('두턴');
    const { ms, restored } = await x.opened({ issueId: id });
    t.diagnostic(`멈춘 뒤 ${ms}ms 만에 되돌림`);
    assert.deepEqual(restored, ['src/a/x.txt']);
    assert.equal(await x.kept('src/a/x.txt', FIRST), FIRST, '되돌린 파일을 앞 턴의 스크립트가 다시 바꿨다');
  });

  test('답을 기다리느라 도는 턴이 없는 배정을 멈춰도 띄워 둔 스크립트가 끝나고, 똑같이 기다리는 옆 배정의 것은 그대로 돈다', { ...TIME, skip: WINDOWS }, async (t) => {
    const job = (to, dir) => ({ to, paths: [dir], edits: { [`${dir}/x.txt`]: '고침' }, loops: [{ file: `${dir}/x.txt`, how: 'orphan' }], then: 'ask' });
    const x = await undoLab(t, { 물음: job('가', 'src/a'), 옆물음: job('나', 'src/b') }, { files: { 'src/a/x.txt': FIRST, 'src/b/x.txt': FIRST } });
    const id = await x.ask('물음', '옆물음');
    await Promise.all(['물음', '옆물음'].map((name) => until(() => { if (x.trouble()) throw new Error(x.trouble()); return x.find(name)?.status === 'waiting_answer' && x.runs(name).every((run) => run.ended_at); }, `${name} 이 답을 기다림`, WAIT)));
    assert.ok(await x.writing('물음') && await x.writing('옆물음'), '턴이 끝나도 스크립트는 쓴다');
    await x.stop('물음');
    const scope = { issueId: id, assignmentId: x.find('물음').id };
    const { whys } = await x.opened(scope);
    assert.ok(whys.length && whys.every((why) => /꺼지는 중/.test(why)), `거절한 까닭: ${JSON.stringify(whys)}`);
    assert.equal(await x.kept('src/a/x.txt', FIRST), FIRST, '되돌린 파일을 스크립트가 다시 바꿨다');
    assert.deepEqual([await x.writing('물음'), await x.writing('옆물음')], [false, true]);
  });

  test('맡은 경로 밖의 파일도, 멈춘 AI 의 스크립트가 아직 고치는 동안에는 되돌리기를 거절한다', { ...TIME, skip: WINDOWS }, async (t) => {
    const loops = [{ file: 'web/gen.txt', how: 'front' }];
    const x = await undoLab(t, {
      처음: { to: '가', paths: ['web'], edits: { 'web/gen.txt': '고침' } },
      밖: { to: '가', paths: ['src/a'], loops, then: 'wait' },
    }, { files: { 'web/gen.txt': FIRST } });
    const id = await x.ask('처음'); await x.accepted('처음');
    await x.lab.waitFor(id, '오너', 'reported', WAIT);
    await x.more(id, '밖'); await x.looping('밖');
    await x.stop('밖');
    const { items: [item] } = await x.preview({ issueId: id });
    t.diagnostic(`멈춘 직후 ${item.state}, 실행은 ${x.runs('밖')[0].ended_at ? '끝남' : '꺼지는 중'}`);
    const { restored } = await x.opened({ issueId: id });
    assert.deepEqual(restored, ['web/gen.txt']);
    assert.equal(await x.kept('web/gen.txt', FIRST), FIRST, '되돌린 파일을 멈춘 AI 의 스크립트가 다시 바꿨다');
  });

  test('배정 둘을 한꺼번에 멈춰도 다른 배정의 AI 와 스크립트, 허브, 다른 허브의 일, 사용자가 켠 프로그램은 그대로 돈다', { ...TIME, skip: WINDOWS }, async (t) => {
    const loops = (dir) => ['orphan', 'bare'].map((how, index) => ({ file: `${dir}/${index}.txt`, how }));
    const job = (to, dir) => ({ to, paths: [dir], loops: loops(dir), then: 'wait' });
    const plan = { 하나: job('가', 'src/a'), 둘: job('나', 'src/b'), 남음: job('다', 'src/c') };
    const files = Object.fromEntries(['a', 'b', 'c'].map((dir) => [`src/${dir}/first.txt`, FIRST]));
    const [x, y] = await Promise.all([undoLab(t, plan, { files }), undoLab(t, { 남의일: job('가', 'src/a') }, { files })]);
    const id = await x.ask('하나', '둘', '남음');
    await y.ask('남의일');
    await Promise.all([...['하나', '둘', '남음'].flatMap((name) => [x.ready(name), x.looping(name), x.looping(name, 1)]), y.ready('남의일'), y.looping('남의일'), y.looping('남의일', 1)]);
    const [run] = x.runs('하나');

    // 사용자가 켠 것: 같은 폴더에서 도는 node(명령줄에 멈출 실행의 폴더가 적혀 있다)와, 같은 스크립트를 돌리는 부모 없는 bash
    const env = { ...process.env }; delete env.HUB_RUN_DIR;
    const user = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', x.dir(run)], { cwd: x.lab.project, env, windowsHide: true, stdio: 'ignore' });
    t.after(() => user.kill());
    spawn('bash', ['-c', `(bash "${slash(x.at('loop.sh'))}" user.txt "${slash(x.at('beats-사용자-0'))}" "${slash(x.at('quit'))}" >/dev/null 2>&1 &); true`], { cwd: x.lab.project, env, windowsHide: true, stdio: 'ignore' });
    await x.looping('사용자');

    const health = async (one) => (await (await fetch(`${one.lab.url}/health`)).json()).pid;
    const hubs = [await health(x), await health(y)];
    const others = [x.pids(x.runs('남음')[0]), y.pids(y.runs('남의일')[0])].flatMap((state) => [state.relayPid, state.cliPid]);
    const gone = ['하나', '둘'].flatMap((name) => { const state = x.pids(x.runs(name)[0]); return [state.relayPid, state.cliPid]; });
    await Promise.all([x.stop('하나'), x.stop('둘')]);
    await Promise.all([x.ended('하나'), x.ended('둘')]);
    await until(() => !gone.some(alive), '멈춘 AI 와 중계가 사라짐', WAIT);

    const writes = async () => Object.fromEntries(await Promise.all([['하나', x], ['둘', x], ['남음', x], ['남의일', y]].flatMap(([name, one]) => [0, 1].map(async (index) => [`${name} ${index}`, await one.writing(name, index)])).concat([x.writing('사용자').then((on) => ['사용자', on])])));
    assert.deepEqual(await writes(), { '하나 0': false, '하나 1': false, '둘 0': false, '둘 1': false, '남음 0': true, '남음 1': true, '남의일 0': true, '남의일 1': true, 사용자: true });
    assert.deepEqual([...others, user.pid].map(alive), [true, true, true, true, true]);
    assert.deepEqual([await health(x), await health(y)], hubs, '두 허브 모두 같은 프로세스다');
    assert.equal(x.find('남음').status, 'running'); assert.equal(y.find('남의일').status, 'running');
    assert.equal(x.runs('남음').length, 1, '끊겨 다시 시작하지도 않았다');

    // 멈춘 둘의 시간은 멈추고 문제의 시간은 남은 일 때문에 계속 간다
    const view = await x.lab.view(id);
    const spent = (name) => view.assignments.find((item) => item.id === x.find(name).id).spent.since;
    assert.deepEqual([spent('하나'), spent('둘')], [null, null]);
    assert.ok(spent('남음') && view.issue.spent.since);
    // 남은 일은 끝까지 간다
    fs.writeFileSync(x.at('quit'), ''); fs.writeFileSync(x.at('go-남음'), '');
    await x.accepted('남음');
  });

  test('뒤에 띄워 둔 스크립트가 고친 파일은 띄운 배정에 적히고, 그동안 명령을 돌린 옆 배정을 되돌려도 그대로다', { ...TIME, skip: WINDOWS }, async (t) => {
    const job = (to, dir) => ({ to, paths: [dir], loops: [{ file: `${dir}/x.txt`, how: 'orphan' }], then: 'wait' });
    const x = await undoLab(t, { 앞: job('가', 'src/a'), 뒤: job('나', 'src/b') }, { files: { 'src/a/x.txt': FIRST, 'src/b/x.txt': FIRST } });
    const first = await x.ask('앞'); await x.ready('앞'); await x.looping('앞');
    const second = await x.ask('뒤'); await x.ready('뒤'); await x.looping('뒤');
    const seats = x.lab.db('SELECT a.goal, s.path FROM seats s JOIN assignments a ON a.id = s.assignment_id WHERE s.released_at IS NULL');
    await x.stop('뒤'); await x.ended('뒤');
    const shown = (await x.preview({ issueId: second })).items.map((item) => [item.path, item.state]); // '앞' 은 아직 돈다
    await x.stop('앞'); await x.ended('앞');
    const by = async (id) => (await x.lab.api(`/api/issues/${id}/changes`)).files.map((file) => file.path);
    const told = [await by(first), await by(second)];
    const { restored } = await x.opened({ issueId: second });
    t.diagnostic(`자리 ${JSON.stringify(seats)} · 앞이 도는 동안 뒤의 되돌리기 ${JSON.stringify(shown)} · 적힌 것(앞, 뒤) ${JSON.stringify(told)} · 뒤를 되돌리니 바뀐 것 ${JSON.stringify(restored)}, 앞의 파일은 ${JSON.stringify(x.text('src/a/x.txt'))}`);
    assert.deepEqual(told, [['src/a/x.txt'], ['src/b/x.txt']], '고친 것은 고친 배정에만 적힌다');
    assert.deepEqual([shown, restored], [[['src/b/x.txt', 'ready']], ['src/b/x.txt']], '되돌리라고 한 배정의 파일만 되돌린다');
  });

  test('작업자 하나나 담당을 멈춰도, 같은 담당의 다른 배정과 정상으로 끝난 턴이 켜 둔 스크립트는 그대로 돈다', { ...TIME, skip: WINDOWS }, async (t) => {
    const job = (to, dir, more) => ({ to, paths: [dir], loops: [{ file: `${dir}/x.txt`, how: 'orphan' }], ...more });
    const x = await undoLab(t, {
      끝난일: job('가', 'src/a'), 나란히: job('가', 'src/c', { then: 'silent' }),
      큰일: job('가', 'src/b', { workers: ['작업1', '작업2'] }), 작업1: job(null, 'src/b/one', { then: 'wait' }), 작업2: job(null, 'src/b/two', { then: 'wait' }),
    }, { files: Object.fromEntries(['a', 'b', 'b/one', 'b/two', 'c'].map((dir) => [`src/${dir}/x.txt`, FIRST])) });
    await x.ask('끝난일'); await x.accepted('끝난일');
    await x.ask('큰일'); await x.ask('나란히');
    await Promise.all(['작업1', '작업2', '나란히'].map(x.ready));
    await until(() => x.find('큰일').status === 'waiting_children' && x.runs('큰일').every((run) => run.ended_at), '담당이 작업자를 기다림', WAIT);
    assert.equal(x.runs('나란히').length, 2, '다음 턴이 시작해도');
    const names = ['끝난일', '큰일', '작업1', '작업2', '나란히'];
    const writes = async () => (await Promise.all(names.map(async (name) => [name, await x.writing(name)]))).filter(([, on]) => on).map(([name]) => name);
    assert.deepEqual(await writes(), names, '앞 턴이 켜 둔 것이 그대로 돈다');
    const others = ['작업2', '나란히'].flatMap((name) => { const state = x.pids(x.runs(name).at(-1)); return [state.relayPid, state.cliPid]; });
    await x.stop('작업1'); await x.ended('작업1');
    assert.deepEqual(await writes(), ['끝난일', '큰일', '작업2', '나란히'], '작업자 하나만 멈췄다');
    assert.deepEqual(others.map(alive), [true, true, true, true]);
    await x.stop('큰일'); await x.ended('작업2'); await x.ended('큰일');
    await until(async () => !await x.writing('큰일'), '담당의 스크립트가 끝남', WAIT);
    assert.deepEqual(await writes(), ['끝난일', '나란히'], '담당을 멈추면 그 아래까지만 끝난다');
    assert.deepEqual(others.slice(2).map(alive), [true, true]);
    // 켜 둔 스크립트가 도는 것은 AI 가 일한 시간이 아니다
    const views = (await Promise.all([...new Set(names.map((name) => x.find(name).issue_id))].map((id) => x.lab.view(id)))).flatMap((view) => view.assignments);
    const spent = (name) => views.find((item) => item.id === x.find(name).id).spent;
    assert.deepEqual(names.filter((name) => spent(name).since !== null), ['나란히']);
    assert.equal(spent('끝난일').ms, x.runs('끝난일').reduce((sum, run) => sum + run.ended_at - run.started_at, 0));
    x.mark('go-나란히'); await x.accepted('나란히');
    assert.deepEqual(await writes(), ['끝난일', '나란히'], '멈추지 않고 끝난 배정이 켜 둔 것은 남는다');
  });

  test('도는 턴이 없는 배정을 멈춘 바로 뒤에 허브가 꺼졌다 켜져도, 띄워 둔 스크립트가 되돌린 파일을 다시 바꾸지 않는다', { ...TIME, skip: WINDOWS }, async (t) => {
    const x = await undoLab(t, { 물음: { to: '가', paths: ['src/a'], edits: { 'src/a/x.txt': '고침' }, loops: [{ file: 'src/a/x.txt', how: 'orphan' }], then: 'ask' } }, { files: { 'src/a/x.txt': FIRST } });
    const id = await x.ask('물음');
    await until(() => x.find('물음')?.status === 'waiting_answer' && x.runs('물음').every((run) => run.ended_at), '답을 기다림', WAIT);
    await x.stop('물음'); await x.lab.down(); await x.lab.up();
    const { ms, whys } = await x.opened({ issueId: id });
    t.diagnostic(`켠 뒤 ${ms}ms 만에 되돌림, 거절한 까닭 ${whys.length}가지`);
    assert.equal(await x.kept('src/a/x.txt', FIRST, 5000), FIRST, '되돌린 파일을 스크립트가 다시 바꿨다');
  });

  test('멈춘 바로 뒤에 꺼졌다 켜진 허브는 멈춘 배정의 스크립트만 끝내고, 옆 배정의 것과 사용자가 켠 것은 그대로 둔다', { ...TIME, skip: WINDOWS }, async (t) => {
    const job = (to, dir) => ({ to, paths: [dir], loops: [{ file: `${dir}/x.txt`, how: 'orphan' }], then: 'ask' });
    const x = await undoLab(t, { 물음: job('가', 'src/a'), 옆물음: job('나', 'src/b') }, { files: { 'src/a/x.txt': FIRST, 'src/b/x.txt': FIRST } });
    await x.ask('물음', '옆물음');
    await Promise.all(['물음', '옆물음'].map((name) => until(() => x.find(name)?.status === 'waiting_answer' && x.runs(name).every((run) => run.ended_at), `${name} 이 답을 기다림`, WAIT)));
    // 사용자가 켠 것: 같은 스크립트를 돌리는 부모 없는 bash 와, 명령줄에 멈출 실행의 폴더가 적힌 node
    const env = { ...process.env }; delete env.HUB_RUN_DIR;
    const user = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', x.dir(x.runs('물음')[0])], { cwd: x.lab.project, env, windowsHide: true, stdio: 'ignore' });
    t.after(() => user.kill());
    spawn('bash', ['-c', `(bash "${slash(x.at('loop.sh'))}" user.txt "${slash(x.at('beats-사용자-0'))}" "${slash(x.at('quit'))}" >/dev/null 2>&1 &); true`], { cwd: x.lab.project, env, windowsHide: true, stdio: 'ignore' });
    await x.looping('사용자');
    await x.stop('물음'); await x.lab.down();
    assert.deepEqual(x.lab.db("SELECT key FROM settings WHERE key = 'sweeping' AND value_json <> '[]'").length, 1, '끝내는 중이라고 적혀 있다');
    await x.lab.up();
    await until(async () => !await x.writing('물음'), '멈춘 배정의 스크립트가 끝남', WAIT);
    await until(() => x.lab.db("SELECT key FROM settings WHERE key = 'sweeping' AND value_json = '[]'").length, '다 끝냈다고 적힘', WAIT);
    assert.deepEqual([await x.writing('옆물음'), await x.writing('사용자'), alive(user.pid)], [true, true, true]);
    assert.equal(x.find('옆물음').status, 'waiting_answer');
  });

  const waiting = (x, name) => until(() => { if (x.trouble()) throw new Error(x.trouble()); return x.find(name)?.status === 'waiting_answer' && x.runs(name).every((run) => run.ended_at); }, `${name} 이 답을 기다림`, WAIT);

  test('끝내는 도중에 허브를 거듭 껐다 켜고 그 사이 다른 배정도 멈춰도, 멈춘 것만 모두 끝나고 되돌리기가 풀린다', { ...TIME, skip: WINDOWS }, async (t) => {
    const job = (to, dir) => ({ to, paths: [dir], edits: { [`${dir}/x.txt`]: '고침' }, loops: [{ file: `${dir}/x.txt`, how: 'orphan' }], then: 'ask' });
    const x = await undoLab(t, { 물음: job('가', 'src/a'), 늦게: job('나', 'src/b'), 옆물음: job('다', 'src/c') }, { files: Object.fromEntries(['a', 'b', 'c'].map((dir) => [`src/${dir}/x.txt`, FIRST])) });
    const id = await x.ask('물음', '늦게', '옆물음');
    await Promise.all(['물음', '늦게', '옆물음'].map((name) => waiting(x, name)));
    const left = [];
    await x.stop('물음'); await x.lab.down(); left.push(x.sweeping().length);
    await x.lab.up(); await x.stop('늦게'); await x.lab.down(); left.push(x.sweeping().length);
    for (let count = 0; count < 2; count += 1) { await x.lab.up(); await x.lab.down(); left.push(x.sweeping().length); }
    await x.lab.up();
    for (const [name, dir] of [['물음', 'a'], ['늦게', 'b']]) {
      const { ms, whys } = await x.opened({ issueId: id, assignmentId: x.find(name).id });
      assert.ok(whys.every((why) => /꺼지는 중/.test(why)), JSON.stringify(whys));
      t.diagnostic(`${name}: 마지막으로 켠 뒤 ${ms}ms 만에 되돌림`);
      assert.equal(await x.kept(`src/${dir}/x.txt`, FIRST), FIRST, '되돌린 파일을 스크립트가 다시 바꿨다');
    }
    t.diagnostic(`끌 때마다 남아 있던 것 ${left.join(', ')}개`);
    assert.equal(left[0], 1, '끝내는 도중에 껐다');
    assert.deepEqual(x.sweeping(), []);
    assert.deepEqual([await x.writing('물음'), await x.writing('늦게'), await x.writing('옆물음')], [false, false, true]);
    assert.equal(x.lab.stderr, '');
  });

  test('적힌 실행이 이미 끝났거나 폴더가 없거나 그 번호를 다른 프로그램이 쓰고 있어도, 아무것도 끄지 않고 되돌리기가 풀린다', { ...TIME, skip: WINDOWS }, async (t) => {
    const job = (to, dir) => ({ to, paths: [dir], edits: { [`${dir}/x.txt`]: '고침' }, loops: [{ file: `${dir}/x.txt`, how: 'orphan' }], then: 'ask' });
    const files = Object.fromEntries(['a', 'b', 'c'].map((dir) => [`src/${dir}/x.txt`, FIRST]));
    // 다른 허브도 같은 실행 번호들로 스크립트를 띄워 둔다
    const [x, y] = await Promise.all([undoLab(t, { 물음: job('가', 'src/a'), 지움: job('나', 'src/b') }, { files }), undoLab(t, { 물음: job('가', 'src/a'), 지움: job('나', 'src/b') }, { files })]);
    const [id] = await Promise.all([x.ask('물음', '지움'), y.ask('물음', '지움')]);
    await Promise.all([x, y].flatMap((one) => ['물음', '지움'].map((name) => waiting(one, name))));
    const runs = ['물음', '지움'].flatMap((name) => x.runs(name));
    assert.deepEqual(['물음', '지움'].flatMap((name) => y.runs(name)).map((run) => run.id).toSorted(), runs.map((run) => run.id).toSorted(), '두 허브의 실행 번호가 같다');
    x.mark('quit'); await sleep(1000); // 스크립트는 스스로 끝났다
    const env = { ...process.env }; delete env.HUB_RUN_DIR;
    // 명령줄에 시험 폴더가 적혀 있어야 시험이 도중에 끝나도 정리(lab.js 의 clear)가 끈다. 안 그러면 폴더를 붙잡아 시험이 끝나지 않는다
    const user = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', x.dir(runs[0])], { cwd: path.dirname(x.lab.base), env, windowsHide: true, stdio: 'ignore' });
    t.after(() => user.kill());
    const born = Date.now();
    await x.stop('물음'); await x.stop('지움'); await x.lab.down();
    // 적힌 번호를 사용자의 프로그램이 쓰게 되었다. 시작한 때까지 같게 적어 가장 헷갈리게 한다
    const state = path.join(x.dir(x.runs('물음')[0]), 'state.json');
    fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), relayPid: user.pid, cliPid: user.pid, cliStartedAt: born }));
    for (const run of x.runs('지움')) fs.rmSync(x.dir(run), { recursive: true });
    const db = new DatabaseSync(path.join(x.lab.data, 'hub.db'));
    db.prepare("INSERT INTO settings (key, value_json) VALUES ('sweeping', ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json").run(JSON.stringify([{ ids: [x.find('물음').id, x.find('지움').id, 999_999], runs: [...runs.map((run) => run.id), 999_999] }]));
    db.close();
    await x.lab.up();
    const { ms, restored } = await x.opened({ issueId: id });
    t.diagnostic(`켠 뒤 ${ms}ms 만에 되돌림`);
    assert.deepEqual(restored.toSorted(), ['src/a/x.txt', 'src/b/x.txt']);
    assert.deepEqual(x.sweeping(), []);
    assert.ok(alive(user.pid), '사용자의 프로그램은 그대로다');
    assert.deepEqual([await y.writing('물음'), await y.writing('지움')], [true, true], '다른 허브의 같은 번호는 그대로다');
    assert.equal(x.lab.stderr, '');
  });

  test('뒤에 띄워 둔 것이 있는 배정의 수정을 옆이 거듭 덮고 지워도, 양쪽이 듣고 남긴 내용으로 되살릴 수 있다', { ...TIME, skip: WINDOWS }, async (t) => {
    const x = await undoLab(t, {
      앞: { to: '가', paths: ['src/a'], edits: { 'src/a/x.txt': '앞의 수정', 'src/a/z.txt': '앞의 둘째' }, loops: [{ file: 'src/a/log.txt', how: 'orphan' }], then: 'wait', revive: true },
      뒤: { to: '나', paths: ['src/b'], steps: [{ write: ['src/a/x.txt', '망침'] }, { write: ['src/a/x.txt', '또 망침'] }, { drop: 'src/a/z.txt' }], then: 'wait' },
    }, { files: { 'src/a/x.txt': FIRST, 'src/a/z.txt': FIRST } });
    const id = await x.ask('앞'); await x.ready('앞'); await sleep(1000);
    const other = await x.ask('뒤'); await x.ready('뒤');
    t.diagnostic(`덮은 쪽: ${JSON.stringify(x.heard('뒤'))}`);
    assert.deepEqual([x.text('src/a/x.txt'), x.text('src/a/z.txt')], ['또 망침', null], '누구의 것인지 몰라 그대로 두었다');
    const kept = x.copies('앞');
    for (const copy of [['x.txt', '앞의 수정'], ['z.txt', '앞의 둘째']]) assert.ok(kept.some((item) => String(item) === String(copy)), `앞 내용이 남았다: ${JSON.stringify(kept)}`);
    for (const name of ['x.txt', 'z.txt']) assert.match(x.heard('뒤'), new RegExp(`- src/a/${name}: #${x.find('앞').id} `));
    // 쥔 쪽은 알려 준 사본만 보고 되살린다
    x.mark('go-앞'); await x.accepted('앞');
    t.diagnostic(`쥔 쪽: ${JSON.stringify(x.said('앞'))}`);
    assert.match(x.said('앞'), /네 수정이 사라졌으면 앞 내용을 보고 되살리세요/);
    assert.deepEqual([x.text('src/a/x.txt'), x.text('src/a/z.txt')], ['앞의 수정', '앞의 둘째']);
    // 되살린 것은 쥔 쪽의 변경이고, 그 문제를 되돌리면 처음으로 간다
    x.mark('go-뒤'); await x.accepted('뒤');
    const told = [await x.changes(id), await x.changes(other)];
    t.diagnostic(`적힌 것(앞, 뒤) ${JSON.stringify(told)}`);
    assert.deepEqual(told[0].filter(([file]) => /[xz].txt/.test(file)).map(([file, , by]) => [file, by]), [['src/a/x.txt', '앞'], ['src/a/z.txt', '앞']]);
    assert.ok(!told[1].some(([file]) => /src.a.[xz].txt/.test(file)), '덮은 쪽의 변경으로는 적지 않는다');
    // 정상으로 끝난 배정이 켜 둔 스크립트는 log.txt 를 계속 쓴다. 그 파일만 빼면 나머지는 되돌아간다
    await x.opened({ issueId: id, skip: ['src/a/log.txt'] });
    assert.deepEqual([x.text('src/a/x.txt'), x.text('src/a/z.txt')], [FIRST, FIRST]);
    assert.ok(await x.writing('앞'), '스크립트는 아직 쓴다');
    assert.deepEqual((await x.preview({ issueId: id })).items.map((item) => [item.path, item.state]), [['src/a/log.txt', 'stuck']], '계속 바뀌는 파일이 있어도 미리 보기가 열린다');
  });

  for (const behind of [false, true]) {
    test(`옆 배정의 스크립트가 쥔 파일을 덮으면 되돌려 놓거나 알린다${behind ? '(쥔 쪽이 다른 스크립트를 뒤에 띄워 두었을 때)' : ''}`, { ...TIME, skip: WINDOWS }, async (t) => {
      const x = await undoLab(t, {
        앞: { to: '가', paths: ['src/a'], edits: { 'src/a/x.txt': '앞의 수정' }, loops: behind ? [{ file: 'src/a/log.txt', how: 'orphan' }] : [], then: 'wait' },
        뒤: { to: '나', paths: ['src/b'], steps: [{ write: ['src/a/x.txt', '망침'] }], then: 'wait' },
      }, { files: { 'src/a/x.txt': FIRST } });
      await x.ask('앞'); await x.ready('앞'); await sleep(1000);
      await x.ask('뒤'); await x.ready('뒤');
      const [now, heard] = [x.text('src/a/x.txt'), x.heard('뒤')];
      const lost = x.lab.db("SELECT id FROM seat_notes WHERE kind IN ('lost', 'made', 'mine')").length;
      t.diagnostic(`남은 내용 ${JSON.stringify(now)}, 덮은 쪽이 들은 말 ${JSON.stringify(heard.slice(0, 80))}, 쥔 쪽에 알릴 것 ${lost}개`);
      assert.ok(now === '앞의 수정' || lost, '쥔 쪽의 수정이 말없이 사라졌다');
      if (behind) return;
      assert.equal(now, '앞의 수정', '뒤에 띄운 것이 없으면 되돌려 놓는다');
      assert.match(heard, /그쪽의 내용으로 되돌려 놓았습니다[^]*src\/a\/x.txt/);
      assert.deepEqual(x.copies('뒤'), [['x.txt', '망침']], '덮은 쪽이 쓴 내용도 남긴다');
    });
  }

  test('뒤에 띄워 둔 것이 있는 배정의 폴더를 옆의 스크립트가 고치면, 한 곳에만 적고 확실하지 않다고 남긴다', { ...TIME, skip: WINDOWS }, async (t) => {
    const x = await undoLab(t, {
      앞: { to: '가', paths: ['src/a'], loops: [{ file: 'src/a/log.txt', how: 'orphan' }], then: 'wait' },
      뒤: { to: '나', paths: ['src/b'], steps: [{ write: ['src/a/y.txt', '뒤가 고침'] }, { write: ['src/b/y.txt', '뒤가 고침'] }], then: 'wait' },
    }, { files: { 'src/a/y.txt': FIRST, 'src/b/y.txt': FIRST } });
    await x.ask('앞'); await x.ready('앞'); await x.looping('앞');
    await x.ask('뒤'); await x.ready('뒤');
    await x.stop('뒤'); await x.ended('뒤'); await x.stop('앞'); await x.ended('앞');
    const rows = x.lab.db("SELECT a.goal, s.path, s.unsure_json IS NOT NULL AS unsure FROM snapshots s JOIN assignments a ON a.id = s.assignment_id WHERE s.path LIKE '%y.txt' ORDER BY s.path");
    t.diagnostic(JSON.stringify(rows));
    assert.deepEqual(rows.map((row) => row.path), ['src/a/y.txt', 'src/b/y.txt'], '빠지거나 두 번 적힌 것이 없다');
    assert.ok(rows[0].goal === '뒤' || rows[0].unsure, '확실하지 않다고 적는다');
    assert.deepEqual([rows[1].goal, Boolean(rows[1].unsure)], ['뒤', false]);
  });

  test('사용자가 되돌린 파일을 도는 AI 가 다시 고치면, 전과 같은 내용이든 다른 내용이든 그 AI 의 변경으로 적혀 다시 되돌릴 수 있다', { ...TIME, skip: WINDOWS, todo: '전과 같은 내용이면 실행 앞뒤의 파일이 같아 바뀐 것으로 잡히지 않는다(snapshot.js)' }, async (t) => {
    const x = await undoLab(t, {
      처음: { to: '가', paths: ['web'], edits: { 'web/same.txt': '고침', 'web/other.txt': '고침', 'web/once.txt': '고침' } },
      계속: { to: '가', paths: ['src/a'], steps: [{ mark: 'on' }, { wait: 'undone' }, { write: ['web/same.txt', '고침'] }, { write: ['web/other.txt', '또 고침'] }], then: 'wait' },
    }, { files: { 'web/same.txt': FIRST, 'web/other.txt': FIRST, 'web/once.txt': FIRST } });
    const id = await x.ask('처음'); await x.accepted('처음'); await x.lab.waitFor(id, '오너', 'reported', WAIT);
    await x.more(id, '계속'); await x.marked('on');
    await x.undo({ issueId: id }); x.mark('undone');
    await x.ready('계속'); await x.stop('계속'); await x.ended('계속');
    const told = await x.changes(id);
    await x.opened({ issueId: id });
    const left = ['web/same.txt', 'web/other.txt', 'web/once.txt'].map(x.text);
    t.diagnostic(`적힌 것 ${JSON.stringify(told)} · 다시 되돌린 뒤 ${JSON.stringify(left)}`);
    assert.deepEqual(told.filter(([, state]) => state !== 'undone').map(([file, , by]) => [file, by]), [['web/other.txt', '계속'], ['web/same.txt', '계속']]);
    assert.deepEqual(left, [FIRST, FIRST, FIRST]);
  });

  test('도는 동안 옆이 고친 설명 문서를 그 뒤에 스크립트가 지워도, 지운 배정에 적혀 되돌릴 수 있다', { ...TIME, skip: WINDOWS, todo: '지운 때를 알 수 없어, 그동안 남이 고친 조각이 있으면 누구의 것으로도 적지 않는다(doc-seats.js 의 recordDoc)' }, async (t) => {
    const [DOC, first] = ['ARCHITECTURE.md', '# 구조\n\n처음 줄\n'];
    const both = `${first}\n옆이 더한 줄\n`;
    const x = await undoLab(t, {
      옆: { to: '가', paths: [DOC], edits: { [DOC]: both } },
      일: { to: '나', paths: [DOC], steps: [{ mark: 'on' }, { wait: 'edited' }, { drop: DOC }] },
    }, { files: { [DOC]: first } });
    const id = await x.ask('일'); await x.marked('on'); await sleep(1000);
    await x.ask('옆'); await x.accepted('옆'); await sleep(1000);
    x.mark('edited'); await x.accepted('일');
    assert.equal(x.text(DOC), null);
    const told = await x.changes(id);
    t.diagnostic(`지운 배정에 적힌 것 ${JSON.stringify(told)}, 들은 말 ${JSON.stringify(x.heard('일'))}`);
    assert.deepEqual(told, [[DOC, 'changed', '일']]);
    await x.opened({ issueId: id });
    assert.equal(x.text(DOC), both);
  });

  test('턴과 턴 사이에 뒤의 스크립트가 만든 파일도 띄운 배정에 적혀 되돌릴 수 있다', { ...TIME, skip: WINDOWS, todo: '바뀐 파일은 턴의 앞뒤만 견줘, 도는 턴이 없을 때 생긴 것은 어디에도 적히지 않는다' }, async (t) => {
    const x = await undoLab(t, { 물음: { to: '가', paths: ['src/a'], loops: [{ file: 'src/a/new.txt', how: 'orphan', once: 'create' }], then: 'ask' } }, { files: { 'src/a/x.txt': FIRST } });
    const id = await x.ask('물음');
    await until(() => x.find('물음')?.status === 'waiting_answer' && x.runs('물음').every((run) => run.ended_at), '답을 기다림', WAIT);
    x.mark('create'); await until(() => x.text('src/a/new.txt'), '파일이 생김', WAIT);
    await x.stop('물음'); await until(async () => !await x.writing('물음'), '꺼짐', WAIT);
    assert.deepEqual(await x.changes(id), [['src/a/new.txt', 'changed', '물음']]);
  });

  test('멈춘 AI 의 스크립트가 맡은 경로 밖의 파일에 늘 같은 내용을 써도, 되돌린 파일이 다시 바뀌지 않는다', { ...TIME, skip: WINDOWS, todo: 'R8: 지금 내용이 기록과 같으면 상관없는 파일로 보아 막지 않는다(undo.js 의 closingOver)' }, async (t) => {
    const x = await undoLab(t, {
      처음: { to: '가', paths: ['web'], loops: [{ file: 'web/gen.txt', how: 'orphan', same: true }] },
      밖: { to: '가', paths: ['src/a'], loops: [{ file: 'web/gen.txt', how: 'front', same: true }], then: 'wait' },
    }, { files: { 'web/gen.txt': FIRST } });
    const id = await x.ask('처음'); await x.looping('처음'); await x.accepted('처음'); await x.lab.waitFor(id, '오너', 'reported', WAIT);
    x.mark('quit'); await sleep(1000); fs.rmSync(x.at('quit'));
    await x.more(id, '밖'); await x.looping('밖');
    await x.stop('밖');
    const [item] = (await x.preview({ issueId: id })).items;
    await x.opened({ issueId: id });
    t.diagnostic(`멈춘 직후 ${item.state}`);
    assert.equal(await x.kept('web/gen.txt', FIRST), FIRST, '되돌린 파일을 멈춘 AI 의 스크립트가 다시 바꿨다');
  });

  test('평소의 되돌리기와 취소: 고친 것·새로 만든 것·스크립트가 쓴 것을 파일·배정·문제로 되돌리고 되살린다', { ...TIME, skip: WINDOWS }, async (t) => {
    const x = await undoLab(t, {
      하나: { to: '가', paths: ['src/a'], edits: { 'src/a/x.txt': '하나', 'src/a/new.txt': '새것' }, steps: [{ write: ['src/a/s.txt', '스크립트'] }], then: 'wait' },
      둘: { to: '나', paths: ['src/b'], edits: { 'src/b/x.txt': '둘' }, then: 'wait' },
    }, { files: { 'src/a/x.txt': FIRST, 'src/a/s.txt': FIRST, 'src/b/x.txt': FIRST } });
    const id = await x.ask('하나', '둘'); await x.ready('하나'); await x.ready('둘');
    x.mark('go-하나'); x.mark('go-둘'); await x.accepted('하나'); await x.accepted('둘'); await x.lab.waitFor(id, '오너', 'reported', WAIT);
    const names = ['src/a/new.txt', 'src/a/s.txt', 'src/a/x.txt', 'src/b/x.txt'];
    const [made, first] = [['새것', '스크립트', '하나', '둘'], [null, FIRST, FIRST, FIRST]];
    const now = () => names.map(x.text);
    assert.deepEqual(await x.changes(id), names.map((file) => [file, 'changed', /src\/a/.test(file) ? '하나' : '둘']));
    assert.deepEqual(now(), made);
    // 미리 보기가 파일마다 빠지는 것을 알려 준다
    const shown = (await x.preview({ issueId: id })).items.map((item) => [item.path, item.state, item.out, item.stays, item.choices]).toSorted();
    assert.deepEqual(shown, names.map((file) => [file, 'ready', { added: file === names[0] ? 0 : 1, removed: 1 }, [], []]));
    const diff = (file, side) => x.lab.api('/api/undo/preview/diff', { issueId: id, path: file, side });
    assert.deepEqual([await diff(names[2], 'out'), await diff(names[0], 'out')], [{ before: '하나', after: FIRST }, { before: '새것', after: null }]);
    await assert.rejects(diff('src/없음.txt', 'out'), /든 파일이 아닙니다/);
    for (const [scope, after] of [
      [{ issueId: id, file: 'src/a/x.txt' }, ['새것', '스크립트', FIRST, '둘']],
      [{ issueId: id, assignmentId: x.find('하나').id }, [null, FIRST, FIRST, '둘']],
      [{ issueId: id }, first],
    ]) {
      const undone = await x.undo({ ...scope, force: false });
      assert.deepEqual(now(), after);
      await x.revert(undone.id);
      assert.deepEqual(now(), made, '취소하면 되살아난다');
      assert.ok((await x.changes(id)).every(([, state]) => state === 'changed'));
    }
    await x.undo({ issueId: id, force: false });
    assert.deepEqual(now(), first);
    assert.ok((await x.changes(id)).every(([, state]) => state === 'undone'));
  });

  test('구조 8·9 의 DB 를 열어도 시간과 바뀐 파일이 그대로고, 아직 전하지 못한 알림도 쥔 쪽에 전해진다', { ...TIME, skip: WINDOWS }, async (t) => {
    const x = await undoLab(t, {
      하나: { to: '가', paths: ['src/a'], edits: { 'src/a/x.txt': '하나' } }, 둘: { to: '나', paths: ['src/b'], edits: { 'src/b/new.txt': '둘' } },
      앞: { to: '다', paths: ['src/c'], edits: { 'src/c/x.txt': '앞의 수정' }, then: 'wait', revive: true },
    }, { files: { 'src/a/x.txt': FIRST, 'src/c/x.txt': FIRST } });
    const { lab } = x;
    const [id, live] = [await x.ask('하나', '둘'), await x.ask('앞')];
    await Promise.all([x.accepted('하나'), x.accepted('둘'), x.ready('앞'), lab.waitFor(id, '오너', 'reported', WAIT)]);
    const read = async () => ({ spent: (await lab.view(id)).issue.spent, each: (await lab.view(id)).assignments.map((item) => [item.id, item.spent]), changes: await lab.api(`/api/issues/${id}/changes`) });
    const before = await read();
    for (const version of [8, 9]) {
      await lab.down();
      const { file, made, db } = older(lab, version);
      // 9 에서는 자리에 적어 둔 알림이 전해지지 않은 채로 넘어온다
      if (version === 9) db.prepare('UPDATE main.seats SET lost_json = ? WHERE assignment_id = ? AND path = ?').run(JSON.stringify({ by: x.find('하나').id, name: null }), x.find('앞').id, 'src/c/x.txt');
      db.exec('DETACH new'); db.close();
      for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true });
      fs.copyFileSync(made, file);
      await lab.up();
      assert.equal(lab.stderr, '');
      assert.deepEqual(await read(), before, `구조 ${version}`);
      if (version === 9) assert.deepEqual(lab.db('SELECT assignment_id AS id, kind, path FROM seat_notes').map((row) => ({ ...row })), [{ id: x.find('앞').id, kind: 'lost', path: 'src/c/x.txt' }]);
    }
    x.mark('go-앞'); await x.accepted('앞');
    assert.match(x.said('앞'), new RegExp(`- src/c/x.txt: 그때 #${x.find('하나').id} `), '넘어온 알림을 보고할 때 듣는다');
    await x.opened({ issueId: live });
    assert.equal(x.text('src/c/x.txt'), FIRST);
    await x.undo({ issueId: id });
    assert.deepEqual([x.text('src/a/x.txt'), x.text('src/b/new.txt')], [FIRST, null]);
  });

  test('closed_at 이 없던 DB 를 열어도 옛 실행의 시간과 바뀐 파일이 그대로고, 도는 중이던 실행과 새 실행도 맞게 이어진다', TIME, async (t) => {
    const wait = (to, dir, text) => ({ to, paths: [dir], edits: { [`${dir}/x.txt`]: text }, then: 'wait' });
    const x = await undoLab(t, { 하나: wait('가', 'src/a', '하나'), 둘: wait('나', 'src/b', '둘'), 멈춤: wait('가', 'src/c', '멈춤'), 되돌림: { to: '가', paths: ['src/d'], edits: { 'src/d/x.txt': '되돌림' } }, 도는중: wait('나', 'src/e', '도는중'), 새일: { to: '가', paths: ['src/a'], edits: { 'src/a/x.txt': '새일' } } },
      { files: { 'src/a/x.txt': FIRST, 'src/d/x.txt': FIRST } });
    const { lab } = x;
    const go = (name) => fs.writeFileSync(x.at(`go-${name}`), '');
    // 겹쳐 돈 둘, 멈춘 것, 되돌린 것, 넘어올 때 돌고 있는 것
    const pair = await x.ask('하나', '둘'); await x.ready('하나'); await x.ready('둘'); await sleep(1500);
    go('하나'); await x.accepted('하나'); await sleep(1000); go('둘'); await x.accepted('둘');
    const [stopped, undone] = [await x.ask('멈춤'), await x.ask('되돌림')];
    await x.ready('멈춤'); await x.accepted('되돌림'); await x.stop('멈춤'); await x.ended('멈춤');
    await x.undo({ issueId: undone });
    const live = await x.ask('도는중'); await x.ready('도는중');
    for (const id of [pair, stopped, undone]) await lab.waitFor(id, '오너', ['reported', 'cancelled'], WAIT);
    await until(() => !lab.db("SELECT 1 AS x FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE r.ended_at IS NULL AND a.goal <> '도는중'").length, '나머지는 모두 끝남', WAIT);
    const read = async () => Object.fromEntries(await Promise.all([pair, stopped, undone].map(async (id) => {
      const view = await lab.view(id);
      const changes = await lab.api(`/api/issues/${id}/changes`);
      const diffs = await Promise.all(changes.files.map((file) => lab.api(`/api/issues/${id}/diff?path=${encodeURIComponent(file.path)}`)));
      return [id, { spent: view.issue.spent, each: view.assignments.map((item) => [item.id, item.spent, item.since]), changes, diffs }];
    })));
    const before = await read();
    await lab.down();

    const { file, made, db, columns } = older(lab, 7);
    assert.ok(columns('new', 'runs').includes('closed_at') && !columns('main', 'runs').includes('closed_at'), '옛 구조에는 closed_at 이 없다');
    // 서버의 셈과 따로 센다: 1ms 단위로 겹친 곳을 한 번만
    const spans = (id) => db.prepare('SELECT started_at, ended_at FROM main.runs WHERE issue_id = ? ORDER BY started_at').all(id);
    const union = (list) => { let [sum, end] = [0, 0]; for (const run of list) { sum += Math.max(0, run.ended_at - Math.max(end, run.started_at)); end = Math.max(end, run.ended_at); } return sum; };
    const counted = Object.fromEntries([pair, stopped, undone].map((id) => [id, union(spans(id))]));
    assert.ok(counted[pair] < spans(pair).reduce((sum, run) => sum + run.ended_at - run.started_at, 0), '겹친 시간이 있다');
    db.exec('DETACH new'); db.close();
    for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true });
    fs.copyFileSync(made, file);

    await lab.up();
    assert.equal(lab.stderr, '');
    const after = await read();
    assert.deepEqual(after, before, '넘어오기 전과 화면 자료가 같다');
    for (const id of [pair, stopped, undone]) assert.deepEqual(after[id].spent, { ms: counted[id], since: null });
    assert.ok(lab.db('SELECT closed_at FROM runs WHERE ended_at IS NOT NULL').every((run) => run.closed_at === null), '옛 실행의 빈칸을 지어내지 않는다');

    // 넘어올 때 돌던 실행: 시간은 이어 가고, 멈추면 바뀐 파일이 적혀 되돌릴 수 있다
    const [old] = x.runs('도는중');
    assert.equal((await lab.view(live)).assignments.find((item) => item.name === '나').spent.since, old.started_at);
    await x.stop('도는중'); await x.ended('도는중');
    const { restored } = await x.opened({ issueId: live });
    assert.deepEqual(restored, ['src/e/x.txt']);
    const [ended] = x.runs('도는중');
    assert.ok(ended.closed_at >= ended.ended_at);
    // 새 실행이 같은 파일을 고쳐도 옛 배정의 기록은 그대로고, 문제 전체를 되돌리면 맨 처음 내용이다
    await x.more(pair, '새일'); await x.accepted('새일'); await x.ended('새일');
    const by = (await lab.api(`/api/issues/${pair}/changes`)).files.map((item) => [item.path, item.by.map((one) => one.id)]);
    assert.deepEqual(by.toSorted(), [['src/a/x.txt', [x.find('하나').id, x.find('새일').id]], ['src/b/x.txt', [x.find('둘').id]]]);
    await lab.waitFor(pair, '오너', 'reported', WAIT);
    await x.undo({ issueId: pair });
    assert.deepEqual(['src/a/x.txt', 'src/b/x.txt'].map(x.text), [FIRST, null]);
    assert.equal(lab.stderr, '');
  });
});
