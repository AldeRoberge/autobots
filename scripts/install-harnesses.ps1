<#
Installs the coding-agent harnesses on a Windows machine: Claude Code, Gemini CLI, Qwen Code, Codex CLI, Antigravity CLI, opencode, Aider.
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

After installing, an interactive guide walks through (1) API keys for the .env file and (2) signing in to each tool.
For each key, either paste it (shown as *) or just copy it in your browser: the clipboard is watched and a key that
looks right is picked up automatically (then the clipboard is cleared). Press Tab to open the page where the key is
made, Enter on an empty line to skip or keep what is already set. Keys are only written to .env (which must be
gitignored), never printed in full.

Exit code: 0 all good, 1 something missing or failed, 2 bad arguments.
Sign-in is still yours to do afterwards. Nothing here handles secrets.
#>
[CmdletBinding()]
param(
  [string[]]$Only,
  [switch]$Update,
  [switch]$Check,
  [switch]$NoGuide,
  [switch]$GuideOnly
)
# "-Only aider,gemini" arrives as one string when started with powershell -File, so split on commas.
if ($Only) { $Only = @($Only | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ }) }
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
# Windows PowerShell 5.1 may default to old TLS, which the download hosts refuse.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$npmBin = Join-Path $env:APPDATA 'npm'
$localBin = Join-Path $env:USERPROFILE '.local\bin'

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

function Ensure-Node {
  if (Get-Command npm -ErrorAction SilentlyContinue) { return $true }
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
  npm install -g $package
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
function Install-Antigravity {
  try { Invoke-RestMethod https://antigravity.google/cli/install.ps1 | Invoke-Expression; Update-SessionPath; return $true }
  catch { Write-Warning "  Antigravity CLI install failed: $_ (see https://antigravity.google/docs/getting-started for the current installer)"; return $false }
}
function Update-Antigravity($h) {
  $found = Find-Tool $h
  & $found.Path update
  return ($LASTEXITCODE -eq 0)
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
  @{ Name = 'claude'; Cmd = 'claude'; Label = 'Claude Code'; Folders = @($localBin)
     Install = { param($h) Install-Claude }
     Update  = { param($h) Update-Claude $h } },
  @{ Name = 'gemini'; Cmd = 'gemini'; Label = 'Gemini CLI'; Folders = @($npmBin)
     Install = { param($h) Install-Npm '@google/gemini-cli' }
     Update  = { param($h) Install-Npm '@google/gemini-cli@latest' } },
  @{ Name = 'qwen'; Cmd = 'qwen'; Label = 'Qwen Code'; Folders = @($npmBin)
     Install = { param($h) Install-Npm '@qwen-code/qwen-code' }
     Update  = { param($h) Install-Npm '@qwen-code/qwen-code@latest' } },
  @{ Name = 'codex'; Cmd = 'codex'; Label = 'Codex CLI'; Folders = @($npmBin)
     Install = { param($h) Install-Npm '@openai/codex' }
     Update  = { param($h) Install-Npm '@openai/codex@latest' } },
  @{ Name = 'antigravity'; Cmd = 'agy'; Label = 'Antigravity CLI'; Folders = @($localBin)
     Install = { param($h) Install-Antigravity }
     Update  = { param($h) Update-Antigravity $h } },
  @{ Name = 'opencode'; Cmd = 'opencode'; Label = 'opencode'; Folders = @($npmBin)
     Install = { param($h) Install-Npm 'opencode-ai' }
     Update  = { param($h) Install-Npm 'opencode-ai@latest' } },
  @{ Name = 'aider'; Cmd = 'aider'; Label = 'Aider'; Folders = @($localBin)
     Install = { param($h) Install-Aider }
     Update  = { param($h) Update-Aider } }
)

# ---------------------------------------------------------------------------------------------------------------
# Guide: .env keys and sign-in
# ---------------------------------------------------------------------------------------------------------------
function Test-Interactive {
  try { return ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected) } catch { return $false }
}

function Ask-YesNo([string]$question, [bool]$default) {
  $hint = if ($default) { '[Y/n]' } else { '[y/N]' }
  Write-Host "$question $hint " -NoNewline
  while ($true) {
    $k = [Console]::ReadKey($true)
    if ($k.Key -eq 'Enter') { Write-Host $(if ($default) { 'yes' } else { 'no' }); return $default }
    if ($k.KeyChar -eq 'y' -or $k.KeyChar -eq 'Y') { Write-Host 'yes'; return $true }
    if ($k.KeyChar -eq 'n' -or $k.KeyChar -eq 'N') { Write-Host 'no'; return $false }
  }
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
    Write-Host "Created $path"
  }
  return $true
}

# Waits for a key. Returns $null to skip/keep, else the value. Works by typing/pasting (masked) OR by copying the key
# somewhere: the clipboard is polled and a value matching the expected shape is picked up.
function Read-Secret($spec, [string]$existing) {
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
        if ($v -match '[\s"''#]') { Write-Host '  That has spaces or quotes, which a key never has. Try again.'; $buf.Clear() | Out-Null; continue }
        if ($v -notmatch $spec.Pattern) {
          if (-not (Ask-YesNo "  That does not look like a $($spec.Label) ($($spec.Shape)). Use it anyway?" $false)) { $buf.Clear() | Out-Null; Write-Host '  Paste or copy it again, or press Enter to skip.'; continue }
        }
        return $v
      } elseif ($k.Key -eq 'Backspace') {
        if ($buf.Length -gt 0) { $buf.Length = $buf.Length - 1; Write-Host "`b `b" -NoNewline }
      } elseif ($k.Key -eq 'Tab') {
        if ($spec.Url) { try { Start-Process $spec.Url } catch {} }
      } elseif ($k.KeyChar -ge ' ') {
        [void]$buf.Append($k.KeyChar); Write-Host '*' -NoNewline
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
            Write-Host "  Found a value in your clipboard ($(Get-Tail $c))."
            if ($spec.Strong -or (Ask-YesNo '  Use it?' $true)) {
              if ($spec.Strong) { Write-Host "  Looks like a $($spec.Label), picked up. (Clipboard cleared.)" }
              Clear-ClipSafe
              return $c
            }
          }
          $baseline = $clip
        }
      }
    }
  }
}

$keySpecs = @(
  @{ Key = 'GITHUB_TOKEN'; Label = 'GitHub token'; Url = 'https://github.com/settings/personal-access-tokens/new'
     Pattern = '^(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|gho_[A-Za-z0-9]{30,})$'; Strong = $true; Shape = 'starts with ghp_ or github_pat_'
     Help = 'Used by the GitHub module. Fine-grained token with repository read + actions read.' },
  @{ Key = 'GEMINI_API_KEY'; Label = 'Gemini API key'; Url = 'https://aistudio.google.com/apikey'
     Pattern = '^AIza[0-9A-Za-z_\-]{30,}$'; Strong = $true; Shape = 'starts with AIza'
     Help = 'Free provider (Google AI Studio). Click Create API key.' },
  @{ Key = 'GROQ_API_KEY'; Label = 'Groq API key'; Url = 'https://console.groq.com/keys'
     Pattern = '^gsk_[A-Za-z0-9]{30,}$'; Strong = $true; Shape = 'starts with gsk_'
     Help = 'Free provider. Create API Key.' },
  @{ Key = 'OPENROUTER_API_KEY'; Label = 'OpenRouter API key'; Url = 'https://openrouter.ai/settings/keys'
     Pattern = '^sk-or-[A-Za-z0-9_\-]{30,}$'; Strong = $true; Shape = 'starts with sk-or-'
     Help = 'Free provider (free models). Create Key.' },
  @{ Key = 'GITHUB_MODELS_TOKEN'; Label = 'GitHub Models token'; Url = 'https://github.com/settings/personal-access-tokens/new'
     Pattern = '^(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})$'; Strong = $true; Shape = 'starts with ghp_ or github_pat_'
     Help = 'Free provider (GitHub Models). Fine-grained token, no repositories, Account permission Models: Read.' },
  @{ Key = 'DEEPSEEK_API_KEY'; Label = 'DeepSeek API key'; Url = 'https://platform.deepseek.com/api_keys'
     Pattern = '^sk-[A-Za-z0-9]{20,}$'; Strong = $false; Shape = 'starts with sk-'
     Help = 'Cheap, NOT free once the signup grant is used. Skip it to stay on free providers only.' },
  @{ Key = 'ZAI_API_KEY'; Label = 'Z.ai API key'; Url = 'https://z.ai/manage-apikey/apikey-list'
     Pattern = '^[A-Za-z0-9._\-]{20,}$'; Strong = $false; Shape = '20+ letters, digits, dots or dashes'
     Help = 'Free provider. Create a new API key.' },
  @{ Key = 'CLOUDFLARE_ACCOUNT_ID'; Label = 'Cloudflare account ID'; Url = 'https://dash.cloudflare.com/'
     Pattern = '^[0-9a-f]{32}$'; Strong = $true; Shape = '32 hex characters'
     Help = 'Free provider (Workers AI). On the dashboard home, copy the Account ID next to your account name.' },
  @{ Key = 'CLOUDFLARE_AI_TOKEN'; Label = 'Cloudflare AI token'; Url = 'https://dash.cloudflare.com/profile/api-tokens'
     Pattern = '^[A-Za-z0-9_\-]{30,}$'; Strong = $false; Shape = '30+ letters, digits, _ or -'
     Help = 'Create Token, use the "Workers AI" template.' }
)

function Start-KeysGuide {
  $envPath = Get-EnvPath
  Write-Host "`n== API keys for $envPath"
  Write-Host 'Each key is optional: a provider stays off until its key is set. For each one you can:'
  Write-Host '  - press Tab to open the page where the key is made, then COPY the key: it is picked up from the clipboard by itself'
  Write-Host '  - or paste/type it here (shown as *), then press Enter'
  Write-Host '  - or press Enter on an empty line to skip (or keep what is already set)'
  if (-not (Initialize-EnvFile $envPath)) { return }
  $saved = 0
  foreach ($spec in $keySpecs) {
    $existing = Read-EnvValue $envPath $spec.Key
    Write-Host ''
    Write-Host "$($spec.Key)  -  $($spec.Help)"
    if ($existing) { Write-Host "  Already set ($(Get-Tail $existing)). Paste a new one to replace it, or press Enter to keep." }
    else { Write-Host '  Not set. Tab = open page, copy the key, or paste it. Enter = skip.' }
    Write-Host '  > ' -NoNewline
    $value = Read-Secret $spec $existing
    if ($null -eq $value) { Write-Host '  Kept as is.'; continue }
    try { Set-EnvValue $envPath $spec.Key $value; $saved++; Write-Host "  Saved $($spec.Key) ($(Get-Tail $value))." }
    catch { Write-Warning "  Could not write .env: $_" }
  }
  Write-Host "`n$saved key(s) saved to $envPath"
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
                Say = 'Antigravity starts and opens a browser page. Sign in with Google, then type /quit to come back here. It keeps the sign-in in the system keyring, so this guide cannot tell afterwards whether it worked: if a task later says agy is not signed in, run agy once again. To use it for tasks, add "antigravity" to engines.order in data/config.json.' }
  opencode = @{ Args = @('auth', 'login'); Optional = $true
                Say = 'Optional: the free engine here gives opencode its keys from .env, so you only need this to use opencode by itself. Pick a provider and paste its key.' }
}

function Start-LoginGuide($harnessList) {
  Write-Host "`n== Sign in to each tool"
  Write-Host 'Each tool opens its own sign-in. Come back to this window when it finishes.'
  foreach ($h in $harnessList) {
    if ($h.Name -eq 'aider') { Write-Host "`nAider: no sign-in. It uses API keys (GEMINI_API_KEY, GROQ_API_KEY, ... set above) from the environment."; continue }
    $step = $loginSteps[$h.Name]
    if (-not $step) { continue }
    $t = Show-Tool $h
    if (-not ($t.Found -and $t.Works)) { Write-Host "`n$($h.Label): not installed, skipping."; continue }
    Write-Host "`n$($h.Label)"
    if (Test-SignedIn $h.Name) {
      if (-not (Ask-YesNo '  Looks signed in already. Sign in again?' $false)) { continue }
    } elseif ($step.Optional) {
      if (-not (Ask-YesNo '  Not signed in. Set it up now?' $false)) { continue }
    } else {
      Write-Host '  Not signed in.'
    }
    Write-Host "  $($step.Say)"
    Write-Host '  Press Enter to start (or S to skip).' -NoNewline
    $k = [Console]::ReadKey($true); Write-Host ''
    if ($k.KeyChar -eq 's' -or $k.KeyChar -eq 'S') { Write-Host '  Skipped.'; continue }
    try { & $t.Path @($step.Args) } catch { Write-Warning "  $($h.Label) could not start: $_" }
    if (Test-SignedIn $h.Name) { Write-Host "  $($h.Label): signed in." }
    else { Write-Host "  $($h.Label): could not confirm a sign-in. Run $($h.Cmd) $($step.Args -join ' ') again later if needed." }
  }
}

function Start-Guide($harnessList) {
  if (-not (Test-Interactive)) { Write-Host "`nNot an interactive terminal, so the keys and sign-in guide is skipped. Run with -GuideOnly in a normal window."; return }
  if (Ask-YesNo "`nSet up API keys in .env now?" $true) { Start-KeysGuide }
  if (Ask-YesNo "`nSign in to the tools now?" $true) { Start-LoginGuide $harnessList }
  Write-Host "`nGuide finished. Re-run any time with: -GuideOnly"
}

Update-SessionPath
$names = @($harnesses | ForEach-Object { $_.Name })
$selected = @($harnesses | Where-Object { -not $Only -or $Only -contains $_.Name })
if (-not $selected.Count) {
  Write-Host "Nothing matches -Only. Choose from: $($names -join ', ')"
  exit 2
}
$unknown = @($Only | Where-Object { $_ -and ($names -notcontains $_) })
if ($unknown.Count) { Write-Warning "Ignoring unknown name(s): $($unknown -join ', ')" }

$exitCode = 0
$online = $true
if (-not $Check -and -not $GuideOnly) {
  $online = Test-Online
  if (-not $online) { Write-Warning 'No internet connection (could not reach registry.npmjs.org). Only detection will run; installs are skipped.' }
}

$rows = @()
foreach ($h in @(if (-not $GuideOnly) { $selected })) {
  $before = Show-Tool $h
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
      if ($needInstall) { Write-Host "`n== Installing $($h.Label)"; $ok = & $h.Install $h; $verb = 'installed now' }
      else { Write-Host "`n== Updating $($h.Label)"; $ok = & $h.Update $h; $verb = 'updated' }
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
  Write-Host ''
  $rows | Format-Table -AutoSize -Wrap
  $bad = @($rows | Where-Object { $_.Result -like 'FAILED*' -or $_.Result -eq 'missing' -or $_.Result -eq 'found but does not run' })
  if ($bad.Count) {
    $exitCode = 1
    Write-Host "$($bad.Count) tool(s) not ready: $(($bad | ForEach-Object { $_.Tool }) -join ', ')."
    if (-not $Check) { Write-Host 'Read the messages above, fix the cause, and run this again; finished tools are skipped.' }
  }
  if (@($rows | Where-Object { $_.Result -eq 'installed, but not on PATH' }).Count) { Write-Host 'Some tools are not on PATH in this terminal. Open a new terminal.' }
}

if (-not $Check -and -not $NoGuide) { Start-Guide $selected }
exit $exitCode
