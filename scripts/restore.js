// 백업으로 복구한다. DB(대화·프로젝트·설정)와 담당 파일(기억)을 함께 바꾸고, 바꾸기 전의 자료도 남긴다. 허브를 끄고 쓴다.
//   node scripts/restore.js                 백업 목록
//   node scripts/restore.js --latest        가장 새 백업으로 복구
//   node scripts/restore.js <이름>           목록의 이름이나 백업 폴더의 경로로 복구
//   node scripts/restore.js --undo          방금 한 복구를 되돌린다
import fs from 'node:fs';
import path from 'node:path';
import { base, data, health, how } from './launch.js';
import { listBackups, readState, rootOf } from '../server/store/places.js';
import { RestoreError, restore } from '../server/store/restore.js';

const KIND = { daily: '매일', db: '구조 바꾸기 전', update: '업데이트 전', before: '복구하기 전' };
const COMMAND = `node "${path.join(base, 'scripts', 'restore.js')}"`;
const time = (at) => new Date(at).toLocaleString('ko-KR');
const size = (bytes) => (bytes < 1024 ** 2 ? `${Math.ceil(bytes / 1024)}KB` : `${(bytes / 1024 ** 2).toFixed(1)}MB`);

async function main([option]) {
  // 허브가 띄운 AI 가 사용자의 자료를 되돌리지 못하게 한다
  if (process.env.HUB_RUN_DIR) throw new RestoreError('복구는 사용자가 직접 합니다');
  const { folder } = readState(data);
  const list = await listBackups(data, folder);
  if (!option || option === '--list') {
    const away = folder && !fs.existsSync(folder) ? `백업할 곳으로 고른 폴더에 닿지 않아 그 안의 백업은 보이지 않습니다: ${folder}\n\n` : '';
    if (!list.length) return `${away}백업이 없습니다. 찾은 곳: ${rootOf(data, folder)}`;
    return `${away}${list.map((item) => `${item.name} · ${time(item.at)} · ${KIND[item.kind]} · ${size(item.bytes)}`).join('\n')}\n\n허브를 끄고(${how.stop}) 실행하세요\n고른 백업으로 복구  ${COMMAND} 이름\n가장 새 백업으로 복구  ${COMMAND} --latest\n방금 한 복구 되돌리기  ${COMMAND} --undo`;
  }
  if (option.startsWith('-') && !['--latest', '--undo'].includes(option)) throw new RestoreError('쓸 수 있는 것: --list, --latest, <백업 이름이나 폴더>, --undo');
  const undo = option === '--undo';
  const picked = list.find((item) => (undo ? item.kind === 'before' : option === '--latest' ? item.kind !== 'before' : item.name === option));
  if (!picked && undo) throw new RestoreError('되돌릴 복구가 없습니다');
  if (!picked && option === '--latest') throw new RestoreError('백업이 없습니다');
  if (!picked && !fs.existsSync(path.join(option, 'hub.db'))) throw new RestoreError(`그런 백업이 없습니다: ${option}\n목록은 ${COMMAND} 로 봅니다`);
  if (await health()) throw new RestoreError(`허브가 켜져 있습니다. ${how.stop} 으로 끄고 다시 실행해 주세요`);
  const from = picked?.folder ?? path.resolve(option);
  const before = restore({ data, from, exact: picked?.kind === 'before' });
  return `${undo ? '복구를 되돌렸습니다' : `복구했습니다: ${path.basename(from)}`}. ${how.start} 으로 켜세요\n바꾸기 전의 자료: ${before}\n되돌리려면 허브를 끄고 실행하세요: ${COMMAND} --undo\n\n`
    + '그때 돌던 일이 있었으면 켠 뒤 저절로 이어집니다. 원하지 않으면 켜자마자 멈추세요\n그 뒤에 해제한 휴대폰이 다시 등록된 것으로 돌아왔을 수 있으니, 설정의 등록한 기기를 확인하세요';
}

try { console.log(await main(process.argv.slice(2))); } catch (error) {
  if (!(error instanceof RestoreError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
