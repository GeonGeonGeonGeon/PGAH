// 실행기: 실행 폴더를 만들어 중계를 띄우고, 쌓이는 출력을 읽던 곳부터 이어 읽어 core 에 넘긴다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import claude from './adapters/claude.js';
import codex from './adapters/codex.js';
import fake from './adapters/fake.js';
import { alive, isSameProcess, killTree } from './processes.js';
import { collectChanges } from './snapshot.js';
import { projectServers } from './project-mcp.js';
import { toolsForRole } from '../mcp/schemas.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ADAPTERS = { claude, codex, ...(process.env.HUB_FAKE && { fake }) };
const POLL_MS = 200;
const STALE_MS = 20_000;
const START_WAIT_MS = 15_000;
const ONCE_MS = 5 * 60_000;

// 'C:\\허브\\data' 를 명령에 적는 여러 모양. Git Bash 는 /c/… 로도 쓴다
const spellings = (dir) => { const flat = dir.replace(/\\/g, '/').toLowerCase(); return [flat, flat.replace(/^([a-z]):/, '/$1')]; };

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

export class Runner {
  #watched = new Map(); #closed = false;

  constructor({ dataDir, config, port }) { Object.assign(this, { dataDir, config, port, attachments: path.join(dataDir, 'attachments') }); }
  connect(handlers) { this.handlers = handlers; }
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
        url: `http://127.0.0.1:${this.port}`, token: run.token, root: spec.cwd, readOnly, paths: spec.paths, denyPaths: spec.denyPaths,
        editTool: adapter.editTool, holdMs: adapter.hold ? this.config.codexHoldMs : null,
        shell: adapter.shell, trim: path.join(HERE, 'trim.js').replace(/\\/g, '/'), output: this.outputDir(run.assignment_id).replace(/\\/g, '/'),
        open: [this.attachments, this.outputDir(run.assignment_id)].flatMap(spellings).map((folder) => `${folder}/`),
        off: [`127.0.0.1:${this.port}`, `localhost:${this.port}`, ...spellings(this.dataDir)],
      }));
      fs.writeFileSync(file('tools.json'), JSON.stringify(toolsForRole(spec.role, spec.tools, spec.memory)));
      const ctx = {
        ...spec, readOnly, file, attachments: this.attachments, node: process.execPath, hook: path.join(HERE, 'hook.js'), cache: path.join(this.dataDir, 'codex-hooks.json'),
        servers: { hub: { command: process.execPath, args: [path.join(HERE, '..', 'mcp', 'bridge.js'), dir] }, ...projectServers(spec.cwd, readOnly) },
      };
      const built = await (spec.session ? adapter.resume(ctx, spec.session) : adapter.start(ctx));
      for (const [name, text] of Object.entries(built.files)) fs.writeFileSync(file(name), text);
      fs.writeFileSync(file('out.jsonl'), '');
      fs.writeFileSync(file('spec.json'), JSON.stringify({
        command: built.command, args: built.args, cwd: spec.cwd, hookCheck: built.hookCheck, commands: spec.commands ?? [], env: { ...built.env, HUB_RUN_DIR: dir, ...this.#gitGuard() },
        snapshot: readOnly ? null : { cwd: spec.cwd, store: path.join(this.dataDir, 'snapshots'), projectId: spec.projectId },
      }));
      const relay = spawn(process.execPath, [path.join(HERE, 'relay.js'), dir], { detached: true, stdio: 'ignore', windowsHide: true });
      relay.on('error', () => {});
      relay.unref();
      this.#watch(run.id, adapter, 0);
    } catch (error) { setImmediate(() => this.handlers.exit(run.id, { code: -1, outcome: { error: { message: `실행 준비 실패: ${error.message}` } } })); }
  }

  // 글 하나만 받는 보조 호출(기억 정리). 전용 빈 폴더에서 돌려 어떤 지침도 섞이지 않게 한다.
  // 같은 이름으로 다시 부르면 앞서 띄운 것을 이어 기다린다. 그래서 도중에 서버를 껐다 켜도 두 번 돌지 않는다
  async once(name, { provider, model, effort, system, prompt }) {
    const [dir, cwd] = [path.join(this.dataDir, 'helper', name), path.join(this.dataDir, 'helper', 'empty')];
    const file = (item) => path.join(dir, item);
    const adapter = ADAPTERS[provider];
    if (!fs.existsSync(file('spec.json'))) {
      for (const folder of [dir, cwd]) fs.mkdirSync(folder, { recursive: true });
      const built = await adapter.once({ model, effort, system, prompt, cwd, file, node: process.execPath });
      for (const [key, text] of Object.entries({ ...built.files, 'out.jsonl': '' })) fs.writeFileSync(file(key), text);
      fs.writeFileSync(file('spec.json'), JSON.stringify({ command: built.command, args: built.args, cwd, env: { ...built.env, HUB_RUN_DIR: dir } }));
      spawn(process.execPath, [path.join(HERE, 'relay.js'), dir], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
    }
    const started = fs.statSync(file('spec.json')).mtimeMs;
    let exit;
    while (!(exit = readJson(file('exit.json')))) {
      if (this.#closed) return new Promise(() => {}); // 다음에 켠 서버가 이어 기다린다
      if (Date.now() - started > ONCE_MS) { fs.writeFileSync(file('stop'), ''); throw new Error('보조 호출이 끝나지 않음'); }
      await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
    }
    const read = (item) => { try { return fs.readFileSync(file(item), 'utf8'); } catch { return ''; } };
    const lines = read('out.jsonl').split('\n').filter(Boolean);
    const { limit, error } = await adapter.outcome({ lines, code: exit.code, stderr: read('err.log'), now: Date.now() });
    if (limit || error || exit.error) throw new Error(limit ? '사용량 한도에 걸림' : error?.message ?? exit.error);
    const events = lines.flatMap((line) => { try { return adapter.events(line); } catch { return []; } });
    return { text: events.findLast((event) => event.kind === 'text')?.text ?? '', cost: events.findLast((event) => event.kind === 'result')?.cost ?? null };
  }

  // 어떤 방법으로 git 을 부르든 커밋·태그·push 가 막히게 실행 환경변수로 훅을 건다
  #gitGuard() {
    return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: path.join(HERE, 'git-hooks').replace(/\\/g, '/') };
  }

  // 서버가 다시 켜졌을 때 이어 읽는다
  attach(run, { cancelled }) {
    this.#watch(run.id, ADAPTERS[run.provider], run.read_offset);
    if (cancelled) this.stop(run);
  }

  // 멈추기: 중계에 알리면 CLI 의 프로세스 트리를 끝낸다. 중계가 없으면 직접 끝낸다
  stop(run) {
    const dir = this.dir(run.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'stop'), '');
    setTimeout(async () => {
      if (fs.existsSync(path.join(dir, 'exit.json'))) return;
      const state = readJson(path.join(dir, 'state.json'));
      if (state && !alive(state.relayPid) && await isSameProcess(state.cliPid, state.cliStartedAt)) await killTree(state.cliPid);
    }, 5000).unref();
  }

  // 담당이 나눠 준 경로를 그 턴이 끝나기 전에도 고치지 못하게 한다
  deny(runId, denyPaths) {
    const file = path.join(this.dir(runId), 'guard.json');
    const guard = readJson(file);
    if (!guard) return;
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...guard, denyPaths }));
    fs.renameSync(`${file}.tmp`, file);
  }

  // 지금까지 쌓인 출력을 바로 읽는다. 보고를 받는 순간 앞의 명령 기록이 모두 들어와 있게 한다
  drain(runId) { const watched = this.#watched.get(runId); if (watched) this.#read(runId, watched); }

  #watch(runId, adapter, offset) {
    if (this.#watched.has(runId) || this.#closed) return;
    const watched = { adapter, offset, rest: Buffer.alloc(0), startedAt: Date.now(), checkedAt: Date.now(), busy: false };
    this.#watched.set(runId, watched);
    watched.timer = setInterval(() => { this.#poll(runId, watched).catch((error) => console.error(`실행 #${runId} 읽기 오류`, error)); }, POLL_MS);
  }

  #read(runId, watched) {
    const file = path.join(this.dir(runId), 'out.jsonl');
    let size;
    try { size = fs.statSync(file).size; } catch { return; }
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
    this.handlers.events(runId, events, watched.offset);
  }

  async #poll(runId, watched) {
    if (watched.busy) return;
    const file = (name) => path.join(this.dir(runId), name);
    const exit = readJson(file('exit.json'));
    this.#read(runId, watched);
    if (exit) return this.#finish(runId, watched, exit);
    if (Date.now() - watched.checkedAt < 5000) return;
    watched.checkedAt = Date.now();
    if (await this.#gone(watched, file) && !fs.existsSync(file('exit.json'))) await this.#finish(runId, watched, null);
  }

  // 중계가 사라졌는지. 절전에서 막 깨어난 때를 가리려고 두 번 이어서 멈춰 있어야 인정한다
  async #gone(watched, file) {
    const state = readJson(file('state.json'));
    if (!state) return Date.now() - watched.startedAt > START_WAIT_MS;
    const beat = Number(fs.readFileSync(file('alive'), 'utf8')) || 0;
    if (Date.now() - beat < STALE_MS) { watched.stale = 0; return false; }
    watched.stale = (watched.stale ?? 0) + 1;
    if (alive(state.relayPid) && watched.stale < 4) return false;
    // 중계만 죽고 CLI 가 남았으면 아무도 끝을 기록하지 못하므로 끝내고 이어서 다시 돌린다
    if (await isSameProcess(state.cliPid, state.cliStartedAt)) await killTree(state.cliPid);
    return true;
  }

  async #finish(runId, watched, exit) {
    watched.busy = true;
    clearInterval(watched.timer);
    const dir = this.dir(runId);
    const info = { code: exit?.code ?? null, lost: !exit, changes: exit?.changes ?? [], outcome: {} };
    if (!exit) {
      fs.writeFileSync(path.join(dir, 'stop'), ''); // 늦게 뜬 중계가 CLI 를 켜지 않게
      const spec = readJson(path.join(dir, 'spec.json'));
      const before = readJson(path.join(dir, 'before.json'));
      if (spec?.snapshot && before) info.changes = await collectChanges({ ...spec.snapshot, dir, before }).catch(() => []);
    } else if (exit.error) info.outcome = { error: { message: exit.error } };
    else if (!exit.stopped) {
      const read = (name) => { try { return fs.readFileSync(path.join(dir, name), 'utf8'); } catch { return ''; } };
      info.outcome = await watched.adapter.outcome({ lines: read('out.jsonl').split('\n').filter(Boolean), code: exit.code, stderr: read('err.log'), now: Date.now() });
    }
    this.#watched.delete(runId);
    if (!this.#closed) this.handlers.exit(runId, info);
  }

  close() { this.#closed = true; for (const { timer } of this.#watched.values()) clearInterval(timer); this.#watched.clear(); }
}
