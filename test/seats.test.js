// 파일 자리: 맡은 폴더가 겹쳐도 함께 돌고, 같은 파일만 차례를 지키며, 서로 기다리다 멈추지 않는다. 토큰과 프로세스를 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { makeHub, job, done, later } from './helpers.js';
import { retry, sendMessage, stop } from '../server/core/control.js';
import { previewUndo } from '../server/core/undo.js';
import { addItem } from '../server/files/profiles.js';
import { MIGRATIONS } from '../server/store/schema.js';
import { Store } from '../server/store/db.js';

const X = 'src/x.js';
const Y = 'src/y.js';
// 담당 '화면' 에게 같은 폴더의 배정 여러 개를 맡긴다
function given(goals = ['하나', '둘'], paths = ['src']) {
  const h = makeHub();
  h.agent('화면', ['src']);
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: goals.map((goal) => job('화면', paths, { goal })) }); h.end(root);
  return { h, id, root, ids: h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").map((item) => item.id) };
}
const finish = (h, id, extra = {}, info = {}) => { h.ok(id, 'report', done('끝', extra)); h.end(id, info); };
const heldBy = (h, id) => h.store.all('SELECT path FROM seats WHERE assignment_id = ? AND released_at IS NULL ORDER BY path', id).map((item) => item.path);
const waits = (h) => h.store.one('SELECT count(*) AS n FROM seat_waits').n;
const recorded = (h, id) => h.store.all('SELECT path FROM snapshots WHERE assignment_id = ? ORDER BY path', id).map((item) => item.path);
const change = (file, extra = {}) => ({ path: file, before: '앞', after: '뒤', touched: false, at: null, ...extra });

test('같은 담당에게 같은 폴더의 일 다섯을 맡기면 다섯이 바로 함께 돌고, 모두 기억과 옆 배정을 안다', () => {
  const h = makeHub();
  const agent = h.agent('화면', ['src']);
  const file = h.store.get('agents', agent).file ?? [...h.profiles.files.keys()][0];
  const rules = Array.from({ length: 30 }, (_, index) => ({ text: `규칙 ${index} ${'가'.repeat(120)}`, where: [] }));
  h.profiles.write(file, addItem(rules.reduce((text, rule) => addItem(text, 'rule', rule), h.profiles.read(file)), 'fact', { text: '버튼 색은 테마에서 온다', where: [] }));
  const { root } = h.issue('버튼 색을 고쳐 줘');
  h.card(root, 'L1');
  const goals = ['하나', '둘', '셋', '넷', '다섯'];
  h.ok(root, 'delegate', { assignments: goals.map((goal) => job('화면', ['src'], { goal: `버튼 색 ${goal}` })) }); h.end(root);
  const ids = h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").map((item) => item.id);
  assert.deepEqual(ids.map(h.status), goals.map(() => 'running'));
  assert.equal(new Set(ids.map((id) => h.live(id).spec.session ?? id)).size, 5, '대화는 저마다 따로다');
  for (const id of ids) {
    assert.match(h.live(id).spec.system, /화면 담당이고 맡은 영역은 화면 영역/);
    assert.ok(rules.every((rule) => h.prompt(id).includes(rule.text)), '저장된 규칙을 하나도 빠뜨리지 않는다');
    assert.match(h.prompt(id), /버튼 색은 테마에서 온다/);
  }
  assert.match(h.prompt(ids[4]), /\[함께 도는 배정\][\s\S]*버튼 색 하나 · 맡은 곳 src[\s\S]*버튼 색 넷/);
  assert.doesNotMatch(h.prompt(ids[4]).split('[함께 도는 배정]')[1], /버튼 색 다섯/, '자기는 뺀다');
  h.take(ids[0], X);
  assert.match(h.ok(ids[1], 'who_else', {}), /버튼 색 하나 .*고치는 중 src\/x\.js[\s\S]*버튼 색 다섯/, '도는 중에도 지금 것을 볼 수 있다');
});

test('같은 파일은 먼저 고친 배정이 끝난 뒤에 고치고, 막힌 배정은 나머지를 하고 자다가 저절로 깨어난다', () => {
  const { h, ids: [a, b] } = given();
  h.take(a, X); h.take(a, X);
  const why = h.blocked(b, X);
  assert.match(why, new RegExp(`${X}: #${a} 화면 이 고치는 중\\(목표: 하나\\)[\\s\\S]*나머지를 먼저[\\s\\S]*턴을 끝내세요`));
  assert.equal(h.seats(b, [Y, 'SRC/X.JS']).ok, false, '함께 고치려던 것은 하나도 받지 않고, 대소문자가 달라도 같은 파일이다');
  assert.deepEqual(heldBy(h, b), []);
  h.take(b, Y);
  h.end(b);
  assert.deepEqual([h.status(b), h.get(b).hold, h.get(b).hold_ref], ['queued', 'paths', a]);
  h.advance(60_000);
  assert.equal(h.status(b), 'queued');
  h.end(a); // 보고 없이 끝난 턴은 배정이 이어지므로 놓지 않는다
  assert.deepEqual([h.status(a), h.status(b)], ['running', 'queued']);
  finish(h, a);
  assert.equal(h.status(b), 'running');
  assert.match(h.prompt(b), /기다리던 파일을 이제 고칠 수 있다: .*src\/x\.js[\s\S]*다시 읽고/);
  assert.ok(heldBy(h, b).some((file) => file.toLowerCase() === X), '깨우면서 자리를 받아 두어 남이 앞지르지 못한다');
  assert.equal(waits(h), 0);
  finish(h, b);
  assert.equal(h.store.one('SELECT count(*) AS n FROM seats WHERE released_at IS NULL').n, 0, '모두 끝나면 남는 자리가 없다');
});

test('막힌 파일을 두고 끝냈다고 보고하면 한 번 되묻고, 그래도 끝났다면 받는다', () => {
  const { h, ids: [a, b] } = given();
  h.take(a, X); h.blocked(b, X);
  h.refused(b, 'report', done(), /막힌 파일이 남았습니다: src\/x\.js/);
  h.ok(b, 'report', done()); h.end(b);
  assert.equal(h.status(b), 'reported');
  assert.equal(waits(h), 0, '끝난 배정의 기다림은 남지 않는다');
});

test('서로 상대의 파일을 고치려 하면 뒤에 막힌 쪽이 물러나고 둘 다 끝난다', () => {
  const { h, root, ids: [a, b] } = given();
  h.take(a, X); h.take(b, Y);
  h.sleep(a, Y);
  h.blocked(b, X, /서로 기다리면 둘 다 멈춥니다[\s\S]*result: partial, cause: file/);
  finish(h, b, { result: 'partial', cause: 'file' });
  assert.equal(h.status(a), 'running');
  h.take(a, Y); finish(h, a);
  h.ok(root, 'send_back', { id: b, reason: 'x 를 마저' });
  h.take(b, X, Y); finish(h, b);
  assert.equal(h.status(b), 'reported');
});

test('자는 동안 생긴 고리도 풀린다: 셋이 돌아가며 기다리면 가장 늦은 배정만 깨어나 물러난다', () => {
  const { h, ids: [a, b, c] } = given(['하나', '둘', '셋']);
  const Z = 'src/z.js';
  h.take(a, X); h.take(b, Y); h.take(c, Z);
  // 함께 막히면 고치려 할 때마다 고리를 보므로, 기다림을 먼저 적고 뒤에 자리가 생기는 순서로 만든다
  h.blocked(a, Y); h.blocked(b, Z);
  h.store.run('INSERT INTO seat_waits (assignment_id, path, created_at) VALUES (?, ?, 1)', c, X);
  h.end(a); h.end(b); h.end(c);
  assert.deepEqual([a, b, c].map(h.status), ['queued', 'queued', 'running']);
  assert.match(h.prompt(c), /\[서로 기다림\][\s\S]*src\/x\.js[\s\S]*result: partial/);
  finish(h, c, { result: 'partial', cause: 'file' });
  assert.deepEqual([a, b].map(h.status), ['queued', 'running']);
  finish(h, b);
  assert.equal(h.status(a), 'running');
  finish(h, a);
  assert.equal(waits(h), 0);
});

test('아무 순서로 섞어도 한 파일을 둘이 함께 쥐지 않고, 모두 끝난다', () => {
  let left = 0;
  for (let seed = 1; seed <= 150; seed += 1) {
    let state = seed * 7919;
    const pick = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 65536) % n; };
    const { h, ids } = given(Array.from({ length: 2 + pick(4) }, (_, index) => `일 ${index}`));
    const files = ['src/1', 'src/2', 'src/3', 'src/4'];
    const plans = new Map(); // 배정 → 아직 고치지 못한 파일
    const planOf = (id) => { if (!plans.has(id)) plans.set(id, files.filter(() => pick(2))); return plans.get(id); };
    const parentOf = (id) => h.get(id).parent_id;
    let turns = 0;
    while (h.runner.live.size) {
      assert.ok((turns += 1) < 2000, `끝나지 않음(${seed})`);
      const live = [...h.runner.live.values()].map((item) => item.run.assignment_id).filter((id) => h.get(id).role !== 'owner');
      if (!live.length) break;
      const id = live[pick(live.length)];
      const me = h.get(id);
      for (const child of h.store.all("SELECT id FROM assignments WHERE parent_id = ? AND status = 'reported'", id)) h.ok(id, 'accept', { id: child.id });
      if (me.role === 'lead' && !pick(6)) h.ok(id, 'delegate', { assignments: [job('일꾼', ['src'])] });
      const plan = planOf(id);
      const file = plan[pick(plan.length || 1)];
      const { ok, reason = '' } = file ? h.seats(id, [file]) : { ok: true };
      if (ok && file) plans.set(id, plan.filter((item) => item !== file));
      const owners = h.store.all('SELECT path, assignment_id AS id FROM seats WHERE released_at IS NULL');
      for (const one of owners) assert.ok(owners.every((other) => other.path !== one.path || other.id === one.id || parentOf(one.id) === other.id || parentOf(other.id) === one.id), `둘이 함께 쥠(${seed}): ${one.path}`);
      const undone = h.store.one("SELECT 1 AS x FROM assignments WHERE parent_id = ? AND status NOT IN ('accepted', 'failed', 'cancelled')", id);
      if (undone) { if (!pick(2)) h.end(id); continue; }
      if (/result: partial/.test(reason) || /\[서로 기다림\]/.test(h.prompt(id))) { finish(h, id, { result: 'partial', cause: 'file' }); left += 1; } else if (!planOf(id).length) finish(h, id);
      else if (!ok && planOf(id).length === 1) h.end(id);
    }
    assert.deepEqual(ids.map(h.status).filter((status) => status !== 'reported'), [], `남은 배정(${seed})`);
    assert.equal(waits(h) + h.store.one('SELECT count(*) AS n FROM seats WHERE released_at IS NULL').n, 0, `남은 자리(${seed})`);
  }
  assert.ok(left > 0, '물리는 경우가 있어야 본 것이다');
});

test('담당이 하위를 기다리고 그 하위가 다른 담당의 파일을 기다려도, 서로 물리면 알아채고 푼다', () => {
  const { h, ids: [a, b] } = given();
  h.take(a, X);
  h.ok(a, 'delegate', { assignments: [job('일꾼', ['src/y.js'])] }); h.end(a);
  const worker = h.child(a, '일꾼');
  h.take(b, Y);
  h.sleep(worker, Y);
  h.blocked(b, X, /서로 기다리면 둘 다 멈춥니다/);
  finish(h, b, { result: 'partial', cause: 'file' });
  assert.equal(h.status(worker), 'running');
});

test('멈춤·실패·되돌려 보냄·오류로 끊김·서버 재시작 때 자리가 남거나 일찍 풀리지 않는다', async () => {
  // 멈춤: 프로세스가 끝날 때까지 쥔다
  let { h, root, ids: [a, b] } = given();
  const slow = () => { h.runner.stop = () => {}; };
  slow(); h.take(a, X); h.sleep(b, X);
  stop(h.hub, a); h.advance(1000);
  assert.equal(h.status(b), 'queued', '멈추라고 했어도 프로세스가 살아 있다');
  h.end(a, { code: 1 });
  assert.equal(h.status(b), 'running');

  // 실패하면 놓고, 다시 시도하면 남이 쥔 동안은 다시 막힌다
  ({ h, root, ids: [a, b] } = given());
  h.take(a, X); h.sleep(b, X);
  h.end(a, { code: 1, outcome: { error: { kind: 'fatal', message: '안 됨' } } });
  assert.deepEqual([h.status(a), h.status(b)], ['failed', 'running']);
  retry(h.hub, a);
  h.sleep(a, X);
  finish(h, b);
  assert.equal(h.status(a), 'running');

  // 되돌려 보냄: 보고하며 놓았으므로 그사이 남이 고치면 기다린다
  let id;
  ({ h, id, root, ids: [a, b] } = given());
  h.take(a, X); finish(h, a);
  h.take(b, X);
  sendMessage(h.hub, id, { text: '어떻게 됐어' });
  h.ok(root, 'send_back', { id: a, reason: '빠짐' });
  h.sleep(a, X);
  finish(h, b);
  assert.equal(h.status(a), 'running');

  // 오류·한도·사라짐으로 끊긴 배정은 고치다 만 파일을 쥐고 있다
  for (const info of [{ code: 1, outcome: { error: { message: '오류' } } }, { code: null, lost: true }, { code: 1, outcome: { limit: { scope: '*', window: 'five_hour', resetsAt: 2_000_000 } } }]) {
    ({ h, root, ids: [a, b] } = given());
    h.events(a, [{ kind: 'text', text: '일함' }]);
    h.take(a, X); h.blocked(b, X);
    h.end(a, info);
    assert.deepEqual(heldBy(h, a), [X]);
    if (h.live(b)) h.blocked(b, X);
  }
  await later();

  // 자리는 DB 에 있어 서버가 다시 켜져도 그대로다. 멈춰 둔 허브에서도 놓기는 한다
  ({ h, root, ids: [a, b] } = given());
  h.take(a, X); h.sleep(b, X);
  h.hub.paused = true;
  finish(h, a);
  assert.deepEqual([heldBy(h, a), h.status(b)], [[], 'queued']);
  h.hub.paused = false; h.advance(1000);
  assert.equal(h.status(b), 'running');
});

test('작업자는 담당이 쥔 파일을 고칠 수 있고, 작업자가 고친 파일은 끝난 뒤 담당이 이어 쥔다', () => {
  const { h, ids: [a, b] } = given();
  h.take(a, X);
  h.ok(a, 'delegate', { assignments: [job('일꾼', ['src'], { goal: '나눈 일' })] });
  const worker = h.child(a, '일꾼');
  assert.match(h.prompt(worker), /\[함께 도는 배정\][\s\S]*둘/);
  assert.doesNotMatch(h.prompt(worker), new RegExp(`- #${a} `), '위의 담당은 옆이 아니다');
  h.take(worker, X, Y);
  h.blocked(a, Y, new RegExp(`#${worker} 일꾼`));
  h.end(a);
  finish(h, worker);
  assert.deepEqual([heldBy(h, worker), heldBy(h, a)], [[], [X, Y]]);
  h.blocked(b, Y, new RegExp(`#${a} 화면`));
  h.take(a, Y);
  h.ok(a, 'accept', { id: worker }); finish(h, a);
  h.take(b, Y);
});

test('어디까지 바꿀지 모르는 명령은 남이 고치는 파일이 들었을 때만 막고, 자리는 받지 않는다', () => {
  const { h, ids: [a, b] } = given();
  assert.equal(h.seats(b, ['.'], true).ok, true);
  assert.deepEqual(heldBy(h, b), []);
  h.take(a, X);
  assert.equal(h.seats(a, ['.'], true).ok, true, '내가 고친 것뿐이면 된다');
  assert.match(h.seats(b, ['src'], true).reason, /src\/x\.js: #\d+ 화면/);
  assert.equal(waits(h), 0, '기다리지 않는다');
  h.ok(a, 'delegate', { assignments: [job('일꾼', ['src/y.js'])] });
  assert.equal(h.seats(h.child(a, '일꾼'), ['.'], true).ok, false, '작업자가 담당이 고친 것을 통째로 되돌리지 못한다');
});

test('바뀐 파일은 고친 배정 하나에만 적힌다', () => {
  const { h, ids: [a, b, c] } = given(['하나', '둘', '셋']);
  const t0 = h.hub.now();
  h.take(a, X); h.take(b, Y);
  h.shell(b, 'node make.js', 0, '', 4000); // b 만 셸을 돌리던 때에 생긴 파일
  const list = [change(X, { touched: true }), change(Y), change('src/made.js', { at: t0 + 2000 }), change('src/who.js')];
  h.end(a, { changes: list });
  h.end(b, { changes: list.map((item) => ({ ...item, touched: item.path === Y })) });
  h.end(c, { changes: list.map((item) => ({ ...item, touched: false })) });
  assert.deepEqual([a, b, c].map((id) => recorded(h, id).filter((file) => file !== 'src/who.js')), [[X], ['src/made.js', Y], []]);
  assert.equal(h.store.one("SELECT count(*) AS n FROM snapshots WHERE path = 'src/who.js'").n, 1, '가릴 수 없는 것도 한 번만 적는다');
  // 스크립트로 바꿔 자리를 받지 못한 파일도 그 뒤로는 쥔다
  h.blocked(a, 'src/made.js', new RegExp(`#${b} `));
});

test('함께 도는 셸 명령이 겹치면 더 짧게 돌던 쪽의 것으로 본다', () => {
  const { h, ids: [a, b] } = given();
  const t0 = h.hub.now();
  h.events(a, [{ kind: 'tool', callId: 'long', name: 'Bash', command: 'npm test', signature: 'x' }]);
  h.advance(5000);
  h.shell(b, 'node make.js', 0, '', 1000);
  h.advance(5000);
  h.events(a, [{ kind: 'tool_result', callId: 'long', exitCode: 0 }]);
  const list = [change('src/made.js', { at: t0 + 5500 }), change('src/log.txt', { at: t0 + 9000 })];
  h.end(a, { changes: list }); h.end(b, { changes: list });
  assert.deepEqual([a, b].map((id) => recorded(h, id)), [['src/log.txt'], ['src/made.js']]);
});

test('맡은 경로 밖을 바꾼 것은 지금처럼 밖이라고 적힌다', () => {
  const { h, ids: [a] } = given(['하나']);
  h.end(a, { changes: [change('docs/a.md', { touched: true }), change(X)] });
  assert.deepEqual(h.store.all('SELECT path, outside FROM snapshots ORDER BY path').map((item) => [item.path, item.outside]), [['docs/a.md', 1], [X, 0]]);
});

test('차례를 기다리는 배정이 고치다 만 파일은 되돌리지 않는다', () => {
  const { h, id, ids: [a, b] } = given();
  h.take(a, X); h.take(b, Y); h.blocked(b, X);
  h.end(b, { changes: [change(Y, { touched: true })] });
  assert.equal(h.status(b), 'queued');
  const item = previewUndo(h.hub, { issueId: id }).items.find((entry) => entry.path === Y);
  assert.equal(item.state, 'busy');
});

test('앞 버전에서 돌던 배정은 맡은 경로를 통째로 쥔 것으로 넘어온다', (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-seats-')), 'hub.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  for (let n = 0; n < 6; n += 1) { old.exec(MIGRATIONS[n]); old.prepare('INSERT INTO schema_version VALUES (?, 1)').run(n + 1); }
  old.exec("INSERT INTO projects (name, path, created_at) VALUES ('p', 'C:\\p', 1)");
  old.exec("INSERT INTO issues (project_id, title, request, created_at, updated_at) VALUES (1, 't', 'r', 1, 1)");
  const add = old.prepare('INSERT INTO assignments (issue_id, role, name, goal, paths_json, read_only, status, started_at, ready_at, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1)');
  add.run('lead', '도는 중', 'g', '["src","docs"]', 0, 'running', 1);
  add.run('lead', '고치다 만', 'g', '["web"]', 0, 'queued', 1);
  add.run('lead', '아직', 'g', '["api"]', 0, 'queued', null);
  add.run('lead', '조사', 'g', '["src"]', 1, 'running', 1);
  add.run('lead', '끝남', 'g', '["src"]', 0, 'accepted', 1);
  old.close();
  const store = new Store(file);
  t.after(() => { store.close(); fs.rmSync(path.dirname(file), { recursive: true, force: true }); });
  assert.deepEqual(store.all('SELECT assignment_id AS id, path FROM seats WHERE released_at IS NULL ORDER BY id').map((item) => [item.id, item.path]), [[1, 'src'], [1, 'docs'], [2, 'web']]);
});
