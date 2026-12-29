// 켜져 있는 허브가 폴더의 코드보다 옛것인지 스스로 알아낸다. 알리기만 하고 재시작은 사용자가 누를 때만 한다(system.js).
// 이따금 크기와 시각만 훑어 달라진 파일만 읽고, 바뀌었는지는 내용으로 가린다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pending } from '../../scripts/prepare.js';
import { covers } from '../core/paths.js';
import { SERVER, codeNow, hashOf, sumOf } from './started.js';

const LOOK_MS = 2000;
const SETTLE_MS = 400; // 저장하는 도중의 모습을 알리지 않게, 이만큼 뒤에도 같을 때만 알린다
const LOCK_STALE_MS = 15_000;
// 화면을 만드는 것. 빌드된 화면이 지금 것인지는 prepare.js 의 표시로 가리고, 여기서는 다시 볼 때와 key 를 정한다
const PAGE = ['web', 'server/shared', 'package-lock.json'];
const BUILT = ['node_modules/.prepared', 'web/dist/.prepared', 'web/dist/index.html'];
const SKIP = new Set(['web/dist', 'web/mockups']);

const gone = (error) => error.code === 'ENOENT' || error.code === 'ENOTDIR';

export class Stale {
  #files = new Map(); #started; #page = {}; #now = null;

  // before 는 서버 코드를 불러오기 전의 모습(started.js), lock 은 다른 창이 화면을 만드는 동안 있는 파일(prepare.js)
  constructor({ hub, live, base, lock, before = null, isBusy = () => false, settleMs = SETTLE_MS }) {
    Object.assign(this, { hub, live, base, lock, isBusy, settleMs });
    // 서버가 요청을 받기 전에 적는다. 불러오는 사이에 바뀌었으면 도는 코드가 폴더의 어느 모습과 같은지 알 수 없어, 재시작할 때까지 옛것으로 본다
    const now = codeNow(base);
    this.#started = before && now && before !== now ? '모름' : now ?? before;
  }

  start() {
    const turn = async () => {
      try { await this.look(); } catch { /* 지워지는 중이거나 잠긴 파일이 있다. 앞의 답을 두고 다음 차례에 다시 본다 */ }
      setTimeout(turn, LOOK_MS).unref();
    };
    turn();
  }

  // 화면에 보일 것. 재시작할 필요가 없으면 null
  view() { return this.#now && { ...this.#now, working: this.#working() }; }

  // 허브의 파일을 고치는 실행이 지금 돌고 있는지
  #working() {
    return this.hub.store.all(`SELECT DISTINCT p.path FROM runs r JOIN assignments a ON a.id = r.assignment_id JOIN issues i ON i.id = a.issue_id JOIN projects p ON p.id = i.project_id
      WHERE r.status IN ('starting', 'running') AND a.read_only = 0`).some((project) => path.resolve(project.path) === path.resolve(this.base));
  }

  // ── 재시작 뒤에 할 일(core/restart.js) ── 지금 재시작해야 적용되는 것 [{ area, id }]. id 는 돌고 있는 서버 코드나 빌드된 화면의 것이다.
  // 이따금 보는 답(#now)은 방금 합친 파일을 아직 모를 수 있어 바로 읽는다. 읽지 못하면 옛것으로 본다
  old() {
    let page = true;
    try { const wanted = pending(this.base); page = wanted.libraries || wanted.page; } catch { /* 지금 바뀌는 중이다 */ }
    return [codeNow(this.base) !== this.#started && 'server', page && 'web'].filter(Boolean).map((area) => ({ area, id: this.#idOf(area) }));
  }

  // 앞서 old() 가 준 것이 이제 모두 새것으로 도는가. 그 뒤에 폴더가 또 바뀐 것은 상관없다. 고친 것을 되돌려 재시작할 것이 없어졌어도 참이다
  passed(places) {
    if (this.#building()) return false; // 곧 재시작한다
    const left = places.filter(({ area, id }) => [null, id].includes(this.#idOf(area))).map(({ area }) => area);
    if (!left.length) return true;
    if (left.some((area) => this.#now?.areas.includes(area))) return false;
    return !this.old().some(({ area }) => left.includes(area));
  }

  #idOf(area) {
    if (area === 'server') return this.#started;
    try { return fs.readFileSync(path.join(this.base, 'web', 'dist', '.prepared'), 'utf8') || null; } catch { return null; } // 빌드하는 동안에는 없다
  }

  // 이 허브의 폴더를 고치는 프로젝트이고, 파일들 가운데 재시작해야 적용되는 것이 있는가
  isMine(folder, files) { return path.resolve(folder) === path.resolve(this.base) && files.some((file) => covers([...SERVER, ...PAGE], file.replaceAll('\\', '/'))); }

  async look() {
    if (this.#building()) return;
    const next = await this.#judge();
    if (next?.key === this.#now?.key) return;
    await new Promise((resolve) => { setTimeout(resolve, this.settleMs); });
    const again = await this.#judge();
    if (again?.key !== next?.key || this.#building()) return;
    this.#now = again;
    this.live.send('change', { issues: [0] });
  }

  // 빌드하는 동안에는 표시가 지워져 있어, 화면이 옛것인지 알 수 없다
  #building() {
    const at = fs.statSync(this.lock, { throwIfNoEntry: false })?.mtimeMs;
    return this.isBusy() || (at !== undefined && Date.now() - at < LOCK_STALE_MS);
  }

  async #judge() {
    const seen = new Set();
    const [server, page, built] = await Promise.all([SERVER, PAGE, BUILT].map((places) => this.#sum(places, seen)));
    for (const name of this.#files.keys()) if (!seen.has(name)) this.#files.delete(name);
    this.#started ??= server;
    // pending 은 화면 코드를 모두 다시 읽으므로 달라진 것이 있을 때만 부른다
    if (this.#page.of !== page + built) { const { libraries, page: old } = pending(this.base); this.#page = { of: page + built, old: libraries || old }; }
    const changed = [server !== this.#started && ['server', server], this.#page.old && ['web', page]].filter(Boolean);
    return changed.length ? { key: crypto.createHash('sha256').update(changed.flat().join(' ')).digest('hex').slice(0, 16), areas: changed.map(([area]) => area) } : null;
  }

  async #sum(places, seen) { return sumOf((await Promise.all(places.map((name) => this.#list(name, seen)))).flat()); }

  // 폴더면 그 안의 모든 파일의 [이름, 해시], 없으면 빈 목록
  async #list(name, seen) {
    if (SKIP.has(name)) return [];
    const full = path.join(this.base, name);
    let stat;
    try { stat = await fs.promises.stat(full); } catch (error) { if (gone(error)) return []; throw error; }
    if (!stat.isDirectory()) return this.#read(name, full, stat, seen);
    let names;
    try { names = await fs.promises.readdir(full); } catch (error) { if (gone(error)) return []; throw error; }
    return (await Promise.all(names.map((child) => this.#list(`${name}/${child}`, seen)))).flat();
  }

  async #read(name, full, { size, mtimeMs, ctimeMs }, seen) {
    seen.add(name);
    const stamp = `${size} ${mtimeMs} ${ctimeMs}`;
    let known = this.#files.get(name);
    if (known?.stamp !== stamp) {
      try {
        known = { stamp, hash: hashOf(name, await fs.promises.readFile(full)) };
        this.#files.set(name, known);
      } catch (error) {
        if (gone(error)) return [];
        if (!known) throw error; // 잠겨 있으면 앞에 읽은 것으로 보고, 다음 차례에 다시 읽는다
      }
    }
    return [[name, known.hash]];
  }
}
