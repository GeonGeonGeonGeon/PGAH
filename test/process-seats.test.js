// 같은 담당 여럿이 같은 폴더에서 함께 일하는 경우를 진짜 서버·중계·훅으로 본다: 같은 파일의 차례, 서로 물림, 서버 강제 종료, 바뀐 파일의 주인.
// CLI 만 대본이라 토큰을 쓰지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, sleep, until } from './lab.js';

// 오너의 말 '<하는 일> <이름> <이름> …' 의 이름마다 같은 담당에게 src 를 통째로 맡긴다. partial 로 온 것은 되돌려 보내 마저 하게 한다.
// 담당은 하는 일에 따라 고칠 파일이 다르다. 막히면 턴을 끝내고, partial 로 보고하라고 하면 그렇게 한다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const has = (name) => fs.existsSync(path.join(base, name));
const log = (value) => fs.appendFileSync(path.join(base, 'log.jsonl'), JSON.stringify({ at: Date.now(), ...value }) + '\\n');
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
export async function owner(api) {
  for (const [, id, how] of api.prompt.matchAll(/\\[보고 #(\\d+) [^·]+· ([^\\]]+)\\]/g)) {
    if (how === '일부만 끝냄') await api.tool('send_back', { id: Number(id), reason: '나머지' }); else await api.tool('accept', { id: Number(id) });
  }
  const [, word, names] = /\\[사용자 · M\\d+\\]\\n(\\S+) ([^\\n]+)/.exec(api.prompt) ?? [];
  if (word) {
    await api.tool('save_issue', { title: word, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    await api.tool('delegate', { assignments: names.split(' ').map((name) => ({ to: '화면', goal: word + ' ' + name, rules: ['R1'], paths: ['src'], readOnly: false, checks: [] })) });
    return;
  }
  if ((await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' })).isError) api.say('기다립니다');
}
export async function lead(api) {
  const memory = path.join(base, 'talk-' + api.session);
  const goal = /목표: ([^\\n]+)/.exec(api.prompt)?.[1] ?? read(memory);
  fs.writeFileSync(memory, goal);
  const [word, name] = goal.split(' ');
  log({ on: 'turn', name, beside: (/\\[함께 도는 배정\\]([\\s\\S]*)/.exec(api.prompt)?.[1].match(/: \\S+ \\S+ ·/g) ?? []).length, again: api.prompt.includes('기다리던 파일을 이제') });
  const report = (result) => api.tool('report', { result, ...(result === 'partial' && { cause: 'file' }), summary: name, changedFiles: ['src'], checks: [], unverified: [] });
  // 한 파일에 제 이름을 한 줄 더한다. 막히면 어떻게 할지 돌려준다
  const add = async (file) => {
    if (read(file).includes(name + '\\n')) return 'ok';
    const { isError, text } = await api.edit(file, read(file) + name + '\\n');
    return !isError ? 'ok' : text.includes('result: partial') ? 'partial' : 'wait';
  };
  if (word === '물림') {
    const mine = name === '가' ? ['src/x.txt', 'src/y.txt'] : ['src/y.txt', 'src/x.txt'];
    if (await add(mine[0]) !== 'ok') return;
    fs.writeFileSync(path.join(base, 'ready-' + name), '');
    while (!has('ready-가') || !has('ready-나')) await api.sleep(20);
    const how = await add(mine[1]);
    log({ on: how, name });
    if (how === 'wait') return;
    return void await report(how === 'partial' ? 'partial' : 'done');
  }
  await add('src/' + name + '.txt');
  if (word === '스크립트') {
    fs.writeFileSync(path.join(base, 'ready-' + name), '');
    while (!has('ready-가') || !has('ready-나') || !has('ready-다')) await api.sleep(20);
    if (name === '가') await api.shell('node "' + path.join(base, 'make.mjs').replace(/\\\\/g, '/') + '"');
    else await api.sleep(1500);
    return void await report('done');
  }
  if (await add('src/same.txt') !== 'ok') return;
  while (!has('go')) await api.sleep(20);
  log({ on: 'done', name });
  await report('done');
}`;

async function start(t, options) {
  const lab = await makeLab(t, { script: SCRIPT, ...options });
  await lab.setup();
  return {
    lab,
    log: () => { try { return fs.readFileSync(path.join(lab.base, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; } },
    put: (name, text = '') => fs.writeFileSync(path.join(lab.base, name), text),
    leads: () => lab.db("SELECT id, goal, status, hold FROM assignments WHERE role = 'lead' ORDER BY id"),
    // 파일마다 바꾼 것으로 적힌 배정의 목표
    owners: () => Object.fromEntries(Object.entries(Object.groupBy(lab.db('SELECT s.path, a.goal FROM snapshots s JOIN assignments a ON a.id = s.assignment_id ORDER BY s.id'), (row) => row.path)).map(([file, rows]) => [file, rows.map((row) => row.goal.split(' ')[1]).sort().join('')])),
    calm: () => { assert.equal(lab.db('SELECT count(*) AS n FROM seats WHERE released_at IS NULL')[0].n + lab.db('SELECT count(*) AS n FROM seat_waits')[0].n, 0, '남은 자리가 없다'); assert.equal(lab.stderr, ''); },
  };
}

describe('함께 도는 담당의 파일 자리 · 진짜 서버', { concurrency: true }, () => {
  test('같은 폴더를 받은 담당 넷이 함께 돌며, 모두가 고치는 파일은 하나씩 이어 써 아무것도 사라지지 않는다. 서버가 꺼져도 같다', { timeout: 90_000 }, async (t) => {
    const { lab, log, put, leads, owners, calm } = await start(t);
    const id = await lab.ask('함께 가 나 다 라');
    await until(() => leads().length === 4 && ['가', '나', '다', '라'].every((name) => lab.read(`src/${name}.txt`)), '넷이 모두 제 파일을 고침');
    await until(() => leads().filter((item) => item.hold === 'paths').length === 3, '하나는 고치고 셋은 자리를 기다림');
    assert.ok(log().some((item) => item.beside === 3), '옆에서 도는 배정을 안다');
    await lab.down();
    await lab.up();
    await sleep(500);
    assert.equal(leads().filter((item) => item.hold === 'paths').length, 3, '다시 켜도 자리는 그대로다');
    put('go');
    await lab.waitFor(id, '오너', 'reported', 60_000);
    assert.deepEqual(lab.read('src/same.txt').toString().trim().split('\n').sort(), ['가', '나', '다', '라']);
    assert.equal(log().filter((item) => item.again).length, 3, '기다리던 셋이 저절로 깨어났다');
    assert.deepEqual(owners(), { 'src/가.txt': '가', 'src/나.txt': '나', 'src/다.txt': '다', 'src/라.txt': '라', 'src/same.txt': '가나다라' });
    calm();
  });

  test('서로 상대가 고친 파일을 고치려 해도 멈추지 않고 둘 다 끝난다', { timeout: 60_000 }, async (t) => {
    const { lab, log, leads, calm } = await start(t);
    const id = await lab.ask('물림 가 나');
    await lab.waitFor(id, '오너', 'reported', 45_000);
    assert.deepEqual(log().filter((item) => ['wait', 'partial'].includes(item.on)).map((item) => item.on).sort(), ['partial', 'wait']);
    for (const file of ['src/x.txt', 'src/y.txt']) assert.deepEqual(lab.read(file).toString().trim().split('\n').sort(), ['가', '나']);
    assert.deepEqual(leads().map((item) => item.status), ['accepted', 'accepted']);
    calm();
  });

  test('스크립트로 바꾼 파일도 그 스크립트를 돌린 배정에만 적힌다', { timeout: 60_000 }, async (t) => {
    const { lab, put, owners, calm } = await start(t);
    put('make.mjs', "import fs from 'node:fs';\nfs.writeFileSync('src/made.txt', '만듦');\n");
    const id = await lab.ask('스크립트 가 나 다');
    await lab.waitFor(id, '오너', 'reported', 45_000);
    assert.deepEqual(owners(), { 'src/가.txt': '가', 'src/나.txt': '나', 'src/다.txt': '다', 'src/made.txt': '가' });
    calm();
  });
});
