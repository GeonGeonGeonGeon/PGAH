// 서버와 트레이 아이콘을 켜고 브라우저를 연다(start.bat). 코드가 바뀌었으면 켜기 전에 의존성과 화면을 준비한다(prepare.js).
// 이미 켜져 있으면 브라우저만 열되, git pull 로 받은 새 코드가 있으면 적용해 다시 켠다. 실행 중인 AI 는 중계가 붙들고 있어 끊기지 않는다.
// 트레이의 메뉴도 이것을 부른다: --no-tray 는 트레이를, --no-browser 는 브라우저를 띄우지 않는다. 트레이가 부르면 켜져 있는 서버는 그대로 둔다.
// 리눅스에서는 화면이 없어 둘 다 띄우지 않는다(scripts/linux/start.sh).
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { alive } from '../server/runner/processes.js';
import { backups } from '../server/store/backup.js';
import { LINUX, base, data, health, how, launch, refuseRoot, sleep, startLog, stopped, url } from './launch.js';
import { pending, prepare, serverCode } from './prepare.js';
import { openTray } from './tray.js';

const WAIT_MS = 30_000;
const DEAD_MS = 5000;
const has = (option) => process.argv.includes(option);
const there = (...names) => fs.existsSync(path.join(base, ...names));
if (!there('node_modules') && !there('web', 'dist', 'index.html') && !fs.existsSync(data)) {
  console.error(`아직 설치하지 않았습니다. ${how.setup} 을 먼저 실행해 주세요`);
  process.exit(1);
}
refuseRoot();
fs.rmSync(stopped, { force: true });
const ask = (file, args) => new Promise((resolve) => {
  execFile(file, args, { cwd: base, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => resolve({ ok: !error, text: (error ? stderr || `${error.message.trim()} (종료 코드 ${error.code ?? error.signal})` : stdout).trim() }));
});
async function script(name, ...args) {
  const { ok, text } = await ask(process.execPath, [path.join(base, 'scripts', name), ...args]);
  if (!ok) throw new Error(text);
}
// 켜져 있는 서버가 읽은 코드. 이것을 모르는 앞 버전이면 빈 것이 온다
async function running() {
  try {
    const key = fs.readFileSync(path.join(data, 'ui-key'), 'utf8').trim();
    return await (await fetch(`${url}/api/system/code`, { headers: { 'x-hub-key': key }, signal: AbortSignal.timeout(5000) })).json();
  } catch { return {}; }
}
// 손으로 고치는 중인 코드는 다 고쳤는지 알 수 없어 켜져 있는 허브에 저절로 넣지 않는다
async function edited() {
  const { ok, text } = await ask('git', ['status', '--porcelain', '--', 'server', 'web', 'prompts', 'config', 'package.json', 'package-lock.json', ':!web/mockups']);
  return ok && text !== '';
}

// 서버가 켜지지 않아도 트레이에서 기록을 보고 다시 켤 수 있게 먼저 띄운다
const tray = has('--no-tray') ? false : openTray();
async function stop(text) { console.error(text); await tray; process.exit(1); }

let now = await health();
let old = null; // 새 코드로 바꾸려고 끈 서버
let held = false;
if (!now?.ok) {
  try { await prepare(); } catch (error) { await stop(`${error.message}\n허브를 켜지 않았습니다. 고친 뒤 다시 켜면 이어서 준비합니다`); }
  now = await health(); // 준비하는 동안 다른 창이 켰을 수 있다
} else if (!has('--no-tray')) {
  const { code, building } = await running();
  const stale = code !== serverCode();
  const { libraries, page } = pending();
  const changed = !building && (stale || libraries || page);
  held = changed && await edited();
  if (changed && !held) {
    console.log('새 코드가 있어 켜져 있는 허브에 적용합니다. 실행 중인 일은 끊기지 않습니다');
    try {
      if (stale) await script('check.js');
      await prepare();
      if (stale) await script('stop.js', '--again');
    } catch (error) { await stop(`새 코드를 적용하지 못했습니다. 허브는 앞의 코드로 계속 켜져 있습니다(${url})\n${error.message}`); }
    if (stale) {
      old = now.pid;
      for (const end = Date.now() + WAIT_MS; alive(old) && Date.now() < end;) await sleep(100);
      now = null;
    }
  }
}
if (!now?.ok) {
  const from = fs.statSync(startLog, { throwIfNoEntry: false })?.size ?? 0;
  const up = () => now?.ok && now.pid !== old;
  const db = path.join(data, 'hub.db');
  const before = backups(db);
  let end = Date.now() + WAIT_MS;
  // 오류로 끝났으면 오래 기다리지 않는다. 두 번 눌러 함께 켠 다른 서버가 켜지는 중일 수 있어 조금은 더 본다
  launch().once('exit', (code) => { if (code) end = Math.min(end, Date.now() + DEAD_MS); });
  for (; !up() && Date.now() < end; now = await health()) await sleep(200);
  if (!up()) {
    const said = fs.readFileSync(startLog).subarray(from).toString('utf8');
    // 허브가 알고 멈춘 것이면 그 말만, 아니면 기록의 끝을 보인다
    const why = /^Error: (.*[가-힣][^]*?)\n\s+at /m.exec(said)?.[1] ?? said.slice(-2000);
    // 구조는 바꿨는데 그 뒤에 켜지지 않은 것
    const kept = backups(db).findLast((folder) => !before.includes(folder) && !why.includes(folder));
    await stop(`허브가 켜지지 않았습니다. 기록: ${startLog}\n${why}${kept ? `\n자료 구조를 바꾸기 전 백업: ${kept}` : ''}`);
  }
}
if (!LINUX && !has('--no-browser') && !process.env.HUB_NO_BROWSER) spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref();
console.log(`허브 v${now.version} · ${url}\n끄려면 ${await tray ? '트레이 아이콘의 메뉴를 쓰거나 ' : ''}${how.stop} 을 실행하세요`);
if (held) {
  console.log('\n켜져 있는 허브는 앞의 코드로 돌고 있습니다. 이 폴더에 고치는 중인 코드가 있어 저절로 바꾸지 않았습니다.\n지금 코드로 바꾸려면 화면에서 Alt+B(빌드 후 재시작)를 누르세요. 실행 중인 일은 끊기지 않습니다');
  process.exitCode = 2; // start.bat 이 창을 바로 닫지 않고 이 글을 보여 주게 한다
}
