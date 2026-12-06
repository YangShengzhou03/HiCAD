/* Windows-side window and tray helpers for the launcher, as PowerShell scripts.
 *
 * A frameless (kiosk) Chrome window cannot be minimised to the taskbar and then restored from
 * there: the page's caption button has to ask the OS, and the OS has to undo what kiosk did.
 * The launcher already drove user32 through a one-off `-Command`, which silently lost the
 * P/Invoke quotes between node and PowerShell; these scripts are written to a file under %TEMP%
 * and run with -File instead, which keeps the C# source intact.
 *
 * `WIN_SCRIPT` performs one window action (hide / show / close). `TRAY_SCRIPT` owns the
 * notification icon and restores the window from it, so minimising hides the app into the tray
 * instead of closing it - and 退出 HiCAD in the tray's menu really quits. Nothing here moves,
 * raises or hooks the Windows taskbar: it belongs to Explorer, and the only taskbar-related
 * work is measuring how much of the screen it takes (`Taskbar`), which the page uses to keep
 * its own bars clear of it.
 *
 * Both are written with a UTF-8 BOM: Windows PowerShell 5.1 reads a .ps1 without one as ANSI and
 * the Chinese menu text would come out mojibake.
 */

const C_WINDOW = `using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class HiCadWindow {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, out RECT rect, uint flags);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT rect);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT rect);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO {
    public int cbSize; public RECT rcMonitor; public RECT rcWork; public int dwFlags;
  }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  /* Every app window, visible or hidden. Process.MainWindowHandle cannot be used: it only
   * reports a *visible* top-level window, so a window hidden into the tray looks gone. All
   * matches are collected because a build change can leave a second window of the previous host
   * on screen; hiding only one of them would leave the app half in the tray and half on the
   * desktop. The title must carry HiCAD and the browser name - an Explorer window on the
   * project folder is also named HiCAD and must not be hidden by mistake. */
  public static List<IntPtr> All() {
    var found = new List<IntPtr>();
    EnumWindows((h, l) => {
      var buf = new StringBuilder(512);
      GetWindowText(h, buf, buf.Capacity);
      var text = buf.ToString();
      if (text.IndexOf("HiCAD", StringComparison.OrdinalIgnoreCase) < 0) return true;
      /* The window must belong to the browser, not to an Explorer folder that happens to be called
       * HiCAD. It cannot be recognised by the title any more: a --app window is titled by the page
       * ("HiCAD 图纸查看器") while the old kiosk window ended in " - Google Chrome", and requiring the
       * browser name made every caption button answer "no-window" after the switch to the app window.
       * The owning process name is what actually says "this is the browser". */
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      var browser = false;
      try {
        var owner = System.Diagnostics.Process.GetProcessById((int)pid);
        var name = owner.ProcessName;
        browser = name.IndexOf("chrome", StringComparison.OrdinalIgnoreCase) >= 0
               || name.IndexOf("msedge", StringComparison.OrdinalIgnoreCase) >= 0;
      } catch { browser = false; }
      if (browser) found.Add(h);
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string Status() {
    var all = All();
    if (all.Count == 0) return "no-window";
    foreach (var h in all) if (IsWindowVisible(h)) return "visible";
    return "hidden";
  }
  public static string Hide() {
    var all = All();
    if (all.Count == 0) return "no-window";
    /* SW_MINIMIZE: the window waits in the taskbar and in Alt+Tab, the way every Windows app
       behaves, so it is reachable even when the tray icon is missing; the icon stays as a second
       way back. SW_HIDE (the previous behaviour) removed it from both and made the tray the only
       route, which is how a window with a missing icon was lost. */
    foreach (var h in all) ShowWindow(h, 6);
    return "hidden";
  }
  public static string Show() {
    var all = All();
    if (all.Count == 0) return "no-window";
    IntPtr last = IntPtr.Zero;
    foreach (var h in all) {
      ShowWindow(h, IsIconic(h) ? 9 : 5);   /* SW_RESTORE / SW_SHOW */
      last = h;
    }
    if (last != IntPtr.Zero) SetForegroundWindow(last);
    return "shown";
  }
  public static string Close() {
    var all = All();
    if (all.Count == 0) return "no-window";
    foreach (var h in all) PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);   /* WM_CLOSE */
    return "closed";
  }
  /* How much of the screen the Windows taskbar owns on each edge, as "left,top,right,bottom".
   * A kiosk window is sized to the whole screen and cannot be resized (Chrome re-applies its
   * fullscreen geometry, SetWindowPos is ignored), so the page itself has to keep its bars out
   * of the taskbar's strip - Kiosk otherwise puts the status bar underneath it. */
  public static string WorkArea() {
    RECT work;
    if (!SystemParametersInfo(0x0030, 0, out work, 0)) return "0,0,0,0";   /* SPI_GETWORKAREA */
    int screenW = GetSystemMetrics(0), screenH = GetSystemMetrics(1);     /* SM_CXSCREEN / SM_CYSCREEN */
    if (screenW <= 0 || screenH <= 0) return "0,0,0,0";
    int left = Math.Max(0, work.Left), top = Math.Max(0, work.Top);
    int right = Math.Max(0, screenW - work.Right), bottom = Math.Max(0, screenH - work.Bottom);
    return left + "," + top + "," + right + "," + bottom;
  }
/* How much of its monitor Windows' work area leaves free on each edge - the taskbar's strip,
   * as "left,top,right,bottom", with one leading character telling whether the app window covers
   * that strip: '1' when the window's rectangle runs past the monitor's work area (Chrome's kiosk
   * window does), '0' when it stops at the work area. This only measures; HiCAD never moves,
   * raises or hooks the taskbar itself. The taskbar is auto-hidden, moved or restarted while the
   * app runs, so the page re-reads this instead of keeping the launch-time value. */
  public static string Taskbar() {
    var all = All();
    if (all.Count == 0) return "no-window";
    RECT r;
    if (!GetWindowRect(all[0], out r)) return "no-window";
    var monitor = MonitorFromWindow(all[0], 2);                          /* MONITOR_DEFAULTTONEAREST */
    var info = new MONITORINFO();
    info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(monitor, ref info)) return "no-info";
    var m = info.rcMonitor;
    var w = info.rcWork;
    int left = Math.Max(0, w.Left - m.Left), top = Math.Max(0, w.Top - m.Top);
    int right = Math.Max(0, m.Right - w.Right), bottom = Math.Max(0, m.Bottom - w.Bottom);
    bool covers = r.Left <= w.Left && r.Top <= w.Top && r.Right >= w.Right && r.Bottom >= w.Bottom;
    return (covers ? "1" : "0") + "," + left + "," + top + "," + right + "," + bottom;
  }
  /* The app window's client area as a PNG, for the 截图反馈 shot - exactly the page, no Windows
   * title bar and no other window's pixels.
   *
   * Why the screen and not the window: PrintWindow asks the window to paint itself into a memory
   * DC, and a Chromium window answers with an empty (white) bitmap because its content lives in
   * the GPU compositor, not in the GDI painting path. CopyFromScreen reads the composited desktop
   * instead, so it returns the drawing as it is on screen. The window is raised first (the user
   * just clicked the button in it) and the copy starts at ClientToScreen + GetClientRect, which is
   * the page's own origin: the picture then maps 1:1 onto the page's CSS pixels times its DPR,
   * which is what lets the page say where a phrase points. */
  public static string Shot(string file) {
    var all = All();
    if (all.Count == 0) return "no-window";
    var h = all[0];
    foreach (var win in all) if (IsWindowVisible(win)) { h = win; break; }
    SetForegroundWindow(h);
    /* one composited frame: the page hides its own dialog before asking, and it has to be off
     * screen before the copy, not after */
    System.Threading.Thread.Sleep(180);
    RECT client;
    if (!GetClientRect(h, out client)) return "no-client";
    var origin = new POINT();
    if (!ClientToScreen(h, ref origin)) return "no-origin";
    int w = client.Right - client.Left, ht = client.Bottom - client.Top;
    if (w <= 0 || ht <= 0) return "no-size";
    /* A window hanging over the edge of its monitor cannot be read past the edge: the copy is
     * clipped to the monitor the window is on (no WinForms here, so the agent does not have to
     * load a second framework assembly to find out where the screen ends). */
    var monitor = MonitorFromWindow(h, 2);   /* MONITOR_DEFAULTTONEAREST */
    var info = new MONITORINFO();
    info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(monitor, ref info)) return "no-info";
    int x = Math.Max(info.rcMonitor.Left, origin.X);
    int y = Math.Max(info.rcMonitor.Top, origin.Y);
    int x2 = Math.Min(info.rcMonitor.Right, origin.X + w);
    int y2 = Math.Min(info.rcMonitor.Bottom, origin.Y + ht);
    w = x2 - x;
    ht = y2 - y;
    if (w <= 0 || ht <= 0) return "offscreen";
    using (var bmp = new System.Drawing.Bitmap(w, ht, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
    using (var g = System.Drawing.Graphics.FromImage(bmp)) {
      g.CopyFromScreen(x, y, 0, 0, new System.Drawing.Size(w, ht), System.Drawing.CopyPixelOperation.SourceCopy);
      bmp.Save(file, System.Drawing.Imaging.ImageFormat.Png);
    }
    return "ok";
  }
}`;

/** One window action: -Action minimize | show | close | status. Prints the outcome for the log. */
export const WIN_SCRIPT = `param([string]$Action = 'show')
# The shim can take a screenshot, and that needs System.Drawing: PowerShell 5.1's Add-Type does
# not reference it unless asked, so the assembly is loaded and its path handed to the compiler.
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
${C_WINDOW}
'@ -ReferencedAssemblies ([System.Drawing.Bitmap].Assembly.Location)
switch ($Action) {
  'minimize' { Write-Output ([HiCadWindow]::Hide()) }
  'show'     { Write-Output ([HiCadWindow]::Show()) }
  'close'    { Write-Output ([HiCadWindow]::Close()) }
  'status'   { Write-Output ([HiCadWindow]::Status()) }
  default    { Write-Output 'unknown-action' }
}
`;

/** The notification-area icon. Runs until the user quits from its menu or the host is gone.
 *  `-Quiet` skips the first-time balloon: the icon is now started with the app, and a balloon
 *  at launch would announce a minimise that has not happened. */
export const TRAY_SCRIPT = `param([string]$Icon, [string]$BaseUrl, [int]$ParentPid, [switch]$Quiet)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
${C_WINDOW}
'@ -ReferencedAssemblies ([System.Drawing.Bitmap].Assembly.Location)
[System.Windows.Forms.Application]::EnableVisualStyles()

$notify = New-Object System.Windows.Forms.NotifyIcon
if (Test-Path -LiteralPath $Icon) { $notify.Icon = New-Object System.Drawing.Icon($Icon) }
$notify.Text = 'HiCAD 图纸查看器'
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('打开 HiCAD（双击图标）')
$hide = $menu.Items.Add('最小化到托盘')
$quit = $menu.Items.Add('退出 HiCAD')
$quit.Font = New-Object System.Drawing.Font($quit.Font, [System.Drawing.FontStyle]::Bold)
$notify.ContextMenuStrip = $menu

$script:stop = $false
$open.add_Click({ [void][HiCadWindow]::Show() })
$hide.add_Click({ [void][HiCadWindow]::Hide() })
$notify.add_MouseDoubleClick({ [void][HiCadWindow]::Show() })
$quit.add_Click({
  # the host owns the window: asking it to quit closes the window and kills this process too
  $script:stop = $true
  try { Invoke-WebRequest -UseBasicParsing -Method Post -Uri ($BaseUrl.TrimEnd('/') + '/api/quit') -TimeoutSec 5 | Out-Null } catch { }
})

# one balloon the first time the window is put away: otherwise a minimised frameless
# window looks closed. The launcher drops a marker file when it hides the window.
if (-not $Quiet) {
  $notify.ShowBalloonTip(5000, 'HiCAD 仍在运行',
    '窗口已最小化到托盘。双击托盘图标恢复，右键托盘图标可退出。',
    [System.Windows.Forms.ToolTipIcon]::Info)
}
$balloonFlag = Join-Path ([System.IO.Path]::GetTempPath()) 'hicad-window\\balloon.flag'

# The taskbar belongs to Windows and Explorer: this icon never moves, raises or hooks it. What
# it does is keep the message loop alive so the menu and the balloon work.
while (-not $script:stop) {
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 120
  # first minimise of this session: say where the window went, once
  if (Test-Path -LiteralPath $balloonFlag) {
    Remove-Item -LiteralPath $balloonFlag -ErrorAction SilentlyContinue
    $notify.ShowBalloonTip(4000, 'HiCAD 已最小化到托盘',
      '双击托盘图标恢复窗口，右键托盘图标可退出。',
      [System.Windows.Forms.ToolTipIcon]::Info)
  }
  # the parent host going away (crash, kill) must not leave a dead icon behind
  if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
}

$notify.Visible = $false
$notify.Dispose()
`;

/** A long-lived helper that performs window actions on stdin, one per line.
 *
 *  Minimise, restore and close used to spawn a fresh PowerShell per click: ~0.3-0.8 s before
 *  the window even started to move, which is what made the caption buttons feel dead. This
 *  process compiles the Win32 shim once (at launch, while Chrome is still starting) and then
 *  answers a line in a millisecond. */
export const AGENT_SCRIPT = `param([string]$Icon)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
${C_WINDOW}
'@ -ReferencedAssemblies ([System.Drawing.Bitmap].Assembly.Location)
[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::ReadLine()
  if ($null -eq $line) { break }
  $cmd = $line.Trim()
  # one command per line; only 'shot <file>' carries an argument
  $verb = ($cmd -split ' ')[0].ToLowerInvariant()
  $arg = if ($cmd.Length -gt $verb.Length) { $cmd.Substring($verb.Length).Trim() } else { '' }
  $result = switch ($verb) {
    'minimize' { [HiCadWindow]::Hide() }
    'show'     { [HiCadWindow]::Show() }
    'close'    { [HiCadWindow]::Close() }
    'status'   { [HiCadWindow]::Status() }
    'workarea' { [HiCadWindow]::WorkArea() }
    'taskbarstrip' { [HiCadWindow]::Taskbar() }
    'shot'     { if ($arg) { [HiCadWindow]::Shot($arg) } else { 'no-file' } }
    default    { 'unknown' }
  }
  [Console]::Out.WriteLine($result)
  [Console]::Out.Flush()
}
`;
