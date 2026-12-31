// 허브를 재시작해야만 이어 할 수 있는 일(core/restart.js): AI 없이 기다리다 재시작하면 한 번만 저절로 시작하는지. 토큰과 프로세스를 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRoom, done, job, makeHub, prompts, risk } from './helpers.js';
import { copyHub } from './copy.js';
import { Stale } from '../server/api/stale.js';
import { sendMessage, stop, stopIssue } from '../server/core/control.js';
import { decide } from '../server/core/approvals.js';
import { issueView } from '../server/core/view.js';
import { projectText } from '../server/core/overview.js';

const WHY = '고친 허브 코드가 재시작해야 적용됨';
const LATER = { why: WHY, todo: '새 코드로 도는지 확인' };
const partial = (extra = {}) => done('고쳤고 재시작이 남음', { result: 'partial', cause: 'restart', afterRestart: LATER, ...extra });

// 허브의 코드 흉내. running 은 도는 코드, folder 는 폴더의 코드다
class Code {
  running = 'a'; folder = 'a'; building = false;
  old() { return this.running === this.folder ? [] : [{ area: 'server', id: this.running }]; }
  passed(places) { return !this.building && (places.every((item) => item.id !== this.running) || !this.old().length); }
  isMine() { return false; }
}
// 허브가 꺼졌다 켜진 것과 같다. 코드를 적지 않으면 폴더의 코드로 켜진다
function reboot(h, running = h.hub.code.folder) {
  h.hub.code.running = running;
  h.hub.startedAt += 1;
  h.hub.tick();
}
const runsOf = (h, id) => h.store.one('SELECT count(*) AS n FROM runs WHERE assignment_id = ?', id).n;
const allRuns = (h) => h.store.one('SELECT count(*) AS n FROM runs').n;

function started() {
  const h = makeHub();
  h.hub.code = new Code();
  h.agent('화면');
  const { id, root } = h.issue();
  h.card(root, 'L1');
  h.ok(root, 'delegate', { assignments: [job('화면')] }); h.end(root);
  return { h, id, root, lead: h.child(root, '화면') };
}
// 담당이 허브의 코드를 고치고 재시작이 필요하다고 보고한 상태
function reported() {
  const all = started();
  const { h, lead } = all;
  h.hub.code.folder = 'b';
  h.ok(lead, 'report', partial()); h.end(lead);
  return all;
}
const leave = (h, root, extra = {}) => h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { goal: '새 코드로 도는지 확인한다', afterRestart: WHY, ...extra })] });
// 오너가 남은 일을 재시작 뒤로 남긴 상태
function waiting() {
  const all = reported();
  const { h, root, lead } = all;
  h.ok(root, 'accept', { id: lead });
  leave(h, root); h.end(root);
  return { ...all, next: h.child(root, '화면') };
}

test('재시작 뒤에 할 일은 AI 없이 기다리다가, 재시작하면 저절로 한 번만 시작한다', () => {
  const { h, id, root, lead } = reported();
  const told = h.prompt(root);
  assert.match(told, /\[재시작해야 이어 할 수 있음 #2\]\n까닭: 고친 허브 코드가 재시작해야 적용됨\n재시작 뒤에 할 일: 새 코드로 도는지 확인/);
  assert.match(told, /accept 하고[\s\S]*afterRestart/);
  h.ok(root, 'accept', { id: lead });
  assert.match(leave(h, root), /사용자가 허브를 재시작하면 저절로 시작합니다/);
  const next = h.child(root, '화면');
  h.refused(root, 'report', { result: 'done', summary: '끝' }, /재시작을 기다림[\s\S]*턴을 끝내세요/);
  h.events(root, [{ kind: 'text', text: '재시작을 눌러 주세요' }]);
  h.end(root);
  assert.deepEqual([h.status(root), h.status(next), h.get(next).hold], ['waiting_children', 'queued', 'restart']);
  assert.equal(h.store.one("SELECT text FROM messages WHERE sender = 'owner'").text, '재시작을 눌러 주세요', '오너의 말이 대화에 남는다');

  const before = allRuns(h);
  for (let n = 0; n < 20; n += 1) h.advance(60_000);
  assert.equal(allRuns(h), before, '기다리는 동안 아무도 돌지 않는다');
  const view = issueView(h.hub, id);
  assert.equal(view.progress, '대기', '완료대기로 보이지 않는다');
  assert.match(view.why, /재시작을 기다림 .*누르면 저절로/);

  reboot(h);
  assert.equal(h.status(next), 'running');
  assert.match(h.prompt(next), /새 코드로 도는지 확인한다[\s\S]*\[재시작 뒤에 이어서 하는 일\]\n사용자가 허브를 재시작해 시작한다/);
  reboot(h); h.hub.code.folder = 'c'; reboot(h);
  assert.equal(runsOf(h, next), 1, '또 재시작해도 다시 시작하지 않는다');
  h.ok(next, 'report', done('확인함')); h.end(next);
  h.ok(root, 'accept', { id: next });
  h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
  assert.equal(issueView(h.hub, id).progress, '완료대기');
  reboot(h);
  assert.equal(runsOf(h, next), 1);
});

test('이미 새 코드로 돌면 기다리지 않는다: 담당의 요청은 거부하고, 오너가 남긴 일은 바로 시작한다', () => {
  const { h, root, lead } = started();
  h.refused(lead, 'report', partial(), /이미 폴더에 있는 코드로 돌고 있어/);
  h.ok(lead, 'report', done()); h.end(lead);
  h.ok(root, 'accept', { id: lead });
  assert.doesNotMatch(leave(h, root), /재시작하면/); h.end(root);
  const next = h.child(root, '화면');
  assert.equal(h.status(next), 'running');
  assert.match(h.prompt(next), /기다리지 않고 시작한다/);
});

test('오너가 남기기 전에 사용자가 재시작했으면, 그 뒤에 폴더가 또 바뀌었어도 바로 시작한다', () => {
  const { h, root, lead } = reported();
  reboot(h);
  h.hub.code.folder = 'c';
  h.ok(root, 'accept', { id: lead });
  leave(h, root); h.end(root);
  assert.equal(h.status(h.child(root, '화면')), 'running');
});

test('앞의 코드로 다시 켜지면 그 까닭을 알리며 더 기다리고, 고친 것이 되돌려져 재시작할 것이 없으면 시작해 알아보게 한다', () => {
  const { h, id, next } = waiting();
  reboot(h, 'a');
  assert.deepEqual([h.status(next), h.get(next).hold], ['queued', 'restart']);
  assert.match(issueView(h.hub, id).why, /재시작했지만 필요한 코드가 아직 적용되지 않음/);
  h.hub.code.folder = 'a';
  h.hub.tick();
  assert.equal(h.status(next), 'running');
  assert.match(h.prompt(next), /적용되지 않았으면 같은 확인을 되풀이하지 말고/);
});

test('재시작을 준비하며 화면을 빌드하는 동안에는 시작하지 않는다', () => {
  const { h, next } = waiting();
  h.hub.code.building = true; h.hub.code.folder = 'a'; h.hub.tick();
  assert.equal(h.status(next), 'queued');
  h.hub.code.building = false; h.hub.tick();
  assert.equal(h.status(next), 'running');
});

test('재시작을 기다리는 보고는 되돌려 보낼 수 없고, 재시작한 뒤에는 된다', () => {
  const { h, root, lead } = reported();
  h.refused(root, 'send_back', { id: lead, reason: '재시작 뒤 확인' }, /아직 재시작하지 않았습니다[\s\S]*afterRestart/);
  assert.equal(h.get(lead).send_backs, 0);
  reboot(h);
  h.ok(root, 'send_back', { id: lead, reason: '빠짐' });
  assert.equal(h.status(lead), 'running');
});

test('재시작 뒤에 할 일을 남기지 않고 끝내려 하면 한 번만 되묻는다', () => {
  const { h, root, lead } = reported();
  h.ok(root, 'accept', { id: lead });
  h.refused(root, 'report', { result: 'done', summary: '끝' }, /재시작 뒤에 할 일을 아직 맡기지 않았습니다: #2 새 코드로 도는지 확인/);
  h.ok(root, 'report', { result: 'done', summary: '끝' }); h.end(root);
  assert.equal(h.status(root), 'reported');
});

test('막힘으로 보고하며 재시작 뒤로 남길 수 없고, 작업자의 보고에는 그 칸이 없다', () => {
  const { h, lead } = started();
  h.hub.code.folder = 'b';
  h.refused(lead, 'report', partial({ result: 'blocked' }), /partial/);
  h.ok(lead, 'delegate', { assignments: [job('일꾼', ['src/a'])] }); h.end(lead);
  h.refused(h.child(lead, '일꾼'), 'report', partial(), /afterRestart: 없는 칸/);
});

test('사용자가 멈춘 일은 재시작해도 되살아나지 않고, 새로 말하기 전에는 재시작 뒤의 일로도 다시 맡기지 못한다', () => {
  for (const halt of [(all) => stop(all.h.hub, all.next), (all) => stopIssue(all.h.hub, all.id)]) {
    const all = waiting();
    const { h, next } = all;
    halt(all);
    reboot(h); h.advance(60_000);
    assert.deepEqual([h.status(next), runsOf(h, next)], ['cancelled', 0]);
  }
  const { h, root, next } = waiting();
  stop(h.hub, next);
  h.refused(root, 'delegate', { assignments: [job('화면', ['src'], { goal: '다른 말로', afterRestart: WHY })] }, /사용자가 멈춘 일/);
});

test('기다리는 사이 온 말은 오너가 바로 받고, 고친 내용은 재시작 뒤에 전해진다', () => {
  const { h, id, root, next } = waiting();
  sendMessage(h.hub, id, { text: '크기도 봐 줘' });
  assert.match(h.prompt(root), /크기도 봐 줘/);
  assert.match(h.prompt(root), /#3 화면: 대기 · 사용자가 허브를 재시작하면 저절로 시작함/);
  assert.match(h.ok(root, 'project_status', { issue: id }), /사용자가 재시작해야 풀림/);
  h.ok(root, 'edit_assignment', { id: next, why: '크기도 봄', goal: '새 코드와 크기를 확인한다' }); h.end(root);
  assert.deepEqual([h.status(root), h.status(next), h.get(next).hold], ['waiting_children', 'queued', 'restart'], '되묻거나 실패로 끝내지 않는다');
  reboot(h);
  assert.match(h.prompt(next), /목표: 새 코드와 크기를 확인한다/);
  assert.equal(runsOf(h, next), 1);
});

test('오너가 멈추고 기다리지 않게 새로 맡길 수 있고, 멈춘 일을 다시 실행하면 이어서 기다린다', () => {
  const { h, id, root, next } = waiting();
  sendMessage(h.hub, id, { text: '재시작 없이 할 수 있는 것부터 해 줘' });
  h.ok(root, 'stop_assignment', { id: next, why: '먼저 할 것이 있음' });
  h.ok(root, 'rerun_assignment', { id: next, why: '재시작 뒤에 할 것도 남음' });
  h.ok(root, 'delegate', { assignments: [job('화면', ['src'], { goal: '지금 할 것' })] }); h.end(root);
  assert.deepEqual([h.status(next), h.get(next).hold, h.status(h.child(root, '화면'))], ['queued', 'restart', 'running']);
  reboot(h);
  assert.equal(runsOf(h, next), 1);
});

test('위험을 승인받는 계획에 적은 재시작 뒤의 일도 승인된 뒤 재시작을 기다린다', () => {
  const { h, root, lead } = reported();
  h.ok(root, 'accept', { id: lead });
  h.card(root, 'L2');
  h.ok(root, 'propose_plan', { level: 'L2', reason: '위험', text: '재시작 뒤 확인', risk, assignments: [job('화면', ['src'], { goal: '확인', afterRestart: WHY })] }); h.end(root);
  decide(h.hub, h.store.one("SELECT id FROM approvals WHERE status = 'pending'").id, { approve: true });
  const next = h.child(root, '화면');
  assert.equal(h.get(next).hold, 'restart');
  reboot(h);
  assert.equal(h.status(next), 'running');
});

test('현황에 재시작을 기다린다는 것과 사용자가 재시작해야 한다는 것이 보인다', () => {
  const { h } = waiting();
  assert.match(projectText(h.hub, h.store.get('projects', h.project), 0), /걸린 까닭: 허브 재시작을 기다림 · 왼쪽 아래 '서버 재시작'을 누르면[\s\S]*사용자가 재시작해야 풀림/);
});

test('사본에서 고친 허브 코드는 원본에 합친 뒤에 재시작을 기다린다', { timeout: 120_000 }, async (t) => {
  const h = await copyRoom(t, { 'server/a.js': '1\n', 'b.txt': '1\n' });
  const code = new Code();
  code.running = '1\n';
  Object.defineProperty(code, 'folder', { get: () => h.read('server/a.js') });
  code.isMine = (folder, files) => folder === h.source && files.some((file) => file.startsWith('server/'));
  h.hub.code = code;
  const { root, ids: [lead] } = await h.give(['고치기']);
  h.refused(lead, 'report', partial({ changedFiles: ['b.txt'] }), /이미 폴더에 있는 코드로/);
  h.edit(lead, 'server/a.js', '2\n');
  await h.finish(lead, { result: 'partial', cause: 'restart', changedFiles: ['server/a.js'], afterRestart: LATER });
  assert.equal(h.read('server/a.js'), '2\n', '먼저 원본에 합친다');
  assert.deepEqual(h.report(lead).files.restart, { places: [{ area: 'server', id: '1\n' }], left: false });
  h.ok(root, 'accept', { id: lead });
  leave(h, root, { paths: ['.'] }); h.end(root);
  await h.calm();
  const next = h.child(root, '화면');
  assert.deepEqual([h.get(next).hold, h.get(next).copy_id], ['restart', null]);
  code.running = '2\n'; h.hub.tick();
  await h.calm();
  assert.equal(h.status(next), 'running');
  assert.equal(h.inCopy(next, 'server/a.js'), '2\n', '재시작 뒤의 원본에서 사본을 만든다');
});

test('서버의 코드와 화면이 옛것인지 바로 알고, 새 코드로 켜졌거나 되돌렸으면 지나간다', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 재시작 뒤 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const files = copyHub(base);
  const open = () => new Stale({ hub: { store: { all: () => [] } }, live: { send() {} }, base, lock: path.join(base, 'prepare.lock'), settleMs: 1 });
  const first = open();
  assert.deepEqual(first.old(), []);
  assert.ok(first.passed([]));
  const back = files.edit('server/core/hub.js', (text) => `${text}\n// 고침\n`);
  const places = first.old();
  assert.deepEqual(places.map((item) => item.area), ['server']);
  assert.equal(first.passed(places), false);
  await first.look();
  assert.equal(first.passed(places), false);

  const second = open();
  files.write('server/core/new.js', '1');
  assert.ok(second.passed(places), '그 뒤에 폴더가 또 바뀌어도 필요한 코드는 돌고 있다');
  assert.equal(second.passed(second.old()), false);

  fs.rmSync(path.join(base, 'server/core/new.js')); back();
  await first.look();
  assert.ok(first.passed(places), '되돌려서 재시작할 것이 없다');

  files.write('web/src/main.jsx', '1');
  const page = first.old();
  assert.deepEqual(page.map((item) => item.area), ['web']);
  assert.equal(open().passed(page), false, '화면을 새로 만들지 않고 켜졌다');
  files.write('prepare.lock', '');
  files.write('web/dist/.prepared', '새로 만듦');
  assert.equal(first.passed(page), false, '만드는 중이다');
  fs.rmSync(path.join(base, 'prepare.lock'));
  assert.ok(first.passed(page));

  assert.ok(first.isMine(base, ['src/a.js', 'server\\core\\hub.js']));
  assert.ok(!first.isMine(base, ['ARCHITECTURE.md', 'test/a.test.js']));
  assert.ok(!first.isMine(path.join(base, '다른 곳'), ['server/core/hub.js']));
});

test('지시문은 되풀이하지 말고 보고하게 하고, 재시작은 사용자에게 맡긴다', () => {
  for (const role of ['owner', 'lead', 'worker']) assert.match(prompts[role], /허브\(너를 돌리는 서버\)를 재시작해야[^\n]*(되풀이하지|또 시키지) 않는다/, role);
  assert.match(prompts.owner, /재시작은 사용자만 한다/);
  assert.match(prompts.lead, /허브를 직접 끄거나 켜거나 재시작하지 않는다/);
  assert.match(prompts.worker, /허브를 직접 끄거나 켜거나 재시작하지 않는다/);
});
