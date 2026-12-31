// 기억 카드와 설정의 '담당과 기억' 을 진짜 서버에 이어, 누른 것이 담당 파일에 그대로 남는지 처음부터 끝까지 본다. 담당 파일은 걸음마다 글자 그대로 견준다.
// npm test 에서는 화면이 보내는 것과 같은 요청을 보낸다. 화면까지 보려면(3분쯤): node --test-force-exit test/memory-agents-check.test.js <화면을 남길 폴더>
// 그때는 허브를 임시 폴더에 베끼고 화면도 그곳에 빌드해(web/dist 와 쓰는 서버는 그대로다) 넓은 창과 휴대폰 크기로 같은 걸음을 누르고, 화면이 보낸 요청이 위의 것과 같은지도 본다. 브라우저(Edge)가 필요하다.
// AI 는 대본이라 토큰을 쓰지 않는다.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { markPrepared } from '../scripts/prepare.js';
import { openBrowser } from './browser.js';
import { copyHub } from './copy.js';
import { makeLab, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

const ROOT = path.join(import.meta.dirname, '..');
const [,, pictures] = process.argv;
const TURN_MS = 90_000; // 대본 AI 의 턴은 프로세스를 여럿 띄운다. 다른 시험이 함께 돌아 붐벼도 이보다 늦지는 않다
const ONE = '이 담당만';
const ALL = '함께 갖는 담당 모두';

// ── 담당이 제안하는 것 ──
const PLACE = 'src/cart.js: cartTotal';
const ASKED = '합계를 보여 줄 때는 cartTotal 을 불러서 쓰는 것이 좋다';
const EDITED = '합계는 언제나 cartTotal 로 구한다';
const WHY = '화면마다 합계가 다르게 보이는 일을 막습니다';
const ONCE = '합계 계산은 cartTotal 한곳에서 한다';
const AGAIN = '장바구니 합계는 cartTotal 이 맡는다';
const EMPTY = '빈 장바구니의 합계는 0 이다';
const UNSAID = '할인은 합계를 구한 다음에 뺀다'; // 끝까지 아무것도 누르지 않는 제안
const MERGED = '장바구니 합계는 cartTotal 한곳에서만 구한다';
const fact = (text, more = {}) => ({ kind: 'fact', text, where: [PLACE], ...more });

// ── 손으로 적은 담당 파일 ── 메모장처럼 \r\n 이고, 기억이 아닌 줄과 두 줄로 이어 쓴 기억이 섞여 있다
const WON = '금액은 원 단위로만 적는다';
const DATE = '날짜는 해부터 적는다';
const BOLD = '글자는 굵게 쓰지 않는 것이 좋다';
const BUTTON = '저장 단추는 오른쪽에 둔다';
const NOTE = '내가 적은 메모: 규칙은 봄에 다시 본다';
const PAID = '카드 번호는 뒤의 네 자리만 보인다';
const crlf = (lines) => lines.join('\r\n');
const SCREEN = crlf(['# 화면 담당', '', '맡은 영역: 화면 영역', '경로: src', '', '> 내가 적은 안내: 이 줄은 지우지 말 것', '', '## 지켜야 할 규칙', '', `- ${WON}`, `- ${DATE}`, `* ${BOLD}`, `- ${BUTTON}`, `  (${PLACE})`, '', NOTE, '',
  '## 알아낸 사실', '', '- 지난 할인은 한 번만 들어간다', '  두 줄로 이어 쓴 것이다', '', '## 내 메모', '', '- 이것은 기억이 아니라 할 일이다', '끝 줄']);
const PAY = crlf(['# 결제 담당', '', '맡은 영역: 결제 영역', '경로: pay', '', '## 지켜야 할 규칙', '', `- ${WON}`, `- ${PAID}`, `- ${DATE}`, '', '## 알아낸 사실', '', '결제 쪽에 내가 적은 줄', '']);

// 오너는 next 에 적힌 담당에게 맡기고, 담당은 거기 적힌 것을 제안한다. wait 면 go 가 생길 때까지 일한다
const SCRIPT = `import fs from 'node:fs';
const FILE = process.env.HUB_FAKE_SCRIPT;
const next = () => JSON.parse(fs.readFileSync(FILE + '.next', 'utf8'));
${OWNER.replace('export async function owner', 'async function handOver')}
export async function owner(api) {
  if (/\\[(보고|취소|실패) #/.test(api.prompt)) return handOver(api);
  const { to, paths, risk } = next();
  await api.tool('save_issue', { title: to + ' 일', level: risk ? 'L2' : 'L1', levelReason: '시험', rules: [{ kind: 'must', text: '고친다' }] });
  if (risk) await api.tool('propose_plan', { level: 'L2', reason: '바뀜', text: '저장 방식을 바꿉니다', risk, assignments: [job(to, paths)] });
  else await api.tool('delegate', { assignments: [job(to, paths)] });
}
export async function lead(api) {
  const { items, wait } = next();
  while (wait && !fs.existsSync(FILE + '.go')) await api.sleep(100);
  if (items) { const { isError, text } = await api.tool('suggest_memory', { items }); if (isError) throw new Error(text); }
  if ((await api.tool('report', done('끝'))).isError) await api.tool('report', done('끝')); // 제안이 없으면 한 번 되묻는다
}
export async function once(prompt) {
  const listed = [...prompt.matchAll(/^\\{.*\\}$/gm)].map(([line]) => JSON.parse(line));
  const [rules, facts] = [listed.slice(0, 5), listed.slice(5)];
  const has = (...texts) => listed.filter((item) => texts.includes(item.text));
  const keep = ({ id, text, where }) => ({ from: [id], text, where });
  return JSON.stringify({
    rule: rules.map((item) => (item.text === ${JSON.stringify(BOLD)} ? { ...keep(item), text: '글자는 굵게 쓰지 않는다' } : keep(item))),
    fact: [...facts.filter((item) => !has(${JSON.stringify(ONCE)}, ${JSON.stringify(AGAIN)}, ${JSON.stringify(EMPTY)}).includes(item)).map(keep), { from: has(${JSON.stringify(ONCE)}, ${JSON.stringify(AGAIN)}).map((item) => item.id), text: ${JSON.stringify(MERGED)}, where: [${JSON.stringify(PLACE)}] }],
  });
}`;
const LAB = { files: { 'src/cart.js': 'export const cartTotal = () => 0;\n', 'pay/card.js': '', 'ship/box.js': '' }, script: SCRIPT };

// ── 걸음 ── hand 는 요청을 보내는 손(asHttp)이거나 화면을 누르는 손(asScreen)이다. 둘 다 저마다 보이는 것을 확인하고, 담당 파일은 여기서 본다
async function walk(lab, hand) {
  await lab.setup({ 화면: ['src'], 결제: ['pay'], 배송: ['ship'] });
  await lab.api('/api/profiles'); // 담당 파일이 만들어진다
  const fileOf = (name) => path.join(lab.data, 'agents', '예제', `${name}.md`);
  const want = { 화면: SCREEN, 결제: PAY };
  for (const [name, text] of Object.entries(want)) { assert.ok(fs.existsSync(fileOf(name))); fs.writeFileSync(fileOf(name), text); }
  const same = (what) => { for (const [name, text] of Object.entries(want)) assert.equal(fs.readFileSync(fileOf(name), 'utf8'), text, `${name}.md · ${what}`); };
  // 담당 파일에 있어야 할 글을 바꾼다. 그 줄이 꼭 하나 있어야 한다
  const swap = (name, old, next) => { assert.equal(want[name].split(old).length, 2, `한 번만 있는 글: ${old}`); want[name] = want[name].replace(old, () => next); };
  const under = (name, line, added) => swap(name, `${line}\r\n`, `${line}\r\n${added}\r\n`);
  const begin = async (next) => { fs.writeFileSync(path.join(lab.base, 'script.mjs.next'), JSON.stringify(next)); return lab.ask(`${next.to} 일을 해 줘`); };
  const suggest = async (...items) => { const id = await begin({ to: '화면', paths: ['src'], items }); await lab.waitFor(id, '오너', 'reported', TURN_MS); return id; };
  const restart = async () => { await lab.down(); await lab.up(); };

  // 제안: 까닭이 보이고, 고친 문장만 남고, 누르지 않은 것은 저장되지 않는다
  const first = await suggest({ kind: 'rule', text: ASKED, why: WHY, where: [PLACE] }, fact(ONCE), fact(UNSAID, { why: '할인이 두 번 들어가는 일을 막습니다' }));
  await hand.openIssue(first);
  await hand.seesSuggestion({ text: ASKED, why: WHY, place: PLACE });
  await hand.seesSuggestion({ text: ONCE, why: null, place: PLACE });
  same('누르기 전');
  await hand.remember(ASKED, EDITED);
  under('화면', NOTE, `- ${EDITED}\r\n  (${PLACE})`);
  same('고쳐서 기억하기');
  await hand.remember(ONCE);
  under('화면', '  두 줄로 이어 쓴 것이다', `- ${ONCE}\r\n  (${PLACE})`);
  same('그대로 기억하기');
  await lab.api(`/api/issues/${first}/complete`, {});
  same('누르지 않은 제안을 둔 채 완료');

  // 정리안: 세 묶음 가운데 합치기만 고른다
  let last = ONCE;
  let id;
  for (const text of [AGAIN, EMPTY]) {
    id = await suggest(fact(text, { why: '합계를 고칠 때 볼 곳을 바로 압니다' }));
    await hand.openIssue(id);
    await hand.remember(text);
    under('화면', `- ${last}\r\n  (${PLACE})`, `- ${text}\r\n  (${PLACE})`);
    last = text;
    same(`기억하기: ${text}`);
  }
  await until(async () => (await lab.view(id)).tidies.length, '정리안', TURN_MS);
  await hand.tidy({ before: 9, whole: 7, after: 8, count: 3, picked: MERGED, dropped: [ONCE, AGAIN] });
  swap('화면', `- ${ONCE}\r\n  (${PLACE})\r\n- ${AGAIN}\r\n  (${PLACE})\r\n`, '');
  under('화면', `- ${EMPTY}\r\n  (${PLACE})`, `- ${MERGED}\r\n  (${PLACE})`);
  same('한 묶음만 정리');

  // 설정: 한 줄 고치기, 지우기, 바로 되돌리기
  await hand.openSettings();
  await hand.edit('화면 담당', BUTTON, '저장 단추는 오른쪽 아래에 둔다');
  swap('화면', BUTTON, '저장 단추는 오른쪽 아래에 둔다');
  same('한 줄 고치기');
  await hand.remove('화면 담당', EMPTY);
  swap('화면', `- ${EMPTY}\r\n  (${PLACE})\r\n`, '');
  same('한 줄 지우기');
  await hand.undo(EMPTY);
  under('화면', `- ${MERGED}\r\n  (${PLACE})`, `- ${EMPTY}\r\n  (${PLACE})`);
  same('알림에서 되돌리기');

  // 함께 갖는 기억: 이 담당만, 모두
  await hand.seesShared('화면 담당', WON, ['결제 담당']);
  await hand.edit('화면 담당', WON, '금액은 원 단위로 쉼표를 넣어 적는다', ONE);
  swap('화면', WON, '금액은 원 단위로 쉼표를 넣어 적는다');
  same('이 담당만 고치기');
  await hand.seesShared('결제 담당', WON, []);
  const dates = '날짜는 언제나 해부터 적는다';
  await hand.edit('화면 담당', DATE, dates, ALL);
  swap('화면', DATE, dates); swap('결제', DATE, dates);
  same('모두 고치기');
  await hand.remove('화면 담당', dates, ONE);
  swap('화면', `- ${dates}\r\n`, '');
  same('이 담당만 지우기');
  await hand.undo(dates);
  under('화면', `- ${EDITED}\r\n  (${PLACE})`, `- ${dates}`);
  same('이 담당만 지운 것을 되돌리기');
  await hand.remove('결제 담당', dates, ALL);
  swap('화면', `- ${dates}\r\n`, ''); swap('결제', `- ${dates}\r\n`, '');
  same('모두 지우기');

  // 담당: 이름 바꾸기, 지우기. 지운 것은 서버를 껐다 켠 뒤에도 되돌린다
  await hand.rename('화면 담당', '장바구니');
  swap('화면', '# 화면 담당', '# 장바구니 담당');
  same('이름 바꾸기');
  const before = (await lab.api('/api/profiles')).find((item) => item.plainName === '장바구니');
  assert.deepEqual(before.sections.map((section) => section.items.length), [4, 3]);
  await hand.removeAgent('장바구니 담당', { rules: 4, facts: 3 });
  same('담당을 지워도 파일은 그대로');
  assert.deepEqual((await lab.view(first)).memories, [], '지운 담당의 제안은 묻지 않는다');
  await restart();
  await hand.openSettings();
  await hand.restore('장바구니 담당', { rules: 4, facts: 3 });
  same('담당 되돌리기');
  assert.deepEqual((await lab.api('/api/profiles')).find((item) => item.plainName === '장바구니'), before, '되돌린 담당은 지우기 전의 기억을 모두 갖는다');
  await hand.restore(dates, { names: ['장바구니 담당', '결제 담당'] });
  under('화면', `- ${EDITED}\r\n  (${PLACE})`, `- ${dates}`); under('결제', `- ${PAID}`, `- ${dates}`);
  same('함께 갖던 기억 되돌리기');
  await hand.seesShared('장바구니 담당', dates, ['결제 담당']);

  // 일하는 담당과 승인을 기다리는 담당은 지워지지 않는다
  const busy = await begin({ to: '결제', paths: ['pay'], wait: true });
  await lab.waitFor(busy, '결제', 'running', TURN_MS);
  await hand.cannotRemove('결제 담당', { busy: 1, why: /결제 담당에게 아직 끝나지 않은 일이 1개 있어 지울 수 없습니다/ });
  const asked = await begin({ to: '배송', paths: ['ship'], risk: '저장이 잠깐 안 될 수 있습니다' });
  await until(async () => (await lab.view(asked)).approvals.some((item) => item.kind === 'plan'), '승인을 기다리는 계획', TURN_MS);
  await hand.cannotRemove('배송 담당', { busy: 0, why: /승인을 기다리고 있어 지울 수 없습니다.*계획을 먼저 정한 뒤에/ });
  assert.deepEqual((await lab.api('/api/profiles')).map((item) => item.name), ['장바구니 담당', '결제 담당', '배송 담당']);
  fs.writeFileSync(path.join(lab.base, 'script.mjs.go'), '');
  await lab.waitFor(busy, '오너', 'reported', TURN_MS);
  await hand.canRemove('결제 담당');

  // 누르지 않은 제안은 처음부터 끝까지 묻는 채로 남고 어디에도 저장되지 않았다
  same('마지막');
  const { memories } = await lab.view(first);
  assert.deepEqual(memories.map((item) => item.text), [UNSAID]);
  await hand.end();
  return hand.posts();
}

// ── 요청을 보내는 손 ── 화면(MemoryCards.jsx, Profiles.jsx)이 읽는 칸만 읽고, 화면이 보내는 것과 같은 것을 보낸다
function asHttp(lab) {
  const posts = [];
  let issue = null;
  let removed = null;
  const post = async (route, body) => { posts.push([route, body]); return lab.api(route, body); };
  const card = async (text) => { const item = (await lab.view(issue)).memories.find((one) => one.text === text); assert.ok(item, `제안: ${text}`); return item; };
  const profile = async (name) => { const found = (await lab.api('/api/profiles')).find((item) => item.name === name); assert.ok(found, name); return found; };
  const line = async (name, text) => { const { id, sections } = await profile(name); const item = sections.flatMap((section) => section.items).find((one) => one.text === text); assert.ok(item, `${name}: ${text}`); return { agent: id, item }; };
  return {
    posts: () => posts,
    openIssue(id) { issue = id; },
    async seesSuggestion({ text, why, place }) {
      const item = await card(text);
      assert.deepEqual([item.why, item.where, item.by], [why, [place], '화면 담당']);
    },
    async remember(text, edited) {
      const { id } = await card(text);
      await post(`/api/issues/${issue}/memories`, { save: [id], drop: [], edits: edited ? { [id]: edited } : {} });
      assert.ok(!(await lab.view(issue)).memories.some((item) => item.id === id));
    },
    async tidy({ before, whole, after, count, picked, dropped }) {
      const [tidy] = (await lab.view(issue)).tidies;
      assert.deepEqual([tidy.before, tidy.after, tidy.changes.length, tidy.by], [before, whole, count, '화면 담당']);
      const at = tidy.changes.findIndex((change) => change.added.some((item) => item.text === picked));
      const { removed: gone, added } = tidy.changes[at];
      assert.deepEqual([gone.map((item) => item.text), added.map((item) => item.text)], [dropped, [picked]], '합치기는 빼는 줄과 더하는 줄이 한 묶음이다');
      assert.equal(before - gone.length + added.length, after);
      await post(`/api/tidies/${tidy.id}`, { approve: true, changes: [at] });
      assert.deepEqual((await lab.view(issue)).tidies, []);
    },
    openSettings() {},
    async seesShared(name, text, names) { assert.deepEqual((await line(name, text)).item.shared, names); },
    async edit(name, text, next, who) {
      const { agent, item } = await line(name, text);
      await post(`/api/profiles/${agent}/memories/${item.id}`, { text: next, all: who === ALL });
      await line(name, next);
    },
    async remove(name, text, who) {
      const { agent, item } = await line(name, text);
      ({ removed } = await post(`/api/profiles/${agent}/memories/${item.id}/remove`, { all: who === ALL }));
      assert.ok(Number.isInteger(removed));
    },
    async undo() { await post(`/api/profiles/removed/${removed}/restore`, {}); },
    async rename(name, next) { await post(`/api/agents/${(await profile(name)).id}`, { name: next }); await profile(`${next} 담당`); },
    async removeAgent(name) { await post(`/api/agents/${(await profile(name)).id}/remove`, {}); assert.ok(!(await lab.api('/api/profiles')).some((item) => item.name === name)); },
    async restore(name, { rules, facts, names }) {
      const { agents, memories } = await lab.api('/api/profiles/removed');
      const agent = agents.find((item) => item.name === name);
      if (agent) assert.deepEqual([agent.rules, agent.facts, agent.at > 0], [rules, facts, true]);
      const memory = agent ? null : memories.find((item) => item.text === name);
      if (memory) assert.deepEqual([memory.kind, memory.names, memory.at > 0], ['rule', names, true]);
      await post(agent ? `/api/agents/${agent.id}/restore` : `/api/profiles/removed/${memory.id}/restore`, {});
      const left = await lab.api('/api/profiles/removed');
      assert.ok(![...left.agents, ...left.memories].some((item) => (item.name ?? item.text) === name));
    },
    async cannotRemove(name, { busy, why }) {
      const { id, busy: now } = await profile(name);
      assert.equal(now, busy);
      const ask = () => (busy ? lab.api : post)(`/api/agents/${id}/remove`, {}); // 끝나지 않은 일이 있으면 화면은 단추를 막아 보내지 않는다
      await assert.rejects(ask, (error) => { assert.match(error.message, why); return true; });
    },
    async canRemove(name) { assert.equal((await profile(name)).busy, 0); },
    end() {},
  };
}

test('화면이 보내는 것과 같은 요청이 진짜 서버에서 담당 파일에 그대로 반영된다', { timeout: 300_000 }, async (t) => {
  const lab = await makeLab(t, LAB);
  const posts = await walk(lab, asHttp(lab));
  if (pictures) await look(t, path.resolve(pictures), posts);
});

// ── 화면을 누르는 손 ──
const SCREENS = [['넓은 창', 1400, 1000, false], ['좁은 창', 390, 844, true]];
async function look(t, folder, posts) {
  fs.mkdirSync(folder, { recursive: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 기억 화면 '));
  const home = path.join(base, 'hub');
  try {
    copyHub(home);
    await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--outDir', path.join(home, 'web', 'dist'), '--emptyOutDir', '--logLevel', 'warn'], { cwd: ROOT, windowsHide: true, timeout: 180_000 });
    markPrepared(home);
    await Promise.all(SCREENS.map(([label, ...size], index) => t.test(`${label}에서 눌러도 담당 파일과 보낸 요청이 같다`, { timeout: 280_000 }, async (sub) => {
      const lab = await makeLab(sub, { ...LAB, home });
      const edge = path.join(base, `edge-${index}`);
      const browser = await openBrowser(edge);
      try { assert.deepEqual(await walk(lab, await asScreen(lab, browser, folder, label, ...size)), posts); } finally { await shut(browser, edge); }
    })));
  } finally { wipe(base); if (fs.existsSync(base)) console.error(`브라우저가 잡고 있어 지우지 못한 임시 폴더: ${base}`); }
}
// Edge 가 끄라는 말에 바로 끝나지 않을 때가 있다. 이 시험이 연 포트를 쥔 브라우저만 끈다
async function shut(browser, folder) {
  const [port] = fs.readFileSync(path.join(folder, 'DevToolsActivePort'), 'utf8').split('\n');
  const closing = browser.close();
  if (await Promise.race([closing.then(() => true), sleep(3000)]) !== true) {
    const { stdout } = await promisify(execFile)('netstat', ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 10_000 }).catch(() => ({ stdout: '' }));
    const [, pid] = new RegExp(`127\\.0\\.0\\.1:${port}\\s+0\\.0\\.0\\.0:0\\s+\\S+\\s+(\\d+)`).exec(stdout) ?? [];
    if (pid) try { process.kill(Number(pid)); } catch { /* 그사이 스스로 꺼졌다 */ }
    await closing;
  }
  await until(() => !fs.existsSync(path.join(folder, 'lockfile')), '브라우저가 꺼짐', 8000).catch(() => {});
}
// 브라우저가 늦게 놓는 파일이 있으면 통째로 지우기는 오류로 끝나 본 결과를 가린다. 지울 수 있는 것만 지운다
function wipe(folder) {
  const quietly = (work) => { try { return work(); } catch { return []; } };
  for (const item of quietly(() => fs.readdirSync(folder, { withFileTypes: true }))) { const full = path.join(folder, item.name); if (item.isDirectory()) wipe(full); else quietly(() => fs.unlinkSync(full)); }
  quietly(() => fs.rmdirSync(folder));
}

// 화면 안에서 쓰는 도구. posts 는 화면이 보낸 요청, told 는 떴다 사라지는 알림이다. 화면을 다시 열어도 남게 sessionStorage 에 둔다
const INSIDE = `{
  const keep = (name, value) => sessionStorage.setItem(name, JSON.stringify([...JSON.parse(sessionStorage.getItem(name) ?? '[]'), value]));
  const send = window.fetch;
  window.fetch = (url, options) => { if (options?.method === 'POST' && /memories|tidies|profiles|agents/.test(url)) keep('test-posts', [String(url), JSON.parse(options.body)]); return send(url, options); };
  window.told = [];
  new MutationObserver(() => { for (const { innerText } of document.querySelectorAll('.toasts .box')) if (!told.includes(innerText)) told.push(innerText); }).observe(document, { childList: true, subtree: true, characterData: true });
  const all = (root, what) => [...(root?.querySelectorAll(what) ?? [])];
  window.my = {
    card: (kind) => document.querySelector('[data-todo^="' + kind + ':"]'),
    memory: (text) => all(my.card('memory'), '.memory').find((item) => item.innerText.includes(text) || item.querySelector('textarea')),
    change: (text) => all(my.card('tidy'), '.memory').find((item) => item.innerText.includes(text)),
    fold: (name) => all(document, '.profiles button.fold').find((item) => item.querySelector('b')?.innerText === name),
    agent: (name) => my.fold(name)?.closest('.row').parentElement,
    line: (name, text) => all(my.agent(name), 'li').find((item) => item.firstElementChild.innerText.replace('낡음 · ', '') === text),
    gone: (name) => all(document, '.gone-list .row').find((item) => item.querySelector('.grow').firstChild.textContent === name),
    button: (root, label) => all(root, 'button').find((item) => item.innerText.replace(/^[▸▾]\\s*/, '').trim() === label),
  };
}`;
async function asScreen(lab, browser, folder, label, width, height, mobile) {
  let count = 0;
  const q = JSON.stringify;
  const fails = async (error) => { throw new Error(`${label}: ${error.message}\n--- 화면 ---\n${await browser.text()}\n--- 화면 오류 ---\n${browser.errors.join('\n')}`); };
  const wait = (code, what = code) => until(() => browser.run(`Boolean(${code})`), what, 20_000).catch(fails);
  const has = (code, words) => wait(`(${code})?.innerText.includes(${q(words)})`, `'${words}' 가 보임`);
  // 칸을 넘는 것이 없는지 함께 보고 그림을 남긴다
  const shot = async (code, name) => {
    await browser.run(`(${code}).scrollIntoView({ block: 'center' })`); await sleep(300);
    const spills = await browser.run(`[...(${code}).querySelectorAll('*')].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 1 && (box.right > innerWidth + 1 || box.left < -1); }).map((item) => item.className + ' ' + item.innerText?.slice(0, 40))`);
    assert.deepEqual(spills, [], `${label}: ${name} 에서 화면을 넘음`);
    await browser.shot(path.join(folder, `${label}-${String(count += 1).padStart(2, '0')}-${name}.png`));
  };
  // 사람처럼 누른다. 막혔거나 다른 것에 가려져 있으면 누를 수 있을 때까지 기다린다
  const press = async (code, what) => {
    const at = await until(() => browser.run(`(() => { const it = ${code}; if (!it || it.disabled || it.getAttribute('aria-disabled') === 'true') return null; it.scrollIntoView({ block: 'center' }); const box = it.getBoundingClientRect(); const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }; const top = document.elementFromPoint(at.x, at.y); return it.contains(top) || top?.contains(it) ? at : null; })()`), `누를 수 있는 것: ${what}`, 20_000).catch(fails);
    for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const button = (root, name) => press(`my.button(${root}, ${q(name)})`, name);
  const type = async (root, words) => {
    await wait(`${root}.contains(document.activeElement) && document.activeElement.matches('textarea, input')`, '초점이 글칸으로 감');
    await browser.run('document.activeElement.select()'); await browser.send('Input.insertText', { text: words });
    await wait(`document.activeElement.value === ${q(words)}`, '글이 들어감');
  };
  const told = (words) => wait(`told.some((item) => item.includes(${q(words)}))`, `알림: ${words}`);
  const deaf = () => browser.run('told.length = 0; true');
  const box = "document.querySelector('.profiles')";
  const agent = (name) => `my.agent(${q(name)})`;
  const line = (name, text) => `my.line(${q(name)}, ${q(text)})`;
  const unfold = async (name) => { await wait(`my.fold(${q(name)})`, name); if (await browser.run(`my.fold(${q(name)}).getAttribute('aria-expanded') === 'false'`)) await press(`my.fold(${q(name)})`, name); await wait(`my.fold(${q(name)}).getAttribute('aria-expanded') === 'true'`); };
  const open = async (hash) => { await browser.open('about:blank'); await browser.open(`${lab.url}/${hash}`); };

  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: INSIDE });
  return {
    posts: () => browser.run("JSON.parse(sessionStorage.getItem('test-posts'))"),
    openIssue: (id) => open(`#/issue/${id}`),
    async seesSuggestion({ text, why, place }) {
      const own = `my.memory(${q(text)})`;
      await has(own, text);
      const shown = await browser.run(`${own}.innerText`);
      const first = why ?? '비슷한 일을 할 때 참고합니다';
      assert.ok(shown.includes(first) && shown.indexOf(first) < shown.indexOf(text), `쓸모가 문장보다 먼저다: ${shown}`);
      assert.ok(!shown.includes(place), '근거는 접혀 있다');
      await button(own, '근거 1개'); await has(own, place);
      if (why) await shot("my.card('memory')", '까닭이 보이는 제안');
      await button(own, '근거 1개'); await wait(`!${own}.innerText.includes(${q(place)})`, '근거가 접힘');
    },
    async remember(text, edited) {
      const own = `my.memory(${q(text)})`;
      await has(own, text);
      if (edited) { await button(own, '고치기'); await type(own, edited); await shot("my.card('memory')", '문장을 고치는 중'); }
      await button(own, edited ? '고친 글로 기억하기' : '기억하기');
      await wait(`!my.card('memory') || !my.card('memory').innerText.includes(${q(text)}) && !my.card('memory').querySelector('textarea')`, '저장한 것이 사라짐');
    },
    async tidy({ before, whole, after, count: groups, picked, dropped }) {
      const card = "my.card('tidy')";
      await has(card, `쌓인 기억 ${before}개를 ${whole}개로 정리할까요?`); await has(card, `${groups}묶음 중 ${groups}묶음`);
      await shot(card, '정리안');
      for (const text of dropped) await has(`my.change(${q(picked)})`, text);
      await has(`my.change(${q(picked)})`, '2개를 하나로 합칩니다');
      for (const text of [BOLD, EMPTY]) await press(`my.change(${q(text)}).querySelector('input[type=checkbox]')`, `묶음: ${text}`);
      await has(card, `쌓인 기억 ${before}개를 ${after}개로 정리할까요?`); await has(card, `${groups}묶음 중 1묶음`);
      await shot(card, '한 묶음만 고름');
      await button(card, '정리하기'); await wait(`!${card}`, '정리안이 사라짐');
    },
    async openSettings() { await open('#/settings'); await has(box, '담당과 기억'); await shot(box, '설정'); },
    async seesShared(name, text, names) {
      await unfold(name); await wait(line(name, text), text);
      if (names.length) await has(line(name, text), `함께 갖는 담당: ${names.join(', ')}`); else await wait(`!${line(name, text)}.innerText.includes('함께 갖는 담당')`, '이제 함께 갖지 않음');
    },
    async edit(name, text, next, who) {
      await unfold(name);
      await button(line(name, text), '고치기');
      const form = `${agent(name)}.querySelector('li .form')`;
      await wait(form, '고치는 칸'); await type(form, next);
      if (who) { await has(form, '누구의 기억을 고칠까요?'); await shot(form, `함께 갖는 기억 고치기 ${who}`); }
      await deaf(); await button(form, who ?? '저장');
      await told('기억을 고쳤습니다'); await wait(line(name, next), next); await wait(`!${line(name, text)}`, `사라짐: ${text}`);
    },
    async remove(name, text, who) {
      await unfold(name); await deaf();
      await button(line(name, text), '지우기');
      if (who) { await has(line(name, text), '누구에게서 지울까요?'); await shot(line(name, text), `함께 갖는 기억 지우기 ${who}`); await button(line(name, text), who); }
      await told('기억을 지웠습니다'); await wait(`!${line(name, text)}`, `사라짐: ${text}`);
    },
    async undo(text) {
      await deaf(); await button("document.querySelector('.toasts')", '되돌리기');
      await told('기억을 되돌렸습니다'); await has(box, text); await shot(box, '기억을 되돌림');
    },
    async rename(name, next) {
      await unfold(name); await button(agent(name), '이름 바꾸기');
      const form = `${agent(name)}.querySelector('.form')`;
      await wait(form, '이름 칸'); await type(form, next); await shot(form, '이름 바꾸기');
      await button(form, '이름 저장'); await wait(`my.fold(${q(`${next} 담당`)})`, next); await wait(`!my.fold(${q(name)})`, `사라짐: ${name}`);
    },
    async removeAgent(name, { rules, facts }) {
      await unfold(name); await deaf(); await button(agent(name), '담당 지우기');
      const dialog = "document.querySelector('dialog[open]')";
      await has(dialog, `${name}을 지울까요?`); await has(dialog, `기억 ${rules + facts}개(규칙 ${rules} · 사실 ${facts})`); await shot(dialog, '담당 지우기 확인');
      await button(dialog, '담당 지우기');
      await told('담당을 지웠습니다'); await wait(`!my.fold(${q(name)})`, `사라짐: ${name}`);
    },
    async restore(name, { rules, facts, names }) {
      if (!await browser.run("Boolean(document.querySelector('.gone-list .row'))")) await press("document.querySelector('.gone-list .fold')", '지운 담당과 기억');
      await has(`my.gone(${q(name)})`, names ? names.join(', ') : `규칙 ${rules} · 사실 ${facts}`);
      await shot("document.querySelector('.gone-list')", '지운 담당과 기억');
      await deaf(); await button(`my.gone(${q(name)})`, '되돌리기');
      await told(names ? '기억을 되돌렸습니다' : '담당을 되돌렸습니다');
      await wait(names ? names.map((one) => `${box}.innerText.includes(${q(one)})`).join(' && ') : `my.fold(${q(name)})`, name);
      await wait(`!my.gone(${q(name)})`, '지운 목록에서 빠짐');
    },
    async cannotRemove(name, { busy, why }) {
      await unfold(name);
      if (busy) {
        await has(agent(name), `맡은 일 ${busy}개가 끝나지 않아 지금은 지울 수 없습니다`);
        assert.equal(await browser.run(`(() => { const it = my.button(${agent(name)}, '담당 지우기'); return it.disabled || it.getAttribute('aria-disabled') === 'true'; })()`), true);
        const { id } = (await lab.api('/api/profiles')).find((item) => item.name === name);
        await assert.rejects(lab.api(`/api/agents/${id}/remove`, {}), (error) => { assert.match(error.message, why); return true; });
      } else {
        await button(agent(name), '담당 지우기'); await button("document.querySelector('dialog[open]')", '담당 지우기');
        await wait(`${why}.test(${agent(name)}.querySelector('[role=alert]')?.innerText)`, `까닭: ${why}`);
      }
      await shot(agent(name), busy ? '일하는 담당' : '승인을 기다리는 담당');
    },
    async canRemove(name) { await wait(`(() => { const it = my.button(${agent(name)}, '담당 지우기'); return it && !it.disabled && it.getAttribute('aria-disabled') !== 'true'; })()`, '일이 끝나면 지울 수 있음'); },
    async end() { await shot(box, '마지막'); assert.deepEqual(browser.errors, []); },
  };
}
