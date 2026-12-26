import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { avatarSvg, DEFAULT_AVATAR, EYE_IDS, normalizeAvatar, SHAPE_IDS, SHAPES } from '../../shared/avatar.ts';
import { paintAvatar } from '../src/main/icon.ts';

test('Formen bestehen nur aus M, C und Z, die die Handy-App zeichnen kann', () => {
  for (const id of SHAPE_IDS) assert.match(SHAPES[id].d, /^M[-\d. ]+(C[-\d. ]+)+Z$/, id);
  for (const eyes of EYE_IDS) assert.ok(!/[ahlqstv]/i.test([...avatarSvg({ ...DEFAULT_AVATAR, eyes }).matchAll(/ d="([^"]+)"/g)].map((m) => m[1]).join('')), eyes);
});

test('die Dateien der Handy-App passen zu shared/avatar.ts', async () => {
  // @ts-expect-error: reines JavaScript ohne Typen
  const { files, root } = await import('../../scripts/gen-figure.mjs');
  for (const [file, content] of Object.entries(files())) {
    assert.equal(readFileSync(`${root}/${file}`, 'utf8').replace(/\r\n/g, '\n'), content, `${file} ist veraltet: node scripts/gen-figure.mjs`);
  }
});

test('Unbekanntes wird zur Standardfigur, die Symbole werden gemalt', () => {
  assert.deepEqual(normalizeAvatar({ shape: 'stern', color: 'rot', eyes: 3 }), DEFAULT_AVATAR);
  assert.deepEqual(normalizeAvatar({ shape: 'kreis', color: '#AA0011', eyes: 'oval' }), { shape: 'kreis', color: '#aa0011', eyes: 'oval' });
  const pixels = paintAvatar(DEFAULT_AVATAR, 32);
  const at = (x: number, y: number) => [...pixels.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];
  assert.equal(at(0, 0)[3], 0);
  assert.equal(at(16, 24)[3], 255);
  assert.deepEqual(at(11, 16), [16, 16, 20, 255]);
});
