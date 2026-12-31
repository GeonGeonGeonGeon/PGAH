// 순환선의 묶기(model.js), 자리(rail.js), 움직임(yard.js). 화면 없이 계산만 본다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WAIT } from '../server/core/limits.js';
import { LABEL } from '../server/core/states.js';
import { unitsOf } from '../web/src/trains/look.js';
import { makeLoop } from '../web/src/trains/loop.js';
import { MOST, modelOf, pick, stateOf } from '../web/src/trains/model.js';
import { columnsOf, planOf } from '../web/src/trains/rail.js';
import { Yard } from '../web/src/trains/yard.js';

// 이름칸의 폭을 재는 캔버스의 대역. 한글 한 글자쯤의 폭으로 센다
globalThis.document = { body: {}, createElement: () => ({ getContext: () => ({ measureText: (text) => ({ width: [...text].length * 11 }) }) }) };
globalThis.getComputedStyle = () => ({ fontFamily: 'sans-serif' });

// ── 묶기 ──
const PROJECTS = [{ id: 1, name: '가게' }, { id: 2, name: '창고' }];
const AGENTS = [{ id: 11, projectId: 1, name: '화면' }, { id: 12, projectId: 1, name: '서버' }, { id: 21, projectId: 2, name: '재고' }];
// 서버(core/trains.js)가 주는 배정 하나
const row = (id, values = {}) => ({
  id, issueId: 1, issueTitle: '버튼', heldAt: null, projectId: 1, agentId: null, parentId: null, role: 'owner', agentName: '오너', name: '오너', goal: null,
  status: 'running', statusLabel: '실행 중', mark: 'run', hold: null, line: '파일을 읽음', since: 5, stall: null, resetsAt: null, checking: false, needsMe: false, ...values,
});
const lead = (id, values = {}) => row(id, { parentId: 1, role: 'lead', agentId: 11, agentName: '화면', name: '화면', goal: `목표 ${id}`, ...values });
const worker = (id, parentId, values = {}) => row(id, { parentId, role: 'worker', agentName: '돕는 이', name: '돕는 이', goal: `도움 ${id}`, ...values });
const modelFor = (...rows) => modelOf(PROJECTS, AGENTS, rows);
const one = (values, make = lead) => modelFor(row(1, { status: 'waiting_children' }), make(2, values)).trains.get('1/agent11').tasks[0];

test('묶기: 담당마다 기차 한 대이고, 작업자의 일은 맡긴 담당의 칸이 된다', () => {
  const model = modelFor(row(1), lead(2), worker(3, 2), worker(4, 3), lead(5, { agentId: null, agentName: '없앤 담당', name: '없앤 담당' }), row(6, { parentId: 1, role: 'verifier', agentName: '검증자', name: '검증자' }));
  const [yard] = model.yards;
  assert.equal(model.yards.length, 1);
  assert.deepEqual(yard.trains.map((train) => [train.key, train.name, train.tasks.map((task) => task.id)]), [
    ['1/owner', '오너', [1]], ['1/agent11', '화면', [2, 3, 4]], ['1/agent12', '서버', []], ['1/name:없앤 담당', '없앤 담당', [5]], ['1/verifier', '검증자', [6]],
  ], '오너, 담당 명단의 차례, 명단에 없는 담당, 검증자 순서다');
  assert.equal(yard.crew, 2);
  assert.equal(model.trains.get('1/agent11').tasks[1].detail, '돕는 이: 파일을 읽음');
  assert.deepEqual(model.resting.map(({ id, name, crew }) => [id, name, crew]), [[2, '창고', 1]], '일이 없는 프로젝트는 고리를 만들지 않는다');
  assert.equal(model.trains.get('1/agent12').main, 'idle');
});

test('묶기: 위 배정이 자료에 없는 작업자도 제 이름의 기차로 남는다', () => {
  assert.deepEqual([...modelFor(worker(9, 777)).trains.values()].filter((train) => train.tasks.length).map((train) => [train.key, train.name]), [['1/name:돕는 이', '돕는 이']]);
});

test('묶기: 배정의 상태마다 모양이 하나 정해진다', () => {
  const cases = [
    [{}, 'work'], [{ mark: 'ask' }, 'ask'], [{ status: 'waiting_answer' }, 'ask'], [{ status: 'queued', mark: 'wait' }, 'turn'], [{ status: 'returned', mark: 'wait' }, 'turn'],
    [{ status: 'waiting_children' }, 'kids'], [{ status: 'waiting_children', checking: true }, 'verify'], [{ status: 'accepted', checking: true }, 'verify'], [{ status: 'reported', mark: 'ok' }, 'done'], [{ status: 'accepted', mark: 'ok' }, 'done'],
    [{ status: 'failed', mark: 'fail' }, 'fail'], [{ status: 'cancelled', mark: 'stop' }, 'cancel'], [{ status: 'waiting_limit', mark: 'lim' }, 'lim'], [{ status: 'waiting_limit', mark: 'wait' }, 'turn'],
    [{ status: 'waiting_limit', mark: 'wait', needsMe: true }, 'ask'], [{ status: 'queued', mark: 'wait', hold: 'model', needsMe: true }, 'ask'],
  ];
  for (const [values, st] of cases) assert.equal(stateOf(row(1, values)), st, JSON.stringify(values));
});

test('묶기: 일이 많으면 급한 것부터 보이고 나머지는 수로 적는다', () => {
  const rows = Array.from({ length: 7 }, (_, i) => lead(i + 2, { status: 'accepted', mark: 'ok' }));
  Object.assign(rows[0], { status: 'failed', mark: 'fail', needsMe: true }); Object.assign(rows[1], { status: 'running' });
  const train = modelFor(row(1), ...rows).trains.get('1/agent11');
  assert.equal(train.shown.length, MOST - 1);
  assert.equal(train.more, 7 - (MOST - 1));
  assert.deepEqual(train.shown.map((task) => task.id), [2, 3, 8], '급한 것과 최근 것이 번호 순서로 놓인다');
  assert.deepEqual([train.main, train.need, train.work], ['fail', 'fail', true]);
  assert.equal(modelFor(row(1), ...rows.slice(0, MOST)).trains.get('1/agent11').more, 0, '딱 맞으면 줄이지 않는다');
});

test('묶기: 이름을 누르면 봐야 할 것, 일하는 것, 최근 것 순서로 간다', () => {
  const task = (id, st, need = false) => ({ id, st, need });
  assert.equal(pick([task(1, 'done', true), task(2, 'ask', true), task(3, 'work'), task(4, 'done')]).id, 2);
  assert.equal(pick([task(1, 'work'), task(2, 'work'), task(3, 'done')]).id, 2);
  assert.equal(pick([task(1, 'done'), task(2, 'done')]).id, 2);
  assert.equal(pick([]), null);
});

test('묶기: 내가 볼 일은 모든 프로젝트에서 모으고, 보류한 문제의 것은 빼고 보류라고 적는다', () => {
  const model = modelFor(row(1, { status: 'waiting_answer', needsMe: true }), row(2, { issueId: 2, projectId: 2, status: 'failed', needsMe: true, line: '고장' }), row(3, { issueId: 3, status: 'waiting_answer', needsMe: true, heldAt: 9 }));
  assert.deepEqual(model.needs.map((task) => [task.id, task.project, task.name, task.st]), [[1, '가게', '오너', 'ask'], [2, '창고', '오너', 'fail']]);
  assert.match(model.trains.get('1/owner').tasks[1].detail, /^보류 · /);
});

test('말: 사용자가 정한 이름을 쓰고, 나머지는 조직도의 말과 같다', () => {
  const said = (values, make) => one(values, make).label;
  assert.equal(said({}), '작업');
  assert.equal(said({ status: 'queued', statusLabel: LABEL.queued, mark: 'wait', line: '화면이 끝나기를 기다림' }), '대기');
  assert.equal(said({ status: 'accepted', checking: true }), '검증');
  assert.equal(said({ status: 'accepted' }), '완료');
  assert.equal(said({ status: 'waiting_answer', needsMe: true }), '응답대기');
  assert.equal(said({ mark: 'ask', needsMe: true }), '응답대기', '명령 확인도 내 답을 기다린다');
  assert.equal(said({ status: 'cancelled', mark: 'stop' }), '중단');
  for (const status of ['queued', 'waiting_children', 'failed', 'cancelled']) assert.equal(said({ status }), LABEL[status], status);
  assert.equal(said({ status: 'waiting_answer' }), LABEL.waiting_answer, '위에 물은 것은 내 답을 기다리는 것이 아니다');
  assert.equal(said({ status: 'waiting_limit', mark: 'lim' }), WAIT.limit.label);
  assert.equal(said({ status: 'waiting_limit', mark: 'wait', statusLabel: WAIT.network.label }), WAIT.network.label);
  assert.equal(said({ stall: '20분째 진척이 없음', needsMe: true }), '헛도는 것 같음');
  assert.equal(said({ status: 'queued', hold: 'model', needsMe: true }), '모델 없음');
  assert.equal(one({ status: 'queued', mark: 'wait', line: '화면이 끝나기를 기다림' }).detail, '화면이 끝나기를 기다림', '무엇을 기다리는지는 옆에 남는다');
});

test('말: 오너와 검증자는 문제의 진행 상태와 같은 이름이다', () => {
  const ownerOf = (...rows) => modelFor(...rows).trains.get('1/owner').tasks[0].label;
  const quiet = lead(2, { status: 'accepted' });
  assert.equal(ownerOf(row(1)), '계획', '아직 맡기지 않았다');
  assert.equal(ownerOf(row(1), quiet), '작업');
  assert.equal(ownerOf(row(1, { status: 'waiting_answer', needsMe: true })), '응답대기');
  assert.equal(ownerOf(row(1, { status: 'waiting_answer', heldAt: 9 })), '응답대기', '보류해도 기다리는 것은 내 답이다');
  assert.equal(ownerOf(row(1, { status: 'reported' }), quiet), '완료대기');
  assert.equal(ownerOf(row(1, { status: 'reported' }), quiet, row(3, { issueId: 2 })), '완료대기', '다른 문제의 일은 상관없다');
  assert.equal(ownerOf(row(1, { status: 'reported' }), lead(2)), '완료', '도는 것이 남았으면 완료를 누를 때가 아니다');
  assert.equal(modelFor(row(1, { status: 'waiting_children' }), row(2, { parentId: 1, role: 'verifier', agentName: '검증자' })).trains.get('1/verifier').tasks[0].label, '검증');
});

test('말: 고리 위의 수는 같은 모양에 섞인 이름을 모두 말한다', () => {
  const [yard] = modelFor(row(1, { status: 'waiting_answer', needsMe: true }), lead(2, { status: 'waiting_answer' }), lead(3, { agentId: 12, agentName: '서버', status: 'cancelled', mark: 'stop' }), lead(4, { agentId: null, agentName: '없앤 담당', status: 'cancelled', mark: 'wait' })).yards;
  assert.deepEqual(yard.tally, [{ st: 'ask', count: 2, word: '답변 기다림·응답대기', hint: '답변 기다림 1대 · 응답대기 1대' }, { st: 'cancel', count: 2, word: '중단·취소', hint: '중단 1대 · 취소 1대' }]);
});

// ── 자리 ──
const NAMES = ['화면', '서버', '업무흐름', '설치·저장', '관리화면', 'AI실행', '아주 긴 이름을 가진 담당'];
// 담당들을 화면과 같은 길로 계획과 기차로 바꾼다. crew: [{ key, count: 일의 수, work }]
function layFor(crew, w, sides) {
  const rows = crew.map((item, i) => {
    const count = Math.min(item.count, MOST);
    const made = unitsOf({ name: item.name ?? NAMES[i % NAMES.length], shown: Array.from({ length: count }, (_, n) => ({ id: `${item.key}-${n}`, st: 'work' })), more: 0 }, columnsOf(w).longest);
    return { ...item, ...made, lines: Math.max(1, count), idle: !item.count };
  });
  return { plan: planOf(rows.map(({ key, lines, len }) => ({ key, lines, len })), w, 16, sides), list: rows.map(({ key, units, len, work, idle }) => ({ key, units, len, work, idle })) };
}
const crewOf = (size, make = () => ({})) => Array.from({ length: size }, (_, i) => ({ key: `담당${i}`, count: 1, work: true, ...make(i) }));

test('자리: 넓으면 두 줄, 좁으면 한 줄이고, 줄끼리 겹치지 않으며 고리가 모든 기차를 담는다', () => {
  for (const w of [340, 499, 500, 860]) for (const size of [1, 2, 7, 20]) {
    const { plan, list } = layFor(crewOf(size, (i) => ({ count: i % 5 })), w, new Map());
    assert.equal(columnsOf(w).two, w >= 500);
    assert.deepEqual([...new Set(plan.rows.map((item) => item.side))].toSorted(), w >= 500 && size > 1 ? [0, 1] : [0]);
    for (const side of [0, 1]) {
      const own = plan.rows.filter((item) => item.side === side);
      own.forEach((item, i) => { assert.ok(item.x >= 0 && item.x + item.w <= w, `${w} 폭 안이다`); if (i) assert.ok(item.top >= own[i - 1].top + own[i - 1].h - 0.01, '줄이 겹치지 않는다'); });
    }
    const yard = new Yard(); yard.sync(list, plan, false);
    assert.ok(yard.ground.ring.len >= list.reduce((sum, train) => sum + train.len + 30, 0), `폭 ${w}, 담당 ${size}명이 다 들어간다`);
  }
});

test('자리: 다른 담당이 생기거나 없어져도 앞서 고른 쪽에 남는다', () => {
  const sides = new Map(); const crew = crewOf(6);
  const sideOf = (list) => Object.fromEntries(layFor(list, 700, sides).plan.rows.map((item) => [item.key, item.side]));
  const before = sideOf(crew);
  const after = sideOf([crew[1], { key: '새 담당', count: 3, work: true }, crew[4], crew[5]]);
  for (const key of ['담당1', '담당4', '담당5']) assert.equal(after[key], before[key]);
});

// ── 움직임 ──
const random = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const FRAME = 1 / 30;
const WIDE = 16; // 칸의 폭(look.js 의 H)
const HOME = 60; // 일이 끝난 기차는 이 안에 차고에 든다(초)

function yardOf(crew, w) {
  const yard = new Yard(); const sides = new Map();
  const it = { yard, crew, w, sync(isStill = false) { const { list, plan } = layFor(it.crew, it.w, sides); yard.sync(list, plan, isStill); }, go(seconds, look = () => {}) { for (let i = 0; i < seconds / FRAME; i += 1) { yard.step(FRAME); look(i); } }, modes: () => [...yard.trains.values()].map((train) => train.mode) };
  it.sync();
  return it;
}
// 두 네모가 파고든 깊이. 떨어져 있으면 0 이하
function depth(a, b) {
  let least = Infinity;
  for (const angle of [a.a, a.a + Math.PI / 2, b.a, b.a + Math.PI / 2]) {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const reach = (item) => (Math.abs(Math.cos(item.a - angle)) * item.unit.len + Math.abs(Math.sin(item.a - angle)) * WIDE) / 2;
    least = Math.min(least, reach(a) + reach(b) - Math.abs((a.x - b.x) * cos + (a.y - b.y) * sin));
    if (least <= 0) return least;
  }
  return least;
}
const placesOf = (yard) => [...yard.trains.values()].map((train) => train.units.map((unit) => yard.place(train, unit)));
function deepest(yard) {
  const all = placesOf(yard); let most = 0;
  for (let i = 0; i < all.length; i += 1) for (let j = 0; j < i; j += 1) for (const a of all[i]) for (const b of all[j]) if (Math.hypot(a.x - b.x, a.y - b.y) < 60) most = Math.max(most, depth(a, b));
  return most;
}

test('움직임: 담당이 많고 일이 자주 바뀌어도 기차가 겹치거나 튀지 않는다', (t) => {
  let [worst, jump] = [0, 0];
  for (const [seed, size, w] of [[1, 3, 860], [2, 8, 700], [3, 20, 860], [4, 20, 520], [5, 12, 360]]) {
    const r = random(seed); const roll = () => { const count = Math.floor(r() * 5); return { count, work: count > 0 && r() < 0.6 }; };
    const it = yardOf(crewOf(size, roll), w); let was = null;
    it.go(90, (i) => {
      if (i % 3 === 0) worst = Math.max(worst, deepest(it.yard));
      const now = [...it.yard.trains.values()].map((train) => it.yard.at(train, train.len / 2));
      if (was) now.forEach(([x, y], n) => { jump = Math.max(jump, Math.hypot(x - was[n][0], y - was[n][1])); });
      was = now;
      if (r() < 0.02) { const at = Math.floor(r() * size); it.crew = it.crew.map((item, n) => (n === at ? { ...item, work: item.count > 0 && !item.work } : item)); it.sync(); }
    });
  }
  t.diagnostic(`가장 깊이 겹친 정도 ${worst.toFixed(2)}, 한 장면에 가장 멀리 간 거리 ${jump.toFixed(2)}`);
  // 모퉁이에서 칸의 끝이 스치는 것(2 남짓)까지는 보이지 않는다. 고리와 대피선의 값을 바꿨으면 여기서 다시 잰다
  assert.ok(worst < 2.5, `겹침 ${worst}`);
  assert.ok(jump < 7.5, `튐 ${jump}`);
});

test('움직임: 일이 없어지면 차고로 들어가 서고, 일이 생기면 고리로 나온다', () => {
  for (const [size, w] of [[1, 700], [6, 860], [20, 860], [9, 360]]) {
    const it = yardOf(crewOf(size), w);
    assert.ok(it.modes().every((mode) => mode === 'run'), '처음 열면 일하는 기차는 이미 달린다');
    it.crew = it.crew.map((item) => ({ ...item, count: 0, work: false })); it.sync(); it.go(HOME);
    assert.ok(it.modes().every((mode) => mode === 'home'), `담당 ${size}명: ${it.modes()}`);
    const stood = placesOf(it.yard); it.go(3);
    assert.deepEqual(placesOf(it.yard), stood, '차고에서는 가만히 서 있다');
    it.crew = it.crew.map((item) => ({ ...item, count: 2, work: true })); it.sync(); it.go(HOME * 2);
    assert.ok(it.modes().every((mode) => mode === 'run'), `담당 ${size}명이 모두 나온다: ${it.modes()}`);
    const from = placesOf(it.yard); it.go(1);
    placesOf(it.yard).forEach((units, i) => assert.ok(Math.hypot(units[0].x - from[i][0].x, units[0].y - from[i][0].y) > 5, '계속 달린다'));
  }
});

test('움직임: 맡은 일이 멈춰 기다리면 달리지 않고 서며, 할 일이 다시 생기면 떠난다', () => {
  for (const size of [2, 8, 20]) {
    const it = yardOf(crewOf(size), 860); it.go(2);
    it.crew = it.crew.map((item) => ({ ...item, work: false })); it.sync(); it.go(HOME);
    assert.ok([...it.yard.trains.values()].every((train) => it.yard.isStanding(train)), `모두 선다: ${it.modes()}`);
    assert.ok(size < 8 || it.modes().includes('berth'), '차고가 멀면 대피선에 선다');
    it.crew = it.crew.map((item) => ({ ...item, work: true })); it.sync(); it.go(HOME * 2);
    assert.ok(it.modes().every((mode) => mode === 'run'), `다시 달린다: ${it.modes()}`);
  }
});

test('움직임: 멈출 기차는 고리를 한참 더 돌지 않고 곧 서며, 떠나자마자 다시 멈춰도 서로 막지 않는다', (t) => {
  let longest = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const r = random(seed); const it = yardOf(crewOf(20), [700, 860, 360][seed % 3]); it.go(2);
    const give = (make) => { it.crew = it.crew.map((item) => ({ ...item, work: make(item) })); it.sync(); };
    give(() => false); it.go(HOME); // 모두 대피선이나 차고에 섰다
    for (let round = 0; round < 6; round += 1) { give(() => r() < 0.7); it.go(1 + r() * 4); give(({ work }) => work && r() < 0.4); it.go(1 + r() * 2); }
    const last = new Map(it.crew.map(({ key, work }) => [key, work])); let seconds = 0;
    const isDone = () => [...it.yard.trains.values()].every((train) => (last.get(train.key) ? train.mode === 'run' : it.yard.isStanding(train)));
    while (!isDone()) { it.go(0.5); seconds += 0.5; assert.ok(seconds < 30, `씨앗 ${seed}: 서로 막혀 못 감 ${it.modes()}`); }
    longest = Math.max(longest, seconds);
  }
  t.diagnostic(`모두 제자리에 가기까지 가장 긴 때 ${longest}초`);
});

test('움직임: 오래 멈췄다 한꺼번에 이어도 겹치지 않고 잘게 이은 것과 같은 곳에 있다', () => {
  const [whole, parts] = [0, 1].map(() => yardOf(crewOf(20, (i) => ({ count: i % 4, work: i % 4 > 1 })), 860));
  for (const it of [whole, parts]) { it.go(5); it.crew = it.crew.map((item, i) => (i % 3 ? item : { ...item, count: 1, work: !item.work })); it.sync(); }
  whole.yard.step(60); for (let i = 0; i < 60; i += 1) parts.yard.step(1);
  assert.deepEqual(whole.modes(), parts.modes());
  assert.ok(deepest(whole.yard) < 1);
  placesOf(whole.yard).flat().forEach((unit, i) => { const other = placesOf(parts.yard).flat()[i]; assert.ok(Math.hypot(unit.x - other.x, unit.y - other.y) < 0.5); });
});

test('움직임: 담당이 생기고 없어지고 칸 수와 폭이 바뀌어도 모두 제자리로 간다', () => {
  const r = random(7); const it = yardOf(crewOf(8), 860);
  for (let round = 0; round < 25; round += 1) {
    const at = Math.floor(r() * it.crew.length); const count = Math.floor(r() * 5);
    if (round % 5 === 0) it.crew = [...it.crew, { key: `새 담당${round}`, count: 1, work: true }];
    else if (round % 5 === 3) it.crew = it.crew.toSpliced(at, 1);
    else it.crew = it.crew.map((item, i) => (i === at ? { ...item, count, work: count > 1 } : item));
    if (round % 6 === 5) it.w = [360, 520, 700, 860][Math.floor(r() * 4)];
    it.sync(); it.go(3);
    assert.deepEqual([...it.yard.trains.keys()].toSorted(), it.crew.map((item) => item.key).toSorted());
    for (const { x, y } of placesOf(it.yard).flat()) assert.ok(x > 0 && x < it.w && y > 0 && y < it.yard.ground.plan.h, '고리 밖으로 나가지 않는다');
  }
  it.go(HOME);
  for (const { key, count, work } of it.crew) { const train = it.yard.trains.get(key); assert.equal(train.mode === 'run', work, `${key}: ${train.mode}`); assert.equal(train.units.length, count + 3); if (!count) assert.equal(train.mode, 'home'); }
});

test('쉬기: 움직일 것이 남은 동안만 바쁘고, 바쁘지 않으면 시간이 지나도 자리가 그대로다', () => {
  const it = yardOf(crewOf(6), 860);
  assert.equal(it.yard.isBusy, true);
  const change = (make) => { it.crew = it.crew.map((item, i) => ({ ...item, ...make(i) })); it.sync(); };
  const settle = (what) => {
    let seconds = 0;
    while (it.yard.isBusy) { it.go(0.1); seconds += 0.1; assert.ok(seconds < HOME, `${what}: 끝내 멈추지 않음`); }
    const stood = placesOf(it.yard); it.go(20);
    assert.deepEqual(placesOf(it.yard), stood, what);
  };
  change(() => ({ work: false })); assert.equal(it.yard.isBusy, true); settle('기다리며 섬');
  change((i) => ({ count: i % 5 })); settle('선 채로 칸과 줄이 바뀜');
  change(() => ({ count: 0 })); settle('모두 차고로');
  change((i) => ({ work: i === 2, count: i === 2 ? 1 : 0 })); assert.equal(it.yard.isBusy, true, '일이 생기면 다시 바쁘다');
  it.sync(true); assert.equal(it.yard.isBusy, false, '움직임을 줄이면 늘 그대로다');
});

// 화면의 시계와 장면을 손으로 넘긴다
function loopLab({ isMoving = true } = {}) {
  const real = { now: performance.now, ask: globalThis.requestAnimationFrame, stop: globalThis.cancelAnimationFrame };
  const it = { time: 1000, waiting: null, stepped: [], paints: 0, looks: 0, isMoving, frame(ms = 16) { it.time += ms; const run = it.waiting; it.waiting = null; run?.(it.time); return Boolean(run); } };
  performance.now = () => it.time;
  globalThis.requestAnimationFrame = (run) => { assert.equal(it.waiting, null, '한 번에 하나만 건다'); it.waiting = run; return 1; };
  globalThis.cancelAnimationFrame = () => { it.waiting = null; };
  it.loop = makeLoop({ step: (seconds) => it.stepped.push(Number(seconds.toFixed(3))), paint: () => { it.paints += 1; return it.isMoving; }, look: () => { it.looks += 1; } });
  it.close = () => { performance.now = real.now; globalThis.requestAnimationFrame = real.ask; globalThis.cancelAnimationFrame = real.stop; };
  return it;
}

test('쉬기: 움직이는 것이 보이면 계속 돌고, 없어지면 마지막 모습을 한 번 더 보고 쉰다', (t) => {
  const it = loopLab(); t.after(it.close);
  it.loop.poke(); it.loop.poke();
  for (let i = 0; i < 60; i += 1) assert.ok(it.frame());
  assert.equal(it.paints, 60);
  assert.ok(it.looks >= 5 && it.looks <= 7, `0.15초마다 본다: ${it.looks}`);
  it.isMoving = false; const looks = it.looks; let more = 0;
  while (it.frame()) more += 1;
  assert.ok(more <= 11 && it.looks > looks, `${more} 장면 뒤에 쉰다`);
  it.time += 10_000; assert.equal(it.waiting, null, '깨우기 전에는 돌지 않는다');
});

test('쉬기: 깨면 쉰 만큼 잇고, 새 자료 앞에서는 앞의 일을 먼저 계산하며, 다른 탭에 있던 것은 8초까지만 잇는다', (t) => {
  const it = loopLab({ isMoving: false }); t.after(it.close);
  const last = () => it.stepped.at(-1); const rest = () => { while (it.waiting) it.frame(); };
  it.loop.poke(); rest();
  it.time += 20_000; it.loop.poke(); it.frame(0); assert.equal(last(), 20);
  rest();
  it.time += 600_000; it.loop.poke(); it.frame(0); assert.equal(last(), 60, '오래 쉬었어도 모두 제자리에 갈 만큼만');
  rest();
  it.time += 30_000; it.loop.catchUp(); assert.equal(last(), 30);
  it.loop.poke(); it.frame(16); assert.equal(last(), 0.016, '이미 이은 것을 두 번 세지 않는다');
  it.isMoving = true; it.loop.poke(); it.frame();
  const count = it.stepped.length; it.loop.catchUp(); assert.equal(it.stepped.length, count, '도는 동안에는 할 것이 없다');
  it.frame(3000); assert.equal(last(), 0.05, '느린 장면에서 건너뛰지 않는다');
  it.loop.leave(); it.frame(60_000); assert.equal(last(), 8);
  it.frame(16); assert.equal(last(), 0.016);
  it.loop.stop(); assert.equal(it.frame(), false, '닫으면 멈춘다');
});

test('움직임 줄이기: 모두 차고에 가지런히 서 있고 시간이 지나도 움직이지 않는다. 끄면 다시 달린다', () => {
  const it = yardOf(crewOf(5), 700); it.go(4); it.sync(true);
  const stood = placesOf(it.yard);
  assert.ok(it.modes().every((mode) => mode === 'home'));
  it.go(5); assert.deepEqual(placesOf(it.yard), stood);
  it.sync(false); it.go(1);
  assert.ok(it.modes().every((mode) => mode === 'run'));
});
