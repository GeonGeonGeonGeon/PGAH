// 오너에게 보내는 글을 쓰는 칸. 홈에서는 새 요청, 문제 화면과 변경 보기에서는 이어 말하기다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Popover } from '@astryxdesign/core/Popover';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Token } from '@astryxdesign/core/Token';
import { useActions } from './actions.js';
import { call } from './api.js';
import { CloudNote, NO_FILES, cloudPlaceholder, isReady, notReady } from './CloudTask.jsx';
import { attach, bodyOf, cancelUpload, dropApart, dropNotes, endSend, isEmpty, isSettled, keepApart, moveBack, patchDraft, readDraft, sendIdOf, useApart, useDraft, useUploading, whyStay } from './drafts.js';
import { fileName, size } from './format.js';
import { Icon } from './icons.jsx';
import { IssueModels } from './ModelPicker.jsx';
import { isTouch, useNarrow } from './narrow.js';
import { askPermission } from './Notifier.jsx';
import { Keyed } from './parts.jsx';
import { openAdd } from './Projects.jsx';
import { currentRoute, go, issuePath } from './route.js';
import { act, useHub } from './store.js';
import { useStored, writeStored } from './stored.js';
import { problem, toast } from './toasts.js';

export const NEW = 'new';
const ADD = 'add';
const FOCUS = '~focus-input';
const BLOCKED = '~cloud-blocked'; // 웹으로 보내기 전 확인에서 걸린 것
const [PC, WEB] = ['pc', 'web'];
const PLACES = [{ value: PC, label: '돌릴 곳: 이 PC' }, { value: WEB, label: '돌릴 곳: 클로드 코드 웹' }];
// 새 요청 칸에 초점을 둔다. 누구의 칸인지 적어, 아직 떠 있는 앞 화면의 칸이 가로채지 않게 한다
export const focusInput = () => writeStored(FOCUS, NEW);

const take = (of, files, isWeb) => { if (isWeb) problem(NO_FILES); else attach(of, files); };
// 가운데 전체에 파일을 끌어다 놓을 수 있게 한다. isWeb: 클로드 코드 웹에서 하는 문제
export function Main({ of, isWeb = false, children }) {
  const [over, setOver] = useState(false);
  const has = (event) => event.dataTransfer.types.includes('Files');
  return (
    <main className={`main${over ? ' dropping' : ''}`}
      onDragOver={(event) => { if (has(event)) { event.preventDefault(); setOver(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOver(false); }}
      onDrop={(event) => { if (has(event)) { event.preventDefault(); setOver(false); take(of, event.dataTransfer.files, isWeb || readDraft(of).cloud); } }}>
      {children}
    </main>
  );
}

function Chips({ of, draft, waiting }) {
  if (!draft.files.length && !draft.notes.length && !waiting.length) return null;
  const notes = [...Map.groupBy(draft.notes, (note) => note.path)];
  return (
    <div className="chips">
      {draft.files.map((file) => <Token key={file.hash} size="sm" label={`${file.name} · ${file.note ?? size(file.size)}`} onRemove={() => patchDraft(of, ({ files }) => ({ files: files.filter((item) => item.hash !== file.hash) }))} />)}
      {waiting.map((file) => <Token key={file.id} size="sm" color="gray" icon={<Spinner size="sm" />} label={`${file.name} · 올리는 중`} onRemove={() => cancelUpload(of, file.id)} />)}
      {notes.map(([path, list]) => <Token key={path} size="sm" color="blue" label={`의견 ${list.length}개 · ${fileName(path)}`} onRemove={() => dropNotes(of, path)} />)}
    </div>
  );
}

// 보던 문제에서 Ctrl+Enter 나 '새 문제로' 로 연 새 문제에, 새 문제로 보냈다는 것과 원래 문제를 알리고 잘못 보냈으면 옮기게 한다
function Apart({ of }) {
  const own = useApart(of);
  const { state, issues } = useHub();
  const [busy, setBusy] = useState(false);
  const view = issues[of];
  if (!own || !view?.issue || (!own.moved && isSettled(view))) return null;
  const why = own.moved ? null : whyStay(view);
  const title = state.issues.find((issue) => issue.id === own.from)?.title ?? own.title;
  const move = async () => {
    setBusy(true);
    const done = await act(() => moveBack(of));
    setBusy(false);
    if (!done) return;
    toast({ title: `원래 문제 #${own.from} 로 옮겼습니다`, text: done.left ? `새 문제 #${of} 는 멈췄지만 완료로 바꾸지 못했습니다. ${done.left}` : `새 문제 #${of} 는 멈추고 완료로 바꿨습니다.`, key: 'moved' });
    // 기다리는 사이 다른 화면으로 갔으면 끌고 오지 않는다
    if (currentRoute().id === of) go(issuePath(own.from));
  };
  const text = own.moved ? '여기서 다시 말하면 두 문제에서 함께 일하게 됩니다.'
    : why ? `${why}. 원래 문제에 이어 할 말은 그쪽에서 써 주세요.`
      : own.unsure ? `#${own.from} 가 받았는지 확인하지 못했습니다. 다시 옮겨도 한 번만 보냅니다. 여기서 이어 하려면 #${own.from} 에 같은 말이 없는지 먼저 확인해 주세요.`
        : view.canStop ? '잘못 보냈으면 옮길 수 있습니다. 여기 일은 멈추고, 쓴 글과 붙인 파일이 원래 문제로 갑니다. 이미 고친 파일은 되돌리지 않습니다.'
          : '여기 일은 멈춰 있고 쓴 글과 붙인 파일은 그대로 있습니다. 원래 문제로 옮기거나, 여기서 하려면 아래에 말을 보내세요.';
  return (
    <section className="box apart" role="status">
      <b>{own.moved ? '원래 문제로 옮긴 요청입니다' : '새 문제로 보냈습니다'}</b>
      <div className="from">원래 문제: #{own.from} {title}</div>
      <p>{text}</p>
      <div className="acts">
        {!own.moved && !why && <Button size="sm" label={own.unsure ? '다시 옮기기' : '원래 문제로 옮기기'} isLoading={busy} isDisabled={busy} onClick={move} />}
        <Button size="sm" variant="ghost" label="원래 문제 보기" onClick={() => go(issuePath(own.from))} />
        <Button size="sm" variant="ghost" label={own.moved || why ? '닫기' : '새 문제가 맞음'} isDisabled={busy} onClick={() => dropApart(of)} />
      </div>
    </section>
  );
}

// project: 새 요청이 갈 프로젝트. onProject 가 있으면(새 요청) 고를 수 있다. models/onModels: 이미 있는 문제의 모델.
// cloud: 이미 있는 문제를 클로드 코드 웹에서 하고 있으면 그 상태
export function Composer({ of, project, onProject = null, placeholder, sendLabel = '보내기', models: saved = null, onModels = null, cloud = null, autoFocus = false }) {
  const { state, issues } = useHub();
  const draft = useDraft(of);
  const waiting = useUploading(of);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const narrow = useNarrow();
  const input = useRef(null);
  const picker = useRef(null);
  const wanted = useStored(FOCUS, null)[0] === of;
  const isNew = of === NEW;
  const isWeb = isNew ? draft.cloud : Boolean(cloud);
  const [blocked, setBlocked] = useStored(BLOCKED, null);
  const models = isNew ? draft.models : saved;
  const isChanged = Object.keys(models ?? {}).length > 0; // 모두 기본으로 되돌리면 서버는 빈 것을 준다
  // Popover 는 닫혀 있어도 안을 그린다. 글자를 칠 때마다 모델 목록 네 벌을 다시 그리지 않게 붙들어 둔다
  const picks = useMemo(() => <IssueModels value={models} onChange={(next) => (isNew ? patchDraft(of, { models: next }) : onModels(next))} />, [isNew, of, models, onModels]);

  // 손가락으로 쓸 때 저절로 초점을 두면 홈을 열 때마다 화면 키보드가 올라온다
  useEffect(() => { if (wanted || (autoFocus && !isTouch())) { input.current?.focus(); writeStored(FOCUS, null); } }, [wanted, autoFocus]);
  useActions({ input: () => input.current?.focus(), models: isWeb ? null : () => setOpen(true) });

  // 웹은 GitHub 에 있는 것만 본다. 올리지 않은 수정이 있으면 보내지 않고 무엇인지 보인다
  const canStart = async () => {
    setBlocked(null);
    try {
      const check = await call(`/projects/${project.id}/cloud/check`);
      if (check.ok) return readDraft(of).cloud; // 확인하는 사이 다른 화면에 다녀와 '이 PC' 로 바꿨으면 보내지 않는다
      setBlocked({ ...check, projectId: project.id });
      if (!input.current) problem('먼저 해결할 것이 있어 웹으로 보내지 않았습니다. 홈의 요청칸에서 확인해 주세요');
    } catch (error) { problem(`GitHub 와 다른 점을 확인하지 못해 웹으로 보내지 않았습니다. ${error.message}`); }
    return false;
  };
  const send = async ({ apart = false } = {}) => {
    const now = readDraft(of);
    const starts = isNew && now.cloud; // 웹에서 새 일을 시작한다. 문제 화면에서 여는 새 문제는 언제나 이 PC 에서 돈다
    if (busy || isEmpty(now)) return;
    if (waiting.length) { problem('파일을 올리는 중입니다. 끝난 뒤에 보내 주세요'); return; }
    if (!project) { problem('프로젝트를 먼저 골라 주세요'); return; }
    if (starts && !isReady(project)) { problem(notReady(project)); return; }
    if (starts && now.files.length) { problem(`${NO_FILES}. 붙인 파일을 빼고 보내 주세요`); return; }
    askPermission();
    setBusy(true);
    const body = bodyOf(now);
    const opens = isNew || apart; // 새 문제를 연다
    const route = opens ? '/issues' : `/issues/${of}/messages`;
    const sendId = sendIdOf(of, [route, project.id, ...(starts ? [WEB] : [])]);
    if (starts && !await canStart()) { setBusy(false); return; }
    const made = await act(async () => {
      const value = await call(route, { ...body, sendId, ...(opens && { projectId: project.id, models: isNew && !starts ? now.models : null }), ...(starts && { cloud: true }) });
      endSend(of, sendId, body);
      if (opens && !isNew) keepApart({ id: value.id, from: of, title: issues[of]?.issue?.title ?? '', body });
      return value;
    });
    setBusy(false);
    if (!made) return;
    if (opens) go(issuePath(made.id));
  };

  const onKeyDown = (event) => {
    // 한글을 조합하는 중의 Enter 는 글자를 확정하는 키다
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing || (isTouch() && !event.ctrlKey)) return;
    event.preventDefault();
    send({ apart: event.ctrlKey });
  };
  const onPaste = (event) => {
    // 엑셀처럼 글과 그림을 함께 주는 복사는 글로 붙인다
    if (!event.clipboardData.files.length || event.clipboardData.getData('text/plain')) return;
    event.preventDefault();
    take(of, event.clipboardData.files, isWeb);
  };

  return (<>
    {!isNew && <Apart of={of} />}
    <Keyed id="input" wide>
      <div className="composer">
        <TextArea ref={input} label={isNew ? '새 요청' : isWeb ? '웹에서 하는 일에 말하기' : '오너에게 말하기'} isLabelHidden rows={isNew ? 2 : 1} controlClassName="field" placeholder={!isWeb ? placeholder : isNew ? '클로드 코드 웹에서 무엇을 할까요?' : cloudPlaceholder(cloud)}
          value={draft.text} onChange={(text) => patchDraft(of, { text })} onKeyDown={onKeyDown} onPaste={onPaste} />
        <Chips of={of} draft={draft} waiting={waiting} />
        {isNew && isWeb && <CloudNote project={project} hasFiles={draft.files.length > 0} isBusy={busy} blocked={blocked?.projectId === project?.id ? blocked : null} />}
        <div className="bar">
          {onProject && <Selector label="프로젝트" presentation="adaptive" isLabelHidden size="sm" variant="secondary" options={[...state.projects.map(({ id, name }) => ({ value: String(id), label: `프로젝트: ${name}` })), { value: ADD, label: '+ 프로젝트 추가' }]} value={project ? String(project.id) : undefined} placeholder="프로젝트 고르기" onChange={(id) => (id === ADD ? openAdd() : onProject(Number(id)))} />}
          {isNew && <Selector label="돌릴 곳" presentation="adaptive" isLabelHidden size="sm" variant="secondary" isDisabled={busy} options={PLACES} value={isWeb ? WEB : PC} onChange={(place) => { setBlocked(null); patchDraft(of, { cloud: place === WEB }); }} />}
          {!isWeb && <>
            <Button size="sm" label="첨부" isIconOnly={narrow} icon={<Icon name="clip" size={15} />} onClick={() => picker.current.click()} />
            <input ref={picker} type="file" multiple hidden onChange={(event) => { attach(of, event.target.files); event.target.value = ''; }} />
            <Popover label="이번 문제만 모델 바꾸기" placement="above" presentation="adaptive" isModal={false} isOpen={open} onOpenChange={setOpen} content={picks}>
              <Button size="sm" label={`모델: ${isChanged ? '이번만 바꿈' : '기본'}`} />
            </Popover>
          </>}
          <div className="end">
            {narrow && !isNew && <Button size="sm" variant="ghost" label="새 문제로" isDisabled={isEmpty(draft) || busy || waiting.length > 0} onClick={() => send({ apart: true })} />}
            <Button size="sm" variant="primary" label={!isWeb ? sendLabel : isNew ? '웹으로 보내기' : '보내기'} isLoading={busy} isDisabled={isEmpty(draft) || waiting.length > 0 || (isNew && isWeb && (draft.files.length > 0 || !isReady(project)))} onClick={() => send()} />
          </div>
        </div>
      </div>
    </Keyed>
  </>);
}
