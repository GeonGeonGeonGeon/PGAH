// 오너가 깨어날 때마다 읽는 짧은 현황(briefText)이 문제와 기록이 많아도 허브를 멈칫하게 하지 않는지 잰다. 임시 폴더의 진짜 DB 파일을 쓰고 토큰은 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODELS, makeHub } from './helpers.js';
import { Store } from '../server/store/db.js';
import { Models } from '../server/core/models.js';
import { briefText, projectText } from '../server/core/overview.js';

const NOW = 100_000_000;
const OPEN = 100;       // 열린 문제
const DONE = 50;        // 완료한 문제. 기록은 남아 있다
const MAX_QUERIES = 15; // 문제 하나에 묻는 수. 배정마다 따로 묻기 시작하면 넘는다. 고치기 전에는 40번이 넘었다
const MAX_MS = 1000;    // 목표는 50ms 다. 느린 PC 에서 흔들리지 않게 크게 어긋날 때만 떨어뜨리고, 느려지는 까닭은 위의 수로 잡는다

// 문제마다 오너 하나, 담당 넷, 작업자 셋. 저마다 두 번씩 돌았다. 열린 문제는 도는 것·묻는 것·끝난 것·줄 선 것·실패한 것이 섞여 있다
function fill(store) {
  const project = store.insert('projects', { name: '큰 프로젝트', path: 'C:\\큰것', consent_at: 1, created_at: 1 });
  const names = ['화면', '서버', '시험', '문서'];
  const agents = names.map((name) => store.insert('agents', { project_id: project, name, area: `${name} 영역`, paths: ['src'], created_at: 1 }));
  const issues = [];
  const add = (issue, parent, role, name, status, more = {}) => {
    const at = NOW - 1_000_000 + issue;
    const live = ['queued', 'running', 'waiting_children', 'waiting_answer'].includes(status);
    const id = store.insert('assignments', { issue_id: issue, parent_id: parent, role, name, goal: `${name} 의 일을 끝낸다. `.repeat(10), rules: ['R1'], paths: ['src'], status, provider: 'claude', model: 'haiku', ready_at: at, created_at: at, updated_at: at, ended_at: live ? null : at, ...more });
    for (const last of [false, true]) {
      const running = last && status === 'running';
      const run = store.insert('runs', { issue_id: issue, assignment_id: id, token: `${id}-${last}`, provider: 'claude', model: 'haiku', status: running ? 'running' : 'ended', started_at: at, ended_at: running ? null : at, stall: running && issue % 10 === 1 ? { kind: 'idle', text: '오래 조용함', at } : null });
      store.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
        INSERT INTO events (run_id, assignment_id, at, kind, call_id, name, command, data_json)
        SELECT ?, ?, ? + i, CASE i % 3 WHEN 0 THEN 'text' WHEN 1 THEN 'tool' ELSE 'tool_result' END, 'c' || (i / 3), 'Bash', 'npm test -- ' || i, json_object('text', '기록 한 줄입니다') FROM n`, running ? 300 : 10, run, id, at);
      if (!running) store.insert('reports', { assignment_id: id, run_id: run, result: 'done', summary: '끝냈습니다. '.repeat(20), body: {}, level: '검사됨', created_at: at });
    }
    return id;
  };
  store.tx(() => {
    for (let n = 0; n < DONE + OPEN; n += 1) {
      const kind = n < DONE ? null : n % 5;
      const issue = store.insert('issues', { project_id: project, title: `문제 ${n}`, request: '고쳐 주세요', status: kind === null ? 'done' : 'open', created_at: 1, updated_at: NOW - n, closed_at: kind === null ? 2 : null });
      issues.push(issue);
      const working = kind === 0 || kind === 3;
      const root = add(issue, null, 'owner', '오너', ['waiting_children', 'waiting_answer', 'reported', 'waiting_children', 'failed'][kind] ?? 'accepted', { reason: kind === 4 ? '깨짐' : null });
      const leads = names.map((name, i) => add(issue, root, 'lead', name, working ? ['running', 'accepted', kind ? 'queued' : 'running', 'accepted'][i] : 'accepted', { agent_id: agents[i] }));
      for (let i = 0; i < 3; i += 1) add(issue, leads[0], 'worker', `일꾼${i}`, kind === 0 && i === 0 ? 'running' : 'accepted');
      if (kind === 3) store.update('assignments', leads[2], { hold: 'session', hold_ref: leads[0] }); // 앞의 배정을 기다린다
      if (kind === 1) store.insert('questions', { issue_id: issue, from_id: root, kind: 'question', text: '어느 쪽으로 할까요?', options: ['가', '나'], created_at: NOW });
      store.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40)
        INSERT INTO messages (issue_id, sender, text, created_at) SELECT ?, CASE i % 2 WHEN 0 THEN 'user' ELSE 'owner' END, '대화 한 줄입니다', ? + i FROM n`, issue, NOW - 1000);
    }
  });
  return { project, me: issues.at(-1) };
}

test('열린 문제 100개와 많은 기록에서도 깨어날 때의 현황을 금방 계산하고, 자세한 현황과 수가 같다', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '현황속도-'));
  const store = new Store(path.join(folder, 'hub.db'));
  t.after(() => { store.close(); fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const { project, me } = fill(store);
  // 읽기만 하므로 저장소만 바꿔 끼운다
  const { config, runner } = makeHub().hub;
  const hub = { store, config, runner, models: new Models(MODELS), now: () => NOW, paused: false };

  const cpu = process.cpuUsage();
  const times = Array.from({ length: 11 },() => { const start = performance.now(); briefText(hub, project, me); return performance.now() - start; }).sort((a, b) => a - b);
  const { user, system } = process.cpuUsage(cpu);
  const count = (table) => store.one(`SELECT count(*) AS n FROM ${table}`).n;
  t.diagnostic(`열린 문제 ${OPEN}개, 배정 ${count('assignments')}개, 기록 ${count('events')}개: 가장 빠른 것 ${times[0].toFixed(1)}ms, 가운데 ${times[5].toFixed(1)}ms, 한 번의 CPU ${((user + system) / 11_000).toFixed(1)}ms`);

  let queries = 0;
  const counted = Object.fromEntries(['get', 'one', 'all'].map((name) => [name, (...args) => { queries += 1; return store[name](...args); }]));
  const brief = briefText({ ...hub, store: counted }, project, null);
  t.diagnostic(`문제 하나에 묻는 수 ${(queries / OPEN).toFixed(1)}`);

  // 짧은 현황은 덜 찾지만 수는 모두 계산한 자세한 현황과 같다
  const [, issues, sessions] = projectText(hub, store.get('projects', project), null).split('\n');
  assert.match(issues, new RegExp(`진행 중 문제 ${OPEN}개: 완료대기 20 · `));
  assert.match(sessions, /돌고 있는 세션 80개\(헛도는 것 같음 \d+개\) · 기다리는 배정 80개/);
  assert.equal(brief.split('\n')[1], `이 문제 말고 ${issues}. ${sessions}`);
  assert.match(brief, /사용자가 볼 것이 있는 문제: .*실패/);
  assert.ok(queries / OPEN <= MAX_QUERIES, `문제 하나에 ${queries / OPEN}번 물음`);
  assert.ok(times[5] < MAX_MS, `현황 계산이 ${times[5].toFixed(0)}ms 걸림`);
});
