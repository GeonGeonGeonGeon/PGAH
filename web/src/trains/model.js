// 서버의 배정들(/api/trains)을 기차로 묶는다. 담당 한 명이 프로젝트마다 기차 한 대이고, 맡은 일과 나눠 맡은 작업자의 일이 칸이다.
import { chargeAt } from '../format.js';

// 한 기차에 이만큼까지 칸과 줄로 보인다. 더 많으면 마지막 자리에 몇 개 더 있는지 적는다
export const MOST = 4;

export function stateOf(row) {
  if (row.status === 'failed') return 'fail';
  if (row.mark === 'ask' || row.status === 'waiting_answer') return 'ask';
  if (row.status === 'running') return 'work';
  if (row.checking) return 'verify';
  if (row.status === 'reported' || row.status === 'accepted') return 'done';
  if (row.status === 'cancelled') return 'cancel';
  if (row.mark === 'lim') return 'lim';
  if (row.status === 'waiting_children') return 'kids';
  return row.needsMe ? 'ask' : 'turn'; // 모델이 없거나 로그인이 풀린 것은 사용자가 풀어 준다
}

// ── 말 ── 대기·계획·작업·검증·완료와 응답대기·완료대기는 사용자가 정한 이름이고, 나머지는 조직도의 말(server/core/states.js, limits.js)과 같다
const WORD = { work: '작업', turn: '대기', kids: '하위 결과 기다림', ask: '응답대기', verify: '검증', done: '완료', fail: '실패', lim: '한도 충전 기다림', cancel: '취소' };
const OVER = ['reported', 'accepted', 'failed', 'cancelled'];
// 상태의 이름. all: 같은 문제의 배정 모두. 문제의 진행 상태(server/core/todo.js)와 어긋나지 않게 한다
function wordOf(row, st, all) {
  const isOwner = row.role === 'owner';
  if (st === 'work' && row.role === 'verifier') return '검증';
  if (st === 'work' && isOwner && all.length === 1) return '계획'; // 아직 아무에게도 맡기지 않았다
  if (st === 'ask' && row.status === 'waiting_answer' && !isOwner && !row.needsMe) return '답변 기다림'; // 내가 아니라 위에 물었다
  if (st === 'done' && (row.needsMe || (isOwner && row.status === 'reported' && all.every((item) => OVER.includes(item.status) && !item.needsMe)))) return '완료대기';
  return st === 'cancel' && row.mark === 'stop' ? '중단' : WORD[st]; // 내가 중단시킨 것만. 다른 까닭으로 그만둔 것은 '취소' 다
}
// 상태의 이름보다 더 정확한 말이 있으면 그것
function labelOf(row, st, word) {
  if (st === 'work' && row.stall) return '헛도는 것 같음';
  if (st === 'ask' && row.hold === 'model') return '모델 없음';
  return row.status === 'waiting_limit' && st !== 'lim' ? row.statusLabel : word; // 인터넷이나 로그인을 기다림
}
function detailOf(row, st) {
  const what = row.role === 'owner' ? row.issueTitle : row.goal ?? row.issueTitle;
  if (st === 'work') return row.stall ?? (row.role === 'owner' ? what : row.line ?? what);
  if (st === 'lim') return row.resetsAt ? `${chargeAt(row.resetsAt)} 에 이어서` : row.line;
  if (st === 'fail' || st === 'turn') return row.line ?? what;
  return what;
}

const URGENT = ['fail', 'ask', 'work', 'done'];
const ORDER = ['ask', 'fail', 'work', 'lim', 'turn', 'kids', 'verify', 'cancel', 'done'];
const rank = (task) => (task.need ? URGENT.indexOf(task.st) - URGENT.length : ORDER.indexOf(task.st));
const byRank = (tasks) => [...tasks].sort((a, b) => rank(a) - rank(b) || b.id - a.id);

// 이름표를 누르면 갈 일: 내가 봐야 하는 것, 일하는 중인 것, 가장 최근 것
export const pick = (tasks) => byRank(tasks.filter((task) => task.need))[0] ?? tasks.findLast((task) => task.st === 'work') ?? tasks.at(-1) ?? null;

function trainOf(row, byId) {
  let top = row;
  while (top.role === 'worker' && byId.has(top.parentId)) top = byId.get(top.parentId);
  const key = top.role === 'owner' || top.role === 'verifier' ? top.role : top.agentId ? `agent${top.agentId}` : `name:${top.agentName}`;
  return { key: `${top.projectId}/${key}`, role: top.role, name: top.agentName ?? top.name };
}

const TINT = ['#e8557a', '#2f9fd8', '#8a63d2', '#e08a1e', '#1fa588', '#c44fb0', '#5f9e2f', '#cf5a34', '#4a7fd6', '#b08a1a', '#b0506a', '#3a8f9c'];

// 이 상태로 센 기차들을 부르는 말. 한 모양에 이름이 여럿이면(중단과 취소 등) 모두 적는다
const wordsOf = (st, trains) => [...new Set(trains.flatMap((train) => train.tasks.filter((task) => task.st === st).map((task) => task.word)))].sort().join('·');
// 상태마다 { st, count: 기차 수, word: 부르는 말, hint: 말마다 나눠 센 수 }
function tallyOf(trains) {
  return ORDER.map((st) => [st, trains.filter((train) => train.main === st)]).filter(([, own]) => own.length).map(([st, own]) => ({
    st, count: own.length, word: wordsOf(st, own), hint: [...Map.groupBy(own, (train) => wordsOf(st, [train]))].sort(([a], [b]) => a.localeCompare(b)).map(([word, list]) => `${word} ${list.length}대`).join(' · '),
  }));
}

// { yards: 일이 있는 프로젝트, resting: 일이 없는 프로젝트, needs: 내가 볼 일, trains: 이름표 → 기차 }
export function modelOf(projects, agents, rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byIssue = Map.groupBy(rows, (row) => row.issueId);
  const found = new Map();
  for (const row of rows) {
    const { key, role, name } = trainOf(row, byId);
    if (!found.has(key)) found.set(key, { key, projectId: row.projectId, role, name, tasks: [] });
    const st = stateOf(row); const word = wordOf(row, st, byIssue.get(row.issueId));
    found.get(key).tasks.push({
      id: row.id, issueId: row.issueId, issue: row.issueTitle, goal: row.goal, st, word, label: labelOf(row, st, word), detail: `${row.heldAt ? '보류 · ' : ''}${row.role === 'worker' ? `${row.name}: ` : ''}${detailOf(row, st) ?? ''}`,
      since: st === 'work' ? row.since : null, need: Boolean(row.needsMe && !row.heldAt),
    });
  }
  const finish = (train) => {
    const { tasks } = train;
    // 줄과 칸의 차례는 번호 순서로 둔다. 급한 순서로 두면 상태가 바뀔 때마다 자리가 바뀌어 누르기 어렵다
    const shown = tasks.length > MOST ? byRank(tasks).slice(0, MOST - 1).sort((a, b) => a.id - b.id) : tasks;
    return { ...train, shown, more: tasks.length - shown.length, main: byRank(tasks)[0]?.st ?? 'idle', work: tasks.some((task) => task.st === 'work'), need: byRank(tasks.filter((task) => task.need))[0]?.st ?? null, go: pick(tasks)?.issueId ?? null };
  };
  const [yards, resting, trains] = [[], [], new Map()];
  projects.forEach((project, index) => {
    const color = TINT[index % TINT.length];
    const crew = agents.filter((agent) => agent.projectId === project.id);
    const own = [...found.values()].filter((train) => train.projectId === project.id);
    if (!own.length) { resting.push({ id: project.id, name: project.name, color, crew: crew.length }); return; }
    const roster = crew.map(({ id, name }) => { const key = `${project.id}/agent${id}`; return found.get(key) ?? { key, projectId: project.id, role: 'lead', name, tasks: [] }; });
    const seatOf = ({ role }) => ({ owner: 0, verifier: 2 })[role] ?? 1; // 가운데는 명단의 담당, 명단에 없는 담당 순서다
    const list = [...roster, ...own.filter((train) => !roster.includes(train))].sort((a, b) => seatOf(a) - seatOf(b)).map(finish);
    for (const train of list) trains.set(train.key, { ...train, project: project.name, color });
    yards.push({ id: project.id, name: project.name, color, crew: crew.length, trains: list, tally: tallyOf(list) });
  });
  const needs = [...trains.values()].flatMap((train) => train.tasks.filter((task) => task.need).map((task) => ({ ...task, key: train.key, name: train.name, project: train.project }))).sort((a, b) => a.id - b.id);
  return { yards, resting, needs, trains };
}
