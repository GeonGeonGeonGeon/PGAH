// 화면 어디서나 듣는 키: 단축키, 목록과 글 옮겨 다니기, Esc, Alt 힌트.
import { useEffect } from 'react';
import { canRun, runAction, runMove } from './actions.js';
import { actionFor, comboOf } from './shortcuts.js';
import { current } from './store.js';

const typing = (element) => element?.matches?.('input, textarea, select, [contenteditable="true"]');
const inDialog = () => document.querySelector('dialog[open]');

// 읽기 이동은 가운데 글이 대상이다. 줄이나 단추에 초점이 있어도 된다
function read(event) {
  const box = document.querySelector('[data-scroll]');
  if (!box) return false;
  const page = box.clientHeight * 0.85;
  const to = { PageUp: box.scrollTop - page, PageDown: box.scrollTop + page, Home: 0, End: box.scrollHeight }[event.key];
  if (to !== undefined) { box.scrollTo({ top: to }); return true; }
  const step = { BracketLeft: -1, BracketRight: 1 }[event.code];
  if (!step) return false;
  const tops = [...box.querySelectorAll('[data-answer]')].map((answer) => answer.offsetTop - box.offsetTop - 12);
  const next = step > 0 ? tops.find((top) => top > box.scrollTop + 4) : tops.findLast((top) => top < box.scrollTop - 4);
  if (next !== undefined) box.scrollTo({ top: next });
  return true;
}

// 새 단축키를 기다리는 동안에는 누른 키를 모두 그쪽(Shortcuts.jsx)에 넘기고, 여기의 키는 하나도 실행하지 않는다. 돌려주는 함수를 부르면 풀린다
let waiting = null;
export function waitKey(listener) {
  waiting = listener;
  return () => { if (waiting === listener) waiting = null; };
}

export function useKeys() {
  useEffect(() => {
    const hint = (on) => document.body.classList.toggle('alt', on);
    // 선택 목록은 Alt+글자도 목록에서 글자 찾기로 가져간다. 단축키가 먼저 듣는다
    const onCombo = (event) => {
      if (waiting) { waiting(event); return; }
      const combo = !inDialog() && comboOf(event);
      const action = combo && actionFor(combo, current().state?.settings.shortcuts);
      if (!action) return;
      event.preventDefault(); event.stopPropagation();
      if (canRun(action)) runAction(action);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Alt') { event.preventDefault(); if (!inDialog()) hint(true); return; }
      if (inDialog() || event.defaultPrevented) return;
      if (event.altKey && !event.ctrlKey) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); runMove(event.key === 'ArrowDown' ? 1 : -1); } else if (read(event)) event.preventDefault();
        return;
      }
      if (event.key === 'Escape') {
        if (typing(document.activeElement)) document.activeElement.blur(); else if (!document.querySelector(':popover-open')) runAction('close');
      } else if (event.key === '/' && !event.ctrlKey && !typing(document.activeElement)) { event.preventDefault(); runAction('search'); }
    };
    const off = (event) => { if (event.type === 'blur' || event.key === 'Alt') hint(false); };
    // 다른 곳에 파일을 놓아도 브라우저가 그 파일을 열면서 화면을 떠나지 않게 한다
    const stay = (event) => event.preventDefault();
    addEventListener('keydown', onCombo, true);
    addEventListener('keydown', onKeyDown);
    addEventListener('keyup', off);
    addEventListener('blur', off);
    addEventListener('dragover', stay);
    addEventListener('drop', stay);
    return () => { removeEventListener('keydown', onCombo, true); removeEventListener('keydown', onKeyDown); removeEventListener('keyup', off); removeEventListener('blur', off); removeEventListener('dragover', stay); removeEventListener('drop', stay); };
  }, []);
}
