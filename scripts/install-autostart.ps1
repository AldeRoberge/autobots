#Requires -Version 5.1
<#
Starts autobots at logon, with no console window. Output goes to data\autostart.log.
  powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1           install (or replace)
  powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1 -Remove   remove
#>
param([switch]$Remove, [switch]$DryRun)
$ErrorActionPreference = 'Stop'
$name = 'autobots'
$root = Split-Path -Parent $PSScriptRoot

if ($Remove) {
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
        if (-not $DryRun) { Unregister-ScheduledTask -TaskName $name -Confirm:$false }
        Write-Host "Removed the '$name' logon task."
    } else { Write-Host "There is no '$name' logon task." }
    exit 0
}

$node = (Get-Command node -ErrorAction Stop).Source
$log = Join-Path $root 'data\autostart.log'
$command = "Set-Location -LiteralPath '$($root.Replace("'", "''"))'; New-Item -ItemType Directory -Force data | Out-Null; & '$($node.Replace("'", "''"))' src/cli.ts up *>> '$($log.Replace("'", "''"))'"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
$argument = "-NoProfile -WindowStyle Hidden -EncodedCommand $encoded"
if ($DryRun) { Write-Host "Would register '$name': powershell.exe running: $command"; exit 0 }

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argument -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Description 'Start autobots at logon' -Force | Out-Null
Write-Host "Registered. autobots starts at your next logon; log: $log"
