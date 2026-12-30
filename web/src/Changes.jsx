// 변경 보기: 왼쪽에 바뀐 파일, 오른쪽에 바뀐 줄. 줄 번호를 눌러 의견을 달고, 작업 전으로 되돌린다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { CodeDiff } from '@astryxdesign/core/CodeDiff';
import { TextArea } from '@astryxdesign/core/TextArea';
import { useActions } from './actions.js';
import { call } from './api.js';
import { CloudFiles } from './CloudTask.jsx';
import { Composer, Main } from './Composer.jsx';
import { patchDraft, useDraft } from './drafts.js';
import { fileName, when } from './format.js';
import { isTouch, useNarrow, usePanel } from './narrow.js';
import { Keyed, Top } from './parts.jsx';
import { go, issuePath } from './route.js';
import { act, share, useHub, useIssue } from './store.js';
import { SidePanel } from './Sidebar.jsx';
import { dismissKey, problem, toast } from './toasts.js';

// 바뀐 파일을 다시 읽을 때를 정하는 값. 서버는 실행이 끝날 때와 되돌릴 때만 바뀐 파일을 적는다(server/core/runs.js 의 onExit).
// 실행 중에는 도구를 쓸 때마다 문제가 바뀌므로, 그때마다 읽지 않게 실행의 시작과 끝에 달라지는 것만 본다
export const changeKey = (view) => view && JSON.stringify([view.fileCount, view.assignments?.map(({ id, status, since }) => [id, status, since])]);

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
      <TextArea label="의견" isLabelHidden hasAutoFocus rows={2} placeholder={`이 줄에 대한 의견${isTouch() ? '' : ' (Enter 로 달기)'}`} value={text} onChange={setText}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !isTouch()) { event.preventDefault(); save(); } if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); onCancel(); } }} />
      <div className="acts"><Button size="sm" variant="primary" label="의견 달기" onClick={save} /><Button size="sm" variant="ghost" label="그만두기" onClick={onCancel} /></div>
    </div>
  );
}

const same = (a, b) => a.path === b.path && a.side === b.side && a.line === b.line;
// 파일마다 key 를 주어 새로 만든다. file 은 목록을 다시 읽을 때마다 새 것이라 그때 내용도 다시 읽는다
function Diff({ issueId, file }) {
  const [data, setData] = useState(null);
  const [writing, setWriting] = useState(null);
  const { notes } = useDraft(issueId);
  const { path } = file;
  useEffect(() => { let live = true; call(`/issues/${issueId}/diff?path=${encodeURIComponent(path)}`).then((value) => { if (live) setData((old) => share(old, value)); }, (error) => problem(error.message)); return () => { live = false; }; }, [issueId, file]);
  // CodeDiff 는 그릴 때마다 모든 줄을 다시 그린다. 아래 입력칸에 글자를 칠 때마다 그러지 않게 붙들어 둔다
  return useMemo(() => {
    if (!data) return null;
    if (data.why) return <p className="quiet">{data.why}</p>;
    const at = (ref) => ({ path, side: ref.side, line: ref.lineNumber });
    const save = (ref, text) => { patchDraft(issueId, ({ notes: old }) => ({ notes: [...old.filter((note) => !same(note, at(ref))), { ...at(ref), code: ref.text, text }] })); setWriting(null); };
    return (
      <CodeDiff source={{ before: data.before, after: data.after, path }} collapsible={false} isWrapped onLineNumberClick={(ref) => setWriting(at(ref))}
        renderLineAnnotation={(ref) => {
          const note = notes.find((item) => same(item, at(ref)));
          if (writing && same(writing, at(ref))) return <Remark note={note} onSave={(text) => save(ref, text)} onCancel={() => setWriting(null)} />;
          if (!note) return null;
          return <div className="remark"><b>내 의견</b><div style={{ whiteSpace: 'pre-wrap' }}>{note.text}</div><div className="acts"><Button size="sm" label="고치기" onClick={() => setWriting(at(ref))} /><Button size="sm" variant="ghost" label="지우기" onClick={() => patchDraft(issueId, ({ notes: old }) => ({ notes: old.filter((item) => !same(item, note)) }))} /></div></div>;
        }} />
    );
  }, [issueId, path, data, writing, notes]);
}

// ── 되돌리기 ── 먼저 무엇이 바뀌는지 보여 주고 묻는다
const NOTE = { busy: '지금은 되돌릴 수 없습니다', lost: '보관본이 없어 그대로 둡니다', same: '이미 작업 전과 같습니다', changed: '그 뒤에 또 바뀐 내용까지 사라집니다' };
// 되돌리면 지워지는 파일: 작업 전에는 없었고 지금은 있는 것. 되돌리지 못하는 파일(lost, busy)도 original 이 null 일 수 있어 상태를 함께 본다
const isGone = (item) => ['ready', 'changed'].includes(item.state) && item.original === null && item.now !== null;
const SHOWN = 12;
const AGAIN_MS = 600; // '다시 확인' 을 두 번 누른 것이 그 자리에 새로 뜬 되돌리기 단추에 닿지 않게, 확인하는 표시를 잠깐 남긴다
function UndoDialog({ ask, onClose, onDone, onAgain }) {
  // AI 가 도는 동안 사용자가 만든 파일도 함께 지워질 수 있다. 목록이 잘려도 이름이 보이게 지워지는 파일을 앞에 둔다
  const gone = ask.items.filter(isGone);
  const items = [...gone, ...ask.items.filter((item) => !isGone(item))];
  const busy = items.filter((item) => item.state === 'busy');
  // 까닭은 서버가 안다(도는 중인지, 멈춘 뒤 꺼지는 중인지). 막은 배정마다 하나씩 보이고, 까닭을 주지 않는 옛 서버면 여기 있는 글을 쓴다
  const reasons = [...Map.groupBy(busy, (item) => item.busyId).values()].map(([item]) => item.why ?? `${item.path} 는 지금 실행 중인 일이 고칠 수 있어 되돌릴 수 없습니다. 끝나거나 멈춘 뒤에 다시 눌러 주세요.`);
  const touched = items.filter((item) => ['ready', 'changed'].includes(item.state));
  const [sending, setSending] = useState(false); // 창은 다 되돌린 뒤에 닫힌다. 그동안 또 누르면 오류가 뜬다
  const run = async () => { setSending(true); const done = await act(() => call('/undo', { ...ask.scope, force: items.some((item) => item.state === 'changed') })); onClose(); if (done) onDone(done); };
  // 언제 풀리는지 화면은 모른다. 되풀이해 묻지 않고 누를 때만 서버에 다시 묻는다
  const again = async () => { setSending(true); await Promise.all([onAgain(), new Promise((resolve) => { setTimeout(resolve, AGAIN_MS); })]); setSending(false); };
  const about = (
    <span style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 4 }}>
      {busy.length ? <>{reasons.map((why) => <span key={why}>{why}</span>)}<span className={ask.isAgain ? 'tone-ask' : undefined} role="status">{ask.isAgain ? '방금 다시 확인했지만 아직 되돌릴 수 없습니다. 조금 더 있다가 다시 눌러 주세요.' : "되돌릴 수 있게 됐는지는 아래 '다시 확인' 을 누르면 알 수 있습니다."}</span></> : !touched.length ? <span>되돌릴 수 있는 파일이 없습니다.</span> : <>
        {gone.length < touched.length && <span>아래 파일을 AI 가 고치기 전 내용으로 바꿉니다.</span>}
        {gone.length > 0 && <span className="tone-ask">{gone.length < touched.length ? '그 가운데 ' : '아래 파일 '}{gone.length}개는 작업 전에 없던 파일이라 지워집니다. 그동안 직접 만든 파일이 섞여 있지 않은지 봐 주세요.</span>}
        <span>커밋은 건드리지 않고, 되돌리기도 취소할 수 있습니다.{gone.length > 0 && ' 취소하면 지워진 파일도 다시 생깁니다.'}</span>
      </>}
      {items.slice(0, SHOWN).map((item) => <span key={item.path} className="mono">{item.path}{isGone(item) && <span className="tone-ask"> · 지워집니다</span>}{NOTE[item.state] && <span className={item.state === 'changed' ? 'tone-ask' : 'quiet'}> · {NOTE[item.state]}</span>}</span>)}
      {items.length > SHOWN && <span className="quiet">외 {items.length - SHOWN}개{gone.length > SHOWN && <span className="tone-ask"> · 그 가운데 {gone.length - SHOWN}개도 지워집니다</span>}</span>}
    </span>
  );
  const [label, action] = busy.length ? ['다시 확인', again] : touched.length ? [`파일 ${touched.length}개 되돌리기`, run] : ['확인', onClose];
  // 창은 body 의 줄바꿈 설정을 이어받지 못한다. 제목·까닭·목록의 띄어쓰기 없는 긴 파일 이름이 좁은 화면에서 잘리지 않게 여기서 준다
  return <AlertDialog isOpen onOpenChange={onClose} width={560} style={{ overflowWrap: 'anywhere' }} title={`${ask.what} 되돌리기`} description={about} actionLabel={label} actionVariant={busy.length ? 'primary' : undefined} cancelLabel="그만두기" isActionLoading={sending} onAction={action} />;
}

export function Changes({ id, file: wanted }) {
  const view = useIssue(id);
  const { state } = useHub();
  const [data, setData] = useState(null);
  const [ask, setAsk] = useState(null);
  const body = useRef(null);
  const narrow = useNarrow();
  const [, hideList] = usePanel('left');
  const issue = view?.issue;
  const cloud = view?.cloud ?? null; // 클로드 코드 웹에서 하는 일은 이 PC 에서 바뀐 파일이 없다
  const load = () => call(`/issues/${id}/changes`).then(setData, (error) => problem(error.message));
  useEffect(() => { if (view && !cloud) load(); }, [id, changeKey(view)]);
  const files = data?.files ?? [];
  const file = files.find((item) => item.path === wanted) ?? files[0];
  const show = (path) => go(`${issuePath(id, 'changes')}?file=${encodeURIComponent(path)}`);
  const close = () => go(issuePath(id));
  useActions({ changes: close, close, move: (step) => { const next = files[files.indexOf(file) + step]; if (next) { show(next.path); body.current?.scrollTo(0, 0); } } });

  const undo = async (what, scope) => { try { setAsk({ what, scope: { issueId: id, ...scope }, ...await call('/undo/preview', { issueId: id, ...scope }) }); } catch (error) { problem(error.message); } };
  // 그사이 창을 닫았으면 늦게 온 답으로 다시 열지 않는다
  const again = async () => { try { const next = await call('/undo/preview', ask.scope); setAsk((old) => (old === ask ? { ...ask, ...next, isAgain: true } : old)); } catch (error) { problem(error.message); } };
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
          {!narrow && <p className="small pad">Alt+↑↓ 파일 이동 · Esc 닫기</p>}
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
      <Main of={id} isWeb={Boolean(cloud)}>
        <Top title={file?.path ?? '변경 파일'}>
          {file && <span className="where" title={file.by.map((item) => item.goal).join('\n')}>{file.by.map((item) => `${item.name}${item.goal ? ` · ${item.goal.split('\n')[0]}` : ''}`).join(', ')}{file.outside && ' · 맡은 경로 밖'}</span>}
          {narrow && file && <Button size="sm" label={`파일 ${files.length}개`} onClick={() => hideList(false)} />}
          {file?.state === 'changed' && <Button size="sm" label="이 파일 되돌리기" onClick={() => undo(fileName(file.path), { file: file.path })} />}
          <Keyed id="changes"><Button size="sm" label="닫기" onClick={close} /></Keyed>
        </Top>
        <div className="changes" ref={body} tabIndex={-1} data-scroll>{file ? <Diff key={file.path} issueId={id} file={file} /> : cloud ? <CloudFiles /> : data && <p className="quiet">이 문제에서 바뀐 파일이 없습니다</p>}</div>
        {issue && <Composer of={id} project={project} placeholder="줄 번호를 누르면 의견을 달 수 있습니다" sendLabel="오너에게 보내기" cloud={cloud} models={issue.models} onModels={(models) => act(() => call(`/issues/${id}/models`, { models }))} />}
      </Main>
      {ask && <UndoDialog ask={ask} onClose={() => setAsk(null)} onDone={done} onAgain={again} />}
    </>
  );
}
