// 두 가지 사본의 시험이다. 서버와 CLI 는 없다.
// 앞: 담당마다 제 작업 사본에서 일하고 원본에 합치기(core/workcopies.js, core/landing.js). 도중에 막히거나 꺼지는 것은 copies-trouble.test.js 에 있다.
// 뒤: 도구 검사 사본 만들기. 고장 난 코드를 어떻게 고장 났든 알아보고 앞의 정상 사본을 쓰는지(runner/copies.js).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { copyHub } from './copy.js';
import { prepareCopy } from '../server/runner/copies.js';
import { copyRoom, job } from './helpers.js';
import { setCopies } from '../server/core/workcopies.js';
import { waitReason } from '../server/core/schedule.js';

const LINES = `${Array.from({ length: 12 }, (_, index) => `줄 ${index + 1}`).join('\n')}\n`;
const line = (number, text) => (old) => old.replace(new RegExp(`^줄 ${number}( .*)?$`, 'm'), `줄 ${number} ${text}`);
const CHECK = { checks: [{ id: 'C1', what: '시험', minLevel: '검사됨', command: 'node --test' }] };

test('두 배정이 같은 파일의 다른 줄을 기다림 없이 함께 고치고 둘 다 원본에 남는다. 원본의 스테이징과 커밋 안 한 변경은 그대로다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'src/a.txt': LINES, 'src/b.txt': 'b\n', 'staged.txt': '1\n', 'mine.txt': '1\n' });
  h.put({ 'staged.txt': '2\n', 'mine.txt': '사용자가 고치던 것\n', 'new.txt': '커밋 안 한 새 파일\n' });
  h.git('add', 'staged.txt');
  const before = [h.git('diff', '--cached'), h.git('rev-parse', 'HEAD'), h.git('stash', 'list')];
  const { ids: [a, b] } = await h.give(['하나', '둘'], CHECK);
  assert.deepEqual([h.status(a), h.status(b)], ['running', 'running']);
  assert.notEqual(h.live(a).spec.cwd, h.live(b).spec.cwd);
  assert.deepEqual([h.live(a).spec.source, h.inCopy(a, 'mine.txt'), h.inCopy(a, 'new.txt')], [h.source, '사용자가 고치던 것\n', '커밋 안 한 새 파일\n']);
  assert.ok(h.prompt(a).includes(`이제 작업 폴더는 여기다: ${h.copy(a).root}`));
  assert.match(h.prompt(b), /\[다른 폴더에서 도는 배정\][\s\S]*서로 막지 않고[\s\S]*#\d+ 화면: 하나/);
  assert.doesNotMatch(h.prompt(b), /\[함께 도는 배정\]/);

  h.edit(a, 'src/a.txt', line(2, '가')); h.edit(b, 'src/a.txt', line(10, '나')); h.edit(b, 'src/b.txt', null); h.edit(b, 'src/깊은/새것.txt', '새것\n');
  assert.equal(h.read('src/a.txt'), LINES, '보고하기 전에는 원본에 쓰지 않는다');
  await h.finish(a, { changedFiles: ['src/a.txt'] });
  assert.equal(h.status(a), 'reported');
  assert.equal(h.read('src/a.txt'), line(2, '가')(LINES));
  assert.equal(h.runner.checked.length, 0, '원본이 그대로였으면 확인 명령을 되풀이하지 않는다');
  assert.equal(h.report(a).files.merged.again, null);

  await h.finish(b, { changedFiles: ['src/a.txt'] });
  assert.equal(h.status(b), 'reported');
  assert.equal(h.read('src/a.txt'), line(10, '나')(line(2, '가')(LINES)));
  assert.deepEqual([h.read('src/b.txt'), h.read('src/깊은/새것.txt')], [null, '새것\n']);
  assert.deepEqual(h.runner.checked.map(({ command, cwd }) => [command, cwd]), [['node --test', h.copy(b).root]], '합친 내용으로 사본에서 다시 돌린다');
  assert.deepEqual(h.report(b).files.merged.again, ['node --test']);
  assert.deepEqual(h.report(b).files.unreported.toSorted(), ['src/b.txt', 'src/깊은/새것.txt']);

  const text = (hash) => h.hub.blobs.read(hash).toString();
  const [row] = h.rows(b).filter((item) => item.path === 'src/a.txt');
  assert.deepEqual([text(row.before_hash), text(row.after_hash)], [line(2, '가')(LINES), h.read('src/a.txt')], '원본의 직전 내용에서 합친 내용으로 적는다');
  assert.deepEqual([h.git('diff', '--cached'), h.git('rev-parse', 'HEAD'), h.git('stash', 'list')], before);
  assert.deepEqual([h.read('mine.txt'), h.read('new.txt'), h.read('staged.txt')], ['사용자가 고치던 것\n', '커밋 안 한 새 파일\n', '2\n']);
});

test('같은 줄이 겹치거나 한쪽이 지웠으면 원본에는 하나도 쓰지 않고, 그 AI 가 사본에서 푼 뒤 합친다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'gone.txt': LINES, 'c.txt': 'c\n' });
  const { ids: [a, b] } = await h.give(['하나', '둘']);
  h.edit(a, 'a.txt', line(2, '가')); h.edit(a, 'gone.txt', null);
  h.edit(b, 'a.txt', line(2, '나')); h.edit(b, 'gone.txt', line(5, '나')); h.edit(b, 'c.txt', '겹치지 않는 것\n');
  await h.finish(a);
  await h.finish(b);
  assert.equal(h.status(b), 'running', '같은 AI 를 깨운다');
  assert.equal(h.live(b).spec.session, `s-${h.store.one('SELECT id FROM runs WHERE assignment_id = ? ORDER BY id LIMIT 1', b).id}`);
  assert.match(h.prompt(b), /\[원본에 합치지 못함 1\/2\][\s\S]*a\.txt[\s\S]*gone\.txt/);
  assert.deepEqual([h.read('a.txt'), h.read('gone.txt'), h.read('c.txt')], [line(2, '가')(LINES), null, 'c\n'], '원본에는 하나도 쓰지 않는다');
  assert.equal(h.report(b), null, '보고도 나가지 않는다');
  assert.match(h.inCopy(b, 'a.txt'), /<<<<<<< [\s\S]*줄 2 가[\s\S]*=======[\s\S]*줄 2 나[\s\S]*>>>>>>> /);

  await h.finish(b);
  assert.equal(h.status(b), 'running', '표시를 지우지 않고 보고하면 합치지 않는다');
  assert.match(h.prompt(b), /\[원본에 합치지 못함 2\/2\][\s\S]*풀리지 않았다/);
  h.edit(b, 'a.txt', () => line(2, '가와 나')(LINES));
  const beside = h.copy(b).merge.clashes.find((item) => item.beside).beside;
  h.edit(b, beside, null);
  await h.finish(b);
  assert.equal(h.status(b), 'reported');
  assert.deepEqual([h.read('a.txt'), h.read('gone.txt'), h.read('c.txt')], [line(2, '가와 나')(LINES), line(5, '나')(LINES), '겹치지 않는 것\n']);
  assert.equal(h.read(beside), null);
});

test('원본의 새 내용과 합친 뒤 확인 명령이 실패하면 합치지 않고, 두 번 고쳐도 안 되면 합치지 않은 채 위로 올린다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES });
  const { root, ids: [a, b] } = await h.give(['하나', '둘'], CHECK);
  h.edit(a, 'a.txt', line(2, '가')); h.edit(b, 'a.txt', line(10, '나'));
  await h.finish(a);
  h.runner.checks = async () => ({ code: 1, output: `${'앞 '.repeat(3000)}틀린 곳` });
  await h.finish(b);
  const now = line(2, '가')(LINES);
  assert.deepEqual([h.status(b), h.read('a.txt')], ['running', now]);
  assert.match(h.prompt(b), /합치지 못함 1\/2[\s\S]*종료 코드 1[\s\S]*틀린 곳/);
  const [file] = /전체는 (\S.*?merge-[\d-]+\.txt)/.exec(h.prompt(b)).slice(1);
  assert.match(fs.readFileSync(file, 'utf8'), /틀린 곳$/);
  // 원본이 그대로고 아무것도 고치지 않은 채 다시 보고해도, 통과하기 전에는 합치지 않는다
  await h.finish(b);
  assert.deepEqual([h.status(b), h.read('a.txt')], ['running', now]);
  assert.match(h.prompt(b), /합치지 못함 2\/2/);
  await h.finish(b);
  assert.deepEqual([h.status(b), h.read('a.txt')], ['reported', now]);
  assert.match(h.report(b).files.unmerged.why, /확인 명령이 실패함/);
  assert.match(h.prompt(root), /프로젝트 폴더에 합치지 않음/);
  assert.equal(h.inCopy(b, 'a.txt'), line(10, '나')(now), '고친 것은 사본에 남는다');
  assert.equal(h.rows(b).length, 0);

  h.runner.checks = async () => ({ code: 0 });
  h.ok(root, 'send_back', { id: b, reason: '다시 맞춘다' }); h.end(root); await h.calm();
  await h.finish(b);
  assert.deepEqual([h.status(b), h.read('a.txt')], ['reported', line(10, '나')(now)], '되돌려 보내면 그 사본에서 이어 하고 합친다');
});

test('겹침을 푼 뒤 원본이 그대로여도 확인 명령을 돌리고, 통과한 뒤에만 합친다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES });
  const { ids: [a, b] } = await h.give(['하나', '둘'], CHECK);
  h.edit(a, 'a.txt', line(2, '가')); h.edit(b, 'a.txt', line(2, '나'));
  await h.finish(a);
  await h.finish(b);
  assert.match(h.prompt(b), /합치지 못함 1\/2[\s\S]*a\.txt/);
  assert.equal(h.runner.checked.length, 0, '원본이 그대로면 허브가 돌리지 않고, 겹친 채로도 돌리지 않는다');
  h.edit(b, 'a.txt', () => line(2, '가와 나')(LINES));
  h.runner.checks = async () => ({ code: 1, output: '틀린 곳' });
  await h.finish(b);
  assert.deepEqual([h.status(b), h.read('a.txt'), h.runner.checked.length], ['running', line(2, '가')(LINES), 1]);
  assert.match(h.prompt(b), /합치지 못함 2\/2[\s\S]*틀린 곳/);
  h.runner.checks = async () => ({ code: 0 });
  await h.finish(b);
  assert.deepEqual([h.status(b), h.read('a.txt'), h.runner.checked.length], ['reported', line(2, '가와 나')(LINES), 2]);
});

test('허브가 대신 돌리지 않는 확인 명령은, 새 내용을 받은 뒤 그 AI 가 돌려 통과한 기록이 있을 때만 합친다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'b.txt': LINES, 'user.txt': '1\n' });
  const { root, ids: [a, b] } = await h.give(['하나', '둘'], { checks: ['npm publish', 'mcp__unity__run_tests', 'node --test'].map((command, index) => ({ id: `C${index + 1}`, what: '시험', minLevel: '검사됨', command })) });
  const tool = (id) => h.events(id, [{ kind: 'tool', callId: `m${id}`, name: 'mcp__unity__run_tests', signature: 'm' }, { kind: 'tool_result', callId: `m${id}`, isError: false, text: '' }]);
  const pass = (id) => { h.shell(id, 'npm publish'); tool(id); };
  h.edit(a, 'a.txt', line(2, '가')); h.edit(b, 'b.txt', line(2, '나'));
  pass(a); pass(b);
  h.put({ 'user.txt': '2\n' });
  await h.finish(a);
  assert.deepEqual([h.status(a), h.read('a.txt')], ['running', LINES], '받기 전의 기록은 치지 않는다');
  assert.match(h.prompt(a), /합치지 못함 1\/2[\s\S]*- npm publish [\s\S]*- mcp__unity__run_tests /, '한 번에 모두 알린다');
  pass(a); h.shell(a, 'npm publish', 1);
  await h.finish(a);
  assert.deepEqual([h.status(a), h.read('a.txt')], ['running', LINES], '받은 뒤 마지막으로 돌린 것이 실패했다');
  assert.match(h.prompt(a), /합치지 못함 2\/2[\s\S]*- npm publish \(받은 뒤의 기록: 실제 종료 코드 1\)/);
  assert.equal(h.runner.checked.length, 0);
  h.shell(a, 'npm publish');
  await h.finish(a);
  assert.deepEqual([h.status(a), h.read('a.txt')], ['reported', line(2, '가')(LINES)]);
  assert.deepEqual(h.runner.checked.map((item) => item.command), ['node --test'], '나머지는 허브가 돌린다');

  // 끝내 돌리지 않으면 끝없이 되풀이하지 않고 위로 올린다. 되돌려 보내도 통과하기 전에는 합치지 않는다
  for (let turn = 0; turn < 3; turn += 1) await h.finish(b);
  assert.deepEqual([h.status(b), h.read('b.txt')], ['reported', LINES]);
  assert.match(h.report(b).files.unmerged.why, /다시 돌려야 함\(npm publish \/ mcp__unity__run_tests\)/);
  h.ok(root, 'send_back', { id: b, reason: '돌려 본다' }); h.end(root); await h.calm();
  await h.finish(b);
  assert.deepEqual([h.status(b), h.read('b.txt')], ['running', LINES]);
  pass(b);
  await h.finish(b);
  assert.deepEqual([h.status(b), h.read('b.txt')], ['reported', line(2, '나')(LINES)]);
});

test('합친 사본이 원본의 새 내용을 받고 이어 하면, 그 뒤 고친 것은 확인 명령을 통과해야 합친다. 고친 것이 없으면 돌리지 않는다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES, 'user.txt': '1\n' });
  const { root, ids: [a] } = await h.give(['하나'], CHECK);
  h.edit(a, 'a.txt', line(2, '가'));
  await h.finish(a);
  h.runner.checks = async () => ({ code: 1, output: '틀린 곳' });
  const again = async () => { h.ok(root, 'send_back', { id: a, reason: '더 한다' }); h.end(root); await h.calm(); };
  h.put({ 'user.txt': '2\n' });
  await again();
  assert.equal(h.inCopy(a, 'user.txt'), '2\n');
  await h.finish(a);
  assert.deepEqual([h.status(a), h.runner.checked.length, h.report(a).files.unmerged], ['reported', 0, undefined]);

  h.put({ 'user.txt': '3\n' });
  await again();
  h.edit(a, 'a.txt', line(10, '더'));
  for (const turn of [1, 2]) { await h.finish(a); assert.deepEqual([h.status(a), h.read('a.txt'), h.runner.checked.length], ['running', line(2, '가')(LINES), turn]); }
  h.runner.checks = async () => ({ code: 0 });
  await h.finish(a);
  assert.deepEqual([h.status(a), h.read('a.txt')], ['reported', line(10, '더')(line(2, '가')(LINES))]);
});

test('작업자는 담당의 사본을 함께 쓰며 거기서는 자리를 지키고, 고친 것은 그 작업자의 변경으로 적힌다', { timeout: 240_000 }, async (t) => {
  const h = await copyRoom(t, { 'src/a.txt': LINES, 'src/b.txt': 'b\n' });
  const { ids: [a, b] } = await h.give(['하나', '둘']);
  h.ok(a, 'delegate', { assignments: [job('일꾼', ['src']), job('이꾼', ['src'])] }); await h.stopTurn(a);
  const [one, two] = [h.child(a, '일꾼'), h.child(a, '이꾼')];
  assert.deepEqual([h.live(one).spec.cwd, h.live(two).spec.cwd], [h.copy(a).root, h.copy(a).root]);
  h.edit(one, 'src/a.txt', line(3, '일꾼'));
  h.blocked(two, 'src/a.txt');
  h.edit(b, 'src/a.txt', line(9, '둘'));
  h.edit(two, 'src/b.txt', '이꾼\n');
  await h.stopTurn(two); await h.finish(one); await h.finish(two);
  assert.equal(h.read('src/a.txt'), LINES, '작업자가 보고해도 담당이 보고할 때까지 원본은 그대로다');
  h.ok(a, 'accept', { id: one }); h.ok(a, 'accept', { id: two });
  h.edit(a, 'src/b.txt', '이꾼과 담당\n');
  await h.finish(a); await h.finish(b);
  assert.deepEqual([h.read('src/a.txt'), h.read('src/b.txt')], [line(9, '둘')(line(3, '일꾼')(LINES)), '이꾼과 담당\n']);
  assert.deepEqual([one, two, a].map((id) => h.rows(id).map((row) => row.path)), [['src/a.txt'], [], ['src/b.txt']], '여럿이 고친 파일은 담당에 적는다');
});

test('기본은 꺼져 있어 지금처럼 원본에서 차례로 고치고, 스위치는 사용자의 설정에서만 바뀐다', { timeout: 60_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES }, { on: false });
  const { ids: [a, b] } = await h.give(['하나', '둘']);
  assert.deepEqual([h.live(a).spec.cwd, h.live(a).spec.source, h.live(a).spec.pool], [h.source, undefined, undefined]);
  assert.doesNotMatch(h.prompt(a), /작업 폴더|사본/);
  h.edit(a, 'a.txt', line(2, '가'));
  h.blocked(b, 'a.txt');
  await h.stopTurn(b); await h.finish(a);
  assert.match(h.prompt(b), /기다리던 파일을 이제 고칠 수 있다: a\.txt/);
  await h.finish(b);
  assert.equal(h.store.all('SELECT * FROM copies').length, 0);
  assert.deepEqual(h.rows(a).map((row) => [row.path, row.copy_id]), [['a.txt', null]]);
  const view = await setCopies(h.hub, h.project, { on: true, carry: ['.env'] });
  assert.deepEqual([view.on, view.able, view.why, view.carry, view.copies], [true, true, null, ['.env'], []]);
  await assert.rejects(setCopies(h.hub, h.project, { on: '네' }), /켤지 끌지/);
  await assert.rejects(setCopies(h.hub, h.project, { carry: ['../밖'] }), /프로젝트 밖/);
});

test('사본을 만들 수 없으면 원본으로 넘어가지 않고 까닭을 알리며 기다리다가, 되면 시작한다', { timeout: 60_000 }, async (t) => {
  const h = await copyRoom(t, { 'a.txt': LINES });
  const { make } = h.hub.copying;
  h.hub.copying.make = async () => { throw new Error('디스크가 가득 참'); };
  const { ids: [a] } = await h.give(['하나']);
  assert.deepEqual([h.status(a), h.get(a).hold], ['queued', 'nocopy']);
  assert.match(waitReason(h.hub, h.get(a)).why, /디스크가 가득 참/);
  h.hub.copying.make = make;
  h.advance(61_000); await h.calm();
  assert.deepEqual([h.status(a), h.live(a).spec.cwd], ['running', h.copy(a).root]);
});

function room(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 사본 '));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const [base, dataDir] = [path.join(folder, '설치 폴더'), path.join(folder, 'data')];
  return { hub: copyHub(base), dataDir, prepare: () => prepareCopy({ dataDir, base }), copies: () => fs.readdirSync(path.join(dataDir, 'copies')) };
}
const broken = (text) => `${text}\nconst 깨짐 = ;\n`;

test('문법이 깨졌든 조용히 통과시키게 됐든, 고장 난 코드는 쓰지 않고 앞의 정상 사본을 쓴다', { timeout: 170_000 }, async (t) => {
  const { hub, prepare, copies } = room(t);
  const first = await prepare();
  assert.deepEqual([first.state, first.why], ['new', null]);
  assert.equal((await prepare()).dir, first.dir, '바뀐 것이 없으면 같은 사본을 쓴다');

  const breaks = [
    ['훅의 문법', 'server/runner/hook.js', broken, /hook\.js/],
    ['훅이 불러오는 파일의 문법', 'server/shared/commands.js', broken, /commands\.js/],
    ['커밋을 막지 않음', 'server/shared/commands.js', (text) => text.replace('export function forbidden(command) {', 'export function forbidden(command) {\n  return null;'), /커밋 막기/],
    ['경로 밖 수정을 막지 않음', 'server/core/paths.js', (text) => text.replace('export const covers = (paths, file) => ', 'export const covers = (paths, file) => true || '),/경로 밖 수정 막기/],
    ['무엇이든 거부함', 'server/runner/hook.js', (text) => text.replace('async function main(raw) {', "async function main(raw) {\n  throw new Error('고장');"), /읽기 통과/],
    ['도구 다리', 'server/mcp/bridge.js', broken, /허브 도구 다리/],
    ['중계', 'server/runner/relay.js', broken, /중계/],
    ['긴 출력 줄이기', 'server/runner/trim.js', broken, /긴 출력 줄이기/],
    ['git 훅', 'server/runner/git-hooks/reference-transaction', () => '#!/bin/sh\nexit 0\n', /git 의 커밋 막기/],
  ];
  for (const [what, file, change, reason] of breaks) {
    const before = hub.read(file);
    const fix = hub.edit(file, change);
    assert.notEqual(hub.read(file), before, `${what}: 시험이 코드를 깨뜨리지 못함`);
    const now = await prepare();
    assert.deepEqual([now.state, now.dir], ['old', first.dir], what);
    assert.match(now.why, reason, what);
    assert.deepEqual(copies(), [path.basename(first.dir)], `${what}: 고장 난 사본은 남기지 않는다`);
    fix();
  }

  // 앞의 사본이 손을 탔으면 그것도 쓰지 않는다
  hub.edit('server/runner/hook.js', broken);
  fs.appendFileSync(path.join(first.dir, 'server/shared/commands.js'), '\n// 바뀜\n');
  const none = await prepare();
  assert.deepEqual([none.state, none.dir], ['none', null]);
  assert.match(none.why, /hook\.js/);
});

test('끝나지 않은 실행이 쓰는 사본은 지우지 않고, 나머지는 최근 것만 남긴다', { timeout: 60_000 }, async (t) => {
  const { hub, dataDir, prepare, copies } = room(t);
  const first = await prepare();
  const running = path.join(dataDir, 'runs', '1');
  fs.mkdirSync(running, { recursive: true });
  fs.writeFileSync(path.join(running, 'spec.json'), JSON.stringify({ code: first.dir }));
  let last;
  for (let i = 0; i < 7; i += 1) { hub.write('server/새것.js', `export const 번호 = ${i};\n`); last = await prepare(); assert.equal(last.state, 'new'); }
  assert.ok(copies().includes(path.basename(first.dir)), '도는 AI 가 쓰는 사본이다');
  assert.ok(copies().includes(path.basename(last.dir)));
  assert.equal(copies().length, 6);
  fs.writeFileSync(path.join(running, 'exit.json'), '{}');
  await prepare();
  assert.ok(!copies().includes(path.basename(first.dir)));
  assert.equal(copies().length, 5);
});

test('데이터 폴더가 허브 폴더 밖에 있어도 사본의 문법 검사가 돈다', { timeout: 60_000 }, async (t) => {
  const { dataDir } = room(t);
  const { dir, state } = await prepareCopy({ dataDir, base: path.join(import.meta.dirname, '..') });
  assert.equal(state, 'new');
  const run = path.join(dataDir, 'runs', '1');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'guard.json'), '{}');
  fs.writeFileSync(path.join(run, 'a.js'), 'const = 1');
  const { stdout } = spawnSync(process.execPath, [path.join(dir, 'server/runner/hook.js')], { input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(run, 'a.js') }, cwd: run }), encoding: 'utf8', env: { ...process.env, HUB_RUN_DIR: run }, windowsHide: true });
  assert.match(JSON.parse(stdout).reason, /문법 오류/);
});
