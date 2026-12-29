// 작업 사본이 커밋 안 한 변경까지 그대로 담는지, 만들고 쓰고 지워도 원본이 그대로인지, 끊긴 사본과 밖으로 이어진 링크를 안전하게 다루는지
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changes, drift, list, make, moveStart, open, placeFor, read, remove, sizeOf, startAt, usable } from '../server/runner/workcopy.js';

const WIN = process.platform === 'win32';
// 임시 저장소에 쓰는 git 이다. 허브가 AI 에 건 커밋 막기를 물려받지 않게 한다
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const git = (cwd, ...args) => { const done = spawnSync('git', ['-c', 'core.quotepath=off', '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'protocol.file.allow=always', ...args], { cwd, env, encoding: 'utf8' }); assert.equal(done.status, 0, `git ${args.join(' ')}: ${done.stderr}`); return done.stdout; };
const write = (root, files) => { for (const [name, data] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), data); } };
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const link = (target, file) => fs.symlinkSync(target, file, WIN ? 'junction' : undefined);

// 폴더 안 모든 것의 이름, 내용, 권한. 링크 안으로는 들어가지 않는다
function photo(root, skip = () => false) {
  const found = {};
  for (const item of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    const file = path.join(item.parentPath, item.name);
    const name = path.relative(root, file).replaceAll(path.sep, '/');
    if (skip(name)) continue;
    if (item.isFile()) found[name] = `${sha(fs.readFileSync(file))} ${(fs.statSync(file).mode & 0o777).toString(8)}`;
    else if (item.isSymbolicLink()) found[name] = `링크 ${fs.readlinkSync(file)}`;
  }
  return found;
}
const inGit = (name) => name === '.git' || name.startsWith('.git/');
const kinds = (found) => Object.fromEntries(found.files.map((file) => [file.path, file.kind]));

const COMMITTED = {
  '.gitignore': 'node_modules/\n.env\nout/\nforced.log\n', '.gitattributes': '*.txt text=auto\n*.up filter=upper\n',
  'keep.txt': 'a\nb\n', 'edit.txt': 'a\nb\n', 'both.txt': '1\n2\n', 'gone.txt': 'x\n', 'old name.txt': '이름을 바꿀 파일\n둘째 줄\n', 'crlf.txt': 'a\r\nb\r\n', 'bin.dat': Buffer.from([0, 13, 10, 10, 255, 0]), 'loud.up': 'as is\n',
  'packages/one/index.js': 'export default 1;\n', 'packages/one/package.json': '{"name":"one"}', 'forced.log': '무시 목록에 있지만 담은 파일\n',
};
const PACKAGES = { 'node_modules/dep/index.js': 'module.exports = 1;\n', 'node_modules/dep/node_modules/deep/a.js': 'deep\n', 'node_modules/.bin/dep': '#!/bin/sh\n', 'packages/one/node_modules/own/index.js': 'own\n' };

// 고친 것, 새것, 지운 것, 스테이징한 것, 이름을 바꾼 것, 섞인 줄바꿈이 모두 있는 저장소
function build(root, autocrlf) {
  write(root, COMMITTED);
  git(root, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['core.autocrlf', autocrlf], ['filter.upper.clean', 'tr a-z "A-Z"'], ['filter.upper.smudge', 'cat']]) git(root, 'config', key, value);
  git(root, 'add', '-A'); git(root, 'add', '-f', 'forced.log'); git(root, 'commit', '-q', '-m', '처음');
  git(root, 'branch', '다른-가지'); git(root, 'tag', 'v1'); git(root, 'remote', 'add', 'origin', 'https://example.invalid/x.git');
  write(root, { ...PACKAGES, 'edit.txt': 'a\n고침\n', 'both.txt': '1\n스테이징\n', '새 폴더/새 파일.txt': '새것\n', 'mixed.txt': 'a\r\nb\nc\r\n', '.env': 'SECRET=1\n', 'out/built.js': '1\n' });
  git(root, 'add', 'both.txt');
  write(root, { 'both.txt': '1\n스테이징 뒤 또 고침\n', 'staged.txt': '스테이징만\n', 'forced.log': '무시되지만 고침\n' });
  git(root, 'add', 'staged.txt');
  git(root, 'mv', 'old name.txt', 'new name.txt');
  fs.rmSync(path.join(root, 'gone.txt'));
}

const folder = (t) => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'workcopy-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return base;
};
// git 을 여러 번 부르는 준비는 한 번만 하고 시험마다 베껴 쓴다. fresh 면 그 자리에서 새로 만든다
let ready;
test.after(() => { if (ready) fs.rmSync(path.dirname(ready), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
function project(t, { fresh, name = '원본 폴더' } = {}) { // 원본의 경로에는 빈칸이 있어도 된다
  const base = folder(t);
  const root = path.join(base, name);
  if (fresh) build(root, fresh.autocrlf);
  else {
    if (!ready) { ready = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'workcopy-ready-')), 'repo'); build(ready, 'true'); }
    fs.cpSync(ready, root, { recursive: true, preserveTimestamps: true });
  }
  link(path.join(root, 'packages', 'one'), path.join(root, 'node_modules', 'one')); // npm workspaces 가 만드는 링크
  return { base, root, place: path.join(base, 'copies'), data: path.join(base, 'data') };
}

for (const autocrlf of ['true', 'false']) {
  test(`고친·새·지운 파일, 스테이징, 줄바꿈이 사본에 그대로이고 원본은 그대로다: autocrlf=${autocrlf}`, async (t) => {
    const { root, place } = project(t, { fresh: { autocrlf } });
    const before = photo(root);
    const status = git(root, '--no-optional-locks', 'status', '--porcelain=v2', '-uall');
    const copy = await make({ project: root, place, name: 'job-1' });
    assert.equal(copy.reused, false);
    assert.deepEqual([copy.dir, copy.root, copy.source, copy.prefix, copy.skipped], [path.join(place, 'job-1'), path.join(place, 'job-1') + (copy.root.endsWith(path.sep) ? path.sep : ''), root, '', []]);
    assert.deepEqual(copy.left.toSorted(), ['.env', 'out']);

    // 내용: 무시된 .env·out 만 빠지고, 원본 안을 가리키던 링크는 사본 안을 가리킨다
    const want = Object.fromEntries(Object.entries(before).filter(([name]) => !inGit(name) && name !== '.env' && !name.startsWith('out/')));
    const got = photo(copy.dir, inGit);
    assert.equal(fs.realpathSync.native(path.join(copy.dir, 'node_modules', 'one')), path.join(fs.realpathSync.native(copy.dir), 'packages', 'one'));
    delete want['node_modules/one']; delete got['node_modules/one'];
    assert.deepEqual(got, want);

    // git: 상태, 스테이징한 내용, 가지와 태그가 같고 원본이나 서버로 가는 길은 없다
    assert.equal(git(copy.dir, 'status', '--porcelain=v2', '-uall'), status);
    assert.equal(git(copy.dir, 'show', ':both.txt'), '1\n스테이징\n');
    assert.equal(git(copy.dir, 'diff'), git(root, '--no-optional-locks', 'diff'));
    for (const args of [['rev-parse', 'HEAD', '다른-가지', 'v1'], ['symbolic-ref', 'HEAD']]) assert.equal(git(copy.dir, ...args), git(root, ...args));
    for (const key of ['core.autocrlf', 'filter.upper.clean', 'filter.upper.smudge']) assert.equal(git(copy.dir, 'config', '--local', key), git(root, 'config', '--local', key));
    assert.equal(git(copy.dir, 'remote'), '');
    git(copy.dir, 'fsck', '--no-dangling');
    assert.deepEqual(await changes(copy).then(({ files, outside, skipped }) => ({ files, outside, skipped })), { files: [], outside: [], skipped: [] });
    assert.deepEqual((await drift(copy)).files, []);

    // 사본에서 마음껏 써도 원본은 그대로다
    write(copy.dir, { 'edit.txt': '사본\n', 'node_modules/dep/index.js': '사본\n', 'packages/one/index.js': '사본\n' });
    fs.rmSync(path.join(copy.dir, 'node_modules', '.bin'), { recursive: true });
    git(copy.dir, 'add', '-A'); git(copy.dir, 'commit', '-q', '-m', '사본의 커밋'); git(copy.dir, 'reset', '-q', '--hard', 'v1'); git(copy.dir, 'branch', '-D', '다른-가지');
    await changes(copy);
    const size = await sizeOf(copy);
    assert.ok(size.files > Object.keys(want).length && size.bytes > 0, JSON.stringify(size));
    assert.ok(size.shared > 0, 'git 객체는 하드링크다');
    assert.deepEqual(await remove(copy), { removed: true, links: 1 });
    assert.deepEqual([fs.existsSync(copy.dir), list(place)], [false, []]);
    assert.deepEqual(photo(root), before);
    assert.equal(git(root, '--no-optional-locks', 'status', '--porcelain=v2', '-uall'), status);
  });
}

test('사본과 원본이 시작점 뒤로 달라진 것을 따로 알아내고, 시작점의 내용을 글자 그대로 읽는다', async (t) => {
  const { root, place } = project(t);
  const copy = await make({ project: root, place, name: 'a' });
  write(copy.root, { 'edit.txt': '사본이 고침\r\n', 'made.txt': '사본이 만듦\n', 'loud.up': 'still as is\n', 'node_modules/dep/index.js': '무시됨\n', 'forced.log': '사본이 고친 무시 파일\n' });
  fs.rmSync(path.join(copy.root, 'keep.txt'));
  git(copy.dir, 'add', 'edit.txt'); // 스테이징해도 빠지지 않는다
  write(root, { 'both.txt': '원본이 또 고침\n', '원본 새것.txt': '원본\n', 'crlf.txt': 'a\nb\n' });
  fs.rmSync(path.join(root, 'bin.dat'));
  const before = photo(root);

  const mine = await changes(copy);
  assert.deepEqual(kinds(mine), { 'edit.txt': 'changed', 'forced.log': 'changed', 'keep.txt': 'deleted', 'loud.up': 'changed', 'made.txt': 'added' });
  const theirs = await drift(copy);
  assert.deepEqual(kinds(theirs), { 'bin.dat': 'deleted', 'both.txt': 'changed', 'crlf.txt': 'changed', '원본 새것.txt': 'added' });
  assert.deepEqual(photo(root), before);

  const find = (found, name) => found.files.find((file) => file.path === name);
  assert.equal(String(await read(copy, find(mine, 'edit.txt').before.id)), 'a\n고침\n');
  assert.equal(String(await read(copy, find(mine, 'edit.txt').after.id)), '사본이 고침\r\n');
  assert.equal(String(await read(copy, find(mine, 'loud.up').after.id)), 'still as is\n');
  assert.deepEqual([find(mine, 'made.txt').before, find(mine, 'keep.txt').after], [null, null]);
  assert.equal(String(await startAt(copy, 'crlf.txt')), 'a\r\nb\r\n');
  assert.equal(String(await startAt(copy, 'mixed.txt')), 'a\r\nb\nc\r\n');
  assert.equal(String(await startAt(copy, path.join('새 폴더', '새 파일.txt'))), '새것\n');
  assert.deepEqual(await startAt(copy, 'bin.dat'), COMMITTED['bin.dat']);
  assert.deepEqual([await startAt(copy, 'made.txt'), await startAt(copy, 'packages')], [null, null]);
  await assert.rejects(read(copy, '1'.repeat(40)), /git cat-file/);
});

test('시작점을 옮기면 합친 것은 빠지고, 합치는 사이 원본이 또 바뀐 것은 다음에 나온다', async (t) => {
  const { root, place } = project(t);
  const copy = await make({ project: root, place, name: 'a' });
  write(copy.root, { 'edit.txt': '사본\n' });
  write(root, { 'both.txt': '원본 1\n' });
  const { tree, files } = await drift(copy);
  write(copy.root, { 'both.txt': await read(copy, files[0].after.id) }); // 원본의 변경을 사본에 합침
  write(root, { 'both.txt': '원본 2\n' });
  await moveStart(copy, tree);
  assert.deepEqual(kinds(await changes(copy)), { 'edit.txt': 'changed' });
  assert.deepEqual(kinds(await drift(copy)), { 'both.txt': 'changed' });
  assert.equal(String(await startAt(copy, 'both.txt')), '원본 1\n');
  await assert.rejects(moveStart(copy, 'HEAD'), /시작점으로 쓸 수 없음/);
  await assert.rejects(moveStart(copy, files[0].after.id), /시작점으로 쓸 수 없음/);
});

test('무시 목록이 나중에 바뀌어도 있던 파일을 지운 것으로 보지 않는다', async (t) => {
  const { root, place } = project(t);
  const copy = await make({ project: root, place, name: 'a' });
  for (const where of [root, copy.root]) fs.appendFileSync(path.join(where, '.gitignore'), 'mixed.txt\nkeep.txt\n');
  assert.deepEqual([kinds(await changes(copy)), kinds(await drift(copy))], [{ '.gitignore': 'changed' }, { '.gitignore': 'changed' }]);
});

test('원본과 사본에서 git gc 를 해도 시작점이 남는다', async (t) => {
  const { root, place } = project(t);
  const copy = await make({ project: root, place, name: 'a' });
  write(root, { 'edit.txt': '원본\n' });
  git(root, 'add', '-A');
  await drift(copy);
  git(root, 'gc', '-q', '--prune=now');
  git(copy.dir, 'reflog', 'expire', '--expire=now', '--all'); git(copy.dir, 'gc', '-q', '--prune=now');
  assert.equal(String(await startAt(copy, 'edit.txt')), 'a\n고침\n');
  assert.equal(String(await startAt(copy, 'mixed.txt')), 'a\r\nb\nc\r\n');
  assert.deepEqual([kinds(await changes(copy)), kinds(await drift(copy))], [{}, { 'edit.txt': 'changed' }]);
  // 견줄 때 쓰는 색인이 깨지거나 잠긴 채 남아도 다시 담는다
  for (const name of ['copy.index', 'source.index.lock']) fs.writeFileSync(path.join(copy.dir, '.git', 'pgah', name), '깨짐');
  assert.deepEqual([kinds(await changes(copy)), kinds(await drift(copy))], [{}, { 'edit.txt': 'changed' }]);
});

test('만들다 끊긴 사본은 쓰지 않고 다시 만들고, 다 만든 사본은 이어 쓴다', async (t) => {
  const { root, place } = project(t);
  const mark = path.join(place, 'a.json');
  const first = await make({ project: root, place, name: 'a' });
  write(first.root, { 'made.txt': '일하던 것\n' });
  const again = await make({ project: root, place, name: 'a' });
  assert.deepEqual([again.reused, again.made, fs.existsSync(path.join(again.root, 'made.txt'))], [true, first.made, true]);
  assert.deepEqual(open({ place, name: 'a' }), Object.fromEntries(Object.entries(first).filter(([key]) => key !== 'reused')));

  // 파일을 베끼다, 또는 지우다 꺼진 모습
  for (const state of ['making', 'removing']) {
    fs.writeFileSync(mark, JSON.stringify({ ...JSON.parse(fs.readFileSync(mark, 'utf8')), state }));
    fs.rmSync(path.join(place, 'a', 'edit.txt'));
    write(path.join(place, 'a'), { 'half.txt': '반쪽\n' });
    assert.equal(open({ place, name: 'a' }), null);
    assert.deepEqual(list(place).map((item) => [item.name, item.state, item.source]), [['a', state, root]]);
    await assert.rejects(changes(first), /사본이 없거나 온전하지 않음/);
    const next = await make({ project: root, place, name: 'a' });
    assert.deepEqual([next.reused, fs.existsSync(path.join(next.root, 'half.txt')), fs.readFileSync(path.join(next.root, 'edit.txt'), 'utf8')], [false, false, 'a\n고침\n']);
    assert.deepEqual((await changes(next)).files, []);
  }

  // 폴더를 만들기 전이나 만든 직후 꺼진 모습
  for (const folder of [false, true]) {
    await remove({ place, name: 'a' });
    fs.writeFileSync(mark, JSON.stringify({ kind: 'pgah-copy', state: 'making', source: root }));
    if (folder) fs.mkdirSync(path.join(place, 'a'));
    assert.equal((await make({ project: root, place, name: 'a' })).reused, false);
  }

  // 같은 이름을 함께 부르면 한 번만 만든다
  const both = await Promise.all([1, 2].map(() => make({ project: root, place, name: 'b' })));
  assert.deepEqual(both.map((copy) => copy.reused), [false, true]);
});

test('정말로 도중에 죽은 프로세스가 남긴 사본도 다시 만든다', async (t) => {
  const { root, place } = project(t);
  for (let i = 0; i < 400; i += 1) write(root, { [`node_modules/many/${i % 20}/${i}.js`]: 'x'.repeat(5000) });
  const code = `import(${JSON.stringify(new URL('../server/runner/workcopy.js', import.meta.url).href)}).then((it) => it.make({ project: process.argv[1], place: process.argv[2], name: 'a' }))`;
  const child = spawn(process.execPath, ['-e', code, root, place], { env, stdio: 'ignore' });
  const closed = new Promise((resolve) => { child.on('close', resolve); });
  while (!fs.existsSync(path.join(place, 'a', 'node_modules')) && child.exitCode === null) await new Promise((resolve) => { setTimeout(resolve, 2); });
  child.kill('SIGKILL');
  await closed;
  assert.deepEqual(list(place).map((item) => item.state), ['making']);
  const copy = await make({ project: root, place, name: 'a' });
  assert.equal(fs.readdirSync(path.join(copy.dir, 'node_modules', 'many'), { recursive: true }).length, 420);
  assert.deepEqual([(await changes(copy)).files, (await drift(copy)).files], [[], []]);
});

test('못 만들면 만들던 것을 남기지 않는다', async (t) => {
  const { root, place } = project(t, { name: 'repo' });
  await assert.rejects(make({ project: root, place, name: 'a', carry: ['../밖'] }), /담을 수 없는 경로/);
  assert.deepEqual(fs.readdirSync(place), []);
  for (const name of ['', '..', '../a', 'A', 'a b', 'a/b', 'a.json']) await assert.rejects(make({ project: root, place, name }), /사본 이름으로 쓸 수 없음/, name);
  await assert.rejects(make({ project: root, place: path.join(root, 'copies'), name: 'a' }), /프로젝트 안임/);
  assert.equal(fs.existsSync(path.join(root, 'copies')), false);
  await assert.rejects(make({ project: root, place: path.join(place, 'a b'), name: 'a' }), /빈칸/);
});

test('무시된 것도 달라고 하면 담는다', async (t) => {
  const { root, place } = project(t);
  const copy = await make({ project: root, place, name: 'a', carry: ['.env', 'out/'] });
  assert.equal(fs.readFileSync(path.join(copy.root, '.env'), 'utf8'), 'SECRET=1\n');
  assert.equal(fs.readFileSync(path.join(copy.root, 'out', 'built.js'), 'utf8'), '1\n');
  assert.deepEqual([copy.left, (await changes(copy)).files], [[], []]);
});

test('밖으로 이어진 링크가 있어도 지울 때 밖의 파일이 남는다', async (t) => {
  const { base, root, place } = project(t);
  const outside = path.join(base, '밖');
  write(outside, { 'a.txt': '남아야 함\n', 'deep/b.txt': '이것도\n' });
  link(outside, path.join(root, 'node_modules', 'linked'));
  const before = [photo(outside), photo(root)];
  const copy = await make({ project: root, place, name: 'a' });
  assert.equal(fs.realpathSync.native(path.join(copy.dir, 'node_modules', 'linked')), outside);
  link(outside, path.join(copy.dir, '링크'));
  link(root, path.join(copy.dir, 'packages', '원본'));
  link(path.join(base, '없는 곳'), path.join(copy.dir, '끊긴 링크'));
  link(copy.dir, path.join(copy.dir, 'packages', '맴도는 링크'));
  await sizeOf(copy);
  assert.deepEqual(await remove({ place, name: 'a' }), { removed: true, links: 6 });
  assert.equal(fs.existsSync(copy.dir), false);
  assert.deepEqual([photo(outside), photo(root)], before);
  assert.deepEqual(await remove({ place, name: 'a' }), { removed: false, links: 0 });
});

test('node_modules 가 밖으로 이어진 링크면 이어 두지 않고 안의 것을 베낀다', async (t) => {
  const { base, root, place } = project(t);
  const store = path.join(base, 'store');
  fs.renameSync(path.join(root, 'node_modules'), store);
  link(store, path.join(root, 'node_modules'));
  fs.appendFileSync(path.join(root, '.gitignore'), 'node_modules\n'); // '/' 로 끝나는 규칙은 링크를 무시하지 않는다
  const copy = await make({ project: root, place, name: 'a' });
  assert.equal(fs.lstatSync(path.join(copy.dir, 'node_modules')).isSymbolicLink(), false);
  write(copy.dir, { 'node_modules/dep/index.js': '사본\n' });
  assert.equal(fs.readFileSync(path.join(store, 'dep', 'index.js'), 'utf8'), PACKAGES['node_modules/dep/index.js']);
});

test('이 허브가 만든 사본이 아니면 지우지도 덮지도 않는다', async (t) => {
  const { base, root, place } = project(t);
  write(place, { 'mine/a.txt': '사용자의 폴더\n' });
  await assert.rejects(remove({ place, name: 'mine' }), /지우지 않음/);
  await assert.rejects(make({ project: root, place, name: 'mine' }), /지우지 않음/);
  // 표시는 있지만 그사이 다른 폴더로 바뀜, 또는 링크로 바뀜
  const copy = await make({ project: root, place, name: 'a' });
  fs.renameSync(copy.dir, path.join(base, '옮김'));
  write(place, { 'a/b.txt': '다른 폴더\n' });
  assert.equal(open({ place, name: 'a' }), null);
  await assert.rejects(remove({ place, name: 'a' }), /지우지 않음/);
  assert.equal(fs.readFileSync(path.join(place, 'a', 'b.txt'), 'utf8'), '다른 폴더\n');
  fs.rmSync(path.join(place, 'a'), { recursive: true });
  link(path.join(base, '옮김'), path.join(place, 'a'));
  await assert.rejects(remove({ place, name: 'a' }), /지우지 않음/);
  assert.ok(fs.existsSync(path.join(base, '옮김', 'keep.txt')));
  assert.equal(fs.readFileSync(path.join(place, 'mine', 'a.txt'), 'utf8'), '사용자의 폴더\n');
  // 다른 프로젝트의 사본을 내 것으로 이어 쓰지 않는다
  const other = project(t);
  await make({ project: root, place, name: 'b' });
  await assert.rejects(make({ project: other.root, place, name: 'b' }), /다른 프로젝트의 사본/);
});

test('큰 저장소의 하위 폴더인 프로젝트: 그 안의 것은 프로젝트 기준으로, 밖의 것은 따로 알린다', async (t) => {
  const { root, place } = project(t);
  const copy = await make({ project: path.join(root, 'packages', 'one'), place, name: 'a' });
  assert.deepEqual([copy.prefix, copy.root, copy.top], ['packages/one/', path.join(copy.dir, 'packages', 'one') + path.sep, root].map((item, i) => (i === 1 && !copy.root.endsWith(path.sep) ? item.slice(0, -1) : item)));
  write(copy.dir, { 'packages/one/index.js': '사본\n', 'edit.txt': '프로젝트 밖\n' });
  const found = await changes(copy);
  assert.deepEqual([kinds(found), found.outside.map((file) => file.path)], [{ 'index.js': 'changed' }, ['edit.txt']]);
  assert.equal(String(await startAt(copy, 'index.js')), COMMITTED['packages/one/index.js']);
});

test('사본 안에 새로 생긴 저장소는 담지 못했다고 알리고 나머지는 알아낸다', async (t) => {
  const { root, place } = project(t);
  const copy = await make({ project: root, place, name: 'a' });
  write(copy.dir, { 'edit.txt': '사본\n' });
  for (const name of ['빈 저장소', 'nested']) { write(path.join(copy.dir, name), { 'x.txt': 'x\n' }); git(path.join(copy.dir, name), 'init', '-q'); }
  git(path.join(copy.dir, 'nested'), 'add', '-A'); git(path.join(copy.dir, 'nested'), 'commit', '-q', '-m', 'x');
  const found = await changes(copy);
  assert.deepEqual([kinds(found), found.skipped.toSorted()], [{ 'edit.txt': 'changed' }, ['nested', '빈 저장소'].toSorted()]);
});

test('다른 프로그램이 잠근 파일은 빼고 만들며 무엇이 빠졌는지 알린다', { skip: !WIN && '윈도우에서만 생기는 일' }, async (t) => {
  const { root, place } = project(t);
  const holder = spawn('powershell.exe', ['-NoProfile', '-Command', "$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'None'); [Console]::Out.WriteLine('held'); [void][Console]::In.ReadLine(); $f.Close()"], { env: { ...env, HELD: path.join(root, 'keep.txt') }, windowsHide: true });
  const closed = new Promise((resolve) => { holder.on('close', resolve); });
  await new Promise((resolve) => { holder.stdout.once('data', resolve); });
  const copy = await make({ project: root, place, name: 'a' });
  const held = await drift(copy);
  holder.stdin.end('\n');
  await closed;
  assert.deepEqual([copy.skipped, fs.existsSync(path.join(copy.root, 'keep.txt')), held.skipped, kinds(held)], [['keep.txt'], false, ['keep.txt'], {}]);
  assert.deepEqual([kinds(await changes(copy)), kinds(await drift(copy))], [{}, { 'keep.txt': 'added' }]);
});

test('원본 폴더가 사라지면 모두 지운 것으로 보지 않고 던진다', async (t) => {
  const { base, root, place } = project(t);
  const copy = await make({ project: root, place, name: 'a' });
  fs.renameSync(root, path.join(base, '옮긴 원본'));
  await assert.rejects(drift(copy), /git 저장소가 없음/);
  assert.deepEqual((await changes(copy)).files, []);
});

test('사본을 만들 수 없는 프로젝트는 까닭을 말한다', async (t) => {
  const { base, root, place } = project(t);
  assert.deepEqual(await usable(root), { ok: true, top: root, prefix: '' });
  const no = async (dir, why) => { const found = await usable(dir); assert.equal(found.ok, false, dir); assert.match(found.why, why); };
  await no(path.join(base, '없음'), /폴더가 없음/);
  write(path.join(base, 'plain'), { 'a.txt': 'a' });
  await no(path.join(base, 'plain'), /git 저장소가 아님/);
  await assert.rejects(make({ project: path.join(base, 'plain'), place, name: 'a' }), /git 저장소가 아님/);
  await no(path.join(root, 'out'), /통째로 무시/);
  const all = path.join(base, 'all');
  write(all, { '.gitignore': '*\n', 'a.txt': 'a' }); git(all, 'init', '-q');
  await no(all, /통째로 무시/);
  git(base, 'clone', '-q', '--shared', root, 'borrowed');
  await no(path.join(base, 'borrowed'), /빌려 쓰는/);
  git(base, 'clone', '-q', '--no-local', '--depth', '1', root, 'shallow');
  await no(path.join(base, 'shallow'), /shallow/);
  git(root, 'worktree', 'add', '-q', '--detach', path.join(base, 'tree')); // 이어진 작업 트리는 된다
  const copy = await make({ project: path.join(base, 'tree'), place, name: 'tree' });
  assert.equal(git(copy.dir, 'rev-parse', 'HEAD'), git(root, 'rev-parse', 'HEAD'));
  assert.deepEqual([(await changes(copy)).files, (await drift(copy)).files], [[], []]);
  const inner = path.join(base, 'inner');
  write(inner, { 'a.txt': 'a' }); git(inner, 'init', '-q'); // 커밋이 하나도 없어도 된다
  assert.equal((await usable(inner)).ok, true);
  assert.equal(fs.readFileSync(path.join((await make({ project: inner, place, name: 'fresh' })).root, 'a.txt'), 'utf8'), 'a');
  write(path.join(inner, 'sub'), { 'b.txt': 'b' }); git(path.join(inner, 'sub'), 'init', '-q'); git(path.join(inner, 'sub'), 'add', '-A'); git(path.join(inner, 'sub'), 'commit', '-q', '-m', 'b');
  await no(inner, /다른 git 저장소/);
  git(inner, 'submodule', '--quiet', 'add', './sub', 'sub');
  await no(inner, /submodule/);
  git(root, 'config', 'core.sparseCheckout', 'true');
  await no(root, /sparse/);
});

test('둘 곳: 빈칸, 허브의 data, 프로젝트 안은 까닭과 함께 거절한다', async (t) => {
  const { base, root, data } = project(t, { name: 'repo' });
  const place = path.join(base, 'copies');
  const good = await placeFor({ project: root, data, places: [place] });
  assert.equal(good.ok, true);
  assert.equal(path.dirname(good.dir), place);
  assert.deepEqual(fs.readdirSync(good.dir), []);
  assert.notEqual((await placeFor({ project: root, data: `${data}2`, places: [place] })).dir, good.dir, '허브마다 따로 둔다');
  const no = async (places, why) => { const found = await placeFor({ project: path.join(root, 'packages'), data, places }); assert.equal(found.ok, false, String(places)); assert.match(found.why, why); };
  await no([path.join(base, 'a b')], /빈칸/);
  await no([path.join(root, 'x')], /프로젝트 안임/);
  await no([path.join(data, 'x')], /허브의 data 안임/);
  await no(['copies'], /전체 경로가 아님/);
  const missing = WIN && 'ZYXWVUTSRQPONMLKJIHGFED'.split('').map((letter) => `${letter}:\\`).find((drive) => !fs.existsSync(drive));
  if (missing) await no([`${missing}copies`], /없는 드라이브/);
  fs.writeFileSync(path.join(base, 'file'), '');
  await no([path.join(base, 'file')], /쓸 수 없음/);
  await no([path.join(base, 'a b'), path.join(data, 'x')], /빈칸.*data/);
  const second = await placeFor({ project: root, data, places: [path.join(base, 'a b'), place] });
  assert.deepEqual(second, good, '안 되는 자리는 건너뛴다');
});
