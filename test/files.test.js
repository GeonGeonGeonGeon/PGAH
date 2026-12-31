// 첨부 창고, 문서 풀기, md 와 폴더 읽기. 진짜 파일로 본다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { Attachments } from '../server/files/attachments.js';
import { listFolders, readMarkdown } from '../server/files/browse.js';

const folder = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), '허브 파일 시험 ')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const from = (data) => Readable.from([Buffer.from(data)]);
const WINDOWS_ONLY = { skip: process.platform !== 'win32' && '드라이브 문자와 \\ 로 적은 경로는 윈도우에만 있다' };

// 문서 시험에 쓸 작은 zip 을 만든다
function zip(entries) {
  const parts = []; const index = []; let at = 0;
  for (const [name, text] of Object.entries(entries)) {
    const raw = Buffer.from(text); const data = zlib.deflateRawSync(raw); const title = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(title.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(title.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(local, title, data); index.push(entry, title); at += 30 + title.length + data.length;
  }
  const list = Buffer.concat(index); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}
const rels = (...items) => `<Relationships>${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://x/${type}" Target="${target}"/>`).join('')}</Relationships>`;
const textOf = async (t, name, entries) => {
  const store = new Attachments(folder(t));
  const info = await store.save(from(zip(entries)), name);
  assert.equal(info.error, null);
  return { store, info, texts: info.texts.map((file) => fs.readFileSync(file, 'utf8')) };
};

test('같은 내용은 이름이 달라도 한 벌만 저장하고, 줄인 그림은 원본 옆에 둔다', async (t) => {
  const store = new Attachments(folder(t));
  const first = await store.save(from('그림'), '화면.PNG');
  const again = await store.save(from('그림'), '다른 이름.png');
  assert.equal(first.hash, again.hash);
  assert.deepEqual(fs.readdirSync(store.dir), [first.hash]);
  assert.equal(first.mime, 'image/png');
  const shrunk = await store.save(from('작은 그림'), '화면.png', { of: first.hash });
  assert.equal(path.basename(shrunk.small), 'small.png');
  assert.equal(fs.readFileSync(shrunk.path, 'utf8'), '그림', '원본은 그대로');
  assert.match(store.line(first.hash, '화면.png'), /small\.png \(줄인 사본\. 작은 글씨가 안 보일 때만 원본 .*file\.png\)/);
  await assert.rejects(store.save(from(''), '빈.txt'), /빈 파일/);
  assert.throws(() => store.info('../../hub.db'), /올바르지 않습니다/);
  assert.deepEqual(fs.readdirSync(store.dir), [first.hash], '실패한 것은 남지 않는다');
});

test('엑셀·워드·파워포인트를 글과 그림으로 푼다', async (t) => {
  const sheet = await textOf(t, '주문.xlsx', {
    'xl/workbook.xml': '<workbook><sheets><sheet name="12월 주문" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': rels(['r1', 'worksheet', 'worksheets/sheet1.xml']),
    'xl/sharedStrings.xml': '<sst><si><t>품목</t></si><si><r><t>사과 &amp; </t></r><r><t xml:space="preserve">배</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>12.5</v></c></row><row r="2"/><row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" t="b"><v>1</v></c></row></sheetData></worksheet>',
    'xl/worksheets/_rels/sheet1.xml.rels': rels(['d1', 'drawing', '../drawings/drawing1.xml']),
    'xl/drawings/drawing1.xml': '<xdr:wsDr><a:p><a:r><a:t>합계가 이상함</a:t></a:r></a:p><a:blip r:embed="p1"/></xdr:wsDr>',
    'xl/drawings/_rels/drawing1.xml.rels': rels(['p1', 'image', '../media/image1.png']),
    'xl/media/image1.png': 'PNG',
  });
  assert.match(path.basename(sheet.info.texts[0]), /^01-12월 주문\.txt$/);
  assert.match(sheet.texts[0], /\[1\] A: 품목 \| C: 12\.5\n\[3\] A: 사과 & 배 \| B: 참/);
  assert.match(sheet.texts[0], /합계가 이상함[\s\S]*\[그림 media\/image1\.png\]/);
  assert.equal(sheet.info.images, 1);
  assert.match(sheet.store.line(sheet.info.hash, '주문.xlsx'), /글로 풀어 둔 것을 읽는다/);

  const word = await textOf(t, '규칙.docx', { 'word/document.xml': '<w:document><w:p><w:r><w:t>첫 줄</w:t><w:tab/><w:t>끝</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>가</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>나</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:document>' });
  assert.match(word.texts[0], /첫 줄\t끝\n가 \| 나/);

  const deck = await textOf(t, '발표.pptx', {
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="1" r:id="b"/><p:sldId id="2" r:id="a"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': rels(['a', 'slide', 'slides/slide1.xml'], ['b', 'slide', 'slides/slide2.xml']),
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:t>둘째</a:t></a:p></p:sld>', 'ppt/slides/slide2.xml': '<p:sld><a:p><a:t>첫째</a:t><a:br><a:rPr lang="ko-KR"/></a:br><a:t>아랫줄</a:t></a:p></p:sld>',
  });
  assert.match(deck.texts[0], /슬라이드 1\n첫째\n아랫줄[\s\S]*슬라이드 2\n둘째/);

  const broken = await new Attachments(folder(t)).save(from('엑셀이 아님'), '깨짐.xlsx');
  assert.match(broken.error, /zip 형식이 아님/);
});

test('md 는 등록한 프로젝트 안의 것만, 부를 때마다 원본에서 읽는다', async (t) => {
  const base = folder(t);
  const root = path.join(base, '앱');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'login.md'), '\uFEFF# 처음');
  fs.writeFileSync(path.join(root, '비밀.txt'), '비밀');
  fs.writeFileSync(path.join(base, '밖.md'), '# 밖');
  const hub = { store: { all: () => [{ id: 1, name: '앱', path: root }] } };
  const read = (file, projectId = 1) => readMarkdown(hub, { projectId, file });
  assert.deepEqual([read('docs/login.md').text, read('docs/login.md').path], ['# 처음', 'docs/login.md']);
  await t.test('\\ 로 적은 경로', WINDOWS_ONLY, () => assert.equal(read('docs\\login.md').path, 'docs/login.md'));
  fs.writeFileSync(path.join(root, 'docs', 'login.md'), '# 고침');
  assert.equal(read(path.join(root, 'docs', 'login.md'), 0).text, '# 고침', '절대 경로는 어느 프로젝트 것인지 찾는다');
  assert.throws(() => read('../밖.md'), /등록한 프로젝트 폴더 안의 md 만/);
  assert.throws(() => read(path.join(base, '밖.md')), /등록한 프로젝트 폴더 안의 md 만/);
  assert.throws(() => read('비밀.txt'), /md 파일만/);
  assert.throws(() => read('docs/없음.md'), /파일이 없습니다/);
  // 프로젝트 안의 링크가 밖을 가리켜도 열지 않는다
  fs.symlinkSync(base, path.join(root, '바깥'), 'junction');
  assert.throws(() => read('바깥/밖.md'), /등록한 프로젝트 폴더 안의 md 만/);
});

test('폴더 고르기는 하위 폴더 이름만 보여준다', async (t) => {
  const base = folder(t);
  for (const name of ['나 폴더', '가 폴더', '.git', 'node_modules']) fs.mkdirSync(path.join(base, name));
  fs.writeFileSync(path.join(base, '파일.txt'), '');
  assert.deepEqual(listFolders(base).folders.map((item) => item.name), ['가 폴더', '나 폴더']);
  assert.equal(listFolders(base).parent, path.dirname(base));
  assert.ok(listFolders('').folders.some((item) => item.path === os.homedir()));
  await t.test('드라이브', WINDOWS_ONLY, () => assert.ok(listFolders('').folders.some((item) => /^C:/i.test(item.path))));
  assert.throws(() => listFolders(path.join(base, '없음')), /열 수 없는 폴더/);
});
