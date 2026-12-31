// 단축키 바꾸기. 새 키를 기다리는 일(useRebind)과 키 단추(KeyCell)는 설정과 명령 팔레트가 함께 쓰고, 설정의 '단축키' 상자도 여기에 있다.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Kbd } from '@astryxdesign/core/Kbd';
import { KEYED } from './actions.js';
import { call } from './api.js';
import { waitKey } from './keys.js';
import { isTouch } from './narrow.js';
import { Fold } from './parts.jsx';
import { DEFAULTS, NONE, comboOf, effective, rebind } from './shortcuts.js';
import { act, current, useHub } from './store.js';
import { problem, toast } from './toasts.js';

const nameOf = (id) => KEYED.find((action) => action.id === id)?.label ?? '지금은 없는 동작';
export const HOW = 'Alt + 글자나 숫자(Shift 를 더해도 됨) · Backspace 키 없애기 · Esc 그만두기';
const UNDO_MS = 8000;
const saved = () => current().state.settings.shortcuts;
// 저장은 전체를 보낸다. 앞의 저장이 끝난 뒤의 값에 이어서 바꿔야 빨리 두 번 바꿔도 앞의 것이 지워지지 않는다. change 는 { next } 나 { problem } 을 준다
let last = Promise.resolve();
function store(change, news) {
  last = last.then(async () => {
    const before = saved();
    const result = change(before);
    if (result.problem) { problem(result.problem); return; }
    if (!await act(() => call('/settings', { shortcuts: result.next }))) return;
    toast({ key: 'bound', ms: UNDO_MS, ...news(result), actions: [{ label: '되돌리기', run: () => store(() => ({ next: before }), () => ({ title: '앞의 단축키로 되돌렸습니다' })) }] });
  });
}

export function useRebind() {
  const { state } = useHub();
  const custom = state.settings.shortcuts;
  const [binding, setBinding] = useState(null); // 새 키를 기다리는 동작의 id
  const [why, setWhy] = useState(null);
  const stopped = useRef(false); // 방금 누른 것이 기다림을 푸는 데 쓰였는지
  const stop = () => { setBinding(null); setWhy(null); };
  const start = (id) => { setWhy(null); setBinding(id); };
  const save = (combo) => {
    const refused = rebind(custom, binding, combo).problem;
    if (refused) { setWhy(refused); return; }
    stop();
    store((now) => rebind(now, binding, combo), ({ lost }) => ({ title: `${nameOf(binding)}: ${combo === NONE ? '키 없음' : combo}`, text: lost && `이 키를 쓰던 '${nameOf(lost)}' 의 키는 없어졌습니다` }));
  };
  const onKey = useRef(null);
  onKey.current = (event) => {
    // 기다리는 칸 안의 단추는 자판으로도 누를 수 있다
    if (event.key === 'Tab' || (!event.repeat && ['Enter', ' '].includes(event.key) && event.target.closest?.('[data-binding] button'))) { event.stopPropagation(); return; }
    event.preventDefault(); event.stopPropagation();
    if (event.repeat || ['Alt', 'Shift', 'Control', 'Meta'].includes(event.key)) return;
    if (event.key === 'Escape') { stop(); return; }
    if (event.key === 'Backspace' || event.key === 'Delete') { save(NONE); return; }
    const combo = comboOf(event);
    if (combo) save(combo); else setWhy('이 키는 쓸 수 없습니다. Alt 와 글자나 숫자를 함께 눌러 주세요');
  };
  // 아래의 onDown 보다 먼저 걸어, 누를 때마다 지운 뒤에 새로 적게 한다
  useEffect(() => {
    const clear = () => { stopped.current = false; };
    addEventListener('pointerdown', clear, true);
    return () => removeEventListener('pointerdown', clear, true);
  }, []);
  // 화면이 바뀌는 순간에 바로 풀리게 useEffect 를 쓰지 않는다. 늦게 풀리면 떠난 뒤에 누른 키가 새 키로 저장될 수 있다
  useLayoutEffect(() => {
    if (!binding) return undefined;
    const release = waitKey((event) => onKey.current(event));
    const isOut = (event) => !event.target.closest?.('[data-binding]');
    const onDown = (event) => { if (isOut(event)) { stopped.current = true; stop(); } };
    const onFocus = (event) => { if (isOut(event)) stop(); };
    addEventListener('pointerdown', onDown, true);
    addEventListener('focusin', onFocus);
    addEventListener('blur', stop); // 다른 창으로 갔다
    return () => { release(); removeEventListener('pointerdown', onDown, true); removeEventListener('focusin', onFocus); removeEventListener('blur', stop); };
  }, [binding]);
  return { custom, keys: effective(custom), binding, why, start, stop, save, wasStopped: () => stopped.current };
}

// 동작의 지금 키. 누르면 새 키를 기다린다. inList 는 팔레트처럼 초점이 찾기 칸에 머물러야 하는 곳이다
export function KeyCell({ action, rebinder, inList = false }) {
  const { keys, binding, start, stop, save } = rebinder;
  const combo = keys[action.id];
  const base = DEFAULTS[action.id];
  const on = binding === action.id;
  const tab = inList ? -1 : undefined;
  return (
    // 키 둘레를 눌러도 팔레트의 줄까지 가지 않아, 살짝 비껴 눌러도 그 동작이 실행되지 않는다
    <span className="keycell" onClick={(event) => event.stopPropagation()} data-binding={on ? '' : undefined} onMouseDown={(event) => { if (inList || event.target.closest('.keycell-more')) event.preventDefault(); }}>
      <button type="button" className={`keybtn${on ? ' on' : combo ? '' : ' none'}`} tabIndex={tab} aria-label={on ? `${action.label}: 새 키를 누르세요` : `${action.label} 단축키 바꾸기, 지금 ${combo ?? '키 없음'}`} title={on ? undefined : '눌러서 단축키 바꾸기'} onClick={() => (on ? stop() : start(action.id))}>
        {on ? '새 키를 누르세요' : combo ? <Kbd keys={combo.toLowerCase()} /> : '키 없음'}
      </button>
      {on && (
        <span className="keycell-more">
          {combo && action.id !== 'palette' && <Button size="sm" label="키 없애기" tabIndex={tab} onClick={() => save(NONE)} />}
          {base && base !== combo && <Button size="sm" label={`기본 키 ${base}`} tabIndex={tab} onClick={() => save(base)} />}
          <Button size="sm" variant="ghost" label="그만두기" tabIndex={tab} onClick={stop} />
        </span>
      )}
    </span>
  );
}

// 바꿀 수 없는 키. 듣는 곳은 keys.js 와 요청칸이다
const FIXED = [['alt+up', 'alt+down', '목록에서 위아래로'], ['alt+[', 'alt+]', '이전·다음 답변'], ['alt+pageup', 'alt+pagedown', '글 넘기기'], ['alt+home', 'alt+end', '글의 처음과 끝'], ['/', null, '문제 검색'], ['ctrl+enter', null, '쓴 글을 새 문제로']];

export function Shortcuts() {
  const rebinder = useRebind();
  const { custom, binding, why } = rebinder;
  const [asking, setAsking] = useState(false);
  const [touch] = useState(isTouch);
  const reset = () => { setAsking(false); store(() => ({ next: {} }), () => ({ title: '모든 단축키를 기본 키로 되돌렸습니다' })); };
  return (
    <section className="box shortcuts">
      <h2>단축키</h2>
      <p className="quiet">{touch ? '자판이 있는 PC 에서 쓰는 키입니다. 새 키는 PC 에서 정하고, 키를 없애거나 기본 키로 되돌리는 것은 여기서도 됩니다.' : '키를 누르면 바꿀 수 있습니다. Alt 를 누르고 있으면 화면의 단추마다 키가 보입니다.'}</p>
      <div className="rows key-rows">
        {KEYED.map((action) => (
          <div className="row" key={action.id}>
            <div className="grow">{action.label}{binding === action.id ? <div className="what" role="status">{why ? <span className="tone-ask">{why}</span> : touch ? '자판을 연결했으면 새 키를 누르세요' : 'Alt 와 글자나 숫자를 함께 누르세요'}</div> : action.hint && <div className="what">{action.hint}</div>}</div>
            <KeyCell action={action} rebinder={rebinder} />
          </div>
        ))}
      </div>
      <Fold title="바꿀 수 없는 키">
        <div className="rows">{FIXED.map(([one, two, what]) => <div className="row" key={one}><span className="grow">{what}</span><Kbd keys={one} />{two && <Kbd keys={two} />}</div>)}</div>
      </Fold>
      {Object.keys(custom).length > 0 && <div className="acts"><Button size="sm" label="모두 기본 키로 되돌리기" onClick={() => setAsking(true)} /></div>}
      {asking && <AlertDialog isOpen onOpenChange={() => setAsking(false)} width={460} title="모든 단축키를 기본 키로 되돌리기" description="바꾸거나 없앤 단축키를 모두 처음으로 돌립니다." actionLabel="되돌리기" cancelLabel="그만두기" onAction={reset} />}
    </section>
  );
}
