/** Die Teile der PC-App ohne Fenster: Adressen, Tasten, Ablage, Verbindung zum echten Server. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeRunner, startApp, tempDir } from '../../server/test/helpers.ts';
import { createPairCode } from '../../server/src/auth.ts';
import { Connection, normalizeUrl, pairDevice, parsePairLink, wsUrl } from '../src/main/connection.ts';
import { parseKeys, toScreen } from '../../shared/keys.ts';
import { Store } from '../src/main/store.ts';

test('Adressen und Kopplungslink', () => {
  assert.equal(normalizeUrl('eddie.netz.ts.net/'), 'https://eddie.netz.ts.net');
  assert.equal(normalizeUrl('192.168.1.5:4517'), 'http://192.168.1.5:4517');
  assert.equal(wsUrl('https://a.de'), 'wss://a.de/ws');
  assert.deepEqual(parsePairLink('eddie://pair?url=https%3A%2F%2Fa.de&code=ABCD2345'), { url: 'https://a.de', code: 'ABCD2345' });
  assert.equal(parsePairLink('https://a.de'), null);
});

test('Tasten und Koordinaten', () => {
  assert.deepEqual(parseKeys('ctrl+shift+s'), [0x11, 0x10, 0x53]);
  assert.deepEqual(parseKeys('F5'), [0x74]);
  assert.throws(() => parseKeys('ctrl+quatsch'), /Unbekannte Taste/);
  const shot = { scale: 2, offsetX: 0, offsetY: 0, width: 960, height: 540 };
  assert.deepEqual(toScreen(100, 200, shot), { x: 200, y: 400 });
  assert.throws(() => toScreen(2000, 1, shot), /außerhalb/);
});

test('Das Token liegt nie im Klartext in der Datei', () => {
  const file = join(tempDir('eddie-store-'), 'desktop.json');
  const crypter = { isAvailable: () => true, encrypt: (t: string) => Buffer.from(t).reverse().toString('base64'), decrypt: (d: string) => Buffer.from(d, 'base64').reverse().toString() };
  new Store(file, crypter).save({ mode: 'remote', token: 'streng-geheimes-token', url: 'https://a.de' });
  assert.ok(!readFileSync(file, 'utf8').includes('streng-geheimes-token'));
  assert.equal(new Store(file, crypter).value.token, 'streng-geheimes-token');
});

test('Koppeln, verbinden, chatten, Server-Auftrag an den PC', async () => {
  const { app, port } = await startApp({ runner: new FakeRunner(() => 'Hallo vom Server') });
  const url = `http://127.0.0.1:${port}`;
  await assert.rejects(pairDevice(url, 'FALSCHER1', 'PC'), /Code/);
  const { token } = await pairDevice(url, createPairCode(app.db), 'PC');

  const asked: unknown[] = [];
  const connection = new Connection({ url, token, capabilities: () => ['control'], handlers: { 'pc.do': (request) => (asked.push(request), { text: 'ok' }) } });
  const states: string[] = [];
  connection.on('state', (s) => states.push(s));
  const events: [string, any][] = [];
  connection.on('event', (name, data) => events.push([name, data]));
  connection.start();
  while (connection.state !== 'online') await once(connection, 'state');

  await connection.call('chat.send', { text: 'Hallo' });
  while (!events.some(([n, d]) => n === 'chat.message' && d.role === 'eddie')) await once(connection, 'event');
  assert.equal((await connection.call<unknown[]>('chat.history', { limit: 5 })).length, 2);
  assert.deepEqual(await app.hub.request('pc', 'control', 'pc.do', { action: 'info' }, 5000), { text: 'ok' });
  assert.deepEqual(asked, [{ action: 'info' }]);
  connection.stop();
  assert.deepEqual(states, ['connecting', 'online', 'offline']);

  // falsches Token: nicht endlos neu versuchen
  const stranger = new Connection({ url, token: 'x'.repeat(43), capabilities: () => [], handlers: {} });
  stranger.start();
  while (stranger.state !== 'rejected') await once(stranger, 'state');
  stranger.stop();
});
