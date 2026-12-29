// 진짜 서버를 임시 폴더로 띄우는 시험 도구. 폴더 이름에 한글과 공백을 넣어 경로 문제도 함께 본다.
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Store } from '../server/store/db.js';
import { freePort, ownHealth } from './port.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
export async function until(check, what, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`시간 안에 되지 않음: ${what}`);
    await sleep(50);
  }
}

// 명령줄에 이 표시가 든 node 프로세스의 번호들. 멈춘 뒤에 남은 것이 있는지 본다
export async function nodesWith(mark) {
  if (process.platform !== 'win32') {
    const line = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); } catch { return ['']; } };
    return fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && path.basename(line(pid)[0]) === 'node' && line(pid).join(' ').includes(mark)).map(Number);
  }
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*${mark}*' }).ProcessId -join ','`], { encoding: 'utf8', windowsHide: true });
  return stdout.trim().split(',').filter(Boolean).map(Number);
}

// 이 시험의 임시 폴더에서 뜬 것을 모두 끝내고 폴더를 지운다. 답하는 서버 하나만 끄면, 늦게 뜬 서버가 그 포트에 들어와 남는다.
// 폴더 이름은 시험마다 다르므로 남의 것은 잡히지 않는다
export async function clear(folder) {
  await until(async () => {
    const left = await nodesWith(path.basename(folder));
    for (const pid of left) try { process.kill(pid, 'SIGKILL'); } catch { /* 그사이 끝남 */ }
    return !left.length;
  }, '시험이 띄운 프로세스 끝내기');
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

// home 은 서버 코드가 있는 허브 폴더다. 코드를 깨뜨려 보는 시험은 베낀 것(copy.js)을 준다.
// 앞 버전으로 켰다가 새 버전으로 넘어가 보는 시험은 앞 버전의 Db 와 fake 도 함께 주고, 넘어갈 때 use 로 바꾼다(process-upgrade.test.js).
// port 는 대본에 미리 적어야 할 때만 freePort 로 골라 준다. 숫자를 박아 두면 함께 도는 시험과 겹친다.
// 실패할 수 있는 t.after 는 makeLab 뒤에 등록한다. 먼저 등록한 정리가 던지면 서버를 끄는 정리가 돌지 않아 시험이 끝나지 않는다
export async function makeLab(t, { port = null, script = '', files = {}, config = {}, git = true, env = {}, keep = false, home = path.join(HERE, '..'), Db = Store, fake = path.join(HERE, 'fake-cli.js') } = {}) {
  port ??= await freePort();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '허브 시험 '));
  const project = path.join(base, '예제 저장소');
  const data = path.join(base, 'data');
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true }); fs.writeFileSync(path.join(project, name), text); }
  fs.mkdirSync(project, { recursive: true });
  if (git) {
    spawnSync('git', ['init', '-q'], { cwd: project });
    spawnSync('git', ['add', '-A'], { cwd: project });
  }
  fs.writeFileSync(path.join(base, 'script.mjs'), script);
  const store = new Db(path.join(data, 'hub.db'));
  store.setSetting('config', { tickMs: 200, sweepMs: 300, limitSlackMs: 0, limitStaggerMs: 300, retryDelayMs: 200, ...config });
  store.close();

  let server = null;
  const lab = {
    base, project, data, port, url: `http://127.0.0.1:${port}`,
    use(next) { ({ home, Db, fake } = next); },
    async up() {
      server = spawn(process.execPath, [path.join(home, 'server', 'index.js')], {
        env: { ...process.env, HUB_DATA: data, HUB_PORT: String(port), HUB_FAKE: fake, HUB_FAKE_SCRIPT: path.join(base, 'script.mjs'), ...env },
        stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
      });
      lab.stderr = '';
      server.stderr.on('data', (chunk) => { lab.stderr += chunk; });
      // 같은 포트에서 남의 서버가 답할 수 있으므로 방금 띄운 프로세스의 답인지 본다
      await until(async () => {
        if (server.exitCode !== null) throw new Error(`시험 서버가 켜지지 않음(종료 코드 ${server.exitCode}): ${lab.stderr}`);
        try { return (await (await fetch(`${lab.url}/health`)).json()).pid === server.pid; } catch { return false; }
      }, '서버 켜기');
      lab.key = fs.readFileSync(path.join(data, 'ui-key'), 'utf8');
    },
    async down() { if (!server || server.exitCode !== null) { server = null; return; } const closed = new Promise((resolve) => { server.once('exit', resolve); }); server.kill('SIGKILL'); await closed; server = null; },
    async api(route, body, headers = {}) {
      const response = await fetch(lab.url + route, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-hub-key': lab.key, ...headers }, body: body && JSON.stringify(body) });
      const value = await response.json();
      if (!response.ok) throw Object.assign(new Error(value.error), { status: response.status });
      return value;
    },
    read: (name) => { try { return fs.readFileSync(path.join(project, name)); } catch { return null; } },
    db: (sql, ...params) => { const db = new Db(path.join(data, 'hub.db')); try { return db.all(sql, ...params); } finally { db.close(); } },
    view: (id) => lab.api(`/api/issues/${id}`),
    async find(id, name) { return (await lab.view(id)).assignments.findLast((item) => item.name === name); },
    detail: async (id, name) => lab.api(`/api/assignments/${(await lab.find(id, name)).id}`),
    waitFor: (id, name, status, ms) => until(async () => { const found = await lab.find(id, name); return found && [status].flat().includes(found.status) ? found : null; }, `${name} → ${status}`, ms),
    // 예제 프로젝트와 담당을 등록하고 역할별 모델을 고른다
    async setup(agents = { 화면: ['src'] }, model = { id: 'fake' }) {
      await lab.api('/api/roles', { owner: model.owner ?? model, lead: model.lead ?? model, worker: model.worker ?? model, verifier: 'off' });
      const { id } = await lab.api('/api/projects', { name: '예제', path: project, consent: true });
      for (const [name, paths] of Object.entries(agents)) await lab.api(`/api/projects/${id}/agents`, { name, area: `${name} 영역`, paths });
      lab.projectId = id;
      return id;
    },
    ask: async (text) => (await lab.api('/api/issues', { projectId: lab.projectId, text })).id,
  };
  t.after(async () => {
    // 남은 실행을 멈추고 서버를 끈다. 켜지 못했을 때 그 포트의 남의 서버에는 말하지 않는다
    if (await ownHealth(lab.url, data)) try { for (const issue of (await lab.api('/api/state')).issues) await lab.api(`/api/issues/${issue.id}/stop`, {}).catch(() => {}); await sleep(600); } catch { /* 이미 꺼져 있음 */ }
    await lab.down();
    if (!keep) await clear(base);
  });
  await lab.up();
  return lab;
}
