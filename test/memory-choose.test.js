// 기억을 고르기: 까닭과 함께 제안, 문장을 고쳐서 기억하기, 정리안을 묶음마다 고르기, 오너 명단에서 빠진 규칙 알리기, 조사 배정의 기억 고르기.
// 코드가 있는 임시 폴더와 메모리의 담당 파일로 본다. 진짜 data/ 는 쓰지 않는다
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { uiRoutes } from '../server/api/ui.js';
import { pendingMemories, profileOf } from '../server/core/memory.js';
import { pendingTidies } from '../server/core/tidy.js';
import { issueView } from '../server/core/view.js';
import { addItem, parseProfile } from '../server/files/profiles.js';
import { toolsForRole } from '../server/mcp/schemas.js';
import { Store } from '../server/store/db.js';
import { MIGRATIONS } from '../server/store/schema.js';
import { done, job, later, makeHub } from './helpers.js';

function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 기억 고르기 '));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  for (const [name, text] of [['src/cart.js', 'export const cartTotal = () => 0;\n'], ['src/coupon.js', 'export const useCoupons = () => [];\n'], ['docs/a.md', '# 글\n']]) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
  const h = makeHub({}, { folder });
  h.agent('화면', ['src']);
  const agent = (name = '화면') => h.store.one('SELECT * FROM agents WHERE name = ?', name);
  const fileOf = (name) => profileOf(h.hub, agent(name)).file;
  const routes = uiRoutes(h.hub, null);
  return {
    h, agent,
    read: (name) => h.profiles.read(fileOf(name)),
    write: (text, name) => h.profiles.write(fileOf(name), text),
    add(kind, text, where = [], name = '화면') { h.profiles.write(fileOf(name), addItem(h.profiles.read(fileOf(name)), kind, { text, where })); },
    texts: () => { const { rule: rules, fact: facts } = parseProfile(h.profiles.read(fileOf())); return [...rules, ...facts].map((item) => item.text); },
    // 화면이 부르는 주소 그대로
    post(url, body) { const route = routes.find((item) => item.method === 'POST' && item.pattern.test(url)); return route.handle({ params: route.pattern.exec(url).slice(1), body }); },
    view: (id) => issueView(h.hub, id),
  };
}
// 담당이 items 를 제안하고 오너가 결과를 보고한 문제 하나
function finish(h, items) {
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'])] });
  h.end(root);
  const lead = h.child(root, '화면');
  h.ok(lead, 'suggest_memory', { items });
  h.ok(lead, 'report', done());
  h.end(lead);
  h.ok(root, 'accept', { id: lead });
  h.ok(root, 'report', { result: 'done', summary: '끝났습니다' });
  h.end(root);
  return id;
}
const rule = (text, why) => ({ kind: 'rule', text, ...(why && { why }) });
const fact = (text, ...where) => ({ kind: 'fact', text, where });
const words = (changes) => changes.map(({ removed, added }) => [removed.map((item) => item.text), added.map((item) => item.text)]);

// ── 까닭 ──
test('제안에 까닭을 적게 하고, 까닭 없이 온 것도 받아 비워 두며, 담당 파일에는 적지 않는다', (t) => {
  const { h, view, post, read } = setup(t);
  const { inputSchema } = toolsForRole('lead').find((tool) => tool.name === 'suggest_memory');
  const { items } = JSON.parse(JSON.stringify(inputSchema)).properties.items;
  assert.deepEqual(items.required, ['kind', 'text', 'why'], '모델에게는 필수로 보인다');
  assert.deepEqual(Object.keys(items).sort(), ['additionalProperties', 'properties', 'required', 'type'], '표준에 없는 칸은 나가지 않는다');
  const id = finish(h, [rule('금액은 버림한다', ' 모르면 금액이\n1원씩 어긋납니다 '), rule('까닭 없는 것'), { ...rule('비운 것'), why: null }]);
  assert.deepEqual(view(id).memories.map(({ text, why }) => [text, why]), [['금액은 버림한다', '모르면 금액이 1원씩 어긋납니다'], ['까닭 없는 것', null], ['비운 것', null]]);
  post(`/api/issues/${id}/memories`, { save: view(id).memories.map((item) => item.id), drop: [] });
  assert.match(read(), /## 지켜야 할 규칙\n- 금액은 버림한다\n- 까닭 없는 것\n- 비운 것\n/);
  assert.ok(!read().includes('어긋납니다'));
});

test('다른 필수 칸이 빠졌거나 까닭이 너무 길면 거부한다', (t) => {
  const { h } = setup(t);
  const { root } = h.issue();
  h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  const lead = h.child(root, '화면');
  h.refused(lead, 'suggest_memory', { items: [{ kind: 'rule', why: '까닭' }] }, /text: 꼭 필요합니다/);
  h.refused(lead, 'suggest_memory', { items: [rule('글', '가'.repeat(201))] }, /why: 201자입니다/);
});

test('까닭 칸이 없던 DB 를 열어도 앞의 제안이 그대로 있다', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 옛 기억 '));
  const file = path.join(base, 'hub.db');
  const added = MIGRATIONS.findIndex((sql) => sql.includes('ALTER TABLE memories ADD COLUMN why'));
  const old = new DatabaseSync(file);
  old.exec('PRAGMA foreign_keys = OFF; CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  for (let n = 0; n < added; n += 1) { old.exec(MIGRATIONS[n]); old.prepare('INSERT INTO schema_version VALUES (?, 1)').run(n + 1); }
  old.exec("INSERT INTO memories (agent_id, issue_id, assignment_id, kind, text, created_at) VALUES (1, 1, 1, 'rule', '옛 제안', 1)");
  old.close();
  const store = new Store(file);
  t.after(() => { store.close(); fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const { text, status, why } = store.get('memories', 1);
  assert.deepEqual([store.version, text, status, why], [MIGRATIONS.length, '옛 제안', 'pending', null]);
});

// ── 고쳐서 기억하기 ──
test('고친 문장이 파일과 DB 에 남고, 고치지 않은 것은 제안 그대로 남는다', (t) => {
  const { h, view, post, read } = setup(t);
  const id = finish(h, [fact('합계는 cartTotal 이 계산한다', 'src/cart.js: cartTotal'), rule('그대로 둘 것'), rule('버릴 것')]);
  const [a, b, c] = view(id).memories.map((item) => item.id);
  assert.deepEqual(post(`/api/issues/${id}/memories`, { save: [a, b], drop: [c], edits: { [a]: '  합계는   한 곳에서만 계산한다 ' } }), { saved: 2 });
  assert.match(read(), /- 그대로 둘 것\n[\s\S]*- 합계는 한 곳에서만 계산한다\n  \(src\/cart\.js: cartTotal\)/);
  assert.ok(!read().includes('이 계산한다') && !read().includes('버릴 것'));
  assert.deepEqual(h.store.all('SELECT text, status FROM memories ORDER BY id').map((item) => [item.text, item.status]), [['합계는 한 곳에서만 계산한다', 'saved'], ['그대로 둘 것', 'saved'], ['버릴 것', 'dropped']]);
});

test('잘못 고친 문장은 까닭과 함께 거부하고, 함께 고른 것까지 아무것도 바꾸지 않는다', (t) => {
  const { h, view, post, read } = setup(t);
  const id = finish(h, [rule('하나'), rule('둘')]);
  const [a, b] = view(id).memories.map((item) => item.id);
  const before = read();
  const refuse = (body, pattern) => {
    assert.throws(() => post(`/api/issues/${id}/memories`, body), pattern);
    assert.equal(read(), before);
    assert.deepEqual(pendingMemories(h.hub, id).map((item) => item.text), ['하나', '둘']);
  };
  for (const [text, pattern] of [['', /비어/], ['  ', /비어/], [7, /비어/], [null, /비어/], ['두\n줄', /한 줄/], ['가'.repeat(201), /201자/], ['src/cart.js:12 를 본다', /줄 번호/], ['12번째 줄에 있다', /줄 번호/]]) refuse({ save: [a, b], drop: [], edits: { [b]: text } }, pattern);
  refuse({ save: [a], drop: [b], edits: { [b]: '버릴 것을 고침' } }, /고른 것만/);
  refuse({ save: [a], drop: [], edits: { 999: '없는 것' } }, /고른 것만/);
  for (const edits of [null, ['글'], '글']) refuse({ save: [a], drop: [], edits }, /묶음/);
  post(`/api/issues/${id}/memories`, { save: [a], drop: [], edits: { [a]: '😀'.repeat(200) } });
  assert.ok(read().includes('😀'.repeat(200)), '200자까지는 된다');
});

test('고친 글이 이미 있는 기억이나 함께 저장하는 기억과 같아지면 겹쳐 적지 않는다', (t) => {
  const { h, view, post, add, texts } = setup(t);
  add('rule', '금액은 버림한다');
  const id = finish(h, [rule('금액은 내림한다'), rule('제목은 짧게 쓴다'), rule('제목을 줄여 쓴다')]);
  const [a, b, c] = view(id).memories.map((item) => item.id);
  post(`/api/issues/${id}/memories`, { save: [a, b, c], drop: [], edits: { [a]: '금액은 버림한다.', [b]: '제목을 줄여 쓴다' } });
  assert.deepEqual(texts(), ['금액은 버림한다', '제목을 줄여 쓴다']);
  assert.deepEqual(view(id).memories, []);
});

test('파일에 쓰지 못하면 고친 문장도 저장되지 않고 제안이 그대로 남는다', (t) => {
  const { h, view, post, read } = setup(t);
  const id = finish(h, [rule('하나')]);
  const [{ id: a }] = view(id).memories;
  const before = read();
  const { writeAll } = h.profiles;
  h.profiles.writeAll = () => { throw new Error('잠김'); };
  assert.throws(() => post(`/api/issues/${id}/memories`, { save: [a], drop: [], edits: { [a]: '고침' } }), /아무것도 바꾸지 않았습니다/);
  h.profiles.writeAll = writeAll;
  assert.equal(read(), before);
  assert.deepEqual(view(id).memories.map((item) => item.text), ['하나']);
});

// ── 정리안의 묶음 ──
const ITEMS = [['rule', '금액은 버림한다'], ['rule', '금액은 원 아래를 버린다'], ['fact', '합계는 cartTotal 이 센다', 'src/cart.js: cartTotal'], ['fact', '총합은 cartTotal 이 센다', 'src/cart.js: cartTotal'], ['fact', '낡은 것', 'src/gone.js'], ['fact', '안 바뀌는 것', 'docs/a.md']];
// 정리하는 AI 의 답까지 받아 카드가 뜬 문제. reply 는 (글 → 보낸 목록의 id)를 받아 답을 만든다
async function tidied(t, reply, items = ITEMS) {
  const room = setup(t);
  const { h, add, view, post } = room;
  for (const [kind, text, ...where] of items) add(kind, text, where);
  h.runner.once = async (name, { prompt, system }) => {
    h.runner.asked.push({ name, prompt, system });
    const ids = Object.fromEntries(prompt.split('\n').filter((line) => line.startsWith('{')).map((line) => { const item = JSON.parse(line); return [item.text, item.id]; }));
    return { text: JSON.stringify(reply((...names) => names.map((name) => ids[name] ?? '없는번호'))), cost: 0 };
  };
  let id;
  for (const n of [1, 2, 3]) { id = finish(h, [rule(`저장 ${n}`)]); post(`/api/issues/${id}/memories`, { save: view(id).memories.map((item) => item.id), drop: [] }); }
  await later(); await later();
  const [tidy] = view(id).tidies;
  assert.ok(tidy, '정리안이 있어야 한다');
  return { ...room, id, tidy };
}
const saved = (from) => [1, 2, 3].map((n) => ({ from: from(`저장 ${n}`), text: `저장 ${n}`, where: [] }));
const linked = (from) => ({
  rule: [{ from: from('금액은 버림한다', '금액은 원 아래를 버린다'), text: '금액은 원 아래를 모두 버린다', where: [] }, ...saved(from)],
  fact: [{ from: from('합계는 cartTotal 이 센다', '총합은 cartTotal 이 센다'), text: '합계와 총합은 cartTotal 이 센다', where: ['src/cart.js: cartTotal'] }, { from: from('안 바뀌는 것'), text: '안 바뀌는 것', where: ['docs/a.md'] }],
});
const MONEY = [['금액은 버림한다', '금액은 원 아래를 버린다'], ['금액은 원 아래를 모두 버린다']];
const TOTAL = [['합계는 cartTotal 이 센다', '총합은 cartTotal 이 센다'], ['합계와 총합은 cartTotal 이 센다']];

test('합친 것은 빼는 줄과 더하는 줄이 한 묶음이고, 고른 묶음만 정리하며 고르지 않은 기억은 그대로 남는다', async (t) => {
  const { h, id, tidy, post, view, texts, read } = await tidied(t, linked);
  assert.match(h.runner.asked[0].system, /from/);
  assert.deepEqual(words(tidy.changes), [MONEY, TOTAL, [['낡은 것'], []]]);
  assert.deepEqual([tidy.before, tidy.after, tidy.removed.length, tidy.added.length, tidy.by], [9, 6, 5, 2, '화면 담당']);
  assert.deepEqual(tidy.changes[2].removed, [{ kind: 'fact', text: '낡은 것', where: ['src/gone.js'] }]);
  const before = read();
  for (const [changes, pattern] of [[[], /하나 이상/], [null, /하나 이상/], ['0', /하나 이상/], [[3], /없는 번호/], [[0, -1], /없는 번호/], [['0'], /없는 번호/], [[0.5], /없는 번호/]]) assert.throws(() => post(`/api/tidies/${tidy.id}`, { approve: true, changes }), pattern);
  assert.equal(read(), before, '거부하면 그대로다');
  assert.equal(view(id).tidies.length, 1);
  post(`/api/tidies/${tidy.id}`, { approve: true, changes: [2, 0, 0] });
  assert.deepEqual(texts(), ['저장 1', '저장 2', '저장 3', '금액은 원 아래를 모두 버린다', '합계는 cartTotal 이 센다', '총합은 cartTotal 이 센다', '안 바뀌는 것']);
  assert.deepEqual(view(id).tidies, []);
});

test('묶음을 적지 않고 승인하면 전부 정리하고, 그대로 두면 아무것도 바뀌지 않는다', async (t) => {
  const all = await tidied(t, linked);
  all.post(`/api/tidies/${all.tidy.id}`, { approve: true });
  assert.deepEqual(all.texts(), ['저장 1', '저장 2', '저장 3', '금액은 원 아래를 모두 버린다', '안 바뀌는 것', '합계와 총합은 cartTotal 이 센다']);
  const none = await tidied(t, linked);
  const before = none.read();
  none.post(`/api/tidies/${none.tidy.id}`, { approve: false, changes: [0] });
  assert.equal(none.read(), before);
});

test('어디서 나왔는지 모르는 더하는 줄이 있으면 이어지지 않은 것을 모두 한 묶음으로 둔다', async (t) => {
  for (const from of [undefined, [], 'id', ['없는번호']]) {
    const { tidy } = await tidied(t, (pick) => { const answer = linked(pick); answer.rule[0].from = from; return answer; });
    assert.deepEqual(words(tidy.changes), [[[...MONEY[0], '낡은 것'], MONEY[1]], TOTAL], JSON.stringify(from));
  }
  const { tidy, post, texts } = await tidied(t, (pick) => { const answer = linked(pick); answer.rule[0].from = [...pick('금액은 버림한다'), '없는번호']; return answer; });
  assert.deepEqual(words(tidy.changes)[0], [[...MONEY[0], '낡은 것'], MONEY[1]], '일부만 알면 모르는 것으로 본다');
  post(`/api/tidies/${tidy.id}`, { approve: true, changes: [1] });
  assert.ok(MONEY[0].every((text) => texts().includes(text)) && !texts().includes(MONEY[1][0]));
});

test('묶음이 없는 옛 정리안도 골라서 정리하고, 더하는 줄이 없으면 하나씩 고른다', async (t) => {
  const { h, id, tidy, post, view, texts } = await tidied(t, linked);
  const put = (body) => h.store.update('tidies', tidy.id, { body });
  const { removed, added, before, after } = pendingTidies(h.hub, id)[0].body;
  put({ removed, added, before, after });
  assert.deepEqual(view(id).tidies[0].changes, [{ removed, added }]);
  put({ removed, added: [], before, after: 4 });
  assert.deepEqual(words(view(id).tidies[0].changes), removed.map((item) => [[item.text], []]));
  post(`/api/tidies/${tidy.id}`, { approve: true, changes: [4] });
  assert.ok(!texts().includes('낡은 것') && texts().length === 8);
});

test('한 항목을 둘로 나누거나 두 줄이 같은 항목에서 나왔으면 하나로 잇는다', async (t) => {
  const { tidy } = await tidied(t, (from) => ({
    rule: saved(from),
    fact: [{ from: from('금액은 버림한다', '금액은 원 아래를 버린다'), text: '나온 것 하나', where: [] }, { from: from('금액은 버림한다', '낡은 것'), text: '나온 것 둘', where: [] },
      { from: from('합계는 cartTotal 이 센다'), text: '합계는 cartTotal 이 센다', where: ['src/cart.js: cartTotal'] }, { from: from('안 바뀌는 것'), text: '안 바뀌는 것', where: ['docs/a.md'] }],
  }));
  assert.deepEqual(words(tidy.changes), [[[...MONEY[0], '낡은 것'], ['나온 것 하나', '나온 것 둘']], [['총합은 cartTotal 이 센다'], []]]);
});

test('글이 같고 근거만 다른 기억은 고른 것만 빼고, 똑같은 줄 둘은 함께 고른다', async (t) => {
  const twins = [['fact', '합계를 센다', 'src/cart.js'], ['fact', '합계를 센다', 'src/coupon.js'], ['rule', '겹친 줄'], ['rule', '겹친 줄']];
  // add 는 겹친 줄도 그대로 적는다
  const { tidy, post, read, texts } = await tidied(t, (from) => ({ rule: saved(from), fact: [{ from: from('합계를 센다'), text: '합계를 센다', where: ['src/cart.js'] }] }), twins);
  assert.deepEqual(words(tidy.changes), [[['겹친 줄', '겹친 줄'], []], [['합계를 센다'], []]]);
  post(`/api/tidies/${tidy.id}`, { approve: true, changes: [1] });
  assert.match(read(), /- 합계를 센다\n  \(src\/cart\.js\)/);
  assert.ok(!read().includes('coupon.js'));
  assert.equal(texts().filter((text) => text === '겹친 줄').length, 2);
});

test('골라서 정리해도 손으로 적은 다른 줄은 그대로다', async (t) => {
  const { tidy, post, read, write } = await tidied(t, linked);
  write(read().replace('## 알아낸 사실', '내 메모: 지우지 말 것\n\n## 알아낸 사실').concat('\n## 기타\n- 기억이 아닌 것\n'));
  post(`/api/tidies/${tidy.id}`, { approve: true, changes: [1] });
  assert.match(read(), /내 메모: 지우지 말 것[\s\S]*## 기타\n- 기억이 아닌 것\n/);
  assert.ok(read().includes(TOTAL[1][0]) && !read().includes(TOTAL[0][0]) && read().includes(MONEY[0][0]));
});

// ── 오너 명단 ──
test('글자 수 때문에 빠진 규칙은 몇 개인지와 보는 방법을 그 담당 아래에 적고, 빠진 것이 없으면 적지 않는다', (t) => {
  const { h, add } = setup(t);
  h.agent('서버', ['server']);
  for (let n = 1; n <= 7; n += 1) add('rule', `긴 규칙 ${n} ${'가'.repeat(112)}`);
  add('rule', '근거가 사라진 규칙', ['src/none.js']);
  add('rule', '짧은 규칙', [], '서버');
  const { root } = h.issue();
  const roster = h.prompt(root).split('\n\n').find((text) => text.startsWith('[담당 명단'));
  const [mine, server] = roster.split('\n- 서버');
  assert.equal(mine.split('늘 지킬 규칙: 긴 규칙').length - 1, 4);
  assert.match(mine, /\n  - 늘 지킬 규칙 3개가 더 있다\. 이 담당에게 맡기기 전에 read_memories 로 본다\(agent: 화면\)$/);
  assert.ok(!server.includes('더 있다'));
  assert.match(h.ok(root, 'read_memories', { agent: '화면' }), /긴 규칙 7/, '적힌 방법으로 빠진 규칙이 보인다');
  h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job('화면', ['src'])] }); h.end(root);
  const lead = h.child(root, '화면');
  h.ok(lead, 'report', done()); h.end(lead);
  assert.ok(h.prompt(root).includes('[담당 명단') && !h.prompt(root).includes('늘 지킬 규칙'), '이어 가는 대화의 명단은 전과 같다');
});

// ── 조사 배정 ──
test('조사 배정은 담당의 경로로 관련된 기억을 고르고, 배정의 경로는 빈 채이며 한도를 지킨다', (t) => {
  const { h, add } = setup(t);
  h.agent('서버', ['server']);
  add('fact', '쿠폰은 useCoupons 가 가져온다', ['src/coupon.js: useCoupons']);
  add('fact', '문서는 따로 있다', ['docs/a.md']);
  add('fact', '남이 안 장바구니', ['src/cart.js'], '서버');
  add('fact', '남이 안 문서', ['docs/a.md'], '서버');
  const ask = (extra) => {
    const { root } = h.issue('느려요');
    h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job('화면', ['src/cart.js'], { goal: '까닭을 찾는다', ...extra })] }); h.end(root);
    const lead = h.child(root, '화면');
    return { lead, memory: h.prompt(lead).split('\n\n').find((text) => text.startsWith('[내 기억')) };
  };
  const look = ask({ readOnly: true });
  assert.deepEqual(h.get(look.lead).paths, []);
  assert.match(look.memory, /관련된 사실:\n- 쿠폰은 useCoupons/);
  assert.match(look.memory, /\[서버 담당의 기억\] 남이 안 장바구니/);
  assert.ok(!look.memory.includes('문서는 따로') && !look.memory.includes('남이 안 문서'));
  assert.ok(!ask({}).memory.includes('쿠폰은'), '고치는 배정은 전처럼 배정의 경로로 고른다');
  for (let n = 0; n < 40; n += 1) { add('fact', `내 것 ${n} ${'나'.repeat(80)}`, ['src/cart.js']); add('fact', `남의 것 ${n} ${'다'.repeat(80)}`, ['src/cart.js'], '서버'); }
  const lines = ask({ readOnly: true }).memory.split('\n').filter((line) => line.startsWith('- '));
  assert.ok(lines.join('').length <= 2000 && lines.length > 10, `${lines.length}줄 ${lines.join('').length}자`);
});
