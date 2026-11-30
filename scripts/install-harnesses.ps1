<#
Installs the coding-agent harnesses on a Windows machine: Claude Code, Gemini CLI, Qwen Code, Codex CLI, Antigravity CLI (agy), opencode, Aider.
Standalone (needs no repo checkout or node_modules). Safe to re-run.

Detection: for each tool it looks on PATH, in the usual install folders, and runs it to prove it works, so a tool that
is installed but not on PATH is reported as such instead of being installed twice. After an install it runs the tool
again to confirm. One tool failing never stops the others.

  .\scripts\install-harnesses.ps1                  install what is missing
  .\scripts\install-harnesses.ps1 -Update          also upgrade what is installed
  .\scripts\install-harnesses.ps1 -Only aider,gemini
  .\scripts\install-harnesses.ps1 -Check           only report; installs nothing
  .\scripts\install-harnesses.ps1 -GuideOnly       skip installs; just the .env keys and sign-in walkthrough
  .\scripts\install-harnesses.ps1 -NoGuide         install only, no questions afterwards
  .\scripts\install-harnesses.ps1 -UserOnly        never needs admin rights: no winget (Node.js is fetched as a zip into
                                                   %LOCALAPPDATA%\autobots\node when missing) and npm tools go to %APPDATA%\npm.
                                                   This is what the dashboard's "Install now" button runs.

After installing, an interactive guide walks through (1) API keys for the .env file and (2) signing in to each tool.
The guide starts with a checklist (arrow keys, Space, Enter) of what to set up, so you only see the providers you pick.
For each key, either paste it (shown as dots) or just copy it in your browser: the clipboard is watched and a key that
looks right is picked up automatically (then the clipboard is cleared). Press Tab to open the page where the key is
made, Enter or Esc on an empty line to skip or keep what is already set. Keys are only written to .env (which must be
gitignored), never printed in full.
Colors, icons and the checklist show only in a real interactive terminal. Piped output (the dashboard's "Install now")
and NO_COLOR get plain text.

Exit code: 0 all good, 1 something missing or failed, 2 bad arguments.
Sign-in is still yours to do afterwards. Nothing here handles secrets.
#>
[CmdletBinding()]
param(
  [string[]]$Only,
  [switch]$Update,
  [switch]$Check,
  [switch]$NoGuide,
  [switch]$GuideOnly,
  [switch]$UserOnly
)
# "-Only aider,gemini" arrives as one string when started with powershell -File, so split on commas.
if ($Only) { $Only = @($Only | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ }) }
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
# Windows PowerShell 5.1 may default to old TLS, which the download hosts refuse.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$npmBin = Join-Path $env:APPDATA 'npm'
$localBin = Join-Path $env:USERPROFILE '.local\bin'
$agyBin = Join-Path $env:LOCALAPPDATA 'agy\bin'
$nodeHome = Join-Path $env:LOCALAPPDATA 'autobots\node'

function Update-SessionPath {
  $parts = @(
    [Environment]::GetEnvironmentVariable('Path', 'Machine'),
    [Environment]::GetEnvironmentVariable('Path', 'User'),
    $env:Path
  ) | Where-Object { $_ } | ForEach-Object { $_ -split ';' } | Where-Object { $_ } | Select-Object -Unique
  $env:Path = ($parts -join ';')
}

function Add-ToUserPath([string]$dir) {
  # Makes a folder permanent for new terminals, only when it exists and is not already there.
  if (-not (Test-Path $dir)) { return }
  $user = [string][Environment]::GetEnvironmentVariable('Path', 'User')
  if (($user -split ';') -contains $dir) { return }
  [Environment]::SetEnvironmentVariable('Path', ($user.TrimEnd(';') + ';' + $dir).TrimStart(';'), 'User')
  Write-Host "  Added $dir to your user PATH (new terminals pick it up)."
}

function Test-Online {
  try { Invoke-WebRequest -Uri 'https://registry.npmjs.org/' -Method Head -UseBasicParsing -TimeoutSec 10 | Out-Null; return $true } catch { return $false }
}

# Runs "file args" with a time limit so a hung tool cannot freeze the script. Returns the first output line, or $null on failure.
function Invoke-Quick([string]$file, [string[]]$arguments, [int]$seconds = 30) {
  try {
    $job = Start-Job -ScriptBlock {
      param($f, $a)
      $o = & $f @a 2>&1 | Select-Object -First 1
      if ($LASTEXITCODE -ne 0) { throw 'nonzero exit' }
      "$o"
    } -ArgumentList $file, $arguments
    if (Wait-Job $job -Timeout $seconds) {
      $state = $job.State
      $out = Receive-Job $job -ErrorAction SilentlyContinue
      Remove-Job $job -Force
      if ($state -eq 'Completed') { return ("$out").Trim() }
      return $null
    }
    Stop-Job $job
    Remove-Job $job -Force
  } catch {}
  return $null
}

function Find-Tool($h) {
  # Returns @{ Path; Source } or $null. Source says how it was found.
  $cmd = Get-Command $h.Cmd -ErrorAction SilentlyContinue | Where-Object { $_.CommandType -in 'Application', 'ExternalScript' } | Select-Object -First 1
  if ($cmd) { return @{ Path = $cmd.Source; Source = 'PATH' } }
  foreach ($dir in $h.Folders) {
    foreach ($ext in '.exe', '.cmd', '.ps1') {
      $p = Join-Path $dir ($h.Cmd + $ext)
      if (Test-Path $p -PathType Leaf) { return @{ Path = $p; Source = 'folder' } }
    }
  }
  return $null
}

function Show-Tool($h) {
  $found = Find-Tool $h
  if (-not $found) { return @{ Found = $false; Works = $false } }
  # Python-based tools (Aider) can take a while on the first start, so allow a long first try and one retry.
  $ver = Invoke-Quick $found.Path @('--version') 60
  if (-not $ver) { $ver = Invoke-Quick $found.Path @('--version') 60 }
  return @{ Found = $true; Path = $found.Path; Source = $found.Source; Version = $ver; Works = [bool]$ver }
}

# Node.js without an installer: the official zip, unpacked into the user's own folder. No admin rights, no UAC prompt.
function Install-PortableNode {
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('autobots-node-' + [guid]::NewGuid().ToString('N'))
  try {
    $lts = Invoke-RestMethod 'https://nodejs.org/dist/index.json' -TimeoutSec 30 | Where-Object { $_.lts } | Select-Object -First 1
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
    $name = "node-$($lts.version)-win-$arch"
    Write-Host "  Node.js not found. Downloading $name (no admin rights needed)..."
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    $zip = Join-Path $tmp "$name.zip"
    Invoke-WebRequest "https://nodejs.org/dist/$($lts.version)/$name.zip" -OutFile $zip -UseBasicParsing
    Expand-Archive -Path $zip -DestinationPath $tmp -Force
    if (Test-Path $nodeHome) { Remove-Item $nodeHome -Recurse -Force }
    New-Item -ItemType Directory -Path (Split-Path $nodeHome -Parent) -Force | Out-Null
    Move-Item (Join-Path $tmp $name) $nodeHome
    return (Test-Path (Join-Path $nodeHome 'npm.cmd'))
  } catch {
    Write-Warning "  Could not download Node.js: $_"
    return $false
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Ensure-Node {
  if (Get-Command npm -ErrorAction SilentlyContinue) { return $true }
  if ($UserOnly) {
    if (-not (Test-Path (Join-Path $nodeHome 'npm.cmd')) -and -not (Install-PortableNode)) { return $false }
    $env:Path += ";$nodeHome"
    Add-ToUserPath $nodeHome
    return [bool](Get-Command npm -ErrorAction SilentlyContinue)
  }
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host '  Node.js not found. Installing Node LTS with winget...'
    winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements
    Update-SessionPath
    $nodeDir = Join-Path $env:ProgramFiles 'nodejs'
    if (Test-Path $nodeDir) { $env:Path += ";$nodeDir" }
  }
  if (Get-Command npm -ErrorAction SilentlyContinue) { return $true }
  Write-Warning '  npm is missing. Install Node.js LTS from https://nodejs.org, open a new terminal, and run this again.'
  return $false
}

function Ensure-Uv {
  if (Get-Command uv -ErrorAction SilentlyContinue) { return $true }
  Write-Host '  uv (Python tool manager) not found. Installing it...'
  try { Invoke-RestMethod https://astral.sh/uv/install.ps1 | Invoke-Expression } catch { Write-Warning "  uv install failed: $_" }
  Update-SessionPath
  if (Test-Path (Join-Path $localBin 'uv.exe')) { $env:Path += ";$localBin" }
  if (Get-Command uv -ErrorAction SilentlyContinue) { return $true }
  Write-Warning '  uv is missing, so Aider cannot be installed. Install it from https://docs.astral.sh/uv/ and run again.'
  return $false
}

# Native exit codes are not caught by try/catch, so each step checks $LASTEXITCODE itself.
function Install-Npm([string]$package) {
  if (-not (Ensure-Node)) { return $false }
  # -UserOnly pins the prefix to the user's own folder, so a machine-wide npm prefix (needs admin) cannot be used.
  if ($UserOnly) { npm install -g --prefix $npmBin $package } else { npm install -g $package }
  if ($LASTEXITCODE -ne 0) { Write-Warning "  npm install $package failed (exit $LASTEXITCODE)."; return $false }
  return $true
}

function Install-Claude {
  try { Invoke-RestMethod https://claude.ai/install.ps1 | Invoke-Expression; return $true } catch { Write-Warning "  Claude Code install failed: $_"; return $false }
}
function Update-Claude($h) {
  $found = Find-Tool $h
  & $found.Path update
  return ($LASTEXITCODE -eq 0)
}
# Google's own installer puts agy in %LOCALAPPDATA%\agy\bin. Running it again installs the latest version, so it is also the update.
function Install-Agy {
  try { Invoke-RestMethod https://antigravity.google/cli/install.ps1 | Invoke-Expression } catch { Write-Warning "  Antigravity CLI install failed: $_"; return $false }
  # Google's installer ends with "agy\bin is not present in your active Environment PATH". Fix that here: this window
  # (so the check right after works) and the user's PATH (so new terminals find it).
  if (Test-Path $agyBin) {
    if (($env:Path -split ';') -notcontains $agyBin) { $env:Path += ";$agyBin" }
    Add-ToUserPath $agyBin
    Write-Host "  Added $agyBin to PATH. The warning above is handled; new terminals pick it up."
  }
  return $true
}
function Install-Aider {
  if (-not (Ensure-Uv)) { return $false }
  uv tool install --force --python 3.12 --with pip aider-chat
  if ($LASTEXITCODE -ne 0) { Write-Warning "  uv tool install failed (exit $LASTEXITCODE)."; return $false }
  return $true
}
function Update-Aider {
  if (-not (Ensure-Uv)) { return $false }
  uv tool upgrade aider-chat
  return ($LASTEXITCODE -eq 0)
}

$harnesses = @(
  @{ Icon = 0x1F7E0; Name = 'claude'; Cmd = 'claude'; Label = 'Claude Code'; Folders = @($localBin)
     Install = { param($h) Install-Claude }
     Update  = { param($h) Update-Claude $h } },
  @{ Icon = 0x2728; Name = 'gemini'; Cmd = 'gemini'; Label = 'Gemini CLI'; Folders = @($npmBin)
     Install = { param($h) Install-Npm '@google/gemini-cli' }
     Update  = { param($h) Install-Npm '@google/gemini-cli@latest' } },
  @{ Icon = 0x1F52E; Name = 'qwen'; Cmd = 'qwen'; Label = 'Qwen Code'; Folders = @($npmBin)
     Install = { param($h) Install-Npm '@qwen-code/qwen-code' }
     Update  = { param($h) Install-Npm '@qwen-code/qwen-code@latest' } },
  @{ Icon = 0x1F916; Name = 'codex'; Cmd = 'codex'; Label = 'Codex CLI'; Folders = @($npmBin)
     Install = { param($h) Install-Npm '@openai/codex' }
     Update  = { param($h) Install-Npm '@openai/codex@latest' } },
  @{ Icon = 0x1F680; Name = 'antigravity'; Cmd = 'agy'; Label = 'Antigravity CLI'; Folders = @($agyBin)
     Install = { param($h) Install-Agy }
     Update  = { param($h) Install-Agy } },
  @{ Icon = 0x1F4BB; Name = 'opencode'; Cmd = 'opencode'; Label = 'opencode'; Folders = @($npmBin)
     Install = { param($h) Install-Npm 'opencode-ai' }
     Update  = { param($h) Install-Npm 'opencode-ai@latest' } },
  @{ Icon = 0x1F527; Name = 'aider'; Cmd = 'aider'; Label = 'Aider'; Folders = @($localBin)
     Install = { param($h) Install-Aider }
     Update  = { param($h) Update-Aider } }
)

# ---------------------------------------------------------------------------------------------------------------
# Terminal UI: colors, icons, sections, checklists. Only used in a real interactive terminal that can do ANSI.
# When output is piped (the dashboard's "Install now"), NO_COLOR is set, or the console cannot do ANSI, every helper
# prints plain ASCII text instead, so logs stay clean. The source stays ASCII (Windows PowerShell 5.1 reads a file
# without a BOM as ANSI), so every glyph and emoji is built from its code point.
# ---------------------------------------------------------------------------------------------------------------
$script:Ui = $false
$script:Csi = "$([char]27)["
$script:Styles = @{
  bold = '1'; dim = '38;5;245'; faint = '38;5;240'; white = '38;5;255'
  accent = '38;5;81'; ok = '38;5;78'; warn = '38;5;221'; bad = '38;5;203'; pink = '38;5;212'; violet = '38;5;141'
}
$script:G = @{}

function U([int]$cp) { return [char]::ConvertFromUtf32($cp) }

function Paint([string]$text, [string]$style) {
  if (-not $script:Ui -or -not $style) { return $text }
  $codes = (@($style -split '\+' | ForEach-Object { $script:Styles[$_] } | Where-Object { $_ })) -join ';'
  return "$($script:Csi)${codes}m$text$($script:Csi)0m"
}

# An emoji plus a space (3 columns), or nothing in plain mode.
function Ico([int]$cp) { if ($script:Ui -and $cp) { return ((U $cp) + ' ') }; return '' }

function Say([string]$text = '', [string]$style = '') { Write-Host (Paint $text $style) }

function Get-Width {
  try { return [Math]::Max(60, [Math]::Min(100, [Console]::WindowWidth - 2)) } catch { return 78 }
}

function Clip([string]$s, [int]$max) {
  if ($s.Length -le $max) { return $s }
  if ($max -lt 4) { return $s.Substring(0, [Math]::Max(0, $max)) }
  return ($script:G.ell + $s.Substring($s.Length - ($max - 1)))
}

function Initialize-Ui {
  $script:Ui = $false
  if ($env:NO_COLOR -or $env:TERM -eq 'dumb') { return }
  if (-not (Test-Interactive)) { return }
  try {
    if (-not ('Autobots.Vt' -as [type])) {
      Add-Type -Namespace Autobots -Name Vt -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr GetStdHandle(int handle);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool GetConsoleMode(IntPtr handle, out uint mode);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetConsoleMode(IntPtr handle, uint mode);
'@
    }
    $h = [Autobots.Vt]::GetStdHandle(-11)
    $mode = [uint32]0
    if (-not [Autobots.Vt]::GetConsoleMode($h, [ref]$mode)) { return }
    # 0x0004 = ENABLE_VIRTUAL_TERMINAL_PROCESSING. Already on in Windows Terminal; needed in the classic console.
    if (-not [Autobots.Vt]::SetConsoleMode($h, [uint32]($mode -bor 4))) { return }
    $script:Ui = $true
  } catch { $script:Ui = $false }
}

function Initialize-Glyphs {
  if ($script:Ui) {
    $script:G = @{
      ok = (U 0x2714); bad = (U 0x2716); warn = (U 0x26A0); skip = (U 0x21B7); dot = (U 0x25CF); ring = (U 0x25CB); ptr = (U 0x276F); arrow = (U 0x2192)
      sep = (U 0x00B7); hr = (U 0x2501); line = (U 0x2500); v = (U 0x2502); tl = (U 0x256D); bl = (U 0x2570); tr = (U 0x256E); br = (U 0x256F)
      up = (U 0x2191); down = (U 0x2193); mask = (U 0x2022); dia = (U 0x25C6); ell = (U 0x2026)
      chk = ('[' + (U 0x2714) + ']'); unchk = '[ ]'
    }
  } else {
    $script:G = @{
      ok = '+'; bad = 'x'; warn = '!'; skip = '-'; dot = '*'; ring = 'o'; ptr = '>'; arrow = '->'
      sep = '-'; hr = '='; line = '-'; v = '|'; tl = '+'; bl = '+'; tr = '+'; br = '+'
      up = 'Up'; down = 'Down'; mask = '*'; dia = '*'; ell = '...'
      chk = '[x]'; unchk = '[ ]'
    }
  }
}

function Write-Banner([string]$subtitle) {
  if (-not $script:Ui) { return }
  $g = $script:G
  $inner = 54
  $edge = Paint $g.v 'accent'
  Write-Host ''
  Write-Host ('  ' + (Paint ($g.tl + ($g.line * $inner) + $g.tr) 'accent'))
  Write-Host ('  ' + $edge + '  ' + (Paint $g.dia 'pink') + ' ' + (Paint ('autobots setup'.PadRight($inner - 4)) 'bold+white') + $edge)
  Write-Host ('  ' + $edge + '  ' + (Paint ($subtitle.PadRight($inner - 2)) 'dim') + $edge)
  Write-Host ('  ' + (Paint ($g.bl + ($g.line * $inner) + $g.br) 'accent'))
}

function Write-Section([string]$title, [int]$icon = 0) {
  if (-not $script:Ui) { Write-Host "`n== $title"; return }
  $g = $script:G
  $used = 8 + $title.Length + $(if ($icon) { 3 } else { 0 })
  $rule = $g.hr * [Math]::Max(4, (Get-Width) - $used)
  Write-Host ''
  Write-Host ('  ' + (Paint ($g.hr * 2) 'accent') + ' ' + (Ico $icon) + (Paint $title 'bold+white') + ' ' + (Paint $rule 'faint'))
}

function Ask-YesNo([string]$question, [bool]$default) {
  $hint = if ($default) { '[Y/n]' } else { '[y/N]' }
  if ($script:Ui) { Write-Host ('  ' + (Paint '?' 'violet') + ' ' + $question.Trim() + ' ' + (Paint $hint 'dim') + ' ') -NoNewline }
  else { Write-Host "$question $hint " -NoNewline }
  while ($true) {
    $k = [Console]::ReadKey($true)
    $ans = $null
    if ($k.Key -eq 'Enter') { $ans = $default }
    elseif ($k.KeyChar -eq 'y' -or $k.KeyChar -eq 'Y') { $ans = $true }
    elseif ($k.KeyChar -eq 'n' -or $k.KeyChar -eq 'N') { $ans = $false }
    if ($null -ne $ans) {
      if ($ans) { Say 'yes' 'ok' } else { Say 'no' 'bad' }
      return $ans
    }
  }
}

# An interactive checklist. Each item: @{ Icon; Label; Badge; BadgeStyle; Status; StatusStyle; Checked; Question }.
# Up/Down move, Space toggles, A selects all, N none, Enter confirms, Esc selects nothing. Returns the chosen indexes.
# In plain mode (or when ANSI is not available) it asks one yes/no question per item instead.
function Select-Items([object[]]$items) {
  $n = $items.Count
  if ($n -eq 0) { return @() }
  if (-not $script:Ui) {
    $picked = @()
    for ($i = 0; $i -lt $n; $i++) {
      $q = if ($items[$i].Question) { $items[$i].Question } else { "$($items[$i].Label)?" }
      if (Ask-YesNo $q ([bool]$items[$i].Checked)) { $picked += $i }
    }
    return $picked
  }
  $g = $script:G
  $csi = $script:Csi
  $state = New-Object 'bool[]' $n
  for ($i = 0; $i -lt $n; $i++) { $state[$i] = [bool]$items[$i].Checked }
  $labelW = ($items | ForEach-Object { ([string]$_.Label).Length } | Measure-Object -Maximum).Maximum
  $cur = 0
  $done = $false
  $first = $true
  $total = $n + 2
  Write-Host "${csi}?25l" -NoNewline
  try {
    while ($true) {
      if (-not $first) { Write-Host "${csi}${total}A${csi}J" -NoNewline }
      $first = $false
      for ($i = 0; $i -lt $n; $i++) {
        $it = $items[$i]
        $isCur = ($i -eq $cur -and -not $done)
        $ptr = if ($isCur) { Paint $g.ptr 'accent' } else { ' ' }
        $box = if ($state[$i]) { Paint $g.chk 'bold+ok' } else { Paint $g.unchk 'dim' }
        $ico = if ($it.Icon) { (U $it.Icon) + ' ' } else { '   ' }
        $lstyle = if ($isCur) { 'bold+white' } elseif ($state[$i]) { 'white' } else { 'dim' }
        $label = Paint (([string]$it.Label).PadRight($labelW)) $lstyle
        $badge = if ($it.Badge) { Paint (([string]$it.Badge).PadRight(5)) $it.BadgeStyle } else { '     ' }
        $status = if ($it.Status) { Paint $it.Status $it.StatusStyle } else { '' }
        Write-Host ("  $ptr $box $ico$label  $badge $status")
      }
      $count = @($state | Where-Object { $_ }).Count
      Write-Host ''
      if ($done) {
        Write-Host ('  ' + (Paint "$count selected" 'dim'))
        break
      }
      $sep = " $($g.sep) "
      $hint = "$($g.up)$($g.down) move${sep}Space toggle${sep}A all${sep}N none${sep}Enter confirm${sep}Esc skip   ($count selected)"
      Write-Host ('  ' + (Paint $hint 'dim'))
      $k = [Console]::ReadKey($true)
      switch ($k.Key) {
        'UpArrow' { $cur = ($cur + $n - 1) % $n }
        'DownArrow' { $cur = ($cur + 1) % $n }
        'Spacebar' { $state[$cur] = -not $state[$cur] }
        'Enter' { $done = $true }
        'Escape' { for ($i = 0; $i -lt $n; $i++) { $state[$i] = $false }; $done = $true }
        default {
          $c = [string]$k.KeyChar
          if ($c -eq 'a' -or $c -eq 'A') { for ($i = 0; $i -lt $n; $i++) { $state[$i] = $true } }
          elseif ($c -eq 'n' -or $c -eq 'N') { for ($i = 0; $i -lt $n; $i++) { $state[$i] = $false } }
          elseif ($c -eq 'k') { $cur = ($cur + $n - 1) % $n }
          elseif ($c -eq 'j') { $cur = ($cur + 1) % $n }
        }
      }
    }
  } finally {
    Write-Host "${csi}?25h" -NoNewline
  }
  return @(0..($n - 1) | Where-Object { $state[$_] })
}

function Get-Badge([string]$tier) {
  switch ($tier) {
    'free' { return @{ Text = 'FREE'; Style = 'bold+ok' } }
    'paid' { return @{ Text = 'PAID'; Style = 'bold+warn' } }
    default { return @{ Text = 'OPT'; Style = 'dim' } }
  }
}

# ---------------------------------------------------------------------------------------------------------------
# Guide: .env keys and sign-in
# ---------------------------------------------------------------------------------------------------------------
function Test-Interactive {
  try { return ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected) } catch { return $false }
}

function Get-ClipSafe { try { $c = Get-Clipboard -Raw -ErrorAction Stop; if ($c) { return [string]$c } } catch {}; return '' }
function Clear-ClipSafe { try { cmd /c 'echo off | clip' | Out-Null } catch {} }
function Get-Tail([string]$v) { if ($v.Length -le 8) { return '(set)' }; return '...' + $v.Substring($v.Length - 4) }

function Get-EnvPath {
  $root = $null
  if ($PSScriptRoot) { $root = Split-Path $PSScriptRoot -Parent }
  if (-not $root -or -not (Test-Path (Join-Path $root 'package.json'))) { $root = (Get-Location).Path }
  return (Join-Path $root '.env')
}

function Read-EnvValue([string]$path, [string]$key) {
  if (-not (Test-Path $path)) { return '' }
  foreach ($line in [IO.File]::ReadAllLines($path)) {
    if ($line -match ('^\s*' + [regex]::Escape($key) + '\s*=(.*)$')) { return $Matches[1].Trim().Trim('"').Trim("'") }
  }
  return ''
}

function Set-EnvValue([string]$path, [string]$key, [string]$value) {
  $text = if (Test-Path $path) { [IO.File]::ReadAllText($path) } else { '' }
  $eol = if ($text -and $text -notmatch "`r`n" -and $text -match "`n") { "`n" } else { "`r`n" }
  $lines = @(if ($text) { $text -split "\r?\n" })
  $done = $false
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -match ('^\s*' + [regex]::Escape($key) + '\s*=')) { $lines[$i] = "${key}=$value"; $done = $true; break }
  }
  if (-not $done) {
    $keep = $lines.Count
    while ($keep -gt 0 -and -not $lines[$keep - 1].Trim()) { $keep-- }
    $lines = @($lines[0..($keep - 1)] | Where-Object { $null -ne $_ }) + "${key}=$value"
  }
  $out = (($lines -join $eol).TrimEnd()) + $eol
  [IO.File]::WriteAllText($path, $out, (New-Object Text.UTF8Encoding($false)))
}

# Makes sure .env exists and is safe to write: refuses when git would track it.
function Initialize-EnvFile([string]$path) {
  $dir = Split-Path $path -Parent
  if (Get-Command git -ErrorAction SilentlyContinue) {
    $inRepo = (git -C $dir rev-parse --is-inside-work-tree 2>$null) -eq 'true'
    if ($inRepo) {
      git -C $dir check-ignore -q $path 2>$null
      if ($LASTEXITCODE -ne 0) {
        Write-Warning ".env is not gitignored in this repo, so keys written there could be committed. Add .env to .gitignore first. Skipping the keys step."
        return $false
      }
    }
  }
  if (-not (Test-Path $path)) {
    $example = Join-Path $dir '.env.example'
    try {
      if (Test-Path $example) { Copy-Item $example $path } else { New-Item -ItemType File -Path $path -Force | Out-Null }
    } catch { Write-Warning "Cannot create $path : $_"; return $false }
    Say "  Created $path" 'ok'
  }
  return $true
}

function Show-RetryPrompt { Write-Host ('  ' + (Paint $script:G.ptr 'accent') + ' ') -NoNewline }

# Waits for a key. Returns $null to skip/keep, else the value. Works by typing/pasting (masked) OR by copying the key
# somewhere: the clipboard is polled and a value matching the expected shape is picked up.
function Read-Secret($spec, [string]$existing) {
  $g = $script:G
  $baseline = Get-ClipSafe
  $buf = New-Object Text.StringBuilder
  $poll = [DateTime]::UtcNow
  while ($true) {
    if ([Console]::KeyAvailable) {
      $k = [Console]::ReadKey($true)
      if ($k.Key -eq 'Enter') {
        Write-Host ''
        if ($buf.Length -eq 0) { return $null }
        $v = $buf.ToString().Trim()
        if ($v -match '[\s"''#]') {
          Say "  $($g.warn) That has spaces or quotes, which a key never has. Try again." 'warn'
          $buf.Clear() | Out-Null; Show-RetryPrompt; continue
        }
        if ($v -notmatch $spec.Pattern) {
          if (-not (Ask-YesNo "  That does not look like a $($spec.Label) ($($spec.Shape)). Use it anyway?" $false)) {
            $buf.Clear() | Out-Null
            Say '  Paste or copy it again, or press Enter to skip.' 'dim'
            Show-RetryPrompt; continue
          }
        }
        return $v
      } elseif ($k.Key -eq 'Escape') {
        Write-Host ''
        return $null
      } elseif ($k.Key -eq 'Backspace') {
        if ($buf.Length -gt 0) { $buf.Length = $buf.Length - 1; Write-Host "`b `b" -NoNewline }
      } elseif ($k.Key -eq 'Tab') {
        if ($spec.Url) { try { Start-Process $spec.Url } catch {} }
      } elseif ($k.KeyChar -ge ' ') {
        [void]$buf.Append($k.KeyChar); Write-Host (Paint $g.mask 'accent') -NoNewline
      }
    } else {
      Start-Sleep -Milliseconds 100
      if ($buf.Length -eq 0 -and ([DateTime]::UtcNow - $poll).TotalMilliseconds -ge 600) {
        $poll = [DateTime]::UtcNow
        $clip = Get-ClipSafe
        if ($clip -and $clip -ne $baseline) {
          $c = $clip.Trim()
          if ($c.Length -le 300 -and $c -notmatch '\s' -and $c -match $spec.Pattern) {
            Write-Host ''
            Say "  $($g.dot) Found a value in your clipboard ($(Get-Tail $c))." 'accent'
            if ($spec.Strong -or (Ask-YesNo '  Use it?' $true)) {
              if ($spec.Strong) { Say "  $($g.ok) Looks like a $($spec.Label), picked up. (Clipboard cleared.)" 'ok' }
              Clear-ClipSafe
              return $c
            }
            Show-RetryPrompt
          }
          $baseline = $clip
        }
      }
    }
  }
}

# Tier: free / paid / optional. Icon: emoji code point shown next to the name.
$keySpecs = @(
  @{ Key = 'GITHUB_TOKEN'; Label = 'GitHub token'; Url = 'https://github.com/settings/personal-access-tokens/new'; Tier = 'optional'; Icon = 0x1F419
     Pattern = '^(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|gho_[A-Za-z0-9]{30,})$'; Strong = $true; Shape = 'starts with ghp_ or github_pat_'
     Help = 'Used by the GitHub module (reads CI runs and repo info). Optional.'
     Steps = @(
       'On the GitHub page (Tab opens it): Token name = autobots. Expiration = 30 days is fine.'
       'Repository access: "All repositories" (or "Only select repositories" and pick yours).'
       'Click "Add permissions", then tick these under Repository permissions (type the name in the search box):'
       '    Actions   -> Read-only'
       '    Contents  -> Read-only'
       '    (Metadata is added for you and is read-only. Leave everything else unticked.)'
       'Click "Generate token", then COPY the github_pat_... value. GitHub shows it only once.'
     ) },
  @{ Key = 'GEMINI_API_KEY'; Label = 'Gemini API key'; Url = 'https://aistudio.google.com/apikey'; Tier = 'free'; Icon = 0x2728
     Pattern = '^AIza[0-9A-Za-z_\-]{30,}$'; Strong = $true; Shape = 'starts with AIza'
     Help = 'Free provider (Google AI Studio).'; Do = 'Click "Create API key".' },
  @{ Key = 'GROQ_API_KEY'; Label = 'Groq API key'; Url = 'https://console.groq.com/keys'; Tier = 'free'; Icon = 0x26A1
     Pattern = '^gsk_[A-Za-z0-9]{30,}$'; Strong = $true; Shape = 'starts with gsk_'
     Help = 'Free provider (Groq).'; Do = 'Click "Create API Key".' },
  @{ Key = 'OPENROUTER_API_KEY'; Label = 'OpenRouter API key'; Url = 'https://openrouter.ai/settings/keys'; Tier = 'free'; Icon = 0x1F500
     Pattern = '^sk-or-[A-Za-z0-9_\-]{30,}$'; Strong = $true; Shape = 'starts with sk-or-'
     Help = 'Free provider (OpenRouter, free models).'; Do = 'Click "Create Key".' },
  @{ Key = 'DEEPSEEK_API_KEY'; Label = 'DeepSeek API key'; Url = 'https://platform.deepseek.com/api_keys'; Tier = 'paid'; Icon = 0x1F433
     Pattern = '^sk-[A-Za-z0-9]{20,}$'; Strong = $false; Shape = 'starts with sk-'
     Help = 'Cheap, but NOT free once the signup grant is used. Skip it to stay on free providers only.'; Do = 'Click "Create new API key".' },
  @{ Key = 'ZAI_API_KEY'; Label = 'Z.ai API key'; Url = 'https://z.ai/manage-apikey/apikey-list'; Tier = 'free'; Icon = 0x1F9E0
     Pattern = '^[A-Za-z0-9._\-]{20,}$'; Strong = $false; Shape = '20+ letters, digits, dots or dashes'
     Help = 'Free provider (Z.ai).'; Do = 'Click "Create a new API key".' },
  @{ Key = 'CLOUDFLARE_ACCOUNT_ID'; Label = 'Cloudflare account ID'; Url = 'https://dash.cloudflare.com/'; Tier = 'free'; Icon = 0x1F194
     Pattern = '^[0-9a-f]{32}$'; Strong = $true; Shape = '32 hex characters'
     Help = 'Free provider (Cloudflare Workers AI). This is the ID of your Cloudflare account, not a secret key.'; Do = 'On the dashboard home, find your account name and copy the "Account ID" shown next to it.' },
  @{ Key = 'CLOUDFLARE_AI_TOKEN'; Label = 'Cloudflare AI token'; Url = 'https://dash.cloudflare.com/profile/api-tokens'; Tier = 'free'; Icon = 0x1F3AB
     Pattern = '^[A-Za-z0-9_\-]{30,}$'; Strong = $false; Shape = '30+ letters, digits, _ or -'
     Help = 'Free provider (Cloudflare Workers AI). The token that lets autobots call it.'; Do = 'Click "Create Token", pick the "Workers AI" template, then create it and copy the token.' }
)

# Quoted words in a step ("Generate token") are highlighted instead of shown with quotes.
function Format-Quotes([string]$text) {
  if (-not $script:Ui) { return $text }
  return [regex]::Replace($text, '"([^"]+)"', [Text.RegularExpressions.MatchEvaluator]{ param($m) Paint $m.Groups[1].Value 'warn' })
}

# Splits text into lines of at most $width characters, on spaces.
function Get-Wrapped([string]$text, [int]$width) {
  $out = @()
  $line = ''
  foreach ($w in ($text -split ' ')) {
    if ($line -and ($line.Length + 1 + $w.Length) -gt $width) { $out += $line; $line = $w }
    elseif ($line) { $line += " $w" }
    else { $line = $w }
  }
  if ($line) { $out += $line }
  return $out
}

# One wrapped paragraph inside a card: "| lead text", continuation lines indented under the text.
function Write-CardText([string]$bar, [string]$lead, [string]$leadStyle, [string]$text, [string]$style = '') {
  $w = [Math]::Max(30, (Get-Width) - 6 - $lead.Length)
  $lines = @(Get-Wrapped $text $w)
  for ($i = 0; $i -lt $lines.Count; $i++) {
    $l = if ($i -eq 0) { Paint $lead $leadStyle } else { ' ' * $lead.Length }
    $t = if ($style) { Paint $lines[$i] $style } else { Format-Quotes $lines[$i] }
    Write-Host ("  $bar  " + $l + $t)
  }
}

# The card shown above each key prompt. Leaves the cursor after the prompt arrow.
function Write-KeyCard($spec, [int]$pos, [int]$total, [string]$existing) {
  $g = $script:G
  $bar = Paint $g.v 'faint'
  $b = Get-Badge $spec.Tier
  Write-Host ''
  Write-Host ('  ' + (Paint ($g.tl + $g.line) 'faint') + ' ' + (Paint "$pos/$total" 'dim') + '  ' + (Ico $spec.Icon) + (Paint $spec.Label 'bold+white') + '  ' + (Paint $b.Text $b.Style))
  Write-CardText $bar '' '' $spec.Help 'dim'
  Write-Host "  $bar"
  $steps = $spec.Steps
  if (-not $steps) {
    $site = ([uri]$spec.Url).Host
    $steps = @(
      "Press Tab. This opens $site in your browser."
      $spec.Do
      'Copy it. This window picks it up by itself, or paste it here and press Enter.'
    )
  }
  $n = 0
  foreach ($line in $steps) {
    if ($line -match '^\s') { Write-CardText $bar '      - ' 'dim' ($line.TrimStart().Replace('->', $g.arrow)) 'white' }
    else { $n++; Write-CardText $bar "$n. " 'accent' $line }
  }
  Write-Host "  $bar"
  if ($existing) { Write-CardText $bar "$($g.dot) " 'ok' "Already set ($(Get-Tail $existing)). Paste a new one to replace it, or press Enter to keep it." 'ok' }
  else { Write-CardText $bar "$($g.ring) " 'warn' 'Not set yet. Enter or Esc skips it.' 'warn' }
  Write-Host ('  ' + (Paint ($g.bl + $g.line + $g.ptr) 'accent') + ' ' + (Paint 'Paste the value here:' 'white') + ' ') -NoNewline
}

function Start-KeysGuide {
  $g = $script:G
  $envPath = Get-EnvPath
  Write-Section 'API keys' 0x1F511
  Say "  Saved to $envPath. Every key is optional: a provider stays off until its key is set." 'dim'
  if (-not (Initialize-EnvFile $envPath)) { return }
  Say ''
  Say '  Choose the providers to set up now.' 'white'
  $items = @()
  foreach ($spec in $keySpecs) {
    $existing = Read-EnvValue $envPath $spec.Key
    $b = Get-Badge $spec.Tier
    $items += @{
      Icon = $spec.Icon; Label = $spec.Label; Badge = $b.Text; BadgeStyle = $b.Style
      Status = $(if ($existing) { "$($g.dot) set $(Get-Tail $existing)" } else { "$($g.ring) not set" })
      StatusStyle = $(if ($existing) { 'ok' } else { 'dim' })
      Checked = ((-not $existing) -and $spec.Tier -ne 'paid')
      Question = "Set up $($spec.Label)?"
    }
  }
  $picked = @(Select-Items $items)
  $saved = 0
  $savedKeys = @{}
  $pos = 0
  foreach ($idx in $picked) {
    $spec = $keySpecs[$idx]
    $pos++
    $existing = Read-EnvValue $envPath $spec.Key
    Write-KeyCard $spec $pos $picked.Count $existing
    $value = Read-Secret $spec $existing
    if ($null -eq $value) { Say "  $($g.skip) Kept as is." 'dim'; continue }
    try { Set-EnvValue $envPath $spec.Key $value; $saved++; $savedKeys[$spec.Key] = $true; Say "  $($g.ok) Saved $($spec.Key) ($(Get-Tail $value))." 'ok' }
    catch { Write-Warning "  Could not write .env: $_" }
  }
  # Summary of every key, as it is in .env now.
  Write-Section 'Keys' 0x1F4CB
  $kw = ($keySpecs | ForEach-Object { $_.Key.Length } | Measure-Object -Maximum).Maximum
  foreach ($spec in $keySpecs) {
    $now = Read-EnvValue $envPath $spec.Key
    if ($savedKeys[$spec.Key]) { $icon = $g.ok; $style = 'ok'; $text = "saved $(Get-Tail $now)" }
    elseif ($now) { $icon = $g.dot; $style = 'dim'; $text = "set $(Get-Tail $now)" }
    else { $icon = $g.ring; $style = 'faint'; $text = 'not set' }
    Write-Host ('  ' + (Paint $icon $style) + ' ' + (Ico $spec.Icon) + (Paint ($spec.Key.PadRight($kw)) 'white') + '  ' + (Paint $text $style))
  }
  Say ''
  Say "  $saved key(s) saved to $envPath" $(if ($saved) { 'ok' } else { 'dim' })
}

function Test-SignedIn([string]$name) {
  $h = $env:USERPROFILE
  switch ($name) {
    'claude'   { return ((Test-Path "$h\.claude\.credentials.json") -or [bool]$env:ANTHROPIC_API_KEY) }
    'codex'    { return ((Test-Path "$h\.codex\auth.json") -or [bool]$env:OPENAI_API_KEY) }
    'gemini'   { return ((Test-Path "$h\.gemini\oauth_creds.json") -or [bool]$env:GEMINI_API_KEY -or ((Test-Path "$h\.gemini\.env") -and ((Get-Content "$h\.gemini\.env" -Raw) -match 'GEMINI_API_KEY\s*='))) }
    'qwen'     { return ((Test-Path "$h\.qwen\oauth_creds.json") -or [bool]$env:OPENAI_API_KEY -or [bool]$env:DASHSCOPE_API_KEY) }
    'opencode' { return ((Test-Path "$env:USERPROFILE\.local\share\opencode\auth.json") -or (Test-Path "$env:APPDATA\opencode\auth.json")) }
  }
  return $false
}

$loginSteps = @{
  claude   = @{ Args = @('auth', 'login'); Optional = $false
                Say = 'Claude Code opens a browser page. Sign in, approve, and if it shows a code, paste it back into this window.' }
  qwen     = @{ Args = @(); Optional = $false
                Say = 'Qwen Code starts. Choose Qwen OAuth (free daily quota), finish in the browser, then type /quit to come back here.' }
  codex    = @{ Args = @('login'); Optional = $false
                Say = 'Codex opens a browser page. Sign in with ChatGPT and approve. No browser on this computer? Run: codex login --device-auth' }
  gemini   = @{ Args = @(); Optional = $false
                Say = 'Gemini starts. Choose "Login with Google", finish in the browser, then type /quit to come back here. (A GEMINI_API_KEY from the step above also works.)' }
  antigravity = @{ Args = @(); Optional = $false
                Say = 'Antigravity starts and opens a browser page. Sign in with Google, then type /quit to come back here. Tasks run it headless with these saved credentials. It keeps the sign-in in the system keyring, so this guide cannot tell afterwards whether it worked: if a task later says agy is not signed in, run agy once again.' }
  opencode = @{ Args = @('auth', 'login'); Optional = $true
                Say = 'Optional: the free engine here gives opencode its keys from .env, so you only need this to use opencode by itself. Pick a provider and paste its key.' }
}

function Start-LoginGuide($harnessList) {
  $g = $script:G
  Write-Section 'Sign in to each tool' 0x1F510
  Say '  Each tool opens its own sign-in. Come back to this window when it finishes.' 'dim'
  if ($script:Ui) { Say '  Checking which tools are installed...' 'dim' }
  $cands = @()
  $missing = @()
  foreach ($h in $harnessList) {
    $step = $loginSteps[$h.Name]
    if (-not $step) { continue }
    $t = Show-Tool $h
    if (-not ($t.Found -and $t.Works)) { $missing += $h.Label; continue }
    $cands += @{ H = $h; T = $t; Step = $step; Signed = (Test-SignedIn $h.Name) }
  }
  if ($script:Ui) { Write-Host "$($script:Csi)1A$($script:Csi)2K" -NoNewline }
  if ($missing.Count) { Say "  Not installed, skipping: $($missing -join ', ')." 'dim' }
  if (@($harnessList | Where-Object { $_.Name -eq 'aider' }).Count) { Say '  Aider needs no sign-in: it uses the API keys (GEMINI_API_KEY, GROQ_API_KEY, ...) from the environment.' 'dim' }
  if (-not $cands.Count) { Say '  Nothing to sign in to.' 'dim'; return }
  Say ''
  Say '  Choose the tools to sign in to now.' 'white'
  $items = @()
  foreach ($c in $cands) {
    $items += @{
      Icon = $c.H.Icon; Label = $c.H.Label
      Badge = $(if ($c.Step.Optional) { 'OPT' } else { '' }); BadgeStyle = 'dim'
      Status = $(if ($c.Signed) { "$($g.ok) signed in" } else { "$($g.ring) not signed in" })
      StatusStyle = $(if ($c.Signed) { 'ok' } else { 'warn' })
      Checked = ((-not $c.Signed) -and (-not $c.Step.Optional))
      Question = $(if ($c.Signed) { "$($c.H.Label) looks signed in already. Sign in again?" } elseif ($c.Step.Optional) { "$($c.H.Label) is not signed in. Set it up now?" } else { "Sign in to $($c.H.Label)?" })
    }
  }
  $picked = @(Select-Items $items)
  $pos = 0
  foreach ($idx in $picked) {
    $c = $cands[$idx]
    $pos++
    $bar = Paint $g.v 'faint'
    Write-Host ''
    Write-Host ('  ' + (Paint ($g.tl + $g.line) 'faint') + ' ' + (Paint "$pos/$($picked.Count)" 'dim') + '  ' + (Ico $c.H.Icon) + (Paint $c.H.Label 'bold+white'))
    Write-Host ("  $bar  " + (Format-Quotes $c.Step.Say))
    Write-Host ('  ' + (Paint ($g.bl + $g.line + $g.ptr) 'accent') + ' ' + (Paint 'Press Enter to start (or S to skip).' 'dim') + ' ') -NoNewline
    $k = [Console]::ReadKey($true); Write-Host ''
    if ($k.KeyChar -eq 's' -or $k.KeyChar -eq 'S' -or $k.Key -eq 'Escape') { Say "  $($g.skip) Skipped." 'dim'; continue }
    try { & $c.T.Path @($c.Step.Args) } catch { Write-Warning "  $($c.H.Label) could not start: $_" }
    if (Test-SignedIn $c.H.Name) { Say "  $($g.ok) $($c.H.Label): signed in." 'ok' }
    else { Say "  $($g.warn) $($c.H.Label): could not confirm a sign-in. Run $($c.H.Cmd) $($c.Step.Args -join ' ') again later if needed." 'warn' }
  }
}

function Start-Guide($harnessList) {
  if (-not (Test-Interactive)) { Write-Host "`nNot an interactive terminal, so the keys and sign-in guide is skipped. Run with -GuideOnly in a normal window."; return }
  Write-Section 'Setup guide' 0x2728
  Say '  What would you like to set up now?' 'white'
  $steps = @(
    @{ Icon = 0x1F511; Label = 'API keys in .env'; Status = 'free providers, Tab opens each page'; StatusStyle = 'dim'; Checked = $true; Question = 'Set up API keys in .env now?' }
    @{ Icon = 0x1F510; Label = 'Sign in to the tools'; Status = 'opens each tool''s own sign-in'; StatusStyle = 'dim'; Checked = $true; Question = 'Sign in to the tools now?' }
  )
  $do = @(Select-Items $steps)
  if ($do -contains 0) { Start-KeysGuide }
  if ($do -contains 1) { Start-LoginGuide $harnessList }
  Write-Host ''
  Say "  $($script:G.ok) Guide finished. Re-run any time with: -GuideOnly" 'ok'
}

# The result table. Plain mode keeps Format-Table (the dashboard reads FAILED rows from its output).
function Write-ResultTable($rows) {
  if (-not $script:Ui) { Write-Host ''; $rows | Format-Table -AutoSize -Wrap; return }
  $g = $script:G
  $tw = [Math]::Max(4, ($rows | ForEach-Object { $_.Tool.Length } | Measure-Object -Maximum).Maximum)
  $rw = [Math]::Max(6, ($rows | ForEach-Object { $_.Result.Length } | Measure-Object -Maximum).Maximum)
  $vw = [Math]::Max(7, [Math]::Min(22, ($rows | ForEach-Object { $_.Version.Length } | Measure-Object -Maximum).Maximum))
  $ww = [Math]::Max(12, (Get-Width) - (4 + 3 + $tw + 2 + $rw + 2 + $vw + 2))
  Write-Host ''
  Write-Host ('      ' + (Paint ('TOOL'.PadRight($tw + 2)) 'faint') + (Paint ('RESULT'.PadRight($rw + 2)) 'faint') + (Paint ('VERSION'.PadRight($vw + 2)) 'faint') + (Paint 'WHERE' 'faint'))
  foreach ($r in $rows) {
    if ($r.Result -like 'FAILED*' -or $r.Result -eq 'missing' -or $r.Result -eq 'found but does not run') { $style = 'bad'; $icon = $g.bad }
    elseif ($r.Result -like '*not on PATH*' -or $r.Result -like 'update failed*') { $style = 'warn'; $icon = $g.warn }
    else { $style = 'ok'; $icon = $g.ok }
    Write-Host ('   ' + (Paint $icon $style) + '  ' + (Paint ($r.Tool.PadRight($tw)) 'bold+white') + '  ' + (Paint ($r.Result.PadRight($rw)) $style) + '  ' + (Paint ((Clip $r.Version $vw).PadRight($vw)) 'white') + '  ' + (Paint (Clip $r.Where $ww) 'dim'))
  }
  Write-Host ''
}

Update-SessionPath
Initialize-Ui
Initialize-Glyphs
$names = @($harnesses | ForEach-Object { $_.Name })
$selected = @($harnesses | Where-Object { -not $Only -or $Only -contains $_.Name })
if (-not $selected.Count) {
  Write-Host "Nothing matches -Only. Choose from: $($names -join ', ')"
  exit 2
}
$unknown = @($Only | Where-Object { $_ -and ($names -notcontains $_) })
if ($unknown.Count) { Write-Warning "Ignoring unknown name(s): $($unknown -join ', ')" }

$mode = if ($GuideOnly) { 'API keys and sign-in guide' } elseif ($Check) { 'Check only, nothing is installed' } elseif ($Update) { 'Install what is missing, update the rest' } else { 'Install what is missing' }
Write-Banner $mode

$exitCode = 0
$online = $true
if (-not $Check -and -not $GuideOnly) {
  $online = Test-Online
  if (-not $online) { Write-Warning 'No internet connection (could not reach registry.npmjs.org). Only detection will run; installs are skipped.' }
}

$rows = @()
foreach ($h in @(if (-not $GuideOnly) { $selected })) {
  if ($script:Ui) { Write-Host ('  ' + (Paint "$($script:G.ring) checking $($h.Label)..." 'dim')) -NoNewline }
  $before = Show-Tool $h
  if ($script:Ui) { Write-Host "`r$($script:Csi)K" -NoNewline }
  if ($before.Found -and $before.Works) {
    $result = if ($before.Source -eq 'PATH') { 'already installed' } else { 'installed, but not on PATH' }
  } elseif ($before.Found) {
    $result = 'found but does not run'
  } else {
    $result = 'missing'
  }

  $after = $before
  $needInstall = -not ($before.Found -and $before.Works)
  $needUpdate = (-not $needInstall) -and $Update
  if (-not $Check -and ($needInstall -or $needUpdate)) {
    if (-not $online) {
      if ($needInstall) { $result = 'FAILED: offline' }
    } else {
      if ($needInstall) { Write-Section "Installing $($h.Label)" $h.Icon; $ok = & $h.Install $h; $verb = 'installed now' }
      else { Write-Section "Updating $($h.Label)" $h.Icon; $ok = & $h.Update $h; $verb = 'updated' }
      Update-SessionPath
      foreach ($f in $h.Folders) { if ((Test-Path $f) -and ($env:Path -notlike "*$f*")) { $env:Path += ";$f" } }
      $after = Show-Tool $h
      if ($after.Found -and $after.Works) {
        $result = if ($ok -or $needInstall) { $verb } else { 'update failed (old version still works)' }
        if ($after.Source -ne 'PATH') { Add-ToUserPath (Split-Path $after.Path) }
      } elseif ($after.Found) { $result = 'FAILED: installed but does not run' }
      else { $result = 'FAILED: not found after install' }
    }
  }
  $rows += [pscustomobject]@{
    Tool    = $h.Label
    Result  = $result
    Version = $(if ($after.Version) { $after.Version } else { '-' })
    Where   = $(if ($after.Path) { $after.Path } else { '-' })
  }
}

if ($rows.Count) {
  Write-ResultTable $rows
  $bad = @($rows | Where-Object { $_.Result -like 'FAILED*' -or $_.Result -eq 'missing' -or $_.Result -eq 'found but does not run' })
  if ($bad.Count) {
    $exitCode = 1
    Say "$($bad.Count) tool(s) not ready: $(($bad | ForEach-Object { $_.Tool }) -join ', ')." 'bad'
    if (-not $Check) { Say 'Read the messages above, fix the cause, and run this again; finished tools are skipped.' 'dim' }
  } else {
    Say "$($script:G.ok) All $($rows.Count) tool(s) are ready." 'ok'
  }
  if (@($rows | Where-Object { $_.Result -eq 'installed, but not on PATH' }).Count) { Say 'Some tools are not on PATH in this terminal. Open a new terminal.' 'warn' }
}

if (-not $Check -and -not $NoGuide) { Start-Guide $selected }
exit $exitCode
