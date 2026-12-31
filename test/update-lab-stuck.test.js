// 업데이트 시험 도구(update-lab.js)가 멈춘 명령을 '문제없음' 으로 넘기지 않고, 무엇이 멈췄는지와 그때까지의 출력을 대며 실패하는지 본다.
// 제한을 짧게 주어 진짜 제한(150초)을 기다리지 않는다
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { alive } from '../server/runner/processes.js';
import { until } from './lab.js';
import { makeInstall } from './update-lab.js';

const BAT = 8000; // 붐비는 PC 에서도 node 가 켜져 첫 글을 적을 만큼은 준다
const SOON = 1500;
// setup.bat 이 부르는 scripts/setup.js 를 시험마다 바꾼 설치 폴더. 리눅스는 bat 대신 이 스크립트를 바로 부른다
async function lab(t, setup = '', limit = {}) {
  const it = await makeInstall(t, { script: '', limit });
  const put = (name, text) => { fs.mkdirSync(path.dirname(path.join(it.install, name)), { recursive: true }); fs.writeFileSync(path.join(it.install, name), text); };
  put('setup.bat', '@echo off\r\ncd /d "%~dp0"\r\nnode scripts\\setup.js\r\n');
  put('scripts/setup.mjs', setup);
  put('scripts/setup.js', "import('./setup.mjs');\n");
  put('data/ui-key', 'key');
  return { ...it, put };
}
// 아무것도 답하지 않거나(silent) 답하다 마는(half) 서버
async function server(t, it, kind) {
  const deaf = http.createServer((_request, response) => { if (kind === 'half') response.write('{"ok":'); });
  await new Promise((resolve) => { deaf.listen(Number(new URL(it.url).port), '127.0.0.1', resolve); });
  t.after(() => { deaf.closeAllConnections(); deaf.close(); });
}

test('끝나지 않는 bat 은 이름, 그때까지의 출력, 살아 있던 것을 대며 실패하고 남기지 않는다', { timeout: 60_000 }, async (t) => {
  const it = await lab(t, "import fs from 'node:fs'; fs.writeFileSync('pid', String(process.pid)); console.log('의존성까지 함'); console.error('경고 하나'); setInterval(() => {}, 1000);", { bat: BAT });
  await assert.rejects(it.bat('setup.bat'), ({ message }) => {
    assert.match(message, /^setup\.bat: 8초 안에 끝나지 않음\n/);
    assert.match(message, /그때까지의 출력:\n의존성까지 함\r?\n경고 하나/);
    assert.match(message, /그때 살아 있던 것:\n[^]*scripts[\\/]setup\.js/);
    return true;
  });
  const pid = Number(it.read('pid'));
  await until(() => !alive(pid), '멈춘 것이 끝남');
});

test('명령은 끝났는데 뒤에 남은 것이 출력 통로를 쥐고 있어도 멈춘 것으로 보고 그렇게 적는다', { timeout: 60_000 }, async (t) => {
  // 남는 것은 경로로 찾아 끝낼 수 있게 설치 폴더의 파일을 돌린다
  const it = await lab(t, "import { spawn } from 'node:child_process'; import path from 'node:path'; spawn(process.execPath, [path.resolve('scripts/holder.mjs')], { detached: true, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true }).unref(); console.log('설치했습니다');", { bat: BAT });
  it.put('scripts/holder.mjs', 'setInterval(() => {}, 1000);');
  await assert.rejects(it.bat('setup.bat'), ({ message }) => {
    assert.match(message, /^setup\.bat: 8초 안에 끝나지 않음\(명령은 [\d.]+초에 끝났지만 남은 것이 출력 통로를 쥐고 있음\)\n/);
    assert.match(message, /설치했습니다/);
    assert.match(message, /holder\.mjs/);
    return true;
  });
});

test('제한 안에 끝난 bat 은 종료 코드와 출력을 그대로 돌려준다', { timeout: 60_000 }, async (t) => {
  const it = await lab(t, "console.log('했음'); console.error('오류 글'); process.exitCode = 3;");
  const failed = await it.bat('setup.bat');
  assert.equal(failed.code, 3);
  assert.match(failed.text, /했음\r?\n오류 글/);
  it.put('scripts/setup.mjs', "console.log('됨');");
  assert.equal((await it.bat('setup.bat')).code, 0);
});

test('요청은 매번 새 연결로 보내, 이 프로세스가 막힌 사이 서버가 연결을 닫아도 끊기지 않는다', { timeout: 60_000 }, async (t) => {
  const it = await lab(t);
  // 서버가 이 프로세스 안에 있으면 함께 막히므로 따로 띄운다. 쉬는 연결을 곧 닫는다
  it.put('scripts/echo.mjs', "import http from 'node:http'; http.createServer({ keepAliveTimeout: 1000 }, (request, response) => { let body = ''; request.on('data', (chunk) => { body += chunk; }).on('end', () => response.end(JSON.stringify({ body, type: request.headers['content-type'] ?? '', connection: request.headers.connection }))); }).listen(Number(process.argv[2]), '127.0.0.1', () => console.log('열림'));");
  const child = spawn(process.execPath, [path.join(it.install, 'scripts', 'echo.mjs'), new URL(it.url).port], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  await once(child.stdout, 'data');
  assert.deepEqual(await it.api('/api/a', { x: 1 }), { body: '{"x":1}', type: 'application/json', connection: 'close' });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
  const { body, type } = await it.api('/api/uploads?name=a.txt', '붙인 글');
  assert.deepEqual([body, /json/.test(type)], ['붙인 글', false]);
});

test('답하지 않거나 답하다 마는 서버와 끝나지 않는 git 은 주소와 명령을 대며 실패한다', { timeout: 60_000 }, async (t) => {
  for (const kind of ['silent', 'half']) await t.test(kind, async (s) => {
    const it = await lab(s, '', { api: SOON });
    await server(s, it, kind);
    await assert.rejects(it.api('/api/state'), { message: 'GET /api/state: 1.5초 안에 답하지 않음' });
    await assert.rejects(it.api('/api/undo', { issueId: 1 }), { message: 'POST /api/undo: 1.5초 안에 답하지 않음' });
    await assert.rejects(it.health(), { message: '/health: 1.5초 안에 답하지 않음' });
  });
  const it = await lab(t, '', { git: SOON });
  // 설치 폴더를 쥔 채 남지 않게 다른 곳에서 쉰다
  assert.throws(() => it.git('-c', 'alias.wait=!cd / && echo 기다림 && sleep 5', 'wait'), /^Error: git [^\n]*wait: 1\.5초 안에 끝나지 않음\n그때까지의 출력:\n/);
  assert.throws(() => it.git('없는명령'), /^Error: git 없는명령: /);
});
