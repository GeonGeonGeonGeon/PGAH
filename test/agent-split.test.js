// 담당 나누기와 기억 옮기기. 파일을 도중에 못 쓰는 일과 서버가 꺼지는 일까지 보려고 담당 파일은 진짜 폴더에 둔다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { decide, pendingOf } from '../server/core/approvals.js';
import { splitAgent } from '../server/core/control.js';
import { agentsOf, decideMemories, pendingMemories, profileOf } from '../server/core/memory.js';
import { decideTidy, maybeTidy, pendingTidies } from '../server/core/tidy.js';
import { Profiles, addItem, itemsOf } from '../server/files/profiles.js';
import { done, job, later, makeHub, risk } from './helpers.js';

const why = '한 담당이 너무 많은 일을 맡아서';
const FACTS = [
  { text: '배정은 schedule 이 시작한다', where: ['src/a.js: schedule', 'src/b.js'] },
  { text: 'CLI 는 runner 가 띄운다', where: ['src/run.js: runner'] },
  { text: '설치는 setup 이 한다', where: ['src/setup.js'] },
  { text: '같은 글', where: ['src/a.js'] },
  { text: '같은 글', where: ['src/b.js'] },
];
const RULES = [{ text: '허락을 묻지 않는다', where: [] }, { text: '저장소에 비밀을 올리지 않는다', where: ['src/setup.js: scan'] }];

function setup(t, { model = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '허브 나누기 시험 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const h = makeHub();
  h.hub.profiles = new Profiles(dir);
  h.agent('서버', ['server'], model);
  h.agent('화면', ['web']);
  const agent = (name) => { const found = h.store.one('SELECT * FROM agents WHERE name = ?', name); return found && profileOf(h.hub, found); };
  const text = (name) => h.hub.profiles.read(agent(name).file);
  const items = (name) => itemsOf(text(name));
  const id = (part, name = '서버') => { const found = items(name).filter((item) => `${item.text} ${item.where.join()}`.includes(part)); assert.equal(found.length, 1, part); return found[0].id; };
  let body = text('서버');
  for (const item of RULES) body = addItem(body, 'rule', item);
  for (const item of FACTS) body = addItem(body, 'fact', item);
  // 손으로 적은 메모, 두 줄로 이어 쓴 기억, 기억이 아닌 목록
  body = body.replace('## 알아낸 사실', '내 메모: 지우지 말 것\n\n## 알아낸 사실\n* 별표로 쓰고\n  두 줄로 이은 것\n  (src/x.js; src/y.js: z)').concat('\n## 기타\n- 기억이 아닌 것\n').replaceAll('\n', '\r\n');
  h.hub.profiles.write(agent('서버').file, body);
  const { id: issue, root } = h.issue();
  // 폴더의 모든 파일과 DB 의 담당. 앞 상태 그대로인지 견준다
  const all = () => ({
    files: Object.fromEntries(fs.readdirSync(dir, { recursive: true }).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort().map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')])),
    agents: h.store.all('SELECT * FROM agents ORDER BY id'), names: h.store.all('SELECT id, name FROM assignments'),
  });
  const notes = () => h.store.all("SELECT text FROM messages WHERE sender = 'system' ORDER BY id DESC").map((item) => item.text);
  return { h, dir, agent, text, items, id, issue, root, all, notes };
}
const plain = (items) => items.map(({ kind, text, where }) => JSON.stringify([kind, text, where])).sort();
const parts = (id) => ({
  agent: '서버', why,
  keep: { name: '일 관리', area: '배정과 계획', paths: ['server/core'], memories: [id('허락을')] },
  others: [
    { name: 'AI 실행', area: 'CLI 띄우기', paths: ['server/runner'], memories: [id('runner'), id('허락을'), id('두 줄로')] },
    { name: '설치', area: '설치와\n저장', paths: ['scripts', 'server/store/**'], memories: [id('setup 이'), id('비밀을'), id('허락을')] },
  ],
});
// from 번째부터 to 번째까지의 파일 쓰기를 실패하게 한다
function failAt(h, from, to = from) {
  const write = h.hub.profiles.write.bind(h.hub.profiles);
  let count = 0;
  h.hub.profiles.write = (file, text) => { count += 1; if (count >= from && count <= to) throw new Error('EPERM: 파일이 열려 있음'); write(file, text); };
  return () => { delete h.hub.profiles.write; };
}

test('기억이 있는 담당을 셋으로 나누면 모든 기억이 글과 근거 그대로 남고, 정하지 않은 것은 원래 담당에게 있다', (t) => {
  const model = { id: 'claude-haiku', effort: null };
  const { h, agent, text, items, id, root, all, notes } = setup(t, { model });
  const before = items('서버');
  assert.equal(before.length, 8);
  const old = agent('서버');
  assert.match(h.ok(root, 'split_agent', parts(id)), /일 관리 담당\(기억 4개\), AI 실행 담당\(기억 3개\), 설치 담당\(기억 3개\)/);
  const names = ['일 관리', 'AI 실행', '설치'];
  assert.deepEqual([...new Set(names.flatMap((name) => plain(items(name))))].sort(), plain(before), '하나도 사라지거나 바뀌지 않는다');
  assert.deepEqual(items('일 관리').map((item) => item.text), ['허락을 묻지 않는다', '배정은 schedule 이 시작한다', '같은 글', '같은 글']);
  assert.deepEqual(items('AI 실행').map((item) => item.text), ['허락을 묻지 않는다', '별표로 쓰고 두 줄로 이은 것', 'CLI 는 runner 가 띄운다']);
  assert.match(text('AI 실행'), /\* 별표로 쓰고\n {2}두 줄로 이은 것\n {2}\(src\/x\.js; src\/y\.js: z\)/, '적힌 줄 그대로 옮긴다');
  const kept = agent('일 관리');
  assert.deepEqual([kept.id, kept.file, kept.area, kept.paths], [old.id, old.file, '배정과 계획', ['server/core']]);
  assert.match(text('일 관리'), /^# 일 관리 담당\r\n[\s\S]*내 메모: 지우지 말 것\r\n[\s\S]*## 기타\r\n- 기억이 아닌 것/, '손으로 적은 줄은 그대로다');
  assert.deepEqual([agent('설치').area, agent('설치').paths, agent('설치').model, agent('AI 실행').model], ['설치와 저장', ['scripts', 'server/store'], old.model, old.model]);
  assert.equal(old.model.id, model.id);
  assert.equal(notes()[0], `오너가 서버 담당을 3명으로 나눴습니다 · 일 관리 담당(기억 4개), AI 실행 담당(기억 3개), 설치 담당(기억 3개) · 까닭: ${why}`);
  assert.equal(pendingOf(h.hub, root).length, 0, '허락을 묻지 않는다');
  assert.ok(!Object.keys(all().files).some((name) => name.includes('.pending') || name.endsWith('.tmp')));
});

test('나눠도 하던 배정, 기다리는 계획, 승인 전인 기억 제안은 원래 담당의 것으로 이어진다', (t) => {
  const { h, agent, items, id, issue, root } = setup(t);
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('서버', ['server/a'])] });
  h.ok(root, 'propose_plan', { level: 'L2', reason: '더함', text: '계획', risk, assignments: [job('서버', ['server/z'])] });
  h.end(root);
  const lead = h.child(root, '서버');
  h.ok(lead, 'suggest_memory', { items: [{ kind: 'rule', text: '새로 알게 된 규칙' }] });
  const own = agent('서버').id;
  const { keep, others } = parts(id);
  splitAgent(h.hub, own, { keep, others });
  assert.deepEqual([h.get(lead).name, h.get(lead).agent_id, h.status(lead)], ['일 관리', own, 'running']);
  assert.deepEqual(h.store.all('SELECT agent_id, status FROM memories').map((item) => ({ ...item })), [{ agent_id: own, status: 'pending' }]);
  const [card] = pendingOf(h.hub, root);
  assert.deepEqual(card.body.assignments.map((item) => [item.to, item.agentId]), [['일 관리', own]]);
  decide(h.hub, card.id, { approve: true });
  const planned = h.store.one('SELECT * FROM assignments ORDER BY id DESC LIMIT 1');
  assert.deepEqual([planned.name, planned.agent_id, planned.paths], ['일 관리', own, ['server/z']]);
  h.store.update('assignments', lead, { status: 'accepted' });
  h.store.update('issues', issue, { status: 'done' });
  assert.equal(items('일 관리').length, 4, '승인하기 전에는 저장하지 않는다');
  decideMemories(h.hub, issue, { save: pendingMemories(h.hub, issue).map((item) => item.id) });
  assert.ok(items('일 관리').some((item) => item.text === '새로 알게 된 규칙'));
});

test('어느 파일을 쓰다 실패해도 파일과 담당이 앞 상태 그대로다', (t) => {
  const { h, id, root, all, notes } = setup(t);
  h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job('서버', ['server/a'])] });
  const [before, said, args] = [all(), notes(), parts(id)];
  // 적어 두는 파일 하나와 담당 파일 셋
  for (let n = 1; n <= 4; n += 1) {
    const restore = failAt(h, n);
    h.refused(root, 'split_agent', args, /아무것도 바꾸지 않았습니다/);
    restore();
    assert.deepEqual([all(), notes()], [before, said], `${n}번째 쓰기 실패`);
  }
  // 되돌리는 것까지 안 되면 다음에 읽을 때 되돌린다
  const restore = failAt(h, 4);
  h.hub.profiles.remove = () => { throw new Error('EPERM'); };
  h.refused(root, 'split_agent', args, /아무것도 바꾸지 않았습니다/);
  assert.notDeepEqual(all(), before);
  delete h.hub.profiles.remove;
  restore();
  agentsOf(h.hub, h.project);
  assert.deepEqual([all(), notes()], [before, said]);
  h.ok(root, 'split_agent', args);
});

test('파일을 다 쓴 뒤 DB 에 저장하기 전에 꺼지면 다시 켰을 때 앞 상태로 돌아가고, 저장까지 했으면 나뉜 채로 남는다', (t) => {
  const { h, dir, agent, items, id, all } = setup(t);
  const [before, { keep, others }, server] = [all(), parts(id), agent('서버')];
  const own = path.normalize(server.file);
  const cut = () => assert.throws(() => h.store.tx(() => { splitAgent(h.hub, server.id, { keep, others }); throw new Error('꺼짐'); }), /꺼짐/);
  const restart = () => { h.hub.profiles = new Profiles(dir); agentsOf(h.hub, h.project); };
  cut();
  assert.ok(Object.keys(all().files).some((name) => name.includes('AI 실행')), '파일은 이미 써졌다');
  restart();
  assert.deepEqual(all(), before);
  // 꺼진 사이 손으로 고친 파일은 그대로 두고 빠진 기억만 되살린다
  cut();
  fs.appendFileSync(path.join(dir, own), '- 기억이 아닌 새 줄\r\n');
  restart();
  assert.deepEqual(plain(items('서버')), plain(itemsOf(before.files[own])));
  assert.match(all().files[own], /기억이 아닌 새 줄/);
  // 저장한 뒤 적어 둔 것을 지우지 못하고 꺼졌다
  h.hub.profiles.forget = () => { throw new Error('EPERM'); };
  splitAgent(h.hub, server.id, { keep, others });
  const after = all();
  assert.ok(after.files['.pending.json']);
  restart();
  delete after.files['.pending.json'];
  assert.deepEqual(all(), after);
});

test('이름이 겹치거나 경로가 밖이거나 없는 기억이면 아무것도 바꾸지 않고 거절한다', (t) => {
  const { h, id, root, all, notes } = setup(t);
  const [before, said, good] = [all(), notes(), parts(id)];
  const other = (patch) => ({ ...good, others: [good.others[0], { ...good.others[1], ...patch }] });
  const refuse = (args, pattern) => { h.refused(root, 'split_agent', args, pattern); assert.deepEqual([all(), notes()], [before, said]); };
  refuse(other({ name: '화면' }), /'화면' 담당은 이미 있습니다/);
  refuse(other({ name: ' AI  실행 ' }), /'AI 실행' 담당은 이미 있습니다/);
  refuse(other({ name: '일 관리' }), /이미 있습니다/);
  refuse(other({ name: '서버' }), /이미 있습니다/);
  refuse({ ...good, keep: { ...good.keep, name: '화면' } }, /이미 있습니다/);
  refuse(other({ paths: ['../밖'] }), /프로젝트 밖/);
  refuse({ ...good, keep: { ...good.keep, paths: ['D:/밖'] } }, /프로젝트 밖/);
  refuse(other({ memories: ['00000000'] }), /없는 기억 번호입니다: 00000000/);
  refuse({ ...good, agent: '없는이' }, /담당이 없습니다/);
  refuse({ ...good, others: [] }, /1개 이상/);
  const move = (args, pattern) => { h.refused(root, 'move_memories', { from: '서버', memories: [id('runner')], to: ['화면'], why, ...args }, pattern); assert.deepEqual([all(), notes()], [before, said]); };
  move({ to: ['없는이'] }, /담당이 없습니다/);
  move({ to: ['서버'] }, /받을 다른 담당/);
  move({ memories: [id('runner'), 'x'] }, /없는 기억 번호입니다: x/);
  // 파일 이름으로는 같아지는 두 이름도 저마다 제 파일을 갖는다
  h.ok(root, 'split_agent', { ...good, others: [{ ...good.others[0], name: 'a/b' }, { ...good.others[1], name: 'A b' }] });
  assert.equal(new Set(h.store.all('SELECT file FROM agents').map((item) => item.file.toLowerCase())).size, 4);
});

test('기억을 옮기거나 함께 갖게 하고, 이미 가진 기억은 겹쳐 적지 않는다', (t) => {
  const { h, items, id, root, all, notes } = setup(t);
  const [before, one, two] = [items('서버'), id('같은 글 src/b.js'), id('허락을')];
  h.ok(root, 'move_memories', { from: '서버', memories: [one], to: ['화면'], why });
  assert.equal(notes()[0], `오너가 서버 담당의 기억 1개를 화면 담당에게 옮겼습니다 · 까닭: ${why}`);
  assert.deepEqual(items('화면').map((item) => [item.text, item.where]), [['같은 글', ['src/b.js']]]);
  assert.ok(items('서버').some((item) => item.text === '같은 글' && item.where[0] === 'src/a.js'), '글이 같고 근거가 다른 것은 다른 기억이다');
  h.ok(root, 'move_memories', { from: '서버', memories: [two], to: ['서버', '화면'], why });
  assert.match(notes()[0], /기억 1개를 화면 담당도 함께 갖게 했습니다/);
  assert.deepEqual([items('서버').length, items('화면').length], [7, 2]);
  const kept = all();
  assert.match(h.ok(root, 'move_memories', { from: '서버', memories: [two], to: ['서버', '화면'], why }), /바뀐 것이 없습니다/);
  assert.deepEqual(all(), kept);
  h.ok(root, 'move_memories', { from: '서버', memories: [two], to: ['화면'], why });
  assert.deepEqual([items('서버').length, items('화면').length], [6, 2], '함께 갖던 것을 한쪽에서만 뺀다');
  assert.deepEqual([...plain(items('서버')), ...plain(items('화면'))].sort(), plain(before));
  const now = all();
  for (const n of [1, 2, 3]) {
    const restore = failAt(h, n);
    h.refused(root, 'move_memories', { from: '화면', memories: [two], to: ['서버'], why }, /아무것도 바꾸지/);
    restore();
    assert.deepEqual(all(), now);
  }
});

test('옮기기 전의 목록으로 만든 정리안은 뒤늦게 반영되지 않는다', async (t) => {
  const { h, agent, items, id, issue, root, notes } = setup(t);
  // 문제 셋에서 기억을 저장한 것처럼 적어 정리를 시작하게 한다
  for (let n = 0; n < 3; n += 1) {
    const other = h.issue(`다른 일 ${n}`);
    h.store.insert('memories', { agent_id: agent('서버').id, issue_id: other.id, assignment_id: other.root, kind: 'rule', text: `${n}`, status: 'saved', created_at: 1, decided_at: h.hub.now() });
  }
  const answer = JSON.stringify({ rule: RULES, fact: [FACTS[0]] });
  const start = () => maybeTidy(h.hub, agent('서버').id, issue);
  h.runner.answers.push(answer);
  start(); await later();
  const [tidy] = pendingTidies(h.hub, issue);
  assert.ok(tidy, '승인을 기다리는 정리안');
  h.ok(root, 'move_memories', { from: '서버', memories: [id('runner')], to: ['화면'], why });
  assert.match(notes()[0], /승인을 기다리던 기억 정리안은 목록이 달라져 거뒀습니다/);
  assert.equal(pendingTidies(h.hub, issue).length, 0);
  assert.throws(() => decideTidy(h.hub, tidy.id, true), /이미 정한/);
  // 돌고 있는 정리: 답이 나눈 뒤에 온다
  let reply;
  h.runner.once = () => new Promise((resolve) => { reply = resolve; });
  start(); await later();
  const kept = items('서버').length;
  h.ok(root, 'split_agent', { agent: '서버', why, keep: { area: '배정', paths: ['server'] }, others: [{ name: '설치', area: '설치', paths: ['scripts'], memories: [id('setup 이')] }] });
  reply({ text: answer, cost: 0.5 }); await later();
  const last = h.store.one('SELECT * FROM tidies ORDER BY id DESC LIMIT 1');
  assert.deepEqual([last.status, last.cost, pendingTidies(h.hub, issue).length], ['failed', 0.5, 0], '쓴 금액은 남는다');
  assert.deepEqual([items('서버').length, items('설치').length], [kept - 1, 1]);
  // 다음에 저장할 때 지금 목록으로 새로 만든다
  h.runner.once = async () => ({ text: answer, cost: 0 });
  start(); await later();
  assert.equal(pendingTidies(h.hub, issue).length, 1);
});

test('오너는 모든 담당의 기억을 번호와 함께 끝까지 보고, 다른 역할은 이 도구들을 쓸 수 없다', (t) => {
  const { h, agent, text, items, root } = setup(t);
  const shown = h.ok(root, 'read_memories', {});
  assert.match(shown, /\[서버 담당\] 규칙 2개, 사실 6개/);
  assert.match(shown, /\[화면 담당\] 규칙 0개, 사실 0개/);
  for (const item of items('서버')) assert.ok(shown.includes(`${item.id} ${item.kind === 'rule' ? '규칙' : '사실'}`) && shown.includes(item.text) && item.where.every((where) => shown.includes(where)));
  assert.ok(!h.ok(root, 'read_memories', { agent: '화면' }).includes('서버'));
  let body = text('화면');
  for (let n = 0; n < 150; n += 1) body = addItem(body, 'fact', { text: `${n}번 사실 ${'가'.repeat(150)}`, where: ['web/a.js'] });
  h.hub.profiles.write(agent('화면').file, body);
  let all = '';
  for (let page = 1; ; page += 1) { const part = h.ok(root, 'read_memories', { page }); assert.ok(part.length < 11_000); all += part; if (!part.includes(`page: ${page + 1}`)) break; }
  assert.ok([...items('서버'), ...items('화면')].every((item) => all.includes(item.id)));
  h.refused(root, 'read_memories', { page: 99 }, /쪽까지 있습니다/);
  h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job('화면', ['web'])] });
  for (const tool of ['read_memories', 'split_agent', 'move_memories']) h.refused(h.child(root, '화면'), tool, {}, /이 역할이 쓸 수 없는 도구/);
});
