// 진짜 서버와 복구 명령으로 백업하고 복구한다. 자료는 시험마다 임시 폴더에 따로 만든다.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { makeLab, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const RESTORE = pathToFileURL(path.join(ROOT, 'server', 'store', 'restore.js')).href;
// 허브가 켠 AI 가 이 시험을 돌리면 HUB_RUN_DIR 이 물려 온다. 사용자가 부른 것처럼 빼고 준다
const { HUB_RUN_DIR, ...mine } = process.env;
const node = (args, env = {}) => new Promise((resolve) => {
  execFile(process.execPath, args, { encoding: 'utf8', windowsHide: true, env: { ...mine, ...env } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, text: stdout + stderr }));
});
const command = (lab, args, env = {}) => node([path.join(ROOT, 'scripts', 'restore.js'), ...args], { HUB_DATA: lab.data, HUB_PORT: String(lab.port), ...env });

// 담당과 프로젝트의 이름, 담당 파일의 내용
async function seen(lab) {
  const { agents, projects } = await lab.api('/api/state');
  return JSON.stringify([projects.map((item) => item.name), agents.map((item) => item.name), profile(lab)]);
}
const profile = (lab) => fs.readFileSync(path.join(lab.data, 'agents', '예제', '화면.md'), 'utf8');
const backUp = async (lab) => {
  assert.equal((await lab.api('/api/backups/run', {})).running, true);
  return until(async () => { const view = await lab.api('/api/backups'); return !view.running && view; }, '백업이 끝남');
};
// 백업한 뒤에 담당을 더하고 기억을 고친다
async function filled(t) {
  const lab = await makeLab(t);
  await lab.setup();
  const old = await seen(lab);
  const { failed, list: [{ name }] } = await backUp(lab);
  assert.equal(failed, null);
  await lab.api(`/api/projects/${lab.projectId}/agents`, { name: '서버', area: '서버 영역', paths: ['server'] });
  fs.appendFileSync(path.join(lab.data, 'agents', '예제', '화면.md'), '\n나중에 적은 글\n');
  const now = await seen(lab);
  assert.notEqual(now, old);
  return { lab, name, old, now };
}

describe('백업과 복구 · 진짜 서버', { concurrency: 4 }, () => {
  test('화면이 부르는 주소로 백업하는 동안에도 서버가 답하고, 폴더를 바꾸고, 못 쓰는 폴더는 까닭과 함께 거절한다', { timeout: 170_000 }, async (t) => {
    const lab = await makeLab(t);
    // 베끼는 데 시간이 걸리게 DB 를 키운다
    for (let n = 0; n < 8; n += 1) lab.db('INSERT INTO settings (key, value_json) VALUES (?, ?)', `큰 것 ${n}`, JSON.stringify('가'.repeat(2_000_000)));
    const events = await fetch(`${lab.url}/api/events`, { headers: { 'x-hub-key': lab.key }, signal: AbortSignal.timeout(160_000) });
    let heard = '';
    (async () => { for await (const chunk of events.body) heard += Buffer.from(chunk).toString('utf8'); })().catch(() => {});

    const started = await lab.api('/api/backups/run', {});
    assert.deepEqual([started.running, started.last, started.failed, started.list], [true, null, null, []]);
    let answered = 0;
    let view = started;
    while (view.running) { await new Promise((done) => setTimeout(done, 50)); view = await lab.api('/api/backups'); if (view.running) answered += 1; }
    assert.ok(answered > 0, '베끼는 동안에도 답한다');
    assert.deepEqual(Object.keys(view).sort(), ['defaultFolder', 'failed', 'folder', 'last', 'list', 'restoreCommand', 'running']);
    assert.deepEqual([view.failed, view.list], [null, [{ name: view.list[0].name, ...view.last, kind: 'daily' }]]);
    assert.ok(view.last.bytes > 40_000_000);
    lab.db("DELETE FROM settings WHERE key LIKE '큰 것 %'"); // 아래의 백업은 클 필요가 없다
    await until(() => /event: change\ndata: \{"issues":\[0\]\}/.test(heard), '끝난 것을 화면에 알림');

    const other = path.join(lab.base, '다른 드라이브');
    await assert.rejects(lab.api('/api/backups/folder', { path: other }), (error) => error.status === 400 && /드라이브가 빠져/.test(error.message));
    fs.mkdirSync(other);
    assert.equal((await lab.api('/api/backups/folder', { path: other })).folder, other);
    assert.equal((await backUp(lab)).list.length, 2, '앞 자리의 백업도 함께 보인다');
    fs.rmSync(other, { recursive: true });
    const lost = await backUp(lab);
    assert.match(lost.failed.reason, /드라이브가 빠져/);
    assert.equal((await fetch(`${lab.url}/health`)).status, 200);
    const home = await lab.api('/api/backups/folder', { path: '' });
    assert.deepEqual([home.folder, home.failed], [home.defaultFolder, null]);
  });

  test('꺼져 있던 동안 하루가 지났으면 켠 뒤 저절로 백업하고, 막 만든 허브는 하지 않는다', { timeout: 120_000 }, async (t) => {
    const lab = await makeLab(t);
    const fresh = await lab.api('/api/backups');
    assert.deepEqual([fresh.running, fresh.last], [false, null]);
    await lab.down();
    lab.db('UPDATE schema_version SET applied_at = applied_at - 90000000');
    await lab.up();
    const view = await until(async () => { const now = await lab.api('/api/backups'); return now.last && now; }, '저절로 백업함');
    assert.deepEqual([view.list.length, view.list[0].kind, view.failed], [1, 'daily', null]);
  });

  test('명령 하나로 DB 와 담당 파일을 복구하고 되돌리며, 켜져 있거나 AI 가 부르면 거절한다', { timeout: 120_000 }, async (t) => {
    const { lab, name, old, now } = await filled(t);
    const list = await command(lab, []);
    assert.ok(list.code === 0 && list.text.includes(`${name} · `) && list.text.includes('매일'), list.text);
    const on = await command(lab, [name]);
    assert.deepEqual([on.code, /허브가 켜져 있습니다\. (stop\.bat|bash scripts\/linux\/stop\.sh) 으로 끄고/.test(on.text)], [1, true], on.text);
    // 다른 포트로 불러 켜진 것을 알아채지 못해도 DB 를 쥔 것을 보고 멈춘다
    const blind = await command(lab, [name], { HUB_PORT: '9' });
    assert.deepEqual([blind.code, /다른 프로그램이 허브의 자료를 쓰고 있습니다/.test(blind.text)], [1, true], blind.text);
    assert.equal(await seen(lab), now);
    await lab.down();
    for (const args of [[], [name], ['--undo']]) assert.match((await command(lab, args, { HUB_RUN_DIR: lab.data })).text, /사용자가 직접 합니다/);
    assert.match((await command(lab, ['--undo'])).text, /되돌릴 복구가 없습니다/);
    assert.match((await command(lab, ['없는 이름'])).text, /그런 백업이 없습니다/);

    const done = await command(lab, ['--latest']);
    assert.equal(done.code, 0, done.text);
    await lab.up();
    assert.equal(await seen(lab), old);
    assert.ok((await lab.api('/api/backups')).list.every((item) => item.kind === 'daily'), '복구하기 전의 자료는 화면의 백업 목록에 섞이지 않는다');
    await lab.down();
    const back = await command(lab, ['--undo']);
    assert.equal(back.code, 0, back.text);
    await lab.up();
    assert.equal(await seen(lab), now);
    assert.equal(lab.stderr, '');
  });

  test('복구가 도중에 끊기거나 백업이 깨져 있어도, 켜면 원래 자료 그대로다', { timeout: 120_000 }, async (t) => {
    const { lab, name, now } = await filled(t);
    await lab.down();
    const folder = path.join(lab.data, 'backups', name);
    const broken = path.join(lab.base, '깨진 백업');
    fs.cpSync(folder, broken, { recursive: true });
    fs.truncateSync(path.join(broken, 'hub.db'), 9000);
    assert.match((await command(lab, [broken])).text, /깨져 있어/);

    // DB 를 비켜 놓은 바로 뒤에 끊긴다. 그대로 켜면 빈 DB 가 생길 때다
    const cut = `const { restore } = await import(${JSON.stringify(RESTORE)}); const fs = await import('node:fs');
      restore({ data: process.argv[1], from: process.argv[2], rename: (a, b) => { fs.renameSync(a, b); if (a.endsWith('hub.db')) process.exit(9); } });`;
    assert.equal((await node(['--input-type=module', '-e', cut, lab.data, folder])).code, 9);
    assert.equal(fs.existsSync(path.join(lab.data, 'hub.db')), false);
    await lab.up();
    assert.equal(await seen(lab), now);
    assert.match(lab.stderr, /복구하기 전의 자료로 돌려놓았습니다/);
    assert.deepEqual(fs.readdirSync(path.join(lab.data, 'backups')).sort(), [name, 'settings.json']);

    // 복구하는 중에는 허브가 켜지지 않는다
    await lab.down();
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', lab.base], { stdio: 'ignore', windowsHide: true });
    t.after(() => holder.kill());
    const journal = path.join(lab.data, 'backups', 'restore.json');
    fs.writeFileSync(journal, JSON.stringify({ pid: holder.pid, before: path.join(lab.data, 'backups', '20200101-000000-before'), moves: [] }));
    await assert.rejects(lab.up(), /백업으로 복구하는 중입니다/);
    fs.rmSync(journal);
    await lab.up();
    assert.equal(await seen(lab), now);
  });
});
