#Requires -Version 5.1
<#
A notification-area icon for a running autobots: the tooltip shows running and blocked tasks, double-click
opens the dashboard.  powershell -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File scripts\tray.ps1
#>
param([int]$Port = 4790)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$url = "http://127.0.0.1:$Port/"
$token = $env:AUTOBOTS_TOKEN

$created = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\AutobotsTray-$Port", [ref]$created)
if (-not $created) { exit 0 }

$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = [System.Drawing.SystemIcons]::Application
$icon.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$null = $menu.Items.Add('Open dashboard', $null, { Start-Process $url })
$null = $menu.Items.Add('Exit', $null, { $icon.Visible = $false; [System.Windows.Forms.Application]::Exit() })
$icon.ContextMenuStrip = $menu
$icon.add_DoubleClick({ Start-Process $url })

$update = {
    try {
        $headers = @{}
        if ($token) { $headers.Authorization = "Bearer $token" }
        $s = Invoke-RestMethod -Uri "${url}api/summary" -Headers $headers -TimeoutSec 4
        $text = "autobots: $(@($s.running).Count) running, $($s.queued) queued, $($s.blocked) blocked"
    } catch {
        $text = 'autobots: not answering'
    }
    # NotifyIcon refuses tooltips over 63 characters.
    $icon.Text = $text.Substring(0, [Math]::Min(63, $text.Length))
}
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 10000
$timer.add_Tick($update)
$timer.Start()
& $update
try { [System.Windows.Forms.Application]::Run() } finally { $icon.Visible = $false; $icon.Dispose(); $mutex.Dispose() }
