// 클로드 코드 웹으로 보낸 문제의 흐름. 보내고 묻는 함수(runner/cloud.js)는 모두 가짜라 아무것도 밖으로 나가지 않는다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createServer } from '../server/api/http.js';
import { uiRoutes } from '../server/api/ui.js';
import { isBusy } from '../server/core/cleanup.js';
import { POLL_MS, calm, cloudOf, resendCloud, saveLink } from '../server/core/cloud.js';
import { complete, createIssue, hold, retry, sendMessage, stop, stopIssue, undoComplete } from '../server/core/control.js';
import { Hub } from '../server/core/hub.js';
import { removeProject } from '../server/core/projects.js';
import { rootOf } from '../server/core/states.js';
import { trainsView } from '../server/core/trains.js';
import { issueView, listIssues, stateView } from '../server/core/view.js';
import { MODELS, done, job, makeHub, prompts } from './helpers.js';
import { freePort } from './port.js';

const FIRE = 'https://api.anthropic.com/v1/example/fire';
const TOKEN = `test-${'t0ken'.repeat(6)}`;
const WEB = 'https://claude.ai/code/session_1';
const CHECKED = { ok: true, repo: 'me/example', branch: 'main', sha: 'a'.repeat(40), problems: [] };

// 웹의 답을 시험이 정한다. 값 대신 함수를 넣으면 그것을 부른다
function fakeCloud() {
  const cloud = {
    fired: [], said: [], looked: [], texts: [], SAVED_PROMPT: '저장해 둘 지시문',
    check: CHECKED, fire: { ok: true, sessionId: 'session_1', url: WEB }, say: { ok: true }, branch: { ok: true, sha: null },
    validFireUrl: (url) => url.startsWith('https://api.anthropic.com/'),
    cloudText: (given) => { cloud.texts.push(given); return `웹에 보낼 글: ${given.request}`; },
    checkCloud: async (given) => answer(cloud.check, given),
    fireCloud: async (given) => { cloud.fired.push(given); return answer(cloud.fire, given); },
    sayCloud: async (given) => { cloud.said.push(given); return answer(cloud.say, given); },
    cloudBranch: async (given) => { cloud.looked.push(given); return answer(cloud.branch, given); },
  };
  return cloud;
}
const answer = (value, given) => (typeof value === 'function' ? value(given) : value);

function room({ link = true } = {}) {
  const h = makeHub();
  const cloud = fakeCloud();
  h.hub.cloud = cloud;
  if (link) saveLink(h.hub, h.project, { url: FIRE, token: TOKEN });
  return Object.assign(h, {
    cloud,
    send: (text = '표를 고쳐 주세요', more = {}) => createIssue(h.hub, { projectId: h.project, text, cloud: true, ...more }),
    async sent(text) { const id = h.send(text); await calm(h.hub); assert.equal(h.view(id).cloud.state, 'sent'); return id; },
    view: (id) => issueView(h.hub, id),
    async poll() { h.advance(POLL_MS); await calm(h.hub); },
    last: (id) => h.view(id).messages.at(-1).text,
    // 허브를 껐다 켠 것처럼, 같은 기록으로 새 허브를 연다
    again(t) {
      const hub = new Hub({ store: h.store, blobs: h.hub.blobs, runner: h.runner, attachments: h.hub.attachments, profiles: h.profiles, cloud, prompts, models: MODELS, config: h.hub.config, now: h.hub.now });
      hub.start();
      t.after(() => hub.stop());
      return hub;
    },
  });
}
// 시험이 정할 때까지 답하지 않는다
function held() { let open; const wait = new Promise((resolve) => { open = resolve; }); return { answer: () => wait, open }; }

test('보내면 오너를 띄우지 않고 상태와 링크를 적으며, 차례·업데이트·순환선에 끼지 않는다', async () => {
  const h = room();
  const id = h.send('표를 고쳐 주세요\n둘째 줄');
  assert.equal(h.view(id).cloud.state, 'sending');
  assert.equal(h.view(id).progress, '작업');
  await calm(h.hub);
  const { cloud, progress, mark, canStop, issue, messages } = h.view(id);
  assert.match(cloud.branch, new RegExp(`^claude/pgah-${id}-[0-9a-f]{8}$`));
  assert.deepEqual({ ...cloud, branch: '', sentAt: 0 }, { state: 'sent', url: WEB, branch: '', error: null, problems: [], sentAt: 0, arrivedAt: null, commit: null, fetch: null });
  assert.deepEqual([progress, mark, canStop, issue.title], ['작업', 'run', false, '표를 고쳐 주세요']);
  assert.ok(messages.at(-1).text.includes(WEB));
  assert.deepEqual(h.cloud.fired, [{ url: FIRE, token: TOKEN, text: '웹에 보낼 글: 표를 고쳐 주세요\n둘째 줄' }]);
  assert.deepEqual(h.cloud.texts, [{ request: '표를 고쳐 주세요\n둘째 줄', repo: 'me/example', base: 'main', branch: cloud.branch }]);
  h.advance(60_000);
  assert.equal(h.runner.live.size, 0);
  assert.equal(h.store.one('SELECT count(*) AS n FROM runs').n, 0);
  assert.equal(isBusy(h.hub), false);
  assert.deepEqual(trainsView(h.hub).trains, []);
  assert.equal(stateView(h.hub).issues.find((item) => item.id === id).cloud.state, 'sent');
  assert.equal(listIssues(h.hub).items[0].cloud.url, WEB);
  assert.equal(stateView(h.hub).projects[0].moving, 0);
});

test('고르지 않은 요청은 연결한 프로젝트에서도 이 PC 의 오너가 맡는다', async () => {
  const h = room();
  const { id, root } = h.issue();
  await calm(h.hub);
  assert.ok(h.live(root));
  assert.equal(h.view(id).cloud, null);
  assert.equal(stateView(h.hub).issues[0].cloud, null);
  createIssue(h.hub, { projectId: h.project, text: '글자로 온 값', cloud: 'true' });
  assert.equal(h.runner.live.size, 2);
  assert.equal(h.cloud.fired.length, 0);
});

test('연결하지 않았거나, 파일을 붙였거나, 너무 길면 문제를 만들지 않는다', () => {
  const h = room({ link: false });
  const none = () => assert.equal(h.store.one('SELECT count(*) AS n FROM issues').n, 0);
  assert.throws(() => h.send(), /연결하지 않았습니다/);
  saveLink(h.hub, h.project, { url: FIRE });
  assert.throws(() => h.send(), /연결하지 않았습니다/);
  assert.equal(stateView(h.hub).projects[0].cloud, null);
  saveLink(h.hub, h.project, { token: TOKEN });
  assert.deepEqual(stateView(h.hub).projects[0].cloud, { ready: true });
  assert.throws(() => h.send('이 파일요', { files: [{ hash: 'a', name: 'a.txt' }] }), /붙인 파일/);
  assert.throws(() => h.send('가'.repeat(60_001)), /너무 길어/);
  h.hub.cloud = null;
  assert.throws(() => h.send(), /기능이 없습니다/);
  none();
});

test('GitHub 에 올리지 않은 것이 있으면 보내지 않고 까닭을 남기며, 올린 뒤 다시 보내면 새 브랜치로 간다', async () => {
  const h = room();
  const problems = [{ kind: 'dirty', text: '올리지 않은 수정이 있습니다', files: ['src/a.js'] }];
  h.cloud.check = { ...CHECKED, ok: false, problems };
  const id = h.send();
  const before = cloudOf(h.hub, id).branch;
  await calm(h.hub);
  assert.equal(h.cloud.fired.length, 0);
  const view = h.view(id);
  assert.deepEqual([view.cloud.state, view.cloud.problems, view.cloud.branch, view.progress], ['failed', problems, null, '응답대기']);
  assert.match(h.last(id), /올리지 않은 수정이 있습니다/);
  assert.deepEqual(view.todos.map((item) => item.kind), ['cloud']);
  sendMessage(h.hub, id, { text: '제목도 바꿔 주세요' });
  await calm(h.hub);
  assert.equal(h.cloud.said.length, 0);
  assert.match(h.last(id), /다시 보내면 이 말도 함께/);
  h.cloud.check = CHECKED;
  resendCloud(h.hub, id);
  assert.throws(() => resendCloud(h.hub, id), /이미 보내고 있습니다/);
  await calm(h.hub);
  assert.deepEqual([h.view(id).cloud.state, h.view(id).cloud.problems], ['sent', []]);
  assert.notEqual(h.view(id).cloud.branch, before);
  assert.equal(h.cloud.fired.length, 1);
  assert.equal(h.cloud.texts[0].request, '표를 고쳐 주세요\n\n제목도 바꿔 주세요');
  assert.throws(() => resendCloud(h.hub, id), /이미 웹에서 시작한 일/);
});

test('확인하는 사이 연결을 끄면 보내지 않는다', async () => {
  const h = room();
  const gate = held();
  h.cloud.check = gate.answer;
  const id = h.send();
  assert.throws(() => complete(h.hub, id), /보내는 중/);
  saveLink(h.hub, h.project, { off: true });
  gate.open(CHECKED);
  await calm(h.hub);
  assert.equal(h.view(id).cloud.state, 'failed');
  assert.equal(h.cloud.fired.length, 0);
  assert.throws(() => resendCloud(h.hub, id), /연결이 꺼져/);
});

test('안 나간 것이 확실하면 실패, 시작됐는지 모르면 모름으로 두고 저절로 다시 보내지 않는다', async (t) => {
  const h = room();
  h.cloud.fire = { ok: false, kind: 'limit', message: '오늘 한도를 다 썼습니다', retryAt: Date.now() + 3_600_000 };
  const failed = h.send();
  await calm(h.hub);
  assert.equal(h.view(failed).cloud.state, 'failed');
  assert.match(h.view(failed).cloud.error, /오늘 한도를 다 썼습니다 \(.+ 뒤에 다시 보낼 수 있음\)/);

  h.cloud.fire = { ok: false, kind: 'unsure', message: '응답이 끊김' };
  const unsure = h.send();
  h.cloud.fire = (given) => { if (h.cloud.fired.length === 2) return { ok: false, kind: 'unsure', message: '응답이 끊김' }; throw new Error(`알 수 없는 오류 ${given.token}`); };
  await calm(h.hub);
  const thrown = h.send();
  await calm(h.hub);
  for (const id of [unsure, thrown]) {
    const { cloud, progress, mark } = h.view(id);
    assert.deepEqual([cloud.state, progress, mark], ['unsure', '응답대기', 'ask']);
    assert.match(cloud.error, /claude\.ai\/code[\s\S]*없을 때만 다시 보내/);
  }
  const count = h.cloud.fired.length;
  await h.poll(); await h.poll();
  h.again(t);
  await h.poll();
  assert.equal(h.cloud.fired.length, count);
  assert.equal(JSON.stringify(h.store.all('SELECT * FROM messages')).includes(TOKEN), false);
  assert.equal(JSON.stringify(h.store.all('SELECT * FROM clouds')).includes(TOKEN), false);
});

test('보내다 허브가 꺼졌으면 켜질 때 모름이 되고 다시 보내지 않는다', async (t) => {
  const h = room();
  h.cloud.fire = held().answer; // 답이 오지 않은 채 꺼진다
  const id = h.send();
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  assert.equal(h.cloud.fired.length, 1);
  h.hub.closed = true;
  const hub = h.again(t);
  await calm(hub);
  assert.equal(issueView(hub, id).cloud.state, 'unsure');
  assert.equal(h.cloud.fired.length, 1);
  h.cloud.fire = { ok: true, sessionId: 'session_2', url: `${WEB}2` };
  resendCloud(hub, id);
  await calm(hub);
  assert.deepEqual([issueView(hub, id).cloud.state, h.cloud.fired.length], ['sent', 2]);
});

test('확인하는 동안 허브가 꺼지면 내보내지 않는다', async () => {
  const h = room();
  const gate = held();
  h.cloud.check = gate.answer;
  const id = h.send();
  h.hub.closed = true;
  gate.open(CHECKED);
  await calm(h.hub);
  assert.deepEqual([h.cloud.fired.length, cloudOf(h.hub, id).state], [0, 'sending']);
});

test('결과 브랜치가 올라오거나 커밋이 바뀌면 알리고, 완료와 완료 취소가 된다', async () => {
  const h = room();
  const id = await h.sent();
  await h.poll();
  assert.equal(h.view(id).cloud.state, 'sent', '오래 올라오지 않아도 실패가 아니다');
  h.cloud.branch = { ok: false, message: '인터넷이 끊김' };
  await h.poll();
  assert.equal(h.view(id).cloud.state, 'sent');
  h.cloud.branch = () => { throw new Error('git 이 없음'); };
  await h.poll();
  h.cloud.branch = { ok: true, sha: 'b'.repeat(40) };
  await h.poll();
  const { cloud, progress, mark, todos } = h.view(id);
  assert.deepEqual([cloud.state, cloud.commit, progress, mark, todos[0].kind], ['arrived', 'b'.repeat(40), '완료대기', 'review', 'done']);
  assert.match(todos[0].key, /^done:/, "화면은 이 열쇠를 보고 '완료' 단추로 데려간다");
  assert.equal(cloud.fetch, `git fetch origin ${cloud.branch}\ngit switch ${cloud.branch}`);
  assert.deepEqual(h.cloud.looked.at(-1), { path: 'C:\\예제', branch: cloud.branch });
  assert.match(h.last(id), /모두 끝났다는 뜻은 아니니 웹에서 끝났는지 확인/);
  const count = h.view(id).messages.length;
  await h.poll();
  assert.equal(h.view(id).messages.length, count, '같은 커밋은 다시 알리지 않는다');
  h.cloud.branch = { ok: true, sha: 'c'.repeat(40) };
  await h.poll();
  assert.match(h.last(id), /새 커밋이 올라왔습니다\(ccccccc\)/);
  assert.equal(h.view(id).cloud.arrivedAt, cloud.arrivedAt);

  complete(h.hub, id);
  assert.deepEqual([h.view(id).progress, h.view(id).todos], ['완료', []]);
  const looked = h.cloud.looked.length;
  await h.poll();
  assert.equal(h.cloud.looked.length, looked, '완료한 문제는 보지 않는다');
  undoComplete(h.hub, id);
  assert.equal(h.view(id).progress, '완료대기');
});

test('시작됐는지 모르던 일의 브랜치가 올라오면 시작된 것으로 알아본다', async () => {
  const h = room();
  h.cloud.fire = { ok: false, kind: 'unsure', message: '응답이 끊김' };
  const id = h.send();
  await calm(h.hub);
  h.cloud.branch = { ok: true, sha: 'b'.repeat(40) };
  await h.poll();
  assert.deepEqual([h.view(id).cloud.state, h.view(id).cloud.error], ['arrived', null]);
  assert.throws(() => resendCloud(h.hub, id), /다시 보내지 않습니다/);
});

test('덧붙인 말은 차례대로 한 번씩 전하고, 못 전하면 웹에서 말하게 한다', async () => {
  const h = room();
  const gate = held();
  h.cloud.fire = gate.answer;
  const id = h.send();
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  sendMessage(h.hub, id, { text: '보내는 동안 한 말' });
  gate.open({ ok: true, sessionId: 'session_1', url: WEB });
  await calm(h.hub);
  sendMessage(h.hub, id, { text: '둘째' });
  sendMessage(h.hub, id, { text: '셋째' });
  await calm(h.hub);
  assert.deepEqual(h.cloud.said, ['보내는 동안 한 말', '둘째', '셋째'].map((text) => ({ sessionId: 'session_1', text })));
  assert.match(h.last(id), /전했습니다/);
  h.cloud.say = { ok: false, kind: 'auth', message: '로그인이 풀렸습니다' };
  sendMessage(h.hub, id, { text: '넷째' });
  await calm(h.hub);
  assert.match(h.last(id), new RegExp(`전하지 못했습니다: 로그인이 풀렸습니다\\n.*${WEB}`));
  await h.poll();
  assert.equal(h.cloud.said.length, 4);
  h.cloud.say = { ok: false, kind: 'unsure', message: '모름' };
  sendMessage(h.hub, id, { text: '모르는 말' });
  await calm(h.hub);
  assert.match(h.last(id), /전해졌는지 알 수 없습니다\. 웹에서 보고 없을 때만 다시/);
  assert.throws(() => sendMessage(h.hub, id, { text: '파일', files: [{ hash: 'a', name: 'a' }] }), /붙인 파일/);
  complete(h.hub, id);
  h.cloud.say = { ok: true };
  sendMessage(h.hub, id, { text: '다섯째' });
  await calm(h.hub);
  assert.deepEqual([h.view(id).issue.status, h.cloud.said.length], ['open', 6]);
});

test('말을 전하다 허브가 꺼졌으면 다시 전하지 않고 모른다고 알린다', async (t) => {
  const h = room();
  const id = await h.sent();
  h.cloud.say = held().answer;
  sendMessage(h.hub, id, { text: '하나 더' });
  const hub = h.again(t);
  assert.match(issueView(hub, id).messages.at(-1).text, /전해졌는지 알 수 없습니다/);
  await calm(hub);
  assert.ok(h.cloud.said.length <= 1);
});

test('멈춤·보류·다시 시도·프로젝트 제거로 다뤄도 깨지지 않고, 멈추기는 웹에서 하라고 알린다', async () => {
  const h = room();
  const id = await h.sent();
  const root = rootOf(h.hub, id).id;
  assert.equal(stopIssue(h.hub, id), 0);
  assert.equal(stop(h.hub, root), 0);
  assert.equal(h.view(id).messages.filter((item) => /웹에서 직접 멈춰/.test(item.text)).length, 1);
  assert.equal(h.view(id).cloud.state, 'sent');
  assert.throws(() => retry(h.hub, root), /실패한 배정만/);
  hold(h.hub, id, true); hold(h.hub, id, false);
  complete(h.hub, id); undoComplete(h.hub, id);
  assert.equal(h.view(id).progress, '작업');
  assert.deepEqual(removeProject(h.hub, h.project), { stopped: 0 });
  const looked = h.cloud.looked.length;
  await h.poll();
  assert.equal(h.cloud.looked.length, looked);
});

test('다른 문제의 오너에게는 웹에서 도는 일로 보이고, 그쪽으로 말을 옮기거나 멈추지 못한다', async () => {
  const h = room();
  const id = await h.sent('표의 정렬이 이상해요 고쳐 주세요');
  const web = rootOf(h.hub, id).id;
  const { root } = h.issue('표의 정렬이 이상해요 고쳐 주세요');
  assert.match(h.prompt(root), /클로드 코드 웹 1/);
  const all = h.ok(root, 'project_status', {});
  assert.match(all, new RegExp(`#${id} .* · 작업 · 클로드 코드 웹에서 도는 일\\n  웹의 상태: 웹에서 작업 중`));
  assert.ok(!/오너가 다시 깨어나기를/.test(all));
  assert.match(h.ok(root, 'project_status', { issue: id }), /사용자가 웹에서 직접 한다/);
  assert.match(h.ok(root, 'find_issues', { query: '표의 정렬이 이상해요' }), /클로드 코드 웹에서 도는 일\(웹에서 작업 중\), sameAs 로 옮길 수 없음/);
  assert.match(h.ok(root, 'find_issues', { query: `#${id}` }), /클로드 코드 웹에서 도는 일/);
  h.refused(root, 'save_issue', { sameAs: id }, /클로드 코드 웹에서 도는 일이라 옮길 수 없습니다/);
  h.refused(root, 'stop_assignment', { id: web, why: '그만', message: 'M1' }, /웹에서 도는 일이라/);
  assert.equal(h.cloud.said.length, 0);
  // 이 문제에서 떼어 낸 새 문제는 이 PC 에서 돈다
  h.agent('화면');
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] });
  h.end(root);
  const lead = h.child(root, '화면');
  h.ok(lead, 'report', done()); h.end(lead);
  assert.equal(h.cloud.fired.length, 1);
});

test('주소와 토큰은 약속한 모양으로만 오가고, 토큰은 어떤 답에도 나오지 않는다', { timeout: 30_000 }, async (t) => {
  const h = room({ link: false });
  const [port, key] = [await freePort(), 'screen'];
  const logs = [];
  const server = createServer({ port, key, devices: { address: null }, page: () => {}, routes: uiRoutes(h.hub, null), log: (error) => logs.push(String(error?.stack ?? error)) });
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  t.after(() => { server.close(); server.closeAllConnections(); });
  const seen = [];
  const api = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${port}/api${route}`, { method: body ? 'POST' : 'GET', headers: { 'x-hub-key': key, 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
    const text = await response.text();
    seen.push(text);
    return { status: response.status, body: JSON.parse(text) };
  };
  const place = `/projects/${h.project}/cloud`;
  assert.deepEqual((await api(place)).body, { url: null, hasToken: false, prompt: '저장해 둘 지시문' });
  assert.equal((await api(place, { url: TOKEN, token: TOKEN })).status, 400);
  assert.equal((await api(place, { url: FIRE, token: `${TOKEN} ${TOKEN}` })).status, 400);
  assert.equal((await api(place, {})).status, 400);
  assert.equal((await api('/issues', { projectId: h.project, text: '고쳐 주세요', cloud: true })).status, 400);
  assert.equal((await api(place, { url: FIRE, token: TOKEN })).status, 200);
  assert.equal((await api(place, { url: `${FIRE}2` })).status, 200);
  assert.deepEqual((await api(place)).body, { url: `${FIRE}2`, hasToken: true, prompt: '저장해 둘 지시문' });
  assert.equal(h.store.one('SELECT token FROM cloud_links').token, TOKEN);
  assert.deepEqual((await api('/state')).body.projects[0].cloud, { ready: true });
  assert.deepEqual((await api(`${place}/check`)).body, { ok: true, repo: 'me/example', branch: 'main', problems: [] });

  // 바깥의 오류 글에 토큰이 섞여 와도 가린다
  h.cloud.fire = ({ token }) => ({ ok: false, kind: 'auth', message: `401 Bearer ${token}` });
  const request = { projectId: h.project, text: '고쳐 주세요', cloud: true, sendId: randomUUID() };
  const { id } = (await api('/issues', request)).body;
  assert.equal((await api('/issues', request)).body.id, id, '같은 sendId 는 한 번만 만든다');
  await calm(h.hub);
  assert.equal(h.cloud.fired.length, 1);
  assert.match((await api(`/issues/${id}`)).body.cloud.error, /401 Bearer \(숨김\)/);
  h.cloud.fire = { ok: true, sessionId: 'session_1', url: WEB };
  assert.equal((await api(`/issues/${id}/cloud/resend`, {})).status, 200);
  await calm(h.hub);
  assert.equal((await api(`/issues/${id}/cloud/resend`, {})).status, 400);
  h.cloud.say = () => { throw new Error(`거절됨 ${TOKEN}`); };
  assert.equal((await api(`/issues/${id}/messages`, { text: '하나 더' })).status, 200);
  await calm(h.hub);
  assert.equal((await api(`/issues/${id}`)).body.cloud.state, 'sent');
  await api('/state'); await api('/issues'); await api('/trains'); await api(`/assignments/${rootOf(h.hub, id).id}`);
  assert.equal((await api(`/issues/${id}/stop`, {})).body.stopped, 0);
  assert.equal((await api(place, { off: true })).status, 200);
  assert.deepEqual((await api(place)).body, { url: null, hasToken: false, prompt: '저장해 둘 지시문' });
  assert.equal(h.store.one('SELECT count(*) AS n FROM cloud_links').n, 0);
  assert.deepEqual([seen.filter((text) => text.includes(TOKEN)), logs], [[], []]);
  for (const table of ['messages', 'clouds', 'issues', 'sends', 'inbox']) assert.ok(!JSON.stringify(h.store.all(`SELECT * FROM ${table}`)).includes(TOKEN), table);
});
