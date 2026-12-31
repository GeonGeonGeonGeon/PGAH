// 자료의 사본. DB 구조가 바뀌기 직전에 data/backups/ 에 남기고(db.js), 새 코드가 켜지는지 볼 때도 쓴다(scripts/check.js).
// 태그 업데이트의 백업은 scripts/update.js 가 따로 만든다. 이름이 v 로 이어지면 그쪽, db 로 이어지면 여기서 만든 것이고 함께 센다.
// 하루 한 번의 백업(daily)은 daily.js 가, 복구하기 전의 자료(before)는 restore.js 가 만들고 저마다 따로 센다. 그래서 서로 밀어내지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const NAME = /^\d{8}-\d{6}-(v|db)/;
const KEEP = 5;
const UNUSED = '구조가 바뀌지 않았습니다.txt';
const KINDS = { v: 'update', db: 'db', daily: 'daily', before: 'before' };
const BUSY = ['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'];

const stampOf = (at) => new Date(at).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
// 백업 폴더의 이름에서 { name, at, kind }. 백업이 아니면 null
export function readName(name) {
  const [, year, month, day, hour, minute, second, kind] = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-(v|db|daily|before)/.exec(name) ?? [];
  return year ? { name, at: Date.UTC(year, month - 1, day, hour, minute, second), kind: KINDS[kind] } : null;
}
// 아직 없는 이름. 같은 초에 만든 것이 있으면 그 뒤의 초로 적는다
export function freshName(root, kind, at = Date.now()) {
  for (let time = at; ; time += 1000) { const name = `${stampOf(time)}-${kind}`; if (!fs.existsSync(path.join(root, name))) return name; }
}
// 백신이나 다른 프로그램이 잠깐 쥐고 있으면 조금 기다리며 다시 옮긴다. 그동안 멈추므로 서버의 일에는 쓰지 않는다
export function move(from, to, rename = fs.renameSync) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  for (let turn = 1; ; turn += 1) {
    try { rename(from, to); return; } catch (error) { if (!BUSY.includes(error.code) || turn >= 15) throw error; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); }
  }
}

const folderOf = (file) => path.join(path.dirname(file), 'backups');
// 오래된 것부터
export const backups = (file) => { try { return fs.readdirSync(folderOf(file)).filter((name) => NAME.test(name)).sort().map((name) => path.join(folderOf(file), name)); } catch { return []; } };
// 치우지 못해도 자료는 온전하다. 다음 백업 때 다시 치운다
const remove = (folder) => { try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 남는다 */ } };

// 켜져 있는 서버의 DB 도 온전하게 베낀다. 파일만 베끼면 아직 WAL 에만 있는 것이 빠진다. 읽기로만 열어 원본은 바꾸지 않는다
export function copyDb(from, to) {
  const db = new DatabaseSync(from, { readOnly: true, timeout: 5000 });
  try { db.prepare('VACUUM INTO ?').run(to); } finally { db.close(); }
}

// 구조 번호 version 인 DB 와 담당 파일을 남기고 그 폴더를 돌려준다
export function backUp(file, version) {
  const folder = path.join(folderOf(file), `${stampOf(Date.now())}-db${version}`);
  const agents = path.join(path.dirname(file), 'agents');
  try {
    remove(folder);
    fs.mkdirSync(folder, { recursive: true });
    copyDb(file, path.join(folder, 'hub.db'));
    if (fs.existsSync(agents)) fs.cpSync(agents, path.join(folder, 'agents'), { recursive: true });
  } catch (error) {
    remove(folder);
    throw new Error(`백업을 남기지 못해 자료 구조를 바꾸지 않았습니다. 자료는 그대로입니다\n백업할 곳: ${folder}\n까닭: ${error.message}`);
  }
  // 켜지지 않는 코드로 되풀이해 켜도 쌓이지 않게, 앞에서 실패했을 때의 것은 새것으로 갈음한다
  for (const old of backups(file)) if (fs.existsSync(path.join(old, UNUSED))) remove(old);
  return folder;
}

// 구조를 바꾸지 못했으면 표시만 하고, 바꿨으면 최근 것만 남긴다. 그래서 실패가 되풀이돼도 앞의 백업을 밀어내지 않는다
export function settleBackup(file, folder, changed) {
  if (changed) backups(file).slice(0, -KEEP).forEach(remove);
  else try { fs.writeFileSync(path.join(folder, UNUSED), '자료 구조를 바꾸지 못해 data/hub.db 는 이 백업을 만들 때 그대로입니다. 다음 백업이 이것을 갈음합니다.\n'); } catch { /* 표시가 없으면 치우지 않을 뿐이다 */ }
}
