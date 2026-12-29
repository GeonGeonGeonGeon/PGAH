// 무엇을 바꿀지 미리 알 수 없는 명령을 진짜 서버·중계·훅으로 돌려 본다: 옆이 쥔 파일을 스크립트가 바꿨을 때 되돌아오는지, 도는 스크립트가 바꾼 파일을 옆이 앞질러 고치지 않는지,
// 허브가 꺼진 동안에도 그런지, 평소 명령은 막히지 않고 함께 도는지. CLI 만 대본이라 토큰을 쓰지 않는다. 판단의 규칙은 keep.test.js 가 본다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, until } from './lab.js';

const script = (work) => `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const has = (name) => fs.existsSync(path.join(base, name));
const put = (name, text = '') => fs.writeFileSync(path.join(base, name), text);
const log = (value) => fs.appendFileSync(path.join(base, 'log.jsonl'), JSON.stringify({ at: Date.now(), ...value }) + '\\n');
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
export async function owner(api) {
  for (const [, id] of api.prompt.matchAll(/\\[보고 #(\\d+) /g)) await api.tool('accept', { id: Number(id) });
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
  const tool = (file, ...args) => api.shell(['node', '"' + path.join(base, file).replace(/\\\\/g, '/') + '"', ...args].join(' '));
  const report = async () => { const args = { result: 'done', summary: name, changedFiles: ['src'], checks: [], unverified: [] }; if ((await api.tool('report', args)).isError) await api.tool('report', args); };
  ${work}
}`;
async function start(t, work, options = {}) {
  const lab = await makeLab(t, { script: script(work), env: { NODE_TEST_CONTEXT: undefined }, ...options });
  await lab.setup();
  return {
    lab,
    log: (on) => { try { return fs.readFileSync(path.join(lab.base, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((item) => item.on === on); } catch { return []; } },
    put: (name, text = '') => fs.writeFileSync(path.join(lab.base, name), text),
    has: (name) => fs.existsSync(path.join(lab.base, name)),
    owners: () => Object.fromEntries(lab.db('SELECT s.path, s.unsure_json, substr(a.goal, 3) AS name FROM snapshots s JOIN assignments a ON a.id = s.assignment_id ORDER BY s.path, s.id').map((row) => [row.path, `${row.name}${row.unsure ? '?' : ''}`])),
  };
}
const CLOBBER = `import fs from 'node:fs';
fs.writeFileSync('src/one.txt', '스크립트가 덮음'); fs.rmSync('src/two.txt'); fs.writeFileSync('src/mine.txt', '스크립트가 만듦');`;

describe('무엇을 바꿀지 모르는 명령 · 진짜 서버', { concurrency: 3 }, () => {
  for (const on of [true, false]) test(`옆이 쥔 파일을 스크립트가 덮고 지워도 옆의 수정이 돌아온다 (허브 ${on ? '켜짐' : '꺼짐'})`, { timeout: 180_000 }, async (t) => {
    const { lab, log, put, has, owners } = await start(t, `
  if (name === '가') {
    for (const file of ['one', 'two']) await api.edit('src/' + file + '.txt', '가 의 수정');
    put('held'); await wait('done');
    return void await report();
  }
  if (read('src/mine.txt') === null) {
    await wait('held', 'go');
    const { exitCode, text } = await tool('clobber.mjs');
    log({ on: 'ran', exitCode, text, left: ['one', 'two', 'mine'].map((file) => read('src/' + file + '.txt')) });
    put('done');
    return; // 남은 것은 쥔 파일뿐이라 턴을 끝낸다
  }
  log({ on: 'again', prompt: api.prompt });
  await report();`, { files: { 'src/one.txt': '원본', 'src/two.txt': '원본' } });
    put('clobber.mjs', CLOBBER);
    const id = await lab.ask('가 나');
    await until(() => has('held'), '가 가 고침', 60_000);
    if (!on) await lab.down();
    put('go');
    await until(() => log('ran').length, '나 가 돌림', 60_000);
    if (!on) await lab.up();
    const [{ exitCode, text, left }] = log('ran');
    assert.deepEqual([exitCode, left], [0, ['가 의 수정', '가 의 수정', '스크립트가 만듦']]);
    assert.match(text, /되돌려 놓았습니다[^]*src\/one\.txt: #\d+ 화면 이 고치는 중\. 네 명령이 쓴 내용은 (.+one\.txt)\n[^]*src\/two\.txt/);
    assert.equal(fs.readFileSync(/네 명령이 쓴 내용은 (.+one\.txt)/.exec(text)[1], 'utf8'), '스크립트가 덮음', '덮으려던 내용도 볼 수 있다');
    await lab.waitFor(id, '오너', 'reported', 90_000);
    assert.match(log('again')[0].prompt, /이제 고칠 수 있다: .*src\/one\.txt/, '자리가 나면 이어서 한다');
    assert.deepEqual(owners(), { 'src/mine.txt': '나', 'src/one.txt': '가', 'src/two.txt': '가' });
    assert.ok((await lab.view(id)).messages.some((item) => /고치던 src\/one\.txt 이 바뀌어/.test(item.text)), '사용자도 안다');
  });

  test('아직 도는 스크립트가 바꾼 파일을 옆이 고치려 하면 기다리고, 두 수정이 모두 남는다', { timeout: 180_000 }, async (t) => {
    const { lab, log, put, owners } = await start(t, `
  if (name === '가') { await tool('slow.mjs'); return void await report(); }
  await wait('wrote');
  const now = read('src/x.txt');
  const { isError, text } = await api.edit('src/x.txt', now + '나\\n');
  log({ on: isError ? 'wait' : 'ok', text });
  if (!isError) await report();`, { files: { 'src/x.txt': '원본\n' } });
    put('slow.mjs', `import fs from 'node:fs';\nfs.appendFileSync('src/x.txt', '가\\n');\nfs.writeFileSync(${JSON.stringify(path.join(lab.base, 'wrote'))}, '');\nsetTimeout(() => fs.appendFileSync('src/x.txt', '가 또\\n'), 4000);\n`);
    const id = await lab.ask('가 나');
    await lab.waitFor(id, '오너', 'reported', 120_000);
    assert.match(log('wait')[0].text, /src\/x\.txt: #\d+ 화면 이 고치는 중/);
    assert.equal(lab.read('src/x.txt').toString(), '원본\n가\n가 또\n나\n');
    assert.deepEqual(lab.db("SELECT substr(a.goal, 3) AS name FROM snapshots s JOIN assignments a ON a.id = s.assignment_id WHERE s.path = 'src/x.txt' ORDER BY s.id").map((row) => row.name), ['가', '나']);
    assert.deepEqual(Object.keys(owners()), ['src/x.txt']);
  });

  test('옆이 파일을 쥐고 있어도 시험·조회·스크립트는 막히지 않고 한꺼번에 돈다', { timeout: 180_000 }, async (t) => {
    const names = ['가', '나', '다', '라'];
    const { lab, log, put, owners } = await start(t, `
  await api.edit('src/' + name + '.txt', name);
  put('ready-' + name); await wait(...['가', '나', '다', '라'].map((item) => 'ready-' + item));
  for (const command of ['git status --short', 'node --test src/a.test.mjs', 'ls src | sort', 'node "' + path.join(base, 'out.mjs').replace(/\\\\/g, '/') + '" ' + name]) {
    const from = Date.now(); const { isError, text } = await api.shell(command);
    log({ on: 'ran', name, command, isError, text, from, ms: Date.now() - from });
  }
  await report();`, { files: { 'src/a.test.mjs': "import { test } from 'node:test';\ntest('느린 시험', () => new Promise((done) => { setTimeout(done, 3000); }));\n" } });
    put('out.mjs', "import fs from 'node:fs';\nfs.writeFileSync(`src/out-${process.argv[2]}.txt`, 'x');\n");
    const id = await lab.ask(names.join(' '));
    await lab.waitFor(id, '오너', 'reported', 120_000);
    const ran = log('ran');
    assert.deepEqual([ran.length, ran.filter((item) => item.isError || /되돌려|바뀌었/.test(item.text)).map((item) => item.text)], [16, []]);
    const tests = ran.filter((item) => item.command.startsWith('node --test'));
    assert.ok(Math.max(...tests.map((item) => item.from)) < Math.min(...tests.map((item) => item.from + item.ms)), '넷의 시험이 함께 돈다');
    for (const name of names) assert.equal(owners()[`src/${name}.txt`], name);
    // 넷이 거의 같은 순간에 돌린 스크립트라 누구의 것인지 모를 수 있다. 그러면 확실하지 않다고 적혀야 한다
    for (const name of names) assert.ok([name, ...names.map((item) => `${item}?`)].includes(owners()[`src/out-${name}.txt`]), JSON.stringify(owners()));
    if (process.env.SEATS_SHOW) console.log(ran.map((item) => `${item.ms}ms ${item.command.slice(0, 40)}`).join('\n'), owners());
  });
});
