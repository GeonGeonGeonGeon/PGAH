// 진짜 서버·중계·훅·도구 다리를 띄우는 시험. CLI 만 대본이라 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab } from './lab.js';
import { OWNER } from './scripts.js';

test('고치기 전 내용을 보관해 파일 하나와 문제 전체를 원본 그대로 되돌리고, 되돌리기도 취소한다', { timeout: 60_000 }, async (t) => {
  const files = { 'src/a.txt': '원본 A\r\n끝\n', 'src/지울 것.txt': '지워질 내용', 'src/copy.txt': '셸로 바뀔 내용\n둘째 줄\n', 'src/crlf.txt': '윈도우 줄바꿈\r\n둘째 줄\r\n', '.gitignore': 'dist/\n', 'src/keep.txt': '그대로' };
  const lab = await makeLab(t, { files, script: `${OWNER}
export async function lead(api) {
  await api.edit('src/a.txt', '바뀐 A'); await api.edit('src/새 파일.txt', '새로');
  await api.shell('rm "src/지울 것.txt"'); await api.shell('cp src/a.txt src/copy.txt'); await api.shell('cp src/a.txt src/crlf.txt');
  await api.edit('src/a.txt', '두 번 바뀐 A');
  await api.shell('cp src/a.txt 밖.txt');
  await api.tool('report', done('고침', { changedFiles: ['src/a.txt', 'src/없는 것.txt'] }));
}` });
  const print = () => execFileSync('git', ['status', '--porcelain=v1', '-uno'], { cwd: lab.project, encoding: 'utf8' }) + fs.readdirSync(path.join(lab.project, '.git', 'objects')).length;
  await lab.setup();
  const staged = print();
  const id = await lab.ask('고쳐 줘');
  await lab.waitFor(id, '오너', 'reported');
  const [report] = (await lab.detail(id, '화면')).reports;
  assert.deepEqual(report.files.changed.toSorted(), ['src/a.txt', 'src/copy.txt', 'src/crlf.txt', 'src/새 파일.txt', 'src/지울 것.txt', '밖.txt'].toSorted());
  assert.deepEqual(report.files.outside, ['밖.txt']);
  assert.deepEqual(report.files.unfounded, ['src/없는 것.txt']);

  const one = await lab.api('/api/undo', { issueId: id, file: 'src/a.txt' });
  assert.equal(lab.read('src/a.txt').toString(), files['src/a.txt']);
  await lab.api(`/api/undo/${one.id}/revert`, {});
  assert.equal(lab.read('src/a.txt').toString(), '두 번 바뀐 A');

  fs.writeFileSync(path.join(lab.project, 'src/copy.txt'), '그 뒤 내가 고침');
  for (const force of [false, true]) await assert.rejects(lab.api('/api/undo', { issueId: id, force }), /src\/copy\.txt 는 이 작업이 고친 곳을 .*이것만 되돌릴 수 없습니다.*아무 파일도 바꾸지 않았습니다/);
  assert.equal(lab.read('src/a.txt').toString(), '두 번 바뀐 A', '하나라도 겹치면 모두 그대로다');
  const { items } = await lab.api('/api/undo/preview', { issueId: id });
  const stuck = items.find((item) => item.path === 'src/copy.txt');
  assert.deepEqual([stuck.state, stuck.by, stuck.choices, stuck.out], ['stuck', [{ assignmentId: null, issueId: null, name: null, goal: null }], ['whole', 'skip'], null]);
  assert.deepEqual(items.find((item) => item.path === 'src/a.txt').out, { added: 2, removed: 1 });
  assert.deepEqual(await lab.api('/api/undo/preview/diff', { issueId: id, path: 'src/copy.txt', side: 'whole' }), { before: '그 뒤 내가 고침', after: files['src/copy.txt'] });
  assert.deepEqual(await lab.api('/api/undo/preview/diff', { issueId: id, path: 'src/새 파일.txt', side: 'out' }), { before: '새로', after: null });
  await assert.rejects(lab.api('/api/undo/preview/diff', { issueId: id, path: 'src/keep.txt', side: 'out' }), /든 파일이 아닙니다/);
  await assert.rejects(lab.api('/api/undo', { issueId: id, whole: { 'src/copy.txt': '다른 내용' } }), /본 뒤에 또 바뀐 파일/);
  const all = await lab.api('/api/undo', { issueId: id, whole: { 'src/copy.txt': stuck.now } });
  for (const [name, text] of Object.entries(files)) assert.equal(lab.read(name)?.toString(), text, name);
  assert.equal(lab.read('src/새 파일.txt'), null);
  assert.equal(lab.read('밖.txt'), null);
  assert.equal(print(), staged, '스테이징과 .git 은 그대로다');
  await lab.api(`/api/undo/${all.id}/revert`, {});
  assert.equal(lab.read('src/copy.txt').toString(), '그 뒤 내가 고침');
  assert.equal(lab.read('src/지울 것.txt'), null);
});

for (const git of [true, false]) test(`편집 도구로 고친 임시 폴더의 파일은 바뀐 파일 목록과 되돌리기에 섞이지 않는다 (git ${git ? '저장소' : '없음'})`, { timeout: 150_000 }, async (t) => {
  // 시험용 프로젝트가 임시 폴더에 있어 그 옆도 임시 폴더다
  const lab = await makeLab(t, { git, files: { 'src/a.txt': '원본', '../usage47/check.txt': '전' }, script: `${OWNER}
export async function lead(api) {
  for (const [file, text] of [['../usage47/check.txt', '후'], ['../usage47/new.txt', '새로'], ['src/a.txt', '바뀜']]) { const { isError, text: said } = await api.edit(file, text); if (isError) throw new Error(said); }
  await api.tool('report', done('고침', { changedFiles: ['src/a.txt'] }));
}` });
  await lab.setup();
  const id = await lab.ask('고쳐 줘');
  await lab.waitFor(id, '오너', 'reported', 100_000);
  assert.equal(lab.read('../usage47/check.txt').toString(), '후');
  const { changed, outside, unreported } = (await lab.detail(id, '화면')).reports[0].files;
  assert.deepEqual({ changed, outside, unreported }, { changed: ['src/a.txt'], outside: [], unreported: [] });
  assert.deepEqual(lab.db('SELECT path FROM snapshots').map((row) => row.path), ['src/a.txt']);
  await lab.api('/api/undo', { issueId: id });
  assert.equal(lab.read('src/a.txt').toString(), '원본');
  assert.equal(lab.read('../usage47/check.txt').toString(), '후', '되돌리기는 임시 폴더를 건드리지 않는다');
  assert.equal(lab.read('../usage47/new.txt').toString(), '새로');
});

test('git 저장소가 아니면 편집 도구로 고친 파일을 되돌린다',{ timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t, { git: false, files: { 'src/a.txt': '원본' }, script: `${OWNER}
export async function lead(api) { await api.edit('src/a.txt', '바뀜'); await api.tool('report', done('고침')); }` });
  await lab.setup();
  const id = await lab.ask('고쳐 줘');
  await lab.waitFor(id, '오너', 'reported');
  assert.deepEqual((await lab.detail(id, '화면')).reports[0].files.unreported, ['src/a.txt']);
  await lab.api('/api/undo', { issueId: id });
  assert.equal(lab.read('src/a.txt').toString(), '원본');
});
