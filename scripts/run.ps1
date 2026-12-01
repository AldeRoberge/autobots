# autobots launcher. Called by run.bat.
#   run.bat           stop any older autobots, start the runner and dashboard fresh, open the dashboard
#   run.bat keep      if autobots is already running, show its live status and open the dashboard instead of restarting it
#   run.bat check     checks and live status only; starts nothing
#   run.bat doctor    the full environment report (node src/cli.ts doctor)
param([ValidateSet('start', 'keep', 'check', 'doctor')][string]$Command = 'start')

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repoRoot
try { $Host.UI.RawUI.WindowTitle = 'autobots' } catch { }

# ---- look ----------------------------------------------------------------------------------
function Say-Line([string]$tag, [string]$color, [string]$text, [string]$detail = '') {
  Write-Host ('  ' + $tag + ' ') -ForegroundColor $color -NoNewline
  Write-Host $text -NoNewline
  if ($detail) { Write-Host ('  ' + $detail) -ForegroundColor DarkGray } else { Write-Host '' }
}
function Ok([string]$t, [string]$d = '')   { Say-Line '[ ok ]' Green $t $d }
function Warn([string]$t, [string]$d = '') { Say-Line '[warn]' Yellow $t $d }
function Bad([string]$t, [string]$d = '')  { Say-Line '[FAIL]' Red $t $d }
function Skip([string]$t, [string]$d = '') { Say-Line '[skip]' DarkGray $t $d }
function Step([string]$t) { Write-Host ''; Write-Host ('  > ' + $t) -ForegroundColor Cyan }
function Next([string]$t) { Write-Host '         next: ' -ForegroundColor Yellow -NoNewline; Write-Host $t }
function Stop-Run([string]$msg, [string]$next = '') {
  Write-Host ''
  Bad $msg
  if ($next) { Next $next }
  Write-Host ''
  exit 1
}

function Write-Banner {
  $art = @'
             _        _           _
  __ _ _   _| |_ ___ | |__   ___ | |_ ___
 / _` | | | | __/ _ \| '_ \ / _ \| __/ __|
| (_| | |_| | || (_) | |_) | (_) | |_\__ \
 \__,_|\__,_|\__\___/|_.__/ \___/ \__|___/
'@
  $colors = @('Cyan', 'Cyan', 'DarkCyan', 'DarkCyan', 'Blue')
  Write-Host ''
  $i = 0
  foreach ($line in ($art -split "`r?`n")) {
    if ($line.Trim() -eq '') { continue }
    Write-Host $line -ForegroundColor $colors[[Math]::Min($i, $colors.Count - 1)]
    $i++
  }
  Write-Host '  Turns tasks into verified, delivered code changes across your repos.' -ForegroundColor White
  Write-Host ('  ' + ('-' * 66)) -ForegroundColor DarkGray
}

function Show-Panel([string]$title, [string[]]$lines, [string]$color = 'Cyan') {
  $w = 0
  foreach ($l in $lines) { if ($l.Length -gt $w) { $w = $l.Length } }
  $w = [Math]::Max($w, $title.Length + 2)
  Write-Host ''
  Write-Host ('  .-- ' + $title + ' ' + ('-' * ($w - $title.Length)) + '.') -ForegroundColor $color
  foreach ($l in $lines) {
    Write-Host '  |  ' -ForegroundColor $color -NoNewline
    Write-Host $l.PadRight($w) -NoNewline
    Write-Host '  |' -ForegroundColor $color
  }
  Write-Host ("  '" + ('-' * ($w + 4)) + "'") -ForegroundColor $color
  Write-Host ''
}

# [#######-------]  a small bar, so a number reads at a glance
function Get-Bar([int]$value, [int]$max, [int]$width = 16) {
  if ($max -lt 1) { $max = 1 }
  $filled = [Math]::Min($width, [int][Math]::Round($width * $value / $max))
  return '[' + ('#' * $filled) + ('-' * ($width - $filled)) + ']'
}

# ---- config, token, port ---------------------------------------------------------------------
$cfg = $null
$cfgPath = Join-Path $repoRoot 'data\config.json'
if (Test-Path -LiteralPath $cfgPath -PathType Leaf) {
  try { $cfg = Get-Content -Raw -LiteralPath $cfgPath | ConvertFrom-Json } catch { $cfg = $null }
}
function Get-Cfg([string]$name, $default) {
  if ($null -ne $cfg -and $null -ne $cfg.PSObject.Properties[$name]) { return $cfg.$name }
  return $default
}
function Get-DotEnv([string]$name) {
  $file = Join-Path $repoRoot '.env'
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return '' }
  foreach ($line in [IO.File]::ReadAllLines($file)) {
    if ($line -match ('^\s*' + $name + '\s*=\s*(.*?)\s*$')) { return $Matches[1].Trim('"', "'") }
  }
  return ''
}

$port = [int](Get-Cfg 'port' 4790)
if ($port -lt 1 -or $port -gt 65535) { $port = 4790 }
$token = [string]$env:AUTOBOTS_TOKEN
if (-not $token) { $token = Get-DotEnv 'AUTOBOTS_TOKEN' }
if (-not $token) { $token = [string](Get-Cfg 'token' '') }
$slots = [int](Get-Cfg 'concurrency' 3)
$dashboard = "http://127.0.0.1:$port/"

function Test-Port([int]$p) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $async = $client.BeginConnect('127.0.0.1', $p, $null, $null)
    if (-not $async.AsyncWaitHandle.WaitOne(400)) { return $false }
    $client.EndConnect($async)
    return [bool]$client.Connected
  } catch { return $false } finally { $client.Close() }
}

# Returns the runner's summary, or $null with the reason in $script:liveError.
$script:liveError = ''
function Get-Live {
  $headers = @{ 'x-autobots' = '1' }
  if ($token) { $headers['Authorization'] = 'Bearer ' + $token }
  $script:liveError = 'no answer'
  foreach ($attempt in 1..2) {
    try {
      $reply = Invoke-RestMethod -Uri ($dashboard + 'api/summary') -Headers $headers -TimeoutSec 5
      if ($null -ne $reply) { $script:liveError = ''; return $reply }
      $script:liveError = 'empty reply'
    } catch { $script:liveError = $_.Exception.Message }
  }
  return $null
}

function Get-Advice($s) {
  if ($null -eq $s) { return 'Open the dashboard to see the work.' }
  $running = @($s.running).Count
  if ($s.paused) { return 'Paused. Resume it in the dashboard when you want work to continue.' }
  if ([int]$s.blocked -gt 0) { return "$($s.blocked) blocked task(s). Open the dashboard to see why and unblock them." }
  if ($running -gt 0) { return "Working on $running task(s). Nothing needed from you; watch it live in the dashboard." }
  if ([int]$s.queued -gt 0) { return "$($s.queued) queued, nothing running yet. If that lasts, run: run.bat doctor" }
  return 'Idle. Add work: node src\cli.ts add <repo> "task", or type one in the dashboard.'
}

function Get-StatusLines($s) {
  $busy = @($s.running).Count
  $lines = @(
    ('Slots      ' + (Get-Bar $busy $slots) + "  $busy of $slots busy"),
    ('Queued     ' + [int]$s.queued),
    ('Blocked    ' + [int]$s.blocked),
    ('Delivered  ' + [int]$s.delivered24h + ' in the last 24 hours')
  )
  foreach ($t in (@($s.running) | Select-Object -First 4)) {
    $title = [string]$t.title
    if ($title.Length -gt 56) { $title = $title.Substring(0, 53) + '...' }
    $lines += ('  > ' + $t.repo + '  ' + $title)
  }
  $lines += ''
  $lines += ('Next: ' + (Get-Advice $s))
  return , $lines
}

function Count-GitFolders {
  $count = 0; $ignored = 0
  foreach ($root in @(Get-Cfg 'roots' @())) {
    if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
    foreach ($dir in (Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue)) {
      if (-not (Test-Path -LiteralPath (Join-Path $dir.FullName '.git'))) { continue }
      $p = $null
      if ($null -ne $cfg -and $null -ne $cfg.repos) { $p = $cfg.repos.PSObject.Properties[$dir.Name] }
      if ($null -ne $p -and $p.Value.ignore -eq $true) { $ignored++ } else { $count++ }
    }
  }
  return @{ Count = $count; Ignored = $ignored }
}

# ---- start ----------------------------------------------------------------------------------
Write-Banner

Step 'Checking this machine'
$node = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $node) { Stop-Run 'Node.js was not found on PATH.' 'Install Node.js 22.18 or later, then run run.bat again.' }
$nodeVersion = ((& node --version) | Out-String).Trim()
$major = 0; $minor = 0
if ($nodeVersion -match '^v(\d+)\.(\d+)') { $major = [int]$Matches[1]; $minor = [int]$Matches[2] }
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 18)) {
  Stop-Run "Node $nodeVersion is too old for autobots." 'Install Node.js 22.18 or later, then run run.bat again.'
}
Ok 'Node.js' $nodeVersion

if ($null -eq (Get-Command git -ErrorAction SilentlyContinue)) { Stop-Run 'git was not found on PATH. autobots needs it to create worktrees.' 'Install Git for Windows, then run run.bat again.' }
Ok 'git' ((((& git --version) | Out-String).Trim()) -replace '^git version\s*', '')

foreach ($tool in @(@{ Name = 'claude'; Note = 'engine: runs tasks with Claude Code' }, @{ Name = 'codex'; Note = 'engine: runs tasks with Codex' }, @{ Name = 'agy'; Note = 'engine: runs tasks with Antigravity skipped until installed' }, @{ Name = 'gh'; Note = 'opens pull requests when a branch cannot be merged' })) {
  if ($null -ne (Get-Command $tool.Name -ErrorAction SilentlyContinue)) { Ok $tool.Name $tool.Note }
  else { Skip $tool.Name ('not installed; ' + $tool.Note) }
}

if ($null -eq $cfg) { Warn 'data\config.json not found or unreadable' 'autobots will create defaults on first start.' }
else { Ok 'config' ("port $port, $slots slots") }
if ($token) { Ok 'access token' 'set; the dashboard asks for it' } else { Skip 'access token' 'not set; the dashboard is local-only and needs none' }

$folders = Count-GitFolders
if ($folders.Count -gt 0) { Ok 'git folders' ("$($folders.Count) under your roots, $($folders.Ignored) marked ignored in config") }
else { Warn 'git folders' 'none found under your roots. Check "roots" in data\config.json.' }

if ($Command -eq 'doctor') {
  Step 'Environment report'
  & node src\cli.ts doctor
  exit $LASTEXITCODE
}

# Every running `node src/cli.ts up` (an autobots runner), plus whatever process owns the dashboard port.
# Engine and MCP helpers (`cli.ts mcp`) are not matched on purpose; they die with the runner that spawned them.
function Get-OldRunners {
  $found = @{}
  foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue)) {
    if ($p.CommandLine -match 'cli\.ts"?\s+up(\s|$)') { $found[[int]$p.ProcessId] = $p }
  }
  try {
    foreach ($c in @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop)) {
      $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue
      if ($null -ne $owner -and $owner.CommandLine -match 'cli\.ts') { $found[[int]$owner.ProcessId] = $owner }
    }
  } catch { }
  return @($found.Values)
}

# `run.bat start` replaces any running copy so you always get the code on disk. `run.bat keep` reuses a running copy instead.
if ($Command -eq 'start') {
  Step 'Stopping older autobots'
  $old = Get-OldRunners
  if ($old.Count -eq 0) { Ok 'no older copy is running' }
  foreach ($p in $old) {
    $started = ''
    try { $started = ([Management.ManagementDateTimeConverter]::ToDateTime($p.CreationDate)).ToString('MMM d HH:mm') } catch { }
    # /T also ends the engines it launched, so nothing is left running without its runner.
    & taskkill.exe /PID $p.ProcessId /T /F *> $null
    Ok "stopped autobots (pid $($p.ProcessId))" $(if ($started) { "started $started" } else { '' })
  }
  if ($old.Count -gt 0) {
    $clock0 = [Diagnostics.Stopwatch]::StartNew()
    while ((Test-Port $port) -and $clock0.Elapsed.TotalSeconds -lt 10) { Start-Sleep -Milliseconds 200 }
    if (Test-Port $port) { Stop-Run "Port $port is still busy after stopping the old copy." 'Something else may be using it. Set "port" in data\config.json to another number.' }
  }
}

Step 'Checking the port'
if (Test-Port $port) {
  $live = Get-Live
  if ($null -eq $live) {
    Stop-Run "Port $port is in use, but autobots did not answer its status page ($script:liveError)." 'If autobots is not running, set "port" in data\config.json to another number. Otherwise run run.bat again in a moment.'
  }
  Ok "autobots is already running on port $port"
  Show-Panel 'Live now' (Get-StatusLines $live) 'Green'
  if ($Command -ne 'check') {
    Start-Process $dashboard
    Write-Host "  Opened $dashboard" -ForegroundColor DarkGray
    Write-Host ''
  }
  exit 0
}
Ok "port $port is free"

if ($Command -eq 'check') {
  Show-Panel 'Ready' @(
    "autobots would start on $dashboard",
    'Run run.bat with no arguments to start it.'
  ) 'Green'
  exit 0
}

# The optional read-only copy on your own domain (docs/hosting.md): redeploy it when worker\ or ui\ changed since the
# last deploy. Off unless a site URL is set (AUTOBOTS_SITE_URL, or publish.url after a first deploy). Never blocks the
# start. Off with AUTOBOTS_SKIP_DEPLOY=1 (environment or .env).
. (Join-Path $PSScriptRoot 'lib\worker-fingerprint.ps1')
. (Join-Path $PSScriptRoot 'lib\site-url.ps1')
$siteUrl = Get-AutobotsSiteUrl $repoRoot
$skipDeploy = $env:AUTOBOTS_SKIP_DEPLOY
if (-not $skipDeploy) { $skipDeploy = Get-DotEnv 'AUTOBOTS_SKIP_DEPLOY' }
if (-not $siteUrl) { $skipDeploy = '1' }
Step 'Hosted dashboard (optional)'
$deployState = Join-Path $repoRoot 'data\worker-deploy.json'
$lastFp = ''
$deployProc = $null
if (Test-Path -LiteralPath $deployState) {
  try {
    $ds = [IO.File]::ReadAllText($deployState) | ConvertFrom-Json
    # An unfinished setup (no Google sign-in yet) is retried on every start.
    if ($ds.complete -ne $false) { $lastFp = [string]$ds.fingerprint }
  } catch { }
}
if (-not $siteUrl) { Skip 'deploy' 'off (set AUTOBOTS_SITE_URL to turn it on)' }
elseif ($skipDeploy -eq '1') { Skip 'deploy' 'AUTOBOTS_SKIP_DEPLOY=1' }
elseif ((Get-WorkerFingerprint $repoRoot) -eq $lastFp) { Ok 'up to date' }
else {
  # Runs beside the dashboard start instead of before it: the deploy takes a while and the local dashboard does not need it.
  Write-Host '         deploying in the background (worker or ui changed); the dashboard starts meanwhile...' -ForegroundColor DarkGray
  $deployLog = Join-Path ([IO.Path]::GetTempPath()) 'autobots-deploy.log'
  $deployErr = Join-Path ([IO.Path]::GetTempPath()) 'autobots-deploy.err.log'
  $deployProc = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'deploy-worker.ps1'), '-Auto') -NoNewWindow -PassThru -RedirectStandardOutput $deployLog -RedirectStandardError $deployErr
}

Step 'Starting autobots'
$proc = Start-Process -FilePath $node.Source -ArgumentList @('src\cli.ts', 'up') -NoNewWindow -PassThru
$frames = @('|', '/', '-', '\')
$clock = [Diagnostics.Stopwatch]::StartNew()
$i = 0
while (-not (Test-Port $port) -and -not $proc.HasExited -and $clock.Elapsed.TotalSeconds -lt 25) {
  Write-Host ("`r  " + $frames[$i % 4] + '  waiting for the dashboard  ' + ('{0:N1}s' -f $clock.Elapsed.TotalSeconds) + '   ') -ForegroundColor Cyan -NoNewline
  $i++
  Start-Sleep -Milliseconds 150
}
Write-Host ("`r" + (' ' * 70) + "`r") -NoNewline
if ($proc.HasExited) { Stop-Run "autobots stopped while starting (exit code $($proc.ExitCode))." 'Read the message above, fix it, then run run.bat again.' }

$live = Get-Live
$lines = @("Dashboard   $dashboard")
if ($null -ne $live) { $lines += (Get-StatusLines $live) }
else { $lines += "Live status is not available yet ($script:liveError). The dashboard keeps retrying." }
$lines += ''
$lines += 'Press Ctrl+C here to stop autobots.'
Show-Panel 'Running' $lines 'Green'
Start-Process $dashboard

# Collect the background deploy: show what it printed and how it ended.
if ($null -ne $deployProc) {
  if (-not $deployProc.HasExited) { Write-Host '  Waiting for the hosted deploy to finish...' -ForegroundColor DarkGray; $deployProc.WaitForExit() }
  foreach ($f in @($deployLog, $deployErr)) { if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f | ForEach-Object { Write-Host "         $_" -ForegroundColor DarkGray } } }
  if ($deployProc.ExitCode -eq 0) { Ok 'hosted dashboard deployed' $siteUrl }
  else { Warn 'hosted dashboard not deployed' 'autobots is running anyway; the reason is above' }
}

# Sign-in on the hosted page needs a Google client that only you can create. Offer the guided setup instead of a
# warning. No answer within 20 seconds means "not now", so an unattended start never waits.
$signinPending = $false
if ($skipDeploy -ne '1' -and (Test-Path -LiteralPath $deployState)) {
  try { $signinPending = (([IO.File]::ReadAllText($deployState) | ConvertFrom-Json).complete -eq $false) } catch { }
}
if ($signinPending -and [Environment]::UserInteractive -and $Host.Name -eq 'ConsoleHost') {
  Write-Host ''
  Write-Host "  Sign-in for $siteUrl is not set up yet, so the page cannot let you in." -ForegroundColor Yellow
  Write-Host '  Set it up now? It takes about 2 minutes in your browser. [Y/n] ' -NoNewline
  $answer = $null
  $clock1 = [Diagnostics.Stopwatch]::StartNew()
  while ($null -eq $answer -and $clock1.Elapsed.TotalSeconds -lt 20) {
    try { if ([Console]::KeyAvailable) { $answer = [Console]::ReadKey($true).KeyChar } } catch { $answer = 'n' }
    Start-Sleep -Milliseconds 100
  }
  Write-Host ''
  if ($null -eq $answer -or "$answer" -match '^[yY\r\n ]$') {
    if ($null -eq $answer) { Skip 'sign-in setup' 'no answer; run.bat asks again next time' }
    else {
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'deploy-worker.ps1') -Guide
      if ($LASTEXITCODE -eq 0) { Ok 'sign-in set up' "open $siteUrl" }
      else { Warn 'sign-in not set up' 'the reason is above' }
    }
  } else { Skip 'sign-in setup' 'run.bat asks again next time' }
}

$proc.WaitForExit()
Write-Host ''
Write-Host '  autobots stopped.' -ForegroundColor DarkGray
exit $proc.ExitCode
