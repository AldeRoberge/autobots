# One hash over everything the hosted Worker serves or runs: worker\src, its wrangler.toml and package files, and ui\.
# run.bat compares it with data\worker-deploy.json to decide whether the hosted copy needs a redeploy.
function Get-WorkerFingerprint([string]$RepoRoot) {
  $parts = New-Object System.Collections.Generic.List[string]
  $files = @()
  foreach ($rel in @('worker\src', 'ui')) {
    $dir = Join-Path $RepoRoot $rel
    if (Test-Path -LiteralPath $dir) { $files += @(Get-ChildItem -LiteralPath $dir -Recurse -File) }
  }
  foreach ($rel in @('worker\wrangler.toml', 'worker\package.json', 'worker\package-lock.json')) {
    $f = Join-Path $RepoRoot $rel
    if (Test-Path -LiteralPath $f) { $files += @(Get-Item -LiteralPath $f) }
  }
  foreach ($f in ($files | Sort-Object FullName)) {
    $relPath = $f.FullName.Substring($RepoRoot.Length).TrimStart('\', '/').Replace('\', '/')
    $parts.Add($relPath + ':' + (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash)
  }
  $bytes = [Text.Encoding]::UTF8.GetBytes(($parts -join "`n"))
  $sha = [Security.Cryptography.SHA256]::Create()
  return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
}
