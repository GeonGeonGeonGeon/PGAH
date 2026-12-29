// 프로젝트가 여럿이어도 담당의 명단·영역·경로·기억과 배정이 섞이지 않는다. 폴더 이름의 대소문자까지 보려고 담당 파일은 진짜 폴더에 둔다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addAgent, createIssue, editAgent, sendMessage, splitAgent } from '../server/core/control.js';
import { addProject, removeProject, restoreProject, setProject } from '../server/core/projects.js';
import { agentsOf, decideMemories, pendingMemories, profileOf, profileView } from '../server/core/memory.js';
import { decideTidy } from '../server/core/tidy.js';
import { rootOf } from '../server/core/states.js';
import { stateView } from '../server/core/view.js';
import { Profiles, addItem, itemsOf } from '../server/files/profiles.js';
import { done, job, makeHub, prompts } from './helpers.js';

function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 프로젝트 시험 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const h = makeHub();
  const dir = path.join(base, 'agents');
  h.hub.profiles = new Profiles(dir);
  let made = 0;
  const row = (id) => h.store.get('agents', id);
  return {
    h, base, dir,
    // 프로젝트 하나. 폴더는 저마다 다르고 이름만 고른 대로다
    add(name, folder = `폴더${made += 1}`) {
      const root = path.join(base, folder);
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.writeFileSync(path.join(root, 'src', 'a.js'), 'export const a = 1;\n');
      return addProject(h.hub, { path: root, name, consent: true }).id;
    },
    // 담당 하나. mark 는 그 담당에게만 있는 글이다
    lead(project, name, mark, paths = ['src']) {
      const id = addAgent(h.hub, project, { name, area: `${mark} 영역`, paths });
      const { file } = profileOf(h.hub, row(id));
      const text = addItem(h.hub.profiles.read(file), 'rule', { text: `${mark} 규칙`, where: [] });
      h.hub.profiles.write(file, addItem(text, 'fact', { text: `${mark} 사실`, where: ['src/a.js'] }));
      return id;
    },
    file: (id) => profileOf(h.hub, row(id)).file,
    marks: (id) => { const { rule, fact } = profileOf(h.hub, row(id)); return [...rule, ...fact].map((item) => item.text); },
    issue(project, text = '버튼이 안 눌려요') { const id = createIssue(h.hub, { projectId: project, text }); return { id, root: rootOf(h.hub, id).id }; },
    // 담당에게 맡겨 돌게 한다
    give(root, name, extra = {}) {
      h.card(root, 'L1');
      h.ok(root, 'delegate', { assignments: [job(name, ['src'], extra)] });
      h.end(root);
      return h.child(root, name);
    },
    // 한 프로젝트의 담당과 그 파일 전부. 다른 프로젝트를 다룬 뒤에도 그대로인지 견준다
    whole: (project) => agentsOf(h.hub, project).map((agent) => ({ ...agent, text: h.hub.profiles.read(agent.file) })),
  };
}
const own = (mark) => [`${mark} 규칙`, `${mark} 사실`];

test('새 프로젝트는 담당 없이 시작하고, 오너에게 다른 프로젝트의 명단·기억·현황이 보이지 않는다', (t) => {
  const { h, add, lead, issue } = setup(t);
  const [a, b] = [add('가게'), add('가게')];
  lead(a, '화면', '가쪽');
  issue(a, '가쪽 버튼이 안 눌려요');
  assert.equal(agentsOf(h.hub, b).length, 0);
  const { root } = issue(b, '버튼이 안 눌려요');
  assert.match(h.prompt(root), /\[담당 명단\]\n아직 없음/);
  const seen = [h.prompt(root), h.ok(root, 'read_memories', {}), h.ok(root, 'project_status', {}), h.ok(root, 'find_issues', { query: '가쪽 버튼이 안 눌려요' }).replace('가쪽 버튼이 안 눌려요', '')];
  for (const text of seen) assert.ok(!text.includes('가쪽'), text);
  h.card(root, 'L1');
  h.refused(root, 'delegate', { assignments: [job('화면')] }, /'화면' 담당이 없습니다/);
  h.refused(root, 'edit_agent', { agent: '화면', area: '훔친 영역', why: '시험' }, /담당이 없습니다/);
  h.refused(root, 'read_memories', { agent: '화면' }, /담당이 없습니다/);
  assert.deepEqual(stateView(h.hub).agents.map((agent) => agent.projectId), [a]);
  // 같은 이름으로 새로 만들어도 앞의 것을 물려받지 않는다
  h.ok(root, 'propose_agent', { name: '화면', area: '나쪽 영역', paths: ['src'], why: '없음' });
  assert.deepEqual(agentsOf(h.hub, b).map(({ area, rule, fact }) => [area, rule.length, fact.length]), [['나쪽 영역', 0, 0]]);
});

test('같은 이름의 담당이 있어도 맡기기와 기억 저장·찾기가 자기 프로젝트에만 닿는다', (t) => {
  const { h, add, lead, issue, give, marks, whole } = setup(t);
  const [a, b] = [add('가게'), add('가게')];
  const [mine, other] = [lead(a, '화면', '가쪽'), lead(b, '화면', '나쪽')];
  lead(b, '서버', '나쪽 서버');
  const before = whole(b);
  const one = issue(a);
  const id = give(one.root, '화면');
  assert.equal(h.get(id).agent_id, mine);
  assert.match(h.prompt(id), /가쪽 규칙/);
  assert.ok(!h.prompt(id).includes('나쪽'));
  assert.match(h.live(id).spec.system, /가쪽 영역/);
  assert.match(h.ok(id, 'find_memory', { query: '나쪽 서버 사실' }), /^(?!.*나쪽)/s);
  h.ok(id, 'suggest_memory', { items: [{ kind: 'rule', text: '새로 배운 것' }] });
  h.ok(id, 'report', done());
  h.end(id);
  h.ok(one.root, 'accept', { id });
  h.ok(one.root, 'report', { result: 'done', summary: '끝났습니다' });
  h.end(one.root);
  decideMemories(h.hub, one.id, { save: pendingMemories(h.hub, one.id).map((item) => item.id) });
  assert.ok(marks(mine).includes('새로 배운 것'));
  assert.deepEqual(marks(other), own('나쪽'));
  assert.deepEqual(whole(b), before);
});

test('같은 이름의 담당이 있어도 고치기·옮기기·나누기·정리가 자기 프로젝트만 바꾼다', (t) => {
  const { h, add, lead, issue, give, marks, whole } = setup(t);
  const [a, b] = [add('가게'), add('가게')];
  const mine = lead(a, '화면', '가쪽');
  lead(a, '서버', '가쪽 서버');
  const other = lead(b, '화면', '나쪽');
  lead(b, '서버', '나쪽 서버');
  const far = issue(b);
  const farJob = give(far.root, '화면');
  const tidy = (agent, text) => h.store.insert('tidies', { agent_id: agent, issue_id: far.id, status: 'pending', body: { removed: [{ kind: 'fact', text, where: ['src/a.js'] }], added: [] }, created_at: 1 });
  const kept = tidy(other, '나쪽 사실');
  const before = whole(b);
  const why = '시험';
  const { root } = issue(a);
  const id = (name, part) => itemsOf(h.hub.profiles.read(agentsOf(h.hub, a).find((agent) => agent.name === name).file)).find((item) => item.text === part).id;
  const theirs = itemsOf(before[0].text)[0].id;
  h.refused(root, 'move_memories', { from: '화면', memories: [theirs], to: ['서버'], why }, /없는 기억 번호/);
  h.ok(root, 'move_memories', { from: '서버', memories: [id('서버', '가쪽 서버 사실')], to: ['화면'], why });
  h.ok(root, 'edit_agent', { agent: '화면', area: '바뀐 영역', paths: ['docs'], why });
  h.ok(root, 'split_agent', { agent: '화면', why, keep: { name: '큰 화면', area: '큰 것', paths: ['docs'], memories: [] }, others: [{ name: '작은 화면', area: '작은 것', paths: ['src'], memories: [id('화면', '가쪽 사실')] }] });
  assert.deepEqual(agentsOf(h.hub, a).map((agent) => agent.name), ['큰 화면', '서버', '작은 화면']);
  assert.deepEqual(marks(mine), ['가쪽 규칙', '가쪽 서버 사실']);
  assert.deepEqual(whole(b), before);
  assert.equal(h.get(farJob).name, '화면', '저쪽 배정의 이름은 그대로다');
  assert.equal(h.store.get('tidies', kept).status, 'pending', '저쪽의 정리안은 거두지 않는다');
  // 정리
  const mineBefore = whole(a);
  decideTidy(h.hub, kept, true);
  assert.deepEqual(marks(other), ['나쪽 규칙']);
  assert.deepEqual(whole(a), mineBefore);
  // 저쪽에 있는 이름으로도 바꿀 수 있고, 이쪽에 있는 이름만 막는다
  h.ok(root, 'edit_agent', { agent: '큰 화면', name: '화면', why });
  h.refused(root, 'edit_agent', { agent: '화면', name: '서버', why }, /이미 있습니다/);
});

test('프로젝트 이름이 같거나 파일 이름으로 같아지거나 대소문자만 달라도 기억 파일은 따로다', (t) => {
  const { add, lead, file, marks } = setup(t);
  const long = '가'.repeat(80);
  const names = ['Shop', 'Shop', 'shop', 'SHOP', 'Shop?', 'Shop.', ' Shop ', 'Shop (2)', '..', '.', '?', `${long}1`, `${long}2`];
  const agents = names.map((name, index) => lead(add(name), index % 2 ? 'ui' : 'UI', `표시${index}`));
  const files = agents.map(file);
  assert.equal(new Set(files.map((name) => name.toLowerCase())).size, names.length, files.join(', '));
  agents.forEach((id, index) => assert.deepEqual(marks(id), own(`표시${index}`), names[index]));});

test('이름을 바꾸거나 맞바꾸거나, 뺐다가 다시 추가해도 제 기억을 그대로 갖는다', (t) => {
  const { h, base, add, lead, file, marks } = setup(t);
  const [a, b] = [add('가게', '첫째'), add('창고', '둘째')];
  const [one, two] = [lead(a, '화면', '가쪽'), lead(b, '화면', '나쪽')];
  const check = (label, more = []) => {
    const all = [[one, '가쪽'], [two, '나쪽'], ...more];
    for (const [id, mark] of all) assert.deepEqual(marks(id), own(mark), label);
    assert.equal(new Set(all.map(([id]) => file(id).toLowerCase())).size, all.length, label);
  };
  setProject(h.hub, a, { name: '창고' }); check('같은 이름으로');
  setProject(h.hub, b, { name: '가게' }); check('맞바꿈');
  setProject(h.hub, a, { name: '임시' }); setProject(h.hub, b, { name: '창고' }); setProject(h.hub, a, { name: '가게' }); check('다시 맞바꿈');
  // 뺀 프로젝트의 이름을 다른 폴더가 쓴 뒤에 돌아온다
  removeProject(h.hub, a);
  const c = add('가게', '셋째');
  assert.equal(agentsOf(h.hub, c).length, 0, '이름이 같아도 뺀 프로젝트의 담당을 물려받지 않는다');
  const three = lead(c, '화면', '다쪽');
  assert.deepEqual(addProject(h.hub, { path: path.join(base, '첫째'), name: '창고', consent: true }), { id: a, restored: true });
  check('돌아옴', [[three, '다쪽']]);
});

test('담당 폴더나 파일이 지워져 있어도 그 자리를 다른 프로젝트나 다른 담당이 쓰지 않는다', (t) => {
  const { h, dir, add, lead, file, marks } = setup(t);
  const wipe = (id) => fs.rmSync(path.join(dir, path.dirname(h.store.get('agents', id).file)), { recursive: true });
  const [a, b] = [add('Shop'), add('창고')];
  const [one, two] = [lead(a, '화면', '가쪽'), lead(b, '화면', '나쪽')];
  removeProject(h.hub, a);
  wipe(one);
  const three = lead(add('shop'), '화면', '다쪽');
  fs.rmSync(path.join(dir, path.dirname(file(three))), { recursive: true });
  setProject(h.hub, b, { name: 'SHOP' });
  restoreProject(h.hub, a, {});
  const files = [one, two, three].map(file);
  assert.equal(new Set(files.map((name) => name.toLowerCase())).size, 3, files.join(', '));
  assert.deepEqual([marks(one), marks(two)], [[], own('나쪽')], '지워진 것은 빈 채로 시작하고 남의 기억을 읽지 않는다');
  // 한 프로젝트 안에서 파일 이름으로 바꾸면 같아지는 담당
  const four = lead(a, '서버', '라쪽');
  fs.rmSync(path.join(dir, file(four)));
  const five = lead(a, '서버?', '마쪽');
  assert.notEqual(h.store.get('agents', four).file, h.store.get('agents', five).file);
  assert.deepEqual([marks(four), marks(five)], [[], own('마쪽')]);
});

test('담당 파일을 읽지 못하면 빈 기억인 척하지 않고 알리며, 덮어쓰지 않고, 다른 프로젝트의 일은 그대로 돈다', (t) => {
  const { h, dir, add, lead, issue, give, file, marks, whole } = setup(t);
  const [a, b] = [add('가게'), add('창고')];
  const [one, two] = [lead(a, '화면', '가쪽'), lead(b, '화면', '나쪽')];
  lead(a, '서버', '가쪽 서버');
  const before = whole(b);
  const place = path.join(dir, file(one));
  // 잠긴 파일처럼 읽으면 오류가 난다
  fs.renameSync(place, `${place}.치움`); fs.mkdirSync(place);
  const seen = profileView(h.hub, h.store.get('agents', one));
  assert.match(seen.unreadable, /EISDIR|EPERM/);
  assert.match(seen.area, /담당 파일을 읽지 못해 .* 가쪽 영역$/, '지금 화면이 늘 보이는 줄에서도 알 수 있다');
  assert.deepEqual(seen.sections.map((section) => section.items), [[], []], '화면이 읽는 꼴은 그대로다');
  const near = issue(a);
  assert.match(h.prompt(near.root), /- 화면: \[담당 파일을 읽지 못해[\s\S]*가쪽 서버 규칙/);
  const memories = h.ok(near.root, 'read_memories', {});
  assert.match(memories, /\[화면 담당\] 담당 파일을 읽지 못해/);
  assert.match(memories, /\[서버 담당\] 규칙 1개, 사실 1개/);
  h.refused(near.root, 'edit_agent', { agent: '화면', area: '바뀐 영역', why: '시험' }, /읽지 못해 아무것도 바꾸지 않았습니다/);
  assert.equal(h.store.get('agents', one).area, '가쪽 영역');
  const nearJob = give(near.root, '화면');
  assert.match(h.prompt(nearJob), /담당 파일을 읽지 못해 내 규칙과 기억을 볼 수 없다/);
  assert.match(h.live(nearJob).spec.system, /맡은 영역은 가쪽 영역이다/);
  // 읽지 못하는 담당이 앞에서 기다려도 다른 프로젝트의 배정은 시작한다
  assert.match(h.prompt(give(issue(b).root, '화면')), /나쪽 규칙/);
  assert.deepEqual([marks(two), whole(b)], [own('나쪽'), before]);
  h.ok(nearJob, 'suggest_memory', { items: [{ kind: 'rule', text: '새로 배운 것' }] });
  h.ok(nearJob, 'report', done()); h.end(nearJob);
  h.ok(near.root, 'accept', { id: nearJob }); h.ok(near.root, 'report', { result: 'done', summary: '끝' }); h.end(near.root);
  const save = () => decideMemories(h.hub, near.id, { save: pendingMemories(h.hub, near.id).map((item) => item.id) });
  assert.throws(save, /읽지 못해 아무것도 바꾸지 않았습니다/);
  assert.ok(fs.statSync(place).isDirectory(), '읽지 못한 것을 덮어쓰지 않는다');
  // 다시 읽을 수 있으면 앞의 기억 그대로이고, 못 했던 저장도 된다
  fs.rmdirSync(place); fs.renameSync(`${place}.치움`, place);
  save();
  assert.deepEqual(marks(one), ['가쪽 규칙', '새로 배운 것', '가쪽 사실']);
});

test('이름을 바꾸다 끊기거나 폴더를 되돌리지 못해도 기억을 잃은 것처럼 되지 않는다', (t) => {
  const { h, base, dir, add, lead, file, marks } = setup(t);
  const [a, b] = [add('가게', '첫째'), add('창고', '둘째')];
  const [one, two] = [lead(a, '화면', '가쪽'), lead(b, '화면', '나쪽')];
  const restart = () => { h.hub.profiles = new Profiles(dir); };
  const cut = (work) => { assert.throws(() => h.store.tx(() => { work(); throw new Error('꺼짐'); }), /꺼짐/); restart(); };
  const same = (label) => assert.deepEqual([marks(one), marks(two)], [own('가쪽'), own('나쪽')], label);
  cut(() => setProject(h.hub, a, { name: '새 가게' }));
  same('이름 바꾸기');
  assert.deepEqual([file(one), fs.existsSync(path.join(dir, '새 가게')), fs.existsSync(path.join(dir, '.pending.json'))], ['가게/화면.md', false, false]);
  // 다른 이름으로 다시 추가하는 것도 같은 일을 한다
  removeProject(h.hub, a);
  cut(() => addProject(h.hub, { path: path.join(base, '첫째'), name: '돌아온 가게', consent: true }));
  same('다시 추가');
  restoreProject(h.hub, a, {});
  // 되돌리는 것이 잠깐 안 되면 빈 파일을 만들지 않고 기다린다. 그사이 다른 이름을 또 주어도 폴더는 옮기지 않는다
  cut(() => setProject(h.hub, a, { name: '새 가게' }));
  h.hub.profiles.renameFolder = () => false;
  assert.match(profileOf(h.hub, h.store.get('agents', one)).unreadable, /아직 되돌리지 못함/);
  setProject(h.hub, a, { name: '또 다른 이름' });
  assert.deepEqual([fs.existsSync(path.join(dir, '가게')), marks(two)], [false, own('나쪽')]);
  delete h.hub.profiles.renameFolder;
  same('되돌린 뒤');
  // 폴더를 옮기지 못하면 이름만 바뀌고 앞 폴더를 그대로 쓴다
  h.hub.profiles.renameFolder = () => false;
  setProject(h.hub, a, { name: '셋째 이름' });
  delete h.hub.profiles.renameFolder;
  restart(); same('못 옮김');
  assert.equal(file(one), '가게/화면.md');
  // 적어 두는 파일과 이름이 같은 프로젝트가 있어도 그 자리를 쓰지 않아, 다른 프로젝트의 이름 바꾸기가 된다
  const odd = lead(add('.pending.json'), '화면', '다쪽');
  assert.equal(file(odd), '.pending.json (2)/화면.md');
  // 저장까지 했으면 옮긴 채로 남는다. 적어 둔 것을 지우기 전에 꺼져도 같다
  h.hub.profiles.forget = () => { throw new Error('EPERM'); };
  setProject(h.hub, a, { name: '마지막 이름' });
  assert.ok(fs.existsSync(path.join(dir, '.pending.json')));
  restart(); same('저장한 뒤');
  assert.deepEqual([file(one), fs.existsSync(path.join(dir, '.pending.json'))], ['마지막 이름/화면.md', false]);
});

test('기억 저장·정리안 반영·담당 고치기를 하다 꺼져도 앞 상태로 돌아가고, 다시 하면 한 번만 적힌다', (t) => {
  const { h, dir, add, lead, issue, give, marks, whole } = setup(t);
  const [a, b] = [add('가게'), add('가게')];
  const mine = lead(a, '화면', '가쪽');
  lead(b, '화면', '나쪽');
  const { id, root } = issue(a);
  const work = give(root, '화면');
  h.ok(work, 'suggest_memory', { items: [{ kind: 'rule', text: '배운 규칙' }, { kind: 'fact', text: '배운 사실', where: ['src/a.js: a'] }, { kind: 'rule', text: '버릴 것' }] });
  h.ok(work, 'report', done()); h.end(work);
  h.ok(root, 'accept', { id: work }); h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
  const [rule, fact, drop] = pendingMemories(h.hub, id).map((item) => item.id);
  const tidy = h.store.insert('tidies', { agent_id: mine, issue_id: id, status: 'pending', body: { removed: [{ kind: 'rule', text: '배운 규칙', where: [] }], added: [{ kind: 'rule', text: '줄인 규칙', where: [] }] }, created_at: 1 });
  const side = whole(b);
  const file = () => h.hub.profiles.read(h.store.get('agents', mine).file);
  const twice = (run) => {
    const before = [marks(mine), file()];
    assert.throws(() => h.store.tx(() => { run(); throw new Error('꺼짐'); }), /꺼짐/);
    h.hub.profiles = new Profiles(dir);
    assert.deepEqual([marks(mine), file()], before, '저장하지 못한 것은 파일에도 없다');
    run();
    assert.deepEqual([whole(b), fs.existsSync(path.join(dir, '.pending.json'))], [side, false]);
  };
  twice(() => decideMemories(h.hub, id, { save: [rule, fact] }));
  assert.deepEqual(marks(mine), ['가쪽 규칙', '배운 규칙', '가쪽 사실', '배운 사실']);
  twice(() => decideTidy(h.hub, tidy, true));
  assert.deepEqual(marks(mine), ['가쪽 규칙', '줄인 규칙', '가쪽 사실', '배운 사실']);
  twice(() => editAgent(h.hub, mine, { name: '큰 화면', area: '새 영역' }));
  assert.match(file(), /^# 큰 화면 담당\n\n맡은 영역: 새 영역\n/);
  // 앞 버전이 파일에만 적고 꺼진 것을 이어받아도 겹쳐 적지 않는다
  h.hub.profiles.write(h.store.get('agents', mine).file, addItem(file(), 'rule', { text: '버릴 것', where: [] }));
  decideMemories(h.hub, id, { save: [drop] });
  assert.equal(marks(mine).filter((text) => text === '버릴 것').length, 1);
});

test('되돌리기를 기다리는 동안 새로 만든 담당은 풀린 뒤 제 파일을 갖고, 다른 프로젝트는 그동안에도 담당을 만들고 고친다', (t) => {
  t.mock.method(console, 'error', () => {});
  const { h, dir, add, lead, file, marks } = setup(t);
  const [a, b] = [add('가게'), add('창고')];
  const [one, two] = [lead(a, '화면', '가쪽'), lead(b, '화면', '나쪽')];
  assert.throws(() => h.store.tx(() => { setProject(h.hub, a, { name: '새 가게' }); throw new Error('꺼짐'); }), /꺼짐/);
  h.hub.profiles = new Profiles(dir);
  h.hub.profiles.renameFolder = () => false;
  const fresh = addAgent(h.hub, a, { name: '서버', area: '서버 영역' });
  assert.match(profileOf(h.hub, h.store.get('agents', fresh)).unreadable, /아직 되돌리지 못함/);
  assert.equal(fs.existsSync(path.join(dir, '가게')), false, '옛 폴더를 다시 만들지 않는다');
  editAgent(h.hub, two, { area: '고친 영역' });
  const side = lead(b, '서버', '나쪽 서버');
  const other = lead(add('새 프로젝트'), '화면', '다쪽');
  assert.throws(() => editAgent(h.hub, one, { area: '고친 영역' }), /읽지 못해 아무것도 바꾸지 않았습니다/);
  delete h.hub.profiles.renameFolder;
  assert.deepEqual([one, two, side, other, fresh].map(marks), [own('가쪽'), own('나쪽'), own('나쪽 서버'), own('다쪽'), []]);
  assert.deepEqual([file(one), file(fresh), h.store.get('agents', two).area], ['가게/화면.md', '가게/서버.md', '고친 영역']);
});

test('깨진 기록은 내용 그대로 다른 이름으로 남기고, 잠겨서 못 읽는 기록은 그대로 두었다가 되돌린다', (t) => {
  const said = t.mock.method(console, 'error', () => {});
  const { h, dir, add, lead, marks } = setup(t);
  const a = add('가게');
  const one = lead(a, '화면', '가쪽');
  const pending = path.join(dir, '.pending.json');
  const split = (name) => splitAgent(h.hub, one, { keep: { name: '화면', area: 'x', paths: [], memories: [] }, others: [{ name, area: 'x', paths: [], memories: [] }] });
  for (const [index, text] of ['', '\0\0\0\0', '{"token":"끊긴 글","files":[{"file":"가게/화'].entries()) {
    fs.writeFileSync(pending, text);
    h.hub.profiles = new Profiles(dir);
    split(`조각${index}`);
    assert.equal(fs.readFileSync(path.join(dir, `.pending.broken-${index + 1}.json`), 'utf8'), text);
    assert.equal(fs.existsSync(pending), false);
  }
  assert.match(said.mock.calls[0].arguments[0], /broken-1\.json 로 옮겨 두었습니다/);
  // 이름을 바꾸다 꺼진 기록이 잠겨 있으면 치우지 않는다
  assert.throws(() => h.store.tx(() => { setProject(h.hub, a, { name: '새 가게' }); throw new Error('꺼짐'); }), /꺼짐/);
  const kept = fs.readFileSync(pending, 'utf8');
  h.hub.profiles = new Profiles(dir);
  const { readFileSync } = fs;
  const locked = t.mock.method(fs, 'readFileSync', (file, ...rest) => { if (file === pending) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return readFileSync(file, ...rest); });
  assert.match(profileOf(h.hub, h.store.get('agents', one)).unreadable, /아직 되돌리지 못함/);
  assert.throws(() => split('넷째'), /읽지 못해/);
  locked.mock.restore();
  assert.equal(fs.readFileSync(pending, 'utf8'), kept);
  assert.deepEqual(marks(one), own('가쪽'));
  assert.equal(fs.existsSync(path.join(dir, '.pending.broken-4.json')), false);
});

test('리눅스에서는 대소문자만 다른 폴더가 서로 다른 프로젝트다', (t) => {
  const { h, base, add, lead } = setup(t);
  const as = (platform, run) => { const real = process.platform; Object.defineProperty(process, 'platform', { value: platform }); try { return run(); } finally { Object.defineProperty(process, 'platform', { value: real }); } };
  const a = add('가게', 'Shop');
  lead(a, '화면', '가쪽');
  removeProject(h.hub, a);
  const upper = path.join(base, 'SHOP');
  fs.mkdirSync(upper, { recursive: true });
  const other = as('linux', () => addProject(h.hub, { path: upper, consent: true }));
  assert.ok(!other.restored && other.id !== a, '뺀 프로젝트가 대신 돌아오지 않는다');
  assert.equal(agentsOf(h.hub, other.id).length, 0);
  removeProject(h.hub, other.id);
  h.store.run('DELETE FROM projects WHERE id = ?', other.id);
  assert.deepEqual(as('win32', () => addProject(h.hub, { path: upper, consent: true })), { id: a, restored: true });
});

test('문제 찾기·배정 다루기·파일 자리·함께 도는 배정은 프로젝트를 넘지 않는다', (t) => {
  const { h, add, lead, issue, give } = setup(t);
  const [a, b] = [add('가게'), add('가게')];
  lead(a, '화면', '가쪽'); lead(b, '화면', '나쪽');
  const [one, two] = [issue(a, '장바구니 합계가 틀려요'), issue(b, '장바구니 합계가 틀려요')];
  const far = give(two.root, '화면', { goal: '나쪽 목표' });
  const found = h.ok(one.root, 'find_issues', { query: `장바구니 합계 #${far} #${two.id}` });
  assert.ok(!found.includes('나쪽') && !found.includes(`#${far}`) && !found.includes(`#${two.id}`), found);
  h.refused(one.root, 'project_status', { issue: two.id }, /이 프로젝트에 없는/);
  h.refused(one.root, 'save_issue', { sameAs: two.id }, /옮길 수 없습니다/);
  // 사용자가 시켰어도 다른 프로젝트의 배정은 다루지 않는다
  h.end(one.root);
  const { id: message } = sendMessage(h.hub, one.id, { text: `#${far} 멈추고 고쳐` });
  const word = { message: `M${message}`, why: '사용자가 시킴' };
  if (!h.live(one.root)) h.advance(60_000);
  for (const [tool, more] of [['stop_assignment', {}], ['edit_assignment', { goal: '바꾼 목표' }], ['rerun_assignment', {}]]) h.refused(one.root, tool, { id: far, ...word, ...more }, /이 프로젝트의 배정이 아닙니다/);
  assert.deepEqual([h.status(far), h.get(far).goal], ['running', '나쪽 목표']);
  // 두 프로젝트의 같은 파일은 서로 막지 않는다
  const near = give(one.root, '화면', { goal: '가쪽 목표' });
  h.take(far, 'src/a.js');
  h.take(near, 'src/a.js');
  assert.ok(!h.prompt(near).includes('나쪽'));
  assert.match(h.ok(near, 'who_else', {}), /함께 도는 배정이 없습니다/);
});

test('모든 프로젝트가 함께 쓰는 지시문에 한 프로젝트에만 맞는 담당과 경로가 없다', () => {
  for (const [role, text] of Object.entries(prompts)) assert.doesNotMatch(text, /PGAH|업무흐름|설치·저장|AI ?실행|\btest 폴더|server\/|web\/|\.js\b/, role);
  assert.match(prompts.owner, /테스트 담당[^\n]*이름은 프로젝트마다 다를 수 있다/);
});
