// 진짜 CLI 로 작은 일을 시켜 본다: node test/cli-check.js [claude-haiku | gpt-6-luna ...]
// 토큰을 쓰므로 npm test 에는 넣지 않는다. 오너가 한 담당에게 겹치지 않는 일 둘을 함께 맡기고, 묻지 않고, 짧게 보고하는지 본다.
import assert from 'node:assert/strict';
import { makeLab, sleep, until } from './lab.js';

const model = process.argv[2] ?? 'claude-haiku';
const cleanups = [];
let failed = null;
// HUB_FAKE 를 그대로 두면 업데이트 찾기와 사용량 읽기가 돌지 않는다. 진짜 CLI 도 함께 고를 수 있다
const lab = await makeLab({ after: (work) => cleanups.push(work) }, {
  files: { 'web/greet.js': "export const greet = () => 'hello';\n", 'server/port.js': 'export const port = 3000;\n', 'package.json': '{"type":"module"}\n' },
});
try {
  const { claude, codex } = await until(async () => (await lab.api('/api/state')).logins, '로그인 확인');
  console.log(`로그인: claude ${claude?.ok}, codex ${codex?.ok}`);
  await lab.setup({ 코드: ['web', 'server'] }, { id: model, effort: 'low' });
  const id = await lab.ask("web/greet.js 의 인사말을 '안녕하세요' 로 바꾸고, server/port.js 의 포트를 4000 으로 바꿔 줘. 서로 상관없는 일이니 코드 담당에게 배정 둘로 나눠 동시에 맡겨 줘.");
  const settled = await until(async () => {
    const view = await lab.view(id);
    const owner = view.assignments.find((item) => item.name === '오너');
    return view.approvals.length || view.todos.some((todo) => todo.kind === 'question') || ['reported', 'failed', 'waiting_answer', 'waiting_limit'].includes(owner?.status) ? { view, owner } : null;
  }, '오너의 보고', 6 * 60_000);
  const { view, owner } = settled;
  const runs = lab.db("SELECT a.id, a.goal, a.paths_json, a.status, min(r.started_at) AS start, max(r.ended_at) AS finish, count(DISTINCT r.session_id) AS talks, min(r.session_id) AS talk FROM assignments a JOIN runs r ON r.assignment_id = a.id WHERE a.role = 'lead' GROUP BY a.id ORDER BY a.id");
  for (const run of runs) console.log(`담당 #${run.id} [${run.paths}] ${run.status} · ${Math.round((run.finish - run.start) / 1000)}초 · ${run.goal}`);
  const answer = view.messages.findLast((message) => message.sender === 'owner');
  console.log(`오너 ${owner.status} · 단계 ${view.issue.level}\n요약(${[...(answer?.text ?? '')].length}자): ${answer?.text}\n자세히: ${answer?.result?.details ?? '(없음)'}\n알림: ${view.messages.filter((message) => message.sender === 'system').map((message) => message.text).join(' / ') || '(없음)'}\n실패한 도구: ${lab.db("SELECT data_json FROM events WHERE kind = 'tool_result' AND is_error = 1").map((event) => String(event.data?.text).slice(0, 160)).join('\n  ') || '(없음)'}`);
  assert.deepEqual(view.approvals, [], '위험이 없는 일은 묻지 않는다');
  assert.equal(owner.status, 'reported');
  assert.equal(runs.length, 2, '배정이 둘이다');
  assert.notEqual(runs[0].talk, runs[1].talk, '대화가 따로다');
  assert.ok(runs[1].start < runs[0].finish, '함께 돌았다');
  assert.match(lab.read('web/greet.js').toString(), /안녕하세요/);
  assert.match(lab.read('server/port.js').toString(), /4000/);
  assert.ok([...answer.text].length <= 300 && !/greet\.js|port\.js/.test(answer.text), '요약은 짧고 파일 이름이 없다');
  console.log('✓ 둘을 함께 맡기고 짧게 보고했다');
} catch (error) { failed = error; } finally {
  await sleep(300);
  for (const work of cleanups) await work();
}
if (failed) { console.error(failed); process.exitCode = 1; }
