/**
 * Eddies Figur: eine Form, eine Farbe, ein Paar Augen. Die einzige Quelle für PC, Handy und Symbole.
 * Alles liegt in einem Feld von 100 × 100 und besteht nur aus den Pfadbefehlen M, C und Z,
 * damit die Handy-App dieselben Pfade zeichnen kann (scripts/gen-figure.mjs).
 */
export const SHAPE_IDS = ['klecks', 'kreis', 'kiesel', 'fuenfeck', 'kissen', 'tropfen'] as const;
export const EYE_IDS = ['punkte', 'striche', 'gross', 'bogen', 'oval'] as const;
export type ShapeId = (typeof SHAPE_IDS)[number];
export type EyeId = (typeof EYE_IDS)[number];

export interface Avatar {
  shape: ShapeId;
  color: string;
  eyes: EyeId;
}

export interface EyePart {
  d: string;
  fill: 'ink' | 'white';
}
export interface Eye {
  cx: number;
  cy: number;
  parts: EyePart[];
}

export const INK = '#101014';
export const DEFAULT_AVATAR: Avatar = { shape: 'klecks', color: '#8b6cff', eyes: 'punkte' };

export const COLORS = [
  { label: 'Violett', value: '#8b6cff' },
  { label: 'Blau', value: '#3d8bff' },
  { label: 'Türkis', value: '#14b8a6' },
  { label: 'Grün', value: '#3fbf5f' },
  { label: 'Gelb', value: '#f2b01e' },
  { label: 'Orange', value: '#f9773c' },
  { label: 'Rot', value: '#ef4b5f' },
  { label: 'Pink', value: '#e764b8' },
] as const;

const round = (n: number) => Math.round(n * 100) / 100;

/** Geschlossene, weiche Kurve durch die Punkte (Catmull-Rom als kubische Béziers). */
function smooth(points: [number, number][]): string {
  const n = points.length;
  const at = (i: number) => points[(i + n) % n]!;
  let d = `M${round(at(0)[0])} ${round(at(0)[1])}`;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${round(c1[0]!)} ${round(c1[1]!)} ${round(c2[0]!)} ${round(c2[1]!)} ${round(p2[0])} ${round(p2[1])}`;
  }
  return `${d}Z`;
}

/** Form aus ihrem Radius je Winkel (0 = rechts, im Uhrzeigersinn). */
function polar(radius: (angle: number) => number, cy = 50, points = 36): string {
  return smooth(
    Array.from({ length: points }, (_, i) => {
      const a = (i / points) * Math.PI * 2;
      const r = radius(a);
      return [50 + Math.cos(a) * r, cy + Math.sin(a) * r] as [number, number];
    }),
  );
}

const superellipse = (rx: number, ry: number, n: number) => (a: number) => {
  const c = Math.abs(Math.cos(a) / rx);
  const s = Math.abs(Math.sin(a) / ry);
  return (c ** n + s ** n) ** (-1 / n);
};
const near = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
/** Fünfeck mit der Spitze oben, zum Kreis hin abgerundet. */
const pentagon = (a: number) => {
  const slice = (Math.PI * 2) / 5;
  const local = ((((a + Math.PI / 2) % slice) + slice) % slice) - slice / 2;
  return 0.55 * ((49 * Math.cos(slice / 2)) / Math.cos(local)) + 0.45 * 45;
};

export const SHAPES: Record<ShapeId, { label: string; d: string }> = {
  klecks: { label: 'Klecks', d: polar((a) => 45 + 1.8 * Math.sin(a * 3 + 0.6) + 1.2 * Math.cos(a * 2)) },
  kreis: { label: 'Kreis', d: polar(() => 45) },
  kiesel: { label: 'Kiesel', d: polar((a) => superellipse(47, 39, 2.3)(a) * (1 + 0.025 * Math.sin(a + 0.5))) },
  fuenfeck: { label: 'Fünfeck', d: polar(pentagon, 51.5) },
  kissen: { label: 'Kissen', d: polar(superellipse(44, 44, 3.6)) },
  tropfen: { label: 'Tropfen', d: polar((a) => 40.5 + 13 * Math.exp(-((near(a, -Math.PI / 2) / 0.55) ** 2)), 55) },
};

/** Ellipse als vier Kurven, wahlweise gedreht (Grad). */
export function ellipse(cx: number, cy: number, rx: number, ry: number, turn = 0): string {
  const k = 0.5523;
  const cos = Math.cos((turn * Math.PI) / 180);
  const sin = Math.sin((turn * Math.PI) / 180);
  const p = (x: number, y: number) => `${round(cx + x * cos - y * sin)} ${round(cy + x * sin + y * cos)}`;
  return (
    `M${p(rx, 0)}C${p(rx, ry * k)} ${p(rx * k, ry)} ${p(0, ry)}C${p(-rx * k, ry)} ${p(-rx, ry * k)} ${p(-rx, 0)}` +
    `C${p(-rx, -ry * k)} ${p(-rx * k, -ry)} ${p(0, -ry)}C${p(rx * k, -ry)} ${p(rx, -ry * k)} ${p(rx, 0)}Z`
  );
}

const pair = (left: number, right: number, cy: number, parts: (cx: number, side: -1 | 1) => EyePart[]): [Eye, Eye] => [
  { cx: left, cy, parts: parts(left, -1) },
  { cx: right, cy, parts: parts(right, 1) },
];
const arc = (cx: number): string =>
  `M${cx - 7.5} 49.5C${cx - 6} 41.5 ${cx + 6} 41.5 ${cx + 7.5} 49.5C${cx + 7} 51.5 ${cx + 4.8} 51.8 ${cx + 4} 49.8C${cx + 2.6} 46.4 ${cx - 2.6} 46.4 ${cx - 4} 49.8C${cx - 4.8} 51.8 ${cx - 7} 51.5 ${cx - 7.5} 49.5Z`;

export const EYES: Record<EyeId, { label: string; eyes: [Eye, Eye] }> = {
  punkte: {
    label: 'Punkte',
    eyes: pair(36.5, 63.5, 47, (x) => [
      { d: ellipse(x, 47, 7.2, 7.2), fill: 'ink' },
      { d: ellipse(x + 2.4, 44.6, 2.6, 2.6), fill: 'white' },
    ]),
  },
  striche: {
    label: 'Striche',
    eyes: pair(41, 58.5, 45, (x) => [{ d: ellipse(x, 45, 4.4, 9, -9), fill: 'white' }]),
  },
  gross: {
    label: 'Große Augen',
    eyes: pair(36, 64, 46, (x, side) => [
      { d: ellipse(x, 46, 11, 11), fill: 'white' },
      { d: ellipse(x - side * 2, 47, 5.6, 5.6), fill: 'ink' },
      { d: ellipse(x - side * 2 + 1.8, 45.2, 1.9, 1.9), fill: 'white' },
    ]),
  },
  bogen: {
    label: 'Fröhlich',
    eyes: pair(36.5, 63.5, 47, (x) => [{ d: arc(x), fill: 'ink' }]),
  },
  oval: {
    label: 'Oval',
    eyes: pair(38, 62, 47, (x) => [
      { d: ellipse(x, 47, 5.4, 9.6), fill: 'ink' },
      { d: ellipse(x + 1.6, 43.4, 2.1, 2.6), fill: 'white' },
    ]),
  },
};

export function normalizeAvatar(input: unknown): Avatar {
  const a = (input ?? {}) as Partial<Avatar>;
  return {
    shape: SHAPE_IDS.includes(a.shape as ShapeId) ? (a.shape as ShapeId) : DEFAULT_AVATAR.shape,
    color: /^#[0-9a-f]{6}$/i.test(String(a.color)) ? String(a.color).toLowerCase() : DEFAULT_AVATAR.color,
    eyes: EYE_IDS.includes(a.eyes as EyeId) ? (a.eyes as EyeId) : DEFAULT_AVATAR.eyes,
  };
}

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export function mix(a: string, b: string, share: number): string {
  const [x, y] = [channels(a), channels(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i]! - v) * share).toString(16).padStart(2, '0')).join('')}`;
}

/** Schrift auf der Akzentfarbe: dunkel auf hellen Farben, sonst weiß. */
export function onColor(color: string): string {
  const [r, g, b] = channels(color) as [number, number, number];
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? INK : '#ffffff';
}

/** Der Verlauf des Körpers: Licht oben links, Farbe, leicht dunklerer Rand. */
export const shades = (color: string) => ({ light: mix(color, '#ffffff', 0.45), base: color, dark: mix(color, '#000000', 0.2) });

/** Die Figur als eigenständiges SVG (Symbole, Infobereich). */
export function avatarSvg(input: Avatar, size = 100): string {
  const a = normalizeAvatar(input);
  const { light, base, dark } = shades(a.color);
  // eindeutig je Farbe, sonst greifen mehrere Figuren in einem Dokument denselben Verlauf
  const id = `eddie-${a.color.slice(1)}`;
  const eyes = EYES[a.eyes].eyes
    .flatMap((eye) => eye.parts)
    .map((part) => `<path d="${part.d}" fill="${part.fill === 'ink' ? INK : '#ffffff'}"/>`)
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">` +
    `<defs><radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="32" cy="26" r="78"><stop offset="0" stop-color="${light}"/><stop offset="0.55" stop-color="${base}"/><stop offset="1" stop-color="${dark}"/></radialGradient></defs>` +
    `<path d="${SHAPES[a.shape].d}" fill="url(#${id})"/>${eyes}</svg>`
  );
}
