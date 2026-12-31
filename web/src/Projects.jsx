// 프로젝트 추가, 제거, 폴더 고르기. 어느 화면에서든 openAdd 와 askRemove 를 부르면 창은 App 이 띄운다.
import { useEffect, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { TextInput } from '@astryxdesign/core/TextInput';
import { call } from './api.js';
import { Icon } from './icons.jsx';
import { closeDrawer, isTouch } from './narrow.js';
import { currentRoute, go } from './route.js';
import { act, current, useHub } from './store.js';
import { readStored, useStored, writeStored } from './stored.js';
import { problem, toast } from './toasts.js';

const CHOSEN = 'new-project';
const ADDING = '~project-adding';
const REMOVING = '~project-removing';
// 새 요청이 갈 프로젝트
export const useNewProject = () => useStored(CHOSEN, null);
// 프로젝트가 없을 때의 홈(FirstRun)에는 추가하는 칸이 이미 있다. 같은 창을 또 띄우지 않고 그 칸으로 간다
export function focusAdd() {
  const input = document.querySelector('.first .form input');
  if (input) { closeDrawer(); input.focus(); }
  return Boolean(input);
}
export const openAdd = () => { if (!focusAdd()) writeStored(ADDING, true); };

function added({ id, restored }) {
  writeStored(CHOSEN, id);
  const { state } = current();
  const { name } = state.projects.find((project) => project.id === id) ?? { name: '' };
  const agents = state.agents.filter((agent) => agent.projectId === id).length;
  const isHome = currentRoute().view === 'home'; // 요청칸이 이미 보인다. 휴대폰에서는 알림이 그 위를 덮으므로 짧게 둔다
  toast({ title: restored ? '프로젝트를 다시 추가했습니다' : '프로젝트를 추가했습니다', text: restored && agents ? `${name} · 담당 ${agents}명과 기록이 돌아왔습니다` : name, ms: isHome ? 3000 : 5000, key: 'project', actions: isHome ? [] : [{ label: '새 요청', run: () => go('/') }] });
}

// 잘못 눌러도 빠지지 않게 언제나 먼저 묻는다. 빼는 것은 묻는 창(ProjectDialogs)에서만 한다
export const askRemove = (project) => writeStored(REMOVING, project.id);
async function remove(project, stop) {
  const done = await act(async () => {
    const value = await call(`/projects/${project.id}/remove`, { stop });
    const { view, id } = currentRoute();
    if (['issue', 'changes'].includes(view) && current().issues[id]?.issue?.projectId === project.id) go('/');
    return value;
  });
  if (done) toast({ title: '프로젝트를 제거했습니다', text: `${project.name}\n폴더는 그대로이고, 다시 추가하면 담당과 기록이 돌아옵니다`, ms: 10_000, key: 'project', actions: [{ label: '되돌리기', run: () => act(() => call(`/projects/${project.id}/restore`, {})) }] });
}

// 전에 제거한 프로젝트. 누르는 단추에 동의라고 적혀 있다
export function Removed({ onDone }) {
  const { state } = useHub();
  if (!state.removed.length) return null;
  const again = async (id) => { const value = await act(() => call(`/projects/${id}/restore`, { consent: true })); if (value) { added(value); onDone?.(); } };
  return (
    <div className="removed">
      <b>전에 쓰던 프로젝트</b><p className="quiet" style={{ margin: 0 }}>담당·기억·기록이 그대로 돌아옵니다. 폴더의 훅과 MCP 도 함께 켜집니다.</p>
      <div className="rows">{state.removed.map((project) => (
        <div className="row" key={project.id}><div className="grow">{project.name}<span className="quiet"> · 담당 {project.agents} · 문제 {project.issues}</span><div className="what mono">{project.path}</div></div>{project.missing ? <span className="quiet">폴더 없음</span> : <Button size="sm" label="동의하고 다시 추가" onClick={() => again(project.id)} />}</div>
      ))}</div>
    </div>
  );
}

export function ProjectDialogs() {
  const { state } = useHub();
  const [adding, setAdding] = useStored(ADDING, false);
  const [removing, setRemoving] = useStored(REMOVING, null);
  const project = state.projects.find((item) => item.id === removing);
  const close = () => setAdding(null);
  return (
    <>
      {adding && (
        <Dialog isOpen onOpenChange={close} width={620}>
          <DialogHeader title="프로젝트 추가" onOpenChange={close} />
          <ProjectForm action="추가" onDone={close}><Button variant="ghost" label="그만두기" onClick={close} /></ProjectForm>
          <Removed onDone={close} />
        </Dialog>
      )}
      {project && <AlertDialog isOpen onOpenChange={() => setRemoving(null)} width={480} title={`${project.name} 제거`} description={project.moving ? `진행 중인 문제 ${project.moving}개를 멈추고 목록에서 뺍니다. 이미 고친 파일은 그대로 남습니다. 폴더와 기록은 지우지 않으며, 다시 추가한 뒤 말을 보내면 이어서 합니다.` : '목록에서만 뺍니다. 진행 중인 일은 없습니다. 폴더와 담당·기억·기록은 지우지 않으며, 다시 추가하면 그대로 돌아옵니다.'} actionLabel={project.moving ? '멈추고 제거' : '제거'} cancelLabel="그만두기" onAction={() => { setRemoving(null); remove(project, project.moving > 0); }} />}
    </>
  );
}

export function FolderPicker({ start, onPick, onClose }) {
  const [view, setView] = useState(null);
  const open = (path) => call(`/folders?path=${encodeURIComponent(path)}`).then(setView, (error) => { problem(error.message); if (path) open(''); });
  useEffect(() => { open(start); }, []);
  return (
    <Dialog isOpen onOpenChange={onClose} width={600}>
      <DialogHeader title="폴더 고르기" subtitle={view?.path || '이 PC'} onOpenChange={onClose} />
      <div className="folders">
        {view?.parent !== null && view && <button type="button" className="line" onClick={() => open(view.parent)}><Icon name="up" size={14} /><span className="t">위 폴더로</span></button>}
        {view?.folders.map((folder) => <button key={folder.path} type="button" className="line" onClick={() => open(folder.path)}><Icon name="folder" size={14} /><span className="t">{folder.name}</span></button>)}
        {view && !view.folders.length && <p className="quiet pad">안에 폴더가 없습니다</p>}
      </div>
      <div className="acts"><Button variant="primary" label="이 폴더 고르기" isDisabled={!view?.path} onClick={() => onPick(view.path)} /><Button variant="ghost" label="그만두기" onClick={onClose} /></div>
    </Dialog>
  );
}

// 새 프로젝트는 앞의 것 옆에 있을 때가 많아 그 위 폴더부터 연다
const parentOf = (path) => path?.replace(/([\\/])[\\/]*[^\\/]*$/, '$1') ?? '';

// project 가 있으면 고치기, 없으면 새로 추가. keep: 추가할 때까지 쓰던 것을 남겨 둘 이름
export function ProjectForm({ project = null, action, keep = null, onDone, children }) {
  const { state } = useHub();
  const [{ path, name }, setValue] = useState(() => (keep && readStored(keep, null)) || { path: project?.path ?? '', name: project?.name ?? '' });
  const change = (patch) => { const next = { path, name, ...patch }; setValue(next); if (keep) writeStored(keep, next); };
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const guess = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  const moved = path.trim() !== project?.path;
  const save = async () => {
    setBusy(true);
    // 누르는 단추에 동의라고 적혀 있을 때만 동의한 것으로 보낸다
    const value = await act(() => call(project ? `/projects/${project.id}` : '/projects', { name: name.trim() || (project ? guess : ''), ...(moved && { path: path.trim(), consent: true }) }));
    setBusy(false);
    if (!value) return;
    if (keep) writeStored(keep, null);
    if (!project) added(value);
    onDone?.();
  };
  const onKeyDown = (event) => { if (event.key === 'Enter' && event.target.tagName === 'INPUT' && !event.nativeEvent.isComposing && path.trim() && !busy && !picking) { event.preventDefault(); save(); } };
  return (
    <div className="form" onKeyDown={onKeyDown}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}><div style={{ flex: 1 }}><TextInput label="프로젝트 폴더" hasAutoFocus={!isTouch()} placeholder="C:\work\my-project" value={path} onChange={(text) => change({ path: text })} /></div><Button label="폴더 고르기" onClick={() => setPicking(true)} /></div>
      <TextInput label="이름" placeholder={guess || '화면에 보일 이름'} value={name} onChange={(text) => change({ name: text })} />
      {moved && <p className="quiet" style={{ margin: 0 }}>이 폴더에 있는 자동 실행 설정(훅)과 연결 도구(MCP)도 함께 켜집니다. 믿을 수 있는 폴더만 추가하세요.</p>}
      <div className="acts" style={{ marginTop: 0 }}><span className="end" style={{ display: 'flex', gap: 8 }}>{children}<Button variant="primary" label={moved ? `동의하고 ${action}` : action} isDisabled={!path.trim() || busy} onClick={save} /></span></div>
      {picking && <FolderPicker start={path || parentOf(state.projects.at(-1)?.path ?? state.removed[0]?.path)} onClose={() => setPicking(false)} onPick={(folder) => { change({ path: folder }); setPicking(false); }} />}
    </div>
  );
}
