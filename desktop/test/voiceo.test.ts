import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createVoiceo } from '../src/main/voiceo.ts';

/** Ein Voiceo zum Prüfen: merkt sich jeden Aufruf außer der Statusfrage. */
async function fake(options: { features?: string[]; delay?: number; answer?: object }) {
  const paths: string[] = [];
  const bodies: string[] = [];
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      if (request.url === '/v1/status') return response.end(JSON.stringify({ app: 'voiceo', state: 'idle', features: options.features }));
      paths.push(request.url!);
      bodies.push(body);
      setTimeout(() => response.end(JSON.stringify(options.answer ?? { ok: true, text: 'Hallo Eddie' })), options.delay ?? 0);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, paths, bodies, close: () => new Promise((done) => server.close(done)) };
}

test('die eigene Aufnahme geht als WAV an Voiceo, und das Abschreiben darf länger dauern', async () => {
  const voiceo = await fake({ features: ['insert', 'transcribe'], delay: 400 });
  const client = createVoiceo(voiceo.base, 100, 5000);
  await client.check();
  assert.equal(await client.transcribe(new TextEncoder().encode('RIFF….WAVE')), 'Hallo Eddie');
  assert.deepEqual(voiceo.paths, ['/v1/transcribe']);
  assert.match(voiceo.bodies[0]!, /^RIFF/);
  await voiceo.close();
});

test('ein älteres Voiceo wird gemeldet und nimmt nie selbst auf', async () => {
  for (const features of [undefined, ['insert', 'cancel']]) {
    const voiceo = await fake({ features });
    await assert.rejects(createVoiceo(voiceo.base).check(), /aktualisiere Voiceo/);
    assert.deepEqual(voiceo.paths, []);
    await voiceo.close();
  }
});

test('Fehler von Voiceo und ein fehlendes Voiceo werden gemeldet', async () => {
  const voiceo = await fake({ features: ['transcribe'], answer: { ok: false, error: 'Keine Sprache erkannt' } });
  await assert.rejects(createVoiceo(voiceo.base).transcribe(new Uint8Array(4)), /Keine Sprache erkannt/);
  await voiceo.close();
  await assert.rejects(createVoiceo(voiceo.base).check(), /Voiceo läuft nicht/);
});
