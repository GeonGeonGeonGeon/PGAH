// 사본 방식에서 폴더와 git 을 다루는 일을 허브(core)에 묶어 준다: 사본 만들기와 지우기, 원본의 새 내용을 사본에 합치기, 원본에 넣을 것 뽑기.
// 원본에서는 읽기만 한다. 원본에 쓰는 것은 core/landing.js 하나다.
// 사본에 합치는 일은 할 것을 .git/pgah/sync 에 먼저 적고 한다. 도중에 꺼져도 다음에 settle 이 끝까지 하므로, 반만 합친 사본에서 AI 가 일하지 않는다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { mergeFiles } from '../shared/merge.js';
import { replaceFile } from '../shared/replace.js';
import * as workcopy from './workcopy.js';

const WIN = process.platform === 'win32';
const AT_ONCE = 16;
export const BESIDE = '.pgah-source'; // 겹친 파일 옆에 두는 원본 쪽 내용. AI 가 보고 맞춘 뒤 지운다
const MARKS = ['<<<<<<< 원본', '>>>>>>> 사본'];
const LINK_WHY = '링크를 서로 다르게 바꿈';

const isFile = (side) => !side || /^100/.test(side.mode);
const same = (a, b) => (a === null || b === null ? a === b : a.equals(b));
const low = (name) => (WIN ? name.toLowerCase() : name);
const isDir = (file) => Boolean(fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory());
const planOf = (copy) => path.join(copy.dir, '.git', 'pgah', 'sync');

async function each(list, work) {
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (next < list.length) await work(list[next++]); }));
}

// git 을 띄우지 않고 폴더의 파일을 읽는다. 그 사이 바뀌어 git 의 번호와 다르면 git 에서 꺼낸다
async function bytes(copy, root, name, side) {
  if (!side) return null;
  const data = isFile(side) ? await fs.promises.readFile(path.join(root, name)).catch(() => null) : null;
  const id = data && crypto.createHash(side.id.length === 64 ? 'sha256' : 'sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
  return id === side.id ? data : workcopy.read(copy, side.id);
}

// ── 사본에 쓰기 ── items: [{ name: 저장소 기준, data: Buffer|null, link, exec }]
async function putAll(copy, items) {
  const place = (name) => path.join(copy.dir, name);
  // 지우기가 먼저다. 파일이 있던 이름에 폴더가 생기거나, 이름의 대소문자만 바뀌기도 한다
  for (const { name } of items.filter((item) => item.data === null)) {
    if (!isDir(place(name))) await fs.promises.rm(place(name), { force: true });
    for (let up = path.posix.dirname(name); up !== '.'; up = path.posix.dirname(up)) { try { await fs.promises.rmdir(place(up)); } catch { break; } }
  }
  for (const { name, data, link, exec } of items.filter((item) => item.data !== null)) {
    await fs.promises.mkdir(path.dirname(place(name)), { recursive: true });
    if (link || fs.lstatSync(place(name), { throwIfNoEntry: false })?.isSymbolicLink()) await fs.promises.rm(place(name), { force: true }); // 링크를 따라가 밖에 쓰지 않는다
    // 윈도우는 권한이 없으면 링크를 못 만든다. 그때는 git 처럼 가리키는 곳을 적은 파일로 둔다
    if (link) await fs.promises.symlink(data.toString('utf8'), place(name)).catch(() => fs.promises.writeFile(place(name), data));
    else await fs.promises.writeFile(place(name), data);
    if (!WIN && !link && exec !== undefined) await fs.promises.chmod(place(name), exec ? 0o755 : 0o644);
  }
}

// 적어 둔 것이 있으면 끝까지 한다. 몇 번을 다시 해도 같다
export const unsettled = (copy) => fs.existsSync(path.join(planOf(copy), 'plan.json'));
export async function settle(copy) {
  const dir = planOf(copy);
  if (!unsettled(copy)) return;
  const { tree, items } = JSON.parse(await fs.promises.readFile(path.join(dir, 'plan.json'), 'utf8'));
  await putAll(copy, await Promise.all(items.map(async ({ file, ...item }) => ({ ...item, data: file === null ? null : await fs.promises.readFile(path.join(dir, file)) }))));
  await workcopy.moveStart(copy, tree);
  await fs.promises.rm(path.join(dir, 'plan.json'), { force: true });
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
}
async function promise(copy, tree, items) {
  const dir = planOf(copy);
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  await fs.promises.mkdir(dir, { recursive: true });
  const listed = items.map(({ data, ...item }, index) => ({ ...item, file: data === null ? null : String(index) }));
  await each(items.map((item, index) => [item, index]), async ([{ data }, index]) => { if (data !== null) await fs.promises.writeFile(path.join(dir, String(index)), data); });
  const temp = path.join(dir, 'plan.tmp');
  fs.writeFileSync(temp, JSON.stringify({ tree, items: listed }), { flush: true });
  replaceFile(temp, path.join(dir, 'plan.json'));
}

// ── 원본의 새 내용을 사본에 합치기 ──

// 한쪽에서만 이름의 대소문자를 바꾼 것. 합치는 부품은 둘을 부딪히는 이름으로 보므로 따로 다룬다
function renamedIn(mine, other) {
  const [gone, touched] = [new Set(mine.filter((item) => !item.after).map((item) => low(item.path))), new Set(other.map((item) => low(item.path)))];
  const pairs = new Set(mine.filter((item) => item.after && !item.before && gone.has(low(item.path)) && !touched.has(low(item.path))).map((item) => low(item.path)));
  return new Set(mine.filter((item) => pairs.has(low(item.path))).map((item) => item.path));
}

// 겹친 파일의 원본 쪽 내용을 둘 이름. 그 자리에 파일이 있어 폴더를 만들 수 없으면 있는 폴더까지 올라간다
function besideOf(copy, name) {
  let folder = path.posix.dirname(name);
  while (folder !== '.' && !isDir(path.join(copy.dir, folder))) folder = path.posix.dirname(folder);
  return path.posix.join(folder, `${path.posix.basename(name)}${BESIDE}`);
}

// 시작점 뒤로 원본이 바뀐 것을 사본에 합치고 시작점을 옮긴다. 겹친 것은 사본에 표시만 남긴다. 원본에는 쓰지 않는다.
// keep 에는 양쪽이 함께 고친 파일의 { path, base, theirs }(이 사본이 고치기 전과 뒤)를 준다. 되돌릴 때 같은 줄을 함께 고쳤는지 본다(core/landed.js)
// → { moved: 원본이 바뀌었나, files: 원본에서 바뀐 파일, clashes: [{ path, kind, why, how: 'marks'|'beside', beside }], unread: 읽지 못한 원본의 파일 }
export async function sync(copy, { keep = () => {} } = {}) {
  await settle(copy);
  const [now, own] = [await workcopy.drift(copy), await workcopy.changes(copy)];
  const known = new Set(copy.skipped);
  const unread = now.skipped.filter((name) => !known.has(name) && !isDir(path.join(copy.top, name)));
  const whole = ({ files, outside }) => [...files.map((item) => ({ ...item, path: copy.prefix + item.path })), ...outside];
  const [source, mine] = [whole(now), whole(own)];
  if (!source.length || unread.length) return { moved: false, files: [], clashes: [], unread };
  const [bySource, byCopy] = [source, mine].map((list) => new Map(list.map((item) => [item.path, item])));
  const [renamed, left] = [renamedIn(source, mine), renamedIn(mine, source)];
  const [merging, items, found] = [[], [], []];
  await each([...new Set([...bySource.keys(), ...byCopy.keys()])], async (name) => {
    const [theirs, ours] = [bySource.get(name), byCopy.get(name)];
    if (left.has(name)) return;
    const text = async (side, root) => bytes(copy, root, name, side);
    if (renamed.has(name) || ![theirs?.before, theirs?.after, ours?.before, ours?.after].every(isFile)) {
      if (!theirs || (ours && ours.after?.id === theirs.after?.id)) return;
      const data = await text(theirs.after, copy.top);
      if (ours) found.push({ name, kind: 'link', why: LINK_WHY, data }); else items.push({ name, data, link: !isFile(theirs.after), exec: theirs.after?.mode === '100755' });
      return;
    }
    const base = await text((theirs ?? ours).before, theirs ? copy.dir : copy.top); // 한쪽만 고쳤으면 다른 쪽 폴더에 시작점의 내용이 그대로 있다
    merging.push({ name, base, ours: theirs ? await text(theirs.after, copy.top) : base, theirs: ours ? await text(ours.after, copy.dir) : base });
  });
  const inputs = new Map(merging.map((item) => [item.name, item]));
  const inside = (name) => name.startsWith(copy.prefix);
  const shared = [];
  for (const { name, state, data, kind, why, text } of (await mergeFiles(merging)).files) {
    const { base, ours, theirs } = inputs.get(name);
    const after = bySource.get(name)?.after;
    if (state === 'clash') {
      if (!bySource.has(name)) continue; // 부딪힌 상대가 원본 쪽 이름으로 따로 나온다
      if (text && ['lines', 'created'].includes(kind)) { items.push({ name, data: text }); found.push({ name, kind, why, how: 'marks' }); } else found.push({ name, kind, why, data: ours });
      continue;
    }
    const exec = after && after.mode !== bySource.get(name).before?.mode ? after.mode === '100755' : undefined;
    if (!same(data, theirs) || (!WIN && exec !== undefined && data !== null)) items.push({ name, data, exec });
    if (bySource.has(name) && byCopy.has(name) && inside(name)) shared.push({ path: name.slice(copy.prefix.length), base, theirs });
  }
  const clashes = found.map(({ name, kind, why, how, data }) => {
    if (how) return { name, kind, why, how };
    const beside = besideOf(copy, name);
    items.push({ name: beside, data: data ?? Buffer.from('원본에서는 이 파일을 지웠다.\n') });
    return { name, kind, why, how: 'beside', beside, gone: data === null };
  });
  keep(shared);
  await promise(copy, now.tree, items);
  await settle(copy);
  const shown = (name) => (inside(name) ? name.slice(copy.prefix.length) : name);
  return { moved: true, files: now.files.map((item) => item.path), unread, clashes: clashes.map(({ name, beside, ...item }) => ({ ...item, path: shown(name), ...(beside && { beside: shown(beside) }) })) };
}

// 겹친 것 가운데 아직 풀지 않은 것. 표시가 남았거나 옆에 둔 원본 쪽 내용을 지우지 않았다
export function unresolved(copy, clashes) {
  const has = (name) => { try { const data = fs.readFileSync(path.join(copy.root, name)); return MARKS.some((mark) => data.includes(mark)); } catch { return false; } };
  return clashes.filter((item) => (item.how === 'marks' ? has(item.path) : fs.existsSync(path.join(copy.root, item.beside))));
}

// 사본에서 이름의 대소문자만 바꾼 것 [{ from, to }]. 윈도우의 git 은 알아채지 못한다. 두 폴더에 모두 있는 폴더만 보므로 빌드 결과처럼 사본에 없는 것은 훑지 않는다
async function recased(copy, dir = '') {
  if (!WIN) return [];
  const [mine, theirs] = await Promise.all([copy.root, copy.source].map((root) => fs.promises.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => [])));
  const known = new Map(theirs.map((item) => [item.name.toLowerCase(), item.name]));
  const found = await Promise.all(mine.filter((item) => known.has(item.name.toLowerCase()) && !item.isSymbolicLink() && !['.git', 'node_modules'].includes(item.name)).map(async (item) => {
    const [from, to] = [known.get(item.name.toLowerCase()), item.name].map((name) => (dir ? `${dir}/${name}` : name));
    const moved = from !== to && await workcopy.hadAtStart(copy, from) ? [{ from, to }] : [];
    return [...item.isDirectory() ? await recased(copy, from) : [], ...moved]; // 안의 것부터 바꾼다
  }));
  return found.flat();
}

// ── 원본에 넣을 것 ── 원본이 시작점과 같을 때(sync 가 moved: false) 부른다
// → { tree: 다 넣은 뒤의 시작점, items: [{ path, before, after, exec }], renames: 대소문자만 바뀐 이름, links: 합칠 수 없는 링크, unread: 읽지 못한 사본의 파일, outside: 프로젝트 폴더 밖에서 바뀐 것 }
export async function landing(copy) {
  const { tree, files, outside, skipped } = await workcopy.changes(copy);
  const plain = files.filter((item) => isFile(item.before) && isFile(item.after));
  const items = [];
  await each(plain, async ({ path: file, before, after }) => {
    const [old, now] = [await bytes(copy, copy.source, file, before), await bytes(copy, copy.root, file, after)];
    items.push({ path: file, before: old, after: now, ...(after && after.mode !== before?.mode && { exec: after.mode === '100755' }) });
  });
  const known = new Set(copy.skipped);
  return {
    tree, items: items.sort((a, b) => (a.path < b.path ? -1 : 1)), renames: await recased(copy), links: files.filter((item) => !plain.includes(item)).map((item) => item.path),
    unread: skipped.filter((name) => !known.has(name)), outside: outside.map((item) => item.path),
  };
}

// 허브에 넘기는 묶음. places 를 주면 그 폴더에만 사본을 둔다(시험)
export class Copying {
  constructor({ dataDir, places }) { Object.assign(this, { dataDir, places }); }

  // 사본을 쓸 수 있는 프로젝트인지와 둘 곳. → { ok: true, place } | { ok: false, why }
  async fit(project) {
    const fit = await workcopy.usable(project);
    if (!fit.ok) return fit;
    const { ok, why, dir } = await workcopy.placeFor({ project, data: this.dataDir, places: this.places });
    return ok ? { ok, place: dir } : { ok, why };
  }

  // 견줄 때 쓰던 git 창고도 함께 지운다(snapshot.js)
  async remove(row) {
    await workcopy.remove(row);
    await fs.promises.rm(path.join(this.dataDir, 'snapshots', 'git', `copy-${row.id}`), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  make = workcopy.make; open = workcopy.open; left = workcopy.leftOf; sizeOf = workcopy.sizeOf; changes = workcopy.changes; moveStart = workcopy.moveStart;
  sync = sync; settle = settle; unsettled = unsettled; unresolved = unresolved; landing = landing;
}
