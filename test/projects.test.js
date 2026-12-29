// 프로젝트를 자주 넣고 빼도 기록이 남고, 뺀 프로젝트의 일은 돌지 않는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createIssue, sendMessage } from '../server/core/control.js';
import { addProject, removeProject, restoreProject, setProject } from '../server/core/projects.js';
import { listIssues, stateView } from '../server/core/view.js';
import { readMarkdown } from '../server/files/browse.js';
import { uiRoutes } from '../server/api/ui.js';
import { done, job, later, makeHub } from './helpers.js';

function folder(t, name = '가게') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 시험 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, name);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, '읽기.md'), '# 글');
  return root;
}
const names = (list) => list.map((item) => item.name);

test('추가하고 빼고 같은 폴더를 다시 추가하면 담당과 기록이 돌아온다', (t) => {
  const h = makeHub();
  const root = folder(t);
  assert.throws(() => addProject(h.hub, { path: root }), /동의해야/);
  assert.throws(() => addProject(h.hub, { path: `${root}-없음`, consent: true }), /폴더가 없습니다/);
  const { id, restored } = addProject(h.hub, { path: root, consent: true });
  assert.equal(restored, false);
  assert.ok(names(stateView(h.hub).projects).includes('가게'), '이름을 비우면 폴더 이름을 쓴다');
  assert.throws(() => addProject(h.hub, { path: root.toUpperCase(), consent: true }), /이미 추가한 폴더입니다\(가게\)/);
  h.store.insert('agents', { project_id: id, name: '계산', area: '합계', paths: [], created_at: 1 });
  createIssue(h.hub, { projectId: id, text: '지난 일' });
  assert.equal(readMarkdown(h.hub, { projectId: id, file: '읽기.md' }).text, '# 글');

  removeProject(h.hub, id, { stop: true });
  const gone = stateView(h.hub);
  assert.ok(!names(gone.projects).includes('가게') && !names(gone.agents).includes('계산'));
  assert.ok(!listIssues(h.hub).items.some((issue) => issue.title === '지난 일'));
  assert.deepEqual(gone.removed.map(({ name, path: where, agents, issues }) => [name, where, agents, issues]), [['가게', root, 1, 1]]);
  assert.throws(() => readMarkdown(h.hub, { projectId: id, file: path.join(root, '읽기.md') }), /등록한 프로젝트 폴더 안의/);
  assert.ok(fs.existsSync(path.join(root, '읽기.md')), '폴더는 건드리지 않는다');

  assert.deepEqual(addProject(h.hub, { path: root, consent: true }), { id, restored: true });
  const back = stateView(h.hub);
  assert.ok(names(back.projects).includes('가게') && names(back.agents).includes('계산'));
  assert.deepEqual(back.removed, []);
  assert.ok(listIssues(h.hub).items.some((issue) => issue.title === '지난 일'));
});

test('허브를 설치한 폴더의 안쪽은 새로 추가할 수 없고, 설치 폴더 자체와 바깥은 추가된다', (t) => {
  const h = makeHub();
  const base = folder(t, '허브');
  h.hub.base = base;
  const make = (...names) => { const place = path.join(base, ...names); fs.mkdirSync(place, { recursive: true }); return place; };
  const add = (place) => addProject(h.hub, { path: place, consent: true });
  const refused = /안쪽은 프로젝트로 쓸 수 없습니다/;
  assert.throws(() => add(make('내 게임')), refused);
  assert.throws(() => add(make('data', '깊은 곳').toUpperCase()), refused, '대소문자가 달라도 막는다');
  assert.throws(() => add(make('..점 두 개')), refused);
  const link = path.join(base, '..', '바깥으로 보이는 폴더');
  fs.symlinkSync(make('이어진 곳'), link, 'junction');
  assert.throws(() => add(link), refused, '정션으로 돌아 들어와도 막는다');

  const hub = add(base).id;
  assert.equal(stateView(h.hub).projects.find((project) => project.id === hub).isHub, true);
  const outside = add(make('..', '허브 옆')).id;
  assert.ok(add(path.join(base, '..')).id, '설치 폴더를 품은 폴더');
  assert.throws(() => setProject(h.hub, outside, { path: make('내 게임'), consent: true }), refused, '폴더를 바꿀 때도 막는다');

  // 전에 등록해 둔 것은 그대로 쓰고, 빼도 되돌릴 수 있다
  const inner = make('전부터 쓰던 것');
  const old = h.store.insert('projects', { name: '전부터', path: inner, consent_at: 1, created_at: 1 });
  setProject(h.hub, old, { name: '새 이름', path: inner, consent: true });
  removeProject(h.hub, old);
  assert.deepEqual(add(inner), { id: old, restored: true });
});

// 관리 공유(C$)를 열 수 있어야 진짜로 해 볼 수 있다
const overNetwork = (host, place) => `\\\\${host}\\${place.replace(':', '$')}`;
const noShare = !fs.existsSync(overNetwork('localhost', os.tmpdir())) && '이 PC 의 관리 공유를 열 수 없다';

test('설치 폴더의 안쪽은 이 PC 를 가리키는 네트워크 경로로 적어도 막고, 나머지는 추가된다', { skip: process.platform !== 'win32' ? '윈도우에만 있는 경로 꼴' : noShare }, (t) => {
  const base = folder(t, '허브');
  const make = (...names) => { const place = path.join(base, ...names); fs.mkdirSync(place, { recursive: true }); return place; };
  const [inner, beside] = [make('data', '내 게임'), make('..', '허브 옆')];
  const refused = /안쪽은 프로젝트로 쓸 수 없습니다/;
  for (const host of ['localhost', '127.0.0.1', os.hostname(), '?\\UNC\\localhost']) {
    const h = makeHub();
    h.hub.base = base;
    const add = (place) => addProject(h.hub, { path: overNetwork(host, place), consent: true });
    assert.throws(() => add(inner), refused, host);
    assert.throws(() => add(inner.toUpperCase()), refused, host);
    assert.equal(add(base).restored, false, '설치 폴더 자체');
    assert.equal(add(path.dirname(base)).restored, false, '설치 폴더를 품은 폴더');
    const { id } = add(beside);
    assert.throws(() => setProject(h.hub, id, { path: overNetwork(host, inner), consent: true }), refused, '폴더를 바꿀 때도 막는다');
    const old = h.store.insert('projects', { name: '전부터', path: path.resolve(overNetwork(host, inner)), consent_at: 1, created_at: 1 });
    removeProject(h.hub, old);
    assert.deepEqual(add(inner), { id: old, restored: true }, '전에 등록했다 뺀 것은 돌아온다');
  }
  // 허브를 네트워크 경로로 켜고 폴더는 보통 꼴로 적은 때
  const h = makeHub();
  h.hub.base = overNetwork('localhost', base);
  assert.throws(() => addProject(h.hub, { path: inner, consent: true }), refused);

  // 다른 PC 의 디스크는 번호가 다르다. 경로의 글자와 폴더 번호가 같아도 추가된다
  h.hub.base = base;
  const { statSync } = fs;
  t.mock.method(fs, 'statSync', (place, options) => {
    const stat = statSync(place, options);
    if (options?.bigint && String(place).startsWith('\\\\')) stat.dev += 1n;
    return stat;
  });
  assert.equal(addProject(h.hub, { path: overNetwork('localhost', inner), consent: true }).restored, false);
});

test('방금 뺀 것은 바로 되돌리고, 오래된 것은 다시 동의해야 한다', (t) => {
  const h = makeHub();
  const [a, b] = [folder(t), folder(t, '창고')];
  const { id } = addProject(h.hub, { path: a, consent: true });
  removeProject(h.hub, id);
  assert.deepEqual(restoreProject(h.hub, id, {}), { id, restored: true });
  removeProject(h.hub, id);
  h.advance(120_000);
  assert.throws(() => restoreProject(h.hub, id, {}), /동의해야/);
  const other = addProject(h.hub, { path: b, consent: true }).id;
  assert.throws(() => setProject(h.hub, other, { path: a, consent: true }), /제거한 프로젝트 '가게' 의 폴더/);
  assert.deepEqual(addProject(h.hub, { path: a, name: '새 가게', consent: true }), { id, restored: true });
  assert.ok(names(stateView(h.hub).projects).includes('새 가게'));
  fs.renameSync(b, `${b}2`);
  removeProject(h.hub, other);
  h.advance(120_000);
  assert.throws(() => restoreProject(h.hub, other, { consent: true }), /폴더가 없습니다/);
  assert.equal(stateView(h.hub).removed[0].missing, true);
});

test('도는 일이 있으면 멈출지 묻고, 내 답을 기다리는 문제는 그대로 돌아온다', async () => {
  const h = makeHub();
  h.agent('화면');
  const asking = h.issue('물어볼 일');
  h.card(asking.root, 'L1');
  h.ok(asking.root, 'ask_user', { questions: [{ text: '색은?', why: '둘 다 됨', options: ['파랑', '빨강'] }] });
  h.end(asking.root);
  const moving = h.issue('도는 일');
  h.card(moving.root, 'L1');
  h.ok(moving.root, 'delegate', { assignments: [job('화면')] });
  h.end(moving.root);
  const lead = h.child(moving.root, '화면');
  const { project_id: id } = h.store.get('issues', moving.id);

  assert.equal(stateView(h.hub).projects.find((project) => project.id === id).moving, 1);
  assert.throws(() => removeProject(h.hub, id), /진행 중인 문제가 1개/);
  assert.equal(h.status(lead), 'running', '정하기 전에는 멈추지 않는다');
  assert.deepEqual(removeProject(h.hub, id, { stop: true }), { stopped: 1 });
  await later();
  assert.deepEqual([h.status(lead), h.status(moving.root), h.status(asking.root)], ['cancelled', 'cancelled', 'waiting_answer']);
  assert.deepEqual(stateView(h.hub).todos, []);

  // 다른 탭에 남은 화면에서 답해도 시작하지 않고, 다시 추가하면 이어진다
  sendMessage(h.hub, asking.id, { text: '파랑' });
  h.hub.tick();
  assert.equal(h.live(asking.root), null);
  restoreProject(h.hub, id, {});
  assert.ok(h.live(asking.root), '돌아오면 이어서 한다');
  assert.equal(stateView(h.hub).issues.length, 2);
});

test('뺀 프로젝트의 문제는 주소로도 열 수 없다', () => {
  const h = makeHub();
  h.agent('화면');
  const { id } = h.issue('열어 둔 일');
  const { project_id: projectId } = h.store.get('issues', id);
  const routes = uiRoutes(h.hub, null);
  const ask = (method, url, body = {}) => { const route = routes.find((item) => item.method === method && item.pattern.test(url)); return route.handle({ params: url.match(route.pattern).slice(1), query: new URLSearchParams(), body }); };
  assert.equal(ask('GET', `/api/issues/${id}`).issue.id, id);
  ask('POST', `/api/projects/${projectId}/remove`, { stop: true });
  assert.throws(() => ask('GET', `/api/issues/${id}`), { status: 404, message: /다시 추가하면 열 수 있습니다/ });
  assert.throws(() => ask('POST', `/api/projects/${projectId}`, { name: '새 이름' }), { status: 404 });
  assert.deepEqual(ask('POST', `/api/projects/${projectId}/restore`), { id: projectId, restored: true });
  assert.equal(ask('GET', `/api/issues/${id}`).issue.id, id);
});
