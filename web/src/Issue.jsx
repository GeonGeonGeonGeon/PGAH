// 문제 화면: 제목 줄, 진행 점, 오너와의 대화, 입력칸, 오른쪽 패널(조직도·변경 파일).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { useActions } from './actions.js';
import { call } from './api.js';
import { Cards } from './Cards.jsx';
import { CloudState, CloudTask } from './CloudTask.jsx';
import { Composer, Main } from './Composer.jsx';
import { asking, useFollow } from './follow.js';
import { STEPS } from './format.js';
import { Guard } from './Guard.jsx';
import { MemoryCards } from './MemoryCards.jsx';
import { Messages } from './Messages.jsx';
import { useNarrow, usePanel } from './narrow.js';
import { AssignmentDialog } from './Org.jsx';
import { Blocker, Keyed, Mark, Progress, Top, Usage, Worked, toneOf } from './parts.jsx';
import { Base } from './Rich.jsx';
import { RightPanel } from './RightPanel.jsx';
import { go, issuePath } from './route.js';
import { act, useHub, useIssue } from './store.js';
import { useStored, writeStored } from './stored.js';
import { toast } from './toasts.js';
import { WANT, settle } from './todos.js';

// 다섯 단계 가운데 온 자리에는 점 대신 상태 모양을 둔다. 기다리거나 답할 것이 있으면 단계 이름 옆에 그 상태도 적는다.
// 아랫줄에는 지금 도는 중인지, 멈춰 있다면 무엇을 기다리는지, 막고 있는 작업이 무엇인지 적는다
function Steps({ view }) {
  const { step, skipped, mark, progress, why, blocker, assignments, cloud } = view;
  const look = (index) => (index === step ? 'now' : index > step ? undefined : skipped.includes(index) ? 'skip' : 'done');
  const here = STEPS[step] ?? '모두 끝남';
  const state = step < STEPS.length && progress !== here && progress ? progress : null;
  // '완료 · 완료대기' 처럼 겹치면 상태만 적는다
  const name = !state ? here : state.startsWith(here) ? '' : `${here} · `;
  // 내 답을 기다리는 동안에도 다른 배정은 돌 수 있다
  const others = mark !== 'run' && assignments.some((item) => item.status === 'running' && item.mark === 'run');
  return (
    <div className="steps">
      <div className="points" role="img" aria-label={`진행: ${here}${state ? `, ${state}` : ''}`}>{STEPS.map((title, index) => (index === step
        ? <span key={title} className="now"><Mark is={mark} /><span>{name}{state && <b className={toneOf(mark)}>{state}</b>}</span></span>
        : <span key={title} className={look(index)} title={look(index) === 'skip' ? '이 문제에서는 거치지 않은 단계입니다' : undefined}><i />{title}</span>))}</div>
      <Worked of={view.issue} />
      {cloud ? <div className="state"><CloudState cloud={cloud} /></div> : mark === 'run' ? <div className="state tone-run">AI가 지금 일하고 있습니다</div> : (why || others) && <div className="state">{why && <><b className={toneOf(mark)}>{progress}</b> · {why}</>}{others && <span className="tone-run">{why && ' · '}다른 일은 계속 돌고 있습니다</span>}</div>}
      {blocker && <Blocker of={blocker} />}
    </div>
  );
}

// 결과 바로 아래에서 확인하고 끝낸다. 단축키 힌트와 초점은 위쪽 '완료' 단추가 맡는다
const Finish = ({ onComplete }) => (
  <section className="said" aria-label="완료대기">
    <div className="box review"><h3>결과를 확인했으면 완료를 눌러 주세요</h3><div className="quiet">고칠 것이 있으면 아래에 이어서 말하면 됩니다.</div><div className="acts"><Button size="sm" variant="primary" label="완료" onClick={onComplete} /></div></div>
  </section>
);

const AGAIN_MS = 600; // '완료' 를 두 번 누른 것이 그 자리에 새로 뜬 '완료 취소' 에 닿아도 되돌리지 않는다

// 아직 보지 못한 답할 카드로 가는 단추. 대화와 입력칸 사이에 제 자리를 차지해 아무것도 가리지 않는다. 화면 읽기 프로그램이 듣도록 틀은 늘 둔다.
// 마우스로 누를 때는 초점을 갖지 않는다. 두 번 누르면 카드에 간 초점을 다시 가져왔다가 단추와 함께 사라진다
function Below({ todos, follow: { waiting, told, toCard } }) {
  const pick = (keys) => asking(todos).filter((todo) => keys.includes(todo.key));
  const [left, seen] = [pick(waiting.keys), pick(told)];
  return (
    <div className="below" role="status">
      {left.length > 0 && <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={toCard}><span aria-hidden="true">{waiting.isAbove ? '↑' : '↓'} </span>{waiting.isAbove ? '위' : '아래'}에 답할 것이 {left.length > 1 ? `${left.length}개 있습니다` : '있습니다'}{left.length === 1 && <span className="what"> · {left[0].label}</span>}</button>}
      {seen.length > 0 && <VisuallyHidden>새로 답할 것: {seen.map((todo) => todo.label).join(', ')}</VisuallyHidden>}
    </div>
  );
}

export function Issue({ id }) {
  const view = useIssue(id);
  const { state } = useHub();
  const [want] = useStored(WANT, null);
  const [detail, setDetail] = useState(null);
  const narrow = useNarrow();
  const [rightHidden, hideRight] = usePanel('right');
  const [opened, setOpened] = useState(1); // 대화를 연 횟수. 고장 나서 다시 열어도 처음 열 때처럼 마지막 답변으로 간다
  const issue = view?.issue;
  const base = useMemo(() => ({ projectId: issue?.projectId ?? null, dir: '' }), [issue?.projectId]);
  const last = `${view?.messages?.at(-1)?.id} ${view?.cloud?.state}`; // 웹에서 하는 일은 새 말이 없어도 상태 카드가 바뀐다
  const follow = useFollow(id, view, last, opened);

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
    // 의견을 쓰던 카드에는 첫 단추가 없다. 그대로 두면 칸을 닫은 뒤 다른 곳에 쓰던 초점을 빼앗는다
    const card = document.querySelector(`[data-todo="${CSS.escape(want.key)}"]`);
    const target = done ? document.querySelector('[data-complete]') : card?.querySelector('[data-first]') ?? card?.querySelector('.form textarea');
    if (!target && view.todos.some((todo) => todo.key === want.key)) return;
    if (!done) target?.closest('[data-todo]').scrollIntoView({ block: 'nearest' });
    target?.focus({ preventScroll: true });
    writeStored(WANT, null);
  }, [want, id, view]);

  const open = issue?.status === 'open';
  const isDone = view?.todos?.some((todo) => todo.kind === 'done');
  const isReview = open && (view.mark === 'review' || isDone);
  const closed = useRef({ wasOpen: false, at: -AGAIN_MS });
  useLayoutEffect(() => { closed.current = { wasOpen: open, at: closed.current.wasOpen && !open ? performance.now() : closed.current.at }; }, [open]);
  const complete = () => settle(id, () => call(`/issues/${id}/complete`, {}));
  const reopen = () => { if (performance.now() - closed.current.at >= AGAIN_MS) act(() => call(`/issues/${id}/reopen`, {})); };
  const stop = () => act(() => call(`/issues/${id}/stop`, {}));
  useActions({
    complete: open ? complete : null, reopen: issue?.status === 'done' ? reopen : null, stop: view?.canStop ? stop : null, changes: issue ? () => go(issuePath(id, 'changes')) : null,
    hold: open ? async () => { if (await act(() => call(`/issues/${id}/hold`, { held: !issue.heldAt }))) toast({ title: issue.heldAt ? '보류를 풀었습니다' : '보류했습니다', ms: 2500, key: 'held' }); } : null,
  });

  if (!view || view.error) return <Main of={id}><Top title={view?.error ? '열 수 없습니다' : '여는 중'}><Usage /></Top><div className="body quiet">{view?.error}</div></Main>;
  const project = state.projects.find((item) => item.id === issue.projectId);
  const apart = narrow ? '' : ' (Ctrl+Enter 는 새 문제로)';
  const placeholder = !open ? '이어서 말하면 이 문제가 다시 열립니다' : view.mark === 'lim' ? '지금 보내면 충전 뒤에 전달됩니다' : view.questions.length ? '직접 써서 답해도 됩니다' : view.mark === 'run' ? `오너에게 말하기 · 실행 중에도 보낼 수 있습니다${apart}` : `오너에게 말하기${apart}`;
  return (
    <Base.Provider value={base}>
      <Main of={id} isWeb={Boolean(view.cloud)}>
        <Top mark={view.mark} no={issue.id} title={issue.title}>
          {issue.heldAt && <span className="quiet">보류함</span>}<Progress of={view} />{narrow ? <span className="push"><Button size="sm" label={`조직도 · 파일 ${view.fileCount}`} onClick={() => hideRight(false)} /></span> : <Usage />}
          {view.canStop && <Button size="sm" label="중단" tooltip="담당과 작업자를 모두 멈춥니다" onClick={stop} />}
          {open ? <Keyed id="complete"><Button data-complete size="sm" variant={isReview ? 'primary' : 'secondary'} label="완료" onClick={complete} /></Keyed> : <Button size="sm" label="완료 취소" onClick={reopen} />}
        </Top>
        <Guard name="진행 표시" at="strip"><Steps view={view} /></Guard>
        <div className="chat" {...follow.box} tabIndex={-1} data-scroll><Guard name="대화" onOpen={() => setOpened(opened + 1)}><Messages view={view} onDetail={setDetail} /></Guard>{view.cloud && <Guard name="웹에서 하는 일"><CloudTask view={view} /></Guard>}{isReview && <Finish onComplete={complete} />}{open && <Guard name="답할 카드"><Cards view={view} /></Guard>}<Guard name="기억 카드"><MemoryCards view={view} /></Guard></div>
        <Below todos={view.todos} follow={follow} />
        <Guard name="입력칸" at="strip"><Composer key={id} of={id} project={project} placeholder={placeholder} cloud={view.cloud} models={issue.models} onModels={(models) => act(() => call(`/issues/${id}/models`, { models }))} /></Guard>
      </Main>
      <Guard name="오른쪽 패널" at={narrow ? 'float' : 'right-off'} of={rightHidden} isHidden={narrow && rightHidden} onClose={narrow ? () => hideRight(true) : null}><RightPanel view={view} onDetail={setDetail} /></Guard>
      {detail && <Guard name="배정 창" at="float" of={detail} onClose={() => setDetail(null)}><AssignmentDialog id={detail} version={view.assignments.find((item) => item.id === detail)} onClose={() => setDetail(null)} /></Guard>}
    </Base.Provider>
  );
}
