// 단축키의 규칙(web/src/shortcuts.js): 기본값 덮기, 키 읽기, 바꾸기, 겹침, 없애기, 이미 저장된 값 지키기.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, NONE, actionFor, comboOf, effective, rebind } from '../web/src/shortcuts.js';

const press = (code, more = {}) => ({ code, altKey: true, shiftKey: false, ctrlKey: false, metaKey: false, ...more });
// 바꾼 뒤의 설정으로 이어 간다
const after = (custom, ...steps) => steps.reduce((now, [id, combo]) => { const result = rebind(now, id, combo); assert.equal(result.problem, undefined); return result.next; }, custom);

test('기본 단축키는 그대로다', () => {
  assert.deepEqual(DEFAULTS, {
    home: 'Alt+H', input: 'Alt+T', new: 'Alt+N', 'new-hub': 'Alt+J', 'next-todo': 'Alt+U', 'next-running': 'Alt+I', 'prev-running': 'Alt+Shift+I',
    complete: 'Alt+E', changes: 'Alt+V', restart: 'Alt+B', palette: 'Alt+P', 'add-project': 'Alt+O', trains: 'Alt+R',
  });
  assert.equal(new Set(Object.values(DEFAULTS)).size, Object.keys(DEFAULTS).length);
  assert.deepEqual(effective(), DEFAULTS);
  assert.deepEqual(effective({}), DEFAULTS);
});

test('바꾼 키가 기본값을 덮고, 없앤 것과 넘겨준 기본 키는 빠진다', () => {
  const keys = effective({ home: 'Alt+Q', trains: NONE, usage: 'Alt+N' });
  assert.equal(keys.home, 'Alt+Q');
  assert.ok(!('trains' in keys));
  assert.equal(keys.usage, 'Alt+N');
  assert.ok(!('new' in keys), 'Alt+N 은 사용량이 가져갔다');
  assert.equal(keys.input, 'Alt+T');
  assert.equal(actionFor('Alt+N', { usage: 'Alt+N' }), 'usage');
  assert.equal(actionFor('Alt+H', { home: 'Alt+Q' }), null);
  assert.equal(actionFor('Alt+9', {}), null);
});

test('Alt 와 글자·숫자만 키로 읽고, 한글 입력 중에도 키 자리로 읽는다', () => {
  assert.equal(comboOf(press('KeyH', { key: 'ㅗ' })), 'Alt+H');
  assert.equal(comboOf(press('KeyI', { shiftKey: true })), 'Alt+Shift+I');
  assert.equal(comboOf(press('Digit7')), 'Alt+7');
  for (const event of [press('KeyH', { altKey: false }), press('KeyH', { ctrlKey: true }), press('KeyH', { metaKey: true }), press('ArrowUp'), press('F4'), press('Numpad1')]) assert.equal(comboOf(event), null);
});

test('바꾸기: 고른 동작만 바뀌고, 이미 저장된 다른 값과 받은 설정은 그대로다', () => {
  const saved = Object.freeze({ trains: 'Alt+Q', 'old-action': 'Alt+Z', complete: NONE });
  const { next, lost } = rebind(saved, 'home', 'Alt+K');
  assert.deepEqual(next, { ...saved, home: 'Alt+K' });
  assert.equal(lost, null);
  assert.deepEqual(rebind(saved, 'trains', 'Alt+Q'), { next: { ...saved }, lost: null }, '같은 키를 다시 눌러도 잃는 것이 없다');
});

test('기본 키로 돌리면 저장한 값에서 빠진다', () => {
  assert.deepEqual(after({ home: 'Alt+Q' }, ['home', 'Alt+H']), {});
  assert.deepEqual(after({ home: NONE }, ['home', DEFAULTS.home]), {});
});

test('겹침: 다른 동작의 키를 가져오면 그 동작의 키가 없어지고, 누구 것이었는지 알려 준다', () => {
  const base = rebind({}, 'usage', 'Alt+H');
  assert.deepEqual(base, { next: { usage: 'Alt+H' }, lost: 'home' });
  assert.ok(!('home' in effective(base.next)));
  assert.equal(effective(after(base.next, ['usage', 'Alt+Y'])).home, 'Alt+H', '돌려주면 기본 키가 돌아온다');
  // 직접 정해 둔 키를 가져오면 없앤 것으로 적는다. 기본 키로 슬쩍 돌아가지 않는다
  assert.deepEqual(rebind({ home: 'Alt+Q' }, 'usage', 'Alt+Q'), { next: { home: NONE, usage: 'Alt+Q' }, lost: 'home' });
  // 기본 키가 없는 동작은 남길 것이 없다
  assert.deepEqual(rebind({ usage: 'Alt+Q' }, 'md', 'Alt+Q'), { next: { md: 'Alt+Q' }, lost: 'usage' });
  // 어떻게 바꿔도 한 키에 한 동작이다
  const many = after({}, ['usage', 'Alt+H'], ['home', 'Alt+N'], ['new', 'Alt+R'], ['trains', 'Alt+H'], ['home', 'Alt+H']);
  const combos = Object.values(effective(many));
  assert.equal(new Set(combos).size, combos.length);
});

test('없애기: 기본 키가 있으면 없앴다고 적고, 없으면 적을 것이 없다', () => {
  assert.deepEqual(rebind({}, 'home', NONE), { next: { home: NONE }, lost: null });
  assert.deepEqual(rebind({ usage: 'Alt+Q' }, 'usage', NONE), { next: {}, lost: null });
  assert.ok(!('home' in effective({ home: NONE })));
});

test('명령 팔레트의 키는 없애거나 빼앗을 수 없고 바꿀 수만 있다. 까닭은 사실대로 말한다', () => {
  const { problem, next } = rebind({}, 'palette', NONE);
  assert.match(problem, /비워 둘 수 없습니다/);
  assert.doesNotMatch(problem, /다시 바꿀 방법이 없/, '설정에서도 바꿀 수 있다');
  assert.equal(next, undefined);
  assert.match(rebind({}, 'home', 'Alt+P').problem, /명령 팔레트의 키/);
  assert.match(rebind({ palette: 'Alt+Y' }, 'home', 'Alt+Y').problem, /명령 팔레트의 키/);
  assert.deepEqual(rebind({}, 'palette', 'Alt+Y'), { next: { palette: 'Alt+Y' }, lost: null });
  assert.deepEqual(rebind({ palette: 'Alt+Y' }, 'home', 'Alt+P').next, { palette: 'Alt+Y', home: 'Alt+P' });
});
