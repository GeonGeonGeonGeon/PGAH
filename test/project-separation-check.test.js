// 프로젝트를 추가해 일해도 허브 저장소가 그대로이고 담당·기억·배정이 섞이지 않는지를, 까다로운 상황을 일부러 만들어 따로 검증한다.
// repo-clean 과 project-agents 가 보지 않는 것만 본다: 마구 섞은 순서, 동시에 하기, 도중에 꺼짐, 앞 버전의 자료, 이상한 이름과 설정값.
// 아직 고치지 않은 어긋남은 규칙 번호를 적은 todo 로 남긴다.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { addAgent, createIssue, editAgent, moveMemories, splitAgent } from '../server/core/control.js';
import { addProject, removeProject, restoreProject, setProject } from '../server/core/projects.js';
import { agentsOf, decideMemories, pendingMemories, profileOf, profileView } from '../server/core/memory.js';
import { decideTidy } from '../server/core/tidy.js';
import { RuleError, rootOf } from '../server/core/states.js';
import { applyUndo } from '../server/core/undo.js';
import { Profiles, addItem, itemsOf } from '../server/files/profiles.js';
import { copyHub } from './copy.js';
import { done, job, makeHub } from './helpers.js';
import { clear, makeLab, until } from './lab.js';
import { freePort, ownHealth } from './port.js';
import { OWNER } from './scripts.js';
import { makeInstall } from './update-lab.js';

const SOURCE = path.join(import.meta.dirname, '..');
const BEFORE = '91e355c'; // 다섯 곳을 고치기 바로 앞의 커밋
const known = spawnSync('git', ['cat-file', '-e', `${BEFORE}^{commit}`], { cwd: SOURCE, windowsHide: true }).status === 0;
// 허브가 켠 AI 가 시험을 돌리면 커밋을 막는 설정이 물려 온다. 임시 저장소에서 도는 것에만 빼고 준다.
const tempEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_CONFIG_/i.test(key)));
const WAIT = 90_000;

// ── 진짜 폴더에 담당 파일을 두는 허브 ──
function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 나눔 시험 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const h = makeHub();
  const dir = path.join(base, 'agents');
  h.hub.profiles = new Profiles(dir);
  let made = 0;
  const row = (id) => h.store.get('agents', id);
  const learn = (id, text) => { const { file } = profileOf(h.hub, row(id)); h.hub.profiles.write(file, addItem(h.hub.profiles.read(file), 'rule', { text, where: [] })); };
  return {
    h, base, dir, row, learn,
    add(name) {
      const root = path.join(base, `p${made += 1}`);
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      return addProject(h.hub, { path: root, name, consent: true }).id;
    },
    lead(project, name, mark) {
      const id = addAgent(h.hub, project, { name, area: `${mark} 영역`, paths: ['src'] });
      learn(id, mark);
      return id;
    },
    marks: (id) => profileOf(h.hub, row(id)).rule.map((item) => item.text),
    issue(project, text = '고쳐 주세요') { const id = createIssue(h.hub, { projectId: project, text }); return { id, root: rootOf(h.hub, id).id }; },
    give(root, name, extra = {}) { h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job(name, ['src'], extra)] }); h.end(root); return h.child(root, name); },
  };
}

test('이상하거나 아주 긴 이름의 프로젝트와 담당도 저마다 제 기억을 갖고, 이름을 바꾸고 뺐다 넣어도 같다', (t) => {
  const { h, base, add, lead, marks, row } = setup(t);
  const names = ['CON', 'nul', 'com1', '😀', '<>', '../..', '..\\..\\x', 'C:\\x', '가게', '가게'.normalize('NFD'), 'a%20b', '-rf', '‮abc', 'a​', 'a', "x'; DROP TABLE agents;--",
    `${'a'.repeat(79)} b`, `${'a'.repeat(79)}.b`, 'a'.repeat(79), `${'가'.repeat(79)}😀끝`, '나'.repeat(5000), '.pending.json'];
  const all = names.map((name, index) => { const project = add(name); return { project, name, ids: [lead(project, name, `표시${index}`), lead(project, `${name}?`, `옆${index}`)], own: [[`표시${index}`], [`옆${index}`]] }; });
  const check = (label) => {
    for (const { ids, own, name } of all) assert.deepEqual(ids.map(marks), own, `${label}: ${name.slice(0, 20)}`);
    const files = all.flatMap(({ ids }) => ids.map((id) => row(id).file.toLowerCase()));
    assert.equal(new Set(files).size, files.length, label);
    for (const file of files) assert.ok(path.join(base, 'agents', file).startsWith(path.join(base, 'agents') + path.sep), `담당 폴더 밖: ${file}`);
  };
  check('처음');
  // 이름을 한 칸씩 돌려 준다
  all.forEach(({ project }, index) => setProject(h.hub, project, { name: names[(index + 1) % names.length] }));
  check('돌려 바꿈');
  for (const { project } of all) removeProject(h.hub, project);
  for (const { project } of [...all].reverse()) restoreProject(h.hub, project, { consent: true, name: '모두 같은 이름' });
  check('뺐다가 같은 이름으로 넣음');
});

// 되풀이할 수 있는 난수
const dice = (seed) => { let x = seed; return (n) => { x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff; return (x >> 8) % n; }; };

test('이름이 겹치는 프로젝트 여럿에서 만들기·이름 바꾸기·빼고 넣기·옮기기·나누기·폴더 지우기를 마구 섞어도 섞이지 않는다', { timeout: 120_000 }, (t) => {
  const NAMES = ['가게', '가게?', 'Shop', 'shop', 'SHOP.', '가게 (2)'];
  const LEADS = ['화면', '화면?', 'UI', 'ui', '서버'];
  for (const seed of [1, 22, 333, 4444, 55555, 666666]) {
    const s = setup(t);
    const { h } = s;
    const roll = dice(seed);
    const pick = (list) => list[roll(list.length)];
    const projects = []; // { id, out, agents: Map(번호 → 있어야 할 기억) }
    const trail = [];
    let mark = 0;
    // 규칙에 걸려 거절된 것은 아무것도 바꾸지 않아야 한다
    const tried = (work) => { try { work(); return true; } catch (error) { if (error instanceof RuleError || /UNIQUE/.test(error.message)) return false; throw error; } };
    const steps = {
      프로젝트: () => { if (projects.length < 6) projects.push({ id: s.add(pick(NAMES)), out: false, agents: new Map() }); },
      담당: (p) => { const name = pick(LEADS); mark += 1; tried(() => { const id = s.lead(p.id, name, `${p.id}-${mark}`); p.agents.set(id, [`${p.id}-${mark}`]); }); },
      기억: (p, id) => { mark += 1; s.learn(id, `${p.id}-${mark}`); p.agents.get(id).push(`${p.id}-${mark}`); },
      프로젝트이름: (p) => { if (!p.out) setProject(h.hub, p.id, { name: pick(NAMES) }); },
      담당이름: (p, id) => { tried(() => editAgent(h.hub, id, { name: pick(LEADS) })); },
      빼기: (p) => { if (!p.out) { removeProject(h.hub, p.id); p.out = true; } },
      넣기: (p) => { if (p.out) { restoreProject(h.hub, p.id, { consent: true, name: pick(NAMES) }); p.out = false; } },
      옮기기: (p, id) => {
        const to = pick([...p.agents.keys()]);
        const items = itemsOf(h.hub.profiles.read(profileOf(h.hub, s.row(id)).file));
        if (to === id || !items.length) return;
        const item = pick(items);
        moveMemories(h.hub, id, [to], [item.id]);
        p.agents.set(id, p.agents.get(id).filter((text) => text !== item.text));
        if (!p.agents.get(to).includes(item.text)) p.agents.get(to).push(item.text);
      },
      나누기: (p, id) => {
        const { name, area, file } = profileOf(h.hub, s.row(id));
        const items = itemsOf(h.hub.profiles.read(file));
        const taken = items.slice(0, 1);
        mark += 1;
        const fresh = `조각${mark}`;
        splitAgent(h.hub, id, { keep: { name, area, paths: ['src'], memories: [] }, others: [{ name: fresh, area: '조각', paths: ['src'], memories: taken.map((item) => item.id) }] });
        p.agents.set(h.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', p.id, fresh).id, taken.map((item) => item.text));
        p.agents.set(id, p.agents.get(id).filter((text) => !taken.some((item) => item.text === text)));
      },
      폴더지우기: (p, id) => {
        const folder = path.dirname(s.row(id).file);
        fs.rmSync(path.join(s.dir, folder), { recursive: true, force: true });
        for (const agent of p.agents.keys()) p.agents.set(agent, []);
      },
    };
    const needsAgent = new Set(['기억', '담당이름', '옮기기', '나누기', '폴더지우기']);
    for (let turn = 0; turn < 300; turn += 1) {
      const name = pick(Object.keys(steps));
      if (name !== '프로젝트' && !projects.length) continue;
      const p = name === '프로젝트' ? null : pick(projects);
      if (needsAgent.has(name) && !p.agents.size) continue;
      const id = needsAgent.has(name) ? pick([...p.agents.keys()]) : null;
      trail.push(`${name} ${p?.id ?? ''} ${id ?? ''}`);
      steps[name](p, id);
      const where = `시작값 ${seed}, ${turn}번째\n${trail.slice(-8).join('\n')}`;
      const files = h.store.all('SELECT file FROM agents').map((item) => item.file.toLowerCase());
      assert.equal(new Set(files).size, files.length, `파일이 겹침 · ${where}`);
      // 담당을 읽으면 지워진 파일이 바로 다시 생긴다. 지워진 채로 다른 일이 이어지게 띄엄띄엄 읽는다
      if (roll(15) && turn < 299) continue;
      for (const { id: project, agents } of projects) {
        const seen = agentsOf(h.hub, project);
        assert.deepEqual(seen.map((agent) => agent.id), [...agents.keys()].sort((a, b) => a - b), where);
        for (const agent of seen) assert.deepEqual(agent.rule.map((item) => item.text).sort(), [...agents.get(agent.id)].sort(), `담당 ${agent.id} · ${where}`);
      }
    }
  }
});

test('다른 프로젝트의 배정·질문·기억·되돌리기 번호를 넣은 요청은 거절하거나 아무것도 바꾸지 않는다', (t) => {
  const s = setup(t);
  const { h } = s;
  const [a, b] = [s.add('가게'), s.add('가게')];
  s.lead(a, '화면', '가쪽'); s.lead(b, '화면', '나쪽'); s.lead(b, '서버', '나쪽 서버');
  const [one, two, three] = [s.issue(a), s.issue(b), s.issue(b)];
  const [near, far, asking] = [s.give(one.root, '화면'), s.give(two.root, '화면'), s.give(three.root, '화면')];
  // 저쪽: 하나는 보고하고 기억을 제안했고, 하나는 위에 물었다
  h.ok(far, 'suggest_memory', { items: [{ kind: 'rule', text: '나쪽이 배운 것' }] });
  h.ok(far, 'report', done('나쪽 보고')); h.end(far);
  h.ok(asking, 'ask_up', { questions: [{ text: '나쪽 색은?', why: '애매함', options: ['빨강', '파랑'] }] }); h.end(asking);
  const question = h.store.one("SELECT * FROM questions WHERE status = 'open'");
  h.ok(near, 'report', done()); h.end(near);
  const whole = () => JSON.stringify([['assignments', 'issue_id <> ?'], ['reports', '? > 0'], ['questions', '? > 0'], ['memories', '? > 0'], ['agents', '? > 0']].map(([table, where]) => h.store.all(`SELECT * FROM ${table} WHERE ${where}`, one.id)));
  const before = whole();
  for (const [tool, args] of [
    ['accept', { id: far }], ['send_back', { id: far, reason: '다시' }], ['read_report', { id: far }], ['answer', { id: `Q${question.id}`, answer: '빨강', basis: '없음' }],
    ['stop_assignment', { id: far, why: '시험' }], ['edit_assignment', { id: asking, why: '시험', goal: '바꿈' }], ['rerun_assignment', { id: asking, why: '시험' }],
    ['raise_failure', { id: asking, cause: '시험', smaller: job('화면') }], ['delegate', { assignments: [job('서버')] }], ['read_memories', { agent: '서버' }],
    ['edit_agent', { agent: '서버', area: '훔침', why: '시험' }], ['move_memories', { from: '화면', memories: ['00000000'], to: ['서버'], why: '시험' }],
    ['split_agent', { agent: '서버', why: '시험', keep: { name: '서버', area: 'x', paths: ['src'], memories: [] }, others: [{ name: '새', area: 'x', paths: ['src'], memories: [] }] }],
  ]) assert.ok(!h.refused(one.root, tool, args).includes('나쪽 보고'), tool);
  h.ok(two.root, 'accept', { id: far }); h.ok(two.root, 'report', { result: 'done', summary: '끝' }); h.end(two.root);
  const [memory] = pendingMemories(h.hub, two.id);
  assert.ok(memory);
  assert.throws(() => decideMemories(h.hub, one.id, { save: [memory.id] }), /이미 정했거나 없는 기억/);
  assert.equal(h.store.get('memories', memory.id).status, 'pending');
  h.store.insert('snapshots', { issue_id: two.id, assignment_id: far, run_id: h.store.one('SELECT id FROM runs WHERE assignment_id = ?', far).id, path: 'src/a.js', before_hash: null, after_hash: 'x', created_at: 1 });
  try { applyUndo(h.hub, { issueId: one.id, assignmentId: far }); } catch (error) { assert.ok(error instanceof RuleError, error.message); }
  assert.equal(h.store.one('SELECT undo_id FROM snapshots').undo_id, null, '저쪽 변경을 되돌리지 않는다');
  assert.ok(before.includes('나쪽 보고'));
  assert.deepEqual(agentsOf(h.hub, b).map(({ name, area }) => [name, area]), [['화면', '나쪽 영역'], ['서버', '나쪽 서버 영역']]);
  assert.deepEqual([h.status(asking), h.store.get('questions', question.id).status], ['waiting_answer', 'open']);
});

test('한 프로젝트의 담당 파일을 읽지 못해도 다른 프로젝트의 담당은 보인다', (t) => {
  const { h, dir, add, lead, row } = setup(t);
  const [one, two] = [lead(add('가게'), '화면', '가쪽'), lead(add('창고'), '화면', '나쪽')];
  const file = path.join(dir, row(one).file);
  fs.rmSync(file); fs.mkdirSync(file); // 잠긴 파일처럼 읽으면 오류가 난다
  // 화면이 부르는 /api/profiles 와 같은 일
  const seen = h.store.all('SELECT * FROM agents ORDER BY id').map((agent) => profileView(h.hub, agent));
  assert.ok(seen.some((item) => item.id === two));
});

test('여러 파일을 쓰다 끊긴 뒤 켜자마자 프로젝트 이름을 바꿔도 기억이 남는다', (t) => {
  const { h, dir, add, lead, row, marks } = setup(t);
  const project = add('가게');
  const id = lead(project, '화면', '가쪽');
  const { file } = row(id);
  const text = h.hub.profiles.read(file);
  h.hub.profiles.writeAll([{ file: '가게/새.md', text }, { file, text: text.replace('- 가쪽', '') }], '저장하지 못한 표시');
  h.hub.profiles = new Profiles(dir); // 다시 켬
  setProject(h.hub, project, { name: '창고' });
  assert.deepEqual(marks(id), ['가쪽']);
});

// ── 꺼지는 순간을 빠짐없이 ── 파일을 바꾸는 일마다 그 바로 앞에서 끊는다. 끊긴 뒤의 일은 모두 실패한다
class Cut extends Profiles {
  dead = false;
  constructor(dir, left = Infinity) { super(dir); this.left = left; }
  #step() { if (this.dead || this.left <= 0) { this.dead = true; throw new Error('꺼짐'); } this.left -= 1; }
  write(file, text) { this.#step(); super.write(file, text); }
  remove(file) { this.#step(); super.remove(file); }
  renameFolder(from, to) { this.#step(); return super.renameFolder(from, to); }
}
const quiet = (t) => t.mock.method(console, 'error', () => {}); // 되돌리지 못했다는 알림
// left 번 만에 끊는다. LAST 면 파일은 다 바꾸고 DB 에 저장하기 바로 앞에서 끊는다. saved 는 저장까지 했는지
const LAST = '저장 바로 앞';
function cutAt({ h, dir }, left, work) {
  const profiles = new Cut(dir, left === LAST ? Infinity : left);
  h.hub.profiles = profiles;
  try { h.store.tx(() => { work(); profiles.dead ||= left === LAST; if (profiles.dead) throw new Error('꺼짐'); }); } catch (error) { if (!profiles.dead) throw error; return { dead: true, saved: false }; }
  return { dead: profiles.dead, saved: true };
}

test('이름 바꾸기·나누기·옮기기의 어느 순간에 꺼지고, 되돌리다 또 꺼져도 앞 상태이거나 다 바뀐 상태다', { timeout: 120_000 }, (t) => {
  quiet(t);
  const names = (s, project) => agentsOf(s.h.hub, project).map((agent) => [agent.name, agent.unreadable ?? agent.rule.map((item) => item.text).sort()]);
  const old = [['화면', ['가1', '가2']], ['서버', ['가3']]];
  const works = {
    '이름 바꾸기': { run: (s, a) => setProject(s.h.hub, a, { name: '새 이름' }), next: old, folders: ['가게', '새 이름'] },
    '있는 폴더의 이름으로 바꾸기': { run: (s, a) => setProject(s.h.hub, a, { name: '남은 폴더' }), next: old, folders: ['가게', '가게'] },
    '옆 프로젝트의 이름으로 바꾸기': { run: (s, a) => setProject(s.h.hub, a, { name: '창고' }), next: old, folders: ['가게', '가게'] },
    '나누기': { run: (s, a, [one, , ids]) => splitAgent(s.h.hub, one, { keep: { name: '화면', area: '남은 것', paths: ['src'], memories: [] }, others: [{ name: '조각', area: '조각', paths: ['src'], memories: [ids[0]] }] }), next: [['화면', ['가2']], ['서버', ['가3']], ['조각', ['가1']]], folders: ['가게', '가게'] },
    '옮기기': { run: (s, a, [one, two, ids]) => moveMemories(s.h.hub, one, [two], [ids[0]]), next: [['화면', ['가2']], ['서버', ['가1', '가3']]], folders: ['가게', '가게'] },
  };
  let count = 0;
  for (const [label, { run, next, folders }] of Object.entries(works)) {
    for (let first = LAST, more = true; more; first = first === LAST ? 0 : first + 1) {
      for (let second = 0, again = true; again; second += 1) {
        const s = setup(t);
        const [a, b] = [s.add('가게'), s.add('창고')];
        const [one, two] = [s.lead(a, '화면', '가1'), s.lead(a, '서버', '가3')];
        s.learn(one, '가2'); s.lead(b, '화면', '나쪽');
        fs.mkdirSync(path.join(s.dir, '남은 폴더')); fs.writeFileSync(path.join(s.dir, '남은 폴더', '화면.md'), '- 남의 글');
        const ids = itemsOf(s.h.hub.profiles.read(s.row(one).file)).map((item) => item.id);
        const { dead, saved } = cutAt(s, first, () => run(s, a, [one, two, ids]));
        more = dead;
        // 다시 켜서 되돌리는 도중에 또 꺼진다
        const boot = new Cut(s.dir, second);
        s.h.hub.profiles = boot;
        names(s, a); names(s, b);
        again = boot.dead;
        s.h.hub.profiles = new Profiles(s.dir);
        const where = `${label}: ${first}(몇 번째)에 꺼지고 되돌리다 ${second}번째에 또 꺼짐`;
        assert.deepEqual(names(s, a), saved ? next : old, where);
        assert.deepEqual(names(s, b), [['화면', ['나쪽']]], where);
        const files = fs.readdirSync(s.dir, { recursive: true }).filter((name) => /\.(md|json)$/.test(name)).map((name) => name.replace(/\\/g, '/')).sort();
        assert.deepEqual(files, [...s.h.store.all('SELECT file FROM agents').map((agent) => agent.file), '남은 폴더/화면.md'].sort(), `${where}: 남거나 빠진 파일`);
        assert.equal(path.posix.dirname(s.row(one).file), folders[Number(saved)], where);
        assert.equal(fs.readFileSync(path.join(s.dir, '남은 폴더', '화면.md'), 'utf8'), '- 남의 글', where);
        count += 1;
      }
    }
  }
  assert.ok(count >= 30, `끊어 본 순간 ${count}개`);
});

test('이름이 겹치는 프로젝트들에서 이름 바꾸기·기억 저장·나누기·옮기기를 이어 하다 아무 때나 꺼져도 기억이 사라지거나 섞이지 않는다', { timeout: 120_000 }, (t) => {
  quiet(t);
  const NAMES = ['가게', '창고', 'Shop', 'shop', '가게 (2)'];
  let deaths = 0;
  for (const seed of [7, 77, 777, 7777, 77777]) {
    const s = setup(t);
    const { h } = s;
    const roll = dice(seed);
    const pick = (list) => list[roll(list.length)];
    const projects = [0, 1, 2, 3].map((index) => ({ id: s.add(NAMES[index % 2]), agents: new Map() }));
    for (const p of projects) for (const name of ['화면', '서버']) p.agents.set(s.lead(p.id, name, `${p.id}-${name}`), [`${p.id}-${name}`]);
    const trail = [];
    let mark = 0;
    for (let turn = 0; turn < 250; turn += 1) {
      const p = pick(projects);
      const id = pick([...p.agents.keys()]);
      const kind = pick(['이름', '이름', '기억', '나누기', '옮기기']);
      let apply = () => {};
      let work;
      mark += 1;
      if (kind === '이름') { const name = pick(NAMES); work = () => setProject(h.hub, p.id, { name }); }
      if (kind === '기억') { const text = `${p.id}-${mark}`; work = () => s.learn(id, text); apply = () => p.agents.get(id).push(text); }
      if (kind === '나누기' || kind === '옮기기') {
        const text = p.agents.get(id)[0];
        const to = pick([...p.agents.keys()].filter((other) => other !== id));
        if (!text || (kind === '나누기' && p.agents.size > 5)) continue;
        const idOf = () => { const agent = profileOf(h.hub, s.row(id)); return agent.unreadable ? '00000000' : itemsOf(h.hub.profiles.read(agent.file)).find((item) => item.text === text).id; };
        const name = `조각${mark}`;
        work = kind === '옮기기' ? () => moveMemories(h.hub, id, [to], [idOf()]) : () => { const { name: own, area } = s.row(id); splitAgent(h.hub, id, { keep: { name: own, area, paths: ['src'], memories: [] }, others: [{ name, area: '조각', paths: ['src'], memories: [idOf()] }] }); };
        apply = () => {
          p.agents.set(id, p.agents.get(id).filter((item) => item !== text));
          if (kind === '옮기기') p.agents.get(to).push(text); else p.agents.set(h.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', p.id, name).id, [text]);
        };
      }
      const { dead, saved } = cutAt(s, pick([Infinity, Infinity, kind === '기억' ? 0 : LAST, roll(5)]), work); // 기억 저장은 파일 하나만 쓰고 끝이라 저장 앞이 따로 없다
      trail.push(`${kind} ${p.id} ${id}${dead ? ` 꺼짐(${saved ? '저장함' : '저장 못 함'})` : ''}`);
      if (saved) apply();
      deaths += Number(dead);
      if (roll(4) && turn < 249) continue; // 읽어 보지 않고 바로 다음 일을 하기도 한다
      h.hub.profiles = new Profiles(s.dir);
      for (const { id: project, agents } of projects) for (const agent of agentsOf(h.hub, project)) assert.deepEqual([agent.unreadable, agent.rule.map((item) => item.text).sort()], [undefined, [...agents.get(agent.id)].sort()], `시작값 ${seed}, ${turn}번째, 담당 ${agent.id}\n${trail.slice(-8).join('\n')}`);
      assert.equal(fs.existsSync(path.join(s.dir, '.pending.json')), false);
    }
  }
  assert.ok(deaths > 100, `꺼진 횟수 ${deaths}`);
});

// 받아들인 배정에서 나온 기억 제안을 만든다. list 는 [담당, 글]. 제안의 번호들을 돌려준다
function propose({ h }, { id: issueId, root }, list) {
  return list.map(([agent, text]) => {
    const assignment = h.store.insert('assignments', { issue_id: issueId, parent_id: root, role: 'lead', agent_id: agent, name: h.store.get('agents', agent).name, goal: '일', status: 'accepted', created_at: 1, updated_at: 1 });
    return h.store.insert('memories', { agent_id: agent, issue_id: issueId, assignment_id: assignment, kind: 'rule', text, where: [], created_at: 1 });
  });
}
const pendingTidy = ({ h }, agent, issueId, gone, fresh) => h.store.insert('tidies', { agent_id: agent, issue_id: issueId, status: 'pending', created_at: 1, body: { removed: [{ kind: 'rule', text: gone, where: [] }], added: [{ kind: 'rule', text: fresh, where: [] }] } });

test('여러 기억 저장·정리안 반영·담당 고치기의 어느 순간에 두 번 꺼지고 그사이 사용자가 파일을 고쳐도, 사라지거나 두 번 적히지 않고 다시 하면 된다', { timeout: 120_000 }, (t) => {
  quiet(t);
  const old = { 화면: ['가1', '가2'], 서버: ['가3'] };
  const works = {
    저장: { next: { 화면: ['가1', '가2', '새1', '새2'], 서버: ['가3', '새3'] }, ready: (s, issue, one, two) => { const [a, b, no, c] = propose(s, issue, [[one, '새1'], [one, '새2'], [one, '버림'], [two, '새3']]); return () => decideMemories(s.h.hub, issue.id, { save: [a, b, c], drop: [no] }); } },
    정리: { next: { 화면: ['가2', '줄임'], 서버: ['가3'] }, ready: (s, issue, one) => { const id = pendingTidy(s, one, issue.id, '가1', '줄임'); return () => decideTidy(s.h.hub, id, true); } },
    고치기: { next: old, ready: (s, issue, one) => () => editAgent(s.h.hub, one, { name: '큰 화면', area: '새 영역', paths: ['docs'] }) },
  };
  // 메모장은 BOM 과 윈도우 줄바꿈으로 저장하기도 한다
  const hands = { '그대로': null, '한 줄 더함': (text) => addItem(text, 'rule', { text: '손으로', where: [] }), '메모장으로 저장': (text) => `\uFEFF${addItem(text, 'rule', { text: '손으로', where: [] }).replaceAll('\n', '\r\n')}내 메모\r\n` };
  let count = 0;
  for (const [label, { next, ready }] of Object.entries(works)) for (const [hand, change] of Object.entries(hands)) {
    for (let first = LAST, more = true; more; first = first === LAST ? 0 : first + 1) for (let second = 0, again = true; again; second += 1) {
      const s = setup(t);
      const [a, b] = [s.add('가게'), s.add('가게')];
      const [one, two, side] = [s.lead(a, '화면', '가1'), s.lead(a, '서버', '가3'), s.lead(b, '화면', '나쪽')];
      s.learn(one, '가2');
      const work = ready(s, s.issue(a), one, two);
      const place = path.join(s.dir, s.row(one).file);
      const [before, beforeSide] = [fs.readFileSync(place, 'utf8'), s.h.hub.profiles.read(s.row(side).file)];
      const { dead, saved } = cutAt(s, first, work);
      more = dead;
      if (change) fs.writeFileSync(place, change(fs.readFileSync(place, 'utf8'))); // 꺼져 있는 동안 고친다
      const boot = new Cut(s.dir, second);
      s.h.hub.profiles = boot;
      s.marks(one); s.marks(two);
      again = boot.dead;
      s.h.hub.profiles = new Profiles(s.dir);
      const where = `${label} · ${hand}: ${first}(몇 번째)에 꺼지고 되돌리다 ${second}번째에 또 꺼짐`;
      const mine = change ? ['손으로'] : [];
      const once = (list) => assert.equal(new Set(list).size, list.length, `${where}: 두 번 적힘 ${list}`);
      const same = (want) => assert.deepEqual([s.marks(one).sort(), s.marks(two)], [[...want.화면, ...mine].sort(), want.서버], where);
      if (saved) same(next);
      else {
        const seen = s.marks(one);
        once(seen);
        for (const text of [...old.화면, ...mine]) assert.ok(seen.includes(text), `${where}: ${text} 가 사라짐`);
        assert.ok(seen.every((text) => [...old.화면, ...next.화면, ...mine].includes(text)), where);
        assert.deepEqual(s.marks(two), old.서버, where);
        if (!change) assert.equal(fs.readFileSync(place, 'utf8'), before, `${where}: 글자 그대로 돌아온다`);
        work();
        same(next);
      }
      if (label === '고치기') assert.deepEqual([s.row(one).name, profileOf(s.h.hub, s.row(one)).area, s.row(one).paths], ['큰 화면', '새 영역', ['docs']], where);
      if (hand === '메모장으로 저장') assert.match(fs.readFileSync(place, 'utf8'), /내 메모/, where);
      assert.deepEqual([s.h.hub.profiles.read(s.row(side).file), fs.existsSync(path.join(s.dir, '.pending.json'))], [beforeSide, false], where);
      count += 1;
    }
  }
  assert.ok(count >= 60, `끊어 본 순간 ${count}개`);
});

test('프로젝트 여럿에서 기억 저장·버리기·정리·고치기·이름 바꾸기·옮기기·나누기·손으로 고치기를 이어 하다 아무 때나 꺼져도 담당마다 제 기억이 한 번씩만 있다', { timeout: 120_000 }, (t) => {
  quiet(t);
  let deaths = 0;
  for (const seed of [3, 33, 333, 3333, 33333]) {
    const s = setup(t);
    const { h } = s;
    const roll = dice(seed);
    const pick = (list) => list[roll(list.length)];
    const projects = ['가게', '가게', '창고'].map((name) => { const id = s.add(name); return { id, issue: s.issue(id), agents: new Map() }; });
    for (const p of projects) for (const name of ['화면', '서버']) p.agents.set(s.lead(p.id, name, `${p.id}-${name}`), { area: `${p.id}-${name} 영역`, list: [`${p.id}-${name}`] });
    const trail = [];
    let mark = 0;
    for (let turn = 0; turn < 260; turn += 1) {
      const p = pick(projects);
      const id = pick([...p.agents.keys()]);
      const me = p.agents.get(id);
      const other = pick([...p.agents.keys()].filter((item) => item !== id));
      const kind = pick(['저장', '저장', '저장', '정리', '고치기', '이름', '옮기기', '나누기', '손']);
      const [fresh, text] = [`${p.id}-${mark += 1}`, me.list[0]];
      const idOf = () => { const agent = profileOf(h.hub, s.row(id)); return agent.unreadable ? '00000000' : itemsOf(h.hub.profiles.read(agent.file)).find((item) => item.text === text).id; };
      let [work, apply] = [null, () => {}];
      if (kind === '저장') {
        const ids = propose(s, p.issue, [[id, fresh], [id, `${fresh}둘`], [other, `${fresh}옆`], [id, `${fresh}버림`]]);
        work = () => decideMemories(h.hub, p.issue.id, { save: ids.slice(0, 3), drop: ids.slice(3) });
        apply = () => { me.list.push(fresh, `${fresh}둘`); p.agents.get(other).list.push(`${fresh}옆`); };
      }
      if (kind === '정리' && text) { const tidy = pendingTidy(s, id, p.issue.id, text, fresh); work = () => decideTidy(h.hub, tidy, true); apply = () => { me.list = [...me.list.filter((item) => item !== text), fresh]; }; }
      if (kind === '고치기') { work = () => editAgent(h.hub, id, { area: fresh }); apply = () => { me.area = fresh; }; }
      if (kind === '이름') { const name = pick(['가게', '창고', '셋째']); work = () => setProject(h.hub, p.id, { name }); }
      if (kind === '옮기기' && text) { work = () => moveMemories(h.hub, id, [other], [idOf()]); apply = () => { me.list = me.list.filter((item) => item !== text); p.agents.get(other).list.push(text); }; }
      if (kind === '나누기' && text && p.agents.size < 5) {
        const { name, area } = s.row(id);
        work = () => splitAgent(h.hub, id, { keep: { name, area, paths: ['src'], memories: [] }, others: [{ name: `조각${mark}`, area: '조각', paths: ['src'], memories: [idOf()] }] });
        apply = () => { me.list = me.list.filter((item) => item !== text); me.area = area; p.agents.set(h.store.one('SELECT id FROM agents WHERE project_id = ? AND name = ?', p.id, `조각${mark}`).id, { area: '조각', list: [text] }); };
      }
      if (kind === '손') {
        h.hub.profiles = new Profiles(s.dir);
        const place = path.join(s.dir, profileOf(h.hub, s.row(id)).file);
        fs.writeFileSync(place, addItem(fs.readFileSync(place, 'utf8'), 'rule', { text: fresh, where: [] }));
        me.list.push(fresh);
      }
      if (work) {
        const { dead, saved } = cutAt(s, pick([Infinity, Infinity, LAST, roll(6)]), work);
        trail.push(`${kind} ${p.id} ${id}${dead ? ` 꺼짐(${saved ? '저장함' : '저장 못 함'})` : ''}`);
        deaths += Number(dead);
        if (saved) apply();
      }
      if (roll(4) && turn < 259) continue;
      h.hub.profiles = new Profiles(s.dir);
      for (const { id: project, agents } of projects) for (const agent of agentsOf(h.hub, project)) assert.deepEqual([agent.area, agent.rule.map((item) => item.text).sort()], [agents.get(agent.id).area, [...agents.get(agent.id).list].sort()], `시작값 ${seed}, ${turn}번째, 담당 ${agent.id}\n${trail.slice(-8).join('\n')}`);
    }
  }
  assert.ok(deaths > 100, `꺼진 횟수 ${deaths}`);
});

test('앞 버전이 쓰다 만 기록 파일도 새 코드가 읽어 되돌리고, 그 뒤의 이름 바꾸기가 된다', { skip: !known && '앞 커밋이 없는 저장소' }, async (t) => {
  const s = setup(t);
  const old = path.join(s.base, '앞 버전');
  fs.mkdirSync(old);
  for (const [name, args, cwd] of [['git', ['archive', '-o', path.join(old, 'old.tar'), BEFORE, 'server', 'package.json'], SOURCE], ['tar', ['-xf', 'old.tar'], old]]) { const { status, stderr } = spawnSync(name, args, { cwd, encoding: 'utf8', windowsHide: true }); assert.equal(status, 0, stderr); }
  const { Profiles: Old } = await import(pathToFileURL(path.join(old, 'server', 'files', 'profiles.js')));
  const project = s.add('가게');
  const id = s.lead(project, '화면', '가쪽');
  const { file } = s.row(id);
  const text = s.h.hub.profiles.read(file);
  new Old(s.dir).writeAll([{ file: '가게/조각.md', text }, { file, text: text.replace('- 가쪽', '') }], '저장하지 못한 표시');
  s.h.hub.profiles = new Profiles(s.dir);
  setProject(s.h.hub, project, { name: '창고' });
  assert.deepEqual([s.marks(id), s.row(id).file, fs.readdirSync(s.dir, { recursive: true }).sort()], [['가쪽'], '창고/화면.md', ['창고', path.join('창고', '화면.md')].sort()]);
});

// ── 다른 프로그램이 진짜로 잠근 파일 ── 함께 읽기도 막고 연다. 돌려준 함수를 부르면 놓는다
const windows = { skip: process.platform !== 'win32' && '윈도우 전용: 다른 프로그램이 연 파일을 바꿀 수 없는 것은 윈도우의 파일 잠금이다' };
const lock = (file) => new Promise((resolve, reject) => {
  const holder = spawn('powershell.exe', ['-NoProfile', '-Command', "$f = [IO.File]::Open($env:LOCK_FILE, 'Open', 'ReadWrite', 'None'); 'locked'; [Console]::Out.Flush(); Start-Sleep 600"], { windowsHide: true, env: { ...process.env, LOCK_FILE: file } });
  const gone = new Promise((done) => { holder.once('exit', done); });
  holder.stdout.once('data', () => resolve(() => { holder.kill(); return gone; }));
  gone.then(() => reject(new Error('잠그지 못함')));
});

test('이름을 바꾸다 꺼진 뒤 되돌리지 못하는 동안 담당을 새로 만들어도, 풀리면 앞 담당의 기억이 돌아온다', windows, async (t) => {
  quiet(t);
  const s = setup(t);
  const project = s.add('가게');
  const id = s.lead(project, '화면', '가쪽');
  assert.equal(cutAt(s, LAST, () => setProject(s.h.hub, project, { name: '새 가게' })).saved, false);
  s.h.hub.profiles = new Profiles(s.dir);
  const free = await lock(path.join(s.dir, '새 가게', '화면.md'));
  try { assert.match(profileOf(s.h.hub, s.row(id)).unreadable, /아직 되돌리지 못함/); try { s.lead(project, '서버', '새 담당'); } catch { /* 거절해도 된다 */ } } finally { await free(); }
  assert.deepEqual(s.marks(id), ['가쪽']);
});

test('진짜로 잠겨 되돌리지 못하는 동안 다른 프로젝트의 기억은 저장되고, 풀리면 앞 담당·새 담당·다른 프로젝트의 기억이 모두 제자리다', windows, async (t) => {
  quiet(t);
  const s = setup(t);
  const [a, b] = [s.add('가게'), s.add('창고')];
  const [one, two] = [s.lead(a, '화면', '가쪽'), s.lead(b, '화면', '나쪽')];
  const [near, far] = [s.issue(a), s.issue(b)];
  const [[mine], [theirs]] = [propose(s, near, [[one, '가 배움']]), propose(s, far, [[two, '나 배움']])];
  assert.equal(cutAt(s, LAST, () => setProject(s.h.hub, a, { name: '새 가게' })).saved, false);
  s.h.hub.profiles = new Profiles(s.dir);
  const free = await lock(path.join(s.dir, '새 가게', '화면.md'));
  let fresh;
  try {
    fresh = addAgent(s.h.hub, a, { name: '서버', area: '서버 영역', paths: ['src'] });
    decideMemories(s.h.hub, far.id, { save: [theirs] });
    assert.throws(() => decideMemories(s.h.hub, near.id, { save: [mine] }), RuleError);
  } finally { await free(); }
  assert.deepEqual([one, fresh, two].map(s.marks), [['가쪽'], [], ['나쪽', '나 배움']]);
  decideMemories(s.h.hub, near.id, { save: [mine] });
  s.learn(fresh, '새 담당');
  s.h.hub.profiles = new Profiles(s.dir);
  assert.deepEqual([one, fresh, two].map(s.marks), [['가쪽', '가 배움'], ['새 담당'], ['나쪽', '나 배움']]);
  assert.deepEqual([one, fresh, two].map((id) => s.row(id).file), ['가게/화면.md', '가게/서버.md', '창고/화면.md']);
});

test('잠긴 담당 파일로 고치기·나누기·옮기기를 하면 까닭을 알리며 거절한다', windows, async (t) => {
  quiet(t);
  const s = setup(t);
  const project = s.add('가게');
  const [one, two] = [s.lead(project, '화면', '하나'), s.lead(project, '서버', '둘')];
  const [item] = itemsOf(s.h.hub.profiles.read(s.row(one).file));
  const free = await lock(path.join(s.dir, s.row(one).file));
  try {
    const tried = {
      고치기: () => editAgent(s.h.hub, one, { area: '바뀜' }),
      나누기: () => splitAgent(s.h.hub, one, { keep: { name: '화면', area: 'x', paths: [], memories: [] }, others: [{ name: '조각', area: 'x', paths: [], memories: [item.id] }] }),
      옮기기: () => moveMemories(s.h.hub, one, [two], [item.id]),
    };
    const wrong = ['읽어 둠', '새로 읽음'].flatMap((when) => Object.entries(tried).filter(([, work]) => {
      if (when === '새로 읽음') s.h.hub.profiles = new Profiles(s.dir);
      try { work(); return true; } catch (error) { return !(error instanceof RuleError); }
    }).map(([name]) => `${when}: ${name}`));
    assert.deepEqual(wrong, []);
  } finally { await free(); }
});

test('기록 파일이 깨져 있어도 다른 프로젝트의 나누기가 언젠가는 된다', (t) => {
  quiet(t);
  const s = setup(t);
  const id = s.lead(s.add('가게'), '화면', '가쪽');
  fs.writeFileSync(path.join(s.dir, '.pending.json'), '');
  s.h.hub.profiles = new Profiles(s.dir);
  assert.deepEqual(s.marks(id), ['가쪽']);
  splitAgent(s.h.hub, id, { keep: { name: '화면', area: 'x', paths: [], memories: [] }, others: [{ name: '조각', area: 'x', paths: [], memories: [] }] });
});

// ── 진짜 서버: 담당 파일을 쓰는 바로 그때 꺼뜨린다 ──
// 허브 사본의 Profiles 에 폭탄을 심는다. boom 파일에 '무엇 몇번째' 를 적어 두면 그때 스스로 죽는다. ';' 로 이으면 다시 켠 뒤에 다음 것이 터진다
function bombed(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-boom-'));
  const hub = copyHub(home);
  const bomb = path.join(home, 'boom');
  hub.edit('server/files/profiles.js', (text) => {
    const next = text.replace("const JOURNAL = '.pending.json';", `const JOURNAL = '.pending.json';
const boom = (kind) => { let left; let next; try { [left, ...next] = fs.readFileSync(${JSON.stringify(bomb)}, 'utf8').split(';'); left = left.split(' '); } catch { return; }
  if (left[0] !== kind) return; if (Number(left[1]) > 1) return void fs.writeFileSync(${JSON.stringify(bomb)}, [kind + ' ' + (left[1] - 1), ...next].join(';'));
  if (next.length) fs.writeFileSync(${JSON.stringify(bomb)}, next.join(';')); else fs.rmSync(${JSON.stringify(bomb)}); process.kill(process.pid, 'SIGKILL'); };`)
      .replace('remove(file) { fs.rmSync', "remove(file) { boom('remove'); fs.rmSync")
      .replace('replaceFile(`${full}.tmp`, full);', 'replaceFile(`${full}.tmp`, full); boom(\'write\');')
      .replace('fs.renameSync(this.full(from), this.full(to));', "fs.renameSync(this.full(from), this.full(to)); boom('rename');");
    assert.equal(next.split('boom(').length, 4, '폭탄을 심을 자리가 바뀌었다');
    return next;
  });
  return { home, arm: (what) => fs.writeFileSync(bomb, what), gone: () => !fs.existsSync(bomb) };
}
const TWO = `${OWNER.replace('export async function owner(api) {', `export async function owner(api) {
  if (/나눠 줘/.test(api.prompt)) {
    const { text } = await api.tool('read_memories', { agent: '화면' });
    const ids = [...text.matchAll(/^- ([\\da-f]{8}) /gm)].map((m) => m[1]);
    await api.tool('split_agent', { agent: '화면', why: '시험', keep: { name: '화면', area: '남은 것', paths: ['src'], memories: [] }, others: [{ name: '조각', area: '조각', paths: ['src'], memories: ids.slice(0, 1) }] });
    return void await api.tool('report', { result: 'done', summary: '나눴습니다' });
  }`)}
export async function lead(api) {
  await api.tool('suggest_memory', { items: [{ kind: 'rule', text: '배운 것' }] });
  await api.tool('report', done('끝'));
}`;

async function bombLab(t, script = TWO) {
  const { home, arm, gone } = bombed(t);
  const lab = await makeLab(t, { home, script, files: { 'src/a.txt': '원본' } });
  t.after(() => clear(home));
  const { ids, rules, fileOf } = await pair(lab);
  // 요청하다 꺼지면 다시 켠다. 여러 번 터지면 켜자마자 또 꺼지기도 한다
  const crash = async (what, work) => {
    arm(what);
    await work().catch(() => {});
    for (let left = what.split(';').length; left; left -= 1) {
      await until(async () => !await ownHealth(lab.url, lab.data), `${what} 에서 꺼짐`, WAIT);
      await lab.down();
      await lab.up().catch(() => {});
      await lab.api('/api/profiles').catch(() => {});
    }
    await until(gone, `${what} 이 모두 터짐`, WAIT);
  };
  return { lab, ids, rules, crash, fileOf };
}

// 이름이 같은 프로젝트 둘. 담당은 저마다 '화면' 하나이고 기억이 둘씩 있다
async function pair(lab) {
  await lab.setup({});
  const second = path.join(lab.base, '둘째', '예제 저장소');
  fs.mkdirSync(path.join(second, 'src'), { recursive: true });
  const ids = [lab.projectId, (await lab.api('/api/projects', { name: '예제', path: second, consent: true })).id];
  for (const [index, id] of ids.entries()) await lab.api(`/api/projects/${id}/agents`, { name: '화면', area: `영역${index}`, paths: ['src'] });
  const fileOf = (id, name = '화면') => path.join(lab.data, 'agents', lab.db('SELECT file FROM agents WHERE project_id = ? AND name = ?', id, name)[0].file);
  for (const [index, id] of ids.entries()) fs.writeFileSync(fileOf(id), ['하나', '둘'].reduce((text, word) => addItem(text, 'rule', { text: `${word}${index}`, where: [] }), fs.readFileSync(fileOf(id), 'utf8')));
  const rules = async (id) => Object.fromEntries((await lab.api('/api/profiles')).filter((item) => item.projectId === id).map((item) => [item.name, item.sections[0].items.map((entry) => entry.text)]));
  return { ids, rules, fileOf };
}

test('담당을 나누는 도중 어느 파일을 쓰다 꺼져도, 다시 켜면 다 나뉘었거나 그대로이고 옆 프로젝트는 그대로다', { timeout: 240_000 }, async (t) => {
  for (const turn of [1, 2, 3]) {
    await t.test(`${turn}번째 파일을 쓴 뒤`, async (part) => {
      const { lab, ids, rules, crash } = await bombLab(part);
      let issue;
      await crash(`write ${turn}`, async () => { issue = await lab.ask('담당을 나눠 줘'); });
      issue ??= lab.db('SELECT id FROM issues')[0].id;
      await until(async () => (await lab.find(issue, '오너'))?.status === 'reported', '나누기가 이어짐', WAIT);
      const now = await rules(ids[0]);
      assert.deepEqual(Object.values(now).flat().sort(), ['둘0', '하나0'], JSON.stringify(now));
      assert.deepEqual(now, { '화면 담당': ['둘0'], '조각 담당': ['하나0'] }, '다시 보낸 호출로 끝까지 나뉜다');
      assert.deepEqual(await rules(ids[1]), { '화면 담당': ['하나1', '둘1'] });
    });
  }
});

test('기억을 저장하는 도중에 꺼졌다가 다시 저장해도 한 번만 적히고 옆 프로젝트는 그대로다', { timeout: 120_000 }, async (t) => {
  // 되돌릴 기록을 쓴 뒤와, 담당 파일까지 쓴 뒤. 허브를 저마다 따로 띄우므로 함께 돌린다
  await Promise.all([1, 2].map((turn) => t.test(`${turn}번째 파일을 쓴 뒤`, async (part) => {
    const { lab, ids, rules, crash } = await bombLab(part);
    const issue = await lab.ask('일해 줘');
    await lab.waitFor(issue, '오너', 'reported', WAIT);
    const [{ id }] = (await lab.view(issue)).memories;
    await crash(`write ${turn}`, () => lab.api(`/api/issues/${issue}/memories`, { save: [id], drop: [] }));
    assert.deepEqual(await rules(ids[0]), { '화면 담당': ['하나0', '둘0'] }, '저장하지 못한 것은 파일에도 없다');
    await lab.api(`/api/issues/${issue}/memories`, { save: [id], drop: [] });
    assert.deepEqual(await rules(ids[1]), { '화면 담당': ['하나1', '둘1'] });
    assert.deepEqual(await rules(ids[0]), { '화면 담당': ['하나0', '둘0', '배운 것'] });
  })));
});

const TIDY = `${OWNER.replace('export async function owner(api) {', `export async function owner(api) {
  if (/고쳐 줘/.test(api.prompt)) {
    await api.tool('edit_agent', { agent: '화면', area: '고친 영역', why: '시험' });
    return void await api.tool('report', { result: 'done', summary: '고쳤습니다' });
  }`)}
export async function lead(api) {
  const rule = (text) => ({ kind: 'rule', text: text + ' ' + api.session.slice(0, 8) });
  await api.tool('suggest_memory', { items: [rule('배움'), rule('또 배움'), rule('버릴 것')] });
  await api.tool('report', done('끝'));
}
export async function once(prompt) {
  const [first, ...rest] = prompt.split('[fact')[0].split('\\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
  return JSON.stringify({ rule: [{ ...first, text: '줄인 ' + first.text }, ...rest], fact: [] });
}`;

test('진짜 서버에서 두 프로젝트의 여러 문제 기억을 한꺼번에 저장·버리고, 정리안 반영과 담당 고치기 도중에 꺼져도 한 번씩만 바뀐다', { timeout: 240_000 }, async (t) => {
  const { lab, ids, rules, crash } = await bombLab(t, TIDY);
  const asked = await Promise.all([0, 1, 0, 1, 0, 1].map(async (index) => ({ index, id: (await lab.api('/api/issues', { projectId: ids[index], text: '일해 줘' })).id })));
  for (const { id } of asked) await lab.waitFor(id, '오너', 'reported', WAIT);
  const views = await Promise.all(asked.map(({ id }) => lab.view(id)));
  const want = [['하나0', '둘0'], ['하나1', '둘1']];
  await Promise.all(asked.map(async ({ index, id }, turn) => {
    const { memories } = views[turn];
    assert.equal(memories.length, 3);
    want[index].push(...memories.slice(0, 2).map((item) => item.text));
    await lab.api(`/api/issues/${id}/memories`, { save: memories.slice(0, 2).map((item) => item.id), drop: [memories[2].id] });
  }));
  const seen = async (index) => (await rules(ids[index]))['화면 담당'].toSorted();
  for (const index of [0, 1]) assert.deepEqual(await seen(index), want[index].toSorted());
  // 3번 저장했으므로 프로젝트마다 정리안이 하나씩 나온다
  const tidies = await until(() => { const list = lab.db("SELECT t.id, a.project_id FROM tidies t JOIN agents a ON a.id = t.agent_id WHERE t.status = 'pending'"); return list.length === 2 && list; }, '정리안 둘', WAIT);
  const [mine, other] = ids.map((id) => tidies.find((item) => item.project_id === id).id);
  for (const what of ['write 1', 'write 2', 'write 2;write 1']) {
    await crash(what, () => lab.api(`/api/tidies/${mine}`, { approve: true }));
    assert.deepEqual([await seen(0), await seen(1)], want.map((list) => list.toSorted()), what);
  }
  await crash('remove 1', () => lab.api(`/api/tidies/${mine}`, { approve: true })); // DB 에 저장한 바로 뒤
  want[0] = want[0].map((text) => (text === '하나0' ? '줄인 하나0' : text));
  assert.deepEqual([await seen(0), await seen(1)], want.map((list) => list.toSorted()));
  await assert.rejects(lab.api(`/api/tidies/${mine}`, { approve: true }), /이미 정한/);
  await lab.api(`/api/tidies/${other}`, { approve: true });
  want[1] = want[1].map((text) => (text === '하나1' ? '줄인 하나1' : text));
  let issue;
  await crash('write 2', async () => { ({ id: issue } = await lab.api('/api/issues', { projectId: ids[0], text: '고쳐 줘' })); });
  await until(async () => (await lab.find(issue, '오너'))?.status === 'reported', '고치기가 이어짐', WAIT);
  const areas = Object.fromEntries((await lab.api('/api/profiles')).map((item) => [item.projectId, item.area]));
  assert.deepEqual([areas[ids[0]], areas[ids[1]]], ['고친 영역', '영역1']);
  assert.deepEqual([await seen(0), await seen(1)], want.map((list) => list.toSorted()));
});

test('프로젝트 이름을 바꾸는 도중에 꺼져도 기억이 보인다', { timeout: 120_000 }, async (t) => {
  const { lab, ids, rules, crash } = await bombLab(t);
  await crash('rename 1', () => lab.api(`/api/projects/${ids[0]}`, { name: '새 이름' }));
  assert.deepEqual(await rules(ids[1]), { '화면 담당': ['하나1', '둘1'] });
  assert.deepEqual(await rules(ids[0]), { '화면 담당': ['하나0', '둘0'] });
});

test('진짜 서버에서 기록만 남긴 때, DB 에 저장한 바로 뒤, 되돌리는 도중에 꺼져도 기억이 남고, 옛 이름과 새 이름을 옆 프로젝트가 써도 섞이지 않는다', { timeout: 240_000 }, async (t) => {
  for (const [label, what, saved] of [['기록만 남긴 때', 'write 1', false], ['저장한 바로 뒤', 'remove 1', true], ['폴더를 옮긴 뒤, 되돌린 뒤에 또', 'rename 1;rename 1', false], ['되돌리고 기록을 지우기 앞에 또', 'rename 1;remove 1', false]]) {
    await t.test(label, async (part) => {
      const { lab, ids, rules, crash, fileOf } = await bombLab(part);
      await crash(what, () => lab.api(`/api/projects/${ids[0]}`, { name: '새 이름' }));
      const own = [{ '화면 담당': ['하나0', '둘0'] }, { '화면 담당': ['하나1', '둘1'] }];
      const both = async () => [await rules(ids[0]), await rules(ids[1])];
      assert.deepEqual(await both(), own);
      const { name } = (await lab.api('/api/state')).projects.find((item) => item.id === ids[0]);
      assert.deepEqual([name, path.basename(path.dirname(fileOf(ids[0])))], saved ? ['새 이름', '새 이름'] : ['예제', '예제']);
      for (const next of ['새 이름', '예제', '셋째']) { await lab.api(`/api/projects/${ids[1]}`, { name: next }); assert.deepEqual(await both(), own, next); }
      await lab.api(`/api/projects/${ids[0]}`, { name: '예제' }); await lab.api(`/api/projects/${ids[0]}`, { name: '새 이름' });
      assert.deepEqual(await both(), own);
      assert.equal(path.basename(path.dirname(fileOf(ids[0]))), '새 이름', '꺼진 뒤에도 평소처럼 폴더가 따라간다');
      assert.equal(fs.existsSync(path.join(lab.data, 'agents', '.pending.json')), false);
    });
  }
});

const LOCKED = `import fs from 'node:fs';
const note = (value) => fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.said', JSON.stringify(value) + '\\n');
${OWNER.replace('export async function owner(api) {', `export async function owner(api) {
  const word = /해보기(\\d)/.exec(api.prompt)?.[1];
  if (word) {
    const x = { area: '바뀐 영역', paths: ['src'], memories: [] };
    const memories = ['MEMORY'];
    const [tool, args] = [['edit_agent', { agent: '화면', area: '바뀐 영역' }], ['split_agent', { agent: '화면', keep: { ...x, name: '화면' }, others: [{ ...x, name: '조각', memories }] }], ['move_memories', { from: '화면', memories, to: ['서버'] }]][word];
    const { isError, text } = await api.tool(tool, { ...args, why: '시험' });
    note({ tool, isError, text });
    return void await api.tool('report', { result: 'done', summary: '해 봤습니다' });
  }`)}
export async function lead(api) {
  note({ lead: api.prompt });
  await api.tool('suggest_memory', { items: [{ kind: 'rule', text: '배운 것' }] });
  await api.tool('report', done('끝'));
}`;

test('다른 프로그램이 담당 파일을 진짜로 잠가도 그 담당과 옆 프로젝트의 배정이 돌고, 풀리면 기억이 글자 그대로 돌아온다', { ...windows, timeout: 240_000 }, async (t) => {
  const lab = await makeLab(t, { script: LOCKED, files: { 'src/a.txt': '원본' } });
  const { ids, rules, fileOf } = await pair(lab);
  await lab.api(`/api/projects/${ids[0]}/agents`, { name: '서버', area: '서버 영역', paths: ['src'] });
  const finish = async (projectId, text) => { const { id } = await lab.api('/api/issues', { projectId, text }); await lab.waitFor(id, '오너', 'reported', WAIT); return id; };
  const first = await finish(ids[0], '일해 줘');
  const [memory] = (await lab.view(first)).memories;
  const save = () => lab.api(`/api/issues/${first}/memories`, { save: [memory.id], drop: [] });
  const place = fileOf(ids[0]);
  const [before, beforeSide] = [place, fileOf(ids[0], '서버')].map((file) => fs.readFileSync(file, 'utf8'));
  const script = path.join(lab.base, 'script.mjs');
  fs.writeFileSync(script, fs.readFileSync(script, 'utf8').replace('MEMORY', itemsOf(before)[0].id));
  const said = () => fs.readFileSync(`${script}.said`, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const agents = () => lab.db('SELECT id, name, area, paths_json, file FROM agents ORDER BY id');
  const rows = agents();

  const free = await lock(place);
  try {
    // 켜져 있을 때 잠긴 것(읽어 둔 글이 있다)과, 잠긴 채로 다시 켠 것(읽지 못한다)
    for (const when of ['켜 둔 채', '다시 켜서']) {
      if (when === '다시 켜서') { await lab.down(); await lab.up(); }
      await assert.rejects(save(), undefined, when);
      assert.equal((await lab.view(first)).memories.length, 1, `${when}: 저장하지 못한 제안은 남는다`);
      for (const word of [0, 1, 2]) await finish(ids[0], `해보기${word}`);
      assert.deepEqual(said().filter((item) => item.tool).slice(-3).map((item) => item.isError), [true, true, true], when);
      assert.deepEqual(agents(), rows, `${when}: DB 의 이름·영역·경로가 그대로다`);
      for (const id of ids) await finish(id, '일해 줘');
      const [mine, other] = said().filter((item) => item.lead).slice(-2).map((item) => item.lead);
      if (when === '다시 켜서') assert.match(mine, /담당 파일을 읽지 못해 내 규칙과 기억을 볼 수 없다/); else assert.match(mine, /하나0/);
      assert.ok(/하나1/.test(other) && !/읽지 못해|하나0/.test(other), other);
    }
    const seen = (await lab.api('/api/profiles')).filter((item) => item.projectId === ids[0]).map((item) => Boolean(item.unreadable));
    assert.deepEqual(seen, [true, false]);
    // 잠긴 파일이 든 폴더는 옮기지 못한다. 이름만 바뀐다
    await lab.api(`/api/projects/${ids[0]}`, { name: '잠긴 채 바꿈' });
    assert.deepEqual(agents(), rows);
    assert.deepEqual(await rules(ids[1]), { '화면 담당': ['하나1', '둘1'] });
  } finally { await free(); }

  assert.deepEqual([place, fileOf(ids[0], '서버')].map((file) => fs.readFileSync(file, 'utf8')), [before, beforeSide], '파일이 글자 그대로다');
  assert.deepEqual(await rules(ids[0]), { '화면 담당': ['하나0', '둘0'], '서버 담당': [] }, '다시 켜지 않아도 돌아온다');
  await save();
  await lab.api(`/api/projects/${ids[0]}`, { name: '풀린 뒤' });
  await finish(ids[0], '해보기2');
  assert.deepEqual(await rules(ids[0]), { '화면 담당': ['둘0', '배운 것'], '서버 담당': ['하나0'] });
  assert.equal(path.basename(path.dirname(fileOf(ids[0]))), '풀린 뒤');
  assert.deepEqual(agents().map((agent) => agent.area), rows.map((agent) => agent.area), "'읽지 못함' 글이 영역으로 저장되지 않는다");
  assert.ok(!fs.readdirSync(path.join(lab.data, 'agents'), { recursive: true, withFileTypes: true }).some((item) => item.isFile() && /읽지 못/.test(fs.readFileSync(path.join(item.parentPath, item.name), 'utf8'))));
});

// ── 설치 폴더의 git status ──
const IGNORED = ['!! data/', '!! node_modules/', '!! web/dist/'];
const cleanCheck = (it) => (when) => assert.deepEqual(it.git('status', '--porcelain', '--ignored').split('\n').filter((line) => line && !IGNORED.includes(line)), [], when);
async function install(t, script) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sep-')); // 사본의 경로에는 빈칸을 두지 않는다
  const it = await makeInstall(t, { script, env: { HUB_UPDATE: '', TEMP: temp, TMP: temp, HUB_COPIES: path.join(temp, 'copies') } });
  t.after(() => clear(temp));
  // 폴더의 이름까지 같은 프로젝트들. 표시만 다르다
  const folder = (mark) => {
    const root = path.join(it.root, mark, 'web');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'mark.txt'), mark);
    spawnSync('git', ['init', '-q'], { cwd: root, windowsHide: true, env: tempEnv });
    return root;
  };
  const start = async () => { const { text } = await it.bat('start.bat'); assert.doesNotMatch(text, /Press any key|계속하려면/, text); };
  return { ...it, folder, start, clean: cleanCheck(it) };
}

const BUSY = `${OWNER}
import fs from 'node:fs';
export async function lead(api) {
  const mark = fs.readFileSync('src/mark.txt', 'utf8');
  const say = async (work) => { const { isError, text } = await work; if (isError) throw new Error(text); return text; };
  const issue = /문제[^\\n]*?#(\\d+)/.exec(api.prompt)?.[1] ?? api.session;
  await say(api.edit('src/' + issue + '.txt', mark));
  await api.sleep(1500);
  await say(api.shell('cp src/mark.txt src/copy-' + issue + '.txt'));
  const found = await api.tool('find_memory', { query: '첫째 둘째 셋째 규칙 배운 것' });
  const others = await api.tool('who_else', {});
  fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.seen', JSON.stringify({ mark, text: [api.prompt, found.text, others.text].join('\\n') }) + '\\n');
  await say(api.tool('suggest_memory', { items: [{ kind: 'rule', text: mark + ' 배운 것 ' + issue }] }));
  await say(api.tool('report', done('끝', { changedFiles: [] })));
}`;

test('폴더·프로젝트·담당의 이름이 모두 같은 프로젝트 셋에서 한꺼번에 일하다 허브가 꺼졌다 켜져도 섞이지 않고 저장소가 그대로다', { timeout: 280_000 }, async (t) => {
  const it = await install(t, BUSY);
  it.publish('0.1.0', '처음'); it.clone();
  await it.bat('setup.bat');
  await it.start();
  await it.api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: 'off' });
  const marks = ['첫째', '둘째', '셋째'];
  const roots = marks.map(it.folder);
  // 프로젝트와 담당을 한꺼번에 만든다
  const ids = await Promise.all(roots.map(async (root) => (await it.api('/api/projects', { name: '가게', path: root, consent: true })).id));
  await Promise.all(ids.map((id, index) => it.api(`/api/projects/${id}/agents`, { name: '화면', area: `${marks[index]} 영역`, paths: ['src'] })));
  const files = () => ids.map((id) => path.join(it.data, 'agents', it.db(`SELECT file FROM agents WHERE project_id = ${id}`)[0].file));
  files().forEach((file, index) => fs.writeFileSync(file, addItem(fs.readFileSync(file, 'utf8'), 'rule', { text: `${marks[index]} 규칙`, where: [] })));
  for (const id of ids.slice(1)) assert.equal((await it.api(`/api/projects/${id}/copies`, { on: true })).on, true);
  it.clean('프로젝트 셋을 넣은 뒤');

  // 셋에서 둘씩 함께 돌리는 사이에 이름을 바꾸고, 허브를 강제로 끈다
  const asked = await Promise.all([...ids, ...ids].map(async (projectId, index) => ({ projectId, id: (await it.api('/api/issues', { projectId, text: `${marks[index % 3]} 요청` })).id })));
  await until(() => it.db("SELECT DISTINCT i.project_id FROM runs r JOIN assignments a ON a.id = r.assignment_id JOIN issues i ON i.id = a.issue_id WHERE a.role = 'lead' AND r.status = 'running'").length === 3, '세 프로젝트의 담당이 함께 돎', WAIT);
  await Promise.all([it.api(`/api/projects/${ids[0]}`, { name: '창고' }), it.api(`/api/projects/${ids[1]}`, { name: '창고' }), it.api(`/api/projects/${ids[2]}`, { name: '가게' })]);
  it.clean('도는 중');
  process.kill((await it.health()).pid, 'SIGKILL');
  await until(async () => !await it.health(), '꺼짐');
  it.clean('강제로 꺼진 뒤');
  await it.start();
  const view = (id) => it.api(`/api/issues/${id}`);
  await until(async () => (await Promise.all(asked.map(({ id }) => view(id)))).every((issue) => issue.assignments.find((item) => item.role === 'owner').status === 'reported'), '모두 끝남', WAIT);

  // 기억도 한꺼번에 저장한다. 남의 문제에서는 저장되지 않는다
  const memories = await Promise.all(asked.map(async ({ id }) => (await view(id)).memories.map((item) => item.id)));
  assert.ok(memories.every((list) => list.length === 1), JSON.stringify(memories));
  await assert.rejects(it.api(`/api/issues/${asked[0].id}/memories`, { save: memories[1], drop: [] }), /없는 기억/);
  await Promise.all(asked.map(({ id }, index) => it.api(`/api/issues/${id}/memories`, { save: memories[index], drop: [] })));
  const seen = fs.readFileSync(path.join(it.root, 'script.mjs.seen'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(seen.length >= 6);
  const profiles = await it.api('/api/profiles');
  for (const [index, mark] of marks.entries()) {
    const others = marks.filter((other) => other !== mark);
    const mine = profiles.filter((item) => item.projectId === ids[index]);
    assert.equal(mine.length, 1);
    const rules = mine[0].sections[0].items.map((item) => item.text);
    assert.equal(rules.length, 3, `${mark}: ${rules}`);
    assert.ok(rules.every((text) => text.startsWith(mark)), `${mark}: ${rules}`);
    assert.equal(mine[0].area, `${mark} 영역`);
    for (const { text } of seen.filter((item) => item.mark === mark)) assert.ok(!others.some((other) => text.includes(other)), `${mark} 담당에게 다른 프로젝트의 것이 보임: ${text}`);
    const made = fs.readdirSync(path.join(roots[index], 'src')).filter((name) => name !== 'mark.txt');
    assert.equal(made.length, 4, `${mark}: ${made}`);
    for (const name of made) assert.equal(fs.readFileSync(path.join(roots[index], 'src', name), 'utf8'), mark, name);
  }
  assert.equal(new Set(files().map((file) => file.toLowerCase())).size, 3);
  it.clean('모두 끝난 뒤');
  await it.bat('stop.bat');
  it.clean('끈 뒤');
});

// 앞에 있던 칸만 남긴다. 새 코드가 더한 칸은 빠지고, 없어진 칸·바뀐 값·배열의 개수와 차례는 그대로 드러난다
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function onlyOld(now, old) {
  if (Array.isArray(now) && Array.isArray(old)) return now.map((item, index) => (index < old.length ? onlyOld(item, old[index]) : item));
  if (plain(now) && plain(old)) return Object.fromEntries(Object.keys(old).filter((key) => Object.hasOwn(now, key)).map((key) => [key, onlyOld(now[key], old[key])]));
  return now;
}
const sameOld = (now, old) => assert.deepEqual(onlyOld(now, old), old);

test('앞 버전의 값과 견줄 때 새로 생긴 칸만 넘기고, 바뀐 값·없어진 칸과 줄·바뀐 차례는 잡는다', () => {
  const old = { profiles: [{ projectId: 1, error: null, sections: [{ kind: 'rule', items: [{ text: '가' }, { text: '나' }] }] }, { projectId: 2, error: null, sections: [] }], rows: [[{ id: 1, name: '화면' }, { id: 2, name: '서버' }], []] };
  const changed = (change) => { const now = structuredClone(old); change(now); return now; };
  sameOld(changed(() => {}), old);
  sameOld(changed(({ profiles, rows }) => {
    Object.assign(profiles[0], { plainName: '화면', busy: false });
    Object.assign(profiles[0].sections[0].items[1], { id: 'a', shared: [] });
    for (const row of rows[0]) Object.assign(row, { removed_at: null, removed_name: null });
  }), old);
  for (const [what, change] of Object.entries({
    '값이 바뀜': ({ rows }) => { rows[0][1].name = '딴 이름'; },
    '깊은 값이 바뀜': ({ profiles }) => { profiles[0].sections[0].items[1].text = '다'; },
    '빈 값에 값이 생김': ({ profiles }) => { profiles[1].error = '읽지 못함'; },
    '값이 묶음으로 바뀜': ({ rows }) => { rows[0][0].name = { text: '화면' }; },
    '칸이 없어짐': ({ rows }) => { delete rows[0][0].name; },
    '빈 칸이 없어짐': ({ profiles }) => { delete profiles[0].error; },
    '칸 이름이 바뀜': ({ rows }) => { rows[0][0].title = rows[0][0].name; delete rows[0][0].name; },
    '줄이 없어짐': ({ rows }) => { rows[0].pop(); },
    '줄이 늘어남': ({ rows }) => { rows[0].push({ id: 3, name: '새것' }); },
    '비었던 표에 줄이 생김': ({ rows }) => { rows[1].push({ id: 1 }); },
    '줄의 차례가 바뀜': ({ rows }) => { rows[0].reverse(); },
    '기억의 차례가 바뀜': ({ profiles }) => { profiles[0].sections[0].items.reverse(); },
    '기억이 없어짐': ({ profiles }) => { profiles[0].sections[0].items.shift(); },
  })) assert.throws(() => sameOld(changed(change), old), assert.AssertionError, what);
});

test('고치기 앞 버전으로 쓰던 PC 가 새 코드를 풀받아도 충돌이 없고, 앞의 프로젝트·담당·기억이 그대로이며 이름 바꾸기와 다시 추가하기가 된다', { timeout: 280_000, skip: !known && '앞 커밋이 없는 저장소' }, async (t) => {
  const it = await install(t, BUSY);
  const work = path.join(it.root, '만드는 곳');
  const current = spawnSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-co', '--exclude-standard'], { cwd: SOURCE, encoding: 'utf8', windowsHide: true }).stdout.split('\n').filter((name) => name && fs.existsSync(path.join(SOURCE, name)));
  const empty = () => { for (const name of fs.readdirSync(work)) if (name !== '.git') fs.rmSync(path.join(work, name), { recursive: true, force: true }); };
  it.publish('0.1.0', '앞 버전', () => {
    empty();
    const tar = path.join(it.root, 'old.tar');
    for (const [name, args, cwd] of [['git', ['archive', '-o', tar, BEFORE], SOURCE], ['tar', ['-xf', '../old.tar'], work]]) { const { status, stderr } = spawnSync(name, args, { cwd, encoding: 'utf8', windowsHide: true }); assert.equal(status, 0, stderr); }
  });
  it.clone();
  assert.doesNotMatch(it.read('server/core/memory.js'), /folderUsed/, '앞 버전이다');
  await it.bat('setup.bat');
  await it.start();
  await it.api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: 'off' });
  const marks = ['첫째', '둘째', '셋째'];
  const roots = marks.map(it.folder);
  const ids = [];
  for (const [index, root] of roots.entries()) {
    const { id } = await it.api('/api/projects', { name: '가게', path: root, consent: true });
    ids.push(id);
    await it.api(`/api/projects/${id}/agents`, { name: '화면', area: `${marks[index]} 영역`, paths: ['src'] });
    // 사용자가 메모장으로 고친 파일: BOM 과 윈도우 줄바꿈, 모르는 글
    const file = path.join(it.data, 'agents', it.db(`SELECT file FROM agents WHERE project_id = ${id}`)[0].file);
    fs.writeFileSync(file, `\uFEFF${addItem(fs.readFileSync(file, 'utf8'), 'rule', { text: `${marks[index]} 규칙`, where: [] }).replaceAll('\n', '\r\n')}내가 적은 메모\r\n`);
  }
  const { id: issue } = await it.api('/api/issues', { projectId: ids[0], text: '첫째 요청' });
  await until(async () => (await it.api(`/api/issues/${issue}`)).assignments.find((item) => item.role === 'owner')?.status === 'reported', '일이 끝남', WAIT);
  await it.api(`/api/projects/${ids[2]}/remove`, {});
  const kept = async () => JSON.parse(JSON.stringify({ profiles: await it.api('/api/profiles'), rows: ['projects', 'agents', 'issues', 'messages', 'assignments', 'reports', 'memories'].map((name) => it.db(`SELECT * FROM ${name}`)), disk: fs.readdirSync(path.join(it.data, 'agents'), { recursive: true }).filter((name) => name.endsWith('.md')).map((name) => [name, fs.readFileSync(path.join(it.data, 'agents', name), 'latin1')]) }));
  const before = await kept();
  it.clean('앞 버전으로 쓰는 중');

  // 켜 둔 채 새 코드를 받는다
  it.publish('0.1.0', '새 코드', () => { empty(); for (const name of current) { fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true }); fs.copyFileSync(path.join(SOURCE, name), path.join(work, name)); } }, { tag: false });
  it.git('pull', '-q', '--ff-only');
  assert.match(it.read('server/core/memory.js'), /folderUsed/);
  await it.start();
  const { disk, ...rest } = await kept();
  const { disk: oldDisk, ...oldRest } = before;
  assert.deepEqual(disk, oldDisk, '담당 파일은 글자 하나까지 같다');
  sameOld(rest, oldRest);
  it.clean('풀받아 켠 뒤');

  const rules = async () => Object.fromEntries((await it.api('/api/profiles')).map((item) => [item.projectId, item.sections[0].items.map((entry) => entry.text)]));
  await it.api(`/api/projects/${ids[0]}`, { name: '창고' });
  await it.api(`/api/projects/${ids[1]}`, { name: '창고' });
  // 윈도우에서는 경로의 대소문자가 달라도 같은 폴더다
  assert.equal((await it.api('/api/projects', { name: '창고', path: process.platform === 'win32' ? roots[2].toUpperCase() : roots[2], consent: true })).id, ids[2], '뺀 프로젝트가 돌아온다');
  await it.api(`/api/issues/${issue}/memories`, { save: (await it.api(`/api/issues/${issue}`)).memories.map((item) => item.id), drop: [] });
  const now = await rules();
  assert.deepEqual([now[ids[0]].length, now[ids[0]][0], now[ids[1]], now[ids[2]]], [2, '첫째 규칙', ['둘째 규칙'], ['셋째 규칙']]);
  assert.ok(fs.readdirSync(path.join(it.data, 'agents'), { recursive: true }).filter((name) => name.endsWith('.md')).every((name) => fs.readFileSync(path.join(it.data, 'agents', name), 'utf8').includes('내가 적은 메모')), '손으로 적은 글이 남는다');
  it.clean('이름을 바꾸고 다시 넣은 뒤');
  await it.bat('stop.bat');
});

// ── HUB_DATA·HUB_COPIES 의 특이한 값 ── 평소에는 쓰지 않는 설정이다
// inside 는 저장소 안에서 허브를 둘 하위 폴더, tree 는 별도 작업 폴더(git worktree)에서 켤지, work 는 켜진 동안 할 일이다
const { HUB_DATA: _data, HUB_COPIES: _copies, ...oddEnv } = tempEnv; // 진짜 자료 자리를 물려받지 않는다
async function oddPlace(t, { data = null, copies = null, prepare = () => {}, inside = '', tree = false, work = null }) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-odd-'));
  t.after(() => clear(top));
  const repo = work ? path.join(top, '저장소') : top;
  let home = path.join(repo, inside);
  fs.mkdirSync(home, { recursive: true });
  const hub = copyHub(home);
  hub.write('.gitignore', fs.readFileSync(path.join(SOURCE, '.gitignore'), 'utf8'));
  const git = (...args) => { const out = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.quotepath=off', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env: tempEnv }); assert.equal(out.status, 0, out.stderr); return out.stdout.trimEnd(); };
  prepare({ ...hub, home });
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', '처음');
  if (tree) { home = path.join(top, '딴 폴더'); git('worktree', 'add', '-q', '-b', 'side', home); for (const name of ['node_modules', 'web/dist']) fs.cpSync(path.join(repo, inside, name), path.join(home, name), { recursive: true }); }
  const excluded = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
  const port = await freePort();
  const [place, copyPlace] = [data, copies ?? (work && path.join(top, 'copies'))].map((value) => value?.replace('<설치>', home));
  const server = spawn(process.execPath, [path.join(home, 'server', 'index.js')], { cwd: home, env: { ...oddEnv, ...(place && { HUB_DATA: place }), ...(work && { HUB_FAKE_SCRIPT: path.join(top, 'script.mjs') }), ...(copyPlace && { HUB_COPIES: copyPlace }), HUB_PORT: String(port), HUB_FAKE: path.join(SOURCE, 'test', 'fake-cli.js') }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '';
  server.stderr.on('data', (chunk) => { stderr += chunk; });
  const ended = new Promise((resolve) => { server.once('exit', resolve); });
  await until(async () => { if (server.exitCode !== null) return true; try { return (await (await fetch(`http://127.0.0.1:${port}/health`)).json()).pid === server.pid; } catch { return false; } }, '서버 켜기');
  assert.equal(server.exitCode, null, stderr);
  const own = path.resolve(home, place ?? 'data');
  if (work) await work({ top, repo, home, git, own, async api(route, body) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-hub-key': fs.readFileSync(path.join(own, 'ui-key'), 'utf8') }, body: typeof body === 'string' ? body : body && JSON.stringify(body) });
    const value = await response.json();
    assert.ok(response.ok, value.error);
    return value;
  } });
  if (copyPlace && !work) { const full = path.resolve(home, copyPlace, 'x'); fs.mkdirSync(full, { recursive: true }); fs.writeFileSync(path.join(full, 'a.js'), '사본의 파일'); }
  server.kill('SIGKILL');
  await ended;
  assert.ok(fs.existsSync(path.join(own, 'hub.db')), '그 자리에 자료를 둔다');
  return { home, repo, git, excluded, status: git('-C', home, 'status', '--porcelain') };
}

// 프로젝트를 추가해 사본·기억·첨부·되돌리기까지 하고, 나중에 더한 허브 코드가 보이는지 본다
const WORKED = `${OWNER}
export async function lead(api) {
  const say = async (work) => { const { isError, text } = await work; if (isError) throw new Error(text); };
  await say(api.edit('src/a.js', '고침'));
  await say(api.tool('suggest_memory', { items: [{ kind: 'rule', text: '배운 것' }] }));
  await say(api.tool('report', done('끝', { changedFiles: ['src/a.js'] })));
}`;
async function dailyWork({ top, home, git, own, api }) {
  fs.writeFileSync(path.join(top, 'script.mjs'), WORKED);
  const clean = (when) => assert.equal(git('-C', home, 'status', '--porcelain'), '', when);
  clean('켠 뒤');
  const root = path.join(top, '일감');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '처음');
  for (const args of [['init', '-q'], ['add', '-A']]) spawnSync('git', args, { cwd: root, windowsHide: true, env: tempEnv });
  await api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: 'off' });
  const { id: projectId } = await api('/api/projects', { name: 'server', path: root, consent: true });
  await api(`/api/projects/${projectId}/agents`, { name: '화면', area: '화면', paths: ['src'] });
  for (const on of [false, true]) {
    if (on) assert.equal((await api(`/api/projects/${projectId}/copies`, { on })).on, true);
    const { id } = await api('/api/issues', { projectId, text: '일해 줘', files: [{ hash: (await api('/api/uploads?name=a.txt', '붙인 글')).hash, name: 'a.txt' }] });
    const view = await until(async () => { const found = await api(`/api/issues/${id}`); return found.assignments.find((item) => item.role === 'owner')?.status === 'reported' && found; }, '일이 끝남', WAIT);
    clean(`사본 ${on} 으로 일한 뒤`);
    await api(`/api/issues/${id}/memories`, { save: view.memories.map((item) => item.id), drop: [] });
    if (!on) await api('/api/undo', { issueId: id });
  }
  await api(`/api/projects/${projectId}`, { name: 'web' });
  assert.match(fs.readFileSync(path.join(own, 'agents', 'web', '화면.md'), 'utf8'), /배운 것/);
  clean('이름을 바꾼 뒤');
  const added = ['server/core/logs/새것.js', 'server/새것.js', 'prompts/새것.md', '새것.txt', 'docs/새것.md'];
  for (const name of added) { fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true }); fs.writeFileSync(path.join(home, name), '새 코드'); }
  const seen = git('-C', home, 'status', '--porcelain', '-uall').split('\n');
  assert.deepEqual(added.filter((name) => !seen.some((line) => line.includes(name))), [], `나중에 더한 코드가 보인다: ${seen}`);
  assert.equal(seen.length, added.length, String(seen));
  for (const name of [...added, 'docs', 'server/core/logs']) fs.rmSync(path.join(home, name), { recursive: true, force: true });
}

for (const [label, options] of Object.entries({
  '설치 폴더 자체': { data: '.' },
  '별도 작업 폴더(git worktree)의 설치 폴더 자체': { data: '.', tree: true },
  '다른 저장소의 하위 폴더에 설치하고 그 폴더 자체': { data: '.', inside: '도구 [1]/허브 둘' },
  '다른 저장소의 하위 폴더에 설치하고 prompts': { data: '<설치>/prompts', copies: '<설치>/config', inside: '도구/허브' },
})) test(`자료 자리가 ${label}여도 프로젝트를 추가해 일한 뒤 저장소가 그대로이고 새 코드는 보인다`, { timeout: 120_000 }, async (t) => {
  const it = await oddPlace(t, { ...options, work: dailyWork });
  assert.deepEqual([it.status, it.git('status', '--porcelain')], ['', '']);
});

test('기본 자리 data/ 에서는 .git/info/exclude 를 건드리지 않는다', { timeout: 180_000 }, async (t) => {
  for (const options of [{}, { tree: true }, { inside: '도구/허브' }]) await t.test(JSON.stringify(options), async (part) => {
    const it = await oddPlace(part, { ...options, work: dailyWork });
    assert.deepEqual([it.status, it.git('status', '--porcelain'), fs.readFileSync(path.join(it.repo, '.git', 'info', 'exclude'), 'utf8')], ['', '', it.excluded]);
  });
});

test('자료 자리를 상대 경로·추적 파일이 든 폴더·대소문자만 다른 data·깊은 폴더로 주어도 추적 파일이 바뀌거나 새 파일이 보이지 않는다', { timeout: 120_000 }, async (t) => {
  for (const [label, options] of Object.entries({
    '상대 경로': { data: '둘째', copies: 'copies' },
    '추적 파일이 든 폴더': { data: '<설치>/prompts', copies: '<설치>/config' },
    'DATA 와 그 안': { data: '<설치>/DATA', copies: '<설치>/data/copies' },
    '깊은 폴더와 ..': { data: './a/../b/c/d', copies: '..자료' },
  })) await t.test(label, async (part) => assert.equal((await oddPlace(part, options)).status, '', label));
});

test('자료 자리를 설치 폴더 자체로 주어도 저장소에 보이지 않는다', { timeout: 60_000 }, async (t) => {
  assert.equal((await oddPlace(t, { data: '.' })).status, '');
});

test('자료 자리에 추적하는 .gitignore 가 이미 있어도 새 파일이 보이지 않는다', { timeout: 60_000 }, async (t) => {
  assert.equal((await oddPlace(t, { data: '<설치>/안쪽', prepare: ({ write }) => write('안쪽/.gitignore', '*.log\n') })).status, '');
});
