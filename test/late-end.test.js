// 멈춘 직후 PC 나 서버가 꺼지면 runs.ended_at 은 마지막 신호의 시각이라 실제로 끝난 때보다 앞이다(신호는 5초마다).
// 그 틈에 시작한 다른 배정에, 멈춘 배정이 고친 파일이 적히지 않는지 본다. 총 진행시간에는 그 틈이 들지 않아야 한다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { job, makeHub } from './helpers.js';
import { stop } from '../server/core/control.js';
import { issueView } from '../server/core/view.js';

const FILE = 'src/a/x.js';
const recorded = (h, id) => h.store.all('SELECT path FROM snapshots WHERE assignment_id = ? ORDER BY path', id).map((item) => item.path);
const open = (h, id, command) => h.events(id, [{ kind: 'tool', callId: `open-${id}`, name: 'Bash', command, signature: command }]);

// 다른 문제에서 담당 하나씩
function lead(h, name, at) {
  const { id, root } = h.issue(`${name} 고쳐 줘`);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job(name, [at])] }); h.end(root);
  return { issue: id, id: h.child(root, name) };
}

// A 의 마지막 신호 → B 시작 → A 가 고침 → A 를 멈춤 → 둘 다 사라짐. 꺼져 있던 시간(off)이 지난 뒤에 알아챈다
function cut({ edit, busy, first, off, at = true, paths = ['src/a', 'src/b'], kept = true }) {
  const h = makeHub({ stallIdleMs: Number.MAX_SAFE_INTEGER });
  h.agent('가'); h.agent('나');
  const a = lead(h, '가', paths[0]);
  h.advance(10_000);
  const beat = h.hub.now();
  if (edit === 'before') open(h, a.id, 'node make.js');
  h.advance(1000);
  const b = lead(h, '나', paths[1]);
  h.advance(500);
  if (busy) open(h, b.id, 'npm test');
  h.advance(500);
  if (edit === 'tool') h.take(a.id, FILE);
  if (edit === 'after') open(h, a.id, 'node make.js');
  h.advance(1000);
  const change = { path: FILE, before: '앞', after: '뒤', at: at ? h.hub.now() : null };
  h.advance(500);
  stop(h.hub, a.id);
  h.advance(off);
  const ends = { a: () => h.end(a.id, { code: null, lost: true, endedAt: beat, changes: kept ? [{ ...change, touched: edit === 'tool' }] : [] }), b: () => h.end(b.id, { code: null, lost: true, endedAt: beat + 3000, changes: [{ ...change, touched: false }] }) };
  for (const who of first === 'a' ? ['a', 'b'] : ['b', 'a']) { ends[who](); h.advance(200); }
  return { h, a, b, beat };
}

// edit: 편집 도구(tool), 신호 앞이나 뒤에 시작해 끝나지 않은 스크립트(before·after), 무엇으로 고쳤는지 모름(unknown). busy: B 도 명령을 돌리던 중
function wrongIn(cases, wanted, extra = {}) {
  return cases.flatMap((item) => [0, 8 * 3_600_000].flatMap((off) => {
    const { h, a, b } = cut({ ...item, ...extra, off });
    const got = JSON.stringify([recorded(h, a.id), recorded(h, b.id)]);
    return got === JSON.stringify(wanted) ? [] : [`${JSON.stringify({ ...item, off })} → ${got}`];
  }));
}
const CASES = ['tool', 'before', 'after', 'unknown'].flatMap((edit) => [false, true].flatMap((busy) => ['a', 'b'].flatMap((first) => [true, false].map((at) => ({ edit, busy, first, at })))))
  .filter((item) => !(item.edit === 'unknown' && item.busy && item.at)); // 그때 명령을 돌리던 것이 B 뿐이면 B 의 것으로 보는 것이 맞다

test('멈춘 직후 꺼져도 멈춘 배정이 고친 파일은 그 배정에만 적힌다', () => {
  assert.deepEqual(wrongIn(CASES, [[FILE], []]), []);
});

test('맡은 폴더가 같아도 늦게 시작한 스크립트의 배정에만 적힌다', () => {
  assert.deepEqual(wrongIn(CASES.filter((item) => ['tool', 'after'].includes(item.edit) && item.at), [[FILE], []], { paths: ['src', 'src'] }), []);
});

test('멈춘 배정의 바뀐 파일을 모으지 못했어도 옆 배정이 고친 것으로 적지 않는다', () => {
  assert.deepEqual(wrongIn(CASES.filter((item) => item.edit !== 'tool'), [[], []], { kept: false }), []);
});

test('제때 끝난 배정은 그 뒤에 시작한 배정의 변경을 가리지 않는다', () => {
  const h = makeHub();
  h.agent('가'); h.agent('나');
  const a = lead(h, '가', 'src/a');
  h.advance(1000);
  const ended = h.hub.now();
  h.advance(50);
  const b = lead(h, '나', 'src/b');
  h.advance(50);
  stop(h.hub, a.id);
  h.end(a.id, { code: 1, endedAt: ended }); // 끝난 시각이 정확하다(exit.json)
  h.end(b.id, { code: 1, changes: [{ path: FILE, before: '앞', after: '뒤', touched: false, at: null }] });
  assert.deepEqual(recorded(h, b.id), [FILE], 'A 가 끝난 뒤의 변경이다');
});

test('꺼져 있던 시간과 마지막 신호 뒤의 틈은 총 진행시간에 들지 않는다', () => {
  const { h, a, beat } = cut({ edit: 'tool', busy: false, first: 'a', off: 8 * 3_600_000 });
  const run = h.store.one('SELECT started_at, ended_at FROM runs WHERE assignment_id = ?', a.id);
  assert.equal(run.ended_at, beat);
  assert.deepEqual(issueView(h.hub, a.issue).assignments.find((item) => item.id === a.id).spent, { ms: beat - run.started_at, since: null });
});
