// 파일 자리를 일부러 어지럽혀 본다: 아무 때나 멈추고 실패하고 사라지는 배정들, 문제가 다른 배정, 바뀐 파일의 주인과 되돌리기, 앞 구조의 DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { makeHub, job, done } from './helpers.js';
import { retry, stop } from '../server/core/control.js';
import { decideMemories, pendingMemories, profileOf } from '../server/core/memory.js';
import { landedUndo } from '../server/core/landed.js';
import { applyUndo, previewUndo } from '../server/core/undo.js';
import { addItem } from '../server/files/profiles.js';
import { risks } from '../server/shared/commands.js';
import { touches } from '../server/shared/touches.js';
import { MIGRATIONS } from '../server/store/schema.js';
import { Store } from '../server/store/db.js';

const X = 'src/x.js';
const Y = 'src/y.js';

// 문제 하나를 열어 담당 '화면' 에게 같은 폴더의 배정 여러 개를 맡긴다
function give(h, goals, paths = ['src']) {
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: goals.map((goal) => job('화면', paths, { goal })) }); h.end(root);
  return { id, root, ids: h.store.all("SELECT id FROM assignments WHERE role = 'lead' AND issue_id = ? ORDER BY id", id).map((item) => item.id) };
}
function given(goals = ['하나', '둘'], options) {
  const h = makeHub({}, options);
  h.agent('화면', ['src']);
  return { h, ...give(h, goals) };
}
const finish = (h, id, info = {}, extra = {}) => { h.ok(id, 'report', done('끝', extra)); h.end(id, info); };
const recorded = (h, id) => h.store.all('SELECT path FROM snapshots WHERE assignment_id = ? ORDER BY path', id).map((item) => item.path);
const change = (file, extra = {}) => ({ path: file, before: '앞', after: '뒤', touched: false, at: null, ...extra });
const held = (h) => h.store.all('SELECT path, assignment_id AS id FROM seats WHERE released_at IS NULL');

// ── 어지럽히기 ──
test('아무 때나 멈추고 실패하고 사라지고 한도에 걸려도, 한 파일을 둘이 쥐지 않고 자리가 일찍 풀리거나 남지 않으며 모두 끝난다', () => {
  const seen = { stop: 0, fatal: 0, lost: 0, limit: 0, error: 0, partial: 0, slow: 0 };
  for (let seed = 1; seed <= 40; seed += 1) {
    let state = seed * 104729;
    const pick = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 65536) % n; };
    const h = makeHub();
    h.agent('화면', ['src']);
    const stopping = new Set(); // 멈추라고 했지만 아직 도는 실행
    h.runner.stop = (run) => { stopping.add(run.id); seen.slow += 1; };
    // 문제 둘에 나눠 맡긴다. 자리는 프로젝트 전체에서 하나여야 한다
    const ids = [...give(h, Array.from({ length: 2 + pick(3) }, (_, n) => `가${n}`)).ids, ...give(h, Array.from({ length: 1 + pick(3) }, (_, n) => `나${n}`)).ids];
    const files = ['src/1', 'src/2', 'src/3'];
    const plans = new Map(ids.map((id) => [id, files.filter(() => pick(2))]));
    const owns = new Map(); // 실행 → 받은 파일. 실행이 도는 동안은 남이 받지 못해야 한다
    let trouble = 12;
    for (let turns = 0; ; turns += 1) {
      assert.ok(turns < 3000, `끝나지 않음(${seed}): ${JSON.stringify(ids.map((id) => [id, h.status(id), h.get(id).hold]))}`);
      const live = [...h.runner.live.values()].filter((item) => ids.includes(item.run.assignment_id));
      if (!live.length) { if (ids.every((id) => !['queued', 'running', 'returned', 'waiting_limit'].includes(h.status(id)))) break; h.advance(600_000); continue; }
      const { run } = live[pick(live.length)];
      const id = run.assignment_id;
      const end = (info) => { owns.delete(run.id); stopping.delete(run.id); h.runner.end(run.id, info); };
      const check = () => { for (const [runId, list] of owns) { const me = h.store.get('runs', runId).assignment_id; for (const file of list) assert.ok(held(h).filter((seat) => seat.path === file).every((seat) => seat.id === me) && held(h).some((seat) => seat.path === file), `자리가 풀리거나 겹침(${seed}) ${file}`); } };
      check();
      if (stopping.has(run.id)) { if (!pick(3)) end({ code: 1 }); continue; }
      if (trouble && !pick(5)) {
        trouble -= 1;
        const kind = ['stop', 'fatal', 'lost', 'limit', 'error'][pick(5)];
        seen[kind] += 1;
        if (pick(2)) h.events(id, [{ kind: 'text', text: '일함' }]);
        if (kind === 'stop') { stop(h.hub, id); check(); continue; }
        end({ stop: {}, fatal: { code: 1, outcome: { error: { kind: 'fatal', message: '안 됨' } } }, lost: { code: null, lost: true }, limit: { code: 1, outcome: { limit: { scope: '*', window: 'five_hour', resetsAt: h.hub.now() + 1000 } } }, error: { code: 1, outcome: { error: { message: `오류 ${trouble}` } } } }[kind]);
        if (h.status(id) === 'failed' && pick(2)) retry(h.hub, id);
        continue;
      }
      const plan = plans.get(id);
      const file = plan[pick(plan.length || 1)];
      const { ok, reason = '' } = file ? h.seats(id, [file]) : { ok: true };
      if (file && ok) { plans.set(id, plan.filter((item) => item !== file)); owns.set(run.id, [...owns.get(run.id) ?? [], file]); }
      if (/result: partial/.test(reason) || /\[서로 기다림\]/.test(h.prompt(id))) { seen.partial += 1; h.ok(id, 'report', done('일부', { result: 'partial', cause: 'file' })); end({}); } else if (!plans.get(id).length) { h.ok(id, 'report', done()); end({}); } else if (!ok && plans.get(id).length === 1) end({});
    }
    assert.ok(ids.every((id) => ['reported', 'failed', 'cancelled'].includes(h.status(id))), `남은 배정(${seed})`);
    assert.equal(held(h).length + h.store.one('SELECT count(*) AS n FROM seat_waits').n, 0, `남은 자리(${seed})`);
  }
  assert.ok(Object.values(seen).every((n) => n > 5), `모든 경우를 보아야 한다: ${JSON.stringify(seen)}`);
});

test('문제가 다른 배정도 같은 파일은 차례를 지키고, 서로 물리면 한쪽이 물러난 뒤 되돌려 보내 끝까지 간다', () => {
  const h = makeHub();
  h.agent('화면', ['src']);
  const [one, two] = [give(h, ['하나']), give(h, ['둘'])];
  const [[a], [b]] = [one.ids, two.ids];
  assert.match(h.prompt(b), /- #\d+ 화면: 하나/, '문제가 달라도 옆에서 도는 배정을 안다');
  h.take(a, X); h.take(b, Y);
  h.sleep(a, Y);
  h.blocked(b, X, /result: partial/);
  finish(h, b, {}, { result: 'partial', cause: 'file' });
  h.take(a, Y); finish(h, a);
  h.ok(two.root, 'send_back', { id: b, reason: 'x 를 마저' });
  h.take(b, X); finish(h, b);
  h.ok(two.root, 'accept', { id: b });
  assert.equal(held(h).length, 0);
});

test('물러나라는데 그냥 턴을 끝내거나 다시 고치려 해도 상대는 끝난다', () => {
  const { h, ids: [a, b] } = given();
  h.take(a, X); h.take(b, Y);
  h.sleep(a, Y);
  for (let n = 0; n < 5; n += 1) h.blocked(b, X, /result: partial/);
  h.end(b); // 보고하지 않는다
  assert.equal(h.status(b), 'running', '한 번 다시 묻는다');
  h.blocked(b, X, /result: partial/); h.end(b);
  assert.equal(h.status(b), 'failed');
  assert.equal(h.status(a), 'running', '실패한 쪽이 놓은 자리로 상대가 깨어난다');
});

// ── 옆 배정 알기 ──
test('함께 도는 배정이 많아도 그 배정들의 목표와 고치는 곳을 알 수 있다', () => {
  const goals = Array.from({ length: 16 }, (_, n) => `목표${String(n).padStart(2, '0')}`);
  const { h, ids } = given(goals);
  h.take(ids[15], X);
  const said = `${h.prompt(ids[0])}\n${h.ok(ids[0], 'who_else', {})}`;
  assert.deepEqual(goals.slice(1).filter((goal) => !said.includes(goal)), []);
  assert.match(said, /고치는 중 src\/x\.js/);
});

test('동시에 시작한 담당마다 규칙은 모두, 사실은 자기 일과 관련된 것을 받는다', () => {
  const h = makeHub();
  const agent = h.agent('화면', ['src']);
  const file = profileOf(h.hub, h.store.get('agents', agent)).file;
  const facts = ['장바구니 합계는 소수점을 버린다', '로그인 쿠키는 하루 뒤 사라진다', '지도 확대는 열여덟 단계까지 된다'];
  h.profiles.write(file, facts.reduce((text, fact) => addItem(text, 'fact', { text: fact, where: [] }), addItem(h.profiles.read(file), 'rule', { text: '금액은 원 단위로 쓴다', where: [] })));
  const { ids } = give(h, ['장바구니 합계 소수점 고치기', '로그인 쿠키 시간 늘리기', '지도 확대 단계 늘리기']);
  assert.deepEqual(ids.map(h.status), ['running', 'running', 'running']);
  ids.forEach((id, n) => { assert.ok(h.prompt(id).includes('금액은 원 단위로 쓴다')); assert.deepEqual(facts.map((fact) => h.prompt(id).includes(fact)), facts.map((_, at) => at === n)); assert.match(h.live(id).spec.system, /화면 영역/); });
});

test('함께 돈 담당 셋이 낸 기억도 승인한 것만, 하나도 빠지지 않고 저장된다', () => {
  const { h, id, root, ids } = given(['하나', '둘', '셋']);
  const agent = h.store.one("SELECT * FROM agents WHERE name = '화면'");
  const before = h.profiles.read(profileOf(h.hub, agent).file);
  ids.forEach((lead, n) => h.ok(lead, 'suggest_memory', { items: [{ kind: 'rule', text: `${['파랑', '초록', '노랑'][n]} 단추는 오른쪽에 둔다` }, { kind: 'rule', text: `${['사과', '포도', '수박'][n]} 그림은 쓰지 않는다` }] }));
  ids.forEach((lead) => finish(h, lead));
  ids.forEach((lead) => h.ok(root, 'accept', { id: lead }));
  assert.equal(h.profiles.read(profileOf(h.hub, agent).file), before, '승인하기 전에는 그대로다');
  const items = pendingMemories(h.hub, id);
  assert.equal(items.length, 6);
  const save = items.filter((item) => item.text.includes('단추'));
  decideMemories(h.hub, id, { save: save.map((item) => item.id), drop: items.filter((item) => !save.includes(item)).map((item) => item.id) });
  assert.deepEqual(profileOf(h.hub, h.store.get('agents', agent.id)).rule.map((item) => item.text).sort(), ['노랑 단추는 오른쪽에 둔다', '초록 단추는 오른쪽에 둔다', '파랑 단추는 오른쪽에 둔다']);
});

// ── 바뀐 파일의 주인 ──
// a 가 스크립트를 돌리는 동안(10초, 5초째에 파일이 생김) b 는 보기만 하는 짧은 명령을 하나 돌린다
function scripted(command = 'git status') {
  const made = given();
  const { h, ids: [a, b] } = made;
  h.events(a, [{ kind: 'tool', callId: 'long', name: 'Bash', command: 'node make.js', signature: 'x' }]);
  h.advance(5000);
  h.shell(b, command, 0, '', 100);
  const at = h.hub.now() - 50;
  h.advance(5000);
  h.events(a, [{ kind: 'tool_result', callId: 'long', exitCode: 0 }]);
  return { ...made, a, b, list: [change('src/made.js', { before: null, after: 'a 가 만든 것', at })] };
}
test('옆 배정이 그때 보기만 하는 명령을 돌렸다고 스크립트가 만든 파일의 주인이 바뀌지 않는다', () => {
  for (const command of ['git status', 'ls', 'cat src/a.js', 'git diff']) {
    const { h, a, b, list } = scripted(command);
    h.end(b, { changes: list }); h.end(a, { changes: list });
    assert.deepEqual([recorded(h, a), recorded(h, b)], [['src/made.js'], []], command);
  }
});

test('주인이 잘못 적혔어도 되돌리기가 남이 만든 파일을 지우지 않는다', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 주인 '));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'src', 'made.js');
  fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, 'a 가 만든 것');
  const h = makeHub({}, { folder });
  h.agent('화면', ['src']);
  const { id, ids: [a, b] } = give(h, ['하나', '둘']);
  h.events(a, [{ kind: 'tool', callId: 'long', name: 'Bash', command: 'node make.js', signature: 'x' }]);
  h.advance(5000); h.shell(b, 'git status', 0, '', 100);
  const [row] = [change('src/made.js', { before: null, after: hash(h, 'a 가 만든 것'), at: h.hub.now() - 50 })];
  h.advance(5000); h.events(a, [{ kind: 'tool_result', callId: 'long', exitCode: 0 }]);
  h.ok(b, 'report', done()); h.end(b, { changes: [row] });
  h.ok(a, 'report', done()); h.end(a, { changes: [row] });
  try { applyUndo(h.hub, { issueId: id, assignmentId: b }); } catch { /* 되돌릴 것이 없으면 된다 */ }
  assert.ok(fs.existsSync(file), 'b 만 되돌렸는데 a 가 만든 파일이 사라짐');
});
// undo.js 는 파일의 진짜 해시와 견주므로 보관본도 해시를 이름으로 쓰게 바꾼다
function hash(h, text) {
  const kept = new Map();
  const name = (data) => { const key = createHash('sha256').update(data).digest('hex'); kept.set(key, Buffer.from(data)); return key; };
  h.hub.blobs = { has: (key) => kept.has(key), read: (key) => kept.get(key), put: name };
  return name(text);
}

test('스크립트로 바꾼 파일도 그 배정이 끝나기 전에 남이 고치지 못하고, 바꾼 기록이 빠지지 않는다', () => {
  const { h, ids: [a, b] } = given();
  h.shell(a, 'node make.js', 0, '', 3000);
  const at = h.hub.now() - 1000;
  const second = h.seats(b, [X], false, { edit: true, seen: { [X]: { hash: 'a 가 바꾼 것', at } } }); // a 는 아직 돈다. seen 은 훅이 고치기 직전에 본 파일의 내용과 시각이다
  if (second.ok) h.end(b, { changes: [change(X, { touched: true, before: 'a 가 바꾼 것', after: 'b 까지' })] });
  h.end(a, { changes: [change(X, { before: '원본', after: 'b 까지', at })] });
  assert.ok(recorded(h, a).includes(X), 'a 가 바꾼 것이 a 의 기록에 없음');
  assert.equal(second.ok, false);
});

test('차례로 고친 파일은 뒤의 것을 되돌리면 앞의 것만 남고, 앞의 것만 되돌리려 하면 뒤의 수정을 지우기 전에 묻는다', async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 차례 '));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, X);
  fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, '원본+a+b');
  const h = makeHub({}, { folder });
  h.agent('화면', ['src']);
  const { id, ids: [a, b] } = give(h, ['하나', '둘']);
  hash(h, '');
  const keep = (text) => h.hub.blobs.put(text);
  h.take(a, X); h.sleep(b, X);
  finish(h, a, { changes: [change(X, { touched: true, before: keep('원본'), after: keep('원본+a') })] });
  h.take(b, X);
  assert.equal(previewUndo(h.hub, { issueId: id, assignmentId: a }).items[0].state, 'busy');
  finish(h, b, { changes: [change(X, { touched: true, before: keep('원본+a'), after: keep('원본+a+b') })] });
  const scope = { issueId: id, assignmentId: a };
  const [item] = previewUndo(h.hub, scope, await landedUndo(h.hub, scope)).items;
  assert.deepEqual([item.state, item.by.map((owner) => owner.assignmentId), item.choices], ['stuck', [b], ['whole']]);
  for (const force of [false, true]) assert.throws(() => applyUndo(h.hub, { ...scope, force }, new Map([[X, { now: item.now, start: item.start, why: item.why }]])), /이것만 되돌릴 수 없습니다/);
  assert.throws(() => applyUndo(h.hub, scope), /다시 해 주세요/, '셈하지 않고 부르면 지우지 않는다');
  assert.equal(fs.readFileSync(file, 'utf8'), '원본+a+b');
  applyUndo(h.hub, { issueId: id, assignmentId: b });
  assert.equal(fs.readFileSync(file, 'utf8'), '원본+a');
  applyUndo(h.hub, { issueId: id, assignmentId: a });
  assert.equal(fs.readFileSync(file, 'utf8'), '원본');
});

// ── 명령 읽기 ──
test('중괄호로 묶어 적은 것도 하나씩 적은 것과 똑같이 자리를 묻고, 위험하면 확인을 받는다', () => {
  const root = path.join(os.homedir(), '없는 폴더', 'proj');
  const names = (command) => touches(command, root).files.map((file) => path.relative(root, file).replace(/\\/g, '/')).sort();
  assert.ok(risks('rm -rf .git', root).length, '하나씩 적으면 묻는다');
  const missed = [
    ...[['rm src/{a,b}.js', ['src/a.js', 'src/b.js']], ['mv src/{a,b}.js old.js', ['old.js', 'src/a.js', 'src/b.js']]].filter(([command, wanted]) => JSON.stringify(names(command)) !== JSON.stringify(wanted)).map(([command]) => command),
    ...['rm -rf .{git,next}'].filter((command) => !risks(command, root).length),
  ];
  assert.deepEqual(missed, []);
});

// Codex 의 apply_patch 는 앞에 빈칸이 든 머리줄도 받아들여 그 파일을 고친다(codex.exe 로 확인함)
test('여러 파일을 고치는 apply_patch 에서 머리줄을 들여써도 그 파일의 경로와 자리를 본다', (t) => {
  const base = fs.mkdtempSync(path.join(os.homedir(), '.pgah-patch-')); // 임시 폴더 안의 파일은 경로를 보지 않으므로 그 밖에 둔다
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const [root, run] = [path.join(base, 'repo'), path.join(base, 'run')];
  for (const dir of [path.join(root, 'src'), path.join(root, 'docs'), run]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(run, 'guard.json'), JSON.stringify({ url: 'http://127.0.0.1:9', token: 'x', root, readOnly: false, paths: ['src'], denyPaths: [], shell: 'bash', editTool: 'apply_patch', output: run, trim: 'trim.js', open: [], off: [] }));
  const ask = (tool, command) => spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'server', 'runner', 'hook.js')], { env: { ...process.env, HUB_RUN_DIR: run }, encoding: 'utf8', windowsHide: true, input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: tool, cwd: root, tool_input: { command } }) }).stdout;
  const patch = (gap) => `*** Begin Patch\n*** Add File: src/n.js\n+x\n${gap}*** Update File: docs/d.md\n@@\n-a\n+b\n*** End Patch`;
  const judge = (gap) => ask('apply_patch', patch(gap));
  assert.match(judge(''), /배정받은 경로 밖/);
  assert.match(judge(' '), /배정받은 경로 밖/);
  // Codex 는 셸로 부른 것도 돌린다. 고칠 파일을 읽을 수 있으면 똑같이 보고, 읽을 수 없으면 편집 도구로 부르게 한다
  assert.match(ask('Bash', `apply_patch <<'EOF'\n${patch('')}\nEOF`), /배정받은 경로 밖/);
  assert.match(ask('Bash', 'cat src/p.diff | apply_patch'), /apply_patch 는 셸이 아니라/);
});

// ── 앞 구조의 DB ──
test('6번 구조의 DB 를 열어도 앞의 자료는 한 글자도 바뀌지 않고, 두 번 열어도 자리가 겹쳐 생기지 않는다', (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), '허브 앞 DB ')), 'hub.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  for (let n = 0; n < 6; n += 1) { old.exec(MIGRATIONS[n]); old.prepare('INSERT INTO schema_version VALUES (?, 1)').run(n + 1); }
  old.exec('PRAGMA foreign_keys = OFF');
  const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('schema_version', 'sqlite_sequence')").all().map((item) => item.name);
  // 모든 표에 세 줄씩, 칸마다 꼴에 맞는 값을 넣는다
  for (const table of tables) {
    const columns = old.prepare(`PRAGMA table_info(${table})`).all();
    for (let n = 1; n <= 3; n += 1) {
      const row = Object.fromEntries(columns.map(({ name, type, dflt_value: basic }) => [name, name === 'paths_json' ? `["src/${n}"]` : name.endsWith('_json') ? `{"가":${n}}` : name === 'status' && basic ? basic.replaceAll("'", '') : /INT|REAL/i.test(type) ? n : `글 ${name} ${n}`]));
      if (table === 'runs') row.status = 'ended';
      if (table === 'assignments') Object.assign(row, { role: 'lead', status: ['running', 'queued', 'accepted'][n - 1], read_only: 0 });
      try { old.prepare(`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row)); } catch (error) { if (!/CHECK|UNIQUE/.test(error.message)) throw error; }
    }
  }
  const dump = (db) => Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => ({ ...row }))]));
  const before = dump(old);
  assert.ok(tables.filter((table) => before[table].length).length >= tables.length - 2, `빈 표가 많음: ${tables.filter((table) => !before[table].length)}`);
  old.close();
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  for (let turn = 0; turn < 2; turn += 1) {
    const store = new Store(file);
    assert.equal(store.version, MIGRATIONS.length);
    assert.deepEqual(store.all('SELECT assignment_id AS id, path FROM seats ORDER BY id').map((item) => [item.id, item.path]), [[1, 'src/1'], [2, 'src/2']]);
    store.close();
  }
  const now = new DatabaseSync(file);
  const after = dump(now);
  now.close();
  // 뒤에 더해진 칸은 보지 않는다
  for (const table of tables) assert.deepEqual(after[table].map((row, n) => Object.fromEntries(Object.keys(before[table][n]).map((key) => [key, row[key]]))), before[table], table);
});
