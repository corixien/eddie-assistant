// Zeichnet Eddies Symbole (Klecks mit zwei Augen) als PNG, ohne Zusatzpakete.
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, t))));

function draw(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const base = [139, 108, 255];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rgba = [0, 0, 0, 0];
      const samples = [];
      for (const dy of [0.25, 0.75]) for (const dx of [0.25, 0.75]) samples.push(pixel((x + dx) / size, (y + dy) / size));
      for (let i = 0; i < 4; i++) rgba[i] = Math.round(samples.reduce((s, p) => s + p[i], 0) / 4);
      raw.set(rgba, y * (size * 4 + 1) + 1 + x * 4);
    }
  }
  function pixel(u, v) {
    const dx = u - 0.5, dy = v - 0.5;
    const angle = Math.atan2(dy, dx);
    const radius = 0.45 + 0.018 * Math.sin(angle * 3 + 0.6) + 0.012 * Math.cos(angle * 2);
    if (Math.hypot(dx, dy) > radius) return [0, 0, 0, 0];
    for (const ex of [0.365, 0.635]) {
      if (Math.hypot(u - ex - 0.012, v - 0.45) < 0.028) return [255, 255, 255, 255];
      if (Math.hypot(u - ex, v - 0.47) < 0.072) return [16, 16, 20, 255];
    }
    const light = Math.hypot(u - 0.32, v - 0.26);
    const color = light < 0.45 ? mix([196, 181, 255], base, light / 0.45) : mix(base, [110, 86, 204], (light - 0.45) / 0.4);
    return [...color, 255];
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

writeFileSync(new URL('./assets/icon.png', import.meta.url), draw(512));
writeFileSync(new URL('./assets/tray.png', import.meta.url), draw(32));
