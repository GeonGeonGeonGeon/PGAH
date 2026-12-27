// 업데이트 시험 도구. 지금 코드로 임시 저장소를 만들고, 한글과 공백이 든 폴더에 clone 해 setup.bat 과 start.bat 으로 켠다.
// npm 은 대역을 쓴다: node_modules 에 화면을 흉내 내는 vite 하나만 둔다.
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { sleep, until } from './lab.js';

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NPM = `import fs from 'node:fs';
if (process.argv[2] !== 'ci' || !process.argv.includes('--ignore-scripts')) process.exit(9);
if (fs.existsSync('npm-fail')) { console.error('npm error 받지 못함'); process.exit(1); }
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
fs.rmSync('node_modules', { recursive: true, force: true });
fs.mkdirSync('node_modules/vite/bin', { recursive: true });
fs.writeFileSync('node_modules/version', version);
while (fs.existsSync('npm-hang')) await new Promise((resolve) => setTimeout(resolve, 100));
fs.writeFileSync('node_modules/vite/bin/vite.js', \`import fs from 'node:fs';
if (fs.existsSync('web/build-fail')) { console.error('화면을 만들지 못함'); process.exit(1); }
fs.rmSync('web/dist', { recursive: true, force: true });
fs.mkdirSync('web/dist');
fs.writeFileSync('web/dist/index.html', '<title>화면 \${version}</title>');\`);
fs.writeFileSync('node_modules/vite/package.json', '{"type":"module"}');
`;

export async function makeInstall(t, { port, script, env: extra = {} }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '허브 시험 '));
  const [origin, work, install, project] = ['베이스.git', '만드는 곳', '설치 폴더', '예제 저장소'].map((name) => path.join(root, name));
  const git = (cwd, ...args) => {
    const result = spawnSync('git', ['-c', 'user.name=시험', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });
    if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const files = spawnSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-co', '--exclude-standard'], { cwd: SOURCE, encoding: 'utf8' }).stdout.split('\n').filter((name) => name && fs.existsSync(path.join(SOURCE, name)));
  for (const name of files) { fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true }); fs.copyFileSync(path.join(SOURCE, name), path.join(work, name)); }
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'cart.js'), 'export const cartTotal = () => 0;\n');
  git(project, 'init', '-q');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'remote', 'add', 'origin', origin);
  fs.writeFileSync(path.join(root, 'npm.mjs'), NPM);
  fs.writeFileSync(path.join(root, 'script.mjs'), script);

  const env = { ...process.env, HUB_PORT: String(port), HUB_NPM: path.join(root, 'npm.mjs'), HUB_NO_BROWSER: '1', HUB_UPDATE: '1', HUB_FAKE: path.join(install, 'test', 'fake-cli.js'), HUB_FAKE_SCRIPT: path.join(root, 'script.mjs'), ...extra };
  const data = path.join(install, 'data');
  const it = {
    root, install, data, project, url: `http://127.0.0.1:${port}`,
    git: (...args) => git(install, ...args),
    read: (name) => fs.readFileSync(path.join(install, name), 'utf8'),
    // 새 버전을 만들어 올린다. change 는 만드는 곳의 파일을 고친다
    publish(version, notes, change = () => {}) {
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
      git(work, 'tag', `v${version}`);
      git(work, 'push', '-q', '--atomic', 'origin', 'main', `v${version}`);
    },
    clone: () => git(root, '-c', 'core.autocrlf=true', 'clone', '-q', origin, install),
    // 탐색기에서 두 번 누른 것처럼 cmd 로 실행한다. 다른 폴더에서 불러도 돌아야 한다
    bat: (name) => new Promise((resolve) => {
      execFile('cmd.exe', ['/d', '/s', '/c', `""${path.join(install, name)}""`], { cwd: root, env, windowsHide: true, windowsVerbatimArguments: true, encoding: 'utf8', timeout: 90_000 }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, text: stdout + stderr })).stdin.end();
    }),
    async health() { try { return await (await fetch(`${it.url}/health`)).json(); } catch { return null; } },
    async api(route, body) {
      const response = await fetch(it.url + route, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-hub-key': fs.readFileSync(path.join(data, 'ui-key'), 'utf8') }, body: body && JSON.stringify(body) });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error);
      return value;
    },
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
  t.after(async () => {
    const now = await it.health();
    if (now) { process.kill(now.pid); await sleep(500); }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  return it;
}
