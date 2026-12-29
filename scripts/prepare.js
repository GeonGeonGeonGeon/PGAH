// 지금 코드에 맞게 의존성과 화면을 준비한다. 끝낸 것은 node_modules 와 web/dist 안에 무엇으로 만들었는지 적어 두고, 그 뒤로 바뀐 것이 없으면 건너뛴다.
// 표시가 결과물 안에 있어서 지우거나 업데이트가 앞의 것으로 되돌리면 표시도 함께 따라간다.
//   node scripts/prepare.js            바뀐 것만 준비한다(트레이의 재시작)
//   node scripts/prepare.js --build    화면은 바뀌지 않았어도 빌드한다(빌드 후 재시작)
//   node scripts/prepare.js --page     의존성은 그대로 두고 화면만 빌드한다(npm run build)
//   node scripts/prepare.js --mark    다른 곳에서 준비한 것을 끝났다고 적기만 한다(scripts/update.js)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { base, data, sleep } from './launch.js';

const MARK = '.prepared';
const NOT_PAGE = ['web/dist', 'web/mockups'];
const TOUCH_MS = 2000;
const STALE_MS = 15_000;
const DETAIL = 2000;

// 파일 이름과 내용을 모아 만든 값. git 이 줄바꿈만 바꾼 것은 바뀐 것으로 보지 않는다
function fingerprint(root, places) {
  const hash = crypto.createHash('sha256');
  const add = (name) => {
    const stat = fs.statSync(path.join(root, name), { throwIfNoEntry: false });
    if (!stat || NOT_PAGE.includes(name)) return;
    if (stat.isDirectory()) for (const child of fs.readdirSync(path.join(root, name)).sort()) add(`${name}/${child}`);
    else hash.update(`${name}\0${fs.readFileSync(path.join(root, name), 'latin1').replaceAll('\r\n', '\n')}\0`);
  };
  places.forEach(add);
  return hash.digest('hex');
}
// 서버가 켜질 때 읽는 것. 켜져 있는 서버가 앞 코드인지 가린다(server/api/system.js 와 start.js)
export const serverCode = (root = base) => fingerprint(root, ['server', 'prompts', 'config', 'package.json', 'scripts/changelog.js']);

const readMark = (root, place) => { try { return fs.readFileSync(path.join(root, place, MARK), 'utf8'); } catch { return ''; } };
// 허브의 버전 번호만 오른 것은 의존성이 바뀐 것이 아니다
function wantedLibraries(root) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8').replaceAll('\r\n', '\n');
    const lock = JSON.parse(text);
    delete lock.version;
    delete lock.packages?.['']?.version;
    text = JSON.stringify(lock);
  } catch { /* 없거나 깨졌으면 글자 그대로 견주고, 까닭은 npm 이 알려 준다 */ }
  return crypto.createHash('sha256').update(text).digest('hex');
}
// 화면은 코드뿐 아니라 설치된 의존성으로도 달라진다
const wantedPage = (root) => `${fingerprint(root, ['web', 'server/shared'])} ${readMark(root, 'node_modules')}`;

export const pending = (root = base) => ({
  libraries: readMark(root, 'node_modules') !== wantedLibraries(root),
  page: readMark(root, 'web/dist') !== wantedPage(root) || !fs.existsSync(path.join(root, 'web', 'dist', 'index.html')),
});
export function markPrepared(root = base) {
  fs.writeFileSync(path.join(root, 'node_modules', MARK), wantedLibraries(root));
  fs.writeFileSync(path.join(root, 'web', 'dist', MARK), wantedPage(root));
}

// 두 번 눌러 겹쳐 돌면 서로의 파일을 지운다. 살아 있는 동안 시각을 바꾸고, 멈춘 것은 치운다
async function alone(work, say) {
  const lock = path.join(data, 'prepare.lock');
  fs.mkdirSync(data, { recursive: true });
  for (let told = false; ;) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const at = fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
    if (at && Date.now() - at > STALE_MS) { fs.rmSync(lock, { force: true }); continue; }
    if (!told) say('다른 창에서 준비하고 있어 끝나기를 기다립니다');
    told = true;
    await sleep(300);
  }
  const touch = setInterval(() => { try { fs.utimesSync(lock, new Date(), new Date()); } catch { /* 다음 차례에 */ } }, TOUCH_MS);
  try { return await work(); } finally { clearInterval(touch); fs.rmSync(lock, { force: true }); }
}

// 결론부터 적는다. 트레이 알림은 앞부분만 보인다
const run = (args, { show, what, failed }) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, args, { cwd: base, windowsHide: true, stdio: show ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) { stream?.setEncoding('utf8'); stream?.on('data', (chunk) => { output += chunk; }); }
  child.on('error', reject);
  child.on('close', (code) => { if (code === 0) resolve(); else reject(new Error([failed, output.trim().slice(-DETAIL), `${what} 가 종료 코드 ${code} 로 끝났습니다`].filter(Boolean).join('\n'))); });
});

// 빌드된 화면의 내용. 실패한 빌드가 앞의 화면을 건드렸는지 가린다
const built = () => { const dir = path.join(base, 'web', 'dist'); return fs.existsSync(dir) ? fingerprint(dir, fs.readdirSync(dir).sort()) : ''; };

async function buildPage(show) {
  const mark = path.join(base, 'web', 'dist', MARK);
  const last = readMark(base, 'web/dist');
  fs.rmSync(mark, { force: true });
  const old = built();
  const want = wantedPage(base);
  const failed = '화면을 만들지 못했습니다';
  try {
    await run([path.join(base, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', 'web', '--logLevel', 'warn'], { show, what: '빌드', failed });
    if (!fs.existsSync(path.join(base, 'web', 'dist', 'index.html'))) throw new Error(`${failed}. 빌드한 화면이 없습니다`);
  } catch (error) {
    // 앞의 화면이 그대로 남았으면 표시도 되살린다. 못 고친 코드를 되돌리면 다시 빌드할 것이 없다
    try { if (last && built() === old) fs.writeFileSync(mark, last); } catch { /* 표시가 없으면 다음에 다시 빌드한다 */ }
    throw error;
  }
  // 빌드하는 동안 코드가 바뀌었으면 어느 것이 들어갔는지 알 수 없어 적지 않는다
  let now = '';
  try { now = wantedPage(base); } catch { /* 지금 바뀌는 중이다 */ }
  if (now === want) fs.writeFileSync(mark, want);
}

// 표시는 시작할 때 지우고 끝난 뒤에만 적는다. 그래서 도중에 꺼지면 다음에 켤 때 다시 한다
export function prepare({ force = false, build = force, libraries = true, show = false, say = console.log } = {}) {
  return alone(async () => {
    if (libraries && (force || pending().libraries)) {
      say('의존성을 설치합니다. 몇 분 걸릴 수 있습니다');
      fs.rmSync(path.join(base, 'node_modules', MARK), { force: true });
      const want = wantedLibraries(base);
      await run([process.env.HUB_NPM ?? path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'ci', '--ignore-scripts', '--include=dev', '--no-audit', '--no-fund'], { show, what: '의존성 설치', failed: '의존성을 설치하지 못했습니다. 인터넷 연결을 확인하고 다시 실행해 주세요' });
      fs.writeFileSync(path.join(base, 'node_modules', MARK), want);
    }
    if (build || pending().page) {
      say('화면을 만듭니다');
      await buildPage(show);
    }
  }, say);
}

if (import.meta.main) {
  try {
    if (process.argv.includes('--mark')) markPrepared();
    else if (process.argv.includes('--page')) await prepare({ build: true, libraries: false, show: true });
    else await prepare({ build: process.argv.includes('--build') });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
