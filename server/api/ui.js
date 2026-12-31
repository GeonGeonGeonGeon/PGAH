// 화면이 부르는 주소. 규칙은 모두 core 에 있고 여기서는 잇기만 한다.
import fs from 'node:fs';
import { pipeline } from 'node:stream';
import * as control from '../core/control.js';
import { addProject, removeProject, restoreProject, setProject } from '../core/projects.js';
import { decide } from '../core/approvals.js';
import { tryNow } from '../core/limits.js';
import { rerunStopped } from '../core/orders.js';
import { answerFromUser, confirmUnverified } from '../core/questions.js';
import { confirmCheck } from '../core/evidence.js';
import { applyUndo, previewUndo, revertUndo, undoDiff } from '../core/undo.js';
import { landedUndo } from '../core/landed.js';
import { copiesView, removeCopy, setCopies } from '../core/workcopies.js';
import { addTool, setTool } from '../core/tools.js';
import { rolesReady, setRoles } from '../core/models.js';
import { saveSettings } from '../core/settings.js';
import { changesView, fileDiff } from '../core/diff.js';
import { SHOWN, assignmentDetail, issueView, listIssues, logView, stateView } from '../core/view.js';
import { trainsView } from '../core/trains.js';
import { decideMemories } from '../core/memory.js';
import { editMemory, profilesView, removeAgent, removeMemory, removedView, restoreAgent, restoreMemory } from '../core/profile-edit.js';
import { decideTidy } from '../core/tidy.js';
import { cleanUp, cleanupView } from '../core/cleanup.js';
import { usageView } from '../core/usage.js';
import { budgetView, setBudget } from '../core/budget.js';
import { checkLink, linkView, resendCloud, saveLink } from '../core/cloud.js';
import { listFolders, readImage, readMarkdown } from '../files/browse.js';
import { HttpError } from './http.js';

const SENDS_MS = 30 * 24 * 60 * 60_000; // 다시 보낸 것을 알아보는 동안
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

// 응답이 끊겨 같은 sendId 로 다시 보낸 것은 처리하지 않고 처음의 답을 준다. 처리와 기록을 한 트랜잭션에 묶어, 거부됐거나 도중에 꺼지면 둘 다 남지 않는다
function once(hub, place, sendId, handle) {
  if (sendId === undefined || sendId === null) return handle();
  if (typeof sendId !== 'string' || !UUID.test(sendId)) throw new HttpError(400, 'sendId 는 UUID 여야 합니다');
  return hub.store.tx(() => {
    const sent = hub.store.one('SELECT answer_json FROM sends WHERE place = ? AND send_id = ?', place, sendId);
    if (sent) return sent.answer;
    const answer = handle();
    hub.store.run('DELETE FROM sends WHERE created_at < ?', hub.now() - SENDS_MS);
    hub.store.insert('sends', { place, send_id: sendId, answer, created_at: hub.now() });
    return answer;
  });
}

export function uiRoutes(hub, system) {
  const get = (pattern, handle) => ({ method: 'GET', pattern, handle });
  const post = (pattern, handle) => ({ method: 'POST', pattern, handle });
  const known = (table) => (params) => {
    if (!hub.store.get(table, Number(params[0]))) throw new HttpError(404, '없는 번호입니다');
    return Number(params[0]);
  };
  const [anyProject, anyAgent, anyIssue, assignment] = ['projects', 'agents', 'issues', 'assignments'].map(known);
  const project = (params) => { const id = anyProject(params); if (hub.store.get('projects', id).removed_at) throw new HttpError(404, '제거한 프로젝트입니다'); return id; };
  const shown = (table, id) => { if (!hub.store.one(`SELECT id FROM ${table} WHERE id = ? AND ${SHOWN}`, id)) throw new HttpError(404, '제거한 프로젝트의 것입니다. 프로젝트를 먼저 다시 추가해 주세요'); return id; };
  const agent = (params) => {
    const id = shown('agents', anyAgent(params));
    if (hub.store.get('agents', id).removed_at) throw new HttpError(404, '지운 담당입니다. 먼저 되돌려 주세요');
    return id;
  };
  const issue = (params) => {
    const id = anyIssue(params);
    if (!hub.store.one(`SELECT id FROM issues WHERE id = ? AND ${SHOWN}`, id)) throw new HttpError(404, '제거한 프로젝트의 문제입니다. 프로젝트를 다시 추가하면 열 수 있습니다');
    return id;
  };
  const done = (value) => value ?? { ok: true };
  const number = (query, name) => Number(query.get(name)) || 0;

  return [
    get(/^\/api\/state$/, () => ({ ...stateView(hub), logins: system?.logins ?? null, version: system?.version ?? null, update: system?.updater?.view() ?? null, restartNeeded: system?.stale?.view() ?? null })),
    get(/^\/api\/trains$/, () => trainsView(hub)),
    get(/^\/api\/roles$/,() => ({ ready: rolesReady(hub), roles: hub.store.setting('roles'), models: hub.models.shown() })),
    post(/^\/api\/roles$/, ({ body }) => { const roles = setRoles(hub, body); hub.touch(null); return roles; }),
    post(/^\/api\/settings$/, ({ body }) => done(saveSettings(hub, body))),

    post(/^\/api\/projects$/, ({ body }) => addProject(hub, body)),
    post(/^\/api\/projects\/(\d+)$/, ({ params, body }) => done(setProject(hub, project(params), body))),
    post(/^\/api\/projects\/(\d+)\/remove$/, ({ params, body }) => removeProject(hub, project(params), { stop: body.stop === true })),
    post(/^\/api\/projects\/(\d+)\/restore$/, ({ params, body }) => restoreProject(hub, anyProject(params), { consent: body.consent === true })),
    get(/^\/api\/projects\/(\d+)\/copies$/, ({ params }) => copiesView(hub, project(params))),
    post(/^\/api\/projects\/(\d+)\/copies$/, ({ params, body }) => setCopies(hub, project(params), body)),
    post(/^\/api\/projects\/(\d+)\/copies\/remove$/, ({ params, body }) => removeCopy(hub, project(params), body.name)),
    get(/^\/api\/projects\/(\d+)\/cloud$/, ({ params }) => linkView(hub, project(params))),
    post(/^\/api\/projects\/(\d+)\/cloud$/, ({ params, body }) => done(saveLink(hub, project(params), body))),
    get(/^\/api\/projects\/(\d+)\/cloud\/check$/, ({ params }) => checkLink(hub, project(params))),
    post(/^\/api\/projects\/(\d+)\/agents$/, ({ params, body }) => ({ id: control.addAgent(hub, project(params), body) })),
    post(/^\/api\/agents\/(\d+)\/model$/, ({ params, body }) => done(control.setAgentModel(hub, agent(params), body.model))),
    post(/^\/api\/agents\/(\d+)$/, ({ params, body }) => { control.editAgent(hub, agent(params), { name: String(body.name ?? '') }); return { ok: true }; }),
    post(/^\/api\/agents\/(\d+)\/remove$/, ({ params }) => done(removeAgent(hub, agent(params)))),
    post(/^\/api\/agents\/(\d+)\/restore$/, ({ params }) => restoreAgent(hub, shown('agents', anyAgent(params)))),
    get(/^\/api\/profiles$/, () => profilesView(hub)),
    get(/^\/api\/profiles\/removed$/, () => removedView(hub)),
    post(/^\/api\/profiles\/removed\/(\d+)\/restore$/, ({ params }) => restoreMemory(hub, shown('forgotten', known('forgotten')(params)))),
    post(/^\/api\/profiles\/(\d+)\/memories\/(\w+)$/, ({ params, body }) => editMemory(hub, agent(params), params[1], { text: body.text, all: body.all === true })),
    post(/^\/api\/profiles\/(\d+)\/memories\/(\w+)\/remove$/, ({ params, body }) => removeMemory(hub, agent(params), params[1], { all: body.all === true })),
    post(/^\/api\/issues\/(\d+)\/memories$/, ({ params, body }) => decideMemories(hub, issue(params), body)),
    post(/^\/api\/tidies\/(\d+)$/, ({ params, body }) => done(decideTidy(hub, known('tidies')(params), body.approve === true, body.changes))),
    get(/^\/api\/cleanup$/, () => cleanupView(hub)),
    post(/^\/api\/cleanup$/, ({ body }) => cleanUp(hub, body.issues)),
    get(/^\/api\/usage$/, ({ query }) => usageView(hub, query.get('unit'), { before: query.get('before'), split: query.get('split') })),
    get(/^\/api\/usage\/budget$/, () => budgetView(hub)),
    post(/^\/api\/usage\/budget$/, ({ body }) => setBudget(hub, body)),
    get(/^\/api\/folders$/, ({ query }) => listFolders(query.get('path'))),
    get(/^\/api\/md$/, ({ query }) => readMarkdown(hub, { projectId: number(query, 'project'), file: query.get('path') })),
    get(/^\/api\/md\/image$/, async ({ query, response }) => {
      const { mime, data } = await readImage(hub, { projectId: number(query, 'project'), file: query.get('path') });
      // svg 를 주소로 바로 열어도 스크립트가 돌지 않게 하고, 원본을 고치면 새 그림이 보이도록 저장해 두지 않는다
      response.writeHead(200, { 'content-type': mime, 'content-length': data.length, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'no-store', 'content-disposition': 'inline' });
      response.end(data);
    }),

    get(/^\/api\/issues$/, ({ query }) => listIssues(hub, { projectId: number(query, 'project') || null, search: query.get('q'), offset: number(query, 'offset') })),
    post(/^\/api\/issues$/, ({ body }) => once(hub, 'issues', body.sendId, () => ({ id: control.createIssue(hub, body) }))),
    get(/^\/api\/issues\/(\d+)$/, ({ params }) => issueView(hub, issue(params))),
    post(/^\/api\/issues\/(\d+)\/messages$/, ({ params, body }) => { const id = issue(params); return once(hub, `issues/${id}/messages`, body.sendId, () => control.sendMessage(hub, id, body)); }),
    post(/^\/api\/issues\/(\d+)\/cloud\/resend$/, ({ params }) => done(resendCloud(hub, issue(params)))),
    post(/^\/api\/issues\/(\d+)\/answers$/, ({ params, body }) => ({ count: answerFromUser(hub, issue(params), body.answers) })),
    post(/^\/api\/issues\/(\d+)\/models$/, ({ params, body }) => done(control.setIssueModels(hub, issue(params), body.models))),
    post(/^\/api\/issues\/(\d+)\/switch-model$/, ({ params, body }) => control.switchModel(hub, issue(params), body)),
    post(/^\/api\/issues\/(\d+)\/hold$/, ({ params, body }) => done(control.hold(hub, issue(params), body.held === true))),
    post(/^\/api\/issues\/(\d+)\/stop$/, ({ params }) => ({ stopped: control.stopIssue(hub, issue(params)) })),
    post(/^\/api\/issues\/(\d+)\/complete$/, ({ params }) => done(control.complete(hub, issue(params)))),
    post(/^\/api\/issues\/(\d+)\/reopen$/, ({ params }) => done(control.undoComplete(hub, issue(params)))),
    get(/^\/api\/issues\/(\d+)\/log$/, ({ params, query }) => logView(hub, { issueId: issue(params), after: number(query, 'after') })),
    get(/^\/api\/issues\/(\d+)\/changes$/, ({ params }) => changesView(hub, issue(params))),
    get(/^\/api\/issues\/(\d+)\/diff$/, ({ params, query }) => fileDiff(hub, issue(params), query.get('path'))),

    get(/^\/api\/assignments\/(\d+)$/, ({ params }) => assignmentDetail(hub, assignment(params))),
    get(/^\/api\/assignments\/(\d+)\/log$/, ({ params }) => logView(hub, { assignmentId: assignment(params) })),
    post(/^\/api\/assignments\/(\d+)\/stop$/, ({ params }) => ({ stopped: control.stop(hub, assignment(params)) })),
    post(/^\/api\/assignments\/(\d+)\/retry$/, ({ params }) => done(control.retry(hub, assignment(params)))),
    post(/^\/api\/assignments\/(\d+)\/rerun$/, ({ params, body }) => done(rerunStopped(hub, assignment(params), body.messageId))),
    post(/^\/api\/assignments\/(\d+)\/probe$/, ({ params }) => tryNow(hub, assignment(params))),
    post(/^\/api\/assignments\/(\d+)\/keep$/, ({ params }) => done(control.keepStall(hub, assignment(params)))),
    post(/^\/api\/assignments\/(\d+)\/steer$/, ({ params, body }) => { const id = assignment(params); return once(hub, `assignments/${id}/steer`, body.sendId, () => done(control.steer(hub, id, body))); }),

    post(/^\/api\/approvals\/(\d+)$/, ({ params, body }) => { decide(hub, known('approvals')(params), { ...body, approve: body.approve === true }); return { ok: true }; }),
    post(/^\/api\/reports\/(\d+)\/confirm$/, ({ params, body }) => done(hub.store.tx(() => confirmCheck(hub, known('reports')(params), body.checkId)))),
    post(/^\/api\/reports\/(\d+)\/confirm-unverified$/, ({ params, body }) => done(confirmUnverified(hub, known('reports')(params), body.tag))),

    post(/^\/api\/undo\/preview$/, async ({ body }) => previewUndo(hub, body, await landedUndo(hub, body))),
    post(/^\/api\/undo\/preview\/diff$/, ({ body }) => undoDiff(hub, body)),
    post(/^\/api\/undo$/, async ({ body }) => applyUndo(hub, body, await landedUndo(hub, body))),
    post(/^\/api\/undo\/(\d+)\/revert$/, ({ params }) => done(revertUndo(hub, known('undos')(params)))),

    { ...post(/^\/api\/uploads$/, async ({ request, query }) => {
      const { path: _, small, texts, ...info } = await hub.attachments.save(request, String(query.get('name') || '파일').slice(0, 200), { of: query.get('of') });
      return { ...info, small: Boolean(small), texts: texts.length };
    }), raw: true },
    get(/^\/api\/attachments\/(\d+)$/, ({ params, response }) => {
      const file = hub.store.get('attachments', known('attachments')(params));
      const info = hub.attachments.info(file.hash);
      if (!info) throw new HttpError(404, '파일이 없어졌습니다');
      // 그림만 화면에 바로 보이고 나머지는 내려받게 한다. 붙인 파일이 이 주소의 화면으로 열리면 열쇠를 쓸 수 있기 때문이다
      response.writeHead(200, {
        'content-type': info.mime ?? 'application/octet-stream', 'content-length': info.size, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, max-age=3600',
        'content-disposition': `${info.mime ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      });
      // 받다가 창을 닫아도 파일을 놓는다. 쥐고 있으면 윈도우에서는 정리할 때 지울 수 없다
      pipeline(fs.createReadStream(info.path), response, () => {});
    }),

    post(/^\/api\/tools$/, ({ body }) => { const id = addTool(hub, body); hub.touch(null); return { id }; }),
    post(/^\/api\/tools\/(\d+)$/, ({ params, body }) => { setTool(hub, known('tools')(params), body); hub.touch(null); return { ok: true }; }),
  ];
}
