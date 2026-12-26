# Maus und Tastatur für Eddie. Liest je Zeile einen JSON-Auftrag und antwortet mit einer JSON-Zeile.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class EddieInput {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KEYBDINPUT ki; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public int x; public int y; }
  [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO info);
  [DllImport("user32.dll")] static extern IntPtr LoadCursor(IntPtr instance, int name);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, System.Text.StringBuilder name, int max);
  /* der Zeiger ist der Text-Strich */
  public static bool IBeam() {
    var i = new CURSORINFO(); i.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
    return GetCursorInfo(ref i) && i.hCursor == LoadCursor(IntPtr.Zero, 32513);
  }
  public static string Foreground() {
    var name = new System.Text.StringBuilder(128);
    GetClassName(GetForegroundWindow(), name, name.Capacity);
    return name.ToString();
  }
  public static void Move(int x, int y) { SetCursorPos(x, y); mouse_event(0x0001, 0, 0, 0, UIntPtr.Zero); }
  public static void Button(bool down) { mouse_event(down ? 0x0002u : 0x0004u, 0, 0, 0, UIntPtr.Zero); }
  static void Send(ushort vk, ushort scan, uint flags) {
    var i = new INPUT[1];
    i[0].type = 1; i[0].ki.wVk = vk; i[0].ki.wScan = scan; i[0].ki.dwFlags = flags;
    if (SendInput(1, i, Marshal.SizeOf(typeof(INPUT))) != 1) throw new Exception("Windows hat die Eingabe abgewiesen (vielleicht ein Fenster mit Administratorrechten)");
  }
  static bool Extended(ushort vk) { return (vk >= 0x21 && vk <= 0x2E) || vk == 0x5B; }
  public static void Down(ushort vk) { Send(vk, 0, Extended(vk) ? 1u : 0u); }
  public static void Up(ushort vk) { Send(vk, 0, (Extended(vk) ? 1u : 0u) | 2u); }
  public static void Text(string s) {
    foreach (char c in s) {
      if (c == '\r') continue;
      if (c == '\n') { Down(0x0D); Up(0x0D); }
      else { Send(0, c, 4); Send(0, c, 6); }
      Thread.Sleep(3);
    }
  }
  public static void Click(bool right, int times) {
    for (int n = 0; n < times; n++) {
      mouse_event(right ? 0x0008u : 0x0002u, 0, 0, 0, UIntPtr.Zero);
      mouse_event(right ? 0x0010u : 0x0004u, 0, 0, 0, UIntPtr.Zero);
      Thread.Sleep(60);
    }
  }
  public static void Wheel(int delta) { mouse_event(0x0800, 0, 0, delta, UIntPtr.Zero); }
  public static void WheelAcross(int delta) { mouse_event(0x1000, 0, 0, delta, UIntPtr.Zero); }
}
"@
[EddieInput]::SetProcessDPIAware() | Out-Null
try { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes } catch { }

# Steht der Cursor nach dem Klick in einem Feld, in das man tippen kann? Dann öffnet sich am Handy die Tastatur.
function Test-Typing {
  Start-Sleep -Milliseconds 150
  if (@('ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS') -contains [EddieInput]::Foreground()) { return $true }
  try {
    $focus = [System.Windows.Automation.AutomationElement]::FocusedElement
    $type = $focus.Current.ControlType
    $value = $null
    $has = $focus.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$value)
    if ($type -eq [System.Windows.Automation.ControlType]::Edit) { return -not ($has -and $value.Current.IsReadOnly) }
    if ($type -eq [System.Windows.Automation.ControlType]::ComboBox) { return [bool]($has -and -not $value.Current.IsReadOnly) }
    if ($type -eq [System.Windows.Automation.ControlType]::Document) { return [bool](-not $has -or -not $value.Current.IsReadOnly) }
  } catch { }
  return [EddieInput]::IBeam()
}
[Console]::Out.WriteLine('{"ready":true}')

while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $c = $line | ConvertFrom-Json
    if ($null -ne $c.x) {
      [EddieInput]::Move([int]$c.x, [int]$c.y)
      if ($c.a -ne 'move') { Start-Sleep -Milliseconds 30 }
    }
    switch ($c.a) {
      'move' { }
      'probe' { }
      'down' { [EddieInput]::Button($true) }
      'up' { [EddieInput]::Button($false) }
      'click' { [EddieInput]::Click($false, 1) }
      'double_click' { [EddieInput]::Click($false, 2) }
      'right_click' { [EddieInput]::Click($true, 1) }
      'scroll' {
        if ($c.amount) { [EddieInput]::Wheel([int]$c.amount) }
        if ($c.across) { [EddieInput]::WheelAcross([int]$c.across) }
      }
      'type' { [EddieInput]::Text([string]$c.text) }
      'key' {
        $keys = @($c.keys)
        try { foreach ($k in $keys) { [EddieInput]::Down([uint16]$k) } }
        finally { for ($i = $keys.Count - 1; $i -ge 0; $i--) { [EddieInput]::Up([uint16]$keys[$i]) } }
      }
      default { throw "Unbekannter Auftrag: $($c.a)" }
    }
    if ($c.probe -or $c.a -eq 'probe') {
      [Console]::Out.WriteLine((@{ ok = $true; typing = [bool](Test-Typing) } | ConvertTo-Json -Compress))
    } else {
      [Console]::Out.WriteLine('{"ok":true}')
    }
  } catch {
    [Console]::Out.WriteLine((@{ ok = $false; error = "$($_.Exception.Message)" } | ConvertTo-Json -Compress))
  }
}
