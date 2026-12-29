// 좁은 화면(휴대폰)과 손가락으로 쓰는 기기를 가린다. 화면 키보드가 열리면 화면을 그만큼 줄이고, 마우스를 올려야 보이던 설명을 손가락으로 보게 한다.
import { useEffect, useSyncExternalStore } from 'react';
import { useStored, writeStored } from './stored.js';
import { toast } from './toasts.js';

// phone.css 의 조건과 같아야 한다. PC 배치의 가장 좁은 폭(layout.css 의 .app)보다 좁을 때다
const NARROW = '(width < 960px)';
const matches = (query) => typeof matchMedia === 'function' && matchMedia(query).matches;
const subscribe = (listener) => { const query = matchMedia(NARROW); query.addEventListener('change', listener); return () => query.removeEventListener('change', listener); };
const isNarrow = () => matches(NARROW);
export const useNarrow = () => useSyncExternalStore(subscribe, isNarrow, () => false);
// 화면 키보드에는 Shift+Enter 가 없어, 손가락으로 쓸 때의 Enter 는 줄을 바꾸고 보내기는 단추로만 한다
export const isTouch = () => matches('(pointer: coarse)');

// ── 왼쪽 목록과 오른쪽 칸 ── PC 에서는 접은 것을 기억하고, 좁은 화면에서는 가운데 위로 잠깐 밀려 나온다
const DRAWER = '~drawer';
export const closeDrawer = () => writeStored(DRAWER, null);
// [숨겨졌는지, 숨기거나 보이기]
export function usePanel(side) {
  const narrow = useNarrow();
  const [hidden, setHidden] = useStored(`${side}-hidden`, false);
  const [drawer, setDrawer] = useStored(DRAWER, null);
  return narrow ? [drawer !== side, (value) => setDrawer(value ? null : side)] : [hidden, setHidden];
}

// ── 화면 키보드 ── 아이폰은 키보드가 열려도 화면 크기를 그대로 두고 위에 덮는다. 실제로 보이는 만큼을 재서 맞춘다
const KEYBOARD = 150; // 주소창이 접히고 펴지는 것보다 많이 줄면 키보드다
export function useKeyboard() {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return undefined;
    const root = document.documentElement;
    let [width, full, wasOpen] = [0, 0, false];
    const fit = () => {
      if (view.scale > 1.01) return; // 두 손가락으로 키운 것은 줄어든 것이 아니다
      if (view.width !== width) [width, full] = [view.width, 0];
      full = Math.max(full, view.height);
      root.style.setProperty('--view-top', `${view.offsetTop}px`);
      root.style.setProperty('--view-height', `${view.height}px`);
      const isOpen = isTouch() && full - view.height > KEYBOARD;
      root.classList.toggle('keyboard', isOpen);
      if (isOpen && !wasOpen) requestAnimationFrame(() => document.activeElement?.scrollIntoView({ block: 'nearest' }));
      wasOpen = isOpen;
    };
    fit();
    view.addEventListener('resize', fit);
    view.addEventListener('scroll', fit);
    return () => { view.removeEventListener('resize', fit); view.removeEventListener('scroll', fit); };
  }, []);
}

// ── 설명(title) ── 글은 누르면, 단추는 길게 누르면 보인다
const HOLD_MS = 500;
const MOVED = 10;
const PRESSABLE = 'button, a, input, textarea, select, [role="button"], [role="option"]';
export function useHints() {
  useEffect(() => {
    let [timer, start, shown] = [null, null, false];
    const show = (hint) => { const [title, ...rest] = hint.title.split('\n'); toast({ title, text: rest.join('\n') || null, ms: 6000, key: 'hint' }); };
    const stop = () => { clearTimeout(timer); timer = null; };
    const onDown = (event) => {
      stop(); shown = false;
      const hint = event.pointerType === 'touch' && event.target.closest(PRESSABLE) && event.target.closest('[title]');
      if (!hint?.title) return;
      start = event;
      timer = setTimeout(() => { shown = true; show(hint); }, HOLD_MS);
    };
    const onMove = (event) => { if (timer && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > MOVED) stop(); };
    const onClick = (event) => {
      stop();
      // 설명을 보려고 길게 누른 것이면 단추는 눌리지 않는다
      if (shown) { shown = false; event.preventDefault(); event.stopPropagation(); return; }
      const hint = isTouch() && !event.target.closest(PRESSABLE) && event.target.closest('[title]');
      if (hint?.title) show(hint);
    };
    const all = [['pointerdown', onDown], ['pointermove', onMove], ['pointerup', stop], ['pointercancel', stop], ['click', onClick]];
    for (const [type, run] of all) addEventListener(type, run, true);
    return () => { stop(); for (const [type, run] of all) removeEventListener(type, run, true); };
  }, []);
}
