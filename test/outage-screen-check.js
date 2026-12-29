// 기다리는 까닭과 할 일이 진짜 화면에 어떻게 보이는지 본다: node test/outage-screen-check.js [화면을 남길 폴더]
// 브라우저(Edge)와 빌드한 화면(web/dist)이 필요해 npm test 에는 넣지 않는다. CLI 는 대본이라 토큰을 쓰지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { openBrowser } from './browser.js';
import { makeLab, sleep, until } from './lab.js';
import { OWNER } from './scripts.js';

// '둘' 이라고 하면 배정 둘을 맡긴다
const SCRIPT = `${OWNER.replace("[job('화면', ['src'])]", "/둘/.test(api.prompt) ? [job('화면', ['src/a']), job('화면', ['src/b'])] : [job('화면', ['src'])]")}
import fs from 'node:fs';
export async function lead(api) {
  const read = () => { try { return fs.readFileSync(process.env.HUB_FAKE_SCRIPT + '.env', 'utf8'); } catch { return ''; } };
  if (read() === 'hold' && !/이어서 하기/.test(api.prompt)) api.say('시작');
  while (read() === 'hold') await api.sleep(50);
  const env = read();
  if (env.startsWith('limit')) api.limit(Number(env.split(':')[1]) || null);
  if (env) api.crash('환경 탓', env);
  await api.tool('report', done('이어서 끝냄'));
}`;
const FULL = '사용량이 다 찼습니다';
// [이름, 멈추는 까닭, 보여야 할 말, 사용량 카드가 보여야 하나]
const CASES = [
  ['인터넷', 'network', ['인터넷이 연결되면 이어서', '인터넷 연결을 확인해 주세요'], false],
  ['AI 서비스', 'service', ['AI 서비스가 돌아오면 이어서', '하실 일은 없습니다'], false],
  ['로그인', 'login', ['다시 로그인하면 이어서', '다시 로그인해 주세요'], false],
  ['한도(시각 모름)', 'limit', ['충전되면 이어서', '크레딧을 다 쓴 것이면 충전해 주세요'], true],
  ['한도(시각 앎)', `limit:${Date.now() + 3_600_000}`, ['충전 뒤 이어서 진행 ·'], true],
];

const pictures = process.argv[2];
if (pictures) fs.mkdirSync(pictures, { recursive: true });
const cleanups = [];
let browser = null;
let bad = 0;
const check = (ok, text) => { if (!ok) bad += 1; console.log(`${ok ? '✓' : '✗'} ${text}`); };
const lab = await makeLab({ after: (work) => cleanups.push(work) }, { script: SCRIPT, config: { envProbeMs: 2000, limitProbeMs: 4000 } });
try {
  const put = (text) => fs.writeFileSync(path.join(lab.base, 'script.mjs.env'), text);
  await lab.setup();
  browser = await openBrowser(path.join(lab.base, 'edge'));

  // 시각을 모르는 한도와 아는 한도가 한 문제에 섞임. 시험용 AI 는 하나뿐이라, 멈춘 배정 하나를 자료에서 다른 AI 로 바꾼다.
  // 충전이 한 시간 뒤라 그 AI 는 불리지 않는다
  put('limit');
  const mixed = await lab.ask('둘 고쳐 줘');
  const leads = () => lab.db("SELECT id, status, hold FROM assignments WHERE role = 'lead' AND issue_id = ? ORDER BY id", mixed);
  await until(() => leads().length === 2 && leads().every((item) => item.status === 'waiting_limit' || item.hold === 'limit'), '배정 둘이 한도를 기다림', 60_000);
  const at = Date.now() + 3_600_000;
  lab.db("INSERT INTO limits (provider, scope, kind, resets_at, created_at) VALUES ('claude', '*', 'limit', ?, ?)", at, Date.now());
  lab.db("UPDATE assignments SET status = 'waiting_limit', hold = NULL, hold_ref = NULL, probe = 0, provider = 'claude', model = 'haiku' WHERE id = ?", leads()[1].id);
  await browser.open(`${lab.url}/#/issue/${mixed}`);
  const cardText = async () => (await browser.text()).split('\n').find((item) => item.includes(FULL)) ?? '';
  const both = await until(async () => /일부는 언제 충전되는지 알 수 없습니다\. 크레딧을 다 쓴 것이면 충전해 주세요/.test(await cardText()), '섞인 카드', 15_000).catch(() => false);
  check(both && !(await cardText()).includes('하실 일은 없습니다') && /이어서 진행 · \d/.test(await browser.text()), `섞인 한도: 아는 시각과 '일부는 언제 충전되는지 알 수 없습니다' 가 함께 보이고 할 일이 엇갈리지 않는다 · ${await cardText()}`);
  if (pictures) await browser.shot(path.join(pictures, '섞인 한도.png'));
  await lab.api(`/api/issues/${mixed}/stop`, {});
  lab.db("UPDATE limits SET active = 0 WHERE provider = 'claude'");
  await until(() => !lab.db('SELECT id FROM limits WHERE active = 1').length, '한도가 풀림', 60_000);

  put('network');
  const id = await lab.ask('고쳐 줘');
  await browser.open(`${lab.url}/#/issue/${id}`);
  for (const [name, env, words, card] of CASES) {
    put(env);
    const [kind, at] = env.split(':');
    await until(() => lab.db('SELECT kind, resets_at FROM limits WHERE active = 1').some((item) => item.kind === kind && (!at || item.resets_at)), `${name} 기다림`, 60_000);
    let text = '';
    const right = await until(async () => { text = await browser.text(); return words.every((word) => text.includes(word)) && text.includes(FULL) === card; }, name, 8000).catch(() => false);
    check(right, `${name}: '${words.join("', '")}' · 사용량 카드 ${card ? '보임' : '안 보임'}`);
    if (!right) console.log(text);
    // 시각을 모르면 크레딧을 다 쓴 것일 수 있어 충전을 권하고, 알면 할 일이 없다고 한다. Cards.jsx LimitCard
    if (card) check((await cardText()).includes(at ? '하실 일은 없습니다' : '충전해 주세요') && !(await cardText()).includes(at ? '충전해 주세요' : '하실 일은 없습니다'), `${name}: 카드의 할 일이 맞다 · ${await cardText()}`);
    if (pictures) await browser.shot(path.join(pictures, `${name}.png`));
  }
  await lab.api(`/api/issues/${id}/stop`, {});
  lab.db('UPDATE limits SET active = 0');

  // 서버가 꺼진 동안 두 문제가 한도로 끝나고 충전까지 됐다. 켜면 하나만 답을 기다리며 시험한다
  put('hold');
  const [first, second] = [await lab.ask('고쳐 줘'), await lab.ask('고쳐 줘')];
  const runs = () => lab.db("SELECT r.id, r.status, r.progressed, a.issue_id FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.role = 'lead' AND a.issue_id IN (?, ?) ORDER BY r.id", first, second);
  const started = await until(() => { const list = runs().filter((run) => run.progressed); return list.length === 2 && list; }, '두 문제가 일을 시작', 60_000);
  await browser.open('about:blank');
  await lab.down();
  const charge = Date.now() + 12_000;
  put(`limit:${charge}`);
  await until(() => started.every((run) => fs.existsSync(path.join(lab.data, 'runs', String(run.id), 'exit.json'))), '서버 없이 끝남', 60_000);
  await sleep(Math.max(0, charge - Date.now()) + 500);
  put('hold');
  await lab.up();
  const trying = await until(() => runs().slice(2).find((run) => run.status === 'running'), '켜자마자 시험', 60_000);
  const waiting = trying.issue_id === first ? second : first;
  const look = async (issue, name, words) => {
    await browser.open(`${lab.url}/#/issue/${issue}`);
    let text = '';
    const right = await until(async () => { text = await browser.text(); return words.every((word) => text.includes(word)); }, name, 8000).catch(() => false);
    check(right, `${name}: '${words.join("', '")}'`);
    if (!right) console.log(text);
    if (pictures) await browser.shot(path.join(pictures, `${name}.png`));
  };
  check(runs().length === 3, `켜자마자 하나만 시험한다(실행 ${runs().length}개)`);
  await look(waiting, '켜진 뒤 차례를 기다리는 문제', ['충전되면 이어서', FULL]);
  await look(trying.issue_id, '켜진 뒤 시험하는 문제', ['AI가 지금 일하고 있습니다']);
  put('limit');
  await until(() => runs().slice(2).every((run) => run.status === 'ended'), '시험이 또 막힘', 60_000);
  for (const issue of [waiting, trying.issue_id]) await look(issue, `또 막힌 뒤 ${issue === waiting ? '기다리던' : '시험한'} 문제`, ['충전되면 이어서', FULL, '크레딧을 다 쓴 것이면 충전해 주세요']);
  put('');
  await until(() => lab.db("SELECT id FROM assignments WHERE role = 'owner' AND issue_id IN (?, ?) AND status = 'reported'", first, second).length === 2, '둘 다 이어서 끝남', 60_000);
  check(true, '풀리면 두 문제 모두 이어서 끝난다');
  check(!browser.errors.length,`화면에서 난 오류가 없다 ${browser.errors.join('\n')}`);
} catch (error) { bad += 1; console.error(error); } finally {
  await browser?.close();
  // 브라우저가 끝난 뒤에도 잠깐 폴더를 쥐고 있어 지우기가 막힐 수 있다
  for (const work of cleanups) for (let left = 5; left; left -= 1) {
    try { await work(); break; } catch (error) { if (left === 1) { bad += 1; console.error('정리하지 못함', error.message); } await sleep(2000); }
  }
}
process.exitCode = bad ? 1 : 0;
