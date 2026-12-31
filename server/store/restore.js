// 백업으로 복구하기. 허브가 꺼져 있을 때만 한다(scripts/restore.js).
// 새 자료를 data/backups/.restoring 에 다 만들어 확인한 뒤, 지금 자료를 <시각>-before 로 옮기고 새것을 그 자리에 옮긴다. 지금 자료는 지우지 않으므로 복구를 되돌릴 수 있다.
// 옮길 것을 restore.json 에 먼저 적는다. 도중에 실패하거나 꺼지면 거꾸로 옮겨 원래대로 돌린다. 허브도 켜질 때 이것부터 본다(api/main.js).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { freshName, move, readName } from './backup.js';
import { flush, isSound } from './daily.js';
import { MIGRATIONS } from './schema.js';

const KEEP_BEFORE = 3;
const DB = ['hub.db', 'hub.db-wal', 'hub.db-shm'];
const NUMBERED = ['runs', 'outputs'];
const ALIVE_MS = 20_000; // 중계가 5초마다 alive 를 적는다(runner/relay.js)
const LONGEST_MS = 30 * 60_000; // 이보다 오래된 기록의 프로세스 번호는 다른 프로그램의 것일 수 있다
export class RestoreError extends Error {}

const namesIn = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
const remove = (place) => fs.rmSync(place, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const placesOf = (data) => { const root = path.join(data, 'backups'); return { root, journal: path.join(root, 'restore.json'), staged: path.join(root, '.restoring') }; };
function note(file, value) {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value), { flush: true });
  move(`${file}.tmp`, file);
}

// 끝나지 않은 복구를 원래대로 돌린다. 돌린 것이 있으면 true. 옮겼는지는 파일이 어디 있는지로 알므로, 여기서 또 꺼져도 다시 하면 된다
export function settleRestore(data) {
  const { journal, staged } = placesOf(data);
  const stat = fs.statSync(journal, { throwIfNoEntry: false });
  if (!stat) return false;
  let job;
  try { job = JSON.parse(fs.readFileSync(journal, 'utf8')); } catch (error) { throw new RestoreError(`끝나지 않은 복구의 기록을 읽지 못했습니다. 자료를 잃지 않게 멈췄습니다: ${journal}\n까닭: ${error.message}`); }
  if (job.pid !== process.pid && isAlive(job.pid) && Date.now() - stat.mtimeMs < LONGEST_MS) throw new RestoreError('백업으로 복구하는 중입니다. 끝난 뒤에 다시 해 주세요');
  try {
    for (const { from, to, old } of job.moves.toReversed()) {
      if (!fs.existsSync(to)) continue;
      if (!fs.existsSync(from)) move(to, from);
      else if (old) throw new Error(`${from} 에 다른 자료가 생겨 덮어쓰지 않았습니다`);
    }
  } catch (error) { throw new RestoreError(`복구하기 전의 자료로 다 돌려놓지 못했습니다. 다시 실행하면 이어서 돌려놓습니다. 남은 원래 자료는 ${job.before} 에 있습니다\n까닭: ${error.message}`); }
  remove(staged);
  remove(job.before); // 모두 돌려놓아 빈 폴더만 남았다
  remove(journal);
  return job.moves.length > 0;
}

// 다른 프로그램이 DB 를 열고 있으면 멈춘다. 되면 WAL 에만 있던 것까지 hub.db 하나에 담긴다. 깨진 DB 는 있는 그대로 옮긴다
function closeDb(file) {
  if (!fs.existsSync(file)) return;
  let db;
  try {
    db = new DatabaseSync(file, { timeout: 1000 });
    db.exec('PRAGMA journal_mode = DELETE');
  } catch (error) {
    if ([5, 6].includes(error.errcode)) throw new RestoreError('다른 프로그램이 허브의 자료를 쓰고 있습니다. 허브를 끄고 잠시 뒤 다시 해 주세요');
  } finally { db?.close(); }
}

// 허브를 꺼도 돌던 AI 는 끝까지 돈다. 그 결과가 복구한 자료에 섞이지 않게 한다
function refuseBusy(data) {
  if (fs.existsSync(path.join(data, 'update', 'running.json'))) throw new RestoreError('업데이트가 끝나지 않았습니다. 허브를 켜서 마무리한 뒤 끄고 다시 해 주세요');
  for (const kind of ['runs', 'helper']) {
    for (const name of namesIn(path.join(data, kind))) {
      const at = (file) => path.join(data, kind, name, file);
      const beat = fs.statSync(at('alive'), { throwIfNoEntry: false })?.mtimeMs ?? 0;
      if (Date.now() - beat < ALIVE_MS && !fs.existsSync(at('exit.json'))) throw new RestoreError('아직 AI 가 일하고 있습니다. 끝나기를 기다리거나, 허브를 켜서 멈춘 뒤 끄고 다시 해 주세요');
    }
  }
}

// 새 자료를 만들고, 그 DB 의 마지막 실행과 배정 번호를 돌려준다. exact 면 복구를 되돌리는 것이라 따지지 않고 있던 그대로 놓는다
function stage(from, staged, exact) {
  remove(staged);
  fs.mkdirSync(staged, { recursive: true });
  for (const name of namesIn(from)) if ([...DB, ...NUMBERED, 'agents', 'helper'].includes(name)) fs.cpSync(path.join(from, name), path.join(staged, name), { recursive: true });
  const file = path.join(staged, 'hub.db');
  flush(file);
  const tails = DB.slice(1).filter((name) => !fs.existsSync(path.join(staged, name)));
  const last = { runs: Infinity, outputs: Infinity };
  if (!exact && !isSound(file)) throw new RestoreError('이 백업은 깨져 있어 쓸 수 없습니다. 다른 백업을 골라 주세요');
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const max = (column, table) => db.prepare(`SELECT max(${column}) AS value FROM ${table}`).get().value ?? 0;
    const version = max('version', 'schema_version');
    if (!exact && version > MIGRATIONS.length) throw new RestoreError(`이 백업은 지금 코드보다 새 버전에서 만들었습니다(자료 구조 ${version}, 코드 ${MIGRATIONS.length}). 허브를 새 버전으로 올린 뒤 다시 해 주세요`);
    Object.assign(last, { runs: max('id', 'runs'), outputs: max('id', 'assignments') });
  } catch (error) {
    if (error instanceof RestoreError) throw error;
    if (!exact) throw new RestoreError(`허브의 백업이 아닙니다: ${from}`);
  } finally { db?.close(); }
  for (const name of tails) remove(path.join(staged, name)); // 열어 보느라 생긴 것
  return last;
}

// from 은 백업 폴더. 복구하기 전 자료를 둔 폴더를 돌려준다. rename 은 시험이 도중 실패를 만들 때만 준다
export function restore({ data, from, exact = false, rename = fs.renameSync }) {
  settleRestore(data);
  refuseBusy(data);
  if (!fs.existsSync(path.join(from, 'hub.db'))) throw new RestoreError(`백업을 찾을 수 없습니다: ${from}`);
  const { root, journal, staged } = placesOf(data);
  fs.mkdirSync(root, { recursive: true });
  const before = path.join(root, freshName(root, 'before'));
  const job = { pid: process.pid, before, moves: [] };
  note(journal, job); // 이 기록이 있는 동안에는 허브가 켜지지 않는다
  try {
    const last = stage(from, staged, exact);
    closeDb(path.join(data, 'hub.db'));
    const out = [...DB, 'agents', 'helper'].filter((name) => fs.existsSync(path.join(data, name)));
    const into = namesIn(staged).filter((name) => !NUMBERED.includes(name));
    // 백업한 뒤에 생긴 실행과 배정의 폴더. 두면 복구한 뒤에 같은 번호를 다시 쓰는 일이 앞의 결과를 제 것으로 읽는다
    for (const kind of NUMBERED) {
      const back = namesIn(path.join(staged, kind));
      out.push(...namesIn(path.join(data, kind)).filter((name) => Number(name) > last[kind] || back.includes(name)).map((name) => path.join(kind, name)));
      into.push(...back.map((name) => path.join(kind, name)));
    }
    job.moves = [...out.map((name) => ({ from: path.join(data, name), to: path.join(before, name), old: true })), ...into.map((name) => ({ from: path.join(staged, name), to: path.join(data, name) }))];
    note(journal, job);
    for (const item of job.moves) move(item.from, item.to, rename);
  } catch (error) {
    settleRestore(data);
    if (error instanceof RestoreError) throw error;
    throw new RestoreError(`복구하지 못했습니다. 자료는 복구하기 전 그대로입니다\n까닭: ${error.message}`);
  }
  remove(journal); // 여기서 복구가 끝난다
  try {
    remove(staged);
    for (const item of namesIn(root).map(readName).filter((found) => found?.kind === 'before').sort((a, b) => a.at - b.at).slice(0, -KEEP_BEFORE)) remove(path.join(root, item.name));
  } catch { /* 치우지 못해도 복구는 끝났다 */ }
  return before;
}
