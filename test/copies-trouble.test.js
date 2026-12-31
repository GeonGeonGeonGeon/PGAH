// 사본의 일을 원본에 합치다 생기는 일: 서버가 꺼짐, 파일이 잠김, 사용자가 원본을 고침, 멈춤, 일하는 도중에 스위치를 켜고 끔. 어느 때든 내용이 사라지지 않아야 한다. 폴더와 git 은 진짜다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MODELS, copyRoom } from './helpers.js';
import { Hub } from '../server/core/hub.js';
import { complete, sendMessage, stop } from '../server/core/control.js';
import { waitReason } from '../server/core/schedule.js';
import { copiesView, removeCopy, setCopies, settled } from '../server/core/workcopies.js';

const LINES = `${Array.from({ length: 12 }, (_, index) => `줄 ${index + 1}`).join('\n')}\n`;
const line = (number, text) => (old) => old.replace(new RegExp(`^줄 ${number}( .*)?$`, 'm'), `줄 ${number} ${text}`);
const text = (...changes) => changes.reduce((old, change) => change(old), LINES);
const CHECK = { checks: [{ id: 'C1', what: '시험', minLevel: '검사됨', command: 'node --test' }] };

// 원본에 쓰는 도중 꺼진 것을 흉내 낸다: 무엇을 쓸지 적었고, 앞의 것은 다 썼고, 다음 것은 반만 쓰였고, 나머지는 쓰지 못했다
function dieWriting(h, id) {
  const { landing } = h.hub.copying;
  h.hub.copying.landing = async (copy) => {
    const plan = await landing(copy);
    const row = h.copy(id);
    const put = (data) => (data === null ? null : h.hub.blobs.put(data));
    h.store.update('copies', row.id, { merge: { ...row.merge, tree: plan.tree, items: plan.items.map((item) => ({ path: item.path, before: put(item.before), after: put(item.after) })) } });
    fs.writeFileSync(path.join(h.source, plan.items[0].path), plan.items[0].after);
    fs.writeFileSync(path.join(h.source, plan.items[1].path), plan.items[1].after.subarray(0, 5));
    h.hub.closed = true;
    h.hub.copying.landing = landing;
    throw new Error('꺼짐');
  };
}
async function restart(t, h) {
  const { store, blobs, attachments, profiles, runner, copying, config, prompts, now } = h.hub;
  const hub = new Hub({ store, blobs, attachments, profiles, runner, copying, config, prompts, now, models: MODELS });
  t.after(() => hub.stop());
  hub.start();
  h.hub = hub;
  await settled(hub);
}

async function dying(t) {
  const h = await copyRoom(t, { '1.txt': LINES, '2.txt': LINES, '3.txt': LINES, '4.txt': '지울 것\n' });
  const { id, ids: [a] } = await h.give(['하나']);
  for (const name of ['1.txt', '2.txt', '3.txt']) h.edit(a, name, line(2, name));
  h.edit(a, '4.txt', null);
  dieWriting(h, a);
  await h.finish(a);
  assert.deepEqual([h.read('1.txt'), h.read('2.txt').length < 6, h.read('3.txt')], [text(line(2, '1.txt')), true, LINES]);
  return { h, id, a };
}

test('원본에 쓰다 꺼져도 다시 켜면 이어서 끝낸다', { timeout: 180_000 }, async (t) => {
  const { h, a } = await dying(t);
  await restart(t, h);
  assert.equal(h.status(a), 'reported');
  assert.deepEqual(['1.txt', '2.txt', '3.txt', '4.txt'].map(h.read), [text(line(2, '1.txt')), text(line(2, '2.txt')), text(line(2, '3.txt')), null]);
  assert.deepEqual(h.rows(a).map((row) => row.path), ['1.txt', '2.txt', '3.txt', '4.txt']);
  assert.equal(h.hub.blobs.read(h.rows(a)[1].before_hash).toString(), LINES, '반만 쓰인 것이 아니라 원래 내용이 앞 내용이다');
});

test('꺼져 있는 사이 사용자가 그 파일을 고쳤으면 덮어쓰지 않고 멈춰서, 무엇이 들어갔는지 알린다', { timeout: 180_000 }, async (t) => {
  const { h, id, a } = await dying(t);
  h.put({ '3.txt': text(line(5, '사용자')) });
  await restart(t, h);
  assert.equal(h.status(a), 'reported');
  assert.equal(h.read('3.txt'), text(line(5, '사용자')));
  const { unmerged } = h.report(a).files;
  assert.match(unmerged.why, /다른 곳에서 바뀐 파일이 있어 멈춤\(3\.txt\)/);
  assert.deepEqual([unmerged.written, h.rows(a).map((row) => row.path)], [['1.txt'], ['1.txt']], '이미 들어간 것은 변경으로 적어 되돌릴 수 있다');
  assert.match(h.store.one("SELECT text FROM messages WHERE issue_id = ? AND json_extract(meta_json, '$.kind') = 'unmerged'", id).text, /다 합치지 못하고 멈췄습니다/);
  assert.equal(h.inCopy(a, '3.txt'), text(line(2, '3.txt')));
});

test('쓰다 꺼진 배정을 사용자가 멈췄으면 원본을 앞 내용으로 돌려놓고, 다시 시도하면 그 사본에서 이어 합친다', { timeout: 180_000 }, async (t) => {
  const { h, a } = await dying(t);
  h.hub.closed = false; h.hub.paused = true;
  stop(h.hub, a);
  h.hub.closed = true;
  await restart(t, h);
  assert.deepEqual([h.status(a), ...['1.txt', '2.txt', '3.txt', '4.txt'].map(h.read)], ['cancelled', LINES, LINES, LINES, '지울 것\n']);
  assert.deepEqual([h.copy(a).stage, h.rows(a).length], ['ready', 0]);
});

test('한 파일이라도 잠겨 있으면 모두 돌려놓고 까닭을 보이며 기다렸다가, 풀리면 저절로 합친다', { timeout: 180_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'z.txt': LINES });
  const { ids: [a] } = await h.give(['하나']);
  h.edit(a, 'a.txt', line(2, '가')); h.edit(a, 'z.txt', line(2, '하')); h.edit(a, 'b/새것.txt', '새것\n');
  const z = path.join(h.source, 'z.txt');
  fs.chmodSync(z, 0o444);
  await h.finish(a);
  assert.deepEqual([h.status(a), h.get(a).hold], ['queued', 'merge']);
  assert.match(waitReason(h.hub, h.get(a)).why, /z\.txt 를 다른 프로그램이 쥐고 있거나/);
  assert.deepEqual([h.read('a.txt'), h.read('z.txt'), h.read('b/새것.txt')], [LINES, LINES, null]);
  fs.chmodSync(z, 0o666);
  h.advance(11_000); await h.calm();
  assert.deepEqual([h.status(a), h.read('a.txt'), h.read('z.txt'), h.read('b/새것.txt')], ['reported', text(line(2, '가')), text(line(2, '하')), '새것\n']);
});

test('확인하는 동안이나 쓰기 직전에 사용자가 원본을 고쳐도 그 내용을 받아 다시 확인하고 합친다', { timeout: 180_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'b.txt': LINES });
  const { ids: [a] } = await h.give(['하나'], CHECK);
  h.edit(a, 'a.txt', line(2, '가'));
  h.put({ 'b.txt': text(line(1, '사용자')) });
  let turn = 0;
  h.runner.checks = async ({ cwd }) => { turn += 1; if (turn === 1) h.put({ 'a.txt': text(line(8, '확인 중에 고침')) }); else assert.match(fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8'), /줄 8 확인 중에 고침/); return { code: 0 }; };
  const { landing } = h.hub.copying;
  h.hub.copying.landing = async (copy) => { const plan = await landing(copy); h.hub.copying.landing = landing; h.put({ 'a.txt': text(line(8, '확인 중에 고침'), line(12, '직전에 고침')) }); return plan; };
  await h.finish(a);
  assert.deepEqual([h.status(a), turn], ['reported', 3]);
  assert.equal(h.read('a.txt'), text(line(2, '가'), line(8, '확인 중에 고침'), line(12, '직전에 고침')));
  assert.equal(h.read('b.txt'), text(line(1, '사용자')));
  assert.equal(h.hub.blobs.read(h.rows(a)[0].before_hash).toString(), text(line(8, '확인 중에 고침'), line(12, '직전에 고침')), '사용자가 고친 것은 이 배정의 변경이 아니다');
});

test('합치는 중에 멈추면 원본에 쓰지 않고 사본을 남기며, 다시 시도하면 이어서 합친다', { timeout: 180_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'b.txt': 'b\n' });
  const { id, root, ids: [a] } = await h.give(['하나'], CHECK);
  h.edit(a, 'a.txt', line(2, '가'));
  h.put({ 'b.txt': '사용자\n' });
  h.runner.checks = async () => { stop(h.hub, a); return { code: 0 }; };
  await h.finish(a);
  assert.deepEqual([h.status(a), h.read('a.txt'), h.copy(a).stage], ['cancelled', LINES, 'ready']);
  assert.match(h.prompt(root), /제 사본에서 고쳤고 프로젝트 폴더에는 합치지 않은 파일이 있다: a\.txt/);
  h.runner.checks = async () => ({ code: 0 });
  sendMessage(h.hub, id, { text: '멈춘 것을 이어서 해 줘' }); h.end(root);
  h.ok(root, 'rerun_assignment', { id: a, why: '사용자가 이어 하라고 함' }); h.end(root); await h.calm();
  assert.deepEqual([h.status(a), h.live(a).spec.cwd], ['running', h.copy(a).root]);
  await h.finish(a);
  assert.deepEqual([h.status(a), h.read('a.txt')], ['reported', text(line(2, '가'))]);
});

const FAIL = async () => ({ code: 1, output: '틀린 곳' });
// 원본의 새 내용을 사본에 쓴 바로 뒤에 꺼진다. 무엇이 겹쳤는지는 듣지 못했다
function dieReceiving(h) {
  const { sync } = h.hub.copying;
  h.hub.copying.sync = async (...args) => { await sync(...args); h.hub.closed = true; h.hub.copying.sync = sync; throw new Error('꺼짐'); };
}

test('새 내용을 받은 뒤 멈췄다 잇거나 도중에 내용이 고쳐져도, 확인 명령을 통과하기 전에는 합치지 않는다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'b.txt': LINES, 'user.txt': '1\n' });
  const { id, root, ids: [a, b] } = await h.give(['하나', '둘'], CHECK);
  h.edit(a, 'a.txt', line(2, '가')); h.edit(b, 'b.txt', line(2, '나'));
  h.put({ 'user.txt': '2\n' });
  h.runner.checks = async () => { stop(h.hub, a); return { code: 0 }; };
  await h.finish(a);
  assert.equal(h.status(a), 'cancelled');
  h.runner.checks = FAIL;
  sendMessage(h.hub, id, { text: '멈춘 것을 이어서 해 줘' }); h.end(root);
  h.ok(root, 'rerun_assignment', { id: a, why: '사용자가 이어 하라고 함' }); h.end(root); await h.calm();
  await h.finish(a);
  assert.deepEqual([h.status(a), h.read('a.txt')], ['running', LINES]);
  assert.match(h.prompt(a), /합치지 못함 1\/2[\s\S]*틀린 곳/);

  // 확인하다 오류가 나 기다리는 사이 배정 내용이 고쳐졌다
  h.runner.checks = async () => { throw new Error('잠깐 안 됨'); };
  await h.finish(b);
  assert.deepEqual([h.status(b), h.copy(b).stage], ['queued', 'merging']);
  h.runner.checks = FAIL;
  sendMessage(h.hub, id, { text: '둘은 이렇게 바꿔 줘' });
  h.ok(root, 'edit_assignment', { id: b, why: '사용자가 바꿈', goal: '새 둘' }); h.end(root);
  h.advance(11_000); await h.calm();
  assert.equal(h.status(b), 'running');
  await h.finish(b);
  assert.deepEqual([h.status(b), h.read('b.txt')], ['running', LINES]);
  assert.match(h.prompt(b), /합치지 못함 1\/2[\s\S]*틀린 곳/);
  h.runner.checks = async () => ({ code: 0 });
  await h.finish(a); await h.finish(b);
  assert.deepEqual([h.read('a.txt'), h.read('b.txt')], [text(line(2, '가')), text(line(2, '나'))]);
});

test('새 내용을 받자마자 꺼졌다 켜져도 확인 명령을 통과해야 합치고, 겹친 표시가 남은 채로는 합치지 않는다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'gone.txt': LINES, 'user.txt': '1\n' });
  const { ids: [a] } = await h.give(['하나'], CHECK);
  h.edit(a, 'a.txt', line(2, '가')); h.edit(a, 'gone.txt', line(5, '가'));
  h.put({ 'user.txt': '2\n' });
  h.runner.checks = FAIL;
  dieReceiving(h);
  await h.finish(a);
  assert.deepEqual([h.status(a), h.read('a.txt'), h.inCopy(a, 'user.txt')], ['queued', LINES, '2\n']);
  await restart(t, h);
  assert.deepEqual([h.status(a), h.read('a.txt')], ['running', LINES]);
  assert.match(h.prompt(a), /합치지 못함 1\/2[\s\S]*틀린 곳/);

  h.runner.checks = async () => ({ code: 0 });
  h.put({ 'a.txt': text(line(2, '사용자')), 'gone.txt': null });
  dieReceiving(h);
  await h.finish(a);
  await restart(t, h);
  assert.deepEqual([h.status(a), h.read('a.txt'), h.read('gone.txt')], ['running', text(line(2, '사용자')), null]);
  assert.match(h.prompt(a), /합치지 못함 2\/2[\s\S]*- a\.txt: [\s\S]*- gone\.txt: [\s\S]*gone\.txt\.pgah-source/);
  h.edit(a, 'a.txt', () => text(line(2, '사용자와 가'))); h.edit(a, 'gone.txt.pgah-source', null);
  await h.finish(a);
  assert.deepEqual([h.status(a), h.read('a.txt'), h.read('gone.txt'), h.read('gone.txt.pgah-source')], ['reported', text(line(2, '사용자와 가')), text(line(5, '가')), null]);
});

test('합친 사본이 새 내용을 다시 받다 꺼졌다 켜져도 확인 명령을 통과해야 합친다', { timeout: 180_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'user.txt': '1\n' });
  const { root, ids: [a] } = await h.give(['하나'], CHECK);
  h.edit(a, 'a.txt', line(2, '가'));
  await h.finish(a);
  h.put({ 'user.txt': '2\n' });
  h.runner.checks = FAIL;
  dieReceiving(h);
  h.ok(root, 'send_back', { id: a, reason: '더 한다' }); h.end(root); await h.calm();
  await restart(t, h);
  assert.deepEqual([h.status(a), h.inCopy(a, 'user.txt')], ['running', '2\n']);
  h.edit(a, 'a.txt', line(10, '더'));
  await h.finish(a);
  assert.deepEqual([h.status(a), h.read('a.txt'), h.runner.checked.length], ['running', text(line(2, '가')), 1]);
});

test('일하는 도중에 켜면 원본에서 돌던 배정이 끝난 뒤 새 배정이 사본에서 시작하고, 그 까닭이 보인다', { timeout: 180_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES }, { on: false });
  const { ids: [a] } = await h.give(['하나']);
  h.edit(a, 'a.txt', line(2, '가'));
  await setCopies(h.hub, h.project, { on: true });
  const { ids: [b] } = await h.give(['둘']);
  assert.deepEqual([h.status(b), h.get(b).hold, h.get(b).hold_ref], ['queued', 'copies', a]);
  assert.match(waitReason(h.hub, h.get(b)).why, /프로젝트 폴더에서 바로 일하는 중 · 끝나면 사본을 만들어 시작/);
  assert.equal(h.live(a).spec.cwd, h.source);
  await h.finish(a);
  assert.deepEqual([h.status(b), h.inCopy(b, 'a.txt')], ['running', text(line(2, '가'))]);
  h.edit(b, 'a.txt', line(3, '나')); await h.finish(b);
  assert.equal(h.read('a.txt'), text(line(2, '가'), line(3, '나')));
});

test('일하는 도중에 끄면 사본의 일은 마저 합치되, 원본에서 그 파일을 쥔 배정이 있으면 기다린다. 서로의 변경으로 적지 않는다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'b.txt': LINES, 'README.md': LINES });
  const { ids: [a, c] } = await h.give(['하나', '셋']);
  h.edit(a, 'a.txt', line(2, '가')); h.edit(c, 'b.txt', line(2, '다')); h.edit(c, 'README.md', line(2, '다'));
  await setCopies(h.hub, h.project, { on: false });
  const { ids: [b] } = await h.give(['둘']);
  assert.deepEqual([h.status(b), h.live(b).spec.cwd], ['running', h.source]);
  h.edit(b, 'a.txt', line(10, '나')); h.edit(b, 'README.md', line(10, '나'));
  h.seats(b, ['README.md'], false, { done: true });
  await h.finish(a);
  assert.deepEqual([h.status(a), h.get(a).hold, h.get(a).hold_ref], ['queued', 'landing', b]);
  assert.match(waitReason(h.hub, h.get(a)).why, /합칠 파일을 프로젝트 폴더에서 고치는 중 · 끝나면 합침/);
  await h.finish(c);
  assert.equal(h.status(c), 'reported', '쥐지 않은 파일은 기다리지 않는다');
  assert.equal(h.read('README.md'), text(line(2, '다'), line(10, '나')));
  // 진짜 실행기는 폴더 전체를 견주므로, 그 사이 합쳐 들어온 파일도 바뀐 것으로 온다
  const run = h.live(b).run.id;
  const put = (data) => h.hub.blobs.put(Buffer.from(data));
  h.changes.get(run).set('b.txt', { path: 'b.txt', before: put(LINES), after: put(h.read('b.txt')), touched: false, at: null });
  h.changes.get(run).set('README.md', { path: 'README.md', before: put(LINES), after: put(h.read('README.md')), touched: true, at: null });
  await h.finish(b);
  assert.deepEqual([h.status(a), h.status(b)], ['reported', 'reported']);
  assert.equal(h.read('a.txt'), text(line(2, '가'), line(10, '나')));
  assert.deepEqual([a, b, c].map((id) => h.rows(id).map((row) => row.path).toSorted()), [['a.txt'], ['README.md', 'a.txt'], ['README.md', 'b.txt']]);
  const doc = h.rows(b).find((row) => row.path === 'README.md');
  assert.ok(!h.hub.blobs.read(doc.after_hash).toString().includes('다') || h.hub.blobs.read(doc.before_hash).toString().includes('다'), '남이 고친 줄은 이 배정의 차이에 들지 않는다');
});

test('문제를 완료하면 합친 사본은 지우고, 합치지 않은 내용이 남은 사본은 사용자가 지울 때까지 둔다', { timeout: 180_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'b.txt': 'b\n' });
  const { id, root, ids: [a, b] } = await h.give(['하나', '둘']);
  h.edit(a, 'a.txt', line(2, '가')); h.edit(b, 'b.txt', '못 끝냄\n');
  await assert.rejects(removeCopy(h.hub, h.project, h.copy(b).name), /일하거나 합치는 중인 사본은 지울 수 없습니다/);
  await h.finish(a);
  await h.stopTurn(b, { result: 'blocked', cause: 'other' });
  assert.deepEqual([h.status(b), h.read('b.txt')], ['reported', 'b\n']);
  assert.match(h.report(b).files.unmerged.why, /막힘으로 보고해/);
  for (const item of [a, b]) h.ok(root, 'accept', { id: item });
  h.ok(root, 'report', { result: 'done', summary: '끝', unverified: [], commitMessage: '고침' }); h.end(root); await h.calm();
  assert.deepEqual((await copiesView(h.hub, h.project)).copies.map((item) => [item.assignmentId, item.state]), [[a, 'merged'], [b, 'kept']]);
  const [gone, kept] = [h.copy(a).root, h.copy(b).root];
  complete(h.hub, id); await h.calm();
  assert.deepEqual([fs.existsSync(gone), fs.existsSync(kept)], [false, true]);
  const { copies: [left, ...others] } = await copiesView(h.hub, h.project);
  assert.deepEqual([left.assignmentId, left.state, others.length, left.bytes > 0], [b, 'kept', 0, true]);
  assert.deepEqual((await removeCopy(h.hub, h.project, left.name)).copies, []);
  assert.equal(fs.existsSync(kept), false);
  assert.equal(h.read('a.txt'), text(line(2, '가')));
});

test('이름의 대소문자만 바꾼 것과, 파일이 폴더로 바뀐 것도 원본에 그대로 들어간다', { timeout: 180_000 }, async (t) => {
  const h = await copyRoom(t, { 'Name.txt': LINES, 'thing': '파일\n', 'dir/only.txt': '하나뿐\n' });
  const { ids: [a] } = await h.give(['하나']);
  const { cwd } = h.live(a).spec;
  fs.renameSync(path.join(cwd, 'Name.txt'), path.join(cwd, 'name.txt'));
  h.edit(a, 'thing', null); h.edit(a, 'thing/안.txt', '안\n'); h.edit(a, 'dir/only.txt', null); fs.rmdirSync(path.join(cwd, 'dir'));
  await h.finish(a);
  assert.equal(h.status(a), 'reported');
  assert.ok(fs.readdirSync(h.source).includes('name.txt'), fs.readdirSync(h.source).join(' '));
  assert.deepEqual([h.read('name.txt'), h.read('thing/안.txt'), fs.existsSync(path.join(h.source, 'dir'))], [LINES, '안\n', false]);
});
