// 변경 보기: 왼쪽에 바뀐 파일, 오른쪽에 바뀐 줄. 줄 번호를 눌러 의견을 달고, 작업 전으로 되돌린다.
import { useEffect, useRef, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { CodeDiff } from '@astryxdesign/core/CodeDiff';
import { TextArea } from '@astryxdesign/core/TextArea';
import { useActions } from './actions.js';
import { call } from './api.js';
import { Composer, Main } from './Composer.jsx';
import { patchDraft, useDraft } from './drafts.js';
import { fileName, when } from './format.js';
import { Keyed, Top } from './parts.jsx';
import { go, issuePath } from './route.js';
import { act, useHub, useIssue } from './store.js';
import { SidePanel } from './Sidebar.jsx';
import { dismissKey, problem, toast } from './toasts.js';

const UNDONE = 'undone';
const STATE = { undone: '되돌림', lost: '되돌릴 수 없음', gone: '보관본 정리함' };
const KIND = { added: '새 파일', deleted: '지움' };
export function FileLine({ file, isOn = false, onOpen }) {
  return (
    <button type="button" className={`line${isOn ? ' on' : ''}${file.state === 'undone' ? ' held' : ''}`} data-row title={file.path} aria-current={isOn || undefined} onClick={onOpen}>
      <span className="t">{fileName(file.path)}</span>
      <span className="e">{STATE[file.state] ?? <>{KIND[file.kind] && `${KIND[file.kind]} `}{file.count ? <><span className="add">+{file.count.added}</span>{file.count.removed > 0 && <span className="del"> −{file.count.removed}</span>}</> : null}</>}</span>
    </button>
  );
}

// 의견 쓰는 칸. Enter 로 달고 Esc 로 그만둔다
function Remark({ note, onSave, onCancel }) {
  const [text, setText] = useState(note?.text ?? '');
  const save = () => (text.trim() ? onSave(text.trim()) : onCancel());
  return (
    <div className="remark">
      <TextArea label="의견" isLabelHidden hasAutoFocus rows={2} placeholder="이 줄에 대한 의견 (Enter 로 달기)" value={text} onChange={setText}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); save(); } if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); onCancel(); } }} />
      <div className="acts"><Button size="sm" variant="primary" label="의견 달기" onClick={save} /><Button size="sm" variant="ghost" label="그만두기" onClick={onCancel} /></div>
    </div>
  );
}

const same = (a, b) => a.path === b.path && a.side === b.side && a.line === b.line;
function Diff({ issueId, file }) {
  const [data, setData] = useState(null);
  const [writing, setWriting] = useState(null);
  const { notes } = useDraft(issueId);
  useEffect(() => { setWriting(null); setData(null); }, [issueId, file.path]);
  useEffect(() => { let live = true; call(`/issues/${issueId}/diff?path=${encodeURIComponent(file.path)}`).then((value) => { if (live) setData(value); }, (error) => problem(error.message)); return () => { live = false; }; }, [issueId, file]);
  if (!data) return null;
  if (data.why) return <p className="quiet">{data.why}</p>;
  const at = (ref) => ({ path: file.path, side: ref.side, line: ref.lineNumber });
  const save = (ref, text) => { patchDraft(issueId, ({ notes: old }) => ({ notes: [...old.filter((note) => !same(note, at(ref))), { ...at(ref), code: ref.text, text }] })); setWriting(null); };
  return (
    <CodeDiff source={{ before: data.before, after: data.after, path: file.path }} collapsible={false} isWrapped onLineNumberClick={(ref) => setWriting(at(ref))}
      renderLineAnnotation={(ref) => {
        const note = notes.find((item) => same(item, at(ref)));
        if (writing && same(writing, at(ref))) return <Remark note={note} onSave={(text) => save(ref, text)} onCancel={() => setWriting(null)} />;
        if (!note) return null;
        return <div className="remark"><b>내 의견</b><div style={{ whiteSpace: 'pre-wrap' }}>{note.text}</div><div className="acts"><Button size="sm" label="고치기" onClick={() => setWriting(at(ref))} /><Button size="sm" variant="ghost" label="지우기" onClick={() => patchDraft(issueId, ({ notes: old }) => ({ notes: old.filter((item) => !same(item, note)) }))} /></div></div>;
      }} />
  );
}

// ── 되돌리기 ── 먼저 무엇이 바뀌는지 보여 주고 묻는다
const NOTE = { lost: '보관본이 없어 그대로 둡니다', same: '이미 작업 전과 같습니다', changed: '그 뒤에 또 바뀐 내용까지 사라집니다' };
function UndoDialog({ ask, onClose, onDone }) {
  const items = ask.items;
  const busy = items.find((item) => item.state === 'busy');
  const touched = items.filter((item) => ['ready', 'changed'].includes(item.state));
  const run = async () => { const done = await act(() => call('/undo', { ...ask.scope, force: items.some((item) => item.state === 'changed') })); onClose(); if (done) onDone(done); };
  const about = (
    <span style={{ display: 'grid', gap: 4 }}>
      {busy ? <span>{busy.path} 는 지금 실행 중인 일이 고칠 수 있어 되돌릴 수 없습니다. 끝나거나 멈춘 뒤에 다시 눌러 주세요.</span> : !touched.length ? <span>되돌릴 수 있는 파일이 없습니다.</span> : <span>아래 파일을 AI 가 고치기 전 내용으로 바꿉니다. 커밋은 건드리지 않고, 되돌리기도 취소할 수 있습니다.</span>}
      {items.slice(0, 12).map((item) => <span key={item.path} className="mono">{item.path}{NOTE[item.state] && <span className={item.state === 'changed' ? 'tone-ask' : 'quiet'}> · {NOTE[item.state]}</span>}</span>)}
      {items.length > 12 && <span className="quiet">외 {items.length - 12}개</span>}
    </span>
  );
  const can = !busy && touched.length > 0;
  return <AlertDialog isOpen onOpenChange={onClose} width={560} title={`${ask.what} 되돌리기`} description={about} actionLabel={can ? `파일 ${touched.length}개 되돌리기` : '확인'} cancelLabel="그만두기" onAction={can ? run : onClose} />;
}

export function Changes({ id, file: wanted }) {
  const view = useIssue(id);
  const { state } = useHub();
  const [data, setData] = useState(null);
  const [ask, setAsk] = useState(null);
  const body = useRef(null);
  const issue = view?.issue;
  // 문제에 바뀐 것이 있을 때마다 다시 읽는다
  const load = () => call(`/issues/${id}/changes`).then(setData, (error) => problem(error.message));
  useEffect(() => { load(); }, [id, view]);
  const files = data?.files ?? [];
  const file = files.find((item) => item.path === wanted) ?? files[0];
  const show = (path) => go(`${issuePath(id, 'changes')}?file=${encodeURIComponent(path)}`);
  const close = () => go(issuePath(id));
  useActions({ changes: close, close, move: (step) => { const next = files[files.indexOf(file) + step]; if (next) { show(next.path); body.current?.scrollTo(0, 0); } } });

  const undo = async (what, scope) => { try { setAsk({ what, scope: { issueId: id, ...scope }, ...await call('/undo/preview', { issueId: id, ...scope }) }); } catch (error) { problem(error.message); } };
  const revert = async (undoId) => { dismissKey(UNDONE); if (await act(() => call(`/undo/${undoId}/revert`, {}))) load(); };
  const done = ({ id: undoId, restored, lost }) => {
    load();
    toast({ title: restored.length === 1 ? `${fileName(restored[0])} 을 작업 전으로 되돌렸습니다` : `파일 ${restored.length}개를 작업 전으로 되돌렸습니다`, text: lost.length ? `되돌리지 못함: ${lost.join(', ')}` : null, ms: 12000, key: UNDONE, actions: [{ label: '되돌리기 취소', run: () => revert(undoId) }] });
  };
  const live = files.filter((item) => item.state !== 'undone');
  const project = state.projects.find((item) => item.id === issue?.projectId);
  return (
    <>
      <SidePanel label="바뀐 파일">
        <div className="line head" style={{ cursor: 'default' }}><span className="t">바뀐 파일 {live.length}</span></div>
        <div className="list">
          {files.map((item) => <FileLine key={item.path} file={item} isOn={item === file} onOpen={() => show(item.path)} />)}
          <p className="small pad">Alt+↑↓ 파일 이동 · Esc 닫기</p>
          {live.length > 0 && <>
            <div className="line head" style={{ cursor: 'default' }}><span className="t">작업 전으로 되돌리기</span></div>
            <button type="button" className="line" onClick={() => undo('문제 전체', {})}><span className="t">문제 전체</span><span className="e">파일 {live.length}개</span></button>
            {data.scopes.map((scope) => <button key={scope.id} type="button" className="line" onClick={() => undo(`${scope.name}의 일`, { assignmentId: scope.id })}><span className="t">{scope.name}의 일만</span><span className="e">{scope.count}개</span></button>)}
          </>}
          {data?.undos.length > 0 && <>
            <div className="group">되돌린 기록</div>
            {data.undos.map((item) => <button key={item.id} type="button" className="line" title={item.files.join('\n')} onClick={() => revert(item.id)}><span className="t">{when(item.at)} · {item.files.length}개</span><span className="e">되돌리기 취소</span></button>)}
          </>}
        </div>
      </SidePanel>
      <Main of={id}>
        <Top title={file?.path ?? '변경 파일'}>
          {file && <span className="where" title={file.by.map((item) => item.goal).join('\n')}>{file.by.map((item) => `${item.name}${item.goal ? ` · ${item.goal.split('\n')[0]}` : ''}`).join(', ')}{file.outside && ' · 맡은 경로 밖'}</span>}
          {file?.state === 'changed' && <Button size="sm" label="이 파일 되돌리기" onClick={() => undo(fileName(file.path), { file: file.path })} />}
          <Keyed id="changes"><Button size="sm" label="닫기" onClick={close} /></Keyed>
        </Top>
        <div className="changes" ref={body} tabIndex={-1} data-scroll>{file ? <Diff issueId={id} file={file} /> : data && <p className="quiet">이 문제에서 바뀐 파일이 없습니다</p>}</div>
        {issue && <Composer of={id} project={project} placeholder="줄 번호를 누르면 의견을 달 수 있습니다" sendLabel="오너에게 보내기" models={issue.models} onModels={(models) => act(() => call(`/issues/${id}/models`, { models }))} />}
      </Main>
      {ask && <UndoDialog ask={ask} onClose={() => setAsk(null)} onDone={done} />}
    </>
  );
}
