// 되돌리기용 보관이 줄바꿈 설정과 상관없이 원본과 한 글자도 다르지 않은지
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectChanges, takeBefore } from '../server/runner/snapshot.js';
import { Blobs } from '../server/store/blobs.js';

const git = (cwd, ...args) => { const done = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(done.status, 0, done.stderr); return done.stdout; };
const FILES = { 'lf.txt': 'a\nb\n', 'crlf.txt': 'a\r\nb\r\n', 'mixed.txt': 'a\r\nb\nc\r\n', '한글 이름.txt': '가\n나\n', 'bin.dat': Buffer.from([0, 13, 10, 10, 255, 0]), 'gone.txt': 'x\ny\n' };

for (const [name, { autocrlf, attributes, inside }] of Object.entries({
  '변환 끔': { autocrlf: 'false' }, 'autocrlf=true': { autocrlf: 'true' }, 'text=auto 속성': { autocrlf: 'false', attributes: '* text=auto\n' }, '저장소 안의 하위 폴더': { autocrlf: 'true', inside: '앱 폴더' },
})) {
  test(`보관과 원본이 같다: ${name}`, async (t) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 보관 '));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const repo = path.join(base, 'repo');
    const cwd = path.join(repo, inside ?? '');
    fs.mkdirSync(cwd, { recursive: true });
    for (const [file, content] of Object.entries(FILES)) fs.writeFileSync(path.join(cwd, file), content);
    if (attributes) fs.writeFileSync(path.join(repo, '.gitattributes'), attributes);
    git(repo, 'init', '-q'); git(repo, 'config', 'core.autocrlf', autocrlf);
    if (inside) fs.writeFileSync(path.join(repo, '바깥.txt'), '밖');
    // 고친 시각을 옛날로 돌려, 색인이 내용을 다시 보지 않고 믿는 평소 상태로 만든다
    const old = new Date(Date.now() - 3_600_000);
    for (const file of Object.keys(FILES)) fs.utimesSync(path.join(cwd, file), old, old);
    git(repo, 'add', '-A');
    const snapshot = { cwd, dir: path.join(base, 'run'), store: path.join(base, 'store'), projectId: 1 };
    fs.mkdirSync(snapshot.dir);
    const before = await takeBefore(snapshot);
    assert.ok(before.git, before.why);
    for (const file of Object.keys(FILES)) { if (file === 'gone.txt') fs.rmSync(path.join(cwd, file)); else fs.writeFileSync(path.join(cwd, file), 'changed'); }
    fs.writeFileSync(path.join(cwd, 'new.txt'), 'new');
    if (inside) fs.writeFileSync(path.join(repo, '바깥.txt'), '밖이 바뀜');
    const changes = await collectChanges({ ...snapshot, before });
    const blobs = new Blobs(path.join(snapshot.store, 'blobs'));
    assert.deepEqual(changes.map((change) => change.path).toSorted(), [...Object.keys(FILES), 'new.txt'].toSorted());
    for (const change of changes) {
      if (change.path === 'new.txt') { assert.equal(change.before, null); continue; }
      // 줄바꿈이 섞인 파일은 색인에 바뀐 채로만 남아 있으면 되돌릴 수 없다고 정직하게 표시한다
      if (change.lost) { assert.equal(change.path, 'mixed.txt'); continue; }
      assert.deepEqual(blobs.read(change.before), Buffer.from(FILES[change.path]), change.path);
    }
    assert.equal(changes.some((change) => change.lost), autocrlf === 'true' || Boolean(attributes));
  });
}
