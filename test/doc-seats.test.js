// 모두가 고치는 설명 문서(맨 위의 ARCHITECTURE.md, README.md): 고친 직후 자리를 놓고, 번갈아 고쳐도 수정·기록·되돌리기가 섞이지 않는다. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeHub, job, done } from './helpers.js';
import { freePort } from './port.js';
import { agentRoutes } from '../server/api/agent.js';
import { docOf } from '../server/core/doc-seats.js';
import { changesView } from '../server/core/diff.js';
import { takeSeats } from '../server/core/seats.js';
import { applyUndo, previewUndo, revertUndo } from '../server/core/undo.js';
import { Blobs } from '../server/store/blobs.js';
import { Store } from '../server/store/db.js';

const DOC = 'ARCHITECTURE.md';
const X = 'src/x.js';
const START = '# 구조\n\n- 서버는 상태를 쥔다.\n- 화면은 보이기만 한다.\n\n## 끝\n마지막 줄.\n';

function folder(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), '허브 문서 ')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, DOC), START);
  return root;
}

// 진짜 폴더에서 같은 경로를 맡은 배정 여럿. split 이면 배정마다 문제가 다르다
function given(t, count = 2, { split = false } = {}) {
  const root = folder(t);
  const h = makeHub({}, { folder: root });
  h.hub.blobs = new Blobs(path.join(root, '창고'));
  h.agent('화면', ['.']);
  const goals = Array.from({ length: count }, (_, index) => `일 ${index + 1}`);
  const issues = [];
  for (const group of split ? goals.map((goal) => [goal]) : [goals]) {
    const { id, root: owner } = h.issue(group[0]);
    issues.push(id);
    h.card(owner, 'L1');
    h.ok(owner, 'delegate', { assignments: group.map((goal) => job('화면', ['src', DOC, 'README.md'], { goal })) }); h.end(owner);
  }
  const ids = h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").map((item) => item.id);
  const file = path.join(root, DOC);
  const read = () => fs.readFileSync(file, 'utf8');
  const runOf = (id) => h.store.get('runs', h.live(id).run.id);
  const ask = (id, more = {}) => takeSeats(h.hub, runOf(id), { files: [DOC], who: 'main', ...more });
  const it = {
    h, root, ids, issues, file, read, ask, runOf,
    leave: (id) => ask(id, { done: true }),
    write: (from, to) => { const text = read(); assert.equal(text.split(from).length, 2, `한 번만 있어야 함: ${from}`); fs.writeFileSync(file, text.replace(from, () => to)); },
    // 훅이 하는 차례 그대로 한 번 고친다
    edit(id, from, to) { const taken = ask(id); assert.ok(taken.ok, taken.reason); it.write(from, to); it.leave(id); h.advance(1000); },
    rows: (id) => h.store.all('SELECT * FROM snapshots WHERE assignment_id = ? AND undo_id IS NULL ORDER BY id', id),
    // 작업 전후를 견준 결과. 함께 돈 배정의 수정도 섞여 온다
    diff: (before, extra = {}) => ({ path: DOC, before: h.hub.blobs.put(Buffer.from(before)), after: h.hub.blobs.put(fs.readFileSync(file)), touched: false, at: h.hub.now(), ...extra }),
    finish(id, info = {}) { h.ok(id, 'report', done('끝')); h.end(id, info); },
    text: (hash) => (hash === null ? null : h.hub.blobs.read(hash).toString('utf8')),
    held: () => h.store.all('SELECT assignment_id AS id, path FROM seats WHERE released_at IS NULL ORDER BY id').map((seat) => [seat.id, seat.path]),
  };
  return it;
}
// 이 기록이 더한 줄과 뺀 줄
function delta(it, row) {
  const [a, b] = [row.before_hash, row.after_hash].map((hash) => (it.text(hash) ?? '').split('\n'));
  return { plus: b.filter((line) => !a.includes(line)), minus: a.filter((line) => !b.includes(line)) };
}

test('문서를 고친 배정이 계속 도는 동안 다른 배정도 고치고, 번갈아 고쳐도 모두 남는다', (t) => {
  const it = given(t);
  const { h, ids: [a, b] } = it;
  it.edit(a, '## 끝', '- 가1\n\n## 끝');
  assert.deepEqual(it.held(), [], '고친 직후 놓는다');
  it.edit(b, '- 가1\n', '- 가1\n- 나1\n');
  it.edit(a, '마지막 줄.', '마지막 줄. 가2.');
  it.edit(b, '가2.', '가2. 나2.');
  assert.deepEqual([h.status(a), h.status(b)], ['running', 'running']);
  assert.equal(it.read(), START.replace('## 끝', '- 가1\n- 나1\n\n## 끝').replace('마지막 줄.', '마지막 줄. 가2. 나2.'));
});

test('고치는 바로 그 순간에는 기다리게 하고, 말없이 끝나도 곧 놓는다', (t) => {
  const it = given(t);
  const { h, ids: [a, b] } = it;
  assert.ok(it.ask(a).ok);
  assert.deepEqual(it.ask(b, { poll: true }), { ok: false, retry: true });
  assert.equal(h.store.one('SELECT count(*) AS n FROM seat_waits').n, 0, '다시 물을 수 있으면 기다림을 적지 않는다');
  it.write('## 끝', '- 가\n\n## 끝'); it.leave(a);
  assert.ok(it.ask(b, { poll: true }).ok);
  assert.ok(it.ask(b, { who: 'sub' }).ok, '한 실행의 하위 AI 는 서로 막지 않는다');
  it.write('- 가\n', '- 가\n- 나\n'); it.leave(b);
  assert.deepEqual(it.held(), [[b, DOC]], '하위 AI 가 아직 고치는 중이다');
  it.ask(b, { who: 'sub', done: true });
  assert.deepEqual(it.held(), []);
  // 놓는다는 말이 끝내 오지 않으면 잠시 뒤 허브가 놓고, 그동안 고친 것은 쥔 쪽의 것이다
  assert.ok(it.ask(a).ok); it.write('- 가\n', '- 가\n- 다\n');
  h.sleep(b, DOC);
  h.advance(29_000);
  assert.equal(h.status(b), 'queued');
  h.advance(2000);
  assert.equal(h.status(b), 'running', '막혀서 자던 배정은 저절로 깨어난다');
  assert.deepEqual(it.held(), []);
  assert.deepEqual(delta(it, it.rows(a)[0]), { plus: ['- 가', '- 다'], minus: [] });
  // 쥔 채로 끝나도 남지 않는다
  assert.ok(it.ask(a).ok); it.finish(a);
  assert.deepEqual(it.held(), []);
});

test('다른 배정도 고친 문서를 통째로 바꾸거나 되돌리는 것은 막는다', (t) => {
  const it = given(t);
  const { h, ids: [a, b] } = it;
  it.edit(a, '## 끝', '- 가\n\n## 끝');
  assert.ok(it.ask(a, { whole: [DOC] }).ok, '혼자 고쳤으면 통째로 써도 된다'); it.leave(a);
  assert.match(it.ask(b, { whole: [DOC], poll: true }).reason, new RegExp(`${DOC} 는 지금 #${a} 화면 도 함께 고치는 문서라.*고칠 곳만`));
  assert.match(h.seats(b, ['.'], true).reason, /다른 배정이 고치는 중인 파일까지 바꿉니다[\s\S]*ARCHITECTURE\.md/, 'git stash 같은 명령');
  assert.ok(it.ask(b, { files: ['README.md'], whole: ['README.md'] }).ok, '없던 문서는 새로 써도 된다');
  it.ask(b, { files: ['README.md'], done: true });
  it.finish(a);
  assert.ok(it.ask(b, { whole: [DOC] }).ok);
});

test('번갈아 고친 문서는 고친 배정에만, 그 배정이 고친 것만 적힌다', (t) => {
  for (const split of [false, true]) {
    const it = given(t, 3, { split });
    const { h, ids: [a, b, c], issues } = it;
    it.edit(a, '## 끝', '- 가1\n\n## 끝');
    it.edit(b, '- 가1\n', '- 가1\n- 나1\n');
    it.edit(a, '- 서버는', '- 가2\n- 서버는');
    h.shell(c, 'npm test', 0, '', 4000); // c 는 시험만 돌렸다
    it.edit(b, '마지막 줄.', '마지막 줄.\n나2');
    for (const id of [c, a, b]) it.finish(id, { changes: [it.diff(START, { touched: id !== c })] });
    assert.deepEqual(it.rows(c), [], '고치지 않은 배정에는 적히지 않는다');
    assert.deepEqual(delta(it, it.rows(a)[0]), { plus: ['- 가2', '- 가1'], minus: [] });
    assert.deepEqual(delta(it, it.rows(b)[0]), { plus: ['- 나1', '나2'], minus: [] });
    const views = issues.map((id) => changesView(h.hub, id).files.map((file) => [file.path, file.count, file.by.map((item) => item.id)]));
    // a 는 빈 줄도 하나 더했다
    assert.deepEqual(views, split ? [[[DOC, { added: 3, removed: 0 }, [a]]], [[DOC, { added: 2, removed: 0 }, [b]]], []] : [[[DOC, { added: 5, removed: 0 }, [a, b]]]]);
  }
});

test('한 배정을 되돌려도 다른 배정이 고친 내용은 남고, 되돌리기를 취소해도 그렇다', (t) => {
  for (const split of [false, true]) {
    const it = given(t, 2, { split });
    const { h, ids: [a, b], issues } = it;
    it.edit(a, '## 끝', '- 가1\n\n## 끝');
    it.edit(b, '- 가1\n', '- 가1\n- 나1\n');
    it.edit(a, '마지막 줄.', '마지막 줄. 가2.');
    it.edit(b, '가2.', '가2. 나2.');
    const scope = { issueId: issues[0], assignmentId: a };
    assert.equal(previewUndo(h.hub, scope).items[0].state, 'busy', '도는 중인 배정은 되돌리지 않는다');
    it.finish(a);
    const both = it.read();
    const undo = applyUndo(h.hub, scope); // b 는 아직 돈다
    const onlyB = START.replace('## 끝', '- 나1\n## 끝').replace('마지막 줄.', '마지막 줄. 나2.');
    assert.equal(it.read(), onlyB);
    it.edit(b, '- 나1\n', '- 나1\n- 나3\n');
    revertUndo(h.hub, undo.id);
    assert.equal(it.read(), both.replace('- 나1\n', '- 나1\n- 나3\n'));
    it.finish(b);
    const own = delta(it, it.rows(b)[0]).plus;
    assert.deepEqual(own.slice(0, 2), ['- 나1', '- 나3']);
    assert.match(own[2], /나2\./);
    assert.deepEqual(applyUndo(h.hub, { issueId: issues.at(-1), assignmentId: b }).restored, [DOC]);
    assert.equal(it.read(), START.replace('## 끝', '- 가1\n\n## 끝').replace('마지막 줄.', '마지막 줄. 가2.'));
  }
});

test('같은 글을 남이 또 고쳤으면 지우지 않고 까닭을 알린다', (t) => {
  const it = given(t, 2, { split: true });
  const { h, ids: [a, b], issues } = it;
  it.edit(a, '화면은 보이기만 한다', '화면은 상태를 보이기만 한다');
  it.edit(b, '화면은 상태를 보이기만', '화면은 서버의 상태들을 보이기만');
  it.finish(a); it.finish(b);
  const text = it.read();
  assert.throws(() => applyUndo(h.hub, { issueId: issues[0], force: true }), /이 작업이 쓴 글을 다른 작업이나 사용자가 또 고쳐/);
  assert.equal(it.read(), text);
  applyUndo(h.hub, { issueId: issues[1] });
  applyUndo(h.hub, { issueId: issues[0] });
  assert.equal(it.read(), START, '나중 것부터 되돌리면 된다');
});

test('훅을 거치지 않은 바뀜은 그때 명령을 돌린 배정에만 적히고, 사용자가 고친 것은 누구에게도 적히지 않는다', (t) => {
  const it = given(t, 3);
  const { h, ids: [a, b, c] } = it;
  // 파일이 바뀐 시각을 시험의 시계로 바꾼다
  let at = h.hub.now();
  const real = fs.statSync;
  t.mock.method(fs, 'statSync', (file, options) => { const stat = real(file, options); if (stat && file === it.file) stat.ctimeMs = at; return stat; });
  const write = (from, to) => { it.write(from, to); at = h.hub.now(); };
  assert.ok(it.ask(a).ok); write('## 끝', '- 가\n\n## 끝'); it.leave(a);
  h.advance(10_000);
  write('- 서버는', '- 사용자\n- 서버는');
  h.advance(10_000);
  assert.ok(it.ask(b).ok); write('- 가\n', '- 가\n- 나\n'); it.leave(b);
  h.advance(10_000);
  h.events(c, [{ kind: 'tool', callId: 's', name: 'Bash', command: 'node make.js', signature: 's' }]);
  h.advance(1000);
  write('마지막 줄.', '마지막 줄.\n스크립트');
  h.advance(1000);
  h.events(c, [{ kind: 'tool_result', callId: 's', exitCode: 0 }]);
  h.advance(10_000);
  for (const id of [a, b, c]) it.finish(id, { changes: [it.diff(START, { touched: id !== c, at })] });
  assert.deepEqual([a, b, c].map((id) => it.rows(id).map((row) => delta(it, row).plus)), [[['- 가']], [['- 나']], [['스크립트']]]);
});

test('어떤 순서로 섞어 고쳐도 저마다 고친 것만 적히고, 어떤 순서로 되돌려도 남의 것이 남는다', (t) => {
  for (let seed = 1; seed <= 25; seed += 1) {
    let state = seed * 7919;
    const pick = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 65536) % n; };
    const it = given(t, 3, { split: Boolean(seed % 2) });
    const { h, ids } = it;
    const own = new Map(ids.map((id) => [id, []]));
    for (let n = 0; n < 12; n += 1) {
      const id = ids[pick(3)];
      const mark = `글${id}번${n}호`;
      const lines = it.read().split('\n');
      const at = pick(lines.length - 1);
      // 줄을 더하거나, 있던 줄 끝에 문장을 더한다
      if (pick(2)) lines.splice(at, 0, `- ${mark} 새 줄.`); else lines[at] += ` ${mark} 덧붙임.`;
      assert.ok(it.ask(id).ok); fs.writeFileSync(it.file, lines.join('\n')); it.leave(id); h.advance(1000);
      own.get(id).push([mark, at]);
    }
    const marks = (text) => new Set(text.match(/글\d+번\d+호/g) ?? []);
    const wanted = (id) => new Set(own.get(id).map(([mark]) => mark));
    for (const id of ids) it.finish(id, { changes: [it.diff(START, { touched: true })] });
    for (const id of ids) for (const row of it.rows(id)) assert.deepEqual(marks(it.text(row.after_hash)).difference(marks(it.text(row.before_hash))), wanted(id), `기록(${seed})`);
    const left = new Set(ids.filter((id) => own.get(id).length));
    for (const id of [...left].sort(() => pick(3) - 1)) {
      applyUndo(h.hub, { issueId: h.get(id).issue_id, assignmentId: id });
      left.delete(id);
      assert.deepEqual(marks(it.read()), new Set([...left].flatMap((item) => [...wanted(item)])), `되돌림(${seed})`);
    }
    // 남이 문장을 덧붙였던 줄은 빈 줄로 남을 수 있다
    const lines = (text) => text.split('\n').filter((line) => line.trim());
    assert.deepEqual(lines(it.read()), lines(START), `모두 되돌리면 처음 글이다(${seed})`);
  }
});

test('앞 버전이 남긴 문서 자리와 기다림은 켜자마자 풀리고, 코드 파일도 기다리던 배정은 계속 기다린다', (t) => {
  const it = given(t, 4);
  const { h, ids: [a, b, c, d] } = it;
  // 앞 버전: 배정이 끝날 때까지 문서도 쥐고, 막힌 배정은 잔다
  h.hub.paused = true;
  h.take(a, X);
  for (const file of [DOC, 'README.md']) h.store.insert('seats', { project_id: h.project, assignment_id: a, path: file, created_at: h.hub.now() });
  const wait = (id, file) => h.store.run('INSERT INTO seat_waits (assignment_id, path, created_at) VALUES (?, ?, 1)', id, file);
  wait(b, DOC); wait(c, DOC); wait(c, X); wait(d, 'README.md'); wait(d, DOC);
  for (const id of [b, c, d]) {
    const { id: runId } = h.live(id).run;
    h.runner.live.delete(runId);
    h.store.update('runs', runId, { status: 'ended', ended_at: h.hub.now() });
    h.store.update('assignments', id, { status: 'queued', hold: 'paths', hold_ref: a });
  }
  h.hub.paused = false;
  h.hub.start(); t.after(() => clearInterval(h.hub.stop()));
  assert.deepEqual([b, c, d].map(h.status), ['running', 'queued', 'running']);
  assert.deepEqual([h.get(c).hold, h.get(c).hold_ref], ['paths', a]);
  assert.deepEqual(it.held(), [[a, X]], '코드 파일의 자리는 그대로다');
  assert.match(h.prompt(b), /기다리던 파일을 이제 고칠 수 있다: ARCHITECTURE\.md[\s\S]*다시 읽고/);
  it.finish(a);
  assert.equal(h.status(c), 'running');
});

test('앞 버전의 훅으로 계속 도는 실행이 묻지 않고 또 고쳐도 서로의 기록이 섞이지 않는다', (t) => {
  const it = given(t, 3);
  const { h, ids: [a, b, c] } = it;
  const told = (id, name) => h.events(id, [{ kind: 'tool', callId: name, name: 'Edit', signature: name, edit: true, files: [it.file] }]);
  h.store.insert('seats', { project_id: h.project, assignment_id: a, path: DOC, created_at: h.hub.now() });
  told(a, 'e1'); it.write('## 끝', '- 가1\n\n## 끝');
  h.advance(5000); // 새 코드로 켜져 자리가 풀렸다
  assert.deepEqual(it.held(), []);
  it.edit(b, '- 가1\n', '- 가1\n- 나1\n');
  h.advance(5000);
  told(a, 'e2'); it.write('- 서버는', '- 가2\n- 서버는'); // 이미 고친 파일이라 묻지 않는다
  h.advance(5000);
  it.edit(b, '마지막 줄.', '마지막 줄.\n나2');
  for (const id of [c, b, a]) it.finish(id, { changes: [it.diff(START, { touched: id === a, at: null })] });
  assert.deepEqual([a, b, c].map((id) => it.rows(id).map((row) => delta(it, row).plus)), [[['- 가2', '- 가1']], [['- 나1', '나2']], []]);
  applyUndo(h.hub, { issueId: it.issues[0], assignmentId: a });
  assert.equal(it.read(), START.replace('## 끝', '- 나1\n## 끝').replace('마지막 줄.', '마지막 줄.\n나2'));
});

test('문서가 아닌 파일은 배정이 끝날 때까지 쥔다', (t) => {
  const it = given(t);
  const { h, ids: [a, b] } = it;
  const files = [X, 'prompts/README.md', 'docs/ARCHITECTURE.md', 'CHANGELOG.md'];
  assert.deepEqual(files.map(docOf), files.map(() => null));
  for (const file of files) {
    assert.ok(it.ask(a, { files: [file, DOC] }).ok); it.ask(a, { files: [file, DOC], done: true });
    assert.equal(it.ask(b, { files: [file, DOC], poll: true }).retry, undefined);
    h.blocked(b, file);
  }
  assert.ok(it.ask(b).ok); it.leave(b);
  h.end(a, { changes: [{ path: X, before: null, after: null, touched: true, at: null }] });
  h.blocked(b, X);
});

test('훅이 보낸 말이 허브의 주소를 거쳐 그대로 전해진다', (t) => {
  const it = given(t);
  const { h, ids: [a, b] } = it;
  const { handle } = agentRoutes(h.hub).find((route) => route.pattern.test('/agent/seats'));
  const send = (id, body) => handle({ body: { files: [DOC], who: 'main', scope: false, whole: [], ...body }, request: { headers: { authorization: `Bearer ${it.runOf(id).token}` } } });
  assert.deepEqual(send(a, { poll: true }), { ok: true });
  assert.deepEqual(send(b, { poll: true }), { ok: false, retry: true });
  assert.deepEqual(send(a, { done: true }), { ok: true });
  assert.match(send(b, { whole: [DOC], poll: true }).reason ?? '', /통째로/);
  assert.deepEqual(send(b, { poll: true }), { ok: true });
});

test('줄바꿈과 없던 문서를 지키고, UTF-8 이 아니면 섞지 않는다', (t) => {
  // 앞 내용에서 a 가 one, b 가 two 로 고친 뒤 a 를 되돌린 결과
  const undone = (start, one, two) => {
    const it = given(t);
    const { h, ids: [a, b] } = it;
    const put = (text) => (text === null ? fs.rmSync(it.file, { force: true }) : fs.writeFileSync(it.file, text));
    put(start);
    for (const [id, text] of [[a, one], [b, two]]) { if (text === undefined) continue; assert.ok(it.ask(id).ok); put(text); it.leave(id); h.advance(1000); }
    it.finish(a);
    applyUndo(h.hub, { issueId: it.issues[0], assignmentId: a });
    return fs.existsSync(it.file) ? it.read() : null;
  };
  assert.equal(undone('a\r\nb\r\n', 'a\r\n가\r\nb\r\n', 'a\r\n가 나.\r\nb\r\n'), 'a\r\n 나.\r\nb\r\n');
  assert.equal(undone(null, '새 글\n'), null, '만든 문서를 되돌리면 없어진다');
  assert.equal(undone(null, '새 글\n', '새 글\n남의 글\n'), '남의 글\n');
  assert.equal(undone('글\n', null), '글\n', '지운 문서를 되돌리면 살아난다');
  const odd = (last) => Buffer.from([0xff, last]);
  assert.equal(undone(odd(0x61), odd(0x62)), odd(0x61).toString(), '혼자 고쳤으면 그대로 돌린다');
  assert.throws(() => undone(odd(0x61), odd(0x62), odd(0x63)), /이것만 되돌리면/);
});

// ── 진짜 훅 ── 허브가 꺼진 채로 훅 프로세스가 DB 에서 바로 자리를 받는다. 켜져 있을 때와 같은 함수다
test('진짜 훅으로 두 실행이 번갈아 고쳐도, 고치기에 실패해도 서로 기다리지 않는다', { timeout: 60_000 }, async (t) => {
  const root = folder(t);
  const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), '허브 자료 ')));
  const store = new Store(path.join(data, 'hub.db'));
  t.after(() => { store.close(); fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const url = `http://127.0.0.1:${await freePort()}`; // 아무도 듣지 않는다
  const project = store.insert('projects', { name: 'p', path: root, created_at: 1 });
  const issue = store.insert('issues', { project_id: project, title: 't', request: 'r', created_at: 1, updated_at: 1 });
  const [a, b] = ['가', '나'].map((token) => {
    const id = store.insert('assignments', { issue_id: issue, role: 'lead', name: token, goal: '일', paths: [DOC], status: 'running', ready_at: 1, started_at: 1, created_at: 1, updated_at: 1 });
    store.insert('runs', { issue_id: issue, assignment_id: id, token, provider: 'fake', model: 'fake', status: 'running', started_at: 1 });
    const dir = path.join(data, token);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'guard.json'), JSON.stringify({ url, token, data, root, readOnly: false, seats: true, paths: [DOC], denyPaths: [], shell: 'bash', editTool: 'Edit', output: `${dir}/output`, trim: 'trim.js', open: [], off: [] }));
    const hook = (event, tool, input) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'server', 'runner', 'hook.js')], { env: { ...process.env, HUB_RUN_DIR: dir }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.on('close', () => resolve(out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason : null));
      child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: token, tool_name: tool, tool_input: input, cwd: root }));
    });
    const input = { file_path: path.join(root, DOC) };
    return { id, hook, before: (tool = 'Edit') => hook('PreToolUse', tool, input), after: () => hook('PostToolUse', 'Edit', input) };
  });
  const add = (from, to) => fs.writeFileSync(path.join(root, DOC), fs.readFileSync(path.join(root, DOC), 'utf8').replace(from, to));
  const held = () => store.all('SELECT assignment_id AS id FROM seats WHERE released_at IS NULL').map((seat) => seat.id);
  const edit = async (one, from, to) => { assert.equal(await one.before(), null); assert.deepEqual(held(), [one.id]); add(from, to); await one.after(); assert.deepEqual(held(), []); };
  await edit(a, '## 끝', '- 가1\n\n## 끝');
  await edit(b, '- 가1\n', '- 가1\n- 나1\n');
  await edit(a, '마지막 줄.', '마지막 줄. 가2.'); // 이미 고친 파일도 다시 묻는다
  assert.match(await b.before('Write'), /통째로 쓰거나/);
  assert.match(await b.hook('PreToolUse', 'Bash', { command: `git checkout -- ${DOC}` }), /통째로 쓰거나/);
  // 고치기에 실패하면 고친 뒤의 훅이 없다. 다음 도구를 부를 때 놓는다
  assert.equal(await a.before(), null);
  const waiting = b.before();
  await new Promise((resolve) => { setTimeout(resolve, 1000); });
  assert.deepEqual(held(), [a.id], '고치는 순간에는 기다린다');
  await a.hook('PreToolUse', 'Bash', { command: 'git status' });
  assert.equal(await waiting, null);
  add('- 나1\n', '- 나1\n- 나2\n'); await b.after();
  assert.equal(fs.readFileSync(path.join(root, DOC), 'utf8'), START.replace('## 끝', '- 가1\n- 나1\n- 나2\n\n## 끝').replace('마지막 줄.', '마지막 줄. 가2.'));
  assert.deepEqual(store.all('SELECT assignment_id AS id, path FROM snapshots ORDER BY id').map((row) => [row.id, row.path]), [[a.id, DOC], [b.id, DOC]]);
  assert.equal(store.one('SELECT count(*) AS n FROM seat_waits').n, 0);
});
