// 첨부 창고(8·9장). 내용 해시마다 폴더 하나라 같은 파일은 한 벌만 남는다.
// data/attachments/<해시>/ 안에 file.<확장자>(원본), small.<확장자>(줄인 그림), text/(문서를 풀어 둔 글과 그림)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { RuleError } from '../core/states.js';
import { canExtract, extract } from './office.js';

const MAX_BYTES = 300 * 1024 * 1024;
const IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const extOf = (name) => (/\.[a-z0-9]{1,8}$/i.exec(name)?.[0] ?? '').toLowerCase();

export class Attachments {
  constructor(dir) { this.dir = dir; }

  folder(hash) {
    if (!/^[0-9a-f]{64}$/.test(String(hash))) throw new RuleError('첨부 번호가 올바르지 않습니다');
    return path.join(this.dir, hash);
  }
  #find(hash, stem) { try { return fs.readdirSync(this.folder(hash)).find((name) => name.startsWith(`${stem}.`) || name === stem) ?? null; } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }

  // 올라온 파일을 받아 저장한다. of 가 있으면 그 그림의 줄인 사본이다
  async save(stream, name, { of = null } = {}) {
    fs.mkdirSync(this.dir, { recursive: true });
    const temp = path.join(this.dir, `.${crypto.randomUUID()}`);
    const hash = crypto.createHash('sha256');
    let size = 0;
    try {
      await pipeline(stream, async function* count(source) {
        for await (const chunk of source) {
          size += chunk.length;
          if (size > MAX_BYTES) throw new RuleError(`${name} 은 너무 큽니다(300MB 까지)`);
          hash.update(chunk);
          yield chunk;
        }
      }, fs.createWriteStream(temp));
      if (!size) throw new RuleError(`${name} 은 빈 파일입니다`);
      const id = of ?? hash.digest('hex');
      const stem = of ? 'small' : 'file';
      const folder = this.folder(id);
      if (of && !this.#find(id, 'file')) throw new RuleError('원본이 없는 그림입니다');
      if (!this.#find(id, stem)) { fs.mkdirSync(folder, { recursive: true }); fs.renameSync(temp, path.join(folder, `${stem}${extOf(name)}`)); }
      if (!of && canExtract(extOf(name)) && !fs.existsSync(path.join(folder, 'text')) && !fs.existsSync(path.join(folder, 'text-error'))) await this.#extract(id);
      return this.info(id);
    } finally { fs.rmSync(temp, { force: true }); }
  }

  async #extract(hash) {
    const folder = this.folder(hash);
    const temp = path.join(folder, `text-${process.pid}`);
    try { await extract(path.join(folder, this.#find(hash, 'file')), temp); fs.renameSync(temp, path.join(folder, 'text')); } catch (error) {
      fs.writeFileSync(path.join(folder, 'text-error'), error.message.slice(0, 200));
    }
  }

  // 화면과 지시문이 쓰는 정보. 없으면 null
  info(hash) {
    const file = this.#find(hash, 'file');
    if (!file) return null;
    const folder = this.folder(hash);
    const at = (name) => path.join(folder, name);
    const small = this.#find(hash, 'small');
    const texts = fs.existsSync(at('text')) ? fs.readdirSync(at('text')).filter((name) => name.endsWith('.txt')) : [];
    return {
      hash, path: at(file), size: fs.statSync(at(file)).size, mime: IMAGE[extOf(file)] ?? null, small: small && at(small), texts: texts.map((name) => path.join(folder, 'text', name)),
      images: fs.existsSync(at('text/media')) ? fs.readdirSync(at('text/media')).length : 0, error: fs.existsSync(at('text-error')) ? fs.readFileSync(at('text-error'), 'utf8') : null,
    };
  }

  // AI 에게 알려 줄 한 줄
  line(hash, name) {
    const info = this.info(hash);
    if (!info) return `- ${name}: 파일이 없어졌다`;
    const slash = (file) => file.replace(/\\/g, '/');
    if (info.texts.length) return `- ${name}: 글로 풀어 둔 것을 읽는다 → ${info.texts.map(slash).join(', ')}${info.images ? ` (그림 ${info.images}개는 같은 폴더의 media/)` : ''}`;
    if (info.small) return `- ${name}: ${slash(info.small)} (줄인 사본. 작은 글씨가 안 보일 때만 원본 ${slash(info.path)})`;
    return `- ${name}: ${slash(info.path)}${info.error ? ` (글로 풀지 못함: ${info.error})` : ''}`;
  }
}
