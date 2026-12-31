// 오너가 보는 프로젝트 현황. 상태는 화면 왼쪽 목록과 같은 계산(todo.js, view.js)에서 가져와 글로 옮기기만 한다. 읽기만 하고 아무것도 바꾸지 않는다.
import { RuleError, descendantsOf, isActive, labelsOf, rootOf } from './states.js';
import { issueState } from './todo.js';
import { statusView } from './view.js';
import { waitReason } from './schedule.js';
import { lastReport } from './evidence.js';
import { STAYED, leftOf } from './issues.js';
import { CLOUD_LABEL } from './cloud.js';

const MAX_ISSUES = 30;    // 자세히 적는 문제
const MAX_NUMBERS = 60;   // 넘친 문제 가운데 번호와 상태만이라도 적는 것
const MAX_LINES = 40;     // 한눈에 볼 때 적는 배정의 합
const MAX_PER_ISSUE = 6;
const MAX_JOBS = 25;      // 문제 하나를 볼 때 적는 배정
const MAX_NOTICE = 4;     // 깨어날 때 짚어 주는 문제

// 남의 글이 허브의 표시([승인됨] 등)처럼 줄 앞에 서지 않게 모두 한 줄로 편다
const cut = (text, size) => { const flat = String(text ?? '').replace(/\s+/g, ' ').trim(); return flat.length > size ? `${flat.slice(0, size)}…` : flat; };
const join = (parts, by = ' · ') => parts.filter(Boolean).join(by);
const two = (value) => String(value).padStart(2, '0');

function ago(ms) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}시간 전` : `${Math.floor(minutes / 1440)}일 전`;
}
function when(hub, at) {
  const date = new Date(at);
  return `${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}(${ago(hub.now() - at)})`;
}

const isLive = (hub, id) => Boolean(hub.store.one("SELECT id FROM runs WHERE assignment_id = ? AND status IN ('starting', 'running') LIMIT 1", id));
// 승인 단추를 누른 기록은 말로 치지 않는다
const lastWord = (hub, id) => hub.store.one(`SELECT * FROM messages WHERE issue_id = ? AND sender = 'user' AND json_extract(meta_json, '$.approvalId') IS NULL AND ${STAYED} ORDER BY id DESC LIMIT 1`, id);

function rowOf(hub, issue) {
  const state = issueState(hub, issue);
  // 살아 있는 배정과, 멈췄지만 프로세스가 아직 끝나지 않은 배정. 헛도는 것, 도는 것, 기다리는 것 순서다
  const live = state.all.filter((item) => isActive(item) || isLive(hub, item.id)).map((item) => ({ item, now: statusView(hub, item) }));
  const order = ({ item, now }) => (now.stall ? 0 : item.status === 'running' ? 1 : 2);
  return { issue, ...state, live: live.sort((a, b) => order(a) - order(b) || a.item.id - b.item.id), report: lastReport(hub, state.root.id), word: lastWord(hub, issue.id) };
}
// 수만 셀 때. 오너가 깨어날 때마다 열린 문제를 모두 계산하므로(briefText) 쓰지 않는 것은 찾지 않는다
function countRowOf(hub, issue) {
  const state = issueState(hub, issue);
  const stalled = state.todos.filter((item) => item.kind === 'stall').map((item) => item.assignmentId);
  return { issue, ...state, live: state.all.filter(isActive).map((item) => ({ item, now: { stall: stalled.includes(item.id) } })) };
}

// 화면 왼쪽 목록과 같은 차례: 최근에 바뀐 것부터, 보류한 것은 맨 뒤
function openRows(hub, projectId, toRow = rowOf) {
  const rows = hub.store.all("SELECT * FROM issues WHERE project_id = ? AND status = 'open' ORDER BY updated_at DESC, id DESC", projectId).map((issue) => toRow(hub, issue));
  return [...rows.filter((row) => !row.issue.held_at), ...rows.filter((row) => row.issue.held_at)];
}

// 완료대기가 아닌 까닭. 화면의 까닭(why)을 앞에 두고, 화면에는 없는 '돌고 있는 것' 을 덧붙인다
function whyNot({ issue, mark, todos, why, root, live, cloud }) {
  if (cloud) return why;
  if (issue.status !== 'open' || mark === 'review') return null;
  const isStop = mark === 'stop'; // 중단한 문제의 까닭에는 남은 할 일이 들어 있지 않다
  const left = why && !isStop ? '' : [...new Set(todos.filter((item) => item.kind !== 'done').map((item) => item.label))].join(' · ');
  const below = live.filter(({ item }) => item.id !== root.id && isActive(item)).length;
  return join([isStop && '사용자가 중단함', why, left && `${left} 남음`, below && `끝나지 않은 배정 ${below}개`, root.status === 'running' && '오너가 일하는 중',
    root.status === 'reported' && !live.length && '결과는 이미 보고함, 이것만 정하면 완료대기']) || '오너가 다시 깨어나기를 기다림';
}

// 보고한 뒤 다시 열렸는지. 사용자가 새로 말해서인지, 다른 까닭인지 나눈다
function reopened({ issue, root, report, word }) {
  if (issue.status !== 'open' || !report || root.status === 'reported') return null;
  return word?.created_at > report.created_at ? '보고한 뒤 사용자의 말로 다시 열림' : '보고한 뒤 다시 움직임';
}

const headLine = (hub, row, me) => join([`#${row.issue.id} ${cut(row.issue.title, 60)}${row.issue.id === me ? ' (이 문제)' : ''}`, row.progress, row.cloud && '클로드 코드 웹에서 도는 일', row.issue.held_at && '보류']);
const webLine = ({ state, branch, url }) => `  웹의 상태: ${join([CLOUD_LABEL[state], state !== 'failed' && `결과 브랜치 ${branch}`, url])}. 이 PC 에는 배정이 없고, 멈추거나 고치는 것은 사용자가 웹에서 직접 한다`;
const factLines = (hub, row) => {
  const why = forOwner(whyNot(row));
  return [row.cloud && webLine(row.cloud), why &&`  걸린 까닭: ${cut(why, 220)}`,
    `  ${join([`마지막 결과 보고 ${row.report ? when(hub, row.report.created_at) : '없음'}`, row.word && `마지막 사용자 말 ${when(hub, row.word.created_at)}`, reopened(row)])}`].filter(Boolean);
};

// 화면의 글에서 '내' 는 사용자다. 오너가 읽으면 자기로 알아들으므로 바꾼다
const forOwner = (text) => text?.replace(/내 답(을 기다)/g, '사용자의 답$1');

// 배정 한 줄. 기다리는 배정은 무엇이 막는지와 그 번호까지 적는다
function jobLine(hub, { item, now }, names, more = []) {
  const wait = waitReason(hub, item);
  const line = !isActive(item) && isLive(hub, item.id) ? '멈추는 중, 프로세스가 끝나기를 기다림' : wait?.why ?? ((isActive(item) && item.status !== 'waiting_children') || item.status === 'failed' ? now.line : null);
  return `  - ${join([`배정 #${item.id} ${names.get(item.id)}`, now.statusLabel, line !== now.statusLabel && cut(forOwner(line), 140),wait?.by && `막는 배정 #${wait.by}`, wait?.needsMe && (item.hold === 'restart' ? '사용자가 재시작해야 풀림' : '사용자가 답해야 풀림'),
    now.since ? `시작 ${when(hub, now.since)}` : `맡긴 때 ${when(hub, item.created_at)}`, now.stall && `헛도는 것 같음: ${cut(now.stall, 120)}`, ...more])}`;
}

// 상태마다 몇 개인지. 완료대기는 없어도 0 으로 적는다
function countText(rows) {
  const review = rows.filter((row) => row.mark === 'review');
  const others = Map.groupBy(rows.filter((row) => row.mark !== 'review'), (row) => row.progress);
  const held = rows.filter((row) => row.issue.held_at).length;
  const web = rows.filter((row) => row.cloud).length;
  return join([`완료대기 ${review.length}`, ...[...others].sort((a, b) => b[1].length - a[1].length).map(([progress, items]) => `${progress} ${items.length}`), held && `이 가운데 보류 ${held}`, web && `이 가운데 클로드 코드 웹 ${web}`]);
}
function sessionText(rows) {
  const live = rows.flatMap((row) => row.live);
  const running = live.filter(({ item }) => item.status === 'running');
  const stalled = running.filter(({ now }) => now.stall).length;
  return `돌고 있는 세션 ${running.length}개${stalled ? `(헛도는 것 같음 ${stalled}개)` : ''} · 기다리는 배정 ${live.filter(({ item }) => isActive(item)).length - running.length}개`;
}

// ── 한눈에 ── 이 프로젝트의 진행 중 문제 전부와 살아 있는 배정
export function projectText(hub, project, me) {
  const rows = openRows(hub, project.id);
  const [shown, rest] = [rows.slice(0, MAX_ISSUES), rows.slice(MAX_ISSUES)];
  let room = MAX_LINES;
  const body = shown.flatMap((row) => {
    const names = labelsOf(hub, row.issue.id);
    const seen = row.live.slice(0, Math.min(MAX_PER_ISSUE, room));
    room -= seen.length;
    const hidden = row.live.slice(seen.length);
    return [headLine(hub, row, me), ...factLines(hub, row), ...seen.map((entry) => jobLine(hub, entry, names)),
      hidden.length && `  - 줄임: 배정 ${hidden.length}개 더 있음(${hidden.slice(0, 8).map(({ item }) => `#${item.id}`).join(', ')}${hidden.length > 8 ? ' …' : ''})`].filter(Boolean);
  });
  const numbers = rest.slice(0, MAX_NUMBERS).map((row) => `#${row.issue.id} ${row.progress}${row.issue.held_at ? '(보류)' : ''}`).join(', ');
  return [`[프로젝트 현황 · ${cut(project.name, 60)}]`, `진행 중 문제 ${rows.length}개: ${countText(rows)}`, sessionText(rows), '', ...body,
    rest.length && `줄임: 문제 ${rest.length}개는 번호와 상태만 적음: ${numbers}${rest.length > MAX_NUMBERS ? ` 밖 ${rest.length - MAX_NUMBERS}개` : ''}`,
    '', '한 문제를 자세히 보려면 issue 에 문제 번호를 적는다.'].filter((line) => line !== 0 && line !== false).join('\n');
}

// ── 문제 하나 ── 다른 프로젝트의 번호는 있는지조차 알리지 않는다
export function issueText(hub, project, id, me) {
  const issue = hub.store.get('issues', id);
  if (issue?.project_id !== project.id) {
    const job = hub.store.get('assignments', id);
    const home = job && hub.store.get('issues', job.issue_id);
    throw new RuleError(`이 프로젝트에 없는 문제 번호입니다: #${id}${home?.project_id === project.id ? `. 배정 번호라면 문제 #${home.id} 를 보세요` : ''}`);
  }
  if (issue.status === 'merged') throw new RuleError(`#${id} 은 #${issue.merged_into} 로 합쳐졌습니다. 그 번호로 보세요`);
  const row = rowOf(hub, issue);
  const names = labelsOf(hub, id);
  const live = new Set(row.live.map(({ item }) => item.id));
  // 끝나지 않은 것, 실패한 것, 최근에 끝난 것 순서
  const ended = descendantsOf(hub, rootOf(hub, id).id).filter((item) => !live.has(item.id)).sort((a, b) => (b.status === 'failed') - (a.status === 'failed') || b.id - a.id);
  const jobs = [...row.live, ...ended.map((item) => ({ item, now: statusView(hub, item) }))];
  const detail = ({ item }) => [item.send_backs > 0 && `되돌려 보냄 ${item.send_backs}번`, item.parent_id && item.role !== 'verifier' && `목표: ${cut(item.goal, 160)}`,
    item.parent_id && (item.read_only ? '읽기만 함' : item.paths.length > 0 && `맡은 곳 ${cut(item.paths.join(', '), 160)}`)];
  const todos = row.todos.filter((item) => item.kind !== 'done');
  return [`[문제 현황] ${headLine(hub, row, me)}`, ...factLines(hub, row), issue.level && `  단계: ${issue.level}`,
    `  처음 요청: ${cut(issue.request, 300)}`, row.word && `  마지막 사용자 말: ${cut(leftOf(row.word), 300)}`, row.report && `  마지막 결과 보고: ${cut(row.report.summary, 400)}`,
    ...todos.slice(0, 10).map((item) => `  사용자가 정할 것: ${item.label} · ${cut(item.text, 200)}`), todos.length > 10 && `  줄임: 정할 것 ${todos.length - 10}개 더 있음`,
    ...jobs.slice(0, MAX_JOBS).map((entry) => jobLine(hub, entry, names, detail(entry))),
    jobs.length > MAX_JOBS && `  - 줄임: 배정 ${jobs.length - MAX_JOBS}개 더 있음`].filter(Boolean).join('\n');
}

// ── 깨어날 때 ── 이 문제 말고 다른 문제가 어떤지 몇 줄로. 사용자가 정해야 하거나 헛도는 문제만 짚는다
export function briefText(hub, projectId, me) {
  const rows = openRows(hub, projectId, countRowOf).filter((row) => row.issue.id !== me);
  if (!rows.length) return '[프로젝트 현황]\n이 문제 말고 진행 중인 문제가 없다';
  const notice = rows.filter((row) => !row.issue.held_at && ['fail', 'ask'].includes(row.mark)).sort((a, b) => (b.mark === 'fail') - (a.mark === 'fail'));
  return ['[프로젝트 현황]', `이 문제 말고 진행 중 문제 ${rows.length}개: ${countText(rows)}. ${sessionText(rows)}`,
    notice.length && `사용자가 볼 것이 있는 문제: ${notice.slice(0, MAX_NOTICE).map((row) => `#${row.issue.id} ${cut(row.issue.title, 30)}(${cut(row.why, 60)})`).join(', ')}${notice.length > MAX_NOTICE ? ` 밖 ${notice.length - MAX_NOTICE}개` : ''}`,
    '자세한 것은 project_status 로 본다'].filter(Boolean).join('\n');
}
