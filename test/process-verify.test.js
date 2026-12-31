// 5단계: 진짜 훅과 중계로 보는 토큰 절약·문법 검사·보고 검증. CLI 만 대본이라 토큰을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeLab, sleep, until } from './lab.js';
import { Store } from '../server/store/db.js';
import { OWNER } from './scripts.js';

const SLOW = 180_000; // 훅과 CLI 가 스무 번쯤 떠서, 다른 시험이나 배정으로 PC 가 바쁘면 90초도 넘긴다
const LOG = `import fs from 'node:fs';
const log = (value) => fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.log', JSON.stringify(value) + '\\n');
`;
const logged = (lab) => fs.readFileSync(path.join(lab.base, 'script.mjs.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));

test('다시 읽기는 한 번 안내로 바뀌고, 긴 시험 출력은 줄고, 고친 직후 문법 오류를 알린다', { timeout: 600_000 }, async (t) => {
  const noisy = "for (let i = 1; i <= 900; i += 1) console.log(i === 450 ? 'Error: 여기서 틀림 899 !== 900' : `ok ${i} 아무 일 없음`); process.exit(3);";
  const lab = await makeLab(t, { files: { 'src/a.js': 'export const a = 1;\n', 'src/bad.js': 'const = 1;\n', 'noisy.test.js': noisy }, script: `${LOG}${OWNER}
export async function lead(api) {
  const read = async () => log((await api.read('src/a.js')).text);
  await read(); await read(); await read();
  log((await api.edit('src/a.js', 'export const a = 2;\\n')).text);
  await read();
  log((await api.shell('cat src/a.js')).text);
  log((await api.shell('cat src/a.js')).text);
  const long = await api.shell('node noisy.test.js');
  log(long.text); log(long.exitCode);
  const full = long.text.match(/전체: (\\S.*?\\.txt)/)[1];
  log((await api.read(full)).text.split('\\n').length);
  log((await api.edit('src/a.js', 'export const a = ;\\n')).text);
  log((await api.edit('src/a.js', 'export const a = 3;\\n')).text);
  log((await api.edit('src/bad.js', 'const = 2;\\n')).text);
  log((await api.edit('src/data.json', '{"a":1,}')).text);
  log((await api.read(process.env.HUB_RUN_DIR + '/guard.json')).text);
  await api.tool('report', done('끝', { changedFiles: ['src/a.js', 'src/bad.js', 'src/data.json'] }));
}` });
  await lab.setup();
  const id = await lab.ask('해 줘');
  await lab.waitFor(id, '오너', 'reported', SLOW);
  const said = logged(lab);
  assert.equal(said[0], 'export const a = 1;\n');
  assert.match(said[1], /^이미 읽은 파일입니다: src\/a\.js/);
  assert.equal(said[2], 'export const a = 1;\n', '한 번 더 읽으면 그대로 보인다');
  assert.equal(said[3], 'ok');
  assert.equal(said[4], 'export const a = 2;\n', '바뀐 파일은 바로 보인다');
  assert.match(said[5], /^이미 읽은 파일입니다/, '셸로 읽어도 같다');
  assert.equal(said[6], 'export const a = 2;\n');
  assert.ok(said[7].length <= 6500, `${said[7].length}자`);
  for (const kept of ['ok 1 ', 'Error: 여기서 틀림 899 !== 900', 'ok 900 ']) assert.ok(said[7].includes(kept), kept);
  assert.equal(said[8], 3, '종료 코드는 그대로다');
  assert.equal(said[9], 901, '전체는 파일에 남고 읽을 수 있다');
  assert.match(said[10], /문법 오류가 있습니다[\s\S]*a\.js[\s\S]*export const a = ;/);
  assert.equal(said[11], 'ok');
  assert.equal(said[12], 'ok', '고치기 전부터 있던 오류는 알리지 않는다');
  assert.match(said[13], /문법 오류가 있습니다[\s\S]*data\.json/);
  assert.match(said[14], /허브의 내부 주소와 폴더/);
  const tool = lab.db("SELECT command FROM events WHERE command LIKE '%noisy%'");
  assert.deepEqual(tool.map((event) => event.command), ['node noisy.test.js'], '기록에는 원래 명령이 남는다');
});

test('검증자는 보고와 담당이 남긴 확인 결과를 받고, 명령은 다시 돌지 않으며, 어긴 규칙이 고쳐진 뒤 결과가 나온다', { timeout: 600_000 }, async (t) => {
  const check = "import fs from 'node:fs'; import { cut } from './src/cut.js'; fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.ran', 'x'); if (cut(899.6) !== 899) { console.log('틀림', cut(899.6)); process.exit(1); } console.log('맞음');";
  const lab = await makeLab(t, { files: { 'src/cut.js': 'export const cut = (n) => n;\n', 'cut.test.mjs': check, 'package.json': '{"type":"module"}' }, script: `${LOG}
const job = (goal) => ({ to: '화면', goal, rules: ['R1'], paths: ['src'], readOnly: false, checks: [] });
const done = (summary, extra = {}) => ({ result: 'done', summary, changedFiles: ['src/cut.js'], checks: [], unverified: [], ...extra });
export async function owner(api) {
  for (const m of api.prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(m[1]) });
  const found = api.prompt.match(/- (V\\d+) /);
  if (found) { fs.writeFileSync(process.env.HUB_FAKE_SCRIPT + '.v', found[1]); return void await api.tool('delegate', { assignments: [job('버림으로 고친다')] }); }
  if (/\\[보고 #/.test(api.prompt)) {
    const v = fs.existsSync(process.env.HUB_FAKE_SCRIPT + '.v') && fs.readFileSync(process.env.HUB_FAKE_SCRIPT + '.v', 'utf8');
    return void await api.tool('report', { result: 'done', summary: '끝났습니다', commitMessage: '버림', ...(v && { resolved: [{ id: v, by: '버림으로 바꿈' }] }) });
  }
  await api.tool('save_issue', { title: '버림', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '원 아래는 버린다' }] });
  await api.tool('delegate', { assignments: [job('계산을 고친다')] });
}
export async function lead(api) {
  await api.edit('src/cut.js', /버림으로 고친다/.test(api.prompt) ? 'export const cut = Math.floor;\\n' : 'export const cut = Math.round;\\n');
  await api.shell('node cut.test.mjs');
  await api.tool('report', done('버림으로 고쳤습니다', { checks: [{ id: 'C1', what: '시험', level: '실행됨', command: 'node cut.test.mjs' }] }));
}
export async function verifier(api) {
  log(api.prompt);
  log((await api.edit('src/cut.js', 'x')).text);
  await api.sleep(2500);
  const bad = /종료 코드 1/.test(api.prompt);
  await api.tool('report', { kept: bad ? [] : ['R1'], rules: bad ? [{ id: 'R1', kept: 'no', why: '확인 명령의 결과' }] : [], findings: bad ? [{ rule: 'R1', file: 'src/cut.js', what: '899.6 이 900 이 된다' }] : [] });
}` });
  await lab.setup();
  await lab.api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: { id: 'fake' } });
  const id = await lab.ask('고쳐 줘');
  await until(() => fs.existsSync(path.join(lab.base, 'script.mjs.log')), '검증자가 시작함', SLOW);
  const { step, progress, mark } = await lab.view(id);
  assert.deepEqual([step, progress, mark], [3, '검증', 'run']);
  await lab.down(); await sleep(500); await lab.up(); // 검증하는 도중에 껐다 켜도 이어진다
  await lab.waitFor(id, '오너', 'reported', SLOW);
  const [prompt, denied] = logged(lab);
  assert.match(prompt, /\+export const cut = Math\.round;/);
  assert.match(prompt, /\[오너의 보고[^\n]*\]\n[^\n]*\n끝났습니다/);
  assert.match(prompt, /- C1 시험: 판단 · 명령: node cut\.test\.mjs · '실행됨' 으로 보고했으나 내려감: 실제 종료 코드 1/);
  assert.doesNotMatch(prompt, /버림으로 고쳤습니다|\[확인 명령의 결과\]/);
  assert.equal(fs.readFileSync(path.join(lab.base, 'script.mjs.ran'), 'utf8'), 'xx', '담당이 두 번 돌린 것뿐이다');
  assert.match(denied, /파일을 고칠 수 없습니다/);
  assert.equal(lab.read('src/cut.js').toString(), 'export const cut = Math.floor;\n');
  const { result } = (await lab.view(id)).messages.findLast((message) => message.result);
  assert.deepEqual([result.verified.done, result.verified.text], [true, '지적 1개 중 1개를 고쳤습니다']);
  assert.equal((await lab.view(id)).assignments.filter((item) => item.name === '검증자').length, 1);
});

test('2분 넘게 걸린 확인 명령이 있어도 검증이 끝까지 가고, 그 명령은 다시 돌지 않는다', { timeout: 600_000 }, async (t) => {
  const lab = await makeLab(t, { files: { 'src/a.js': 'export const a = 1;\n', 'slow.test.mjs': "import fs from 'node:fs'; fs.appendFileSync(process.env.HUB_FAKE_SCRIPT + '.ran', 'x');" }, script: `${LOG}${OWNER}
export async function lead(api) {
  await api.edit('src/a.js', 'export const a = 2;\\n');
  await api.shell('node slow.test.mjs');
  while (!fs.existsSync(process.env.HUB_FAKE_SCRIPT + '.aged')) await api.sleep(50);
  await api.tool('report', done('고쳤습니다', { changedFiles: ['src/a.js'], checks: [{ id: 'C1', what: '시험', level: '검사됨', command: 'node slow.test.mjs' }] }));
}
export async function verifier(api) {
  log(api.prompt);
  await api.tool('report', { rules: [{ id: 'R1', kept: 'yes', why: '바뀜' }], findings: [] });
}` });
  await lab.setup();
  await lab.api('/api/roles', { owner: { id: 'fake' }, lead: { id: 'fake' }, worker: { id: 'fake' }, verifier: { id: 'fake' } });
  const id = await lab.ask('고쳐 줘');
  // 정말 기다리는 대신 명령을 시작한 시각을 3분 앞으로 옮긴다
  const [ran] = await until(() => { const rows = lab.db("SELECT t.id, r.at - t.at AS ms FROM events t JOIN events r ON r.run_id = t.run_id AND r.call_id = t.call_id AND r.kind = 'tool_result' WHERE t.kind = 'tool' AND t.command LIKE '%slow.test%'"); return rows.length && rows; }, '명령이 끝난 기록', SLOW);
  const store = new Store(path.join(lab.data, 'hub.db'));
  try { store.run('UPDATE events SET at = at - 180000 WHERE id = ?', ran.id); } finally { store.close(); }
  fs.writeFileSync(path.join(lab.base, 'script.mjs.aged'), '');
  await lab.waitFor(id, '오너', 'reported', SLOW);
  const { result } = (await lab.view(id)).messages.findLast((message) => message.result);
  assert.equal(result.verified.done, true, result.verified.text);
  assert.match(logged(lab)[0], /- C1 시험: 검사됨 · 명령: node slow\.test\.mjs/);
  assert.equal(fs.readFileSync(path.join(lab.base, 'script.mjs.ran'), 'utf8'), 'x');
});
