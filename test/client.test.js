// 훅과 도구 다리가 허브를 부르는 통로: 꺼져 있으면 기다리고, 살아서 계속 오류를 내면 그만둔다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { askHub } from '../server/runner/client.js';

async function serve(t, answer, port = 0) {
  const seen = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    seen.push(JSON.parse(body).callId);
    const [status, value] = answer(seen.length);
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  });
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { seen, port: server.address().port, url: `http://127.0.0.1:${server.address().port}`, down: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

describe('허브 부르기', { concurrency: true }, () => {
  test('같은 호출에 계속 오류가 나면 몇 번만 다시 보내고 까닭을 알린다', { timeout: 15_000 }, async (t) => {
    const { seen, url } = await serve(t, () => [500, { error: '오류' }]);
    await assert.rejects(askHub({ url, token: 'x' }, '/agent/tool', { callId: 'a' }), /오류가 나 처리하지 못했습니다\(500/);
    assert.deepEqual(seen, Array(5).fill('a'));
  });

  test('잠깐의 오류는 같은 호출 번호로 다시 보내 넘긴다', { timeout: 15_000 }, async (t) => {
    const { seen, url } = await serve(t, (count) => (count < 3 ? [500, {}] : [200, { text: '됨' }]));
    assert.deepEqual(await askHub({ url, token: 'x' }, '/agent/tool', { callId: 'b' }), { text: '됨' });
    assert.deepEqual(seen, ['b', 'b', 'b']);
  });

  test('꺼진 허브는 오류 횟수보다 오래 걸려도 돌아올 때까지 기다린다', { timeout: 20_000 }, async (t) => {
    const first = await serve(t, () => [200, {}]);
    await first.down();
    const asked = askHub({ url: first.url, token: 'x' }, '/agent/tool', { callId: 'c' });
    await new Promise((resolve) => { setTimeout(resolve, 7000); });
    const back = await serve(t, () => [200, { text: '돌아옴' }], first.port);
    assert.deepEqual(await asked, { text: '돌아옴' });
    assert.deepEqual(back.seen, ['c']);
  });

  test('거절한 요청은 다시 보내지 않는다', async (t) => {
    const { seen, url } = await serve(t, () => [401, {}]);
    await assert.rejects(askHub({ url, token: 'x' }, '/agent/tool', { callId: 'd' }), /거절함\(401\)/);
    assert.equal(seen.length, 1);
  });
});
