import { spawn } from 'node:child_process';
import type { Alert } from './history.ts';

// Desktop notifications for AI account usage: a toast on Windows, Notification Center on macOS, notify-send on Linux. Off with NOTIFY=off.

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

// macOS: the text reaches AppleScript as arguments (`on run argv`), never as script source, for the same reason.
const OSASCRIPT = 'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run';

/** The command that shows a notification on this platform, or null where there is none. Text is always passed as data. */
export function notifyCommand(title: string, body: string, platform: string = process.platform): { cmd: string; args: string[]; env?: Record<string, string> } | null {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], env: { AB_TOAST_TITLE: title, AB_TOAST_BODY: body } };
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-e', OSASCRIPT, title, body] };
  if (platform === 'linux' || platform === 'freebsd') return { cmd: 'notify-send', args: ['--app-name=autobots', '--', title, body] };
  return null;
}

/** Best effort: a failed notification (no notify-send, no desktop session) never affects the runner. */
export function toast(a: Alert): void {
  if (process.env.NOTIFY === 'off') return;
  const { title, body } = toastText(a);
  const c = notifyCommand(title, body);
  if (!c) return;
  const child = spawn(c.cmd, c.args, { env: { ...process.env, ...c.env }, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
}
