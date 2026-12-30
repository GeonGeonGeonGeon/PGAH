// 작업 단계 표시와 응답대기·완료대기를 진짜 서버와 화면을 이어 본다: node test/progress-check.js [화면을 남길 폴더] [부분 이름]
// 브라우저가 필요해 npm test 에는 넣지 않는다. 허브를 임시 폴더에 베끼고 화면도 그곳에 빌드하므로 web/dist 와 쓰는 서버는 그대로다. CLI 는 흉내라 토큰을 쓰지 않는다.
// AI 의 턴은 대본 대신 이 파일이 한 걸음씩 부린다(turn). 그래서 도는 중, 기다리는 중을 원하는 만큼 붙들고 볼 수 있다.
// 하나가 어긋나도 끝까지 보고, 마지막에 어긋난 것을 모아 적는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { Store } from '../server/store/db.js';
import { openBrowser } from './browser.js';
import { copyHub } from './copy.js';
import { clear, makeLab, sleep, until } from './lab.js';

const ROOT = path.join(import.meta.dirname, '..');
const [pictures, only] = process.argv.slice(2);
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const dir = path.join(process.env.HUB_RUN_DIR, 'puppet');
const put = (name, value) => { fs.writeFileSync(path.join(dir, name + '.tmp'), JSON.stringify(value)); fs.renameSync(path.join(dir, name + '.tmp'), path.join(dir, name)); };
async function play(api) {
  fs.mkdirSync(dir, { recursive: true });
  put('ready', { prompt: api.prompt, role: api.role });
  for (let step = 1; ; step += 1) {
    const file = path.join(dir, String(step));
    while (!fs.existsSync(file)) await api.sleep(30);
    const { what, args } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (what === 'end') return;
    put(step + '.out', (await api[what](...args)) ?? null);
  }
}
export { play as owner, play as lead, play as worker, play as verifier };`;

const began = Date.now();
const results = [];
const browsers = [];
const cleanups = [];
const ask = (text, options = ['가', '나']) => ({ text, why: '애매함', options });
const job = (to, at, extra = {}) => ({ to, goal: `${to} 의 일을 끝낸다`, rules: ['R1'], paths: [at], readOnly: false, checks: [], ...extra });
const done = (summary = '끝냈다') => ({ result: 'done', summary, changedFiles: [], checks: [], unverified: [] });

async function start(who, home, config = {}) {
  const lab = await makeLab({ after: (work) => cleanups.push(work) }, { script: SCRIPT, home, config });
  await lab.setup({ 화면: ['src'], 테스트: ['test'] });
  await lab.api(`/api/projects/${lab.projectId}/agents`, { name: '서버', area: '허브 서버와 CLI 실행: 상태·규칙, 설치 스크립트, 시험', paths: ['server', 'test'] });
  const browser = await openBrowser(path.join(lab.base, 'edge'));
  browsers.push(browser);
  await browser.open(lab.url);
  await browser.shows('서버 재시작', 30_000);
  await browser.run('window.same = true');
  const { run } = browser;

  const it = {
    lab, browser, run,
    // 하나를 확인한다. 어긋나면 화면을 남기고 다음으로 간다
    async check(what, work) {
      const at = () => `${((Date.now() - began) / 1000).toFixed(0)}초 [${who}]`;
      try { const note = await work(); results.push({ ok: true, what }); console.log(`✓ ${at()} ${what}${note ? ` · ${note}` : ''}`); return true; } catch (error) {
        const line = error.message.split('\n').slice(0, 30).join('\n    ');
        results.push({ ok: false, what: `[${who}] ${what}`, line });
        console.log(`✗ ${at()} ${what}\n    ${line}`);
        await it.shot(`실패-${what}`).catch(() => {});
        return false;
      }
    },
    async shot(name) { if (pictures) { fs.mkdirSync(pictures, { recursive: true }); await browser.shot(path.join(pictures, `${who}-${name.replace(/[^\p{L}\p{N}]+/gu, ' ').slice(0, 60).trim()}.png`)); } },
    change(sql, ...params) { const store = new Store(path.join(lab.data, 'hub.db')); try { store.run(sql, ...params); } finally { store.close(); } },

    // ── AI 의 턴 ──
    async turn(id, name = '오너', ms = 60_000) {
      const dir = await until(async () => {
        const found = await lab.find(id, name);
        const live = found && lab.db("SELECT id FROM runs WHERE assignment_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1", found.id)[0];
        const place = live && path.join(lab.data, 'runs', String(live.id), 'puppet');
        return place && fs.existsSync(path.join(place, 'ready')) && !fs.existsSync(path.join(place, 'over')) ? place : null;
      }, `${name} 의 턴`, ms);
      const run = Number(path.basename(path.dirname(dir)));
      let step = 0;
      const send = (what, args) => { step += 1; fs.writeFileSync(path.join(dir, 'next'), JSON.stringify({ what, args })); fs.renameSync(path.join(dir, 'next'), path.join(dir, String(step))); return path.join(dir, `${step}.out`); };
      const own = {
        run, prompt: JSON.parse(fs.readFileSync(path.join(dir, 'ready'), 'utf8')).prompt,
        fire: (what, ...args) => { send(what, args); },
        async act(what, ...args) { const out = send(what, args); await until(() => fs.existsSync(out), `${name}: ${what} 의 답`); return JSON.parse(fs.readFileSync(out, 'utf8')); },
        async tool(what, args) { const got = await own.act('tool', what, args); assert.ok(!got.isError, `${what}: ${got.text}`); return got.text; },
        leave() { fs.writeFileSync(path.join(dir, 'over'), ''); send('end', []); },
        async end() { own.leave(); await until(() => lab.db('SELECT ended_at FROM runs WHERE id = ?', run)[0].ended_at, `${name} 의 턴이 끝남`, 60_000); },
      };
      return own;
    },
    // 카드까지 채운 문제를 만들고, 오너의 첫 턴을 붙들어 준다
    async issue(title) {
      const id = await lab.ask(title);
      const owner = await it.turn(id);
      await owner.tool('save_issue', { title, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '된다' }] });
      return { id, owner };
    },
    async working(title, to = '화면', at = 'src') {
      const { id, owner } = await it.issue(title);
      await owner.tool('delegate', { assignments: [job(to, at)] });
      await owner.end();
      return { id, lead: await it.turn(id, to) };
    },
    async result(title, summary = '고쳤습니다') { const { id, owner } = await it.issue(title); await owner.tool('report', { result: 'done', summary }); await owner.end(); return id; },
    // 하위의 보고를 오너가 받아들이고, 이어서 할 일을 한다
    async took(id, turn, name) { await turn.tool('report', done()); await turn.end(); const owner = await it.turn(id); await owner.tool('accept', { id: (await lab.find(id, name)).id }); return owner; },

    // ── 화면 ──
    go: (hash) => run(`location.hash = ${JSON.stringify(hash)}; true`),
    row: (id) => run(`(() => { const row = document.querySelector('.side [data-issue="${id}"]'); if (!row) return null; const mark = row.querySelector('.mark');
      return { mark: mark.classList[1], turns: getComputedStyle(mark).animationName !== 'none', progress: [...row.querySelectorAll('.progress')].map((item) => item.innerText).join('|'), why: row.querySelector('.why')?.innerText ?? null, hint: row.title }; })()`),
    page: () => run(`(() => { const text = (at) => document.querySelector(at)?.innerText ?? null; const now = document.querySelector('.steps .now .mark');
      return { top: text('.top .progress'), now: text('.steps .now'), mark: now?.classList[1] ?? null, turns: now ? getComputedStyle(now).animationName !== 'none' : null, state: text('.steps .state'), blocker: text('.steps .blocker'),
        done: [...document.querySelectorAll('.steps .points .done')].map((item) => item.innerText).join(), skip: [...document.querySelectorAll('.steps .points .skip')].map((item) => item.innerText).join(), finish: Boolean(document.querySelector('.box.review')) }; })()`),
    home: () => run(`(() => { let part = null; const out = []; for (const node of document.querySelectorAll('.home h2, .home [data-line]')) { if (node.tagName === 'H2') part = node.innerText.split(/\\s/).slice(0, 3).join(' '); else out.push({ part, id: Number(node.dataset.line), mark: node.querySelector('.mark').classList[1], text: node.innerText.replace(/\\s+/g, ' ') }); } return out; })()`),
    rows: () => run(`[...document.querySelectorAll('.side [data-issue]')].map((row) => Number(row.dataset.issue))`),
    find: (text) => run(`{ const box = document.querySelector('.side input[placeholder^="문제 검색"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, ${JSON.stringify(text)}); box.dispatchEvent(new Event('input', { bubbles: true })); } true`),
    async click(selector, { times = 1, gap = 0 } = {}) {
      const at = await until(() => run(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return null; node.scrollIntoView({ block: 'center' }); const box = node.getBoundingClientRect(); const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }; return node.contains(document.elementFromPoint(at.x, at.y)) ? at : null; })()`), `누를 곳: ${selector}`, 10_000);
      for (let turn = 1; turn <= times; turn += 1) {
        for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: turn });
        if (turn < times) await sleep(gap);
      }
    },
    // 왼쪽 줄이 바랄 때까지 기다린다. want: { mark, progress, why }
    async rowIs(id, want, where) {
      let seen;
      const fits = (row) => row && row.mark === want.mark && row.progress === want.progress && (want.why ? want.why.test(row.why ?? '') : row.why === null) && row.turns === (want.mark === 'run');
      await until(async () => { seen = await it.row(id); return fits(seen); }, where, 10_000).catch(async () => { const view = await lab.view(id); throw new Error(`${where}: 바란 것 ${want.mark}/${want.progress}/${want.why}, 화면 ${JSON.stringify(seen)}, 서버 ${JSON.stringify([view.mark, view.progress, view.why])}`); });
    },
    // 문제 화면과 왼쪽 줄이 새로고침 없이 따라오는지 본 다음, 두 탭과 검색 결과도 같은지 본다
    async everywhere(id, want, title) {
      await it.go(`#/issue/${id}`);
      let page;
      const fits = () => page.top === want.progress && page.mark === want.mark && page.now === want.now && (want.state ? want.state.test(page.state ?? '') : page.state === null) && page.finish === Boolean(want.finish) && page.turns === (want.mark === 'run');
      await until(async () => { page = await it.page(); return fits(); }, '문제 화면', 10_000).catch(async () => { const view = await lab.view(id); throw new Error(`문제 화면: 바란 것 ${JSON.stringify({ ...want, state: String(want.state) })}, 화면 ${JSON.stringify(page)}, 서버 ${JSON.stringify([view.mark, view.progress, view.why, view.step])}`); });
      if (want.gone) assert.equal(await it.row(id), null, '프로젝트 탭에는 없다'); else await it.rowIs(id, want, '프로젝트 탭');
      await browser.press('최근 작업'); await it.rowIs(id, want, '최근 작업 탭');
      await it.find(title); await it.rowIs(id, want, '검색 결과'); await it.find('');
      await browser.press('프로젝트');
      return `${page.now} / ${page.state ?? '-'}`;
    },
    // 완료한 문제가 그대로 보이고, 옮겨 갈 틈을 준 뒤에도 그 화면이다. left: 탭 제목에 보이는 남은 답할 것의 수
    async stays(id, left) {
      await until(async () => (await it.page()).top === '완료', '보던 문제가 완료로 바뀜');
      await sleep(1500);
      assert.deepEqual([await run('location.hash'), (await it.page()).top], [`#/issue/${id}`, '완료'], '보던 문제에 머문다');
      assert.equal(Number(/^\((\d+)\)/.exec(await run('document.title'))?.[1] ?? 0), left, '남은 답할 것');
    },
    calm: async () => { assert.deepEqual(browser.errors, [], '화면에서 난 오류가 없다'); assert.equal(await run('window.same'), true, '처음 연 화면 그대로다(새로고침되지 않음)'); },
  };
  return it;
}

const RUNNING = /^AI가 지금 일하고 있습니다$/;
const LOOK = {
  plan: { mark: 'run', progress: '계획', now: '계획', state: RUNNING }, work: { mark: 'run', progress: '작업', now: '작업', state: RUNNING }, check: { mark: 'run', progress: '검증', now: '검증', state: RUNNING },
  review: { mark: 'review', progress: '완료대기', now: '완료대기', state: null, finish: true }, over: { mark: 'ok', progress: '완료', now: null, state: null, gone: true },
};
const asked = (now, why, more = '') => ({ mark: 'ask', progress: '응답대기', now: `${now} · 응답대기`, why, state: new RegExp(`^응답대기 · .*${more}$`) });

// ── 1. 처음부터 끝까지 한 문제 ──
async function flow(home) {
  const it = await start('흐름', home);
  const { lab, browser } = it;
  const { id, owner } = await it.issue('가 단추 고치기');
  await it.check('계획: 오너만 돈다', () => it.everywhere(id, LOOK.plan, '가 단추'));
  await owner.tool('delegate', { assignments: [job('화면', 'src')] }); await owner.end();
  let lead = await it.turn(id, '화면');
  await it.check('작업: 담당이 돈다', () => it.everywhere(id, LOOK.work, '가 단추'));
  await it.check('도는 문제는 홈의 진행 중에 도는 모양으로 있다', async () => { await it.go('#/'); await until(async () => (await it.home()).some((line) => line.id === id && line.part === '진행 중' && line.mark === 'run'), '홈'); });
  let root = await it.took(id, lead, '화면');
  await it.check('작업: 오너가 보고를 살피는 동안 계획으로 돌아가지 않는다', () => it.everywhere(id, LOOK.work, '가 단추'));
  await root.tool('delegate', { assignments: [job('테스트', 'test')] }); await root.end();
  lead = await it.turn(id, '테스트');
  await it.check("검증: '테스트' 담당이 돈다", () => it.everywhere(id, LOOK.check, '가 단추'));
  await lead.tool('delegate', { assignments: [job('일꾼', 'test')] }); await lead.end();
  const worker = await it.turn(id, '일꾼');
  await it.check('검증: 테스트 담당이 나눠 준 작업자만 돈다', () => it.everywhere(id, LOOK.check, '가 단추'));
  await worker.tool('report', done()); await worker.end();
  lead = await it.turn(id, '테스트');
  await lead.tool('accept', { id: (await lab.find(id, '일꾼')).id });
  root = await it.took(id, lead, '테스트');
  await it.go('#/');
  await root.tool('report', { result: 'done', summary: '단추가 다시 눌립니다' }); await root.end();
  await it.check("결과 알림: 홈에 있으면 '결과가 왔습니다' 가 뜨고 답할 것에 들어간다", async () => {
    await browser.shows('결과가 왔습니다');
    await until(async () => (await it.home()).some((line) => line.id === id && line.mark === 'review' && line.part.startsWith('내가 답할 것') && line.text.includes('완료대기') && line.text.includes('단추가 다시 눌립니다')), '홈의 완료대기 줄');
    await it.shot('홈 완료대기');
  });
  await it.check("완료대기: 결과 아래와 위쪽에 '완료' 단추", async () => { const seen = await it.everywhere(id, LOOK.review, '가 단추'); assert.equal((await it.page()).done, '대기,계획,작업,검증'); await it.shot('완료대기'); return seen; });
  await it.check('저절로 완료되지 않는다: 5초를 두고, 서버를 껐다 켜도 그대로다', async () => {
    await sleep(5000); await lab.down(); await sleep(500); await lab.up(); await sleep(3000);
    assert.equal(lab.db('SELECT status FROM issues WHERE id = ?', id)[0].status, 'open');
    await it.everywhere(id, LOOK.review, '가 단추');
  });
  await it.check("결과 아래의 '완료' 를 누르면 완료되고, 답할 것이 하나도 없어도 홈으로 가지 않고 보던 문제에 머문다", async () => {
    await it.go(`#/issue/${id}`); await it.click('.box.review button');
    await until(() => lab.db('SELECT status FROM issues WHERE id = ?', id)[0].status === 'done', '완료됨');
    await it.stays(id, 0);
  });
  await it.check('완료: 최근 작업과 검색에만 있고 단계 점이 모두 찬다', async () => {
    await it.go(`#/issue/${id}`);
    await until(async () => (await it.page()).top === '완료', '문제 화면');
    const page = await it.page();
    assert.equal(page.done, '대기,계획,작업,검증,완료'); assert.equal(page.state, null); assert.equal(page.finish, false);
    assert.equal(await it.row(id), null);
    await browser.press('최근 작업'); await it.rowIs(id, LOOK.over, '최근 작업 탭'); await it.find('가 단추'); await it.rowIs(id, LOOK.over, '검색'); await it.find(''); await browser.press('프로젝트');
  });
  await it.check("'완료 취소' 를 누르면 완료대기로 돌아온다", async () => { await browser.press('완료 취소'); await it.everywhere(id, LOOK.review, '가 단추'); });
  await it.check('결과 뒤에 이어 말하면 다시 계획부터 진행되고, 완료 단추가 사라진다', async () => {
    await it.run("document.querySelector('main textarea').focus()"); await browser.send('Input.insertText', { text: '색도 바꿔 줘' }); await browser.press('보내기');
    root = await it.turn(id); assert.match(root.prompt, /색도 바꿔 줘/);
    await it.everywhere(id, LOOK.plan, '가 단추');
    assert.equal((await it.page()).done, '대기', '지난 단계의 점이 비워진다');
  });
  await root.tool('propose_plan', { level: 'L3', reason: '두 영역', text: '함께 합니다', assignments: [job('서버', 'server'), job('테스트', 'test')] }); await root.end();
  const [server, tester] = [await it.turn(id, '서버'), await it.turn(id, '테스트 (2)')];
  await it.check("'서버' 와 '테스트' 가 함께 돌면 작업", () => it.everywhere(id, LOOK.work, '가 단추'));
  await server.tool('report', done()); await server.end();
  await it.check("'서버' 가 끝나고 '테스트' 만 남으면 검증", () => it.everywhere(id, LOOK.check, '가 단추'));
  root = await it.took(id, tester, '테스트 (2)');
  await root.tool('accept', { id: (await lab.find(id, '서버')).id });
  await root.tool('delegate', { assignments: [job('서버', 'server')] }); await root.end();
  const again = await it.turn(id, '서버 (2)');
  await it.check("'서버' 만 돌면 검증이 아니라 작업", () => it.everywhere(id, LOOK.work, '가 단추'));
  root = await it.took(id, again, '서버 (2)');

  // 허브의 검증자
  await lab.api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: { id: 'fake' } });
  await root.tool('propose_plan', { level: 'L3', reason: '화면도', text: '화면도 고칩니다', assignments: [job('화면', 'src')] }); await root.end();
  lead = await it.turn(id, '화면 (2)'); await lead.act('edit', 'src/a.txt', '새 글');
  root = await it.took(id, lead, '화면 (2)');
  await root.tool('report', { result: 'done', summary: '색을 바꿨습니다', commitMessage: '색 바꿈' }); await root.end();
  await it.check('검증: 허브의 검증자가 돈다', async () => { await it.turn(id, '검증자'); return it.everywhere(id, LOOK.check, '가 단추'); });
  const verifier = await it.turn(id, '검증자');
  await verifier.tool('report', { rules: (await lab.detail(id, '검증자')).rules.map((rule) => ({ id: rule.id, kept: 'yes', why: '봤음' })), findings: [] }); await verifier.end();
  await it.check('검증자가 지적 없이 끝나면 완료대기', () => it.everywhere(id, LOOK.review, '가 단추'));
  await it.check('최근 작업 탭을 연 채로도 새로고침 없이 따라 바뀐다', async () => {
    await it.go('#/'); await browser.press('최근 작업'); await it.rowIs(id, LOOK.review, '최근 작업');
    await lab.api(`/api/issues/${id}/messages`, { text: '하나 더' }); await it.rowIs(id, LOOK.plan, '최근 작업');
    const last = await it.turn(id); await last.tool('ask_user', { questions: [ask('어느 색?')] }); await last.end();
    await it.rowIs(id, { mark: 'ask', progress: '응답대기', why: /^질문 1개$/ }, '최근 작업'); await browser.press('프로젝트');
  });
  await it.check('화면 오류도 새로고침도 없었다', it.calm);
}

// ── 2. 응답대기와 대기 ──
async function waits(home) {
  const it = await start('기다림', home);
  const { lab, browser } = it;
  // 질문과 '다른 일은 계속 돌고 있습니다'
  const first = await it.issue('나 질문');
  await first.owner.tool('delegate', { assignments: [job('화면', 'src')] });
  await first.owner.tool('ask_user', { questions: [ask('순서는?'), ask('색은?')] }); await first.owner.end();
  const busy = await it.turn(first.id, '화면');
  await it.check("응답대기 중 다른 담당이 돌면 '다른 일은 계속 돌고 있습니다'", async () => { const seen = await it.everywhere(first.id, asked('작업', /^질문 2개$/, '질문 2개 · 다른 일은 계속 돌고 있습니다'), '나 질문'); await it.shot('다른 일은 계속'); return seen; });
  await it.check('응답대기인 문제는 홈의 답할 것에 있다', async () => { await it.go('#/'); await until(async () => (await it.home()).some((line) => line.id === first.id && line.part.startsWith('내가 답할 것') && line.mark === 'ask' && line.text.includes('질문 2개')), '홈'); });
  await busy.tool('report', done()); await busy.end();
  const between = await it.turn(first.id);
  await it.check('질문을 둔 채 오너가 보고를 살피는 중', () => it.everywhere(first.id, asked('작업', /^질문 2개$/, '질문 2개 · 다른 일은 계속 돌고 있습니다'), '나 질문'));
  await between.tool('accept', { id: (await lab.find(first.id, '화면')).id }); await between.end();
  await it.check("도는 것이 없으면 그 글이 사라진다", () => it.everywhere(first.id, asked('작업', /^질문 2개$/, '질문 2개'), '나 질문'));
  await it.check('답을 보내면 다시 돈다', async () => { await it.go(`#/issue/${first.id}`); await browser.press('모두 추천대로'); const next = await it.turn(first.id); await it.everywhere(first.id, LOOK.work, '나 질문'); await next.tool('report', { result: 'done', summary: '끝' }); await next.end(); await it.everywhere(first.id, LOOK.review, '나 질문'); });

  // 계획 승인
  const plan = await it.issue('다 승인');
  await plan.owner.tool('propose_plan', { level: 'L2', reason: '바뀜', text: '저장 방식을 바꿉니다', risk: '잠깐 안 보일 수 있습니다', assignments: [job('화면', 'src')] }); await plan.owner.end();
  await it.check('계획 승인: 계획 자리에 머문 응답대기', () => it.everywhere(plan.id, asked('계획', /^계획 승인$/, '계획 승인'), '다 승인'));
  await it.check('승인하면 작업으로', async () => { await it.go(`#/issue/${plan.id}`); await browser.press('이대로 진행'); await it.turn(plan.id, '화면'); await it.everywhere(plan.id, LOOK.work, '다 승인'); });
  // 명령 확인: 멈춘 그 배정뿐이면 '다른 일' 이 없다
  const danger = await it.turn(plan.id, '화면');
  danger.fire('shell', 'npm publish'); // 아래에서 거부하므로 실행되지 않는다
  await it.check("명령 확인: 그 배정만 있으면 '다른 일' 이라고 하지 않는다", () => it.everywhere(plan.id, asked('작업', /^명령 확인$/, '명령 확인'), '다 승인'));
  await it.check('거부하면 이어서 돈다', async () => { await it.go(`#/issue/${plan.id}`); await browser.press('거부'); await sleep(1500); assert.equal(await it.run('location.hash'), `#/issue/${plan.id}`, '답해도 보던 문제에 머문다'); await it.everywhere(plan.id, LOOK.work, '다 승인'); });

  // 같은 파일을 기다림: 앞일이 끝남 / 중단됨 / 내 답을 기다림
  const holder = await it.working('라 앞일');
  await holder.lead.act('edit', 'src/same.txt', '앞');
  const sleeper = await it.working('마 뒷일');
  const refused = await sleeper.lead.act('edit', 'src/same.txt', '뒤');
  await sleeper.lead.end();
  const WAITS = { mark: 'wait', progress: '대기', now: '작업 · 대기', why: /라 앞일.*같은 파일|같은 파일.*라 앞일/, state: /^대기 · .*라 앞일/ };
  await it.check('같은 파일: 온 자리(작업)에 머문 대기이고, 무엇을 기다리는지 보인다', async () => { assert.ok(refused.isError); const seen = await it.everywhere(sleeper.id, WAITS, '마 뒷일'); await it.shot('같은 파일 대기'); return `${seen} / ${(await it.page()).blocker?.replace(/\s+/g, ' ')}`; });
  await it.check('기다리는 문제는 홈의 진행 중에 까닭과 함께 있다', async () => { await it.go('#/'); await until(async () => (await it.home()).some((line) => line.id === sleeper.id && line.mark === 'wait' && line.part === '진행 중' && line.text.includes('라 앞일')), '홈'); });
  await holder.lead.tool('ask_up', { questions: [ask('둘 중?')] }); await holder.lead.end();
  const up = await it.turn(holder.id); await up.tool('ask_user', { questions: [ask('둘 중?')] }); await up.end();
  await it.check("앞일이 내 답을 기다리면 '답하면 풀림' 이 붙는다", async () => {
    await it.go(`#/issue/${sleeper.id}`);
    await until(async () => { const row = await it.row(sleeper.id); return row.progress === '대기|답하면 풀림' && row.mark === 'wait'; }, '왼쪽 줄', 10_000).catch(async (error) => { throw new Error(`${error.message}: ${JSON.stringify([await it.row(sleeper.id), await it.page()])}`); });
    return (await it.page()).blocker?.replace(/\s+/g, ' ');
  });
  await lab.api(`/api/issues/${holder.id}/messages`, { text: '1. 추천대로' });
  const upAgain = await it.turn(holder.id); const question = /Q(\d+)/.exec(upAgain.prompt)?.[0];
  await upAgain.tool('answer', { id: lab.db("SELECT id FROM questions WHERE issue_id = ? AND to_id IS NOT NULL ORDER BY id LIMIT 1", holder.id).map((row) => `Q${row.id}`)[0] ?? question, answer: '가', basis: '사용자의 답' }); await upAgain.end();
  const holding = await it.turn(holder.id, '화면');
  await it.go(`#/issue/${sleeper.id}`);
  await holding.tool('report', done()); await holding.end();
  await it.check('앞일이 끝나면 기다리던 문제가 새로고침 없이 작업으로 바뀐다', () => it.everywhere(sleeper.id, LOOK.work, '마 뒷일'));
  const woke = await it.turn(sleeper.id, '화면');
  await woke.act('edit', 'src/same.txt', '뒤');
  const third = await it.working('바 셋째'); await third.lead.act('edit', 'src/same.txt', '셋'); await third.lead.end();
  await it.check('같은 파일을 또 기다린다', () => it.everywhere(third.id, { ...WAITS, why: /마 뒷일/, state: /마 뒷일/ }, '바 셋째'));
  await it.check("앞일을 '중단' 하면 기다리던 문제가 이어지고, 중단한 문제는 까닭과 함께 멈춘 것으로 보인다", async () => {
    await it.go(`#/issue/${sleeper.id}`); await browser.press('중단');
    let seen; await until(async () => { seen = await it.row(sleeper.id); return !seen.turns && /말을 보내면 이어서 함/.test(seen.why ?? ''); }, '중단한 줄', 10_000);
    await it.shot('중단');
    const between = (await it.row(third.id)).why; // 멈춘 프로세스가 사라질 때까지는 까닭만 바뀐 채 기다린다
    await it.turn(third.id, '화면', 120_000); await it.everywhere(third.id, LOOK.work, '바 셋째');
    return `중단한 문제: ${seen.progress} · ${seen.why} / 그사이 기다리던 문제: ${between}`;
  });
  await it.check('중단한 문제에 말하면 이어진다', async () => { await lab.api(`/api/issues/${sleeper.id}/messages`, { text: '계속해' }); await it.turn(sleeper.id); await it.everywhere(sleeper.id, LOOK.work, '마 뒷일'); });
  // 실패
  const broken = await it.issue('사 실패'); broken.owner.fire('crash', '알 수 없는 오류');
  await it.check('실패: 응답대기이고 모양은 실패', async () => {
    for (let turn = 0; turn < 6 && (await lab.find(broken.id, '오너')).status !== 'failed'; turn += 1) { try { (await it.turn(broken.id, '오너', 4000)).fire('crash', '알 수 없는 오류'); await sleep(1500); } catch { /* 실패로 굳었거나 쉬는 중 */ } }
    return it.everywhere(broken.id, { mark: 'fail', progress: '응답대기', now: '계획 · 응답대기', why: /^실패$/, state: /^응답대기 · 실패$/ }, '사 실패');
  });
  await it.check('화면 오류도 새로고침도 없었다', it.calm);
}

// ── 3. 바깥 환경을 기다림과 헛돌기 ──
async function outside(home) {
  const it = await start('바깥', home, { envProbeMs: 4000 });
  const { lab } = it;
  const store = await it.issue('자 충전'); store.owner.fire('limit', Date.now() + 25_000);
  await it.check('한도: 까닭이 있는 대기', () => it.everywhere(store.id, { mark: 'lim', progress: '대기', now: '계획 · 대기', why: /충전/, state: /^대기 · .*충전/ }, '자 충전'));
  const fresh = await lab.ask('차 아직');
  await it.check('시작도 못 한 문제: 대기 단계이고 까닭이 보인다', async () => { const seen = await it.everywhere(fresh, { mark: 'lim', progress: '대기', now: '대기', why: /충전/, state: /^대기 · .*충전/ }, '차 아직'); await it.shot('한도 대기'); return seen; });
  await it.check('충전되면 둘 다 저절로 이어지고 화면도 따라 바뀐다', async () => { await it.turn(fresh); await it.everywhere(fresh, LOOK.plan, '차 아직'); await it.turn(store.id); await it.everywhere(store.id, LOOK.plan, '자 충전'); });
  (await it.turn(fresh)).fire('crash', 'fetch failed', 'network');
  await it.check('인터넷이 끊김: 까닭이 있는 대기', () => it.everywhere(fresh, { mark: 'wait', progress: '대기', now: '계획 · 대기', why: /인터넷/, state: /^대기 · .*인터넷/ }, '차 아직'));
  await it.turn(fresh);
  (await it.turn(fresh)).fire('crash', 'login', 'login');
  await it.check('로그인이 풀림: 응답대기', () => it.everywhere(fresh, { mark: 'ask', progress: '응답대기', now: '계획 · 응답대기', why: /로그인/, state: /^응답대기 · .*로그인/ }, '차 아직'));
  const back = await it.turn(fresh); // 시험해 본 이 턴이 끝까지 가야 로그인이 돌아온 것으로 본다
  await back.tool('report', { result: 'done', summary: '끝' }); await back.end();

  // 헛돌기를 몇 초 만에 알리게 바꿔 다시 켠다. 앞에서 하면 위의 문제들까지 헛도는 것으로 보인다
  await lab.down();
  const settings = new Store(path.join(lab.data, 'hub.db')); settings.setSetting('config', { ...settings.setting('config'), stallIdleMs: 4000 }); settings.close();
  await lab.up();
  const idle = await it.working('아 헛돎');
  await it.check('헛도는 것 같음: 응답대기', async () => { const seen = await it.everywhere(idle.id, { mark: 'ask', progress: '응답대기', now: '작업 · 응답대기', why: /^헛도는 것 같음$/, state: /^응답대기 · 헛도는 것 같음/ }, '아 헛돎'); await it.shot('헛돎'); return seen; });
  await it.check("헛도는 그 배정뿐이면 '다른 일은 계속 돌고 있습니다' 라고 하지 않는다", async () => { const { state } = await it.page(); assert.doesNotMatch(state, /다른 일은/); });
  await it.check('화면 오류도 새로고침도 없었다', it.calm);
}

// ── 4. 기존 기능과 일부러 만든 상황 ──
async function troubles(home) {
  const it = await start('상황', home);
  const { lab, browser } = it;
  const statusOf = (id) => lab.db('SELECT status FROM issues WHERE id = ?', id)[0].status;
  const [one, two, three] = [await it.result('카 하나'), await it.result('타 둘'), await it.result('파 셋')];
  await it.check('목록 순서: 두 탭 모두 최근에 바뀐 것부터', async () => { await until(async () => (await it.rows()).length === 3, '세 줄'); assert.deepEqual(await it.rows(), [three, two, one]); await browser.press('최근 작업'); await until(async () => (await it.rows()).length === 3, '세 줄'); assert.deepEqual(await it.rows(), [three, two, one]); await browser.press('프로젝트'); });
  await it.check('검색: 제목으로 찾고, 없는 말이면 없다고 한다', async () => { await it.find('타 둘'); await until(async () => JSON.stringify(await it.rows()) === JSON.stringify([two]), '하나만'); await it.find('없는 말'); await browser.shows("'없는 말' 이 든 제목이 없습니다"); await it.find(''); });
  await it.check('보류하면 답할 것에서 빠지고 목록 맨 아래에 보류로 보이며, 풀면 돌아온다', async () => {
    await it.go('#/'); await until(async () => (await it.home()).filter((line) => line.part.startsWith('내가 답할 것')).length === 3, '답할 것 셋');
    await it.run(`document.querySelector('.home [data-line="${three}"]').focus()`);
    for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, code: 'KeyH', key: 'h', windowsVirtualKeyCode: 72 });
    await until(async () => (await it.home()).filter((line) => line.part.startsWith('내가 답할 것')).length === 2, '답할 것 둘');
    assert.deepEqual(await it.rows(), [two, one, three]);
    assert.equal((await it.row(three)).progress, '보류|완료대기');
    await lab.api(`/api/issues/${three}/hold`, { held: false });
    await until(async () => (await it.home()).filter((line) => line.part.startsWith('내가 답할 것')).length === 3, '다시 셋');
  });
  await it.check("'완료' 를 누르면 다른 문제에 답할 것이 남아 있어도 보던 문제에 머문다", async () => { await it.go(`#/issue/${three}`); await it.click('[data-complete]'); await it.stays(three, 2); assert.equal(statusOf(three), 'done'); assert.deepEqual([statusOf(one), statusOf(two)], ['open', 'open']); });

  // 완료를 빠르게 두 번: 보던 문제에 머물러 같은 자리에 '완료 취소' 가 바로 뜬다
  await it.run(`window.clicks = []; document.addEventListener('mousedown', (event) => window.clicks.push([Math.round(performance.now()), location.hash, event.target.closest('button')?.innerText ?? event.target.tagName]), true); true`);
  const pressed = async () => { const [first, second] = (await it.run('window.clicks')).slice(-2); return `실제 간격 ${second[0] - first[0]}ms, 첫째 ${first[1]} '${first[2]}', 둘째 ${second[1]} '${second[2]}'`; };
  for (const [where, selector, gap] of [['위쪽', '[data-complete]', 0], ['위쪽', '[data-complete]', 60], ['위쪽', '[data-complete]', 200], ['위쪽', '[data-complete]', 450], ['결과 아래', '.box.review button', 60], ['결과 아래', '.box.review button', 200]]) {
    const pair = [await it.result(`${where} ${gap} 가`), await it.result(`${where} ${gap} 나`)];
    await it.check(`${where} '완료' 를 ${gap}ms 간격으로 두 번 누르면 그 문제만 완료된다`, async () => {
      await it.go(`#/issue/${pair[0]}`); await until(async () => (await it.page()).finish, '열림'); await sleep(300);
      const open = () => lab.db("SELECT id FROM issues WHERE status = 'open'").map((row) => row.id);
      const before = open();
      await it.click(selector, { times: 2, gap }); await sleep(2000);
      const closed = before.filter((id) => !open().includes(id));
      assert.deepEqual(closed, [pair[0]], `완료된 문제 ${closed.length}개 · ${await pressed()}`);
      return pressed();
    });
  }
  const keyed = [await it.result('엔터 가'), await it.result('엔터 나')];
  await it.check("'완료' 에 초점을 두고 Enter 를 200ms 간격으로 두 번 눌러도 그 문제만 완료된다", async () => {
    await it.go(`#/issue/${keyed[0]}`); await until(async () => (await it.page()).finish, '열림'); await sleep(300);
    const open = () => lab.db("SELECT id FROM issues WHERE status = 'open'").map((row) => row.id);
    const before = open();
    await it.run("document.querySelector('[data-complete]').focus()");
    for (const wait of [200, 2000]) { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' && { text: '\r' }) }); await sleep(wait); }
    const closed = before.filter((id) => !open().includes(id));
    assert.deepEqual(closed, [keyed[0]], `완료된 문제 ${closed.length}개`);
  });
  // 완료 뒤에도 그 문제에 정할 것이 남으면 초점이 그 카드로 간다. 그때도 두 번째 누름이 완료를 되돌리지 않는다
  for (const gap of [120, 300]) {
    const memo = await it.working(`기억 ${gap}`);
    await memo.lead.tool('suggest_memory', { items: [{ kind: 'rule', text: `늘 이렇게 한다 ${gap}` }] });
    const root = await it.took(memo.id, memo.lead, '화면'); await root.tool('report', { result: 'done', summary: '끝' }); await root.end();
    await it.check(`기억 제안이 있는 문제에서 '완료' 를 ${gap}ms 간격으로 두 번 눌러도 완료로 남는다`, async () => {
      await it.go(`#/issue/${memo.id}`); await until(async () => (await it.page()).finish, '열림'); await sleep(300);
      await it.click('[data-complete]', { times: 2, gap }); await sleep(2000);
      assert.equal(statusOf(memo.id), 'done', await pressed());
      return pressed();
    });
  }

  const tidied = await it.result('기억 정리가 남음');
  await it.check('기억 정리가 남은 결과: 응답대기이고 완료 단추는 그대로 보이며, 정하면 완료대기가 된다', async () => {
    const store = new Store(path.join(lab.data, 'hub.db'));
    store.insert('tidies', { agent_id: store.one("SELECT id FROM agents WHERE name = '화면'").id, issue_id: tidied, status: 'pending', body: { before: 3, after: 2, removed: [], added: [] }, created_at: Date.now() }); store.close();
    await lab.api(`/api/issues/${tidied}/models`, { models: {} }); // 바뀌었다고 알린다
    await it.everywhere(tidied, { mark: 'ask', progress: '응답대기', now: '응답대기', why: /^기억 정리$/, state: /^응답대기 · 기억 정리$/, finish: true }, '기억 정리가').catch(async (error) => { if (!(await it.page()).now.includes('완료 · 응답대기')) throw error; await it.everywhere(tidied, { mark: 'ask', progress: '응답대기', now: '완료 · 응답대기', why: /^기억 정리$/, state: /^응답대기 · 기억 정리$/, finish: true }, '기억 정리가'); });
    await it.shot('기억 정리'); await browser.press('그대로 두기'); await sleep(1500);
    await it.everywhere(tidied, LOOK.review, '기억 정리가');
  });

  // 완료와 새 말이 겹침
  for (const [name, order] of [['완료가 먼저', ['complete', 'messages']], ['말이 먼저', ['messages', 'complete']]]) {
    const id = await it.result(`겹침 ${name}`);
    await it.check(`완료와 새 말이 겹침(${name}): 말이 묻히지 않는다`, async () => {
      const said = await Promise.allSettled(order.map((what) => lab.api(`/api/issues/${id}/${what}`, what === 'messages' ? { text: '잠깐, 이것도' } : {})));
      const turn = await it.turn(id); assert.match(turn.prompt, /잠깐, 이것도/); assert.equal(statusOf(id), 'open');
      await it.everywhere(id, LOOK.plan, `겹침 ${name}`);
      return said.map((item, index) => `${order[index]}: ${item.reason?.message ?? '됨'}`).join(' / ');
    });
  }
  await it.check('오너가 보고하는 사이 보낸 말: 완료대기에 머물지 않고 이어서 한다', async () => {
    const { id, owner } = await it.issue('사이에 온 말'); await owner.tool('report', { result: 'done', summary: '끝' });
    await lab.api(`/api/issues/${id}/messages`, { text: '아 그리고' }); await owner.end();
    const turn = await it.turn(id); assert.match(turn.prompt, /아 그리고/); await it.everywhere(id, LOOK.plan, '사이에 온');
  });
  await it.check('도는 중에 완료를 누르면 완료되지 않고 까닭을 알린다', async () => {
    const { id } = await it.issue('도는 중'); await it.go(`#/issue/${id}`); await until(async () => (await it.page()).top === '계획', '도는 중'); await it.click('[data-complete]');
    await browser.shows('아직 진행 중입니다'); assert.equal(statusOf(id), 'open');
  });
  await it.check('결과 직후 서버를 강제로 껐다 켜도 완료대기이고 결과가 남는다', async () => {
    const { id, owner } = await it.issue('직후 재시작'); await it.go(`#/issue/${id}`);
    await owner.tool('report', { result: 'done', summary: '재시작 앞의 결과' }); owner.leave(); await lab.down(); await sleep(1500); await lab.up();
    await it.everywhere(id, LOOK.review, '직후 재시작'); assert.match(await browser.text(), /재시작 앞의 결과/); assert.equal(statusOf(id), 'open');
  });

  // 긴 글과 좁은 폭
  const long = await it.result('긴 제목');
  it.change('UPDATE issues SET title = ? WHERE id = ?', '아주긴제목'.repeat(200), long);
  const holder = await it.working('쥔 일'); await holder.lead.act('edit', 'src/l.txt', '1');
  it.change('UPDATE issues SET title = ? WHERE id = ?', `쥔 ${'끝없이긴제목'.repeat(150)}`, holder.id);
  const waiter = await it.working('기다리는 일'); await waiter.lead.act('edit', 'src/l.txt', '2'); await waiter.lead.end();
  const fits = `(() => { const side = document.querySelector('.side'); const out = [];
    for (const row of side.querySelectorAll('[data-issue]')) { const box = row.getBoundingClientRect(); const part = (at) => row.querySelector(at)?.getBoundingClientRect();
      const [title, state] = [part('.t'), part('.progress')]; if (row.scrollWidth > row.clientWidth + 1 || box.height > 60 || title.width < 60 || state.right > box.right + 1 || state.width < 10) out.push([row.dataset.issue, Math.round(box.width), Math.round(box.height), Math.round(title.width), row.scrollWidth - row.clientWidth]); }
    return { width: Math.round(side.getBoundingClientRect().width), out, page: document.documentElement.scrollWidth - innerWidth }; })()`;
  await it.check('왼쪽 폭 200px, 아주 긴 제목과 까닭: 줄이 넘치지 않고 상태 글이 온전히 보인다', async () => {
    await it.go(`#/issue/${waiter.id}`); await until(async () => (await it.row(waiter.id))?.mark === 'wait', '대기');
    const at = await it.run("(() => { const box = document.querySelector('.side').getBoundingClientRect(); return { x: box.right + 1, y: 450 }; })()");
    const mouse = (type, x) => browser.send('Input.dispatchMouseEvent', { type, x, y: at.y, button: 'left', buttons: 1, clickCount: 1 });
    await mouse('mousePressed', at.x); for (const step of [20, 60, 120, 200]) await mouse('mouseMoved', at.x - step); await mouse('mouseReleased', at.x - 200); await sleep(300);
    const seen = await it.run(fits); await it.shot('폭 200');
    assert.deepEqual([seen.width, seen.out], [200, []], JSON.stringify(seen)); assert.ok(seen.page <= 0, `가로로 넘침 ${seen.page}`);
    const why = await it.run(`(() => { const why = document.querySelector('.side [data-issue="${waiter.id}"] .why').getBoundingClientRect(); return Math.round(why.width); })()`);
    return `까닭에 남은 폭 ${why}px`;
  });
  await it.check('아주 긴 제목의 문제 화면: 완료 단추가 밀려나지 않는다', async () => { await it.go(`#/issue/${long}`); await until(async () => (await it.page()).finish, '열림'); const box = await it.run("(() => { const box = document.querySelector('[data-complete]').getBoundingClientRect(); return [box.width, box.right <= innerWidth, document.documentElement.scrollWidth <= innerWidth]; })()"); await it.shot('긴 제목'); assert.ok(box[0] > 20 && box[1] && box[2], JSON.stringify(box)); });

  // 서버가 모르는 것을 주거나 주지 않음. 이것만 받은 자료를 고쳐 본다
  await it.check('mark 를 모르거나 progress·why·step 이 없어도 화면이 깨지지 않는다', async () => {
    await it.run(`{ const read = window.fetch; window.fetch = async (url, options) => { const answer = await read(url, options); if (!/\\/api\\/(state|issues)/.test(String(url)) || options?.method === 'POST') return answer; const value = await answer.json();
      const spoil = (issue) => { issue.mark = '새것'; delete issue.progress; delete issue.why; delete issue.blocker; }; value.issues?.forEach?.(spoil); value.items?.forEach?.(spoil); if (value.rootId) { spoil(value); delete value.step; delete value.skipped; value.skipped = []; }
      return new Response(JSON.stringify(value), { status: answer.status, headers: { 'content-type': 'application/json' } }); }; } true`);
    await lab.api(`/api/issues/${long}/hold`, { held: true }); await lab.api(`/api/issues/${long}/hold`, { held: false });
    await until(async () => { const row = await it.row(long); return row?.mark === 'wait' && row.progress === ''; }, '왼쪽 줄');
    for (const at of ['#/', `#/issue/${waiter.id}`, `#/issue/${long}`]) { await it.go(at); await sleep(500); assert.ok((await browser.text()).includes('서버 재시작'), `${at} 가 보인다`); }
    await browser.press('최근 작업'); await sleep(500); assert.equal((await it.row(long)).mark, 'wait');
    await it.shot('모르는 상태');
  });
  await it.check('화면 오류도 새로고침도 없었다', it.calm);
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 단계 '));
const home = path.join(base, 'hub');
copyHub(home);
await build({ root: path.join(ROOT, 'web'), configFile: path.join(ROOT, 'web', 'vite.config.js'), logLevel: 'error', build: { outDir: path.join(home, 'web', 'dist'), emptyOutDir: true } });
const parts = Object.entries({ 흐름: flow, 기다림: waits, 바깥: outside, 상황: troubles }).filter(([name]) => !only || only.split(',').includes(name));
(await Promise.allSettled(parts.map(([, part]) => part(home)))).forEach((part, index) => { if (part.status === 'rejected') { results.push({ ok: false, what: `[${parts[index][0]}] 도중에 멈춤`, line: part.reason.stack }); console.log(`✗ [${parts[index][0]}] 도중에 멈춤`, part.reason); } });
await Promise.allSettled(browsers.map((browser) => browser.close()));
for (const { reason } of [...await Promise.allSettled(cleanups.map((work) => work())), ...await Promise.allSettled([clear(base)])]) if (reason) console.log(`  정리하지 못함: ${reason.message}`);
const bad = results.filter((item) => !item.ok);
console.log(`\n확인 ${results.length}개 · 어긋남 ${bad.length}개 · ${((Date.now() - began) / 1000).toFixed(0)}초${bad.map((item) => `\n✗ ${item.what}`).join('')}`);
process.exit(bad.length ? 1 : 0); // 사라지지 않은 브라우저를 기다리느라 끝나지 않는 일이 없게 한다
