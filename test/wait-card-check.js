// 한도 카드와 실패 카드의 '지금 다시 해 보기' 와 '다른 모델로 이어 가기' 를 진짜 화면에서 본다: node test/wait-card-check.js [화면을 남길 폴더]
// 브라우저(Edge)가 필요해 npm test 에는 넣지 않는다. 허브를 임시 폴더에 베끼고 화면도 그곳에 빌드하므로 web/dist 와 쓰는 서버는 그대로다. 진짜 AI 는 부르지 않아 토큰을 쓰지 않는다.
// 셋을 함께 돌린다. 화면만(watch): 서버의 답을 브라우저 안에서 흉내 내어 세 너비의 모양을 본다. 진짜 서버와 이어서(real): AI 만 대본이고, 누르면 서버가 실제로 시험하고 옮기는지 본다.
// 맡긴 일(below): 같은 방법으로, 담당과 작업자의 실패와 서비스·로그인 기다림을 실패 카드와 배정 창에서 옮긴다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { markPrepared } from '../scripts/prepare.js';
import { openBrowser } from './browser.js';
import { copyHub } from './copy.js';
import { makeLab, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

const WEB = path.join(import.meta.dirname, '..', 'web');
const LOST = '지금까지의 대화 내용은 이어지지 않습니다. 맡은 일, 지금까지 한 일의 기록, 고친 파일, 아직 전하지 않은 말과 답은 이어받습니다';
const KEPT = '대화가 그대로 이어집니다';
const [PROBE, SWITCH, MOVE] = ['지금 다시 해 보기', '다른 모델로 이어 가기', '이 모델로 이어 가기'];
const [CLAUDE, TEST] = ['[role=group][aria-label="Claude 사용량"]', '[role=group][aria-label="시험용 사용량"]'];
const [LIMIT, FAILED, DETAIL] = ['.box.lim', '.box.bad', '.detail'];
const [RETRY, SMALLER, HALT] = ['다시 시도', '범위 줄여 다시', '여기서 멈추기'];
const SCREENS = [['PC', 1400, 900, false], ['휴대폰', 390, 844, true], ['작은 휴대폰', 320, 640, true]];

// 화면이 뜨기 전에 넣는 흉내. 정한 것은 새로고침해도 남는다. items: 배정 번호 → 덮어쓸 칸, onProbe: 시험해 달라고 하면 이어서 덮어쓸 것
const FAKE = `(() => {
  const real = window.fetch;
  const read = () => JSON.parse(localStorage.getItem('fake') ?? '{"items":{},"sent":[]}');
  window.fetch = async (url, options) => {
    const place = new URL(url, location.href).pathname;
    if (options?.method === 'POST' && /\\/(probe|switch-model)$/.test(place)) {
      const fake = read();
      fake.sent.push([place, JSON.parse(options.body)]);
      if (place.endsWith('/probe')) Object.assign(fake.items, fake.onProbe);
      localStorage.setItem('fake', JSON.stringify(fake));
      await new Promise((resolve) => setTimeout(resolve, 300));
      return Response.json({ ok: true });
    }
    const response = await real(url, options);
    if (!response.ok || !/^\\/api\\/(state|issues\\/\\d+)$/.test(place)) return response;
    const view = await response.json();
    if (place === '/api/state') view.logins = { claude: { ok: true }, codex: { ok: true }, fake: { ok: true } };
    const { items } = read();
    view.assignments = view.assignments?.map(({ probe, canSwitch, ...item }) => ({ ...item, ...items[item.id] }));
    return Response.json(view);
  };
})()`;

const pictures = process.argv[2];
if (pictures) fs.mkdirSync(pictures, { recursive: true });
const began = Date.now();
const cleanups = [];
const browsers = [];
let bad = 0;
const check = (ok, text, detail = '') => { if (!ok) bad += 1; console.log(`${ok ? '✓' : '✗'} ${((Date.now() - began) / 1000).toFixed(0)}초 ${text}${ok || !detail ? '' : `\n    ${detail}`}`); };
// 브라우저의 자료. 바쁜 PC 에서는 끝낸 브라우저도 한참 뒤에야 사라져 이 폴더를 쥐고 있다. 허브의 폴더와 따로 두어 허브 정리가 그것을 기다리지 않게 한다
const profiles = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-wait-card-'));
const page = path.join(profiles, 'page'); // 지금 코드로 빌드한 화면
// 허브를 베끼고 빌드한 화면을 넣는다. after 는 서버를 끈 뒤에 베낀 것을 지운다
function newHub() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pgah-wait-hub-'));
  const hub = copyHub(home);
  fs.cpSync(page, path.join(home, 'web', 'dist'), { recursive: true });
  markPrepared(home);
  const after = (work) => cleanups.push(async () => { await work(); await until(() => { try { fs.rmSync(home, { recursive: true, force: true }); return true; } catch { return false; } }, '베낀 허브 지우기', 15_000); });
  return { home, hub, after };
}
async function closeBrowsers() {
  await Promise.all(browsers.map((browser) => browser.close()));
  const gone = await until(() => { try { fs.rmSync(profiles, { recursive: true, force: true }); return true; } catch { return false; } }, '브라우저 자료 지우기', 5000).catch(() => false);
  if (!gone) console.log(`브라우저가 아직 쥐고 있어 지우지 못한 임시 폴더: ${profiles}`);
}

// 배정 셋이 한도에 막힌 문제와 오너가 실패한 문제를 만든다
async function prepare(lab) {
  // 두 AI 를 먼저 한 시간 막아 두어 아무 AI 도 돌지 않는다. 카드가 보는 것은 배정의 상태뿐이라 멈춘 배정은 자료에 바로 만든다.
  // 시험용 AI 는 언제 충전되는지 모르고 Claude 는 안다
  const [now, hour] = [Date.now(), Date.now() + 3_600_000];
  lab.db("INSERT INTO limits (provider, scope, kind, probe_at, created_at) VALUES ('fake', '*', 'limit', ?, ?)", hour, now);
  lab.db("INSERT INTO limits (provider, scope, kind, resets_at, created_at) VALUES ('claude', '*', 'limit', ?, ?)", hour, now);
  const [issue, failedIssue] = [await lab.ask('고쳐 줘'), await lab.ask('이것도 고쳐 줘')];
  const ownerOf = (id) => lab.db("SELECT id FROM assignments WHERE role = 'owner' AND issue_id = ?", id)[0].id;
  const [owner, root] = [ownerOf(issue), ownerOf(failedIssue)];
  lab.db("UPDATE assignments SET status = 'waiting_children', hold = NULL, hold_ref = NULL, provider = 'fake', model = 'fake' WHERE id = ?", owner);
  const hold = (name, provider, model) => lab.db("INSERT INTO assignments (issue_id, parent_id, role, name, goal, status, limit_at, provider, model, created_at, updated_at) VALUES (?, ?, 'lead', ?, ?, 'waiting_limit', ?, ?, ?, ?, ?) RETURNING id", issue, owner, name, `${name} 의 일`, now, provider, model, now, now)[0].id;
  const [first, second, other] = [hold('화면', 'claude', 'haiku'), hold('서버', 'claude', 'haiku'), hold('문서', 'fake', 'fake')];
  lab.db("UPDATE assignments SET status = 'failed', hold = NULL, hold_ref = NULL, provider = 'claude', model = 'haiku', reason = '시험으로 실패', ended_at = ? WHERE id = ?", now, root);
  return { issue, first, second, other, failedIssue, root };
}

// 화면 하나와, 그것을 읽고 누르는 도구. source 는 화면이 뜨기 전에 넣을 흉내다
async function openPage(url, [name, width, height, mobile], source = null) {
  const browser = await openBrowser(path.join(profiles, name));
  browsers.push(browser);
  if (source) await browser.send('Page.addScriptToEvaluateOnNewDocument', { source });
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.open(url);
  await until(() => browser.run('document.readyState === "complete" && location.href.startsWith("http")').catch(() => false), '화면 열기');
  const { run } = browser;
  const words = (place) => run(`document.querySelector(${JSON.stringify(place)})?.innerText ?? ''`);
  const has = (place, text, ms = 8000) => until(async () => (await words(place)).includes(text), text, ms).then(() => true, () => false);
  const button = (place, label) => `[...document.querySelectorAll(${JSON.stringify(`${place} button`)})].find((item) => item.innerText.trim() === ${JSON.stringify(label)})`;
  // 'on' 누를 수 있음, 'off' 막힘, null 없음
  const state = (place, label) => run(`(() => { const item = ${button(place, label)}; return item ? (item.disabled || item.getAttribute('aria-disabled') === 'true' ? 'off' : 'on') : null; })()`);
  const press = async (place, label, times = 1) => {
    const at = await until(() => run(`(() => { const item = ${button(place, label)}; if (!item) return null; item.scrollIntoView({ block: 'center' }); const box = item.getBoundingClientRect(); const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }; return item.contains(document.elementFromPoint(at.x, at.y)) ? at : null; })()`), `${name}: 단추 ${label}`, 8000);
    for (let count = 1; count <= times; count += 1) for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: count });
  };
  const pick = async (place, model) => {
    await run(`document.querySelector(${JSON.stringify(`${place} .pick`)}).querySelector('button, [role=combobox]').click()`);
    // 입력칸의 모델 목록은 닫혀 있어도 그려져 있어, 보이는 것만 고른다
    await until(() => run(`(() => { const item = [...document.querySelectorAll('[role=option]')].find((one) => one.checkVisibility() && one.innerText.trim().startsWith(${JSON.stringify(model)})); item?.click(); return Boolean(item); })()`), `${name}: 고를 모델 ${model}`, 8000);
  };
  // 문제를 새로 열고 두 카드 가운데 하나나 place 가 보일 때까지 기다린다
  const show = async (id, place = '.box.lim, .box.bad') => {
    await run(`location.hash = '#/issue/${id}'; window.old = true; setTimeout(() => location.reload()); true`);
    await until(() => run(`!window.old && Boolean(document.querySelector(${JSON.stringify(place)}))`).catch(() => false), `${name}: 문제 #${id} 의 카드`, 15_000);
  };
  // 문제를 새로 열고 조직도에서 배정 하나의 창을 연다. 휴대폰은 조직도부터 꺼낸다
  const detail = async (id, assignment) => {
    await show(id, '.mine');
    if (mobile) await run("[...document.querySelectorAll('button')].find((item) => item.innerText.trim().startsWith('조직도 · 파일')).click()");
    await until(() => run(`(() => { const item = [...document.querySelectorAll('.node .open')].find((one) => one.innerText.includes('배정 #${assignment}')); item?.click(); return Boolean(item); })()`), `${name}: 조직도의 배정 #${assignment}`, 8000);
    await until(async () => (await words(DETAIL)).includes('맡은 일'), `${name}: 배정 #${assignment} 의 창`, 8000);
  };
  const resize = (to) => browser.send('Emulation.setDeviceMetricsOverride', { width: to, height, deviceScaleFactor: 1, mobile });
  // 카드와 창 안의 것이 그 밖으로 나가거나 화면이 옆으로 밀리지 않는지. 소리로만 읽는 1px 이름표는 뺀다
  const look = async (what) => {
    const out = await run(`(() => {
      const out = [...document.querySelectorAll('.box.lim, .box.bad, .detail')].flatMap((box) => { const edge = box.getBoundingClientRect(); return [...box.querySelectorAll('*')].filter((item) => { const at = item.getBoundingClientRect(); return at.width > 1 && (at.right > edge.right + 1 || at.left < edge.left - 1); }).map((item) => item.innerText || item.className); });
      const chat = document.querySelector('.chat');
      if (chat.scrollWidth > chat.clientWidth || document.documentElement.scrollWidth > innerWidth) out.push('화면이 옆으로 밀림');
      return out.join(' / ');
    })()`);
    check(!out, `${name} ${what}: 카드 밖으로 넘치는 것이 없다`, out);
    if (pictures) await browser.shot(path.join(pictures, `${name} ${what}.png`));
  };
  // 가장 좁은 휴대폰(320)의 모양까지 본다
  const looks = async (what) => { await look(what); if (!mobile) return; await resize(320); await sleep(300); await look(`${what} 320`); await resize(width); await sleep(300); };
  return { browser, run, words, has, state, press, pick, show, detail, look, looks };
}

// ── 화면만 ── 너비 하나를 제 브라우저로 본다. 보내는 것은 모두 브라우저 안에서 흉내 내므로 함께 돌아도 섞이지 않는다
async function watch(lab, making, screen) {
  const [name] = screen;
  const { browser, run, words, has, state, press, pick, look, show: open } = await openPage(lab.url, screen, FAKE);
  const { issue, first, second, other, failedIssue, root } = await making;
  const sent = () => run("JSON.parse(localStorage.getItem('fake')).sent");
  const sentAll = async () => { await until(async () => (await sent()).length, '보낸 것', 8000).catch(() => {}); return sent(); };
  const show = async (id, items, more = {}) => { await run(`localStorage.setItem('fake', ${JSON.stringify(JSON.stringify({ items, sent: [], ...more }))}); true`); await open(id); };

  const idle = { trying: false, againAt: null, failed: null };
  const items = { [first]: { probe: idle, canSwitch: true }, [second]: { probe: idle, canSwitch: false }, [other]: { probe: idle, canSwitch: true } };
  const trying = { [first]: { mark: 'run', status: 'running', resetsAt: null, canSwitch: false, probe: { ...idle, trying: true } }, [second]: { canSwitch: false, probe: { ...idle, trying: true } } };
  const dropped = (againAt) => { const probe = { trying: false, againAt, failed: { at: Date.now(), why: '아직 사용량이 다 찬 상태입니다' } }; return { ...items, [first]: { probe, canSwitch: true }, [second]: { probe, canSwitch: false } }; };

  // ── 서버의 새 칸이 아직 없을 때 ──
  await show(issue, {});
  check(await has(LIMIT, '사용량이 다 찼습니다') && await state(LIMIT, PROBE) === null && await state(LIMIT, SWITCH) === null && !(await words(LIMIT)).includes(PROBE), `${name}: 앞 버전의 서버면 한도 카드가 그대로 보이고 쓸 수 없는 단추와 안내는 없다`, await words(LIMIT));
  await show(failedIssue, {});
  check(await state(FAILED, '다시 시도') === 'on' && await state(FAILED, SWITCH) === null, `${name}: 앞 버전의 서버면 실패 카드에 '다시 시도' 만 있다`, await words(FAILED));

  // ── 다른 모델로 이어 가기 ──
  await show(issue, items);
  check(await state(CLAUDE, PROBE) === 'on' && await state(TEST, PROBE) === 'on' && await state(CLAUDE, SWITCH) === 'on' && await state(TEST, SWITCH) === 'on', `${name}: 회사마다 두 단추가 따로 있다`, await words(LIMIT));
  check((await words(LIMIT)).includes('크레딧을 더 산 뒤') && !(await words(LIMIT)).includes('하실 일은 없습니다'), `${name}: 크레딧을 더 샀을 때 누르면 된다고 알린다`, await words(LIMIT));
  await look('한도');
  await press(CLAUDE, SWITCH);
  check(await has(CLAUDE, '모델을 골라 주세요') && await state(CLAUDE, MOVE) === 'off' && (await words(CLAUDE)).includes('나머지는 그대로 기다립니다'), `${name}: 고르기 전에는 옮길 수 없다`, await words(CLAUDE));
  await pick(CLAUDE, 'GPT');
  check(await has(CLAUDE, LOST) && await state(CLAUDE, MOVE) === 'on' && !(await sent()).length, `${name}: 다른 회사를 고르면 옮기기 전에 잃는 것과 이어받는 것을 알리고, 고르기만 해서는 보내지 않는다`, await words(CLAUDE));
  await look('다른 회사');
  await pick(CLAUDE, 'Claude Sonnet');
  check(await has(CLAUDE, KEPT) && !(await words(CLAUDE)).includes('이어지지 않습니다'), `${name}: 같은 회사면 대화가 이어진다고 알린다`, await words(CLAUDE));
  await press(CLAUDE, MOVE);
  const moved = await sentAll();
  check(moved.length === 1 && moved[0][0] === `/api/issues/${issue}/switch-model` && moved[0][1].model.id === 'claude-sonnet' && String(moved[0][1].assignmentIds) === String(first), `${name}: 확인을 누르면 옮길 수 있는 배정만 고른 모델로 보낸다`, JSON.stringify(moved));

  // ── 지금 다시 해 보기 ──
  await show(issue, items, { onProbe: trying });
  await press(CLAUDE, PROBE, 3);
  check(await has(CLAUDE, '지금 되는지 해 보는 중입니다') && await state(CLAUDE, '해 보는 중') === 'off' && await state(CLAUDE, SWITCH) === null, `${name}: 누르면 '해 보는 중' 이 되고 단추가 막힌다`, await words(LIMIT));
  await sleep(500);
  const probed = await sent();
  check(probed.length === 1 && /^\/api\/assignments\/\d+\/probe$/.test(probed[0][0]), `${name}: 세 번 눌러도 한 번만 보낸다`, JSON.stringify(probed));
  check(await state(TEST, PROBE) === 'on', `${name}: 다른 회사의 한도는 따로 해 볼 수 있다`, await words(TEST));
  await look('해 보는 중');
  await show(issue, dropped(Date.now() + 8000));
  check(await has(CLAUDE, '아직 안 됩니다. 까닭: 아직 사용량이 다 찬 상태입니다') && /원래대로 .*\d\d:\d\d 충전을 기다립니다/.test(await words(CLAUDE)), `${name}: 떨어지면 까닭과 원래의 충전 시각으로 돌아갔다고 알린다`, await words(CLAUDE));
  check(await state(CLAUDE, PROBE) === 'off' && /\d초 뒤에 다시 누를 수 있습니다/.test(await words(CLAUDE)), `${name}: 떨어진 직후에는 막히고 언제 다시 누를 수 있는지 알린다`, await words(CLAUDE));
  await look('떨어짐');
  check(await until(async () => await state(CLAUDE, PROBE) === 'on', '다시 누를 수 있음', 12_000).catch(() => false) && !(await words(CLAUDE)).includes('뒤에 다시 누를'), `${name}: 쉬고 나면 저절로 다시 누를 수 있다`, await words(CLAUDE));
  // 한도가 하나이고 충전 시각을 안다. 할 일이 없다는 말과 새 단추가 어긋나지 않아야 한다
  await show(issue, { ...items, [other]: { mark: 'wait' } });
  check(/꼭 하실 일은 없습니다\. 크레딧을 더 샀다면 '지금 다시 해 보기' 를 누르세요/.test(await words(LIMIT)) && !(await words(LIMIT)).includes('충전해 주세요'), `${name}: 시각을 아는 한도는 기다려도 되고, 크레딧을 더 샀으면 누르라고 한다`, await words(LIMIT));

  // ── 실패 카드 ──
  await show(failedIssue, { [root]: { probe: null, canSwitch: true } });
  check(await state(FAILED, '다시 시도') === 'on' && await state(FAILED, PROBE) === null, `${name}: 실패 카드에 '다시 시도' 가 그대로 있다`, await words(FAILED));
  await press(FAILED, SWITCH);
  await pick(FAILED, 'GPT');
  check(await has(FAILED, LOST) && !(await sent()).length, `${name}: 실패 카드도 옮기기 전에 알린다`, await words(FAILED));
  await look('실패');
  await press(FAILED, MOVE);
  const gone = await sentAll();
  check(gone.length === 1 && gone[0][0] === `/api/issues/${failedIssue}/switch-model` && gone[0][1].model.id.startsWith('gpt') && String(gone[0][1].assignmentIds) === String(root), `${name}: 실패한 배정을 고른 모델로 보낸다`, JSON.stringify(gone));
  check(!browser.errors.length, `${name}: 화면에서 난 오류가 없다`, browser.errors.join('\n'));
}

// ── 진짜 서버와 이어서 ── 흉내 내는 것은 AI 뿐이다. 주소, 한도, 시험, 옮기기, 이어받기는 진짜 서버의 것이다
const REST_MS = 6000;
// 베낀 허브에서 Claude·Codex 의 실행기 자리에 대본을 끼운다. 그래서 진짜 AI 는 부를 수 없다. 로그인과 CLI 버전도 묻지 않는다.
// 떨어진 뒤 쉬는 시간(1분)은 줄인다. 1분을 지키는지는 wait-now.test.js 가 본다
function scriptedHub() {
  const { home, hub, after } = newHub();
  const swap = (name, from, to) => hub.edit(name, (text) => { if (text.split(from).length !== 2) throw new Error(`${name} 에서 바꿀 곳을 찾지 못함: ${from}`); return text.replace(from, () => to); });
  swap('server/runner/runner.js', 'const ADAPTERS = { claude, codex, ', `const acted = (ctx, built) => ({ ...built, env: { ...built.env, LAB_AI: \`\${ctx.provider}/\${ctx.model}\` } });
const actor = (id) => ({ ...fake, id, start: (ctx) => acted(ctx, fake.start(ctx)), resume: (ctx, session) => acted(ctx, fake.resume(ctx, session)) });
const ADAPTERS = { claude: actor('claude'), codex: actor('codex'), `);
  swap('server/runner/runner.js', 'this.precheck.hold(provider)', 'null');
  swap('server/runner/logins.js', 'await Promise.all([claude(ask), codex(ask)])', '[{ ok: true }, { ok: true }]');
  swap('server/core/limits.js', 'const REST_MS = 60_000;', `const REST_MS = ${REST_MS};`);
  return { home, after };
}

// 모델마다 무엇을 할지는 .mode 파일이 정한다. do: full(한도에 걸림), hold(답 없이 버팀), fatal(실패), service·login(서비스나 로그인을 기다림), 없으면 끝까지 한다. work 면 멈추기 전에 일을 조금 한다.
// 받은 글은 .calls 에 적는다. 맡긴 일이 실패하면 오너는 사용자에게 올리고, 사용자가 거기서 멈추면 보고하고 끝낸다
const SCRIPT = `import fs from 'node:fs';
${OWNER.replace('export async function owner', 'async function plan')}
const at = process.env.HUB_FAKE_SCRIPT;
const ai = process.env.LAB_AI ?? 'fake';
const mode = () => { try { return JSON.parse(fs.readFileSync(at + '.mode', 'utf8'))[ai] ?? {}; } catch { return { do: 'hold' }; } };
async function meet(api) {
  fs.appendFileSync(at + '.calls', JSON.stringify({ ai, role: api.role, session: api.session, prompt: api.prompt }) + '\\n');
  let now = mode();
  while (now.do === 'hold') { await api.sleep(50); now = mode(); }
  if (now.do && now.work) { api.say('원인은 낡은 값이다'); if (/목표: 화면 일/.test(api.prompt)) await api.edit('src/note.txt', '고침 ' + Date.now()); } // 앞 문제에서 쓴 것과 같으면 바뀐 것이 없다
  if (['fatal', 'service', 'login'].includes(now.do)) api.crash('대본이 멈춤: ' + now.do, now.do);
  if (now.do !== 'full') return;
  fs.writeSync(1, JSON.stringify({ kind: 'notice', text: '한도', limit: { scope: now.scope ?? '*', window: null, resetsAt: now.at ?? null } }) + '\\n');
  process.exit(1);
}
export async function owner(api) {
  await meet(api);
  if (ai !== 'fake') { await api.tool('save_issue', { title: '시험', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] }); return void await api.tool('report', { result: 'done', summary: '옮겨서 끝냈습니다' }); }
  if (/하나 고쳐/.test(api.prompt)) job.one = true;
  const lost = /\\[실패 #(\\d+)/.exec(api.prompt);
  if (lost) return void await api.tool('raise_failure', { id: Number(lost[1]), cause: '이 모델로는 할 수 없습니다', smaller: job('화면', ['src'], { goal: '줄인 일' }) });
  if (/실패를 다시 하는 안/.test(api.prompt)) return void await api.tool('report', { result: 'blocked', summary: '여기서 멈췄습니다' });
  await plan(api);
}
export async function lead(api) {
  await meet(api);
  for (const [, id] of api.prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(id) });
  api.say('이어서 한다'); await api.sleep(1000); await api.tool('report', done('끝냄'));
}
export const worker = lead;`
  .replace("[job('화면', ['src'])]", "job.one ? [job('화면', ['src'])] : [job('화면', ['src']), job('화면', ['test'], { goal: '시험 일' })]");
const hhmm = (at) => { const day = new Date(at); return `${String(day.getHours()).padStart(2, '0')}:${String(day.getMinutes()).padStart(2, '0')}`; };

const OPUS = 'claude/opus'; // 담당에게 고른 모델
// 대본이 도는 허브를 켜고 screens 를 모두 잇는다
async function connect(screens) {
  const { home, after } = scriptedHub();
  const lab = await makeLab({ after }, { home, script: SCRIPT });
  const file = (name) => path.join(lab.base, `script.mjs.${name}`);
  const mode = (value) => fs.writeFileSync(file('mode'), JSON.stringify(value)); // 쓰다 만 것을 읽은 대본은 다시 읽는다
  const calls = () => { try { return fs.readFileSync(file('calls'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; } };
  mode({});
  const opening = Promise.all(screens.map((screen) => openPage(lab.url, screen)));
  await lab.setup({ 화면: ['src', 'test'] }, { owner: { id: 'fake' }, lead: { id: 'claude-opus', effort: null }, worker: { id: 'fake' } });
  const [pc, phone] = await opening;
  const own = (issue, role = 'lead') => lab.db('SELECT id, status, hold, provider, model FROM assignments WHERE role = ? AND issue_id = ? ORDER BY id', role, issue);
  const runs = (after = 0) => lab.db("SELECT id, assignment_id, provider, model, session_id, resumed, started_at FROM runs WHERE provider <> 'fake' AND id > ? ORDER BY id", after);
  const ended = (issue) => until(() => own(issue, 'owner')[0].status === 'reported', `문제 #${issue} 가 끝남`, 30_000).then(() => true, () => false);
  const noCard = (page) => until(() => page.run("!document.querySelector('.box.lim, .box.bad')"), '카드가 사라짐', 10_000).then(() => true, () => false);
  const seen = async () => `PC: ${await pc.words('.chat')}\n    휴대폰: ${await phone.words('.chat')}`;
  return { lab, mode, calls, pc, phone, own, runs, ended, noCard, seen };
}

async function real() {
  const { lab, mode, calls, pc, phone, own, runs, ended, noCard, seen } = await connect([['이은 PC', 1400, 900, false], ['이은 휴대폰', 390, 844, true]]);
  const T = Date.now() + 3_600_000;
  const lastRun = () => runs().at(-1)?.id ?? 0;
  const limits =() => lab.db('SELECT * FROM limits WHERE active = 1');
  const isHeld = (item) => item.status === 'waiting_limit' || item.hold === 'limit';
  const allHeld = (issue, count) => until(() => { const list = own(issue); return list.length === count && list.every(isHeld); }, `문제 #${issue} 의 배정 ${count}개가 한도를 기다림`)
    .catch((error) => { throw new Error(`${error.message}\n${JSON.stringify({ 배정: lab.db('SELECT id, role, name, status, hold, reason, provider, model FROM assignments WHERE issue_id = ?', issue), 실행: lab.db('SELECT id, assignment_id, provider, model, status, outcome, error FROM runs WHERE issue_id = ?', issue), 카드: lab.db('SELECT kind, status, title FROM approvals WHERE issue_id = ?', issue), 거절: lab.db("SELECT json_extract(data_json, '$.text') AS text FROM events WHERE kind = 'tool_result' AND is_error = 1"), 받은_글: calls().length }, null, 1)}\n${lab.stderr}`); });

  // ── 지금 다시 해 보기 ── 한 문제는 일하다 걸렸고, 다른 문제는 시작도 못 했다. 같은 한도다
  mode({ [OPUS]: { do: 'full', work: true, at: T } });
  const one = await lab.ask('둘 고쳐 줘');
  await allHeld(one, 2);
  const two = await lab.ask('둘 더 고쳐 줘');
  await allHeld(two, 2);
  await Promise.all([pc.show(one), phone.show(two)]);
  check(await pc.state(LIMIT, PROBE) === 'on' && await phone.state(LIMIT, PROBE) === 'on' && (await pc.words(LIMIT)).includes(hhmm(T)), '진짜 서버: 충전 시각을 아는 한도에 걸린 두 문제에 모두 단추가 있다', await seen());
  mode({ [OPUS]: { do: 'hold' } });
  let mark = lastRun();
  await Promise.all([pc.press(LIMIT, PROBE, 3), phone.press(LIMIT, PROBE, 3).catch(() => {})]); // 늦은 쪽은 이미 '해 보는 중' 으로 막혀 누를 수 없을 수 있다
  const both = await Promise.all([pc, phone].map((page) => page.has(LIMIT, '지금 되는지 해 보는 중입니다')));
  check(both.every(Boolean) && await pc.state(LIMIT, '해 보는 중') === 'off' && await phone.state(LIMIT, '해 보는 중') === 'off', "진짜 서버: 누르면 두 문제의 화면이 모두 '해 보는 중' 이 되고 단추가 막힌다", await seen());
  const refused = await lab.api(`/api/assignments/${own(one)[1].id}/probe`, {});
  await sleep(1500);
  check(refused.started === false && runs(mark).length === 1, '진짜 서버: 두 기기에서 세 번씩 누르고 또 불러도 시험은 하나만 나간다', JSON.stringify([refused, runs(mark)]));
  mode({ [OPUS]: { do: 'full' } }); // 이번에는 충전 시각을 말하지 않는다
  const why = await Promise.all([pc, phone].map((page) => page.has(LIMIT, '까닭: 아직 Claude 사용량이 다 찬 상태입니다')));
  check(why.every(Boolean) && [await pc.words(LIMIT), await phone.words(LIMIT)].every((text) => text.includes(`${hhmm(T)} 충전을 기다립니다`)) && limits()[0].resets_at === T, '진짜 서버: 떨어지면 두 화면에 까닭과 원래의 충전 시각이 보이고, 서버의 충전 시각도 그대로다', `${await seen()}\n    ${JSON.stringify(limits())}`);
  check(await pc.state(LIMIT, PROBE) === 'off' && /\d초 뒤에 다시 누를 수 있습니다/.test(await pc.words(LIMIT)), '진짜 서버: 떨어진 직후에는 막히고 남은 시간이 보인다', await seen());
  await Promise.all([pc.look('떨어짐'), phone.look('떨어짐')]);
  check(await until(async () => await pc.state(LIMIT, PROBE) === 'on', '다시 누를 수 있음', REST_MS + 5000).catch(() => false) && runs(mark).length === 1 && [...own(one), ...own(two)].every(isHeld), '진짜 서버: 쉬고 나면 다시 누를 수 있고, 그동안 저절로 시험하지 않는다', await seen());
  // 화면이 아직 모르는 사이에 다른 곳에서 시험이 끝나 쉬는 중이다
  lab.db('UPDATE limits SET again_at = ? WHERE active = 1', Date.now() + 30_000);
  await pc.press(LIMIT, PROBE);
  check(await pc.has('.toasts', '방금 시험했습니다') && runs(mark).length === 1, '진짜 서버: 서버가 시험하지 않으면 그 까닭을 알린다', await pc.words('body'));
  lab.db('UPDATE limits SET again_at = NULL WHERE active = 1');
  await pc.show(one);
  mode({});
  mark = lastRun();
  await pc.press(LIMIT, PROBE);
  check((await Promise.all([pc, phone].map(noCard))).every(Boolean) && !limits().length, '진짜 서버: 되면 두 문제의 카드가 모두 사라지고 한도가 풀린다', `${await seen()}\n    ${JSON.stringify(limits())}`);
  const done = [await ended(one), await ended(two)];
  const [cleared] = lab.db('SELECT cleared_at FROM limits ORDER BY id DESC LIMIT 1');
  const [tried, ...rest] = runs(mark);
  check(done.every(Boolean) && rest.length === 3 && tried.started_at < cleared.cleared_at && rest.every((run) => run.started_at >= cleared.cleared_at), '진짜 서버: 하나로 시험해 된 뒤에야 기다리던 나머지 셋이 이어져 모두 끝난다', JSON.stringify([own(one), own(two), cleared, runs(mark)]));

  // ── 같은 회사의 다른 모델 ── Opus 만 찼다. 기다리는 일이 하나뿐인 문제다
  mode({ [OPUS]: { do: 'full', work: true, scope: 'opus', at: T } });
  const three = await lab.ask('하나 고쳐 줘');
  await allHeld(three, 1);
  await pc.show(three);
  mode({ [OPUS]: { do: 'hold' } });
  await pc.press(LIMIT, PROBE);
  const alone = await pc.has(LIMIT, '지금 되는지 해 보는 중입니다');
  await sleep(1500); // 시험하는 배정이 돌기 시작한 뒤에도 남아 있어야 한다
  check(alone && own(three)[0].status === 'running' && (await pc.words(LIMIT)).includes('지금 되는지 해 보는 중입니다') && await pc.state(LIMIT, '해 보는 중') === 'off', "진짜 서버: 기다리는 일이 하나뿐이어도 결과가 나올 때까지 카드가 남아 '해 보는 중' 을 보인다", `${await seen()}\n    ${JSON.stringify((await lab.view(three)).assignments)}`);
  await pc.look('하나뿐일 때 해 보는 중');
  mode({ [OPUS]: { do: 'full', scope: 'opus' } });
  check(await pc.has(LIMIT, '까닭: 아직 Claude 사용량이 다 찬 상태입니다'), '진짜 서버: 기다리는 일이 하나뿐이어도 떨어지면 카드와 까닭이 다시 보인다', await seen());
  const before = runs().at(-1);
  await pc.press(LIMIT, SWITCH);
  await pc.pick(LIMIT, 'Claude Sonnet');
  check(await pc.has(LIMIT, KEPT) && own(three)[0].model === 'opus' && isHeld(own(three)[0]), '진짜 서버: 같은 회사의 모델을 고르기만 해서는 옮기지 않는다', JSON.stringify(own(three)));
  await pc.press(LIMIT, MOVE);
  check(await noCard(pc) && await ended(three), '진짜 서버: 확인을 누르면 카드가 사라지고 끝까지 이어 한다', await seen());
  const same = runs().at(-1);
  check(same.model === 'sonnet' && own(three)[0].model === 'sonnet' && same.resumed === 1 && same.session_id === before.session_id && calls().findLast((item) => item.role === 'lead').ai === 'claude/sonnet', '진짜 서버: 같은 회사면 고른 모델이 같은 대화를 잇는다', JSON.stringify([before, same]));

  // ── 다른 회사의 모델 ── 일하다 걸린 담당 둘
  lab.db('UPDATE limits SET active = 0'); // 앞의 한도를 치운다
  mode({ [OPUS]: { do: 'full', work: true, scope: 'opus', at: T } });
  const four = await lab.ask('둘 고쳐 줘');
  await allHeld(four, 2);
  await phone.show(four);
  // 두 배정이 함께 걸리지 않고 하나는 시작하기 전에 막힐 수 있다. 일하다 걸린 것만 이어받을 것이 있다
  const old = runs().filter((run) => own(four).some((item) => item.id === run.assignment_id));
  mark = lastRun();
  await phone.press(LIMIT, SWITCH);
  await phone.pick(LIMIT, 'GPT');
  check(await phone.has(LIMIT, LOST) && own(four).every((item) => item.provider !== 'codex') && !runs(mark).length, '진짜 서버: 다른 회사를 고르면 옮기기 전에 잃는 것을 알리고 아직 옮기지 않는다', await seen());
  await phone.look('다른 회사');
  await phone.press(LIMIT, MOVE);
  check(await noCard(phone) && await ended(four), '진짜 서버: 확인을 누르면 두 담당이 다른 회사의 AI 로 끝까지 이어 한다', `${await seen()}\n    ${JSON.stringify(own(four))}`);
  const moved = runs(mark);
  check(moved.length === 2 && moved.every((run) => run.provider === 'codex' && run.resumed === 0 && !old.some((item) => item.session_id === run.session_id)) && own(four).every((item) => item.provider === 'codex'), '진짜 서버: 배정의 모델이 실제로 바뀌고 새 대화로 시작한다', JSON.stringify([old, moved]));
  const told = calls().filter((item) => item.ai.startsWith('codex/') && item.role === 'lead').map((item) => item.prompt).find((text) => text.includes('목표: 화면 일')) ?? '';
  check(['[이어받는 일', '원인은 낡은 값이다', 'src/note.txt'].every((part) => told.includes(part)), '진짜 서버: 새 AI 가 맡은 일, 한 일, 고친 파일을 이어받는다', told);
  check(await phone.has('.chat', '새 대화로 시작하고, 지금까지 한 일과 고친 파일을 이어받습니다'), '진짜 서버: 옮겼다는 말이 대화에 남는다', await seen());

  // ── 기다리는 오너 ── 아직 전하지 않은 말이 있다
  lab.db('UPDATE limits SET active = 0');
  const ask = async (text, model) => (await lab.api('/api/issues', { projectId: lab.projectId, text, models: { owner: { id: model, effort: null } } })).id;
  const five = await ask('색을 고쳐 줘', 'claude-opus');
  await until(() => own(five, 'owner')[0].status === 'waiting_limit', '오너가 한도를 기다림');
  await lab.api(`/api/issues/${five}/messages`, { text: '글꼴은 그대로 두세요' });
  await pc.show(five);
  await pc.press(LIMIT, SWITCH);
  await pc.pick(LIMIT, 'GPT');
  const warned = await pc.has(LIMIT, LOST);
  await pc.press(LIMIT, MOVE);
  check(warned && await noCard(pc) && await ended(five), '진짜 서버: 기다리는 오너도 다른 회사의 AI 로 끝까지 이어 한다', await seen());
  const heard = calls().findLast((item) => item.role === 'owner' && item.ai.startsWith('codex/'))?.prompt ?? '';
  check(heard.includes('색을 고쳐 줘') && heard.includes('글꼴은 그대로 두세요'), '진짜 서버: 처음 요청과 아직 전하지 않은 말을 이어받는다', heard);

  // ── 실패 카드 ──
  mode({ 'claude/sonnet': { do: 'fatal' } });
  const six = await ask('실패할 일', 'claude-sonnet');
  await until(() => own(six, 'owner')[0].status === 'failed', '오너가 실패함');
  await phone.show(six);
  await phone.press(FAILED, SWITCH);
  await phone.pick(FAILED, 'GPT');
  const kept = await phone.has(FAILED, LOST) && own(six, 'owner')[0].status === 'failed';
  await phone.press(FAILED, MOVE);
  check(kept && await noCard(phone) && await ended(six) && own(six, 'owner')[0].provider === 'codex', '진짜 서버: 실패 카드에서 옮기면 고른 AI 로 끝까지 이어 한다', `${await seen()}\n    ${JSON.stringify(own(six, 'owner'))}`);
  for (const page of [pc, phone]) check(!page.browser.errors.length, '진짜 서버: 화면에서 난 오류가 없다', page.browser.errors.join('\n'));
}

// 오너가 맡긴 일. 실패하면 실패 카드와 배정 창에서, 서비스나 로그인을 기다리면 배정 창에서 옮긴다
async function below() {
  const { lab, mode, calls, pc, phone, own, runs, ended, noCard, seen } = await connect([['맡긴 일 PC', 1400, 900, false], ['맡긴 일 휴대폰', 390, 844, true]]);
  const make = () => lab.ask('하나 고쳐 줘');
  const becomes = async (issue, status) => { await until(() => own(issue)[0]?.status === status, `문제 #${issue} 의 담당이 ${status}`).catch((error) => { throw new Error(`${error.message}\n${JSON.stringify([own(issue, 'owner'), own(issue), runs()])}\n${lab.stderr}`); }); return own(issue)[0]; };
  const carded = (issue) => until(() => lab.db("SELECT id FROM approvals WHERE issue_id = ? AND kind = 'failure' AND status = 'pending'", issue).length, `문제 #${issue} 의 실패 카드`);
  const buttons = (page, place, labels) => Promise.all(labels.map((label) => page.state(place, label))).then(String);
  const noActs = (page) => until(async () => await page.state(DETAIL, SWITCH) === null && await page.state(DETAIL, MOVE) === null, '창의 단추가 사라짐', 10_000).then(() => true, () => false);

  // ── 서비스를 기다리는 담당과, 그 아래에서 실패한 작업자 ── 작업자는 자료에 바로 만든다
  mode({ [OPUS]: { do: 'service' } });
  const one = await make();
  const lead = await becomes(one, 'waiting_limit');
  const now = Date.now();
  const [{ id: worker }] = lab.db("INSERT INTO assignments (issue_id, parent_id, role, name, goal, status, provider, model, reason, created_at, updated_at, started_at, ended_at) VALUES (?, ?, 'worker', '작업자 하나', '작은 일', 'failed', 'claude', 'opus', '시험으로 실패', ?, ?, ?, ?) RETURNING id", one, lead.id, now, now, now, now);
  await Promise.all([phone.detail(one, lead.id), pc.detail(one, worker)]);
  check(await buttons(phone, DETAIL, [SWITCH, RETRY]) === 'on,' && await phone.state('.chat', SWITCH) === null, '맡긴 일: 서비스를 기다리는 담당의 창에 옮기는 단추가 있다', await phone.words(DETAIL));
  check(await buttons(pc, DETAIL, [SWITCH, RETRY]) === 'on,on', '맡긴 일: 실패한 작업자의 창에 옮기는 단추와 다시 시도가 함께 있다', await pc.words(DETAIL));
  await pc.press(DETAIL, SWITCH);
  await pc.pick(DETAIL, 'GPT');
  check(await pc.has(DETAIL, LOST) && own(one, 'worker')[0].status === 'failed', '맡긴 일: 작업자도 옮기기 전에 잃는 것을 알리고 아직 옮기지 않는다', await pc.words(DETAIL));
  await pc.look('작업자의 창');
  await pc.press(DETAIL, MOVE);
  check(await noActs(pc) && await until(() => own(one, 'worker')[0].status === 'reported', '작업자의 보고').catch(() => false) && own(one, 'worker')[0].provider === 'codex' && own(one)[0].provider === 'claude', '맡긴 일: 실패한 작업자만 고른 AI 로 옮겨 끝까지 한다', JSON.stringify([own(one), own(one, 'worker'), runs()]));

  await phone.press(DETAIL, SWITCH);
  check(await phone.has(DETAIL, '모델을 골라 주세요') && await phone.state(DETAIL, MOVE) === 'off', '맡긴 일: 창에서도 고르기 전에는 옮길 수 없다', await phone.words(DETAIL));
  await phone.pick(DETAIL, 'Claude Opus');
  check(await phone.has(DETAIL, `${KEPT}. 이 회사의 서비스나 로그인 문제가 남아 있으면 옮긴 뒤에도 기다립니다`), '맡긴 일: 같은 회사로 옮기면 계속 기다릴 수 있다고 알린다', await phone.words(DETAIL));
  await phone.press(DETAIL, MOVE);
  check(await phone.has(`${DETAIL} [role=alert]`, '이미 그 모델로 기다리고 있습니다') && await phone.state(DETAIL, MOVE) === 'on' && own(one)[0].status === 'waiting_limit', '맡긴 일: 서버가 거절하면 까닭이 창 안에 보이고 고르던 것이 남는다', await phone.words(DETAIL));
  await phone.looks('거절된 창');
  await phone.pick(DETAIL, 'GPT');
  check(await phone.has(DETAIL, LOST) && own(one)[0].provider === 'claude', '맡긴 일: 창에서도 다른 회사로 옮기기 전에 잃는 것을 알린다', await phone.words(DETAIL));
  await phone.looks('기다리는 담당의 창');
  await phone.press(DETAIL, MOVE);
  check(await noActs(phone) && await ended(one) && own(one)[0].provider === 'codex' && !(await phone.words(DETAIL)).includes('옮기지 못했습니다'), '맡긴 일: 서비스를 기다리던 담당이 고른 AI 로 끝까지 이어 한다', `${await phone.words(DETAIL)}\n    ${JSON.stringify([own(one), runs()])}`);

  // ── 로그인을 기다리는 담당 ──
  lab.db('UPDATE limits SET active = 0');
  mode({ [OPUS]: { do: 'login' } });
  const two = await make();
  await pc.detail(two, (await becomes(two, 'waiting_limit')).id);
  const isLogin = lab.db('SELECT kind FROM limits WHERE active = 1').map((item) => item.kind).join() === 'login';
  await pc.press(DETAIL, SWITCH);
  await pc.pick(DETAIL, 'GPT');
  const warned = await pc.has(DETAIL, LOST) && own(two)[0].status === 'waiting_limit';
  await pc.press(DETAIL, MOVE);
  check(isLogin && warned && await noActs(pc) && await ended(two) && own(two)[0].provider === 'codex', '맡긴 일: 로그인을 기다리던 담당도 알린 뒤에 옮기고 끝까지 이어 한다', JSON.stringify([isLogin, warned, own(two), runs()]));

  // ── 실패한 담당 ── 하나는 카드에서 다른 회사로, 하나는 창에서 같은 회사로 옮긴다
  lab.db('UPDATE limits SET active = 0');
  mode({ [OPUS]: { do: 'fatal', work: true } });
  const three = await make();
  await carded(three);
  mode({ [OPUS]: { do: 'fatal' } });
  const [four, five, six, seven] = [await make(), await make(), await make(), await make()];
  await Promise.all([four, five, six, seven].map(carded));
  await Promise.all([phone.show(three), pc.detail(four, own(four)[0].id)]);
  check(await buttons(phone, FAILED, [RETRY, SMALLER, HALT, SWITCH]) === 'on,on,on,on' && await phone.run(`document.querySelector('${FAILED} [data-first]').innerText.trim()`) === RETRY, '맡긴 일: 실패 카드에 원래의 단추 셋이 그대로 있고 옮기는 단추가 더 있다', await phone.words(FAILED));
  await phone.press(FAILED, SWITCH);
  await phone.pick(FAILED, 'GPT');
  check(await phone.has(FAILED, LOST) && own(three)[0].status === 'failed', '맡긴 일: 실패 카드에서 옮기기 전에 잃는 것을 알리고 아직 옮기지 않는다', await phone.words(FAILED));
  await phone.looks('맡긴 일의 실패 카드');
  await phone.press(FAILED, MOVE);
  check(await noCard(phone) && await ended(three) && own(three).length === 1 && own(three)[0].provider === 'codex', '맡긴 일: 실패한 담당이 카드에서 고른 AI 로 끝까지 이어 하고 카드가 사라진다', `${await seen()}\n    ${JSON.stringify(own(three))}`);
  const told = calls().filter((item) => item.ai.startsWith('codex/') && item.role === 'lead').at(-1)?.prompt ?? '';
  check(['[이어받는 일', '목표: 화면 일', '원인은 낡은 값이다', 'src/note.txt'].every((part) => told.includes(part)), '맡긴 일: 새 AI 가 맡은 일, 한 일, 고친 파일을 이어받는다', told);

  await pc.press(DETAIL, SWITCH);
  await pc.pick(DETAIL, 'Claude Sonnet');
  check(await pc.has(DETAIL, `${KEPT}.`) && !(await pc.words(DETAIL)).includes('옮긴 뒤에도 기다립니다') && own(four)[0].status === 'failed', '맡긴 일: 실패한 담당의 창에서 같은 회사면 대화가 이어진다고 알린다', await pc.words(DETAIL));
  await pc.press(DETAIL, MOVE);
  const kept = await noActs(pc) && await noCard(pc) && await ended(four);
  const [failed, moved] = runs().filter((run) => run.assignment_id === own(four)[0].id);
  check(kept && moved?.model === 'sonnet' && moved.resumed === 1 && moved.session_id === failed.session_id, '맡긴 일: 창에서 옮기면 실패 카드도 사라지고 같은 대화를 끝까지 잇는다', `${await seen()}\n    ${JSON.stringify([own(four), failed, moved])}`);

  // ── 원래 있던 단추 ── 여기서 멈추기, 다시 시도, 범위 줄여 다시
  mode({});
  const ran = runs().length;
  await Promise.all([phone.show(seven), pc.show(five)]);
  await phone.press(FAILED, HALT);
  check(await noCard(phone) && await ended(seven) && own(seven).length === 1 && own(seven)[0].status === 'failed' && runs().length === ran, "맡긴 일: '여기서 멈추기' 는 다시 돌리지 않는다", JSON.stringify([own(seven), runs().slice(ran)]));
  await pc.press(FAILED, RETRY);
  check(await noCard(pc) && await ended(five) && own(five).length === 1 && own(five)[0].model === 'opus', "맡긴 일: '다시 시도' 는 원래 모델로 이어 한다", JSON.stringify(own(five)));
  await phone.show(six);
  await phone.press(FAILED, SMALLER);
  check(await noCard(phone) && await ended(six) && own(six).length === 2 && own(six)[0].status === 'failed' && own(six)[1].status === 'accepted', "맡긴 일: '범위 줄여 다시' 는 줄인 일을 새로 맡긴다", JSON.stringify(own(six)));

  // ── 옮길 수 없는 일 ── 완료한 문제의 실패한 담당과, 사용자가 멈춘 담당
  await lab.api(`/api/issues/${seven}/complete`, {});
  mode({ [OPUS]: { do: 'hold' } });
  const eight = await make();
  await lab.api(`/api/assignments/${(await becomes(eight, 'running')).id}/stop`, {});
  await becomes(eight, 'cancelled');
  await Promise.all([phone.detail(seven, own(seven)[0].id), pc.detail(eight, own(eight)[0].id)]);
  check(await buttons(phone, DETAIL, [SWITCH, RETRY]) === ',' && await buttons(pc, DETAIL, [SWITCH, RETRY]) === ',', '맡긴 일: 완료한 문제의 일과 사용자가 멈춘 일에는 옮기는 단추가 없다', `${await phone.words(DETAIL)}\n    ${await pc.words(DETAIL)}`);
  for (const page of [pc, phone]) check(!page.browser.errors.length, '맡긴 일: 화면에서 난 오류가 없다', page.browser.errors.join('\n'));
}

async function screens() {
  const { home, after } = newHub();
  const lab = await makeLab({ after }, { home });
  await lab.setup();
  const making = prepare(lab); // 만드는 동안 브라우저를 띄운다
  await Promise.all(SCREENS.map((screen) => watch(lab, making, screen).catch((error) => { check(false, `${screen[0]}: 끝까지 보지 못함`, error.stack); })));
}

try {
  await build({ root: WEB, configFile: path.join(WEB, 'vite.config.js'), logLevel: 'error', build: { outDir: page, emptyOutDir: true } });
  await Promise.all([screens().catch((error) => { check(false, '화면만 보기를 끝까지 하지 못함', error.stack); }), real().catch((error) => { check(false, '진짜 서버와 이어 보기를 끝까지 하지 못함', error.stack); }), below().catch((error) => { check(false, '맡긴 일 보기를 끝까지 하지 못함', error.stack); })]);
} catch (error) { bad += 1; console.error(error); } finally {
  await Promise.all([closeBrowsers(), ...cleanups.map((work) => work().catch((error) => { bad += 1; console.error('허브를 정리하지 못함', error.message); }))]);
}
console.log(`${bad ? `어긋난 것 ${bad}개` : '모두 맞음'} · ${((Date.now() - began) / 1000).toFixed(0)}초`);
process.exit(bad ? 1 : 0); // 늦게 사라지는 브라우저를 기다리지 않는다
