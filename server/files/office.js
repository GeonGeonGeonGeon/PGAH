// 엑셀·워드·파워포인트를 글과 그림으로 푼다. AI 는 zip 으로 묶인 문서를 바로 읽지 못한다.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAX_PART = 200 * 1024 * 1024;
export const canExtract = (ext) => ['.xlsx', '.xlsm', '.docx', '.pptx'].includes(ext);

// ── zip ── 끝의 목차를 읽고 필요한 항목만 푼다
class Zip {
  constructor(file) {
    this.data = fs.readFileSync(file);
    const { data } = this;
    let end = data.length - 22;
    while (end >= 0 && data.readUInt32LE(end) !== 0x06054b50) end -= 1;
    if (end < 0) throw new Error('zip 형식이 아님');
    this.entries = new Map();
    let at = data.readUInt32LE(end + 16);
    for (let left = data.readUInt16LE(end + 10); left > 0; left -= 1) {
      if (data.readUInt32LE(at) !== 0x02014b50) throw new Error('목차가 깨짐');
      const [name, extra, note] = [28, 30, 32].map((offset) => data.readUInt16LE(at + offset));
      this.entries.set(data.toString('utf8', at + 46, at + 46 + name), { method: data.readUInt16LE(at + 10), packed: data.readUInt32LE(at + 20), start: data.readUInt32LE(at + 42) });
      at += 46 + name + extra + note;
    }
  }
  read(name) {
    const entry = this.entries.get(name);
    if (!entry) return null;
    const from = entry.start + 30 + this.data.readUInt16LE(entry.start + 26) + this.data.readUInt16LE(entry.start + 28);
    const packed = this.data.subarray(from, from + entry.packed);
    if (entry.method === 0) return packed;
    if (entry.method !== 8) throw new Error(`모르는 압축 방식(${entry.method})`);
    return zlib.inflateRawSync(packed, { maxOutputLength: MAX_PART });
  }
  xml(name) { return this.read(name)?.toString('utf8') ?? null; }
}

// ── xml ── 문서 전체를 나무로 만들지 않고 쓰는 태그만 차례로 훑는다
const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const plain = (text) => text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, number, name) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : number ? String.fromCodePoint(Number(number)) : NAMED[name] ?? whole));
const attr = (tag, name) => { const found = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return found ? plain(found[1]) : null; };
const each = (xml, name) => [...xml.matchAll(new RegExp(`<${name}\\b[^>]*?(?:/>|>([\\s\\S]*?)</${name}>)`, 'g'))].map((match) => ({ tag: match[0].slice(0, match[0].indexOf('>') + 1), body: match[1] ?? '' }));
const texts = (xml, name) => each(xml, name).map((item) => plain(item.body)).join('');

// 부품이 가리키는 다른 부품: rId → zip 안 경로
function links(zip, part) {
  const folder = path.posix.dirname(part);
  const xml = zip.xml(`${folder}/_rels/${path.posix.basename(part)}.rels`) ?? '';
  return new Map([...xml.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => {
    const target = attr(tag, 'Target') ?? '';
    return [attr(tag, 'Id'), { type: attr(tag, 'Type') ?? '', target: target.startsWith('/') ? target.slice(1) : path.posix.normalize(`${folder}/${target}`) }];
  }));
}
const picture = (rels, id) => `[그림 media/${path.posix.basename(rels.get(id)?.target ?? '?')}]`;

// 문단이 있는 글(워드 본문, 슬라이드, 도형). 표의 칸은 ' | ' 로 잇는다
function flow(xml, rels, ns) {
  const pattern = new RegExp(`<${ns}:t(?:\\s[^>]*)?>([^<]*)</${ns}:t>|r:embed="([^"]+)"|<${ns}:(tab|br)\\b[^>]*/>|</${ns}:(tc|tr|p)>|<${ns}:tc\\b[^>]*>`, 'g');
  let out = '';
  let cell = 0;
  for (const [whole, text, embed, mark, close] of xml.matchAll(pattern)) {
    if (text !== undefined) out += plain(text);
    else if (embed) out += picture(rels, embed);
    else if (mark) out += mark === 'tab' ? '\t' : '\n';
    else if (close === 'tc') { cell -= 1; out = `${out.trimEnd()} | `; } else if (close) out += cell > 0 ? ' ' : '\n';
    else if (whole) cell += 1;
  }
  return out.split('\n').map((line) => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// 엑셀: 시트마다 파일 하나, 한 줄에 '[행] 열: 값 | 열: 값'
function sheets(zip, write) {
  const rels = links(zip, 'xl/workbook.xml');
  const shared = each((zip.xml('xl/sharedStrings.xml') ?? '').replace(/<rPh\b[\s\S]*?<\/rPh>/g, ''), 'si').map((item) => texts(item.body, 't'));
  each(zip.xml('xl/workbook.xml'), 'sheet').forEach(({ tag }, index) => {
    const part = rels.get(attr(tag, 'r:id'))?.target;
    const xml = part && zip.xml(part);
    if (!xml) return;
    const name = attr(tag, 'name') ?? `시트${index + 1}`;
    const lines = [`# 시트: ${name}${attr(tag, 'state') ? ' (숨김)' : ''}`, '[행] 열: 값. 빈 칸은 뺐고, 날짜는 엑셀의 일련번호일 수 있다', ''];
    for (const row of each(xml, 'row')) {
      const cells = each(row.body, 'c').map((cell) => {
        const type = attr(cell.tag, 't');
        const raw = /<v>([\s\S]*?)<\/v>/.exec(cell.body)?.[1];
        const value = type === 'inlineStr' ? texts(cell.body, 't') : raw === undefined ? '' : type === 's' ? shared[Number(raw)] ?? '' : type === 'b' ? (raw === '1' ? '참' : '거짓') : plain(raw);
        return value.trim() && `${(attr(cell.tag, 'r') ?? '').replace(/\d+/g, '')}: ${value.replace(/\s*\r?\n\s*/g, ' / ')}`;
      }).filter(Boolean);
      if (cells.length) lines.push(`[${attr(row.tag, 'r') ?? ''}] ${cells.join(' | ')}`);
    }
    // 시트에 얹힌 그림과 글상자
    for (const { type, target } of links(zip, part).values()) {
      if (!type.endsWith('/drawing') || !zip.entries.has(target)) continue;
      const drawn = flow(zip.xml(target), links(zip, target), 'a');
      if (drawn) lines.push('', '## 그림과 도형', drawn);
    }
    write(`${String(index + 1).padStart(2, '0')}-${name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 50)}.txt`, lines.join('\n'));
  });
}

function slides(zip, write) {
  const rels = links(zip, 'ppt/presentation.xml');
  const parts = [...zip.xml('ppt/presentation.xml').matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => rels.get(attr(tag, 'r:id'))?.target).filter((part) => zip.entries.has(part));
  write('슬라이드.txt', parts.map((part, index) => `## 슬라이드 ${index + 1}\n${flow(zip.xml(part), links(zip, part), 'a')}`).join('\n\n'));
}

export async function extract(file, out) {
  const zip = new Zip(file);
  fs.mkdirSync(out, { recursive: true });
  const write = (name, text) => fs.writeFileSync(path.join(out, name), `${text}\n`);
  if (zip.entries.has('word/document.xml')) write('본문.txt', flow(zip.xml('word/document.xml'), links(zip, 'word/document.xml'), 'w'));
  else if (zip.entries.has('ppt/presentation.xml')) slides(zip, write);
  else if (zip.entries.has('xl/workbook.xml')) sheets(zip, write);
  else throw new Error('문서 내용을 찾을 수 없음');
  for (const name of zip.entries.keys()) {
    if (!/^(xl|word|ppt)\/media\/[^/]+$/.test(name)) continue;
    fs.mkdirSync(path.join(out, 'media'), { recursive: true });
    fs.writeFileSync(path.join(out, 'media', path.posix.basename(name)), zip.read(name));
  }
}
