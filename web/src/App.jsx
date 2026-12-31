import { useEffect, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { IconButton } from '@astryxdesign/core/IconButton';
import { useActions } from './actions.js';
import { call } from './api.js';
import { Changes } from './Changes.jsx';
import { focusInput } from './Composer.jsx';
import { FirstRun, showAdd } from './FirstRun.jsx';
import { Guard } from './Guard.jsx';
import { Home } from './Home.jsx';
import { Icon } from './icons.jsx';
import { Issue } from './Issue.jsx';
import { useKeys } from './keys.js';
import { MdReader } from './MdReader.jsx';
import { closeDrawer, useHints, useKeyboard, useNarrow, usePanel } from './narrow.js';
import { Notifier } from './Notifier.jsx';
import { Pair } from './Pair.jsx';
import { Keyed } from './parts.jsx';
import { Palette } from './Palette.jsx';
import { Bar } from './Phone.jsx';
import { ProjectDialogs, focusAdd, openAdd, useNewProject } from './Projects.jsx';
import { RestartBar } from './RestartBar.jsx';
import { go, useRoute } from './route.js';
import { Settings } from './Settings.jsx';
import { Sidebar, moveInList } from './Sidebar.jsx';
import { clearRestart, connect, current, loseRestart, useHub } from './store.js';
import { writeStored } from './stored.js';
import { dismiss, dismissKey, problem, toast, toasts } from './toasts.js';
import { nextTodo, stepRunning } from './todos.js';
import { Trains } from './Trains.jsx';
import { useUpdateNews } from './Updates.jsx';
import { UsagePage } from './Usage.jsx';

function Rail({ view, count }) {
  const item = (id, icon, label, onClick, on = false, rest = {}) => <span className={on ? 'here' : undefined}><IconButton size="md" variant="ghost" icon={<Icon name={icon} />} label={label} aria-current={on ? 'page' : undefined} onClick={onClick} {...rest} /></span>;
  return (
    <div className="rail" role="navigation" aria-label="바로 가기">
      <Keyed id="home">{item('home', 'home', '홈', goHome, view === 'home')}</Keyed>
      <Keyed id="new">{item('new', 'plus', '새 요청', newRequest, false, { variant: 'primary' })}</Keyed>
      <Keyed id="next-todo">{count > 0 && <span className="count">{count}</span>}{item('next', 'inbox', `다음 답할 것${count ? ` (${count}개)` : ''}`, nextTodo)}</Keyed>
      <span className="gap" />
      <Keyed id="trains">{item('trains', 'train', '순환선', () => go('/trains'), view === 'trains')}</Keyed>
      <Keyed id="usage">{item('usage', 'chart', '사용량', () => go('/usage'), view === 'usage')}</Keyed>
      <Keyed id="md">{item('md', 'doc', 'MD 리더', () => go('/md'), view === 'md')}</Keyed>
      <Keyed id="settings">{item('settings', 'gear', '설정', () => go('/settings'), view === 'settings')}</Keyed>
    </div>
  );
}
// 프로젝트가 없으면 요청할 곳이 없어, 홈에 보이는 프로젝트 추가로 간다
const hasProject = () => current().state.projects.length > 0;
const goHome = () => (hasProject() ? go('/') : showAdd());
const newRequest = () => { if (!hasProject()) { showAdd(); focusAdd(); return; } focusInput(); go('/'); };

// 빌드 후 재시작이 어디까지 됐는지 알린다
const RESTARTED = 'pgah:restarted';
// 까닭이 바로 보이게, 터미널의 글자색 기호와 빌드 오류 앞의 진행 기록을 뺀다
const why = (output = '') => output.replace(/\u001b\[[\d;]*m/g, '').replace(/^[^]*?error during build:/, '').trim() || '알 수 없음';
const LOST_MS = 60_000; // 보통 몇 초면 돌아온다. 앞 서버가 꺼지기를 30초까지 기다렸다가 켜므로(scripts/restart.js) 그보다 길게 둔다
function useRestartNews(restart, online) {
  useEffect(() => {
    if (!restart) return;
    if (restart.state === 'building') toast({ title: '화면을 새로 빌드하는 중', text: '실행 중인 일은 끊기지 않습니다', ms: 0, key: 'restart' });
    if (restart.state === 'restarting') { sessionStorage.setItem(RESTARTED, '1'); toast({ title: '허브를 다시 켜는 중', ms: 0, key: 'restart' }); }
    // 화면을 빌드하지 못했거나 서버 코드가 깨져 있을 때. 어느 쪽인지는 output 에 있다
    if (restart.state === 'failed') { sessionStorage.removeItem(RESTARTED); toast({ title: '재시작하지 못했습니다', text: `문제가 있어 지금 켜진 서버를 그대로 둡니다. 까닭:\n${why(restart.output)}`, tone: 'error', ms: 0, key: 'restart' }); clearRestart(); }
    if (restart.state === 'lost') dismissKey('restart');
  }, [restart]);
  // 서버가 꺼진 채로 남으면 소식이 오지 않는다. 그때는 화면이 스스로 알린다
  const away = restart?.state === 'restarting' || (restart?.state === 'building' && !online);
  useEffect(() => { if (!away) return undefined; const timer = setTimeout(loseRestart, LOST_MS); return () => clearTimeout(timer); }, [away]);
  useEffect(() => {
    if (!online || restart || !sessionStorage.getItem(RESTARTED)) return;
    sessionStorage.removeItem(RESTARTED);
    toast({ title: '새로 빌드해 다시 켰습니다', ms: 4000, key: 'restart' });
  }, [online, restart]);
}

const Notice = (props) => <div className="notice" style={{ position: 'fixed', top: 8, left: '50%', transform: 'translateX(-50%)', zIndex: 60, borderRadius: 'var(--radius-container)', background: 'var(--page)' }}><Banner {...props} /></div>;

const NAMES = { home: '홈', issue: '문제 화면', changes: '변경 파일 화면', md: 'MD 리더', trains: '순환선', usage: '사용량 화면', settings: '설정' };
// 고장 난 창과 알림의 안내를 닫으면 그것을 띄운 값도 지운다. 두 이름은 Projects.jsx 의 ADDING 과 REMOVING 이다
const closeProjects = () => { writeStored('~project-adding', null); writeStored('~project-removing', null); };
const closeToasts = () => { for (const item of toasts.get()) dismiss(item.id); };

export function App() {
  const hub = useHub();
  const { state, online, failed, restart, updating, pair } = hub;
  const route = useRoute();
  const narrow = useNarrow();
  const [leftHidden] = usePanel('left');
  const [palette, setPalette] = useState(false);
  const [, choose] = useNewProject();
  useEffect(connect, []);
  useKeys();
  useKeyboard();
  useHints();
  useEffect(closeDrawer, [route, narrow]);
  useRestartNews(restart, online);
  useUpdateNews();

  const home = state?.projects.find((project) => project.isHub);
  const ready = Boolean(state?.roles); // AI 를 고르기 전에는 첫 실행만 보인다. 프로젝트가 없으면 홈 자리만 바뀐다
  useActions(ready ? {
    home: goHome, new: newRequest, input: newRequest, 'new-hub': home ? () => { choose(home.id); newRequest(); } : null,
    'next-todo': nextTodo, 'next-running': () => stepRunning(1), 'prev-running': () => stepRunning(-1), palette: () => setPalette(true), trains: () => go('/trains'), usage: () => go('/usage'), md: () => go('/md'), 'add-project': openAdd, settings: () => go('/settings'),
    restart: () => call('/system/restart', {}).catch((error) => problem(error.message)), move: moveInList,
  } : {}, { base: true });

  const count = state?.todos.length ?? 0;
  const title = state?.issues.find((issue) => issue.id === route.id)?.title;
  useEffect(() => { document.title = `${count ? `(${count}) ` : ''}${title ? `${title} · ` : ''}에이전트 허브`; }, [count, title]);

  if (pair) return <div className="app"><Pair /></div>;
  if (!state) return <div className="app"><main className="main"><div className="body quiet">{failed ?? '허브에 연결하는 중'}</div></main></div>;
  const here = JSON.stringify(route); // 화면을 옮기면 앞 화면의 오류 안내를 거둔다
  const notifier = <Guard name="알림" at="toasts" of={here} onClose={closeToasts}><Notifier /></Guard>;
  if (!ready) return <div className="app"><FirstRun />{notifier}</div>;
  const { view, id } = route;
  const restartBar = <Guard name="재시작 막대" at="strip" of={here}><RestartBar /></Guard>;
  return (
    <div className="frame">
      {!narrow && restartBar}
      <div className={`app at-${view}`}>
        {narrow && restartBar}
        <Guard name="바로 가기" at="rail-off" of={here}>{narrow ? <Bar view={view} count={count} /> : <Rail view={view} count={count} />}</Guard>
        {['home', 'issue', 'trains', 'usage', 'settings'].includes(view) && <Guard name="목록" at={narrow ? 'float' : 'left-off'} of={`${here} ${leftHidden}`} isHidden={narrow && leftHidden} onClose={narrow ? closeDrawer : null}><Sidebar /></Guard>}
        <Guard name={NAMES[view]} at="main" of={here}>{view === 'home' ? (state.projects.length ? <Home /> : <FirstRun />) : view === 'issue' ? <Issue key={id} id={id} /> : view === 'changes' ? <Changes key={id} id={id} file={route.file} /> : view === 'md' ? <MdReader /> : view === 'trains' ? <Trains /> : view === 'usage' ? <UsagePage /> : <Settings />}</Guard>
      </div>
      {updating ? <Notice status="info" title={`${updating} 으로 업데이트하는 중입니다. 쓰던 글은 그대로 남습니다`} /> : restart?.state === 'lost' ? <Notice status="error" role="alert" title="허브가 다시 켜지지 않았습니다" description="허브 폴더의 start.bat 을 실행해 켜 주세요. 켜지면 이 화면은 저절로 이어집니다. 켜지지 않으면 data/logs 폴더의 start.log 에 까닭이 적혀 있습니다." /> : !online && !restart && <Notice status="warning" title="허브와 연결이 끊겼습니다. 다시 이어지기를 기다립니다" />}
      <Guard name="프로젝트 창" at="float" of={here} onClose={closeProjects}><ProjectDialogs /></Guard>
      {palette && <Guard name="명령 찾기" at="float" of={here} onClose={() => setPalette(false)}><Palette onClose={() => setPalette(false)} /></Guard>}
      {notifier}
    </div>
  );
}
