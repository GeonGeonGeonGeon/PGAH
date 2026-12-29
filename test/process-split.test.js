// 진짜 서버에서 떼어 내기와 덧붙이기: 함께 돌기, 서버 강제 종료, PC 꺼짐, 동시에 두 번, 멈추는 순간.
// CLI 만 대본이라 토큰을 쓰지 않는다. 임시 폴더와 다른 포트를 쓰고, 시험마다 서버가 따로라 함께 돌린다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { killTree } from '../server/runner/processes.js';
import { makeLab, sleep, until } from './lab.js';

// 사용자의 말로 할 일을 정하는 대본: '일 <경로>' 는 맡기고, '덧붙임 <경로>' 는 같은 담당에게 더 맡기고, '따로 <경로>' 는 떼어 낸다.
// 담당은 base/go 나 base/go-<배정 목표> 가 생길 때까지 일하며 시작·쓰기·끝을 적는다
const SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
const base = path.dirname(process.env.HUB_FAKE_SCRIPT);
const has = (name) => fs.existsSync(path.join(base, name));
const log = (value) => fs.appendFileSync(path.join(base, 'log.jsonl'), JSON.stringify({ at: Date.now(), ...value }) + '\\n');
const job = (at, goal) => ({ to: '화면', goal, rules: ['R1'], paths: [at], readOnly: false, checks: [] });
export async function owner(api) {
  // 이어진 턴에는 앞서 받은 말을 대화가 기억한다
  const memory = path.join(base, 'talk-' + api.session);
  const cut = /도중에 끊겼다/.test(api.prompt);
  const prompt = cut && fs.existsSync(memory) ? fs.readFileSync(memory, 'utf8') + api.prompt : api.prompt;
  fs.writeFileSync(memory, prompt);
  log({ who: 'owner', issue: /문제 카드 #(\\d+)/.exec(prompt)[1], cut });
  const apart = /\\[떼어 낸 말\\]/.test(prompt);
  while (apart && has('hold-owner')) await api.sleep(50);
  for (const [, id] of prompt.matchAll(/\\[보고 #(\\d+)/g)) await api.tool('accept', { id: Number(id) });
  // 받기도 전에 끊긴 말은 허브가 다시 전한다. 번호가 같으면 같은 말이다
  for (const [tag, text] of new Map([...prompt.matchAll(/\\[사용자 · (M\\d+)\\]\\n([^\\n]+)/g)].map((m) => [m[1], m[2]]))) {
    const [, verb, at] = /^(일|덧붙임|따로|두번|긴부분) ?(\\S+)?/.exec(text) ?? [];
    if (verb === '일' || (apart && verb)) {
      if (/\\[하위 배정\\]/.test(prompt)) continue;
      await api.tool('save_issue', { title: text.slice(0, 40), level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
      if (at) await api.tool('delegate', { assignments: [job(at, text)] });
    } else if (verb === '덧붙임') await api.tool('delegate', { assignments: [job(at, text)] });
    else if (verb === '따로') {
      fs.writeFileSync(path.join(base, 'splitting-' + tag), '');
      const result = await api.tool('split_issue', { message: tag, title: text.slice(0, 40), context: '알려 둠' });
      log({ who: 'split', tag, ...result });
    } else if (verb === '두번') log({ who: 'twice', results: await Promise.all([1, 2, 3].map((n) => api.tool('split_issue', { message: tag, title: '두번 ' + n }))) });
    else if (verb === '긴부분') { log({ who: 'long', ...await api.tool('split_issue', { message: tag, title: '긴 부분', part: text.slice(4) }) }); }
  }
  const { isError } = await api.tool('report', { result: 'done', summary: '끝', commitMessage: '시험' });
  if (isError) api.say('기다립니다');
}
export async function lead(api) {
  const memory = path.join(base, 'talk-' + api.session);
  const goal = /목표: ([^\\n]+)/.exec(api.prompt)?.[1] ?? fs.readFileSync(memory, 'utf8');
  fs.writeFileSync(memory, goal);
  const at = goal.split(' ')[1];
  if ((await api.edit(at + '/x.txt', goal)).isError) return; // 남이 고치는 중이면 턴을 끝내고, 자리가 나면 깨어난다
  log({ who: 'lead', on: 'start', goal, at_: at });
  while (!has('go') && !has('go-' + goal.replace(/[\\/ ]/g, '_'))) { if (has('busy')) log({ who: 'lead', on: 'write', goal, at_: at }); await api.sleep(20); }
  log({ who: 'lead', on: 'end', goal, at_: at });
  await api.tool('report', { result: 'done', summary: goal + ' 끝', changedFiles: [at + '/x.txt'], checks: [], unverified: [] });
}`;

const tools = (lab) => ({
  log: () => { try { return fs.readFileSync(path.join(lab.base, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; } },
  put: (name) => fs.writeFileSync(path.join(lab.base, name), ''),
  drop: (name) => fs.rmSync(path.join(lab.base, name)),
  say: async (id, text, files = []) => (await lab.api(`/api/issues/${id}/messages`, { text, files })).id,
  leads: () => lab.db("SELECT id, issue_id, goal, status, hold, hold_ref FROM assignments WHERE role = 'lead' ORDER BY id"),
  lead: (goal) => lab.db("SELECT id, issue_id, goal, status, hold, hold_ref FROM assignments WHERE role = 'lead' AND goal = ?", goal)[0],
  // 이 글로 시작한 문제들. 하나여야 한 번만 처리한 것이다
  made: (text) => lab.db("SELECT i.id FROM issues i JOIN messages m ON m.issue_id = i.id AND m.sender = 'user' WHERE m.text = ? AND json_extract(m.meta_json, '$.splitFrom') IS NOT NULL", text).map((item) => item.id),
  owners: () => lab.db("SELECT status FROM assignments WHERE role = 'owner' ORDER BY id").map((item) => item.status),
});
async function start(t) {
  const lab = await makeLab(t, { script: SCRIPT });
  await lab.setup();
  const x = tools(lab);
  const id = await lab.ask('일 src/a');
  await until(() => x.log().some((item) => item.on === 'start'), '첫 담당이 일을 시작');
  await until(() => x.owners()[0] === 'waiting_children', '오너가 기다림');
  return { lab, id, ...x };
}

describe('떼어 내기와 덧붙이기 · 진짜 서버', { concurrency: true }, () => {
  test('담당이 도는 중에 떼어 낸 말은 바로 시작하고, 덧붙인 배정은 같은 파일이면 기다리고 아니면 함께 돈다', { timeout: 60_000 }, async (t) => {
    const { lab, id, say, lead, leads, made, put, log, owners } = await start(t);
    const upload = await (await fetch(`${lab.url}/api/uploads?name=${encodeURIComponent('예시.txt')}`, { method: 'POST', headers: { 'x-hub-key': lab.key }, body: '첨부 내용' })).json();
    const running = (goal) => until(() => lead(goal)?.status === 'running' && log().some((item) => item.on === 'start' && item.goal === goal), `${goal} 이 돈다`);
    const sentAt = Date.now();
    await say(id, '따로 src/b', [{ hash: upload.hash, name: '예시.txt' }]);
    await running('따로 src/b');
    t.diagnostic(`떼어 낸 말이 담당까지 가는 데 ${Date.now() - sentAt}ms`);
    assert.equal(lead('일 src/a').status, 'running', '원래 담당은 그대로 돈다');
    await say(id, '덧붙임 src/c'); await running('덧붙임 src/c');
    await say(id, '덧붙임 src/a'); await until(() => lead('덧붙임 src/a')?.hold === 'paths', '덧붙인 배정이 줄을 섬');
    await say(id, '따로 src/a'); await until(() => lead('따로 src/a')?.hold === 'paths', '떼어 낸 배정이 줄을 섬');
    assert.deepEqual(leads().map((item) => [item.goal, item.status]), [['일 src/a', 'running'], ['따로 src/b', 'running'], ['덧붙임 src/c', 'running'], ['덧붙임 src/a', 'queued'], ['따로 src/a', 'queued']]);
    const files = lab.db('SELECT issue_id, name, hash FROM attachments ORDER BY id');
    assert.deepEqual(files.map((file) => [file.issue_id, file.name, file.hash === upload.hash]), [[id, '예시.txt', true], [made('따로 src/b')[0], '예시.txt', true]]);

    put('go');
    await until(() => owners().every((status) => status === 'reported'), '셋 다 끝남', 40_000);
    // 같은 파일의 시작과 끝은 서로 엇갈리지 않는다
    assert.deepEqual(log().filter((item) => item.at_ === 'src/a').map((item) => [item.on, item.goal]), ['일 src/a', '덧붙임 src/a', '따로 src/a'].flatMap((goal) => [['start', goal], ['end', goal]]));
    assert.equal(leads().length, 5);
    // 한꺼번에 끝난 실행이 바뀐 파일을 잃는 것은 split-snapshot.test.js 가 따로 본다. 여기서는 얼마나 잃었는지만 남긴다
    const lost = lab.stderr.split('\n').filter((line) => line.includes('바뀐 파일을 견주지 못함'));
    t.diagnostic(`바뀐 파일을 견주지 못한 실행 ${lost.length}개. 기록에 남은 파일: ${lab.db('SELECT DISTINCT path FROM snapshots ORDER BY path').map((item) => item.path).join(', ')} (고친 파일: src/a, src/b, src/c 의 x.txt)`);
    if (!lost.length) assert.equal(lab.stderr, '');
  });

  test('떼어 내는 순간마다 서버를 강제로 껐다 켜도 말마다 새 문제는 하나씩이다', { timeout: 90_000 }, async (t) => {
    const { lab, id, say, made, put, log, owners, leads } = await start(t);
    const delays = [0, 60, 120, 180, 260, 400];
    const when = [];
    for (const [index, delay] of delays.entries()) {
      const text = `따로 src/k${index}`;
      const word = await say(id, text);
      await until(() => fs.existsSync(path.join(lab.base, `splitting-M${word}`)), '떼어 내기 직전');
      await sleep(delay);
      await lab.down();
      when.push(made(text).length ? '저장 뒤' : '저장 전');
      await lab.up();
      await until(() => made(text).length && log().some((item) => item.who === 'split' && item.tag === `M${word}`), `${text} 를 떼어 냄`);
      await until(() => owners()[0] === 'waiting_children', '오너가 다시 기다림');
    }
    t.diagnostic(`서버가 꺼진 때: ${when.join(', ')}`);
    put('go');
    await until(() => owners().length === 7 && owners().every((status) => status === 'reported'), '모두 끝남', 40_000);
    for (const index of delays.keys()) assert.equal(made(`따로 src/k${index}`).length, 1);
    assert.ok(log().filter((item) => item.who === 'split').every((item) => !item.isError), '처음 결과를 그대로 돌려받는다');
    assert.equal(leads().length, 7, '배정도 하나씩이다');
    assert.equal(new Set(log().filter((item) => item.on === 'start').map((item) => item.goal)).size, log().filter((item) => item.on === 'start').length, '같은 일을 두 번 시작하지 않는다');
    assert.equal(lab.stderr, '');
  });

  test('떼어 낸 직후 PC 가 꺼져 실행이 모두 사라져도 두 문제가 이어지고 말은 한 번만 처리된다', { timeout: 90_000 }, async (t) => {
    const { lab, id, say, made, put, drop, log, owners, leads } = await start(t);
    put('hold-owner');
    await say(id, '따로 src/b');
    await until(() => made('따로 src/b').length && log().some((item) => item.issue === String(made('따로 src/b')[0])), '새 오너가 일하는 중');
    await until(() => owners()[0] === 'waiting_children', '원래 오너는 기다림');
    await lab.down();
    const live = lab.db("SELECT id FROM runs WHERE status IN ('starting', 'running')").map((run) => path.join(lab.data, 'runs', String(run.id)));
    assert.equal(live.length, 2, '원래 담당과 새 오너');
    for (const dir of live) {
      const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
      await killTree(state.relayPid); await killTree(state.cliPid);
      assert.ok(!fs.existsSync(path.join(dir, 'exit.json')));
      fs.writeFileSync(path.join(dir, 'alive'), '1'); // 오래전에 꺼진 것으로 보이게 해 기다림을 줄인다
    }
    drop('hold-owner');
    await lab.up();
    put('go');
    await until(() => owners().length === 2 && owners().every((status) => status === 'reported'), '둘 다 끝남', 60_000);
    assert.equal(made('따로 src/b').length, 1);
    assert.deepEqual(leads().map((item) => [item.goal, item.status]), [['일 src/a', 'accepted'], ['따로 src/b', 'accepted']]);
    assert.equal(lab.stderr, '');
  });

  test('같은 말을 동시에 세 번 떼어 내고 말 다섯이 한꺼번에 와도 문제는 말마다 하나다', { timeout: 60_000 }, async (t) => {
    const { lab, id, say, made, put, log, owners } = await start(t);
    await say(id, '두번 src/t');
    const { results } = await until(() => log().find((item) => item.who === 'twice'), '동시에 떼어 냄');
    assert.deepEqual(results.map((item) => item.isError).sort(), [false, true, true]);
    const texts = [1, 2, 3, 4, 5].map((n) => `따로 src/m${n}`);
    await Promise.all(texts.map((text) => say(id, text)));
    await until(() => texts.every((text) => made(text).length), '모두 떼어 냄');
    put('go');
    await until(() => owners().length === 7 && owners().every((status) => status === 'reported'), '모두 끝남', 40_000);
    for (const text of ['두번 src/t', ...texts]) assert.equal(made(text).length, 1, text);
    // 화면에서 온 잘못된 요청은 안내로 거절하고 아무것도 남기지 않는다
    const count = () => lab.db('SELECT count(*) AS n FROM messages')[0].n;
    const before = count();
    for (const body of [{}, { text: '  ' }, { text: '따로 src/z', files: [{ hash: '없는 것', name: 'x' }] }, { text: '따로 src/z', files: [{ hash: '0'.repeat(64), name: 'x' }] }]) {
      await assert.rejects(lab.api(`/api/issues/${id}/messages`, body), (error) => error.status < 500, JSON.stringify(body));
    }
    assert.equal(count(), before);
    assert.equal(lab.stderr, '');
  });

  test('배정을 멈추는 순간, 같은 파일을 기다리던 떼어 낸 배정이 앞 프로세스와 함께 돌지 않는다', { timeout: 60_000 }, async (t) => {
    const { lab, id, say, lead, put, log } = await start(t);
    await say(id, '따로 src/a');
    await until(() => lead('따로 src/a')?.hold === 'paths', '줄을 섬');
    put('busy');
    await sleep(300);
    await lab.api(`/api/assignments/${lead('일 src/a').id}/stop`, {});
    await until(() => log().some((item) => item.on === 'start' && item.goal === '따로 src/a'), '뒤의 배정이 시작');
    await sleep(1500);
    const last = log().findLast((item) => item.goal === '일 src/a').at;
    const first = log().find((item) => item.on === 'start' && item.goal === '따로 src/a').at;
    const [old] = lab.db('SELECT ended_at FROM runs WHERE assignment_id = ?', lead('일 src/a').id);
    const [next] = lab.db('SELECT started_at FROM runs WHERE assignment_id = ? ORDER BY id DESC', lead('따로 src/a').id);
    t.diagnostic(`허브가 뒤 실행을 띄운 뒤에도 앞 프로세스는 ${last - next.started_at}ms 더 일했다(뒤 담당의 첫 일은 ${first - next.started_at}ms 뒤). 앞 실행이 끝난 것으로 적힌 때는 ${old.ended_at - next.started_at}ms 뒤`);
    put('go');
    assert.ok(next.started_at >= old.ended_at, `앞 실행이 끝나기 ${old.ended_at - next.started_at}ms 전에 뒤 실행을 띄웠다`);
  });

  test('아주 긴 말의 일부를 떼어 내도 오너가 멈춰 있지 않는다', { timeout: 60_000 }, async (t) => {
    const { lab, id, say, log } = await start(t);
    await say(id, `긴부분 ${'글(a+)+가 '.repeat(60_000).trim()}`);
    const result = await until(() => log().find((item) => item.who === 'long'), '떼어 내기의 답을 받음', 20_000).catch(() => null);
    assert.ok(result, `20초 동안 답을 받지 못함. 서버 오류: ${lab.stderr.slice(0, 300)}`);
  });
});
