// 담당의 기억: 제안 검사, 승인, 파일, 다음 문제에 넣기, 낡음, 정리. 코드가 있는 진짜 폴더로 본다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { complete, setProject } from '../server/core/control.js';
import { decide } from '../server/core/approvals.js';
import { decideMemories, pendingMemories, profileOf, profileView } from '../server/core/memory.js';
import { decideTidy, pendingTidies } from '../server/core/tidy.js';
import { issueView, stateView } from '../server/core/view.js';
import { addItem, blank, parseProfile, removeItem } from '../server/files/profiles.js';
import { done, job, later, makeHub } from './helpers.js';

function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 기억 시험 '));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const put = (name, text) => { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), text); };
  put('src/cart.js', 'export function cartTotal(items) { return items.length; }\nexport const formatPrice = (n) => n;\n');
  put('src/coupon.js', 'export const useCoupons = () => [];\n');
  put('docs/a.md', '# 글\n');
  const h = makeHub({}, { folder });
  return { h, put, folder, agent: () => h.store.one("SELECT * FROM agents WHERE name = '화면'") };
}
// 담당이 items 를 제안하고 끝낸 문제 하나. 오너가 결과를 보고한 데까지 간다
function finish(h, items, { text = '버튼이 안 눌려요', goal } = {}) {
  const { id, root } = h.issue(text);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], goal && { goal })] });
  h.end(root);
  const lead = h.child(root, '화면');
  const prompt = h.prompt(lead);
  if (items) h.ok(lead, 'suggest_memory', { items });
  h.ok(lead, 'report', done());
  h.end(lead);
  h.ok(root, 'accept', { id: lead });
  h.ok(root, 'report', { result: 'done', summary: '끝났습니다' });
  h.end(root);
  return { id, root, lead, prompt };
}
const fact = (text, ...where) => ({ kind: 'fact', text, where });
const rule = (text) => ({ kind: 'rule', text });
const saveAll = (h, id) => decideMemories(h.hub, id, { save: pendingMemories(h.hub, id).map((item) => item.id) });
const SEEN = fact('합계는 cartTotal 이 계산한다', 'src/cart.js: cartTotal');

test('줄 번호와 코드에 없는 근거는 거부한다', (t) => {
  const { h } = setup(t);
  h.agent('화면', ['src']);
  const { root } = h.issue();
  h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  const lead = h.child(root, '화면');
  const refuse = (item, pattern) => h.refused(lead, 'suggest_memory', { items: [item] }, pattern);
  for (const text of ['합계는 src/cart.js:120 에 있다', '합계 계산은 120행에 있다', '12번째 줄에서 계산한다', '100~120줄의 계산', '계산은 L120 부터', 'see line 12']) refuse(fact(text, 'src/cart.js'), /줄 번호는/);
  refuse(fact('합계', 'src/cart.js:12'), /줄 번호는/);
  refuse(fact('합계는 한 곳에서 계산한다'), /근거\(where\)/);
  refuse(fact('합계', 'src/none.js: cartTotal'), /none\.js 이 없음/);
  refuse(fact('합계', 'src/cart.js: cartTota'), /cartTota 이 없음/);
  refuse(fact('합계', '../밖.js'), /프로젝트 밖/);
  h.ok(lead, 'suggest_memory', { items: [fact('제목은 2줄까지만 보인다', 'src/cart.js'), rule('서버 주소는 localhost:8080 을 쓴다'), fact('합계', './src/cart.js: cartTotal(), formatPrice')] });
  assert.deepEqual(h.store.all('SELECT where_json FROM memories').map((item) => item.where), [['src/cart.js'], [], ['src/cart.js: cartTotal(), formatPrice']]);
  assert.ok(!JSON.stringify(h.live(lead).spec).includes('find_memory'));
  h.ok(lead, 'suggest_memory', { items: [rule('금액은 formatPrice 로만 보인다')] });
  assert.equal(h.store.one("SELECT count(*) AS n FROM memories WHERE status = 'pending'").n, 1, '다시 부르면 앞의 제안을 대신한다');
});

test('승인한 기억만 파일에 남고, 다음 문제에서 관련된 것이 담당에게 간다', (t) => {
  const { h, agent, put } = setup(t);
  h.agent('화면', ['src']);
  const first = finish(h, [SEEN, fact('쿠폰은 useCoupons 가 가져온다', 'src/coupon.js: useCoupons'), rule('금액은 formatPrice 로만 보인다'), fact('문서 제목은 한 줄이다', 'docs/a.md')]);
  assert.ok(!first.prompt.includes('[내 기억'), '아직 기억이 없다');
  const items = issueView(h.hub, first.id).memories;
  assert.deepEqual([items.length, items[0].by], [4, '화면 담당']);
  assert.ok(!stateView(h.hub).todos.some((todo) => todo.kind === 'memory'), '완료하기 전에는 결과와 함께만 보인다');
  complete(h.hub, first.id);
  assert.deepEqual(stateView(h.hub).todos.map((todo) => [todo.kind, todo.label, todo.issueId]), [['memory', '기억할 것 4개', first.id]], '정하지 않고 완료하면 답할 것에 남는다');
  decideMemories(h.hub, first.id, { save: [items[0].id, items[1].id, items[2].id], drop: [items[3].id] });
  assert.deepEqual(stateView(h.hub).todos, []);
  assert.throws(() => decideMemories(h.hub, first.id, { save: [items[0].id] }), /이미 정했거나/);
  const file = agent().file;
  assert.equal(file, '예제/화면.md');
  assert.match(h.profiles.read(file), /^# 화면 담당\n\n맡은 영역: 화면 영역\n경로: src\n[\s\S]*## 지켜야 할 규칙\n- 금액은 formatPrice 로만 보인다\n\n## 알아낸 사실\n- 합계는 cartTotal 이 계산한다\n  \(src\/cart\.js: cartTotal\)\n- 쿠폰은/);
  put('src/coupon.js', 'export const listCoupons = () => [];\n');
  const { prompt, lead } = finish(h, [SEEN, { ...SEEN, text: '합계는 cartTotal 이 계산한다.' }], { text: '합계가 틀려요' });
  assert.match(prompt, /\[내 기억[^\]]*\]\n늘 지킬 규칙[^\n]*:\n- 금액은 formatPrice 로만 보인다\n이번 일과 관련된 사실:\n- 합계는 cartTotal 이 계산한다 \(src\/cart\.js: cartTotal\)\n- 낡음 · 쿠폰은 useCoupons 가 가져온다 .* → 지금은 src\/coupon\.js 에 useCoupons 이 없음\n낡음은/);
  assert.equal(h.store.one('SELECT count(*) AS n FROM memories WHERE assignment_id = ?', lead).n, 0, '이미 있는 기억은 다시 묻지 않는다');
  assert.equal(profileView(h.hub, agent()).sections[1].items[1].stale, 'src/coupon.js 에 useCoupons 이 없음');
});

test('많이 쌓이면 관련된 것만 넣고 나머지는 찾아 쓴다', (t) => {
  const { h, agent, folder } = setup(t);
  h.agent('화면', ['src/cart.js']);
  const { file } = profileOf(h.hub, agent());
  let text = h.profiles.read(file);
  for (let i = 0; i < 40; i += 1) text = addItem(text, 'fact', { text: `문서 규칙 ${i} 은 따로 적어 둔 긴 설명이 있다`, where: ['docs/a.md'] });
  h.profiles.write(file, addItem(addItem(text, 'fact', SEEN), 'rule', { text: '가'.repeat(1500), where: [] }));
  const { id, root } = h.issue('합계가 틀려요');
  h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job('화면', ['src/cart.js'], { goal: '합계를 고친다' })] }); h.end(root);
  const lead = h.child(root, '화면');
  assert.match(h.prompt(lead), /관련된 사실:\n- 합계는 cartTotal/);
  assert.ok(!h.prompt(lead).includes('문서 규칙'));
  assert.match(h.prompt(lead), /40개가 더 있다. 필요하면 find_memory/);
  assert.equal(h.live(lead).spec.memory, true);
  assert.match(h.ok(lead, 'find_memory', { query: '문서 규칙 7' }), /문서 규칙 7 은/);
  assert.match(h.ok(lead, 'find_memory', { query: '없는낱말' }), /맞는 기억이 없습니다/);
  assert.ok(fs.existsSync(folder) && id);
});

test('손으로 고친 영역과 경로가 그대로 쓰이고, 프로젝트 이름을 바꾸면 폴더도 따라간다', (t) => {
  const { h, agent } = setup(t);
  h.agent('화면', ['src']);
  const { file } = profileOf(h.hub, agent());
  h.profiles.write(file, h.profiles.read(file).replace('화면 영역', '장바구니 화면').replace('경로: src', '경로: src/cart.js, docs/**').replaceAll('\n', '\r\n'));
  const { root } = h.issue();
  assert.match(h.prompt(root), /- 화면: 장바구니 화면 \(src\/cart\.js, docs\)/);
  h.profiles.write(file, h.profiles.read(file).replace('docs/**', '../밖'));
  assert.deepEqual(profileOf(h.hub, agent()).paths, ['src/cart.js', 'docs'], '프로젝트 밖 경로는 받지 않는다');
  h.ok(root, 'propose_agent', { name: '서버: 주문', area: '주문 API', paths: ['server'], why: '없음' });
  h.end(root);
  decide(h.hub, h.store.one("SELECT id FROM approvals WHERE status = 'pending'").id, { approve: true });
  assert.ok(h.profiles.exists('예제/서버 주문.md'), '승인하면 파일이 생기고 못 쓰는 글자는 뺀다');
  setProject(h.hub, h.project, { name: '쇼핑앱' });
  assert.deepEqual(h.store.all('SELECT file FROM agents ORDER BY id').map((item) => item.file), ['쇼핑앱/화면.md', '쇼핑앱/서버 주문.md']);
  assert.match(h.profiles.read('쇼핑앱/화면.md'), /장바구니 화면/);
});

test('3번 저장하면 정리안을 만들고, 승인하면 그것만 바꾼다', async (t) => {
  const { h, agent, put } = setup(t);
  h.agent('화면', ['src']);
  saveAll(h, finish(h, [SEEN, rule('금액은 formatPrice 로만 보인다')]).id);
  saveAll(h, finish(h, [fact('쿠폰은 useCoupons 가 가져온다', 'src/coupon.js: useCoupons')]).id);
  put('src/coupon.js', 'export const listCoupons = () => [];\n');
  assert.equal(h.runner.asked.length, 0);
  const third = finish(h, [fact('총합을 내는 함수는 cartTotal 하나다', 'src/cart.js: cartTotal'), fact('글은 docs 에 있다', 'docs/a.md')]);
  const answer = (value) => `정리했습니다.\n${JSON.stringify(value)}`;
  const keep = { rule: [{ text: '금액은 formatPrice 로만 보인다', where: [] }], fact: [{ text: '합계는 cartTotal 하나가 계산한다', where: ['src/cart.js: cartTotal'] }, { text: '글은 docs 에 있다', where: ['docs/a.md'] }] };
  h.runner.answers.push(answer({ ...keep, fact: [{ text: '지어낸 것', where: ['src/other.js'] }] }), answer(keep));
  const [one, two] = pendingMemories(h.hub, third.id);
  decideMemories(h.hub, third.id, { save: [one.id] });
  assert.equal(h.runner.asked.length, 0, '이번 문제의 제안을 다 정한 뒤에 정리한다');
  decideMemories(h.hub, third.id, { save: [two.id] });
  await later(); await later();
  assert.equal(h.runner.asked.length, 2, '쓸 수 없는 답이면 까닭을 알려 한 번 더 묻는다');
  assert.match(h.runner.asked[0].prompt, /"낡음":"src\/coupon\.js 에 useCoupons 이 없음"/);
  assert.match(h.runner.asked[1].prompt, /목록에 없던 근거입니다: src\/other\.js/);
  const [tidy] = pendingTidies(h.hub, third.id);
  assert.deepEqual([tidy.body.before, tidy.body.after, tidy.body.removed.length, tidy.body.added.length], [5, 3, 3, 1]);
  assert.deepEqual(stateView(h.hub).todos.filter((todo) => todo.kind === 'tidy').map((todo) => todo.text), ['화면 담당의 기억 5개를 3개로']);
  h.profiles.write(agent().file, addItem(h.profiles.read(agent().file), 'rule', { text: '그 사이에 손으로 적은 것', where: [] }));
  decideTidy(h.hub, tidy.id, true);
  const { rule: rules, fact: facts } = parseProfile(h.profiles.read(agent().file));
  assert.deepEqual([...rules, ...facts].map((item) => item.text), ['금액은 formatPrice 로만 보인다', '그 사이에 손으로 적은 것', '글은 docs 에 있다', '합계는 cartTotal 하나가 계산한다']);
  assert.throws(() => decideTidy(h.hub, tidy.id, true), /이미 정한/);
  saveAll(h, finish(h, [rule('새로 정한 것')]).id);
  assert.equal(h.runner.asked.length, 2, '정리한 뒤로 다시 3번을 센다');
});

test('사용자가 고친 파일의 다른 글은 건드리지 않는다', () => {
  const text = blank({ title: '화면 담당', area: '화면', paths: ['src'] }).replace('## 알아낸 사실', '내 메모: 지우지 말 것\n\n## 알아낸 사실\n\n* 별표로 쓴 것\n  두 줄로 이어 씀\n  (a.js; b.js: x, y)\n').concat('\n## 기타\n- 기억이 아닌 것\n');
  const parsed = parseProfile(text);
  assert.deepEqual(parsed.fact.map(({ text: value, where }) => [value, where]), [['별표로 쓴 것 두 줄로 이어 씀', ['a.js', 'b.js: x, y']]]);
  const more = addItem(text, 'fact', { text: '더한 것', where: ['c.js'] });
  assert.equal(parseProfile(more).fact.length, 2);
  assert.match(more, /내 메모: 지우지 말 것[\s\S]*- 더한 것\n  \(c\.js\)\n\n## 기타\n- 기억이 아닌 것/);
  const less = removeItem(more, 'fact', '별표로 쓴 것 두 줄로 이어 씀');
  assert.ok(less.includes('내 메모') && less.includes('기억이 아닌 것') && !less.includes('이어 씀') && !less.includes('b.js'));
});

test('제안 없이 처음 보고하면 한 번만 되묻고, 보고 뒤에 한 제안도 받는다', (t) => {
  const { h } = setup(t);
  h.agent('화면', ['src']);
  const { root } = h.issue('버튼이 안 눌려요');
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'])] });
  h.end(root);
  const lead = h.child(root, '화면');
  assert.match(h.ok(lead, 'report', done()), /suggest_memory/);
  h.ok(lead, 'suggest_memory', { items: [{ kind: 'rule', text: '금액은 원 아래를 버린다' }] });
  assert.doesNotMatch(h.ok(lead, 'report', done()), /suggest_memory/);
  h.end(lead);
  assert.equal(h.status(lead), 'reported');
  assert.equal(h.store.one("SELECT count(*) AS n FROM memories WHERE status = 'pending'").n, 1);
  h.ok(root, 'accept', { id: lead });
  decideMemories(h.hub, h.get(root).issue_id, { save: [1] });
  // 규칙은 다음 문제의 오너에게도 보인다. 모르면 어긋나는 배정을 쓴다
  assert.match(h.prompt(h.issue('새 계산').root), /화면: 화면 영역 \(src\)\n  - 늘 지킬 규칙: 금액은 원 아래를 버린다/);
});
