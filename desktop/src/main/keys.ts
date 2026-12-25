/** Tastenkombinationen wie „ctrl+shift+s“ in Windows-Tastencodes. */
const NAMED: Record<string, number> = {
  ctrl: 0x11, control: 0x11, strg: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, cmd: 0x5b, meta: 0x5b,
  enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, space: 0x20, backspace: 0x08,
  delete: 0x2e, del: 0x2e, entf: 0x2e, insert: 0x2d, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, printscreen: 0x2c,
  ',': 0xbc, '.': 0xbe, '-': 0xbd, '=': 0xbb, plus: 0xbb, '/': 0xbf, ';': 0xba, '`': 0xc0, '[': 0xdb, ']': 0xdd, "'": 0xde, '\\': 0xdc,
};

export function parseKeys(combo: string): number[] {
  const parts = combo.trim().toLowerCase().split(/\s*\+\s*/).filter(Boolean);
  if (!parts.length || parts.length > 5) throw new Error(`Unbekannte Taste: ${combo}`);
  return parts.map((part) => {
    if (part in NAMED) return NAMED[part]!;
    if (/^[a-z]$/.test(part)) return part.toUpperCase().charCodeAt(0);
    if (/^[0-9]$/.test(part)) return part.charCodeAt(0);
    const f = part.match(/^f([1-9]|1[0-9]|2[0-4])$/);
    if (f) return 0x6f + Number(f[1]);
    throw new Error(`Unbekannte Taste: ${part}`);
  });
}

/** Bildkoordinaten (vom verkleinerten Bildschirmfoto) in echte Pixel. */
export function toScreen(x: number, y: number, shot: { scale: number; offsetX: number; offsetY: number; width: number; height: number }): { x: number; y: number } {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > shot.width || y > shot.height) {
    throw new Error(`Koordinaten außerhalb des Bildschirmfotos (${shot.width}×${shot.height})`);
  }
  return { x: Math.round(shot.offsetX + x * shot.scale), y: Math.round(shot.offsetY + y * shot.scale) };
}
