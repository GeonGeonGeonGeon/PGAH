import { useEffect, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { IconButton } from '@astryxdesign/core/IconButton';
import { useActions } from './actions.js';
import { call } from './api.js';
import { Changes } from './Changes.jsx';
import { focusInput } from './Composer.jsx';
import { FirstRun } from './FirstRun.jsx';
import { Home, useNewProject } from './Home.jsx';
import { Icon } from './icons.jsx';
import { Issue } from './Issue.jsx';
import { useKeys } from './keys.js';
import { MdReader } from './MdReader.jsx';
import { Notifier } from './Notifier.jsx';
import { Keyed } from './parts.jsx';
import { Palette } from './Palette.jsx';
import { go, useRoute } from './route.js';
import { Settings } from './Settings.jsx';
import { Sidebar, moveInList } from './Sidebar.jsx';
import { clearRestart, connect, useHub } from './store.js';
import { problem, toast } from './toasts.js';
import { nextTodo, stepRunning } from './todos.js';
import { useUpdateNews } from './Updates.jsx';

function Rail({ view, count }) {
  const item = (id, icon, label, onClick, on = false, rest = {}) => <span className={on ? 'here' : undefined}><IconButton size="md" variant="ghost" icon={<Icon name={icon} />} label={label} aria-current={on ? 'page' : undefined} onClick={onClick} {...rest} /></span>;
  return (
    <div className="rail" role="navigation" aria-label="바로 가기">
      <Keyed id="home">{item('home', 'home', '홈', () => go('/'), view === 'home')}</Keyed>
      <Keyed id="new">{item('new', 'plus', '새 요청', newRequest, false, { variant: 'primary' })}</Keyed>
      <Keyed id="next-todo">{count > 0 && <span className="count">{count}</span>}{item('next', 'inbox', `다음 답할 것${count ? ` (${count}개)` : ''}`, nextTodo)}</Keyed>
      <span className="gap" />
      {item('md', 'doc', 'MD 리더', () => go('/md'), view === 'md')}
      {item('settings', 'gear', '설정', () => go('/settings'), view === 'settings')}
    </div>
  );
}
const newRequest = () => { focusInput(); go('/'); };

// 빌드 후 재시작이 어디까지 됐는지 알린다
const RESTARTED = 'pgah:restarted';
function useRestartNews(restart, online) {
  useEffect(() => {
    if (!restart) return;
    if (restart.state === 'building') toast({ title: '화면을 새로 빌드하는 중', text: '실행 중인 일은 끊기지 않습니다', ms: 0, key: 'restart' });
    if (restart.state === 'restarting') { sessionStorage.setItem(RESTARTED, '1'); toast({ title: '허브를 다시 켜는 중', ms: 0, key: 'restart' }); }
    if (restart.state === 'failed') { toast({ title: '빌드하지 못해 그대로 둡니다', text: restart.output, tone: 'error', ms: 0, key: 'restart' }); clearRestart(); }
  }, [restart]);
  useEffect(() => {
    if (!online || restart || !sessionStorage.getItem(RESTARTED)) return;
    sessionStorage.removeItem(RESTARTED);
    toast({ title: '새로 빌드해 다시 켰습니다', ms: 4000, key: 'restart' });
  }, [online, restart]);
}

const Notice = (props) => <div style={{ position: 'fixed', top: 8, left: '50%', transform: 'translateX(-50%)', zIndex: 60 }}><Banner {...props} /></div>;

export function App() {
  const hub = useHub();
  const { state, online, failed, restart, updating } = hub;
  const route = useRoute();
  const [palette, setPalette] = useState(false);
  const [, choose] = useNewProject();
  useEffect(connect, []);
  useKeys();
  useRestartNews(restart, online);
  useUpdateNews();

  const home = state?.projects.find((project) => project.isHub);
  const ready = Boolean(state?.roles && state.projects.length);
  useActions(ready ? {
    home: () => go('/'), new: newRequest, input: newRequest, 'new-hub': home ? () => { choose(home.id); newRequest(); } : null,
    'next-todo': nextTodo, 'next-running': () => stepRunning(1), 'prev-running': () => stepRunning(-1), palette: () => setPalette(true), md: () => go('/md'), settings: () => go('/settings'),
    restart: () => call('/system/restart', {}).catch((error) => problem(error.message)), move: moveInList,
  } : {}, { base: true });

  const count = state?.todos.length ?? 0;
  const title = state?.issues.find((issue) => issue.id === route.id)?.title;
  useEffect(() => { document.title = `${count ? `(${count}) ` : ''}${title ? `${title} · ` : ''}에이전트 허브`; }, [count, title]);

  if (!state) return <div className="app"><main className="main"><div className="body quiet">{failed ?? '허브에 연결하는 중'}</div></main></div>;
  if (!ready) return <div className="app"><FirstRun /><Notifier /></div>;
  const { view, id } = route;
  return (
    <>
      <div className={`app at-${view}`}>
        <Rail view={view} count={count} />
        {['home', 'issue', 'settings'].includes(view) && <Sidebar />}
        {view === 'home' ? <Home /> : view === 'issue' ? <Issue key={id} id={id} /> : view === 'changes' ? <Changes key={id} id={id} file={route.file} /> : view === 'md' ? <MdReader /> : <Settings />}
      </div>
      {updating ? <Notice status="info" title={`${updating} 으로 업데이트하는 중입니다. 쓰던 글은 그대로 남습니다`} /> : !online && !restart && <Notice status="warning" title="허브와 연결이 끊겼습니다. 다시 이어지기를 기다립니다" />}
      {palette && <Palette onClose={() => setPalette(false)} />}
      <Notifier />
    </>
  );
}
