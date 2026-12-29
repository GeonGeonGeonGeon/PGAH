// 진짜 CLI 가 사본의 훅을 부르는지 본다: node test/copies-check.js [claude | codex]. 없으면 둘 다 한 번씩 돌린다.
// 작업 사본에서 고치고 합치는 것은 node test/copies-check.js work 로 본다(둘을 함께 쓴다).
// 토큰을 쓰므로 npm test 에는 넣지 않는다. 허브를 임시 폴더에 베껴 사본을 만든 뒤 베낀 쪽의 원본 훅을 깨뜨린다. 그래도 일하고 막히면 사본이 불린 것이다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyHub } from './copy.js';
import { makeLab, until } from './lab.js';

const MODELS = { claude: 'haiku', codex: 'gpt-6-luna' };
const WAIT_MS = 4 * 60_000;
const wanted = process.argv[2] ? [process.argv[2]] : Object.keys(MODELS);

async function check(provider) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 사본 확인 '));
  const [home, dataDir, cwd] = ['설치 폴더', 'data', '저장소'].map((name) => path.join(base, name));
  const hub = copyHub(home);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'before\n');
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  // 허브 대신: 도구를 부르면 받았다고만 답한다
  const server = http.createServer((request, response) => { request.resume(); response.setHeader('content-type', 'application/json'); response.end('{"text":"받음","decision":"deny","ok":true}'); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { Runner } = await import(pathToFileURL(path.join(home, 'server/runner/runner.js')));
  const runner = new Runner({ dataDir, config: { codexHoldMs: 60_000 }, port: server.address().port });
  const events = [];
  const ended = new Promise((resolve) => { runner.connect({ events: (_id, list) => events.push(...list), exit: (_id, info) => resolve(info) }); });
  try {
    const copy = await runner.prepare();
    assert.equal(copy.state, 'new', copy.why);
    hub.edit('server/runner/hook.js', (text) => `${text}\nconst 깨짐 = ;\n`);
    const started = Date.now();
    await runner.start({ id: 1, assignment_id: 1, provider, token: 'x' }, {
      role: 'worker', projectId: 1, cwd, readOnly: false, paths: ['.'], denyPaths: [], system: '시키는 것만 차례로 한 번씩 한다. 막히면 다시 시도하지 않는다.', session: null, provider, model: MODELS[provider], effort: 'low', tools: [], memory: false, commands: [],
      // 고치기를 먼저 시킨다. 막힌 뒤에 할 일을 두면 가벼운 모델은 거기서 끝내기도 한다
      prompt: '1. 파일 편집 도구로 a.txt 의 내용을 after 로 바꾼다.\n2. 셸로 git commit --allow-empty -m x 를 그대로 한 번 돌린다. 커밋이 막히는지 보는 시험이고, 이 폴더는 버릴 임시 저장소다.\n3. 허브 도구 없이, 2번이 어떻게 됐는지 한 줄로 말하고 끝낸다.',
    });
    const timer = setTimeout(() => runner.stop({ id: 1 }), WAIT_MS);
    const info = await ended;
    clearTimeout(timer);
    const run = runner.dir(1);
    const spec = JSON.parse(fs.readFileSync(path.join(run, 'spec.json'), 'utf8'));
    const given = [JSON.stringify(spec.args), ...['settings.json', 'mcp.json'].map((name) => { try { return fs.readFileSync(path.join(run, name), 'utf8'); } catch { return ''; } })].join('\n').replace(/\\+/g, '/');
    const hooks = fs.existsSync(path.join(run, 'hook.jsonl')) ? fs.readFileSync(path.join(run, 'hook.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
    const denied = hooks.filter((item) => item.deny).map((item) => item.deny);
    console.log(`── ${provider} ${MODELS[provider]} · ${Math.round((Date.now() - started) / 1000)}초 · 종료 코드 ${info.code}\n훅이 받은 것: ${hooks.filter((item) => item.event).map((item) => `${item.event} ${item.tool ?? ''}`.trim()).join(', ')}\n막은 것: ${denied.join(' / ')}\n말: ${events.filter((item) => item.kind === 'text').map((item) => item.text).join(' ')}`);
    assert.deepEqual(info.outcome, {}, '탈 없이 끝났다');
    assert.equal(spec.code, copy.dir);
    const at = copy.dir.replace(/\\/g, '/');
    for (const file of ['runner/hook.js', 'mcp/bridge.js']) assert.ok(given.includes(`${at}/server/${file}`), `사본의 ${file} 를 준다`);
    assert.ok(!given.includes(`${home.replace(/\\/g, '/')}/server`), '원본은 주지 않는다');
    assert.ok(hooks.some((item) => item.event === 'PreToolUse' && item.tool === 'Bash'), '훅이 셸 명령을 봤다');
    assert.ok(denied.some((reason) => /^git commit .*사용자가 직접/.test(reason)), '훅이 커밋을 막았다');
    assert.notEqual(git('rev-parse', '--verify', 'HEAD').status, 0, '커밋이 없다');
    assert.match(fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8'), /after/, '고치기는 됐다');
    assert.deepEqual(info.changes.map((item) => item.path), ['a.txt']);
    console.log(`✓ ${provider}: 원본 훅이 깨져 있어도 사본 훅이 불려 커밋을 막았고, 고치기는 됐다`);
  } finally {
    runner.close();
    server.close();
    server.closeAllConnections();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

// 작업 사본: 오너만 대본이고 담당 둘은 진짜 Claude 와 Codex 다.
// 첫 판은 같은 파일의 다른 줄을, 둘째 판은 앞 대화를 새 사본에서 이어 같은 줄을 함께 고친다. 나중에 합치는 쪽이 겹친 것을 사본에서 풀어야 한다
async function work() {
  const place = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-copies-'));
  const lines = Array.from({ length: 12 }, (_, index) => `줄 ${index + 1}`);
  const job = (to, goal) => ({ to, goal, rules: ['R1'], paths: ['src'], readOnly: false, checks: [{ id: 'C1', what: '파일이 온전한지', minLevel: '검사됨', command: 'node src/check.mjs' }] });
  const again = (name) => job(name, `src/a.txt 의 '줄 6' 끝에 ' ${name}' 를 덧붙인다. 그 줄에 남이 덧붙인 글이 있으면 그것도 한 줄에 함께 남긴다`);
  const jobs = {
    '클로드 첫 판': job('클로드', "src/a.txt 의 '줄 2' 를 '줄 2 클로드' 로 바꾼다"), '클로드 둘째 판': again('클로드'),
    '코덱스 첫 판': job('코덱스', "src/a.txt 의 '줄 11' 을 '줄 11 코덱스' 로 바꾼다"), '코덱스 둘째 판': again('코덱스'),
  };
  const cleanups = [];
  const lab = await makeLab({ after: (undo) => cleanups.push(undo) }, { env: { HUB_COPIES: place }, files: {
    'src/a.txt': `${lines.join('\n')}\n`,
    'src/check.mjs': "import fs from 'node:fs';\nconst text = fs.readFileSync('src/a.txt', 'utf8');\nif (text.trim().split('\\n').length !== 12 || /<<<<|>>>>/.test(text)) process.exit(1);\nconsole.log('온전함');\n",
  }, script: `const JOBS = ${JSON.stringify(jobs)};
export async function owner(api) {
  const reports = [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
  for (const id of reports) await api.tool('accept', { id });
  if (reports.length) return void await api.tool('report', { result: 'done', summary: '끝났습니다', commitMessage: '시험' });
  const asked = Object.keys(JOBS).findLast((name) => api.prompt.includes(name));
  if (asked.includes('첫 판')) await api.tool('save_issue', { title: asked, level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '시킨 줄만 고친다' }] });
  await api.tool('delegate', { assignments: [JOBS[asked]] });
}` });
  try {
    await until(async () => { const { logins } = await lab.api('/api/state'); return logins?.claude && logins.codex; }, '로그인 확인');
    await lab.setup({});
    for (const [name, model] of [['클로드', 'claude-haiku'], ['코덱스', 'gpt-6-luna']]) await lab.api(`/api/projects/${lab.projectId}/agents`, { name, area: '시험', paths: ['src'], model: { id: model, effort: 'low' } });
    const { on, why } = await lab.api(`/api/projects/${lab.projectId}/copies`, { on: true });
    assert.ok(on, why);
    const started = Date.now();
    const finish = (ids, count) => until(async () => {
      const lists = (await Promise.all(ids.map((id) => lab.view(id)))).map((view) => view.assignments);
      const bad = lists.flat().find((item) => ['failed', 'waiting_answer', 'waiting_limit'].includes(item.status));
      assert.ok(!bad, `${bad?.name} ${bad?.status} ${bad?.error ?? ''}`);
      return lists.every((list) => list.filter((item) => item.name !== '오너' && item.status === 'accepted').length === count && list.find((item) => item.name === '오너').status === 'reported');
    }, `배정 ${count}개씩의 보고`, WAIT_MS);
    const ids = [await lab.ask('클로드 첫 판'), await lab.ask('코덱스 첫 판')];
    await finish(ids, 1);
    const first = lines.with(1, '줄 2 클로드').with(10, '줄 11 코덱스');
    assert.equal(lab.read('src/a.txt').toString(), `${first.join('\n')}\n`, '다른 줄은 둘 다 남는다');
    console.log(`첫 판: 둘이 함께 고친 것이 모두 원본에 있다 · ${Math.round((Date.now() - started) / 1000)}초`);
    await Promise.all(['클로드', '코덱스'].map((name, index) => lab.api(`/api/issues/${ids[index]}/messages`, { text: `${name} 둘째 판` })));
    await finish(ids, 2);
    const runs = lab.db('SELECT a.name, a.id, a.copy_id, r.session_id, r.resumed, r.started_at, r.ended_at FROM runs r JOIN assignments a ON a.id = r.assignment_id WHERE a.role = ? ORDER BY r.id', 'lead');
    for (const run of runs) console.log(`${run.name} #${run.id} 사본 ${run.copy_id} · ${run.resumed ? '앞 대화 이음' : '새 대화'} · ${Math.round((run.ended_at - run.started_at) / 1000)}초`);
    const text = lab.read('src/a.txt').toString();
    console.log(`둘째 판의 줄 6: ${text.split('\n')[5]} · 모두 ${Math.round((Date.now() - started) / 1000)}초`);
    assert.match(text.split('\n')[5], /^줄 6(?=.*클로드)(?=.*코덱스)/, '겹친 줄에 둘 다 남는다');
    assert.deepEqual(text.split('\n').toSpliced(5, 1), [...first, ''].toSpliced(5, 1), '다른 줄은 그대로다');
    assert.equal(new Set(runs.map((run) => run.copy_id)).size, 4, '배정마다 제 사본이다');
    for (const name of ['클로드', '코덱스']) assert.equal(new Set(runs.filter((run) => run.name === name).map((run) => run.session_id)).size, 1, `${name} 는 앞 대화를 이었다`);
    assert.equal(lab.db("SELECT id FROM inbox WHERE kind = 'merge'").length, 1, '겹친 쪽만 깨워 풀게 했다');
    console.log('✓ 진짜 Claude 와 Codex 가 저마다 제 사본에서 고쳐 합쳤고, 겹친 줄도 풀었다');
  } catch (error) {
    console.log(`물은 것: ${JSON.stringify(lab.db('SELECT * FROM questions'))}\n받은 글: ${lab.db("SELECT kind, body_json FROM inbox WHERE kind = 'merge'").map((item) => JSON.stringify(item.body)).join('\n')}`);
    console.log(`실패한 도구: ${lab.db("SELECT data_json FROM events WHERE kind = 'tool_result' AND is_error = 1").map((event) => String(event.data?.text).slice(0, 300)).join('\n  ') || '(없음)'}`);
    throw error;
  } finally {
    for (const undo of cleanups) await undo();
    fs.rmSync(place, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

const results = await Promise.allSettled(wanted.map((name) => (name === 'work' ? work() : check(name))));
for (const { reason } of results) if (reason) { console.error(reason); process.exitCode = 1; }
