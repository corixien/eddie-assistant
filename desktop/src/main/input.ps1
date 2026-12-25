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
}
"@
[EddieInput]::SetProcessDPIAware() | Out-Null
[Console]::Out.WriteLine('{"ready":true}')

while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $c = $line | ConvertFrom-Json
    if ($null -ne $c.x) { [EddieInput]::SetCursorPos([int]$c.x, [int]$c.y) | Out-Null; Start-Sleep -Milliseconds 40 }
    switch ($c.a) {
      'move' { }
      'click' { [EddieInput]::Click($false, 1) }
      'double_click' { [EddieInput]::Click($false, 2) }
      'right_click' { [EddieInput]::Click($true, 1) }
      'scroll' { [EddieInput]::Wheel([int]$c.amount) }
      'type' { [EddieInput]::Text([string]$c.text) }
      'key' {
        $keys = @($c.keys)
        try { foreach ($k in $keys) { [EddieInput]::Down([uint16]$k) } }
        finally { for ($i = $keys.Count - 1; $i -ge 0; $i--) { [EddieInput]::Up([uint16]$keys[$i]) } }
      }
      default { throw "Unbekannter Auftrag: $($c.a)" }
    }
    [Console]::Out.WriteLine('{"ok":true}')
  } catch {
    [Console]::Out.WriteLine((@{ ok = $false; error = "$($_.Exception.Message)" } | ConvertTo-Json -Compress))
  }
}
