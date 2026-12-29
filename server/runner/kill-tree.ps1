param([int]$Root, [string]$Mark, [string]$Swept)
# ASCII only: Windows PowerShell 5.1 reads a file without BOM as ANSI. Why this exists is written in processes.js.
# -Root: ends the tree under that process. -Mark: ends what is left of a run whose CLI is already gone (HUB_RUN_DIR is the mark).
# -Swept: ids that taskkill ended before this look, separated by commas.
# Prints 'ok' only when all of it is gone, 'left' when something found could not be ended, 'tree' when the tree is gone but there was no mark to look for. Anything else means it could not look.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class Tree {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Entry {
    public uint size, usage, pid; public IntPtr heap; public uint module, threads, parent; public int priority; public uint flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name;
  }
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr security, string name);
  [DllImport("kernel32")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32")] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32")] static extern bool ReadProcessMemory(IntPtr process, IntPtr from, byte[] to, IntPtr size, out IntPtr read);
  [DllImport("ntdll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, IntPtr[] info, int size, IntPtr returned);

  static readonly Dictionary<uint, DateTime> seen = new Dictionary<uint, DateTime>();
  static readonly List<Process> held = new List<Process>();
  static readonly List<IntPtr> jobs = new List<IntPtr>();
  static bool complete = true;

  static List<KeyValuePair<uint, uint>> Snapshot() {
    var list = new List<KeyValuePair<uint, uint>>();
    IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
    if (snapshot == new IntPtr(-1)) throw new Exception("snapshot");
    var entry = new Entry(); entry.size = (uint)Marshal.SizeOf(typeof(Entry));
    for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry)) list.Add(new KeyValuePair<uint, uint>(entry.pid, entry.parent));
    CloseHandle(snapshot);
    return list;
  }

  // One job per process: a single job cannot take processes that already sit in unrelated jobs.
  // Children born after this belong to the job by themselves. A reused parent id is told apart by start time.
  static void Hold(uint pid, DateTime since) {
    Process process = null; DateTime started;
    try { process = Process.GetProcessById((int)pid); IntPtr open = process.Handle; started = process.StartTime; }
    catch (ArgumentException) { seen[pid] = since; return; }
    catch (InvalidOperationException) { seen[pid] = since; return; }
    if (started >= since) Hold(process, started);
  }
  static void Hold(Process process, DateTime started) {
    seen[(uint)process.Id] = started; held.Add(process);
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (AssignProcessToJobObject(job, process.Handle)) jobs.Add(job);
    else { CloseHandle(job); if (!process.HasExited) complete = false; }
  }

  static long Pointer(IntPtr process, long at) {
    var bytes = new byte[8]; IntPtr read;
    return ReadProcessMemory(process, new IntPtr(at), bytes, new IntPtr(8), out read) ? BitConverter.ToInt64(bytes, 0) : 0;
  }
  // The environment a process was started with, from its PEB (64-bit offsets). Null while it cannot be read.
  static string Environment(IntPtr process) {
    var info = new IntPtr[6];
    if (NtQueryInformationProcess(process, 0, info, 6 * IntPtr.Size, IntPtr.Zero) != 0) return null;
    long parameters = Pointer(process, info[1].ToInt64() + 0x20);
    if (parameters == 0) return null;
    long at = Pointer(process, parameters + 0x80), size = Pointer(process, parameters + 0x3F0);
    if (at == 0 || size <= 0 || size > 1 << 24) return null;
    var bytes = new byte[size]; IntPtr read;
    return ReadProcessMemory(process, new IntPtr(at), bytes, new IntPtr(size), out read) ? "\0" + Encoding.Unicode.GetString(bytes) : null;
  }
  // The conhost.exe a process is attached to. The low bits are flags.
  static uint Console(IntPtr process) {
    var info = new IntPtr[1];
    return NtQueryInformationProcess(process, 49, info, IntPtr.Size, IntPtr.Zero) == 0 ? (uint)(info[0].ToInt64() & ~3L) : 0;
  }

  // taskkill ends the hidden console too. A script of Git Bash then has no mark and no parent, but it still names that dead console.
  // The id may have been given out again since: only another conhost.exe can be the console of a process that started after it.
  static bool LostConsole(Process process, uint console, HashSet<uint> swept, DateTime from) {
    try {
      if (!swept.Contains(console) || process.StartTime < from) return false;
      using (var now = Process.GetProcessById((int)console)) return now.ProcessName != "conhost" || process.StartTime < now.StartTime;
    }
    catch (ArgumentException) { return true; }
    catch { return false; }
  }

  static void HoldChildren() {
    for (int pass = 0, before = 0; pass < 50 && before != seen.Count; pass++) {
      before = seen.Count;
      foreach (var pair in Snapshot()) if (!seen.ContainsKey(pair.Key) && seen.ContainsKey(pair.Value)) Hold(pair.Key, seen[pair.Value]);
    }
  }
  static bool End() {
    foreach (var job in jobs) TerminateJobObject(job, 1);
    foreach (var process in held) if (!process.WaitForExit(3000)) complete = false;
    return complete;
  }

  public static bool Kill(uint root) { Hold(root, DateTime.MinValue); HoldChildren(); return End(); }

  // The mark a process was started with. Null when it has none or cannot be read.
  public static string MarkOf(uint pid) {
    if (IntPtr.Size != 8) return null;
    try {
      using (var process = Process.GetProcessById((int)pid)) {
        string text = Environment(process.Handle);
        int at = text == null ? -1 : text.IndexOf("\0HUB_RUN_DIR=", StringComparison.OrdinalIgnoreCase);
        if (at < 0) return null;
        at += 13;
        return text.Substring(at, text.IndexOf('\0', at) - at);
      }
    } catch { return null; }
  }

  // The tree alone misses what a script started: Git Bash leaves programs whose parent is already gone. The root still tells its mark, so read it first.
  // The caller may carry the same mark (a hub started by an AI). Then the mark would end the caller too.
  public static string KillRoot(uint root) {
    string mark = MarkOf(root);
    bool gone = Kill(root);
    if (mark == null || string.Equals(mark, System.Environment.GetEnvironmentVariable("HUB_RUN_DIR"), StringComparison.OrdinalIgnoreCase)) return gone ? "tree" : "left";
    // Even when the tree is slow to end: the consoles that lead to the scripts are known only here, and they are ended with it.
    return KillMarked(mark) ? "ok" : "left";
  }

  // The mark alone is not enough: Git Bash starts its own programs without it, and their parent is often gone.
  // Those still share the hidden console of the shell, and that conhost.exe carries the mark.
  // Ends what each pass finds right away: a script in a loop keeps starting programs, so looking until nothing new shows up would take very long.
  public static bool KillMarked(string mark) { return KillMarked(mark, ""); }
  public static bool KillMarked(string mark, string ended) {
    if (IntPtr.Size != 8) throw new Exception("64-bit only");
    var entries = new List<string>(); // the marks of several runs come separated by '|', which no path can contain
    DateTime from = DateTime.MaxValue; // a run did not start anything before its folder was made
    foreach (string one in mark.Split(new[] { '|' }, StringSplitOptions.RemoveEmptyEntries)) {
      entries.Add("\0HUB_RUN_DIR=" + one + "\0");
      if (System.IO.Directory.Exists(one) && System.IO.Directory.GetCreationTime(one) < from) from = System.IO.Directory.GetCreationTime(one);
    }
    if (from == DateTime.MaxValue) from = DateTime.MinValue; // no folder is left to tell the time by
    var others = new HashSet<uint>(); var swept = new HashSet<uint>();
    foreach (string id in ended.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries)) swept.Add(uint.Parse(id));
    for (int pass = 0; pass < 50; pass++) {
      int before = seen.Count; bool closed = false;
      foreach (var pair in Snapshot()) {
        if (seen.ContainsKey(pair.Key)) continue;
        if (seen.ContainsKey(pair.Value)) {
          try { Hold(pair.Key, seen[pair.Value]); } catch (System.ComponentModel.Win32Exception) { closed = true; continue; }
          if (seen.ContainsKey(pair.Key)) continue;
        }
        // Processes of the system and of other accounts cannot be opened. The id of a held one is not reused while its handle is open.
        Process process; IntPtr open;
        try { process = Process.GetProcessById((int)pair.Key); open = process.Handle; } catch { continue; }
        uint console = Console(open);
        bool mine = seen.ContainsKey(console) || LostConsole(process, console, swept, from);
        if (!mine && !others.Contains(pair.Key)) {
          string text = Environment(open);
          mine = text != null && entries.Exists(entry => text.IndexOf(entry, StringComparison.OrdinalIgnoreCase) >= 0);
          if (text != null && !mine) others.Add(pair.Key);
        }
        if (mine) Hold(process, process.StartTime); else process.Dispose();
      }
      foreach (var job in jobs) TerminateJobObject(job, 1);
      foreach (var process in held) try { if (!process.HasExited) process.Kill(); } catch { }
      if (seen.Count > before) continue;
      complete = !closed;
      return End();
    }
    return false;
  }
}
'@
if ($Mark) { if ([Tree]::KillMarked($Mark, $Swept)) { 'ok' } else { 'left' } }
else { [Tree]::KillRoot($Root) }
