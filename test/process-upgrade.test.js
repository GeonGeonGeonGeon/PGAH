// 앞 버전에서 넘어오기: 커밋해 둔 옛 버전(OLD)의 진짜 서버로 일을 벌여 두고, 꺼서 지금 코드로 켠다. 그동안 돌던 실행은 옛 코드의 훅과 도구 다리로 계속 돈다.
// CLI 만 대본이라 토큰을 쓰지 않는다. 옛 커밋을 받지 않은 저장소에서는 건너뛴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from '../server/store/db.js';
import { makeLab, nodesWith, sleep, until } from './lab.js';

const OLD = '1c97f54';
const HOME = path.join(import.meta.dirname, '..');
const NOW = { home: HOME, Db: Store, fake: path.join(import.meta.dirname, 'fake-cli.js') };
const WAIT = 60_000;
const known = spawnSync('git', ['cat-file', '-e', `${OLD}^{commit}`], { cwd: HOME, windowsHide: true }).status === 0;

async function oldHub() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), '앞 버전 '));
  const tar = path.join(home, 'old.tar');
  for (const [name, args, cwd] of [['git', ['archive', '-o', tar, OLD, 'server', 'scripts', 'config', 'prompts', 'test/fake-cli.js', 'package.json', 'CHANGELOG.md'], HOME], ['tar', ['-xf', 'old.tar'], home]]) {
    const { status, stderr } = spawnSync(name, args, { cwd, encoding: 'utf8', windowsHide: true });
    assert.equal(status, 0, stderr);
  }
  const { Store: Db } = await import(pathToFileURL(path.join(home, 'server', 'store', 'db.js')));
  return { home, Db, fake: path.join(home, 'test', 'fake-cli.js') };
}

// 긴 명령을 돌리다 멈추는 장면들. 명령마다 표시 뒤에 이 차례의 번호를 붙여, 어느 장면의 명령이 남았는지 가린다
const LONG = ['멈춤', '풀림', '통째', '남은말', '멈추는중'];

// 요청의 첫 낱말이 장면 이름이다. '신호' 파일이 생길 때까지 도는 장면은 버전이 바뀌는 동안에도 계속 돈다
const script = (mark) => `
import fs from 'node:fs';
const beside = (name) => process.env.HUB_FAKE_SCRIPT + '.' + name;
const done = (summary) => ({ result: 'done', summary, changedFiles: [], checks: [], unverified: [] });
const job = (to, goal, place) => ({ to, goal, rules: ['R1'], paths: [place], readOnly: false, checks: [] });
const place = { 도는중: 'src/run', 겹침: 'src/run', 하위: 'src/deep', 멈춤: 'src/stop', 풀림: 'src/free', 통째: 'src/all', 남은말: 'src/left', 위험: 'src/danger', 나누기: 'src/split', 실패: 'src/fail', 멈추는중: 'src/dying', 계획: 'src/plan', 새담당: 'src/new', 한도: 'src/limit', 모르는한도: 'src/limit' };
const go = async (api) => { while (!fs.existsSync(beside('go'))) await api.sleep(100); };
// 이어진 대화에는 배정 글이 없으므로 처음 받았을 때 적어 둔 것을 본다
const kindOf = (api) => {
  const file = beside(api.session);
  const found = /^목표: (\\S+)/m.exec(api.prompt)?.[1];
  if (found) fs.writeFileSync(file, found);
  return found ?? fs.readFileSync(file, 'utf8');
};
const LONG = ${JSON.stringify(LONG)};
const long = (api, kind) => api.shell('node -e "setTimeout(()=>{},${mark}' + LONG.indexOf(kind) + ')"');

export async function owner(api) {
  const kind = /^제목: (\\S+)/m.exec(api.prompt)[1];
  const said = [...api.prompt.matchAll(/^\\[사용자(?: · M\\d+)?\\]\\n([^\\n]*)/gm)].map((m) => m[1]);
  const reports = [...api.prompt.matchAll(/^\\[보고 #(\\d+)/gm)].map((m) => Number(m[1]));
  fs.appendFileSync(beside('said'), kind + ': ' + said.join(' / ') + '\\n');
  for (const id of reports) await api.tool('accept', { id });
  if (said.includes(kind)) {
    if (kind === '끝남') return void await api.tool('report', { result: 'done', summary: '바로 답했습니다' });
    await api.tool('save_issue', { title: kind, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
    if (kind === '질문') return void await api.tool('ask_user', { questions: [{ text: '색은?', why: '애매함', options: ['빨강', '파랑'] }] });
    if (kind === '새담당') return void await api.tool('propose_agent', { name: '서버', area: '서버 영역', paths: ['src/new'], why: '필요함' });
    if (['계획', '하위'].includes(kind)) return void await api.tool('propose_plan', { level: 'L2', reason: '큼', text: '계획', assignments: [job('화면', kind, place[kind])] });
    return void await api.tool('delegate', { assignments: [job('화면', kind, place[kind])] });
  }
  if (said.some((text) => /^천천히/.test(text))) return void await api.sleep(60000);
  if (/^\\[승인됨\\] 새 담당/m.test(api.prompt)) return void await api.tool('delegate', { assignments: [job('서버', kind, place[kind])] });
  if (said.some((text) => /^이어서/.test(text))) {
    const { text } = await api.tool('project_status', { issue: Number(/문제 카드 #(\\d+)/.exec(api.prompt)[1]) });
    let count = 0;
    for (const [, id] of text.matchAll(/배정 #(\\d+) 화면[^\\n]* · (?:중단|실패)/g)) { const answer = await api.tool('rerun_assignment', { id: Number(id), why: '사용자가 이어서 하라고 함' }); if (!answer.isError) count += 1; fs.appendFileSync(beside('said'), kind + '! ' + answer.text + '\\n'); }
    if (count) return;
  }
  await api.tool('report', { result: 'done', summary: '끝났습니다', commitMessage: '고침' });
}
export async function lead(api) {
  const kind = kindOf(api);
  const first = /^\\[배정 #/m.test(api.prompt);
  for (const [, id] of api.prompt.matchAll(/^\\[보고 #(\\d+)/gm)) await api.tool('accept', { id: Number(id) });
  api.say('시작');
  if (first && LONG.includes(kind)) return void await long(api, kind);
  if (first && kind === '한도') api.limit(Date.now() + 12000);
  if (first && kind === '모르는한도') api.limit(null);
  if (kind === '실패' &&!/다시 실행시켰다/.test(api.prompt)) api.crash('고장');
  if (first && ['나누기', '하위'].includes(kind)) return void await api.tool('delegate', { assignments: [job('일꾼', kind, place[kind])] });
  if (first && kind === '위험') { const { isError, text } = await api.shell('rm -rf ~/pgah-none-${mark}'); return void await api.tool('report', done(isError ? '막힘 ' + text : '지움')); }
  if (['도는중', '겹침'].includes(kind)) { if (kind === '도는중') await go(api); if ((await api.edit('src/run/' + kind + '.txt', '고침')).isError) return; }
  await api.tool('report', done('끝'));
}
export async function worker(api) {
  const kind = kindOf(api);
  api.say('시작');
  if (kind === '하위') await go(api);
  await api.edit(place[kind] + '/일꾼.txt', '고침');
  await api.tool('report', done('끝'));
}`;

test('앞 버전이 벌여 둔 일이 새 버전에서 그대로 이어지고, 멈춘 일은 말하기 전에 되살아나지 않는다', { timeout: 240_000, skip: !known && '옛 커밋이 없는 저장소' }, async (t) => {
  const mark = String(7_000_000 + Math.floor(Math.random() * 900_000));
  const old = await oldHub();
  const end = (pids) => { for (const pid of pids) try { process.kill(pid); } catch { /* 그사이 끝남 */ } };
  // 남은 명령은 시험 폴더를 쥐고 있다. 먼저 끝내지 않으면 makeLab 의 정리가 폴더를 지우지 못해 던지고, 그 뒤의 정리는 돌지 않는다
  t.after(async () => end(await nodesWith(mark).catch(() => [])));
  const lab = await makeLab(t, { ...old, files: { 'src/a.txt': '원본' }, script: script(mark) });
  t.after(() => { fs.rmSync(old.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); });
  await lab.setup();

  // ── 앞 버전에서 ──
  const id = {};
  const ask = async (...kinds) => { for (const kind of kinds) id[kind] = await lab.ask(kind); };
  const say = (kind, text) => lab.api(`/api/issues/${id[kind]}/messages`, { text });
  const status = (kind, name = '오너') => lab.db('SELECT status FROM assignments WHERE issue_id = ? AND name = ? ORDER BY id DESC LIMIT 1', id[kind], name)[0]?.status;
  const all = (kind) => lab.db('SELECT status FROM assignments WHERE issue_id = ? ORDER BY id', id[kind]).map((item) => item.status).join();
  const card = (kind) => lab.db("SELECT * FROM approvals WHERE issue_id = ? AND status = 'pending'", id[kind])[0];
  const decide = (kind) => lab.api(`/api/approvals/${card(kind).id}`, { approve: true });
  const busy = (kind) => until(async () => (await lab.find(id[kind], '화면'))?.line?.includes(mark), `${kind}: 긴 명령을 돌림`, WAIT);
  const halt = async (kind) => lab.api(`/api/assignments/${(await lab.find(id[kind], '화면')).id}/stop`, {});
  const running = (kind) => lab.db("SELECT r.id FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.issue_id = ? AND a.name = '화면' AND r.status IN ('starting', 'running')", id[kind]).length;
  // 장면들의 명령 가운데 살아 있는 것: [[장면, 번호들]]
  const commandsOf = async (scenes) => (await Promise.all(scenes.map(async (kind) => [kind, await nodesWith(mark + LONG.indexOf(kind))]))).filter(([, pids]) => pids.length);
  await ask('끝남', '도는중', '하위', '멈춤', '풀림', '통째', '남은말', '위험', '나누기', '실패', '멈추는중', '계획', '새담당', '질문');
  await until(() => card('하위'), '하위: 계획', WAIT); await decide('하위');
  await lab.waitFor(id['도는중'], '화면', 'running', WAIT);
  await ask('겹침');
  for (const kind of LONG) await busy(kind);
  await halt('멈춤'); await halt('풀림');
  await until(() => ['멈춤', '풀림'].every((kind) => status(kind) === 'reported'), '멈춘 소식을 받음', WAIT);
  await say('풀림', '고맙습니다'); // 멈춘 뒤에 말했고 오너가 받았다. 넘어온 뒤에는 이 말로 풀린 일이다
  await until(() => status('풀림') === 'reported' && /풀림: 고맙습니다/.test(fs.readFileSync(path.join(lab.base, 'script.mjs.said'), 'utf8')), '풀림: 말을 받음', WAIT);
  await lab.api(`/api/issues/${id['통째']}/stop`, {});
  await say('남은말', '천천히 생각해 봐');
  await lab.waitFor(id['남은말'], '오너', 'running', WAIT);
  await until(() => /남은말: 천천히/.test(fs.readFileSync(path.join(lab.base, 'script.mjs.said'), 'utf8')), '남은말: 오너가 받음', WAIT);
  await say('남은말', '못 전한 말');
  await lab.api(`/api/issues/${id['남은말']}/stop`, {});
  for (const kind of ['위험', '나누기', '계획', '새담당']) await until(() => card(kind), `${kind}: 승인 카드`, WAIT);
  await lab.waitFor(id['질문'], '오너', 'waiting_answer', WAIT);
  await lab.waitFor(id['하위'], '일꾼', 'running', WAIT);
  await lab.waitFor(id['겹침'], '화면', 'queued', WAIT);
  await lab.waitFor(id['실패'], '화면', 'failed', WAIT);
  await until(() => ['실패', '끝남'].every((kind) => status(kind) === 'reported'), '실패를 받음', WAIT);
  const stopped = LONG.filter((kind) => kind !== '멈추는중');
  await until(() => !stopped.some(running), '멈춘 실행을 앞 버전이 끝난 것으로 적음', WAIT);
  await sleep(1000);
  const kinds = Object.keys(id);
  const before = Object.fromEntries(kinds.map((kind) => [kind, all(kind)]));
  const words = lab.db('SELECT id, issue_id, sender, text FROM messages ORDER BY id');
  await halt('멈추는중'); // 꺼지는 중에 넘어간다
  await lab.down();

  // 앞 버전은 멈출 때 taskkill 을 한 번만 불러, 그 순간 막 뜨던 명령을 놓치기도 한다. 이미 끝난 것으로 적힌 실행이라 새 버전이 맡지 않으므로 여기서 치운다.
  // '멈추는중' 은 끝난 것으로 적기 전에 넘어가 새 버전이 책임지므로 치우지 않는다. 치운 뒤에 다시 보이는 것도 아래에서 잡힌다
  assert.equal(running('멈추는중'), 1, '멈추는중: 끝난 것으로 적기 전에 넘어간다');
  await until(async () => {
    const left = await commandsOf(stopped);
    for (const [kind, pids] of left) { t.diagnostic(`앞 버전이 남긴 명령을 치움: ${kind} ${pids}`); end(pids); }
    return !left.length;
  }, '앞 버전이 남긴 명령을 치움', WAIT);

  // ── 새 버전으로 ── 아무 말도 하지 않는 동안
  lab.use(NOW);
  await lab.up();
  assert.equal(lab.stderr, '');
  await sleep(6000);
  const after = Object.fromEntries(kinds.map((kind) => [kind, all(kind)]));
  for (const kind of kinds.filter((name) => !['겹침', '멈추는중'].includes(name))) assert.equal(after[kind], before[kind], `${kind}: 넘어온 것만으로 달라짐`);
  assert.deepEqual(lab.db('SELECT id, issue_id, sender, text FROM messages ORDER BY id').slice(0, words.length), words, '앞의 대화가 그대로다');
  await until(() => all('멈추는중') === 'reported,cancelled', '멈추는중: 멈춘 소식이 오너에게 감', WAIT);
  assert.deepEqual(await commandsOf(LONG), [], '멈춘 명령이 남지 않는다');
  for (const kind of kinds) for (const route of ['', '/log', '/changes']) await lab.api(`/api/issues/${id[kind]}${route}`);
  await lab.api('/api/state');

  // 돌던 일은 끝까지 간다. 카드와 질문에는 지금 답한다
  fs.writeFileSync(path.join(lab.base, 'script.mjs.go'), '');
  for (const kind of ['위험', '나누기', '계획', '새담당']) await decide(kind);
  const [question] = lab.db("SELECT id FROM questions WHERE issue_id = ? AND status = 'open'", id['질문']);
  await lab.api(`/api/issues/${id['질문']}/answers`, { answers: [{ id: question.id, answer: '파랑' }] });
  const finished = (kind, want) => until(() => all(kind) === want, `${kind} → ${want} (지금 ${all(kind)})`, WAIT).catch((error) => { throw new Error(`${error.message}\n지금: ${all(kind)}\n${lab.stderr}`); });
  for (const kind of ['도는중', '겹침', '위험', '계획', '새담당']) await finished(kind, 'reported,accepted');
  for (const kind of ['하위', '나누기']) await finished(kind, 'reported,accepted,accepted');
  await finished('질문', 'reported');
  assert.equal(lab.db("SELECT summary FROM reports WHERE assignment_id = (SELECT max(id) FROM assignments WHERE issue_id = ?)", id['위험'])[0].summary, '지움');
  for (const file of ['src/run/도는중.txt', 'src/run/겹침.txt', 'src/deep/일꾼.txt', 'src/split/일꾼.txt']) assert.equal(String(lab.read(file)), '고침', file);
  const changed = async (kind) => JSON.stringify(await lab.api(`/api/issues/${id[kind]}/changes`));
  assert.match(await changed('도는중'), /도는중\.txt/); assert.match(await changed('하위'), /일꾼\.txt/);
  assert.doesNotMatch(await changed('도는중'), /겹침\.txt/);

  // 멈춘 일은 말하면 이어서 끝까지 간다
  assert.deepEqual(['멈춤', '통째', '남은말', '풀림', '멈추는중', '실패'].map(all), ['reported,cancelled', 'cancelled,cancelled', 'cancelled,cancelled', 'reported,cancelled', 'reported,cancelled', 'reported,failed']);
  for (const kind of ['멈춤', '통째', '남은말', '풀림', '멈추는중', '실패']) await say(kind, '이어서 해');
  for (const kind of ['멈춤', '통째', '남은말', '풀림', '멈추는중', '실패']) await finished(kind, 'reported,accepted');
  assert.match(fs.readFileSync(path.join(lab.base, 'script.mjs.said'), 'utf8'), /남은말: .*못 전한 말 \/ 이어서 해/);
  for (const kind of kinds) await lab.api(`/api/issues/${id[kind]}/complete`, {});
  assert.equal(lab.stderr, '', '새 서버에 오류가 없다');
});

for (const kind of ['한도', '모르는한도']) {
  test(`앞 버전에서 사용량 한도로 기다리던 일은 새 버전에서도 기다렸다가 저절로 이어서 끝낸다: ${kind}`, { timeout: 180_000, skip: !known && '옛 커밋이 없는 저장소' }, async (t) => {
    const old = await oldHub();
    const lab = await makeLab(t, { ...old, files: { 'src/a.txt': '원본' }, script: script('0'), config: { limitProbeMs: 12_000 } });
    t.after(() => fs.rmSync(old.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
    await lab.setup();
    const id = await lab.ask(kind);
    await lab.waitFor(id, '화면', 'waiting_limit', WAIT);
    await lab.down();
    lab.use(NOW);
    await lab.up();
    assert.equal((await lab.find(id, '화면')).status, 'waiting_limit', '넘어온 것만으로 다시 시작하지 않는다');
    await lab.waitFor(id, '오너', 'reported', WAIT);
    assert.deepEqual(lab.db('SELECT outcome FROM runs WHERE assignment_id = (SELECT max(id) FROM assignments) ORDER BY id').map((run) => run.outcome), ['limit', 'reported']);
    assert.equal(lab.stderr, '');
  });
}
