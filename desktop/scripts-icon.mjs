// Zeichnet die Symbole der PC-App aus Eddies Figur (shared/avatar.ts), ohne Zusatzpakete.
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { DEFAULT_AVATAR } from '../shared/avatar.ts';
import { paintAvatar } from './src/main/icon.ts';

const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};

function png(size) {
  const pixels = paintAvatar(DEFAULT_AVATAR, size);
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

writeFileSync(new URL('./assets/icon.png', import.meta.url), png(512));
writeFileSync(new URL('./assets/tray.png', import.meta.url), png(32));
