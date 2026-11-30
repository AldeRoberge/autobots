<#
.SYNOPSIS
  Deploy the optional read-only autobots dashboard (Cloudflare Worker in worker\) to your own domain, at the URL in
  AUTOBOTS_SITE_URL (environment or .env), e.g. https://example.com/autobots. Once set up, run.bat redeploys it on
  its own when worker\ or ui\ change. See docs/hosting.md.

.DESCRIPTION
  Every step is skipped when already done, and nothing in the repo is changed except by a fast-forward pull:
    0. fetches from the remote and, when the current branch is only behind, fast-forwards it (git pull --ff-only)
       so what gets deployed is the latest. It never pulls over uncommitted changes or a branch that has its own
       commits (diverged): it warns, and deploys what is checked out.
    1. installs wrangler in worker\ and checks the Cloudflare login
    2. finds or creates the KV namespace "autobots-snapshot" (looked up by name each time, so no id is committed)
    3. `wrangler deploy` (routes from AUTOBOTS_SITE_URL), with the namespace id and routes in worker\wrangler.local.toml
       (gitignored)
    4. secrets, only the ones the Worker does not have yet:
         INGEST_TOKEN    generated, and saved as publish.url / publish.token in data\config.json so the runner pushes
         SESSION_SECRET  generated, never shown
         ALLOWED_EMAILS  publish.allowedEmails in data\config.json, else the email of your Cloudflare login
         GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   from the newest client_secret*.json in Downloads, or -ClientJson
    5. checks that the site answers with the sign-in page
  It records what it deployed in data\worker-deploy.json, so run.bat redeploys only when worker\ or ui\ changed.

  The one thing no script can do: Google only accepts redirect URIs added in its console. If the Google client does
  not list <site>/auth/callback yet, this script says so (and, when run by hand, opens the
  console page with the URI on your clipboard).

.PARAMETER SiteUrl     Where to deploy, e.g. https://example.com/autobots. Default: AUTOBOTS_SITE_URL, then publish.url.
.PARAMETER Guide       Walk through setting up Google sign-in: opens the Google console, puts the redirect URI on the
                       clipboard, waits for the downloaded client JSON and finishes the setup. run.bat offers this.
.PARAMETER Auto        Never prompt and never fail loudly: for run.bat. Missing pieces are reported and skipped.
.PARAMETER Rotate      Set the secrets again even if they exist (signs everyone out; the runner gets the new token).
.PARAMETER ClientJson  Path to the downloaded client_secret_*.json.
.PARAMETER DryRun      Bundle the Worker and print what would happen; change nothing (fetches, but never pulls).
.PARAMETER NoPull      Deploy what is checked out without fetching or pulling.
#>
[CmdletBinding()]
param(
  [string]$SiteUrl = '',
  [switch]$Guide,
  [switch]$Auto,
  [switch]$Rotate,
  [string]$ClientJson = '',
  [switch]$DryRun,
  [switch]$NoPull
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$RepoRoot   = Split-Path -Parent $PSScriptRoot
$WorkerDir  = Join-Path $RepoRoot 'worker'
$TomlPath   = Join-Path $WorkerDir 'wrangler.toml'
$LocalToml  = Join-Path $WorkerDir 'wrangler.local.toml'
$DataDir    = Join-Path $RepoRoot 'data'
$ConfigPath = Join-Path $DataDir 'config.json'
$StatePath  = Join-Path $DataDir 'worker-deploy.json'
$KvTitle    = 'autobots-snapshot'
$Utf8NoBom  = New-Object System.Text.UTF8Encoding($false)

. (Join-Path $PSScriptRoot 'lib\worker-fingerprint.ps1')
. (Join-Path $PSScriptRoot 'lib\site-url.ps1')
if (-not $SiteUrl) { $SiteUrl = Get-AutobotsSiteUrl $RepoRoot }
$SiteUrl    = $SiteUrl.Trim().TrimEnd('/')
$Redirect   = "$SiteUrl/auth/callback"

function Ok([string]$t)   { Write-Host '  [ ok ] ' -ForegroundColor Green -NoNewline; Write-Host $t }
function Warn([string]$t) { Write-Host '  [warn] ' -ForegroundColor Yellow -NoNewline; Write-Host $t }
function Step([string]$t) { if (-not $Auto) { Write-Host ''; Write-Host ('  > ' + $t) -ForegroundColor Cyan } }
function Fail([string]$t) { throw $t }

function New-Secret {
  $b = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return ([Convert]::ToBase64String($b)).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

# Runs wrangler in worker\ and returns its output lines; throws with the tail of the output on failure.
function Invoke-Wrangler([string[]]$WranglerArgs, [string]$InputText = $null, [switch]$AllowFail) {
  Push-Location -LiteralPath $WorkerDir
  try {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    if ($null -ne $InputText) { $out = $InputText | & npx --no-install wrangler @WranglerArgs 2>&1 }
    else { $out = & npx --no-install wrangler @WranglerArgs 2>&1 }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
  } finally { Pop-Location }
  $lines = @($out | ForEach-Object { "$_" })
  if ($code -ne 0 -and -not $AllowFail) {
    $tail = ($lines | Where-Object { $_ -notmatch 'Proxy environment|telemetry' } | Select-Object -Last 8) -join "`n         "
    Fail ("wrangler " + ($WranglerArgs -join ' ') + " failed (exit $code):`n         $tail")
  }
  return $lines
}

# JSON from wrangler output that may have warning lines around it.
function From-WranglerJson([string[]]$Lines) {
  $text = $Lines -join "`n"
  $start = $text.IndexOfAny([char[]]'[{')
  if ($start -lt 0) { return $null }
  try { return $text.Substring($start) | ConvertFrom-Json } catch { return $null }
}

# `secret bulk` reads JSON on stdin, so the trailing newline PowerShell adds when piping is not part of a value.
function Set-WorkerSecrets([hashtable]$Values) {
  if ($Values.Count -eq 0) { return }
  if ($DryRun) { Ok ('would set ' + (($Values.Keys | Sort-Object) -join ', ')); return }
  Invoke-Wrangler @('secret', 'bulk', '--config', 'wrangler.local.toml') ($Values | ConvertTo-Json -Compress) | Out-Null
  Ok ('set ' + (($Values.Keys | Sort-Object) -join ', '))
}

# Runs git in the repo; returns @{ Code; Lines }. Never throws (git writes progress and hints to stderr).
function Invoke-Git([string[]]$GitArgs) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { $out = & git -C $RepoRoot @GitArgs 2>&1; $code = $LASTEXITCODE }
  catch { $out = @("$_"); $code = 1 }
  finally { $ErrorActionPreference = $prev }
  return @{ Code = $code; Lines = @($out | ForEach-Object { "$_".Trim() } | Where-Object { $_ }) }
}

# Brings the checked-out branch up to date with its upstream when that is safe: only a fast-forward, only on a clean
# tree. Anything else is a warning (also listed at the end), and the deploy goes on with what is checked out.
function Sync-WithRemote {
  if ($NoPull) { Ok 'skipped (-NoPull)'; return }
  # Unattended runs must not sit on a credential prompt.
  if ($Auto) { $env:GIT_TERMINAL_PROMPT = '0' }
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Warn 'git is not on PATH: deploying what is checked out'; return }
  $branch = Invoke-Git @('symbolic-ref', '--quiet', '--short', 'HEAD')
  if ($branch.Code -ne 0) { Warn 'not on a branch (detached HEAD): deploying what is checked out'; return }
  $name = $branch.Lines[0]
  $up = Invoke-Git @('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}')
  if ($up.Code -ne 0) { Warn "branch $name has no upstream: deploying what is checked out"; return }
  $upstream = $up.Lines[0]

  $fetch = Invoke-Git @('fetch', '--quiet')
  if ($fetch.Code -ne 0) {
    $why = ($fetch.Lines | Select-Object -Last 1)
    $script:result.notes += "could not fetch from the remote ($why); deployed $name as it was"
    Warn "could not fetch: $why"; return
  }
  $counts = Invoke-Git @('rev-list', '--left-right', '--count', "HEAD...$upstream")
  if ($counts.Code -ne 0 -or $counts.Lines.Count -eq 0) { Warn "could not compare $name with $upstream"; return }
  $parts = $counts.Lines[0] -split '\s+'
  $ahead = [int]$parts[0]; $behind = [int]$parts[1]

  if ($behind -eq 0) {
    if ($ahead -gt 0) { Ok "$name is up to date with $upstream ($ahead local commit(s) not pushed)" }
    else { Ok "$name is up to date with $upstream" }
    return
  }
  if ($ahead -gt 0) {
    $msg = "$name has diverged from $upstream ($ahead local, $behind remote commit(s)): not pulled, deployed the local code. Merge or rebase it by hand"
    $script:result.notes += $msg; Warn $msg; return
  }
  $dirty = Invoke-Git @('status', '--porcelain', '--untracked-files=no')
  if ($dirty.Code -ne 0 -or $dirty.Lines.Count -gt 0) {
    $files = ($dirty.Lines | Select-Object -First 5 | ForEach-Object { $_.Substring([Math]::Min(3, $_.Length)) }) -join ', '
    $msg = "$name is $behind commit(s) behind $upstream, but has uncommitted changes ($files): not pulled, deployed the local code. Commit or stash them, then pull"
    $script:result.notes += $msg; Warn $msg; return
  }
  if ($DryRun) { Ok "would pull $behind commit(s) from $upstream (fast-forward)"; return }
  $pull = Invoke-Git @('pull', '--ff-only', '--quiet')
  if ($pull.Code -ne 0) {
    $msg = "git pull --ff-only failed (" + ($pull.Lines | Select-Object -Last 1) + "): deployed the local code"
    $script:result.notes += $msg; Warn $msg; return
  }
  Ok "pulled $behind commit(s) from $upstream"
}

function Read-Config {
  if (-not (Test-Path -LiteralPath $ConfigPath)) { return (New-Object PSObject) }
  try { return ([IO.File]::ReadAllText($ConfigPath) | ConvertFrom-Json) } catch { Fail "$ConfigPath is not valid JSON." }
}
function Get-Prop($obj, [string]$name) { if ($null -ne $obj -and $obj.PSObject.Properties.Name -contains $name) { return $obj.$name } return $null }

# The Google client JSON with a Web application client, or $null.
function Read-ClientJson([string]$Path) {
  try { $c = Get-Prop ([IO.File]::ReadAllText($Path) | ConvertFrom-Json) 'web' } catch { return $null }
  if ($null -eq $c -or -not (Get-Prop $c 'client_id') -or -not (Get-Prop $c 'client_secret')) { return $null }
  return $c
}

# Step by step, in the console: open Google, add the redirect URI, download the JSON. Waits for the file to land in
# Downloads and returns the client, or $null if you skip (press Q) or nothing arrives within 15 minutes.
function Invoke-SigninGuide {
  $dl = Join-Path $env:USERPROFILE 'Downloads'
  $lines = @(
    "$SiteUrl signs you in with Google. It needs an OAuth client,",
    'and Google only lets you set that up in its console. About 2 minutes:',
    '',
    '  1. Your browser opens Google Cloud, APIs & Services, Credentials.',
    '  2. Click your OAuth 2.0 client, or create one:',
    '     Create credentials > OAuth client ID > Web application.',
    '  3. Under "Authorized redirect URIs" click Add URI and paste (Ctrl+V):',
    "       $Redirect",
    '  4. Click Save. Then click "Download JSON" (on the client page, or the',
    '     download icon on its row) and save it to Downloads.',
    '     Google may show the secret only once. If there is no Download JSON,',
    '     click "Add secret" and press P here to paste the client ID and secret.',
    '',
    'This window waits for that file and finishes the setup by itself.'
  )
  $w = 0; foreach ($l in $lines) { if ($l.Length -gt $w) { $w = $l.Length } }
  Write-Host ''
  Write-Host ('  .-- Set up sign-in ' + ('-' * ($w - 15)) + '.') -ForegroundColor Cyan
  foreach ($l in $lines) { Write-Host '  | ' -ForegroundColor Cyan -NoNewline; Write-Host $l.PadRight($w + 1) -NoNewline; Write-Host '|' -ForegroundColor Cyan }
  Write-Host ("  '" + ('-' * ($w + 3)) + "'") -ForegroundColor Cyan
  Write-Host ''
  $null = Read-Host '  Press Enter to open the Google console (the redirect URI goes on your clipboard)'
  try { Set-Clipboard -Value $Redirect } catch { }
  Start-Process 'https://console.cloud.google.com/apis/credentials'
  $since = (Get-Date).AddSeconds(-5)
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $frames = @('|', '/', '-', '\')
  $i = 0
  while ($clock.Elapsed.TotalMinutes -lt 15) {
    $f = Get-ChildItem -LiteralPath $dl -Filter 'client_secret*.json' -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -gt $since } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($f) {
      Start-Sleep -Milliseconds 500 # let the browser finish writing it
      $c = Read-ClientJson $f.FullName
      Write-Host ("`r" + (' ' * 70) + "`r") -NoNewline
      if ($null -eq $c) { Warn "$($f.Name) is not a Web application client. Download the JSON of a Web application client."; $since = $f.LastWriteTime }
      else {
        Ok "found $($f.Name)"
        if (@(Get-Prop $c 'redirect_uris') -notcontains $Redirect) { Warn "It does not list $Redirect. If you saved it after downloading, that is fine; otherwise add it and press Save." }
        return $c
      }
    }
    $key = $null
    try { if ([Console]::KeyAvailable) { $key = [Console]::ReadKey($true).Key } } catch { }
    if ($key -eq 'Q') { Write-Host ''; Warn 'Skipped. run.bat offers this again next time.'; return $null }
    if ($key -eq 'P') {
      Write-Host ''
      $id = (Read-Host '  [?]  Client ID (ends in .apps.googleusercontent.com)').Trim()
      $ss = Read-Host '  [?]  Client secret (hidden)' -AsSecureString
      $sec = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss))
      if ($id -match '\.apps\.googleusercontent\.com$' -and $sec) { Ok 'got the client ID and secret'; return [pscustomobject]@{ client_id = $id; client_secret = $sec; redirect_uris = @($Redirect) } }
      Warn 'That did not look like a client ID and secret. Still waiting for the JSON (P to paste again, Q to skip).'
    }
    Write-Host ("`r  " + $frames[$i % 4] + '  waiting for client_secret*.json in Downloads  ' + ('{0:mm\:ss}' -f $clock.Elapsed) + '  (P to paste, Q to skip)  ') -ForegroundColor Cyan -NoNewline
    $i++
    Start-Sleep -Milliseconds 400
  }
  Write-Host ''
  Warn 'No client JSON arrived in 15 minutes. run.bat offers this again next time.'
  return $null
}

$result = @{ ok = $false; notes = @() }
try {
  if (-not $Auto) { Write-Host ''; Write-Host "  autobots: deploy the read-only dashboard to $SiteUrl" -ForegroundColor White }
  if (-not $SiteUrl) { Fail 'No site URL. Set AUTOBOTS_SITE_URL (e.g. https://example.com/autobots) in .env or pass -SiteUrl. See docs/hosting.md.' }
  $routes = Get-AutobotsRoutes $SiteUrl
  if ($DryRun) { Warn 'DRY RUN: nothing will be created, written or deployed.' }

  # ---- 0. latest code -----------------------------------------------------------------------------
  Step '0/5 Latest code from the remote'
  Sync-WithRemote

  # ---- 1. tools and login -----------------------------------------------------------------------
  Step '1/5 Tools and the Cloudflare login'
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node is not on PATH.' }
  # Check the files wrangler runs from, not just the folder: an interrupted install leaves node_modules\wrangler
  # behind without its package.json or .bin shim, and every deploy after that failed in `npx --no-install`.
  $wranglerOk = (Test-Path -LiteralPath (Join-Path $WorkerDir 'node_modules\wrangler\package.json')) -and
                (Test-Path -LiteralPath (Join-Path $WorkerDir 'node_modules\.bin\wrangler.cmd'))
  if (-not $wranglerOk) {
    Push-Location -LiteralPath $WorkerDir
    try {
      if (Test-Path -LiteralPath 'node_modules') { Remove-Item -LiteralPath 'node_modules' -Recurse -Force -ErrorAction SilentlyContinue }
      & npm ci --no-audit --no-fund 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { Fail 'npm ci in worker\ failed.' }
    } finally { Pop-Location }
    Ok 'installed wrangler'
  }
  $who = From-WranglerJson (Invoke-Wrangler @('whoami', '--json') -AllowFail)
  $loggedIn = $null -ne $who -and (Get-Prop $who 'loggedIn') -ne $false -and (Get-Prop $who 'email')
  if (-not $loggedIn) {
    if ($Auto) { Fail 'not signed in to Cloudflare (run: cd worker; npx wrangler login)' }
    Warn 'Not signed in to Cloudflare: a browser window opens for wrangler login.'
    Invoke-Wrangler @('login') | Out-Null
    $who = From-WranglerJson (Invoke-Wrangler @('whoami', '--json'))
  }
  $cfEmail = [string](Get-Prop $who 'email')
  Ok "signed in to Cloudflare as $cfEmail"

  # ---- 2. KV namespace, found by name -------------------------------------------------------------
  Step '2/5 KV namespace'
  $list = From-WranglerJson (Invoke-Wrangler @('kv', 'namespace', 'list'))
  $ns = @($list | Where-Object { $_.title -eq $KvTitle }) | Select-Object -First 1
  if ($null -eq $ns) {
    if ($DryRun) { $kvId = '00000000000000000000000000000000'; Ok "would create $KvTitle" }
    else {
      $out = (Invoke-Wrangler @('kv', 'namespace', 'create', $KvTitle)) -join "`n"
      $m = [regex]::Match($out, '([0-9a-f]{32})')
      if (-not $m.Success) { Fail "could not read the new namespace id from wrangler's answer" }
      $kvId = $m.Groups[1].Value
      Ok "created KV namespace $KvTitle"
    }
  } else { $kvId = [string]$ns.id; Ok "KV namespace $KvTitle exists" }
  $toml = [IO.File]::ReadAllText($TomlPath).Replace('REPLACE_WITH_KV_NAMESPACE_ID', $kvId)
  # Top-level keys must come before the first [table], so the routes go right after compatibility_date.
  $at = $toml.IndexOf("`n", $toml.IndexOf('compatibility_date')) + 1
  $toml = $toml.Insert($at, $routes)
  [IO.File]::WriteAllText($LocalToml, "# Generated by scripts\deploy-worker.ps1 from wrangler.toml. Do not edit or commit.`n" + $toml, $Utf8NoBom)

  # ---- 3. deploy ----------------------------------------------------------------------------------
  Step '3/5 Deploy'
  $fingerprint = Get-WorkerFingerprint $RepoRoot
  $commit = ''
  try { $commit = ((& git -C $RepoRoot rev-parse --short HEAD) | Out-String).Trim() } catch { }
  if ($DryRun) { Invoke-Wrangler @('deploy', '--config', 'wrangler.local.toml', '--dry-run', '--outdir', 'dist') | Out-Null; Ok 'bundled (dry run)' }
  else { Invoke-Wrangler @('deploy', '--config', 'wrangler.local.toml') | Out-Null; Ok "deployed $commit to $SiteUrl" }

  # ---- 4. secrets ---------------------------------------------------------------------------------
  Step '4/5 Secrets'
  $existing = @()
  if (-not $DryRun) {
    $sl = From-WranglerJson (Invoke-Wrangler @('secret', 'list', '--config', 'wrangler.local.toml', '--format', 'json') -AllowFail)
    if ($null -ne $sl) { $existing = @($sl | ForEach-Object { $_.name }) }
  }
  $missing = { param($n) $Rotate -or ($existing -notcontains $n) }
  $cfg = Read-Config
  $pub = Get-Prop $cfg 'publish'
  $set = @{}

  # The runner's token lives in two places, the Worker and data\config.json, so it is replaced in both or neither.
  if ((& $missing 'INGEST_TOKEN') -or -not (Get-Prop $pub 'token') -or -not (Get-Prop $pub 'url')) {
    $ingest = New-Secret
    $set['INGEST_TOKEN'] = $ingest
  }
  if (& $missing 'SESSION_SECRET') { $set['SESSION_SECRET'] = New-Secret }
  if (& $missing 'ALLOWED_EMAILS') {
    $emails = [string](Get-Prop $pub 'allowedEmails')
    if (-not $emails) { $emails = $cfEmail }
    $set['ALLOWED_EMAILS'] = $emails
    $result.notes += "sign-in allowed for $emails (change with publish.allowedEmails in data\config.json and -Rotate)"
  }
  $client = $null
  if ((& $missing 'GOOGLE_CLIENT_ID') -or (& $missing 'GOOGLE_CLIENT_SECRET') -or -not $Auto) {
    if (-not $ClientJson) {
      $dl = Join-Path $env:USERPROFILE 'Downloads'
      $found = Get-ChildItem -LiteralPath $dl -Filter 'client_secret*.json' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($found) { $ClientJson = $found.FullName }
    }
    if ($ClientJson) {
      $client = Read-ClientJson $ClientJson
      if ($null -eq $client) { Warn "$ClientJson has no Web application client" }
    }
    if ($null -eq $client -and $Guide -and -not $DryRun) { $client = Invoke-SigninGuide }
  }
  if ((& $missing 'GOOGLE_CLIENT_ID') -or (& $missing 'GOOGLE_CLIENT_SECRET')) {
    if ($null -ne $client) {
      $set['GOOGLE_CLIENT_ID'] = [string]$client.client_id
      $set['GOOGLE_CLIENT_SECRET'] = [string]$client.client_secret
    } elseif (-not $Auto -and -not $Guide) {
      $id = (Read-Host '  [?]  Google OAuth client ID').Trim()
      $ss = Read-Host '  [?]  Google OAuth client secret (hidden)' -AsSecureString
      $sec = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss))
      if ($id -and $sec) { $set['GOOGLE_CLIENT_ID'] = $id; $set['GOOGLE_CLIENT_SECRET'] = $sec }
    }
    if (-not $set.ContainsKey('GOOGLE_CLIENT_ID')) { $result.notes += 'Google sign-in is not set up yet, so the page cannot sign you in. run.bat offers to walk you through it.' }
  }
  Set-WorkerSecrets $set
  if ($set.ContainsKey('INGEST_TOKEN') -and -not $DryRun) {
    $cfg | Add-Member -NotePropertyName publish -NotePropertyValue ([pscustomobject]@{ url = $SiteUrl; token = $set['INGEST_TOKEN'] }) -Force
    if ($pub -and (Get-Prop $pub 'allowedEmails')) { $cfg.publish | Add-Member -NotePropertyName allowedEmails -NotePropertyValue $pub.allowedEmails -Force }
    if (-not (Test-Path -LiteralPath $DataDir)) { New-Item -ItemType Directory -Path $DataDir | Out-Null }
    [IO.File]::WriteAllText($ConfigPath, ($cfg | ConvertTo-Json -Depth 20), $Utf8NoBom)
    Ok 'saved publish.url and publish.token in data\config.json'
    if (-not $Auto) { $result.notes += 'restart autobots to start publishing' }
  }
  if ($null -ne $client -and @(Get-Prop $client 'redirect_uris') -notcontains $Redirect) {
    $result.notes += "add $Redirect to the Google OAuth client's redirect URIs (Google allows this only in its console)"
    if (-not $Auto -and -not $Guide -and -not $DryRun) {
      try { Set-Clipboard -Value $Redirect } catch { }
      Start-Process ('https://console.cloud.google.com/apis/credentials/oauthclient/' + $client.client_id + '?project=' + (Get-Prop $client 'project_id'))
      Warn "Opened the Google client page. The redirect URI is on your clipboard: paste it under Authorized redirect URIs and save."
    }
  }

  # ---- 5. check -----------------------------------------------------------------------------------
  Step '5/5 Live check'
  if (-not $DryRun) {
    $status = 0
    try { $r = Invoke-WebRequest -Uri "$SiteUrl/" -Headers @{ Accept = 'text/html' } -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 15 -ErrorAction Stop; $status = [int]$r.StatusCode }
    catch { if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode } }
    if ($status -eq 401) { Ok "$SiteUrl/ shows the sign-in page" }
    elseif ($status -eq 302 -or $status -eq 303) { Ok "$SiteUrl/ redirects to a login" }
    else { Warn "$SiteUrl/ answered HTTP $status (the route can take a minute to apply)" }
    # complete = false makes run.bat try again on the next start, until Google sign-in is set up.
    $signinReady = -not (& $missing 'GOOGLE_CLIENT_ID') -or $set.ContainsKey('GOOGLE_CLIENT_ID')
    $state = [ordered]@{ fingerprint = $fingerprint; commit = $commit; deployedAt = (Get-Date).ToString('o'); complete = [bool]$signinReady }
    if (-not (Test-Path -LiteralPath $DataDir)) { New-Item -ItemType Directory -Path $DataDir | Out-Null }
    [IO.File]::WriteAllText($StatePath, ($state | ConvertTo-Json), $Utf8NoBom)
  }
  $result.ok = $true
} catch {
  $result.notes += "$_"
}

foreach ($n in $result.notes) { if ($result.ok) { Warn $n } else { Write-Host '  [FAIL] ' -ForegroundColor Red -NoNewline; Write-Host $n } }
if (-not $Auto) { Write-Host '' }
if (-not $result.ok -and -not $Auto) { exit 1 }
if (-not $result.ok) { exit 2 }
exit 0
