// Prüft die Fernsteuerung an einem echten (virtuellen) X-Bildschirm: Bild holen, Maus setzen, tippen.
// Aufruf: DISPLAY=:99 node install/screen-test.mjs
import assert from 'node:assert/strict';
import { RemoteScreen } from '../server/src/screen.ts';

const screen = new RemoteScreen(() => null);
const first = await screen.frame(undefined, 640);
assert.equal(first.width, 640);
assert.equal(first.height, 360);
assert.equal(Buffer.from(first.data, 'base64').subarray(0, 2).toString('hex'), 'ffd8', 'ein JPEG');
await screen.input({ a: 'move', fx: 0.25, fy: 0.5 });
await screen.input({ a: 'click', fx: 0.25, fy: 0.5 });
await screen.input({ a: 'scroll', amount: 2 });
await screen.input({ a: 'type', text: 'Hallo' });
await screen.input({ a: 'key', key: 'ctrl+a' });
const next = await screen.frame(undefined, 640);
assert.ok(Math.abs(next.cursor.fx - 0.25) < 0.01 && Math.abs(next.cursor.fy - 0.5) < 0.01, JSON.stringify(next.cursor));
assert.equal((await screen.frame(next.hash, 640)).same, true, 'unverändert: kein neues Bild');
console.log('Fernsteuerung ok');
