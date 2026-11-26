<#
.SYNOPSIS
  Deploy the read-only autobots dashboard to https://alderoberge.com/autobots (Cloudflare Worker in worker\),
  the same way management's dashboard is deployed to /management.

.DESCRIPTION
  Each step is skipped when it is already done, so you can re-run it after any failure:
    1. checks Node and the Cloudflare login (runs `wrangler login` if you are signed out)
    2. creates the SNAPSHOT KV namespace and writes its id into worker\wrangler.toml (commit that change; not secret)
    3. `wrangler deploy` (route alderoberge.com/autobots, set in wrangler.toml)
    4. Worker secrets:
         INGEST_TOKEN    generated here, sent to wrangler, and saved as publish.token in data\config.json (gitignored),
                         so the runner on this computer starts pushing on its next start
         SESSION_SECRET  generated here and sent straight to wrangler, never shown
         GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ALLOWED_EMAILS
                         read from the client_secret*.json you downloaded from Google (same OAuth client as
                         management is fine), or typed by you; the secret is never echoed or stored
    5. checks that https://alderoberge.com/autobots/ answers with the sign-in page

  Before signing in works, add this redirect URI to the Google OAuth client (APIs & Services, Credentials):
    https://alderoberge.com/autobots/auth/callback
  and cover alderoberge.com/autobots with a Cloudflare Access application, like /management (docs: README, Hosted copy).

.PARAMETER Rotate      Set the secrets again even if they exist (signs everyone out; the runner gets the new token).
.PARAMETER ClientJson  Path to the downloaded client_secret_*.json.
.PARAMETER DryRun      Bundle the Worker and print what would happen; change nothing.

  Run from the repo root:  powershell -ExecutionPolicy Bypass -File scripts\deploy-worker.ps1
#>
[CmdletBinding()]
param(
  [switch]$Rotate,
  [string]$ClientJson = '',
  [switch]$DryRun
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$RepoRoot    = Split-Path -Parent $PSScriptRoot
$WorkerDir   = Join-Path $RepoRoot 'worker'
$TomlPath    = Join-Path $WorkerDir 'wrangler.toml'
$DataDir     = Join-Path $RepoRoot 'data'
$ConfigPath  = Join-Path $DataDir 'config.json'
$Placeholder = 'REPLACE_WITH_KV_NAMESPACE_ID'
$SiteUrl     = 'https://alderoberge.com/autobots'
$Redirect    = "$SiteUrl/auth/callback"
$Utf8NoBom   = New-Object System.Text.UTF8Encoding($false)

function Ok([string]$t)   { Write-Host '  [ ok ] ' -ForegroundColor Green -NoNewline; Write-Host $t }
function Warn([string]$t) { Write-Host '  [warn] ' -ForegroundColor Yellow -NoNewline; Write-Host $t }
function Step([string]$t) { Write-Host ''; Write-Host ('  > ' + $t) -ForegroundColor Cyan }
function Fail([string]$t) { Write-Host ''; Write-Host '  [FAIL] ' -ForegroundColor Red -NoNewline; Write-Host $t; Write-Host ''; exit 1 }

function New-Secret {
  $b = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return ([Convert]::ToBase64String($b)).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

# Runs wrangler from worker\ and returns its output lines; stops on failure.
function Invoke-Wrangler([string[]]$WranglerArgs, [string]$InputText = $null) {
  Push-Location -LiteralPath $WorkerDir
  try {
    if ($null -ne $InputText) { $out = $InputText | & npx --yes wrangler @WranglerArgs 2>&1 }
    else { $out = & npx --yes wrangler @WranglerArgs 2>&1 }
    $code = $LASTEXITCODE
  } finally { Pop-Location }
  $lines = @($out | ForEach-Object { "$_" })
  if ($code -ne 0) { $lines | Select-Object -Last 15 | ForEach-Object { Write-Host "         $_" -ForegroundColor DarkGray }; Fail ("wrangler " + ($WranglerArgs -join ' ') + " failed (exit $code).") }
  return $lines
}

function Set-WorkerSecret([string]$Name, [string]$Value) {
  if ($DryRun) { Ok "would set $Name"; return }
  # `secret bulk` reads JSON on stdin, so the trailing newline PowerShell adds when piping is not part of the value.
  $payload = @{ $Name = $Value } | ConvertTo-Json -Compress
  Invoke-Wrangler @('secret', 'bulk') $payload | Out-Null
  Ok "set $Name"
}

Write-Host ''
Write-Host '  autobots: deploy the read-only dashboard to alderoberge.com/autobots' -ForegroundColor White
if ($DryRun) { Warn 'DRY RUN: nothing will be created, written or deployed.' }

# ---- 1. tools and login ------------------------------------------------------------------------
Step '1/5 Checking tools and the Cloudflare login'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node is not on PATH. Install Node 22 or newer.' }
if (-not (Test-Path -LiteralPath (Join-Path $WorkerDir 'node_modules\wrangler'))) {
  Push-Location -LiteralPath $WorkerDir
  try { & npm install --no-audit --no-fund | Out-Null; if ($LASTEXITCODE -ne 0) { Fail 'npm install in worker\ failed.' } } finally { Pop-Location }
}
Ok 'wrangler installed'
if (-not $DryRun) {
  Push-Location -LiteralPath $WorkerDir
  try { $who = (& npx --yes wrangler whoami 2>&1 | Out-String) } finally { Pop-Location }
  if ($who -match 'not authenticated|You are not logged in') {
    Warn 'Not signed in to Cloudflare: a browser window opens for wrangler login.'
    Invoke-Wrangler @('login') | Out-Null
  }
  Ok 'signed in to Cloudflare'
}

# ---- 2. KV namespace ---------------------------------------------------------------------------
Step '2/5 KV namespace for the pushed state'
$toml = [IO.File]::ReadAllText($TomlPath)
if ($toml.Contains($Placeholder)) {
  if ($DryRun) { Ok 'would create the SNAPSHOT namespace' }
  else {
    $out = (Invoke-Wrangler @('kv', 'namespace', 'create', 'SNAPSHOT')) -join "`n"
    $m = [regex]::Match($out, '(?:id\s*=\s*|"id"\s*:\s*)"([0-9a-f]{32})"')
    if (-not $m.Success) { Fail "Could not read the namespace id from wrangler's answer. Paste it into $TomlPath by hand and run again." }
    [IO.File]::WriteAllText($TomlPath, $toml.Replace($Placeholder, $m.Groups[1].Value), $Utf8NoBom)
    Ok ("created; id written to worker\wrangler.toml (commit it)")
  }
} else { Ok 'already set in worker\wrangler.toml' }

# ---- 3. deploy -----------------------------------------------------------------------------------
Step '3/5 Deploying the Worker'
if ($DryRun) { Invoke-Wrangler @('deploy', '--dry-run', '--outdir', 'dist') | Out-Null; Ok 'bundled (dry run)' }
else { Invoke-Wrangler @('deploy') | Select-Object -Last 6 | ForEach-Object { Write-Host "         $_" -ForegroundColor DarkGray }; Ok "deployed to $SiteUrl" }

# ---- 4. secrets ------------------------------------------------------------------------------------
Step '4/5 Secrets'
$existing = @()
if (-not $DryRun) {
  try { $existing = @((Invoke-Wrangler @('secret', 'list', '--format', 'json')) -join "`n" | ConvertFrom-Json | ForEach-Object { $_.name }) } catch { $existing = @() }
}
$has = { param($n) (-not $Rotate) -and ($existing -contains $n) }

# The runner's token: one value in two places, the Worker and data\config.json.
$cfg = $null
if (Test-Path -LiteralPath $ConfigPath) {
  try { $cfg = [IO.File]::ReadAllText($ConfigPath) | ConvertFrom-Json } catch { Fail "$ConfigPath is not valid JSON. Fix it and run again." }
}
if ($null -eq $cfg) { $cfg = New-Object PSObject }
$haveLocal = ($cfg.PSObject.Properties.Name -contains 'publish') -and $cfg.publish.token -and $cfg.publish.url
if ((& $has 'INGEST_TOKEN') -and $haveLocal) { Ok 'INGEST_TOKEN already set, and data\config.json has it' }
else {
  $ingest = New-Secret
  Set-WorkerSecret 'INGEST_TOKEN' $ingest
  if (-not $DryRun) {
    $cfg | Add-Member -NotePropertyName publish -NotePropertyValue ([pscustomobject]@{ url = $SiteUrl; token = $ingest }) -Force
    if (-not (Test-Path -LiteralPath $DataDir)) { New-Item -ItemType Directory -Path $DataDir | Out-Null }
    [IO.File]::WriteAllText($ConfigPath, ($cfg | ConvertTo-Json -Depth 20), $Utf8NoBom)
    Ok 'saved publish.url and publish.token in data\config.json (restart autobots to start pushing)'
  }
}
if (& $has 'SESSION_SECRET') { Ok 'SESSION_SECRET already set' } else { Set-WorkerSecret 'SESSION_SECRET' (New-Secret) }

$needGoogle = @('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ALLOWED_EMAILS') | Where-Object { -not (& $has $_) }
if (-not $needGoogle) { Ok 'Google sign-in settings already set' }
else {
  $client = $null
  if (-not $ClientJson) {
    $dl = Join-Path $env:USERPROFILE 'Downloads'
    $found = Get-ChildItem -LiteralPath $dl -Filter 'client_secret*.json' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($found) {
      $ans = (Read-Host "  [?]  Use $($found.FullName) for Google sign-in? [Y/n]").Trim()
      if ($ans -eq '' -or $ans -match '^[yY]') { $ClientJson = $found.FullName }
    }
  }
  if ($ClientJson) {
    $j = [IO.File]::ReadAllText($ClientJson) | ConvertFrom-Json
    $client = $j.web
    if ($null -eq $client -or -not $client.client_id -or -not $client.client_secret) { Fail 'That file has no client_id and client_secret for a Web application.' }
    if (@($client.redirect_uris) -notcontains $Redirect) { Warn "That client does not list $Redirect yet. Add it in the Google console, or sign-in will fail." }
  }
  if ($needGoogle -contains 'GOOGLE_CLIENT_ID') {
    $id = if ($client) { [string]$client.client_id } else { (Read-Host '  [?]  Google OAuth client ID').Trim() }
    if (-not $id) { Fail 'No client ID given.' }
    Set-WorkerSecret 'GOOGLE_CLIENT_ID' $id
  }
  if ($needGoogle -contains 'GOOGLE_CLIENT_SECRET') {
    if ($client) { $sec = [string]$client.client_secret }
    else {
      $ss = Read-Host '  [?]  Google OAuth client secret (hidden)' -AsSecureString
      $sec = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss))
    }
    if (-not $sec) { Fail 'No client secret given.' }
    Set-WorkerSecret 'GOOGLE_CLIENT_SECRET' $sec
    $sec = $null
  }
  if ($needGoogle -contains 'ALLOWED_EMAILS') {
    $emails = (Read-Host '  [?]  Google accounts allowed to sign in (comma separated)').Trim()
    if (-not $emails) { Fail 'No address given: nobody could sign in.' }
    Set-WorkerSecret 'ALLOWED_EMAILS' $emails
  }
}

# ---- 5. check --------------------------------------------------------------------------------------
Step '5/5 Checking the live page'
if ($DryRun) { Ok 'skipped (dry run)' }
else {
  try {
    $r = Invoke-WebRequest -Uri "$SiteUrl/" -Headers @{ Accept = 'text/html' } -UseBasicParsing -MaximumRedirection 0 -ErrorAction Stop
    Warn "Got HTTP $($r.StatusCode) without signing in. Expected the sign-in page (401) or the Access login."
  } catch {
    $status = 0
    if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
    if ($status -eq 401) { Ok "$SiteUrl/ shows the sign-in page" }
    elseif ($status -eq 302 -or $status -eq 303) { Ok "$SiteUrl/ redirects to a login (Cloudflare Access)" }
    else { Warn "Could not check $SiteUrl/ (HTTP $status). Open it in a browser." }
  }
}

Write-Host ''
Write-Host '  Left for you, once:' -ForegroundColor White
Write-Host "    - Google console, the OAuth client: add the redirect URI $Redirect"
Write-Host '    - Cloudflare Zero Trust, Access: an application for alderoberge.com/autobots and /autobots/*, allow only you,'
Write-Host '      plus a Bypass policy for /autobots/ingest (the Worker still checks INGEST_TOKEN there), like /management'
Write-Host '    - restart autobots (run.bat) so it starts pushing'
Write-Host ''
