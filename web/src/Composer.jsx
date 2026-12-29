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
import { attach, bodyOf, endSend, isEmpty, patchDraft, readDraft, sendIdOf, useDraft, useUploading } from './drafts.js';
import { fileName, size } from './format.js';
import { Icon } from './icons.jsx';
import { IssueModels } from './ModelPicker.jsx';
import { isTouch, useNarrow } from './narrow.js';
import { askPermission } from './Notifier.jsx';
import { Keyed } from './parts.jsx';
import { openAdd } from './Projects.jsx';
import { go, issuePath } from './route.js';
import { act, useHub } from './store.js';
import { useStored, writeStored } from './stored.js';
import { problem, toast } from './toasts.js';

export const NEW = 'new';
const ADD = 'add';
const FOCUS = '~focus-input';
// 새 요청 칸에 초점을 둔다. 누구의 칸인지 적어, 아직 떠 있는 앞 화면의 칸이 가로채지 않게 한다
export const focusInput = () => writeStored(FOCUS, NEW);

// 가운데 전체에 파일을 끌어다 놓을 수 있게 한다
export function Main({ of, children }) {
  const [over, setOver] = useState(false);
  const has = (event) => event.dataTransfer.types.includes('Files');
  return (
    <main className={`main${over ? ' dropping' : ''}`}
      onDragOver={(event) => { if (has(event)) { event.preventDefault(); setOver(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOver(false); }}
      onDrop={(event) => { if (has(event)) { event.preventDefault(); setOver(false); attach(of, event.dataTransfer.files); } }}>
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
      {waiting.map((file) => <Token key={file.id} size="sm" color="gray" icon={<Spinner size="sm" />} label={`${file.name} · 올리는 중`} />)}
      {notes.map(([path, list]) => <Token key={path} size="sm" color="blue" label={`의견 ${list.length}개 · ${fileName(path)}`} onRemove={() => patchDraft(of, ({ notes: old }) => ({ notes: old.filter((note) => note.path !== path) }))} />)}
    </div>
  );
}

// project: 새 요청이 갈 프로젝트. onProject 가 있으면(새 요청) 고를 수 있다. models/onModels: 이미 있는 문제의 모델
export function Composer({ of, project, onProject = null, placeholder, sendLabel = '보내기', models: saved = null, onModels = null, autoFocus = false }) {
  const { state } = useHub();
  const draft = useDraft(of);
  const waiting = useUploading(of);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const narrow = useNarrow();
  const input = useRef(null);
  const picker = useRef(null);
  const wanted = useStored(FOCUS, null)[0] === of;
  const isNew = of === NEW;
  const models = isNew ? draft.models : saved;
  const isChanged = Object.keys(models ?? {}).length > 0; // 모두 기본으로 되돌리면 서버는 빈 것을 준다
  // Popover 는 닫혀 있어도 안을 그린다. 글자를 칠 때마다 모델 목록 네 벌을 다시 그리지 않게 붙들어 둔다
  const picks = useMemo(() => <IssueModels value={models} onChange={(next) => (isNew ? patchDraft(of, { models: next }) : onModels(next))} />, [isNew, of, models, onModels]);

  // 손가락으로 쓸 때 저절로 초점을 두면 홈을 열 때마다 화면 키보드가 올라온다
  useEffect(() => { if (wanted || (autoFocus && !isTouch())) { input.current?.focus(); writeStored(FOCUS, null); } }, [wanted, autoFocus]);
  useActions({ input: () => input.current?.focus(), models: () => setOpen(true) });

  const send = async ({ apart = false } = {}) => {
    const now = readDraft(of);
    if (busy || isEmpty(now)) return;
    if (waiting.length) { problem('파일을 올리는 중입니다. 끝난 뒤에 보내 주세요'); return; }
    if (!project) { problem('프로젝트를 먼저 골라 주세요'); return; }
    askPermission();
    setBusy(true);
    const body = bodyOf(now);
    const opens = isNew || apart; // 새 문제를 연다
    const route = opens ? '/issues' : `/issues/${of}/messages`;
    const sendId = sendIdOf(of, [route, project.id]);
    const made = await act(async () => {
      const value = await call(route, { ...body, sendId, ...(opens && { projectId: project.id, models: isNew ? now.models : null }) });
      endSend(of, sendId, body);
      return value;
    });
    setBusy(false);
    if (!made) return;
    if (apart) toast({ title: '새 문제로 보냈습니다', text: body.text.slice(0, 80) || now.files[0]?.name, actions: [{ label: '열기', run: () => go(issuePath(made.id)) }] });
    else if (isNew) go(issuePath(made.id));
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
    attach(of, event.clipboardData.files);
  };

  return (
    <Keyed id="input" wide>
      <div className="composer">
        <TextArea ref={input} label={isNew ? '새 요청' : '오너에게 말하기'} isLabelHidden rows={isNew ? 2 : 1} controlClassName="field" placeholder={placeholder}
          value={draft.text} onChange={(text) => patchDraft(of, { text })} onKeyDown={onKeyDown} onPaste={onPaste} />
        <Chips of={of} draft={draft} waiting={waiting} />
        <div className="bar">
          {onProject && <Selector label="프로젝트" presentation="adaptive" isLabelHidden size="sm" variant="secondary" options={[...state.projects.map(({ id, name }) => ({ value: String(id), label: `프로젝트: ${name}` })), { value: ADD, label: '+ 프로젝트 추가' }]} value={project ? String(project.id) : undefined} placeholder="프로젝트 고르기" onChange={(id) => (id === ADD ? openAdd() : onProject(Number(id)))} />}
          <Button size="sm" label="첨부" isIconOnly={narrow} icon={<Icon name="clip" size={15} />} onClick={() => picker.current.click()} />
          <input ref={picker} type="file" multiple hidden onChange={(event) => { attach(of, event.target.files); event.target.value = ''; }} />
          <Popover label="이번 문제만 모델 바꾸기" placement="above" presentation="adaptive" isModal={false} isOpen={open} onOpenChange={setOpen} content={picks}>
            <Button size="sm" label={`모델: ${isChanged ? '이번만 바꿈' : '기본'}`} />
          </Popover>
          <div className="end">
            {narrow && !isNew && <Button size="sm" variant="ghost" label="새 문제로" isDisabled={isEmpty(draft) || busy || waiting.length > 0} onClick={() => send({ apart: true })} />}
            <Button size="sm" variant="primary" label={sendLabel} isLoading={busy} isDisabled={isEmpty(draft) || waiting.length > 0} onClick={() => send()} />
          </div>
        </div>
      </div>
    </Keyed>
  );
}
