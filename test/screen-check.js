// 진짜 서버에 진짜 화면을 이어 눌러 본다: node test/screen-check.js [화면을 남길 폴더]
// 짧은 보고와 '자세히', 묻지 않는 계획과 새 담당의 알림, 위험한 계획 카드, AI 가 도는 중의 서버 재시작.
// 브라우저(Edge)가 필요하고 재시작 단추가 web/dist 를 다시 빌드하므로 npm test 에는 넣지 않는다. CLI 는 대본이라 토큰을 쓰지 않는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openBrowser } from './browser.js';
import { makeLab, sleep, until } from './lab.js';
import { ownHealth } from './port.js';

const RISK = '저장해 둔 목록이 잠깐 보이지 않을 수 있습니다';
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const job = (to, at) => ({ to, goal: at + ' 를 고친다', rules: ['R1'], paths: [at], readOnly: false, checks: [] });
export async function owner(api) {
  const reports = [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
  if (reports.length) {
    for (const id of reports) await api.tool('accept', { id });
    return void await api.tool('report', { result: 'done', summary: '저장 단추가 다시 눌립니다.', details: '- \`src/a/x.txt\` 를 고쳤습니다\\n- **까닭**: 잠금이 풀리지 않았습니다', unverified: ['다른 PC 에서는 보지 못했습니다'], commitMessage: '저장 단추 고침' });
  }
  await api.tool('save_issue', { title: '화면 시험', level: 'L2', levelReason: '나눔', rules: [{ kind: 'must', text: '고친다' }] });
  if (/위험한 일/.test(api.prompt)) return void await api.tool('propose_plan', { level: 'L2', reason: '저장 방식이 바뀜', text: '저장하는 방식을 바꿉니다', risk: '${RISK}', assignments: [job('화면', 'src/c')] });
  await api.tool('propose_agent', { name: '저장', area: '저장 단추', paths: ['src'], why: '맞는 담당이 없음' });
  await api.tool('propose_plan', { level: 'L2', reason: '둘로 나눔', text: '**저장 단추**를 고칩니다', assignments: [job('저장', 'src/a'), job('저장', 'src/b')] });
}
export async function lead(api) {
  const at = /(src\\/[a-c]) 를 고친다/.exec(api.prompt)[1];
  await api.edit(at + '/x.txt', at);
  while (!fs.existsSync(path.join(base, 'go'))) await api.sleep(50);
  await api.tool('report', { result: 'done', summary: at + ' 끝', changedFiles: [at + '/x.txt'], checks: [], unverified: [] });
}`;

const say = (text) => console.log(`✓ ${text}`);
const pictures = process.argv[2];
const cleanups = [];
let failed = null;
let browser = null;
const lab = await makeLab({ after: (work) => cleanups.push(work) }, { script: SCRIPT });
const shot = async (name) => { if (pictures) { fs.mkdirSync(pictures, { recursive: true }); await browser.shot(path.join(pictures, `${name}.png`)); } };
const health = () => ownHealth(lab.url, lab.data);
try {
  await lab.setup();
  browser = await openBrowser(path.join(lab.base, 'edge'));
  await browser.open(lab.url);
  await browser.shows('서버 재시작');

  const quick = await lab.ask('저장 단추가 안 눌려요');
  await browser.run(`location.hash = '#/issue/${quick}'`);
  await browser.shows('이 계획대로 시작했습니다.');
  await browser.shows('저장 담당을 새로 만들었습니다. 맡은 영역: 저장 단추');
  assert.ok(!(await browser.text()).includes('**'), '굵은 글씨 표시가 글자로 보이지 않는다');
  assert.equal(await browser.spot('이대로 진행'), null);
  const leads = () => lab.db("SELECT id, status FROM assignments WHERE role = 'lead' AND issue_id = ? ORDER BY id", quick);
  await until(() => leads().length === 2 && leads().every((item) => item.status === 'running'), '같은 담당의 일 둘이 함께 돈다');
  await shot('1-알림');
  say('위험이 없는 계획과 새 담당은 묻지 않고 알리기만 하고, 같은 담당의 일 둘이 함께 돈다');

  await until(() => lab.read('src/a/x.txt') && lab.read('src/b/x.txt'), '둘 다 일을 시작');
  await browser.run("document.querySelector('main textarea').focus()");
  await browser.send('Input.insertText', { text: '쓰던 글' });
  const before = (await health()).pid;
  await browser.press('서버 재시작');
  await browser.shows('화면 빌드 중');
  assert.equal(await browser.spot('서버 재시작'), null, '도는 동안에는 다시 누를 수 없다');
  await shot('2-재시작');
  await until(async () => { const now = await health(); return now?.ok && now.pid !== before; }, '새 서버', 60_000);
  await browser.shows('새로 빌드해 다시 켰습니다', 20_000);
  await until(() => browser.spot('서버 재시작'), '단추가 다시 풀림');
  await until(async () => await browser.run("document.querySelector('main textarea')?.value") === '쓰던 글', '쓰던 글이 남음');
  assert.deepEqual(leads().map((item) => item.status), ['running', 'running']);
  say('AI 가 도는 중에 재시작 단추를 누르면 새 서버가 켜지고, 일과 쓰던 글은 그대로다');

  fs.writeFileSync(path.join(lab.base, 'go'), '');
  await browser.shows('저장 단추가 다시 눌립니다.', 20_000);
  assert.deepEqual(lab.db("SELECT count(*) AS n, count(DISTINCT r.session_id) AS talks FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.role = 'lead'"), [{ n: 2, talks: 2 }], '다시 돌리지 않았고 대화도 따로다');
  await until(() => browser.spot('자세히'), "'자세히' 단추");
  const short = await browser.text();
  assert.ok(!short.includes('잠금이 풀리지') && !short.includes('다른 PC 에서는'), '자세한 내용과 미확인은 접혀 있다');
  await shot('3-짧은 보고');
  await browser.press('자세히');
  await browser.shows('까닭: 잠금이 풀리지 않았습니다');
  await browser.press('미확인 1개');
  await browser.shows('다른 PC 에서는 보지 못했습니다');
  await shot('4-자세히');
  say("결과가 들어와 짧은 요약만 보이고, '자세히' 를 누르면 서버가 보낸 자세한 내용이 펼쳐진다");

  const risky = await lab.ask('위험한 일을 해 줘');
  await browser.run(`location.hash = '#/issue/${risky}'`);
  await browser.shows(RISK);
  await until(() => browser.spot('이대로 진행'), '승인 단추');
  assert.equal(lab.db("SELECT count(*) AS n FROM assignments WHERE role = 'lead' AND issue_id = ?", risky)[0].n, 0, '누르기 전에는 시작하지 않는다');
  await shot('5-위험한 계획');
  await browser.press('이대로 진행');
  await lab.waitFor(risky, '오너', 'reported');
  assert.equal(lab.read('src/c/x.txt').toString(), 'src/c');
  say('위험이 적힌 계획은 까닭을 보이고 기다렸다가, 누르면 시작한다');

  for (const [name, hash] of [['홈', '#/'], ['문제', `#/issue/${quick}`], ['설정', '#/settings'], ['변경 보기', `#/issue/${quick}/changes`], ['MD 리더', '#/md']]) {
    await browser.run(`location.hash = '${hash}'`);
    await sleep(700);
    console.log(`  재시작 단추 · ${name}: ${await browser.spot('서버 재시작') ? '보임' : '안 보임'} (${await browser.run('location.hash')})`);
  }
  assert.deepEqual(browser.errors, [], '화면에서 난 오류가 없다');
} catch (error) {
  failed = error;
  if (browser) await shot('실패').catch(() => {});
} finally {
  await browser?.close();
  // 재시작한 서버는 lab 이 띄운 것이 아니므로 말로 끈다. 멈출 것이 없는 문제는 거절되어도 넘어간다
  for (const issue of (await lab.api('/api/state').catch(() => ({ issues: [] }))).issues) await lab.api(`/api/issues/${issue.id}/stop`, {}).catch(() => {});
  await sleep(500);
  await lab.api('/api/system/stop', {}).catch(() => {});
  await until(async () => !await health(), '시험용 서버 끄기', 10_000);
  for (const work of cleanups) await work();
}
if (failed) { console.error(failed); process.exitCode = 1; } else console.log('시험용 서버와 브라우저를 모두 껐습니다');
