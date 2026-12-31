// 파일 자리를 진짜 서버·중계·훅으로 어지럽혀 본다: 같은 순간의 첫 수정, 허브가 꺼진 동안, 고치는 도중의 중단, 셋이 서로 물림, 자리를 비켜 가는 셸 명령, 스크립트가 만든 파일의 주인.
// CLI 만 대본이라 토큰을 쓰지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, sleep, until } from './lab.js';

// 오너는 '<이름> <이름> …' 마다 같은 담당에게 src 를 통째로 맡기고, partial 로 온 것은 되돌려 보내 마저 하게 한다. 담당이 할 일(work)은 시험마다 다르다
const script = (work) => `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const has = (name) => fs.existsSync(path.join(base, name));
const put = (name, text = '') => fs.writeFileSync(path.join(base, name), text);
const log = (value) => fs.appendFileSync(path.join(base, 'log.jsonl'), JSON.stringify({ at: Date.now(), ...value }) + '\\n');
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
export async function owner(api) {
  for (const [, id, how] of api.prompt.matchAll(/\\[보고 #(\\d+) [^·]+· ([^\\]]+)\\]/g)) {
    if (how === '일부만 끝냄') await api.tool('send_back', { id: Number(id), reason: '나머지' }); else await api.tool('accept', { id: Number(id) });
  }
  const [, names] = /\\[사용자 · M\\d+\\]\\n([^\\n]+)/.exec(api.prompt) ?? [];
  if (names) {
    await api.tool('save_issue', { title: names, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    await api.tool('delegate', { assignments: names.split(' ').map((name) => ({ to: '화면', goal: '일 ' + name, rules: ['R1'], paths: ['src'], readOnly: false, checks: [] })) });
    return;
  }
  if ((await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' })).isError) api.say('기다립니다');
}
export async function lead(api) {
  const memory = path.join(base, 'talk-' + api.session);
  const name = /목표: 일 ([^\\n]+)/.exec(api.prompt)?.[1] ?? read(memory);
  fs.writeFileSync(memory, name);
  const wait = async (...files) => { while (!files.every(has)) await api.sleep(20); };
  // 막힌 파일이 남았다고 한 번 되물어도 다시 보고한다
  const report = async (result = 'done') => { const args = { result, ...(result === 'partial' && { cause: 'file' }), summary: name, changedFiles: ['src'], checks: [], unverified: [] }; if ((await api.tool('report', args)).isError) await api.tool('report', args); };
  // 파일에 제 이름을 한 줄 더한다
  const add = async (file) => {
    if (read(file).includes(name + '\\n')) return 'ok';
    const { isError, text } = await api.edit(file, read(file) + name + '\\n');
    return !isError ? 'ok' : text.includes('result: partial') ? 'partial' : 'wait';
  };
  ${work}
}`;

async function start(t, work, options = {}) {
  const lab = await makeLab(t, { script: script(work), ...options });
  await lab.setup();
  const one = (sql) => lab.db(sql)[0].n;
  return {
    lab,
    log: (on) => { try { return fs.readFileSync(path.join(lab.base, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((item) => !on || item.on === on); } catch { return []; } },
    put: (name, text = '') => fs.writeFileSync(path.join(lab.base, name), text),
    has: (name) => fs.existsSync(path.join(lab.base, name)),
    leads: () => lab.db("SELECT id, goal, status, hold FROM assignments WHERE role = 'lead' ORDER BY id"),
    seats: () => lab.db("SELECT s.path, substr(a.goal, 3) AS name FROM seats s JOIN assignments a ON a.id = s.assignment_id WHERE s.released_at IS NULL ORDER BY s.id"),
    owners: () => Object.fromEntries(Object.entries(Object.groupBy(lab.db('SELECT s.path, substr(a.goal, 3) AS name FROM snapshots s JOIN assignments a ON a.id = s.assignment_id ORDER BY s.id'), (row) => row.path)).map(([file, rows]) => [file, rows.map((row) => row.name).sort().join('')])),
    // 자리는 상태가 바뀐 바로 다음에, 멈춘 배정은 남은 명령까지 끝낸 뒤에 놓인다
    calm: () => until(() => one('SELECT count(*) AS n FROM seats WHERE released_at IS NULL') + one('SELECT count(*) AS n FROM seat_waits') === 0, '남은 자리가 없음'),
  };
}
const linesOf = (lab, file) => lab.read(file).toString().trim().split('\n').sort();

describe('어지럽힌 파일 자리 · 진짜 서버', { concurrency: 2 }, () => {
  test('여섯이 같은 순간에 같은 새 파일을 처음 고치면 하나만 받는다. 허브가 꺼진 동안에도 같고, 켜진 뒤에도 그대로다', { timeout: 240_000 }, async (t) => {
    const names = ['가', '나', '다', '라', '마', '바'];
    const { lab, log, put, has, seats, owners, calm } = await start(t, `
  for (const [turn, file] of [['1', 'src/켜짐.txt'], ['2', 'src/꺼짐.txt']]) {
    put('ready-' + turn + name);
    await wait('go-' + turn);
    log({ on: turn, name, how: await add(file) });
  }
  await wait('go-3');
  await report();`);
    const id = await lab.ask(names.join(' '));
    await until(() => names.every((name) => has(`ready-1${name}`)), '모두 준비', 60_000);
    put('go-1');
    await until(() => names.every((name) => has(`ready-2${name}`)), '켜진 때의 수정', 60_000);
    await lab.down();
    put('go-2');
    await until(() => log('2').length === names.length, '꺼진 동안의 수정', 60_000);
    const won = ['1', '2'].map((turn) => log(turn).filter((item) => item.how === 'ok').map((item) => item.name));
    assert.deepEqual(won.map((list) => list.length), [1, 1], JSON.stringify(log()));
    assert.deepEqual([lab.read('src/켜짐.txt').toString(), lab.read('src/꺼짐.txt').toString()], won.map(([name]) => `${name}\n`));
    await lab.up();
    assert.deepEqual(seats().map((seat) => [seat.path, seat.name]), [['src/켜짐.txt', won[0][0]], ['src/꺼짐.txt', won[1][0]]]);
    put('go-3');
    await lab.waitFor(id, '오너', 'reported', 90_000);
    assert.deepEqual(owners(), { 'src/켜짐.txt': won[0][0], 'src/꺼짐.txt': won[1][0] });
    await calm();
  });

  test('허브가 꺼진 동안 고치던 쪽이 끊기고 옆이 막혀 잠들어도, 켜지면 고치던 쪽부터 이어 둘 다 끝난다', { timeout: 180_000 }, async (t) => {
    const { lab, log, put, has, calm } = await start(t, `
  log({ on: 'turn', name });
  if (name === '가') {
    if (read(path.join('src', 'x.txt')).includes('반쯤')) { await add('src/x.txt'); await api.sleep(1500); log({ on: 'end', name }); return void await report(); }
    await api.edit('src/x.txt', '반쯤\\n');
    put('held'); await wait('down');
    api.crash('도중에 끊김');
  }
  await wait('held', 'down');
  await api.sleep(1000);
  const how = await add('src/x.txt');
  log({ on: how, name });
  if (how !== 'ok') return;
  await report();`);
    const id = await lab.ask('가 나');
    await until(() => has('held'), '가 가 고치는 중', 60_000);
    await lab.down();
    put('down');
    await until(() => log('wait').length, '꺼진 동안 나 가 막힘', 60_000);
    await sleep(1500);
    await lab.up();
    await lab.waitFor(id, '오너', 'reported', 120_000);
    assert.equal(lab.read('src/x.txt').toString(), '반쯤\n가\n나\n');
    assert.ok(log('end')[0].at <= log('ok')[0].at, '가 가 끝난 뒤에 나 가 고친다');
    await calm();
  });

  test('고치는 도중에 멈추면, 그 아래에서 파일을 쓰던 명령까지 끝난 뒤에 옆이 이어 고친다', { timeout: 180_000 }, async (t) => {
    const { lab, log, put, has, leads, calm } = await start(t, `
  if (name === '가') {
    await api.edit('src/x.txt', '');
    put('held');
    await api.shell('node "' + path.join(base, 'writer.mjs').replace(/\\\\/g, '/') + '"');
    return;
  }
  await wait('writing');
  if (await add('src/x.txt') !== 'ok') return;
  const now = read('src/x.txt');
  await api.sleep(1500);
  log({ on: 'kept', same: read('src/x.txt') === now });
  await report();`);
    put('writer.mjs', `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(path.join(lab.base, 'writing'))}, '');\nsetInterval(() => fs.appendFileSync('src/x.txt', '쓰는 중\\n'), 30);\n`);
    await lab.ask('가 나');
    await until(() => has('writing') && leads()[1]?.hold === 'paths', '가 는 쓰고 나 는 기다림', 90_000);
    await lab.api(`/api/assignments/${leads()[0].id}/stop`, {});
    await until(() => log('kept').length, '나 가 이어 고침', 90_000);
    assert.equal(log('kept')[0].same, true, '나 가 고친 뒤에 가 의 명령이 또 쓰지 않는다');
    await until(() => leads()[1].status !== 'running', '나 끝남', 60_000);
    assert.equal(leads()[0].status, 'cancelled');
    await calm();
  });

  test('셋이 돌아가며 서로의 파일을 기다려도 물러난 배정까지 모두 끝난다', { timeout: 240_000 }, async (t) => {
    const { lab, log, leads, calm } = await start(t, `
  const all = ['가', '나', '다'];
  if (await add('src/' + name + '.txt') !== 'ok') return;
  put('ready-' + name);
  await wait(...all.map((item) => 'ready-' + item));
  const how = await add('src/' + all[(all.indexOf(name) + 1) % 3] + '.txt');
  log({ on: how, name });
  if (how === 'wait') return;
  await report(how === 'partial' ? 'partial' : 'done');`);
    const id = await lab.ask('가 나 다');
    await lab.waitFor(id, '오너', 'reported', 200_000);
    assert.ok(log('partial').length >= 1, '물리는 경우를 본 것이다');
    assert.deepEqual(['가', '나', '다'].map((name) => linesOf(lab, `src/${name}.txt`)), [['가', '다'], ['가', '나'], ['나', '다']]);
    assert.deepEqual(leads().map((item) => item.status), ['accepted', 'accepted', 'accepted']);
    await calm();
  });

  test('옆이 고치는 중인 파일은 셸의 어떤 명령으로도 지우거나 덮어쓰지 못한다', { timeout: 240_000 }, async (t) => {
    const commands = ['rm src/{held1,b}.txt', 'mv src/{held2,b}.txt other/', 'for f in src/held3.txt; do mv "$f" "$f.bak"; done', 'ln -f other/o.txt src/held4.txt', 'sort -o src/held5.txt other/o.txt', 'git checkout-index -f src/held6.txt', 'gzip -f src/held7.txt', 'cp -r other/. src'];
    const { lab, log, calm } = await start(t, `
  const commands = ${JSON.stringify(commands)};
  if (name === '가') {
    for (let n = 1; n <= commands.length; n += 1) await api.edit('src/held' + n + '.txt', '가 가 고침\\n');
    put('held'); await wait('done');
    return void await report();
  }
  await wait('held');
  for (const [index, command] of commands.entries()) { const { exitCode, text } = await api.shell(command); log({ on: 'try', command, exitCode, text, left: read('src/held' + (index + 1) + '.txt') === '가 가 고침\\n' }); }
  put('done');
  await report();`, { files: { ...Object.fromEntries(commands.map((_, n) => [`src/held${n + 1}.txt`, '원본\n'])), 'src/b.txt': 'b\n', 'other/o.txt': 'o\n', 'other/held8.txt': '덮어씀\n' } });
    const id = await lab.ask('가 나');
    await until(() => log('try').length === commands.length, '모두 해 봄', 120_000);
    await lab.waitFor(id, '오너', 'reported', 60_000);
    await calm();
    if (process.env.SEATS_SHOW) console.log(JSON.stringify(log('try'), null, 1));
    assert.deepEqual(log('try').filter((item) => !item.left).map((item) => item.command), []);
  });

  test('스크립트가 만든 파일은 옆이 그동안 보기만 하는 명령을 돌려도 만든 배정에 적힌다', { timeout: 240_000 }, async (t) => {
    const count = 10;
    const { lab, put, owners } = await start(t, `
  if (name === '가') { for (let n = 1; n <= ${count}; n += 1) await api.shell('node "' + path.join(base, 'make.mjs').replace(/\\\\/g, '/') + '" ' + n); put('made'); }
  else while (!has('made')) { await api.shell('ls src'); await api.sleep(1000); }
  await report();`, { files: { 'src/a.txt': 'a' } });
    put('make.mjs', "import fs from 'node:fs';\nsetTimeout(() => { fs.writeFileSync('src/made' + process.argv[2] + '.txt', '만듦'); setTimeout(() => {}, 1500); }, 1500);\n");
    const id = await lab.ask('가 나');
    await lab.waitFor(id, '오너', 'reported', 200_000);
    const wrong = Object.entries(owners()).filter(([, name]) => name !== '가').map(([file]) => file);
    // 틀리게 적힌 배정만 되돌려 본다
    const other = lab.db("SELECT id FROM assignments WHERE goal = '일 나'")[0].id;
    const undone = wrong.length ? await lab.api('/api/undo', { issueId: id, assignmentId: other }) : { restored: [] };
    const gone = Array.from({ length: count }, (_, n) => `src/made${n + 1}.txt`).filter((file) => !lab.read(file));
    if (process.env.SEATS_SHOW) console.log(JSON.stringify({ owners: owners(), wrong, undone, gone }));
    assert.deepEqual([wrong, gone], [[], []], `${count}개 가운데 ${wrong.length}개의 주인이 틀리고, 되돌리니 ${gone.length}개가 지워짐`);
  });

  test('허브가 꺼진 동안 스크립트가 만든 파일도 만든 배정에 적힌다', { timeout: 240_000 }, async (t) => {
    const { lab, put, has, owners } = await start(t, `
  await wait('down');
  if (name === '가') { await api.shell('node "' + path.join(base, 'make.mjs').replace(/\\\\/g, '/') + '"'); put('made'); await wait('up'); await api.sleep(4000); }
  else { await api.shell('ls src'); await wait('made', 'up'); }
  await report();`, { files: { 'src/a.txt': 'a' } });
    put('make.mjs', "import fs from 'node:fs';\nsetTimeout(() => fs.writeFileSync('src/made.txt', '만듦'), 4000);\n");
    const id = await lab.ask('가 나');
    await until(() => lab.db("SELECT count(*) AS n FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.role = 'lead' AND r.status = 'running'")[0].n === 2, '둘이 돎', 60_000);
    await lab.down();
    put('down');
    await until(() => has('made'), '꺼진 동안 만듦', 60_000);
    await lab.up();
    put('up');
    await lab.waitFor(id, '오너', 'reported', 90_000);
    if (process.env.SEATS_SHOW) console.log(JSON.stringify(owners()));
    assert.deepEqual(owners(), { 'src/made.txt': '가' });
  });
});
