// 명령 팔레트. 모든 동작을 찾아 실행하고, Ctrl+Enter 로 단축키를 바꾼다.
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Kbd } from '@astryxdesign/core/Kbd';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ACTIONS, canRun, runAction } from './actions.js';
import { call } from './api.js';
import { isTouch, useNarrow } from './narrow.js';
import { NONE, comboOf, effective, rebind } from './shortcuts.js';
import { act, useHub } from './store.js';
import { toast } from './toasts.js';

const PALETTE = { id: 'palette', label: '명령 팔레트' };
const nameOf = (id) => [...ACTIONS, PALETTE].find((action) => action.id === id)?.label;

export function Palette({ onClose }) {
  const { state } = useHub();
  const custom = state.settings.shortcuts;
  const [words, setWords] = useState('');
  const [at, setAt] = useState(0);
  const [binding, setBinding] = useState(null); // 키를 바꾸는 중인 동작
  const [why, setWhy] = useState(null);
  const list = useRef(null);
  const narrow = useNarrow();
  const [touch] = useState(isTouch); // 손가락으로 쓰면 화면 키보드가 목록을 가리지 않게, 찾기 칸이 아니라 목록에 초점을 둔다
  const keys = effective(custom);
  const wanted = words.replace(/\s+/g, '').toLowerCase();
  // 지금 할 수 있는 것이 먼저다. 할 수 없는 것도 키는 바꿀 수 있다
  const found = [...ACTIONS, PALETTE].filter(({ label, hint }) => `${label}${hint ?? ''}`.replace(/\s+/g, '').toLowerCase().includes(wanted)).sort((a, b) => Number(canRun(b.id)) - Number(canRun(a.id)));
  const now = found[Math.min(at, found.length - 1)];
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [at, words]);

  const run = (action) => { if (action === PALETTE || !canRun(action.id)) return; onClose(); setTimeout(() => runAction(action.id)); };
  const save = async (combo) => {
    const result = rebind(custom, binding.id, combo);
    if (result.problem) { setWhy(result.problem); return; }
    if (await act(() => call('/settings', { shortcuts: result.next }))) toast({ title: `${binding.label}: ${combo === NONE ? '키 없음' : combo}`, text: result.lost && `${nameOf(result.lost)} 의 키는 없어졌습니다`, ms: 4000, key: 'bound' });
    setBinding(null); setWhy(null);
  };
  const onKeyDown = (event) => {
    if (binding) {
      if (['Alt', 'Shift', 'Control'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.key === 'Escape') { setBinding(null); setWhy(null); return; }
      if (event.key === 'Backspace' || event.key === 'Delete') { save(NONE); return; }
      const combo = comboOf(event);
      if (combo) save(combo); else setWhy('Alt 와 글자나 숫자를 함께 눌러 주세요');
      return;
    }
    if (event.nativeEvent.isComposing || !found.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setAt((Math.min(at, found.length - 1) + (event.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length); }
    if (event.key === 'Enter') { event.preventDefault(); if (event.ctrlKey) setBinding(now); else run(now); }
  };
  return (
    <Dialog isOpen onOpenChange={onClose} width={600} padding={0} position={narrow ? { top: 'calc(env(safe-area-inset-top, 0px) + 16px)', start: 'max(16px, calc(50% - 300px))' } : { top: 110, start: 'calc(50% - 300px)' }} aria-label="명령 팔레트">
      <div className="palette" onKeyDown={onKeyDown}>
        <div className="q"><TextInput label="할 일" isLabelHidden hasAutoFocus={!touch} placeholder="할 일을 입력하세요" value={words} onChange={(text) => { setWords(text); setAt(0); }} role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={now && `palette-${now.id}`} /></div>
        <div className="hits" id="palette-list" role="listbox" aria-label="동작" ref={list} tabIndex={touch ? -1 : undefined} data-autofocus={touch ? '' : undefined}>
          {found.map((action, index) => (
            <div key={action.id} id={`palette-${action.id}`} role="option" className="hit" aria-selected={action === now} style={canRun(action.id) ? undefined : { opacity: 0.5 }} onMouseMove={() => { if (!binding) setAt(index); }} onClick={() => run(action)}>
              {action.label} {action.hint && <small>{action.hint}</small>}
              <span className="end">{binding === action ? <span className="tone-ask">새 키를 누르세요</span> : keys[action.id] && <Kbd keys={keys[action.id].toLowerCase()} />}</span>
            </div>
          ))}
          {!found.length && <p className="quiet pad">맞는 동작이 없습니다</p>}
        </div>
        <div className="foot" role="status">{why ? <span className="tone-ask">{why}</span> : binding ? 'Alt + 글자나 숫자 · Backspace 키 없애기 · Esc 그만두기' : touch ? '누르면 실행합니다. 바깥을 누르면 닫힙니다' : 'Enter 실행 · Ctrl+Enter 단축키 바꾸기 · Esc 닫기'}</div>
      </div>
    </Dialog>
  );
}
