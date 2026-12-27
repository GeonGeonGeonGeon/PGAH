// 메모리 안에서 도는 허브. 가짜 실행기가 CLI 대신 "턴"을 흉내 낸다(토큰·프로세스 없음).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Store } from '../server/store/db.js';
import { Hub } from '../server/core/hub.js';
import { callTool } from '../server/mcp/handlers.js';
import { addAgent, createIssue } from '../server/core/control.js';
import { setRoles } from '../server/core/models.js';
import { rootOf } from '../server/core/states.js';
import { Profiles } from '../server/files/profiles.js';

// 보관본 창고도 메모리에 둔다. 해시 대신 내용을 그대로 이름으로 쓴다
const memoryBlobs = { has: () => true, read: (text) => Buffer.from(text), put: (data) => String(data) };

const read = (name) => JSON.parse(fs.readFileSync(new URL(`../config/${name}.json`, import.meta.url), 'utf8'));
export const MODELS = read('models');
export const prompts = Object.fromEntries(['owner', 'lead', 'worker', 'verifier'].map((role) => [role, fs.readFileSync(new URL(`../prompts/${role}.md`, import.meta.url), 'utf8')]));

// 담당 파일을 디스크 대신 메모리에 둔다
class MemoryProfiles extends Profiles {
  files = new Map();
  exists(file) { return [...this.files.keys()].some((name) => name === file || name.startsWith(`${file}/`)); }
  read(file) { return this.files.get(file) ?? null; }
  write(file, text) { this.files.set(file, text); }
  renameFolder(from, to) { for (const [name, text] of [...this.files]) if (name.startsWith(`${from}/`)) { this.files.delete(name); this.files.set(to + name.slice(from.length), text); } return true; }
}

class FakeRunner {
  live = new Map(); stopped = []; asked = [];
  // 보조 호출. 시험이 answers 에 넣어 둔 답을 차례로 준다
  answers = [];
  async once(name, spec) { this.asked.push({ name, ...spec }); const text = this.answers.shift(); if (text === undefined) throw new Error('답 없음'); return { text, cost: 0.01 }; }
  connect(handlers) { this.handlers = handlers; }
  start(run, spec) { this.live.set(run.id, { run, spec }); this.handlers.events(run.id, [{ kind: 'session', id: spec.session ?? `s-${run.id}` }], 0); }
  attach() {}
  deny() {}
  drain() {}
  close() {}
  stop(run) { this.stopped.push(run.id); setImmediate(() => this.end(run.id, { code: 1 })); }
  end(id, info) { if (!this.live.delete(id)) return; this.handlers.exit(id, { code: 0, outcome: {}, ...info }); }
}

export function makeHub(config = {}, { folder = 'C:\\예제' } = {}) {
  let clock = 1_000_000;
  let calls = 0;
  const store = new Store(':memory:');
  const runner = new FakeRunner();
  const attachments = { info: (hash) => (hash === 'x' ? null : { hash, mime: null, size: 1 }), line: (hash, name) => `- ${name}: D:/첨부/${hash}` };
  const profiles = new MemoryProfiles('C:\\기억');
  const hub = new Hub({ store, blobs: memoryBlobs, runner, attachments, profiles, prompts, models: MODELS, now: () => clock, config: { ...read('defaults'), ...config } });
  const project = store.insert('projects', { name: '예제', path: folder, consent_at: 1, created_at: 1 });
  const pick = { id: 'claude-haiku', effort: null };
  setRoles(hub, { owner: pick, lead: pick, worker: pick, verifier: 'off' });

  const h = {
    hub, store, runner, project, profiles,
    agent: (name, paths = [], model = null) => addAgent(hub, project, { name, area: `${name} 영역`, paths, model }),
    issue: (text = '버튼이 안 눌려요') => { const id = createIssue(hub, { projectId: project, text }); return { id, root: rootOf(hub, id).id }; },
    get: (id) => store.get('assignments', id),
    status: (id) => store.get('assignments', id).status,
    advance: (ms) => { clock += ms; hub.tick(); },
    live: (assignmentId) => [...runner.live.values()].find((item) => item.run.assignment_id === assignmentId) ?? null,
    prompt: (assignmentId) => h.live(assignmentId)?.spec.prompt ?? '',
    child: (parentId, name) => store.one('SELECT * FROM assignments WHERE parent_id = ? AND name = ? ORDER BY id DESC LIMIT 1', parentId, name)?.id,
    call(assignmentId, tool, args, callId = `c${calls += 1}`) {
      const live = h.live(assignmentId);
      assert.ok(live, `#${assignmentId} 이 실행 중이 아님(${h.status(assignmentId)})`);
      return callTool(hub, store.get('runs', live.run.id), { callId, tool, args });
    },
    ok(assignmentId, tool, args) { const result = h.call(assignmentId, tool, args); assert.ok(!result.isError, result.text); return result.text; },
    refused(assignmentId, tool, args, pattern) { const result = h.call(assignmentId, tool, args); assert.ok(result.isError, `거부돼야 함: ${result.text}`); if (pattern) assert.match(result.text, pattern); return result.text; },
    events: (assignmentId, list) => runner.handlers.events(h.live(assignmentId).run.id, list, 0),
    // 셸 명령을 돌린 기록을 남긴다
    shell(assignmentId, command, exitCode = 0, text = '') {
      const id = `t${calls += 1}`;
      h.events(assignmentId, [{ kind: 'tool', callId: id, name: 'Bash', command, signature: `Bash ${command}` }, { kind: 'tool_result', callId: id, isError: exitCode !== 0, exitCode, text }]);
    },
    end: (assignmentId, info = {}) => runner.end(h.live(assignmentId).run.id, info),
    card: (root, level, rules = [{ kind: 'must', text: '눌리게 한다' }]) => h.ok(root, 'save_issue', { title: '버튼', level, levelReason: '작음', rules }),
  };
  return h;
}

export const job = (to, paths = ['src'], extra = {}) => ({ to, goal: `${to} 의 일을 끝낸다`, rules: ['R1'], paths, readOnly: false, checks: [], ...extra });
export const done = (summary = '끝냈다', extra = {}) => ({ result: 'done', summary, changedFiles: [], checks: [], unverified: [], ...extra });
export const later = () => new Promise((resolve) => { setImmediate(() => setImmediate(resolve)); });
