// 진짜 서버를 임시 폴더로 띄우는 시험 도구. 폴더 이름에 한글과 공백을 넣어 경로 문제도 함께 본다.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../server/store/db.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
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

export async function makeLab(t, { port, script = '', files = {}, config = {}, git = true, env = {}, keep = false }) {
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
  const store = new Store(path.join(data, 'hub.db'));
  store.setSetting('config', { tickMs: 200, sweepMs: 300, limitSlackMs: 0, limitStaggerMs: 300, retryDelayMs: 200, ...config });
  store.close();

  let server = null;
  const lab = {
    base, project, data, port, url: `http://127.0.0.1:${port}`,
    async up() {
      server = spawn(process.execPath, [path.join(HERE, '..', 'server', 'index.js')], {
        env: { ...process.env, HUB_DATA: data, HUB_PORT: String(port), HUB_FAKE: path.join(HERE, 'fake-cli.js'), HUB_FAKE_SCRIPT: path.join(base, 'script.mjs'), ...env },
        stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
      });
      lab.stderr = '';
      server.stderr.on('data', (chunk) => { lab.stderr += chunk; });
      await until(async () => { try { return (await fetch(`${lab.url}/health`)).ok; } catch { return false; } }, '서버 켜기');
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
    db: (sql, ...params) => { const db = new Store(path.join(data, 'hub.db')); try { return db.all(sql, ...params); } finally { db.close(); } },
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
    // 남은 실행을 멈추고 서버를 끈다
    try { for (const issue of (await lab.api('/api/state')).issues) await lab.api(`/api/issues/${issue.id}/stop`, {}).catch(() => {}); await sleep(600); } catch { /* 이미 꺼져 있음 */ }
    await lab.down();
    if (keep) return;
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await lab.up();
  return lab;
}
