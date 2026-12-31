// md 문서 속 그림을 내주는 통로(/api/md/image). 진짜 HTTP 로 부르고 진짜 파일로 본다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../server/api/http.js';
import { uiRoutes } from '../server/api/ui.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
const KEY = 'k'.repeat(20);

// 앱(1번)과 옆(2번)은 등록한 프로젝트, 밖은 등록하지 않은 폴더다
async function lab(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 그림 시험 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const put = (name, data) => { const file = path.join(base, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };
  const root = path.join(base, '앱');
  put('앱/img/화면 1.png', PNG); put('앱/docs/a.md', '# 글'); put('옆/b.png', PNG); put('밖/c.png', PNG);
  const hub = { now: Date.now, store: { all: () => [{ id: 1, name: '앱', path: root }, { id: 2, name: '옆', path: path.join(base, '옆') }] } };
  const logs = [];
  // 서버는 제 포트가 적힌 Host 만 받는다. 빈 포트를 미리 고르지 않으려고 Host 를 0 번으로 맞춘다
  const server = createServer({ port: 0, key: KEY, devices: { address: null }, page: () => {}, routes: uiRoutes(hub, null), log: (error) => logs.push(error) });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const open = (file, { project = 1, key = KEY } = {}) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: `/api/md/image?project=${project}&path=${encodeURIComponent(file)}`, headers: { host: '127.0.0.1:0', cookie: `hub-key=${key}` } }, resolve).on('error', reject);
  });
  const get = async (file, options) => {
    const response = await open(file, options);
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    return { status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) };
  };
  const refused = async (file, why, options) => {
    const { status, headers, body } = await get(file, options);
    assert.equal(status, 400, file);
    assert.match(headers['content-type'], /^application\/json/);
    assert.match(JSON.parse(body).error, why, file);
  };
  return { base, root, put, open, get, refused, logs };
}

test('프로젝트 안의 그림을 맞는 형식으로 그대로 내준다', async (t) => {
  const { root, put, get } = await lab(t);
  for (const [name, mime] of [['a.png', 'image/png'], ['a.jpg', 'image/jpeg'], ['a.jpeg', 'image/jpeg'], ['a.gif', 'image/gif'], ['a.webp', 'image/webp'], ['a.svg', 'image/svg+xml'], ['b.PNG', 'image/png']]) {
    put(`앱/img/${name}`, `내용 ${name}`);
    const { status, headers, body } = await get(`img/${name}`);
    assert.deepEqual([status, headers['content-type'], body.toString()], [200, mime, `내용 ${name}`]);
  }
  const full = path.join(root, 'img', '화면 1.png');
  const ways = ['docs/../img/화면 1.png', './img/화면 1.png', full, ...(process.platform === 'win32' ? ['docs\\..\\img\\화면 1.png'] : [])];
  for (const file of ways) assert.deepEqual((await get(file)).body, PNG, file);
  assert.equal((await get(full, { project: 0 })).status, 200, '절대 경로는 md 처럼 어느 프로젝트 것인지 찾는다');
});

test('svg 를 주소로 바로 열어도 스크립트가 돌지 않고, 원본을 고치면 새 그림이 나온다', async (t) => {
  const { put, get } = await lab(t);
  put('앱/그림.svg', SVG);
  const { headers, body } = await get('그림.svg');
  assert.equal(body.toString(), SVG);
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.match(headers['content-security-policy'], /default-src 'none'/);
  assert.match(headers['content-security-policy'], /(^|;)\s*sandbox\s*(;|$)/, 'allow-scripts 같은 예외가 없다');
  assert.equal(headers['cache-control'], 'no-store');
  put('앱/그림.svg', '<svg/>');
  assert.equal((await get('그림.svg')).body.toString(), '<svg/>');
});

test('프로젝트 밖의 그림과 인터넷 주소는 까닭을 주고 거절한다', async (t) => {
  const { base, root, refused, get } = await lab(t);
  const outside = /등록한 프로젝트 폴더 안의 그림만/;
  await refused('../밖/c.png', outside);
  await refused('docs/../../밖/c.png', outside);
  await refused('../옆/b.png', outside);
  await refused(path.join(base, '밖', 'c.png'), outside);
  await refused('img/화면 1.png', outside, { project: 99 });
  await refused('https://example.com/a.png', /인터넷 주소의 그림은/);
  await refused('//example.com/a.png', outside);
  // 프로젝트 안의 링크가 밖을 가리켜도 열지 않는다
  fs.symlinkSync(path.join(base, '밖'), path.join(root, '바깥'), 'junction');
  await refused('바깥/c.png', outside);
  await refused(path.join(root, '바깥', 'c.png'), outside);
  assert.equal((await get('img/화면 1.png', { key: 'x' })).status, 401, '열쇠 없이는 볼 수 없다');
});

test('그림이 아닌 것, 폴더, 없는 것, 너무 큰 것은 까닭을 주고 거절한다', async (t) => {
  const { root, put, get, refused, logs } = await lab(t);
  put('앱/비밀.txt', '비밀');
  await refused('비밀.txt', /그림 파일만 볼 수 있습니다/);
  await refused('docs/a.md', /그림 파일만/);
  await refused('', /그림 파일만/);
  await refused('img/없음.png', /파일이 없습니다: img\/없음\.png/);
  fs.mkdirSync(path.join(root, '폴더.png'));
  await refused('폴더.png', /폴더입니다/);
  const big = put('앱/큰.png', '');
  fs.truncateSync(big, 20 * 1024 * 1024 + 1);
  await refused('큰.png', /너무 큰 그림입니다\(20MB 까지\)/);
  fs.truncateSync(big, 20 * 1024 * 1024);
  assert.equal((await get('큰.png')).status, 200, '한도까지는 내준다');
  assert.deepEqual(logs, []);
});

test('이름만 그림인 링크로 그림이 아닌 파일을 읽지 못한다', async (t) => {
  const { root, put, refused } = await lab(t);
  const secret = put('앱/비밀.txt', '비밀');
  try { fs.symlinkSync(secret, path.join(root, '속임.png'), 'file'); } catch (error) {
    if (error.code !== 'EPERM') throw error;
    t.skip('이 PC 는 파일 링크를 만들 권한이 없다');
    return;
  }
  await refused('속임.png', /그림 파일만/);
});

test('받다가 끊어도 파일을 쥐고 있지 않는다', async (t) => {
  const { put, open, get, logs } = await lab(t);
  const file = put('앱/큰.png', Buffer.alloc(20 * 1024 * 1024));
  const next = put('앱/새것', PNG);
  const response = await open('큰.png');
  await new Promise((resolve) => { response.once('data', () => { response.destroy(); resolve(); }); });
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  fs.renameSync(next, file); // 윈도우에서는 쥐고 있으면 EPERM 이 난다
  assert.deepEqual((await get('큰.png')).body, PNG);
  assert.deepEqual(logs, []);
});
