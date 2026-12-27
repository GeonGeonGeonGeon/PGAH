// 자동 업데이트의 서버 쪽(10장). 새 태그를 찾고, 도는 일이 없을 때 서버와 떨어진 스크립트(scripts/update.js)에 넘긴다.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { notesOf } from '../../scripts/changelog.js';

const DAY = 24 * 60 * 60_000;
const LOOK_MS = 60 * 60_000;
const WAIT_MS = 1000;
const STALE_MS = 15_000;

const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const parse = (tag) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)?.slice(1).map(Number) ?? null;
const newer = (a, b) => { const [x, y] = [parse(a), parse(b)]; for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

const launch = (dir, mode = []) => spawn(process.execPath, [path.join(dir, 'update.mjs'), path.join(dir, 'running.json'), ...mode], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true });

// 업데이트가 끝나지 않았는데 켠 서버는 물러난다. 끊긴 것이면 스크립트가 되돌리고 앞 버전을 켠다
export function unfinished(dataDir) {
  const dir = path.join(dataDir, 'update');
  if (!fs.existsSync(path.join(dir, 'running.json'))) return false;
  launch(dir, ['recover']).unref();
  return true;
}

// 업데이트 스크립트가 시험 삼아 켠 새 서버는 확인이 끝날 때까지 기다린다. 스크립트가 죽었으면 되돌리게 한다
export async function settled(file) {
  for (let asked = false; ;) {
    const at = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (!at) return;
    if (!asked && Date.now() - at > STALE_MS) { asked = true; launch(path.dirname(file), ['recover']).unref(); }
    await new Promise((resolve) => { setTimeout(resolve, 200); });
  }
}

export class Updater {
  #state = { state: 'latest', at: null }; #checking = null; #applying = false;

  constructor({ hub, live, base, dataDir, port, version, isBusy, close }) {
    Object.assign(this, { hub, live, base, port, version, isBusy, close, dataDir, dir: path.join(dataDir, 'update') });
    this.on = !process.env.HUB_FAKE || Boolean(process.env.HUB_UPDATE);
  }

  // 켤 때와 하루 한 번. PC 가 잠들었다 깨면 타이머가 밀리므로 한 시간마다 지난 시간을 본다
  start() {
    if (!this.on) return;
    this.check();
    setInterval(() => { if (Date.now() - (this.#state.at ?? 0) >= DAY) this.check(); }, LOOK_MS).unref();
    setInterval(() => { if (this.#state.state === 'waiting') this.#tryApply(); }, WAIT_MS).unref();
  }

  // 화면에 보일 것. news 는 아직 보여 주지 않은 결과다
  view() {
    const result = readJson(path.join(this.dir, 'result.json'));
    return { ...this.#state, on: this.on, last: result, news: Boolean(result && !result.seen), notes: notesOf(this.base, this.version) };
  }
  seen() { const file = path.join(this.dir, 'result.json'); const result = readJson(file); if (result) fs.writeFileSync(file, JSON.stringify({ ...result, seen: true })); }

  #set(patch) { this.#state = { at: this.#state.at, ...patch }; this.live.send('change', { issues: [0] }); }

  // 창을 띄워 묻지 않게 한다. 로그인이 필요하면 확인하지 못한 것으로 보인다
  #git(...args) {
    return new Promise((resolve, reject) => {
      execFile('git', ['-C', this.base, ...args], { windowsHide: true, encoding: 'utf8', timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }, (error, stdout, stderr) => (error ? reject(new Error((/^(fatal|error): .*/m.exec(stderr)?.[0] ?? error.message).slice(0, 300))) : resolve(stdout.trim())));
    });
  }

  check() {
    this.#checking ??= this.#look().catch((error) => this.#set({ state: 'unreachable', why: error.message, at: Date.now() })).finally(() => { this.#checking = null; });
    return this.#checking;
  }

  async #look() {
    if (this.#applying) return;
    const at = Date.now();
    if (!fs.existsSync(path.join(this.base, '.git'))) { this.#set({ state: 'unreachable', why: '설치 폴더가 git 으로 받은 것이 아닙니다', at }); return; }
    const tags = (await this.#git('ls-remote', '--tags', '--refs', 'origin', 'v*')).split('\n').map((line) => line.split('refs/tags/')[1]).filter((tag) => tag && parse(tag) && newer(tag, `v${this.version}`) > 0).sort(newer);
    const failed = readJson(path.join(this.dir, 'failed.json'), []);
    const tag = tags.filter((item) => !failed.includes(item)).at(-1);
    if (!tag) { this.#set(tags.length ? { state: 'failed', tag: tags.at(-1), at } : { state: 'latest', at }); return; }
    await this.#git('fetch', '--quiet', 'origin', `refs/tags/${tag}:refs/tags/${tag}`);
    const why = await this.#blocked(tag);
    this.#set(why ? { state: 'blocked', tag, why, at } : { state: 'waiting', tag, at });
  }

  // 손으로 고친 코드는 덮지 않는다. 그래서 허브를 개발하는 폴더는 자동으로 바뀌지 않는다
  async #blocked(tag) {
    const files = (await this.#git('-c', 'core.quotepath=off', 'status', '--porcelain')).split('\n').filter(Boolean).map((line) => line.trim().replace(/^\S+\s+/, ''));
    if (files.length) return `설치 폴더의 코드를 손으로 고쳤습니다: ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` 외 ${files.length - 3}개` : ''}`;
    return this.#git('merge-base', '--is-ancestor', 'HEAD', tag).then(() => null, () => '설치 폴더에 배포한 버전에 없는 커밋이 있습니다');
  }

  // 도는 일이 있으면 모두 끝날 때까지 미룬다
  async #tryApply() {
    if (this.#applying || this.#checking || this.isBusy()) return;
    this.#applying = true;
    this.hub.paused = true;
    const { tag } = this.#state;
    try {
      const why = await this.#blocked(tag);
      if (why) { this.#release({ state: 'blocked', tag, why }); return; }
      const sha = await this.#git('rev-parse', 'HEAD');
      fs.mkdirSync(this.dir, { recursive: true });
      fs.copyFileSync(path.join(this.base, 'scripts', 'update.js'), path.join(this.dir, 'update.mjs'));
      fs.writeFileSync(path.join(this.dir, 'running.json'), JSON.stringify({ base: this.base, data: this.dataDir, port: this.port, serverPid: process.pid, from: { version: this.version, sha }, to: { tag, version: tag.slice(1) } }));
      this.live.send('update', { tag });
      launch(this.dir).unref();
      setTimeout(this.close, 300);
    } catch (error) { this.#release({ state: 'unreachable', why: error.message }); }
  }
  #release(state) { this.#applying = false; this.hub.paused = false; this.#set(state); this.hub.tick(); }
}
