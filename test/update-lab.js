// 업데이트 시험 도구. 지금 코드로 임시 저장소를 만들고, 한글과 공백이 든 폴더에 clone 해 setup.bat 과 start.bat 으로 켠다.
// 리눅스에는 bat 이 없어, bat 이 하는 일을 sh 로 그대로 한다(SH).
// npm 은 대역을 쓴다: node_modules 에 화면을 흉내 내는 vite 하나만 둔다.
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { clear, until } from './lab.js';
import { freePort, ownHealth } from './port.js';

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NPM = `import fs from 'node:fs';
if (process.argv[2] !== 'ci' || !process.argv.includes('--ignore-scripts')) process.exit(9);
if (fs.existsSync('npm-fail')) { console.error('npm error 받지 못함'); process.exit(1); }
fs.appendFileSync('../work.log', '설치\\n');
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
fs.rmSync('node_modules', { recursive: true, force: true });
fs.mkdirSync('node_modules/vite/bin', { recursive: true });
fs.writeFileSync('node_modules/version', version);
while (fs.existsSync('npm-hang')) await new Promise((resolve) => setTimeout(resolve, 100));
fs.writeFileSync('node_modules/vite/bin/vite.js', \`import fs from 'node:fs';
if (fs.existsSync('web/build-fail')) { console.error('화면을 만들지 못함'); process.exit(1); }
fs.rmSync('web/dist', { recursive: true, force: true });
fs.mkdirSync('web/dist');
fs.writeFileSync('web/dist/index.html', '<title>화면 \${version}</title>');
fs.appendFileSync('../work.log', '빌드\\\\n');\`);
fs.writeFileSync('node_modules/vite/package.json', '{"type":"module"}');
`;

const WIN = process.platform === 'win32';
// 리눅스에서 bat 대신 돌리는 것. bat 을 고치면 함께 고친다. echo 는 창을 닫지 않고 기다리는 것(pause)을 대신해, 시험이 같은 글로 가린다.
// scripts/linux/setup.sh 는 sudo 로 서비스를 등록하므로 시험에서 부르지 않는다
const SH = {
  'setup.bat': 'node scripts/setup.js',
  'start.bat': 'if [ -e data/update/running.json ]; then node data/update/update.mjs data/update/running.json recover; fi; node scripts/start.js || echo "Press any key"',
  'stop.bat': 'node scripts/stop.js || echo "Press any key"',
};
// 윈도우의 git 은 받을 때 줄바꿈을 바꾼다. 리눅스에서 그렇게 받으면 모든 파일이 고친 것으로 보인다
export const CLONE = [...(WIN ? ['-c', 'core.autocrlf=true'] : []), 'clone', '-q'];

// 허브가 켠 AI 가 시험을 돌리면 커밋을 막는 설정(GIT_CONFIG_*)이 물려 온다. 임시 저장소에서 도는 것에만 빼고 준다. 이 폴더를 보는 git 에는 그대로 둔다
const tempEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_CONFIG_/i.test(key)));

// 기다리는 가장 긴 시간. 넘으면 무엇이 멈췄는지 대며 실패한다. 시험 전체의 제한에 걸리면 어디서 멈췄는지 알 수 없다
// 시험 묶음 여럿이 함께 돌아 CPU 가 꽉 차면, 멈추지 않은 start.bat(새 코드를 받아 켜기)도 5초에서 70초까지 늘어난다
const LIMIT = { bat: 150_000, git: 60_000, api: 60_000 };

async function within(what, ms, work) {
  const stop = new AbortController();
  let timer;
  const late = new Promise((_resolve, reject) => { timer = setTimeout(() => { reject(new Error(`${what}: ${ms / 1000}초 안에 답하지 않음`)); stop.abort(); }, ms); });
  try { return await Promise.race([work(stop.signal), late]); } finally { clearTimeout(timer); }
}

// 살아 있는 프로세스 가운데 top 과 그 자손(ours), 그리고 명령줄에 mark 가 든 것. 멈춘 명령이 무엇을 기다리는지 보인다
async function family(top, mark) {
  const [file, args] = WIN
    ? ['powershell.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $($_.CommandLine)" }']]
    : ['ps', ['-eo', 'pid=,ppid=,args=']];
  const text = await new Promise((resolve) => { execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }, (_error, stdout) => resolve(stdout)); });
  const all = [...text.matchAll(/^\s*(\d+) +(\d+) (.*)$/gm)].map(([, pid, parent, line]) => ({ pid: Number(pid), parent: Number(parent), line: line.trim() }));
  const ours = new Set([top]);
  for (let size = 0; size !== ours.size;) { size = ours.size; for (const { pid, parent } of all) if (ours.has(parent)) ours.add(pid); }
  return all.filter(({ pid, line }) => ours.has(pid) || line.includes(mark)).map((item) => ({ ...item, ours: ours.has(item.pid) }));
}

// limit 은 이 도구의 시험만 준다
export async function makeInstall(t, { script, env: extra = {}, limit: given = {} }) {
  const limit = { ...LIMIT, ...given };
  const port = await freePort();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '허브 시험 '));
  const [origin, work, install, project] = ['베이스.git', '만드는 곳', '설치 폴더', '예제 저장소'].map((name) => path.join(root, name));
  const git = (cwd, ...args) => {
    const result = spawnSync('git', ['-c', 'user.name=시험', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, env: tempEnv, timeout: limit.git });
    if (result.error?.code === 'ETIMEDOUT') throw new Error(`git ${args.join(' ')}: ${limit.git / 1000}초 안에 끝나지 않음\n그때까지의 출력:\n${result.stdout}${result.stderr}`);
    if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const files = spawnSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-co', '--exclude-standard'], { cwd: SOURCE, encoding: 'utf8', timeout: limit.git }).stdout.split('\n').filter((name) => name && fs.existsSync(path.join(SOURCE, name)));
  for (const name of files) { fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true }); fs.copyFileSync(path.join(SOURCE, name), path.join(work, name)); }
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'cart.js'), 'export const cartTotal = () => 0;\n');
  git(project, 'init', '-q');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'remote', 'add', 'origin', origin);
  fs.writeFileSync(path.join(root, 'npm.mjs'), NPM);
  fs.writeFileSync(path.join(root, 'script.mjs'), script);

  const env = { ...tempEnv, HUB_PORT: String(port), HUB_NPM: path.join(root, 'npm.mjs'), HUB_NO_BROWSER: '1', HUB_NO_TRAY: '1', HUB_UPDATE: '1', HUB_FAKE: path.join(install, 'test', 'fake-cli.js'), HUB_FAKE_SCRIPT: path.join(root, 'script.mjs'), ...extra, ...(!WIN && extra.TEMP && { TMPDIR: extra.TEMP }) };
  const data = path.join(install, 'data');
  const it = {
    root, install, data, project, url: `http://127.0.0.1:${port}`,
    git: (...args) => git(install, ...args),
    read: (name) => fs.readFileSync(path.join(install, name), 'utf8'),
    // 지금까지 설치하고 빌드한 차례
    work: () => { try { return fs.readFileSync(path.join(root, 'work.log'), 'utf8').trim().split('\n'); } catch { return []; } },
    // 새 버전을 만들어 올린다. change 는 만드는 곳의 파일을 고친다. tag 가 false 면 커밋만 올린다
    publish(version, notes, change = () => {}, { tag = true } = {}) {
      const json = JSON.parse(fs.readFileSync(path.join(work, 'package.json'), 'utf8'));
      fs.writeFileSync(path.join(work, 'package.json'), `${JSON.stringify({ ...json, version }, null, 2)}\n`);
      fs.writeFileSync(path.join(work, 'CHANGELOG.md'), `# 바뀐 점\n\n## ${version}\n\n- ${notes}\n`);
      change({
        edit: (name, fn) => fs.writeFileSync(path.join(work, name), fn(fs.readFileSync(path.join(work, name), 'utf8'))),
        write: (name, text = '') => fs.writeFileSync(path.join(work, name), text),
        remove: (name) => fs.rmSync(path.join(work, name)),
      });
      git(work, 'add', '-A');
      git(work, 'commit', '-q', '-m', `v${version}`);
      if (tag) git(work, 'tag', `v${version}`);
      git(work, 'push', '-q', '--atomic', 'origin', 'main', ...(tag ? [`v${version}`] : []));
    },
    // from 을 주면 다른 PC 가 올린 저장소를 받는다
    clone: (from = origin) => git(root, ...CLONE, from, install),
    // 탐색기에서 두 번 누른 것처럼 cmd 로 실행한다. 다른 폴더에서 불러도 돌아야 한다.
    // 출력 통로가 닫혀야 끝난 것이다. 명령은 끝났는데 뒤에 남은 것이 통로를 쥐고 있어도 멈춘 것으로 본다
    async bat(name) {
      const [file, args, cwd] = WIN ? ['cmd.exe', ['/d', '/s', '/c', `""${path.join(install, name)}""`], root] : ['sh', ['-c', SH[name]], install];
      const from = Date.now();
      let [ended, left, timer] = [null, null, null];
      const { error, text } = await new Promise((resolve) => {
        const child = execFile(file, args, { cwd, env, windowsHide: true, windowsVerbatimArguments: WIN, encoding: 'utf8' }, (failed, stdout, stderr) => resolve({ error: failed, text: stdout + stderr }));
        child.once('exit', () => { ended = Date.now() - from; });
        timer = setTimeout(async () => {
          const was = ended; // 살피는 사이에 끝나도 멈춘 때의 모습을 적는다
          left = family(child.pid, path.basename(root)).then((list) => ({ was, list }));
          for (const { pid } of (await left).list.filter(({ ours }) => ours)) try { process.kill(pid, 'SIGKILL'); } catch { /* 그사이 끝남 */ }
          for (const stream of [child.stdout, child.stderr]) stream.destroy();
        }, limit.bat);
        child.stdin.end();
      });
      clearTimeout(timer);
      if (left) {
        const { was, list } = await left;
        const how = was === null ? '끝나지 않음' : `끝나지 않음(명령은 ${(was / 1000).toFixed(1)}초에 끝났지만 남은 것이 출력 통로를 쥐고 있음)`;
        throw new Error(`${name}: ${limit.bat / 1000}초 안에 ${how}\n그때까지의 출력:\n${text}\n그때 살아 있던 것:\n${list.map(({ pid, parent, line }) => `${pid}(부모 ${parent}) ${line}`).join('\n')}`);
      }
      return { code: error ? error.code ?? error.signal : 0, text };
    },
    // 이 설치 폴더에서 켠 서버의 답. bat 과 업데이트 스크립트가 켜므로 프로세스 번호로는 알 수 없다
    health: () => within('/health', limit.api, () => ownHealth(it.url, data)),
    // body 가 글자면 그대로(첨부), 아니면 JSON 으로 보낸다.
    // 연결은 매번 새로 연다. git 을 기다리느라 이 프로세스가 몇 초 막힌 사이 서버가 쉬는 연결을 닫으면(5초), 그것을 다시 쓴 요청이 끊긴다
    api: (route, body) => within(`${body ? 'POST' : 'GET'} ${route}`, limit.api, async (signal) => {
      const raw = typeof body === 'string';
      const response = await fetch(it.url + route, { signal, method: body ? 'POST' : 'GET', headers: { connection: 'close', ...(!raw && { 'content-type': 'application/json' }), 'x-hub-key': fs.readFileSync(path.join(data, 'ui-key'), 'utf8') }, body: raw ? body : body && JSON.stringify(body) });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error);
      return value;
    }),
    db: (sql) => { const db = new DatabaseSync(path.join(data, 'hub.db')); try { return db.prepare(sql).all(); } finally { db.close(); } },
    result: () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'update', 'result.json'), 'utf8')); } catch { return null; } },
    // 새 버전을 찾게 하고, 끝나서 서버가 다시 답할 때까지 기다린다
    async update(tag, status) {
      await it.api('/api/system/update', {});
      return it.settled(tag, status);
    },
    async settled(tag, status) {
      const result = await until(async () => { const now = it.result(); return now?.tag === tag && now.status === status ? now : null; }, `${tag} ${status}`, 60_000).catch((error) => { throw new Error(`${error.message}\n${it.read('data/logs/update.log')}`); });
      await until(async () => { try { return (await it.api('/api/state')).update.at; } catch { return null; } }, '다시 켜짐');
      return result;
    },
  };
  t.after(() => clear(root));
  return it;
}
