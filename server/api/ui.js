// 화면이 부르는 주소. 규칙은 모두 core 에 있고 여기서는 잇기만 한다.
import fs from 'node:fs';
import * as control from '../core/control.js';
import { decide } from '../core/approvals.js';
import { answerFromUser } from '../core/questions.js';
import { confirmCheck } from '../core/evidence.js';
import { applyUndo, previewUndo, revertUndo } from '../core/undo.js';
import { addTool, setTool } from '../core/tools.js';
import { rolesReady, setRoles } from '../core/models.js';
import { saveSettings } from '../core/settings.js';
import { changesView, fileDiff } from '../core/diff.js';
import { assignmentDetail, issueView, listIssues, logView, stateView } from '../core/view.js';
import { decideMemories, profileView } from '../core/memory.js';
import { decideTidy } from '../core/tidy.js';
import { cleanUp, cleanupView } from '../core/cleanup.js';
import { listFolders, readMarkdown } from '../files/browse.js';
import { HttpError } from './http.js';

export function uiRoutes(hub, system) {
  const get = (pattern, handle) => ({ method: 'GET', pattern, handle });
  const post = (pattern, handle) => ({ method: 'POST', pattern, handle });
  const known = (table) => (params) => {
    if (!hub.store.get(table, Number(params[0]))) throw new HttpError(404, '없는 번호입니다');
    return Number(params[0]);
  };
  const [project, agent, issue, assignment] = ['projects', 'agents', 'issues', 'assignments'].map(known);
  const done = (value) => value ?? { ok: true };
  const number = (query, name) => Number(query.get(name)) || 0;

  return [
    get(/^\/api\/state$/, () => ({ ...stateView(hub), logins: system?.logins ?? null, version: system?.version ?? null, update: system?.updater?.view() ?? null })),
    get(/^\/api\/roles$/, () => ({ ready: rolesReady(hub), roles: hub.store.setting('roles'), models: hub.models.list })),
    post(/^\/api\/roles$/, ({ body }) => { const roles = setRoles(hub, body); hub.touch(null); return roles; }),
    post(/^\/api\/settings$/, ({ body }) => done(saveSettings(hub, body))),

    post(/^\/api\/projects$/, ({ body }) => { const id = control.addProject(hub, body); hub.touch(null); return { id }; }),
    post(/^\/api\/projects\/(\d+)$/, ({ params, body }) => done(control.setProject(hub, project(params), body))),
    post(/^\/api\/projects\/(\d+)\/agents$/, ({ params, body }) => ({ id: control.addAgent(hub, project(params), body) })),
    post(/^\/api\/agents\/(\d+)\/model$/, ({ params, body }) => done(control.setAgentModel(hub, agent(params), body.model))),
    get(/^\/api\/profiles$/, () => hub.store.all('SELECT * FROM agents ORDER BY project_id, id').map((item) => profileView(hub, item))),
    post(/^\/api\/issues\/(\d+)\/memories$/, ({ params, body }) => decideMemories(hub, issue(params), body)),
    post(/^\/api\/tidies\/(\d+)$/, ({ params, body }) => done(decideTidy(hub, known('tidies')(params), body.approve === true))),
    get(/^\/api\/cleanup$/, () => cleanupView(hub)),
    post(/^\/api\/cleanup$/, ({ body }) => cleanUp(hub, body.issues)),
    get(/^\/api\/folders$/, ({ query }) => listFolders(query.get('path'))),
    get(/^\/api\/md$/, ({ query }) => readMarkdown(hub, { projectId: number(query, 'project'), file: query.get('path') })),

    get(/^\/api\/issues$/, ({ query }) => listIssues(hub, { projectId: number(query, 'project') || null, search: query.get('q'), offset: number(query, 'offset') })),
    post(/^\/api\/issues$/, ({ body }) => ({ id: control.createIssue(hub, body) })),
    get(/^\/api\/issues\/(\d+)$/, ({ params }) => issueView(hub, issue(params))),
    post(/^\/api\/issues\/(\d+)\/messages$/, ({ params, body }) => control.sendMessage(hub, issue(params), body)),
    post(/^\/api\/issues\/(\d+)\/answers$/, ({ params, body }) => ({ count: answerFromUser(hub, issue(params), body.answers) })),
    post(/^\/api\/issues\/(\d+)\/models$/, ({ params, body }) => done(control.setIssueModels(hub, issue(params), body.models))),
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
    post(/^\/api\/assignments\/(\d+)\/keep$/, ({ params }) => done(control.keepStall(hub, assignment(params)))),

    post(/^\/api\/approvals\/(\d+)$/, ({ params, body }) => { decide(hub, known('approvals')(params), { ...body, approve: body.approve === true }); return { ok: true }; }),
    post(/^\/api\/reports\/(\d+)\/confirm$/, ({ params, body }) => done(hub.store.tx(() => confirmCheck(hub, known('reports')(params), body.checkId)))),

    post(/^\/api\/undo\/preview$/, ({ body }) => previewUndo(hub, body)),
    post(/^\/api\/undo$/, ({ body }) => applyUndo(hub, body)),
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
      fs.createReadStream(info.path).pipe(response);
    }),

    post(/^\/api\/tools$/, ({ body }) => { const id = addTool(hub, body); hub.touch(null); return { id }; }),
    post(/^\/api\/tools\/(\d+)$/, ({ params, body }) => { setTool(hub, known('tools')(params), body); hub.touch(null); return { ok: true }; }),
  ];
}
