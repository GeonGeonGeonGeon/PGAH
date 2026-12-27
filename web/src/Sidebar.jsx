// 왼쪽 목록: 프로젝트마다 완료하지 않은 문제, 그리고 완료한 것까지 담은 최근 작업.
import { useEffect, useRef, useState } from 'react';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useActions } from './actions.js';
import { call } from './api.js';
import { groupOf, when } from './format.js';
import { Icon } from './icons.jsx';
import { Mark } from './parts.jsx';
import { go, issuePath, useRoute } from './route.js';
import { useHub } from './store.js';
import { useStored } from './stored.js';
import { problem } from './toasts.js';

// 폭을 끌어 바꾸고 접을 수 있는 왼쪽 자리. 변경 보기와 MD 리더도 자기 목록을 여기에 둔다
export function SidePanel({ label, children }) {
  const [hidden, setHidden] = useStored('left-hidden', false);
  const panel = useResizable({ defaultSize: 270, minSize: 200, maxSize: 480, autoSaveId: 'pgah-left' });
  useActions({ 'toggle-left': () => setHidden(!hidden) });
  if (hidden) return null;
  return <><nav className="side" style={{ width: panel.size }} aria-label={label}>{children}</nav><ResizeHandle resizable={panel} hasDivider isAlwaysVisible={false} label="왼쪽 패널 폭 바꾸기" /></>;
}

const Row = ({ issue, isOn, under = false, end = null }) => (
  <button type="button" className={`line${under ? ' under' : ''}${isOn ? ' on' : ''}${issue.heldAt ? ' held' : ''}`} data-row data-issue={issue.id} aria-current={isOn || undefined} title={issue.title} onClick={() => go(issuePath(issue.id))}>
    <Mark is={issue.mark} /><span className="t">{issue.title}{issue.heldAt ? ' · 보류' : ''}</span>{end && <span className="e">{end}</span>}
  </button>
);

function Projects({ here }) {
  const { state } = useHub();
  const [folded, setFolded] = useStored('folded', []);
  return state.projects.map((project) => {
    const own = state.issues.filter((issue) => issue.projectId === project.id);
    const issues = [...own.filter((issue) => !issue.heldAt), ...own.filter((issue) => issue.heldAt).sort((a, b) => a.heldAt - b.heldAt)];
    const shut = folded.includes(project.id);
    return (
      <div key={project.id}>
        <button type="button" className="line head" aria-expanded={!shut} title={project.path} onClick={() => setFolded((old) => (shut ? old.filter((id) => id !== project.id) : [...old, project.id]))}>
          <span aria-hidden="true">{shut ? '▸' : '▾'}</span><span className="t">{project.name}</span><span className="e">{project.missing ? '폴더 없음' : issues.length}</span>
        </button>
        {!shut && issues.map((issue) => <Row key={issue.id} issue={issue} isOn={issue.id === here} under />)}
      </div>
    );
  });
}

// 최근 작업과 검색. 30개씩 더 읽는다
const ALL = 'all';
function Recent({ here, search }) {
  const { state } = useHub();
  const [only, setOnly] = useStored('recent-project', ALL);
  const [list, setList] = useState(null);
  const size = useRef(30);
  const known = state.projects.some((project) => String(project.id) === only) ? only : ALL;
  const query = `${known === ALL || search ? '' : `&project=${known}`}${search ? `&q=${encodeURIComponent(search)}` : ''}`;
  // 이미 펼친 만큼 다시 읽어, 바뀐 순서가 바로 보이게 한다
  const load = async () => {
    const [items, want] = [[], size.current];
    let more = true;
    while (more && items.length < want) { const page = await call(`/issues?offset=${items.length}${query}`); items.push(...page.items); more = page.more; }
    return { items, more, query };
  };
  useEffect(() => { size.current = 30; }, [query]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => load().then((value) => { if (live) setList(value); }, (error) => problem(error.message)), search ? 200 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [query, state.issues]);
  const more = async () => { size.current += 30; try { setList(await load()); } catch (error) { problem(error.message); } };
  const name = (id) => state.projects.find((project) => project.id === id)?.name;
  const groups = [...Map.groupBy(list?.items ?? [], (issue) => groupOf(issue.updatedAt))];
  return (
    <>
      {!search && <Selector label="프로젝트로 좁히기" isLabelHidden size="sm" variant="ghost" value={known} onChange={setOnly} options={[{ value: ALL, label: '모든 프로젝트' }, ...state.projects.map((project) => ({ value: String(project.id), label: project.name }))]} />}
      {list && !list.items.length && <p className="quiet pad">{search ? `'${search}' 이 든 제목이 없습니다` : '아직 문제가 없습니다'}</p>}
      {groups.map(([group, issues]) => <div key={group}><div className="group">{group}</div>{issues.map((issue) => <Row key={issue.id} issue={issue} isOn={issue.id === here} end={known === ALL || search ? name(issue.projectId) : when(issue.updatedAt)} />)}</div>)}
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

export function Sidebar() {
  const [tab, setTab] = useStored('left-tab', 'projects');
  const [hidden, setHidden] = useStored('left-hidden', false);
  const [search, setSearch] = useState('');
  const input = useRef(null);
  const { id: here } = useRoute();
  useActions({ search: () => { setHidden(false); requestAnimationFrame(() => input.current?.focus()); }, recent: () => { setHidden(false); setSearch(''); setTab('recent'); requestAnimationFrame(() => document.querySelector('.side [data-issue]')?.focus()); } });
  const words = search.trim();
  return (
    <SidePanel label="문제 목록">
      {!hidden && <TextInput ref={input} size="sm" label="문제 검색" isLabelHidden placeholder="문제 검색 ( / )" startIcon={<Icon name="search" size={14} />} hasClear value={search} onChange={setSearch}
        onKeyDown={(event) => { if (event.key === 'Escape') { setSearch(''); event.currentTarget.blur(); } if (event.key === 'ArrowDown') { event.preventDefault(); document.querySelector('.side [data-issue]')?.focus(); } }} />}
      {!words && <SegmentedControl label="목록 고르기" size="sm" layout="fill" value={tab} onChange={setTab}><SegmentedControlItem value="projects" label="프로젝트" /><SegmentedControlItem value="recent" label="최근 작업" /></SegmentedControl>}
      <div className="list">{words || tab === 'recent' ? <Recent here={here} search={words} /> : <Projects here={here} />}</div>
    </SidePanel>
  );
}
