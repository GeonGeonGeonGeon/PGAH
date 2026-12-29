// 밖에서 쓸 기기를 등록할 일회용 코드를 만든다. 서버에는 화면이 없으므로 첫 기기의 코드는 이것으로 만든다. 허브가 켜져 있어야 한다.
//   node scripts/pair.js https://이름.tailnet이름.ts.net      외부 접속을 켜고 코드를 만든다
//   node scripts/pair.js                                    코드만 새로 만든다
//   node scripts/pair.js --list | --remove <번호> | --off     등록한 기기 보기 · 해제 · 외부 접속 끄기
import fs from 'node:fs';
import path from 'node:path';
import { data, health, port, url } from './launch.js';

class Stop extends Error {}
const time = (at) => new Date(at).toLocaleString('ko-KR');

async function call(route, method = 'GET', body = undefined) {
  const key = fs.readFileSync(path.join(data, 'ui-key'), 'utf8').trim();
  const response = await fetch(`${url}/api${route}`, { method, headers: { 'content-type': 'application/json', 'x-hub-key': key }, body: body && JSON.stringify(body) });
  const value = await response.json();
  if (!response.ok) throw new Stop(value.error);
  return value;
}

async function main([option, id]) {
  // 허브가 띄운 AI 가 제 손으로 기기를 등록해 승인까지 하지 못하게 한다
  if (process.env.HUB_RUN_DIR) throw new Stop('기기 등록은 사용자가 직접 합니다');
  if (!await health()) throw new Stop('허브가 꺼져 있습니다. 먼저 켜 주세요');
  if (option === '--list') {
    const list = await call('/devices');
    return list.map((item) => `${item.id} · ${item.name} · 등록 ${time(item.createdAt)} · 마지막 접속 ${time(item.lastSeenAt)}`).join('\n') || '등록한 기기가 없습니다';
  }
  if (option === '--remove') {
    if (!/^\d+$/.test(id ?? '')) throw new Stop('해제할 기기의 번호를 적어 주세요. 번호는 --list 로 봅니다');
    await call(`/devices/${id}`, 'DELETE');
    return '기기를 해제했습니다';
  }
  if (option === '--off') {
    await call('/remote', 'POST', { address: '' });
    return '외부 접속을 껐습니다. 이제 이 컴퓨터 안에서만 열립니다';
  }
  if (option?.startsWith('-')) throw new Stop('쓸 수 있는 것: <바깥 주소>, --list, --remove <번호>, --off');
  if (option) await call('/remote', 'POST', { address: option });
  const { code, expiresAt } = await call('/devices/code', 'POST', {});
  const { address } = await call('/remote');
  return `${option ? `외부 접속을 켰습니다. Tailscale 이 아직 전달하지 않으면 이것도 실행하세요: tailscale serve --bg ${port}\n\n` : ''}새 기기에서 ${address} 를 열고 이 코드를 넣으세요\n\n    ${code}\n\n${time(expiresAt)} 까지 한 번만 쓸 수 있습니다`;
}

try { console.log(await main(process.argv.slice(2))); } catch (error) {
  if (!(error instanceof Stop)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
