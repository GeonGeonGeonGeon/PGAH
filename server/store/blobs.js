// 내용 해시로 저장하는 파일 창고. 같은 내용은 한 벌만 둔다. 되돌리기용 보관본과 첨부가 함께 쓴다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const hashOf = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
export const hashFile = (file) => { try { return hashOf(fs.readFileSync(file)); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };

export class Blobs {
  constructor(dir) { this.dir = dir; }
  file(hash) { return path.join(this.dir, hash.slice(0, 2), hash); }
  has(hash) { return fs.existsSync(this.file(hash)); }
  put(buffer) {
    const hash = hashOf(buffer);
    const file = this.file(hash);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.${crypto.randomUUID()}`;
      fs.writeFileSync(temp, buffer);
      // 다른 실행이 같은 내용을 방금 넣고 읽는 중이면 바꿀 수 없다. 내용이 같으니 그것을 쓴다
      try { fs.renameSync(temp, file); } catch (error) { fs.rmSync(temp, { force: true }); if (!fs.existsSync(file)) throw error; }
    }
    return hash;
  }
  read(hash) { return fs.readFileSync(this.file(hash)); }
}
