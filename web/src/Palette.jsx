// 명령 팔레트. 모든 동작을 찾아 실행하고, 오른쪽의 키를 누르거나 Ctrl+Enter 로 단축키를 바꾼다.
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@astryxdesign/core/Dialog';
import { TextInput } from '@astryxdesign/core/TextInput';
import { KEYED, PALETTE, canRun, runAction } from './actions.js';
import { isTouch, useNarrow } from './narrow.js';
import { HOW, KeyCell, useRebind } from './Shortcuts.jsx';

export function Palette({ onClose }) {
  const rebinder = useRebind();
  const { binding, why, start, wasStopped } = rebinder;
  const [words, setWords] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef(null);
  const narrow = useNarrow();
  const [touch] = useState(isTouch); // 손가락으로 쓰면 화면 키보드가 목록을 가리지 않게, 찾기 칸이 아니라 목록에 초점을 둔다
  const wanted = words.replace(/\s+/g, '').toLowerCase();
  // 지금 할 수 있는 것이 먼저다. 할 수 없는 것도 키는 바꿀 수 있다
  const found = KEYED.filter(({ label, hint }) => `${label}${hint ?? ''}`.replace(/\s+/g, '').toLowerCase().includes(wanted)).sort((a, b) => Number(canRun(b.id)) - Number(canRun(a.id)));
  const now = found[Math.min(at, found.length - 1)];
  // 마우스로 가리켰을 때는 목록을 밀지 않는다. 밀리면 누르려던 키가 비껴 나가 그 줄의 동작이 실행된다
  const pointed = useRef(false);
  useEffect(() => { if (!pointed.current) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); pointed.current = false; }, [at, words]);

  const run = (action) => { if (action === PALETTE || !canRun(action.id)) return; onClose(); setTimeout(() => runAction(action.id)); };
  // 새 키를 기다리는 동안 누른 키는 여기까지 오지 않는다(keys.js: waitKey)
  const onKeyDown = (event) => {
    if (event.nativeEvent.isComposing || !found.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setAt((Math.min(at, found.length - 1) + (event.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length); }
    if (event.key === 'Enter') { event.preventDefault(); if (event.ctrlKey) start(now.id); else run(now); }
  };
  return (
    <Dialog isOpen onOpenChange={onClose} width={600} padding={0} position={narrow ? { top: 'calc(env(safe-area-inset-top, 0px) + 16px)', start: 'max(16px, calc(50% - 300px))' } : { top: 110, start: 'calc(50% - 300px)' }} aria-label="명령 팔레트">
      <div className="palette" onKeyDown={onKeyDown}>
        <div className="q"><TextInput label="할 일" isLabelHidden hasAutoFocus={!touch} placeholder="할 일을 입력하세요" value={words} onChange={(text) => { setWords(text); setAt(0); }} role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={now && `palette-${now.id}`} /></div>
        <div className="hits" id="palette-list" role="listbox" aria-label="동작" ref={list} tabIndex={touch ? -1 : undefined} data-autofocus={touch ? '' : undefined}>
          {found.map((action, index) => (
            // 다른 곳을 눌러 기다림을 푼 것이면 그 줄의 동작은 실행하지 않는다
            <div key={action.id} id={`palette-${action.id}`} role="option" className="hit" aria-selected={action === now} onMouseMove={() => { if (!binding && index !== at) { pointed.current = true; setAt(index); } }} onClick={() => { if (!binding && !wasStopped()) run(action); }}>
              <span className="name" style={canRun(action.id) ? undefined : { opacity: 0.5 }}>{action.label} {action.hint && binding !== action.id && <small>{action.hint}</small>}</span>
              <KeyCell action={action} rebinder={rebinder} inList />
            </div>
          ))}
          {!found.length && <p className="quiet pad">맞는 동작이 없습니다</p>}
        </div>
        <div className="foot" role="status">{why ? <span className="tone-ask">{why}</span> : binding ? HOW : touch ? '누르면 실행합니다. 바깥을 누르면 닫힙니다' : 'Enter 실행 · 오른쪽 키를 누르거나 Ctrl+Enter 로 단축키 바꾸기 · Esc 닫기'}</div>
      </div>
    </Dialog>
  );
}
