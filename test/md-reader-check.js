// MD 리더를 진짜 서버와 브라우저로 눌러 본다: node test/md-reader-check.js [화면을 남길 폴더]
// README.md 의 제목 링크, 원본을 고친 뒤의 새로고침, 그림, 1250px 이하와 휴대폰 폭의 목차를 본다.
// 브라우저가 필요해 npm test 에는 넣지 않는다. 허브를 임시 폴더에 베끼고 화면도 그곳에 빌드하므로 web/dist 와 쓰는 허브는 그대로다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { openBrowser } from './browser.js';
import { copyHub } from './copy.js';
import { clear, makeLab, sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const [pictures] = process.argv.slice(2);
const began = Date.now();
const say = (text) => console.log(`✓ ${((Date.now() - began) / 1000).toFixed(0)}초 ${text}`);

// 서버에 그림을 내주는 주소가 아직 없으면 같은 약속의 대역을 끼운다. 있으면 진짜를 쓴다
const STAND_IN = `get(/^\\/api\\/md\\/image$/, ({ query, response }) => {
      const root = hub.store.get('projects', number(query, 'project')).path;
      const file = path.resolve(root, query.get('path'));
      if (path.relative(root, file).startsWith('..')) throw new HttpError(400, '프로젝트 밖의 그림입니다');
      if (!fs.existsSync(file)) throw new HttpError(404, '그림이 없습니다');
      response.writeHead(200, { 'content-type': 'image/svg+xml' }); response.end(fs.readFileSync(file));
    }),
    `;
let isStandIn = false;
function putImages(copy) {
  const code = copy.read('server/api/ui.js');
  if (/md\\?\/image/.test(code)) return;
  isStandIn = true;
  const place = 'get(/^\\/api\\/md$/';
  assert.ok(code.includes(place), '대역을 끼울 곳을 찾음');
  copy.write('server/api/ui.js', `import fs from 'node:fs';\nimport path from 'node:path';\n${code.replace(/^import (fs|path) from .*$/gm, '').replace(place, () => STAND_IN + place)}`);
}

const svg = (width, height, color) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${color}"/></svg>`;
const long = Array.from({ length: 30 }, (_, index) => `채우는 글 ${index + 1}\n`).join('\n');
const GUIDE = `# 안내

[둘째 설정으로](#%EC%84%A4%EC%A0%95-1) [없는 제목으로](#없는-제목) [휴대폰 안내로](../README.md#8-휴대폰에서-열기)

![안쪽 그림](img/그림%201.svg)

![절대 경로](/바깥.svg) ![바깥 파일](../../바깥.svg) ![없는 그림](img/없음.svg) ![인터넷 그림](https://example.com/a.png)

## 설정

${long}
## 설정

${long}`;

const cleanups = [];
let browser = null;
let failed = null;
const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 리더 '));
try {
  const home = path.join(base, 'hub');
  const copy = copyHub(home);
  putImages(copy);
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const page = build({ root: path.join(ROOT, 'web'), configFile: path.join(ROOT, 'web', 'vite.config.js'), logLevel: 'error', build: { outDir: path.join(home, 'web', 'dist'), emptyOutDir: true } });
  const lab = await makeLab({ after: (work) => cleanups.push(work) }, { home, files: { 'README.md': readme, 'docs/안내.md': GUIDE, 'docs/img/그림 1.svg': svg(3000, 300, 'steelblue') } });
  fs.writeFileSync(path.join(lab.base, '바깥.svg'), svg(10, 10, 'red'));
  await lab.setup();
  await page;
  say(`화면을 빌드하고 시험용 허브를 켬${isStandIn ? ' (그림 주소는 대역)' : ' (그림 주소는 진짜)'}`);
  browser = await openBrowser(path.join(lab.base, 'edge'));
  const { run, press, shows } = browser;

  const shot = async (name) => { if (!pictures) return; fs.mkdirSync(pictures, { recursive: true }); await sleep(200); await browser.shot(path.join(pictures, `${name}.png`)); };
  const size = async (width, height, mobile = false) => { await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }); await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile }); };
  const key = async (name, code, text) => { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, ...(type === 'keyDown' && text && { text }) }); };
  // 그 이름의 제목 가운데 nth 번째가 본문의 맨 위에 와 있다(문서 끝이라 더 내릴 수 없으면 화면 안에 있다). 화면은 그대로 MD 리더다
  const arrives = async (label, nth = 0) => {
    const look = () => run(`(() => { const box = document.querySelector('.body'); const all = [...box.querySelectorAll('article :is(h1,h2,h3,h4,h5,h6)')].filter((item) => item.innerText.trim() === ${JSON.stringify(label)}); const top = all[${nth}]?.getBoundingClientRect().top - box.getBoundingClientRect().top; return { top, isEnd: box.scrollTop + box.clientHeight >= box.scrollHeight - 2, height: box.clientHeight, moved: box.scrollTop, hash: location.hash }; })()`);
    let at;
    await until(async () => { at = await look(); return at.moved > 0 && at.top >= 0 && (at.top < 40 || (at.isEnd && at.top < at.height)); }, label, 5000).catch(() => { throw new Error(`'${label}' 로 가지 않음: ${JSON.stringify(at)}`); });
    assert.equal(at.hash, '#/md');
  };
  const toTop = () => run("document.querySelector('.body').scrollTo(0, 0)");
  const openByLink = async (name) => { await run(`document.querySelector('[data-row][title$=${JSON.stringify(name)}]').click()`); await until(() => run(`document.querySelector('.top h1').innerText === ${JSON.stringify(name)}`), `${name} 열기`, 5000); };

  // 리더에 문서를 넣는다. 답변의 md 단추 대신 저장해 둔 목록을 미리 채운다. 글은 일부러 옛것이다
  await size(1400, 900);
  await browser.open(`${lab.url}/#/md`);
  await shows('파일 열기', 20_000);
  await run(`(async () => { const files = [['docs/안내.md', 1], ['README.md', 2]]; const db = await new Promise((done) => { const request = indexedDB.open('pgah-md', 1); request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'id' }); request.onsuccess = () => done(request.result); });
    const store = db.transaction('files', 'readwrite').objectStore('files');
    await Promise.all(files.map(([path, openedAt]) => new Promise((done) => { store.put({ id: 'server:${lab.projectId}:' + path.toLowerCase(), name: path.split('/').at(-1), path, full: path.split('/').at(-1), projectId: ${lab.projectId}, project: '예제', text: '# 저장해 둔 옛글', openedAt, readAt: 1, problem: null }).onsuccess = done; }))); db.close(); })()`);
  await browser.send('Page.reload');
  await shows('내 PC 에서만 도는 에이전트 허브다');
  assert.doesNotMatch(await browser.text(), /저장해 둔 옛글/);
  say('화면을 열면 저장해 둔 옛글 대신 원본의 글이 보인다');

  // ── 넓은 창 ──
  assert.deepEqual(await run("[getComputedStyle(document.querySelector('.toc')).display, getComputedStyle(document.querySelector('.toc-bar')).display]"), ['block', 'none']);
  await shot('1-넓은 창');
  for (const [link, label] of [['빌린 서버에 설치', '서버에 설치'], ['클로드 코드 웹', '클로드 코드 웹에서 돌리기'], ['올리는 방법', 'Claude Code 올리기'], ['기기를 등록', '8. 휴대폰에서 열기']]) { await toTop(); await press(link); await arrives(label); }
  say('README.md 의 제목 링크 넷이 모두 그 제목으로 간다');
  // 오른쪽 목차도 이름이 겹치지 않아 맞는 제목으로 가고, 스페이스로 눌러도 주소가 그대로다
  await toTop();
  await run("[...document.querySelectorAll('.toc a')].find((item) => item.innerText.trim() === '클로드 코드 웹에서 돌리기').focus()");
  await key(' ', 32, ' ');
  await arrives('클로드 코드 웹에서 돌리기');
  say('넓은 창의 목차는 전처럼 오른쪽에 있고 키보드로도 된다');

  // ── 새로고침 ──
  const file = path.join(lab.project, 'README.md');
  fs.writeFileSync(file, readme.replace('# PGAH', '# PGAH\n\n방금 고친 줄'));
  await browser.send('Page.reload'); await shows('방금 고친 줄');
  fs.renameSync(file, `${file}.off`);
  await browser.send('Page.reload'); await shows('원본을 읽지 못했습니다: 파일이 없습니다'); await shows('방금 고친 줄');
  await shot('2-못 읽음');
  fs.writeFileSync(file, readme.replace('# PGAH', '# PGAH\n\n다시 만든 줄'));
  await press('다시 읽기'); await shows('다시 만든 줄');
  assert.doesNotMatch(await browser.text(), /원본을 읽지 못했습니다/);
  say('원본을 고치고 새로고침하면 새 내용이, 지우면 앞 내용과 까닭이 보인다');

  // ── 그림과 다른 문서의 제목 ──
  await openByLink('안내.md');
  await until(() => run("document.querySelector('article img[alt=\"안쪽 그림\"]')?.naturalWidth === 3000"), '안쪽 그림', 8000);
  for (const name of ['절대 경로', '바깥 파일', '없는 그림']) await until(async () => new RegExp(`\\[그림: ${name}\\] \\S+`).test(await browser.text()), `${name}의 까닭`, 8000);
  await shows('[그림: 인터넷 그림] 인터넷 그림은 불러오지 않습니다');
  assert.equal(await run("document.querySelectorAll('article img').length"), 1, '보일 수 있는 그림만 그림이다');
  assert.equal(await run("performance.getEntriesByType('resource').filter((item) => new URL(item.name).host !== location.host).length"), 0, '밖으로 보낸 요청이 없다');
  assert.equal(await run("(() => { const [img, box] = ['article img', 'article'].map((name) => document.querySelector(name).getBoundingClientRect()); return img.width > 100 && img.right <= box.right + 1; })()"), true, '큰 그림이 본문 폭을 넘지 않는다');
  await shot('3-그림');
  await press('둘째 설정으로'); await arrives('설정', 1);
  await toTop(); await press('없는 제목으로'); await shows('이 문서에 그 제목이 없습니다');
  assert.equal(await run('location.hash'), '#/md');
  await press('휴대폰 안내로'); await arrives('8. 휴대폰에서 열기');
  say('안쪽 그림만 그림으로 보이고, 겹친 이름과 다른 문서의 제목으로도 간다');

  // ── 좁은 창과 휴대폰의 목차 ──
  for (const [name, width, height, mobile] of [['1250', 1250, 900, false], ['1000', 1000, 700, false], ['휴대폰', 390, 844, true]]) {
    await size(width, height, mobile); await toTop();
    await until(() => run("getComputedStyle(document.querySelector('.toc-bar')).display === 'block' && getComputedStyle(document.querySelector('.toc')).display === 'none'"), `${name} 목차 단추`, 5000);
    await press('목차'); await shot(`4-목차 ${name}`);
    assert.equal(await run("(() => { const nav = document.querySelector('.toc-bar nav').getBoundingClientRect(); return nav.left >= 0 && nav.right <= innerWidth && nav.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth; })()"), true, `${name}: 목차가 화면 안에 있다`);
    await press('클로드 코드 웹에서 돌리기'); await arrives('클로드 코드 웹에서 돌리기');
    assert.equal(await run("document.querySelector('.toc-bar nav')"), null, '고르면 접힌다');
    await shot(`5-옮겨 간 뒤 ${name}`);
  }
  await size(1000, 700); await toTop();
  await run("document.querySelector('.toc-bar .fold').focus()");
  const isOpen = () => run("document.querySelector('.toc-bar .fold').getAttribute('aria-expanded') === 'true'");
  await key('Enter', 13, '\r'); await until(isOpen, '엔터로 펴짐', 3000);
  await key('Escape', 27); await until(async () => !await isOpen(), 'Esc 로 접힘', 3000);
  await key('Enter', 13, '\r'); await until(isOpen, '다시 펴짐', 3000);
  await key('Tab', 9); await key('Tab', 9); await key('Enter', 13, '\r');
  await until(async () => !await isOpen(), '고르면 접힘', 3000);
  assert.equal(await run("document.activeElement.closest('article') !== null && location.hash === '#/md'"), true, '초점이 고른 제목으로 간다');
  await press('목차'); await run("document.querySelector('article').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
  await until(async () => !await isOpen(), '밖을 누르면 접힘', 3000);
  say('1250px, 1000px, 휴대폰 폭에서 목차를 열어 옮겨 가고, 키보드로도 열고 닫는다');
  assert.deepEqual(browser.errors, [], '화면에서 난 오류가 없다');
} catch (error) { failed = error; if (browser) { console.error(browser.errors.join('\n')); if (pictures) await browser.shot(path.join(pictures, '실패.png')).catch(() => {}); } }
await browser?.close().catch(() => {});
for (const work of [...cleanups, () => clear(base)]) await Promise.resolve().then(work).catch((error) => { if (error.code === 'EPERM' || error.code === 'EBUSY') console.log(`  남은 폴더(브라우저가 아직 쥐고 있음): ${error.path}`); else failed ??= error; });
if (failed) console.error('✗', failed);
console.log(`${failed ? '실패가 있습니다' : '모두 통과'} · ${((Date.now() - began) / 1000).toFixed(0)}초`);
process.exit(failed ? 1 : 0);
