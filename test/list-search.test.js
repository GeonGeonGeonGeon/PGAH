// 왼쪽 목록의 검색(/api/issues?q=): 번호, 제목, 대화에서 찾고 어디서 맞았는지를 함께 준다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uiRoutes } from '../server/api/ui.js';
import { removeProject, restoreProject } from '../server/core/projects.js';
import { listIssues } from '../server/core/view.js';
import { makeHub } from './helpers.js';

// 나중에 더한 문제일수록 최근이다. says 는 [보낸 이, 글] 의 목록
function room() {
  const h = makeHub();
  let at = 0;
  const add = (title, says = [], { project = h.project, ...extra } = {}) => {
    at += 1;
    const id = h.store.insert('issues', { project_id: project, title, request: title, status: 'open', created_at: at, updated_at: at, ...extra });
    h.store.insert('assignments', { issue_id: id, role: 'owner', name: '오너', goal: '', status: 'waiting_answer', created_at: at, updated_at: at });
    for (const [sender, text] of says) h.store.insert('messages', { issue_id: id, sender, text, created_at: at });
    return id;
  };
  const find = (search, more = {}) => listIssues(h.hub, { search, ...more }).items;
  const got = (search, more) => find(search, more).map((item) => [item.id, item.found.in, item.found.text]);
  return { ...h, add, find, got, ids: (search, more) => find(search, more).map((item) => item.id) };
}

test('번호가 똑같은 문제, 제목, 대화 차례로 보이고 그 안에서는 최근 것부터다', () => {
  const h = room();
  const [talked, first] = [h.add('예전 일', [['user', '화면 3 을 고쳐 주세요']]), h.add('3 번 창')];
  const same = h.add('번호로 찾을 것');
  assert.equal(same, 3);
  const [second, later] = [h.add('버튼 3개'), h.add('새 일', [['owner', '파일 3개를 고쳤습니다']])];
  assert.deepEqual(h.got('3'), [[same, 'number', null], [second, 'title', null], [first, 'title', null], [later, 'message', '파일 3개를 고쳤습니다'], [talked, 'message', '화면 3 을 고쳐 주세요']]);
  assert.deepEqual(h.got(' #3 '), [[same, 'number', null]], '# 을 붙이면 번호와, 글자 그대로 #3 이 든 것만 찾는다');
  h.store.insert('messages', { issue_id: first, sender: 'user', text: '#3 과 같은 문제예요', created_at: 9 });
  assert.deepEqual(h.got('#3'), [[same, 'number', null], [first, 'message', '#3 과 같은 문제예요']]);
  assert.deepEqual(h.got('99'), []);
});

test('번호는 똑같을 때만 맞고, 번호와 제목과 대화에 다 맞아도 한 번만 나온다', () => {
  const h = room();
  for (let i = 1; i <= 12; i += 1) h.add('일');
  assert.deepEqual(h.ids('1'), [1]);
  assert.deepEqual(h.ids('12'), [12]);
  for (const none of ['0', '#', '#0', '012', '1.0', '99999999999999999999']) assert.deepEqual(h.ids(none), [], none);
  h.store.update('issues', 12, { title: '12월 정산' });
  for (const sender of ['user', 'owner', 'user']) h.store.insert('messages', { issue_id: 12, sender, text: '12월 것', created_at: 1 });
  assert.deepEqual(h.got('12'), [[12, 'number', null]]);
  assert.deepEqual(h.got('12월'), [[12, 'title', null]]);
});

test('사용자와 오너의 말만 찾고, 허브의 안내는 찾지 않는다', () => {
  const h = room();
  const [mine, owner] = [h.add('하나', [['user', '장바구니 합계']]), h.add('둘', [['owner', '장바구니를 고침']])];
  h.add('셋', [['system', '장바구니 안내']]);
  assert.deepEqual(h.ids('장바구니'), [owner, mine]);
});

test('맞은 말이 여럿이면 마지막 말을, 앞뒤를 자른 한 줄로 보인다', () => {
  const h = room();
  const long = `${'앞글 '.repeat(60)}\n\n  배송비\t계산이 ${'뒷글 '.repeat(60)}`;
  h.add('일', [['user', '배송비 처음'], ['owner', long], ['system', '배송비 안내'], ['user', '상관없는 말']]);
  const [{ found }] = h.find('배송비');
  assert.match(found.text, /^….*앞글 배송비 계산이 뒷글.*…$/);
  assert.ok(!/[\n\t]| {2}/.test(found.text));
  assert.ok([...found.text].length <= 82, found.text);
  h.add('그림', [['user', `${'😀'.repeat(50)}열쇠${'😀'.repeat(90)}`]]);
  assert.equal(h.find('열쇠')[0].found.text, `…${'😀'.repeat(24)}열쇠${'😀'.repeat(54)}…`, '그림 글자가 반으로 잘리지 않는다');
  h.add('긴 말', [['user', '가'.repeat(300)]]);
  assert.equal(h.find('가'.repeat(200))[0].found.text, `${'가'.repeat(80)}…`);
});

test('% 와 _ 같은 글자도 글자 그대로 찾고, 영문은 크고 작음을 가리지 않는다', () => {
  const h = room();
  const [percent, under] = [h.add('100% 할인'), h.add('일', [['user', 'user_name 칸']])];
  const [quote, slash] = [h.add('일', [['owner', 'it\'s "그것" [a-z]*?']]), h.add('일', [['user', 'C:\\Temp\\Note.TXT 를 봐요']])];
  h.add('100 할인', [['user', 'username 칸']]);
  assert.deepEqual(h.ids('%'), [percent]);
  assert.deepEqual(h.ids('0% 할'), [percent]);
  assert.deepEqual(h.ids('_'), [under]);
  for (const text of ["'", '"그', '[a-z]*?']) assert.deepEqual(h.ids(text), [quote], text);
  assert.deepEqual(h.got('temp\\note.txt'), [[slash, 'message', 'C:\\Temp\\Note.TXT 를 봐요']]);
});

test('30개씩 이어 읽어도 겹치거나 빠지지 않고 차례가 이어진다', () => {
  const h = room();
  // 같은 때에 바뀐 것이 많아도 차례가 흔들리지 않아야 한다
  for (let i = 1; i <= 100; i += 1) h.add(i % 3 ? '일' : '표 7', i % 3 === 1 ? [['user', '표 7 하나'], ['owner', '표 7 둘']] : [], { updated_at: i % 5 });
  const all = [];
  for (let more = true; more;) {
    const page = listIssues(h.hub, { search: '7', offset: all.length });
    assert.ok(page.items.length === 30 || !page.more);
    all.push(...page.items);
    more = page.more;
  }
  const placeOf = (id) => (id === 7 ? 0 : [1, 2, null][id % 3]);
  const want = h.store.all('SELECT id, updated_at FROM issues').map(({ id, updated_at: at }) => ({ id, at, place: placeOf(id) })).filter((item) => item.place !== null)
    .sort((a, b) => a.place - b.place || b.at - a.at || b.id - a.id).map((item) => item.id);
  assert.equal(want.length, 67);
  assert.deepEqual(all.map((item) => item.id), want);
});

test('합친 문제와 제거한 프로젝트의 것은 번호로도 대화로도 나오지 않고, 프로젝트로 좁힐 수 있다', () => {
  const h = room();
  const other = h.store.insert('projects', { name: '다른 곳', path: 'C:\\다른 곳', consent_at: 1, created_at: 1 });
  const here = h.add('여기', [['user', '로그인']]);
  const merged = h.add('로그인 합침', [['user', '로그인']], { status: 'merged', merged_into: here });
  const there = h.add('로그인 저기', [['user', '로그인']], { project: other, status: 'done' });
  assert.deepEqual(h.ids('로그인'), [there, here]);
  assert.deepEqual(h.ids(String(merged)), []);
  assert.deepEqual(h.ids('로그인', { projectId: h.project }), [here]);
  assert.deepEqual(h.ids(String(there), { projectId: h.project }), []);
  removeProject(h.hub, other);
  assert.deepEqual([h.ids('로그인'), h.ids(`#${there}`)], [[here], []]);
  restoreProject(h.hub, other, { consent: true });
  assert.deepEqual(h.ids(`#${there}`), [there]);
});

test('찾는 말이 없으면 found 없이 전과 같고, 찾을 때는 found 만 더해진다', () => {
  const h = room();
  h.add('하나'); h.add('둘');
  const plain = listIssues(h.hub);
  assert.deepEqual(plain.items.map((item) => item.title), ['둘', '하나']);
  assert.ok(plain.items.every((item) => !('found' in item)));
  for (const search of [null, '', '  ']) assert.deepEqual(listIssues(h.hub, { search }), plain);
  assert.deepEqual(h.find('둘'), [{ ...plain.items[0], found: { in: 'title', text: null } }]);
  const route = uiRoutes(h.hub, null).find((item) => item.method === 'GET' && item.pattern.test('/api/issues'));
  assert.deepEqual(route.handle({ query: new URLSearchParams('q=%232&offset=0') }).items.map((item) => [item.id, item.found]), [[2, { in: 'number', text: null }]]);
});

test('말이 2만 개여도 글자를 칠 때마다 부를 만큼 빠르다', (t) => {
  const h = room();
  const text = '주문 목록에서 취소한 것이 보이지 않아 Order_List 를 고쳤습니다. '.repeat(10);
  h.store.tx(() => { for (let i = 0; i < 500; i += 1) h.add(`문제 ${i}`, Array.from({ length: 40 }, (_, k) => [k % 2 ? 'owner' : 'user', `${text}${i}-${k}`])); });
  const time = (search) => {
    const list = Array.from({ length: 15 }, () => { const from = performance.now(); listIssues(h.hub, { search }); return performance.now() - from; }).sort((a, b) => a - b);
    return { best: list[0], middle: list[7] };
  };
  const seen = [['모두 맞음', '주문'], ['하나만 맞음', '499-39'], ['없음', '없는 낱말'], ['검색 아님', null]].map(([name, search]) => [name, time(search)]);
  t.diagnostic(`말 20,000개(하나에 약 ${text.length}자) · ${seen.map(([name, { best, middle }]) => `${name} 가장 빠름 ${best.toFixed(1)}ms, 가운데 ${middle.toFixed(1)}ms`).join(' · ')}`);
  for (const [name, { best }] of seen) assert.ok(best < 300, `${name} 이 너무 느림: ${best.toFixed(1)}ms`);
});
