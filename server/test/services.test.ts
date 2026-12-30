import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appointments } from '../src/services/index.ts';
import { parseObject } from '../src/services/connector.ts';
import { chatPrompt } from '../src/agent/prompt.ts';
import { FakeRunner, pair, startApp } from './helpers.ts';

/** Ein Website-MCP zum Anfassen: antwortet wie der echte. */
function fakeWebsite(app: Awaited<ReturnType<typeof startApp>>['app']) {
  const today = new Date().toLocaleDateString('sv');
  app.config.update({ mcpServers: { website: { type: 'http', url: 'https://example.invalid/mcp', allow: [] } } });
  app.extensions.call = async (_name, tool) =>
    tool === 'dayloop_kalender' ? { heute: today, deadlines: { ueberfaellig: [{ id: '1', titel: 'Alt', uhrzeit: null }], [today]: [{ id: '2', titel: 'Physik', uhrzeit: '18:00' }] } } : {};
}

test('Kalender: ohne Website-MCP ein klarer Hinweis, mit ihm kommen die Dayloop-Fristen dazu', async () => {
  const { app, port } = await startApp({ runner: new FakeRunner() });
  const pc = await pair(app, port, 'pc');
  assert.equal((await pc.peer.request('services.state')).website.state, 'missing');
  const offline = await pc.peer.request('services.calendar', { days: 7 });
  assert.deepEqual(offline.items, []);
  assert.deepEqual(offline.notes.map((n: string) => /Handy/.test(n)), [true]);

  fakeWebsite(app);
  const agenda = await pc.peer.request('services.calendar', { days: 7 });
  assert.deepEqual(agenda.items.map((a: any) => [a.title, !!a.overdue]), [['Alt', true], ['Physik', false]]);
});

test('Quellen: Dayloop-Adresse als Einstellung, die Seiten kennt Eddie ohne ihren Abfrageteil', async () => {
  const { app, port } = await startApp({ runner: new FakeRunner() });
  const pc = await pair(app, port, 'pc');
  assert.equal((await pc.peer.request('services.state')).dayloop, '');
  await assert.rejects(pc.peer.request('settings.set', { patch: { dayloopUrl: 'javascript:alert(1)' } }));
  await pc.peer.request('settings.set', { patch: { dayloopUrl: 'https://dayloop.example' } });
  assert.equal((await pc.peer.request('services.state')).dayloop, 'https://dayloop.example');

  const page = { id: 'post', name: 'Schulmail', type: 'browser', url: 'https://mail.schule.example/?schluessel=geheim', enabled: false, everyMinutes: 60, instruction: '' };
  await pc.peer.request('settings.set', { patch: { watchers: [page] } });
  const prompt = chatPrompt({ settings: app.config.value, sticky: '', index: '' });
  assert.match(prompt, /Schulmail: https:\/\/mail\.schule\.example\/\n/);
  assert.doesNotMatch(prompt, /geheim/);
});

test('Nachrichten: nur das Handy liefert sie, Doppeltes zählt einmal, Antworten gehen ans Handy', async () => {
  const { app, port } = await startApp({ runner: new FakeRunner() });
  const pc = await pair(app, port, 'pc');
  const note = { app: 'signal', who: 'Lena', canReply: true, messages: [{ from: 'Lena', text: 'Kommst du?', at: Date.now() - 1000, mine: false }] };
  await assert.rejects(pc.peer.request('messages.push', note), /Handy/);
  await assert.rejects(pc.peer.request('services.reply', { id: 'signal|Lena', text: 'Ja' }), /gibt es nicht/);

  const phone = await pair(app, port, 'phone', ['data']);
  const asked: any[] = [];
  phone.peer.handle('phone.data', (p) => (asked.push(p), p.what === 'calendar' ? { events: [{ title: 'Zahnarzt', start: Date.now() + 3_600_000, end: Date.now() + 7_200_000, allDay: false, calendar: 'Google' }] } : { ok: true }));
  await phone.peer.request('messages.push', note);
  await phone.peer.request('messages.push', note);
  await assert.rejects(phone.peer.request('messages.push', { ...note, app: 'unbekannt' }), /Unbekannt/);
  let threads = await pc.peer.request('services.messages');
  assert.equal(threads.length, 1);
  assert.equal(threads[0].messages.length, 1);

  await pc.peer.request('services.reply', { id: threads[0].id, text: 'Ja, um 5' });
  assert.deepEqual(asked.at(-1), { what: 'reply', app: 'signal', who: 'Lena', text: 'Ja, um 5' });
  // die eigene Antwort kommt mit der nächsten Benachrichtigung zurück
  await phone.peer.request('messages.push', { ...note, messages: [...note.messages, { from: '', text: 'Ja, um 5', at: Date.now(), mine: true }] });
  threads = await pc.peer.request('services.messages');
  assert.deepEqual(threads[0].messages.map((m: any) => m.text), ['Kommst du?', 'Ja, um 5']);

  const agenda = await pc.peer.request('services.calendar', { days: 3 });
  assert.ok(agenda.items.some((a: any) => a.title === 'Zahnarzt'));
  assert.match(await app.services.digest('nachrichten'), /Signal: Lena/);
  await pc.peer.request('services.forget', { id: threads[0].id });
  assert.deepEqual(await pc.peer.request('services.messages'), []);
});

test('Gmail läuft nur mit den Lesewerkzeugen des Claude-Kontos', async () => {
  const runner = new FakeRunner(() => 'Hier: {"mails":[{"id":"t1","von":"Schule","betreff":"Test","datum":"2026-12-27 10:00","ungelesen":true}]}');
  const { app, port } = await startApp({ runner });
  const pc = await pair(app, port, 'pc');
  const mails = await pc.peer.request('services.mail');
  assert.equal(mails[0].subject, 'Test');
  const request = runner.calls.at(-1)!;
  assert.equal(request.connectors, true);
  assert.deepEqual(request.mcpServers, {});
  const signal = new AbortController().signal;
  assert.equal((await request.authorize('mcp__claude_ai_Gmail__get_thread', {}, signal)).allow, true);
  assert.equal((await request.authorize('mcp__claude_ai_Gmail__send_message', {}, signal)).allow, false);
  assert.equal((await request.authorize('Bash', { command: 'ls' }, signal)).allow, false);
  await assert.rejects(pc.peer.request('services.mail.read', { id: '../x' }), /gibt es nicht/);
  runner.script = () => '{"fehlt":true}';
  await assert.rejects(pc.peer.request('services.mail', { refresh: true }), /neu an/);
  assert.equal(parseObject('kein json'), null);
});

test('Termine über mehrere Tage stehen an jedem Tag', () => {
  const trip = appointments({ title: 'Fahrt', start: Date.UTC(2026, 11, 28), end: Date.UTC(2026, 11, 31), allDay: true, calendar: 'Samsung' });
  assert.deepEqual(trip.map((a) => a.day), ['2026-12-28', '2026-12-29', '2026-12-30']);
  const night = appointments({ title: 'LAN', start: new Date(2026, 11, 28, 20).getTime(), end: new Date(2026, 11, 29, 2).getTime(), allDay: false });
  assert.deepEqual(night.map((a) => [a.day, a.time, a.end]), [['2026-12-28', '20:00', null], ['2026-12-29', null, '02:00']]);
});
