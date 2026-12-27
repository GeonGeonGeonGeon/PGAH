// 실행 중인 AI 쪽(도구 다리, 훅)이 부르는 주소. 실행마다 만든 임시 토큰으로 누구인지 알아낸다(6장).
import { callTool } from '../mcp/handlers.js';
import { askDanger, detachDanger, takeDanger } from '../core/approvals.js';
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
    post(/^\/agent\/confirm$/, async ({ body, request }) => {
      const run = runOf(request);
      if (run.ended_at) return { decision: 'deny', message: '이미 끝난 실행입니다' };
      const approvalId = askDanger(hub, run, { command: String(body.command), reason: String(body.reason) });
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
