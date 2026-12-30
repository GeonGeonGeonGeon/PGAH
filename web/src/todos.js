// 답할 것 사이를 옮겨 다닌다. 다른 문제로는 사용자가 누를 때만 가고, 하나를 처리한 뒤에는 보던 문제에 머문다.
import { act, current } from './store.js';
import { currentRoute, go, issuePath } from './route.js';
import { readStored, writeStored } from './stored.js';
import { toast } from './toasts.js';

const WANT = '~todo'; // 열면서 초점을 둘 카드
const LAST = '~todo-last';
export { WANT };

export function openTodo(todo) {
  writeStored(LAST, todo.key);
  writeStored(WANT, { issueId: todo.issueId, key: todo.key });
  go(issuePath(todo.issueId));
}

export function nextTodo() {
  const { todos } = current().state;
  if (!todos.length) { toast({ title: '답할 것이 없습니다', ms: 2500, key: 'no-todo' }); return; }
  const at = todos.findIndex((todo) => todo.key === readStored(LAST, null));
  openTodo(todos[(at + 1) % todos.length]);
}

// 답할 것 하나를 처리한다. 같은 문제에 남은 것이 있으면 그 카드로 초점을 옮긴다. 기다리는 사이 다른 화면으로 갔으면 끌고 오지 않는다
export async function settle(issueId, work) {
  if (!await act(work)) return false;
  const { view, id } = currentRoute();
  const next = view === 'issue' && id === issueId && current().state.todos.find((todo) => todo.issueId === issueId);
  if (next) openTodo(next);
  return true;
}

// 내 답 없이 나아가는 문제: 실행 중이거나 차례·충전을 기다린다
export const isMoving = (issue) => !issue.heldAt && ['run', 'lim', 'wait'].includes(issue.mark);
// 내가 중단시켜 말을 보낼 때까지 나아가지 않는 문제
export const isStopped = (issue) => !issue.heldAt && issue.mark === 'stop';
export function stepRunning(step) {
  const list = current().state.issues.filter(isMoving).sort((a, b) => a.id - b.id);
  if (!list.length) { toast({ title: '진행 중인 문제가 없습니다', ms: 2500, key: 'no-running' }); return; }
  const route = currentRoute();
  const at = list.findIndex((issue) => issue.id === route.id);
  go(issuePath(list[at < 0 ? (step > 0 ? 0 : list.length - 1) : (at + step + list.length) % list.length].id));
}
