// 담당의 프로필과 기억 파일(8장). data/agents/<프로젝트>/<담당>.md 가 원본이고, 사용자가 손으로 고쳐도 된다.
// 그래서 통째로 다시 쓰지 않고, 항목을 더하거나 뺄 때 그 줄만 바꾼다.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { replaceFile } from '../shared/replace.js';

export const RULES_LIMIT = 2000; // 깨울 때 넣는 규칙의 글자 수
export const SECTION = { rule: '지켜야 할 규칙', fact: '알아낸 사실' };
const KIND_OF = Object.fromEntries(Object.entries(SECTION).map(([kind, title]) => [title, kind]));

// '- 글' 한 줄과 그 아래 들여 쓴 줄이 항목 하나다. 마지막 (…) 줄은 근거: 파일: 심볼, 심볼; 파일
export function parseProfile(text) {
  const out = { area: '', paths: [], rule: [], fact: [] };
  let kind = null;
  let item = null;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const head = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    const field = !kind && /^(맡은 영역|경로)\s*:\s*(.*)$/.exec(line);
    const bullet = kind && /^[-*]\s+(.+?)\s*$/.exec(line);
    const more = item && /^\s+(\S.*?)\s*$/.exec(line);
    if (head) { kind = KIND_OF[head[1]] ?? null; item = null; } else if (field) {
      if (field[1] === '맡은 영역') out.area = field[2].trim(); else out.paths = field[2].split(',').map((value) => value.trim()).filter(Boolean);
    } else if (bullet) { item = { text: bullet[1], where: [], from: index, to: index }; out[kind].push(item); } else if (more) {
      const where = /^\((.+)\)$/.exec(more[1]);
      if (where) item.where = where[1].split(';').map((value) => value.trim()).filter(Boolean); else item.text += ` ${more[1]}`;
      item.to = index;
    } else if (line.trim()) item = null;
  }
  return out;
}

const newLine = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
export const itemLines = ({ text, where }) => [`- ${text}`, ...(where.length ? [`  (${where.join('; ')})`] : [])];

export const addItem = (text, kind, item) => insert(text, kind, itemLines(item));
function insert(text, kind, added) {
  const lines = text.split(/\r?\n/);
  let head = lines.findIndex((line) => new RegExp(`^#{1,6}\\s+${SECTION[kind]}\\s*$`).test(line));
  if (head < 0) { while (lines.length && !lines.at(-1).trim()) lines.pop(); lines.push('', `## ${SECTION[kind]}`); head = lines.length - 1; }
  let end = lines.findIndex((line, index) => index > head && /^#{1,6}\s/.test(line));
  if (end < 0) end = lines.length;
  let at = end;
  while (at > head + 1 && !lines[at - 1].trim()) at -= 1;
  lines.splice(at, end - at, ...added, '');
  return lines.join(newLine(text));
}

export function removeItem(text, kind, wanted) {
  const found = parseProfile(text)[kind].find((item) => item.text === wanted);
  if (!found) return text;
  const lines = text.split(/\r?\n/);
  lines.splice(found.from, found.to - found.from + 1);
  return lines.join(newLine(text));
}

// ── 담당끼리 옮기기 ── 번호는 종류·글·근거에서 나온다. 어느 담당의 파일에 있든 같은 기억이면 같고, 내용이 바뀌면 달라진다.
// 두 줄로 이어 쓴 것도 글자 그대로 옮기려고 파일의 줄(raw)을 함께 든다
export const idOf = ({ kind, text, where }) => createHash('sha256').update(JSON.stringify([kind, text, where])).digest('hex').slice(0, 8);
export function itemsOf(text) {
  const lines = text.split(/\r?\n/);
  const parsed = parseProfile(text);
  return Object.keys(SECTION).flatMap((kind) => parsed[kind].map((item) => ({
    ...item, kind, id: idOf({ ...item, kind }), raw: lines.slice(item.from, item.to + 1),
  })));
}
// 이미 있는 기억은 겹쳐 적지 않는다
export const putItems = (text, items) => items.reduce((out, item) => (itemsOf(out).some(({ id }) => id === item.id) ? out : insert(out, item.kind, item.raw)), text);
// 줄바꿈까지 줄에 붙여 나눈다. 두 가지 줄바꿈이 섞인 파일도 남는 줄은 글자 하나 바뀌지 않는다
const wholeLines = (text) => text.split(/(?<=\n)/);
export function takeItems(text, ids) {
  const lines = wholeLines(text);
  for (const { from, to } of itemsOf(text).filter(({ id }) => ids.includes(id)).sort((a, b) => b.from - a.from)) lines.splice(from, to - from + 1);
  return lines.join('');
}
// 기억 하나의 글만 바꾼다. 자리와 글머리표와 근거 줄은 그대로다. 같은 기억이 두 번 적혀 있으면 앞의 것만 남긴다
export function replaceItem(text, id, next) {
  const lines = wholeLines(text);
  const [first, ...again] = itemsOf(text).filter((item) => item.id === id).sort((a, b) => a.from - b.from);
  for (const { from, to } of again.reverse()) lines.splice(from, to - from + 1);
  const [head, ...rest] = lines.slice(first.from, first.to + 1);
  const [, mark, end = ''] = /^([-*]\s+)[^\r\n]*(\r?\n)?$/.exec(head);
  lines.splice(first.from, first.to - first.from + 1, `${mark}${next}${end}`, ...rest.filter((line) => /^\s+\(.+\)\s*$/.test(line)));
  return lines.join('');
}

const NOTE = '> 손으로 고쳐도 됩니다. `- ` 로 시작하는 줄 하나가 기억 하나이고, 아래의 (파일: 이름) 이 근거입니다. 줄 번호는 쓰지 않습니다.';
export const blank = ({ title, area, paths }) => [`# ${title}`, '', `맡은 영역: ${area.replace(/\s+/g, ' ')}`, `경로: ${paths.join(', ')}`, '', NOTE, '', `## ${SECTION.rule}`, '', `## ${SECTION.fact}`, ''].join('\n');

// 파일 이름에 쓸 수 없는 글자를 뺀다
export const safeName = (name) => String(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80) || '이름 없음';

// 쓰다 만 것을 적어 두는 파일. 프로젝트 폴더가 이 이름을 쓰면 아무것도 적지 못하므로 newFile 과 renameProfiles 가 비켜 간다
export const JOURNAL = '.pending.json';
export class Profiles {
  #cache = new Map();
  settled = false; // 쓰다 만 것이 남았는지 아직 보지 않았다(memory.js 의 settleProfiles)
  constructor(dir) { this.dir = dir; }
  full(file) { return path.join(this.dir, file); }
  exists(file) { return fs.existsSync(this.full(file)); }

  // 바뀌지 않았으면 앞에 읽은 것을 쓴다. 없으면 null
  read(file) {
    const stat = fs.statSync(this.full(file), { throwIfNoEntry: false });
    if (!stat) return null;
    const stamp = `${stat.mtimeMs}/${stat.size}`;
    const saved = this.#cache.get(file);
    if (saved?.stamp === stamp) return saved.text;
    const text = fs.readFileSync(this.full(file), 'utf8').replace(/^\uFEFF/, '');
    this.#cache.set(file, { stamp, text });
    return text;
  }

  write(file, text) {
    const full = this.full(file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(`${full}.tmp`, text, { flush: file === JOURNAL }); // 되돌릴 기록은 PC 가 갑자기 꺼져도 비지 않게 디스크까지 내려 쓴다
    replaceFile(`${full}.tmp`, full);
    this.#cache.delete(file);
  }

  remove(file) { fs.rmSync(this.full(file), { force: true }); this.#cache.delete(file); }

  // 여러 파일을 한 덩어리로 바꾼다. 앞뒤 내용을 먼저 적어 두어, 도중에 실패하거나 서버가 꺼져도 undo 가 모두 되돌린다
  writeAll(changes, token) {
    this.write(JOURNAL, JSON.stringify({ token, files: changes.map(({ file, text }) => ({ file, before: this.read(file), after: text })) }));
    for (const { file, text } of changes) this.write(file, text);
  }
  // 잠겨서 못 읽으면 그대로 던진다. 다음에 다시 읽는다. 읽었는데 깨진 것은 다시 읽어도 같으므로, 되돌릴 내용이 남았을 수 있어 지우지 않고 다른 이름으로 치워 둔다
  journal() {
    const text = this.read(JOURNAL);
    if (text === null) return null;
    try { return JSON.parse(text); } catch {
      let aside;
      for (let n = 1; !aside || this.exists(aside); n += 1) aside = `.pending.broken-${n}.json`;
      fs.renameSync(this.full(JOURNAL), this.full(aside));
      this.#cache.delete(JOURNAL);
      console.error(`담당 파일을 되돌릴 기록이 깨져 있어 ${this.full(aside)} 로 옮겨 두었습니다. 빠진 기억이 있으면 이 파일을 열어 보세요`);
      return null;
    }
  }
  forget() { this.remove(JOURNAL); }
  undo() {
    const { files = [], move } = this.journal() ?? {};
    if (move && !this.exists(move.from) && this.exists(move.to) && !this.renameFolder(move.to, move.from)) throw new Error(`담당 폴더를 ${move.from} 로 되돌리지 못함`);
    for (const { file, before, after } of files.reverse()) {
      const now = this.read(file);
      if (now === before) continue;
      if (now === null || now === after) { if (before === null) this.remove(file); else this.write(file, before); } else if (before !== null) this.write(file, putItems(now, itemsOf(before))); // 그사이 손으로 고친 파일은 빠진 기억만 되살린다
    }
    this.forget();
  }

  // 옮기기 전에 적어 두어, DB 에 저장하기 전에 꺼져도 undo 가 폴더를 제자리로 돌린다
  moveFolder(from, to, token) {
    this.write(JOURNAL, JSON.stringify({ token, move: { from, to } }));
    return this.renameFolder(from, to);
  }

  // 프로젝트 이름이 바뀌면 폴더도 따라간다. 열어 둔 파일이 있어 못 옮기면 false
  renameFolder(from, to) {
    if (!fs.existsSync(this.full(from))) return true;
    try { fs.renameSync(this.full(from), this.full(to)); this.#cache.clear(); return true; } catch { return false; }
  }
}
