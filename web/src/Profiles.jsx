// 설정의 '담당과 기억': 기억 한 줄을 고치고 지우고, 담당의 이름을 바꾸고 지우고, 지운 것을 되돌린다. 파일을 직접 열어 고쳐도 된다.
import { useEffect, useRef, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { call } from './api.js';
import { when } from './format.js';
import { isTouch } from './narrow.js';
import { Fold, copy } from './parts.jsx';
import { act, refreshed, useHub } from './store.js';
import { readStored, useStored, writeStored } from './stored.js';
import { toast } from './toasts.js';

const FIRST = 20; // 한 번에 보이는 줄. 나머지는 눌러서 더 본다
const MANY = 8; // 담당과 기억이 이보다 많으면 찾기 칸을 보인다
const LATER = '지금 일하는 중인 담당에게는 다음에 일을 맡길 때부터 쓰입니다.';
const NONE = {};
const NOTHING = { memories: [], agents: [] };

// ── 하던 일 ── 다른 화면에 다녀오거나 목록을 다시 읽어도 쓰던 글이 남게 줄 밖에 둔다. 열쇠는 '담당:기억' 이나 'agent:담당'
const WORKS = '~profile-works';
const OPEN = '~profile-open';
function patch(key, next) {
  const { [key]: old, ...rest } = readStored(WORKS, NONE);
  writeStored(WORKS, next ? { ...rest, [key]: { ...old, ...next } } : rest);
}
// 바꾸고 목록을 다시 읽는다. 거부되면 까닭을 그 자리에 보이고 쓰던 글은 남긴다
async function change(key, work, onReload) {
  patch(key, { busy: true, error: null });
  let value;
  try { value = await work(); } catch (error) { patch(key, { busy: false, error: error.message }); return null; }
  await onReload();
  patch(key, null);
  return value ?? true;
}
async function restore(route, title, onReload) {
  const done = await act(() => call(route, {}));
  await onReload();
  if (done) toast({ title, ms: 4000, key: 'profiles' });
}

const flat = (text) => text.replace(/\s+/g, ' ').trim();
const called = (name) => (/담당$/.test(name) ? name : `${name} 담당`);
const itemsIn = (profile) => profile.sections.flatMap((section) => section.items);
const Problem = ({ text }) => text && <p className="tone-fail" role="alert">{text}</p>;

// ── 기억 한 줄 ──
const Who = ({ ask, isDisabled, onPick }) => <><span className="quiet">{ask}</span><Button size="sm" label="이 담당만" isDisabled={isDisabled} onClick={() => onPick(false)} /><Button size="sm" label="함께 갖는 담당 모두" isDisabled={isDisabled} onClick={() => onPick(true)} /></>;

function Memory({ profile, item, work = NONE, isBusy, onReload }) {
  const own = useRef(null);
  const isClosed = useRef(false);
  const key = `${profile.id}:${item.id}`;
  const { mode, text = '', busy = false, error } = work;
  const shared = item.shared ?? [];
  const isReady = Boolean(flat(text)) && flat(text) !== item.text && !busy;
  // 키보드로 쓸 때 초점이 사라지지 않게: 지울 곳을 고를 때는 첫 단추로, 그만두면 누르던 단추로 간다
  useEffect(() => {
    if (mode === 'remove') own.current.querySelector('.form button')?.focus();
    if (!mode && isClosed.current) own.current.querySelector('.tools .end button')?.focus();
    isClosed.current = false;
  }, [mode]);
  const close = () => { isClosed.current = true; patch(key, null); };
  const later = (all) => (isBusy(profile, item, all) ? LATER : undefined);
  const save = async (all) => {
    if (await change(key, () => call(`/profiles/${profile.id}/memories/${item.id}`, { text: flat(text), all }), onReload)) toast({ title: '기억을 고쳤습니다', text: later(all), ms: 6000, key: 'profiles' });
  };
  const drop = async (all) => {
    const value = await change(key, () => call(`/profiles/${profile.id}/memories/${item.id}/remove`, { all }), onReload);
    if (value) toast({ title: '기억을 지웠습니다', text: [item.text, later(all)].filter(Boolean).join('\n'), ms: 10_000, key: 'profiles', actions: [{ label: '되돌리기', run: () => restore(`/profiles/removed/${value.removed}/restore`, '기억을 되돌렸습니다', onReload) }] });
  };
  const onKeyDown = (event) => {
    if (event.key === 'Escape' && mode && !busy) { event.stopPropagation(); close(); }
    if (event.key === 'Enter' && event.target.tagName === 'TEXTAREA' && !event.shiftKey && !event.nativeEvent.isComposing && !shared.length && isReady && !isTouch()) { event.preventDefault(); save(false); }
  };
  return (
    <li ref={own} onKeyDown={onKeyDown}>
      {mode !== 'edit' && <div>{item.stale && <span className="tone-ask">낡음 · </span>}{item.text}</div>}
      {shared.length > 0 && <div className="small">함께 갖는 담당: {shared.map(called).join(', ')}</div>}
      {mode === 'edit' && (
        <div className="form">
          <TextArea label="기억 고치기" isLabelHidden hasAutoFocus rows={3} value={text} onChange={(value) => patch(key, { text: value })} />
          {isBusy(profile, item, true) && <p className="quiet">{LATER}</p>}
          <div className="acts">
            {shared.length ? <Who ask="누구의 기억을 고칠까요?" isDisabled={!isReady} onPick={save} /> : <Button size="sm" variant="primary" label="저장" isDisabled={!isReady} onClick={() => save(false)} />}
            <Button size="sm" variant="ghost" label="그만두기" isDisabled={busy} onClick={close} />
          </div>
        </div>
      )}
      {mode === 'remove' && <div className="form"><div className="acts"><Who ask="누구에게서 지울까요?" isDisabled={busy} onPick={drop} /><Button size="sm" variant="ghost" label="그만두기" isDisabled={busy} onClick={close} /></div></div>}
      <Problem text={error} />
      {!mode && (
        <div className="tools">
          {(item.stale || item.where.length > 0) && <Fold title={item.where.length ? `근거 ${item.where.length}개` : '낡은 까닭'}>{item.stale && <div className="small">지금 코드와 맞지 않습니다: {item.stale}</div>}{item.where.map((place) => <div className="small mono" key={place}>{place}</div>)}</Fold>}
          {item.id && <span className="end"><Button size="sm" variant="ghost" label="고치기" aria-label={`고치기: ${item.text}`} isDisabled={busy} onClick={() => patch(key, { mode: 'edit', text: item.text, error: null })} /><Button size="sm" variant="ghost" label="지우기" aria-label={`지우기: ${item.text}`} isDisabled={busy} onClick={() => (shared.length ? patch(key, { mode: 'remove', error: null }) : drop(false))} /></span>}
        </div>
      )}
    </li>
  );
}

// 고치는 사이 다른 곳에서 바뀌면 고칠 줄이 없어진다. 쓰던 글은 잃지 않게 한다
const Lost = ({ id, text }) => <div className="form"><p className="tone-ask" role="alert">고치던 기억이 그사이 바뀌었거나 지워졌습니다. 필요하면 쓰던 글을 복사해 두세요.</p><TextArea label="쓰던 글" isLabelHidden isReadOnly rows={3} value={text} /><div className="acts"><Button size="sm" label="쓰던 글 버리기" onClick={() => patch(id, null)} /></div></div>;

function Section({ title, items, children }) {
  const [shown, setShown] = useState(FIRST);
  if (!items.length) return null;
  return <div className="memories"><b>{title}</b><ul className="marks">{items.slice(0, shown).map(children)}</ul>{items.length > shown && <button type="button" className="fold" onClick={() => setShown(shown + FIRST * 5)}>▾ {items.length - shown}개 더 보기</button>}</div>;
}

// ── 담당 ──
function AgentTools({ profile, work = NONE, onReload }) {
  const key = `agent:${profile.id}`;
  const { mode, name = '', busy = false, error } = work;
  const { unreadable, busy: left } = profile;
  const [rules, facts] = profile.sections.map((section) => section.items.length);
  const isReady = Boolean(flat(name)) && flat(name) !== profile.plainName && !busy;
  const rename = async () => { if (await change(key, () => call(`/agents/${profile.id}`, { name: flat(name) }), onReload)) toast({ title: '담당의 이름을 바꿨습니다', ms: 4000, key: 'profiles' }); };
  const remove = async () => {
    patch(key, { mode: null });
    if (await change(key, () => call(`/agents/${profile.id}/remove`, {}), onReload)) toast({ title: '담당을 지웠습니다', text: `${profile.name}\n되돌리면 기억 ${rules + facts}개도 함께 돌아옵니다`, ms: 10_000, key: 'profiles', actions: [{ label: '되돌리기', run: () => restore(`/agents/${profile.id}/restore`, '담당을 되돌렸습니다', onReload) }] });
  };
  const onKeyDown = (event) => {
    if (event.key === 'Escape' && !busy) { event.stopPropagation(); patch(key, null); }
    if (event.key === 'Enter' && event.target.tagName === 'INPUT' && !event.nativeEvent.isComposing && isReady) { event.preventDefault(); rename(); }
  };
  if (mode === 'rename') {
    return (
      <div className="form" onKeyDown={onKeyDown}>
        <TextInput label="담당 이름" hasAutoFocus value={name} onChange={(value) => patch(key, { name: value })} />
        <p className="quiet">뒤에 '담당' 은 저절로 붙습니다. 기억과 맡은 일은 그대로입니다.</p>
        <Problem text={error} />
        <div className="acts"><Button size="sm" variant="primary" label="이름 저장" isDisabled={!isReady} onClick={rename} /><Button size="sm" variant="ghost" label="그만두기" isDisabled={busy} onClick={() => patch(key, null)} /></div>
      </div>
    );
  }
  return (
    <>
      <div className="acts">
        <Button size="sm" label="이름 바꾸기" isDisabled={busy || Boolean(unreadable)} onClick={() => patch(key, { mode: 'rename', name: profile.plainName, error: null })} />
        <Button size="sm" label="담당 지우기" isLoading={busy} isDisabled={left > 0 || Boolean(unreadable)} onClick={() => patch(key, { mode: 'remove', error: null })} />
        {left > 0 && !unreadable && <span className="quiet">맡은 일 {left}개가 끝나지 않아 지금은 지울 수 없습니다. 일이 끝나면 지울 수 있습니다.</span>}
      </div>
      <Problem text={error} />
      {mode === 'remove' && <AlertDialog isOpen onOpenChange={() => patch(key, null)} width={480} title={`${profile.name}을 지울까요?`} description={`이 담당은 목록에서 빠져 새 일을 맡지 않고, 가진 기억 ${rules + facts}개(규칙 ${rules} · 사실 ${facts})도 쓰이지 않습니다. 다른 담당이 함께 갖는 기억은 그 담당에게 남습니다. 지난 대화와 고친 파일은 그대로입니다. 나중에도 이 화면의 '지운 담당과 기억' 에서 기억까지 되돌릴 수 있습니다.`} actionLabel="담당 지우기" cancelLabel="그만두기" onAction={remove} />}
    </>
  );
}

function Profile({ profile, hits, works, isBusy, onReload }) {
  const [open, setOpen] = useStored(OPEN, NONE);
  const header = useRef(null);
  const slot = hits ? `find:${profile.id}` : profile.id; // 찾는 동안에는 찾은 것을 펼쳐 두고, 찾기를 지우면 전대로 돌아간다
  const isOpen = open[slot] ?? Boolean(hits);
  const { unreadable, busy = 0, paths } = profile;
  const items = itemsIn(profile);
  const [rules, facts] = profile.sections.map((section) => section.items.length);
  const stale = items.filter((item) => item.stale).length;
  // 읽지 못한 까닭은 아래에 따로 보이므로, 서버가 영역 앞에 붙인 같은 까닭은 뺀다
  const area = unreadable ? profile.area.split(`${unreadable}] `).at(-1) : profile.area;
  const mine = Object.keys(works).filter((key) => key.startsWith(`${profile.id}:`) || key === `agent:${profile.id}`);
  const lost = unreadable ? [] : mine.filter((key) => works[key].mode === 'edit' && !works[key].busy && !items.some((item) => key === `${profile.id}:${item.id}`));
  // 고치거나 지우면 누르던 줄이 없어진다. 키보드로 이어 쓸 수 있게 초점을 담당 이름으로 옮긴다
  const before = useRef(mine.length);
  useEffect(() => { if (mine.length < before.current && document.activeElement === document.body) header.current?.focus({ preventScroll: true }); before.current = mine.length; }, [mine.length]);
  return (
    <div>
      <div className="row">
        <div className="grow">
          <button ref={header} type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen({ ...open, [slot]: !isOpen })}>{isOpen ? '▾' : '▸'} <b>{profile.name}</b> <span className="quiet">{unreadable ? '' : `· 규칙 ${rules} · 사실 ${facts}`}{busy > 0 && ` · 끝나지 않은 일 ${busy}`}{hits && ` · 찾은 기억 ${hits.size}`}</span>{stale > 0 && <span className="tone-ask"> · 낡음 {stale}</span>}</button>
          <div className="what">{area}</div>
        </div>
        <Button size="sm" variant="ghost" label="파일 경로 복사" onClick={() => copy(profile.file).then(() => toast({ title: '경로를 복사했습니다', text: '편집기로 열어 고치면 다음부터 그대로 쓰입니다.', ms: 3500, key: 'copied' }), () => toast({ title: '복사하지 못했습니다', text: profile.file, ms: 9000, key: 'copied' }))} />
      </div>
      {unreadable && <p className="unread" role="alert"><span className="tone-fail">담당 파일을 읽지 못해 기억을 볼 수 없고, 고치거나 지울 수도 없습니다.</span> <span className="quiet">까닭: {unreadable}</span></p>}
      {isOpen && (
        <div className="inside">
          {profile.plainName && <AgentTools profile={profile} work={works[`agent:${profile.id}`]} onReload={onReload} />}
          {paths.length > 0 && <Fold title={`맡은 파일과 폴더 ${paths.length}곳`}>{paths.map((path) => <div className="small mono" key={path}>{path}</div>)}</Fold>}
          {!hits && lost.map((key) => <Lost key={key} id={key} text={works[key].text} />)}
          {profile.sections.map((section) => <Section key={section.title} title={section.title} items={hits ? section.items.filter((item) => hits.has(item)) : section.items}>{(item, index) => <Memory key={item.id ?? index} profile={profile} item={item} work={works[`${profile.id}:${item.id}`]} isBusy={isBusy} onReload={onReload} />}</Section>)}
          {!unreadable && !items.length && <p className="quiet">아직 기억이 없습니다.</p>}
        </div>
      )}
    </div>
  );
}

// ── 지운 것 ──
export function RemovedList({ removed, projectName, onReload }) {
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(FIRST);
  const back = async (route, title) => { setBusy(true); await restore(route, title, onReload); setBusy(false); };
  const rows = [
    ...removed.agents.map((agent) => ({ at: agent.at, key: `agent:${agent.id}`, name: called(agent.name), what: ['담당', projectName(agent.projectId), `규칙 ${agent.rules} · 사실 ${agent.facts}`], undo: () => back(`/agents/${agent.id}/restore`, '담당을 되돌렸습니다') })),
    ...removed.memories.map((memory) => ({ at: memory.at, key: memory.id, name: memory.text, what: [memory.kind === 'rule' ? '규칙' : '사실', projectName(memory.projectId), memory.names.map(called).join(', ')], undo: () => back(`/profiles/removed/${memory.id}/restore`, '기억을 되돌렸습니다') })),
  ].sort((a, b) => b.at - a.at);
  return (
    <>
      <div className="rows">{rows.slice(0, shown).map((row) => <div className="row" key={row.key}><div className="grow">{row.name}<div className="what">{[...row.what, `${when(row.at)}에 지움`].filter(Boolean).join(' · ')}</div></div><Button size="sm" label="되돌리기" aria-label={`되돌리기: ${row.name}`} isDisabled={busy} onClick={row.undo} /></div>)}</div>
      {rows.length > shown && <button type="button" className="fold" onClick={() => setShown(shown + FIRST * 5)}>▾ {rows.length - shown}개 더 보기</button>}
    </>
  );
}

// ── 찾기 ── 띄어 쓴 낱말이 모두 들어 있는 것
function finder(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? (...texts) => { const all = texts.flat().join(' ').toLowerCase(); return words.every((word) => all.includes(word)); } : null;
}
// 이름이 맞으면 담당을, 기억이 맞으면 그 기억만 보인다. 맞는 것이 없으면 null
function search(profile, project, isFound) {
  const about = [profile.name, profile.area, project, ...profile.paths];
  const isNamed = isFound(about);
  const hits = itemsIn(profile).filter((item) => isFound(item.text, item.where) || (!isNamed && isFound(item.text, item.where, about)));
  return hits.length ? { profile, hits: new Set(hits) } : isNamed ? { profile, hits: null } : null;
}

// list: 서버의 답. null 은 아직 읽지 못한 것이다
export function ProfileBox({ list, removed = NOTHING, error = null, projects, onReload }) {
  const [query, setQuery] = useStored('~profile-find', '');
  const [works] = useStored(WORKS, NONE);
  const projectName = (id) => projects.find((project) => project.id === id)?.name ?? '';
  const isFound = finder(query);
  const found = (list ?? []).map((profile) => (isFound ? search(profile, projectName(profile.projectId), isFound) : { profile, hits: null })).filter(Boolean);
  const groups = [...new Set(found.map(({ profile }) => profile.projectId))];
  const isMixed = new Set(list?.map((profile) => profile.projectId)).size > 1;
  const gone = isFound ? { agents: removed.agents.filter((agent) => isFound(agent.name, projectName(agent.projectId))), memories: removed.memories.filter((memory) => isFound(memory.text, memory.names, memory.where ?? [], projectName(memory.projectId))) } : removed;
  const goneCount = gone.agents.length + gone.memories.length;
  // 이 기억을 바꾸면 달라지는 담당 가운데 일하는 중인 담당이 있는지
  const isBusy = (profile, item, all) => list.some((other) => other.busy > 0 && (other.id === profile.id || (all && other.projectId === profile.projectId && (item.shared ?? []).some((name) => called(name) === called(other.name)))));
  const size = (list ?? []).reduce((sum, profile) => sum + 1 + itemsIn(profile).length, 0);
  return (
    <section className="box profiles">
      <h2>담당과 기억</h2>
      <p className="quiet">담당이 제안하고 내가 저장한 것입니다. 이 PC 의 파일에 있고, 직접 열어 고쳐도 됩니다.</p>
      {error && <p className="quiet"><span className="tone-fail" role="alert">담당과 기억을 읽지 못했습니다: {error}</span> <button type="button" className="mdlink" onClick={onReload}>다시 읽기</button></p>}
      {!list && !error && <p className="quiet" role="status">읽는 중</p>}
      {list?.some((profile) => !profile.plainName) && <p className="quiet">허브를 재시작하면 여기서 고치고 지울 수 있습니다.</p>}
      {(size > MANY || query) && <TextInput label="담당이나 기억 찾기" isLabelHidden placeholder="담당이나 기억 찾기" value={query} onChange={setQuery} />}
      {groups.map((id) => (
        <div key={id}>
          {isMixed && <div className="project">{projectName(id)}</div>}
          <div className="rows">{found.filter(({ profile }) => profile.projectId === id).map(({ profile, hits }) => <Profile key={profile.id} profile={profile} hits={hits} works={works} isBusy={isBusy} onReload={onReload} />)}</div>
        </div>
      ))}
      {list?.length === 0 && <p className="quiet">아직 담당이 없습니다. 요청하면 오너가 맞는 담당을 제안합니다.</p>}
      {list?.length > 0 && !found.length && <p className="quiet" role="status">찾는 담당이나 기억이 없습니다.</p>}
      {goneCount > 0 && <div className="gone-list"><Fold title={`지운 담당과 기억 ${goneCount}개`}><RemovedList removed={gone} projectName={projectName} onReload={onReload} /></Fold></div>}
    </section>
  );
}

// 이 주소가 아직 없는 허브면 지운 것도 없다. call 은 응답 번호를 알려 주지 않아 여기서 읽는다
export async function readRemoved() {
  const response = await fetch('/api/profiles/removed').catch(() => { throw new Error('허브에 닿지 않습니다'); });
  if (response.status === 404) return NOTHING;
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) throw new Error(value?.error ?? `요청이 실패했습니다(${response.status})`);
  return { ...NOTHING, ...value };
}

export function ProfileList() {
  const { state, online } = useHub();
  const [data, setData] = useState({ list: null });
  const turn = useRef(0); // 먼저 물은 것의 늦은 답이 새 값을 덮지 않게 한다
  const load = async () => {
    const mine = turn.current += 1;
    const [list, removed] = await Promise.allSettled([call('/profiles'), readRemoved()]);
    if (mine === turn.current) setData((old) => ({ list: list.value ?? old.list, removed: removed.value ?? old.removed, error: (list.reason ?? removed.reason)?.message ?? null }));
  };
  // 일이 끝나거나 기억을 저장하면 끝나지 않은 일의 수와 기억이 달라진다. state.issues 는 실행 중 늘 새것이 되므로 필요한 값만 본다
  const moved = [...state.issues.map((issue) => `${issue.id}:${issue.progress}`), ...state.todos.map((todo) => todo.key)].join();
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [state.agents, state.projects, moved, online]);
  return <ProfileBox {...data} projects={state.projects} onReload={async () => { await refreshed(); await load(); }} />;
}
