// 고친 것 없이 같은 명령이 두 번 실패하면 세 번째를 막고 보고하게 하는가. 앞은 메모리 안의 허브로 세는 규칙을,
// 뒤는 진짜 서버·중계·훅으로 정말 돌지 않는지를 본다. CLI 만 대본이라 토큰을 쓰지 않는다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { checkRepeat, onlyMissed } from '../server/core/repeats.js';
import { retry, sendMessage } from '../server/core/control.js';
import codex from '../server/runner/adapters/codex.js';
import { done, job, later, makeHub } from './helpers.js';
import { makeLab, until } from './lab.js';
import { freePort } from './port.js';

const TEST = 'node --test test/a.test.js';

// 담당 하나가 일하는 허브. ask 는 훅이 명령을 돌리기 직전에 묻는 것
function room() {
  const h = makeHub();
  h.agent('화면', ['src']);
  const { root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] });
  h.end(root);
  const lead = h.child(root, '화면');
  let n = 0;
  const ask = (id, command = TEST, shell = 'bash') => checkRepeat(h.hub, h.store.get('runs', h.live(id).run.id), { command, shell });
  return {
    ...h, root, lead, ask,
    call(id, tool, result) { const callId = `x${n += 1}`; h.events(id, [{ kind: 'tool', callId, name: 'Bash', signature: `s${n}`, ...tool }, { kind: 'tool_result', callId, isError: false, ...result }]); },
    edit(id, ok = true) { this.call(id, { name: 'Edit', edit: true, files: ['src/a.js'] }, { isError: !ok, text: ok ? 'ok' : '막힘' }); },
    fail(id = lead, command = TEST, times = 2) { for (let i = 0; i < times; i += 1) h.shell(id, command, 1, 'Exit code 1\n✖ 시험'); },
    open: (id, ...rest) => assert.deepEqual(ask(id, ...rest), { ok: true }),
    shut(id, ...rest) { const { ok, reason } = ask(id, ...rest); assert.equal(ok, false, '막혀야 함'); return reason; },
  };
}

describe('두 번 실패한 명령', () => {
  test('세 번째부터 막고, 우회하지 말고 보고하고 끝내라고 알려 준다. 다른 명령은 돈다', () => {
    const x = room();
    x.open(x.lead);
    x.fail(x.lead, TEST, 1);
    x.open(x.lead);
    x.shell(x.lead, 'git status');
    x.fail(x.lead, TEST, 1);
    const reason = x.shut(x.lead);
    for (const word of [/더 시도하지 말고 보고하고 끝내세요/, /우회하지/, /실패한 명령·오류 내용·짐작되는 원인·남은 일/, /cause 는 repeat/, /partial/, /blocked/, /report/]) assert.match(reason, word);
    x.shut(x.lead, `  ${TEST.replace(' ', '   ')} `);
    x.open(x.lead, 'node --test test/b.test.js');
    // 막힌 것은 돌지 않은 것이라 세지 않고, 막은 것이 풀리지도 않는다
    x.call(x.lead, { command: TEST }, { isError: true, exitCode: null, text: reason });
    x.shut(x.lead);
  });

  test('작업자도 막고, 다른 배정의 실패와 섞지 않는다. 오너는 막지 않는다', () => {
    const x = room();
    x.ok(x.lead, 'delegate', { assignments: [job('가'), job('나')] });
    const [a, b] = [x.child(x.lead, '가'), x.child(x.lead, '나')];
    x.fail(a, TEST, 1); x.fail(b, TEST, 1);
    x.open(a); x.open(b); x.open(x.lead);
    x.fail(a, TEST, 1);
    x.shut(a); x.open(b);
    const { root } = x.issue('다른 문제');
    x.fail(root);
    x.open(root);
  });

  test('턴이 바뀌어도 같은 배정이면 이어서 센다', () => {
    const x = room();
    x.fail(x.lead, TEST, 1);
    x.end(x.lead); // 보고 없이 끝나 허브가 다시 부른다
    x.fail(x.lead, TEST, 1);
    x.shut(x.lead);
  });

  test('여러 줄 명령은 들여쓰기만 달라도 다른 명령이다', () => {
    const x = room();
    x.fail(x.lead, 'python - <<E\nif 1:\nprint(1)\nE');
    x.shut(x.lead, 'python - <<E\r\nif 1:\r\nprint(1)\r\nE');
    x.open(x.lead, 'python - <<E\nif 1:\n  print(1)\nE');
  });

  test('아직 읽지 않은 출력에 있는 결과까지 읽고 센다', () => {
    const x = room();
    x.fail(x.lead, TEST, 1);
    x.runner.drain = () => { x.runner.drain = () => {}; x.fail(x.lead, TEST, 1); };
    x.shut(x.lead);
  });
});

describe('처음부터 다시 세는 것', () => {
  test('성공한 수정과 그 명령의 성공. 실패한 수정과 다른 명령의 성공은 아니다', () => {
    const x = room();
    x.fail();
    x.edit(x.lead, false); x.shell(x.lead, 'node other.js');
    x.shut(x.lead);
    x.edit(x.lead);
    x.open(x.lead);
    x.fail(x.lead, TEST, 1);
    x.open(x.lead);
    x.edit(x.lead);
    x.fail(x.lead, TEST, 1);
    x.open(x.lead); // 실패 둘 사이에 고쳤다
    x.shell(x.lead, TEST);
    x.fail(x.lead, TEST, 1);
    x.open(x.lead);
    x.fail(x.lead, TEST, 1);
    x.shut(x.lead);
  });

  test('셸로 지운 것도 고친 것이지만, 똑같이 되풀이하는 준비는 아니다', () => {
    const x = room();
    x.fail();
    x.shell(x.lead, 'rm -rf src/old');
    x.open(x.lead);
    x.fail(x.lead, TEST, 1);
    x.shell(x.lead, 'rm -rf src/old');
    x.fail(x.lead, TEST, 1);
    x.shut(x.lead);
  });

  test('나눠 준 작업자가 고친 뒤에는 담당이 다시 돌릴 수 있다', () => {
    const x = room();
    x.fail();
    x.ok(x.lead, 'delegate', { assignments: [job('가')] });
    x.shut(x.lead);
    x.edit(x.child(x.lead, '가'));
    x.open(x.lead);
  });

  test('되돌려 보내기, 내용 고치기, 다시 실행', async () => {
    const x = room();
    x.fail();
    x.ok(x.lead, 'report', done('막힘', { result: 'blocked', cause: 'repeat' })); x.end(x.lead);
    x.ok(x.root, 'send_back', { id: x.lead, reason: '이어서 해결' });
    x.open(x.lead);
    x.fail();
    x.shut(x.lead);

    x.end(x.root); // 오너는 기다린다
    sendMessage(x.hub, x.get(x.lead).issue_id, { text: '환경을 고쳤으니 다시' });
    x.ok(x.root, 'edit_assignment', { id: x.lead, why: '바뀜', goal: '새 목표' });
    await later();
    x.open(x.lead);
    x.fail();
    x.shut(x.lead);

    x.ok(x.root, 'stop_assignment', { id: x.lead, why: '잠깐' });
    await later();
    x.ok(x.root, 'rerun_assignment', { id: x.lead, why: '이어서' });
    x.open(x.lead);
  });

  test('실패한 배정을 사용자가 다시 시도한 것. 전하지 못한 말이 남아 있어도 같고, 저절로 이어진 것은 아니다', () => {
    const x = room();
    x.fail();
    x.events(x.lead, [{ kind: 'text', text: '실패했습니다' }]); // 결과를 보고 이어 갔으니 실행과 함께 끊긴 명령이 아니다
    const crash = () => { x.end(x.lead, { outcome: { error: { message: '알 수 없는 오류' } } }); };
    crash();
    x.advance(60_000);
    x.shut(x.lead);
    crash(); x.advance(60_000); crash();
    assert.equal(x.status(x.lead), 'failed');
    x.advance(1000);
    retry(x.hub, x.lead);
    x.open(x.lead);
  });
});

describe('실패로 세지 않는 것', () => {
  test('찾는 것이 없거나 차이가 있어 1로 끝난 검색과 비교', () => {
    for (const command of ['grep x a.txt', 'rg -n x src', 'diff a b', 'cd web && rg x', 'cat a | grep x', 'npm test; grep x log', 'git diff --exit-code', 'git grep x', 'cmp a b', '[ -f a ]', 'test -f a', 'bash -c "grep x a"', 'if grep x a; then echo y; else false; fi && grep x a', 'command -v foo', 'find . -name a | xargs grep x', 'grep x a || grep x b']) {
      assert.equal(onlyMissed(command, { code: 1, text: 'Exit code 1' }), true, command);
    }
    assert.equal(onlyMissed('find . | xargs grep x', { code: 123 }), true);
    assert.equal(onlyMissed('rg x src', { code: 1, shell: 'powershell' }), true);
    assert.equal(onlyMissed('cmd /c findstr x a.txt', { code: 1, shell: 'powershell' }), true);
    assert.equal(onlyMissed('grep -q x a && npm test', { code: 1, text: 'Exit code 1\n' }), true, '말없이 끝났으면 앞의 검색에서 그쳤다');
    for (const command of [TEST, 'grep x a && npm test', 'npm run build && grep x dist/a', 'npm test', 'grep x a; npm test', 'git show x']) {
      assert.equal(onlyMissed(command, { code: 1, text: 'Exit code 1\n✖ 틀림' }), false, command);
    }
    assert.equal(onlyMissed('grep x 없는파일', { code: 2, text: 'No such file' }), false, '2 는 검색의 고장이다');
    const x = room();
    for (let i = 0; i < 4; i += 1) x.shell(x.lead, 'rg -n 없는말 src', 1, 'Exit code 1');
    x.open(x.lead, 'rg -n 없는말 src');
    for (let i = 0; i < 2; i += 1) x.shell(x.lead, 'rg -n "(" src', 2, 'regex parse error');
    x.shut(x.lead, 'rg -n "(" src');
  });

  test('훅이나 사용자가 거부한 명령과, 종료 신호로 끊긴 명령. 시간이 넘어 끝난 것은 센다', () => {
    const x = room();
    for (const result of [{ exitCode: null, text: '사용자가 거부했습니다' }, { exitCode: -1, declined: true }, { exitCode: -1, text: 'exec command rejected by user' }, { exitCode: 130 }, { exitCode: 143, text: 'Exit code 143' }, { exitCode: 3221225786 }]) {
      for (let i = 0; i < 2; i += 1) x.call(x.lead, { command: TEST }, { isError: true, ...result });
      x.open(x.lead);
    }
    for (let i = 0; i < 2; i += 1) x.call(x.lead, { command: TEST }, { isError: true, exitCode: 143, text: 'Exit code 143\nCommand timed out after 30m 0s' });
    x.shut(x.lead);
  });

  test('Codex 의 거부는 표시를 달고, 돌다 실패한 것은 달지 않는다', () => {
    const last = (status, exit_code) => codex.events(JSON.stringify({ type: 'item.completed', item: { id: 'i', type: 'command_execution', command: 'npm test', aggregated_output: '', status, exit_code } })).at(-1);
    assert.equal(last('declined', null).declined, true);
    assert.equal('declined' in last('failed', 1), false);
  });

  test('한도나 재시작으로 실행과 함께 끊긴 명령. 그 뒤로 AI 가 이어 갔으면 센다', () => {
    for (const info of [{ lost: true }, { outcome: { error: { kind: 'network', message: '끊김' } } }]) {
      const x = room();
      x.fail(x.lead, TEST, 1);
      const run = x.live(x.lead).run.id;
      x.end(x.lead, info);
      x.store.run("UPDATE assignments SET status = 'queued', hold = NULL, not_before = NULL WHERE id = ?", x.lead);
      x.store.run('UPDATE limits SET active = 0');
      x.advance(1000);
      x.fail(x.lead, TEST, 1);
      x.open(x.lead);
      x.store.insert('events', { run_id: run, assignment_id: x.lead, at: 1, kind: 'text' });
      x.shut(x.lead);
    }
  });
});

// ── 진짜 훅 ──
const HOOK = path.join(import.meta.dirname, '..', 'server', 'runner', 'hook.js');

test('허브에 묻지 못하면 명령을 막지 않고, 막으라고 하면 막는다', { timeout: 60_000 }, async (t) => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), '허브 되풀이 ')));
  const [root, run] = [path.join(base, '저장소'), path.join(base, 'run')];
  fs.mkdirSync(root); fs.mkdirSync(run);
  let answer = null;
  const asked = [];
  const hub = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    if (request.url === '/agent/repeat') asked.push(JSON.parse(body));
    if (answer?.hang) return;
    response.statusCode = answer.status ?? 200;
    response.end(answer.text ?? '');
  });
  await new Promise((resolve) => { hub.listen(0, '127.0.0.1', resolve); });
  hub.unref();
  t.after(() => { hub.close(); hub.closeAllConnections(); fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const say = (url) => new Promise((resolve) => {
    fs.writeFileSync(path.join(run, 'guard.json'), JSON.stringify({ url, token: 'x', root, readOnly: false, paths: ['.'], denyPaths: [], shell: 'bash', editTool: 'Edit', output: `${run}/output`, trim: 'trim.js', open: [], off: [] }));
    const child = spawn(process.execPath, [HOOK], { env: { ...process.env, HUB_RUN_DIR: run }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('close', () => resolve(out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason ?? null : null));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Bash', tool_use_id: 'c1', tool_input: { command: 'git status' }, cwd: root }));
  });
  const url = `http://127.0.0.1:${hub.address().port}`;
  for (const wrong of [{ status: 500, text: '{}' }, { status: 404, text: '{}' }, { text: '깨진 답' }, { text: '{"ok":true}' }, { hang: true }]) { answer = wrong; assert.equal(await say(url), null, JSON.stringify(wrong)); }
  assert.equal(await say(`http://127.0.0.1:${await freePort()}`), null, '허브가 꺼져 있다');
  answer = { text: JSON.stringify({ ok: false, reason: '그만' }) };
  assert.equal(await say(url), '그만');
  assert.deepEqual(asked.at(-1), { command: 'git status', shell: 'bash' });
});

test('진짜 서버와 훅에서 세 번째는 돌지 않고, 되돌려 보내면 다시 돈다', { timeout: 120_000 }, async (t) => {
  const lab = await makeLab(t, { files: { 'src/a.txt': '처음' }, script: `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const note = path.join(base, 'turns.jsonl');
export async function owner(api) {
  const [, id, how] = /\\[보고 #(\\d+) [^·]+· ([^\\]]+)\\]/.exec(api.prompt) ?? [];
  if (id && how === '일부만 끝냄') return void await api.tool('send_back', { id: Number(id), reason: '이어서' });
  if (id) { await api.tool('accept', { id: Number(id) }); return void await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' }); }
  await api.tool('save_issue', { title: '시험', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
  await api.tool('delegate', { assignments: [{ to: '화면', goal: '일', rules: ['R1'], paths: ['src'], readOnly: false, checks: [] }] });
}
export async function lead(api) {
  // 돌 때마다 한 줄을 남기고 실패한다
  const command = 'node "' + path.join(base, 'bad.mjs').replace(/\\\\/g, '/') + '"';
  const said = [];
  for (let i = 0; i < 3; i += 1) said.push((await api.shell(command)).text);
  const first = !fs.existsSync(note);
  if (first) { await api.edit('src/a.txt', '고침'); said.push((await api.shell(command)).text); }
  fs.appendFileSync(note, JSON.stringify(said) + '\\n');
  await api.tool('report', { result: first ? 'partial' : 'done', ...(first && { cause: 'repeat' }), summary: '끝', changedFiles: ['src/a.txt'], checks: [], unverified: [] });
}` });
  fs.writeFileSync(path.join(lab.base, 'bad.mjs'), `import fs from 'node:fs'; fs.appendFileSync(new URL('./ran.txt', import.meta.url), 'x'); console.error('틀림'); process.exit(3);`);
  await lab.setup();
  const id = await lab.ask('해 줘');
  await lab.waitFor(id, '오너', 'reported', 90_000);
  const turns = (await until(() => fs.existsSync(path.join(lab.base, 'turns.jsonl')) && fs.readFileSync(path.join(lab.base, 'turns.jsonl'), 'utf8'), '턴 기록')).trim().split('\n').map((line) => JSON.parse(line));
  const stopped = turns.map((said) => said.map((text) => /더 시도하지 말고 보고하고 끝내세요/.test(text)));
  assert.deepEqual(stopped, [[false, false, true, false], [false, false, true]]);
  assert.equal(fs.readFileSync(path.join(lab.base, 'ran.txt'), 'utf8').length, 5, '막힌 것은 돌지 않았다');
});
