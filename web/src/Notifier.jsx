// 답할 것이 새로 생기거나 쓴 금액이 정한 금액을 넘으면 알린다: 화면 카드, 탭이 가려져 있으면 브라우저 알림과 소리.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { isTouch } from './narrow.js';
import { dollars } from './format.js';
import { currentRoute, go, useRoute } from './route.js';
import { useHub } from './store.js';
import { readStored, writeStored } from './stored.js';
import { dismiss, dismissKey, toast, toasts } from './toasts.js';
import { openTodo } from './todos.js';

let sound = null;
function beep() {
  try {
    sound ??= new AudioContext();
    for (const [index, tone] of [659, 880].entries()) {
      const [note, volume] = [sound.createOscillator(), sound.createGain()];
      const at = sound.currentTime + index * 0.16;
      note.frequency.value = tone;
      volume.gain.setValueAtTime(0.12, at);
      volume.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
      note.connect(volume).connect(sound.destination);
      note.start(at);
      note.stop(at + 0.32);
    }
  } catch { /* 소리를 낼 수 없는 환경이면 조용히 넘긴다 */ }
}
let allowed = true;
// 브라우저 알림 허락은 무언가를 누른 때에만 물을 수 있다
// 휴대폰의 브라우저는 이 방식의 알림을 띄우려 하면 오류를 내므로 묻지도 띄우지도 않는다
export function askPermission() { if (allowed && !isTouch() &&'Notification' in window && Notification.permission === 'default') Notification.requestPermission(); }

const title = (todo) => (todo.kind === 'done' ? '결과가 왔습니다' : todo.kind === 'failure' ? '실패했습니다' : '답할 것이 생겼습니다');

// 탭이 가려져 있을 때만 띄우는 브라우저 알림. 띄웠으면 true
function popUp(notify, heading, { body, tag, open }) {
  if (!document.hidden || !notify.browser || isTouch() || !('Notification' in window) || Notification.permission !== 'granted') return false;
  const card = new Notification(heading, { body, tag });
  card.onclick = () => { window.focus(); open(); card.close(); };
  return true;
}

// 정한 금액을 넘었다고 알린다. over = { unit, amount, start } 이고 넘지 않았으면 없다. 기간과 금액마다 한 번이라, 알린 것을 브라우저에 적어 새로 고쳐도 되풀이하지 않는다.
// 꺼진 알림 설정 때문에 아무것도 띄우지 못했으면 적지 않는다. 볼 수 있게 되면 그때 알린다
const OVER = 'over-budget';
const KEEP = 20;
export function tellOver(over, notify) {
  if (!over) { dismissKey(OVER); return false; }
  const key = `${over.unit}:${over.amount}:${over.start}`;
  const told = readStored(OVER, []);
  if (told.includes(key)) return false;
  const heading = '정한 금액을 넘었습니다';
  const text = `${over.unit === 'week' ? '이번 주에' : '오늘'} 쓴 금액이 정해 둔 ${dollars(over.amount)}보다 많습니다. AI의 일은 멈추지 않고 계속됩니다.`;
  const open = () => go('/usage');
  if (notify.card) toast({ title: heading, text, tone: 'need', ms: isTouch() ? HOME_MS : 0, key: OVER, actions: [{ label: '사용량 보기', primary: true, run: open }] });
  const popped = popUp(notify, heading, { body: text, tag: `${OVER}:${key}`, open });
  const rang = document.hidden && notify.sound;
  if (rang) beep();
  if (!notify.card && !popped && !rang) return false;
  writeStored(OVER, [...told, key].slice(-KEEP));
  return true;
}

const HOME_MS = 8000; // 홈에는 같은 줄이 목록에 바로 생기므로 카드는 잠깐만 보인다. 휴대폰에서는 카드가 위쪽 단추를 가리고, 남은 수는 아래 '답할 것' 에 보인다
export function Notifier() {
  const { state } = useHub();
  const list = useSyncExternalStore(toasts.subscribe, toasts.get);
  const seen = useRef(null);
  const route = useRoute();
  const todos = state?.todos;
  const notify = state?.settings.notify;

  useEffect(() => {
    if (!todos) return;
    allowed = notify.browser;
    const fresh = seen.current ? todos.filter((todo) => !seen.current.has(todo.key)) : [];
    seen.current = new Set(todos.map((todo) => todo.key));
    for (const item of toasts.get()) if (item.todo && !seen.current.has(item.todo)) dismiss(item.id);
    if (!fresh.length) return;
    const { view, id } = currentRoute();
    for (const todo of fresh) {
      const text = `${todo.issue}\n${todo.label} · ${todo.text}`;
      if (notify.card && (document.hidden || id !== todo.issueId)) toast({ title: title(todo), text, tone: todo.kind === 'failure' ? 'error' : 'need', ms: isTouch() || (view === 'home' && !document.hidden) ? HOME_MS : 0, todo: todo.key, issueId: todo.issueId, key: todo.key, actions: [{ label: '열기', primary: true, run: () => openTodo(todo) }, { label: '나중에' }] });
      popUp(notify, title(todo), { body: text, tag: todo.key, open: () => openTodo(todo) });
    }
    if (document.hidden && notify.sound) beep();
  }, [todos, notify]);

  // 넘은 것 자체는 그대로인데 탭이 가려지거나 설정이 바뀌어 이제 알릴 수 있게 될 수도 있어, 자료가 올 때마다 본다
  useEffect(() => { if (state) tellOver(state.overBudget, state.settings.notify); }, [state]);

  // 그 문제를 열었으면 알림은 할 일을 다 했다
  useEffect(() => { for (const item of toasts.get()) if (item.todo && item.issueId === route.id) dismiss(item.id); }, [route]);

  return <div className="toasts" role="status">{list.map((item) => <Toast key={item.id} item={item} />)}</div>;
}

const TONE = { need: ' need', error: ' bad' };
function Toast({ item }) {
  useEffect(() => { if (!item.ms) return undefined; const timer = setTimeout(() => dismiss(item.id), item.ms); return () => clearTimeout(timer); }, [item]);
  return (
    <div className={`box${TONE[item.tone] ?? ''}`}>
      <b>{item.title}</b>
      {item.text && <p>{item.text}</p>}
      <div className="acts" style={item.ms && item.ms <= 4000 && !item.actions.length ? { display: 'none' } : undefined}>
        {item.actions.map(({ label, run, primary }) => <Button key={label} size="sm" variant={primary ? 'primary' : 'secondary'} label={label} onClick={() => { dismiss(item.id); run?.(); }} />)}
        {(!item.ms || item.ms > 4000) && !item.actions.some((action) => action.label === '나중에') && <Button size="sm" variant="ghost" label="닫기" onClick={() => { dismiss(item.id); item.onClose?.(); }} />}
      </div>
    </div>
  );
}
