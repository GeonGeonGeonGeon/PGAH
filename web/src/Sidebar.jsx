// 왼쪽 목록: 프로젝트마다 완료하지 않은 문제, 그리고 완료한 것까지 담은 최근 작업.
import { useEffect, useRef, useState } from 'react';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Spinner } from '@astryxdesign/core/Spinner';
import { runAction, useActions } from './actions.js';
import { call } from './api.js';
import { CLOUD_HINT, CloudTag } from './Cloud.jsx';
import { date, groupOf, paidText, when } from './format.js';
import { Icon } from './icons.jsx';
import { useNarrow, usePanel } from './narrow.js';
import { ANSWER, Keyed, Mark, No, Progress, useTotal } from './parts.jsx';
import { Drawer } from './Phone.jsx';
import { askRemove, openAdd } from './Projects.jsx';
import { go, issuePath, useRoute } from './route.js';
import { useHub, useIssue } from './store.js';
import { useStored } from './stored.js';
import { problem } from './toasts.js';

// 폭을 끌어 바꾸고 접을 수 있는 왼쪽 자리. 변경 보기와 MD 리더도 자기 목록을 여기에 둔다. 맨 아래의 재시작 단추는 늘 보인다
export function SidePanel({ label, under = null, children }) {
  const narrow = useNarrow();
  const [hidden, setHidden] = usePanel('left');
  const panel = useResizable({ defaultSize: 270, minSize: 200, maxSize: 480, autoSaveId: 'pgah-left' });
  useActions({ 'toggle-left': () => setHidden(!hidden) });
  if (hidden) return null;
  const inside = <>{children}<div className="under-list">{under}<Restart /></div></>;
  if (narrow) return <Drawer side="left" label={label}>{inside}</Drawer>;
  return <><nav className="side" style={{ width: panel.size }} aria-label={label}>{inside}</nav><ResizeHandle resizable={panel} hasDivider isAlwaysVisible={false} label="왼쪽 패널 폭 바꾸기" /></>;
}

// 찾은 말을 도드라지게 한다. lead 가 있으면 앞을 줄여 찾은 말이 좁은 줄에서도 바로 보이게 한다
function Hit({ text, words, lead = null }) {
  const at = words ? text.search(new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')) : -1;
  if (at < 0) return text;
  const from = lead !== null && at > lead + 2 ? at - lead : 0;
  return <>{from > 0 && '…'}{text.slice(from, at)}<mark className="hit">{text.slice(at, at + words.length)}</mark>{text.slice(at + words.length)}</>;
}

// 첫 줄은 제목, 둘째 줄은 진행 상태와 기다리는 까닭이다. 한 줄에 함께 두면 좁을 때 제목이 거의 보이지 않는다.
// 까닭은 자리만큼만 보이고, 총 시간과 금액은 자리가 있는 줄(under)에만 적는다. 그래도 모자라면 금액이 먼저 빠진다. '답하면 풀림' 이 붙은 줄에서는 까닭에 자리를 내준다. 풍선 도움말에는 늘 모두 적는다.
// 검색한 줄이면 words 는 찾은 말이고 issue.found 는 어디에서 찾았는지다. 대화에서 찾았으면 그 말을 셋째 줄에 보인다. 옛 허브는 found 를 주지 않는다
function Row({ issue, sums = issue, isOn, under = false, end = null, words = '' }) {
  const found = words ? issue.found : null;
  const said = found?.in === 'message' && found.text ? found.text : null;
  const total = useTotal(sums.spent);
  const money = paidText(sums.paid);
  const hint = [issue.title, issue.cloud && CLOUD_HINT, [issue.progress, issue.why].filter(Boolean).join(' · '), issue.blocker?.needsMe && `막고 있는 작업이 내 답을 기다리는 중 · ${ANSWER}`, total && `AI가 일한 시간 ${total}`, money && (sums.paid.cost ? `쓴 금액 ${money}` : money), said && `대화에서 찾음: ${said}`].filter(Boolean).join('\n');
  return <button type="button" className={`line two${under ? ' under' : ''}${isOn ? ' on' : ''}${issue.heldAt ? ' held' : ''}`} data-row data-issue={issue.id} aria-current={isOn || undefined} title={hint} onClick={() => go(issuePath(issue.id))}>
    <Mark is={issue.mark} /><span className="lines"><span className="t">{found?.in === 'number' ? <span className="no"><mark className="hit">#{issue.id}</mark> </span> : <No id={issue.id} />}{found?.in === 'title' ? <Hit text={issue.title} words={words} /> : issue.title}</span><span className="info"><CloudTag of={issue} />{issue.heldAt && <span className="progress">보류</span>}<Progress of={issue} />{issue.blocker?.needsMe && <span className="progress tone-ask">답하면 풀림</span>}{issue.why && <span className="why">{issue.why}</span>}{under && (total || money) && !issue.blocker?.needsMe && <span className="e worked">{total && <span className="total">{total}</span>}{money && <span className="paid">{money}</span>}</span>}{end && <span className="e">{end}</span>}</span>{said && <span className="found"><b>대화</b> <Hit text={said} words={words} lead={12} /></span>}</span>
  </button>;
}

function Projects({ here }) {
  const { state } = useHub();
  const [folded, setFolded] = useStored('folded', []);
  if (!state.projects.length) return <p className="quiet pad">프로젝트가 없습니다. 추가하면 맡긴 일이 여기에 보입니다</p>;
  return state.projects.map((project) => {
    const own = state.issues.filter((issue) => issue.projectId === project.id);
    const issues = [...own.filter((issue) => !issue.heldAt), ...own.filter((issue) => issue.heldAt).sort((a, b) => a.heldAt - b.heldAt)];
    const shut = folded.includes(project.id);
    return (
      <div key={project.id}>
        <div className="head-row"><button type="button" className="line head" aria-expanded={!shut} title={project.path} onClick={() => setFolded((old) => (shut ? old.filter((id) => id !== project.id) : [...old, project.id]))}>
          <span aria-hidden="true">{shut ? '▸' : '▾'}</span><span className="t">{project.name}</span><span className="e">{project.missing ? '폴더 없음' : issues.length}</span>
        </button><button type="button" className="mini" title="프로젝트 제거 · 폴더와 기록은 남습니다" aria-label={`${project.name} 제거`} onClick={() => askRemove(project)}><Icon name="close" size={13} /></button></div>
        {!shut && issues.map((issue) => <Row key={issue.id} issue={issue} isOn={issue.id === here} under />)}
      </div>
    );
  });
}

// 목록은 드물게 다시 읽으므로, 완료하지 않은 문제의 총 시간과 금액은 늘 새것인 state 의 문제(now)에서 읽는다.
// 완료한 문제는 state 에 없다. 목록을 읽을 때 끝나는 중인 실행이 있었으면 그 문제만 지켜봐, 실행이 끝나면 시간은 멈추고 금액은 더해지게 한다
function Listed({ issue, now, ...rest }) {
  const view = useIssue(!now && issue.spent?.since ? issue.id : null);
  return <Row issue={issue} sums={now ?? view?.issue ?? issue} {...rest} />;
}

// 읽어 온 문제들. 검색한 것은 날짜로 묶지 않는다. 묶으면 서버가 번호가 맞는 것부터 준 차례가 흐트러진다
export function Items({ items, search = '', isAll = true, here = null }) {
  const { state } = useHub();
  if (!items.length) return <p className="quiet pad">{search ? `번호·제목·대화에 '${search}' 이 든 문제가 없습니다` : '아직 문제가 없습니다'}</p>;
  const live = new Map(state.issues.map((issue) => [issue.id, issue]));
  const name = (id) => state.projects.find((project) => project.id === id)?.name;
  const endOf = ({ updatedAt, projectId }) => (search ? [date(updatedAt), name(projectId)].filter(Boolean).join(' · ') : isAll ? name(projectId) : when(updatedAt));
  const rows = (list) => list.map((issue) => <Listed key={issue.id} issue={issue} now={live.get(issue.id)} isOn={issue.id === here} end={endOf(issue)} words={search} />);
  return search ? rows(items) : [...Map.groupBy(items, (issue) => groupOf(issue.updatedAt))].map(([group, issues]) => <div key={group}><div className="group">{group}</div>{rows(issues)}</div>);
}

// 최근 작업과 검색. 30개씩 더 읽는다
const ALL = 'all';
const focusFirst = () => document.querySelector('.side [data-issue]')?.focus();
function Recent({ here, search, wantFocus }) {
  const { state } = useHub();
  const [only, setOnly] = useStored('recent-project', ALL);
  const [list, setList] = useState(null);
  const size = useRef(30);
  const known = state.projects.some((project) => String(project.id) === only) ? only : ALL;
  const query = `${known === ALL || search ? '' : `&project=${known}`}${search ? `&q=${encodeURIComponent(search)}` : ''}`;
  // 이미 펼친 만큼 다시 읽어, 바뀐 순서가 바로 보이게 한다. 그사이 새로 읽기 시작했으면 늦게 온 것은 버린다
  const turn = useRef(0);
  const load = async () => {
    turn.current += 1;
    const mine = turn.current;
    const [items, want] = [[], size.current];
    let more = true;
    try {
      while (more && items.length < want) { const page = await call(`/issues?offset=${items.length}${query}`); items.push(...page.items); more = page.more; }
      if (mine === turn.current) setList({ items, more });
    } catch (error) { if (mine === turn.current) problem(error.message); }
  };
  // 줄에 보이는 것이 달라질 때만 다시 읽는다. 실행 중에는 '지금 하는 일' 이 계속 바뀌어 state.issues 가 자주 새것이 된다.
  // 완료한 문제만 있는 프로젝트를 빼거나 되살리면 state.issues 는 그대로라 프로젝트도 본다
  const version = JSON.stringify([state.projects.map((project) => project.id), state.issues.map(({ id, title, mark, progress, why, blocker, heldAt, updatedAt }) => [id, title, mark, progress, why, blocker?.needsMe, heldAt, updatedAt])]);
  useEffect(() => { size.current = 30; }, [query]);
  useEffect(() => {
    const timer = setTimeout(load, search ? 200 : 0);
    return () => { turn.current += 1; clearTimeout(timer); };
  }, [query, version]);
  const more = () => { size.current += 30; load(); };
  // '최근 작업 보기' 로 열었으면 목록이 온 뒤에 첫 줄로 초점을 옮긴다
  useEffect(() => { if (list && wantFocus.current) { wantFocus.current = false; focusFirst(); } }, [list]);
  return (
    <>
      {!search && <Selector label="프로젝트로 좁히기" isLabelHidden size="sm" variant="ghost" value={known} onChange={setOnly} options={[{ value: ALL, label: '모든 프로젝트' }, ...state.projects.map((project) => ({ value: String(project.id), label: project.name }))]} />}
      {list && <Items items={list.items} search={search} isAll={known === ALL} here={here} />}
      {list?.more && <button type="button" className="line" onClick={more}>▸ 30개 더 보기</button>}
    </>
  );
}

// 목록에서 위아래로 옮긴다. 보이는 줄의 순서를 그대로 따른다
export function moveInList(step) {
  const rows = [...document.querySelectorAll('.side [data-issue]')];
  if (!rows.length) return;
  const at = rows.findIndex((row) => row.classList.contains('on'));
  const next = rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : at + step];
  if (!next) return;
  next.click();
  next.scrollIntoView({ block: 'nearest' });
}

// 고친 코드를 적용하는 단추. 진행 상태는 서버가 알려 준 것(restart)을 보이고, 끝나면 서버와 다시 이어지면서 풀린다
const RESTARTING = { building: '화면 빌드 중', restarting: '서버 다시 켜는 중' };
function Restart() {
  const { restart } = useHub();
  const [sent, setSent] = useState(false); // 누른 뒤 서버의 소식이 오기 전에 또 눌리지 않게 한다
  const lost = restart?.state === 'lost'; // 어떻게 켜는지는 위쪽 알림(App.jsx)이 말한다
  const now = lost ? '서버가 켜지지 않음' : RESTARTING[restart?.state] ?? (sent ? RESTARTING.building : null);
  const start = async () => { setSent(true); await runAction('restart'); setSent(false); };
  return (
    <Keyed id="restart" wide>
      <button type="button" className="line" disabled={Boolean(now)} title="화면을 빌드하고 서버를 다시 켭니다. 실행 중인 일은 끊기지 않습니다" onClick={start}>
        {now && !lost ? <Spinner size="sm" /> : <Icon name="restart" size={14} />}<span className="t">{now ?? '서버 재시작'}</span>
      </button>
    </Keyed>
  );
}

export function Sidebar() {
  const [tab, setTab] = useStored('left-tab', 'projects');
  const narrow = useNarrow();
  const [hidden, setHidden] = usePanel('left');
  const [search, setSearch] = useState('');
  const input = useRef(null);
  const { id: here } = useRoute();
  const wantFocus = useRef(false);
  const words = search.trim();
  const recent = () => {
    // 이미 보이는 목록이 아니면 서버에서 받아 온 뒤에야 줄이 생긴다
    if (hidden || words || tab !== 'recent') wantFocus.current = true; else requestAnimationFrame(focusFirst);
    setHidden(false); setSearch(''); setTab('recent');
  };
  useActions({ search: () => { setHidden(false); requestAnimationFrame(() => input.current?.focus()); }, recent });
  return (
    <SidePanel label="문제 목록" under={!words && tab === 'projects' && <Keyed id="add-project" wide><button type="button" className="line" onClick={openAdd}><Icon name="plus" size={14} /><span className="t">프로젝트 추가</span></button></Keyed>}>
      {!hidden && <TextInput ref={input} size="sm" label="문제 검색" isLabelHidden placeholder={narrow ? '번호·제목·대화 검색' : '번호·제목·대화 검색 ( / )'} startIcon={<Icon name="search" size={14} />} hasClear value={search} onChange={setSearch}
        onKeyDown={(event) => { if (event.key === 'Escape') { setSearch(''); event.currentTarget.blur(); } if (event.key === 'ArrowDown') { event.preventDefault(); document.querySelector('.side [data-issue]')?.focus(); } }} />}
      {!words && <SegmentedControl label="목록 고르기" size="sm" layout="fill" value={tab} onChange={setTab}><SegmentedControlItem value="projects" label="프로젝트" /><SegmentedControlItem value="recent" label="최근 작업" /></SegmentedControl>}
      <div className="list">{words || tab === 'recent' ? <Recent here={here} search={words} wantFocus={wantFocus} /> : <Projects here={here} />}</div>
    </SidePanel>
  );
}
