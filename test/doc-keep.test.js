// 맨 위의 두 설명 문서를 스크립트나 사용자가 바꿔 다른 배정의 글이 사라졌을 때: 되살리고, 합치고, 그대로 두고 알리는 것(keep.js 의 guardDoc, doc-seats.js).
// 앞쪽은 메모리 안의 허브와 진짜 폴더로, 끝은 진짜 서버·중계·훅으로 본다. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeHub, job, done } from './helpers.js';
import { makeLab, until } from './lab.js';
import { claim } from '../server/core/keep.js';
import { applyUndo } from '../server/core/undo.js';
import { Blobs } from '../server/store/blobs.js';

const DOCS = ['ARCHITECTURE.md', 'README.md'];
const START = '# 구조\n\n- 서버는 상태를 쥔다.\n- 화면은 보이기만 한다.\n\n## 가운데\n가운데 줄.\n\n## 끝\n마지막 줄.\n';
const FIXED = '# 스크립트가 만든 문서\n\n정해진 글.\n';

// 같은 문서를 맡은 배정 여럿. 훅이 하는 일을 진짜 파일과 시험의 시계로 흉내 낸다
function given(t, doc = 'README.md', { count = 2, start = START } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), '허브 문서 지키기 ')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const h = makeHub({}, { folder: root, blobs: new Blobs(path.join(root, '창고')) });
  h.agent('화면', ['.']);
  const ids = Array.from({ length: count }, (_, index) => {
    const { root: owner } = h.issue(`일 ${index + 1}`);
    h.card(owner, 'L1');
    h.ok(owner, 'delegate', { assignments: [job('화면', DOCS, { goal: `일 ${index + 1}` })] }); h.end(owner);
    return h.store.all("SELECT id FROM assignments WHERE role = 'lead' ORDER BY id").at(-1).id;
  });
  const file = path.join(root, doc);
  // 파일이 바뀐 시각을 시험의 시계로 바꾼다
  let at = h.hub.now();
  const real = fs.statSync;
  t.mock.method(fs, 'statSync', (name, options) => { const stat = real(name, options); if (stat && name === file) stat.ctimeMs = at; return stat; });
  const realWrite = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (name, ...rest) => { realWrite(name, ...rest); if (name === file) at = h.hub.now(); }); // 허브가 쓴 것도 새 시각이 된다
  const read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  const write = (text) => { if (text === null) fs.rmSync(file); else fs.writeFileSync(file, text); };
  write(start);
  h.advance(1000);
  const runOf = (id) => h.store.get('runs', h.live(id).run.id);
  const ask = (id, more = {}) => claim(h.hub, runOf(id), { files: [doc], who: 'main', seen: {}, edit: true, ...more });
  let calls = 0;
  const it = {
    h, ids, file, doc, read, write, runOf, ask,
    // 편집 도구로 고친다
    edit(id, from, to) {
      const got = ask(id); assert.ok(got.ok, got.reason);
      const text = read(); assert.equal(text.split(from).length, 2, `한 번만 있어야 함: ${from}`);
      write(text.replace(from, () => to)); ask(id, { done: true }); h.advance(1000);
      return got;
    },
    begin(id, effect = 'any') { const callId = `w${calls += 1}`; h.track(id, 'start', { callId, effect }); h.advance(1000); return callId; },
    // 명령이 끝난 뒤의 훅: 적어 둔 내용과 달라진 문서를 알린다
    finish(id, callId) {
      h.advance(1000);
      const { held } = h.track(id, 'end', { callId });
      const kept = held.find((item) => item.path === doc);
      const hash = read() === null ? null : h.hub.blobs.put(fs.readFileSync(file));
      const answer = h.track(id, 'found', { callId, found: kept && kept.hash !== hash ? [{ path: doc, hash, at: hash === null ? null : at }] : [] });
      h.advance(1000);
      return answer;
    },
    // 문서를 이렇게 바꾸는 명령 하나
    script(id, change, effect) { const call = it.begin(id, effect); write(typeof change === 'function' ? change(read()) : change); return it.finish(id, call); },
    hear(id) { const call = it.begin(id, 'check'); return it.finish(id, call).notes; },
    copy: (answer) => answer.copies.map((item) => ({ to: item.to, text: h.hub.blobs.read(item.hash).toString() })),
    chat: () => h.store.all("SELECT text FROM messages WHERE json_extract(meta_json, '$.kind') = 'restored' ORDER BY id").map((row) => row.text),
    held: () => h.store.all('SELECT path FROM seats WHERE released_at IS NULL').map((row) => row.path),
    diff: (before, touched = false) => ({ path: doc, before: h.hub.blobs.put(Buffer.from(before)), after: read() === null ? null : h.hub.blobs.put(fs.readFileSync(file)), touched, at }),
    close(id, changes) { h.ok(id, 'report', done('끝')); h.end(id, { changes }); },
    // 이 배정의 기록이 더한 줄과 뺀 줄
    delta(id) {
      return h.store.all('SELECT * FROM snapshots WHERE assignment_id = ? AND undo_id IS NULL ORDER BY id', id).map((row) => {
        const [a, b] = [row.before_hash, row.after_hash].map((hash) => (hash === null ? '' : h.hub.blobs.read(hash).toString()).split('\n'));
        return { plus: b.filter((line) => !a.includes(line)), minus: a.filter((line) => !b.includes(line)) };
      });
    },
  };
  return it;
}

for (const doc of DOCS) test(`옆 배정의 명령이 ${doc} 를 정해진 글로 덮으면 덮기 전 내용으로 되돌리고 양쪽과 대화에 알린다`, (t) => {
  const it = given(t, doc);
  const { h, ids: [a, b] } = it;
  it.edit(a, '## 끝', '- 가의 글\n\n## 끝');
  const kept = it.read();
  const answer = it.script(b, FIXED);
  assert.equal(it.read(), kept);
  assert.match(answer.notes, new RegExp(`덮어[^]*${doc.replace('.', '\\.')}: #${a} 화면 이 쓴 글[^]*편집 도구`));
  assert.deepEqual(it.copy(answer), [{ to: b, text: FIXED }], '명령이 쓴 내용은 따로 남는다');
  assert.match(it.hear(a), new RegExp(`되살렸습니다[^]*#${b} 화면`));
  assert.equal(it.chat().length, 1);
  assert.match(it.chat()[0], /사라져[^]*data\/outputs/);
  assert.deepEqual(it.held(), [], '문서의 자리는 아무도 쥐지 않는다');
  assert.equal(h.store.one('SELECT count(*) AS n FROM seat_waits').n, 0, '기다리는 줄도 생기지 않는다');
  // 되살린 뒤의 기록: 가의 글은 가의 것이고, 나는 바꾼 것이 없다
  for (const id of [a, b]) it.close(id, [it.diff(START, id === a)]);
  assert.deepEqual([it.delta(a), it.delta(b)], [[{ plus: ['- 가의 글'], minus: [] }], []]);
  applyUndo(h.hub, { issueId: h.get(a).issue_id });
  assert.equal(it.read(), START);
});

test('덧붙이기만 한 명령은 그대로 두고 그 배정의 변경으로 적는다', (t) => {
  for (const add of [(text) => `${text}스크립트의 줄\n`, (text) => text.replace('- 가의 글\n', '- 가의 글\n- 스크립트의 줄\n'), (text) => text.replace('가운데 줄.', '스크립트가 고친 줄.')]) {
    const it = given(t);
    const { h, ids: [a, b] } = it;
    it.edit(a, '## 끝', '- 가의 글\n\n## 끝');
    const wanted = add(it.read());
    const answer = it.script(b, add);
    assert.equal(it.read(), wanted);
    assert.deepEqual([answer.notes, answer.copies, it.chat(), it.hear(a)], ['', [], [], '']);
    for (const id of [a, b]) it.close(id, [it.diff(START, id === a)]);
    assert.deepEqual(it.delta(a), [{ plus: ['- 가의 글'], minus: [] }]);
    assert.equal(it.delta(b)[0].plus.length, 1);
    applyUndo(h.hub, { issueId: h.get(a).issue_id });
    // 가가 함께 넣은 빈 줄도 빠진다
    const lines = (text) => text.split('\n').filter(Boolean);
    assert.deepEqual(lines(it.read()), lines(wanted).filter((line) => line !== '- 가의 글'));
  }
});

test('명령이 앞 내용에서 새 글을 더해 덮었으면 사라진 글을 되살리고 새 글도 남긴다', (t) => {
  const line = '- 스크립트의 줄\n';
  // [가가 고칠 곳, 고친 글]. 명령은 가의 글이 없던 문서에 한 줄을 더해 통째로 쓴다
  for (const [from, to] of [['## 끝', '- 가의 글\n\n## 끝'], ['가운데 줄.', '가가 고친 줄.'], ['- 화면은 보이기만 한다.\n', '- 화면은 보이기만 한다.\n- 가의 글\n']]) for (const early of [true, false]) {
    const it = given(t);
    const { h, ids: [a, b] } = it;
    if (early) it.edit(a, from, to); // 명령이 시작하기 전에 고쳤다. 아니면 명령이 도는 동안 고친다
    const call = it.begin(b);
    if (!early) it.edit(a, from, to);
    const kept = it.read();
    it.write(START.replace('- 화면은 보이기만 한다.\n', `- 화면은 보이기만 한다.\n${line}`));
    const answer = it.finish(b, call);
    assert.deepEqual(it.read().split('\n').filter((item) => item !== line.trim()).join('\n'), kept);
    assert.ok(it.read().includes(line));
    assert.match(answer.notes, /사라진 글만 되살리고/);
    assert.match(it.hear(a), /되살렸습니다/);
    // 되살린 내용과 기록이 맞아, 하나만 되돌려도 다른 쪽이 남는다
    for (const id of [b, a]) it.close(id, [it.diff(START, id === a)]);
    assert.deepEqual(it.delta(b), [{ plus: [line.trim()], minus: [] }]);
    applyUndo(h.hub, { issueId: h.get(b).issue_id });
    assert.equal(it.read(), kept);
    applyUndo(h.hub, { issueId: h.get(a).issue_id });
    assert.equal(it.read(), START);
  }
});

test('새 글과 함께 다른 글까지 지웠으면 섞지 않고 덮기 전으로 되돌린다', (t) => {
  const it = given(t);
  const { ids: [a, b] } = it;
  it.edit(a, '## 끝', '- 가의 글\n\n## 끝');
  const kept = it.read();
  // 커밋된 옛 문서로 돌리는 명령처럼, 가의 글이 아닌 것도 없앤다
  const answer = it.script(b, START.replace('가운데 줄.\n', '').replace('마지막 줄.', '새 줄.\n마지막 줄.'));
  assert.equal(it.read(), kept);
  assert.equal(it.copy(answer).length, 1);
});

test('지우거나, 다른 글자로 쓰거나, 지운 글을 되돌려 놓아도 알아챈다', (t) => {
  for (const change of [null, (text) => text.replace('가의', '다른'), (text) => text.replace('- 화면은', '- 서버는 상태를 쥔다.\n- 화면은')]) {
    const it = given(t);
    const { ids: [a, b] } = it;
    it.edit(a, '- 서버는 상태를 쥔다.\n', '');
    it.edit(a, '## 끝', '- 가의 글\n\n## 끝');
    const kept = it.read();
    it.script(b, change);
    assert.equal(it.read(), kept, String(change));
  }
  const it = given(t);
  it.edit(it.ids[0], '## 끝', '- 가의 글\n\n## 끝');
  const kept = it.read();
  const call = it.begin(it.ids[1]);
  fs.writeFileSync(it.file, Buffer.from(FIXED, 'utf16le'));
  it.finish(it.ids[1], call);
  assert.equal(it.read(), kept, 'UTF-16 으로 덮은 것');
});

test('사용자가 직접 고친 것은 되돌리지 않고 앞 내용을 남겨 알린다', (t) => {
  const it = given(t);
  const { ids: [a, b] } = it;
  it.edit(a, '## 끝', '- 가의 글\n\n## 끝');
  const kept = it.read();
  it.write(START); // 그때 아무 명령도 돌지 않았다
  it.h.advance(5000);
  const call = it.begin(b);
  const answer = it.finish(b, call);
  assert.equal(it.read(), START);
  assert.deepEqual([answer.notes, it.copy(answer), it.chat()], ['', [{ to: a, text: kept }], []]);
  assert.match(it.hear(a), /사용자가 직접 고친 것일 수 있/);
  assert.equal(it.hear(a), '', '한 번만 알린다');
  // 남의 글을 건드리지 않았으면 알리지 않는다
  it.edit(a, '## 끝', '- 가의 새 글\n\n## 끝');
  it.write(it.read().replace('마지막 줄.', '사용자의 줄.'));
  it.h.advance(5000);
  assert.deepEqual([it.hear(b), it.hear(a)], ['', '']);
  // 사용자가 고친 뒤에 명령이 덮으면 사용자가 고친 것까지 되살린다
  const users = it.read();
  it.script(b, FIXED);
  assert.equal(it.read(), users);
});

test('글을 쓴 배정도 그때 스크립트를 돌렸거나 옆이 시험만 돌렸으면 그대로 두고 앞 내용을 남긴다', (t) => {
  for (const both of [true, false]) {
    const it = given(t);
    const { h, ids: [a, b] } = it;
    it.edit(a, '## 끝', '- 가의 글\n\n## 끝');
    const kept = it.read();
    if (both) it.begin(a);
    const answer = it.script(b, START, both ? 'any' : 'check');
    assert.equal(it.read(), START);
    assert.match(answer.notes, /누가 바꿨는지 알 수 없어/);
    assert.deepEqual(it.copy(answer), [{ to: a, text: kept }]);
    h.refused(a, 'report', done('끝'), /누가 바꿨는지 알 수 없어/); // 듣지 못한 채 보고하려 하면 한 번 되묻는다
    h.ok(a, 'report', done('끝'));
  }
});

test('명령을 돌린 배정이 제가 쓴 글을 바꾸는 것은 막지 않는다', (t) => {
  const it = given(t);
  const { ids: [a, b] } = it;
  it.edit(a, '## 끝', '- 가의 글\n\n## 끝');
  it.edit(b, '가운데 줄.', '나의 줄.');
  const answer = it.script(b, (text) => text.replace('나의 줄.', '스크립트로 고친 나의 줄.'));
  assert.ok(it.read().includes('스크립트로 고친 나의 줄.') && it.read().includes('- 가의 글'));
  assert.deepEqual([answer.notes, it.hear(a)], ['', '']);
});

test('글을 쓴 배정이 끝났어도, 명령이 도는 동안 쓴 글은 되살리고 그 앞의 글이면 앞 내용을 남겨 알린다', (t) => {
  for (const during of [true, false]) {
    const it = given(t);
    const { h, ids: [a, b] } = it;
    const work = () => { it.edit(a, '## 끝', '- 가의 글\n\n## 끝'); h.ok(a, 'report', done('끝')); h.end(a, { changes: [it.diff(START, true)] }); };
    if (!during) work();
    const call = it.begin(b);
    if (during) work();
    const kept = it.read();
    it.write(FIXED);
    const answer = it.finish(b, call);
    assert.equal(it.read(), during ? kept : FIXED);
    assert.match(answer.notes, during ? /편집 도구/ : /끝낸/);
    assert.deepEqual(it.copy(answer), [{ to: b, text: during ? FIXED : kept }]);
    assert.equal(it.chat().length, 1);
  }
});

test('아직 도는 명령이 덮은 문서를 옆이 고치려 하면, 먼저 되살린 뒤에 고치게 한다', (t) => {
  const it = given(t, 'README.md', { count: 3 });
  const { ids: [a, b, c] } = it;
  it.edit(a, '## 끝', '- 가의 글\n\n## 끝');
  const call = it.begin(b);
  it.write(FIXED); it.h.advance(1000);
  const got = it.edit(c, '- 가의 글\n', '- 가의 글\n- 다의 글\n');
  assert.deepEqual(got.copies.map((item) => item.to), [b]);
  const kept = it.read();
  it.write(FIXED); // 명령이 또 덮는다
  it.finish(b, call);
  assert.equal(it.read(), kept);
  assert.ok(kept.includes('- 가의 글\n- 다의 글\n'));
});

test('덮인 순간에 끝난 실행도 되살린 내용으로 적는다', (t) => {
  const it = given(t, 'README.md', { count: 3 });
  const { h, ids: [a, b, c] } = it;
  it.edit(a, '## 끝', '- 가의 글\n\n## 끝');
  const call = it.begin(b);
  it.write(FIXED);
  const seen = it.diff(START); // 다가 끝나며 견준 것에는 덮인 내용이 보인다
  it.finish(b, call);
  it.close(c, [seen]);
  it.close(b, [seen]);
  it.close(a, [it.diff(START, true)]);
  assert.deepEqual([a, b, c].map(it.delta), [[{ plus: ['- 가의 글'], minus: [] }], [], []]);
});

test('명령이 도는 도중에 멈춘 배정이 덮은 것은 실행이 끝날 때 서버가 되살린다', (t) => {
  const it = given(t);
  const { h, ids: [a, b] } = it;
  const data = path.join(path.dirname(it.file), '자료');
  Object.assign(h.runner, { dir: (id) => path.join(data, 'runs', String(id)), outputDir: (id) => path.join(data, 'outputs', String(id)) });
  it.edit(a, '## 끝', '- 가의 글\n\n## 끝');
  const kept = it.read();
  it.begin(b);
  it.write(FIXED); h.advance(1000);
  h.end(b, { changes: [it.diff(START)], outcome: { error: { message: '끊김' } } }); // 명령이 끝난 뒤의 훅이 없다
  assert.equal(it.read(), kept);
  const [name] = fs.readdirSync(path.join(data, 'outputs', String(b)));
  assert.equal(fs.readFileSync(path.join(data, 'outputs', String(b), name), 'utf8'), FIXED);
  assert.deepEqual(it.delta(b), []);
  assert.match(it.hear(a), /되살렸습니다/);
  it.close(a, [it.diff(START, true)]);
  assert.deepEqual(it.delta(a), [{ plus: ['- 가의 글'], minus: [] }]);
});

test('같은 글을 여러 번 덮어도 매번 되살리고, CRLF 문서의 줄바꿈도 지킨다', (t) => {
  const start = START.replaceAll('\n', '\r\n');
  const it = given(t, 'README.md', { start });
  const { ids: [a, b] } = it;
  it.edit(a, '## 끝', '- 가의 글\r\n\r\n## 끝');
  const kept = it.read();
  for (let n = 0; n < 3; n += 1) { it.script(b, start); assert.equal(it.read(), kept); }
  it.script(b, start.replace('- 화면은', '- 새 줄\r\n- 화면은'));
  assert.equal(it.read(), kept.replace('- 화면은', '- 새 줄\r\n- 화면은'));
});

test('아무렇게나 섞어 고치고 옛 내용으로 덮어도 남의 글은 하나도 사라지거나 겹치지 않는다', (t) => {
  for (let seed = 1; seed <= 25; seed += 1) {
    let state = seed * 7919;
    const pick = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 65536) % n; };
    const it = given(t, 'README.md', { count: 3 });
    const { ids: [a, b, c] } = it;
    const old = [START];
    const marks = [];
    const marksIn = (text) => text.match(/글\d+호/g) ?? [];
    for (let n = 0; n < 10; n += 1) {
      const mark = `글${n}호`;
      const lines = (pick(3) ? it.read() : old[pick(old.length)]).split('\n');
      const at = 1 + pick(lines.length - 2);
      if (pick(3) === 0) {
        // 다의 스크립트: 지금이나 옛 내용에 한 줄을 더해 통째로 쓴다
        lines.splice(at, 0, `- 스크립트 ${n}`);
        it.script(c, lines.join('\n'));
      } else {
        const now = it.read().split('\n');
        const place = 1 + pick(now.length - 2);
        if (pick(2)) now.splice(place, 0, `- ${mark} 새 줄.`); else now[place] += ` ${mark} 덧붙임.`;
        const id = pick(2) ? a : b;
        assert.ok(it.ask(id).ok); it.write(now.join('\n')); it.ask(id, { done: true }); it.h.advance(1000);
        marks.push(mark);
      }
      assert.deepEqual(marksIn(it.read()).sort(), marks.toSorted(), `${seed}의 ${n}`);
      for (const line of START.split('\n').filter(Boolean)) assert.ok(it.read().includes(line), `${seed}의 ${n}: ${line}`);
      old.push(it.read());
    }
  }
});

// ── 진짜 서버와 훅 ── 검증자가 알려 준 방법 그대로. CLI 만 대본이다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const has = (name) => fs.existsSync(path.join(base, name));
const put = (name, text = '') => fs.writeFileSync(path.join(base, name), text);
const DOCS = ['ARCHITECTURE.md', 'README.md'];
export async function owner(api) {
  for (const [, id] of api.prompt.matchAll(/\\[보고 #(\\d+) /g)) await api.tool('accept', { id: Number(id) });
  if (/\\[사용자 · M\\d+\\]/.test(api.prompt)) {
    await api.tool('save_issue', { title: '문서', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    await api.tool('delegate', { assignments: ['가', '나'].map((name) => ({ to: '화면', goal: '일 ' + name, rules: ['R1'], paths: DOCS, readOnly: false, checks: [] })) });
    return;
  }
  if ((await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' })).isError) api.say('기다립니다');
}
export async function lead(api) {
  const name = /목표: 일 ([^\\n]+)/.exec(api.prompt)[1];
  const wait = async (file) => { while (!has(file)) await api.sleep(20); };
  if (name === '가') {
    for (const doc of DOCS) await api.edit(doc, fs.readFileSync(doc, 'utf8') + '가의 글\\n');
    put('held'); await wait('done');
  } else {
    await wait('go');
    const { text } = await api.shell('node "' + path.join(base, 'make.mjs').replace(/\\\\/g, '/') + '"');
    put('ran.txt', JSON.stringify({ text, docs: DOCS.map((doc) => fs.readFileSync(doc, 'utf8')) }));
    put('done');
  }
  const args = { result: 'done', summary: name, changedFiles: name === '가' ? DOCS : [], checks: [], unverified: [] };
  if ((await api.tool('report', args)).isError) await api.tool('report', args);
}`;
for (const on of [true, false]) test(`진짜 훅으로 돌려도 스크립트가 덮은 두 문서에서 옆의 글이 돌아온다 (허브 ${on ? '켜짐' : '꺼짐'})`, { timeout: 180_000 }, async (t) => {
  const lab = await makeLab(t, { script: SCRIPT, env: { NODE_TEST_CONTEXT: undefined }, files: { 'README.md': '처음\n', 'ARCHITECTURE.md': '처음\n' } });
  await lab.setup();
  const at = (name) => path.join(lab.base, name);
  // 하나는 새 글로 덮고, 하나는 커밋된 처음 내용으로 돌려 놓는다
  fs.writeFileSync(at('make.mjs'), "import fs from 'node:fs';\nfs.writeFileSync('README.md', '스크립트가 만든 글\\n');\nfs.writeFileSync('ARCHITECTURE.md', '처음\\n');\n");
  const id = await lab.ask('문서');
  await until(() => fs.existsSync(at('held')), '가 가 고침', 60_000);
  if (!on) await lab.down();
  fs.writeFileSync(at('go'), '');
  await until(() => fs.existsSync(at('done')), '나 가 돌림', 60_000);
  if (!on) await lab.up();
  const { text, docs } = JSON.parse(fs.readFileSync(at('ran.txt'), 'utf8'));
  assert.deepEqual(docs, ['처음\n가의 글\n', '처음\n가의 글\n']);
  const [, saved] = /README\.md: #\d+ 화면 이 쓴 글.* 네 명령이 쓴 내용은 (.+README\.md)/.exec(text);
  assert.equal(fs.readFileSync(saved, 'utf8'), '스크립트가 만든 글\n');
  await lab.waitFor(id, '오너', 'reported', 90_000);
  assert.deepEqual(lab.db('SELECT s.path, substr(a.goal, 3) AS name FROM snapshots s JOIN assignments a ON a.id = s.assignment_id ORDER BY s.path').map((row) => [row.path, row.name]), [['ARCHITECTURE.md', '가'], ['README.md', '가']]);
  assert.equal((await lab.view(id)).messages.filter((item) => /사라져/.test(item.text)).length, 2, '사용자도 안다');
});
