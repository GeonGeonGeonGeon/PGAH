// 설치된 Claude 나 Codex 의 버전이 바뀌면 일을 맡기기 전에 한 번 짧게 점검한다. 허브가 쓰는 실행 인자와 훅과 설정을 새 버전도 그대로 받는지만 보고, 모델은 부르지 않는다.
// 확실한 문제일 때만 그 AI 의 새 실행을 세운다. 답이 없거나 늦으면 점검 전처럼 시작하게 둔다. 두 AI 의 점검은 서로 기다리지 않는다.
// 도구 이름은 두 CLI 모두 모델을 부르기 전에는 알려 주지 않아 여기서 보지 못한다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { claudeFile, claudeInstall, claudeUpgrade, codexInstall, codexScript } from './installed.js';
import { replaceFile } from '../shared/replace.js';

const STEP_MS = 20_000; // CLI 한 번의 답을 기다리는 시간
const HOLD_MS = 60_000; // 점검이 이보다 늦으면 기다리지 않고 시작한다. 늦게라도 문제가 나오면 그다음 실행부터 세운다
const AGAIN_MS = 10 * 60_000; // 답을 받지 못했으면 이만큼 뒤에 일을 세우지 않고 다시 점검한다
const TRIES = 3;
const NOBODY = '00000000-0000-4000-8000-000000000000'; // 없는 대화. 이어 가는 인자를 받는지만 본다

// 실행할 때처럼 다른 AI 의 환경변수를 물려받지 않는다(relay.js)
const cleanEnv = (extra) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDE|ANTHROPIC|CODEX|MCP_)/i.test(key))), ...extra });

// CLI 를 한 번 돌린다. 시간 안에 끝나지 않으면 code 가 null 이다. done 을 주면 입력을 열어 두고, 참이 되면 끝나기를 기다리지 않는다(answered)
function run(command, args, { cwd, env = {}, input = '', done = null }) {
  return new Promise((resolve) => {
    let [out, err] = ['', ''];
    const child = spawn(command, args, { cwd, env: cleanEnv(env), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (code, answered = false) => { clearTimeout(timer); child.stdin.destroy(); child.kill(); resolve({ code, out, err, answered }); };
    const timer = setTimeout(() => finish(null), STEP_MS);
    child.stdout.setEncoding('utf8').on('data', (chunk) => { out += chunk; if (done?.(out)) finish(null, true); });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { err += chunk; });
    child.stdin.on('error', () => {});
    child.on('error', () => finish(null));
    child.on('close', (code) => finish(code));
    if (done) child.stdin.write(input); else child.stdin.end(input);
  });
}

const jsonLines = (text) => text.split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
const unsure = (what, { code, err }) => new Error(`${what}: ${code === null ? '답 없음' : `종료 코드 ${code}`} ${err.trim().slice(-300)}`);
const found = (why, clue) => ({ why, clue: clue.replace(/\s+/g, ' ').trim().slice(0, 200) });
const OPTION = '허브가 쓰는 실행 방법을 알아듣지 못함';
const GUARD = '위험한 명령을 막는 허브의 검사가 걸리지 않음';

function filesFor(ctx, built) {
  for (const [name, text] of Object.entries(built.files)) fs.writeFileSync(ctx.file(name), text);
}

// ── Claude ── 실행할 때와 같은 인자와 설정으로 켜서 설정만 묻는다. 사용자의 말을 보내지 않으면 모델은 불리지 않지만 시작 훅은 돈다
const ASKING = ['--input-format', 'stream-json', '--no-session-persistence']; // 점검만 쓰는 인자
const badOption = ({ code, err }) => {
  const line = code ? /^error: (?:unknown option|option .* (?:is invalid|argument missing)).*$/m.exec(err)?.[0] : null;
  return line && !ASKING.some((name) => line.includes(name)) ? found(OPTION, line) : null;
};

export async function probeClaude(adapter, ctx) {
  const built = adapter.start({ ...ctx, readOnly: false });
  const settings = JSON.parse(built.files['settings.json']);
  // 도구 앞뒤의 훅은 모델이 도구를 써야 돈다. 같은 명령을 시작할 때도 걸어, 이 버전에서 허브의 훅이 정말 불리는지 본다
  const [entry] = settings.hooks.PreToolUse;
  const asked = { ...settings, hooks: { ...settings.hooks, SessionStart: [{ hooks: entry.hooks }] } };
  filesFor(ctx, { files: { ...built.files, 'settings.json': JSON.stringify(asked), 'guard.json': '{"readOnly":true}' } });
  const ready = ctx.file('hook-ready');
  fs.rmSync(ready, { force: true });
  const env = { ...built.env, HUB_RUN_DIR: path.dirname(ready) };
  const input = ['initialize', 'get_settings'].map((subtype) => `${JSON.stringify({ type: 'control_request', request_id: subtype, request: { subtype } })}\n`).join('');
  const resumed = adapter.resume({ ...ctx, readOnly: true }, NOBODY);
  const [first, second] = await Promise.all([
    run(built.command, [...built.args, ...ASKING], { cwd: ctx.cwd, env, input }),
    run(resumed.command, resumed.args, { cwd: ctx.cwd, env: resumed.env }), // 없는 대화라 곧바로 끝난다
  ]);
  const wrong = badOption(first) ?? badOption(second);
  if (wrong) return wrong;
  const answers = new Map(jsonLines(first.out).filter((line) => line?.type === 'control_response').map(({ response }) => [response?.request_id, response]));
  if (first.code !== 0 || answers.get('initialize')?.subtype !== 'success') throw unsure('Claude 점검', first);
  // 모르는 훅은 오류 없이 버려진다. 버리고 남은 설정을 허브가 적은 것과 견준다
  const kept = answers.get('get_settings')?.response?.effective;
  const same = (a, b) => a.type === b.type && a.command === b.command && a.onFailure === b.onFailure;
  const lost = kept && Object.entries(settings.hooks).filter(([event, list]) => !list.every(({ matcher, hooks }) => (kept.hooks?.[event] ?? []).some((item) => item.matcher === matcher && hooks.every((hook) => item.hooks?.some((other) => same(hook, other)))))).map(([event]) => event);
  if (lost?.length) return found(GUARD, `받지 않은 훅: ${lost.join(', ')}`);
  if (!fs.existsSync(ready)) return found(GUARD, '시작 훅이 불리지 않음');
  return null;
}

// ── Codex ── 훅 4개는 시작할 때와 같은 길(trustHooks)로 묻는다. 4개를 다 알아보지 못하면 거기서 trouble 을 단 오류가 난다
export async function probeCodex(adapter, ctx) {
  let built;
  try { built = await adapter.start({ ...ctx, readOnly: false }); } catch (error) { if (error.trouble) return found(GUARD, error.trouble); throw error; }
  const resumed = await adapter.resume({ ...ctx, readOnly: true }, NOBODY);
  // --help 를 붙이면 앞의 인자를 모두 읽어 본 뒤 도움말만 찍고 끝난다
  const helps = [built, resumed].map(({ command, args }) => run(command, [...args, '--help'], { cwd: ctx.cwd }));
  // 모르는 설정은 오류 없이 버려진다. --strict-config 는 그 이름을 댄다. 사용자의 설정에 걸리지 않게 빈 폴더를 설정 폴더로 쓴다
  const values = built.args.flatMap((item, index) => (item === '-c' ? ['-c', built.args[index + 1]] : []));
  const home = ctx.file('home');
  fs.mkdirSync(home, { recursive: true });
  const hello = `${JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'local-agent-hub', title: 'local-agent-hub', version: '1' } } })}\n`;
  const strict = run(built.command, [built.args[0], ...values, 'app-server', '--strict-config'], { cwd: ctx.cwd, env: { CODEX_HOME: home }, input: hello, done: (out) => jsonLines(out).some((line) => line?.id === 1) });
  const [config, ...said] = await Promise.all([strict, ...helps]);
  for (const { code, err } of said) {
    const line = code ? /^error: .*$/m.exec(err)?.[0] : null;
    if (line) return found(OPTION, line);
  }
  const field = config.code ? /unknown configuration field .*?for -c|unknown variant [^\n]*(\n\s*in [^\n]*)?/.exec(config.err)?.[0] : null;
  if (field) return found('허브가 거는 안전 설정을 알아듣지 못함', field);
  const silent = said.find(({ code }) => code !== 0);
  if (silent) throw unsure('Codex 점검', silent);
  // --strict-config 가 없는 버전이면 설정 이름은 보지 못한다. 훅과 인자는 위에서 보았다
  if (!config.answered && !/--strict-config/.test(config.err)) throw unsure('Codex 설정 점검', config);
  return null;
}

// ── 버전 ── 파일이 바뀌었는지는 실행할 때마다 보아도 될 만큼 가볍게 보고, 바뀌었을 때만 버전을 읽는다
const stampOf = (file) => { try { const real = fs.realpathSync(file); const { mtimeMs, size } = fs.statSync(real); return `${real}|${mtimeMs}|${size}`; } catch { return null; } };
const codexPackage = () => path.join(path.dirname(codexScript()), '..', 'package.json');

const CLIS = {
  claude: {
    name: 'Claude', probe: probeClaude, model: 'haiku',
    stamp: () => stampOf(claudeFile()),
    version: async (cwd) => /^\d+\.\d+\.\d+\S*/m.exec((await run(claudeFile(), ['--version'], { cwd })).out)?.[0] ?? null,
    fix: (good) => (good ? claudeInstall(good) : claudeUpgrade()),
  },
  codex: {
    name: 'Codex', probe: probeCodex, model: 'gpt-6-luna',
    stamp: () => { try { return stampOf(codexPackage()); } catch { return null; } },
    version: async () => JSON.parse(fs.readFileSync(codexPackage(), 'utf8')).version ?? null,
    fix: (good) => codexInstall(good ?? 'latest'),
  },
};

export class Precheck {
  #now = new Map(); // 제공자 → { stamp, state: checking | ok | bad | unsure, trouble, tries, at }

  // context 는 { hook, bridge }: 실행이 쓰는 것과 같은 사본의 파일. clis 는 시험이 답을 지어낼 때만 준다
  constructor({ dataDir, adapters, context, clis = CLIS, holdMs = HOLD_MS, againMs = AGAIN_MS }) {
    Object.assign(this, { dataDir, adapters, context, clis, holdMs, againMs, file: path.join(dataDir, 'cli-check.json') });
  }

  // 점검을 통과한 마지막 버전: { claude: { version, stamp }, … }
  #passed() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')) ?? {}; } catch { return {}; } }
  #pass(provider, version, stamp) {
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ ...this.#passed(), [provider]: { version, stamp } }));
    replaceFile(`${this.file}.tmp`, this.file);
  }

  // 이 AI 의 새 실행을 지금 시작하면 안 되면 { hold }, 아니면 null. 처음 보는 버전이면 점검을 시작한다. 답은 기다리지 않는다
  hold(provider) {
    const cli = this.clis[provider];
    const stamp = cli?.stamp();
    if (!stamp) return null; // 설치되지 않았으면 점검할 것이 없다. 실행이 그 까닭을 알린다
    let now = this.#now.get(provider);
    if (now?.stamp !== stamp) {
      const known = this.#passed()[provider]?.stamp === stamp;
      now = { stamp, state: known ? 'ok' : 'checking', trouble: null, tries: 0, at: 0 };
      this.#now.set(provider, now);
      if (!known) this.#start(provider, now);
    } else if (now.state === 'unsure' && !now.busy && now.tries < TRIES && Date.now() - now.at >= this.againMs) this.#start(provider, now);
    return now.state === 'checking' ? { hold: `cli-check:${provider}` } : now.state === 'bad' ? { hold: `cli-bad:${provider}` } : null;
  }

  // 새 실행을 세운 문제 { name, version, why, clue, good, fix }. good 은 앞서 점검을 통과한 버전이다
  trouble(provider) { const now = this.#now.get(provider); return now?.state === 'bad' ? now.trouble : null; }

  #start(provider, now) {
    Object.assign(now, { busy: true, tries: now.tries + 1 });
    const late = setTimeout(() => { if (now.state === 'checking') now.state = 'unsure'; }, this.holdMs);
    late.unref();
    now.work = this.#check(provider, now.stamp).then((trouble) => { Object.assign(now, { state: trouble ? 'bad' : 'ok', trouble }); }, (error) => {
      now.state = 'unsure';
      console.error(`${this.clis[provider].name} 버전 점검을 마치지 못해 점검 없이 시작함: ${error.message}`);
    }).finally(() => { clearTimeout(late); Object.assign(now, { busy: false, at: Date.now() }); });
  }

  // 문제가 없으면 null. 점검하지 못했으면 오류를 던진다
  async #check(provider, stamp) {
    const cli = this.clis[provider];
    const dir = path.join(this.dataDir, 'precheck', provider);
    const cwd = path.join(dir, 'empty');
    fs.mkdirSync(cwd, { recursive: true });
    const version = await cli.version(cwd);
    if (!version) throw new Error('버전을 읽지 못함');
    const good = this.#passed()[provider]?.version ?? null;
    if (version !== good) {
      const { hook, bridge } = this.context();
      const ctx = {
        cwd, system: '점검', prompt: '', model: cli.model, effort: 'low', attachments: dir, node: process.execPath, hook, file: (name) => path.join(dir, name), cache: path.join(this.dataDir, 'codex-hooks.json'),
        servers: provider === 'codex' ? { hub: { command: process.execPath, args: [bridge, dir] } } : {}, // Claude 는 적힌 서버를 바로 켜므로 비운다
      };
      const probe = () => cli.probe(this.adapters[provider], ctx);
      // 업데이트 도중이나 바쁜 PC 에서 한 번 어긋난 것을 문제로 보지 않게, 틀리면 한 번 더 본다
      const trouble = await probe() && await probe();
      if (trouble) return { name: cli.name, version, ...trouble, good, fix: cli.fix(good) };
    }
    this.#pass(provider, version, stamp);
    return null;
  }

  // 시험이 점검이 끝나기를 기다릴 때 쓴다
  settled(provider) { return this.#now.get(provider)?.work ?? Promise.resolve(); }
}
