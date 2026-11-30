import { spawn } from 'node:child_process';
import type { Alert } from './history.ts';

// Windows toast notifications for AI account usage. Off with NOTIFY=off.

export function toastText(a: Alert): { title: string; body: string } {
  const who = `${a.label} · ${a.window}`;
  const pct = a.usedPercent == null ? '?' : `${Math.round(a.usedPercent)}%`;
  const reset = a.resetsAt == null ? '' : ` Resets ${new Date(a.resetsAt).toLocaleString()}.`;
  if (a.kind === 'warn') return { title: `Usage warning: ${a.label}`, body: `${who} is at ${pct}.${reset}` };
  if (a.kind === 'limit') return { title: `Limit reached: ${a.label}`, body: `${who} hit its limit (${pct}).${reset}` };
  return { title: `Window reset: ${a.label}`, body: `${who} was reset and is now at ${pct}.` };
}

// Text reaches PowerShell through environment variables, never the script, so account labels cannot inject code.
const SCRIPT = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$n = $t.GetElementsByTagName('text')
$n.Item(0).AppendChild($t.CreateTextNode($env:AB_TOAST_TITLE)) | Out-Null
$n.Item(1).AppendChild($t.CreateTextNode($env:AB_TOAST_BODY)) | Out-Null
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($t))
`;

/** Best effort: a failed notification never affects the runner. */
export function toast(a: Alert): void {
  if (process.platform !== 'win32' || process.env.NOTIFY === 'off') return;
  const { title, body } = toastText(a);
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], {
    env: { ...process.env, AB_TOAST_TITLE: title, AB_TOAST_BODY: body },
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', () => {});
}
