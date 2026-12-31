// 하루 한 번의 백업 하나를 만든다: node daily.js <데이터 폴더> <백업할 곳>. 서버가 따로 띄운다(api/backups.js).
// DB 가 크면 베끼는 데 오래 걸린다. 서버 안에서 하면 그동안 화면과 일이 멈추므로 다른 프로세스에서 한다.
// 다 만들어 온전한지 본 뒤에야 제 이름을 붙인다. 그래서 도중에 꺼지거나 실패해도 앞의 백업은 그대로고, 만들다 만 것이 백업으로 보이지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { copyDb, freshName, move, readName } from './backup.js';

export const KEEP_DAILY = 7;
const PART = /^\..*\.part$/;
const TURNS = 5;

// 사용자에게 보일 까닭
export function reasonOf(error, folder) {
  if (error.code === 'ENOENT') return `백업할 폴더가 없거나 드라이브가 빠져 있습니다: ${folder}`;
  if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) return `백업할 폴더에 쓸 수 없습니다. 권한이나 쓰기 금지를 확인해 주세요: ${folder}`;
  if (error.code === 'ENOSPC' || error.errcode === 13) return `백업할 곳에 빈 자리가 모자랍니다: ${folder}`;
  return `${error.message} (${folder})`;
}

const remove = (place) => fs.rmSync(place, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((item) => item.isFile() && !item.name.endsWith('.tmp')).map((item) => path.join(item.parentPath, item.name)) : []);
const looks = (dir) => filesIn(dir).map((file) => { const { size, mtimeMs } = fs.statSync(file); return `${file} ${size} ${mtimeMs}`; }).sort().join('\n');

// DB 와 담당 파일이 같은 때의 것이 되게, 베끼는 동안 담당 파일이 바뀌었으면 처음부터 다시 한다
function copyBoth(data, to) {
  const agents = path.join(data, 'agents');
  for (let turn = 1; ; turn += 1) {
    remove(to);
    fs.mkdirSync(to);
    let same = false;
    try {
      const before = looks(agents);
      if (fs.existsSync(agents)) fs.cpSync(agents, path.join(to, 'agents'), { recursive: true, filter: (file) => !file.endsWith('.tmp') });
      copyDb(path.join(data, 'hub.db'), path.join(to, 'hub.db'));
      same = looks(agents) === before;
    } catch (error) { if (error.code !== 'ENOENT' || !fs.existsSync(to)) throw error; } // 막 바뀌던 담당 파일이 사라졌다
    if (same) return;
    if (turn >= TURNS) throw new Error('담당 파일이 계속 바뀌어 백업하지 못했습니다');
  }
}

// SQLite 는 베낀 파일을 디스크까지 내려 쓰지 않는다. 드라이브를 바로 빼거나 PC 가 꺼져도 남게 한다
export function flush(file) { const fd = fs.openSync(file, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
export function isSound(file) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    return db.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok';
  } catch { return false; } finally { db?.close(); }
}

// 만든 백업의 { name, at, bytes }
export function backUpDaily(data, root, now = Date.now()) {
  // 고른 폴더가 없으면 만들지 않고 실패한다. 드라이브가 빠진 것이다
  try { fs.mkdirSync(root); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  for (const name of fs.readdirSync(root)) if (PART.test(name)) remove(path.join(root, name));
  const name = freshName(root, 'daily', now);
  const part = path.join(root, `.${name}.part`);
  try {
    copyBoth(data, part);
    flush(path.join(part, 'hub.db'));
    if (!isSound(path.join(part, 'hub.db'))) throw new Error('베낀 자료가 온전하지 않아 버렸습니다');
    move(part, path.join(root, name));
  } catch (error) {
    try { remove(part); } catch { /* 다음 백업이 치운다 */ }
    throw error;
  }
  const { at } = readName(name);
  // PC 시계가 앞서 있을 때 만든 것은 세지 않는다. 세면 방금 만든 것이 가장 오래된 것으로 보여 지워진다
  const old = fs.readdirSync(root).map(readName).filter((item) => item?.kind === 'daily' && item.at <= at).sort((a, b) => a.at - b.at).slice(0, -KEEP_DAILY);
  for (const item of old) try { remove(path.join(root, item.name)); } catch { /* 다음 백업이 치운다 */ }
  const bytes = [path.join(root, name, 'hub.db'), ...filesIn(path.join(root, name, 'agents'))].reduce((sum, file) => sum + fs.statSync(file).size, 0);
  return { name, at, bytes };
}

if (import.meta.main) {
  const [data, root] = process.argv.slice(2);
  // 순서(priority)를 낮추지 않는다. AI 여럿이 CPU 를 다 쓰는 동안에는 차례가 오지 않아 작은 백업도 끝나지 않는다
  try { console.log(JSON.stringify(backUpDaily(data, root))); } catch (error) { console.error(reasonOf(error, root)); process.exitCode = 1; }
}
