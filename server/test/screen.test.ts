import assert from 'node:assert/strict';
import { test } from 'node:test';
import { screenInput } from '../../shared/screen.ts';
import { xdoKey } from '../src/screen.ts';
import { FakeRunner, pair, startApp } from './helpers.ts';

test('Fernsteuerung: nur bekannte Eingaben, Stellen als Anteil des Bildschirms', () => {
  assert.deepEqual(screenInput({ a: 'click', fx: 0.5, fy: 7 }), { a: 'click', fx: 0.5, fy: 1 });
  assert.equal(screenInput({ a: 'scroll', amount: 500 }).amount, 20);
  assert.equal(screenInput({ a: 'type', text: 'x'.repeat(5000) }).text!.length, 2000);
  assert.throws(() => screenInput({ a: 'run', text: 'rm -rf /' }), /Unbekannte Eingabe/);
  assert.throws(() => screenInput({ a: 'click' }), /Stelle/);
  assert.throws(() => screenInput({ a: 'drag', fx: 0, fy: 0 }), /Ziel/);
  assert.throws(() => screenInput({ a: 'key', key: 'ctrl+$(reboot)' }), /Unbekannte Taste/);
  assert.equal(xdoKey('ctrl+shift+enter'), 'ctrl+shift+Return');
  assert.equal(xdoKey('alt+f4'), 'alt+F4');
});

test('Fernsteuerung: das Handy sieht und bedient einen verbundenen PC, der das erlaubt', async () => {
  const { app, port } = await startApp({ runner: new FakeRunner() });
  const pc = await pair(app, port, 'pc', ['remote']);
  // Eddie darf ihn bedienen, fernsteuern lässt er sich trotzdem nicht
  const locked = await pair(app, port, 'pc', ['control']);
  const phone = await pair(app, port, 'phone');
  const got: any[] = [];
  pc.peer.handle('pc.screen', (p: any) => ({ data: 'aGk=', same: false, hash: 'h', width: p.max, height: 1, cursor: null }));
  pc.peer.handle('pc.input', (p: any) => (got.push(p), true));

  const targets = await phone.peer.request('screen.targets', {});
  assert.deepEqual(targets.filter((t: any) => t.id !== 'server'), [{ id: pc.deviceId, name: 'Test-pc' }], 'nur wer die Fernsteuerung erlaubt');
  assert.deepEqual((await pc.peer.request('screen.targets', {})).filter((t: any) => t.id !== 'server'), [], 'nicht sich selbst');
  assert.equal((await phone.peer.request('screen.frame', { target: pc.deviceId, max: 9000 })).width, 2560);
  await phone.peer.request('screen.input', { target: pc.deviceId, a: 'click', fx: 0.25, fy: 0.5, run: 'x' });
  assert.deepEqual(got, [{ a: 'click', fx: 0.25, fy: 0.5, by: 'Test-phone' }]);
  await assert.rejects(phone.peer.request('screen.frame', { target: locked.deviceId }), /nicht erreichbar/);

  app.config.update({ allowTerminal: false });
  await assert.rejects(phone.peer.request('screen.input', { target: pc.deviceId, a: 'click', fx: 0, fy: 0 }), /abgeschaltet/);
});
