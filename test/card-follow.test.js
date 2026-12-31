// 답할 카드가 새로 생겼을 때 화면이 따라갈지, 자리를 지키고 알릴지, 가만히 둘지의 판단. 실제 화면은 card-follow-check.js 가 본다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asking, atBottom, decide, isSeen, pushed, revealTop, shrunkTop } from '../web/src/follow.js';

const now = (change) => decide({ hasFresh: false, isNew: false, hasAnswer: false, isBottom: false, isNear: false, isWatching: false, ...change });

test('새 카드: 맨 아래를 보고 있으면 따라가고, 그 밖에는 자리를 지키고 알린다', () => {
  assert.equal(now({ hasFresh: true, isBottom: true, isNear: true }), 'card');
  assert.equal(now({ hasFresh: true }), 'notice', '위를 읽는 중');
  assert.equal(now({ hasFresh: true, isNear: true }), 'notice', '긴 답변의 중간을 읽는 중');
  assert.equal(now({ hasFresh: true, isNear: true, isNew: true }), 'notice', '새 말이 함께 와도 읽던 자리를 지킨다');
  assert.equal(now({ hasFresh: true, isBottom: true, isNear: true, isNew: true }), 'card', '새 말이 함께 와도 카드까지 간다');
});

test('새 말만 오면 전처럼 따라가되, 보고 있던 카드를 놓치지 않는다', () => {
  assert.equal(now({ isNew: true, isNear: true, isBottom: true }), 'latest');
  assert.equal(now({ isNew: true, isNear: true, hasAnswer: true }), 'latest', '새 답변');
  assert.equal(now({ isNew: true, isNear: true }), 'stay', '긴 답변의 중간을 읽는 중에 온 안내 한 줄');
  assert.equal(now({ isNew: true, hasAnswer: true }), 'stay', '위를 읽는 중');
  assert.equal(now({ isNew: true, isNear: true, isBottom: true, isWatching: true }), 'stay', '카드를 보는 중');
  assert.equal(now({ isNear: true, isBottom: true }), 'stay', '새것이 없다');
});

test('결과 확인은 답할 카드로 세지 않는다', () => {
  const todos = ['danger', 'plan', 'split', 'question', 'failure', 'stall', 'model', 'agent', 'done'].map((kind) => ({ kind, key: `${kind}:1` }));
  assert.deepEqual(asking(todos).map((todo) => todo.kind), ['danger', 'plan', 'split', 'question', 'failure', 'stall', 'model', 'agent']);
  assert.deepEqual(asking(undefined), []);
});

test('맨 아래: 조금 덜 내려온 것까지만이고, 답변의 첫머리에 있는 것은 아니다', () => {
  assert.equal(atBottom({ top: 600, view: 400, all: 1000 }), true);
  assert.equal(atBottom({ top: 540, view: 400, all: 1000 }), true);
  assert.equal(atBottom({ top: 500, view: 400, all: 1000 }), false);
  assert.equal(atBottom({ top: 0, view: 400, all: 300 }), true, '넘치지 않는 짧은 대화');
});

test('카드가 보인다: 제목이 읽힐 만큼 들어와야 한다', () => {
  const scroll = { top: 100, view: 400 };
  assert.equal(isSeen({ top: 520, bottom: 700 }, scroll), false, '화면 아래');
  assert.equal(isSeen({ top: 480, bottom: 700 }, scroll), false, '끝만 걸침');
  assert.equal(isSeen({ top: 400, bottom: 900 }, scroll), true, '긴 카드의 첫머리');
  assert.equal(isSeen({ top: 450, bottom: 500 }, scroll), true, '작은 카드가 모두 보임');
  assert.equal(isSeen({ top: 0, bottom: 90 }, scroll), false, '화면 위');
  assert.equal(isSeen({ top: 40, bottom: 400 }, { top: 0, view: 100 }), true, '화면 키보드로 아주 좁아진 대화');
});

test('카드로 갈 자리: 카드가 다 보이면 맨 아래, 길면 첫머리, 쓰던 칸은 밀어내지 않는다', () => {
  assert.equal(revealTop({ top: 800, bottom: 980 }, { view: 400, all: 1000 }), 600);
  assert.equal(revealTop({ top: 800, bottom: 1900 }, { view: 400, all: 1920 }), 788);
  assert.equal(revealTop({ top: 5, bottom: 100 }, { view: 400, all: 1000 }), 0);
  assert.equal(revealTop({ top: 50, bottom: 100 }, { view: 400, all: 300 }), 0, '넘치지 않으면 그대로');
  assert.equal(revealTop({ top: 800, bottom: 1900 }, { view: 400, all: 1920 }, { top: 700, bottom: 740 }), 688, '아래의 카드로 가도 쓰던 칸이 보인다');
  assert.equal(revealTop({ top: 100, bottom: 300 }, { view: 400, all: 1920 }, { top: 700, bottom: 740 }), 352, '위의 카드로 가도 쓰던 칸이 보인다');
});

test('맨 아래에서 알림이 자리를 차지하면: 아래쪽 단추가 잘리지 않게 내리되, 새 카드의 첫머리는 자르지 않는다', () => {
  // 알림이 45 를 차지해 보이는 높이가 545 에서 500 이 되었다. 밀려 나간 카드, 새 카드, 보던 카드의 순서다
  const cards = (head) => [{ top: head - 200, bottom: head - 14 }, { top: head, bottom: head + 265 }, { top: head + 279, bottom: 1982 }];
  const now = { top: 1455, view: 500, all: 2000 };
  assert.equal(shrunkTop(cards(1520), now, 45), 1500, '모두 들어가면 줄어든 만큼 내려 맨 아래에 머문다');
  assert.equal(shrunkTop(cards(1480), now, 45), 1468, '모자라면 새 카드의 첫머리까지만');
  assert.equal(shrunkTop(cards(1467), now, 45), 1455, '이미 새 카드의 첫머리에 있으면 그대로');
  assert.equal(shrunkTop(cards(1460), now, 45), 1455, '위로 되돌아가지는 않는다');
  assert.equal(shrunkTop(cards(1467), now, 45, { top: 1900, bottom: 1940 }), 1455, '쓰던 칸이 보이면 그대로');
  assert.equal(shrunkTop(cards(1467), now, 45, { top: 1930, bottom: 1970 }), 1482, '쓰던 칸이 가려지면 그만큼은 더 내린다');
  assert.equal(shrunkTop([{ top: 1300, bottom: 1982 }], now, 45), 1500, '첫머리가 이미 지나간 긴 카드는 아래쪽을 지킨다');
  assert.equal(shrunkTop([], now, 45), 1500);
  assert.equal(shrunkTop([], { top: 0, view: 500, all: 300 }, 45), 0, '넘치지 않는 짧은 대화');
});

test('보던 것의 위에 새 카드가 끼어들면 그 높이만큼만 옮겨 제자리에 둔다', () => {
  const block = (top, bottom, more) => ({ top, bottom, isNew: false, isCard: false, hasFocus: false, ...more });
  // 답변(0~500), 새 카드(514~714), 보던 카드(728~1000)
  const list = (focus) => [block(0, 500), block(514, 714, { isNew: true, isCard: true }), block(728, 1000, { isCard: true, hasFocus: focus })];
  assert.equal(pushed(list(), { top: 520, view: 200 }), 214, '카드만 보고 있었다');
  assert.equal(pushed(list(), { top: 300, view: 400 }), 0, '답변을 읽고 있었다');
  assert.equal(pushed(list(true), { top: 300, view: 400 }), 214, '답변도 보이지만 카드에 쓰고 있었다');
  assert.equal(pushed(list(), { top: 300, view: 500 }, true), 214, '맨 아래에서 카드를 보고 있었다');
  assert.equal(pushed([block(0, 500), block(514, 714, { isNew: true })], { top: 100, view: 400 }, true), 0, '아래에 붙은 것은 자리를 바꾸지 않는다');
  assert.equal(pushed([], { top: 0, view: 400 }), 0);
});
