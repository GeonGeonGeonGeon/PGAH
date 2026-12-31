// 프로세스 살피기와 끝내기. 리눅스 쪽은 proc.js 에 있고, 여기 있는 나머지는 윈도우용이다.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { endMarked, endTree, isDead, processTable } from './proc.js';

const LINUX = process.platform !== 'win32';
const KILL_TREE = fileURLToPath(new URL('./kill-tree.ps1', import.meta.url));

const ANSWER_MS = 15_000; // 이만큼 답이 없으면 막힌 것으로 보고 다음 방법으로 넘어간다. 보통 1초쯤 걸린다

// 실패해도 그때까지의 출력을 쓴다. taskkill 은 하나만 못 끝내도 실패로 끝난다
// execFile 의 timeout 은 끝내라고 한 뒤 정말 끝나기를 기다린다. 끝내지지도 않는 프로세스 때문에 걸리지 않게 조금 뒤에는 그냥 넘어간다
const output = (file, args, ms = ANSWER_MS) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve({ ok: false, late: true, text: '' }), ms + 2000);
  execFile(file, args, { windowsHide: true, encoding: 'latin1', timeout: ms }, (error, stdout) => { clearTimeout(timer); resolve({ ok: !error, late: Boolean(error?.killed), text: stdout ?? '' }); });
});
const powershell = (script) => output('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);

// 리눅스에서는 끝난 프로세스도 부모가 거둘 때까지 번호가 남는다. 그런 것은 끝난 것으로 본다
export const alive = (pid) => { try { process.kill(pid, 0); return !LINUX || !isDead(processTable().one(pid)); } catch (error) { return error.code === 'EPERM'; } };

const JUST_BORN_MS = 1000;
const SWEEPS = 5;
// taskkill 로 끝낸 번호. taskkill 은 숨은 콘솔까지 끝내, 남은 스크립트를 찾을 실마리가 그 콘솔의 번호뿐일 때가 있다(endLeft). 명령줄에 실으므로 마지막 것만 쓴다
const swept = new Set();
const sweptIds = () => [...swept].slice(-1000).join(',');

// 방금 끝낸 프로세스들의 자식 가운데 살아 있는 것. 번호는 다시 쓰이므로 끝내기 시작한 무렵에 태어난 것만 내 것으로 본다
async function orphans(parents, since) {
  const { text } = await powershell(`Get-CimInstance -Query 'SELECT ProcessId, CreationDate FROM Win32_Process WHERE ${[...parents].map((pid) => `ParentProcessId = ${pid}`).join(' OR ')}' | ForEach-Object { "$($_.ProcessId) $(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds())" }`);
  return [...text.matchAll(/^(\d+) (\d+)/gm)].filter(([, pid, born]) => Number(born) >= since && !parents.has(Number(pid))).map(([, pid]) => Number(pid));
}

// 프로세스 트리를 모두 끝내고 돌아온다. taskkill 은 훑은 뒤에 태어난 자식을 놓치고, 중간 프로세스가 먼저 사라지면 그 자식은 다시 찾을 수도 없다.
// 그래서 살아 있을 때 트리를 작업 개체(job)로 묶어 한꺼번에 끝낸다. 묶은 뒤에 태어난 자식은 저절로 함께 묶인다.
// Git Bash 가 띄운 스크립트는 부모가 먼저 사라져 트리에 들지 않는다. root 가 물려준 HUB_RUN_DIR 로 마저 찾아 끝낸다.
// 그것까지 끝난 것을 확인했으면 true. false 면 스크립트가 남았을 수 있으니, 실행 폴더를 아는 쪽이 endLeft 로 확인한다
// dir 은 그 실행의 폴더다. 리눅스에서는 root 가 먼저 끝났어도 이것으로 남은 것을 찾고, 못 끝낸 것을 적어 두어 endLeft 가 이어 본다. table·trial 은 시험용이다
export async function killTree(root, { dir, table, ...trial } = {}) {
  if (LINUX) return endTree(Number(root), table, { mark: dir, ...trial });
  const ended = (text) => ['ok', 'tree'].includes(text);
  let text = (await output('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', KILL_TREE, '-Root', String(root)])).text.trim();
  // taskkill 은 스크립트를 찾을 실마리인 숨은 콘솔(conhost)까지 끝내므로 마지막에 쓴다
  if (!ended(text)) text = await runDirect('root', String(root)) ?? '';
  if (!ended(text)) await sweepTree(root);
  return text === 'ok';
}

// 회사 정책 따위로 위의 방법을 못 쓰는 PC 에서: taskkill 로 끝내고, 남은 자식이 없을 때까지 다시 찾는다
export async function sweepTree(root) {
  const since = Date.now() - JUST_BORN_MS;
  const gone = new Set();
  let targets = [Number(root)];
  for (let sweep = 0; targets.length && sweep < SWEEPS; sweep += 1) {
    for (const pid of targets) {
      gone.add(pid);
      // 줄마다 'PID <끝낸 것> … PID <그 부모>' 꼴이라(영어판·한글판 같음) 앞의 번호만 쓴다
      const { text } = await output('taskkill', ['/pid', String(pid), '/T', '/F']);
      for (const line of text.split('\n')) { const id = /PID (\d+)/.exec(line)?.[1]; if (id) gone.add(Number(id)); }
    }
    for (const pid of gone) { swept.delete(pid); swept.add(pid); }
    targets = await orphans(gone, since);
  }
}

const LEFT_MS = 30_000; // 넘어갈 다른 방법이 없어 더 기다린다. 바쁜 PC 에서는 10초를 넘기도 하고, 끊으면 처음부터 다시 살펴야 한다

// 중계가 갑자기 죽으면 CLI 는 함께 끝나도 CLI 가 셸로 돌리던 명령은 남는다(윈도우). 부모가 없어 번호로는 찾을 수 없으므로 물려받은 HUB_RUN_DIR(runDir)로 찾아 끝낸다.
// → 'clear'(남은 것이 없음), 'left'(찾았지만 못 끝냄), 'late'(답이 없음), 'failed'(이 PC 에서 살필 수 없음). 'clear' 가 아니면 명령이 남아 있을 수 있다.
// 답이 늦으면 'late' 만 알린다. again 은 다시 물은 것이라, 또 늦으면 PowerShell 없이 살핀다(endLeftDirect). 곧바로 실패하는 PC 에서는 기다릴 까닭이 없어 바로 그렇게 한다
// 이 서버도 같은 표시를 물려받았으면(그 실행의 AI 가 켠 허브) 다른 실행까지 끝낼 수 있으므로 살피지 않는다
// runDirs 는 실행 폴더 하나나 여럿. 여럿이면 한 번에 살핀다(윈도우의 표시 목록은 '|' 로 잇는다. 경로에는 쓸 수 없는 글자다)
// table·trial 은 리눅스인 척하는 시험용이다
export async function endLeft(runDirs, { again = false, table, ...trial } = {}) {
  const dirs = [runDirs].flat();
  if (LINUX) {
    const looks = [];
    for (const dir of dirs) looks.push(await endMarked(dir, table, trial));
    return ['left', 'failed'].find((look) => looks.includes(look)) ?? 'clear';
  }
  const others = dirs.filter((dir) => dir.toLowerCase() !== process.env.HUB_RUN_DIR?.toLowerCase());
  if (others.length < dirs.length) { if (others.length) await endLeft(others, { again }); return 'failed'; }
  const runDir = dirs.join('|');
  const { late, text } = await output('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', KILL_TREE, '-Mark', runDir, '-Swept', sweptIds()], LEFT_MS);
  const look = LOOK[text.trim()] ?? (late ? 'late' : 'failed');
  return look === 'failed' || (look === 'late' && again) ? await endLeftDirect(runDir) ?? look : look;
}
const LOOK = { ok: 'clear', left: 'left' };

// 남은 것이 없다고 확인될 때까지 되풀이한다. 보이는데 못 끝낸 것(left)은 끝날 때까지 기다린다.
// 살필 길이 없는 PC 에서는 영영 막히지 않게 runner.js 의 #gone 과 같은 만큼만 해 보고 넘어간다. 확인했으면 true
const LOOKS = 2;
export async function endAllLeft(runDirs, { waitMs = 5 * 60_000, over = () => false } = {}) {
  const from = Date.now();
  for (let look = null, looks = 0; !over();) {
    look = await endLeft(runDirs, { again: look === 'late' });
    looks = look === 'left' ? 0 : looks + 1;
    if (look === 'clear') return true;
    if (looks >= LOOKS && (look !== 'late' || Date.now() - from > waitMs)) return false;
    await new Promise((resolve) => { setTimeout(resolve, 1000); });
  }
  return false;
}

// 멈추라는 말(stop 파일)에 적힌, 함께 끝낼 실행 폴더들. 같은 배정의 앞 턴이 뒤에 띄워 둔 스크립트도 되돌린 파일을 다시 바꾼다. 앞 버전은 빈 파일을 남겼다
export function stopDirs(runDir) {
  try { return [runDir, ...JSON.parse(fs.readFileSync(path.join(runDir, 'stop'), 'utf8')).earlier]; } catch { return [runDir]; }
}

// kill-tree.ps1 안의 같은 코드를 윈도우에 든 .NET 컴파일러로 바로 빌드해 돌린다(1초쯤). 막 만든 exe 를 백신이 의심할 수 있어 PowerShell 을 못 쓸 때만 쓴다. 이것도 안 되면 null
const PROGRAM = 'public static class Program { public static int Main(string[] args) { System.Console.Write(args[0] == "root" ? Tree.KillRoot(uint.Parse(args[1])) : Tree.KillMarked(args[1], args[2]) ? "ok" : "left"); return 0; } }';
const endLeftDirect = async (runDir) => LOOK[await runDirect('mark', runDir, sweptIds())] ?? null;
async function runDirect(...args) {
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-end-'));
    const [source, program] = ['end.cs', 'end.exe'].map((name) => path.join(dir, name));
    fs.writeFileSync(source, `${/@'\r?\n([\s\S]*?)\r?\n'@/.exec(fs.readFileSync(KILL_TREE, 'utf8'))[1]}\n${PROGRAM}\n`);
    const compiler = path.join(process.env.windir ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    if (!(await output(compiler, ['/nologo', '/optimize+', `/out:${program}`, source])).ok) return null;
    return (await output(program, args, LEFT_MS)).text.trim() || null;
  } catch { return null; } finally {
    if (dir) await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => { /* 임시 폴더라 남아도 된다 */ });
  }
}

// 다른 프로세스가 이 파일을 열어 두고 있는지(윈도우). 혼자서만 여는 것(libuv 의 UV_FS_O_EXLOCK)이 막히면 그렇다
const EXCLUSIVE = 0x10000000;
const isHeld = (file) => { try { fs.closeSync(fs.openSync(file, fs.constants.O_RDONLY | EXCLUSIVE)); return false; } catch (error) { return error.code === 'EBUSY'; } };

// 번호가 다른 프로그램에 다시 쓰였는지 시작 시각으로 가린다. outFile 은 그 프로세스가 출력을 쓰는 파일
// PowerShell 이 답하지 않으면 그 파일을 아직 누가 쥐고 있는지로 가린다. 모른다고 '없다' 고 하면 살아 있는 채로 자리가 풀린다
export async function isSameProcess(pid, startedAt, outFile = null) {
  if (!pid || !alive(pid)) return false;
  if (LINUX) { const table = processTable(); const item = table.one(pid); return !isDead(item) && Math.abs(table.bornAt(item) - startedAt) < 10_000; }
  const { ok, text } = await powershell(`[DateTimeOffset]::new((Get-Process -Id ${Number(pid)}).StartTime).ToUnixTimeMilliseconds()`);
  if (ok) return Math.abs(Number(text.trim()) - startedAt) < 10_000;
  return outFile !== null && alive(pid) && isHeld(outFile);
}

// ── 명령이 일하는 중인지 재기 ── 헛돌기 판정(core/stall.js)이 결과를 오래 기다리는 명령에만 쓴다

// 한 줄에 하나씩 '번호 부모 콘솔 태어난시각 CPU(ms) 내보낸바이트 도구서버의것(0·1) HUB_RUN_DIR(base64)'. 열 수 없는 것(시스템, 다른 계정)은 빠진다.
// Git Bash 는 중간 프로세스를 없애 부모 번호가 끊기고 자기 프로그램에는 표시도 물려주지 않는다. 그래서 표시와 숨은 콘솔(conhost)로도 찾는다(kill-tree.ps1 과 같은 까닭)
const TABLE = `Add-Type -TypeDefinition '
using System; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text;
public static class Table {
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong reads, writes, others, read, written, other; }
  [DllImport("ntdll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, IntPtr[] info, int size, IntPtr returned);
  [DllImport("kernel32")] static extern bool ReadProcessMemory(IntPtr process, IntPtr from, byte[] to, IntPtr size, out IntPtr read);
  [DllImport("kernel32")] static extern bool GetProcessIoCounters(IntPtr process, out Io io);
  static long Pointer(IntPtr process, long at) { var bytes = new byte[8]; IntPtr read; return ReadProcessMemory(process, new IntPtr(at), bytes, new IntPtr(8), out read) ? BitConverter.ToInt64(bytes, 0) : 0; }
  static string[] Variables(IntPtr process, long peb) {
    long parameters = Pointer(process, peb + 0x20); if (parameters == 0) return new string[0];
    long at = Pointer(process, parameters + 0x80), size = Pointer(process, parameters + 0x3F0);
    if (at == 0 || size <= 0 || size > 1 << 24) return new string[0];
    var bytes = new byte[size]; IntPtr read;
    if (!ReadProcessMemory(process, new IntPtr(at), bytes, new IntPtr(size), out read)) return new string[0];
    return Encoding.Unicode.GetString(bytes).Split((char)0);
  }
  static string Value(string[] lines, string name) {
    foreach (var line in lines) if (line.StartsWith(name + "=", StringComparison.OrdinalIgnoreCase)) return line.Substring(name.Length + 1);
    return "";
  }
  public static string Read() {
    if (IntPtr.Size != 8) return "";
    var text = new StringBuilder();
    foreach (var item in Process.GetProcesses()) {
      try {
        IntPtr open = item.Handle; var basic = new IntPtr[6]; var console = new IntPtr[1]; Io io;
        if (NtQueryInformationProcess(open, 0, basic, 6 * IntPtr.Size, IntPtr.Zero) != 0 || !GetProcessIoCounters(open, out io)) continue;
        NtQueryInformationProcess(open, 49, console, IntPtr.Size, IntPtr.Zero);
        var lines = Variables(open, basic[1].ToInt64());
        text.AppendLine(string.Join(" ", new object[] { item.Id, basic[5].ToInt64(), console[0].ToInt64() & ~3L, new DateTimeOffset(item.StartTime).ToUnixTimeMilliseconds(), (long)item.TotalProcessorTime.TotalMilliseconds, io.written, Value(lines, "HUB_HELPER") == "" ? 0 : 1, Convert.ToBase64String(Encoding.UTF8.GetBytes(Value(lines, "HUB_RUN_DIR"))) }));
      } catch (Exception) { }
    }
    return text.ToString();
  }
}'; [Table]::Read()`;

// 도구 서버(MCP)와 그것이 띄운 상주 프로세스에 물려주는 환경변수(runner.js). AI 가 시킨 명령이 아니라서 남은 명령으로 알리지 않는다
export const HELPER = { HUB_HELPER: '1' };
const isHelper = (pid) => { try { return /(?:^|\0)HUB_HELPER=[^\0]/.test(fs.readFileSync(`/proc/${pid}/environ`, 'utf8')); } catch { return false; } };

// 지금 도는 프로세스 모두. 읽지 못했으면 빈 배열이다
export const readProcesses = async () => (await scan()).list;
// late 는 답이 늦어 읽지 못한 것이다. PC 가 바쁜 탓일 수 있어 다시 볼 만하다
export async function scan() {
  if (LINUX) {
    const table = processTable();
    const list = table.list().filter((item) => !isDead(item)).map((item) => {
      const mark = table.mark(item.pid);
      return { pid: item.pid, ppid: item.ppid, console: 0, born: table.bornAt(item), ...table.used(item.pid), helper: mark !== null && isHelper(item.pid), mark };
    });
    return { late: false, list };
  }
  const { late, text } = await powershell(TABLE);
  const list = [...text.matchAll(/^(\d+) (\d+) (\d+) (\d+) (\d+) (\d+) ([01]) ([\w+/=]*)\r?$/gm)].map(([, ...columns]) => {
    const [pid, ppid, host, born, cpu, out, helper] = columns.map(Number);
    return { pid, ppid, console: host, born, cpu, out, helper: helper === 1, mark: columns[7] ? unpack(columns[7]) : null };
  });
  return { late, list };
}
const unpack = (text) => Buffer.from(text, 'base64').toString('utf8');

const BORN_SLACK_MS = 2000; // 호출의 시각은 허브가 출력을 읽은 때라 프로세스가 먼저 태어나기도 한다
const flat = (dir) => dir.replace(/\\/g, '/').toLowerCase();

// isSeed 인 것과 거기서 나온 것(자식, 그 콘솔에 붙은 것)을 가리는 함수
function family(list, isSeed) {
  const byPid = new Map(list.map((item) => [item.pid, item]));
  const known = new Map();
  const mine = (item) => {
    if (!item) return false;
    if (known.has(item.pid)) return known.get(item.pid);
    known.set(item.pid, false);
    const parent = byPid.get(item.ppid);
    // 번호는 다시 쓰이므로 자식보다 늦게 태어난 것은 부모가 아니다
    const found = isSeed(item) || (parent?.born <= item.born && mine(parent)) || mine(byPid.get(item.console));
    known.set(item.pid, found);
    return found;
  };
  return mine;
}
const isFrom = (dir) => (item) => item.mark !== null && flat(item.mark) === flat(dir);

// 그 실행(root 는 CLI, dir 은 실행 폴더)에서 since 뒤에 태어난 프로세스. CLI 자신과 처음에 함께 뜬 MCP 서버는 먼저 태어나 저절로 빠진다
export function startedSince(list, { root, dir, since }) {
  const mine = family(list, (item) => item.pid === root || isFrom(dir)(item));
  return list.filter((item) => item.pid !== root && item.born >= since - BORN_SLACK_MS && mine(item));
}

// ── 일을 마친 뒤에도 도는 명령 ── 끄지 않고 이름만 알린다(runner.js 의 #lookLeft)

// 끝난 실행이 남긴 것. 도구 서버가 띄운 것은 뺀다
export function leftBehind(list, dir) {
  const [mine, helper] = [family(list, isFrom(dir)), family(list, (item) => item.helper)];
  return list.filter((item) => mine(item) && !helper(item));
}

const CONSOLE = /^(conhost|OpenConsole)$/i;
const trimExe = (name) => name.replace(/\.exe$/i, '');
const baseOf = (file) => file.split(/[\\/]/).at(-1);

// 윈도우의 명령줄을 프로그램이 받는 인자로 나눈다. 따옴표 앞의 역슬래시만 특별하다
export function argsOf(line) {
  const args = [];
  let [now, quoted] = [null, false];
  for (const [, slashes, mark, space, other] of line.matchAll(/(\\*)(?:(")|(\s)|([^\\"\s]|$))/g)) {
    if (slashes) now = (now ?? '') + (mark ? '\\'.repeat(slashes.length >> 1) : slashes);
    if (mark) { if (slashes.length % 2) now += '"'; else { now ??= ''; quoted = !quoted; } }
    else if (space && !quoted) { if (now !== null) args.push(now); now = null; }
    else if (space || other) now = (now ?? '') + (space ?? other);
  }
  if (now !== null) args.push(now);
  return args;
}

// 이 프로세스들의 이름과 인자. 그사이 끝난 것은 빠진다. 읽지 못했으면 null. 인자에는 비밀값이 들 수 있으니 적거나 보내지 말고 namesOf 로만 쓴다
export async function commandsOf(items) {
  const about = ({ pid, ppid, born }, name, args) => ({ pid, parent: ppid, born, name, args });
  if (LINUX) {
    return items.flatMap((item) => {
      const at = (name) => `/proc/${item.pid}/${name}`;
      try {
        const [first, ...rest] = fs.readFileSync(at('cmdline'), 'utf8').replace(/\0+$/, '').split('\0');
        // npm 은 제 명령줄을 'npm run dev' 한 덩어리로 바꿔 적는다
        const args = /^npm /.test(first) ? ['npm-cli.js', ...first.split(' ').slice(1)] : rest;
        return [about(item, baseOf(fs.readlinkSync(at('exe'))).replace(/ \(deleted\)$/, ''), args)];
      } catch { return []; }
    });
  }
  const { ok, text } = await powershell(`$ids = ${items.map((item) => item.pid).join(',')}; function Pack([string]$text) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)) }; Get-CimInstance Win32_Process | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { "$($_.ProcessId) $(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()) $(Pack $_.Name) $(Pack $_.CommandLine)" }`);
  if (!ok) return null;
  const byPid = new Map(items.map((item) => [item.pid, item]));
  return [...text.matchAll(/^(\d+) (\d+) ([\w+/=]+) ([\w+/=]*)\r?$/gm)].flatMap(([, pid, born, name, line]) => {
    const item = byPid.get(Number(pid));
    return !item || Math.abs(item.born - Number(born)) > 1000 || CONSOLE.test(trimExe(unpack(name))) ? [] : [about(item, trimExe(unpack(name)), argsOf(unpack(line)).slice(1))];
  });
}

// 인자 가운데 실행할 파일의 자리. takes 는 값을 따로 받는 옵션, stop 은 뒤가 파일이 아니라 코드인 옵션이다. 파일이 아니면 -1
function scriptAt(args, { ext, takes = /^$/, stop }) {
  for (let at = 0; at < args.length; at += 1) {
    if (stop.test(args[at])) return -1;
    if (takes.test(args[at])) at += 1;
    else if (!/^[-+]./.test(args[at])) return ext.test(args[at]) ? at : -1;
  }
  return -1;
}
const NODE = { ext: /\.[cm]?[jt]sx?$/i, stop: /^(-[ep]|-pe|--eval|--print)(=|$)/, takes: /^(-r|-C|--require|--import|--loader|--experimental-loader|--conditions|--env-file|--env-file-if-exists|--inspect-port|--title|--watch-path)$/ };
const PYTHON = { ext: /\.pyw?$/i, stop: /^-\w*[cm]/, takes: /^-[WX]$/ };
const SHELL = { ext: /\.(sh|bash|zsh)$/i, stop: /^-[a-z]*c[a-z]*$/, takes: /^([-+][oO]|--rcfile|--init-file)$/ };
const POWERSHELL = { ext: /\.ps1$/i, stop: /^[-/](c|com\w*|cwa|e|ec|en\w*)$/i, takes: /^[-/](ex\w*|ep|w|win\w*|v|ver\w*|inp\w*|of|out\w*|config\w*|wd|work\w*)$/i };

// 알림에 적을 이름. 인자에는 비밀번호나 토큰이 들 수 있어, 실행한 파일의 이름과 npm 스크립트·파이썬 모듈의 이름만 적고 나머지는 버린다
export function commandName({ name, args }) {
  const file = (rules) => { const at = scriptAt(args, rules); return at < 0 ? name : `${name} ${baseOf(args[at])}`; };
  if (/^node$/i.test(name)) {
    const at = scriptAt(args, NODE);
    if (at < 0) return name;
    if (baseOf(args[at]) === 'npx-cli.js') return 'npx';
    if (baseOf(args[at]) !== 'npm-cli.js') return file(NODE);
    const [verb, script = ''] = args.slice(at + 1);
    if (/^(start|test)$/.test(verb)) return `npm ${verb}`;
    return /^run(-script)?$/.test(verb) && /^\w[\w:.-]*$/.test(script) ? `npm run ${script}` : 'npm';
  }
  if (/^py(thon)?[\d.]*w?$/i.test(name)) return args[0] === '-m' && /^\w[\w.]*$/.test(args[1]) ? `${name} -m ${args[1]}` : file(PYTHON);
  if (/^(ba|z|da)?sh$/i.test(name)) return file(SHELL);
  // -File 이 없으면 파일이 아니라 명령일 수 있다
  if (/^(powershell|pwsh)$/i.test(name)) return args.some((item) => /^[-/]f(i|il|ile)?$/i.test(item)) ? file(POWERSHELL) : name;
  return name;
}

// 다른 명령을 띄우기만 하는 것. 제 이름보다 그 아래의 것이 무엇인지 알려 준다
const WRAPPER = /^((ba|z|da)?sh|cmd|powershell|pwsh|nohup|setsid|env|timeout|winpty)$/i;
// git 이 스스로 뒤에 띄워 두는 것
const isGitOwn = ({ name, args }) => /^git/i.test(name) && [name, ...args].some((item) => /^(git-)?(fsmonitor--daemon|credential-cache--daemon|maintenance|gc)$/.test(item));
const MAX_NAMES = 3;

// 남은 것들을 알림에 적을 말로. 한 명령이 띄운 것은 맨 위의 것만 적는다
export function namesOf(items) {
  const own = family(items.map((item) => ({ ...item, ppid: item.parent, console: 0 })), isGitOwn);
  const shown = items.filter((item) => !own(item));
  const byPid = new Map(shown.map((item) => [item.pid, item]));
  const parentOf = (item) => { const parent = byPid.get(item.parent); return parent && parent !== item && parent.born <= item.born ? parent : null; };
  const tell = (item) => {
    const below = WRAPPER.test(item.name) && commandName(item) === item.name ? shown.filter((other) => parentOf(other) === item) : [];
    return below.length ? below.flatMap(tell) : [`${commandName(item)}(번호 ${item.pid})`];
  };
  const names = shown.filter((item) => !parentOf(item)).flatMap(tell);
  return [...names.slice(0, MAX_NAMES), ...names.length > MAX_NAMES ? [`그 밖에 ${names.length - MAX_NAMES}개`] : []];
}

export const MEASURE_MS = 60_000;
export const STALE_WORK_MS = 3 * MEASURE_MS; // 이보다 오래전에 잰 것은 지금을 말해 주지 않는다(PC 가 잠들었거나 바빴다)
const CPU_MS = 100; // 가만히 있는 프로그램도 타이머로 조금은 쓴다. 한 번 재는 사이에 이만큼은 늘어야 일한 것으로 본다
const OUT_BYTES = 1024; // 살아 있다는 표시만 이따금 적는 것과 가린다. 모자라면 다음 번 것과 더한다

// 잰 것을 앞의 것과 견준다. activeAt 은 CPU 나 출력이, outputAt 은 출력이 마지막으로 는 때다.
// 찾은 프로세스가 없으면 한 번은 넘어가고(명령이 막 끝난 때일 수 있다) 잇따르면 재지 못하는 것이라 null 이다.
// items 가 null 이면 프로세스 표를 읽지 못한 것이다. PC 가 바쁜 탓일 수 있어 앞에 잰 것을 한동안 둔다
const LOST_MS = 10 * 60_000;
export function trackWork(before, items, { now, since }) {
  if (items === null && before?.seen) return now - before.at <= LOST_MS ? before : null;
  if (!items?.length) return before === undefined ? { missed: true } : before === null || before.missed ? null : { ...before, missed: true };
  const seen = new Map(items.map((item) => [item.pid, item]));
  if (!before?.seen) return { at: now, activeAt: now, outputAt: items.reduce((sum, item) => sum + item.out, 0) < OUT_BYTES ? since : now, pending: 0, seen };
  // PC 가 잠들었던 사이는 견줄 수 없다
  if (now - before.at > STALE_WORK_MS) return { at: now, activeAt: now, outputAt: now, pending: 0, seen };
  let [cpu, pending] = [0, before.pending];
  for (const item of items) {
    const last = before.seen.get(item.pid);
    const old = last && Math.abs(last.born - item.born) < 1000 ? last : null; // 번호는 다시 쓰인다
    cpu += Math.max(0, item.cpu - (old?.cpu ?? 0));
    pending += Math.max(0, item.out - (old?.out ?? 0));
  }
  const wrote = pending >= OUT_BYTES;
  return { at: now, activeAt: wrote || cpu >= CPU_MS ? now : before.activeAt, outputAt: wrote ? now : before.outputAt, pending: wrote ? 0 : pending, seen };
}
