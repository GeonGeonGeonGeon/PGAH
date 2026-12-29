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

const WORD = { work: '일하는 중', turn: '차례 기다림', kids: '하위 결과 기다림', ask: '답을 기다림', verify: '검증 중', done: '끝남', fail: '실패', lim: '한도 충전 기다림', cancel: '취소', idle: '쉬는 중' };
function labelOf(row, st) {
  if (st === 'work' && row.stall) return '헛도는 것 같음';
  if (st === 'done' && row.needsMe) return '완료 대기';
  if (st === 'ask' && row.hold === 'model') return '모델 없음';
  if (st === 'cancel' && row.mark === 'stop') return '중단'; // 내가 중단시킨 것만. 다른 까닭으로 그만둔 것은 '취소' 다
  // 인터넷이나 로그인을 기다리는 것은 서버의 말이 더 정확하다
  if (row.status === 'waiting_limit' && st !== 'lim') return row.statusLabel;
  return WORD[st];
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

// 이 상태로 센 기차들을 부르는 말. 그만둔 일은 내가 중단시킨 것과 아닌 것을 가리고, 둘 다 있으면 둘 다 적는다
const wordOf = (st, trains) => (st === 'cancel' ? ['중단', WORD.cancel].filter((word) => trains.some((train) => train.tasks.some((task) => task.st === st && task.label === word))).join('·') : WORD[st]);
// 상태마다 { st, count: 기차 수, word: 부르는 말, hint: 말마다 나눠 센 수 }
function tallyOf(trains) {
  return ORDER.map((st) => [st, trains.filter((train) => train.main === st)]).filter(([, own]) => own.length).map(([st, own]) => ({
    st, count: own.length, word: wordOf(st, own), hint: [...Map.groupBy(own, (train) => wordOf(st, [train]))].sort(([a], [b]) => a.localeCompare(b)).map(([word, list]) => `${word} ${list.length}대`).join(' · '),
  }));
}

// { yards: 일이 있는 프로젝트, resting: 일이 없는 프로젝트, needs: 내가 볼 일, trains: 이름표 → 기차 }
export function modelOf(projects, agents, rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const found = new Map();
  for (const row of rows) {
    const { key, role, name } = trainOf(row, byId);
    if (!found.has(key)) found.set(key, { key, projectId: row.projectId, role, name, tasks: [] });
    const st = stateOf(row);
    found.get(key).tasks.push({
      id: row.id, issueId: row.issueId, issue: row.issueTitle, goal: row.goal, st, label: labelOf(row, st), detail: `${row.heldAt ? '보류 · ' : ''}${row.role === 'worker' ? `${row.name}: ` : ''}${detailOf(row, st) ?? ''}`,
      since: st === 'work' ? row.since : null, need: Boolean(row.needsMe && !row.heldAt),
    });
  }
  const finish = (train) => {
    const { tasks } = train;
    const shown = tasks.length > MOST ? byRank(tasks).slice(0, MOST - 1).sort((a, b) => a.id - b.id) : tasks;
    // 줄과 칸의 차례는 번호 순서로 둔다. 급한 순서로 두면 상태가 바뀔 때마다 자리가 바뀌어 누르기 어렵다
    return { ...train, shown, more: tasks.length - shown.length, main: byRank(tasks)[0]?.st ?? 'idle', work: tasks.some((task) => task.st === 'work'), need: byRank(tasks.filter((task) => task.need))[0]?.st ?? null, go: pick(tasks)?.issueId ?? null };
  };
  const [yards, resting, trains] = [[], [], new Map()];
  projects.forEach((project, index) => {
    const color = TINT[index % TINT.length];
    const crew = agents.filter((agent) => agent.projectId === project.id);
    const own = [...found.values()].filter((train) => train.projectId === project.id);
    if (!own.length) { resting.push({ id: project.id, name: project.name, color, crew: crew.length }); return; }
    const roster = crew.map(({ id, name }) => { const key = `${project.id}/agent${id}`; return found.get(key) ?? { key, projectId: project.id, role: 'lead', name, tasks: [] }; });
    const known = new Set(roster.map((train) => train.key));
    const others = own.filter((train) => !known.has(train.key));
    const list = [...others.filter((train) => train.role === 'owner'), ...roster, ...others.filter((train) => !['owner', 'verifier'].includes(train.role)), ...others.filter((train) => train.role === 'verifier')].map(finish);
    for (const train of list) trains.set(train.key, { ...train, project: project.name, color });
    yards.push({ id: project.id, name: project.name, color, crew: crew.length, trains: list, tally: tallyOf(list) });
  });
  const needs = [...trains.values()].flatMap((train) => train.tasks.filter((task) => task.need).map((task) => ({ ...task, key: train.key, name: train.name, project: train.project }))).sort((a, b) => a.id - b.id);
  return { yards, resting, needs, trains };
}
