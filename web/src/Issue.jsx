// 문제 화면: 제목 줄, 진행 점, 오너와의 대화, 입력칸, 오른쪽 패널(조직도·변경 파일).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { useActions } from './actions.js';
import { call } from './api.js';
import { Cards } from './Cards.jsx';
import { Composer, Main } from './Composer.jsx';
import { STEPS } from './format.js';
import { MemoryCards } from './MemoryCards.jsx';
import { Messages } from './Messages.jsx';
import { AssignmentDialog } from './Org.jsx';
import { Keyed, Top, Usage } from './parts.jsx';
import { Base } from './Rich.jsx';
import { RightPanel } from './RightPanel.jsx';
import { go, issuePath } from './route.js';
import { act, useHub, useIssue } from './store.js';
import { useStored, writeStored } from './stored.js';
import { toast } from './toasts.js';
import { WANT, settle } from './todos.js';

function Steps({ step, skipped }) {
  const look = (index) => (index === step ? 'now' : index > step ? undefined : skipped.includes(index) ? 'skip' : 'done');
  return <div className="steps" role="img" aria-label={`진행: ${STEPS[step] ?? '모두 끝남'}`}>{STEPS.map((name, index) => <span key={name} className={look(index)} title={look(index) === 'skip' ? '이 문제에서는 거치지 않은 단계입니다' : undefined}><i />{name}</span>)}</div>;
}

const NEAR = 80;
// 열면 마지막 답변의 첫머리가 보이게 하고, 맨 아래를 보고 있을 때만 새 말을 따라간다
function useFollow(id, ready, last) {
  const chat = useRef(null);
  const near = useRef(true);
  const toLatest = () => {
    const box = chat.current;
    if (!box) return;
    const answer = [...box.querySelectorAll('[data-answer]')].at(-1);
    const bottom = box.scrollHeight - box.clientHeight;
    box.scrollTop = answer ? Math.min(bottom, answer.offsetTop - box.offsetTop - 12) : bottom;
  };
  useLayoutEffect(() => { if (ready) { toLatest(); near.current = true; } }, [id, ready]);
  useLayoutEffect(() => { if (near.current) toLatest(); }, [last]);
  const onScroll = () => {
    const box = chat.current;
    const answer = [...box.querySelectorAll('[data-answer]')].at(-1);
    near.current = box.scrollHeight - box.clientHeight - box.scrollTop < NEAR || (answer && box.scrollTop >= answer.offsetTop - box.offsetTop - NEAR);
  };
  return [chat, onScroll];
}

export function Issue({ id }) {
  const view = useIssue(id);
  const { state } = useHub();
  const [want] = useStored(WANT, null);
  const [detail, setDetail] = useState(null);
  const issue = view?.issue;
  const last = view?.messages?.at(-1)?.id;
  const [chat, onScroll] = useFollow(id, Boolean(issue), last);

  // 같은 문제로 판단돼 합쳐졌으면 기존 문제로 옮겨 준다
  useEffect(() => {
    if (!issue?.mergedInto) return;
    toast({ title: '같은 문제가 있어 그쪽으로 옮겼습니다', text: '새로 쓴 요청도 그 대화에 이어졌습니다.', key: 'merged' });
    go(issuePath(issue.mergedInto));
  }, [issue?.mergedInto]);
  // 답할 것을 눌러 들어왔으면 그 카드의 첫 단추로 초점을 옮긴다
  useEffect(() => {
    if (want?.issueId !== id || !issue) return;
    const done = want.key.startsWith('done:');
    const target = done ? document.querySelector('[data-complete]') : document.querySelector(`[data-todo="${CSS.escape(want.key)}"] [data-first]`);
    if (!target && view.todos.some((todo) => todo.key === want.key)) return;
    if (!done) target?.closest('[data-todo]').scrollIntoView({ block: 'nearest' });
    target?.focus({ preventScroll: true });
    writeStored(WANT, null);
  }, [want, id, view]);

  const open = issue?.status === 'open';
  const isDone = view?.todos?.some((todo) => todo.kind === 'done');
  const complete = () => settle(id, () => call(`/issues/${id}/complete`, {}), { home: true });
  const reopen = () => act(() => call(`/issues/${id}/reopen`, {}));
  const stop = () => act(() => call(`/issues/${id}/stop`, {}));
  useActions({
    complete: open ? complete : null, reopen: issue?.status === 'done' ? reopen : null, stop: view?.canStop ? stop : null, changes: issue ? () => go(issuePath(id, 'changes')) : null,
    hold: open ? async () => { if (await act(() => call(`/issues/${id}/hold`, { held: !issue.heldAt }))) toast({ title: issue.heldAt ? '보류를 풀었습니다' : '보류했습니다', ms: 2500, key: 'held' }); } : null,
  });

  if (!view || view.error) return <Main of={id}><Top title={view?.error ? '열 수 없습니다' : '여는 중'}><Usage /></Top><div className="body quiet">{view?.error}</div></Main>;
  const project = state.projects.find((item) => item.id === issue.projectId);
  const placeholder = !open ? '이어서 말하면 이 문제가 다시 열립니다' : view.mark === 'lim' ? '지금 보내면 충전 뒤에 전달됩니다' : view.questions.length ? '직접 써서 답해도 됩니다' : view.mark === 'run' ? '오너에게 말하기 · 실행 중에도 보낼 수 있습니다 (Ctrl+Enter 는 새 문제로)' : '오너에게 말하기 (Ctrl+Enter 는 새 문제로)';
  return (
    <Base.Provider value={{ projectId: issue.projectId, dir: '' }}>
      <Main of={id}>
        <Top mark={view.mark} title={issue.title}>
          {issue.heldAt && <span className="quiet">보류함</span>}<Usage />
          {view.canStop && <Button size="sm" label="중단" tooltip="담당과 작업자를 모두 멈춥니다" onClick={stop} />}
          {open ? <Keyed id="complete"><Button data-complete size="sm" variant={isDone ? 'primary' : 'secondary'} label="완료" onClick={complete} /></Keyed> : <Button size="sm" label="완료 취소" onClick={reopen} />}
        </Top>
        <Steps step={view.step} skipped={view.skipped} />
        <div className="chat" ref={chat} onScroll={onScroll} tabIndex={-1} data-scroll><Messages view={view} onDetail={setDetail} />{open && <Cards view={view} />}<MemoryCards view={view} /></div>
        <Composer key={id} of={id} project={project} placeholder={placeholder} models={issue.models} onModels={(models) => act(() => call(`/issues/${id}/models`, { models }))} />
      </Main>
      <RightPanel view={view} onDetail={setDetail} />
      {detail && <AssignmentDialog id={detail} version={view.assignments.find((item) => item.id === detail)} onClose={() => setDetail(null)} />}
    </Base.Provider>
  );
}
