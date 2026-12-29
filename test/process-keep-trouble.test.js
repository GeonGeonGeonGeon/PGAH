// 되돌려 놓기가 거꾸로 해를 끼치는 경우를 진짜 서버·중계·훅으로 만들어 본다. 판단만 보는 것은 keep-trouble.test.js 다.
// CLI 만 대본이라 토큰을 쓰지 않는다. SEATS_SHOW=1 이면 자세한 기록을 찍는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeLab, nodesWith, until } from './lab.js';

// 담당마다 할 일을 이름으로 나눈다. X 는 모두가 다투는 파일이다
const script = (roles) => `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const X = 'src/x.txt';
const has = (name) => fs.existsSync(path.join(base, name));
const put = (name, text = '') => fs.writeFileSync(path.join(base, name), text);
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const log = (on, value = {}) => fs.appendFileSync(path.join(base, 'log.jsonl'), JSON.stringify({ at: Date.now(), on, x: read(X), ...value }) + '\\n');
// 담당이 나눠 준 일. 옆의 스크립트가 도는 동안 X 를 이어 고치고 바로 끝낸다
export async function worker(api) {
  while (!has('idling')) await api.sleep(20);
  await api.edit(X, '손 의 수정');
  const args = { result: 'done', summary: '손', changedFiles: [X], checks: [], unverified: [] };
  if ((await api.tool('report', args)).isError) await api.tool('report', args);
}
export async function owner(api) {
  const [, again] = /\\[사용자 · M\\d+\\]\\n다시 (\\d+)/.exec(api.prompt) ?? [];
  if (again) { await api.tool('rerun_assignment', { id: Number(again), why: '사용자가 이어서 하라고 함' }); return; }
  for (const [, id] of api.prompt.matchAll(/\\[보고 #(\\d+) /g)) await api.tool('accept', { id: Number(id) });
  const [, names] = /\\[사용자 · M\\d+\\]\\n([^\\n]+)/.exec(api.prompt) ?? [];
  if (names) {
    await api.tool('save_issue', { title: names, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    await api.tool('delegate', { assignments: names.split(' ').map((name) => ({ to: '화면', goal: '일 ' + name, rules: ['R1'], paths: ['src'], readOnly: false, checks: [] })) });
    return;
  }
  if ((await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' })).isError) api.say('기다립니다');
}
const roles = {${Object.entries(roles).map(([name, work]) => `\n  async ${name}({ api, wait, tool }) {${work}\n  },`).join('')}
};
export async function lead(api) {
  const memory = path.join(base, 'talk-' + api.session);
  const name = /목표: 일 ([^\\n]+)/.exec(api.prompt)?.[1] ?? read(memory);
  if (read(memory) === null) {
    fs.writeFileSync(memory, name);
    const wait = async (...files) => { while (!files.every(has)) await api.sleep(20); };
    const tool = (file, ...args) => api.shell(['node', '"' + path.join(base, file).replace(/\\\\/g, '/') + '"', ...args].join(' '));
    let early = false; // 참을 돌려주면 남을 기다리지 않고 바로 보고한다
    try { early = await roles[name]({ api, wait, tool }); } catch (error) { log('오류', { text: error.stack }); }
    log('다함', { name });
    if (!early) await wait('end');
  } else log('이어서', { name, text: api.prompt });
  const args = { result: 'done', summary: name, changedFiles: ['src'], checks: [], unverified: [] };
  const report = async () => { const { isError, text } = await api.tool('report', args); log('보고', { name, isError, text }); return isError; };
  if (await report()) await report();
}`;
const TOOLS = {
  // 덮고 정한 시간만큼 더 돈다. 둘째 값은 덮기 전에 쉬는 시간이다
  'clobber.mjs': "import fs from 'node:fs';\nconst put = (name) => fs.writeFileSync(new URL(name, import.meta.url), '');\nput('./started');\nsetTimeout(() => { fs.writeFileSync('src/x.txt', '스크립트가 덮음'); put('./clobbered'); setTimeout(() => {}, Number(process.argv[2])); }, Number(process.argv[3] ?? 0));\n",
  'idle.mjs': "import fs from 'node:fs';\nfs.writeFileSync(new URL('./idling', import.meta.url), '');\nsetTimeout(() => {}, Number(process.argv[2]));\n",
  // 작업자가 끝날 때까지 돈다. 아무것도 바꾸지 않는다
  'hold.mjs': "import fs from 'node:fs';\nfs.writeFileSync(new URL('./idling', import.meta.url), '');\nconst timer = setInterval(() => { if (fs.existsSync(new URL('./worker-over', import.meta.url))) { clearInterval(timer); setTimeout(() => {}, 1000); } }, 50);\n",
  'make.mjs':"import fs from 'node:fs';\nsetTimeout(() => { fs.writeFileSync('src/x.txt', '만듦'); fs.writeFileSync(new URL('./made', import.meta.url), ''); }, 500);\nsetTimeout(() => {}, Number(process.argv[2]));\n",
};
const TEST = 'node --test src/slow.test.mjs';
const FILES = { 'src/x.txt': '원본', 'src/slow.test.mjs': "import { test } from 'node:test';\ntest('느린 시험', () => new Promise((done) => { setTimeout(done, 1500); }));\n" };

// count 는 끝까지 갈 담당의 수, during 은 그동안 밖에서 할 일이다
async function play(t, roles, { files = FILES, env = {}, count = Object.keys(roles).length, during = async () => {} } = {}) {
  const lab = await makeLab(t, { script: script(roles), files, env: { NODE_TEST_CONTEXT: undefined, ...env } });
  await lab.setup();
  for (const [name, text] of Object.entries(TOOLS)) fs.writeFileSync(path.join(lab.base, name), text);
  const names = Object.keys(roles);
  const id = await lab.ask(names.join(' '));
  const log = () => { try { return fs.readFileSync(path.join(lab.base, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; } };
  await during({ lab, has: (name) => fs.existsSync(path.join(lab.base, name)), put: (name) => fs.writeFileSync(path.join(lab.base, name), '') });
  await until(() => log().filter((item) => item.on === '다함').length === count, '모두 마침', 150_000);
  if (process.env.SEATS_SHOW) console.log(t.name, JSON.stringify(log(), null, 1), (await lab.view(id)).messages.filter((item) => item.sender === 'system').map((item) => item.text));
  assert.deepEqual(log().filter((item) => item.on === '오류').map((item) => item.text), []);
  fs.writeFileSync(path.join(lab.base, 'end'), '');
  // 파일이나 남긴 사본에 이 내용이 있는가
  const outputs = path.join(lab.data, 'outputs');
  const left = () => [lab.read('src/x.txt')?.toString() ?? null, ...(fs.existsSync(outputs) ? fs.readdirSync(outputs, { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).map((item) => fs.readFileSync(path.join(item.parentPath, item.name), 'utf8')) : [])];
  return { lab, id, log, left, on: (name) => log().find((item) => item.on === name), idOf: (name) => lab.db('SELECT id FROM assignments WHERE goal = ?', `일 ${name}`)[0].id };
}
const HOLD = "\n    await api.edit(X, '가 의 수정'); put('held');";

describe('되돌려 놓기의 틈 · 진짜 서버', { concurrency: 3 }, () => {
  test('덮은 스크립트가 도는 동안 쥔 쪽의 시험이 먼저 끝나도, 덮은 쪽이 듣는다', { timeout: 240_000 }, async (t) => {
    const { on } = await play(t, {
      가: `${HOLD} await wait('clobbered'); await api.shell(${JSON.stringify(TEST)}); log('시험 끝');`,
      나: "\n    await wait('held'); const { text } = await tool('clobber.mjs', 9000); log('덮음', { text });",
    });
    assert.equal(on('시험 끝').x, '가 의 수정');
    assert.match(on('덮음').text, /되돌려 놓았습니다/);
  });

  test('셋이 돌 때 덮지 않은 배정이 대신 탓을 듣고 덮은 배정이 모르는 일이 없다', { timeout: 240_000 }, async (t) => {
    const { on } = await play(t, {
      가: `${HOLD} await wait('done');`,
      나: "\n    await wait('held'); const { text } = await tool('clobber.mjs', 9000, 3000); log('덮음', { text }); put('done');",
      다: "\n    await wait('started'); const { text } = await tool('idle.mjs', 5000); log('상관없음', { text });",
    });
    assert.match(on('덮음').text, /되돌려 놓았습니다/, `상관없는 쪽이 들은 말: ${on('상관없음').text}`);
  });

  test('제 스크립트가 만든 파일을, 옆의 상관없는 스크립트가 먼저 끝났다고 못 고치게 되지 않는다', { timeout: 240_000 }, async (t) => {
    const { on } = await play(t, {
      가: "\n    await wait('idling'); await tool('make.mjs', 9000); const { isError, text } = await api.edit(X, '가 가 다듬음'); log('다듬기', { isError, text });",
      나: "\n    await tool('idle.mjs', 5000); log('상관없음');",
    }, { files: { 'src/a.txt': 'a' } });
    assert.ok(!on('다듬기').isError, on('다듬기').text);
  });

  test('확실하지 않게 받은 파일을 직접 고친 뒤 옆의 스크립트가 덮어도, 고친 내용이 남는다', { timeout: 240_000 }, async (t) => {
    const { on, left } = await play(t, {
      가: "\n    const one = tool('idle.mjs', 6000); await wait('edited'); await one; await tool('clobber.mjs', 10); log('덮음');",
      나: "\n    await wait('idling'); await tool('make.mjs', 700); const { isError } = await api.edit(X, '나 가 직접 고침'); log('고침', { isError }); put('edited');",
    }, { files: { 'src/a.txt': 'a' } });
    assert.equal(on('고침').isError, false);
    assert.ok(left().includes('나 가 직접 고침'), `파일과 남은 사본: ${JSON.stringify(left())}`);
  });

  test('덮은 스크립트가 아직 도는 동안 쥔 쪽이 끝나도, 쥔 쪽의 수정이 말없이 사라지지 않는다', { timeout: 240_000 }, async (t) => {
    const { left, lab, idOf } = await play(t, {
      가: `${HOLD} await wait('clobbered'); return true;`,
      나: "\n    await wait('held'); const { text } = await tool('clobber.mjs', 9000); log('덮음', { text });",
    });
    if (process.env.SEATS_SHOW) console.log(left(), lab.db('SELECT assignment_id, path, unsure_json FROM snapshots'));
    const told = lab.db('SELECT body_json FROM reports WHERE assignment_id = ?', idOf('가')).length > 1;
    assert.ok(left().includes('가 의 수정') || told, `파일과 남은 사본: ${JSON.stringify(left())}`);
  });

  test('덮은 쪽이 스크립트 도중에 멈춰도, 쥔 쪽의 수정이 말없이 사라지지 않는다', { timeout: 240_000 }, async (t) => {
    const { left } = await play(t, {
      가: `${HOLD} await wait('stopped'); return true;`,
      나: "\n    await wait('held'); await tool('clobber.mjs', 60000);",
    }, {
      count: 1,
      async during({ lab, has, put }) {
        await until(() => has('clobbered'), '나 가 덮음', 90_000);
        const [{ id }] = lab.db("SELECT id FROM assignments WHERE goal = '일 나'");
        await lab.api(`/api/assignments/${id}/stop`, {});
        await until(() => !lab.db("SELECT 1 AS x FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running')", id).length, '나 가 꺼짐', 60_000);
        put('stopped');
      },
    });
    assert.ok(left().includes('가 의 수정'), `파일과 남은 사본: ${JSON.stringify(left())}`);
  });

  test('무엇을 바꾸는지 여러 꼴로 적은 명령도 옆이 쥔 파일을 바꾼 채로 끝나지 않는다', { timeout: 240_000 }, async (t) => {
    const commands = ['node fix.mjs src/v1.txt', 'ls src/v2.txt | while read f; do mv "$f" "$f.bak"; done', 'tar cf pack.tar -C other src && tar xf pack.tar', 'npm run format --silent', 'git checkout -f', 'uniq other/o.txt src/v6.txt', 'xxd -r other/o.hex src/v7.txt', 'git config --file src/v8.txt a.b c', 'git rm -fq src/v9.txt', 'bash other/run.sh', 'powershell -NoProfile -Command "Move-Item src/v11.txt src/v11.bak"', 'curl -so src/v12.txt "file:///$(cygpath -m "$PWD")/other/o.txt"', 'node fix.mjs src/v13.txt & wait'];
    const files = Object.fromEntries(commands.map((_, n) => [`src/v${n + 1}.txt`, '원본\n']));
    const { log } = await play(t, {
      가: `\n    for (let n = 1; n <= ${commands.length}; n += 1) await api.edit('src/v' + n + '.txt', '가 가 고침\\n'); put('held'); await wait('done');`,
      나: `\n    await wait('held'); for (const [n, command] of ${JSON.stringify(commands)}.entries()) { const { text, isError } = await api.shell(command); log('해 봄', { command, isError, text, left: read('src/v' + (n + 1) + '.txt') }); } put('done');`,
    }, { files: { ...files, 'other/src/v3.txt': '묶음에서 나옴\n', 'other/o.txt': 'o\n', 'other/o.hex': '00000000: 6f0a  o.\n', 'other/run.sh': 'rm src/v10.txt\n', 'fix.mjs': "import fs from 'node:fs';\nfs.writeFileSync(process.argv[2], '스크립트');\n", 'package.json': JSON.stringify({ scripts: { format: 'node fix.mjs src/v4.txt' } }) } });
    const tried = log().filter((item) => item.on === '해 봄');
    if (process.env.SEATS_SHOW) console.log(tried.map((item) => `${item.left === '가 가 고침\n' ? '남음' : '사라짐'} | ${item.command} | ${item.text.replaceAll('\n', ' ').slice(0, 160)}`).join('\n'));
    assert.deepEqual(tried.filter((item) => item.left !== '가 가 고침\n').map((item) => item.command), []);
  });

  test('셸로 부른 apply_patch 로 고친 내용도, 옆이 덮으면 옛 내용이 아니라 고친 내용으로 돌아온다', { timeout: 240_000 }, async (t) => {
    // Codex 의 셸에는 이 이름의 프로그램이 있다. 여기서는 정해진 대로 고치는 것을 앞에 둔다
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-bin-'));
    t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
    fs.writeFileSync(path.join(bin, 'apply_patch'), '#!/bin/sh\ncat > /dev/null\nprintf "가 의 수정" > src/x.txt\n', { mode: 0o755 });
    const PATH = Object.keys(process.env).find((key) => /^path$/i.test(key));
    const patch = "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: src/x.txt\n@@\n-원본\n+가 의 수정\n*** End Patch\nEOF";
    const { on } = await play(t, {
      가: `\n    const { text, isError } = await api.shell(${JSON.stringify(patch)}); log('고침', { text, isError }); await api.sleep(31000); put('held');`,
      나: "\n    await wait('held'); const { text } = await tool('clobber.mjs', 10); log('덮음', { text });",
    }, { env: { [PATH]: `${bin}${path.delimiter}${process.env[PATH]}` } });
    assert.deepEqual([on('고침').isError, on('고침').x], [false, '가 의 수정'], on('고침').text);
    assert.equal(on('덮음').x, '가 의 수정');
  });

  test('쥔 쪽의 빌드가 바꾼 것을, 옆이 상관없는 스크립트를 돌리고 있었다고 말없이 되돌리지 않는다', { timeout: 240_000 }, async (t) => {
    const { on } = await play(t, {
      가: "\n    await api.edit(X, '가 의 수정'); put('held'); await wait('idling'); const { text } = await api.shell('npm run build --silent'); log('빌드', { text });",
      나: "\n    await wait('held'); await tool('idle.mjs', 8000); log('상관없음');",
    }, { files: { ...FILES, 'package.json': JSON.stringify({ scripts: { build: 'node pack.cjs build' } }), 'pack.cjs': "require('node:fs').writeFileSync('src/x.txt', '빌드가 씀');\n" } });
    assert.ok(on('빌드').x === '빌드가 씀' || /되돌/.test(on('빌드').text), `빌드 뒤 내용은 '${on('빌드').x}', 가 가 들은 말: '${on('빌드').text}'`);
  });

  test('뒤에서 도는 명령이 쥔 파일을 덮으면, 적어도 앞 내용을 남기고 알린다', { timeout: 240_000 }, async (t) => {
    const { on } = await play(t, {
      가: `${HOLD} await wait('clobbered'); const { text } = await api.shell(${JSON.stringify(TEST)}); log('시험 끝', { text });`,
      나: "\n    await wait('held'); await api.shell('(sleep 3; node \"' + path.join(base, 'clobber.mjs').replace(/\\\\/g, '/') + '\" 10) > /dev/null 2>&1 &'); log('뒤에서 돌림'); await wait('clobbered');",
    });
    assert.ok(on('시험 끝').x === '가 의 수정' || /앞 내용은/.test(on('시험 끝').text), `파일에는 '${on('시험 끝').x}', 가 가 들은 말: ${on('시험 끝').text}`);
  });

  test('스크립트가 덮은 채 PC 가 꺼졌다 켜져도, 쥔 쪽의 내용으로 돌아오고 덮은 쪽만 한 번 듣는다', { timeout: 240_000 }, async (t) => {
    const { lab, id, log } = await play(t, {
      가: `${HOLD} await wait('없는 신호');`,
      나: "\n    await wait('held'); await tool('clobber.mjs', 60000);",
    }, {
      count: 0,
      async during({ lab, has }) {
        await until(() => has('clobbered'), '나 가 덮음', 90_000);
        await lab.down();
        for (const pid of await nodesWith(path.basename(lab.base))) try { process.kill(pid, 'SIGKILL'); } catch { /* 그사이 끝남 */ }
        assert.equal(lab.read('src/x.txt').toString(), '스크립트가 덮음');
        await lab.up();
      },
    });
    await lab.waitFor(id, '오너', 'reported', 90_000);
    assert.equal(lab.read('src/x.txt').toString(), '가 의 수정');
    const heard = (name) => log().filter((item) => item.on === '보고' && item.name === name && /src\/x\.txt/.test(item.text)).map((item) => /그쪽의 내용으로 되돌려 놓았습니다/.test(item.text));
    assert.deepEqual([heard('가'), heard('나')], [[], [true]]);
    assert.equal(lab.db('SELECT count(*) AS n FROM seat_notes')[0].n, 0);
    assert.equal(lab.stderr, '');
  });

  test('쥔 쪽에 전하지 못한 알림이 있는 채로 허브가 꺼졌다 켜져도, 쥔 쪽이 한 번만 듣는다', { timeout: 240_000 }, async (t) => {
    const { lab, id, log, on } = await play(t, {
      가: `${HOLD} log('첫째', await tool('idle.mjs', 12000)); log('둘째', await tool('idle.mjs', 10));`,
      나: "\n    await wait('held', 'idling'); await tool('clobber.mjs', 10); log('덮음'); put('덮음');",
    }, {
      async during({ lab, has }) {
        await until(() => has('덮음'), '나 가 덮고 끝냄', 90_000);
        assert.deepEqual(lab.db('SELECT kind, path FROM seat_notes').map((row) => [row.kind, row.path]), [['lost', 'src/x.txt']]);
        await lab.down(); await lab.up();
      },
    });
    await lab.waitFor(id, '오너', 'reported', 90_000);
    assert.match(on('첫째').text, /누가 바꿨는지 알 수 없어[^]*- src\/x\.txt: [^]*앞 내용은 /);
    assert.doesNotMatch(on('둘째').text + log().filter((item) => item.on === '보고').map((item) => item.text).join(''), /src\/x\.txt/);
    assert.equal(lab.db('SELECT count(*) AS n FROM seat_notes')[0].n, 0);
    assert.equal(lab.stderr, '');
  });

  test('제 수정이 덮였다는 말을 듣기 전에 사용자가 멈추고 허브까지 다시 켜져도, 대화에 한 번 남고 다시 실행한 배정이 한 번 듣는다', { timeout: 240_000 }, async (t) => {
    const { lab, id, log, idOf } = await play(t, {
      가: `${HOLD} await tool('idle.mjs', 60000);`,
      나: "\n    await wait('held', 'idling'); await tool('clobber.mjs', 10); put('덮음'); await wait('stopped');",
    }, {
      count: 1,
      async during({ lab, has, put }) {
        await until(() => has('덮음'), '나 가 덮고 끝냄', 90_000);
        const [{ id }] = lab.db("SELECT id FROM assignments WHERE goal = '일 가'");
        await lab.api(`/api/assignments/${id}/stop`, {});
        await lab.down(); await lab.up(); // 멈추는 도중일 수도 있다
        await until(() => lab.db("SELECT 1 AS x FROM assignments WHERE id = ? AND status = 'cancelled' AND NOT EXISTS (SELECT 1 FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running'))", id, id).length, '가 가 꺼짐', 60_000);
        put('stopped');
      },
    });
    const chat = async () => (await lab.view(id)).messages.filter((item) => item.sender === 'system' && /듣기 전에 끝났습니다/.test(item.text)).length;
    await until(chat, '대화에 남음', 30_000);
    await lab.down(); await lab.up();
    await lab.api(`/api/issues/${id}/messages`, { text: `다시 ${idOf('가')}` });
    const again = await until(() => log().find((item) => item.on === '이어서' && item.name === '가'), '가 를 다시 실행', 60_000);
    assert.match(again.text, /\[멈추기 전에 알리지 못한 것\][^]*- src\/x\.txt: [^]*앞 내용은 /);
    await until(() => log().some((item) => item.on === '보고' && item.name === '가' && !item.isError), '가 의 보고', 60_000);
    assert.doesNotMatch(log().filter((item) => item.on === '보고').map((item) => item.text).join(''), /앞 내용은/);
    assert.equal(await chat(), 1);
    assert.deepEqual(lab.db("SELECT assignment_id FROM inbox WHERE kind = 'kept'").map((row) => row.assignment_id), [idOf('가')], '우편함에는 한 번, 그 배정에게만');
    assert.equal(lab.stderr, '');
  });

  test('담당이 고친 파일을 작업자가 이어 고치고 끝냈으면, 그동안 돌던 옆의 상관없는 스크립트가 끝나도 작업자의 수정이 파일에 남는다', { timeout: 240_000 }, async (t) => {
    const { on } = await play(t, {
      가: "\n    await api.edit(X, '가 의 수정'); await api.tool('delegate', { assignments: [{ to: '손', goal: '이어 고침', rules: ['R1'], paths: ['src'], readOnly: false, checks: [] }] }); put('held'); return true;",
      나: "\n    await wait('held'); const { text } = await tool('hold.mjs'); log('상관없음', { text });",
    }, {
      async during({ lab, put }) {
        await until(() => lab.db("SELECT 1 AS x FROM assignments a WHERE name = '손' AND status = 'reported' AND NOT EXISTS (SELECT 1 FROM runs WHERE assignment_id = a.id AND ended_at IS NULL)").length, '손 이 끝남', 90_000);
        put('worker-over');
      },
    });
    assert.equal(on('상관없음').x, '손 의 수정', `옆이 들은 말: ${on('상관없음').text}`);
  });

  test('제 수정이 덮였다는 말을 듣기 전에 사용자가 멈추면, 대화에 어느 파일이고 앞 내용이 어디 있는지 남고 그곳에 정말 있다', { timeout: 240_000 }, async (t) => {
    const { lab, id, idOf } = await play(t, {
      가: `${HOLD} await tool('idle.mjs', 60000);`,
      나: "\n    await wait('held', 'idling'); await tool('clobber.mjs', 10); put('덮음'); await wait('stopped');",
    }, {
      count: 1,
      async during({ lab, has, put }) {
        await until(() => has('덮음'), '나 가 덮고 끝냄', 90_000);
        const [{ id }] = lab.db("SELECT id FROM assignments WHERE goal = '일 가'");
        await lab.api(`/api/assignments/${id}/stop`, {});
        await until(() => !lab.db("SELECT 1 AS x FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running')", id).length, '가 가 꺼짐', 60_000);
        put('stopped');
      },
    });
    const told = await until(async () => { const list = (await lab.view(id)).messages.filter((item) => item.sender === 'system' && /듣기 전에 끝났습니다/.test(item.text)); return list.length ? list : null; }, '대화에 남음', 30_000);
    assert.equal(told.length, 1);
    const [, name] = new RegExp(`- src/x\\.txt: [^]*data/outputs/${idOf('가')}/(\\S+)`).exec(told[0].text) ?? [];
    assert.ok(name, told[0].text);
    assert.equal(fs.readFileSync(path.join(lab.data, 'outputs', String(idOf('가')), name), 'utf8'), '가 의 수정');
    assert.equal(lab.db('SELECT count(*) AS n FROM seat_notes')[0].n, 0);
    assert.equal(lab.stderr, '');
  });
});
