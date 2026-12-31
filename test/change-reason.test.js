// 변경 파일이 바뀐 까닭: 그 파일을 고친 배정마다 마지막 보고 요약이 함께 담기는지 본다. 메모리 안의 허브로 본다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { done, job, makeHub } from './helpers.js';
import { changesView } from '../server/core/diff.js';

function given(goals) {
  const h = makeHub();
  h.agent('화면', ['src']);
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: goals.map((goal) => job('화면', ['src'], { goal })) }); h.end(root);
  const ids = h.store.all("SELECT id FROM assignments WHERE issue_id = ? AND role = 'lead' ORDER BY id", id).map((item) => item.id);
  // 보고하고 턴을 끝낸다. files: { 파일: [앞, 뒤] }
  const finish = (me, summary, files) => {
    h.ok(me, 'report', done(summary, { changedFiles: Object.keys(files) }));
    h.end(me, { changes: Object.entries(files).map(([path, [before, after]]) => ({ path, before, after, touched: true })) });
  };
  // 아직 보고하지 않은 배정이 고친 것
  const edited = (me, path, before, after) => h.store.insert('snapshots', { issue_id: id, assignment_id: me, run_id: h.live(me).run.id, path, before_hash: before, after_hash: after, outside: false, created_at: h.hub.now() });
  const by = (path) => changesView(h.hub, id).files.find((file) => file.path === path).by;
  return { h, id, root, ids, finish, edited, by };
}

test('보고한 배정은 보고 요약이, 아직 보고하지 않은 배정은 null 이 담기고 번호·이름·맡긴 일은 그대로다', () => {
  const { ids: [a, b], finish, edited, by } = given(['하나', '둘']);
  finish(a, '단추가 눌리게 고쳤다', { 'src/a.js': ['앞', '뒤'] });
  edited(b, 'src/b.js', '앞', '뒤');
  assert.deepEqual(by('src/a.js'), [{ id: a, name: '화면', goal: '하나', summary: '단추가 눌리게 고쳤다' }]);
  assert.deepEqual(by('src/b.js'), [{ id: b, name: '화면 (2)', goal: '둘', summary: null }]);
});

test('되돌려 보낸 뒤 다시 보고하면 가장 나중 보고의 요약을 쓴다', () => {
  const { h, root, ids: [a], finish, by } = given(['하나']);
  finish(a, '처음 보고', { 'src/a.js': ['앞', '중간'], 'src/b.js': ['앞', '뒤'] });
  h.ok(root, 'send_back', { id: a, reason: '빠진 것이 있다' }); h.end(root);
  assert.equal(by('src/a.js')[0].summary, '처음 보고', '다시 보고하기 전에는 앞 보고를 보인다');
  finish(a, '빠진 것까지 고친 보고', { 'src/a.js': ['중간', '뒤'] });
  assert.equal(h.store.all('SELECT id FROM reports WHERE assignment_id = ?', a).length, 2);
  // 두 번째 턴에 고치지 않은 파일도 같은 배정의 마지막 보고를 보인다
  for (const file of ['src/a.js', 'src/b.js']) assert.deepEqual(by(file).map((item) => item.summary), ['빠진 것까지 고친 보고']);
});

test('한 파일을 여러 배정이 고치면 고친 배정마다 제 보고 요약이 담긴다', () => {
  const { ids: [a, b, c], finish, edited, by } = given(['하나', '둘', '셋']);
  edited(c, 'src/a.js', '앞', '중간');
  finish(b, '둘의 보고', { 'src/a.js': ['중간', '중간 2'] });
  finish(a, '하나의 보고', { 'src/a.js': ['중간 2', '뒤'] });
  assert.deepEqual(by('src/a.js').map((item) => [item.id, item.summary]), [[c, null], [b, '둘의 보고'], [a, '하나의 보고']]);
});

test('파일이 많아도 DB 를 읽는 횟수가 늘지 않는다', () => {
  const { h, id, ids: [a], finish, edited } = given(['하나']);
  const reads = () => {
    const [all, one] = [h.store.all, h.store.one];
    let count = 0;
    h.store.all = (...args) => { count += 1; return all.apply(h.store, args); };
    h.store.one = (...args) => { count += 1; return one.apply(h.store, args); };
    try { changesView(h.hub, id); } finally { delete h.store.all; delete h.store.one; }
    return count;
  };
  edited(a, 'src/0.js', '앞', '뒤');
  const few = reads();
  assert.ok(few > 0);
  finish(a, '많이 고침', Object.fromEntries(Array.from({ length: 50 }, (_, at) => [`src/${at + 1}.js`, ['앞', '뒤']])));
  assert.equal(reads(), few);
  const { files } = changesView(h.hub, id);
  assert.equal(files.length, 51);
  assert.ok(files.every((file) => file.by[0].summary === '많이 고침'));
});
