# 허브의 트레이 아이콘. scripts/tray.js 가 콘솔 없이 띄운다. 서버와 따로 살고, 상태는 /health 를 다시 물어 안다.
# PowerShell 5.1 은 BOM 없는 UTF-8 을 CP949 로 읽어 한글이 깨진다. 이 파일은 BOM 을 붙여 저장한다(test/tray.test.js 가 본다).
param([string]$Base, [string]$Data, [int]$Port, [string]$Node, [string]$Id, [switch]$Launch)

# node 가 띄운 것은 node 가 끝날 때 함께 끝난다. 콘솔 창 없이 나를 한 번 더 띄우고 물러나면 뒤의 것이 남는다
if ($Launch) {
  $info = New-Object Diagnostics.ProcessStartInfo ([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName), "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Base `"$Base`" -Data `"$Data`" -Port $Port -Node `"$Node`" -Id $Id"
  $info.UseShellExecute = $false; $info.CreateNoWindow = $true
  [void][Diagnostics.Process]::Start($info)
  exit
}

# 같은 데이터 폴더와 포트의 트레이는 하나만 뜬다
$created = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\pgah-tray-$Id", [ref]$created)
if (-not $created) { exit }

$logs = Join-Path $Data 'logs'
$running = Join-Path $Data 'update\running.json'
function Write-Log($text) {
  try { [void][IO.Directory]::CreateDirectory($logs); [IO.File]::AppendAllText((Join-Path $logs 'tray.log'), "$([DateTime]::UtcNow.ToString('o')) $text`r`n") } catch { }
}

try {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Net.Http
  [Windows.Forms.Application]::EnableVisualStyles()

  # ── 아이콘: 켜짐은 채운 초록, 일하는 중은 채운 노랑, 꺼짐은 빈 회색 동그라미 ──
  function New-Icon([Drawing.Color]$color, [bool]$filled) {
    $bitmap = New-Object Drawing.Bitmap 32, 32
    $canvas = [Drawing.Graphics]::FromImage($bitmap)
    $canvas.SmoothingMode = 'AntiAlias'
    $canvas.TextRenderingHint = 'AntiAliasGridFit'
    if ($filled) { $canvas.FillEllipse((New-Object Drawing.SolidBrush $color), 1, 1, 30, 30) }
    else { $canvas.DrawEllipse((New-Object Drawing.Pen $color, 3), 2, 2, 27, 27) }
    $ink = if ($filled) { [Drawing.Color]::White } else { $color }
    $middle = New-Object Drawing.StringFormat
    $middle.Alignment = 'Center'; $middle.LineAlignment = 'Center'
    $canvas.DrawString('H', (New-Object Drawing.Font 'Segoe UI', 18, 'Bold', 'Pixel'), (New-Object Drawing.SolidBrush $ink), (New-Object Drawing.RectangleF 0, 1, 32, 32), $middle)
    $canvas.Dispose()
    [Drawing.Icon]::FromHandle($bitmap.GetHicon())
  }
  $icons = @{
    on = New-Icon ([Drawing.Color]::FromArgb(46, 150, 80)) $true
    busy = New-Icon ([Drawing.Color]::FromArgb(200, 135, 20)) $true
    off = New-Icon ([Drawing.Color]::FromArgb(140, 140, 140)) $false
  }

  # ── 상태 ──
  $handler = New-Object Net.Http.HttpClientHandler
  $handler.UseProxy = $false
  $http = New-Object Net.Http.HttpClient $handler
  $http.Timeout = [TimeSpan]::FromSeconds(3)
  $script:server = $null; $script:misses = 0; $script:asking = $null; $script:askAt = [DateTime]::MinValue
  $script:job = $null; $script:shown = ''

  function Read-Health {
    if ($script:asking) {
      if (-not $script:asking.IsCompleted) { return }
      $now = $null
      if ($script:asking.Status -eq 'RanToCompletion') { try { $now = $script:asking.Result | ConvertFrom-Json } catch { } }
      $script:asking = $null
      $done = $script:job -and $script:job.Done
      # 바쁜 서버가 한 번 늦게 답했다고 꺼진 것으로 보지 않는다
      if ($now -and $now.ok) { $script:server = $now; $script:misses = 0 } else { $script:misses += 1; if ($done -or $script:misses -ge 2) { $script:server = $null } }
      if ($done) { $script:job = $null }
    }
    if ([DateTime]::Now -lt $script:askAt) { return }
    $script:askAt = [DateTime]::Now.AddSeconds(2)
    $script:asking = $http.GetStringAsync("http://127.0.0.1:$Port/health")
  }

  # 업데이트가 살아 있으면 running.json 의 시각이 2초마다 바뀐다(scripts/update.js)
  function Test-Updating { (Test-Path -LiteralPath $running) -and ([DateTime]::UtcNow - [IO.File]::GetLastWriteTimeUtc($running)).TotalSeconds -lt 15 }

  function Show-State {
    $kind, $text = if ($script:job -and $script:job.Label) { 'busy', $script:job.Label } elseif (Test-Updating) { 'busy', '업데이트하는 중' }
      elseif ($script:server) { 'on', "켜짐 · v$($script:server.version)" } else { 'off', '꺼짐' }
    if ($script:shown -eq "$kind $text") { return }
    $script:shown = "$kind $text"
    $tray.Icon = $icons[$kind]
    $tray.Text = "허브 $text"
    $menu.head.Text = "허브 $text"
    $menu.open.Enabled = $kind -ne 'busy'
    $menu.start.Enabled = $kind -eq 'off'
    $menu.restart.Enabled = $menu.stop.Enabled = $kind -eq 'on'
  }

  # ── 할 일 ── 켜기와 끄기는 start.js 와 stop.js 가 한다. 화면이 멈추지 않게 띄워 두고 타이머가 끝났는지 본다
  function Start-Step {
    $file = if (Test-Path -LiteralPath $Node) { $Node } else { 'node.exe' }
    $info = New-Object Diagnostics.ProcessStartInfo $file, $script:job.Steps.Dequeue()
    $info.WorkingDirectory = $Base
    $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $info.StandardErrorEncoding = [Text.Encoding]::UTF8
    $script:job.Process = [Diagnostics.Process]::Start($info)
    $script:job.Out = $script:job.Process.StandardOutput.ReadToEndAsync()
    $script:job.Problem = $script:job.Process.StandardError.ReadToEndAsync()
  }

  # 끝난 일은 상태를 새로 물어본 답이 온 다음에 지운다. 그사이 앞의 상태가 잠깐 보이지 않게 한다
  function Complete-Job([string]$problem) {
    $script:job.Done = $true
    $script:asking = $null
    $script:askAt = [DateTime]::MinValue
    if (-not $problem) { return }
    Write-Log $problem
    $tray.ShowBalloonTip(10000, '허브', $problem.Substring(0, [Math]::Min(200, $problem.Length)), 'Error')
  }

  function Invoke-Hub([string]$label, [string[]]$steps) {
    if ($script:job) { return }
    $script:job = @{ Label = $label; Steps = New-Object Collections.Queue (, $steps) }
    try { Start-Step } catch { Complete-Job "실행하지 못했습니다: $($_.Exception.Message)" }
    Show-State
  }

  function Watch-Job {
    if (-not $script:job -or $script:job.Done -or -not $script:job.Process.HasExited) { return }
    $code = $script:job.Process.ExitCode
    if ($code -ne 0) {
      $problem = if ($script:job.Problem.Wait(500)) { $script:job.Problem.Result.Trim() } else { '' }
      Complete-Job $(if ($problem) { $problem } else { "종료 코드 $code 로 끝났습니다" })
      return
    }
    if ($script:job.Steps.Count) { try { Start-Step } catch { Complete-Job "실행하지 못했습니다: $($_.Exception.Message)" } } else { Complete-Job '' }
  }

  # 끊긴 업데이트가 있으면 start.bat 처럼 먼저 되돌린다
  function Get-StartSteps([string]$start) {
    if (Test-Path -LiteralPath $running) { "`"$(Join-Path $Data 'update\update.mjs')`" `"$running`" recover" }
    $start
  }
  function Open-Hub { Invoke-Hub $(if ($script:server) { '' } else { '켜는 중' }) (Get-StartSteps 'scripts\start.js --no-tray') }

  # ── 메뉴 ──
  $tray = New-Object Windows.Forms.NotifyIcon
  $strip = New-Object Windows.Forms.ContextMenuStrip
  $menu = @{}
  function Add-Item([string]$key, [string]$text, [scriptblock]$work) {
    $item = New-Object Windows.Forms.ToolStripMenuItem $text
    if ($work) { $item.add_Click($work) }
    [void]$strip.Items.Add($item)
    $menu[$key] = $item
  }
  function Add-Line { [void]$strip.Items.Add((New-Object Windows.Forms.ToolStripSeparator)) }
  Add-Item head '허브' $null
  $menu.head.Enabled = $false
  Add-Line
  Add-Item open '화면 열기' { Open-Hub }
  $menu.open.Font = New-Object Drawing.Font $menu.open.Font, 'Bold'
  Add-Line
  Add-Item start '켜기' { Invoke-Hub '켜는 중' (Get-StartSteps 'scripts\start.js --no-tray --no-browser') }
  # 새 서버가 켜지지 않을 코드거나 의존성·화면을 준비하지 못하면 앞 서버를 끄지 않고 까닭을 알린다
  Add-Item restart '재시작' { Invoke-Hub '다시 켜는 중' @('scripts\check.js', 'scripts\prepare.js', 'scripts\stop.js', 'scripts\start.js --no-tray --no-browser') }
  Add-Item stop '끄기' { Invoke-Hub '끄는 중' @('scripts\stop.js') }
  Add-Line
  Add-Item logs '기록 폴더 열기' { [void][IO.Directory]::CreateDirectory($logs); [void][Diagnostics.Process]::Start('explorer.exe', "`"$logs`"") }
  Add-Line
  Add-Item close '트레이 닫기' { $timer.Stop(); $tray.Visible = $false; [Windows.Forms.Application]::Exit() }
  $tray.ContextMenuStrip = $strip
  $tray.add_MouseDoubleClick({ if ($_.Button -eq 'Left' -and $menu.open.Enabled) { Open-Hub } })

  $timer = New-Object Windows.Forms.Timer
  $timer.Interval = 500
  $timer.add_Tick({ try { Watch-Job; Read-Health; Show-State } catch { Write-Log $_ } })
  Show-State
  $tray.Visible = $true
  $timer.Start()
  [Windows.Forms.Application]::Run()
} catch { Write-Log "트레이를 띄우지 못함: $_ $($_.ScriptStackTrace)" } finally {
  if ($tray) { $tray.Dispose() }
  $mutex.ReleaseMutex()
}
