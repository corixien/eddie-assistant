import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createVoiceo } from '../src/main/voiceo.ts';

/** Ein Voiceo zum Prüfen: antwortet auf /v1/dictate erst nach `delay` ms. */
async function fake(options: { features?: string[]; delay?: number; answer?: object }) {
  const bodies: string[] = [];
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      if (request.url === '/v1/status') return response.end(JSON.stringify({ app: 'voiceo', state: 'idle', features: options.features }));
      bodies.push(body);
      setTimeout(() => response.end(JSON.stringify(options.answer ?? { ok: true, text: 'Hallo Eddie' })), options.delay ?? 0);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, bodies, close: () => new Promise((done) => server.close(done)) };
}

test('Diktat wartet länger als die kurzen Aufrufe und holt nur den Text', async () => {
  const voiceo = await fake({ features: ['insert', 'cancel'], delay: 400 });
  const result = await createVoiceo(voiceo.base, 100, 5000).dictate();
  assert.deepEqual(result, { text: 'Hallo Eddie', typed: false });
  assert.deepEqual(voiceo.bodies, ['{"insert":false}']);
  await voiceo.close();
});

test('ältere Versionen tippen selbst: kein Body, Text nicht doppelt einsetzen', async () => {
  const voiceo = await fake({});
  assert.deepEqual(await createVoiceo(voiceo.base).dictate(), { text: 'Hallo Eddie', typed: true });
  assert.deepEqual(voiceo.bodies, ['']);
  await voiceo.close();
});

test('Fehler von Voiceo und ein fehlendes Voiceo werden gemeldet', async () => {
  const voiceo = await fake({ answer: { ok: false, error: 'Keine Sprache erkannt' } });
  await assert.rejects(createVoiceo(voiceo.base).dictate(), /Keine Sprache erkannt/);
  await voiceo.close();
  await assert.rejects(createVoiceo(voiceo.base).dictate(), /Voiceo läuft nicht/);
});

test('mit „transcribe“ geht die eigene Aufnahme als WAV an Voiceo, ohne dessen Mikrofon', async () => {
  const voiceo = await fake({ features: ['transcribe'] });
  const client = createVoiceo(voiceo.base);
  assert.equal(await client.engine(), 'transcribe');
  assert.equal(await client.transcribe(new TextEncoder().encode('RIFF….WAVE')), 'Hallo Eddie');
  assert.equal(voiceo.bodies.length, 1);
  assert.match(voiceo.bodies[0]!, /^RIFF/);
  await voiceo.close();
  const old = await fake({});
  assert.equal(await createVoiceo(old.base).engine(), 'voiceo');
  await old.close();
});
