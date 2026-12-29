// 사본에서 끝낸 일을 원본에 합친다. 담당이 보고하고 턴이 끝나면, 보고를 내보내기 전에 허브가 한다. 그동안 배정은 '대기'(hold: merge)로 있다.
// 원본의 새 내용을 사본에 먼저 합치고 → 한 번이라도 받았으면 확인 명령을 다시 돌리고 → 원본에 한꺼번에 쓴다. 겹치거나 실패하면 원본은 그대로 두고 그 AI 를 깨운다.
// 받았다는 것(synced)은 원본에 들어갈 때까지 남는다. 돌려보냈다 다시 보고받거나 멈췄다 이어도, 꺼졌다 켜져도 통과하기 전에는 합치지 않는다.
// 쓰기 전에 앞뒤 내용을 보관하고 무엇을 쓸지 copies.merge 에 적는다. 도중에 꺼지면 켜질 때 이어 쓰고, 그사이 남이 고친 파일이 있으면 멈추고 알린다.
import fs from 'node:fs';
import path from 'node:path';
import { hasUrgent, pending, post } from './inbox.js';
import { move } from './states.js';
import { covers, overlaps } from './paths.js';
import { copyOf } from './areas.js';
import { docHolder, docOf, landDoc, sweepDocs } from './doc-seats.js';
import { heldIn } from './seats.js';
import { finalizeReport } from './reporting.js';
import { SOON_MS, inBack, markReceived, measure, whenMade } from './workcopies.js';
import { sweepingIds } from './sweeps.js';
import { passedSince } from './evidence.js';
import { forbidden, isTestCommand, risks } from '../shared/commands.js';

const WIN = process.platform === 'win32';
const MAX_TRIES = 2; // 그 AI 에게 풀게 하는 횟수. 넘으면 합치지 않은 채 위로 올린다
const TAIL = 3000;
const BUSY = ['EPERM', 'EBUSY', 'EACCES'];
const few = (list, size = 5) => `${list.slice(0, size).join(', ')}${list.length > size ? ` 밖 ${list.length - size}개` : ''}`;
const same = (a, b) => (a === null || b === null ? a === b : a.equals(b));
const isFolder = (file) => Boolean(fs.statSync(file, { throwIfNoEntry: false })?.isDirectory());
const readNow = (file) => { try { return fs.readFileSync(file); } catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null; throw error; } };
const patchMerge = (hub, id, patch, more = {}) => hub.store.update('copies', id, { merge: { ...hub.store.get('copies', id).merge, ...patch }, ...more });

// ── 프로젝트마다 한 번에 하나 ── 앞의 것이 확인까지 마치고 들어간 뒤에 다음 것이 견줘야, 서로를 헛돌게 하지 않는다
const lines = new WeakMap();
function inLine(hub, projectId, work) {
  const mine = lines.get(hub) ?? lines.set(hub, new Map()).get(hub);
  const job = (mine.get(projectId) ?? Promise.resolve()).then(work);
  mine.set(projectId, job.catch(() => {}));
  return job;
}

// ── 시작 ── 합칠 것이면 true. 보고는 합친 뒤에 나간다(reporting.js)
export function beginLanding(hub, run, assignment) {
  const copy = copyOf(hub, assignment);
  if (!copy || assignment.role !== 'lead' || run.report.result === 'blocked') return false;
  hub.store.update('copies', copy.id, { stage: 'merging', merge: { ...copy.merge, runId: run.id, round: 0, checked: false }, why: null, try_at: null });
  move(hub, assignment.id, 'queued', { nudges: 0 });
  return true;
}

// 합치는 중인 배정이면 기다리는 까닭 { hold, hold_ref }. 쉬고 있으면 다시 돌린다(schedule.js)
export function landingHold(hub, assignment) {
  const copy = assignment.role === 'lead' ? copyOf(hub, assignment) : null;
  if (copy?.stage !== 'merging') return null;
  // 멈춘 작업자의 실행이나 띄워 둔 명령이 아직 사본을 고칠 수 있으면 꺼진 뒤에 합친다
  if (hub.store.one("SELECT 1 AS x FROM assignments a WHERE a.copy_id = ? AND (a.id IN (SELECT assignment_id FROM runs WHERE status IN ('starting', 'running')) OR a.id IN (SELECT value FROM json_each(?)))", copy.id, JSON.stringify(sweepingIds(hub)))) return { hold: 'merge' };
  const by = copy.merge.wait && holderOf(hub, copy.project_id, copy.merge.wait);
  if (by) return { hold: 'landing', hold_ref: by };
  if (copy.try_at === null || copy.try_at <= hub.now()) hub.store.after(() => inBack(hub, copy.id, copy.project_id, 'merge', () => inLine(hub, copy.project_id, () => work(hub, copy.id))));
  return { hold: 'merge' };
}

// 합치는 사이 멈추거나 다시 실행한 배정은 합치지 않는다. 원본에 쓰다 만 것이 있으면 먼저 돌려놓는다. 한 바퀴마다, 배정을 시작하기 전에 부른다(hub.js)
export function sweepLandings(hub) {
  for (const row of hub.store.all("SELECT c.* FROM copies c JOIN assignments a ON a.id = c.assignment_id WHERE c.stage = 'merging' AND a.status <> 'queued'")) {
    if (row.merge.items && (row.try_at > hub.now() || !putAll(hub, row, 'before'))) continue;
    hub.store.update('copies', row.id, { stage: 'ready', merge: rest(row.merge), why: null, try_at: null });
    hub.store.after(() => hub.runner.stopChecks?.(`copy-${row.id}-`));
  }
}
// 다음에 합칠 때도 필요한 것만 남긴다: 풀지 않은 겹침, 양쪽이 함께 고친 파일, 새 내용을 받아 확인이 필요하다는 것(workcopies.js 의 markReceived)
const rest = ({ clashes, own, synced, since, receiving }) => ({ ...(clashes && { clashes }), ...(own && { own }), ...(synced && { synced, since }), ...(receiving && { receiving }) });

// 켜질 때, 쓰다 만 것을 실행을 잇기 전에 끝낸다
export function resumeLandings(hub) {
  for (const row of hub.store.all("SELECT c.* FROM copies c JOIN assignments a ON a.id = c.assignment_id WHERE c.stage = 'merging' AND a.status = 'queued'")) if (row.merge.items) finishWriting(hub, row.id);
}

// ── 한 번 합치기 ──
async function work(hub, id) {
  const { copying } = hub;
  const row = hub.store.get('copies', id);
  const lead = () => hub.store.get('assignments', row.assignment_id);
  const isOn = () => !hub.closed && !hub.paused && hub.store.get('copies', id).stage === 'merging' && lead().status === 'queued' && !hub.store.get('projects', row.project_id).removed_at;
  if (!isOn()) return;
  const later = (why) => { hub.store.update('copies', id, { why, try_at: hub.now() + SOON_MS }); hub.touch(lead().issue_id); };
  if (row.merge.items) { finishWriting(hub, id); return; }
  // 그 사이 새로 온 말이 있으면 그것부터 한다. 끝나면 다시 보고받는다
  if (hasUrgent(pending(hub, row.assignment_id))) { hub.store.update('copies', id, { stage: 'ready', merge: rest(row.merge) }); return; }
  const copy = copying.open(row);
  if (!copy) { giveUp(hub, id, { why: '사본 폴더가 없어졌거나 온전하지 않음' }); return; }
  try {
    if (row.merge.receiving) {
      // 새 내용을 쓰다 꺼져 무엇이 겹쳤는지 적지 못했다. 사본에 남은 표시로 찾는다
      await copying.settle(copy);
      const lost = await strayClashes(copying, copy);
      if (!isOn()) return;
      patchMerge(hub, id, { clashes: [...row.merge.clashes ?? [], ...lost], receiving: null });
      keepClashed(hub, id, lost);
    }
    const left = copying.unresolved(copy, hub.store.get('copies', id).merge.clashes ?? []);
    if (left.length) { sendBack(hub, id, { what: 'marks', clashes: left }); return; }
    // 쓰기 바로 전에 부른다. 그 사이 멈췄거나 꺼졌으면 사본에도 쓰지 않는다
    const keep = (list) => { if (!isOn()) throw new Error('합치기를 멈춤'); markReceived(hub, id); if (list.length) keepOwn(hub, id, list); };
    for (let moved = false, dirty = false; ;) {
      const found = await copying.sync(copy, { keep });
      if (hub.closed) return;
      if (found.moved) { patchMerge(hub, id, { clashes: found.clashes.length ? found.clashes : null, receiving: null }); keepClashed(hub, id, found.clashes); } // 멈췄어도 겹친 것은 적어 둔다
      if (!isOn()) return;
      if (found.unread.length) { later(`다른 프로그램이 쥐고 있어 읽지 못한 원본 파일이 있음: ${few(found.unread)}`); return; }
      if (found.clashes.length) { sendBack(hub, id, { what: 'clash', clashes: found.clashes }); return; }
      const { merge } = hub.store.get('copies', id);
      const due = merge.synced && !merge.checked;
      // 고친 것이 없으면 원본에 넣을 것도 없어 확인하지 않는다
      if (due && (dirty || (await copying.changes(copy)).files.length)) {
        if (!isOn()) return;
        const failed = await runChecks(hub, id, copy);
        if (!isOn()) return;
        if (failed) { sendBack(hub, id, { what: 'checks', ...failed }); return; }
        patchMerge(hub, id, { checked: true });
        continue; // 확인하는 동안 원본이 또 바뀌었을 수 있다
      }
      const plan = await copying.landing(copy);
      if (plan.unread.length || plan.links.length) { sendBack(hub, id, { what: 'unfit', files: [...plan.unread, ...plan.links] }); return; }
      if (due && (plan.items.length || plan.renames.length)) { dirty = true; continue; } // 이름의 대소문자만 바꾼 것은 위에서 보이지 않는다
      await whenMade(hub, row.project_id);
      if (!isOn()) return;
      const result = land(hub, id, plan);
      if (result.moved) {
        // 견줄 때는 같았는데 파일이 다르다. git 이 무시하는 파일이라 견줄 때 보이지 않는 것이다
        if (moved && !found.moved) { sendBack(hub, id, { what: 'hidden', files: [result.moved] }); return; }
        moved = true;
        continue;
      }
      if (result.done) { await copying.moveStart(copy, plan.tree); await measure(hub, id); }
      return;
    }
  } catch (error) {
    if (!isOn()) return;
    console.error(`사본 #${id} 을 합치지 못함`, error);
    later(`합치다 오류가 남 · 잠시 뒤 다시 함(${String(error.message).slice(0, 200)})`);
  }
}

// 사본에서 바뀐 파일 가운데 겹침 표시가 남은 것과, 옆에 둔 원본 쪽 내용(runner/copying.js 의 MARKS, BESIDE)
async function strayClashes(copying, copy) {
  const why = '원본에서 바뀐 것과 겹침';
  const marked = (name) => { try { return /^(<{7} 원본|>{7} 사본)/m.test(fs.readFileSync(path.join(copy.root, name), 'utf8')); } catch { return false; } };
  return (await copying.changes(copy)).files.filter((item) => item.after).flatMap(({ path: name }) => (name.endsWith('.pgah-source') ? [{ path: name.slice(0, -'.pgah-source'.length), why, how: 'beside', beside: name }]
    : marked(name) ? [{ path: name, why, how: 'marks' }] : []));
}

// 같은 파일을 원본도 고쳤을 때 이 사본이 고친 것만의 앞뒤. 앞의 작업을 되돌릴 때 이 작업도 같은 줄을 고쳤는지 본다(landed.js)
function keepOwn(hub, id, list) {
  const put = (data) => (data === null ? null : hub.blobs.put(data));
  const own = { ...hub.store.get('copies', id).merge.own };
  for (const { path: file, base, theirs } of list) own[file] = [...own[file] ?? [], [put(base), put(theirs)]];
  patchMerge(hub, id, { own });
}
// 겹쳐서 그 AI 가 푸는 파일. 풀고 나면 이 사본이 무엇을 고쳤는지 알 수 없으므로, 겹치기 전까지의 변경 기록을 남긴다
function keepClashed(hub, id, clashes) {
  const row = hub.store.get('copies', id);
  const own = { ...row.merge.own };
  for (const { path: file } of clashes) {
    const pairs = hub.store.all('SELECT before_hash, after_hash FROM copy_changes WHERE copy_id = ? AND lower(path) = ? AND created_at > ? AND lost = 0 ORDER BY id', id, file.toLowerCase(), row.merged_at ?? 0)
      .filter((item) => item.before_hash === null || (hub.blobs.has(item.before_hash) && !hub.blobs.read(item.before_hash).includes('<<<<<<< '))).map((item) => [item.before_hash, item.after_hash]);
    const told = new Set((own[file] ?? []).map(String));
    own[file] = [...own[file] ?? [], ...pairs.filter((pair) => !told.has(String(pair)))];
  }
  patchMerge(hub, id, { own });
}

// ── 확인 명령 다시 돌리기 ── 배정에 적힌 것 모두와, 담당이 통과했다고 보고한 시험.
// 허브가 대신 돌리면 안 되는 명령과 MCP 도구는 그 AI 에게 돌리게 하고, 새 내용을 받은 뒤에 통과한 실행 기록이 있을 때만 지나간다
function commandsOf(hub, lead, run) {
  const own = lead.checks.map((check) => check.command).filter(Boolean);
  const said = (run.report.checks ?? []).filter((check) => check.command && check.level !== '판단' && !check.exitCode && isTestCommand(check.command)).map((check) => check.command);
  return [...new Set([...own, ...said].map((command) => command.trim()))];
}
async function runChecks(hub, id, copy) {
  const { merge, assignment_id: leadId } = hub.store.get('copies', id);
  const [lead, run] = [hub.store.get('assignments', leadId), hub.store.get('runs', merge.runId)];
  const commands = commandsOf(hub, lead, run);
  const byHand = commands.filter((command) => /^mcp__/.test(command) || forbidden(command) || risks(command, copy.root, copy.root, run.provider === 'codex' && WIN ? 'powershell' : 'bash').length);
  const left = byHand.map((command) => ({ command, ...passedSince(hub, leadId, command, merge.since) })).filter((item) => !item.ok);
  if (left.length) return { command: left.map((item) => item.command).join(' / '), unsafe: true, left: left.map(({ command, note }) => ({ command, note })) };
  for (const [index, command] of commands.entries()) {
    if (byHand.includes(command)) continue;
    const { code, output, timedOut } = await hub.runner.check(`copy-${id}-${merge.runId}-${merge.round}-${index}`, { provider: run.provider, command, cwd: copy.root, timeoutMs: hub.config.copyCheckMs });
    if (code === 0 || hub.closed) continue;
    const file = path.join(hub.runner.outputDir(lead.id), `merge-${merge.runId}-${merge.round}-${index}.txt`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, output);
    return { command, code, timedOut, tail: output.trim().slice(-TAIL), file: file.replace(/\\/g, '/') };
  }
  return null;
}

// ── 못 합쳤을 때 ──
function sendBack(hub, id, problem) {
  hub.store.tx(() => {
    const row = hub.store.get('copies', id);
    const clashes = problem.clashes ?? null;
    const tries = row.tries + 1;
    if (tries > MAX_TRIES) { giveUp(hub, id, { why: headOf(problem), clashes }); return; }
    hub.store.update('copies', id, { stage: 'ready', tries, merge: rest({ ...row.merge, clashes }), why: null, try_at: null });
    post(hub, row.assignment_id, 'merge', { ...problem, tries });
    hub.touch(hub.store.get('assignments', row.assignment_id).issue_id);
  });
}

// 합치지 않은 채 보고를 위로 올린다. 사본은 남는다
function giveUp(hub, id, { why, clashes = null, written = null }) {
  hub.store.tx(() => {
    const row = hub.store.get('copies', id);
    const lead = hub.store.get('assignments', row.assignment_id);
    hub.store.update('copies', id, { stage: 'ready', tries: 0, merge: rest({ ...row.merge, clashes: clashes ?? row.merge.clashes }), why: null, try_at: null });
    hub.store.insert('messages', { issue_id: lead.issue_id, sender: 'system', text: `#${lead.id} ${lead.name} 이 고친 것을 프로젝트 폴더에 ${written ? '다 합치지 못하고 멈췄습니다' : '합치지 못했습니다'}. 까닭: ${why}. 고친 내용은 사본에 그대로 남아 있습니다.`, meta: { kind: 'unmerged', assignmentId: lead.id }, created_at: hub.now() });
    finalizeReport(hub, hub.store.get('runs', row.merge.runId), lead, { unmerged: { why, ...(written && { written }) } });
  });
}

const headOf = ({ what, clashes, files, command, code, timedOut, unsafe }) => ({
  clash: () => `그사이 원본에서 바뀐 것과 겹침(${few(clashes.map((item) => item.path))})`,
  marks: () => `겹친 곳을 다 풀지 않음(${few(clashes.map((item) => item.path))})`,
  checks: () => (unsafe ? `원본의 새 내용을 합친 뒤 확인 명령을 다시 돌려야 함(${command})` : `원본의 새 내용을 합친 뒤 확인 명령이 ${timedOut ? '끝나지 않음' : `실패함, 종료 코드 ${code}`}(${command})`),
  unfit: () => `합칠 수 없는 파일이 있음(${few(files)})`,
  hidden: () => `원본에 git 이 무시하는 같은 이름의 파일이 있음(${few(files)})`,
})[what]();

// 그 AI 에게 전하는 글(prompt.js)
export function mergeText(problem) {
  const { what, clashes, command, tail, file, unsafe, tries } = problem;
  const line = ({ path: name, why, how, beside, gone }) => (how === 'marks' ? `- ${name}: ${why}. 파일 안에 <<<<<<< 원본, =======, >>>>>>> 사본 으로 표시해 두었다`
    : `- ${name}: ${why}. ${gone ? `원본에서는 지웠다. 알림 파일 ${beside}` : `원본 쪽 내용은 ${beside}`}`);
  const left = [clashes?.some((item) => item.how === 'marks') && '표시', clashes?.some((item) => item.how !== 'marks') && '옆에 둔 파일'].filter(Boolean).join('와 ');
  const solve = `두 쪽이 하려던 것을 모두 살려 맞춘다. 어느 쪽도 까닭 없이 버리지 않는다. 맞춘 뒤 위의 ${left}${left.endsWith('시') ? '를' : '을'} 모두 지운다. 남아 있으면 합쳐지지 않는다.`;
  const body = {
    clash: () => `원본의 새 내용을 이 사본에 받았는데 아래는 네가 고친 것과 겹친다.\n${clashes.map(line).join('\n')}\n${solve}`,
    marks: () => `앞서 알린 겹침이 아직 풀리지 않았다.\n${clashes.map(line).join('\n')}\n${solve}`,
    checks: () => (unsafe ? `원본의 새 내용을 이 사본에 받았다. 아래 확인 명령은 허브가 대신 돌리지 않으니 여기서 하나씩 적힌 그대로 돌린다. 새 내용을 받은 뒤에 통과한 실행 기록이 있어야 합쳐진다.\n${problem.left.map((item) => `- ${item.command} (받은 뒤의 기록: ${item.note})`).join('\n')}`
      : `원본의 새 내용을 이 사본에 받은 뒤 확인 명령을 다시 돌렸더니 통과하지 못했다: ${command}\n출력의 끝(전체는 ${file}):\n${tail}\n새로 받은 내용과 함께 통과하게 고친다. 다시 보고하면 허브가 또 돌리고, 통과하기 전에는 합쳐지지 않는다.`),
    unfit: () => '읽을 수 없는 파일이나 링크는 허브가 합치지 못한다. 네가 만들거나 바꾼 것이면 되돌리거나 보통 파일로 바꾸고, 꼭 필요하면 보고에 적는다.',
    hidden: () => '같은 이름의 파일이 원본에 이미 있는데 저장소가 무시해 사본에는 담기지 않은 것이다. 덮어쓰지 않게 멈췄다. 그 파일을 만들지 않거나 다른 이름을 쓰고, 꼭 필요하면 보고에 적는다.',
  }[what]();
  return `[원본에 합치지 못함 ${tries}/${MAX_TRIES}]\n${headOf(problem)}. 원본에는 아무것도 쓰지 않았고 네가 고친 것은 이 사본에 그대로 있다. 앞서 낸 보고는 아직 나가지 않았다.\n${body}\n끝나면 확인 명령을 다시 돌리고 report 를 다시 부른다. 그러면 허브가 다시 합친다.`;
}

// ── 원본에 쓰기 ── 여기부터는 기다리지 않고 한 번에 한다. 허브의 다른 일이 사이에 끼지 않는다

// 지금 원본에서 이 파일을 쥐고 있는 배정. 스위치를 켜고 끄는 사이에만 있다
function holderOf(hub, projectId, files) {
  sweepDocs(hub); // 끝났다는 말 없이 남은 문서의 자리부터 놓는다
  const seat = heldIn(hub, projectId).find((item) => !docOf(item.path) && overlaps([item.path], files));
  return seat?.assignment_id ?? files.filter(docOf).map((file) => docHolder(hub, projectId, file)).find(Boolean) ?? null;
}

// → { done } | { moved: 원본에서 또 바뀐 파일 } | {}(기다렸다 다시)
function land(hub, id, plan) {
  const row = hub.store.get('copies', id);
  const { path: root } = hub.store.get('projects', row.project_id);
  const wait = plan.items.map((item) => item.path);
  if (hub.store.tx(() => holderOf(hub, row.project_id, wait))) { patchMerge(hub, id, { wait }); return {}; } // 놓으면 다시 한다(landingHold)
  const key = (name) => (WIN ? name.toLowerCase() : name);
  // 이름의 대소문자만 바꾼 것. 윈도우에서는 새 이름으로도 옛 파일이 보인다
  const old = new Map(WIN ? plan.items.filter((item) => item.after === null).map((item) => [key(item.path), item]) : []);
  for (const item of plan.items) {
    const twin = item.before === null ? old.get(key(item.path)) : null;
    if (!same(readNow(path.join(root, item.path)), twin ? twin.before : item.before)) return { moved: item.path };
  }
  const put = (data) => (data === null ? null : hub.blobs.put(data));
  const items = plan.items.map(({ path: file, before, after, exec }) => ({ path: file, before: put(before), after: put(after), ...(exec !== undefined && { exec }), ...(before === null && old.has(key(file)) && { twin: old.get(key(file)).path }) }));
  patchMerge(hub, id, { items, renames: plan.renames, tree: plan.tree, outside: plan.outside, wait: null }, { why: null });
  return finishWriting(hub, id);
}

// 도중에 꺼지면 파일이 앞부분만 쓰이거나 0 으로 채워진 채 남을 수 있다. 남이 고친 것이 아니다
const isTorn = (now, wanted) => now !== null && wanted !== null && ((now.length < wanted.length && wanted.subarray(0, now.length).equals(now)) || now.every((byte) => byte === 0));

function putOne(root, item, data, folder) {
  const file = path.join(root, item.path);
  if (data !== null) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    if (!WIN && item.exec !== undefined) fs.chmodSync(file, item.exec ? 0o755 : 0o644);
    return;
  }
  fs.rmSync(file, { force: true });
  // 사본에서 비어 없어진 폴더는 원본에서도 없앤다
  for (let up = path.posix.dirname(item.path); up !== '.' && folder && !fs.existsSync(path.join(folder, up)); up = path.posix.dirname(up)) { try { fs.rmdirSync(path.join(root, up)); } catch { break; } }
}

// 적어 둔 것을 모두 after(합치기) 또는 before(돌려놓기)로 만든다. 다 됐으면 true. 막히면 까닭을 적고 false
function putAll(hub, row, side) {
  const { path: root } = hub.store.get('projects', row.project_id);
  const other = side === 'after' ? 'before' : 'after';
  const read = (hash) => (hash === null ? null : hub.blobs.read(hash));
  // 지우기가 먼저다. 지운 파일의 이름으로 폴더가 생기거나, 대소문자만 다른 이름이 되기도 한다
  const items = row.merge.items.toSorted((a, b) => (a[side] === null ? 0 : 1) - (b[side] === null ? 0 : 1));
  const done = [];
  for (const item of items) {
    try {
      const [now, wanted] = [readNow(path.join(root, item.path)), read(item[side])];
      if (same(now, wanted) && !(item.exec !== undefined && !WIN)) continue;
      done.push(item);
      putOne(root, item, wanted, side === 'after' ? row.root : null);
    } catch (error) {
      // 하나라도 막히면 이번에 쓴 것을 모두 돌려놓는다. 그것도 막히면 적어 둔 것을 남겨 다음에 잇는다
      const back = done.toReversed().map((prev) => { try { putOne(root, prev, read(prev[other]), null); return true; } catch { return false; } }).every(Boolean);
      const why = `${item.path} 를 ${BUSY.includes(error.code) ? '다른 프로그램이 쥐고 있거나 쓸 수 없게 되어 있어' : `쓰지 못해(${error.code ?? error.message})`} 기다리는 중 · 풀리면 저절로 합침`;
      patchMerge(hub, row.id, back && side === 'after' ? { items: null, tree: null } : {}, { why, try_at: hub.now() + SOON_MS });
      hub.touch(hub.store.get('assignments', row.assignment_id).issue_id);
      return false;
    }
  }
  return true;
}

// 이름의 대소문자만 바꾼 것. 내용은 그대로라 못 바꿔도 잃는 것이 없어, 합치기를 멈추지 않고 알리기만 한다
function recase(root, { from, to }) {
  const [dir, old, name] = [path.join(root, path.posix.dirname(from)), path.posix.basename(from), path.posix.basename(to)];
  try { const names = fs.readdirSync(dir); if (!names.includes(name) && names.includes(old)) fs.renameSync(path.join(dir, old), path.join(dir, name)); return true; } catch { return false; }
}

function finishWriting(hub, id) {
  const row = hub.store.get('copies', id);
  const { path: root } = hub.store.get('projects', row.project_id);
  const { items } = row.merge;
  const read = (hash) => (hash === null ? null : hub.blobs.read(hash));
  const stateOf = (item) => {
    const now = readNow(path.join(root, item.path));
    const [before, after] = [read(item.twin ? items.find((other) => other.path === item.twin).before : item.before), read(item.after)];
    if (same(now, after)) return 'after';
    // 지울 이름에 대소문자만 다른 새 파일이 이미 있다
    if (after === null && items.some((other) => other.twin === item.path && same(now, read(other.after)))) return 'after';
    return same(now, before) || isTorn(now, after) || isTorn(now, before) ? 'before' : 'other';
  };
  // 원본에 이미 똑같이 있어 넣을 것이 없는 파일. 그래도 이 배정이 고쳤다는 것은 적는다
  const alikeOf = (file) => {
    const now = readNow(path.join(root, file));
    const hash = now === null ? null : hub.blobs.put(now);
    return { path: file, before: hash, after: hash };
  };
  let states;
  let alike;
  try {
    states = items.map(stateOf);
    alike = Object.keys(row.merge.own ?? {}).filter((file) => !items.some((item) => item.path === file) && !isFolder(path.join(root, file))).map(alikeOf);
  } catch (error) { hub.store.update('copies', id, { why: `원본의 파일을 읽지 못함(${error.code ?? error.message}) · 풀리면 저절로 합침`, try_at: hub.now() + SOON_MS }); return {}; }
  const foreign = items.filter((_, index) => states[index] === 'other').map((item) => item.path);
  if (foreign.length) {
    const written = items.filter((_, index) => states[index] === 'after');
    hub.store.tx(() => {
      recordLanded(hub, row, written);
      patchMerge(hub, id, { items: null, tree: null });
      giveUp(hub, id, { why: `합치는 도중 허브가 꺼졌고, 그사이 다른 곳에서 바뀐 파일이 있어 멈춤(${few(foreign)})${written.length ? `. 이미 들어간 파일: ${few(written.map((item) => item.path), 20)}` : ''}`, written: written.map((item) => item.path) });
    });
    return {};
  }
  if (!putAll(hub, row, 'after')) return {};
  const unnamed = (row.merge.renames ?? []).filter((item) => !recase(root, item)).map((item) => item.to);
  hub.store.tx(() => {
    recordLanded(hub, row, [...items, ...alike]);
    const { runId, synced, checked, outside } = row.merge;
    const lead = hub.store.get('assignments', row.assignment_id);
    const run = hub.store.get('runs', runId);
    hub.store.update('copies', id, { stage: 'merged', tries: 0, merge: null, merged_at: hub.now(), why: null, try_at: null });
    if (hasUrgent(pending(hub, lead.id))) return; // 그 사이 새 말이 왔다. 이어서 하고 다시 보고받는다
    finalizeReport(hub, run, lead, { merged: { again: synced && checked ? commandsOf(hub, lead, run) : null, ...(outside?.length && { outside }), ...(unnamed.length && { unnamed }) } });
  });
  return { done: true };
}

// ── 변경 기록 ── 원본의 직전 내용에서 합친 내용으로. 한 배정만 고친 파일은 그 배정에, 여럿이 함께 고친 파일은 위의 담당에 적는다
function recordLanded(hub, row, items) {
  const lead = hub.store.get('assignments', row.assignment_id);
  const now = hub.now();
  for (const item of items) {
    const touched = hub.store.all('SELECT assignment_id, run_id FROM copy_changes WHERE copy_id = ? AND lower(path) = ? AND created_at > ? ORDER BY id', row.id, item.path.toLowerCase(), row.merged_at ?? 0);
    const free = (runId) => !hub.store.one('SELECT 1 AS x FROM snapshots WHERE run_id = ? AND path = ?', runId, item.path);
    const [one] = new Set(touched.map((change) => change.assignment_id)).size === 1 && free(touched.at(-1).run_id) ? [touched.at(-1)] : [{ assignment_id: lead.id, run_id: row.merge.runId }];
    // 설명 문서는 원본에서 일하는 배정과 번갈아 고칠 수 있어, 그쪽과 같은 조각 기록에 넣는다
    if (docOf(item.path)) { landDoc(hub, hub.store.get('runs', one.run_id), row.project_id, item.path, { ...item, own: row.merge.own?.[item.path] ?? null, copy: row.id }); continue; }
    const own = row.merge.own?.[item.path] ?? null;
    const isAlike = item.before === item.after;
    if (isAlike && !own) continue;
    const { paths } = hub.store.get('assignments', one.assignment_id);
    hub.store.insert('snapshots', { issue_id: lead.issue_id, ...one, path: item.path, before_hash: item.before, after_hash: item.after, outside: !covers(paths, item.path), copy_id: row.id, own, created_at: isAlike ? row.created_at : now }); // 넣은 것이 없으면 지금 원본에 쓴 것으로 세지 않는다(works.js 의 lastPut)
  }
}

// 사본에 남아 있고 원본에는 들어가지 않은 파일(멈춘 배정을 알릴 때)
export const heldBack = (hub, assignment) => {
  const copy = copyOf(hub, assignment);
  return copy && copy.stage !== 'removed' ? [...new Set(hub.store.all('SELECT path FROM copy_changes WHERE assignment_id = ? AND created_at > ?', assignment.id, copy.merged_at ?? 0).map((item) => item.path))] : [];
};
