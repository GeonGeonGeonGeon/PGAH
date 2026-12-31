// 변경 보기: 왼쪽에 바뀐 파일, 오른쪽에 바뀐 까닭과 바뀐 줄. 줄 번호를 눌러 의견을 달고, 작업 전으로 되돌린다.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CodeDiff } from '@astryxdesign/core/CodeDiff';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useActions } from './actions.js';
import { call } from './api.js';
import { UNREAD, arrange, folderOf, reader, reasonOf, stepFrom } from './changeList.js';
import { CloudFiles } from './CloudTask.jsx';
import { Composer, Main } from './Composer.jsx';
import { patchDraft, useDraft } from './drafts.js';
import { fileName, when } from './format.js';
import { Icon } from './icons.jsx';
import { isTouch, useNarrow, usePanel } from './narrow.js';
import { Keyed, Top } from './parts.jsx';
import { go, issuePath } from './route.js';
import { act, share, useHub, useIssue } from './store.js';
import { SidePanel } from './Sidebar.jsx';
import { dismissKey, problem, toast } from './toasts.js';
import { UndoDialog } from './UndoDialog.jsx';

// 바뀐 파일을 다시 읽을 때를 정하는 값. 서버는 실행이 끝날 때와 되돌릴 때만 바뀐 파일을 적는다(server/core/runs.js 의 onExit).
// 실행 중에는 도구를 쓸 때마다 문제가 바뀌므로, 그때마다 읽지 않게 실행의 시작과 끝에 달라지는 것만 본다
export const changeKey = (view) => view && JSON.stringify([view.fileCount, view.assignments?.map(({ id, status, since }) => [id, status, since])]);

const UNDONE = 'undone';
const STATE = { undone: '되돌림', lost: '되돌릴 수 없음', gone: '보관본 정리함' };
const KIND = { added: '새 파일', deleted: '지움' };
// 폴더로 묶은 목록(isGrouped)이 아니면 이름이 같은 파일을 가릴 수 있게 폴더를 함께 보인다. 오른쪽 패널도 쓴다
export function FileLine({ file, isOn = false, isGrouped = false, onOpen }) {
  const folder = isGrouped ? '' : folderOf(file.path);
  return (
    <button type="button" className={`line${isOn ? ' on' : ''}${file.state === 'undone' ? ' held' : ''}`} data-row title={file.path} aria-current={isOn || undefined} onClick={onOpen}>
      <span className="lines"><span className="t">{fileName(file.path)}</span>{folder && <span className="folder">{folder}</span>}</span>
      <span className="e">{STATE[file.state] ?? <>{KIND[file.kind] && `${KIND[file.kind]} `}{file.count ? <><span className="add">+{file.count.added}</span>{file.count.removed > 0 && <span className="del"> −{file.count.removed}</span>}</> : null}</>}</span>
    </button>
  );
}

// 바뀐 파일의 목록. 많을 때만 찾는 칸이 있고 폴더로 묶는다. list 는 arrange 가 준 것이다
export function FileList({ list, file, query, onQuery, onOpen, children }) {
  // Alt+↑↓ 로 옮긴 파일이 목록에서 가려져 있으면 보이게 굴린다
  useEffect(() => { document.querySelector('.side [data-row].on')?.scrollIntoView({ block: 'nearest' }); }, [file?.path]);
  // 여기서 누른 Esc 는 찾기만 그만둔다. 화면 전체의 Esc(변경 보기 닫기)로 이어지지 않게 한다
  const onKeyDown = (event) => {
    if (event.nativeEvent.isComposing) { event.stopPropagation(); return; }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (query) onQuery(''); else event.currentTarget.blur(); }
    if (event.key === 'ArrowDown' && !event.altKey) { event.preventDefault(); document.querySelector('.side [data-row]')?.focus(); }
  };
  const line = (item) => <FileLine key={item.path} file={item} isOn={item === file} isGrouped={list.isMany} onOpen={() => onOpen(item.path)} />;
  return (
    <>
      {list.isMany && <TextInput size="sm" label="바뀐 파일 찾기" isLabelHidden placeholder="이름이나 폴더로 찾기" startIcon={<Icon name="search" size={14} />} hasClear value={query} onChange={onQuery} onKeyDown={onKeyDown} />}
      <div className="list">
        {list.isMany ? list.groups.map(([folder, own]) => <div key={folder}><div className="group">{`${folder || '맨 위 폴더'} · ${own.length}`}</div>{own.map(line)}</div>) : list.order.map(line)}
        {list.isMany && !list.order.length && <p className="quiet pad">{`'${query.trim()}' 이 든 이름이나 폴더가 없습니다`}</p>}
        {children}
      </div>
    </>
  );
}

// 파일이 바뀐 까닭. 두 줄씩만 보이고, 잘렸거나 고친 일이 더 있으면 펼쳐 읽는다
const REASONS = 2;
export function Why({ by }) {
  const [open, setOpen] = useState(false);
  const [isCut, setCut] = useState(false);
  const box = useRef(null);
  // 잘렸는지는 폭에 달려 있어 그린 뒤에 잰다. 펼친 동안에는 재지 않는다
  useLayoutEffect(() => {
    const own = box.current;
    if (open || !own) return undefined;
    const look = new ResizeObserver(() => setCut([...own.querySelectorAll('p')].some((item) => item.scrollHeight > item.clientHeight + 1)));
    look.observe(own);
    return () => look.disconnect();
  }, [open, by]);
  if (!by.length) return null;
  const isMore = by.length > REASONS;
  return (
    <section className={`why-changed${open ? ' open' : ''}`} aria-label="바뀐 까닭" ref={box}>
      <div className="title"><b>바뀐 까닭</b>{(open || isCut || isMore) && <button type="button" className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾ 접기' : `▸ 모두 읽기${isMore ? ` · ${by.length}건` : ''}`}</button>}</div>
      {(open ? by : by.slice(0, REASONS)).map((item) => { const { text, isReport } = reasonOf(item); return <p key={item.id}><b>{item.name}</b><span className="quiet">{isReport ? ' · ' : ' · 맡긴 일: '}</span>{text}</p>; })}
    </section>
  );
}

// 읽지 못했을 때. 앞서 읽은 것이 있으면(isOld) 그 위에 한 줄로만 알린다
export function Unread({ what, error, isOld = false, isReading = false, onAgain }) {
  const again = <Button size="sm" variant={isOld ? 'secondary' : 'primary'} label="다시 읽기" isLoading={isReading} onClick={onAgain} />;
  if (isOld) return <div className="not-read old" role="status"><span>{`새로 읽지 못해 앞서 읽은 ${what}을 보이고 있습니다. ${error}`}</span>{again}</div>;
  return <div className="not-read" role="alert"><b>{`${what}을 읽지 못했습니다`}</b><span>{error}</span>{again}</div>;
}

// 때(at)가 바뀔 때마다 읽는다. again 은 지금 다시 읽는다. 다른 것을 읽을 때는 key 로 새로 만든다
function useRead(route, isOn, at, merge) {
  const [state, setState] = useState(UNREAD);
  const own = useRef(null);
  own.current ??= reader(setState, merge);
  // no-store 가 없으면 앞 요청이 멈춰 있을 때 브라우저가 '다시 읽기' 도 붙들어 둔다(Org.jsx 의 useRead)
  const again = () => own.current.read(() => call(route, undefined, { cache: 'no-store' }));
  useEffect(() => { if (isOn) again(); return () => own.current.stop(); }, [route, isOn, at]);
  return { ...state, again };
}

export const Guide = () => <p className="how"><b>의견 달기</b>{' · 줄 번호를 누르면 그 줄에 의견을 쓸 수 있습니다. 단 의견은 아래 입력칸에서 오너에게 함께 보냅니다.'}</p>;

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
  const [writing, setWriting] = useState(null);
  const { notes } = useDraft(issueId);
  const { path } = file;
  const { data, error, isReading, again } = useRead(`/issues/${issueId}/diff?path=${encodeURIComponent(path)}`, true, file, share);
  // CodeDiff 는 그릴 때마다 모든 줄을 다시 그린다. 아래 입력칸에 글자를 칠 때마다 그러지 않게 붙들어 둔다
  const lines = useMemo(() => {
    if (!data) return null;
    if (data.why) return <p className="quiet">{data.why}</p>;
    const at = (ref) => ({ path, side: ref.side, line: ref.lineNumber });
    const save = (ref, text) => { patchDraft(issueId, ({ notes: old }) => ({ notes: [...old.filter((note) => !same(note, at(ref))), { ...at(ref), code: ref.text, text }] })); setWriting(null); };
    return <>
      <Guide />
      <CodeDiff source={{ before: data.before, after: data.after, path }} collapsible={false} isWrapped onLineNumberClick={(ref) => setWriting(at(ref))}
        renderLineAnnotation={(ref) => {
          const note = notes.find((item) => same(item, at(ref)));
          if (writing && same(writing, at(ref))) return <Remark note={note} onSave={(text) => save(ref, text)} onCancel={() => setWriting(null)} />;
          if (!note) return null;
          return <div className="remark"><b>내 의견</b><div style={{ whiteSpace: 'pre-wrap' }}>{note.text}</div><div className="acts"><Button size="sm" label="고치기" onClick={() => setWriting(at(ref))} /><Button size="sm" variant="ghost" label="지우기" onClick={() => patchDraft(issueId, ({ notes: old }) => ({ notes: old.filter((item) => !same(item, note)) }))} /></div></div>;
        }} />
    </>;
  }, [issueId, path, data, writing, notes]);
  return <>{error && <Unread what="파일 내용" error={error} isOld={Boolean(data)} isReading={isReading} onAgain={again} />}{lines}</>;
}

export function Changes({ id, file: wanted }) {
  const view = useIssue(id);
  const { state } = useHub();
  const [query, setQuery] = useState('');
  const [ask, setAsk] = useState(null);
  const body = useRef(null);
  const narrow = useNarrow();
  const [, hideList] = usePanel('left');
  const issue = view?.issue;
  const cloud = view?.cloud ?? null; // 클로드 코드 웹에서 하는 일은 이 PC 에서 바뀐 파일이 없다
  const { data, error: unread, isReading, again: load } = useRead(`/issues/${id}/changes`, Boolean(view && !cloud), changeKey(view));
  const files = data?.files ?? [];
  const list = arrange(files, query);
  const file = files.find((item) => item.path === wanted) ?? arrange(files).order[0]; // 찾는 말을 써도 보던 파일은 그대로다
  const show = (path) => go(`${issuePath(id, 'changes')}?file=${encodeURIComponent(path)}`);
  const close = () => go(issuePath(id));
  useActions({ changes: close, close, move: (step) => { const next = stepFrom(list.order, file, step); if (next) { show(next.path); body.current?.scrollTo(0, 0); } } });

  const undo = async (what, scope) => { try { setAsk({ what, scope: { issueId: id, ...scope }, ...await call('/undo/preview', { issueId: id, ...scope }) }); } catch (error) { problem(error.message); } };
  // 그사이 창을 닫았으면 늦게 온 답으로 다시 열지 않는다
  const again = async () => { try { const next = await call('/undo/preview', ask.scope); setAsk((old) => (old === ask ? { ...ask, ...next, isAgain: true } : old)); } catch (error) { problem(error.message); } };
  const revert = async (undoId) => { dismissKey(UNDONE); if (await act(() => call(`/undo/${undoId}/revert`, {}))) load(); };
  const done = ({ id: undoId, restored, lost }, skipped) => {
    load();
    const left = [lost.length > 0 && `되돌리지 못함: ${lost.join(', ')}`, skipped.length > 0 && `그대로 둠: ${skipped.join(', ')}`].filter(Boolean);
    toast({ title: restored.length === 1 ? `${fileName(restored[0])} 을 되돌렸습니다` : `파일 ${restored.length}개를 되돌렸습니다`, text: left.join('\n') || null, ms: 12000, key: UNDONE, actions: [{ label: '되돌리기 취소', run: () => revert(undoId) }] });
  };
  const live = files.filter((item) => item.state !== 'undone');
  const project = state.projects.find((item) => item.id === issue?.projectId);
  return (
    <>
      <SidePanel label="바뀐 파일">
        <div className="line head" style={{ cursor: 'default' }}><span className="t">바뀐 파일{data && ` ${live.length}`}</span>{list.isMany && query.trim() && <span className="e">찾은 것 {list.order.length}개</span>}</div>
        <FileList list={list} file={file} query={query} onQuery={setQuery} onOpen={show}>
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
        </FileList>
      </SidePanel>
      <Main of={id} isWeb={Boolean(cloud)}>
        <Top title={file?.path ?? '변경 파일'}>
          {file?.outside && <span className="where">맡은 경로 밖</span>}
          {narrow && file && <Button size="sm" label={`파일 ${files.length}개`} onClick={() => hideList(false)} />}
          {file?.state === 'changed' && <Button size="sm" label="이 파일 되돌리기" onClick={() => undo(fileName(file.path), { file: file.path })} />}
          <Keyed id="changes"><Button size="sm" label="닫기" onClick={close} /></Keyed>
        </Top>
        <div className="changes" ref={body} tabIndex={-1} data-scroll>
          {unread && <Unread what="바뀐 파일 목록" error={unread} isOld={Boolean(data)} isReading={isReading} onAgain={load} />}
          {file ? <Fragment key={file.path}><Why by={file.by} /><Diff issueId={id} file={file} /></Fragment> : cloud ? <CloudFiles /> : data && <p className="quiet">이 문제에서 바뀐 파일이 없습니다</p>}
        </div>
        {issue && <Composer of={id} project={project} placeholder="줄 번호를 누르면 의견을 달 수 있습니다" sendLabel="오너에게 보내기" cloud={cloud} models={issue.models} onModels={(models) => act(() => call(`/issues/${id}/models`, { models }))} />}
      </Main>
      {ask && <UndoDialog ask={ask} onClose={() => setAsk(null)} onDone={done} onAgain={again} />}
    </>
  );
}
