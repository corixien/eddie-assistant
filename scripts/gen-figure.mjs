// Erzeugt aus shared/avatar.ts die Formen und Symbole der Handy-App.
// Aufruf: node scripts/gen-figure.mjs  (der Test desktop/test/figure.test.ts prüft, dass alles aktuell ist)
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COLORS, DEFAULT_AVATAR, ellipse, EYE_IDS, EYES, INK, SHAPE_IDS, SHAPES, shades } from '../shared/avatar.ts';

const argb = (hex) => `#FF${hex.slice(1).toUpperCase()}`;
const HEADER = '<?xml version="1.0" encoding="utf-8"?>\n<!-- Erzeugt von scripts/gen-figure.mjs aus shared/avatar.ts, nicht von Hand ändern. -->\n';

const vector = (dp, view, inner) =>
  `${HEADER}<vector xmlns:android="http://schemas.android.com/apk/res/android" xmlns:aapt="http://schemas.android.com/aapt"\n` +
  `    android:width="${dp}dp" android:height="${dp}dp" android:viewportWidth="${view}" android:viewportHeight="${view}">\n${inner}</vector>\n`;

const group = (scale, offset, inner) =>
  `    <group android:scaleX="${scale}" android:scaleY="${scale}" android:translateX="${offset}" android:translateY="${offset}">\n${inner}    </group>\n`;

const path = (d, color) => `        <path android:fillColor="${color}" android:pathData="${d}" />\n`;

function body(color) {
  const { light, base, dark } = shades(color);
  return (
    `        <path android:pathData="${SHAPES[DEFAULT_AVATAR.shape].d}">\n` +
    `            <aapt:attr name="android:fillColor">\n` +
    `                <gradient android:type="radial" android:centerX="32" android:centerY="26" android:gradientRadius="78">\n` +
    `                    <item android:offset="0" android:color="${argb(light)}" />\n` +
    `                    <item android:offset="0.55" android:color="${argb(base)}" />\n` +
    `                    <item android:offset="1" android:color="${argb(dark)}" />\n` +
    `                </gradient>\n` +
    `            </aapt:attr>\n` +
    `        </path>\n`
  );
}

const eyeParts = (eyes) => eyes.flatMap((eye) => eye.parts).map((p) => path(p.d, p.fill === 'ink' ? argb(INK) : '#FFFFFFFF')).join('');
/** Geschlossene Augen: zwei flache Striche. */
const closed = () => EYES[DEFAULT_AVATAR.eyes].eyes.map((eye) => path(ellipse(eye.cx, eye.cy, 7, 1.4), argb(INK))).join('');
const shifted = (dx, dy) => `        <group android:translateX="${dx}" android:translateY="${dy}">\n${eyeParts(EYES[DEFAULT_AVATAR.eyes].eyes)}        </group>\n`;

/** Einfarbig: der Körper mit ausgestanzten Augen. */
const mono = () =>
  path(
    SHAPES[DEFAULT_AVATAR.shape].d + EYES[DEFAULT_AVATAR.eyes].eyes.map((eye) => ellipse(eye.cx, eye.cy, 7.6, 9)).join(''),
    '#FFFFFFFF',
  ).replace('android:pathData', 'android:fillType="evenOdd" android:pathData');

const java = () => {
  const strings = (list) => list.map((s) => `            "${s}"`).join(',\n');
  const parts = (id) =>
    `            {\n${EYES[id].eyes
      .map((eye) => `                    {"${eye.cx}", "${eye.cy}", ${eye.parts.map((p) => `"${p.fill === 'ink' ? 'i' : 'w'}${p.d}"`).join(', ')}}`)
      .join(',\n')}}`;
  return `package app.buddy.assistant;

/** Erzeugt von scripts/gen-figure.mjs aus shared/avatar.ts, nicht von Hand ändern. */
final class EddieShapes {
    static final String DEFAULT_SHAPE = "${DEFAULT_AVATAR.shape}", DEFAULT_EYES = "${DEFAULT_AVATAR.eyes}";
    static final int DEFAULT_COLOR = 0x${argb(DEFAULT_AVATAR.color).slice(1)};

    static final String[] SHAPE_IDS = {${SHAPE_IDS.map((s) => `"${s}"`).join(', ')}};
    static final String[] SHAPE_PATHS = {
${strings(SHAPE_IDS.map((id) => SHAPES[id].d))}};

    static final String[] EYE_IDS = {${EYE_IDS.map((s) => `"${s}"`).join(', ')}};
    /** Je Augenart zwei Augen: Mitte x, Mitte y, dann die Teile ('i' dunkel, 'w' weiß). */
    static final String[][][] EYE_PARTS = {
${EYE_IDS.map(parts).join(',\n')}};

    static final int[] COLORS = {${COLORS.map((c) => `0x${argb(c.value).slice(1)}`).join(', ')}};

    private EddieShapes() {
    }
}
`;
};

/** Alles, woraus der Android-Build die App-Symbole in jedem Aussehen baut (android/app/build.gradle.kts). */
const icons = () =>
  `${JSON.stringify(
    {
      shapes: SHAPE_IDS.map((id) => ({ id, d: SHAPES[id].d })),
      eyes: EYE_IDS.map((id) => ({
        id,
        parts: EYES[id].eyes.flatMap((eye) => eye.parts).map((p) => ({ d: p.d, color: p.fill === 'ink' ? argb(INK) : '#FFFFFFFF' })),
        holes: EYES[id].eyes.map((eye) => ellipse(eye.cx, eye.cy, 7.6, 9)).join(''),
      })),
      colors: COLORS.map((c) => {
        const { light, base, dark } = shades(c.value);
        return { light: argb(light), base: argb(base), dark: argb(dark) };
      }),
      default: { shape: DEFAULT_AVATAR.shape, color: COLORS.findIndex((c) => c.value === DEFAULT_AVATAR.color), eyes: DEFAULT_AVATAR.eyes },
    },
    null,
    1,
  )}\n`;

export function files() {
  const color = DEFAULT_AVATAR.color;
  const eyes = EYES[DEFAULT_AVATAR.eyes].eyes;
  const face = (inner) => vector(60, 56, group(0.56, 0, inner));
  const res = 'android/app/src/main/res/drawable';
  return {
    'android/app/eddie-icons.json': icons(),
    'android/app/src/eddie/java/app/buddy/assistant/EddieShapes.java': java(),
    'android/app/src/eddie/res/drawable/ic_eddie.xml': vector(24, 24, group(0.24, 0, mono())),
    [`${res}/ic_launcher_foreground.xml`]: vector(108, 108, group(0.62, 23, body(color) + eyeParts(eyes))),
    [`${res}/ic_launcher_monochrome.xml`]: vector(108, 108, group(0.62, 23, mono())),
    [`${res}/bubble_face.xml`]: face(body(color) + eyeParts(eyes)),
    [`${res}/bubble_face_thinking.xml`]: face(body(color) + shifted(5, -4)),
    [`${res}/bubble_face_paused.xml`]: face(body('#6e628f') + closed()),
    [`${res}/bubble_face_brace.xml`]: face(body(color) + eyeParts(EYES.bogen.eyes)),
    [`${res}/bubble_face_fired.xml`]: face(body(color) + eyeParts(EYES.gross.eyes)),
  };
}

export const root = fileURLToPath(new URL('..', import.meta.url));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [file, content] of Object.entries(files())) writeFileSync(`${root}/${file}`, content);
  console.log('Figur für die Handy-App erzeugt.');
}
