// 단계와 조사: 읽기만 하는 배정은 어느 단계에서나 규칙·계획 없이 여러 담당에게 맡기고, 고치는 배정의 검사는 그대로다. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeHub, job, done, risk } from './helpers.js';
import { decide, pendingOf } from '../server/core/approvals.js';
import { sendMessage, stop } from '../server/core/control.js';
import { LEVELS, LEVEL_COUNT, toolsForRole } from '../server/mcp/schemas.js';

const why = '필요해서';
const look = (to, extra = {}) => job(to, [], { goal: `${to} 를 살펴본다`, readOnly: true, rules: [], ...extra });
const plan = (level, assignments, extra = {}) => ({ level, reason: '큼', text: '계획', assignments, ...extra });
const count = (h) => h.store.one("SELECT count(*) AS n FROM assignments WHERE role = 'lead'").n;

function start(level, rules) {
  const h = makeHub();
  for (const name of ['화면', '서버', '문서']) h.agent(name);
  const { id, root } = h.issue();
  h.card(root, level, rules);
  return { h, id, root };
}

for (const level of ['L0', 'L1', 'L2', 'L3']) {
  test(`${level}: 조사만이면 규칙도 계획도 없이 여러 담당에게 바로 맡긴다`, () => {
    const { h, id, root } = start(level, []);
    h.ok(root, 'delegate', { assignments: [look('화면'), look('서버')] });
    h.ok(root, 'delegate', { assignments: [look('문서')] });
    h.end(root);
    assert.deepEqual(['화면', '서버', '문서'].map((name) => h.status(h.child(root, name))), ['running', 'running', 'running']);
    assert.deepEqual([h.store.get('issues', id).level, h.store.get('issues', id).plan, pendingOf(h.hub, root).length], [level, null, 0]);
  });

  test(`${level}: 규칙 없이 고치는 배정은 조사와 섞어도 막히고, 조사까지 하나도 만들지 않는다`, () => {
    const { h, root } = start(level, []);
    const list = [look('화면'), job('서버', ['b'], { rules: [] })];
    h.refused(root, 'delegate', { assignments: list }, /지킬 규칙/);
    h.refused(root, 'propose_plan', plan('L3', list), /지킬 규칙/);
    assert.equal(count(h), 0);
  });
}

test('규칙이 있어도 L0 은 고치지 못하고, L1 은 고치는 담당이 한 명이고, L2·L3 는 계획이 먼저다', () => {
  for (const [level, pattern] of [['L0', /파일을 고치지 않는/], ['L1', /담당 한 명이[\s\S]*L3 계획/], ['L2', /담당 한 명이[\s\S]*L3 계획/], ['L3', /계획이 먼저/]]) {
    const { h, root } = start(level);
    h.refused(root, 'delegate', { assignments: [job('화면', ['a']), job('서버', ['b']), look('문서')] }, pattern);
    assert.equal(count(h), 0, level);
  }
  for (const level of ['L2', 'L3']) {
    const { h, root } = start(level);
    h.refused(root, 'delegate', { assignments: [job('화면', ['a']), look('문서')] }, /계획이 먼저/);
  }
});

test('조사하는 담당은 담당 수에 세지 않지만, 고치는 담당은 조사가 도는 중에도 한 명만 된다', () => {
  const { h, root } = start('L1');
  h.ok(root, 'delegate', { assignments: [look('화면'), look('서버')] });
  h.ok(root, 'delegate', { assignments: [job('문서', ['docs']), job('문서', ['docs/b'])] });
  h.refused(root, 'delegate', { assignments: [job('서버', ['b'])] }, /담당 한 명이/);
  h.ok(root, 'delegate', { assignments: [look('서버')] });
});

test('L2 계획도 고치는 담당만 세고, 계획 밖의 경로는 조사가 있어도 막힌다', () => {
  const { h, id, root } = start('L2');
  h.ok(root, 'delegate', { assignments: [look('서버')] });
  h.refused(root, 'propose_plan', plan('L2', [job('화면', ['a']), job('문서', ['b'])]), /담당 한 명이/);
  h.ok(root, 'propose_plan', plan('L2', [job('화면', ['a']), look('문서')]));
  assert.deepEqual([h.store.get('issues', id).level, h.store.get('issues', id).plan.paths], ['L2', ['a']], '조사 때문에 L3 가 되지 않는다');
  h.refused(root, 'propose_plan', plan('L2', [job('문서', ['b'])]), /진행 중인 담당까지/);
  h.refused(root, 'delegate', { assignments: [job('화면', ['b']), look('서버')] }, /계획에 적은 경로 밖/);
  h.ok(root, 'delegate', { assignments: [look('서버'), look('문서')] });
});

test('조사만 돌고 있으면 앞서 끝난 계획의 경로가 새 계획에 남지 않는다', () => {
  const { h, id, root } = start('L2');
  h.ok(root, 'propose_plan', plan('L2', [job('화면', ['a'])]));
  h.ok(root, 'delegate', { assignments: [look('서버')] }); h.end(root);
  const first = h.child(root, '화면');
  h.ok(first, 'report', done()); h.end(first);
  sendMessage(h.hub, id, { text: '문서도' });
  h.ok(root, 'accept', { id: first });
  h.ok(root, 'propose_plan', plan('L2', [job('문서', ['docs'])]));
  assert.deepEqual([h.store.get('issues', id).level, h.store.get('issues', id).plan.paths], ['L2', ['docs']]);
  h.refused(root, 'delegate', { assignments: [job('문서', ['a'])] }, /계획에 적은 경로 밖/);
});

test('위험이 있는 계획은 조사가 섞여도 승인을 기다리고, 그동안 조사만 따로 맡길 수 있다', () => {
  const { h, root } = start('L2');
  h.ok(root, 'propose_plan', plan('L2', [job('화면', ['a']), look('문서')], { risk }));
  assert.equal(count(h), 0);
  h.ok(root, 'delegate', { assignments: [look('서버')] });
  h.refused(root, 'delegate', { assignments: [job('화면', ['a'])] }, /계획이 먼저/);
  h.end(root);
  decide(h.hub, pendingOf(h.hub, root)[0].id, { approve: true });
  assert.equal(h.status(h.child(root, '화면')), 'running');
});

test('조사를 고치는 배정으로 바꾸면 규칙·단계·담당 수·계획 검사를 모두 거친다', () => {
  const turn = (h, root, name = '서버') => ({ id: h.child(root, name), why, readOnly: false, paths: ['b'] });
  for (const [level, rules, pattern] of [['L1', [], /지킬 규칙/], ['L0', undefined, /파일을 고치지 않는/], ['L2', undefined, /계획이 먼저/], ['L3', undefined, /계획이 먼저/]]) {
    const { h, root } = start(level, rules);
    h.ok(root, 'delegate', { assignments: [look('서버')] });
    h.refused(root, 'edit_assignment', turn(h, root), pattern);
    assert.ok(h.get(h.child(root, '서버')).read_only, level);
  }
  const one = start('L1');
  one.h.ok(one.root, 'delegate', { assignments: [job('화면', ['a']), look('서버')] });
  one.h.refused(one.root, 'edit_assignment', turn(one.h, one.root), /담당 한 명이/);

  const planned = start('L3');
  planned.h.ok(planned.root, 'propose_plan', plan('L3', [job('화면', ['a']), look('서버')]));
  planned.h.refused(planned.root, 'edit_assignment', turn(planned.h, planned.root), /계획에 적은 경로 밖/);

  // 고치는 담당이 저 하나뿐이면 다른 담당이 조사 중이어도 된다
  const alone = start('L1');
  alone.h.ok(alone.root, 'delegate', { assignments: [look('화면'), look('서버')] });
  alone.h.ok(alone.root, 'edit_assignment', turn(alone.h, alone.root));
  alone.h.refused(alone.root, 'edit_assignment', turn(alone.h, alone.root, '화면'), /담당 한 명이/);
});

test('사용자가 멈춘 조사는 새 말 전에는 다시 맡기지도 실행하지도 못한다', () => {
  const { h, id, root } = start('L3', []);
  h.ok(root, 'delegate', { assignments: [look('화면'), look('서버')] });
  const lead = h.child(root, '화면');
  stop(h.hub, lead);
  h.refused(root, 'delegate', { assignments: [look('화면')] }, /사용자가 멈춘 일/);
  h.refused(root, 'rerun_assignment', { id: lead, why }, /멈춘 일/);
  h.end(root);
  sendMessage(h.hub, id, { text: '다시 살펴봐 줘' });
  if (!h.live(root)) { const other = h.child(root, '서버'); h.ok(other, 'report', done()); h.end(other); }
  h.ok(root, 'delegate', { assignments: [look('화면')] });
});

test('단계의 기준은 오너 지시문, 도구 설명, 거절 글에서 같은 말이다', () => {
  const owner = fs.readFileSync(new URL('../prompts/owner.md', import.meta.url), 'utf8');
  const tools = Object.fromEntries(toolsForRole('owner').map((tool) => [tool.name, tool]));
  const card = tools.save_issue.inputSchema.properties.level.description;
  const planned = tools.propose_plan.inputSchema.properties.level.description;
  for (const [level, meaning] of Object.entries(LEVELS)) for (const place of [owner, card]) assert.ok(place.includes(`${level} ${meaning}`), level);
  for (const level of ['L2', 'L3']) assert.ok(planned.includes(`${level} ${LEVELS[level]}`), level);
  for (const place of [owner, card, planned]) assert.ok(place.includes(LEVEL_COUNT));
  for (const level of ['L0', 'L1', 'L2']) {
    const { h, root } = start(level);
    assert.ok(h.refused(root, 'delegate', { assignments: [job('화면', ['a']), job('서버', ['b'])] }).includes(LEVELS[level]), level);
  }
  assert.match(tools.delegate.description, /조사\(readOnly\)는 단계와 상관없이/);
  assert.doesNotMatch(toolsForRole('lead').find((tool) => tool.name === 'delegate').description, /단계/);
});
