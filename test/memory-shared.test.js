// 담당을 잘게 나눈 뒤의 기억: 다른 담당의 사실을 보고 찾기, 담당 명단에서 함께 갖는 규칙을 한 번만 적기
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { profileOf } from '../server/core/memory.js';
import { addItem } from '../server/files/profiles.js';
import { job, makeHub } from './helpers.js';

function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 함께 기억 '));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  for (const [name, text] of [['src/cart.js', 'export const cartTotal = () => 0;\n'], ['docs/a.md', '# 글\n']]) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
  const h = makeHub({}, { folder });
  return {
    h,
    add(name, kind, text, ...where) {
      const { file } = profileOf(h.hub, h.store.one('SELECT * FROM agents WHERE name = ?', name));
      h.profiles.write(file, addItem(h.profiles.read(file), kind, { text, where }));
    },
    start(name) {
      const { root } = h.issue('합계가 틀려요');
      h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job(name, ['src/cart.js'], { goal: '합계를 고친다' })] }); h.end(root);
      return h.child(root, name);
    },
  };
}
const part = (prompt, title) => prompt.split('\n\n').find((text) => text.startsWith(`[${title}`)) ?? '';
const count = (text, piece) => text.split(piece).length - 1;

test('기억이 빈 담당도 맡은 경로와 관련된 다른 담당의 사실을 이름과 함께 보고 찾는다', (t) => {
  const { h, add, start } = setup(t);
  for (const name of ['화면', '서버', '목록']) h.agent(name, ['src']);
  add('서버', 'fact', '금액은 cartTotal 이 계산한다', 'src/cart.js: cartTotal');
  add('목록', 'fact', '금액은 cartTotal 이 계산한다.', 'src/cart.js: cartTotal');
  add('서버', 'fact', '옛 함수는 oldTotal 이다', 'src/cart.js: oldTotal');
  add('서버', 'fact', '합계를 고친다는 글은 문서에 있다', 'docs/a.md');
  add('서버', 'rule', '서버만의 규칙은 cartTotal 을 지킨다', 'src/cart.js: cartTotal');
  const lead = start('화면');
  const text = part(h.prompt(lead), '내 기억');
  assert.match(text, /\n맡은 경로와 관련해 다른 담당이 알아낸 사실:\n/);
  assert.ok(text.includes('- [서버 담당, 목록 담당의 기억] 금액은 cartTotal 이 계산한다 (src/cart.js: cartTotal)'), text);
  assert.equal(count(text, '금액은 cartTotal'), 1, '같은 글은 한 번만');
  assert.match(text, /- 낡음 · \[서버 담당의 기억\] 옛 함수는[^\n]*\n[\s\S]*낡음은 지금 코드에서/);
  assert.ok(!text.includes('문서에 있다'), '글만 비슷하고 경로가 다른 것은 싣지 않는다');
  assert.ok(!text.includes('서버만의 규칙') && !text.includes('늘 지킬 규칙'), '다른 담당의 규칙은 내 규칙이 아니다');
  assert.match(text, /1개가 더 있다\(다른 담당이 알아낸 사실 1개 포함\)\. 필요하면 find_memory/);
  assert.equal(h.live(lead).spec.memory, true, '내 기억이 비어도 찾는 도구가 열린다');
  assert.match(h.ok(lead, 'find_memory', { query: '문서에 있다' }), /\[서버 담당의 기억\] 합계를 고친다는 글은/);
  assert.equal(count(h.ok(lead, 'find_memory', { query: '금액 cartTotal 계산' }), '금액은 cartTotal'), 1);
  assert.ok(!h.ok(lead, 'find_memory', { query: '서버만의 규칙' }).includes('서버만의'));
});

test('다른 담당에게 규칙만 있으면 찾을 것이 없어 도구를 열지 않는다', (t) => {
  const { h, add, start } = setup(t);
  h.agent('화면', ['src']); h.agent('서버', ['src']);
  add('서버', 'rule', '서버만의 규칙');
  const lead = start('화면');
  assert.equal(part(h.prompt(lead), '내 기억'), '');
  assert.equal(h.live(lead).spec.memory, false);
});

test('내 기억을 먼저 싣고, 내 것이 많아도 한도 안에서 다른 담당의 사실이 보인다', (t) => {
  const { h, add, start } = setup(t);
  h.agent('서버', ['src']); h.agent('화면', ['src']);
  for (let i = 0; i < 40; i += 1) {
    add('화면', 'fact', `내 사실 ${i} ${'가'.repeat(80)}`, 'src/cart.js');
    add('서버', 'fact', `남의 사실 ${i} ${'나'.repeat(80)}`, 'src/cart.js');
  }
  add('서버', 'fact', `내 사실 0 ${'가'.repeat(80)}`, 'src/cart.js');
  const text = part(h.prompt(start('화면')), '내 기억');
  const lines = text.split('\n').filter((line) => line.startsWith('- '));
  const mine = lines.filter((line) => line.startsWith('- 내 사실'));
  const others = lines.filter((line) => line.startsWith('- [서버 담당의 기억] 남의 사실'));
  assert.ok(mine.length > others.length && others.length > 0, `${mine.length} · ${others.length}`);
  assert.equal(mine.length + others.length, lines.length, '내 기억에 있는 글은 다시 싣지 않는다');
  assert.ok(lines.indexOf(mine.at(-1)) < lines.indexOf(others[0]));
  assert.ok(lines.join('').length <= 2000);
  assert.ok(text.includes(`${80 - lines.length}개가 더 있다(다른 담당이 알아낸 사실 ${40 - others.length}개 포함)`), text);
});

test('담당 명단에는 함께 갖는 규칙이 누구의 것인지와 함께 한 번만, 빠짐없이 나온다', (t) => {
  const { h, add } = setup(t);
  for (const name of ['화면', '서버', '목록']) h.agent(name, ['src']);
  const long = Array.from({ length: 8 }, (_, i) => `모두의 규칙 ${i} ${'다'.repeat(100)}`);
  for (const name of ['화면', '서버', '목록']) for (const text of long) add(name, 'rule', text);
  add('화면', 'rule', '둘의 규칙이다'); add('서버', 'rule', '둘의 규칙이다.');
  add('목록', 'rule', '목록만의 규칙');
  for (const name of ['화면', '서버']) add(name, 'rule', '사라진 규칙', 'src/none.js');
  const roster = part(h.prompt(h.issue().root), '담당 명단');
  for (const text of long) assert.equal(count(roster, text), 1, text.slice(0, 10));
  assert.ok(roster.includes(`\n- 화면, 서버, 목록 담당이 함께 늘 지킬 규칙:\n  - ${long[0]}\n`), roster);
  assert.ok(roster.includes('\n- 화면, 서버 담당이 함께 늘 지킬 규칙:\n  - 둘의 규칙이다'));
  assert.equal(count(roster, '둘의 규칙'), 1);
  assert.ok(roster.includes('- 목록: 목록 영역 (src)\n  - 늘 지킬 규칙: 목록만의 규칙'));
  assert.ok(!roster.includes('사라진 규칙'));
});
