// 첫 화면: 요청칸, 내가 답할 것, 진행 중인 문제. 보류한 문제는 맨 아래에 접어 둔다.
import { useState } from 'react';
import { useActions } from './actions.js';
import { call } from './api.js';
import { Composer, Main, NEW } from './Composer.jsx';
import { Mark, Since, Top, Usage } from './parts.jsx';
import { go, issuePath } from './route.js';
import { act, useHub } from './store.js';
import { useStored } from './stored.js';
import { isMoving, openTodo } from './todos.js';

const PROJECT = 'new-project';
export const useNewProject = () => useStored(PROJECT, null);

export function Home() {
  const { state } = useHub();
  const [chosen, choose] = useNewProject();
  const [open, setOpen] = useState(false);
  const project = state.projects.find((item) => item.id === chosen) ?? state.projects[0];
  const busy = state.issues.filter(isMoving);
  const held = state.issues.filter((issue) => issue.heldAt).sort((a, b) => a.heldAt - b.heldAt);
  const hold = (id, value) => act(() => call(`/issues/${id}/hold`, { held: value }));

  // 목록의 줄 사이를 옮긴다. 줄에 초점이 있을 때 H 는 보류다
  const move = (step) => {
    const rows = [...document.querySelectorAll('.home [data-line]')];
    const at = rows.indexOf(document.activeElement);
    rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + step))]?.focus();
  };
  useActions({ move });
  const onKeyDown = (event) => {
    const id = Number(event.target.dataset?.line);
    if (!id || event.altKey || event.ctrlKey) return;
    if (event.code === 'KeyH') {
      event.preventDefault();
      const rows = [...document.querySelectorAll('.home [data-line]')];
      const at = rows.indexOf(event.target);
      hold(id, event.target.dataset.held === undefined).then(() => requestAnimationFrame(() => { const left = [...document.querySelectorAll('.home [data-line]')]; left[Math.min(at, left.length - 1)]?.focus(); }));
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1); }
  };

  return (
    <Main of={NEW}>
      <Top title="홈"><Usage /></Top>
      <div className="body" data-scroll tabIndex={-1}>
        <div className="home" onKeyDown={onKeyDown}>
          <Composer of={NEW} project={project} onProject={choose} placeholder="무엇을 할까요? 파일은 붙여넣거나 끌어다 놓을 수 있습니다" sendLabel="오너에게 보내기" autoFocus />
          {state.todos.length > 0 && <>
            <h2>내가 답할 것 <span className="tone-ask">{state.todos.length}</span> <small>Enter 열기 · H 보류</small></h2>
            <div className="box">{state.todos.map((todo) => (
              <button key={todo.key} type="button" className="card-line" data-line={todo.issueId} onClick={() => openTodo(todo)}>
                <Mark is={todo.kind === 'failure' ? 'fail' : 'ask'} /><b>{todo.label}</b><span className="t">{todo.text}</span><span className="r">{todo.issue}</span>
              </button>
            ))}</div>
          </>}
          {busy.length > 0 && <>
            <h2>진행 중</h2>
            <div className="box">{busy.map((issue) => (
              <button key={issue.id} type="button" className="card-line" data-line={issue.id} onClick={() => go(issuePath(issue.id))}>
                <Mark is={issue.mark} /><b>{issue.title}</b><span className="t quiet">{issue.who}</span><span className="r">{issue.now?.text}<Since at={issue.now?.since} /></span>
              </button>
            ))}</div>
          </>}
          {held.length > 0 && (
            <div style={{ marginTop: 20 }}>
              <button type="button" className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} 보류한 문제 {held.length}{!open && ` · ${held.map((issue) => issue.title).join(', ').slice(0, 80)}`}</button>
              {open && <div className="box" style={{ marginTop: 6 }}>{held.map((issue) => (
                <button key={issue.id} type="button" className="card-line" data-line={issue.id} data-held="" onClick={() => go(issuePath(issue.id))}><Mark is={issue.mark} /><b>{issue.title}</b><span className="t" /><span className="r">H 보류 풀기</span></button>
              ))}</div>}
            </div>
          )}
        </div>
      </div>
    </Main>
  );
}
