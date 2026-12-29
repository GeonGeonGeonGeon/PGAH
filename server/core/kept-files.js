// 쥔 파일의 진짜 내용을 읽고, 되돌려 놓고, 사본을 남긴다. 무엇을 할지는 keep.js 가 정한다. 명령이 끝난 직후의 훅과, 실행이 끝날 때의 서버가 함께 쓴다.
// 내용은 실행 폴더의 kept 에 두어 문제를 정리할 때 함께 지워지게 한다
import fs from 'node:fs';
import path from 'node:path';
import { Blobs } from '../store/blobs.js';

const MAX_KEEP = 16 * 1024 * 1024; // 이보다 큰 파일은 내용을 적어 두지 않는다. 옆이 바꾸면 알리기만 한다

export class KeptFiles {
  // runs 는 실행 폴더들이, outputs 는 배정마다의 출력 폴더들이 든 곳, pool 은 되돌리기의 보관본 창고
  constructor({ root, runs, runId, outputs, pool }) { Object.assign(this, { root, runs, outputs, pool, mine: new Blobs(path.join(runs, String(runId), 'kept')) }); }

  // 실행 번호가 없으면 되돌리기의 보관본이다
  read(run, hash) { return (run == null ? this.pool : new Blobs(path.join(this.runs, String(run), 'kept'))).read(hash); }

  // 파일의 지금 내용(해시)과 마지막으로 바뀐 시각. 없으면 둘 다 null, 파일이 아니거나 읽을 수 없으면 null
  stateOf(file) {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) return { hash: null, at: null };
    if (!stat.isFile()) return null;
    const at = Math.ceil(stat.ctimeMs);
    try { return { hash: stat.size > MAX_KEEP ? `big:${stat.size}:${Math.round(stat.mtimeMs)}` : this.mine.put(fs.readFileSync(file)), at }; } catch { return null; } // 다른 프로그램이 잠갔다
  }

  // 적어 둔 내용과 달라진 자리의 파일. held: [{ path, hash, at }]
  changed(held) {
    return held.flatMap(({ path: place, hash, at }) => {
      const file = path.join(this.root, place);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      // 파일의 시각은 시계보다 조금 뒤처진다. 내용까지 견주므로 넉넉히 본다
      const now = (stat ? stat.ctimeMs >= at - 100 : hash !== null) && this.stateOf(file);
      return now && now.hash !== hash ? [{ path: place, ...now }] : [];
    });
  }

  // 정해진 대로 되돌려 놓고 사본을 남긴다. 못 한 것의 목록을 돌려준다
  putBack({ restore = [], copies = [] }, log = () => {}) {
    const failed = [];
    for (const { hash, run, to, name } of copies) {
      try { const folder = path.join(this.outputs, String(to)); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, name), this.read(run, hash)); } catch (error) { failed.push(name); log(`${name}: ${error.message}`); }
    }
    for (const { path: place, hash, run, now } of restore) {
      const file = path.join(this.root, place);
      try {
        if (this.stateOf(file)?.hash !== now) continue; // 그사이 쥔 쪽이 고쳤다
        if (hash === null) { fs.rmSync(file); continue; }
        const data = this.read(run, hash);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, data);
      } catch (error) { failed.push(place); log(`${place}: ${error.message}`); }
    }
    return failed;
  }
}
