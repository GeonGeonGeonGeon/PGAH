// 떼어 낸 일과 덧붙인 일은 함께 돌다가 한꺼번에 끝나기도 한다. 그때도 실행마다 바뀐 파일을 모두 적는지 본다.
// 실행마다 프로세스가 따로인 진짜 모양 그대로, 셋이 함께 견주기를 되풀이한다. 드물게 어긋나는 것을 잡으려고 여러 번 한다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROUNDS = 25;
const SNAPSHOT = new URL('../server/runner/snapshot.js', import.meta.url).href;
const CHILD = `import fs from 'node:fs';
import { collectChanges, takeBefore } from ${JSON.stringify(SNAPSHOT)};
const { phase, ...spec } = JSON.parse(process.argv[1]);
const file = spec.dir + '/before.json';
try {
  if (phase === 'before') fs.writeFileSync(file, JSON.stringify(await takeBefore(spec)));
  else console.log((await collectChanges({ ...spec, before: JSON.parse(fs.readFileSync(file, 'utf8')) })).map((item) => item.path).sort().join());
} catch (error) { console.log(error.message.split('\\n')[0]); }`;
const run = (spec) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD, JSON.stringify(spec)], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.on('close', () => resolve(out.trim()));
});

test('함께 돈 실행 셋이 한꺼번에 끝나도 저마다 바뀐 파일을 빠짐없이 적는다', { timeout: 150_000 }, async (t) => { // 보통 15~30초. 다른 일로 바쁜 PC 에서 시간만으로 실패하지 않게 한다
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 경합 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const [cwd, store] = ['repo', 'store'].map((name) => path.join(base, name));
  fs.mkdirSync(cwd);
  spawnSync('git', ['init', '-q'], { cwd });
  const wrong = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const dirs = [0, 1, 2].map((n) => path.join(base, 'runs', `${round}-${n}`));
    for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });
    const all = (phase) => Promise.all(dirs.map((dir) => run({ phase, cwd, dir, store, projectId: 1 })));
    wrong.push(...(await all('before')).filter(Boolean));
    // 크기도 바꿔서, 고친 시각만으로 가려야 하는 경우를 뺀다
    for (const n of [0, 1, 2]) fs.writeFileSync(path.join(cwd, `${n}.txt`), 'x'.repeat(round * 3 + n));
    wrong.push(...(await all('after')).filter((text) => text !== '0.txt,1.txt,2.txt'));
  }
  t.diagnostic(`${ROUNDS * 3}번 가운데 ${wrong.length}번 어긋남`);
  assert.deepEqual(wrong, []);
});
