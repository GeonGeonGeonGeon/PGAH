// 프로젝트 등록과 폴더 고르기. 첫 실행과 설정이 함께 쓴다.
import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { TextInput } from '@astryxdesign/core/TextInput';
import { call } from './api.js';
import { Icon } from './icons.jsx';
import { problem } from './toasts.js';

function FolderPicker({ start, onPick, onClose }) {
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

// project 가 있으면 고치기, 없으면 새로 등록
export function ProjectForm({ project = null, action, onDone, children }) {
  const [path, setPath] = useState(project?.path ?? '');
  const [name, setName] = useState(project?.name ?? '');
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const guess = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  const moved = path.trim() !== project?.path;
  const save = async () => {
    setBusy(true);
    // 누르는 단추에 동의라고 적혀 있을 때만 동의한 것으로 보낸다
    try { await call(project ? `/projects/${project.id}` : '/projects', { name: name.trim() || guess, ...(moved && { path: path.trim(), consent: true }) }); onDone(); } catch (error) { problem(error.message); }
    setBusy(false);
  };
  return (
    <div className="form">
      <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}><div style={{ flex: 1 }}><TextInput label="프로젝트 폴더" placeholder="C:\work\my-project" value={path} onChange={setPath} /></div><Button label="폴더 고르기" onClick={() => setPicking(true)} /></div>
      <TextInput label="이름" placeholder={guess || '화면에 보일 이름'} value={name} onChange={setName} />
      {moved && <p className="quiet" style={{ margin: 0 }}>이 폴더에 있는 자동 실행 설정(훅)과 연결 도구(MCP)도 함께 켜집니다. 믿을 수 있는 폴더만 등록하세요.</p>}
      <div className="acts" style={{ marginTop: 0 }}><span className="end" style={{ display: 'flex', gap: 8 }}>{children}<Button variant="primary" label={moved ? `동의하고 ${action}` : action} isDisabled={!path.trim() || busy} onClick={save} /></span></div>
      {picking && <FolderPicker start={path} onClose={() => setPicking(false)} onPick={(folder) => { setPath(folder); setPicking(false); }} />}
    </div>
  );
}
