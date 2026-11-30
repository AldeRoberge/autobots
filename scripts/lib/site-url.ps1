# Where the optional hosted, read-only copy of the dashboard lives (see docs/hosting.md), e.g.
# https://example.com/autobots. Read from, in order: the AUTOBOTS_SITE_URL environment variable, AUTOBOTS_SITE_URL in
# .env, then publish.url in data\config.json (written by deploy-worker.ps1 after the first deploy).
# Returns '' when none is set: the hosted copy is off, and nothing is deployed.
function Get-AutobotsSiteUrl([string]$Root) {
  $v = [string]$env:AUTOBOTS_SITE_URL
  if (-not $v) {
    $envFile = Join-Path $Root '.env'
    if (Test-Path -LiteralPath $envFile -PathType Leaf) {
      foreach ($line in [IO.File]::ReadAllLines($envFile)) {
        if ($line -match '^\s*AUTOBOTS_SITE_URL\s*=\s*(.*?)\s*$') { $v = $Matches[1].Trim('"', "'") }
      }
    }
  }
  if (-not $v) {
    $cfgFile = Join-Path $Root 'data\config.json'
    if (Test-Path -LiteralPath $cfgFile -PathType Leaf) {
      try {
        $cfg = [IO.File]::ReadAllText($cfgFile) | ConvertFrom-Json
        if ($cfg.PSObject.Properties.Name -contains 'publish' -and $cfg.publish.PSObject.Properties.Name -contains 'url') { $v = [string]$cfg.publish.url }
      } catch { }
    }
  }
  return $v.Trim().TrimEnd('/')
}

# Cloudflare routes for the Worker, from the site URL. The Worker serves under /autobots, so the URL's path must be
# /autobots. The zone is AUTOBOTS_ZONE when set, else the host without its first label when the host has 3+ labels
# (dash.example.com -> example.com), else the host itself.
function Get-AutobotsRoutes([string]$SiteUrl) {
  try { $u = [Uri]$SiteUrl } catch { throw "AUTOBOTS_SITE_URL '$SiteUrl' is not a URL (expected https://your-domain/autobots)." }
  if ($u.Scheme -ne 'https') { throw "AUTOBOTS_SITE_URL must start with https:// (got '$SiteUrl')." }
  if ($u.AbsolutePath.TrimEnd('/') -ne '/autobots') { throw "AUTOBOTS_SITE_URL must end in /autobots (got '$SiteUrl')." }
  $hostName = $u.Host
  $zone = [string]$env:AUTOBOTS_ZONE
  if (-not $zone) {
    $labels = $hostName.Split('.')
    $zone = if ($labels.Count -ge 3) { ($labels[1..($labels.Count - 1)]) -join '.' } else { $hostName }
  }
  return "routes = [`n  { pattern = `"$hostName/autobots`", zone_name = `"$zone`" },`n  { pattern = `"$hostName/autobots/*`", zone_name = `"$zone`" },`n]`n"
}
