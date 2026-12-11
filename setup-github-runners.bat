@echo off
rem ===========================================================================
rem  setup-github-runners.bat  -  self-hosted GitHub Actions runners for THIS repo.
rem
rem  Double-click it (or run it from a terminal). It needs no administrator rights
rem  and never shows a UAC prompt: runners are plain background processes that
rem  start at your Windows logon, not Windows services.
rem
rem    setup-github-runners.bat              install, repair, start and verify (safe to re-run)
rem    setup-github-runners.bat /status      only report, change nothing
rem    setup-github-runners.bat /restart     stop and start this repo's runners
rem    setup-github-runners.bat /count 4     make sure at least 4 runners exist (orgs only)
rem    setup-github-runners.bat /keepawake   also stop Windows sleeping while on AC power
rem    setup-github-runners.bat /remove /yes unregister and delete this repo's runners
rem    setup-github-runners.bat /repo owner/name   target another repo than this folder's origin
rem    setup-github-runners.bat /force       also allow a PUBLIC repo (not recommended)
rem    setup-github-runners.bat /nopause     never wait for a key at the end
rem
rem  Where the runners live:
rem    repo owned by an organization -> a shared org-level pool (every org repo uses it)
rem    repo owned by a personal user -> one runner just for this repo
rem  Workflows use:  runs-on: [self-hosted, windows]
rem
rem  Needs: the GitHub CLI (gh) logged in with admin rights on the repo or org.
rem  Public repos are skipped: a public pull request could run code on this PC.
rem  Canonical copy: github-self-hosted-runner-tools. Keep every copy identical.
rem ===========================================================================
setlocal EnableExtensions
title GitHub runners
set "SRG_SELF=%~f0"
set "SRG_DIR=%~dp0"
set "SRG_MODE=install"
set "SRG_COUNT="
set "SRG_REPO="
set "SRG_FORCE="
set "SRG_YES="
set "SRG_KEEPAWAKE="
set "SRG_NOPAUSE="
set "SRG_DOUBLECLICK="
echo %cmdcmdline% | "%SystemRoot%\System32\find.exe" /i "%~nx0" >nul && set "SRG_DOUBLECLICK=1"

:parse
if "%~1"=="" goto :parsed
if /i "%~1"=="/status" (set "SRG_MODE=status") else if /i "%~1"=="/restart" (set "SRG_MODE=restart") else if /i "%~1"=="/remove" (set "SRG_MODE=remove") else if /i "%~1"=="/force" (set "SRG_FORCE=1") else if /i "%~1"=="/yes" (set "SRG_YES=1") else if /i "%~1"=="/keepawake" (set "SRG_KEEPAWAKE=1") else if /i "%~1"=="/nopause" (set "SRG_NOPAUSE=1") else if /i "%~1"=="/count" (
  set "SRG_COUNT=%~2"
  shift
) else if /i "%~1"=="/repo" (
  set "SRG_REPO=%~2"
  shift
) else if "%~1"=="/?" (
  goto :usage
) else (
  echo Unknown option: %~1
  goto :usage_err
)
shift
goto :parse
:parsed

rem Everything below the marker at the end of this file is PowerShell, run from memory.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t = Get-Content -LiteralPath $env:SRG_SELF -Raw; & ([scriptblock]::Create($t.Substring($t.LastIndexOf('#PS-BEGIN'))))"
set "RC=%errorlevel%"
echo.
if not "%RC%"=="0" echo Finished with exit code %RC%. Read the messages above; re-run this file to retry.
if defined SRG_DOUBLECLICK if not defined SRG_NOPAUSE pause
exit /b %RC%

:usage
echo.
echo Usage: setup-github-runners.bat [/status] [/restart] [/remove /yes] [/count N]
echo                                 [/keepawake] [/repo owner/name] [/force] [/nopause]
echo   no option   install, repair, start and verify this repo's runners (no UAC)
echo   /status     only report
echo   /restart    stop and start the runners
echo   /remove     unregister and delete the runners (needs /yes)
echo   /count N    at least N runners (organization repos, 1 to 20)
echo   /keepawake  stop Windows sleeping while on AC power
exit /b 0

:usage_err
call :usage
exit /b 1

#PS-BEGIN
$ErrorActionPreference = 'Stop'
$ProgressPreference    = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

$Mode   = $env:SRG_MODE
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$Cache  = Join-Path $env:LOCALAPPDATA 'github-runners'
$script:Failed = $false
$script:GhOk   = $false

# ---------------------------------------------------------------- output helpers
function Step([string]$m) { Write-Host ''; Write-Host "== $m" -ForegroundColor Cyan }
function Ok([string]$m)   { Write-Host '  [ok]   ' -NoNewline -ForegroundColor Green;  Write-Host $m }
function Info([string]$m) { Write-Host '  [..]   ' -NoNewline -ForegroundColor DarkGray; Write-Host $m }
function Warn([string]$m) { Write-Host '  [warn] ' -NoNewline -ForegroundColor Yellow; Write-Host $m }
function Bad([string]$m)  { Write-Host '  [FAIL] ' -NoNewline -ForegroundColor Red;    Write-Host $m; $script:Failed = $true }
function Die([string]$m)  { Bad $m; exit 1 }

# ---------------------------------------------------------------- native helpers
# Runs a native command without PowerShell turning its stderr into an error. Sets $script:GhOk.
function Invoke-Gh {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { $out = & gh @args 2>$null } finally { $ErrorActionPreference = $old }
    $script:GhOk = ($LASTEXITCODE -eq 0)
    return $out
}
function Get-GhJson {
    $out = Invoke-Gh @args
    if (-not $script:GhOk -or -not $out) { return $null }
    try { return (($out -join "`n") | ConvertFrom-Json) } catch { return $null }
}

# ---------------------------------------------------------------- banner and target
Write-Host ''
Write-Host '  GitHub self-hosted runners  (no admin rights, no UAC)' -ForegroundColor White
Write-Host '  -----------------------------------------------------' -ForegroundColor DarkGray

$dir = $env:SRG_DIR.TrimEnd('\')
$repo = $env:SRG_REPO
if (-not $repo) {
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $url = & git -C $dir remote get-url origin 2>$null } catch { $url = $null } finally { $ErrorActionPreference = $old }
    if ("$url" -match 'github\.com[:/]([^/]+)/([^/]+?)(\.git)?\s*$') { $repo = "$($Matches[1])/$($Matches[2])" }
}
if (-not $repo -or $repo -notmatch '^[^/\s]+/[^/\s]+$') {
    Die 'Cannot tell which GitHub repo this is. Run it from a clone with a GitHub "origin", or add /repo owner/name.'
}

$Count = 0
if ($env:SRG_COUNT) {
    if (-not [int]::TryParse($env:SRG_COUNT, [ref]$Count) -or $Count -lt 1 -or $Count -gt 20) { Die "/count needs a number from 1 to 20 (got '$env:SRG_COUNT')." }
}

# ---------------------------------------------------------------- GitHub sign-in
Step 'GitHub sign-in'
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    Die 'The GitHub CLI (gh) is not installed. Install it from https://cli.github.com (the per-user installer needs no admin), then run this file again.'
}
Invoke-Gh auth status --hostname github.com | Out-Null
if (-not $script:GhOk) {
    Info 'Not signed in to GitHub yet. Opening the browser login ...'
    & gh auth login --hostname github.com --git-protocol https --web --scopes 'repo,workflow,admin:org'
    if ($LASTEXITCODE -ne 0) { Die 'The GitHub login did not finish.' }
}
$user = (Invoke-Gh api user --jq .login) -join ''
Ok "Signed in as $user"

# ---------------------------------------------------------------- repo facts
Step "Repository $repo"
$info = Get-GhJson api "repos/$repo"
if (-not $info) { Die "GitHub does not show $repo to this login. Check the name and your access." }
$repo = $info.full_name
$isOrg = ($info.owner.type -eq 'Organization')
$ownerLogin = $info.owner.login
$repoName = $info.name
$vis = if ($info.private) { 'private' } else { 'PUBLIC' }
Ok "$repo is $vis, owned by $(if ($isOrg) { "the organization $ownerLogin" } else { "the user $ownerLogin" })"

if (-not $info.private -and -not $env:SRG_FORCE) {
    Warn 'This repository is public. A pull request from a stranger could run code on this PC through a self-hosted runner,'
    Warn 'and organization runner groups refuse public repositories anyway. Nothing was installed.'
    Warn 'Keep its workflows on GitHub-hosted runners (runs-on: ubuntu-latest). To override at your own risk, add /force.'
    exit 0
}
if ($info.fork -and -not $env:SRG_FORCE) {
    Warn 'This repository is a fork. Nothing was installed (add /force to override).'
    exit 0
}
if (-not $info.permissions.admin) { Die "Your login is not an admin of $repo, so GitHub will not issue runner tokens. Ask an owner to run this file." }

if ($isOrg) {
    $scopeUrl = "https://github.com/$ownerLogin"
    $api      = "orgs/$ownerLogin"
    $slug     = $ownerLogin.ToLower()
    $scopeTxt = "organization $ownerLogin (shared by all its repositories)"
    $need     = if ($Count -gt 0) { $Count } else { 3 }
    $scopeNeed = 'admin:org'
} else {
    $scopeUrl = "https://github.com/$repo"
    $api      = "repos/$repo"
    $slug     = $repoName.ToLower()
    $scopeTxt = "repository $repo"
    $need     = 1
    $scopeNeed = 'repo'
    if ($Count -gt 1) { Warn 'A personal repo only needs one runner; /count is ignored.' }
}

# ---------------------------------------------------------------- local runner discovery
function Get-RunnerProcs([string]$d) {
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        ($_.ExecutablePath -and $_.ExecutablePath.StartsWith("$d\", [StringComparison]::OrdinalIgnoreCase)) -or
        ($_.Name -eq 'powershell.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf("$d\keepalive.ps1", [StringComparison]::OrdinalIgnoreCase) -ge 0)
    }
}
function Test-Listener([string]$d) { [bool](Get-RunnerProcs $d | Where-Object { $_.Name -eq 'Runner.Listener.exe' }) }
function Test-Keepalive([string]$d) { [bool](Get-RunnerProcs $d | Where-Object { $_.Name -eq 'powershell.exe' }) }

# Runners already registered for this scope, in any folder this tool or older scripts used.
function Find-Runners {
    $roots = @()
    foreach ($p in @('C:\ar-*', 'C:\actions-runner*', (Join-Path $env:USERPROFILE 'actions-runner*'))) {
        $roots += @(Get-Item -Path $p -ErrorAction SilentlyContinue | Where-Object { $_.PSIsContainer })
    }
    $found = @()
    foreach ($r in ($roots | Sort-Object FullName -Unique)) {
        $rf = Join-Path $r.FullName '.runner'
        if (-not (Test-Path -LiteralPath $rf)) { continue }
        try { $j = Get-Content -LiteralPath $rf -Raw | ConvertFrom-Json } catch { continue }
        if (-not $j.gitHubUrl -or $j.gitHubUrl.TrimEnd('/') -ine $scopeUrl) { continue }
        $svc = $null
        $sf = Join-Path $r.FullName '.service'
        if (Test-Path -LiteralPath $sf) {
            $svcName = (Get-Content -LiteralPath $sf -Raw).Trim()
            $svc = Get-Service -Name $svcName -ErrorAction SilentlyContinue
        }
        $found += [pscustomobject]@{ Dir = $r.FullName; Name = $j.agentName; Service = $svc }
    }
    return $found
}

$all = @(Find-Runners)
# A runner installed as a Windows service needs admin to start; only count it if it already runs.
$usable = @($all | Where-Object { -not $_.Service -or $_.Service.Status -eq 'Running' })
foreach ($s in @($all | Where-Object { $_.Service -and $_.Service.Status -ne 'Running' })) {
    Warn "$($s.Name) in $($s.Dir) is a stopped Windows service (starting it needs admin). Ignored; new no-UAC runners are added instead."
}

# ---------------------------------------------------------------- status mode
function Get-GhRunners {
    $j = Get-GhJson api "$api/actions/runners?per_page=100"
    if ($j) { return @($j.runners) }
    return $null
}

function Show-Table($rows) {
    foreach ($r in $rows) {
        $color = if ($r.State -eq 'online' -or $r.State -eq 'busy') { 'Green' } else { 'Yellow' }
        Write-Host ('  {0,-34} ' -f $r.Name) -NoNewline
        Write-Host ('{0,-9}' -f $r.State) -NoNewline -ForegroundColor $color
        Write-Host (' {0}' -f $r.Dir) -ForegroundColor DarkGray
    }
}

function Get-RunnerRows($list, $remote) {
    foreach ($u in $list) {
        $g = $null
        if ($remote) { $g = @($remote | Where-Object { $_.name -ieq $u.Name })[0] }
        $state = if (-not $remote) { 'unknown' } elseif (-not $g) { 'missing' } elseif ($g.busy) { 'busy' } else { $g.status }
        $local = if (Test-Listener $u.Dir) { '' } else { ' (not running here)' }
        [pscustomobject]@{ Name = $u.Name; State = $state; Dir = "$($u.Dir)$local" }
    }
}

# ---------------------------------------------------------------- token + download helpers
function Get-Token([string]$kind) {
    $t = Invoke-Gh api -X POST "$api/actions/runners/$kind-token" --jq .token
    if ($script:GhOk -and $t) { return "$t".Trim() }
    Info "GitHub refused the token request. Adding the $scopeNeed permission to your gh login ..."
    & gh auth refresh --hostname github.com --scopes $scopeNeed
    $t = Invoke-Gh api -X POST "$api/actions/runners/$kind-token" --jq .token
    if ($script:GhOk -and $t) { return "$t".Trim() }
    Die "Could not get a runner $kind token for $scopeTxt. You must be an admin there and your gh login needs the $scopeNeed scope."
}

function Get-RunnerZip {
    New-Item -ItemType Directory -Force -Path $Cache | Out-Null
    $rel = Get-GhJson api repos/actions/runner/releases/latest
    if (-not $rel) { Die 'Could not read the latest actions/runner release from GitHub.' }
    $asset = @($rel.assets | Where-Object { $_.name -like 'actions-runner-win-x64-*.zip' })[0]
    if (-not $asset) { Die 'No Windows x64 package in the latest actions/runner release.' }
    $expected = ''
    if ($asset.digest) { $expected = $asset.digest -replace '^sha256:', '' }
    if (-not $expected -and $rel.body -match '<!-- BEGIN SHA win-x64 -->([0-9a-fA-F]{64})<!-- END SHA win-x64 -->') { $expected = $Matches[1] }
    if (-not $expected) { Die "GitHub published no SHA-256 for $($asset.name), so it was not installed." }
    $zip = Join-Path $Cache $asset.name
    if ((Test-Path -LiteralPath $zip) -and ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ieq $expected)) {
        Ok "Runner package $($rel.tag_name) already downloaded"
        return $zip
    }
    Info "Downloading $($asset.name) ($($rel.tag_name)) ..."
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ine $expected) {
        Remove-Item -LiteralPath $zip -Force
        Die "Checksum mismatch for $($asset.name). Nothing was installed."
    }
    Ok 'Download verified (SHA-256)'
    return $zip
}

# ---------------------------------------------------------------- start / stop
$KeepaliveScript = @'
# Written by setup-github-runners.bat. Keeps this folder's runner running; one instance only.
$ErrorActionPreference = 'Continue'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$created = $false
$mutex = New-Object System.Threading.Mutex($true, ('Local\srg-' + ($dir -replace '[^A-Za-z0-9]', '_')), [ref]$created)
if (-not $created) { exit 0 }
Set-Location -LiteralPath $dir
# "shell: bash" in a workflow must mean Git Bash, not WSL's System32\bash.exe: put Git first on PATH.
$git = Get-Command git.exe -ErrorAction SilentlyContinue
if ($git) {
    $root = Split-Path -Parent (Split-Path -Parent $git.Source)
    if (Test-Path -LiteralPath (Join-Path $root 'bin\bash.exe')) { $env:PATH = (Join-Path $root 'bin') + ';' + $env:PATH }
}
while ($true) {
    & (Join-Path $dir 'run.cmd')
    Start-Sleep -Seconds 15
}
'@

function Get-RunKeyName([string]$d) { 'GitHubRunner-' + (Split-Path -Leaf $d) }

function Stop-Runner([string]$d) {
    # Keepalive first, or it would start the runner again.
    Get-RunnerProcs $d | Where-Object { $_.Name -eq 'powershell.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Get-RunnerProcs $d | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Start-Runner([string]$d) {
    $ka = Join-Path $d 'keepalive.ps1'
    Set-Content -LiteralPath $ka -Value $KeepaliveScript -Encoding Ascii
    $val = "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ka`""
    New-ItemProperty -Path $RunKey -Name (Get-RunKeyName $d) -Value $val -PropertyType String -Force | Out-Null
    if (-not (Test-Keepalive $d) -and -not (Test-Listener $d)) {
        Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -WorkingDirectory $d `
            -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', $ka)
    }
}

# Unpacks (if needed) and registers one runner; replaces any stale registration of the same name.
function Register-Runner([string]$d, [string]$name, [string]$zip) {
    Stop-Runner $d
    if (-not (Test-Path -LiteralPath (Join-Path $d 'config.cmd'))) {
        New-Item -ItemType Directory -Force -Path $d | Out-Null
        Expand-Archive -LiteralPath $zip -DestinationPath $d -Force
    }
    foreach ($f in '.runner', '.credentials', '.credentials_rsaparams') {
        Remove-Item -LiteralPath (Join-Path $d $f) -Force -ErrorAction SilentlyContinue
    }
    $token = Get-Token 'registration'
    $cfg = @('--unattended', '--url', $scopeUrl, '--token', $token, '--name', $name, '--work', '_work', '--replace')
    if ($isOrg) { $cfg += @('--runnergroup', 'Default') }
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    Push-Location -LiteralPath $d
    try { & .\config.cmd @cfg | Out-Host; $rc = $LASTEXITCODE } finally { Pop-Location; $ErrorActionPreference = $old }
    if ($rc -ne 0) { Bad "Registering $name failed (config.cmd exit $rc)."; return $false }
    return $true
}

# ---------------------------------------------------------------- remove
if ($Mode -eq 'remove') {
    Step "Removing the runners of $scopeTxt from this PC"
    $mine = @($usable | Where-Object { -not $_.Service })
    if ($mine.Count -eq 0) { Ok 'No runner of this scope is installed here. Nothing to remove.'; exit 0 }
    if ($isOrg) { Warn "These runners are shared by every repository of $ownerLogin." }
    $mine | ForEach-Object { Info "$($_.Name)  $($_.Dir)" }
    if (-not $env:SRG_YES) { Die 'Add /yes to confirm the removal.' }
    $token = Get-Token 'remove'
    foreach ($u in $mine) {
        Stop-Runner $u.Dir
        Remove-ItemProperty -Path $RunKey -Name (Get-RunKeyName $u.Dir) -ErrorAction SilentlyContinue
        $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        Push-Location -LiteralPath $u.Dir
        try { & .\config.cmd remove --token $token | Out-Host; $rc = $LASTEXITCODE } finally { Pop-Location; $ErrorActionPreference = $old }
        if ($rc -ne 0) { Bad "Could not unregister $($u.Name)."; continue }
        try { Remove-Item -LiteralPath $u.Dir -Recurse -Force; Ok "$($u.Name) removed and $($u.Dir) deleted" }
        catch { Warn "$($u.Name) is unregistered but $($u.Dir) could not be deleted: $($_.Exception.Message)" }
    }
    if ($script:Failed) { exit 1 }
    exit 0
}

# ---------------------------------------------------------------- restart
if ($Mode -eq 'restart') {
    Step 'Restarting the runners'
    foreach ($u in ($usable | Where-Object { -not $_.Service })) { Stop-Runner $u.Dir; Start-Runner $u.Dir; Ok "$($u.Name) restarted" }
}

# ---------------------------------------------------------------- install / repair
$zip = $null
if ($Mode -eq 'install') {
    Step "Runners for $scopeTxt"
    $remote = Get-GhRunners
    Info "$($usable.Count) runner(s) already installed here, $need wanted"

    # Heal: registered locally but unknown to GitHub (removed on the website, or token revoked).
    foreach ($u in $usable) {
        if ($remote -and -not ($remote | Where-Object { $_.name -ieq $u.Name }) -and -not $u.Service) {
            Warn "$($u.Name) is no longer registered on GitHub. Registering it again."
            if (-not $zip) { $zip = Get-RunnerZip }
            if (Register-Runner $u.Dir $u.Name $zip) { Ok "$($u.Name) registered again" }
        }
    }

    $missing = $need - $usable.Count
    $n = 1
    while ($missing -gt 0) {
        $d = "C:\ar-$slug-$n"
        $n++
        if (Test-Path -LiteralPath (Join-Path $d '.runner')) { continue }
        if (-not $zip) { $zip = Get-RunnerZip }
        $name = "$env:COMPUTERNAME-$slug-$($n - 1)"
        Step "Installing $name in $d"
        if (Register-Runner $d $name $zip) {
            Ok "$name registered"
            $usable += [pscustomobject]@{ Dir = $d; Name = $name; Service = $null }
        }
        $missing--
    }
    foreach ($u in $usable) { if (-not $u.Service) { Start-Runner $u.Dir } }
}

# ---------------------------------------------------------------- verify
Step 'Checking GitHub'
$mine = @($usable | Where-Object { $_.Name })
if ($mine.Count -eq 0) {
    Warn "No runner is installed for $scopeTxt. Run this file without /status to install one."
    exit 2
}
$remote = $null
$online = 0
$deadline = (Get-Date).AddSeconds($(if ($Mode -eq 'status') { 3 } else { 60 }))
do {
    $remote = Get-GhRunners
    if ($remote) { $online = @($mine | Where-Object { $n = $_.Name; $remote | Where-Object { $_.name -ieq $n -and $_.status -eq 'online' } }).Count }
    if ($online -ge $mine.Count) { break }
    Start-Sleep -Seconds 3
} while ((Get-Date) -lt $deadline)

Show-Table (Get-RunnerRows $mine $remote)
if ($online -ge $mine.Count) { Ok "All $online runner(s) are online" }
elseif ($online -gt 0)       { Warn "$online of $($mine.Count) runner(s) online; the rest need a moment or a look at their _diag folder" }
else                         { Bad 'No runner is online. Look at the newest file in <runner folder>\_diag, or sign in to Windows as the account that installed them.' }

if ($isOrg -and $remote) {
    $groups = Get-GhJson api "$api/actions/runner-groups?per_page=100"
    if ($groups) {
        $def = @($groups.runner_groups | Where-Object { $_.default })[0]
        if ($def -and $def.visibility -eq 'selected') {
            Warn "The Default runner group only serves selected repositories. Open https://github.com/organizations/$ownerLogin/settings/actions/runner-groups and allow $repoName."
        }
    }
}

# ---------------------------------------------------------------- workflows
Step 'Workflows in this folder'
$wfDir = Join-Path $dir '.github\workflows'
$wfs = @(Get-ChildItem -LiteralPath $wfDir -Include *.yml, *.yaml -Recurse -ErrorAction SilentlyContinue)
if ($wfs.Count -eq 0) { Info 'No workflow files here.' }
else {
    $hosted = @($wfs | Where-Object { (Get-Content -LiteralPath $_.FullName -Raw) -notmatch 'self-hosted' })
    if ($hosted.Count -eq 0) { Ok "All $($wfs.Count) workflow file(s) use self-hosted runners" }
    else {
        foreach ($w in $hosted) { Warn "$($w.Name) still runs on a GitHub-hosted runner. Use:  runs-on: [self-hosted, windows]" }
    }
}

# ---------------------------------------------------------------- sleep
Step 'Power'
$ac = $null
$old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
try { $q = (& powercfg /q SCHEME_CURRENT SUB_SLEEP STANDBYIDLE 2>$null) -join "`n" } finally { $ErrorActionPreference = $old }
# powercfg's labels are localized; the last two hex values are the AC then DC settings in any language.
$hex = [regex]::Matches("$q", '0x([0-9a-fA-F]{8})')
if ($hex.Count -ge 2) { $ac = [Convert]::ToInt64($hex[$hex.Count - 2].Groups[1].Value, 16) }
if ($env:SRG_KEEPAWAKE -and $Mode -ne 'status') {
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & powercfg /change standby-timeout-ac 0 2>$null | Out-Null; $prc = $LASTEXITCODE } finally { $ErrorActionPreference = $old }
    if ($prc -eq 0) { Ok 'Windows will no longer sleep while on AC power'; $ac = 0 } else { Warn 'Windows refused to change the sleep setting. Change it in Settings > System > Power.' }
}
if ($ac -eq $null) { Info 'Could not read the sleep setting.' }
elseif ($ac -eq 0) { Ok 'This PC does not sleep on AC power, so jobs will not wait for it to wake' }
else { Warn ("This PC sleeps after {0} min on AC power; jobs wait while it sleeps. Run this file with /keepawake to fix it." -f [math]::Round($ac / 60)) }

# ---------------------------------------------------------------- summary
Write-Host ''
if ($script:Failed -or $online -eq 0) { Write-Host '  Not ready. See the [FAIL] lines above.' -ForegroundColor Red; exit 1 }
Write-Host "  Ready. Runners start at your Windows logon and stop when you sign out." -ForegroundColor Green
Write-Host '  In workflows:  runs-on: [self-hosted, windows]' -ForegroundColor Green
Write-Host '  Check later:   setup-github-runners.bat /status' -ForegroundColor DarkGray
exit 0
