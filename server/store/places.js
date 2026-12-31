// 백업이 어디에 있는지. 서버(api/backups.js)와 복구 명령(scripts/restore.js)이 함께 쓴다.
// 고른 폴더와 마지막 결과는 DB 가 아니라 data/backups/settings.json 에 둔다. DB 가 깨져도 백업을 찾을 수 있고, 복구해도 앞의 것으로 돌아가지 않는다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { replaceFile } from '../shared/replace.js';
import { readName } from './backup.js';

export const defaultFolder = (data) => path.join(data, 'backups');
const stateFile = (data) => path.join(defaultFolder(data), 'settings.json');
// { folder: 고른 폴더(기본 자리면 ''), last: { at, bytes, root } | null, failed: { at, reason } | null }
export function readState(data) {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(stateFile(data), 'utf8')) ?? {}; } catch { /* 아직 없거나 깨졌으면 기본 자리다 */ }
  return { folder: '', last: null, failed: null, ...saved };
}
export function writeState(data, state) {
  fs.mkdirSync(defaultFolder(data), { recursive: true });
  fs.writeFileSync(`${stateFile(data)}.tmp`, JSON.stringify(state, null, 1));
  replaceFile(`${stateFile(data)}.tmp`, stateFile(data));
}

// 하루 한 번의 백업을 둘 곳. 고른 폴더에는 이 허브만의 폴더를 만든다. PC 여러 대가 한 드라이브를 써도 서로의 백업을 지우지 않는다
export function rootOf(data, folder) {
  if (!folder) return defaultFolder(data);
  const id = crypto.createHash('sha256').update(path.resolve(data).toLowerCase()).digest('hex').slice(0, 6);
  return path.join(folder, `PGAH-${os.hostname().replace(/[^\p{L}\p{N}_-]/gu, '_')}-${id}`);
}

async function sizeIn(place) {
  let sum = (await fs.promises.stat(path.join(place, 'hub.db'))).size;
  const files = await fs.promises.readdir(path.join(place, 'agents'), { recursive: true, withFileTypes: true }).catch(() => []);
  for (const item of files) if (item.isFile()) sum += (await fs.promises.stat(path.join(item.parentPath, item.name))).size;
  return sum;
}
// 백업의 [{ name, at, kind, folder, bytes }]. 새것부터. 빠진 드라이브나 네트워크 폴더는 답이 늦으므로, 기다리는 동안 서버가 멈추지 않게 비동기로 읽는다
export async function listBackups(data, folder) {
  const found = [];
  for (const root of new Set([rootOf(data, folder), defaultFolder(data)])) {
    const names = await fs.promises.readdir(root).catch(() => []);
    for (const item of names.map(readName)) {
      if (!item) continue;
      const place = path.join(root, item.name);
      const bytes = await sizeIn(place).catch(() => null); // hub.db 가 없으면 백업이 아니다
      if (bytes !== null) found.push({ ...item, folder: place, bytes });
    }
  }
  return found.sort((a, b) => b.at - a.at);
}
