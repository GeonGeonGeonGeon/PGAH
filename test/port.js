// 시험 서버의 포트 고르기와, 그 포트에서 답하는 것이 자기 서버인지 가리기. 시험 여럿이 한꺼번에 돌아도 겹치지 않는다.
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const HOST = '127.0.0.1';
// 윈도우가 나가는 연결에 저절로 나눠 주는 49152 이상은 피한다. 서버를 껐다 켜는 사이에 빼앗길 수 있다
const anyPort = () => 20_000 + randomInt(10_000) * 2;
const listen = (port) => new Promise((resolve) => {
  const server = net.createServer((socket) => socket.destroy());
  server.once('error', () => resolve(null));
  server.listen(port, HOST, () => resolve(server));
});

// 비어 있는 짝수 포트. 바로 위 홀수 포트를 이 프로세스가 끝날 때까지 열어 두어 다른 시험이 같은 것을 고르지 못하게 한다.
// 시험이 강제로 끝나도 윈도우가 닫아 주므로 치울 것이 없다. pick 은 이 도구의 시험만 준다
export async function freePort(pick = anyPort) {
  for (let turn = 0; turn < 200; turn += 1) {
    const port = pick();
    const mark = await listen(port + 1);
    if (!mark) continue;
    const tried = await listen(port);
    if (tried) {
      await new Promise((resolve) => { tried.close(resolve); });
      mark.unref();
      return port;
    }
    mark.close();
  }
  throw new Error('빈 포트를 찾지 못했습니다');
}

// 이 데이터 폴더로 켠 서버면 /health 의 답, 꺼져 있거나 남의 서버면 null.
// 서버는 첫 화면을 줄 때 자기 데이터 폴더의 열쇠를 쿠키로 심으므로, 열쇠를 보내지 않고도 가릴 수 있다
export async function ownHealth(url, data) {
  try {
    const key = fs.readFileSync(path.join(data, 'ui-key'), 'utf8').trim();
    const page = await fetch(url);
    await page.text();
    if (!page.headers.get('set-cookie')?.startsWith(`hub-key=${key};`)) return null;
    return await (await fetch(`${url}/health`)).json();
  } catch { return null; }
}
