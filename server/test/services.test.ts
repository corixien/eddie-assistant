import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appointments } from '../src/services/index.ts';
import { parseObject } from '../src/services/connector.ts';
import { FakeRunner, pair, startApp } from './helpers.ts';

/** Ein Website-MCP zum Anfassen: merkt sich die Aufrufe und antwortet wie der echte. */
function fakeWebsite(app: Awaited<ReturnType<typeof startApp>>['app']) {
  const calls: { tool: string; args: any }[] = [];
  const today = new Date().toLocaleDateString('sv');
  app.config.update({ mcpServers: { website: { type: 'http', url: 'https://example.invalid/mcp', allow: [] } } });
  app.extensions.call = async (_name, tool, args = {}) => {
    calls.push({ tool, args });
    if (tool === 'dayloop_kalender') return { heute: today, deadlines: { ueberfaellig: [{ id: '1', titel: 'Alt', uhrzeit: null }], [today]: [{ id: '2', titel: 'Physik', uhrzeit: '18:00' }] } };
    if (tool === 'dayloop_aufgaben') return { aufgaben: [{ id: 'a', titel: 'Vokabeln', deadline: `${today} 20:00`, punkte: [{ titel: 'Lektion 3', erledigt: false, punkt_id: 'x1' }] }, { id: 'b', titel: 'Später erst', deadline: '2099-01-01', in_todo_ab_min_vorher: 60 }] };
    if (tool === 'vertretungsplan_lesen') return { stand: '27.12. 08:00', tage: [{ tag: '28.12. Montag', nachrichten: [], eintraege: [{ 'Klasse(n)': '9a', Stunde: '3', Raum: '---' }] }] };
    if (tool === 'moodle_fristen') return [{ name: 'Aufsatz', faellig: '2026-12-30 23:59', kurs: 'Deutsch', url: 'javascript:alert(1)' }];
    if (tool === 'navigium_auftraege') throw new Error('Anmeldung fehlgeschlagen');
    return {};
  };
  return calls;
}

test('Dienste: ohne Website-MCP ein klarer Hinweis, mit ihm Aufgaben, Fristen und Schule', async () => {
  const { app, port } = await startApp({ runner: new FakeRunner() });
  const pc = await pair(app, port, 'pc');
  assert.equal((await pc.peer.request('services.state')).website.state, 'missing');
  await assert.rejects(pc.peer.request('services.tasks'), /noch nicht verbunden/);
  const offline = await pc.peer.request('services.calendar', { days: 7 });
  assert.deepEqual(offline.items, []);
  assert.deepEqual(offline.notes.map((n: string) => /Handy/.test(n)), [true]);

  const calls = fakeWebsite(app);
  const tasks = await pc.peer.request('services.tasks');
  assert.deepEqual(tasks.map((t: any) => t.title), ['Vokabeln']);
  assert.equal(tasks[0].points[0].id, 'x1');
  await pc.peer.request('services.task.done', { id: 'a', done: true });
  await pc.peer.request('services.task.add', { title: ' Neu ', due: '2026-12-31' });
  await assert.rejects(pc.peer.request('services.task.add', { title: 'x', due: 'morgen' }), /Datum/);
  assert.deepEqual(calls.filter((c) => /erledigen|hinzufuegen/.test(c.tool)).map((c) => c.args), [{ aufgabe_id: 'a', erledigt: true }, { titel: 'Neu', deadline: '2026-12-31' }]);

  const agenda = await pc.peer.request('services.calendar', { days: 7 });
  assert.deepEqual(agenda.items.map((a: any) => [a.title, !!a.overdue]), [['Alt', true], ['Physik', false]]);

  const school = await pc.peer.request('services.school', { klasse: '9a' });
  assert.equal(school.substitution.days[0].entries[0], '9a · Stunde 3');
  assert.equal(school.deadlines[0].url, '');
  assert.equal(school.latin, null);
  assert.match(school.notes.join(' '), /Navigium/);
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
  const mails = await pc.peer.request('services.mail', { account: 'gmail' });
  assert.equal(mails[0].subject, 'Test');
  const request = runner.calls.at(-1)!;
  assert.equal(request.connectors, true);
  assert.deepEqual(request.mcpServers, {});
  const signal = new AbortController().signal;
  assert.equal((await request.authorize('mcp__claude_ai_Gmail__get_thread', {}, signal)).allow, true);
  assert.equal((await request.authorize('mcp__claude_ai_Gmail__send_message', {}, signal)).allow, false);
  assert.equal((await request.authorize('Bash', { command: 'ls' }, signal)).allow, false);
  await assert.rejects(pc.peer.request('services.mail.read', { account: 'gmail', id: '../x' }), /gibt es nicht/);
  runner.script = () => '{"fehlt":true}';
  await assert.rejects(pc.peer.request('services.mail', { account: 'gmail', refresh: true }), /neu an/);
  assert.equal(parseObject('kein json'), null);
});

test('Termine über mehrere Tage stehen an jedem Tag', () => {
  const trip = appointments({ title: 'Fahrt', start: Date.UTC(2026, 11, 28), end: Date.UTC(2026, 11, 31), allDay: true, calendar: 'Samsung' });
  assert.deepEqual(trip.map((a) => a.day), ['2026-12-28', '2026-12-29', '2026-12-30']);
  const night = appointments({ title: 'LAN', start: new Date(2026, 11, 28, 20).getTime(), end: new Date(2026, 11, 29, 2).getTime(), allDay: false });
  assert.deepEqual(night.map((a) => [a.day, a.time, a.end]), [['2026-12-28', '20:00', null], ['2026-12-29', null, '02:00']]);
});
