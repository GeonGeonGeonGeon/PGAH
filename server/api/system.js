// 허브 자신에 관한 일: 로그인 확인, 사용량 읽기, 빌드 후 재시작, 끄기. 업데이트는 updater.js 가 한다.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { RuleError } from '../core/states.js';
import { saveUsage } from '../core/limits.js';
import { readLimits } from '../runner/codex-server.js';
import { checkLogins } from '../runner/logins.js';

const USAGE_MS = 10 * 60_000;
const OUTPUT = 4000;

export class System {
  #job = null; #usageAt = 0; logins = null;

  constructor({ hub, live, base, close }) {
    Object.assign(this, { hub, live, base, close });
    setInterval(() => { if (live.watched) this.refreshUsage(); }, 60_000).unref();
  }

  get building() { return Boolean(this.#job); }

  async refreshLogins() {
    this.logins = await checkLogins();
    this.live.send('change', { issues: [0] });
    return this.logins;
  }

  // Codex 는 모델을 부르지 않고 읽을 수 있다. Claude 는 실행 중에만 알 수 있어 여기서 하지 않는다
  async refreshUsage() {
    if (process.env.HUB_FAKE || !this.logins?.codex?.ok || Date.now() - this.#usageAt < USAGE_MS) return;
    this.#usageAt = Date.now();
    try { const list = await readLimits(); this.hub.store.tx(() => { for (const item of list) saveUsage(this.hub, 'codex', item); this.hub.touch(null); }); } catch { /* 다음 차례에 다시 읽는다 */ }
  }

  // 화면을 새로 빌드하고, 성공하면 서버를 다시 켠다. 실행 중인 AI 는 중계가 붙들고 있어 끊기지 않는다
  restart() {
    if (this.#job) throw new RuleError('이미 빌드하고 있습니다');
    const say = (state, output = '') => this.live.send('restart', { state, output: output.slice(-OUTPUT) });
    let output = '';
    this.#job = spawn(process.execPath, [path.join(this.base, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web'], { cwd: this.base, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [this.#job.stdout, this.#job.stderr]) stream.on('data', (chunk) => { output += chunk; });
    const failed = (why) => { this.#job = null; say('failed', `${output}\n${why}`); };
    this.#job.on('error', (error) => failed(error.message));
    this.#job.on('close', (code) => {
      if (!this.#job) return;
      if (code !== 0) { failed(`빌드가 종료 코드 ${code} 로 끝났습니다`); return; }
      say('restarting');
      spawn(process.execPath, [path.join(this.base, 'scripts', 'restart.js'), String(process.pid)], { cwd: this.base, detached: true, stdio: 'ignore', windowsHide: true }).unref();
      setTimeout(() => this.close(), 300);
    });
    say('building');
  }
}

export function systemRoutes(system) {
  return [
    { method: 'GET', pattern: /^\/api\/events$/, handle: ({ request, response }) => { system.live.open(request, response); system.refreshUsage(); } },
    { method: 'POST', pattern: /^\/api\/system\/logins$/, handle: () => system.refreshLogins() },
    { method: 'POST', pattern: /^\/api\/system\/restart$/, handle: () => { system.restart(); return { ok: true }; } },
    { method: 'POST', pattern: /^\/api\/system\/stop$/, handle: () => { setTimeout(system.close, 200); return { ok: true }; } },
    { method: 'POST', pattern: /^\/api\/system\/update$/, handle: async () => { await system.updater.check(); return system.updater.view(); } },
    { method: 'POST', pattern: /^\/api\/system\/update\/seen$/, handle: () => { system.updater.seen(); return { ok: true }; } },
  ];
}
