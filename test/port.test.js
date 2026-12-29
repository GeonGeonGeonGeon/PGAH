// 시험끼리 포트가 겹치지 않는지, 같은 포트의 남의 서버를 자기 것으로 보거나 끄지 않는지 본다.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { alive } from '../server/runner/processes.js';
import { clear, makeLab } from './lab.js';
import { freePort, ownHealth } from './port.js';

// 다른 시험 프로세스가 이 차례대로 골라 본다
const elsewhere = (...ports) => Number(execFileSync(process.execPath, ['--input-type=module', '-e', `import { freePort } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'port.js')).href)};
const list = ${JSON.stringify(ports)};
console.log(await freePort(() => list.shift()));`], { encoding: 'utf8' }));

test('쓰는 포트와, 다른 시험이 골랐지만 아직 열지 않은 포트는 건너뛴다', { timeout: 30_000 }, async (t) => {
  const [chosen, used, free] = [await freePort(), await freePort(), await freePort()];
  assert.equal(new Set([chosen, used, free]).size, 3);
  const server = http.createServer((request, response) => response.end());
  await new Promise((resolve) => { server.listen(used, '127.0.0.1', resolve); });
  t.after(() => server.close());
  // 표시가 없는 프로그램이 쓰는 포트: 표시 자리(+1)는 비어 있고 포트만 열려 있다
  const other = http.createServer((request, response) => response.end());
  await new Promise((resolve) => { other.listen(0, '127.0.0.1', resolve); });
  t.after(() => other.close());
  const rest = Array.from({ length: 5 }, () => 40_000 + randomInt(4000) * 2);
  const next = elsewhere(chosen, used, other.address().port, ...rest);
  assert.ok(rest.includes(next), String(next));
  assert.equal(await freePort(() => next), next, '고른 프로세스가 끝나면 다시 쓸 수 있다');
});

test('정리는 자기 폴더에서 뜬 것을 답하지 않는 것까지 모두 끝내고 남의 것은 둔다', { timeout: 60_000 }, async (t) => {
  const [mine, other] = [1, 2].map(() => fs.mkdtempSync(path.join(os.tmpdir(), '허브 정리 시험 ')));
  const start = async (folder) => {
    const file = path.join(folder, '서버.mjs');
    fs.writeFileSync(file, "console.log('켜짐'); setInterval(() => {}, 1000);");
    const child = spawn(process.execPath, [file], { cwd: folder, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    t.after(() => child.kill());
    await once(child.stdout, 'data');
    return child;
  };
  const [a, b, c] = await Promise.all([mine, mine, other].map(start));
  await clear(mine);
  assert.deepEqual([a, b, c].map((child) => alive(child.pid)), [false, false, true]);
  assert.deepEqual([fs.existsSync(mine), fs.existsSync(other)], [false, true]);
  await clear(other);
  assert.equal(fs.existsSync(other), false);
});

test('같은 포트에서 답하는 남의 서버를 자기 것으로 보지 않고, 정리할 때 끄지도 않는다', { timeout: 60_000 }, async (t) => {
  const lab = await makeLab(t);
  await lab.setup();
  const id = await lab.ask('해 줘');
  const { pid } = await (await fetch(`${lab.url}/health`)).json();
  assert.equal((await ownHealth(lab.url, lab.data)).pid, pid);

  const cleanups = [];
  await assert.rejects(makeLab({ after: (work) => cleanups.push(work) }, { port: lab.port }), /시험 서버가 켜지지 않음\(종료 코드 1\).*이미 쓰고 있습니다/s);
  for (const work of cleanups) await work();
  assert.equal((await ownHealth(lab.url, lab.data)).pid, pid, '앞의 서버가 그대로 돈다');
  assert.equal(lab.db("SELECT count(*) AS n FROM assignments WHERE issue_id = ? AND status = 'cancelled'", id)[0].n, 0, '앞의 서버가 하던 일도 그대로다');

  // 무엇을 물어도 허브처럼 답하는 남의 서버
  const fake = http.createServer((request, response) => { response.setHeader('set-cookie', 'hub-key=x; Path=/'); response.end(JSON.stringify({ ok: true, pid: process.pid })); });
  await new Promise((resolve) => { fake.listen(0, '127.0.0.1', resolve); });
  t.after(() => { fake.closeAllConnections(); fake.close(); });
  assert.equal(await ownHealth(`http://127.0.0.1:${fake.address().port}`, lab.data), null);
  assert.equal(await ownHealth(`http://127.0.0.1:${await freePort()}`, lab.data), null, '꺼져 있음');
});
