// 허브 자신에 관한 일: 로그인 확인, 사용량 읽기, 빌드 후 재시작, 끄기. 업데이트는 updater.js 가 한다.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { RuleError } from '../core/states.js';
import { isWaitingFor, probeNow, saveUsage } from '../core/limits.js';
import { rolesReady } from '../core/models.js';
import { readLimits } from '../runner/codex-server.js';
import { checkLogins } from '../runner/logins.js';
import { serverCode } from '../../scripts/prepare.js';

const USAGE_MS = 10 * 60_000;
const OUTPUT = 4000;

export class System {
  #job = null; #usageAt = 0; logins = null;
  progress = null; // 빌드·재시작하는 동안의 마지막 소식. 도중에 이어진 창에는 인사(hello)로 알려 준다

  // check 는 시험이 로그인 확인의 답을 지어낼 때만 준다
  constructor({ hub, live, base, close, check = checkLogins }) {
    Object.assign(this, { hub, live, base, close, check });
    this.code = serverCode(base); // 켜질 때의 코드. start.bat 이 지금 폴더의 코드와 견준다
    setInterval(() => {
      if (live.watched) this.refreshUsage();
      // 처음 설치 화면(아직 역할을 고르지 않음)을 보는 동안에도 로그인이나 버전이 바뀌는 것을 알아챈다
      if (isWaitingFor(hub, 'login') || (live.watched && !rolesReady(hub))) this.refreshLogins().catch(() => {}); // 모델을 부르지 않는다. 다음 차례에 다시 본다
    }, 60_000).unref();
  }

  get building() { return Boolean(this.#job); }

  // 다시 로그인했거나 사용자가 다시 확인해 달라고 했으면(asked) 로그인을 기다리던 일을 바로 시험한다
  async refreshLogins({ asked = false } = {}) {
    const before = this.logins;
    this.logins = await this.check();
    const changed = (provider) => JSON.stringify(before?.[provider]) !== JSON.stringify(this.logins[provider]);
    // Claude Code 가 올라가면 도는 모델도 바뀐다(2.1.354 부터 opus 가 5.6). 켤 때 받은 답이 남지 않게 다시 묻되, 답을 기다리느라 로그인 확인이 늦어지지 않게 한다.
    // 켤 때의 첫 확인(before 가 없음)에서는 main.js 가 따로 묻는다
    if (asked || (before && changed('claude'))) this.hub.refreshVersions().catch(() => {});
    // Codex 의 모델 목록은 로그인한 계정에 따라 다르다. 켤 때의 첫 확인에서도 여기서 처음 묻는다
    if (asked || changed('codex')) this.refreshModels().catch(() => {});
    const back = Object.keys(this.logins).filter((provider) => this.logins[provider].ok && (asked || before?.[provider]?.ok === false));
    if (back.length) { this.hub.store.tx(() => { for (const provider of back) probeNow(this.hub, ['login'], provider); }); this.hub.tick(); }
    if (asked || JSON.stringify(before) !== JSON.stringify(this.logins)) this.live.send('change', { issues: [0] });
    return this.logins;
  }

  // 로그인 전의 목록은 내 계정의 것이 아니므로 묻지 않는다
  refreshModels() { return this.hub.refreshModels(Boolean(this.logins?.codex?.ok)); }

  // Codex 는 모델을 부르지 않고 읽을 수 있다. Claude 는 실행 중에만 알 수 있어 여기서 하지 않는다
  async refreshUsage() {
    if (process.env.HUB_FAKE || !this.logins?.codex?.ok || Date.now() - this.#usageAt < USAGE_MS) return;
    this.#usageAt = Date.now();
    try { const list = await readLimits(); this.hub.store.tx(() => { for (const item of list) saveUsage(this.hub, 'codex', item); this.hub.touch(null); }); } catch { /* 다음 차례에 다시 읽는다 */ }
  }

  // 새 서버가 켜지는지 보고 화면을 새로 빌드한 뒤, 모두 되면 서버를 다시 켠다. 하나라도 안 되면 지금 서버를 그대로 둔다.
  // 실행 중인 AI 는 중계가 붙들고 있어 끊기지 않는다
  restart() {
    if (this.#job) throw new RuleError('이미 빌드하고 있습니다');
    const say = (state, output = '') => {
      const news = { state, output: output.slice(-OUTPUT) };
      this.progress = state === 'failed' ? null : news;
      this.live.send('restart', news);
    };
    say('building');
    this.#job = this.#renew().then(
      () => { say('restarting'); setTimeout(() => this.close(), 300); },
      (error) => { this.#job = null; say('failed', error.message); },
    );
  }

  // 검사를 먼저 한다. 빌드는 화면 파일을 바꿔 놓으므로, 켜지지 않을 서버를 두고 화면만 새것이 되지 않게 한다
  async #renew() {
    await this.#run(['scripts/check.js']);
    await this.#run(['scripts/prepare.js', '--build']);
    await this.#handOver();
  }

  #run([script, ...args]) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(this.base, script), ...args], { cwd: this.base, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) { stream.setEncoding('utf8'); stream.on('data', (chunk) => { output += chunk; }); }
      child.on('error', reject);
      child.on('close', (code) => { if (code === 0) resolve(); else reject(new Error(output.trim() || `${script} 가 종료 코드 ${code} 로 끝났습니다`)); });
    });
  }

  // 새 서버를 켜 줄 스크립트를 떼어 띄운다. 제대로 열렸다는 말을 들은 뒤에 돌아온다
  #handOver() {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(this.base, 'scripts', 'restart.js'), String(process.pid)], { cwd: this.base, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
      child.once('message', () => { child.unref(); resolve(); });
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`서버를 다시 켜는 스크립트가 종료 코드 ${code} 로 끝났습니다`)));
    });
  }
}

export function systemRoutes(system) {
  return [
    { method: 'GET', pattern: /^\/api\/events$/, handle: ({ request, response }) => { system.live.open(request, response); system.refreshUsage(); } },
    { method: 'GET', pattern: /^\/api\/system\/code$/, handle: () => ({ code: system.code, building: system.building }) },
    { method: 'POST', pattern: /^\/api\/system\/logins$/, handle: () => system.refreshLogins({ asked: true }) },
    { method: 'POST', pattern: /^\/api\/system\/restart$/, handle: () => { system.restart(); return { ok: true }; } },
    { method: 'POST', pattern: /^\/api\/system\/stop$/, handle: () => { setTimeout(system.close, 200); return { ok: true }; } },
    { method: 'POST', pattern: /^\/api\/system\/update$/, handle: async () => { await system.updater.check(); return system.updater.view(); } },
    { method: 'POST', pattern: /^\/api\/system\/update\/seen$/, handle: () => { system.updater.seen(); return { ok: true }; } },
  ];
}
