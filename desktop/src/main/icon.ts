/** Malt Eddies Figur ohne Fremdbibliothek in Bildpunkte (Infobereich, Fenster- und Programmsymbol). */
import { EYES, INK, normalizeAvatar, shades, SHAPES, type Avatar } from '../../../shared/avatar.ts';

type Point = [number, number];
const STEPS = 12;
const SAMPLES = 4;

/** Pfad aus M, C und Z in einen Vieleckzug zerlegen. */
export function flatten(d: string): Point[] {
  const out: Point[] = [];
  let at: Point = [0, 0];
  for (const [, command, list] of d.matchAll(/([MCZ])([^MCZ]*)/g)) {
    const n = list!.trim().split(/[\s,]+/).map(Number);
    if (command === 'M') out.push((at = [n[0]!, n[1]!]));
    if (command !== 'C') continue;
    for (let i = 0; i + 5 < n.length; i += 6) {
      const [x1, y1, x2, y2, x, y] = n.slice(i, i + 6) as [number, number, number, number, number, number];
      for (let step = 1; step <= STEPS; step++) {
        const t = step / STEPS;
        const u = 1 - t;
        out.push([
          u * u * u * at[0] + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
          u * u * u * at[1] + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y,
        ]);
      }
      at = [x, y];
    }
  }
  return out;
}

/** Wo die Zeile in Höhe y die Kanten schneidet, von links nach rechts. */
function crossings(polygon: Point[], y: number): number[] {
  const xs: number[] = [];
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!;
    const [xj, yj] = polygon[j]!;
    if (yi > y !== yj > y) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
  }
  return xs.sort((a, b) => a - b);
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** RGBA-Bildpunkte, size × size. */
export function paintAvatar(input: Avatar, size: number): Buffer {
  const avatar = normalizeAvatar(input);
  const colors = shades(avatar.color);
  const [light, base, dark] = [rgb(colors.light), rgb(colors.base), rgb(colors.dark)];
  // derselbe Verlauf wie im SVG: Mitte (32, 26), Radius 78, Farbe bei 55 %
  const body = (x: number, y: number) => {
    const t = Math.min(1, Math.hypot(x - 32, y - 26) / 78);
    const [a, b, k] = t < 0.55 ? [light, base, t / 0.55] : [base, dark, (t - 0.55) / 0.45];
    return [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * k);
  };
  const layers = [
    { polygon: flatten(SHAPES[avatar.shape].d), color: body },
    ...EYES[avatar.eyes].eyes.flatMap((eye) => eye.parts).map((part) => {
      const flat = rgb(part.fill === 'ink' ? INK : '#ffffff');
      return { polygon: flatten(part.d), color: () => flat };
    }),
  ];

  const out = Buffer.alloc(size * size * 4);
  const sum = new Float64Array(size * 4);
  for (let py = 0; py < size; py++) {
    sum.fill(0);
    for (let sy = 0; sy < SAMPLES; sy++) {
      const y = ((py + (sy + 0.5) / SAMPLES) / size) * 100;
      const rows = layers.map((layer) => crossings(layer.polygon, y));
      const next = layers.map(() => 0);
      for (let sx = 0; sx < size * SAMPLES; sx++) {
        const x = ((sx + 0.5) / (size * SAMPLES)) * 100;
        let color: number[] | null = null;
        for (let l = 0; l < layers.length; l++) {
          const xs = rows[l]!;
          while (next[l]! < xs.length && xs[next[l]!]! <= x) next[l]!++;
          if (next[l]! % 2 === 1) color = layers[l]!.color(x, y);
        }
        if (!color) continue;
        const i = Math.floor(sx / SAMPLES) * 4;
        for (let c = 0; c < 3; c++) sum[i + c]! += color[c]!;
        sum[i + 3]! += 1;
      }
    }
    for (let px = 0; px < size; px++) {
      const covered = sum[px * 4 + 3]!;
      if (!covered) continue;
      const i = (py * size + px) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = Math.round(sum[px * 4 + c]! / covered);
      out[i + 3] = Math.round((covered / (SAMPLES * SAMPLES)) * 255);
    }
  }
  return out;
}

/** Für nativeImage.createFromBitmap: BGRA mit eingerechneter Deckkraft. */
export function bitmapAvatar(avatar: Avatar, size: number): Buffer {
  const rgba = paintAvatar(avatar, size);
  const out = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3]! / 255;
    out[i] = Math.round(rgba[i + 2]! * a);
    out[i + 1] = Math.round(rgba[i + 1]! * a);
    out[i + 2] = Math.round(rgba[i]! * a);
    out[i + 3] = rgba[i + 3]!;
  }
  return out;
}
