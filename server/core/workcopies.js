// 사본 방식: 켠 프로젝트에서는 담당 배정마다 제 사본에서 일하고, 보고하면 허브가 원본에 합친다(landing.js). 프로젝트마다 켜고 기본은 꺼져 있다.
// 여기는 스위치, 사본의 시작과 끝, 화면에 보일 것을 다룬다. 폴더와 git 은 hub.copying(runner/copying.js)이 만진다.
// copies 의 stage: making(만드는 중) → ready(일하는 중이거나 합치지 않고 남음) → merging(합치는 중) → merged(합침) → removed(지움)
import crypto from 'node:crypto';
import { LOCKING, RuleError, isActive, projectOf } from './states.js';
import { normalizePath } from './paths.js';
import { copyOf } from './areas.js';

const AGAIN_MS = 60_000; // 만들지 못한 사본을 다시 만들어 보는 간격
export const SOON_MS = 10_000; // 잠긴 파일처럼 곧 풀릴 것을 다시 보는 간격
const MAX_LEFT = 10;

// ── 뒤에서 도는 일 ── 사본마다 하나씩만 돈다. 끝나면 한 바퀴 돌려 기다리던 배정을 시작한다
const jobs = new WeakMap();
const jobsOf = (hub) => jobs.get(hub) ?? jobs.set(hub, new Map()).get(hub);
export const isBusyCopy = (hub, id) => jobsOf(hub).has(id);
export function inBack(hub, id, projectId, kind, work) {
  const mine = jobsOf(hub);
  if (mine.has(id) || hub.closed) return;
  const job = work().catch((error) => { if (!hub.closed) console.error(`사본 #${id} 의 일(${kind})이 실패함`, error); }).finally(() => { mine.delete(id); if (!hub.closed) hub.tick(); });
  mine.set(id, { projectId, kind, job });
}
// 사본을 만드는 동안에는 원본에 쓰지 않는다. 반은 앞의 내용, 반은 뒤의 내용인 사본에서 일하게 된다
export async function whenMade(hub, projectId) {
  for (;;) {
    const making = [...jobsOf(hub).values()].filter((item) => item.projectId === projectId && item.kind === 'make');
    if (!making.length) return;
    await Promise.all(making.map((item) => item.job));
  }
}
// 시험과 끄기가 쓴다
export const settled = async (hub) => { while (jobsOf(hub).size) await Promise.all([...jobsOf(hub).values()].map((item) => item.job)); };

// ── 만들기 ──
async function make(hub, id) {
  const row = hub.store.get('copies', id);
  const project = hub.store.get('projects', row.project_id);
  try {
    const fit = await hub.copying.fit(project.path);
    if (!fit.ok) throw new Error(fit.why);
    if (hub.closed) return;
    hub.store.update('copies', id, { place: fit.place }); // 만들다 꺼져도 반쪽을 찾아 지울 수 있게 먼저 적는다
    const made = await hub.copying.make({ project: project.path, place: fit.place, name: row.name, carry: project.carry });
    if (hub.closed) return;
    hub.store.update('copies', id, { stage: 'ready', place: made.place, root: made.root, left: made.left, why: null, try_at: null });
    await measure(hub, id);
  } catch (error) { if (!hub.closed) hub.store.update('copies', id, { why: error.message, try_at: hub.now() + AGAIN_MS }); }
  if (!hub.closed) hub.touch(issueOf(hub, row));
}
// 크기는 파일을 모두 훑어야 알 수 있어, 만들거나 합친 뒤에만 재어 적어 둔다. 못 재도 일에는 상관없다
export async function measure(hub, id) {
  try { const { bytes } = await hub.copying.sizeOf(hub.copying.open(hub.store.get('copies', id))); if (!hub.closed) hub.store.update('copies', id, { bytes }); } catch { /* 앞의 값을 그대로 둔다 */ }
}
const issueOf = (hub, row) => hub.store.get('assignments', row.assignment_id).issue_id;

// 원본에서 파일을 고치고 있는 배정. 고치다 만 파일이 사본에 담기지 않게, 이들이 끝난 뒤에 사본을 만든다
const writerIn = (hub, projectId) => hub.store.one(`SELECT a.id FROM assignments a JOIN issues i ON i.id = a.issue_id
  WHERE i.project_id = ? AND i.status = 'open' AND a.copy_id IS NULL AND a.read_only = 0 AND a.role = 'lead' AND a.started_at IS NOT NULL
    AND (a.status IN (${[...LOCKING, 'queued', 'returned'].map((status) => `'${status}'`).join(',')}) OR EXISTS (SELECT 1 FROM runs r WHERE r.assignment_id = a.id AND r.status IN ('starting', 'running')))
  ORDER BY a.id LIMIT 1`, projectId);

// 시작하려는 배정이 사본을 기다려야 하면 { hold, hold_ref }, 아니면 null. 사본이 있어야 하는 배정에는 여기서 정해 준다(schedule.js)
export function copyHold(hub, assignment, project) {
  if (assignment.role !== 'lead' || assignment.read_only) return null;
  const copy = copyOf(hub, assignment);
  if (!copy || copy.stage === 'removed') return firstHold(hub, assignment, project);
  if (copy.stage === 'making') {
    // 만들지 못해 기다리는 사이 사용자가 껐으면 원본에서 일한다
    if (!project.copies && !isBusyCopy(hub, copy.id)) {
      hub.store.update('assignments', assignment.id, { copy_id: null });
      hub.store.after(() => inBack(hub, copy.id, project.id, 'drop', () => drop(hub, copy)));
      return null;
    }
    if (isDue(hub, copy)) hub.store.after(() => inBack(hub, copy.id, project.id, 'make', () => make(hub, copy.id)));
    return copy.why && !isBusyCopy(hub, copy.id) ? { hold: 'nocopy' } : { hold: 'copy' };
  }
  const folder = hub.copying.open(copy);
  if (!folder) { forget(hub, copy.id); return firstHold(hub, assignment, project); }
  // 앞서 합친 뒤로 원본이 바뀌었을 수 있어, 새 내용을 받고 이어 간다. 받다가 꺼졌으면 마저 받는다
  // 새 내용을 쓰는 도중에 멈췄다 이은 것도 다 쓴 뒤에 시작한다
  if (copy.stage === 'merged' || hub.copying.unsettled(folder) || (copy.merge?.receiving && isBusyCopy(hub, copy.id))) {
    if (isDue(hub, copy)) hub.store.after(() => inBack(hub, copy.id, project.id, 'refresh', () => refresh(hub, copy.id)));
    return { hold: copy.why && !isBusyCopy(hub, copy.id) ? 'nocopy' : 'copy' };
  }
  return null;
}
const isDue = (hub, copy) => copy.try_at === null || copy.try_at <= hub.now();

function firstHold(hub, assignment, project) {
  // 이미 원본에서 일하던 배정은 원본에서 끝낸다. 사본을 잃은 배정(copy_id 가 있음)은 새 사본을 받는다
  if (!assignment.copy_id && (!project.copies || assignment.started_at)) return null;
  const writer = writerIn(hub, project.id);
  if (writer) return { hold: 'copies', hold_ref: writer.id };
  const id = hub.store.insert('copies', { project_id: project.id, assignment_id: assignment.id, name: `a${assignment.id}-${crypto.randomBytes(4).toString('hex')}`, created_at: hub.now() });
  hub.store.update('assignments', assignment.id, { copy_id: id });
  hub.store.after(() => inBack(hub, id, project.id, 'make', () => make(hub, id)));
  return { hold: 'copy' };
}

// 원본의 새 내용을 사본에 쓰기 바로 전에 적는다(sync 의 keep). synced 는 원본에 들어갈 때까지 남아, 몇 번을 다시 보고해도 확인 명령을 통과해야 합쳐진다.
// since 뒤의 실행 기록만 새 내용을 받은 뒤의 것이다. receiving 은 겹친 것을 적기 전에 꺼졌는지 본다(landing.js)
export function markReceived(hub, id) {
  const { merge } = hub.store.get('copies', id);
  const since = hub.store.one('SELECT max(id) AS id FROM events').id ?? 0;
  hub.store.update('copies', id, { merge: { ...merge, synced: true, checked: false, receiving: true, since, round: (merge?.round ?? 0) + 1 } });
}

// 겹친 것이 있어도 AI 를 깨워 알리지는 않는다. 표시가 남아 있어 합칠 때 다시 나온다
async function refresh(hub, id) {
  const row = hub.store.get('copies', id);
  const copy = hub.copying.open(row);
  try {
    if (row.stage !== 'merged') { await hub.copying.settle(copy); return; }
    const { moved, clashes, unread } = await hub.copying.sync(copy, { keep: () => { if (hub.closed) throw new Error('허브가 꺼짐'); markReceived(hub, id); } });
    if (unread.length) throw new Error(`다른 프로그램이 쥐고 있어 읽지 못한 파일이 있음: ${unread.slice(0, 3).join(', ')}`);
    if (hub.closed) return;
    const { merge } = hub.store.get('copies', id); // 앞에서 받다 꺼졌으면 그때 적은 것이 남아 있다
    hub.store.update('copies', id, { stage: 'ready', merge: moved ? { ...merge, clashes: clashes.length ? clashes : null, receiving: null } : merge, why: null, try_at: null });
  } catch (error) { if (!hub.closed) hub.store.update('copies', id, { why: `원본의 새 내용을 받지 못함 · ${error.message}`, try_at: hub.now() + SOON_MS }); }
}

// ── 지우기 ──
function forget(hub, id) {
  hub.store.update('copies', id, { stage: 'removed', removed_at: hub.now(), merge: null });
  hub.store.run("DELETE FROM settings WHERE key LIKE ?", `doc:-${id}:%`);
}
async function drop(hub, row) {
  if (row.place) await hub.copying.remove(row);
  forget(hub, row.id);
}

// 문제를 완료하면 합친 사본을 지운다. 합친 뒤에 또 바뀐 것이 있거나 합치지 않은 사본은 남긴다. 고친 것이 하나도 없으면 남길 것도 없다
export function tidyCopies(hub, issueId) {
  for (const row of hub.store.all("SELECT c.* FROM copies c JOIN assignments a ON a.id = c.assignment_id WHERE a.issue_id = ? AND c.stage IN ('ready', 'merged')", issueId)) {
    const busy = jobsOf(hub).get(row.id);
    if (busy) { busy.job.then(() => { if (!hub.closed) tidyCopies(hub, issueId); }); continue; }
    inBack(hub, row.id, row.project_id, 'drop', async () => {
      const copy = hub.copying.open(row);
      if (!copy || row.merge?.clashes?.length || hub.copying.unsettled(copy)) return;
      const { files, outside, skipped } = await hub.copying.changes(copy);
      if (files.length || outside.length || skipped.some((name) => !copy.skipped.includes(name))) return;
      if (hub.closed || hub.store.get('issues', issueId).status === 'open') return;
      await drop(hub, row);
    });
  }
}
// 켜질 때: 완료했는데 지우다 만 것
export function resumeCopies(hub) {
  for (const { issue_id: id } of hub.store.all("SELECT DISTINCT a.issue_id FROM copies c JOIN assignments a ON a.id = c.assignment_id JOIN issues i ON i.id = a.issue_id WHERE i.status <> 'open' AND c.stage = 'merged'")) tidyCopies(hub, id);
}

// ── 화면 ──
function stateOf(hub, row) {
  if (row.stage === 'merging') return 'merging';
  const lead = hub.store.get('assignments', row.assignment_id);
  const live = hub.store.one(`SELECT 1 AS x FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.copy_id = ? AND r.status IN ('starting', 'running')`, row.id);
  return isActive(lead) || live ? 'working' : row.stage === 'merged' ? 'merged' : 'kept';
}

export async function copiesView(hub, projectId) {
  const project = hub.store.get('projects', projectId);
  const fit = await hub.copying.fit(project.path);
  const left = fit.ok ? await hub.copying.left(project.path, project.carry) : [];
  const rows = hub.store.all("SELECT * FROM copies WHERE project_id = ? AND stage <> 'removed' ORDER BY id", projectId);
  return {
    on: Boolean(project.copies), able: fit.ok, why: fit.ok ? null : fit.why, place: fit.place ?? null, carry: project.carry, left,
    copies: rows.map((row) => { const issue = hub.store.get('issues', issueOf(hub, row)); return { name: row.name, issueId: issue.id, title: issue.title, assignmentId: row.assignment_id, state: stateOf(hub, row), bytes: row.bytes }; }),
  };
}

// 사용자가 설정에서 누를 때만 부른다. AI 의 도구에는 없다
export async function setCopies(hub, projectId, { on, carry }) {
  const project = hub.store.get('projects', projectId);
  if (on !== undefined && typeof on !== 'boolean') throw new RuleError('켤지 끌지 알 수 없습니다');
  if (carry !== undefined && !(Array.isArray(carry) && carry.every((item) => typeof item === 'string' && item.trim()))) throw new RuleError('함께 담을 파일을 알 수 없습니다');
  const wanted = carry && [...new Set(carry.map((item) => normalizePath(item, project.path)))];
  const bad = wanted?.find((item) => item === '.' || /(^|\/)(\.git|node_modules)(\/|$)/i.test(item));
  if (bad) throw new RuleError(`사본에 따로 담을 수 없는 경로입니다: ${bad}`);
  if (on) { const fit = await hub.copying.fit(project.path); if (!fit.ok) throw new RuleError(`이 프로젝트에서는 사본 방식을 켤 수 없습니다: ${fit.why}`); }
  hub.store.update('projects', projectId, { ...(on !== undefined && { copies: on }), ...(wanted && { carry: wanted }) });
  hub.touch(null);
  hub.tick();
  return copiesView(hub, projectId);
}

// 사용자가 남은 사본을 지운다. 합치지 않은 내용도 함께 사라지므로 화면이 먼저 묻는다
export async function removeCopy(hub, projectId, name) {
  const row = hub.store.one("SELECT * FROM copies WHERE project_id = ? AND name = ? AND stage <> 'removed'", projectId, String(name));
  if (!row) throw new RuleError('없는 사본입니다');
  if (['working', 'merging'].includes(stateOf(hub, row)) || isBusyCopy(hub, row.id)) throw new RuleError('일하거나 합치는 중인 사본은 지울 수 없습니다. 끝나거나 멈춘 뒤에 다시 해 주세요');
  let failed = null;
  inBack(hub, row.id, projectId, 'drop', () => drop(hub, row).catch((error) => { failed = error; }));
  await jobsOf(hub).get(row.id)?.job;
  if (failed) throw new RuleError(`사본을 지우지 못했습니다. 그 폴더를 쓰는 프로그램을 닫고 다시 해 주세요(${failed.message})`);
  hub.touch(null);
  return copiesView(hub, projectId);
}

// ── AI 에게 알리기 ── 이어 쓰는 대화가 앞에서 다른 폴더를 쓰던 것이면, 말해 주지 않으면 옛 폴더를 고친다
export function placeText(hub, assignment, session) {
  const copy = copyOf(hub, assignment);
  const last = session && hub.store.one('SELECT copy_id FROM runs WHERE session_id = ? ORDER BY id DESC LIMIT 1', session);
  if ((!copy && !last?.copy_id) || (last && last.copy_id === (copy?.id ?? null))) return '';
  const { path: source } = projectOf(hub, assignment.issue_id);
  if (!copy) return `[작업 폴더]\n이제 작업 폴더는 여기다: ${source}\n앞에서 쓰던 폴더가 아니라 이 프로젝트 폴더에서 읽고 고친다.`;
  const left = copy.left ?? [];
  return [`[작업 폴더]\n이제 작업 폴더는 여기다: ${copy.root}`,
    `원본 프로젝트(${source})를 떠낸 사본이다. 읽기, 고치기, 명령을 모두 이 폴더에서 하고, 원본이나 앞에서 쓰던 폴더의 경로는 고치지 않는다. 떠내기 전에 원본에 있던 남의 변경은 들어 있으니 그대로 둔다. 지금 함께 도는 배정은 저마다 제 사본에서 일해 그쪽이 고친 것은 여기 보이지 않는다.`,
    assignment.role === 'lead' ? '보고하면 허브가 이 사본을 원본에 합친다. 직접 원본에 베끼지 않는다.' : '담당과 함께 쓰는 사본이다. 원본에는 담당이 보고한 뒤 허브가 합친다.',
    left.length && `저장소가 무시해 담지 않은 것: ${left.slice(0, MAX_LEFT).join(', ')}${left.length > MAX_LEFT ? ` 밖 ${left.length - MAX_LEFT}개` : ''}. 꼭 필요하면 만들지 말고 보고에 적는다.`].filter(Boolean).join('\n');
}
