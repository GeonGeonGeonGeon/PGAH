// 재시작: 새 서버가 켜지지 않을 코드면 앞 서버를 끄지 않는다. 허브를 임시 폴더에 베껴 코드를 일부러 깨뜨린다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { copyHub } from './copy.js';
import { clear, sleep, until } from './lab.js';
import { freePort, ownHealth } from './port.js';

const SLOW = 120_000; // 다른 시험이 함께 돌아 PC 가 붐비면 단계 하나에 30초를 넘기기도 한다

test('서버 코드가 깨져 있으면 재시작이 앞 서버를 그대로 두고 까닭을 알리며, 고치면 새 서버가 켜진다', { timeout: 400_000 }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 재시작 시험 '));
  const [base, data] = [path.join(folder, '설치 폴더'), path.join(folder, 'data')];
  const hub = copyHub(base);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const health = () => ownHealth(url, data); // 재시작하면 프로세스 번호가 바뀌므로 데이터 폴더로 가린다
  const env = { ...process.env, HUB_DATA: data, HUB_PORT: String(port), HUB_FAKE: path.join(import.meta.dirname, 'fake-cli.js') };
  t.after(() => clear(folder));
  spawn(process.execPath, [path.join(base, 'server', 'index.js')], { cwd: base, env, stdio: 'ignore', windowsHide: true });
  const first = await until(health, '서버 켜기', SLOW);
  const headers = { 'content-type': 'application/json', 'x-hub-key': fs.readFileSync(path.join(data, 'ui-key'), 'utf8') };

  // 화면이 받는 소식을 그대로 받는다
  const news = [];
  const events = await fetch(`${url}/api/events`, { headers });
  (async () => {
    let text = '';
    for await (const chunk of events.body.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      for (let end; (end = text.indexOf('\n\n')) >= 0; text = text.slice(end + 2)) { const found = /event: restart\ndata: (.+)/.exec(text.slice(0, end)); if (found) news.push(JSON.parse(found[1])); }
    }
  })().catch(() => {}); // 서버가 꺼지면 끊긴다
  const restart = async () => {
    news.length = 0;
    assert.equal((await fetch(`${url}/api/system/restart`, { method: 'POST', headers, body: '{}' })).status, 200);
    return until(() => news.find((item) => item.state !== 'building'), '재시작의 답', SLOW);
  };

  const breaks = [
    ['서버가 여는 파일의 문법 오류', 'server/core/hub.js', (text) => `${text}\nconst 깨짐 = ;\n`, /hub\.js/],
    ['서버가 따로 띄우는 훅의 문법 오류', 'server/runner/hook.js', (text) => `${text}\nconst RUN = 1;\n`, /hook\.js[^]*already been declared/],
    ['없는 것을 불러옴', 'server/api/live.js', (text) => text.replace('export class Live', 'class Live'), /does not provide an export named 'Live'/],
    ['열리지만 켜는 도중에 죽음', 'server/api/http.js', (text) => `${text}\nthrow new Error('켜다가 죽음');\n`, /켜다가 죽음/],
    ['새 DB 구조가 틀림', 'server/store/schema.js', (text) => text.replace(/\];\s*$/, ', `ALTER TABLE 없는표 ADD COLUMN x TEXT;`];\n'), /없는표/],
  ];
  for (const [what, file, change, reason] of breaks) {
    const fix = hub.edit(file, change);
    const answer = await restart();
    assert.equal(answer.state, 'failed', what);
    assert.match(answer.output, reason, what);
    assert.match(answer.output, /^서버 코드에 문제가 있어/, what);
    fix();
  }
  assert.equal(hub.read('web/dist/index.html'), '<title>앞의 화면</title>', '켜지지 않을 서버를 두고 화면만 바꾸지 않는다');

  const fixVite = hub.edit('node_modules/vite/bin/vite.js', () => "console.error('화면을 만들지 못함'); process.exit(3);");
  assert.match((await restart()).output, /화면을 만들지 못함\s+빌드 가 종료 코드 3/);
  fixVite();
  const fixScript = hub.edit('scripts/restart.js', (text) => `throw new Error('못 열림');\n${text}`);
  assert.match((await restart()).output, /서버를 다시 켜는 스크립트가 종료 코드 1/);
  fixScript();
  await sleep(500);
  assert.equal((await health()).pid, first.pid, '한 번도 꺼지지 않았다');

  hub.edit('package.json', (text) => text.replace(/"version": "[^"]+"/, '"version": "9.9.9"'));
  assert.equal((await restart()).state, 'restarting');
  const next = await until(async () => { const now = await health(); return now && now.pid !== first.pid ? now : null; }, '새 서버', SLOW);
  assert.equal(next.version, '9.9.9', '고친 코드가 적용된다');
});
