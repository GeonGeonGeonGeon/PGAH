// 오른쪽 아래에 잠깐 뜨는 알림. 어디서든 부르고 Notifier.jsx 가 그린다.
let list = [];
let nextId = 1;
const listeners = new Set();
const tell = () => { for (const listener of listeners) listener(); };

export const toasts = { subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); }, get: () => list };
export function dismiss(id) { list = list.filter((item) => item.id !== id); tell(); }
export const dismissKey = (key) => { for (const item of list) if (item.key === key) dismiss(item.id); };
// { title, text, tone: 'need' | 'error' | null, actions: [{ label, run, primary }], ms: 0 이면 직접 닫을 때까지, key: 같은 것은 하나만, onClose: 닫기를 누른 때 }
export function toast(item) {
  const id = nextId; nextId += 1;
  list = [...list.filter((other) => !item.key || other.key !== item.key), { ms: 6000, actions: [], ...item, id }].slice(-4);
  tell();
  return id;
}
export const problem = (text) => toast({ title: '하지 못했습니다', text, tone: 'error', ms: 9000, key: `problem:${text}` });
