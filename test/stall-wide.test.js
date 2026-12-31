// 글자만 조금씩 바꿔 가며 헛도는 것과 정말 멈춘 명령은 알리고, 비슷해 보여도 나아가고 있는 일은 알리지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub } from './helpers.js';
import claude from '../server/runner/adapters/claude.js';
import codex from '../server/runner/adapters/codex.js';
import { trackWork } from '../server/runner/processes.js';

const MIN = 60_000;

function solo() {
  const h = makeHub();
  const { root } = h.issue();
  let count = 0;
  const feed = (line) => h.events(root, claude.events(JSON.stringify(line)));
  const run = () => h.store.get('runs', h.live(root).run.id);
  const w = {
    h, root, run,
    now: () => h.hub.now(),
    begin(name, input) {
      const id = `call${count += 1}`;
      feed({ type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', id, name, input }] } });
      return (code = 0, text = '') => feed({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: code !== 0, content: code && name === 'Bash' ? `Exit code ${code}\n${text}` : text }] } });
    },
    shell(command, code = 0, text = '') { w.begin('Bash', { command })(code, text); },
    tool(name, input, text = '', code = 0) { w.begin(name, input)(code, text); },
    edit(file = 'src/a.js', code = 0, text = '') { w.begin('Edit', { file_path: file, old_string: `앞 ${count}`, new_string: `뒤 ${count}` })(code, text); },
    // 점검은 5초마다 한다
    stall() { h.advance(6000); return run().stall; },
    // 1분씩 지나며 처음 뜬 때(분). 뜨지 않으면 null
    until(minutes, each = () => {}) { for (let i = 1; i <= minutes; i += 1) { each(i); h.advance(MIN); if (run().stall) return i; } return null; },
  };
  return w;
}
// 세 번까지는 뜨지 않고 네 번째에 뜨는지 본다
function fourth(title, steps) {
  const w = solo();
  steps(w).forEach((step, index) => {
    step();
    const stall = w.stall();
    if (index < 3) assert.equal(stall, null, `${title}: ${index + 1}번째에 벌써 뜸 ${stall?.text}`);
    else assert.ok(stall, `${title}: ${index + 1}번째에도 뜨지 않음`);
  });
  return w.run().stall;
}
const quietly = (title, act) => { const w = solo(); act(w, () => assert.equal(w.stall()?.text ?? null, null, title)); assert.equal(w.stall()?.text ?? null, null, title); };

// ── 알린다 ──

test('보는 방법만 바꿔 가며 같은 것을 다시 돌리면 결과의 글이 달라도 알린다', () => {
  const views = ['npm test', 'npm test 2>&1 | tail -20', 'npm  test 2>&1 | tail -n 50', 'npm test > /tmp/out.txt 2>&1; echo "끝: $?"'];
  assert.match(fourth('자르기', (w) => views.map((command, i) => () => w.shell(command, 0, `결과 ${'가'.repeat(i)}`))).text, /글자만 바꾼 같은 호출을 4번 되풀이함/);
  fourth('사이에 읽기', (w) => views.map((command, i) => () => { w.tool('Read', { file_path: `src/${i}.js` }, `내용 ${i}`); w.shell(command, 0, `결과 ${'가'.repeat(i)}`); }));
  fourth('기다리는 시간', (w) => [1, 2, 5, 9].map((s) => () => w.shell(`sleep ${s}; node server.js --once`, 0, `포트 ${s}`)));
});

test('보이는 모양을 정하는 옵션만 바꾸고 결과가 같으면 알린다', () => {
  fourth('찾기', (w) => ['grep foo src/a.js', 'grep -n foo src/a.js', 'grep -E foo src/a.js', 'grep "foo" src/a.js'].map((command) => () => w.shell(command, 0, 'const foo')));
  fourth('Grep', (w) => [1, 2, 3, 4].map((n) => () => w.tool('Grep', { pattern: 'foo', path: 'src', '-C': n }, 'No matches found')));
});

test('넣어 보는 글자만 바꾸고 같은 까닭으로 거절되면 알린다', () => {
  const tries = {
    옵션: [['--all', '--full', '--every', '--whole'], (x) => [`node cli.js export ${x}`, `error: unknown option '${x}'\nUsage: cli [options]`]],
    '옵션의 값': [['fast', 'quick', 'rapid', 'speedy'], (x) => [`node cli.js build --mode=${x}`, `Invalid mode: ${x}`]],
    '스크립트 이름': [['tset', 'tests', 'test-all', 'test:every'], (x) => [`npm run ${x}`, `npm error Missing script: "${x}"\nnpm error\nnpm error Did you mean this?\nnpm error   npm run ${x.slice(0, 2)}`]],
    '없는 파일': [['run.js', 'src/run.js', './lib/run.js', 'scripts/run.js'], (x) => [`node ${x}`, `node:internal/modules/cjs/loader:1228\nError: Cannot find module 'C:\\proj\\${x.replace('./', '').replaceAll('/', '\\')}'\n    at Module._resolveFilename (node:internal:1225:15)`]],
    '한 줄 코드': [['a()', 'b(1)', 'c(1, 2)', 'd()'], (x) => [`node -e "const db = open(); db.${x}"`, `[eval]:1\nconst db = open(); db.${x}\n           ^\n\nReferenceError: open is not defined\n    at [eval]:1:12`]],
  };
  for (const [title, [values, make]] of Object.entries(tries)) {
    const stall = fourth(title, (w) => values.map((value) => () => { const [command, text] = make(value); w.shell(command, 1, text); }));
    assert.match(stall.text, /조금씩 바꿔 가며 같은 까닭으로 4번 실패함/, title);
  }
});

test('같은 파일 고치기가 바꿀 글만 달리하며 계속 실패하면 알리고, 성공하면 사라진다', () => {
  const w = solo();
  for (let i = 0; i < 4; i += 1) { assert.equal(w.stall(), null, `${i}번`); w.edit('src/a.js', 1, `String to replace not found in file.\nString: 앞 ${'가나다라'[i]}`); w.tool('Read', { file_path: 'src/a.js', offset: i * 10 }, `${i}`); }
  assert.match(w.stall().text, /같은 파일 고치기가 4번 실패함: src\/a\.js/);
  assert.equal(w.h.status(w.root), 'running', '알리기만 하고 멈추지 않는다');
  w.edit();
  assert.equal(w.stall(), null);
});

test('Codex 의 기록에서도 조금씩 바꾼 되풀이를 알리고, 고쳐 가면 알리지 않는다', () => {
  const start = () => {
    const h = makeHub();
    const { root } = h.issue();
    let count = 0;
    const feed = (item, result) => { const id = `i${count += 1}`; for (const [type, more] of [['item.started', {}], ['item.completed', result]]) h.events(root, codex.events(JSON.stringify({ type, item: { id, ...item, ...more } }))); };
    return {
      shell: (command, code, text) => feed({ type: 'command_execution', command }, { status: code ? 'failed' : 'completed', exit_code: code, aggregated_output: text }),
      patch: (status) => feed({ type: 'file_change', changes: [{ path: 'src/a.js', kind: 'update' }] }, { status }),
      stall: () => { h.advance(6000); return h.store.get('runs', h.live(root).run.id).stall; },
    };
  };
  const [views, refused, fixing] = [start(), start(), start()];
  for (const n of [10, 20, 30, 40]) { assert.equal(views.stall(), null); views.shell(`npm test | Select-Object -Last ${n}`, 0, `${n}줄`); }
  assert.equal(views.stall().kind, 'repeat');
  for (let i = 0; i < 4; i += 1) { assert.equal(refused.stall(), null); refused.patch('failed'); }
  assert.match(refused.stall().text, /같은 파일 고치기가 4번 실패함/);
  for (const n of [10, 20, 30, 40, 50]) { fixing.patch('completed'); fixing.shell(`npm test | Select-Object -Last ${n}`, 0, `${n}줄`); assert.equal(fixing.stall(), null); }
});

// ── 알리지 않는다 ──

test('고쳐 가며 보는 방법을 바꿔 다시 시험하는 것은 알리지 않는다', () => {
  quietly('고치고 시험', (w, check) => { for (let i = 1; i <= 8; i += 1) { w.edit(); w.shell(`npm test 2>&1 | tail -${i * 10}`, 0, `남은 실패 ${i}`); check(); } });
  quietly('옮기고 시험', (w, check) => { for (let i = 1; i <= 6; i += 1) { w.shell(`mv src/${i}.js lib/${i}.js`); w.shell(`npm test 2>&1 | tail -${i * 10}`, 0, `결과 ${i}`); check(); } });
});

test('여러 파일이나 낱말을 차례로 보고 찾는 것은 결과가 똑같아도 알리지 않는다', () => {
  const names = ['cart', 'user', 'order', 'pay', 'stock', 'mail'];
  const looks = {
    '한 파일을 나눠 읽기': (w, x, i) => w.shell(`sed -n ${i * 100},${i * 100 + 99}p src/big.js`, 0, `${x} 부분`),
    '조금씩 더 보기': (w, x, i) => w.shell(`head -${(i + 1) * 50} src/big.js`, 0, `처음부터 ${x} 까지`),
    'Read 로 나눠 읽기': (w, x, i) => w.tool('Read', { file_path: 'src/big.js', offset: i * 100, limit: 100 }, `${x} 부분`),
    '여러 낱말 찾기': (w, x) => w.tool('Grep', { pattern: x, path: 'src' }, 'No matches found'),
    '셸로 여러 낱말 찾기': (w, x) => w.shell(`grep -rn ${x} src`, 1),
    '없는 파일 찾아보기': (w, x) => w.shell(`cat src/${x}.js`, 1, `cat: src/${x}.js: No such file or directory`),
    '한 줄로 세기': (w, x) => w.shell(`grep -c ${x} src/a.js`, 0, '0'),
  };
  for (const [title, look] of Object.entries(looks)) quietly(title, (w, check) => names.forEach((name, i) => { look(w, name, i); check(); }));
});

test('파일마다 차례로 검사하는 것은 나오는 말이 같아도 알리지 않는다', () => {
  const names = ['cart', 'user', 'order', 'pay', 'stock', 'mail'];
  const checks = {
    '모두 통과': (x) => [`npx prettier --check src/${x}.js`, 0, 'All matched files use Prettier code style!'],
    '값으로 고르기': (x) => [`npm run check --workspace=${x}`, 0, '통과'],
    '저마다 실패': (x) => [`npx tsc --noEmit src/${x}.ts`, 2, `src/${x}.ts(3,5): error TS2304: Cannot find name 'process'.`],
    '이름으로 고른 시험': (x) => [`npx vitest run ${x}`, 1, ` FAIL  src/${x}.test.js > ${x} > invalid input\nAssertionError: expected 3 to be 4`],
    '넘겨주는 값이 다름': (x) => [`echo '{"name":"${x}"}' | node hook.js`, 0, '{"ok":true}'],
    '입력 파일이 다름': (x) => [`node solve.js < in/${x}.txt`, 0, 'ok'],
    '한 줄 코드가 다름': (x) => [`node -e "console.log(typeof require('./src/${x}.js'))"`, 0, 'object'],
    '폴더가 다름': (x) => [`cd packages/${x} && npm test`, 0, '통과'],
    '받는 값이 다름': (x) => [`TARGET=${x} node build.js`, 0, '끝'],
  };
  for (const [title, make] of Object.entries(checks)) quietly(title, (w, check) => names.forEach((name) => { w.shell(...make(name)); check(); }));
});

test('까닭이 달라지는 실패와 이미 풀린 실패는 알리지 않는다', () => {
  quietly('오류가 하나씩 풀림', (w, check) => ['name', 'version', 'main', 'type', 'files'].forEach((x, i, all) => { w.shell(`node cli.js ${all.slice(0, i).map((y) => `--${y} 값`).join(' ')}`, 1, `error: ${x} 값이 필요합니다`); check(); }));
  quietly('한 줄 코드의 다른 오류', (w, check) => ['가', '나', '다', '라', '마'].forEach((x) => { w.shell(`node -e "check('${x}')"`, 1, `[eval]:1\ncheck('${x}')\n^\n\nError: ${x} 가 비어 있음`); check(); }));
  quietly('맞는 이름을 찾음', (w) => { for (const x of ['tset', 'tests', 'test-all', 'test:every']) w.shell(`npm run ${x}`, 1, `npm error Missing script: "${x}"`); w.shell('npm run test:unit', 0, '통과'); });
});

test('조금씩 바꾼 호출이라도 최근 것이 아니면 세지 않는다', () => {
  quietly('오래된 것', (w) => { for (const n of [1, 2, 3]) w.shell(`npm test | tail -${n}0`, 0, `${n}`); for (let i = 0; i < 20; i += 1) w.tool('Read', { file_path: `src/${i}.js` }, `${i}`); w.shell('npm test | tail -40', 0, '4'); });
});

// ── 멈춘 명령 ──

// 진짜 실행기처럼 1분에 한 번, 물을 때만 잰다. busy 가 참인 동안만 CPU 를 쓴다
function measured(w, busy = () => false) {
  let [state, last, cpu] = [undefined, -Infinity, 0];
  w.h.runner.activity = (id, since) => {
    if (w.now() - last >= MIN) { last = w.now(); if (busy()) cpu += 5000; state = trackWork(state, [{ pid: 1, born: since, cpu, out: 0 }], { now: last, since }); }
    return state;
  };
}

test('처음부터 멈춘 명령은 15분이 아니라 10분쯤에 알린다', () => {
  const w = solo();
  measured(w);
  w.begin('Bash', { command: 'node wait.js' });
  const at = w.until(30);
  assert.ok(at >= 10 && at <= 11, `${at}분`);
  assert.match(w.run().stall.text, /^8분째 출력도 CPU 사용도 없음: node wait\.js$/);
});

test('일하는 동안과 잠깐 조용한 동안은 알리지 않고, 일하다 멈추면 그 뒤로 8분쯤에 알린다', () => {
  const working = solo();
  let minute = 0;
  measured(working, () => minute % 5 === 0);
  working.begin('Bash', { command: 'npm run build' });
  assert.equal(working.until(55, (i) => { minute = i; }), null, '4분씩 조용한 빌드');

  const early = solo();
  measured(early, () => minute <= 5);
  early.begin('Bash', { command: 'npm run build' });
  const at = early.until(30, (i) => { minute = i; });
  assert.ok(at >= 12 && at < 15, `${at}분`);
});

test('조용한 것이 당연한 명령은 앞당기지 않는다: 다른 곳에서 일함, 일부러 기다림, 전에도 오래 걸림', () => {
  for (const command of ['docker build .', 'ssh server make', 'gh run watch 12', 'sleep 900', 'until curl -s localhost; do sleep 5; done', 'npx wrangler deploy']) {
    const w = solo();
    measured(w);
    w.begin('Bash', { command });
    assert.equal(w.until(30), 15, command);
  }
  const known = solo();
  const finish = known.begin('Bash', { command: 'npm test' });
  for (let i = 0; i < 9; i += 1) known.h.advance(MIN);
  finish(0, '통과');
  known.edit();
  measured(known);
  known.begin('Bash', { command: 'npm test' });
  assert.equal(known.until(30), 14, '9분 걸리던 것은 그 1.5배까지 기다린다');
});

test('재지 못하는 PC 에서는 늘 금방 끝나던 명령만 25분에서 15분으로 앞당긴다', () => {
  const start = (times, minutes) => {
    const w = solo();
    w.h.runner.activity = () => null;
    for (let i = 0; i < times; i += 1) { w.edit(); const finish = w.begin('Bash', { command: 'npm test' }); for (let m = 0; m < minutes; m += 1) w.h.advance(MIN); finish(0, '통과'); }
    w.edit();
    w.begin('Bash', { command: 'npm test' });
    return w;
  };
  const quick = start(3, 2);
  assert.equal(quick.until(40), 15);
  assert.match(quick.run().stall.text, /^늘 2분 안에 끝나던 명령이 15분째 도는 중: npm test$/);
  assert.equal(start(3, 4).until(40), 20, '걸리던 시간의 5배까지는 기다린다');
  assert.equal(start(2, 2).until(40), 25, '두 번으로는 늘 그런지 모른다');
  assert.equal(start(0, 0).until(40), 25, '처음 도는 명령');
});
