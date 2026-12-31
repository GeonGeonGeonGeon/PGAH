// 실행기: 실행 폴더를 만들어 중계를 띄우고, 쌓이는 출력을 읽던 곳부터 이어 읽어 core 에 넘긴다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import claude from './adapters/claude.js';
import codex from './adapters/codex.js';
import fake from './adapters/fake.js';
import { gitGuard, prepareCopy } from './copies.js';
import { ENV } from './causes.js';
import { Precheck } from './precheck.js';
import { HELPER, MEASURE_MS, STALE_WORK_MS, alive, commandsOf, endAllLeft, endLeft, isSameProcess, killTree, leftBehind, namesOf, readProcesses, scan, startedSince, stopDirs, trackWork } from './processes.js';
import { clearTrees, collectLast } from './snapshot.js';
import { projectServers } from './project-mcp.js';
import { commandOf } from './shell.js';
import { toolsForRole } from '../mcp/schemas.js';
import { replaceFile } from '../shared/replace.js';

const BASE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ADAPTERS = { claude, codex, ...(process.env.HUB_FAKE && { fake }) };
const POLL_MS = 200;
const UNSEEN_MS = 5000; // 이만큼 출력을 보지 못했으면 허브가 꺼졌거나 PC 가 잠들었던 것이다
const STALE_MS = 20_000;
const START_WAIT_MS = 15_000;
const ONCE_MS = 5 * 60_000;
const LOOKS = 2; // 남은 명령을 살필 수 없는 PC 에서 이만큼 해 보고 넘어간다
const LEFT_WAIT_MS = 5 * 60_000; // 남은 명령을 확인할 답이 늦을 때 처음 늦은 때부터 이만큼 기다린다. 업데이트나 검사로 PC 가 바쁜 것은 이 안에 풀리는 것이 보통이다
const LEFT_LOOK_MS = 15_000; // 일을 마친 뒤 이만큼 간격으로 두 번 살펴, 두 번 다 돌고 있는 명령만 알린다

// 'C:\\허브\\data' 를 명령에 적는 여러 모양. Git Bash 는 /c/… 로도 쓴다. 리눅스에서는 홈 아래에 있기 마련이라 ~/… 로도 쓴다
const spellings = (dir) => {
  const flat = dir.replace(/\\/g, '/').toLowerCase();
  if (process.platform === 'win32') return [flat, flat.replace(/^([a-z]):/, '/$1')];
  const home = `${os.homedir().toLowerCase()}/`;
  return [flat, ...(flat.startsWith(home) ? ['~', '$home', '${home}'].map((name) => `${name}/${flat.slice(home.length)}`) : [])];
};

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
// 중계가 5초마다 적는 시각. 적는 순간 PC 가 꺼지면 내용은 비고 파일의 시각만 남는다
const lastBeat = (file) => { try { return Number(fs.readFileSync(file, 'utf8')) || fs.statSync(file).mtimeMs; } catch { return 0; } };

export class Runner {
  #watched = new Map(); #closed = false; #preparing = null;
  #left = new Map(); #leftTimer = null; // 살필 것: data/left 의 파일 이름 → { at: 다음에 볼 때, seen: 처음에 본 것, … }
  // AI 곁에서 도는 코드의 사본(copies.js). state: checking(확인하는 중), new(지금 코드), old(앞의 사본), none(쓸 것이 없음)
  copy = { state: 'checking', dir: null, at: null, why: null };

  constructor({ dataDir, config, port }) {
    Object.assign(this, { dataDir, config, port, attachments: path.join(dataDir, 'attachments') });
    this.precheck = new Precheck({ dataDir, adapters: ADAPTERS, context: () => ({ hook: this.#code('runner', 'hook.js'), bridge: this.#code('mcp', 'bridge.js') }) });
  }
  connect(handlers) { this.handlers = handlers; }

  // 서버가 켜질 때 한 번 부른다. 끝날 때까지, 그리고 쓸 사본이 없으면 새 실행을 시작하지 않는다(blocked)
  prepare() {
    if (!this.#preparing) this.#resumeLeft();
    this.#preparing ??= prepareCopy({ dataDir: this.dataDir, base: BASE }).catch((error) => ({ state: 'none', dir: null, at: null, why: error.message })).then((copy) => { this.copy = copy; return copy; });
    return this.#preparing;
  }
  // 도구 검사가 준비됐으면 이 제공자의 CLI 가 새 버전인지 본다. 새 버전이면 점검이 끝날 때까지, 문제가 있으면 고칠 때까지 시작하지 않는다(precheck.js)
  blocked(provider) { return this.copy.dir ? this.precheck.hold(provider) : { hold: this.copy.state === 'none' ? 'guard' : 'checking' }; }
  trouble(provider) { return this.precheck.trouble(provider); }
  // 목록의 모델 이름이 별칭인 제공자가 지금 실제로 돌리는 모델: { claude: { opus: 'claude-opus-5-6', … } }. 모델은 부르지 않는다
  async versions() {
    if (process.env.HUB_FAKE) return {};
    const asked = Object.entries(ADAPTERS).filter(([, adapter]) => adapter.versions).map(async ([provider, adapter]) => [provider, await adapter.versions()]);
    return Object.fromEntries(await Promise.all(asked));
  }
  // 설치된 Codex 가 알려 주는 모델 목록. 모델은 부르지 않는다
  async models() { return process.env.HUB_FAKE ? null : codex.models(); }
  // 사본에서 server/ 아래의 파일
  #code(...names) {
    if (!this.copy.dir) throw new Error('도구 검사 코드를 쓸 수 없어 시작하지 않음');
    return path.join(this.copy.dir, 'server', ...names);
  }
  dir(runId) { return path.join(this.dataDir, 'runs', String(runId)); }
  // 줄인 출력의 전체. 다음 턴에도 열 수 있게 실행이 아니라 배정마다 둔다
  outputDir(assignmentId) { return path.join(this.dataDir, 'outputs', String(assignmentId)); }

  async start(run, spec) {
    const dir = this.dir(run.id);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const adapter = ADAPTERS[run.provider];
      const file = (name) => path.join(dir, name);
      const readOnly = spec.readOnly || spec.role === 'owner' || spec.role === 'verifier';
      fs.writeFileSync(file('guard.json'), JSON.stringify({
        url: `http://127.0.0.1:${this.port}`, token: run.token, root: spec.cwd, ...(spec.source && { source: spec.source }), readOnly, seats: true, paths: spec.paths, denyPaths: spec.denyPaths,
        editTool: adapter.editTool, holdMs: adapter.hold ? this.config.codexHoldMs : null,
        shell: adapter.shell, trim: this.#code('runner', 'trim.js').replace(/\\/g, '/'), output: this.outputDir(run.assignment_id).replace(/\\/g, '/'),
        open: [this.attachments, this.outputDir(run.assignment_id)].flatMap(spellings).map((folder) => `${folder}/`),
        off: [`127.0.0.1:${this.port}`, `localhost:${this.port}`, ...spellings(this.dataDir)], data: this.dataDir,
      }));
      fs.writeFileSync(file('tools.json'), JSON.stringify(toolsForRole(spec.role, spec.tools, spec.memory)));
      const helpers = Object.entries(projectServers(spec.cwd, readOnly)).map(([name, server]) => [name, server.command ? { ...server, env: { ...server.env, ...HELPER } } : server]);
      const ctx = {
        ...spec, readOnly, file, attachments: this.attachments, node: process.execPath, hook: this.#code('runner', 'hook.js'), cache: path.join(this.dataDir, 'codex-hooks.json'),
        servers: { hub: { command: process.execPath, args: [this.#code('mcp', 'bridge.js'), dir] }, ...Object.fromEntries(helpers) },
      };
      const built = await (spec.session ? adapter.resume(ctx, spec.session) : adapter.start(ctx));
      for (const [name, text] of Object.entries(built.files)) fs.writeFileSync(file(name), text);
      fs.writeFileSync(file('out.jsonl'), '');
      // code: 이 실행이 쓰는 사본. 끝날 때까지 지우지 않는다. git 훅은 어떤 방법으로 git 을 부르든 커밋·태그·push 가 막히게 환경변수로 건다
      fs.writeFileSync(file('spec.json'), JSON.stringify({
        command: built.command, args: built.args, cwd: spec.cwd, hookCheck: built.hookCheck, commands: spec.commands ?? [], env: { ...built.env, HUB_RUN_DIR: dir, ...gitGuard(this.#code('runner')) }, code: this.copy.dir,
        snapshot: readOnly ? null : { cwd: spec.cwd, store: path.join(this.dataDir, 'snapshots'), projectId: spec.pool ?? spec.projectId },
      }));
      const relay = spawn(process.execPath, [this.#code('runner', 'relay.js'), dir], { detached: true, stdio: 'ignore', windowsHide: true });
      relay.on('error', () => {});
      relay.unref();
      this.#watch(run.id, adapter, 0);
    } catch (error) { setImmediate(() => this.handlers.exit(run.id, { code: -1, outcome: { error: { message: `실행 준비 실패: ${error.message}` } } })); }
  }

  // 글 하나만 받는 보조 호출(기억 정리). 전용 빈 폴더에서 돌려 어떤 지침도 섞이지 않게 한다.
  // 같은 이름으로 다시 부르면 앞서 띄운 것을 이어 기다린다. 그래서 도중에 서버를 껐다 켜도 두 번 돌지 않는다
  // 바깥 환경 때문에 멈췄으면 까닭을 wait 에 담아 던지고, 다시 부르면 새로 돌게 폴더를 비운다
  async once(name, spec, left = 2) {
    const { provider, model, effort, system, prompt } = spec;
    const began = Date.now();
    const [dir, cwd] = [path.join(this.dataDir, 'helper', name), path.join(this.dataDir, 'helper', 'empty')];
    const file = (item) => path.join(dir, item);
    const adapter = ADAPTERS[provider];
    if (!fs.existsSync(file('spec.json'))) {
      await this.prepare();
      const relay = this.#code('runner', 'relay.js');
      for (const folder of [dir, cwd]) fs.mkdirSync(folder, { recursive: true });
      const built = await adapter.once({ model, effort, system, prompt, cwd, file, node: process.execPath });
      for (const [key, text] of Object.entries({ ...built.files, 'out.jsonl': '' })) fs.writeFileSync(file(key), text);
      fs.writeFileSync(file('spec.json'), JSON.stringify({ command: built.command, args: built.args, cwd, env: { ...built.env, HUB_RUN_DIR: dir }, code: this.copy.dir }));
      spawn(process.execPath, [relay, dir], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
    }
    const clear = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const watched = { startedAt: began };
    let [exit, checkedAt] = [null, began];
    while (!(exit = readJson(file('exit.json')))) {
      if (this.#closed) return new Promise(() => {}); // 다음에 켠 서버가 이어 기다린다
      if (Date.now() - began > ONCE_MS) { fs.writeFileSync(file('stop'), ''); throw new Error('보조 호출이 끝나지 않음'); }
      if (Date.now() - checkedAt >= 5000) {
        checkedAt = Date.now();
        // PC 가 꺼져 중계까지 사라졌으면 끝났다는 기록이 영영 오지 않는다
        if (await this.#gone(watched, file) && !fs.existsSync(file('exit.json'))) { clear(); if (left) return this.once(name, spec, left - 1); throw new Error('보조 호출이 도중에 사라짐'); }
      }
      await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
    }
    const read = (item) => { try { return fs.readFileSync(file(item), 'utf8'); } catch { return ''; } };
    const lines = read('out.jsonl').split('\n').filter(Boolean);
    const { limit, error } = await adapter.outcome({ lines, code: exit.code, stderr: read('err.log'), now: exit.at ?? Date.now() }); // 충전 시각은 끝난 때를 기준으로 읽는다(#finish)
    const wait = exit.error ? null : limit ? { ...limit, kind: 'limit' } : ENV.includes(error?.kind) ? { kind: error.kind } : null;
    if (wait) clear();
    if (limit || error || exit.error) throw Object.assign(new Error(limit ? '사용량 한도에 걸림' : error?.message ?? exit.error), { wait });
    const events = lines.flatMap((line) => { try { return adapter.events(line); } catch { return []; } });
    return { text: events.findLast((event) => event.kind === 'text')?.text ?? '', cost: events.findLast((event) => event.kind === 'result')?.cost ?? null };
  }

  // 확인 명령 하나를 AI 가 돌릴 때와 같은 셸과 커밋 막기로 돌린다(core/landing.js). 허브가 꺼졌다 켜져도 같은 이름으로 다시 부르면 이어 기다리고,
  // 끝나면 그 명령이 남긴 프로세스도 끝낸다. → { code, output, timedOut }. 멈췄으면 code 가 null
  async check(name, { provider, command, cwd, timeoutMs }) {
    const dir = path.join(this.dataDir, 'helper', name);
    const file = (item) => path.join(dir, item);
    const clear = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    for (;;) {
      if (!fs.existsSync(file('spec.json'))) {
        await this.prepare();
        const relay = this.#code('runner', 'relay.js');
        clear();
        fs.mkdirSync(dir, { recursive: true });
        for (const item of ['prompt.txt', 'out.jsonl']) fs.writeFileSync(file(item), '');
        const [program, args] = commandOf(ADAPTERS[provider]?.shell, command);
        fs.writeFileSync(file('spec.json'), JSON.stringify({ command: program, args, cwd, env: { HUB_RUN_DIR: dir, ...gitGuard(this.#code('runner')) }, code: this.copy.dir }));
        spawn(process.execPath, [relay, dir], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
      }
      const watched = { startedAt: Date.now() };
      const began = fs.statSync(file('spec.json')).mtimeMs;
      let [exit, checkedAt, timedOut, gone] = [null, Date.now(), false, false];
      while (!(exit = readJson(file('exit.json'))) && !gone) {
        if (this.#closed) return new Promise(() => {}); // 다음에 켠 서버가 이어 기다린다
        if (!timedOut && Date.now() - began > timeoutMs) { timedOut = true; fs.writeFileSync(file('stop'), ''); }
        if (Date.now() - checkedAt >= 5000) { checkedAt = Date.now(); gone = Boolean(await this.#gone(watched, file)) && !fs.existsSync(file('exit.json')); }
        await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
      }
      if (gone && !timedOut) { clear(); continue; } // PC 가 꺼졌다. 처음부터 다시 돌린다
      await this.#endLeft([dir]);
      if (this.#closed) return new Promise(() => {});
      const read = (item) => { try { return fs.readFileSync(file(item), 'utf8'); } catch { return ''; } };
      const output = [read('out.jsonl'), read('err.log'), exit?.error].filter(Boolean).join('\n');
      clear();
      return { code: exit?.stopped || timedOut ? null : exit?.code ?? -1, output, timedOut };
    }
  }
  // 이 이름으로 시작하는 확인 명령을 멈춘다
  stopChecks(prefix) {
    const helper = path.join(this.dataDir, 'helper');
    for (const name of fs.existsSync(helper) ? fs.readdirSync(helper) : []) if (name.startsWith(prefix)) fs.writeFileSync(path.join(helper, name, 'stop'), '');
  }

  // 서버가 다시 켜졌을 때 이어 읽는다
  attach(run, { cancelled, earlier }) {
    this.#watch(run.id, ADAPTERS[run.provider], run.read_offset, 0);
    if (cancelled) this.stop(run, earlier);
  }

  // 멈추기: 중계에 알리면 CLI 의 프로세스 트리를 끝낸다. 중계가 없으면 직접 끝낸다
  // earlier 는 함께 끝낼 같은 배정의 앞 실행 번호들이다. 앞 턴이 뒤에 띄워 둔 스크립트까지 끝나야 실행이 끝난 것으로 적힌다
  stop(run, earlier = []) {
    const dir = this.dir(run.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'stop.tmp'), JSON.stringify({ earlier: earlier.map((id) => this.dir(id)) }));
    replaceFile(path.join(dir, 'stop.tmp'), path.join(dir, 'stop'));
    setTimeout(async () => {
      if (fs.existsSync(path.join(dir, 'exit.json'))) return;
      const state = readJson(path.join(dir, 'state.json'));
      if (!state || alive(state.relayPid)) return;
      if (await isSameProcess(state.cliPid, state.cliStartedAt, path.join(dir, 'out.jsonl'))) await killTree(state.cliPid, { dir });
      await endLeft(stopDirs(dir)); // 다 끝났는지는 #gone 이 다시 보고 정한다
    }, 5000).unref();
  }

  // 도는 턴이 없는 배정을 멈췄을 때, 앞 턴들이 뒤에 띄워 둔 스크립트를 끝낸다. 끝내 확인하지 못했으면 마지막 실행의 이름으로 한 번만 알린다
  async sweep(runIds) {
    const sure = await this.#endLeft(runIds.map((id) => this.dir(id)));
    if (this.#closed) await new Promise(() => {}); // 서버가 꺼지는 중이라 이어 할 일이 없다
    if (!sure) this.handlers.events(Math.max(...runIds), [{ kind: 'left-unsure' }], null);
  }
  #endLeft(dirs) { return endAllLeft(dirs, { waitMs: this.config.leftWaitMs, over: () => this.#closed }); }

  // 담당이 나눠 준 경로를 그 턴이 끝나기 전에도 고치지 못하게 한다
  deny(runId, denyPaths) {
    const file = path.join(this.dir(runId), 'guard.json');
    const guard = readJson(file);
    if (!guard) return;
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...guard, denyPaths }));
    replaceFile(`${file}.tmp`, file);
  }

  // 지금까지 쌓인 출력을 바로 읽는다. 보고를 받는 순간 앞의 명령 기록이 모두 들어와 있게 한다
  drain(runId) { const watched = this.#watched.get(runId); if (watched) this.#read(runId, watched); }

  // since 에 시작해 아직 끝나지 않은 명령이 일하고 있는지: { activeAt, outputAt }. 재지 못하면 null, 아직 모르면 undefined.
  // 물을 때만 1분에 한 번 뒤에서 재고 답은 기다리지 않고 준다. 여러 실행이 함께 물어도 프로세스는 한 번만 훑는다
  #table = { at: 0, list: null };
  activity(runId, since) {
    const watched = this.#watched.get(runId);
    if (!watched) return null;
    if (watched.work?.since !== since) watched.work = { since, at: 0, busy: false, state: undefined };
    const { work } = watched;
    if (!work.busy && Date.now() - work.at >= MEASURE_MS) {
      Object.assign(work, { at: Date.now(), busy: true });
      if (Date.now() - this.#table.at >= MEASURE_MS / 2) this.#table = { at: Date.now(), list: readProcesses().catch(() => []) };
      const { at, list } = this.#table;
      list.then((all) => {
        const root = readJson(path.join(this.dir(runId), 'state.json'))?.cliPid ?? null;
        // 빈 표는 프로세스가 없는 것이 아니라 읽지 못한 것이다
        work.state = trackWork(work.state, all.length ? startedSince(all, { root, dir: this.dir(runId), since }) : null, { now: at, since });
      }).catch(() => { work.state = null; }).finally(() => { work.busy = false; });
    }
    const { state } = work;
    return state === null || (state?.seen && Date.now() - state.at <= STALE_WORK_MS) ? state : undefined;
  }

  // lookedAt: 출력을 마지막으로 본 때. 허브를 다시 켰으면 그동안 보지 못했으므로 0 이다
  #watch(runId, adapter, offset, lookedAt = Date.now()) {
    if (this.#watched.has(runId) || this.#closed) return;
    const watched = { adapter, offset, lookedAt, rest: Buffer.alloc(0), startedAt: Date.now(), checkedAt: Date.now(), busy: false };
    this.#watched.set(runId, watched);
    watched.timer = setInterval(() => { this.#poll(runId, watched).catch((error) => console.error(`실행 #${runId} 읽기 오류`, error)); }, POLL_MS);
  }

  // 보지 못한 사이에 쌓인 기록에 적힌 때를 단다. 읽은 때로 적으면 명령이 실제보다 늦게 시작한 것이 되고, 꺼져 있던 시간까지 걸린 시간이 된다.
  // CLI 는 줄마다 시각을 적지 않는다. 마지막 줄은 파일이 바뀐 때(wroteAt)이고, 명령은 돌기 직전에 훅이 적은 때다. 뒤에서부터 짝을 맞춘다
  #dated(runId, events, wroteAt) {
    let log = '';
    try { log = fs.readFileSync(path.join(this.dir(runId), 'hook.jsonl'), 'utf8'); } catch { /* 아직 훅이 돌지 않았다 */ }
    const asked = log.split('\n').flatMap((line) => { try { const { at, event, tool } = JSON.parse(line); return event === 'PreToolUse' && /^(Bash|PowerShell)$/.test(tool) ? [at] : []; } catch { return []; } });
    // 같은 호출을 시작과 끝에 두 번 알리는 CLI 가 있어 번호로 한 번만 센다
    const ids = new Set(events.filter((event) => event.kind === 'tool' && event.command != null).map((event) => event.callId));
    const began = new Map([...ids].reverse().map((id) => [id, asked.pop() ?? wroteAt]));
    return events.map((event) => ({ ...event, at: Math.min(wroteAt, (event.kind === 'tool' && began.get(event.callId)) || wroteAt) }));
  }

  #read(runId, watched) {
    const file = path.join(this.dir(runId), 'out.jsonl');
    const missed = Date.now() - watched.lookedAt > UNSEEN_MS;
    watched.lookedAt = Date.now();
    let [size, wroteAt] = [0, 0];
    try { ({ size, mtimeMs: wroteAt } = fs.statSync(file)); } catch { return; }
    const from = watched.offset + watched.rest.length;
    if (size <= from) return;
    const chunk = Buffer.alloc(size - from);
    const handle = fs.openSync(file, 'r');
    try { fs.readSync(handle, chunk, 0, chunk.length, from); } finally { fs.closeSync(handle); }
    const data = Buffer.concat([watched.rest, chunk]);
    const end = data.lastIndexOf(10) + 1;
    watched.rest = data.subarray(end);
    if (!end) return;
    const events = data.subarray(0, end).toString('utf8').split('\n').filter((line) => line.trim()).flatMap((line) => {
      try { return watched.adapter.events(line); } catch { return [{ kind: 'notice', text: `읽지 못한 출력: ${line.slice(0, 300)}` }]; }
    });
    watched.offset += end;
    this.handlers.events(runId, missed ? this.#dated(runId, events, Math.min(Math.round(wroteAt), Date.now())) : events, watched.offset);
  }

  async #poll(runId, watched) {
    if (watched.busy) return;
    const file = (name) => path.join(this.dir(runId), name);
    const exit = readJson(file('exit.json'));
    this.#read(runId, watched);
    if (exit) return this.#finish(runId, watched, exit);
    if (watched.checking || Date.now() - watched.checkedAt < 5000) return;
    watched.checkedAt = Date.now();
    // 확인이 5초를 넘기도 한다(PowerShell 이 느릴 때). 겹쳐 돌면 같은 폴더를 둘이 함께 견줘 바뀐 파일을 잃는다
    watched.checking = true;
    const gone = await this.#gone(watched, file).finally(() => { watched.checking = false; });
    if (gone && !watched.busy && !fs.existsSync(file('exit.json'))) await this.#finish(runId, watched, null, gone);
  }

  // 중계가 사라졌으면 { at: 실행이 살아 있던 마지막 시각 }, 아니면 null. 절전에서 막 깨어난 때를 가리려고 두 번 이어서 멈춰 있어야 인정한다
  async #gone(watched, file) {
    const state = readJson(file('state.json'));
    if (!state) return Date.now() - watched.startedAt > START_WAIT_MS ? { at: 0 } : null; // CLI 를 켜지도 못했으므로 일한 시간이 없다
    const beat = lastBeat(file('alive'));
    if (Date.now() - beat < STALE_MS) { Object.assign(watched, { stale: 0, look: null, looks: 0, unsureAt: null, endedAt: null }); return null; }
    watched.stale = (watched.stale ?? 0) + 1;
    if (os.uptime() < state.upAt) return { at: beat }; // 그 뒤로 PC 가 다시 켜졌으니 남은 것이 있을 수 없다
    if (alive(state.relayPid) && watched.stale < 4) return null;
    // 중계만 죽고 CLI 가 남았으면 아무도 끝을 기록하지 못하므로 끝내고 이어서 다시 돌린다
    const left = await isSameProcess(state.cliPid, state.cliStartedAt, file('out.jsonl'));
    if (left) await killTree(state.cliPid, { dir: path.dirname(file('spec.json')) });
    watched.endedAt = left ? Date.now() : watched.endedAt ?? beat;
    // CLI 가 없어도 시켜 둔 명령이 남아 다음 실행이 고친 파일을 덮어쓸 수 있다. 남은 것이 없다고 확인될 때까지 끝난 것으로 보지 않고 다음에 다시 본다
    const look = await endLeft(stopDirs(path.dirname(file('spec.json'))), { again: watched.look === 'late' });
    if (look === 'clear') return left && alive(state.cliPid) ? null : { at: watched.endedAt };
    if (look !== watched.look) console.error(`남은 명령을 확인하지 못해 다시 봄(${look}): ${path.dirname(file('spec.json'))}`);
    // 살아 있는 것을 보았으면(left) 끝날 때까지 자리를 쥔다. PowerShell 로도 그것 없이도 살필 수 없으면 있는지조차 모르므로, 영영 막히지 않게 정한 만큼만 기다린 뒤
    // 확인하지 못했다고 알리고 끝낸다. 답이 늦은 것은 PC 가 바쁜 탓일 수 있어 오래 기다리고, 곧바로 실패하는 것은 기다려도 같아 거듭 보기만 한다
    const known = left || look === 'left';
    Object.assign(watched, { look, looks: known ? 0 : (watched.looks ?? 0) + 1, unsureAt: known ? null : watched.unsureAt ?? Date.now() });
    if (known || watched.looks < LOOKS || (look === 'late' && Date.now() - watched.unsureAt < (this.config.leftWaitMs ?? LEFT_WAIT_MS))) return null;
    return { at: watched.endedAt, unsure: true };
  }

  // unsure(exit 는 중계가, gone 은 #gone 이 적는다): 시켜 둔 명령이 모두 끝났는지 확인하지 못한 채 끝낸다. core 가 사용자에게 알린다
  async #finish(runId, watched, exit, gone = null) {
    watched.busy = true;
    clearInterval(watched.timer);
    const dir = this.dir(runId);
    // CLI 가 저절로 끝나는 순간에 멈추면 중계가 그 말을 듣지 못한 채 끝난다. 앞 버전의 중계는 제 실행이 남긴 것만 끝낸다
    let unsure = Boolean(exit ? exit.unsure : gone.unsure);
    if (exit && !exit.swept && fs.existsSync(path.join(dir, 'stop'))) { unsure = !await this.#endLeft(stopDirs(dir)); if (this.#closed) return; }
    const info = { code: exit?.code ?? null, lost: !exit, changes: exit?.changes ?? [], outcome: {}, endedAt: exit ? exit.at : gone.at, unsure };
    if (exit?.snapshotError) console.error(`실행 #${runId} 의 바뀐 파일을 견주지 못함: ${exit.snapshotError}`);
    if (info.unsure) console.error(`남은 명령을 끝내 확인하지 못한 채 끝냄(${watched.look ?? '멈춤'}): ${dir}`);
    if (!exit) {
      fs.mkdirSync(dir, { recursive: true }); // 폴더를 만들기 전에 꺼졌으면 없다. 여기서 오류가 나면 실행이 영영 끝나지 않는다
      fs.writeFileSync(path.join(dir, 'stop'), ''); // 늦게 뜬 중계가 CLI 를 켜지 않게
      const spec = readJson(path.join(dir, 'spec.json'));
      const before = readJson(path.join(dir, 'before.json'));
      if (spec?.snapshot) {
        const { changes, error } = await collectLast({ ...spec.snapshot, dir, before });
        info.changes = changes;
        if (error) console.error(`사라진 실행 #${runId} 의 바뀐 파일을 견주지 못해 훅이 보관한 것만 남김: ${error}`);
      }
    } else if (exit.error) info.outcome = { error: { message: exit.error } };
    else if (!exit.stopped) {
      const read = (name) => { try { return fs.readFileSync(path.join(dir, name), 'utf8'); } catch { return ''; } };
      // 'resets 6pm' 은 끝난 때의 말이다. 서버가 꺼져 있다 늦게 읽어도 다음 날로 보지 않게 끝난 시각으로 읽는다
      info.outcome = await watched.adapter.outcome({ lines: read('out.jsonl').split('\n').filter(Boolean), code: exit.code, stderr: read('err.log'), now: exit.at ?? Date.now() });
    }
    this.#watched.delete(runId);
    if (this.#closed) return;
    // 스스로 끝난 실행만 살핀다. 멈춘 것은 시켜 둔 명령까지 끝냈다
    if (exit && !exit.stopped && !exit.error && !fs.existsSync(path.join(dir, 'stop'))) this.#markLeft(runId, exit.at);
    this.handlers.exit(runId, info);
    if (!exit) clearTrees(dir);
  }

  // ── 일을 마친 뒤에도 도는 명령 ── 끄지 않고 이름만 core 에 알린다(runs.js 의 tellRunning). 끝을 알린 뒤에 따로 살피므로 보고와 다음 일은 기다리지 않는다.
  // 살필 것은 끝을 알리기 전에 빈 파일 data/left/<실행>-<끝난 시각> 으로 적고, 다 살핀 뒤에 지운다. 도중에 허브가 꺼지면 다시 켰을 때 처음부터 살핀다
  #leftFile(name) { return path.join(this.dataDir, 'left', name); }
  #markLeft(runId, at) {
    const name = `${runId}-${at}`;
    try {
      fs.mkdirSync(path.join(this.dataDir, 'left'), { recursive: true });
      fs.writeFileSync(this.#leftFile(name), '');
    } catch (error) { console.error(`실행 #${runId} 의 남은 명령을 살피지 못함: ${error.message}`); return; }
    this.#planLeft(name);
  }
  #resumeLeft() {
    let names = [];
    try { names = fs.readdirSync(path.join(this.dataDir, 'left')); } catch { /* 아직 없다 */ }
    for (const name of names) {
      const [, runId, at] = /^(\d+)-(\d+)$/.exec(name) ?? [];
      // 백업으로 복구했으면 그 번호의 실행이 없거나 다른 것이다
      if (runId && readJson(path.join(this.dir(runId), 'exit.json'))?.at === Number(at)) this.#planLeft(name); else this.#doneLeft(name);
    }
  }
  get #leftLookMs() { return this.config.leftLookMs ?? LEFT_LOOK_MS; }
  #planLeft(name) {
    this.#left.set(name, { at: Date.now() + this.#leftLookMs, seen: null, fails: 0, failedAt: null });
    this.#wakeLeft();
  }
  #doneLeft(name) {
    this.#left.delete(name);
    try { fs.rmSync(this.#leftFile(name), { force: true }); } catch { /* 다시 켰을 때 또 살피지만 알림은 실행마다 한 번이다 */ }
  }
  #wakeLeft() {
    if (this.#closed || this.#leftTimer || !this.#left.size) return;
    const next = Math.min(...[...this.#left.values()].map((item) => item.at));
    this.#leftTimer = setTimeout(() => {
      this.#lookLeft().catch((error) => console.error('남은 명령 살피기 오류', error)).finally(() => { this.#leftTimer = null; this.#wakeLeft(); });
    }, Math.max(0, next - Date.now()));
    this.#leftTimer.unref();
  }
  // 때가 된 것을 한 번에 살핀다. 프로세스를 읽지 못하면 답이 늦을 때는 한동안, 곧바로 실패할 때는 정한 번수만 다시 해 보고 그만둔다.
  // 그때는 도는 것이 있는지 모르므로 알리지 않는다
  async #lookLeft() {
    const later = () => Date.now() + this.#leftLookMs;
    const due = [...this.#left].filter(([, item]) => item.at <= Date.now());
    for (const [, item] of due) item.at = later(); // 아래에서 오류가 나도 쉬지 않고 되풀이하지 않게
    const again = (name, item, late) => {
      item.failedAt ??= Date.now();
      item.fails += 1;
      if (item.fails >= LOOKS && (!late || Date.now() - item.failedAt > (this.config.leftWaitMs ?? LEFT_WAIT_MS))) this.#doneLeft(name); else item.at = later();
    };
    const { late, list } = await scan().catch(() => ({ late: false, list: [] }));
    if (this.#closed) return;
    const still = [];
    for (const [name, item] of due) {
      if (!list.length) { again(name, item, late); continue; } // 빈 표는 프로세스가 없는 것이 아니라 읽지 못한 것이다
      const found = leftBehind(list, this.dir(name.split('-')[0]));
      // 번호는 다시 쓰이므로 태어난 때도 같아야 한다. 리눅스에서는 잴 때마다 조금 다르다
      const both = item.seen && found.filter((now) => item.seen.some((was) => was.pid === now.pid && Math.abs(was.born - now.born) < 1000));
      if (!(both ?? found).length) this.#doneLeft(name);
      else if (both) still.push([name, item, both]);
      else Object.assign(item, { seen: found, at: later(), fails: 0, failedAt: null });
    }
    if (!still.length) return;
    const commands = await commandsOf(still.flatMap(([, , both]) => both));
    if (this.#closed) return;
    for (const [name, item, both] of still) {
      if (!commands) { again(name, item, true); continue; }
      const pids = new Set(both.map(({ pid }) => pid));
      const names = namesOf(commands.filter(({ pid }) => pids.has(pid)));
      const runId = Number(name.split('-')[0]);
      try { if (names.length) this.handlers.events(runId, [{ kind: 'left', commands: names }], null); } catch (error) {
        console.error(`실행 #${runId} 의 남은 명령을 알리지 못함: ${error.message}`);
        this.#left.delete(name); // 파일은 두어 다시 켰을 때 또 해 본다
        continue;
      }
      this.#doneLeft(name);
    }
  }

  close() { this.#closed = true; clearTimeout(this.#leftTimer); for (const { timer } of this.#watched.values()) clearInterval(timer); this.#watched.clear(); }
}
