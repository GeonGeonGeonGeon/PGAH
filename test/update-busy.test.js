// 업데이트 스크립트가 파일을 바꾸는 순간 다른 프로그램이 읽고 있어도 되돌리기가 끝까지 간다. 진짜 업데이트는 process-update* 가 본다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { clear, sleep, until } from './lab.js';
import { freePort } from './port.js';

// 허브 흉내. 자기 폴더를 함께 답해 이 시험이 켠 것인지 알아보게 한다
const server = (port) => `import http from 'node:http';
http.createServer((request, response) => response.end(JSON.stringify({ ok: true, version: '1.0.0', pid: process.pid, folder: import.meta.dirname }))).listen(${port}, '127.0.0.1');`;

// forever 면 running.json 을 끝까지 놓지 않는다. 다시 해 보기를 그만두고 되돌려야 한다
for (const [name, forever] of [['읽히고 있는 파일 때문에 되돌리기가 멈추지 않고 앞 서버가 다시 켜진다', false], ['끝내 바꿀 수 없으면 까닭을 남기고 되돌려 앞 서버를 켠다', true]]) test(name, { skip: process.platform !== 'win32' && '읽히고 있는 파일을 바꿀 수 없는 것은 윈도우뿐이다', timeout: 60_000 }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 업데이트 시험 '));
  const [base, data] = [path.join(folder, '설치 폴더'), path.join(folder, 'data')];
  const port = await freePort();
  const dir = path.join(data, 'update');
  const at = (name) => path.join(dir, name);
  for (const place of [path.join(base, 'server'), dir]) fs.mkdirSync(place, { recursive: true });
  fs.writeFileSync(path.join(base, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(base, 'server', 'index.js'), server(port));
  fs.copyFileSync(new URL('../scripts/update.js', import.meta.url), at('update.mjs'));
  const gone = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => { gone.once('exit', resolve); });
  // git 으로 받은 폴더가 아니라 '변경 확인' 에서 실패하고 되돌린다
  fs.writeFileSync(at('running.json'), JSON.stringify({ base, data, port, serverPid: gone.pid, from: { version: '1.0.0', sha: 'x' }, to: { tag: 'v2.0.0', version: '2.0.0' } }));
  fs.writeFileSync(at('result.json'), '{}');

  const held = Object.fromEntries(['running.json', 'result.json'].map((name) => [name, fs.openSync(at(name), 'r')]));
  const release = (name) => { if (held[name] !== undefined) fs.closeSync(held[name]); delete held[name]; };
  const health = async () => { try { const now = await (await fetch(`http://127.0.0.1:${port}`)).json(); return now.folder === path.join(base, 'server') ? now : null; } catch { return null; } };
  t.after(async () => {
    Object.keys(held).forEach(release);
    await clear(folder);
  });
  const updater = spawn(process.execPath, [at('update.mjs'), at('running.json')], { cwd: dir, stdio: 'ignore', windowsHide: true });
  const ended = new Promise((resolve) => { updater.once('exit', resolve); });
  const log = () => { try { return fs.readFileSync(path.join(data, 'logs', 'update.log'), 'utf8'); } catch { return ''; } };
  await until(() => /서버 끄기/.test(log()), '첫 단계');
  await sleep(700);
  if (!forever) release('running.json');
  await until(() => (forever ? /실패: 서버 끄기\n[^\n]*EPERM/ : /실패: 변경 확인/).test(log()), '되돌리기 시작');
  await sleep(700);
  assert.equal(await health(), null, '결과를 적기 전에는 켜지 않는다');
  release('result.json');

  assert.equal(await ended, 0, log());
  assert.equal((await health()).version, '1.0.0');
  const result = JSON.parse(fs.readFileSync(at('result.json'), 'utf8'));
  assert.deepEqual([result.status, result.step], ['failed', forever ? '서버 끄기' : '변경 확인']);
  assert.equal(fs.existsSync(at('running.json')), false);
});
