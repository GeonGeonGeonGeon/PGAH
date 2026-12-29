// 멈추기와 되돌리기를 진짜 서버·중계·셸 스크립트로 보는 도구(undo-lab.test.js 가 쓴다)와, 되돌리기 확인 창을 진짜 화면으로 보는 확인.
//   node test/undo-lab.js [화면을 남길 폴더]
// 확인 창은 막힌 까닭이 여럿인 때와 좁은 화면, '지워집니다' 표시가 되돌린 뒤 정말 없어진 파일과 같은지를 본다. Edge 가 필요해 npm test 에는 들어 있지 않다. 화면은 임시 폴더에 빌드해 web/dist 를 바꾸지 않는다.
// CLI 는 대본이라 토큰을 쓰지 않는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clear, makeLab, sleep, until } from './lab.js';

export const WAIT = 120_000; // 다른 시험과 함께 돌면 멈춘 프로세스가 사라지는 데 30초를 넘기도 한다
export const slash = (file) => file.replaceAll('\\', '/');
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const size = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };

// 사용자의 말 '일 가 나' 는 배정 '가'·'나' 를 만든다. 무엇을 할지는 plan.json 의 그 이름에 적는다.
// { to, paths, edits: { 파일: 내용 }, loops: [{ file, how }], steps, workers: [배정 이름], then: 'report'(기본) | 'wait'(go 가 생길 때까지) | 'silent'(보고 없이 턴을 끝내고, 다음 턴은 go 가 생길 때까지 돈다) | 'ask'(위에 묻고 턴을 끝낸다) }
// loops 의 how: front 는 끝날 때까지 기다린다. orphan 과 bare 는 뒤에 띄운다. once 를 주면 그 이름의 파일이 생긴 뒤 한 번만, same 이면 늘 같은 내용을 쓴다.
// steps 는 loops 뒤에 차례로 한다: { write: [파일, 내용] }(편집 도구가 아니라 스크립트로 쓴다), { wait: 이름 }(그 파일이 생길 때까지), { mark: 이름 }(파일을 만든다), { drop: 파일 }(스크립트로 지운다). workers 가 있으면 나눠 주고 턴을 끝낸다.
// revive 면 보고할 때 들은 '앞 내용은 <사본>' 대로 사본을 읽어 파일을 되살리고 다시 보고한다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const at = (name) => path.join(base, name);
const plan = () => JSON.parse(fs.readFileSync(at('plan.json'), 'utf8'));
export async function owner(api) {
  for (const m of api.prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(m[1]) });
  const said = [...api.prompt.matchAll(/\\[사용자 · M\\d+\\]\\n일 ([^\\n]+)/g)].at(-1)?.[1].trim().split(' ');
  if (said) {
    const assignments = said.map((name) => ({ to: plan()[name].to, goal: name, rules: ['R1'], paths: plan()[name].paths, readOnly: false, checks: [] }));
    const many = said.length > 1; // 담당이 여럿이면 계획을 거쳐야 한다. 위험이 없는 계획은 묻지 않고 시작한다
    await api.tool('save_issue', { title: said.join(' '), level: many ? 'L3' : 'L1', levelReason: '시험', rules: [{ kind: 'must', text: '고친다' }] });
    const answer = await api.tool(...many ? ['propose_plan', { level: 'L3', reason: '여럿', text: '나눠서 고칩니다', assignments }] : ['delegate', { assignments }]);
    if (answer.isError) fs.appendFileSync(at('trouble'), answer.text + '\\n');
    return;
  }
  if ((await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' })).isError) api.say('기다립니다');
}
const POSIX = (name) => at(name).replaceAll('\\\\', '/');
export const worker = (api) => lead(api);
export async function lead(api) {
  const memory = at('talk-' + api.session);
  for (const m of api.prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(m[1]) });
  const given = /목표: (\\S+)/.exec(api.prompt)?.[1];
  if (given) fs.writeFileSync(memory, given);
  const name = given ?? fs.readFileSync(memory, 'utf8');
  const job = plan()[name];
  const hold = async () => { fs.writeFileSync(at('ready-' + name), ''); while (!fs.existsSync(at('go-' + name))) await api.sleep(50); };
  if (!given && job.then === 'silent') { api.say('이어서'); await hold(); }
  else if (given || !job.workers) {
    for (const [file, text] of Object.entries(job.edits ?? {})) await api.edit(file, text);
    for (const [index, loop] of (job.loops ?? []).entries()) {
      const call = 'bash "' + POSIX('loop.sh') + '" "' + loop.file + '" "' + POSIX('beats-' + name + '-' + index) + '" "' + POSIX('quit') + '"' + (loop.once ? ' "' + POSIX(loop.once) + '"' : loop.same ? ' same' : '');
      const shell = { front: call + '; true', orphan: '(' + call + ' >/dev/null 2>&1 &); true', bare: '(env -i PATH="$PATH" ' + call + ' >/dev/null 2>&1 &); true' }[loop.how];
      const answer = await api.shell(shell);
      if (answer.isError) fs.appendFileSync(at('trouble'), name + ': ' + answer.text + '\\n');
    }
    for (const step of given ? job.steps ?? [] : []) {
      if (step.wait) while (!fs.existsSync(at(step.wait))) await api.sleep(50);
      if (step.mark) fs.writeFileSync(at(step.mark), '');
      if (step.write || step.drop) { const { isError, text } = await api.shell('bash "' + POSIX(step.drop ? 'drop.sh' : 'write.sh') + '" "' + (step.drop ?? step.write.join('" "')) + '"'); fs.appendFileSync(at('heard-' + name), text + '\\n'); if (isError) fs.appendFileSync(at('trouble'), name + ': ' + text + '\\n'); }
    }
    if (given && job.workers) {
      const answer = await api.tool('delegate', { assignments: job.workers.map((one) => ({ to: one + '일꾼', goal: one, rules: ['R1'], paths: plan()[one].paths, readOnly: false, checks: [] })) });
      if (answer.isError) fs.appendFileSync(at('trouble'), name + ': ' + answer.text + '\\n');
      return;
    }
    if (job.then === 'silent') return void api.say('보고 없이 끝냄');
    if (job.then === 'ask') return void await api.tool('ask_up', { questions: [{ text: '어느 쪽인가', why: '모름', options: ['이쪽', '저쪽'] }] });
    if (job.then === 'wait') await hold();
  }
  const report = async () => { const answer = await api.tool('report', { result: 'done', summary: '끝', changedFiles: [], checks: [], unverified: [] }); fs.appendFileSync(at('said-' + name), answer.text + '\\n'); return answer; };
  const { isError, text } = await report();
  if (!isError || !job.revive) return;
  for (const [, file, copy] of text.matchAll(/^- (.+?): .*앞 내용은 (.+)$/gm)) await api.edit(file, fs.readFileSync(copy, 'utf8'));
  await report();
}`;
// 0.1초마다 파일을 덮어쓴다. quit 가 생기면 끝나므로, 멈추기가 놓쳐도 시험 뒤에 남지 않는다
const LOOP = 'for i in $(seq 1 1800); do [ -e "$3" ] && exit; if [ -z "$4" ]; then echo "스크립트 $i" > "$1"; elif [ "$4" = same ]; then echo "늘 같음" > "$1"; elif [ -e "$4" ]; then echo "한 번" > "$1"; exit; fi; echo $i >> "$2"; sleep 0.1; done\n';
const WRITE = 'printf %s "$2" > "$1"; sleep 0.3\n';
const DROP = 'rm "$1"; sleep 0.3\n';

export async function undoLab(t, plan, options = {}) {
  let base = null;
  // 폴더를 지우는 makeLab 의 정리보다 먼저 돌아야 한다
  t.after(async () => { if (base) { fs.writeFileSync(path.join(base, 'quit'), ''); await sleep(500); } });
  const lab = await makeLab(t, { script: SCRIPT, ...options });
  ({ base } = lab);
  const at = (name) => path.join(base, name);
  fs.writeFileSync(at('loop.sh'), LOOP);
  fs.writeFileSync(at('write.sh'), WRITE);
  fs.writeFileSync(at('drop.sh'), DROP);
  fs.writeFileSync(at('plan.json'), JSON.stringify(plan));
  await lab.setup({ 가: ['src'], 나: ['src'], 다: ['src'] });
  const x = {
    lab, at,
    trouble: () => { try { return fs.readFileSync(at('trouble'), 'utf8'); } catch { return ''; } },
    text: (file) => lab.read(file)?.toString() ?? null,
    beats: (name, index = 0) => size(at(`beats-${name}-${index}`)),
    async writing(name, index = 0) { const before = x.beats(name, index); await sleep(1500); return x.beats(name, index) > before; },
    mark: (name) => fs.writeFileSync(at(name), ''),
    marked: (name) => until(() => { if (x.trouble()) throw new Error(x.trouble()); return fs.existsSync(at(name)); }, `표시 ${name}`, WAIT),
    heard: (name) => { try { return fs.readFileSync(at(`heard-${name}`), 'utf8').trim(); } catch { return ''; } }, // 스크립트로 쓴 뒤 훅이 배정에게 한 말
    said: (name) => { try { return fs.readFileSync(at(`said-${name}`), 'utf8').trim(); } catch { return ''; } }, // 보고했을 때 허브가 한 말
    // 배정의 출력 폴더에 남은 사본들 { 이름: 내용 }. 이름 앞의 해시는 뗀다
    copies: (name) => { const dir = path.join(lab.data, 'outputs', String(x.find(name).id)); return fs.existsSync(dir) ? fs.readdirSync(dir).map((file) => [file.replace(/^[0-9a-f]{8}-/, ''), fs.readFileSync(path.join(dir, file), 'utf8')]).toSorted() : []; },
    sweeping: () => lab.db("SELECT value_json FROM settings WHERE key = 'sweeping'")[0]?.value ?? [],
    revert: (id) => lab.api(`/api/undo/${id}/revert`, {}),
    changes: async (id) => (await lab.api(`/api/issues/${id}/changes`)).files.map((file) => [file.path, file.state, file.by.map((one) => one.goal).join()]),
    // 배정은 목표가 이름이다
    find: (name) => lab.db('SELECT * FROM assignments WHERE goal = ? ORDER BY id DESC', name)[0],
    runs: (name) => lab.db('SELECT r.* FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.goal = ? ORDER BY r.id', name),
    dir: (run) => path.join(lab.data, 'runs', String(run.id)),
    pids: (run) => JSON.parse(fs.readFileSync(path.join(x.dir(run), 'state.json'), 'utf8')),
    ask: (...names) => lab.ask(`일 ${names.join(' ')}`),
    more: (id, ...names) => lab.api(`/api/issues/${id}/messages`, { text: `일 ${names.join(' ')}` }),
    // 함께 맡긴 배정이 아직 돌면 오너는 보고를 나중에 받아들인다
    accepted: (name) => until(() => { if (x.trouble()) throw new Error(x.trouble()); return ['reported', 'accepted'].includes(x.find(name)?.status) && x.runs(name).every((run) => run.ended_at); }, `${name} 끝남`, WAIT),
    ready: (name) => until(() => { if (x.trouble()) throw new Error(x.trouble()); return fs.existsSync(at(`ready-${name}`)); }, `${name} 준비됨`, WAIT),
    looping: (name, index = 0) => until(() => { if (x.trouble()) throw new Error(x.trouble()); return x.beats(name, index); }, `${name} 의 스크립트가 씀`, WAIT),
    stop: (name) => lab.api(`/api/assignments/${x.find(name).id}/stop`, {}),
    ended: (name) => until(() => x.runs(name).every((run) => run.ended_at), `${name} 의 실행이 끝남`, WAIT),
    preview: (scope) => lab.api('/api/undo/preview', scope),
    undo: (scope) => lab.api('/api/undo', { force: true, ...scope }),
    // 받아들여질 때까지 누른다. 걸린 시간과 거절한 까닭들을 돌려준다
    async opened(scope, ms = WAIT) {
      const from = Date.now();
      const whys = new Set();
      const done = await until(async () => { try { return await x.undo(scope); } catch (error) { if (!/다시 해 주세요/.test(error.message)) throw error; whys.add(error.message); return null; } }, '되돌리기가 됨', ms);
      return { ...done, ms: Date.now() - from, whys: [...whys] };
    },
    // 되돌린 뒤 ms 동안 그대로인지. 바뀌었으면 바뀐 내용을 돌려준다
    async kept(file, text, ms = 3000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const now = x.text(file); if (now !== text) return now; } return text; },
  };
  return x;
}

// ── 확인 창 ──
const LONG = 'src/a/components/settings/dialogs/승인-설정-바꾸기/ApprovalDialog.test.jsx';
const UNBROKEN = 'src/a/끊을곳이없는아주아주아주아주아주긴파일이름_component_with_a_very_long_name.test.jsx';
const SIZES = { 넓은: { width: 1400, height: 900, mobile: false }, 휴대폰: { width: 390, height: 844, mobile: true }, 작은휴대폰: { width: 320, height: 568, mobile: true } };
const DOCS = ['README.md', 'ARCHITECTURE.md'];
const MANY = Object.fromEntries(Array.from({ length: 14 }, (_, n) => [`src/m/new${n}.txt`, '새것']));

async function dialogCheck(pictures) {
  const { build } = await import('vite');
  const { openBrowser } = await import('./browser.js');
  const { copyHub } = await import('./copy.js');
  const root = path.join(import.meta.dirname, '..');
  const began = Date.now();
  const failures = [];
  const say = (text) => console.log(`✓ ${((Date.now() - began) / 1000).toFixed(0)}초 ${text}`);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), '허브 확인창 '));
  const cleanups = [];
  let browser = null;
  try {
    // 멈춘 실행이 끝났다고 적는 것을 settle 파일이 생길 때까지 늦춰, 창을 볼 동안 막혀 있게 한다
    copyHub(home).edit('server/runner/relay.js', (code) => {
      const next = code.replace('await killed; end(', "await killed; while (reason?.stopped && !fs.existsSync(file('settle'))) await new Promise((resolve) => { setTimeout(resolve, 50); }); end(");
      assert.notEqual(next, code, '중계의 끝내는 곳을 찾음');
      return next;
    });
    const page = build({ root: path.join(root, 'web'), configFile: path.join(root, 'web', 'vite.config.js'), logLevel: 'error', build: { outDir: path.join(home, 'web', 'dist'), emptyOutDir: true } });
    const wait = (to, file) => ({ to, paths: [file], then: 'wait' });
    const x = await undoLab({ after: (work) => cleanups.push(work) }, {
      처음: { to: '가', paths: ['src', 'web'], edits: { [LONG]: '고침', 'src/b/b.txt': '고침', 'src/c/c.txt': '고침', 'web/d.txt': '고침' } },
      하나: wait('가', 'src/a'), 둘: wait('나', 'src/b'), 셋: wait('다', 'src/c'),
      만듦: { to: '가', paths: ['src/n', ...DOCS], edits: { 'README.md': '# 소개\n\n첫 줄\n', 'ARCHITECTURE.md': '# 구조\n', 'src/n/new.txt': '새것', 'src/n/old.txt': '고침', 'src/n/empty.txt': '채움' }, steps: [{ write: ['src/n/made.txt', '스크립트가 만듦'] }, { drop: 'src/n/drop.txt' }] },
      더함: { to: '나', paths: DOCS, edits: { 'README.md': '# 소개\n\n첫 줄\n\n둘째 작업이 더한 줄\n' } },
      지움: { to: '나', paths: DOCS, steps: [{ drop: 'ARCHITECTURE.md' }] },
      많이: { to: '다', paths: ['src/m', 'ARCHITECTURE.md'], edits: { ...MANY, 'src/m/old.txt': '고침', 'ARCHITECTURE.md': '# 구조\n\n더함\n' } },
      채움: { to: '다', paths: DOCS, edits: { 'README.md': '채움\n' } },
    }, { home, files: { [LONG]: '원본', 'src/b/b.txt': '원본', 'src/c/c.txt': '원본', 'web/d.txt': '원본', 'src/n/old.txt': '원본', 'src/n/empty.txt': '', 'src/n/drop.txt': '원본', 'src/m/old.txt': '원본' } });
    const { lab } = x;
    const id = await x.ask('처음');
    await lab.waitFor(id, '오너', 'reported', WAIT);
    await x.more(id, '하나', '둘', '셋');
    await Promise.all(['하나', '둘', '셋'].map(x.ready));
    await x.stop('하나'); await x.stop('둘'); // 셋은 계속 돈다
    await page;
    browser = await openBrowser(path.join(lab.base, 'edge'));

    const dialog = `(() => {
      const box = [...document.querySelectorAll('[role=alertdialog], dialog[open]')].at(-1); if (!box) return null;
      const area = box.getBoundingClientRect();
      const seen = (node) => { node.scrollIntoView({ block: 'nearest' }); const r = node.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return r.width > 0 && r.left >= 0 && r.right <= innerWidth + 0.5 && r.top >= 0 && r.bottom <= innerHeight + 0.5 && Boolean(hit && (node.contains(hit) || hit.contains(node))); };
      const buttons = [...box.querySelectorAll('button')].filter((item) => item.innerText.trim());
      const lines = [...box.querySelectorAll('span')].filter((item) => !item.querySelector('span') && item.innerText.trim() && !item.closest('button'));
      return { text: box.innerText, left: area.left, right: area.right, top: area.top, bottom: area.bottom, width: innerWidth, height: innerHeight,
        over: [box, ...box.querySelectorAll('*')].filter((item) => item.scrollWidth > item.clientWidth + 1 && item.clientWidth > 0 && getComputedStyle(item).overflowX !== 'visible').map((item) => item.className || item.tagName),
        cut: lines.filter((item) => { const r = item.getBoundingClientRect(); return r.right > area.right + 0.5 || r.left < area.left - 0.5; }).map((item) => item.innerText.slice(0, 80)),
        hidden: [...lines, ...buttons].filter((item) => !seen(item)).map((item) => item.innerText.slice(0, 60)), buttons: buttons.map((item) => item.innerText.trim()) };
    })()`;
    const shot = async (name) => { if (pictures) { fs.mkdirSync(pictures, { recursive: true }); await browser.shot(path.join(pictures, `${name}.png`)); } };
    const click = (label) => browser.run(`(() => { const item = [...document.querySelectorAll('.side button, [role=dialog] button, dialog button')].find((one) => one.innerText.includes(${JSON.stringify(label)})); item?.click(); return Boolean(item); })()`);
    const isOpen = () => browser.run(`Boolean(${dialog})`);
    // 창은 커지며 나타난다. 그 도중에 재면 글이 창 밖에 있거나 가려진 것으로 보이므로, 움직임이 끝나고 자리가 그대로일 때까지 기다린다
    const shape = `(() => { const box = [...document.querySelectorAll('[role=alertdialog], dialog[open]')].at(-1); if (!box || [...document.getAnimations()].some((item) => item.playState !== 'finished' && box.contains(item.effect?.target) && item.effect.getTiming().iterations !== Infinity)) return null; const { x, y, width, height } = box.getBoundingClientRect(); return [x, y, width, height, getComputedStyle(box).opacity].join(); })()`;
    const still = async () => { let last = null; await until(async () => { const now = await browser.run(shape); const same = now !== null && now === last; last = now; if (!same) await sleep(100); return same; }, '창이 멈춤', 10_000); };
    // 창이 화면 안에 있고, 모든 글과 단추가 (필요하면 위아래로 굴려서) 보이는지
    const readable = async (name, buttons) => {
      await still();
      const look = await browser.run(dialog);
      assert.ok(look, `${name}: 창이 열림`);
      const wrong = [look.left < 0 && '왼쪽으로 넘침', look.right > look.width + 0.5 && '오른쪽으로 넘침', look.top < 0 && '위로 넘침', look.bottom > look.height + 0.5 && '아래로 넘침',
        look.over.length && `옆으로 넘치는 곳 ${JSON.stringify(look.over)}`, look.cut.length && `창 밖으로 나간 글 ${JSON.stringify(look.cut)}`, look.hidden.length && `보이지 않는 것 ${JSON.stringify(look.hidden)}`].filter(Boolean);
      if (wrong.length) failures.push(`${name}: ${wrong.join(' · ')}`);
      assert.deepEqual(look.buttons.toSorted(), buttons.toSorted(), `${name}: 단추`);
      return look.text;
    };
    const openDialog = async (narrow, of = id) => {
      await browser.run(`location.hash = '#/issue/${of}/changes'`);
      if (narrow && !await browser.run("Boolean(document.querySelector('.side, [role=dialog] .list'))")) { await until(() => browser.run("(() => { const item = [...document.querySelectorAll('.main button')].find((one) => /^파일 \\d+개$/.test(one.innerText.trim())); item?.click(); return Boolean(item); })()"), '파일 목록 단추', 10_000); await sleep(500); }
      await until(() => click('문제 전체'), "'문제 전체'", 15_000);
      await until(isOpen, '확인 창', 10_000);
      await still();
    };

    await browser.open(lab.url);
    await browser.shows('서버 재시작', 20_000);
    const items = (await x.preview({ issueId: id })).items;
    assert.deepEqual(items.map((item) => item.state).toSorted(), ['busy', 'busy', 'busy', 'ready'].toSorted());
    for (const [name, at] of Object.entries(SIZES)) {
      await browser.send('Emulation.setDeviceMetricsOverride', { ...at, deviceScaleFactor: at.mobile ? 2 : 1 });
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: at.mobile });
      await browser.open(`${lab.url}/#/issue/${id}/changes`); await browser.run('location.reload()').catch(() => {}); await sleep(1500);
      await openDialog(at.mobile);
      const text = await readable(`${name} 화면, 까닭 셋`, ['다시 확인', '그만두기']);
      for (const item of items) if (item.why) assert.ok(text.replace(/\s+/g, ' ').includes(item.why.replace(/\s+/g, ' ')), `${name}: 까닭이 그대로 보인다: ${item.why}`);
      assert.equal(text.match(/멈춘 AI 가 아직 꺼지는 중/g).length, 2, '꺼지는 중인 둘'); assert.equal(text.match(/그 일이 끝나거나 멈춘 뒤에/g).length, 1, '도는 중인 하나');
      await shot(`1-${name}-까닭 셋`);
      await browser.press('다시 확인');
      await browser.shows('방금 다시 확인했지만 아직 되돌릴 수 없습니다', 10_000);
      await until(() => browser.spot('다시 확인'), '확인하는 표시가 사라짐', 10_000);
      await readable(`${name} 화면, 다시 확인한 뒤`, ['다시 확인', '그만두기']);
      await shot(`2-${name}-다시 확인`);
      await browser.press('그만두기');
      await until(async () => !await isOpen(), '창이 닫힘', 5000);
      assert.equal(x.text('web/d.txt'), '고침', '아무것도 되돌리지 않았다');
      say(`${name}(${at.width}px): 까닭 셋이 모두 보이고 '다시 확인'·'그만두기' 가 눌린다`);
    }

    // 하나가 풀리면 까닭이 줄고, 모두 풀리면 같은 창에서 되돌린다
    await openDialog(true);
    fs.writeFileSync(path.join(x.dir(x.runs('하나')[0]), 'settle'), ''); await x.ended('하나');
    await browser.press('다시 확인');
    await until(async () => (await browser.run(dialog)).text.match(/멈춘 AI 가 아직 꺼지는 중/g)?.length === 1, '까닭이 하나 줄어듦', 10_000);
    await x.stop('셋');
    for (const name of ['둘', '셋']) { fs.writeFileSync(path.join(x.dir(x.runs(name)[0]), 'settle'), ''); await x.ended(name); }
    await browser.press('다시 확인');
    await until(() => browser.spot('파일 4개 되돌리기'), '되돌리기 단추', 10_000);
    await readable('작은 화면, 되돌릴 수 있음', ['파일 4개 되돌리기', '그만두기']);
    await shot('3-되돌릴 수 있음');
    await browser.press('파일 4개 되돌리기');
    await until(() => [LONG, 'src/b/b.txt', 'src/c/c.txt', 'web/d.txt'].every((file) => x.text(file) === '원본'), '모두 되돌림', 15_000);
    say('까닭이 하나씩 줄고, 모두 풀리면 같은 창에서 네 파일을 되돌린다');

    // 까닭 여섯과 파일 스물. 서버의 답을 바꿔 창만 본다
    const fake = () => browser.run(`{ const read = window.fetch; window.fetch = (url, options) => (String(url).endsWith('/undo/preview') ? Promise.resolve(new Response(JSON.stringify({ items: Array.from({ length: 20 }, (_, n) => ({ path: n + '-' + (window.named ?? ${JSON.stringify(LONG)}), state: 'busy', busyId: 100 + n % 6, why: ${JSON.stringify(items.find((item) => item.path === LONG).why)}.replace(${JSON.stringify(LONG)}, window.named ?? ${JSON.stringify(LONG)}).replace(/#\\d+/, '#' + (100 + n % 6)) })) }), { headers: { 'content-type': 'application/json' } })) : read(url, options)); } true`);
    await fake();
    await x.more(id, '처음'); await until(() => x.runs('처음').length === 2 && x.runs('처음')[1].ended_at, '다시 고침', WAIT);
    for (const [name, at] of Object.entries(SIZES)) {
      await browser.send('Emulation.setDeviceMetricsOverride', { ...at, deviceScaleFactor: at.mobile ? 2 : 1 });
      await sleep(500);
      await openDialog(at.mobile);
      await readable(`${name} 화면, 까닭 여섯과 파일 스물`, ['다시 확인', '그만두기']);
      await shot(`4-${name}-까닭 여섯`);
      await browser.press('그만두기'); await until(async () => !await isOpen(), '창이 닫힘', 5000);
    }
    say('까닭이 여섯이고 파일이 스물이어도 굴려서 모두 보이고 단추가 눌린다');

    // 끊을 곳이 없는 긴 이름도 창 안에서 줄을 바꾼다. 이름을 200자까지 늘려 가며 옆으로 넘치지 않는지도 본다
    for (const [name, at] of Object.entries(SIZES)) {
      await browser.send('Emulation.setDeviceMetricsOverride', { ...at, deviceScaleFactor: at.mobile ? 2 : 1 });
      await sleep(500);
      await browser.run(`window.named = ${JSON.stringify(UNBROKEN)}; true`);
      await openDialog(at.mobile);
      await readable(`${name} 화면, 끊을 곳이 없는 이름`, ['다시 확인', '그만두기']);
      await shot(`5-${name}-끊을 곳이 없는 이름`);
      const from = await browser.run(`(() => { const box = [...document.querySelectorAll('[role=alertdialog], dialog[open]')].at(-1); const line = [...box.querySelectorAll('span')].find((item) => !item.children.length && item.innerText.includes('고칠 수 있어')); for (const item of [...line.parentElement.children]) if (item !== line) item.style.display = 'none';
        const area = box.querySelector('.astryx-layout-content'); const wide = () => area.scrollWidth > area.clientWidth + 1;
        const first = (letter) => { for (let n = 10; n <= 200; n += 1) { line.textContent = 'src/' + letter.repeat(n) + '.jsx 는'; if (wide()) return n; } return null; };
        return { 영문: first('e'), 한글: first('가') }; })()`);
      if (from.영문 || from.한글) failures.push(`${name}(${at.width}px): 이름이 길면 창 안이 옆으로 넘친다. 넘치기 시작하는 길이 ${JSON.stringify(from)}`);
      await browser.run('location.reload()').catch(() => {}); await sleep(1500);
      if (name !== '작은휴대폰') await fake();
    }
    say('끊을 곳이 없는 긴 이름도 세 폭에서 창을 넘치지 않는다');

    // '지워집니다' 표시를 읽고, 눌러서 되돌리고, 정말 없어진 파일과 견준다. 끝에 되돌리기를 취소해 처음과 같은지 본다. 설명 문서는 되돌리는 방법이 달라 여러 처지로 본다
    const compare = async (name, of, { gone, stays = [], size: at = SIZES.넓은 }) => {
      await browser.send('Emulation.setDeviceMetricsOverride', { ...at, deviceScaleFactor: at.mobile ? 2 : 1 });
      await browser.open(`${lab.url}/#/issue/${of}/changes`); await browser.run('location.reload()').catch(() => {}); await sleep(1500);
      const files = (await x.preview({ issueId: of })).items.map((item) => item.path);
      const look = () => Object.fromEntries(files.map((file) => [file, x.text(file)]));
      const before = look();
      await openDialog(at.mobile, of);
      const [button] = (await browser.run(dialog)).buttons.filter((label) => label.includes('되돌리기'));
      const text = (await readable(name, [button, '그만두기'])).replace(/\s+/g, ' ');
      await shot(`6-${name}`);
      const lines = await browser.run("[...[...document.querySelectorAll('[role=alertdialog], dialog[open]')].at(-1).querySelectorAll('.mono')].map((item) => item.innerText)");
      const marked = lines.filter((line) => line.includes('지워집니다')).map((line) => line.split(' · ')[0].trim());
      const more = Number(/그 가운데 (\d+)개도 지워집니다/.exec(text)?.[1] ?? 0);
      const told = Number(/(\d+)개는 작업 전에 없던 파일이라 지워집니다/.exec(text)?.[1] ?? 0);
      await browser.press(button);
      await until(async () => !await isOpen(), '되돌리고 창이 닫힘', 15_000);
      const after = look();
      const vanished = files.filter((file) => before[file] !== null && after[file] === null);
      assert.deepEqual(vanished.toSorted(), gone.toSorted(), `${name}: 정말 없어진 파일`);
      assert.deepEqual(marked.filter((file) => !vanished.includes(file)), [], `${name}: 없어지지 않은 파일에 표시함`);
      assert.deepEqual([marked.length + more, told], [vanished.length, vanished.length], `${name}: 표시한 수와 글에 적은 수`);
      for (const [file, content] of stays) assert.equal(after[file], content, `${name}: ${file} 의 되돌린 내용`);
      await x.revert(lab.db('SELECT max(id) AS id FROM undos')[0].id);
      assert.deepEqual(look(), before, `${name}: 취소하면 그대로 돌아온다`);
      say(`${name}: 표시 ${marked.length}개${more ? `와 '그 가운데 ${more}개도'` : ''} = 정말 없어진 파일 ${vanished.length}개, 취소하면 그대로 돌아온다`);
    };
    // 되돌리거나 취소한 지 0.5초 안에 시작한 일이 문서를 지우면 적히지 않는다(undo-lab.test.js 의 todo). 여기서는 표시만 보므로 조금 쉰다
    const work = async (name) => { await sleep(1000); const of = await x.ask(name); await x.accepted(name); await lab.waitFor(of, '오너', 'reported', WAIT); return of; };
    const FRESH = ['ARCHITECTURE.md', 'src/n/new.txt', 'src/n/made.txt'];
    const stays = [['src/n/old.txt', '원본'], ['src/n/empty.txt', ''], ['src/n/drop.txt', '원본']];
    const append = (file, text) => fs.appendFileSync(path.join(lab.project, file), text);
    const first = await work('만듦');
    await compare('새 문서', first, { gone: ['README.md', ...FRESH], stays });
    await compare('새 문서, 작은 휴대폰', first, { gone: ['README.md', ...FRESH], stays, size: SIZES.작은휴대폰 });
    const second = await work('더함');
    await compare('있던 문서를 고침', second, { gone: [], stays: [['README.md', '# 소개\n\n첫 줄\n']] });
    await compare('다른 작업이 줄을 더한 새 문서', first, { gone: FRESH });
    await x.undo({ issueId: second });
    append('README.md', '\n사용자가 더한 줄\n'); append('src/n/new.txt', ' 사용자가 더함');
    await compare('사용자가 글을 더한 새 문서', first, { gone: FRESH });
    await compare('AI 가 지운 문서', await work('지움'), { gone: [], stays: [['ARCHITECTURE.md', '# 구조\n']] });
    fs.writeFileSync(path.join(lab.project, 'ARCHITECTURE.md'), '# 구조\n'); fs.writeFileSync(path.join(lab.project, 'README.md'), '');
    const lots = await work('많이');
    for (const [name, at] of Object.entries(SIZES)) await compare(`열둘이 넘는 목록, ${name} 화면`, lots, { gone: Object.keys(MANY), stays: [['src/m/old.txt', '원본'], ['ARCHITECTURE.md', '# 구조\n']], size: at });
    await compare('비어 있던 문서', await work('채움'), { gone: [], stays: [['README.md', '']] });
    assert.deepEqual(browser.errors, [], '화면에서 난 오류가 없다');
  } catch (error) {
    failures.push(error);
    if (browser && pictures) await browser.shot(path.join(pictures, '실패.png')).catch(() => {});
  }
  const swept = [...await Promise.allSettled(browser ? [browser.close()] : [])];
  for (const work of cleanups) swept.push(...await Promise.allSettled([work()]));
  swept.push(...await Promise.allSettled([clear(home)]));
  // 끝낸 Edge 가 한참 사라지지 않는 PC 가 있다. 그동안은 폴더를 지울 수 없어 알리기만 한다
  for (const { reason } of swept) if (reason) { if (['EPERM', 'EBUSY'].includes(reason.code)) console.log(`  남은 폴더(브라우저가 아직 쥐고 있음): ${reason.path}`); else failures.push(reason); }
  for (const failure of failures) console.error('✗', failure);
  console.log(`${failures.length ? '실패가 있습니다' : '모두 통과'} · ${((Date.now() - began) / 1000).toFixed(0)}초`);
  process.exit(failures.length ? 1 : 0);
}

if (import.meta.main) await dialogCheck(process.argv[2]);
