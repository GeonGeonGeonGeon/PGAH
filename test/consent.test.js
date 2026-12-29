// 묻는 것과 묻지 않는 것: 위험이 없는 계획과 새 담당은 바로 시작하고 알리기만 한다. 사용자에게 보이는 보고는 짧다. 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHub, job, done, risk } from './helpers.js';
import { decide, pendingOf } from '../server/core/approvals.js';
import { sendMessage } from '../server/core/control.js';
import { issueView, stateView } from '../server/core/view.js';

const plan = (level, assignments, extra = {}) => ({ level, reason: '나눔', text: `${assignments[0].to} 계획`, assignments, ...extra });
const finish = (h, id) => { h.ok(id, 'report', done()); h.end(id); };
const notes = (h, id) => issueView(h.hub, id).messages.filter((message) => message.sender === 'system').map((message) => message.text);

function start(level = 'L3', agents = ['화면', '서버']) {
  const h = makeHub();
  for (const name of agents) h.agent(name);
  const { id, root } = h.issue();
  h.card(root, level);
  return { h, id, root };
}

test('위험이 없는 계획은 묻지 않고 시작하고, 대화에 계획을 남기며, 경로 검사는 그대로다', () => {
  const { h, id, root } = start();
  assert.match(h.ok(root, 'propose_plan', plan('L3', [job('화면', ['web']), job('서버', ['server'])], { text: '**화면**과 서버를 고칩니다' })), /바로 시작했습니다/);
  assert.deepEqual(['화면', '서버'].map((name) => h.status(h.child(root, name))), ['running', 'running'], '턴이 끝나기 전에도 시작한다');
  h.end(root);
  assert.equal(h.status(root), 'waiting_children');
  const view = issueView(h.hub, id);
  assert.deepEqual([view.approvals, view.todos], [[], []]);
  assert.deepEqual(notes(h, id), ['이 계획대로 시작했습니다.\n화면과 서버를 고칩니다']);
  assert.deepEqual([view.progress, view.step, view.skipped], ['작업', 2, [3]], '승인이 없었어도 계획은 거친 단계다');
  assert.deepEqual(h.store.get('issues', id).plan.paths, ['web', 'server']);
  assert.match(h.prompt(h.child(root, '화면')), /\n계획:\n\*\*화면\*\*과 서버를 고칩니다/);

  sendMessage(h.hub, id, { text: '문서도 고쳐 줘' });
  assert.match(h.prompt(root), /계획 시작함, 고칠 경로 web, server/);
  h.refused(root, 'delegate', { assignments: [job('화면', ['docs'])] }, /계획에 적은 경로 밖/);
});

test("'없음' 이라고 적은 위험은 위험이 아니다", () => {
  for (const none of ['없음', '없습니다.', '위험 없음', 'None', '-']) {
    const { h, root } = start('L2');
    h.ok(root, 'propose_plan', plan('L2', [job('화면')], { risk: none }));
    assert.equal(pendingOf(h.hub, root).length, 0, none);
  }
  const { h, root } = start('L2');
  h.ok(root, 'propose_plan', plan('L2', [job('화면')], { risk: '없음으로 보이던 값이 사라질 수 있습니다' }));
  assert.equal(pendingOf(h.hub, root).length, 1);
});

test('위험이 있는 계획은 까닭을 보이고 승인을 기다린다', () => {
  const { h, id, root } = start('L2');
  assert.match(h.ok(root, 'propose_plan', plan('L2', [job('화면')], { risk })), /사용자에게 물었습니다/);
  h.end(root);
  assert.equal(h.status(root), 'waiting_answer');
  assert.equal(h.child(root, '화면'), undefined);
  const [card] = issueView(h.hub, id).approvals;
  assert.deepEqual([card.kind, card.body.risk], ['plan', risk]);
  assert.match(card.body.text, /위험\*\*: 저장이 잠깐/, '카드에 보이는 글에 위험이 들어 있다');
  assert.equal(stateView(h.hub).todos[0].text, risk);
  assert.deepEqual([issueView(h.hub, id).progress, issueView(h.hub, id).step], ['응답대기', 1]);
  decide(h.hub, card.id, { approve: true });
  assert.equal(h.status(h.child(root, '화면')), 'running');
  assert.ok(!issueView(h.hub, id).skipped.includes(1));
});

test('일이 도는 중에도 새 계획을 올리고, 담당마다 자기 계획을 보며, 앞 경로에 덧붙이는 것도 된다', () => {
  const { h, id, root } = start('L1', ['화면', '서버', '문서']);
  h.ok(root, 'delegate', { assignments: [job('화면', ['web'])] }); h.end(root);
  const web = h.child(root, '화면');
  sendMessage(h.hub, id, { text: '서버도 고쳐 줘' });
  h.refused(root, 'propose_plan', plan('L2', [job('서버', ['server'])]), /진행 중인 담당까지 세어 여럿이면 propose_plan 으로 L3/);
  h.ok(root, 'propose_plan', plan('L3', [job('서버', ['server'])]));
  h.ok(root, 'propose_plan', plan('L3', [job('문서', ['docs', 'server/readme.md'])])); h.end(root);
  const [server, docs] = [h.child(root, '서버'), h.child(root, '문서')];
  assert.deepEqual([web, server, docs].map(h.status), ['running', 'running', 'running'], '경로가 겹쳐도 함께 돈다');
  assert.match(h.prompt(server), /계획:\n서버 계획/);
  assert.match(h.prompt(docs), /계획:\n문서 계획/);
  h.take(server, 'server/readme.md');
  h.sleep(docs, 'server/readme.md');
  const card = h.store.get('issues', id);
  assert.deepEqual([card.level, [...card.plan.paths].sort()], ['L3', ['docs', 'server', 'server/readme.md', 'web']]);

  finish(h, server);
  assert.equal(h.status(docs), 'running');
  sendMessage(h.hub, id, { text: '서버에 하나 더' });
  h.ok(root, 'delegate', { assignments: [job('서버', ['server/a.js']), job('화면', ['web/b.js'])] }); h.end(root);
  assert.match(h.prompt(h.child(root, '서버')), /계획:\n서버 계획/, '뒤에 시작한 문서 계획이 아니다');
});

test('승인을 기다리는 계획이 있어도 다른 곳의 계획은 바로 시작하고, 같은 곳의 계획은 앞의 것을 대신한다', () => {
  const { h, id, root } = start();
  h.ok(root, 'propose_plan', plan('L3', [job('화면', ['web'])], { risk })); h.end(root);
  sendMessage(h.hub, id, { text: '서버도' });
  assert.match(h.ok(root, 'propose_plan', plan('L3', [job('서버', ['server'])])), /앞의 계획은 그대로 승인을 기다립니다/); h.end(root);
  assert.deepEqual([h.status(root), h.status(h.child(root, '서버'))], ['waiting_answer', 'running']);
  const [card] = pendingOf(h.hub, root);
  decide(h.hub, card.id, { approve: true });
  assert.deepEqual([h.status(root), h.status(h.child(root, '화면'))], ['waiting_children', 'running']);
  assert.deepEqual([...h.store.get('issues', id).plan.paths].sort(), ['server', 'web']);

  const again = start('L2');
  again.h.ok(again.root, 'propose_plan', plan('L2', [job('화면', ['web'])], { risk }));
  again.h.ok(again.root, 'propose_plan', plan('L2', [job('화면', ['web/a'])], { risk }));
  assert.deepEqual(pendingOf(again.h.hub, again.root).map((item) => item.body.paths), [['web/a']]);
});

test('새 담당은 승인 없이 만들어 대화에 알리고, 같은 턴에서 바로 맡긴다', () => {
  const { h, id, root } = start('L1', []);
  h.refused(root, 'delegate', { assignments: [job('화면')] }, /propose_agent 로 만드세요/);
  h.ok(root, 'propose_agent', { name: '화면', area: '버튼', paths: ['web'], why: '맞는 담당이 없음' });
  h.refused(root, 'propose_agent', { name: '화면', area: '버튼', paths: [], why: '또' }, /이미 있습니다/);
  assert.deepEqual(notes(h, id), ['화면 담당을 새로 만들었습니다. 맡은 영역: 버튼\n까닭: 맞는 담당이 없음']);
  assert.deepEqual(stateView(h.hub).agents.map(({ name, area, paths }) => ({ name, area, paths })), [{ name: '화면', area: '버튼', paths: ['web'] }]);
  h.ok(root, 'delegate', { assignments: [job('화면', ['web'])] }); h.end(root);
  assert.equal(h.status(h.child(root, '화면')), 'running');
  assert.equal(h.store.one('SELECT count(*) AS n FROM approvals').n, 0);
});

test('오너의 보고는 짧은 요약과 자세한 내용으로 나뉘고, 자세한 내용이 없으면 null 이다', () => {
  const { h, id, root } = start('L0');
  h.refused(root, 'report', { result: 'done', summary: '가'.repeat(301) }, /300자 이하/);
  h.ok(root, 'report', { result: 'done', summary: '저장이 됩니다', details: '- `src/save.js` 의 `save`' }); h.end(root);
  sendMessage(h.hub, id, { text: '고마워' });
  h.ok(root, 'report', { result: 'done', summary: '네' }); h.end(root);
  const said = issueView(h.hub, id).messages.filter((message) => message.sender === 'owner');
  assert.deepEqual(said.map((message) => [message.text, message.result.details]), [['저장이 됩니다', '- `src/save.js` 의 `save`'], ['네', null]]);
});
