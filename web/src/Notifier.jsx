// 답할 것이 새로 생기면 알린다: 화면 카드, 탭이 가려져 있으면 브라우저 알림과 소리. 탭 제목의 개수도 여기서 고친다.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { isTouch } from './narrow.js';
import { currentRoute, useRoute } from './route.js';
import { useHub } from './store.js';
import { dismiss, toast, toasts } from './toasts.js';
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
      if (document.hidden && notify.browser && !isTouch() &&'Notification' in window && Notification.permission === 'granted') {
        const card = new Notification(title(todo), { body: text, tag: todo.key });
        card.onclick = () => { window.focus(); openTodo(todo); card.close(); };
      }
    }
    if (document.hidden && notify.sound) beep();
  }, [todos, notify]);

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
