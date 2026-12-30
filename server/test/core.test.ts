import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createArchive, open, pack, passphrase, restore, seal, unpack, writeBackup } from '../src/backup.ts';
import { Brain } from '../src/brain.ts';
import { Calls, RING_MS } from '../src/calls.ts';
import { Config, paths } from '../src/config.ts';
import { Db, ftsQuery } from '../src/db.ts';
import { runEnv } from '../src/agent/runner.ts';
import { quietReason } from '../src/quiet.ts';
import { parseReceive } from '../src/signal.ts';
import { parseIcs, split } from '../src/watchers.ts';
import { tempDir } from './helpers.ts';

test('Gehirn: Pfade bleiben drin, Gelöschtes kommt zurück', () => {
  const dir = tempDir();
  const brain = new Brain(join(dir, 'brain'), join(dir, 'trash'));
  for (const bad of ['../x.md', 'a/../../x.md', 'C:/x.md', 'x.txt', '', 'personen//a.md']) assert.throws(() => brain.resolve(bad), bad);
  brain.write('personen/lena.md', '# Lena\nGeburtstag 3. Mai\n');
  brain.append('personen/lena.md', 'Mag Tee');
  assert.match(brain.read('personen/lena.md'), /Mag Tee/);
  assert.equal(brain.search('geburtstag lena')[0]!.path, 'personen/lena.md');
  assert.equal(brain.search('gibtsnicht').length, 0);
  brain.remove('personen/lena.md');
  assert.equal(brain.exists('personen/lena.md'), false);
  const entry = brain.trashList().find((e) => e.why === 'geloescht')!;
  brain.restore(entry.id);
  assert.match(brain.read('personen/lena.md'), /Mag Tee/);
});

test('Gehirn: Haftzettel ist begrenzt und lässt sich nicht löschen', () => {
  const dir = tempDir();
  const brain = new Brain(join(dir, 'brain'), join(dir, 'trash'));
  brain.pin('Latein-Arbeit am 14.01.');
  assert.match(brain.sticky(), /Latein-Arbeit/);
  assert.equal(brain.unpin('latein-arbeit'), 1);
  assert.throws(() => brain.write('haftzettel.md', 'x'.repeat(5000)));
  assert.throws(() => brain.remove('haftzettel.md'));
  assert.match(brain.index(), /ueber-mich\.md/);
});

test('Archiv-Volltextsuche findet Nachrichten und Funde, auch mit Sonderzeichen in der Anfrage', () => {
  const db = new Db(join(tempDir(), 'e.db'));
  db.addMessage('user', 'Die Mathearbeit ist am Dienstag über Ableitungen');
  db.addItem('moodle', 'k1', 'Frist Referat', 'Referat über Vulkane bis Freitag');
  assert.equal(db.addItem('moodle', 'k1', 'x', 'y'), null);
  assert.equal(db.searchArchive('mathearbeit').length, 1);
  assert.equal(db.searchArchive('vulkan')[0]!.type, 'item');
  assert.equal(db.searchArchive('uber ableitung').length, 1);
  assert.doesNotThrow(() => db.searchArchive('") OR NEAR( *'));
  assert.equal(ftsQuery('a-b "c'), '"a"* "b"* "c"*');
  db.close();
});

test('Ruhezeiten', () => {
  const q = { nightFrom: '22:00', nightTo: '07:00', schoolDays: [1, 2, 3, 4, 5], schoolFrom: '07:45', schoolTo: '14:00' };
  const monday = (h: number, m = 0) => new Date(2027, 0, 4, h, m);
  assert.equal(quietReason(q, null, monday(23)), 'Nacht');
  assert.equal(quietReason(q, null, monday(6, 59)), 'Nacht');
  assert.equal(quietReason(q, null, monday(9)), 'Schule');
  assert.equal(quietReason(q, null, monday(15)), null);
  assert.equal(quietReason(q, null, new Date(2027, 0, 3, 9)), null, 'Sonntag');
  assert.equal(quietReason(q, { mode: 'normal', updated: monday(9).getTime() }, monday(9)), null, 'Ferien laut Handy');
  assert.equal(quietReason(q, { dnd: true, updated: monday(15).getTime() }, monday(15)), 'Nicht stören');
  assert.equal(quietReason(q, { mode: 'school', updated: monday(15).getTime() }, monday(15)), 'Schule');
  assert.equal(quietReason(q, { dnd: true, updated: monday(15).getTime() - 13 * 3_600_000 }, monday(15)), null, 'veraltet');
  // ein Modus am Handy geht der Uhr vor
  assert.equal(quietReason(q, { mode: 'night', updated: monday(15).getTime() }, monday(15)), 'Nacht');
  assert.equal(quietReason(q, { mode: 'home', updated: monday(23).getTime() }, monday(23)), null, 'Zuhause: immer');
  assert.equal(quietReason(q, { mode: 'home', dnd: true, updated: monday(9).getTime() }, monday(9)), null);
});

test('Anrufe: warten in Ruhezeiten, wiederholen, geben auf', () => {
  const db = new Db(join(tempDir(), 'e.db'));
  let quiet: string | null = 'Schule';
  let online = true;
  const calls = new Calls(db, { quiet: () => quiet, phoneOnline: () => online });
  const rung: number[] = [];
  const gaveUp: string[] = [];
  calls.on('ring', (c) => rung.push(c.id));
  calls.on('gaveUp', (c) => gaveUp.push(c.text));
  let now = 1_000_000;
  const call = calls.create('Frist läuft ab', 'normal', now);
  assert.equal(call.state, 'held');
  assert.equal(calls.create('Frist läuft ab', 'normal', now).id, call.id, 'nicht doppelt');
  quiet = null;
  online = false;
  calls.tick(now);
  assert.equal(db.call(call.id)!.reason, 'Handy nicht erreichbar');
  assert.equal(db.call(call.id)!.attempts, 0);
  online = true;
  calls.tick(now);
  assert.equal(db.call(call.id)!.state, 'ringing');
  calls.decline(call.id, now);
  assert.equal(db.call(call.id)!.state, 'waiting');
  calls.tick(now + 9 * 60_000);
  assert.equal(db.call(call.id)!.state, 'waiting');
  for (let i = 0; i < 2; i++) {
    now += 11 * 60_000;
    calls.tick(now);
    assert.equal(db.call(call.id)!.state, 'ringing');
    now += RING_MS;
    calls.tick(now);
  }
  assert.equal(db.call(call.id)!.state, 'missed');
  assert.equal(rung.length, 3);
  assert.deepEqual(gaveUp, ['Frist läuft ab']);
  assert.equal(calls.accept(call.id).state, 'accepted');
  assert.equal(calls.reply(call.id, 'Danke').state, 'answered');
  assert.throws(() => calls.accept(call.id));
  db.close();
});

test('Wächter: Aufteilen und iCal', () => {
  assert.equal(split('a\n\nb\nc', 'blocks').length, 2);
  assert.equal(split('a\nb', 'lines').length, 2);
  assert.equal(split('', 'whole').length, 0);
  const json = split('{"tasks":[{"id":1,"title":"Mathe"},{"id":2,"title":"Latein"}]}', 'json');
  assert.deepEqual(json.map((j) => j.title), ['Mathe', 'Latein']);
  assert.notEqual(split('{"tasks":[{"id":1,"title":"Mathe neu"}]}', 'json')[0]!.key, json[0]!.key, 'Änderung fällt auf');
  const now = new Date(2027, 0, 4, 8).getTime();
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART;TZID=Europe/Berlin:20270105T100000\r\nSUMMARY:Zahn\\, Arzt\r\nLOCATION:Berlin\r\nBEGIN:VALARM\r\nDESCRIPTION:Alarm\r\nEND:VALARM\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:2\r\nDTSTART:20280101\r\nSUMMARY:Fern\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const events = parseIcs(ics, now);
  assert.equal(events.length, 1);
  assert.match(events[0]!.title, /^Zahn, Arzt/);
  assert.match(events[0]!.body, /Ort: Berlin/);
});

test('Signal-Ausgabe lesen', () => {
  const line = JSON.stringify({ envelope: { sourceNumber: '+4915100000000', sourceName: 'Lena', dataMessage: { timestamp: 5, message: 'Hi' } } });
  assert.deepEqual(parseReceive(`${line}\nkaputt\n{"envelope":{"receiptMessage":{}}}`), [{ from: '+4915100000000', name: 'Lena', ts: 5, text: 'Hi', group: null }]);
});

test('Einstellungen: ungültige Änderungen werden nicht gespeichert', () => {
  const home = tempDir();
  const config = new Config(paths(home));
  assert.equal(config.value.model.chat, 'claude-haiku-5-5');
  assert.throws(() => config.update({ quiet: { nightFrom: '25:00' } }));
  assert.equal(config.value.quiet.nightFrom, '22:00');
  config.update({ model: { chat: 'claude-sonnet-5-6' } });
  assert.equal(new Config(paths(home)).value.model.chat, 'claude-sonnet-5-6');
  assert.equal(config.value.model.background, 'claude-haiku-5-5');
});

test('Sicherung: verschlüsselt, wiederherstellbar, falscher Schlüssel scheitert', async () => {
  const home = tempDir();
  const config = new Config(paths(home));
  const db = new Db(config.paths.db);
  const brain = new Brain(config.paths.brain, config.paths.trash);
  brain.write('schule/geheim.md', 'Streng vertraulich: Kakao');
  db.addMessage('user', 'merk dir das');
  const archive = createArchive(config.paths, db);
  assert.equal(archive.includes('Kakao'), false, 'nichts im Klartext');
  const dir = tempDir();
  const files = await writeBackup(config.paths, db, { dir, keep: 2, push: false });
  const target = join(tempDir(), 'neu');
  const count = restore(join(dir, files[0]!), passphrase(config.paths), target);
  assert.ok(count >= 3);
  assert.match(readFileSync(join(target, 'brain', 'schule', 'geheim.md'), 'utf8'), /Kakao/);
  assert.equal(existsSync(join(target, 'secrets')), false, 'Schlüssel nicht mitgesichert');
  const restored = new Db(join(target, 'eddie.db'));
  assert.equal(restored.history()[0]!.text, 'merk dir das');
  restored.close();
  db.close();
  assert.throws(() => open(archive, 'falsch'), /Falscher Schlüssel/);
  const evil = join(dir, 'boese.bak');
  writeFileSync(evil, seal(pack([{ path: '../raus.txt', data: Buffer.from('x') }]), 'k'));
  assert.throws(() => restore(evil, 'k', join(tempDir(), 'z')), /Unzulässiger Pfad/);
  assert.deepEqual(unpack(pack([{ path: 'a', data: Buffer.from('1') }])).map((f) => [f.path, String(f.data)]), [['a', '1']]);
});

test('Läufe mit Konto-Verbindungen warten darauf und laden Werkzeuge erst bei Bedarf', () => {
  const env = { PATH: '/bin', CLAUDECODE: '1', MCP_CONNECTION_NONBLOCKING: 'true' };
  const withAccount = runEnv(true, env);
  assert.equal(withAccount.MCP_CONNECTION_NONBLOCKING, 'false');
  assert.equal(withAccount.ENABLE_TOOL_SEARCH, 'true');
  assert.equal(runEnv(false, env).ENABLE_TOOL_SEARCH, 'false');
  assert.equal(withAccount.CLAUDECODE, undefined);
});
