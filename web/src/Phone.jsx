// 좁은 화면에만 있는 것: 아래쪽 단추 줄과, 가운데 위로 밀려 나오는 칸.
import { runAction } from './actions.js';
import { Icon } from './icons.jsx';
import { closeDrawer, usePanel } from './narrow.js';

const TABS = [
  { id: 'home', icon: 'home', name: '홈' }, { id: 'new', icon: 'plus', name: '새 요청' }, { id: 'next-todo', icon: 'inbox', name: '답할 것' },
  { id: 'trains', icon: 'train', name: '순환선' }, { id: 'settings', icon: 'gear', name: '설정' }, { id: 'palette', icon: 'more', name: '더보기' },
];
export function Bar({ view, count }) {
  const [hidden, setHidden] = usePanel('left');
  return (
    <nav className="tabs" aria-label="바로 가기">
      <button type="button" className={hidden ? undefined : 'on'} aria-expanded={!hidden} onClick={() => setHidden(!hidden)}><Icon name="left" size={20} />목록</button>
      {TABS.map(({ id, icon, name }) => (
        <button key={id} type="button" className={hidden && view === id ? 'on' : undefined} aria-current={view === id ? 'page' : undefined} aria-label={id === 'next-todo' && count ? `${name} ${count}개` : undefined} onClick={() => { closeDrawer(); runAction(id); }}>
          <Icon name={icon} size={20} />{id === 'next-todo' && count > 0 && <span className="count">{count}</span>}{name}
        </button>
      ))}
    </nav>
  );
}

// 줄을 고르면 닫힌다. 이미 보고 있는 것을 골라 화면이 바뀌지 않을 때도 그렇다
export function Drawer({ side, label, children }) {
  return (
    <>
      <button type="button" className="scrim" aria-label={`${label} 닫기`} onClick={closeDrawer} />
      <aside className={`${side === 'left' ? 'side' : 'right'} drawer`} aria-label={label} onClick={(event) => { if (event.target.closest('[data-row]')) closeDrawer(); }}>{children}</aside>
    </>
  );
}
