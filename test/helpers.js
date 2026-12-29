// 메모리 안에서 도는 허브. 가짜 실행기가 CLI 대신 "턴"을 흉내 낸다(토큰·프로세스 없음).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/store/db.js';
import { Blobs } from '../server/store/blobs.js';
import { settled } from '../server/core/workcopies.js';
import { Copying } from '../server/runner/copying.js';
import { Hub } from '../server/core/hub.js';
import { callTool } from '../server/mcp/handlers.js';
import { addAgent, createIssue } from '../server/core/control.js';
import { setRoles } from '../server/core/models.js';
import { rootOf } from '../server/core/states.js';
import { claim, track } from '../server/core/keep.js';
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
  async once(name, spec) { this.asked.push({ name, ...spec }); const text = this.answers.shift(); if (text === undefined) throw new Error('답 없음'); if (text instanceof Error) throw text; return { text, cost: 0.01 }; }
  connect(handlers) { this.handlers = handlers; }
  start(run, spec) { this.live.set(run.id, { run, spec }); this.handlers.events(run.id, [{ kind: 'session', id: spec.session ?? `s-${run.id}` }], 0); }
  attach() {}
  sweep() { return null; }
  deny() {}
  // 합치기 전에 다시 돌리는 확인 명령. 시험이 checks 에 넣어 둔 함수가 답한다
  checks = async () => ({ code: 0, output: '', timedOut: false }); checked = [];
  async check(name, spec) { this.checked.push({ name, ...spec }); return { code: 0, output: '', timedOut: false, ...await this.checks(spec) }; }
  stopChecks() {}
  drain() {}
  close() {}
  stop(run) { this.stopped.push(run.id); setImmediate(() => this.end(run.id, { code: 1 })); }
  end(id, info) { if (!this.live.delete(id)) return; this.handlers.exit(id, { code: 0, outcome: {}, ...info }); }
}

// copying 과 blobs 를 주면 진짜 폴더에서 사본 방식까지 돈다
export function makeHub(config = {}, { folder = 'C:\\예제', copying = null, blobs = memoryBlobs } = {}) {
  let clock = 1_000_000;
  let calls = 0;
  const store = new Store(':memory:');
  const runner = new FakeRunner();
  const attachments = { info: (hash) => (hash === 'x' ? null : { hash, mime: null, size: 1 }), line: (hash, name) => `- ${name}: D:/첨부/${hash}` };
  const profiles = new MemoryProfiles('C:\\기억');
  const hub = new Hub({ store, blobs, copying, runner, attachments, profiles, prompts, models: MODELS, now: () => clock, config: { ...read('defaults'), ...config } });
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
    shell(assignmentId, command, exitCode = 0, text = '', took = 0) {
      const id = `t${calls += 1}`;
      h.events(assignmentId, [{ kind: 'tool', callId: id, name: 'Bash', command, signature: `Bash ${command}` }]);
      clock += took;
      h.events(assignmentId, [{ kind: 'tool_result', callId: id, isError: exitCode !== 0, exitCode, text }]);
    },
    // 훅이 고치기 직전에 하는 일: 파일 자리 받기. take 는 받아야 하고, blocked 는 막혀야 한다
    // seen 은 훅이 본 지금 파일 { 파일: { hash, at } }
    seats: (assignmentId, files, scope = false, more = {}) => { const live = h.live(assignmentId); assert.ok(live, `#${assignmentId} 이 실행 중이 아님(${h.status(assignmentId)})`); return claim(hub, store.get('runs', live.run.id), { files, scope, ...more }); },
    // 훅이 명령과 고치기의 앞뒤에 알리는 것(/agent/work)
    track: (assignmentId, phase, more = {}) => track(hub, store.get('runs', h.live(assignmentId).run.id), { phase, ...more }),
    take(assignmentId, ...files) { const { ok, reason } = h.seats(assignmentId, files); assert.ok(ok, reason); },
    blocked(assignmentId, file, pattern = /다른 배정이 고치는 중인 파일/) { const { ok, reason } = h.seats(assignmentId, [file]); assert.equal(ok, false, `막혀야 함: ${file}`); assert.match(reason, pattern); return reason; },
    // 막힌 파일만 남아 턴을 끝내고 자리를 기다리게 한다
    sleep(assignmentId, file) { h.blocked(assignmentId, file); h.end(assignmentId); assert.deepEqual([h.status(assignmentId), h.get(assignmentId).hold], ['queued', 'paths']); },
    end: (assignmentId, info = {}) => runner.end(h.live(assignmentId).run.id, info),
    card: (root, level, rules = [{ kind: 'must', text: '눌리게 한다' }]) => h.ok(root, 'save_issue', { title: '버튼', level, levelReason: '작음', rules }),
  };
  return h;
}

export const job = (to, paths = ['src'], extra = {}) => ({ to, goal: `${to} 의 일을 끝낸다`, rules: ['R1'], paths, readOnly: false, checks: [], ...extra });
// 이것을 적은 계획만 승인을 기다린다
export const risk = '저장이 잠깐 안 될 수 있습니다';
export const done =(summary = '끝냈다', extra = {}) => ({ result: 'done', summary, changedFiles: [], checks: [], unverified: [], ...extra });
export const later = () => new Promise((resolve) => { setImmediate(() => setImmediate(resolve)); });

// 사본 방식을 진짜 폴더와 git 저장소에서 돌려 보는 허브. AI 와 실행기만 흉내다. leads 의 수만큼 담당 배정을 한꺼번에 맡긴다
export async function copyRoom(t, files, { on = true, config = {} } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브합치기-')); // 사본의 경로에는 빈칸을 두지 않는다
  t.after(async () => { h.hub.closed = true; await settled(h.hub); fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const [source, dataDir] = [path.join(base, '예제 저장소'), path.join(base, 'data')];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))); // 허브가 AI 에 건 커밋 막기를 물려받지 않게 한다
  const write = (root, list) => { for (const [name, text] of Object.entries(list)) { const file = path.join(root, name); if (text === null) fs.rmSync(file); else { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); } } };
  const git = (...args) => { const done = spawnSync('git', ['-c', 'core.quotepath=off', '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: source, env, encoding: 'utf8' }); assert.equal(done.status, 0, done.stderr); return done.stdout; };
  write(source, files);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('add', '-A'); git('commit', '-q', '-m', '처음');
  const h = makeHub(config, { folder: source, blobs: new Blobs(path.join(dataDir, 'snapshots', 'blobs')), copying: new Copying({ dataDir, places: [path.join(base, 'copies')] }) });
  h.runner.outputDir = (id) => path.join(dataDir, 'outputs', String(id));
  h.agent('화면', ['.']);
  Object.assign(h, {
    base, source, dataDir, git,
    put: (list) => write(source, list),
    read: (name) => { try { return fs.readFileSync(path.join(source, name), 'utf8'); } catch { return null; } },
    copy: (id) => { const { copy_id: copyId } = h.get(id); return copyId ? h.store.get('copies', copyId) : null; },
    inCopy: (id, name) => { try { return fs.readFileSync(path.join(h.copy(id).root, name), 'utf8'); } catch { return null; } },
    // 뒤에서 도는 사본의 일이 모두 끝날 때까지
    calm: () => settled(h.hub),
    // 한 문제에 담당 배정 여럿을 한꺼번에 맡긴다
    async give(goals, extra = {}) {
      const { id, root } = h.issue();
      h.card(root, 'L1');
      h.ok(root, 'delegate', { assignments: goals.map((goal) => job('화면', ['.'], { goal, ...extra })) }); h.end(root);
      await h.calm();
      return { id, root, ids: h.store.all("SELECT id FROM assignments WHERE issue_id = ? AND role = 'lead' ORDER BY id", id).map((item) => item.id) };
    },
    // 일하는 폴더에서 파일을 고친다. 훅처럼 자리를 받고, 실행이 끝날 때 적을 변경을 모은다. text 가 함수면 지금 내용을 받아 고친다
    edit(id, name, text) {
      h.take(id, name);
      const { spec, run } = h.live(id);
      const file = path.join(spec.cwd, name);
      const hash = () => (fs.existsSync(file) ? h.hub.blobs.put(fs.readFileSync(file)) : null);
      const changes = h.changes.get(run.id) ?? h.changes.set(run.id, new Map()).get(run.id);
      const before = changes.get(name)?.before ?? hash();
      write(spec.cwd, { [name]: typeof text === 'function' ? text(fs.readFileSync(file, 'utf8')) : text });
      changes.set(name, { path: name, before, after: hash(), touched: true, at: null });
    },
    changes: new Map(),
    // 턴을 끝낸다. extra 를 주면 보고하고 끝낸다
    async stopTurn(id, extra = null) {
      if (extra) h.ok(id, 'report', done('끝', { checks: h.get(id).checks.map((check) => ({ id: check.id, level: '판단' })), ...extra }));
      const changes = [...h.changes.get(h.live(id).run.id)?.values() ?? []];
      h.end(id, { changes });
      await h.calm();
    },
    finish: (id, extra = {}) => h.stopTurn(id, extra),
    rows: (id) => h.store.all('SELECT * FROM snapshots WHERE assignment_id = ? ORDER BY id', id),
    report: (id) => h.store.one('SELECT * FROM reports WHERE assignment_id = ? ORDER BY id DESC LIMIT 1', id),
  });
  if (on) h.store.update('projects', h.project, { copies: 1 });
  return h;
}
