// 대화가 새 말과 답할 카드를 따라가는 규칙. 맨 아래를 보고 있으면 새 카드까지 따라가고, 위를 읽는 중이면 자리를 지킨 채 아직 보지 못한 카드를 알려 준다.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const NEAR = 80;
const SEEN = 96; // 카드가 이만큼 보이면 제목까지 읽힌 것으로 본다
const PAD = 12;
const AGAIN_MS = 600; // 알림을 두 번 누른 것이 그 자리에 온 카드의 단추에 닿아도 눌리지 않는다

// ── 판단 ── 자리는 모두 대화 안의 높이다. scroll: { top: 지금 자리, view: 보이는 높이, all: 전체 높이 }
// 결과 확인(done)은 답할 카드가 아니라 '완료' 단추가 맡는다
export const asking = (todos) => (todos ?? []).filter((todo) => todo.kind !== 'done');
export const atBottom = ({ top, view, all }) => all - view - top < NEAR;
export const isSeen = (card, { top, view }) => Math.min(card.bottom, top + view) - Math.max(card.top, top) >= Math.min(card.bottom - card.top, SEEN, view / 2);

// 새 내용이 왔을 때 할 일. card: 새 카드로 간다, notice: 자리를 지키고 알린다, latest: 마지막 답변으로 간다, stay: 가만히 둔다
export function decide({ hasFresh, isNew, hasAnswer, isBottom, isNear, isWatching }) {
  if (hasFresh) return isBottom ? 'card' : 'notice';
  if (!isNew) return 'stay';
  // 카드를 보며 답하는 중이면, 새 말이 와도 긴 답변의 첫머리로 튀어 카드를 놓치게 하지 않는다
  if (isBottom) return isWatching ? 'stay' : 'latest';
  // 답변의 중간을 읽는 중에 안내 한 줄이 왔다고 같은 답변의 첫머리로 되돌리지 않는다. 새 답변(hasAnswer)이 온 때만 간다
  return isNear && hasAnswer ? 'latest' : 'stay';
}

// 보던 것의 위에 새로 끼어든 높이. 그만큼 내려야 보던 것이 제자리에 있다. blocks: 위에서부터 { top, bottom, isNew, isCard, hasFocus }
export function pushed(blocks, { top, view }, prefersCard) {
  let shift = 0;
  const seen = [];
  blocks.forEach((block, index) => {
    if (block.isNew) shift += (blocks[index + 1]?.top ?? block.bottom) - block.top;
    else if (block.bottom - shift > top && block.top - shift < top + view) seen.push({ ...block, shift });
  });
  const kept = seen.find((block) => block.hasFocus) ?? (prefersCard ? seen.findLast((block) => block.isCard) : null) ?? seen[0];
  return kept?.shift ?? 0;
}

// 카드가 보이는 자리. 아래의 것도 함께 보이게 내려가되 카드의 첫머리는 자르지 않고, 쓰고 있는 칸(focus)은 화면 밖으로 밀지 않는다
export function revealTop(card, { view, all }, focus = null) {
  const bottom = Math.max(0, all - view);
  let to = Math.min(bottom, card.top - PAD);
  if (focus) to = Math.min(Math.max(to, focus.bottom + PAD - view), focus.top - PAD);
  return Math.min(Math.max(to, 0), bottom);
}

// 맨 아래를 볼 때 알림이 자리를 차지해 대화가 lost 만큼 낮아진 뒤의 자리. 보던 카드의 아래쪽 단추가 잘리지 않게 그만큼 내리되,
// 다 들어가지 않으면 첫머리가 보이던 카드(대개 방금 따라간 새 카드)의 첫머리까지만 내린다. 그 아래는 이어서 내려 보면 된다
export function shrunkTop(cards, scroll, lost, focus = null) {
  const to = Math.min(scroll.top + lost, Math.max(0, scroll.all - scroll.view));
  const head = cards.filter((card) => card.top >= scroll.top).sort((a, b) => a.top - b.top)[0];
  return head ? Math.min(to, Math.max(scroll.top, revealTop(head, scroll, focus))) : to;
}

// ── 화면 ──
const scrollOf = (box) => ({ top: box.scrollTop, view: box.clientHeight, all: box.scrollHeight });
function placeOf(box, node) {
  const at = node.getBoundingClientRect();
  const top = at.top - box.getBoundingClientRect().top + box.scrollTop;
  return { top, bottom: top + at.height };
}
const cardOf = (box, key) => box.querySelector(`[data-todo="${CSS.escape(key)}"]`);
const answerOf = (box) => [...box.querySelectorAll('[data-answer]')].at(-1);
const headOf = (box) => { const answer = answerOf(box); return answer ? answer.offsetTop - box.offsetTop : null; };
const blocksOf = (box) => [...box.children].flatMap((node) => (node.style.display === 'contents' ? [...node.children] : node));

function toLatest(box) {
  const head = headOf(box);
  const bottom = box.scrollHeight - box.clientHeight;
  box.scrollTop = head === null ? bottom : Math.min(bottom, head - PAD);
}
const nearLatest = (box) => { const head = headOf(box); return atBottom(scrollOf(box)) || (head !== null && box.scrollTop >= head - NEAR); };

// 입력칸이 커지거나 화면 키보드가 열려 대화가 줄어든 것은 위로 올라간 것이 아니다. 스스로 움직이기(isMoved) 전까지는 넓을 때의 높이로 본다
function measure(box, own, isMoved = false) {
  own.view = isMoved ? box.clientHeight : Math.max(own.view ?? 0, box.clientHeight);
  const scroll = { ...scrollOf(box), view: own.view };
  own.isBottom = atBottom(scroll);
  own.watching = own.keys.filter((key) => { const card = cardOf(box, key); return card && isSeen(placeOf(box, card), scroll); });
}

// 대화 안에서 쓰고 있는 칸이 보이면 그 자리. view: 보이는 높이
function focusOf(box, { top, view }) {
  const active = document.activeElement;
  const focus = active !== box && box.contains(active) ? placeOf(box, active) : null;
  return focus && focus.bottom > top && focus.top < top + view ? focus : null;
}

function toFresh(box, fresh) {
  const scroll = scrollOf(box);
  const isInside = ({ top, bottom }) => top >= scroll.top && bottom <= scroll.top + scroll.view;
  const card = fresh.map((key) => placeOf(box, cardOf(box, key))).sort((a, b) => a.top - b.top)[0];
  if (isInside(card)) return;
  box.scrollTop = revealTop(card, scroll, focusOf(box, scroll));
}

const NONE = { keys: [], isAbove: false };
// 열면 마지막 답변의 첫머리가 보이게 한다. last: 마지막 말이 바뀌면 바뀌는 값.
// waiting: 아직 보지 못한 카드의 열쇠와 방향. told: 방금 보이게 된 새 카드의 열쇠. 눈으로 볼 수 없는 사람에게 읽어 준다
// opened: 대화를 연 횟수. 고장 난 대화를 다시 열어 바뀌면 처음 열 때처럼 마지막 답변으로 간다
export function useFollow(id, view, last, opened) {
  const chat = useRef(null);
  const now = useRef(null); // 앞에서 본 모습. 문제를 옮기면 새로 적는다
  const frame = useRef(0);
  const [waiting, setWaiting] = useState(NONE);
  const [told, setTold] = useState([]);
  const isReady = Boolean(view?.issue);

  // 한 번 보인 카드는 다시 알리지 않는다. 답할 것을 눌러 들어와 카드로 옮기는 일이 끝난 뒤에 보도록 한 박자 늦춘다
  const look = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const [box, own] = [chat.current, now.current];
      if (!box || !own) return;
      const scroll = scrollOf(box);
      const left = [];
      for (const key of own.keys) {
        const card = !own.seen.has(key) && cardOf(box, key);
        if (!card) continue;
        const place = placeOf(box, card);
        if (isSeen(place, scroll)) own.seen.add(key); else left.push({ key, top: place.top });
      }
      left.sort((a, b) => a.top - b.top);
      const next = { keys: left.map(({ key }) => key), isAbove: left.length > 0 && left[0].top < scroll.top };
      own.height = box.clientHeight;
      setWaiting((old) => (old.isAbove === next.isAbove && old.keys.join() === next.keys.join() ? old : next));
    });
  }, []);

  useLayoutEffect(() => {
    const box = chat.current;
    if (!isReady || !box) { now.current = null; return; }
    const keys = asking(view.todos).map((todo) => todo.key).filter((key) => cardOf(box, key));
    const blocks = blocksOf(box);
    const answer = answerOf(box);
    const old = now.current;
    if (old?.id !== id || old.opened !== opened) {
      now.current = { id, opened, last, keys, blocks, answer, seen: new Set(), isNear: true };
      setTold([]);
      toLatest(box);
    } else {
      const fresh = keys.filter((key) => !old.keys.includes(key));
      const watched = old.watching.filter((key) => keys.includes(key));
      const move = decide({ hasFresh: fresh.length > 0, isNew: old.last !== last, hasAnswer: old.answer !== answer, isBottom: old.isBottom, isNear: old.isNear, isWatching: watched.length > 0 });
      if (move === 'latest') toLatest(box);
      // 사라진 것이 있으면 방금 답한 것이다. 그때 남은 카드로 옮기는 일은 settle 이 한다
      else if (old.blocks.every((node) => node.isConnected)) {
        const places = blocks.map((node) => ({ ...placeOf(box, node), isNew: !old.blocks.includes(node), isCard: Boolean(node.dataset.todo), hasFocus: node.contains(document.activeElement) }));
        box.scrollTop += pushed(places, scrollOf(box), old.isBottom);
      }
      if (move === 'card') toFresh(box, fresh);
      const isShown = (key) => isSeen(placeOf(box, cardOf(box, key)), scrollOf(box));
      // 내가 움직이지 않았는데 새 내용에 밀려 나간 카드는 다시 알린다
      for (const key of watched) if (!isShown(key)) old.seen.delete(key);
      if (fresh.length) { old.isNear = nearLatest(box); setTold(fresh.filter(isShown)); }
      Object.assign(old, { last, keys, blocks, answer });
    }
    measure(box, now.current);
    look();
  }, [id, view, last, isReady, opened]);

  // 맨 아래를 볼 때 알림이 자리를 차지해도, 보고 있던 카드의 아래쪽 단추가 그 높이만큼 잘리지 않게 한다
  useLayoutEffect(() => {
    const [box, own] = [chat.current, now.current];
    if (!box || !own?.isBottom || !(own.height > box.clientHeight)) return;
    const cards = own.keys.map((key) => cardOf(box, key)).filter(Boolean).map((card) => placeOf(box, card));
    const scroll = scrollOf(box);
    box.scrollTop = shrunkTop(cards, scroll, own.height - box.clientHeight, focusOf(box, { ...scroll, view: own.height }));
  }, [waiting]);

  // 접은 것을 펼치거나 그림이 늦게 그려져 글이 길어지면 더는 맨 아래가 아니다. 칸의 크기가 바뀌면 보이는 카드도 달라진다
  useEffect(() => {
    const box = chat.current;
    if (!isReady || !box) return undefined;
    const grown = new MutationObserver(() => { if (now.current) { measure(box, now.current); look(); } });
    const resized = new ResizeObserver(look);
    grown.observe(box, { childList: true, subtree: true });
    resized.observe(box);
    return () => { grown.disconnect(); resized.disconnect(); };
  }, [id, isReady]);

  const onScroll = () => {
    const [box, own] = [chat.current, now.current];
    if (!own) return;
    measure(box, own, true);
    own.isNear = nearLatest(box);
    look();
  };
  const wentAt = useRef(-AGAIN_MS);
  const skipAgain = (event) => { if (performance.now() - wentAt.current < AGAIN_MS) { event.preventDefault(); event.stopPropagation(); } }; // 누르기 시작하는 것도 막아야 초점이 카드에 남는다
  // 초점은 첫 단추가 아니라 카드에 둔다. Enter 를 이어 누른 것이 위험한 명령을 허용하지 않게 한다
  const toCard = () => {
    const box = chat.current;
    const card = waiting.keys.map((key) => cardOf(box, key)).find(Boolean);
    if (!card) return;
    wentAt.current = performance.now();
    box.scrollTop = revealTop(placeOf(box, card), scrollOf(box));
    card.tabIndex = -1;
    card.focus({ preventScroll: true });
    look();
  };
  return { box: { ref: chat, onScroll, onMouseDownCapture: skipAgain, onClickCapture: skipAgain }, waiting, told, toCard };
}
