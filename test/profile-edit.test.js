// 설정의 담당·기억: 기억 한 줄 고치기·지우기·되돌리기, 담당 이름 바꾸기·지우기·되돌리기. 화면이 부르는 주소로 시험한다.
// 파일을 못 쓰는 일과 도중에 꺼지는 일까지 보려고 담당 파일은 임시 폴더의 진짜 파일로 둔다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { uiRoutes } from '../server/api/ui.js';
import { decide, pendingOf } from '../server/core/approvals.js';
import { stop } from '../server/core/control.js';
import { agentsOf } from '../server/core/memory.js';
import { stopOrder } from '../server/core/orders.js';
import { removeProject, restoreProject } from '../server/core/projects.js';
import { fail } from '../server/core/runs.js';
import { decideTidy, pendingTidies } from '../server/core/tidy.js';
import { issueView, stateView } from '../server/core/view.js';
import { Profiles, itemsOf } from '../server/files/profiles.js';
import { Store } from '../server/store/db.js';
import { MIGRATIONS } from '../server/store/schema.js';
import { done, job, later, makeHub, risk } from './helpers.js';

const why = '방향이 바뀌었습니다';
// 손으로 적은 메모, 별표, 두 줄로 이은 기억, 프로젝트 밖의 경로, 섞인 줄바꿈까지 든 파일
const SERVER = [
  '# 서버 담당', '', '맡은 영역: 서버  전체', '경로: server/, src', '내 메모: 지우지 말 것', '',
  '## 지켜야 할 규칙', '- 함께 지킬 규칙', '- 서버만의 규칙', '  둘째 줄', '  (src/a.js: one)', '',
  '## 알아낸 사실', '* 첫째 사실', '- 별난 사실', '  이어 쓴 줄', '  (src/a.js; src/b.js: two)', '사이에 적은 메모', '- 끝 사실', '',
  '## 기타', '- 기억이 아닌 것', '',
].join('\r\n').replace('메모: 지우지 말 것\r\n', '메모: 지우지 말 것\n');
const SCREEN = ['# 화면 담당', '', '맡은 영역: 화면', '경로: web', '', '## 지켜야 할 규칙', '- 화면 규칙', '* 함께', '  지킬 규칙', '', '## 알아낸 사실', '- 화면 사실', ''].join('\n');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '허브 기억 고치기 시험 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const h = makeHub();
  h.hub.profiles = new Profiles(dir);
  const ids = { 서버: h.agent('서버', ['server', 'src']), 화면: h.agent('화면', ['web']), 문서: h.agent('문서', ['docs']) };
  const fileOf = (name) => path.join(dir, h.store.get('agents', ids[name]).file);
  fs.writeFileSync(fileOf('서버'), SERVER);
  fs.writeFileSync(fileOf('화면'), SCREEN);
  agentsOf(h.hub, h.project);
  const routes = uiRoutes(h.hub, null);
  const ask = (method, url, body = {}) => {
    const route = routes.find((item) => item.method === method && item.pattern.test(url));
    assert.ok(route, `없는 주소: ${method} ${url}`);
    return route.handle({ params: url.match(route.pattern).slice(1), query: new URLSearchParams(), body });
  };
  const text = (name) => fs.readFileSync(fileOf(name), 'utf8');
  const items = (name) => itemsOf(text(name));
  const id = (name, part) => { const found = items(name).filter((item) => item.text.includes(part)); assert.equal(found.length, 1, part); return found[0].id; };
  const view = (name) => ask('GET', '/api/profiles').find((item) => item.id === ids[name]);
  // 담당 파일 모두와, 이 기능이 바꾸는 DB 의 줄
  const all = () => ({
    files: Object.fromEntries(fs.readdirSync(dir, { recursive: true }).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort().map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')])),
    agents: h.store.all('SELECT * FROM agents ORDER BY id'), forgotten: h.store.all('SELECT * FROM forgotten'), tidies: h.store.all('SELECT * FROM tidies'), names: h.store.all('SELECT id, name FROM assignments'),
  });
  const refuse = (pattern, ...args) => { const before = all(); assert.throws(() => ask(...args), pattern); assert.deepEqual(all(), before, '거절하면 아무것도 바뀌지 않는다'); };
  return {
    h, dir, ids, fileOf, ask, text, items, id, view, all, refuse,
    edit: (name, item, body) => ask('POST', `/api/profiles/${ids[name]}/memories/${item}`, body),
    drop: (name, item, body = {}) => ask('POST', `/api/profiles/${ids[name]}/memories/${item}/remove`, body).removed,
    removed: () => ask('GET', '/api/profiles/removed'),
    restart: () => { h.hub.profiles = new Profiles(dir); agentsOf(h.hub, h.project); },
  };
}
// from 번째부터 to 번째까지의 파일 쓰기를 실패하게 한다
function failAt(h, from, to = from) {
  const write = h.hub.profiles.write.bind(h.hub.profiles);
  let count = 0;
  h.hub.profiles.write = (file, text) => { count += 1; if (count >= from && count <= to) throw new Error('EPERM: 파일이 열려 있음'); write(file, text); };
  return () => { delete h.hub.profiles.write; };
}
const closing = { result: 'done', summary: '끝', unverified: [] }; // 오너의 보고
// 담당 하나에게 배정을 맡긴다
function give(h, name, paths = ['src']) {
  const { id, root } = h.issue(`${name}의 일`);
  h.card(root, 'L1'); h.ok(root, 'delegate', { assignments: [job(name, paths)] }); h.end(root);
  return { id, root, lead: h.child(root, name) };
}

test('목록은 담당의 이름과 바쁜 정도, 기억마다 번호와 함께 갖는 담당을 준다', (t) => {
  const { h, ids, ask, id, view } = setup(t);
  const list = ask('GET', '/api/profiles');
  assert.deepEqual(list.map(({ name, plainName, busy }) => [name, plainName, busy]), [['서버 담당', '서버', 0], ['화면 담당', '화면', 0], ['문서 담당', '문서', 0]]);
  const [rules, facts] = view('서버').sections;
  assert.deepEqual(rules.items.map((item) => [item.id, item.text, item.shared]), [[id('서버', '함께'), '함께 지킬 규칙', ['화면 담당']], [id('서버', '서버만'), '서버만의 규칙 둘째 줄', []]]);
  assert.deepEqual(facts.items.map((item) => [item.text, item.shared]), [['첫째 사실', []], ['별난 사실 이어 쓴 줄', []], ['끝 사실', []]]);
  assert.deepEqual(view('화면').sections[0].items.map((item) => item.shared), [[], ['서버 담당']], '두 줄로 나눠 적어도 같은 기억이다');
  // 다른 프로젝트의 같은 기억은 함께 갖는 것이 아니다
  const other = h.store.insert('projects', { name: '다른 것', path: 'C:\\다른 것', consent_at: 1, created_at: 1 });
  const { id: far } = ask('POST', `/api/projects/${other}/agents`, { name: '서버', area: '서버', paths: [] });
  h.hub.profiles.write(h.store.get('agents', far).file, SCREEN);
  assert.deepEqual(view('서버').sections[0].items[0].shared, ['화면 담당']);
  assert.ok(ids.서버 !== far && ask('GET', '/api/profiles').length === 4);
});

test('기억 한 줄을 고치면 글만 바뀌고 자리와 근거와 손으로 적은 다른 줄은 글자 그대로다', (t) => {
  const { text, id, edit, items } = setup(t);
  assert.deepEqual(edit('서버', id('서버', '별난'), { text: '  고친\n 사실 ' }).names, ['서버 담당']);
  assert.equal(text('서버'), SERVER.replace('- 별난 사실\r\n  이어 쓴 줄\r\n', '- 고친 사실\r\n'));
  edit('서버', id('서버', '첫째'), { text: '별표도 그대로' });
  assert.match(text('서버'), /\r\n\* 별표도 그대로\r\n- 고친 사실\r\n {2}\(src\/a\.js; src\/b\.js: two\)\r\n사이에 적은 메모\r\n/);
  assert.deepEqual(items('서버').map((item) => item.text), ['함께 지킬 규칙', '서버만의 규칙 둘째 줄', '별표도 그대로', '고친 사실', '끝 사실']);
  const kept = text('서버');
  edit('서버', id('서버', '고친'), { text: '고친 사실' });
  assert.equal(text('서버'), kept, '같은 글이면 그대로다');
});

test('빈 글, 200자가 넘는 글, 줄 번호, 이미 있는 기억, 없는 번호는 쉬운 말로 거절한다', (t) => {
  const { ids, id, refuse, edit } = setup(t);
  const at = (item, name = '서버') => ['POST', `/api/profiles/${ids[name]}/memories/${item}`];
  const one = id('서버', '첫째');
  for (const given of [undefined, '', ' \n ', 3]) refuse(/적어 주세요/, ...at(one), { text: given });
  refuse(/200자까지/, ...at(one), { text: '가'.repeat(201) });
  refuse(/줄 번호는/, ...at(one), { text: 'src/a.js:12 를 본다' });
  refuse(/이미 같은 기억/, ...at(one), { text: '끝 사실' });
  refuse(/그사이 이 기억이 바뀌었거나/, ...at('00000000'), { text: '새 글' });
  refuse(/그사이 이 기억이 바뀌었거나/, ...at(id('화면', '화면 사실')), { text: '새 글', all: true });
  refuse(/그사이 이 기억이 바뀌었거나/, 'POST', `/api/profiles/${ids.서버}/memories/00000000/remove`);
  refuse({ status: 404 }, 'POST', '/api/profiles/99/memories/00000000', { text: '새 글' });
  assert.ok(edit('서버', one, { text: '가'.repeat(200) }));
});

test('보는 사이 파일을 손으로 고쳤으면 옛 번호로는 어떤 줄도 바뀌지 않는다', (t) => {
  const { ids, id, text, fileOf, refuse, drop } = setup(t);
  const old = id('서버', '끝 사실');
  fs.writeFileSync(fileOf('서버'), text('서버').replace('끝 사실', '손으로 고친 끝 사실'));
  refuse(/그사이/, 'POST', `/api/profiles/${ids.서버}/memories/${old}`, { text: '새 글' });
  refuse(/그사이/, 'POST', `/api/profiles/${ids.서버}/memories/${old}/remove`);
  // 앞에 줄이 늘어 자리만 밀린 것은 같은 기억이다
  const one = id('서버', '첫째');
  fs.writeFileSync(fileOf('서버'), text('서버').replace('## 알아낸 사실\r\n', '## 알아낸 사실\r\n- 끼워 넣은 사실\r\n'));
  const before = text('서버');
  drop('서버', one);
  assert.equal(text('서버'), before.replace('* 첫째 사실\r\n', ''));
});

test('함께 갖는 기억은 이 담당만, 또는 함께 갖는 담당 모두를 바꾼다', (t) => {
  const { id, text, edit, items, view, drop, removed, ask } = setup(t);
  edit('서버', id('서버', '함께'), { text: '서버만 달라진 규칙' });
  assert.equal(text('화면'), SCREEN, 'all 이 없으면 이 담당만');
  assert.deepEqual(view('화면').sections[0].items[1].shared, []);
  edit('서버', id('서버', '달라진'), { text: '함께 지킬 규칙' });
  assert.deepEqual(edit('화면', id('화면', '함께'), { text: '모두 바꾼 규칙', all: true }).names, ['서버 담당', '화면 담당']);
  assert.equal(text('화면'), SCREEN.replace('* 함께\n  지킬 규칙', '* 모두 바꾼 규칙'));
  assert.equal(text('서버'), SERVER.replace('함께 지킬 규칙', '모두 바꾼 규칙'));
  // 한쪽에 이미 고친 글과 같은 기억이 있으면 둘 다 그대로다
  assert.throws(() => edit('화면', id('화면', '모두'), { text: '화면 규칙', all: true }), /화면 담당에게 이미 같은 기억/);
  // 이 담당에게서만 지우기
  const both = id('서버', '모두');
  const one = drop('서버', both);
  assert.ok(items('화면').some((item) => item.id === both) && !items('서버').some((item) => item.id === both));
  assert.deepEqual(ask('POST', `/api/profiles/removed/${one}/restore`), { names: ['서버 담당'] });
  // 모두에게서 지우고 되돌리기
  const two = drop('화면', both, { all: true });
  assert.ok(![...items('화면'), ...items('서버')].some((item) => item.id === both));
  assert.deepEqual(removed().memories.map((item) => [item.id, item.names]), [[two, ['서버 담당', '화면 담당']]]);
  assert.deepEqual(ask('POST', `/api/profiles/removed/${two}/restore`), { names: ['서버 담당', '화면 담당'] });
  assert.ok([items('화면'), items('서버')].every((list) => list.some((item) => item.id === both)));
});

test('지운 기억은 줄 그대로 되돌아오고, 겹쳐 적지 않으며, 최근 것부터 보인다', (t) => {
  const { h, ids, id, text, items, drop, removed, ask, fileOf, refuse, restart } = setup(t);
  const before = items('서버').map((item) => item.id).sort();
  const odd = id('서버', '별난');
  const first = drop('서버', odd);
  assert.equal(text('서버'), SERVER.replace('- 별난 사실\r\n  이어 쓴 줄\r\n  (src/a.js; src/b.js: two)\r\n', ''));
  h.advance(1000);
  const second = drop('서버', id('서버', '끝 사실'));
  restart(); // 허브를 껐다 켜도 남는다
  const [last, old] = removed().memories;
  assert.deepEqual([last.id, old.id], [second, first]);
  assert.deepEqual([old.text, old.kind, old.where, old.names, old.projectId, typeof old.at], ['별난 사실 이어 쓴 줄', 'fact', ['src/a.js', 'src/b.js: two'], ['서버 담당'], h.project, 'number']);
  assert.deepEqual(ask('POST', `/api/profiles/removed/${first}/restore`), { names: ['서버 담당'] });
  assert.match(text('서버'), /- 별난 사실\r\n {2}이어 쓴 줄\r\n {2}\(src\/a\.js; src\/b\.js: two\)\r\n/, '두 줄로 적은 것도 그대로');
  assert.deepEqual(removed().memories.map((item) => item.id), [second]);
  refuse(/이미 되돌린/, 'POST', `/api/profiles/removed/${first}/restore`);
  // 그사이 손으로 같은 기억을 다시 적었다
  fs.writeFileSync(fileOf('서버'), text('서버').replace('* 첫째 사실', '* 첫째 사실\r\n- 끝 사실'));
  const kept = text('서버');
  assert.deepEqual(ask('POST', `/api/profiles/removed/${second}/restore`), { names: ['서버 담당'] });
  assert.equal(text('서버'), kept);
  assert.deepEqual(items('서버').map((item) => item.id).sort(), before);
  assert.deepEqual(removed().memories, []);
  // 담당이 지워졌으면 까닭을 알리고, 담당을 되돌린 뒤에는 된다
  const third = drop('서버', odd);
  ask('POST', `/api/agents/${ids.서버}/remove`);
  assert.deepEqual(removed().memories[0].names, ['서버 담당']);
  refuse(/서버 담당이 지워져 있습니다/, 'POST', `/api/profiles/removed/${third}/restore`);
  ask('POST', `/api/agents/${ids.서버}/restore`);
  ask('POST', `/api/profiles/removed/${third}/restore`);
  assert.ok(items('서버').some((item) => item.id === odd));
});

test('함께 갖던 담당 가운데 하나만 지워졌으면 남은 담당에게 되돌리고, 지운 담당도 돌아오면 그 기억을 갖는다', (t) => {
  const { ids, id, items, drop, ask, removed } = setup(t);
  const both = id('서버', '함께');
  const number = drop('서버', both, { all: true });
  ask('POST', `/api/agents/${ids.화면}/remove`);
  assert.deepEqual(removed().memories[0].names, ['서버 담당', '화면 담당']);
  assert.deepEqual(ask('POST', `/api/profiles/removed/${number}/restore`), { names: ['서버 담당'] });
  ask('POST', `/api/agents/${ids.화면}/restore`);
  assert.ok([items('화면'), items('서버')].every((list) => list.some((item) => item.id === both)));
});

test('쓰기에 실패하면 파일도 DB 도 앞 그대로다', (t) => {
  const { h, ids, id, text, all, drop, ask } = setup(t);
  const both = id('서버', '함께');
  const at = `/api/profiles/${ids.서버}/memories/${both}`;
  const tries = [['POST', at, { text: '새 글', all: true }], ['POST', `${at}/remove`, { all: true }], ['POST', `/api/agents/${ids.서버}`, { name: '뒷단' }]];
  const failEach = (args, writes) => {
    for (let n = 1; n <= writes; n += 1) {
      const [before, restore] = [all(), failAt(h, n)];
      assert.throws(() => ask(...args), /아무것도 바꾸지 않았습니다/);
      restore();
      assert.deepEqual(all(), before, `${args[1]} ${n}번째 쓰기`);
    }
  };
  failEach(tries[0], 3); failEach(tries[1], 3); failEach(tries[2], 2);
  const number = drop('서버', both, { all: true });
  failEach(['POST', `/api/profiles/removed/${number}/restore`], 3);
  assert.ok(ask('POST', `/api/profiles/removed/${number}/restore`));
  // 되돌리기까지 막혔으면 다음에 읽을 때 되돌리고, 그 전에는 기억을 빼지 않는다
  const before = all();
  const stuck = failAt(h, 3, 99);
  assert.throws(() => ask(...tries[1]), /아무것도 바꾸지/);
  assert.throws(() => ask('POST', `/api/profiles/${ids.서버}/memories/${id('서버', '첫째')}/remove`), /아직 정리하지 못했습니다|담당 파일/);
  stuck();
  agentsOf(h.hub, h.project);
  assert.deepEqual(all(), before);
  assert.ok(text('서버').includes('첫째 사실'));
});

test('파일을 쓴 뒤 DB 에 저장하기 전에 꺼지면 다시 켰을 때 앞 상태로 돌아간다', (t) => {
  const { h, ids, id, all, ask, drop, restart, fileOf } = setup(t);
  const both = id('서버', '함께');
  const cut = (...args) => {
    const before = all();
    assert.throws(() => h.store.tx(() => { ask(...args); throw new Error('꺼짐'); }), /꺼짐/);
    assert.notDeepEqual(all().files, before.files, '파일은 이미 써졌다');
    restart();
    assert.deepEqual(all(), before, args[1]);
  };
  cut('POST', `/api/profiles/${ids.서버}/memories/${both}`, { text: '새 글', all: true });
  cut('POST', `/api/profiles/${ids.서버}/memories/${both}/remove`, { all: true });
  cut('POST', `/api/agents/${ids.서버}`, { name: '뒷단' });
  const number = drop('서버', both, { all: true });
  cut('POST', `/api/profiles/removed/${number}/restore`);
  // 꺼진 사이 손으로 고친 파일은 그대로 두고 빠진 기억만 되살린다
  assert.throws(() => h.store.tx(() => { drop('서버', id('서버', '첫째')); throw new Error('꺼짐'); }), /꺼짐/);
  fs.appendFileSync(fileOf('서버'), '손으로 더한 줄\r\n');
  restart();
  const now = fs.readFileSync(fileOf('서버'), 'utf8');
  assert.ok(now.includes('첫째 사실') && now.includes('손으로 더한 줄'));
});

test('읽지 못하는 담당 파일이 있으면 모두 바꾸기는 까닭을 알리고 아무것도 바꾸지 않는다', (t) => {
  const { h, ids, id, refuse, edit, ask } = setup(t);
  const both = id('서버', '함께');
  const { file } = h.store.get('agents', ids.화면);
  const read = h.hub.profiles.read.bind(h.hub.profiles);
  h.hub.profiles.read = (name) => { if (name === file) throw new Error('EBUSY'); return read(name); };
  refuse(/화면 담당의 파일을 읽지 못해/, 'POST', `/api/profiles/${ids.서버}/memories/${both}`, { text: '새 글', all: true });
  assert.ok(ask('GET', '/api/profiles').find((item) => item.id === ids.화면).unreadable);
  assert.ok(edit('서버', both, { text: '서버만 새 글' }));
});

test('기억을 고치거나 지우면 앞 목록의 정리안은 거두고, 뒤늦게 온 답도 지운 기억을 되살리지 못한다', async (t) => {
  const { h, ids, id, items, edit, drop } = setup(t);
  const { id: issue } = h.issue();
  const waiting = () => h.store.insert('tidies', { agent_id: ids.서버, issue_id: issue, status: 'pending', body: { removed: [{ kind: 'fact', text: '첫째 사실', where: [] }], added: [{ kind: 'fact', text: '첫째 사실을 줄인 것', where: [] }], before: 5, after: 5 }, created_at: h.hub.now() });
  const reason = (number) => h.store.get('tidies', number);
  const one = waiting();
  edit('서버', id('서버', '첫째'), { text: '고친 첫째' });
  assert.deepEqual([reason(one).status, reason(one).error, pendingTidies(h.hub, issue).length], ['failed', '사용자가 기억을 고쳐 목록이 달라짐', 0]);
  const two = waiting();
  drop('서버', id('서버', '고친 첫째'));
  assert.deepEqual([reason(two).status, reason(two).error], ['failed', '사용자가 기억을 지워 목록이 달라짐']);
  assert.throws(() => decideTidy(h.hub, two, true), /이미 정한/);
  assert.ok(!items('서버').some((item) => item.text.includes('첫째')));
  // 바꾸지 않은 담당의 정리안은 그대로다
  const three = waiting();
  edit('화면', id('화면', '화면 사실'), { text: '고친 화면 사실' });
  assert.equal(reason(three).status, 'pending');
  await later();
});

test('이름은 일하는 중에도 바꿀 수 있고, 파일에서는 제목 줄만 바뀐다', (t) => {
  const { h, ids, text, ask, view, refuse } = setup(t);
  const { lead } = give(h, '서버');
  assert.equal(h.status(lead), 'running');
  assert.equal(view('서버').busy, 1);
  assert.deepEqual(ask('POST', `/api/agents/${ids.서버}`, { name: ' 뒷단\n서버 ' }), { ok: true });
  assert.equal(text('서버'), SERVER.replace('# 서버 담당', '# 뒷단 서버 담당'));
  assert.deepEqual([h.get(lead).name, view('서버').name, view('서버').plainName], ['뒷단 서버', '뒷단 서버 담당', '뒷단 서버']);
  refuse(/'화면' 담당은 이미 있습니다/, 'POST', `/api/agents/${ids.서버}`, { name: '화면' });
  refuse(/이름을 적어 주세요/, 'POST', `/api/agents/${ids.서버}`, {});
  h.ok(lead, 'report', done()); h.end(lead);
  assert.equal(h.status(lead), 'reported');
});

test('지운 담당은 명단·맡기기·기억·화면에서 모두 빠지고, 되돌리면 지우기 전의 기억을 모두 갖는다', (t) => {
  const { h, ids, text, ask, view, removed, refuse } = setup(t);
  const { id: old, root: first, lead } = give(h, '서버');
  h.ok(lead, 'report', done('서버 일을 끝냄')); h.end(lead);
  h.ok(first, 'accept', { id: lead }); h.ok(first, 'report', closing); h.end(first);
  const before = [text('서버'), view('서버').sections];
  h.advance(1000);
  ask('POST', `/api/agents/${ids.서버}/remove`);
  assert.equal(text('서버'), SERVER, '파일은 지우지 않는다');
  assert.deepEqual(removed().agents, [{ id: ids.서버, name: '서버 담당', projectId: h.project, at: h.hub.now(), rules: 2, facts: 3 }]);
  assert.deepEqual([stateView(h.hub).agents.map((item) => item.name), ask('GET', '/api/profiles').map((item) => item.id)], [['화면', '문서'], [ids.화면, ids.문서]]);
  assert.deepEqual(view('화면').sections[0].items[1].shared, []);
  assert.equal(issueView(h.hub, old).assignments.find((item) => item.id === lead).name, '서버', '옛 기록은 그대로다');
  const { root } = h.issue('새 일');
  assert.ok(!/- 서버:|서버만의 규칙/.test(h.prompt(root)) && h.prompt(root).includes('- 화면:'));
  h.card(root, 'L1');
  h.refused(root, 'delegate', { assignments: [job('서버')] }, /담당이 없습니다/);
  for (const [tool, args] of [['read_memories', { agent: '서버' }], ['edit_agent', { agent: '서버', name: '뒷단', why }], ['move_memories', { from: '화면', memories: ['00000000'], to: ['서버'], why }]]) h.refused(root, tool, args, /담당이 없습니다/);
  assert.ok(!h.ok(root, 'read_memories', {}).includes('서버 담당'));
  // 다른 담당에게도 지운 담당의 사실을 주지 않는다
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'])] }); h.end(root);
  assert.ok(!h.prompt(h.child(root, '화면')).includes('별난 사실'));
  for (const [url, body] of [['', { name: '뒷단' }], ['/model', { model: null }], ['/remove', {}]]) refuse({ status: 404, message: /지운 담당/ }, 'POST', `/api/agents/${ids.서버}${url}`, body);
  refuse({ status: 404 }, 'POST', `/api/profiles/${ids.서버}/memories/00000000`, { text: '글' });
  refuse(/지운 담당이 아닙니다/, 'POST', `/api/agents/${ids.문서}/restore`);
  ask('POST', `/api/agents/${ids.서버}/restore`);
  assert.deepEqual([text('서버'), view('서버').sections, removed().agents], [...before, []]);
  assert.equal(h.store.get('agents', ids.서버).name, '서버');
});

test('지운 담당과 같은 이름을 새로 만들 수 있고 기억이 섞이지 않으며, 되돌릴 때 이름이 겹치면 알린다', (t) => {
  const { h, ids, text, ask, refuse, fileOf, view } = setup(t);
  ask('POST', `/api/agents/${ids.서버}/remove`);
  const { root } = h.issue();
  h.ok(root, 'propose_agent', { name: '서버', area: '새 서버', paths: ['api'], why });
  const fresh = h.store.one("SELECT * FROM agents WHERE name = '서버'");
  assert.notEqual(fresh.id, ids.서버);
  assert.notEqual(path.join(h.hub.profiles.dir, fresh.file), fileOf('서버'));
  assert.equal(itemsOf(h.hub.profiles.read(fresh.file)).length, 0);
  refuse(/같은 이름의 서버 담당이 새로 생겼습니다/, 'POST', `/api/agents/${ids.서버}/restore`);
  // 새 담당까지 지웠다가 둘 다 되돌린다
  ask('POST', `/api/agents/${fresh.id}/remove`);
  ask('POST', `/api/agents/${ids.서버}/restore`);
  refuse(/같은 이름의/, 'POST', `/api/agents/${fresh.id}/restore`);
  ask('POST', `/api/agents/${ids.서버}`, { name: '옛 서버' });
  ask('POST', `/api/agents/${fresh.id}/restore`);
  assert.equal(view('서버').name, '옛 서버 담당');
  assert.equal(text('서버'), SERVER.replace('# 서버 담당', '# 옛 서버 담당'));
});

test('끝나지 않은 일이나 승인을 기다리는 계획·실패 카드가 있는 담당은 까닭을 알리고 지우지 않는다', async (t) => {
  const { h, ids, ask, refuse, view } = setup(t);
  const remove = (name) => ['POST', `/api/agents/${ids[name]}/remove`];
  const { lead } = give(h, '서버');
  refuse(/서버 담당에게 아직 끝나지 않은 일이 1개/, ...remove('서버'));
  // 담당은 기다리고 작업자만 도는 때, 담당은 실패했는데 작업자가 남은 때
  h.ok(lead, 'delegate', { assignments: [job('작업', ['src/a'])] }); h.end(lead);
  assert.equal(h.status(lead), 'waiting_children');
  refuse(/끝나지 않은 일이 1개/, ...remove('서버'));
  h.store.update('assignments', lead, { status: 'failed' });
  assert.equal(view('서버').busy, 1);
  refuse(/끝나지 않은 일이 1개/, ...remove('서버'));
  h.store.update('assignments', lead, { status: 'waiting_children' });
  stop(h.hub, lead); await later();
  assert.equal(view('서버').busy, 0);
  // 승인을 기다리는 계획
  const { root } = h.issue('큰 일');
  h.card(root, 'L3');
  h.ok(root, 'propose_plan', { level: 'L3', reason: '큼', text: '계획', risk, assignments: [job('화면', ['web']), job('문서', ['docs'])] }); h.end(root);
  refuse(/화면 담당에게 맡길 일이 문제 #\d+ '버튼' 에서 승인을 기다리고 있어/, ...remove('화면'));
  assert.deepEqual(ask(...remove('서버')), { ok: true }, '계획에 없고 멈춘 담당은 지워진다');
  decide(h.hub, pendingOf(h.hub, root)[0].id, { approve: false });
  // 실패 카드: 실패한 담당도, 줄여서 맡을 담당도
  const failed = give(h, '화면', ['web']);
  const run = h.live(failed.lead).run.id;
  fail(h.hub, failed.lead, '안 됨'); h.runner.end(run);
  h.advance(1000);
  h.ok(failed.root, 'raise_failure', { id: failed.lead, cause: '너무 큼', smaller: job('문서', ['web/a']) }); h.end(failed.root);
  for (const name of ['화면', '문서']) refuse(/승인을 기다리고 있어/, ...remove(name));
});

test('지운 담당의 실패·멈춘·보고한 배정을 다시 시키려 하면 담당을 먼저 되돌리라고 알린다', async (t) => {
  const { h, ids, ask, refuse } = setup(t);
  const back = /서버 담당은 지워져 있어[^]*먼저 되돌려야/;
  const failed = give(h, '서버');
  const run = h.live(failed.lead).run.id;
  fail(h.hub, failed.lead, '안 됨'); h.runner.end(run);
  h.advance(1000);
  const reported = give(h, '서버', ['server']);
  h.ok(reported.lead, 'report', done()); h.end(reported.lead);
  ask('POST', `/api/agents/${ids.서버}/remove`);
  // 같은 이름의 새 담당이 있어도 옛 배정은 옛 담당의 것이다
  const { id: fresh } = ask('POST', `/api/projects/${h.project}/agents`, { name: '서버', area: '새 서버', paths: [] });
  refuse(back, 'POST', `/api/assignments/${failed.lead}/retry`);
  h.refused(failed.root, 'rerun_assignment', { id: failed.lead, why }, back);
  h.refused(failed.root, 'edit_assignment', { id: failed.lead, goal: '새 목표', why }, back);
  h.refused(reported.root, 'send_back', { id: reported.lead, reason: '빠짐' }, back);
  h.ok(reported.root, 'accept', { id: reported.lead });
  ask('POST', `/api/agents/${fresh}/remove`);
  ask('POST', `/api/agents/${ids.서버}/restore`);
  h.ok(failed.root, 'rerun_assignment', { id: failed.lead, why });
  assert.equal(h.status(failed.lead), 'running');
});

test('다른 문제의 지시로 멈춘 지운 담당의 일은 알림의 단추로도 되살아나지 않고, 담당을 되돌리면 된다', async (t) => {
  const { h, ids, ask, refuse } = setup(t);
  const { id: home, lead } = give(h, '서버');
  const mine = h.issue('다른 요청');
  stopOrder(h.hub, h.get(lead), why, { issue: h.store.get('issues', mine.id), said: null, word: 'M1' });
  await later();
  const note = h.store.one("SELECT id FROM messages WHERE issue_id = ? AND json_extract(meta_json, '$.what') = 'stop'", home);
  const press = ['POST', `/api/assignments/${lead}/rerun`, { messageId: note.id }];
  ask('POST', `/api/agents/${ids.서버}/remove`);
  refuse(/서버 담당은 지워져 있어/, ...press);
  assert.equal(h.status(lead), 'cancelled');
  ask('POST', `/api/agents/${ids.서버}/restore`);
  ask(...press);
  assert.equal(h.status(lead), 'running');
});

test('지운 담당의 실패한 배정에는 다시 시도 단추가 없고, 검증을 맡았던 담당을 지워도 옛 문제의 단계는 그대로다', async (t) => {
  const { h, ids, ask } = setup(t);
  const failed = give(h, '서버');
  const run = h.live(failed.lead).run.id;
  fail(h.hub, failed.lead, '안 됨'); h.runner.end(run);
  const canRetry = () => issueView(h.hub, failed.id).assignments.find((item) => item.id === failed.lead).canRetry;
  assert.equal(canRetry(), true);
  ask('POST', `/api/agents/${ids.서버}/remove`);
  assert.equal(canRetry(), false);
  ask('POST', `/api/agents/${ids.서버}/restore`);
  assert.equal(canRetry(), true);
  const checker = h.agent('테스트', ['test']);
  const { id, root, lead } = give(h, '테스트', ['test']);
  h.ok(lead, 'report', done()); h.end(lead);
  h.ok(root, 'accept', { id: lead }); h.ok(root, 'report', closing); h.end(root);
  const stage = () => { const { step, skipped, progress } = issueView(h.hub, id); return { step, skipped, progress }; };
  const before = stage();
  assert.deepEqual(before.skipped, [2], '작업 없이 검증만 했다');
  ask('POST', `/api/agents/${checker}/remove`);
  assert.deepEqual(stage(), before);
});

test('아직 정하지 않은 기억 제안은 담당과 함께 빠졌다가 함께 돌아오고, 정리안은 거둔다', (t) => {
  const { h, ids, ask } = setup(t);
  const { id, root, lead } = give(h, '서버');
  h.ok(lead, 'suggest_memory', { items: [{ kind: 'rule', text: '새로 배운 규칙' }] });
  h.ok(lead, 'report', done()); h.end(lead);
  h.ok(root, 'accept', { id: lead }); h.ok(root, 'report', closing); h.end(root);
  const shown = () => issueView(h.hub, id);
  const [asked] = shown().memories;
  assert.equal(asked.text, '새로 배운 규칙');
  const tidies = ['pending', 'waiting', 'running'].map((status) => h.store.insert('tidies', { agent_id: ids.서버, issue_id: id, status, body: { removed: [], added: [], before: 5, after: 4, at: 0, tries: 1 }, created_at: h.hub.now() }));
  assert.equal(shown().tidies.length, 1);
  ask('POST', `/api/agents/${ids.서버}/remove`);
  assert.deepEqual([shown().memories, shown().tidies], [[], []]);
  assert.deepEqual(tidies.map((item) => { const { status, error } = h.store.get('tidies', item); return [status, error]; }), Array(3).fill(['failed', '담당을 지움']));
  assert.throws(() => ask('POST', `/api/issues/${id}/memories`, { save: [asked.id] }), /이미 정했거나 없는/);
  ask('POST', `/api/agents/${ids.서버}/restore`);
  assert.deepEqual(shown().memories, [asked]);
  assert.deepEqual(ask('POST', `/api/issues/${id}/memories`, { save: [asked.id] }), { saved: 1 });
  assert.ok(h.hub.profiles.read(h.store.get('agents', ids.서버).file).includes('- 새로 배운 규칙'));
});

test('제거한 프로젝트의 지운 것은 보이지도 되돌려지지도 않고, 프로젝트의 이름을 바꿔도 지운 담당의 파일이 따라간다', (t) => {
  const { h, ids, id, ask, drop, removed, refuse, text } = setup(t);
  const number = drop('화면', id('화면', '화면 사실'));
  ask('POST', `/api/agents/${ids.서버}/remove`);
  assert.equal(stateView(h.hub).removed.length, 0);
  removeProject(h.hub, h.project);
  assert.deepEqual(removed(), { memories: [], agents: [] });
  assert.equal(stateView(h.hub).removed[0].agents, 2);
  refuse({ status: 404 }, 'POST', `/api/agents/${ids.서버}/restore`);
  refuse({ status: 404 }, 'POST', `/api/profiles/removed/${number}/restore`);
  refuse({ status: 404 }, 'POST', `/api/agents/${ids.화면}/remove`);
  restoreProject(h.hub, h.project, {});
  assert.deepEqual([removed().memories.length, removed().agents.length], [1, 1]);
  ask('POST', `/api/projects/${h.project}`, { name: '새 이름' });
  assert.match(h.store.get('agents', ids.서버).file, /^새 이름\//);
  ask('POST', `/api/agents/${ids.서버}/restore`);
  assert.equal(text('서버'), SERVER);
});

test('이 기능이 없던 버전의 DB 도 담당을 그대로 갖고 열린다', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '허브 옛 DB '));
  let store;
  t.after(() => { store?.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'hub.db');
  const at = MIGRATIONS.findIndex((sql) => sql.includes('CREATE TABLE forgotten'));
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  for (let i = 0; i < at; i += 1) { old.exec(MIGRATIONS[i]); old.prepare('INSERT INTO schema_version VALUES (?, 1)').run(i + 1); }
  old.exec("INSERT INTO projects (id, name, path, created_at) VALUES (1, '예제', 'C:/예제', 1); INSERT INTO agents (id, project_id, name, area, created_at, file) VALUES (7, 1, '서버', '서버', 1, '예제/서버.md')");
  old.close();
  store = new Store(file, { backup: false });
  const { id, name, file: place, removed_at: removed, removed_name: label } = store.get('agents', 7);
  assert.deepEqual([store.version, id, name, place, removed, label], [MIGRATIONS.length, 7, '서버', '예제/서버.md', null, null]);
  assert.deepEqual(store.all('SELECT * FROM forgotten'), []);
});
