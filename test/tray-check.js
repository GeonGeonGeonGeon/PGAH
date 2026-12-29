// 트레이를 진짜로 띄워 메뉴를 눌러 본다: node test/tray-check.js
// 화면에 아이콘과 메뉴가 잠깐 보이므로 npm test 에는 넣지 않는다. 임시 데이터 폴더와 다른 포트로 켜고, 끝나면 트레이와 서버를 끈다.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyHub } from './copy.js';
import { sleep, until } from './lab.js';
import { freePort, ownHealth } from './port.js';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), '허브 트레이 시험 '));
// 코드를 깨뜨려 보기도 하므로 베낀 것으로 켠다
const root = path.join(folder, '설치 폴더');
const hub = copyHub(root);
Object.assign(process.env, { HUB_DATA: path.join(folder, 'data'), HUB_PORT: String(await freePort()), HUB_NO_BROWSER: '1', HUB_FAKE: path.join(import.meta.dirname, 'fake-cli.js') });
delete process.env.HUB_NO_TRAY;
const { url, data } = await import(pathToFileURL(path.join(root, 'scripts', 'launch.js')));
const health = () => ownHealth(url, data);
const { trayId } = await import(pathToFileURL(path.join(root, 'scripts', 'tray.js')));

const powershell = (text) => new Promise((resolve, reject) => {
  const encoded = Buffer.from(`$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $ErrorActionPreference = 'Stop'\n${text}`, 'utf16le').toString('base64');
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }, (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(stdout.trim())));
});
const node = (name, ...args) => { const result = spawnSync(process.execPath, [path.join('scripts', name), ...args], { cwd: root, encoding: 'utf8', windowsHide: true }); assert.equal(result.status, 0, result.stderr); return result.stdout; };
const trays = async () => (await powershell(`(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" | Where-Object { $_.CommandLine -like '*tray.ps1*${trayId}*' }).ProcessId -join ','`)).split(',').filter(Boolean).map(Number);

// 아이콘을 누른 것과 같은 신호를 트레이의 숨은 창에 보내고, 뜬 메뉴를 화면 읽기 기능(MSAA)으로 읽고 누른다. 새 방식(UI Automation)은 PowerShell 이 띄운 WinForms 메뉴를 빈 창으로만 읽는다
const WINDOWS = `Add-Type -ReferencedAssemblies Accessibility @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using Accessibility;
public class Item { public string Name; public bool On; public IAccessible Source; public void Press() { Source.accDoDefaultAction(0); } }
public static class Win {
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr window, uint part, ref Guid kind, [MarshalAs(UnmanagedType.Interface)] out IAccessible found);
  // 역할 12 는 메뉴 항목, 상태의 1 은 쓸 수 없음
  public static List<Item> Items(IntPtr window) {
    var list = new List<Item>(); var kind = typeof(IAccessible).GUID; IAccessible menu;
    if (AccessibleObjectFromWindow(window, 0xFFFFFFFC, ref kind, out menu) != 0 || menu == null) return list;
    for (int i = 1; i <= menu.accChildCount; i++) {
      var child = menu.get_accChild(i) as IAccessible;
      if (child != null && Convert.ToInt32(child.get_accRole(0)) == 12) list.Add(new Item { Name = child.get_accName(0), On = (Convert.ToInt32(child.get_accState(0)) & 1) == 0, Source = child });
    }
    return list;
  }
  delegate bool Each(IntPtr window, IntPtr extra);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr extra);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
  public static List<IntPtr> Of(uint wanted) { var list = new List<IntPtr>(); EnumWindows((window, extra) => { uint pid; GetWindowThreadProcessId(window, out pid); if (pid == wanted) list.Add(window); return true; }, IntPtr.Zero); return list; }
}
'@
`;
const send = (pid, signal) => `foreach ($window in [Win]::Of(${pid})) { [void][Win]::PostMessage($window, 0x800, [IntPtr]::Zero, [IntPtr]${signal}) }\n`;
async function menu(pid, press = null) {
  const text = await powershell(`${WINDOWS}${send(pid, '0x205')}
$items = @()
for ($turn = 0; $turn -lt 50 -and -not $items.Count; $turn++) {
  Start-Sleep -Milliseconds 100
  foreach ($window in @([Win]::Of(${pid}) | Where-Object { [Win]::IsWindowVisible($_) })) {
    $items = @([Win]::Items($window))
    if ($items.Count) { $found = $window; break }
  }
}
if (-not $items.Count) { throw '메뉴가 뜨지 않음' }
foreach ($item in $items) { "$($item.On)|$($item.Name)" }
$target = $items | Where-Object { $_.Name -eq '${press ?? ''}' } | Select-Object -First 1
if ($target) { $target.Press() } else { [void][Win]::PostMessage($found, 0x100, [IntPtr]0x1B, [IntPtr]::Zero) }`);
  const items = text.split(/\r?\n/).map((line) => line.split('|'));
  if (press) assert.ok(items.some(([on, name]) => name === press && on === 'True'), `누를 수 없음: ${press}\n${text}`);
  return { head: items[0][1], all: items.slice(1).map(([, name]) => name), on: items.filter(([on]) => on === 'True').map(([, name]) => name) };
}
const visible = (pid) => powershell(`${WINDOWS}@([Win]::Of(${pid}) | Where-Object { [Win]::IsWindowVisible($_) }).Count`);
async function shows(pid, head) {
  let now = null;
  return until(async () => { now = await menu(pid); return head.test(now.head) ? now : null; }, `메뉴에 ${head}`, 12_000).catch((error) => { throw new Error(`${error.message}\n${JSON.stringify(now)}`); });
}
const say = (text) => console.log(`✓ ${text}`);

let failed = null;
try {
  node('start.js');
  const [pid] = await until(async () => { const list = await trays(); return list.length ? list : null; }, '트레이가 뜸');
  node('start.js'); node('start.js');
  await until(async () => (await trays()).length === 1, '나중에 뜬 것이 물러남', 15_000);
  await sleep(1500);
  assert.deepEqual(await trays(), [pid]);
  say('start.js 를 세 번 불러도 트레이는 하나다');
  assert.equal(await visible(pid), '0');
  say('트레이는 콘솔 창을 띄우지 않는다');

  const on = await shows(pid, /^허브 켜짐 · v/);
  assert.deepEqual(on.all, ['화면 열기', '켜기', '재시작', '끄기', '기록 폴더 열기', '트레이 닫기']);
  assert.deepEqual(on.on, ['화면 열기', '재시작', '끄기', '기록 폴더 열기', '트레이 닫기']);
  say(`켜져 있을 때의 메뉴: ${on.head}`);

  let before = (await health()).pid;
  await menu(pid, '재시작');
  await until(async () => { const now = await health(); return now?.ok && now.pid !== before; }, '재시작');
  await shows(pid, /켜짐/);
  say('재시작하면 새 서버가 켜진다');

  before = (await health()).pid;
  const fix = hub.edit('server/core/hub.js', (text) => `${text}\nconst 깨짐 = ;\n`);
  const trayLog = path.join(data, 'logs', 'tray.log');
  await menu(pid, '재시작');
  await until(() => fs.existsSync(trayLog) && /서버 코드에 문제가 있어[^]*hub\.js/.test(fs.readFileSync(trayLog, 'utf8')), '까닭을 알림');
  await shows(pid, /켜짐/);
  assert.equal((await health()).pid, before);
  fix();
  fs.rmSync(trayLog);
  say('서버 코드가 깨져 있으면 재시작이 앞 서버를 끄지 않고 까닭을 알린다');
  await menu(pid, '재시작');
  await until(async () => { const now = await health(); return now?.ok && now.pid !== before; }, '고친 뒤 재시작');
  await shows(pid, /켜짐/);
  say('고치고 다시 누르면 새 서버가 켜진다');

  await menu(pid, '끄기');
  await until(async () => !await health(), '끄기');
  const off = await shows(pid, /^허브 꺼짐$/);
  assert.deepEqual(off.on, ['화면 열기', '켜기', '기록 폴더 열기', '트레이 닫기']);
  assert.deepEqual(await trays(), [pid]);
  say('끄면 서버만 꺼지고 트레이는 남아 꺼짐으로 보인다');

  await menu(pid, '켜기');
  await until(async () => (await health())?.ok, '켜기');
  await shows(pid, /켜짐/);
  say('켜기를 누르면 서버가 켜진다');

  node('stop.js');
  await shows(pid, /^허브 꺼짐$/);
  await powershell(`${WINDOWS}${send(pid, '0x203')}`);
  await until(async () => (await health())?.ok, '두 번 눌러 켜기');
  await shows(pid, /켜짐/);
  say('stop.bat 으로 꺼도 알아채고, 두 번 누르면 켜고 화면을 연다(시험이라 브라우저는 막음)');

  const running = path.join(data, 'update', 'running.json');
  fs.mkdirSync(path.dirname(running), { recursive: true });
  fs.writeFileSync(running, '{}');
  const updating = await shows(pid, /업데이트하는 중/);
  assert.deepEqual(updating.on, ['기록 폴더 열기', '트레이 닫기']);
  fs.rmSync(running);
  await shows(pid, /켜짐/);
  say('업데이트하는 동안에는 켜고 끌 수 없고, 끝나면 상태를 다시 읽는다');

  await menu(pid, '기록 폴더 열기');
  const opened = "(New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.Document.Folder.Self.Path -eq $logs }";
  const logs = `$logs = '${path.join(data, 'logs')}'\n`;
  await until(async () => await powershell(`${logs}@(${opened}).Count`) !== '0', '기록 폴더 창', 20_000);
  await powershell(`${logs}${opened} | ForEach-Object { $_.Quit() }`);
  say('기록 폴더가 열린다');

  before = (await health()).pid;
  await menu(pid, '트레이 닫기');
  await until(async () => !(await trays()).length, '트레이 닫기', 10_000);
  assert.equal((await health()).pid, before);
  say('트레이를 닫아도 서버는 계속 돈다');
  assert.equal(fs.existsSync(path.join(data, 'logs', 'tray.log')), false, '트레이가 남긴 오류가 없다');
} catch (error) {
  failed = error;
  try { console.error(fs.readFileSync(path.join(data, 'logs', 'tray.log'), 'utf8')); } catch { /* 남긴 오류 없음 */ }
} finally {
  for (const pid of await trays()) process.kill(pid);
  if (await health()) node('stop.js');
  await sleep(500);
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  assert.deepEqual(await trays(), []);
}
if (failed) { console.error(failed); process.exitCode = 1; } else console.log('트레이와 시험용 서버를 모두 껐습니다');
