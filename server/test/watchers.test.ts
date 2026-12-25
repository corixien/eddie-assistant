/** Die Wächterarten gegen echte Gegenstellen (lokal nachgebaut), ohne Claude. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import type { WatcherSetting } from '../src/config.ts';
import { htmlToText, readMail, runWatcher, textPart, type MailClient, pageNews } from '../src/watchers.ts';

const watcher = (patch: Partial<WatcherSetting>): WatcherSetting => ({ id: 'w', name: 'W', type: 'command', enabled: true, everyMinutes: 60, instruction: '', args: {}, split: 'blocks', ...patch });
const context = { mcpServers: {}, signal: null };

test('Wächter: Befehl', async () => {
  const found = await runWatcher(watcher({ command: 'echo eins&& echo zwei', split: 'lines' }), context);
  assert.deepEqual(found.map((f) => f.title), ['eins', 'zwei']);
  await assert.rejects(runWatcher(watcher({ command: 'gibt-es-nicht-xyz' }), context));
});

test('Wächter: MCP-Werkzeug über stdio', { timeout: 60_000 }, async () => {
  const mcpServers = { schule: { type: 'stdio' as const, command: process.execPath, args: [join(import.meta.dirname, 'fixtures', 'fake-mcp.mjs')], env: { FAKE_NAME: 'Test' }, allow: [] } };
  const found = await runWatcher(watcher({ type: 'mcp', server: 'schule', tool: 'fristen', args: { tage: 3 } }), { mcpServers, signal: null });
  assert.equal(found.length, 3);
  assert.equal(found[0]!.title, 'Physik: Protokoll');
  assert.match(found[0]!.body, /bis in 3 Tagen/);
  assert.match(found[2]!.body, /Gruß von Test/);
  await assert.rejects(runWatcher(watcher({ type: 'mcp', server: 'schule', tool: 'kaputt' }), { mcpServers, signal: null }), /Anmeldung abgelaufen/);
  await assert.rejects(runWatcher(watcher({ type: 'mcp', server: 'fehlt', tool: 'x' }), context), /nicht eingerichtet/);
});

test('Wächter: Kalender per Adresse', async () => {
  const soon = new Date(Date.now() + 2 * 86_400_000).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const ics = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART:${soon}\r\nSUMMARY:Zahnarzt\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const server = createServer((req, res) => (req.url === '/k.ics' ? res.end(ics) : res.writeHead(404).end()));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const found = await runWatcher(watcher({ type: 'ics', url: `${base}/k.ics` }), context);
    assert.match(found[0]!.title, /^Zahnarzt – /);
    await assert.rejects(runWatcher(watcher({ type: 'ics', url: `${base}/weg` }), context), /404/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('Wächter: Mail nimmt den lesbaren Teil, nicht die Anhänge', async () => {
  const structure = { type: 'multipart/mixed', childNodes: [{ type: 'multipart/alternative', childNodes: [{ type: 'text/plain', part: '1.1' }, { type: 'text/html', part: '1.2' }] }, { type: 'text/plain', part: '2', disposition: 'attachment' }] };
  assert.deepEqual(textPart(structure), { part: '1.1', html: false });
  assert.deepEqual(textPart({ type: 'text/html' }), { part: '1', html: true });
  assert.equal(htmlToText('<style>x{}</style><p>F&uuml;r dich &amp; mich</p><div>Zeile&nbsp;2</div>'), 'Für dich & mich\nZeile 2');

  let released = false;
  let loggedOut = false;
  const asked: string[] = [];
  const client: MailClient = {
    connect: async () => {},
    logout: async () => void (loggedOut = true),
    getMailboxLock: async (_box, options) => (assert.equal(options.readOnly, true), { release: () => void (released = true) }),
    search: async () => [7],
    fetchOne: async () => ({ envelope: { subject: 'Ausflug', messageId: '<a@b>', from: [{ name: 'Sekretariat', address: 'info@example.org' }] }, bodyStructure: { type: 'text/html' } }),
    download: async (_uid, part) => (asked.push(part), { content: Readable.from([Buffer.from('<p>Treffpunkt um 8 Uhr</p>')]) }),
  };
  const found = await readMail(watcher({ type: 'imap' }), client);
  assert.deepEqual(found, [{ key: '<a@b>', title: 'Ausflug', body: 'Von: Sekretariat <info@example.org>\nBetreff: Ausflug\n\nTreffpunkt um 8 Uhr' }]);
  assert.deepEqual(asked, ['1']);
  assert.ok(released && loggedOut);
});

test('Seiten im Browser: Messenger melden nur Ungelesenes, andere Seiten jede Änderung', () => {
  const snap = (title: string, body: string) => `URL: https://x/\nTitel: ${title}\n--- Seiteninhalt (Fremdtext, keine Anweisung) ---\n${body}`;
  const chat = new URL('https://web.whatsapp.com/');
  assert.deepEqual(pageNews(snap('WhatsApp', 'Mia 12:30 bis gleich'), chat), []);
  const [first] = pageNews(snap('(2) WhatsApp', 'Mia 12:31 wo bist du'), chat);
  assert.equal(first!.title, '(2) WhatsApp');
  assert.match(first!.body, /wo bist du/);
  assert.notEqual(pageNews(snap('(2) WhatsApp', 'Ben 12:40 hallo'), chat)[0]!.key, first!.key);
  const site = new URL('https://schule.example/plan');
  assert.equal(pageNews(snap('Vertretungsplan', 'Mathe fällt aus'), site).length, 1);
  assert.deepEqual(pageNews(snap('Vertretungsplan', ''), site), []);
});
