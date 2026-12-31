// 답할 카드가 새로 생겼을 때 문제 화면이 따라가거나 알리는지 진짜 서버와 화면을 이어 눌러 본다: node test/card-follow-check.js [화면을 남길 폴더]
// 브라우저(Edge)가 필요해 npm test 에는 넣지 않는다. 허브를 임시 폴더에 베끼고 화면도 그곳에 빌드하므로 web/dist 와 쓰는 서버는 그대로다. CLI 는 흉내라 토큰을 쓰지 않는다.
// 첫 카드는 진짜 명령 훅이 만든다. 나머지는 빨리 끝나게 같은 문제에 DB 로 적고 바뀌었다고 알린다. 하나가 어긋나도 끝까지 본다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { Store } from '../server/store/db.js';
import { openBrowser } from './browser.js';
import { copyHub } from './copy.js';
import { clear, makeLab, sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const pictures = process.argv[2];
const COMMAND = 'npm publish'; // 허용하지 않으므로 실행되지 않는다
const SCRIPT = `const hold = (api) => api.sleep(3_600_000);
export async function owner(api) {
  if (!/카드 시험/.test(api.prompt)) return hold(api);
  await api.tool('save_issue', { title: '카드 시험', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '된다' }] });
  await api.tool('delegate', { assignments: [{ to: '화면', goal: '화면의 일', rules: ['R1'], paths: ['src'], readOnly: false, checks: [] }] });
  await hold(api);
}
export async function lead(api) {
  const { existsSync } = await import('node:fs'); const { dirname, join } = await import('node:path');
  while (!existsSync(join(dirname(process.env.HUB_FAKE_SCRIPT), 'go'))) await api.sleep(50);
  await api.shell('${COMMAND}');
  await hold(api);
}`;
const LONG = Array.from({ length: 70 }, (_, index) => `${index + 1}번째 문단입니다. 읽던 자리가 그대로인지 봅니다.`).join('\n\n');
const DRAFT = '쓰던 글';

const began = Date.now();
const results = [];
const cleanups = [];
const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 따라가기 '));
const home = path.join(base, 'hub');
let browser = null;
let lab = null;
let long = 0; // 오너의 마지막 답변이 긴 문제
let short = 0; // 답할 것이 없는 다른 문제
const shot = async (name) => { if (pictures) { fs.mkdirSync(pictures, { recursive: true }); await browser.shot(path.join(pictures, `${name}.png`)); } };
async function check(what, work) {
  const at = () => `${((Date.now() - began) / 1000).toFixed(0)}초`;
  try { await work(); results.push(true); console.log(`✓ ${at()} ${what}`); } catch (error) {
    results.push(false);
    console.log(`✗ ${at()} ${what}\n    ${error.stack.split('\n').slice(0, 14).join('\n    ')}`);
    await shot(`실패 ${results.length}`).catch(() => {});
  }
}

// ── 서버 ──
const inDb = (work) => { const store = new Store(path.join(lab.data, 'hub.db')); try { return work(store); } finally { store.close(); } };
const nudge = (id) => lab.api(`/api/issues/${id}/models`, { models: {} }); // 바뀌었다고 화면에 알린다
const rootOf = (id) => lab.db("SELECT id FROM assignments WHERE issue_id = ? AND role = 'owner'", id)[0].id;
async function say(id, sender, text) { inDb((store) => store.insert('messages', { issue_id: id, sender, text, created_at: Date.now() })); await nudge(id); }
// 까닭은 훅이 만든 첫 카드의 것을 그대로 쓴다. 까닭마다 카드의 설명이 달라, 다른 글이면 진짜 카드와 높이가 다르다
async function danger() { const { reason } = lab.db("SELECT body_json FROM approvals WHERE kind = 'danger' ORDER BY id LIMIT 1")[0].body; inDb((store) => store.insert('approvals', { issue_id: long, assignment_id: rootOf(long), kind: 'danger', title: '배포', body: { command: COMMAND, reason, canRemember: false }, created_at: Date.now() })); await nudge(long); }
async function ask(...texts) { inDb((store) => { for (const text of texts) store.insert('questions', { issue_id: long, from_id: rootOf(long), kind: 'question', text, why: '애매함', options: ['가', '나'], created_at: Date.now() }); }); await nudge(long); }
const pending = () => lab.db("SELECT id FROM approvals WHERE issue_id = ? AND status = 'pending'", long);
// 답할 것이 없는 긴 문제를 새로 연 것처럼 만든다
async function fresh(at) {
  // 앞 장면에서 누른 답은 새 자료를 다 받은 뒤 남은 카드로 옮긴다(settle). 그 전에 새 카드를 만들면 그리로 끌려가므로 화면이 읽기를 마칠 때까지 기다린다
  await until(() => run('window.flying === 0 && performance.now() - window.landed > 700'), '화면이 읽기를 마침', 20_000);
  inDb((store) => { store.run("UPDATE approvals SET status = 'withdrawn' WHERE status = 'pending'"); store.run("UPDATE questions SET status = 'answered', answer = '가' WHERE status = 'open'"); });
  await nudge(long); await open(short); await open(long);
  await settled((seen) => !seen.cards.length && seen.note === null, '답할 것이 없는 문제');
  await scroll(at);
}

// ── 화면 ──
const run = (code) => browser.run(code);
const look = () => run(`(() => {
  const chat = document.querySelector('.chat'); const own = chat.getBoundingClientRect(); const active = document.activeElement; const below = document.querySelector('.below'); const text = document.querySelector('.composer textarea');
  const cards = [...chat.querySelectorAll('[data-todo]')].map((card) => { const at = card.getBoundingClientRect(); return { key: card.dataset.todo, whole: at.top >= own.top - 1 && at.bottom <= own.bottom + 1, head: at.top >= own.top - 1 && at.top < own.bottom, part: Math.round(Math.min(at.bottom, own.bottom) - Math.max(at.top, own.top)) }; });
  return { top: Math.round(chat.scrollTop), rest: Math.round(chat.scrollHeight - chat.clientHeight - chat.scrollTop), cards, note: below.querySelector('button')?.innerText.replace(/\\s+/g, ' ').trim() ?? null, told: below.textContent, role: below.getAttribute('role'),
    isWriting: active === text, draft: text.value, active: active.dataset.todo ?? active.closest('[data-todo]')?.dataset.todo ?? active.tagName, isCard: Boolean(active.dataset.todo), hash: location.hash };
})()`);
// 바뀐 뒤 조금 더 기다렸다가 다시 읽는다. 늦게 움직이거나 사라졌다 다시 뜨는 것을 놓치지 않는다
async function settled(fits, what) {
  let seen;
  await until(async () => { seen = await look(); return fits(seen); }, what, 20_000).catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(seen)}`); });
  await sleep(400);
  seen = await look();
  assert.ok(fits(seen), `${what}(잠시 뒤에도): ${JSON.stringify(seen)}`);
  return seen;
}
const count = (many, more = () => true) => (seen) => seen.cards.length === many && more(seen);
async function open(id) { await run(`location.hash = '#/issue/${id}'; true`); await until(() => run(`document.querySelector('.top .no')?.innerText.includes('${id}') && document.querySelector('.chat [data-answer]') !== null`), '문제 열림', 20_000); await sleep(150); }
async function scroll(to) { await run(`{ const chat = document.querySelector('.chat'); chat.scrollTop = ${to}; } true`); await sleep(150); }
const BOTTOM = 'chat.scrollHeight';
// 명령 확인 카드 하나와 질문 카드가 꼭 들어가고 spare 만큼 남는(음수면 모자란) 높이로 창을 바꾸고 맨 아래로 간다. 카드의 글이 바뀌어 높이가 달라져도 같은 장면을 본다
async function room(spare) {
  const size = await run(`(() => {
    const chat = document.querySelector('.chat'); const own = getComputedStyle(chat); const cards = [...chat.querySelectorAll('[data-todo]')].map((card) => card.getBoundingClientRect().height);
    return { width: innerWidth, height: Math.round(innerHeight - chat.clientHeight + 12 + cards[0] + parseFloat(own.rowGap) + cards.at(-1) + parseFloat(own.paddingBottom) + ${spare}) };
  })()`);
  await browser.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false });
  await sleep(300); await scroll(BOTTOM);}
async function write() { await run("document.querySelector('.composer textarea').focus(); true"); if (!(await look()).draft.includes(DRAFT)) await browser.send('Input.insertText', { text: DRAFT }); return (await look()).draft; }
// 알림이 온전히 보이고 대화·입력칸·단추 줄과 겹치지 않는지 본 다음 누른다
async function pressNote(times = 1) {
  const { at, ...seen } = await run(`(() => {
    const button = document.querySelector('.below button'); const box = button.getBoundingClientRect(); const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const hits = [...document.querySelectorAll('.chat, .composer, .tabs, .steps, .top')].filter((node) => { const other = node.getBoundingClientRect(); return other.width && other.bottom > box.top + 1 && other.top < box.bottom - 1 && other.right > box.left && other.left < box.right; }).map((node) => node.className);
    return { at, hits, inside: box.left >= 0 && box.right <= innerWidth && box.height >= 24, open: button.contains(document.elementFromPoint(at.x, at.y)), fits: document.documentElement.scrollWidth <= innerWidth };
  })()`);
  assert.deepEqual(seen, { hits: [], inside: true, open: true, fits: true }, '알림이 다른 것을 가리지 않는다');
  for (let turn = 1; turn <= times; turn += 1) for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: turn });
}

// ── 장면 ──
async function scenes() {
  await check('맨 아래를 볼 때: 진짜 명령 확인 카드까지 따라가고, 쓰던 글의 초점은 그대로다', async () => {
    await open(long); await scroll(BOTTOM); const draft = await write();
    fs.writeFileSync(path.join(lab.base, 'go'), '');
    await until(() => pending().length === 1, '훅이 물음', 60_000);
    const seen = await settled(count(1, ({ cards }) => cards[0].whole), '카드가 보인다');
    assert.deepEqual([seen.note, seen.isWriting, seen.draft, seen.role], [null, true, draft, 'status']);
    assert.match(seen.told, /새로 답할 것: 명령 확인/, '화면 읽기 프로그램에 알린다');
    await shot('1 맨 아래');
  });

  await check('카드를 보는 동안: 새 말이 와도 긴 답변의 첫머리로 튀지 않고, 이어서 생긴 질문까지 따라간다', async () => {
    await say(long, 'system', '담당이 이어서 일합니다');
    await browser.shows('담당이 이어서 일합니다'); await settled(count(1, ({ cards }) => cards[0].whole), '새 말이 와도 카드가 보인다');
    await ask('순서는?', '색은?');
    const seen = await settled(count(2, ({ cards }) => cards[1].whole), '질문 카드가 보인다');
    assert.deepEqual([seen.note, seen.isWriting], [null, true]);
    // 보던 두 카드 사이에 새 카드가 끼어들면 셋이 모두 들어오지 않는다. 밀려 나간 것은 위에 있다고 알리고, 새 카드와 보던 질문은 단추까지 온전히 보인다
    await room(70);
    try {
      await danger();
      const more = await settled(count(3, ({ cards, note }) => cards[1].whole && cards[2].whole && note), '새 카드와 보던 질문이 온전히 보인다');
      assert.ok(more.cards[0].part < 96, JSON.stringify(more)); assert.deepEqual([more.note, more.isWriting], ['↑ 위에 답할 것이 있습니다 · 명령 확인', true]);
      await shot('1 끼어든 카드');
      await pressNote(); const up = await settled(({ note, cards }) => note === null && cards[0].part >= 96, '위의 카드로 간다'); assert.equal(up.active, up.cards[0].key);
    } finally { await browser.send('Emulation.clearDeviceMetricsOverride'); }
  });

  await check('새 카드와 보던 카드가 함께 들어갈 자리가 없으면: 알림이 떠도 새 카드의 첫머리가 잘리지 않는다', async () => {
    await fresh(BOTTOM); await write(); await danger(); await ask('순서는?', '색은?'); await settled(count(2), '카드 둘');
    await room(-60);
    try {
      await settled(count(2, ({ cards, rest }) => rest === 0 && cards[1].whole), '맨 아래의 질문을 본다');
      await danger();
      const seen = await settled(count(3, ({ note }) => note), '밀려 나간 카드의 알림');
      assert.ok(seen.cards[1].whole && seen.cards[2].part >= 96, `새 카드는 온전히, 보던 질문은 이어서 보인다: ${JSON.stringify(seen)}`);
      assert.deepEqual([seen.note, seen.isWriting], ['↑ 위에 답할 것이 있습니다 · 명령 확인', true]);
      await shot('1 자리가 모자람');
    } finally { await browser.send('Emulation.clearDeviceMetricsOverride'); }
  });

  for (const [name, at] of [['맨 위를', 0], ['긴 답변의 중간을', 900]]) {
    await check(`${name} 읽을 때: 자리와 초점은 그대로이고, 알림을 누르면 카드로 간다`, async () => {
      await fresh(at); const draft = await write(); const before = (await look()).top; assert.equal(before, at);
      await danger();
      const one = await settled(count(1, ({ note }) => note), '알림');
      assert.deepEqual([one.top, one.note, one.isWriting, one.draft], [at, '↓ 아래에 답할 것이 있습니다 · 명령 확인', true, draft]);
      await ask('순서는?', '색은?');
      const two = await settled(count(2, ({ note }) => note?.includes('2개')), '카드 둘의 알림');
      assert.deepEqual([two.top, two.note], [at, '↓ 아래에 답할 것이 2개 있습니다']);
      await shot(`2 ${name}`);
      await pressNote(2); // 두 번 눌러도 그 자리에 온 카드의 단추가 눌리지 않는다
      const seen = await settled(({ note, cards }) => note === null && cards[0].part >= 96, '카드로 간다');
      assert.deepEqual([seen.active, seen.isCard, seen.hash, pending().length], [seen.cards[0].key, true, `#/issue/${long}`, 1], '초점은 단추가 아니라 카드에 있고, 아무것도 답하지 않았다');
      await shot(`3 ${name} 누른 뒤`);
    });
  }

  await check('카드에서 답하면 보던 문제에 머물고, 남은 카드로 초점이 간다', async () => {
    await sleep(400); await browser.press('거부');
    const left = await settled(count(1, ({ cards }) => cards[0].whole), '질문만 남는다');
    assert.deepEqual([left.note, left.active, left.hash], [null, left.cards[0].key, `#/issue/${long}`]);
    await browser.press('모두 추천대로');
    const none = await settled(count(0), '모두 답함'); assert.deepEqual([none.note, none.hash], [null, `#/issue/${long}`]);
  });

  await check('스스로 내려가 카드를 보면 알림이 사라지고 되풀이하지 않는다. 다른 기기에서 답해도 사라진다', async () => {
    await fresh(300); await danger(); await settled(({ note }) => note, '알림');
    await scroll(BOTTOM); await settled(({ note }) => note === null, '보면 사라진다');
    await scroll(300); await settled(({ note, top }) => note === null && top === 300, '이미 본 카드는 다시 알리지 않는다');
    await danger(); const seen = await settled(count(2, ({ note }) => note), '새 카드만 알린다');
    assert.deepEqual([seen.top, seen.note], [300, '↓ 아래에 답할 것이 있습니다 · 명령 확인']);
    for (const { id } of pending()) await lab.api(`/api/approvals/${id}`, { approve: false });
    const none = await settled(count(0, ({ note }) => note === null), '답하면 사라진다'); assert.deepEqual([none.top, none.hash], [300, `#/issue/${long}`]);
  });

  await check('질문에 답을 쓰는 중에 그 위로 다른 카드가 끼어들어도 쓰던 칸이 제자리에 있다', async () => {
    await fresh(BOTTOM); await ask('첫째는?', '둘째는?', '셋째는?', '넷째는?'); await settled(count(1), '질문'); await browser.press('직접 쓰기');
    const field = () => run("(() => { const own = document.querySelector('.chat').getBoundingClientRect(); const node = document.activeElement; const at = node.getBoundingClientRect(); return { is: node.matches('[data-question] input'), value: node.value, y: Math.round(at.top - own.top), shown: at.top >= own.top && at.bottom <= own.bottom }; })()");
    await until(async () => (await field()).is, '쓰는 칸'); await browser.send('Input.insertText', { text: '내 답' });
    await scroll(`${BOTTOM} - chat.clientHeight - 120`);
    const before = await field(); assert.ok(before.shown, JSON.stringify(before));
    await danger(); await settled(count(2), '끼어든 카드');
    const after = await field();
    assert.deepEqual([after.is, after.value, after.shown], [true, '내 답', true]); assert.ok(Math.abs(after.y - before.y) <= 2, JSON.stringify([before, after]));
    await scroll(BOTTOM); if ((await field()).shown) { await danger(); await settled(count(3), '맨 아래에서 또 끼어든 카드'); assert.ok((await field()).shown, '맨 아래에서도 쓰던 칸을 밀어내지 않는다'); }
  });

  await check('카드가 있는 문제를 열면 전처럼 답변의 첫머리를 보이며 알리고, 눌러 들어오면 카드로 간다', async () => {
    await fresh(0); await danger(); await settled(count(1), '카드'); await open(short);
    const other = await look(); assert.deepEqual([other.cards.length, other.note], [0, null], '앞 문제의 알림이 남지 않는다');
    await open(long); const opened = await settled(count(1, ({ note }) => note), '알림');
    const head = await run("(() => { const own = document.querySelector('.chat').getBoundingClientRect(); return Math.round([...document.querySelectorAll('[data-answer]')].at(-1).getBoundingClientRect().top - own.top); })()");
    assert.ok(Math.abs(head - 12) <= 2 && opened.rest > 300, `답변의 첫머리 ${head}`);
    await open(short); await run("[...document.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') ?? '').startsWith('다음 답할 것')).click(); true");
    const came = await settled(count(1, ({ cards }) => cards[0].whole), '카드가 보인다');
    assert.deepEqual([came.note, came.active, came.isCard], [null, came.cards[0].key, false], '전처럼 카드의 첫 단추에 초점이 있다');
  });

  await check('한글을 조합하는 중에 카드가 생겨도 조합이 끊기지 않는다', async () => {
    await fresh(BOTTOM); const draft = await write();
    await browser.send('Input.imeSetComposition', { text: '하', selectionStart: 1, selectionEnd: 1 });
    await run("window.ends = 0; document.querySelector('.composer textarea').addEventListener('compositionend', () => { window.ends += 1; }); true");
    await danger(); await settled(count(1, ({ cards }) => cards[0].whole), '카드가 보인다');
    assert.equal(await run('window.ends'), 0); await browser.send('Input.insertText', { text: '한' });
    const seen = await look(); assert.ok(seen.isWriting && seen.draft.length === draft.length + 1 && seen.draft.includes('한'), JSON.stringify(seen.draft));
  });

  await check('휴대폰 폭: 위를 읽으면 알림이 아무것도 가리지 않고, 맨 아래에서는 따라간다', async () => {
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    try {
      await fresh(600); const draft = await write(); await danger();
      const one = await settled(count(1, ({ note }) => note), '알림'); assert.deepEqual([one.top, one.isWriting, one.draft], [600, true, draft]);
      await ask('순서는?'); await settled(({ note }) => note?.includes('2개'), '알림 둘'); await shot('4 휴대폰 알림');
      await pressNote(); const came = await settled(({ cards }) => cards[0].whole, '카드로 간다');
      assert.deepEqual([came.active, came.isCard], [came.cards[0].key, true]); await shot('5 휴대폰 카드');
      // 화면이 낮아 둘째 카드가 아직 안 보이면 그것만 이어서 알리고, 한 번 더 누르면 그리로 간다. 둘 다 보이면 알림이 없다
      assert.equal(came.note, came.cards[1].part >= 96 ? null : '↓ 아래에 답할 것이 있습니다 · 질문 1개');
      if (came.note) { await pressNote(); const next = await settled(({ note, cards }) => note === null && cards[1].head && cards[1].part >= 96, '남은 카드의 첫머리로 간다'); assert.deepEqual([next.active, next.isCard], [next.cards[1].key, true]); }
      await fresh(BOTTOM); await danger(); await settled(count(1, ({ note, cards }) => note === null && cards[0].whole), '맨 아래에서 따라간다');
    } finally { await browser.send('Emulation.setTouchEmulationEnabled', { enabled: false }); await browser.send('Emulation.clearDeviceMetricsOverride'); }
  });

  await check('새 카드 없이 새 답변만 오면 전처럼 그 첫머리를 보이고 알리지 않는다', async () => {
    await open(short); await say(short, 'owner', LONG); await browser.shows('70번째 문단');
    const seen = await settled(({ rest, top }) => rest > 300 && top > 0, '첫머리'); assert.deepEqual([seen.note, seen.told], [null, '']);
  });

  await check('화면에서 난 오류가 없다', async () => assert.deepEqual(browser.errors, []));
}

try {
  copyHub(home);
  await build({ root: path.join(ROOT, 'web'), configFile: path.join(ROOT, 'web', 'vite.config.js'), logLevel: 'error', build: { outDir: path.join(home, 'web', 'dist'), emptyOutDir: true } });
  lab = await makeLab({ after: (work) => cleanups.push(work) }, { script: SCRIPT, home });
  await lab.setup();
  [long, short] = [await lab.ask('카드 시험'), await lab.ask('다른 것')];
  browser = await openBrowser(path.join(lab.base, 'edge'));
  await browser.open(lab.url);
  await browser.shows('서버 재시작', 30_000);
  await run('{ const read = window.fetch; window.flying = 0; window.landed = 0; window.fetch = (...args) => { window.flying += 1; return read(...args).finally(() => { window.flying -= 1; window.landed = performance.now(); }); }; } true');
  await lab.waitFor(long, '화면', 'running', 60_000);
  await say(long, 'owner', LONG); await say(short, 'owner', '짧은 답');
  await scenes();
} catch (error) { results.push(false); console.log('✗ 도중에 멈춤', error); }
await browser?.close();
// 붐비면 브라우저의 곁 프로세스가 남아 폴더를 붙든다. 이 시험의 폴더로 뜬 것만 끈다
if (lab && process.platform === 'win32') spawnSync('powershell.exe', ['-NoProfile', '-Command', `foreach ($turn in 1..10) { $left = Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(lab.base)}*' }; if (-not $left) { break }; $left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 300 }`], { windowsHide: true });
for (const work of [...cleanups, () => clear(base)]) await work().catch((error) => console.log(`  정리하지 못함: ${error.message}`));
const bad = results.filter((ok) => !ok).length;
console.log(`\n확인 ${results.length}개 · 어긋남 ${bad}개 · ${((Date.now() - began) / 1000).toFixed(0)}초`);
process.exit(bad ? 1 : 0); // 사라지지 않은 브라우저를 기다리느라 끝나지 않는 일이 없게 한다
