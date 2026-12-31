// 영역으로 나눠 돌리기(test/areas.js): 모든 시험이 한 영역에만 들고, 목록에 없는 새 시험도 조용히 빠지지 않는다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AREAS, areaOf, notice, testFiles, unlisted } from './areas.js';

const { scripts } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));

test('모든 시험 파일이 어느 한 영역에 들고, 두 영역에 적힌 것은 없다', (t) => {
  const listed = Object.values(AREAS).flatMap(({ files }) => files);
  assert.deepEqual(listed.filter((name, index) => listed.indexOf(name) !== index), [], '두 번 적힌 이름');
  for (const file of testFiles()) assert.ok(Object.hasOwn(AREAS, areaOf(file).area), file);
  // 다른 일이 새 시험을 만드는 중일 수 있어 실패로 보지 않고 알리기만 한다. 그 시험은 기본 영역에서 돈다
  const strays = unlisted();
  if (strays.length) t.diagnostic(notice(strays));
});

test('영역마다 npm 명령이 있고, npm test 는 전부 돌린다', () => {
  assert.equal(scripts.test, 'node --test "test/*.test.js"');
  const commands = Object.fromEntries(Object.entries(scripts).filter(([name]) => name.startsWith('test:')));
  assert.deepEqual(commands, Object.fromEntries(Object.keys(AREAS).map((area) => [`test:${area}`, `node test/areas.js ${area}`])));
});

test('영역을 모두 돌리면 목록에 없는 시험까지 빠짐없이 한 번씩 돌고, 실패는 종료 코드로 나온다', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 영역 시험 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const at = (name) => path.join(base, name);
  fs.writeFileSync(at('package.json'), '{"type":"module"}');
  fs.copyFileSync(path.join(import.meta.dirname, 'areas.js'), at('areas.js'));
  const names = { flow: ['engine', '처음 보는 것'], files: ['seats'], ai: ['hook'], screen: ['spent', 'brand-new-screen'], setup: ['port'], process: ['process-brand-new'] };
  for (const name of Object.values(names).flat()) fs.writeFileSync(at(`${name}.test.js`), `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(at('ran'))}, ${JSON.stringify(`${name}\n`)});\n`);
  fs.writeFileSync(at('도구.js'), 'throw new Error("시험이 아닌 파일은 돌지 않는다");');
  const { NODE_TEST_CONTEXT, ...env } = process.env; // 남아 있으면 안쪽의 node --test 가 돌지 않는다
  const run = (...args) => {
    fs.writeFileSync(at('ran'), '');
    const { status, stdout, stderr } = spawnSync(process.execPath, [at('areas.js'), ...args], { cwd: base, env, encoding: 'utf8', windowsHide: true });
    return { status, text: stdout + stderr, ran: fs.readFileSync(at('ran'), 'utf8').split('\n').filter(Boolean).sort() };
  };
  assert.deepEqual(Object.keys(names), Object.keys(AREAS));
  for (const [area, wanted] of Object.entries(names)) {
    const { status, text, ran } = run(area);
    assert.equal(status, 0, text);
    assert.deepEqual(ran, wanted.toSorted(), area);
    assert.match(text, /목록에 없어 flow 영역에서 도는 시험: 처음 보는 것\.test\.js\./, '어느 영역을 돌려도 알린다');
  }
  fs.appendFileSync(at('port.test.js'), "throw new Error('일부러 실패');\n");
  assert.equal(run('setup').status, 1);
  const wrong = run('없는영역');
  assert.deepEqual([wrong.status, wrong.ran], [2, []]);
  fs.rmSync(at('port.test.js'));
  const empty = run('setup');
  assert.deepEqual([empty.status, empty.ran], [1, []], '빈 영역은 다른 시험을 찾아 돌리지 않는다');
  assert.match(run().text, /test:screen — .*\(2개\)/);
});
