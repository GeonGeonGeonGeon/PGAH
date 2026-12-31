// 하루 한 번의 백업: 때가 됐는지 보고, 따로 띄워 만들고(store/daily.js), 결과를 화면에 알린다. 복구는 허브를 끄고 scripts/restore.js 로 한다.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { liveProjects } from '../core/projects.js';
import { RuleError } from '../core/states.js';
import { isInside } from '../shared/commands.js';
import { reasonOf } from '../store/daily.js';
import { defaultFolder, listBackups, readState, rootOf, writeState } from '../store/places.js';

const LOOK_MS = 60_000;
const LONGEST_MS = 60 * 60_000; // 답하지 않는 드라이브를 이보다 오래 기다리지 않는다
const LIST_MS = 3000;
const DAILY = path.join(import.meta.dirname, '..', 'store', 'daily.js');

export class Backups {
  #child = null; #triedAt = null; #timer = null; #closed = false; #list = []; #listing = null; #ended = 0;

  constructor({ hub, dataDir, base, log = console.error }) { Object.assign(this, { hub, data: dataDir, base, log }); }

  get running() { return this.#child !== null; }

  // PC 가 잠들었다 깨면 타이머가 밀리므로 자주 지난 시간을 본다
  start() {
    const look = () => { try { this.look(); } catch (error) { this.log(error); } };
    look();
    this.#timer = setInterval(look, Math.min(LOOK_MS, this.hub.config.backupRetryMs));
    this.#timer.unref();
  }
  // 만들다 만 것은 다음 백업이 치운다
  stop() { this.#closed = true; clearInterval(this.#timer); this.#child?.kill(); }

  // 허브가 꺼져 있던 동안 하루가 지났으면 켜지자마자 만든다. 이 자리에 만든 적이 없으면 DB 가 생긴 때부터 센다. PC 시계가 뒤로 가도 멈추지 않게 차이의 크기로 본다
  look() {
    const { config: { backupEveryMs, backupRetryMs } } = this.hub;
    const now = this.hub.now();
    const { folder, last, failed } = readState(this.data);
    const from = last?.root === rootOf(this.data, folder) ? last.at : this.hub.store.one('SELECT min(applied_at) AS at FROM schema_version').at;
    if (Math.abs(now - from) < backupEveryMs) return;
    if (failed && this.#triedAt !== null && Math.abs(now - this.#triedAt) < backupRetryMs) return;
    this.run();
  }

  run() {
    if (this.running || this.#closed) return;
    this.#triedAt = this.hub.now();
    const root = rootOf(this.data, readState(this.data).folder);
    this.#child = execFile(process.execPath, [DAILY, this.data, root], { windowsHide: true, encoding: 'utf8', timeout: LONGEST_MS }, (error, stdout, stderr) => {
      this.#child = null;
      this.#ended += 1;
      this.#listing = null; // 읽던 목록에는 방금 만든 것이 없을 수 있다
      if (this.#closed) return;
      try {
        if (error) throw new Error(error.killed ? `백업이 ${LONGEST_MS / 60_000}분 안에 끝나지 않아 그만뒀습니다: ${root}` : stderr.trim().slice(-1000) || error.message);
        const { at, bytes } = JSON.parse(stdout);
        writeState(this.data, { ...readState(this.data), last: { at, bytes, root }, failed: null });
      } catch (problem) {
        this.log(`백업하지 못함: ${problem.message}`);
        try { writeState(this.data, { ...readState(this.data), failed: { at: this.hub.now(), reason: problem.message } }); } catch (again) { this.log(again); }
      }
      this.hub.touch(null);
    });
    this.hub.touch(null);
  }

  // 답이 늦은 드라이브면 앞에 읽은 목록을 보인다
  async #backups(folder) {
    if (this.#listing?.folder !== folder) {
      const mine = { folder };
      mine.done = listBackups(this.data, folder).then((list) => { if (this.#listing === mine) { this.#list = list; this.#listing = null; } });
      this.#listing = mine;
    }
    let timer;
    await Promise.race([this.#listing.done, new Promise((resolve) => { timer = setTimeout(resolve, LIST_MS); })]);
    clearTimeout(timer);
    return this.#list.filter((item) => item.kind !== 'before').map(({ name, at, bytes, kind }) => ({ name, at, bytes, kind }));
  }

  async view() {
    // 목록을 읽는 사이에 백업이 끝났으면 다시 읽는다. 마지막 백업은 새것인데 목록에는 없는 답이 나가지 않게 한다
    let list; let ended;
    do { ended = this.#ended; list = await this.#backups(readState(this.data).folder); } while (ended !== this.#ended);
    const { folder, last, failed } = readState(this.data);
    return {
      folder: folder || defaultFolder(this.data), defaultFolder: defaultFolder(this.data), running: this.running,
      last: last && { at: last.at, bytes: last.bytes }, failed, list, restoreCommand: `node "${path.join(this.base, 'scripts', 'restore.js')}"`,
    };
  }

  async setFolder(value) {
    const folder = await this.#usable(String(value ?? '').trim().replace(/^"(.*)"$/, '$1'));
    if (folder === readState(this.data).folder) return;
    writeState(this.data, { ...readState(this.data), folder, failed: null });
    this.#list = []; // 앞 폴더의 목록이다
    this.hub.touch(null);
    this.look();
  }

  // 쓸 수 있으면 폴더를, 기본 자리면 '' 를 돌려준다
  async #usable(text) {
    if (!text) return '';
    if (!path.isAbsolute(text)) throw new RuleError('폴더의 전체 경로를 적어 주세요. 예: E:\\백업');
    const folder = path.resolve(text);
    if (!path.relative(path.resolve(defaultFolder(this.data)), folder)) return '';
    const stat = await fs.promises.stat(folder).catch((error) => { throw new RuleError(reasonOf(error, folder)); });
    if (!stat.isDirectory()) throw new RuleError(`폴더가 아닙니다: ${folder}`);
    const real = (place) => fs.promises.realpath(place).catch(() => place);
    const place = await real(folder);
    // 허브 저장소나 프로젝트에 백업이 섞이면 업데이트가 막히거나 커밋에 딸려 간다
    for (const [what, home] of [['허브의 자료 폴더', this.data], ['허브를 설치한 폴더', this.base], ...liveProjects(this.hub).map((project) => [`프로젝트 '${project.name}'`, project.path])]) {
      if (isInside(place, await real(home))) throw new RuleError(`${what} 안에는 백업할 수 없습니다. 다른 폴더를 골라 주세요`);
    }
    const root = rootOf(this.data, folder);
    const probe = path.join(root, '.probe.part');
    try {
      await fs.promises.mkdir(root, { recursive: true });
      await fs.promises.writeFile(probe, 'x');
      await fs.promises.rm(probe);
    } catch (error) { throw new RuleError(reasonOf(error, folder)); }
    return folder;
  }
}

export function backupRoutes(backups) {
  return [
    { method: 'GET', pattern: /^\/api\/backups$/, handle: () => backups.view() },
    { method: 'POST', pattern: /^\/api\/backups\/run$/, handle: () => { backups.run(); return backups.view(); } },
    { method: 'POST', pattern: /^\/api\/backups\/folder$/, handle: async ({ body }) => { await backups.setFolder(body.path); return backups.view(); } },
  ];
}
