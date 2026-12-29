// 실행 중인 AI 쪽(도구 다리, 훅)이 부르는 주소. 실행마다 만든 임시 토큰으로 누구인지 알아낸다(6장).
import { callTool } from '../mcp/handlers.js';
import { askDanger, detachDanger, takeDanger } from '../core/approvals.js';
import { claim, track } from '../core/keep.js';
import { checkRepeat } from '../core/repeats.js';
import { HttpError } from './http.js';

export function agentRoutes(hub) {
  const runOf = (request) => {
    const token = /^Bearer (\w+)$/.exec(request.headers.authorization ?? '')?.[1];
    const run = token && hub.store.one('SELECT * FROM runs WHERE token = ?', token);
    if (!run) throw new HttpError(401, '알 수 없는 실행입니다');
    return run;
  };
  const post = (pattern, handle) => ({ method: 'POST', pattern, open: true, handle });

  // 결정이 나거나 정한 시간이 될 때까지 붙들고 있는다. 훅은 pending 을 받으면 다시 묻는다
  const waitDecision = (approvalId, request) => new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); hub.off('decided', check); resolve(); };
    const check = (id) => { if (id === approvalId) finish(); };
    const timer = setTimeout(finish, hub.config.confirmPollMs);
    hub.on('decided', check);
    request.on('close', () => { if (request.destroyed && !request.complete) finish(); });
  });

  return [
    post(/^\/agent\/tool$/, ({ body, request }) => callTool(hub, runOf(request), body)),
    // 고치기 직전에 파일 자리를 받는다. 막히면 { ok: false, reason }, 설명 문서라 곧 놓을 것이면 { ok: false, retry: true }. done 이면 고치기가 끝났다는 말이다
    post(/^\/agent\/seats$/, ({ body, request }) => {
      const run = runOf(request);
      if (!Array.isArray(body.files) || !body.files.length || !body.files.every((file) => typeof file === 'string' && file)) throw new HttpError(400, 'files 가 없습니다');
      return claim(hub, run, { files: body.files, scope: body.scope === true, seen: body.seen, edit: body.edit === true, whole: Array.isArray(body.whole) ? body.whole : [], who: typeof body.who === 'string' ? body.who : null, poll: body.poll === true, done: body.done === true });
    }),
    // 바꿀 수 있는 명령의 시작과 끝, 고친 뒤의 내용. 옆 배정의 파일을 바꿨으면 되돌려 놓을 것을 답한다
    post(/^\/agent\/work$/, ({ body, request }) => track(hub, runOf(request), body)),
    // 명령을 돌리기 직전에 묻는다. 고친 것 없이 거듭 실패한 명령이면 { ok: false, reason }
    post(/^\/agent\/repeat$/, ({ body, request }) => {
      if (typeof body.command !== 'string') throw new HttpError(400, 'command 가 없습니다');
      return checkRepeat(hub, runOf(request), { command: body.command, ...(typeof body.shell === 'string' && { shell: body.shell }) });
    }),
    post(/^\/agent\/confirm$/, async ({ body, request }) => {
      const run = runOf(request);
      if (run.ended_at) return { decision: 'deny', message: '이미 끝난 실행입니다' };
      const approvalId = askDanger(hub, run, { command: String(body.command), reason: String(body.reason), kinds: body.kinds });
      if (hub.store.get('approvals', approvalId).status === 'pending') await waitDecision(approvalId, request);
      return { approvalId, ...takeDanger(hub, approvalId) };
    }),
    post(/^\/agent\/detach$/, ({ body, request }) => {
      const run = runOf(request);
      const approval = hub.store.get('approvals', body.approvalId);
      if (approval?.assignment_id !== run.assignment_id) throw new HttpError(403, '이 실행의 요청이 아닙니다');
      return { detached: detachDanger(hub, approval.id) };
    }),
  ];
}
