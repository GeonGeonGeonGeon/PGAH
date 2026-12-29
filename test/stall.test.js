// 헛돌기 판정. 정상으로 일하는 검증은 표시하지 않고, 진짜 헛돌기는 계속 표시한다. 기록은 두 CLI 의 출력 모양을 어댑터에 지나게 해 만든다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub } from './helpers.js';
import claude from '../server/runner/adapters/claude.js';
import codex from '../server/runner/adapters/codex.js';

const MIN = 60_000;

// 도구 호출의 시작과 끝을 CLI 가 찍는 줄 그대로 만든다
const CLIS = {
  claude: {
    start: (id, item) => ({ type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', id, name: item.file ? 'Edit' : 'Bash', input: item.file ? { file_path: item.file, old_string: 'a', new_string: id } : { command: item.command } }] } }),
    end: (id, item, code, text) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: code !== 0, content: code ? `Exit code ${code}${text && `\n${text}`}` : text }] } }),
    events: claude.events,
  },
  codex: {
    start: (id, item) => ({ type: 'item.started', item: codexItem(id, item) }),
    end: (id, item, code, text) => ({ type: 'item.completed', item: { ...codexItem(id, item), status: code ? 'failed' : 'completed', ...(!item.file && { exit_code: code, aggregated_output: text }) } }),
    events: codex.events,
  },
};
const codexItem = (id, { command, file }) => (file ? { id, type: 'file_change', changes: [{ path: file, kind: 'update' }] } : { id, type: 'command_execution', command });

function start(cli = 'claude', config = {}) {
  const h = makeHub(config);
  const { root } = h.issue();
  const { start: begin, end, events } = CLIS[cli];
  let count = 0;
  const feed = (line) => h.events(root, events(JSON.stringify(line)));
  const run = () => h.store.get('runs', h.live(root).run.id);
  const w = {
    h, root, run,
    begin(item) { const id = `call${count += 1}`; feed(begin(id, item)); return (code = 0, text = '') => feed(end(id, item, code, text)); },
    shell(command, code = 0, text = '', took = 0) { const finish = w.begin({ command }); h.advance(took); finish(code, text); },
    edit(file = 'src/a.js', code = 0) { w.begin({ file })(code, code ? '바꿀 글을 찾지 못함' : ''); },
    say: (text = '생각했다') => h.events(root, [{ kind: 'text', text }]),
    // 점검은 5초마다 한다
    stall() { h.advance(6000); return run().stall; },
    kind: () => w.stall()?.kind ?? null,
  };
  return w;
}

for (const cli of Object.keys(CLIS)) {
  test(`${cli}: 고치고 같은 시험을 되풀이하면 표시하지 않고, 고친 것 없이 되풀이하면 표시한다`, () => {
    const w = start(cli);
    for (let i = 0; i < 6; i += 1) { w.edit(); w.shell('npm test', i % 2, i % 2 ? `가${'나'.repeat(i)} 가 틀림` : '통과'); assert.equal(w.stall(), null, `${i + 1}번째`); }
    w.shell('npm test'); w.shell('npm test');
    assert.equal(w.stall(), null, '고친 뒤로 세 번째');
    w.shell('npm test');
    assert.match(w.stall().text, /같은 호출을 최근 4번 중 4번 되풀이함: npm test/);
    assert.equal(w.h.status(w.root), 'running', '알리기만 하고 멈추지 않는다');
    w.edit();
    assert.equal(w.stall(), null, '고치면 표시가 사라진다');
  });

  test(`${cli}: 실패한 수정은 고친 것으로 보지 않는다`, () => {
    const w = start(cli);
    for (let i = 0; i < 4; i += 1) { w.shell('npm test'); w.edit(`src/${i}.js`, 1); }
    assert.equal(w.stall().kind, 'repeat');
  });

  test(`${cli}: 글이 빈 실패는 서로 다른 명령이면 세지 않고, 같은 명령이면 센다`, () => {
    const w = start(cli);
    for (const name of ['가', '나', '다', '라']) w.shell(`grep -q ${name} a.txt`, 1);
    assert.equal(w.stall(), null);
    w.shell('grep -q 라 a.txt', 1); w.shell('grep -q 라 a.txt', 1);
    assert.match(w.stall().text, /같은 명령이 3번 말없이 실패함: grep -q 라 a\.txt/);
    w.edit();
    assert.equal(w.stall(), null, '고친 뒤에는 새로 센다');
  });

  test(`${cli}: 같은 오류는 뒤에 같은 명령이 성공하면 풀리고, 계속 부딪히면 고쳐도 표시한다`, () => {
    const w = start(cli);
    for (let i = 0; i < 3; i += 1) { w.edit(); w.shell('npm test', 1, `줄 ${i} 에서 값이 다름`); }
    assert.match(w.stall().text, /같은 오류가 3번 나옴/);
    w.edit(); w.shell('ls');
    assert.equal(w.kind(), 'error', '다른 명령의 성공으로는 풀리지 않는다');
    w.shell('npm test');
    assert.equal(w.stall(), null);
    for (const name of ['가', '나', '다']) w.shell(`node ${name}.js`, 1, '권한이 없음');
    assert.equal(w.stall().kind, 'error', '명령이 달라도 같은 벽에 부딪히면 표시한다');
  });
}

test('긴 시험 출력은 앞부분이 같아도 실패한 곳이 다르면 다른 오류다', () => {
  const output = (name, i) => `> test\n${Array.from({ length: 30 }, (_, n) => `✔ 늘 통과하는 시험 ${n} (${n}.${i}ms)`).join('\n')}\n✖ ${name} (${i}2.5ms)\n  값이 다름`;
  const different = start();
  ['더하기', '빼기', '곱하기', '나누기'].forEach((name, i) => { different.edit(); different.shell('npm test', 1, output(name, i)); });
  assert.equal(different.stall(), null);
  const same = start();
  for (let i = 0; i < 3; i += 1) { same.edit(); same.shell('npm test', 1, output('더하기', i)); }
  assert.equal(same.stall().kind, 'error');
  // 2000자에서 잘린 자리만 다른 것은 같은 오류다
  const long = start();
  for (let i = 0; i < 3; i += 1) { long.edit(); long.shell('npm test', 1, `${output('더하기', 10 ** i)}\n${'✖ 실패한 줄\n'.repeat(300)}`); }
  assert.equal(long.stall().kind, 'error');
});

test('앞 600자만 같은 다른 명령은 같은 호출이 아니다', () => {
  const w = start();
  for (let i = 0; i < 4; i += 1) w.shell(`node -e "${'a;'.repeat(400)}${i}"`);
  assert.equal(w.stall(), null);
  for (let i = 0; i < 3; i += 1) w.shell(`node -e "${'a;'.repeat(400)}3"`);
  assert.equal(w.stall().kind, 'repeat');
});

test('도는 명령은 25분부터 다른 말로 알리고, 막 끝난 명령은 진척으로 본다', () => {
  const w = start();
  const finish = w.begin({ command: 'npm test' });
  w.h.advance(24 * MIN);
  assert.equal(w.stall(), null);
  w.h.advance(MIN);
  assert.match(w.stall().text, /^명령이 25분째 도는 중: npm test$/);
  const before = w.run().progress_at;
  finish(0, '통과');
  assert.equal(w.stall(), null, '끝나면 바로 사라진다');
  assert.equal(w.run().progress_at, before, '서비스 장애 판단이 쓰는 시각은 그대로다');
  w.h.advance(16 * MIN);
  assert.match(w.stall().text, /^16분째 진척이 없음$/, '끝난 뒤 아무 일도 없으면 끝난 때부터 센다');
});

test('같은 긴 시험을 다시 돌려도 처음 세 번은 정상으로 본다', () => {
  const w = start();
  for (let i = 0; i < 3; i += 1) { w.shell('npm test', 0, '통과', 20 * MIN); assert.equal(w.stall(), null, `${i + 1}번째`); }
});

test('아무 일도 없으면 15분부터 표시하고, 끝난 기록이 빠진 호출에 매이지 않는다', () => {
  const idle = start();
  idle.say(); idle.h.advance(14 * MIN);
  assert.equal(idle.stall(), null);
  idle.h.advance(MIN);
  assert.equal(idle.stall().kind, 'idle');

  const lost = start();
  lost.begin({ command: 'npm start' }); // 끝난 기록이 오지 않는다
  lost.shell('curl localhost'); lost.say();
  lost.h.advance(15 * MIN);
  assert.equal(lost.stall().kind, 'idle', '이미 다음 일로 넘어갔으면 그 명령을 기다리는 것이 아니다');
});

test('여러 호출을 돌아가며 되풀이해도 결국 표시한다', () => {
  const w = start();
  let found = null;
  for (let round = 0; round < 12 && !found; round += 1) for (const name of ['가', '나', '다', '라', '마']) { w.shell(`cat ${name}.txt`, 0, '', MIN); found ??= w.stall(); }
  assert.equal(found?.kind, 'idle');
});

test('하위 에이전트가 일하는 동안은 그 호출을 기다리는 것으로 본다', () => {
  const w = start();
  w.h.events(w.root, [{ kind: 'tool', callId: 'agent', name: 'Agent', signature: 'Agent 찾기' }, { kind: 'tool', callId: 'sub', name: 'Grep', signature: 'Grep x', sub: true },
    { kind: 'tool_result', callId: 'sub', isError: false, text: '' }, { kind: 'text', text: '찾는 중', sub: true }]);
  w.h.advance(20 * MIN);
  assert.equal(w.stall(), null);
  w.h.advance(6 * MIN);
  assert.equal(w.stall().kind, 'command');
});
