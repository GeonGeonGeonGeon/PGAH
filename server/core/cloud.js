// 클로드 코드 웹으로 보낸 문제. 오너를 띄우지 않고 예약 작업의 주소로 한 번 보낸 뒤 상태·링크·결과 브랜치만 적는다.
// 보내고 묻는 함수는 hub.cloud(runner/cloud.js)로 받는다. 토큰은 cloud_links 에만 있고, 밖으로 나가는 글에는 싣지 않는다.
// 오너의 배정은 자리만 있고 처음부터 '받아들임' 이라, 차례·동시 실행·업데이트·재시작 어디에서도 도는 일로 세지 않는다.
import crypto from 'node:crypto';
import { RuleError, projectOf } from './states.js';
import { STAYED, leftOf, reopen } from './issues.js';

export const POLL_MS = 3 * 60_000; // 결과 브랜치를 다시 보는 간격
const MAX_TEXT = 60_000;           // 예약 작업이 한 번에 받는 글에서 안내 글의 자리를 뺀 것
const LIST = 'https://claude.ai/code';

export const CLOUD_LABEL = { sending: '웹으로 보내는 중', sent: '웹에서 작업 중', failed: '웹에서 시작하지 못함', unsure: '웹에서 시작됐는지 모름', arrived: '웹의 결과가 올라옴' };
const UNSURE = `웹에서 시작됐는지 알 수 없습니다. 두 번 시작되지 않게 저절로 다시 보내지 않습니다. ${LIST} 의 목록에서 확인하고, 없을 때만 다시 보내 주세요`;

export const cloudOf = (hub, issueId) => hub.store.one('SELECT * FROM clouds WHERE issue_id = ?', issueId);

// 뒤에서 도는 일(보내기, 말 전하기, 브랜치 보기). 시험은 calm 으로 모두 끝나기를 기다린다
const works = new WeakMap();
function workOf(hub) {
  if (!works.has(hub)) works.set(hub, { all: new Set(), talks: new Map(), polledAt: -Infinity, polling: false });
  return works.get(hub);
}
function behind(hub, promise) {
  const { all } = workOf(hub);
  const work = promise.catch((error) => console.error('클로드 코드 웹의 일을 적지 못함:', hide(hub, error?.message))).finally(() => all.delete(work));
  all.add(work);
  return work;
}
export async function calm(hub) { while (workOf(hub).all.size) await Promise.all(workOf(hub).all); }

// ── 프로젝트의 연결 ──
const linkOf = (hub, projectId) => hub.store.one('SELECT * FROM cloud_links WHERE project_id = ?', projectId);
const isReady = (link) => Boolean(link?.url && link.token);
export const linkState = (hub, projectId) => (isReady(linkOf(hub, projectId)) ? { ready: true } : null);
// 바깥에서 받은 오류 글에 토큰이 섞여 와도 화면·대화·기록에 남기지 않는다. used 는 그 사이 설정에서 지웠을 수 있는, 방금 쓴 토큰이다
function hide(hub, text, used = null) {
  const tokens = hub.store.all('SELECT token FROM cloud_links WHERE token IS NOT NULL').map((link) => link.token);
  return [...tokens, used].filter(Boolean).reduce((left, token) => left.replaceAll(token, '(숨김)'), String(text ?? ''));
}

function tools(hub) {
  if (!hub.cloud) throw new RuleError('이 버전에는 클로드 코드 웹으로 보내는 기능이 없습니다. PGAH 를 업데이트한 뒤 다시 켜 주세요');
  return hub.cloud;
}

export function linkView(hub, projectId) {
  const link = linkOf(hub, projectId);
  return { url: link?.url ?? null, hasToken: Boolean(link?.token), prompt: tools(hub).SAVED_PROMPT };
}

// 거절하는 글에 받은 값을 옮겨 적지 않는다. 주소 칸에 토큰을 잘못 붙였을 수 있다
export function saveLink(hub, projectId, { url, token, off }) {
  if (off === true) hub.store.run('DELETE FROM cloud_links WHERE project_id = ?', projectId);
  else {
    const next = {};
    if (url !== undefined) {
      next.url = String(url ?? '').trim();
      if (!tools(hub).validFireUrl(next.url)) throw new RuleError('예약 작업의 주소가 아닙니다. 웹의 예약 작업에서 API 트리거의 주소를 그대로 복사해 넣어 주세요');
    }
    if (token !== undefined) {
      next.token = String(token ?? '').trim();
      if (!/^[\x21-\x7e]{8,4000}$/.test(next.token)) throw new RuleError('토큰의 모양이 맞지 않습니다. 빈칸 없이 통째로 복사해 넣어 주세요');
    }
    if (!Object.keys(next).length) throw new RuleError('주소나 토큰을 넣어 주세요');
    const link = linkOf(hub, projectId);
    if (link) hub.store.update('cloud_links', link.id, next);
    else hub.store.insert('cloud_links', { project_id: projectId, ...next, created_at: hub.now() });
  }
  hub.touch(null);
}

export async function checkLink(hub, projectId) {
  const { ok, repo = null, branch = null, problems = [] } = await tools(hub).checkCloud({ path: hub.store.get('projects', projectId).path });
  return { ok, repo, branch, problems };
}

// ── 화면에 보일 모양 ──
export function cloudView(hub, issueId) {
  const row = cloudOf(hub, issueId);
  if (!row) return null;
  return {
    state: row.state, url: row.url, branch: row.state === 'failed' ? null : row.branch, error: row.error, problems: row.problems,
    sentAt: row.sent_at, arrivedAt: row.arrived_at, commit: row.commit_sha,
    // 받아 보기만 한다. 합치는 것은 사용자가 한다. PowerShell 5.1 은 && 를 몰라 두 줄로 준다
    fetch: row.state === 'arrived' ? `git fetch origin ${row.branch}\ngit switch ${row.branch}` : null,
  };
}

// ── 기록 ──
function say(hub, issueId, text, kind = 'cloud') {
  hub.store.insert('messages', { issue_id: issueId, sender: 'system', text, meta: { kind }, created_at: hub.now() });
  hub.touch(issueId);
}
function mark(hub, row, patch, text) {
  hub.store.tx(() => {
    hub.store.update('clouds', row.id, patch);
    hub.store.update('issues', row.issue_id, { updated_at: hub.now() });
    say(hub, row.issue_id, text);
  });
}
const failed = (hub, row, why, problems = []) => mark(hub, row, { state: 'failed', error: why, problems }, [`웹에서 시작하지 않았습니다. ${why}`, ...problems.map((item) => `- ${item.text}`)].join('\n'));
const unsure = (hub, row, why = '') => mark(hub, row, { state: 'unsure', error: why ? `${UNSURE} (${why})` : UNSURE }, UNSURE);

// 이름에 임의 글자가 있어, 다른 PC 의 같은 번호나 앞서 보낸 것의 결과를 이번 것으로 잘못 보지 않는다
const newBranch = (issueId) => `claude/pgah-${issueId}-${crypto.randomBytes(4).toString('hex')}`;

// ── 보내기 ──
export function createCloudIssue(hub, { project, request, files }) {
  tools(hub);
  if (!linkState(hub, project.id)) throw new RuleError('이 프로젝트는 아직 클로드 코드 웹에 연결하지 않았습니다. 설정의 프로젝트에서 웹 연결을 먼저 준비해 주세요');
  if (files.length) throw new RuleError('클로드 코드 웹으로는 붙인 파일을 보낼 수 없습니다. 파일을 빼거나 이 PC 에서 돌려 주세요');
  if (request.length > MAX_TEXT) throw new RuleError(`요청이 너무 길어 클로드 코드 웹으로 보낼 수 없습니다(${request.length.toLocaleString('ko-KR')}자). ${MAX_TEXT.toLocaleString('ko-KR')}자 안으로 줄여 주세요`);
  return hub.store.tx(() => {
    const now = hub.now();
    const issueId = hub.store.insert('issues', { project_id: project.id, title: request.split('\n')[0].slice(0, 40), request, created_at: now, updated_at: now });
    hub.store.insert('assignments', { issue_id: issueId, role: 'owner', name: '오너', goal: '클로드 코드 웹에서 처리한다', read_only: 1, status: 'accepted', ready_at: now, created_at: now, updated_at: now, ended_at: now });
    hub.store.insert('messages', { issue_id: issueId, sender: 'user', text: request, created_at: now });
    const id = hub.store.insert('clouds', { issue_id: issueId, state: 'sending', branch: newBranch(issueId), created_at: now });
    hub.touch(issueId);
    hub.store.after(() => behind(hub, send(hub, id)));
    return issueId;
  });
}

// 사용자가 다시 보내기를 눌렀을 때만 부른다. 상태를 바꾸는 것까지 한 트랜잭션이라 두 번 눌러도 한 번만 간다
export function resendCloud(hub, issueId) {
  tools(hub);
  hub.store.tx(() => {
    const row = cloudOf(hub, issueId);
    if (!row) throw new RuleError('클로드 코드 웹으로 보낸 문제가 아닙니다');
    const issue = hub.store.get('issues', issueId);
    if (issue.status !== 'open') throw new RuleError('완료한 문제입니다. 완료를 취소한 뒤 다시 보내 주세요');
    if (!['failed', 'unsure'].includes(row.state)) throw new RuleError(row.state === 'sending' ? '이미 보내고 있습니다' : '이미 웹에서 시작한 일이라 다시 보내지 않습니다');
    if (!linkState(hub, issue.project_id)) throw new RuleError('클로드 코드 웹 연결이 꺼져 있습니다. 설정의 프로젝트에서 다시 준비한 뒤 보내 주세요');
    hub.store.update('clouds', row.id, { state: 'sending', branch: newBranch(issueId), session_id: null, url: null, error: null, problems: [], sent_at: null, arrived_at: null, commit_sha: null });
    hub.touch(issueId);
    hub.store.after(() => behind(hub, send(hub, row.id)));
  });
}

// 새로 시작하는 웹의 클로드는 앞의 대화를 모르므로, 시작하기 전에 덧붙인 말까지 모두 싣는다
const wordsOf = (hub, issueId, after = 0) => hub.store.all(`SELECT * FROM messages WHERE issue_id = ? AND sender = 'user' AND id > ? AND ${STAYED} ORDER BY id`, issueId, after);

async function send(hub, id) {
  const row = hub.store.get('clouds', id);
  let check;
  try { check = await hub.cloud.checkCloud({ path: projectOf(hub, row.issue_id).path }); } catch (error) { failed(hub, row, `GitHub 에 올린 코드와 견주지 못했습니다: ${hide(hub, error.message)}`); return; }
  if (hub.closed) return; // 꺼지는 중이면 내보내지 않는다. 다시 켜지면 모름으로 남는다
  if (!check.ok) { failed(hub, row, 'GitHub 에 올린 코드만으로는 일할 수 없어 보내지 않았습니다. 아래를 정리한 뒤 다시 보내 주세요', check.problems ?? []); return; }
  // 확인하는 동안 연결을 끄거나 프로젝트를 뺐을 수 있다
  const project = projectOf(hub, row.issue_id);
  const link = linkOf(hub, project.id);
  if (project.removed_at || !isReady(link)) { failed(hub, row, '보내기 전에 클로드 코드 웹 연결이 꺼졌습니다'); return; }
  const words = wordsOf(hub, row.issue_id);
  const request = words.map(leftOf).join('\n\n');
  if (request.length > MAX_TEXT) { failed(hub, row, '덧붙인 말까지 더하면 너무 길어 보낼 수 없습니다. 줄여서 새 요청으로 보내 주세요'); return; }
  let text;
  try { text = hub.cloud.cloudText({ request, repo: check.repo, base: check.branch, branch: row.branch }); } catch (error) { failed(hub, row, `보낼 글을 만들지 못했습니다: ${hide(hub, error.message)}`); return; }
  let result;
  // 여기서부터는 나갔을 수 있다. 안 나간 것이 분명하다는 답이 아니면 모름으로 둔다
  try { result = await hub.cloud.fireCloud({ url: link.url, token: link.token, text }); } catch (error) { result = { ok: false, kind: 'unsure', message: error.message }; }
  if (!result.ok) {
    if (result.kind === 'unsure') { unsure(hub, row); return; }
    const why = hide(hub, result.message, link.token);
    failed(hub, row, result.retryAt ? `${why} (${new Date(result.retryAt).toLocaleString('ko-KR')} 뒤에 다시 보낼 수 있음)` : why);
    return;
  }
  mark(hub, row, { state: 'sent', session_id: result.sessionId ?? null, url: result.url ?? null, error: null, problems: [], sent_at: hub.now() },
    `클로드 코드 웹에서 시작했습니다. 이 PC 를 꺼도 계속됩니다.${result.url ? `\n${result.url}` : ''}\n결과는 GitHub 의 ${row.branch} 브랜치에 올라오고, PGAH 가 켜져 있을 때 알려 드립니다.`);
  for (const message of wordsOf(hub, row.issue_id, words.at(-1).id)) talk(hub, row.issue_id, message.id); // 보내는 동안 덧붙인 말
}

// ── 덧붙인 말 ──
export function messageCloud(hub, issueId, { text, files }) {
  if (files.length) throw new RuleError('클로드 코드 웹의 일에는 붙인 파일을 전할 수 없습니다. 웹 링크에서 직접 붙여 주세요');
  return hub.store.tx(() => {
    const { state } = cloudOf(hub, issueId);
    reopen(hub, hub.store.get('issues', issueId));
    const id = hub.store.insert('messages', { issue_id: issueId, sender: 'user', text, created_at: hub.now() });
    hub.store.update('issues', issueId, { updated_at: hub.now(), held_at: null });
    if (['sent', 'arrived'].includes(state)) talk(hub, issueId, id);
    else if (state !== 'sending') say(hub, issueId, '웹에서 시작한 것이 확인되지 않아 이 말을 전하지 않았습니다. 다시 보내면 이 말도 함께 갑니다.');
    hub.touch(issueId);
    return id;
  });
}

const byHand = ({ url }) => (url ? `웹 링크에서 직접 말해 주세요: ${url}` : `${LIST} 의 목록에서 이 일을 찾아 직접 말해 주세요`);
// 전해졌을 수도 있어 바로 다시 말하라고 하지 않는다. 같은 말이 두 번 들어간다
const checkFirst = (row) => `웹에서 보고 없을 때만 다시 말해 주세요. ${byHand(row)}`;
const setTold =(hub, message, told) => hub.store.update('messages', message.id, { meta: { ...message.meta, cloud: told } });

// 말한 차례대로 하나씩 전한다. 한 번만 해 보고, 안 되면 사용자가 웹에서 직접 말하게 한다
function talk(hub, issueId, messageId) {
  setTold(hub, hub.store.get('messages', messageId), 'telling');
  hub.store.after(() => {
    const { talks } = workOf(hub);
    const work = behind(hub, (talks.get(issueId) ?? Promise.resolve()).then(() => tell(hub, issueId, messageId)));
    talks.set(issueId, work);
  });
}
async function tell(hub, issueId, messageId) {
  const row = cloudOf(hub, issueId);
  const message = hub.store.get('messages', messageId);
  let result = { ok: false, message: '웹의 일 번호를 받지 못했습니다' };
  if (row.session_id) {
    try { result = await hub.cloud.sayCloud({ sessionId: row.session_id, text: leftOf(message) }); } catch { result = { ok: false, kind: 'unsure' }; }
  }
  hub.store.tx(() => {
    setTold(hub, message, result.ok ? 'told' : 'failed');
    if (result.ok) say(hub, issueId, '덧붙인 말을 웹의 일에 전했습니다.');
    else if (result.kind === 'unsure') say(hub, issueId, `덧붙인 말이 웹에 전해졌는지 알 수 없습니다. ${checkFirst(row)}`);
    else say(hub, issueId, `덧붙인 말을 웹에 전하지 못했습니다: ${hide(hub, result.message)}\n${byHand(row)}`);
  });
}

// ── 결과 브랜치 ── 올라왔는지만 본다. 받거나 합치지 않는다. 오래 올라오지 않아도 실패로 보지 않는다.
// 모름(unsure)도 본다. 이름에 임의 글자가 있어, 그 브랜치가 있으면 시작된 것이 분명하고 다시 보낼 까닭이 없어진다
const WATCHED = `SELECT c.id FROM clouds c JOIN issues i ON i.id = c.issue_id JOIN projects p ON p.id = i.project_id
  WHERE c.state IN ('sent', 'arrived', 'unsure') AND i.status = 'open' AND p.removed_at IS NULL ORDER BY c.id`;
export function sweepClouds(hub) {
  const work = workOf(hub);
  if (!hub.cloud || work.polling || hub.now() - work.polledAt < POLL_MS) return;
  work.polledAt = hub.now();
  const ids = hub.store.all(WATCHED).map((row) => row.id);
  if (!ids.length) return;
  work.polling = true;
  const lookAll = async () => { for (const id of ids) if (!hub.closed) await look(hub, id); };
  behind(hub, lookAll().finally(() => { work.polling = false; }));
}

async function look(hub, id) {
  const { issue_id: issueId, branch } = hub.store.get('clouds', id);
  let found = null;
  try { found = await hub.cloud.cloudBranch({ path: projectOf(hub, issueId).path, branch }); } catch { /* 다음 차례에 본다 */ }
  const row = hub.store.get('clouds', id);
  // 보는 사이 다시 보냈으면 옛 브랜치의 답이다
  if (!found?.ok || !found.sha || row.branch !== branch || row.state === 'sending' || row.commit_sha === found.sha) return;
  const first = row.state !== 'arrived';
  mark(hub, row, { state: 'arrived', commit_sha: found.sha, error: null, ...(first && { arrived_at: hub.now() }) }, first
    ? `결과 브랜치 ${branch} 가 GitHub 에 올라왔습니다. 일이 모두 끝났다는 뜻은 아니니 웹에서 끝났는지 확인해 주세요.${row.url ? `\n${row.url}` : ''}\n이 PC 에 저절로 받거나 합치지 않습니다.`
    : `결과 브랜치 ${branch} 에 새 커밋이 올라왔습니다(${found.sha.slice(0, 7)}).`);
}

// ── 켜질 때 ── 보내다 꺼졌으면 시작됐는지 모른다. 저절로 다시 보내지 않는다
export function resumeClouds(hub) {
  for (const row of hub.store.all("SELECT * FROM clouds WHERE state = 'sending'")) unsure(hub, row, '보내는 도중에 PGAH 가 꺼짐');
  for (const message of hub.store.all("SELECT m.* FROM clouds c JOIN messages m ON m.issue_id = c.issue_id WHERE json_extract(m.meta_json, '$.cloud') = 'telling' ORDER BY m.id")) {
    hub.store.tx(() => {
      setTold(hub, message, 'failed');
      say(hub, message.issue_id, `덧붙인 말을 전하는 도중에 PGAH 가 꺼져 전해졌는지 알 수 없습니다. ${checkFirst(cloudOf(hub, message.issue_id))}`);
    });
  }
}

// 웹의 일은 여기서 멈출 수 없다. 같은 안내를 거듭 남기지 않는다
export function cannotStop(hub, issueId) {
  const last = hub.store.one('SELECT meta_json FROM messages WHERE issue_id = ? ORDER BY id DESC LIMIT 1', issueId);
  if (last?.meta?.kind === 'cloud-stop') return;
  say(hub, issueId, `클로드 코드 웹에서 도는 일은 PGAH 가 멈출 수 없습니다. 웹에서 직접 멈춰 주세요: ${cloudOf(hub, issueId).url ?? LIST}`, 'cloud-stop');
}
