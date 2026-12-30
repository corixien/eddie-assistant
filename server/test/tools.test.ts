import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { chatPrompt } from '../src/agent/prompt.ts';
import { cleanUrl, createArchive, passphrase, restore } from '../src/backup.ts';
import { Config, paths } from '../src/config.ts';
import { Db } from '../src/db.ts';
import { scanPrograms } from '../src/programs.ts';
import { saveToolNote } from '../src/tool-notes.ts';
import { FakeRunner, pair, startApp, tempDir } from './helpers.ts';

const program = (dir: string, name: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, process.platform === 'win32' ? `${name}.exe` : name), '');
};

test('Programme: bekannte und selbst installierte oben, Beiwerk und Unbekanntes dahinter', () => {
  const home = tempDir();
  const own = join(home, '.local', 'bin');
  const other = join(tempDir(), 'irgendwo');
  program(own, 'meins');
  program(own, 'git-helfer');
  program(other, 'gh');
  program(other, 'fremd');
  program(join(home, '.cargo', 'bin'), 'clippy-driver');
  const list = scanPrograms({ home, env: { PATH: [own, other, join(home, '.cargo', 'bin')].join(delimiter) } });
  const main = Object.fromEntries(list.map((p) => [p.name, p.main]));
  assert.deepEqual(main, { gh: true, meins: true, 'clippy-driver': false, fremd: false, 'git-helfer': false });
  assert.equal(list.find((p) => p.name === 'gh')!.label, 'GitHub');
  assert.equal(list[0]!.main, true, 'die üblichen stehen vorn');
});

test('Aufträge: anlegen, ändern, streichen; Eddie hat sie im Kopf', () => {
  const config = new Config(paths(tempDir()));
  assert.throws(() => saveToolNote(config, { kind: 'cli', name: ' ', task: 'x' }), /Welches/);
  saveToolNote(config, { kind: 'cli', name: 'gh', task: 'Sieh nach neuen Issues' });
  saveToolNote(config, { kind: 'mcp', name: 'gh', task: 'Nur lesen' });
  saveToolNote(config, { kind: 'cli', name: 'gh', task: 'Sieh nach offenen Issues' });
  assert.equal(config.value.toolNotes.length, 2);
  assert.match(chatPrompt({ settings: config.value, sticky: '', index: '' }), /- gh \(Programm\): Sieh nach offenen Issues/);
  saveToolNote(config, { kind: 'cli', name: 'gh', task: '' });
  assert.deepEqual(config.value.toolNotes, [{ kind: 'mcp', name: 'gh', task: 'Nur lesen' }]);
});

test('Aufträge über die App: speichern und mit der Programmliste zurückbekommen', async () => {
  const { app, port } = await startApp({ runner: new FakeRunner() });
  const pc = await pair(app, port, 'pc');
  await pc.peer.request('tools.task', { kind: 'cli', name: 'signal-cli', task: 'Lies meine Nachrichten' });
  const state = await pc.peer.request('tools.list');
  assert.deepEqual(state.notes, [{ kind: 'cli', name: 'signal-cli', task: 'Lies meine Nachrichten' }]);
  assert.ok(Array.isArray(state.programs));
});

test('Sicherung: Tabs und Lesezeichen sind dabei, Schlüssel und Anmeldungen nicht', () => {
  assert.equal(cleanUrl('https://ich:geheim@seite.example/a?q=1&access_token=abc#access_token=def'), 'https://seite.example/a?q=1');
  assert.equal(cleanUrl('kein Link'), '');

  const config = new Config(paths(tempDir()));
  config.update({ mcpServers: { dienst: { type: 'http', url: 'https://dienst.example/mcp', headers: { Authorization: 'Bearer streng-geheim' }, allow: [] }, lokal: { type: 'stdio', command: 'npx', env: { TOKEN: 'auch-geheim' }, args: [], allow: [] } } });
  const browser = tempDir();
  writeFileSync(join(browser, 'browser-tabs.json'), JSON.stringify({ tabs: [{ url: 'https://portal.example/?token=sitzung', title: 'Portal' }], active: 0 }));
  writeFileSync(join(browser, 'browser-lesezeichen.json'), JSON.stringify([{ url: 'https://wiki.example/', title: 'Wiki' }]));
  const db = new Db(config.paths.db);
  const before = process.env.EDDIE_BROWSER_DATA;
  process.env.EDDIE_BROWSER_DATA = browser;
  try {
    const file = join(tempDir(), 'eddie.bak');
    writeFileSync(file, createArchive(config.paths, db));
    const target = join(tempDir(), 'zurück');
    restore(file, passphrase(config.paths), target);
    const saved = readFileSync(join(target, 'settings.json'), 'utf8');
    assert.doesNotMatch(saved, /streng-geheim|auch-geheim/);
    assert.match(saved, /dienst\.example/);
    assert.deepEqual(JSON.parse(readFileSync(join(target, 'browser', 'tabs.json'), 'utf8')), [{ url: 'https://portal.example/', title: 'Portal' }]);
    assert.match(readFileSync(join(target, 'browser', 'lesezeichen.json'), 'utf8'), /wiki\.example/);
    // die eigenen Einstellungen bleiben, wie sie sind
    assert.match(readFileSync(config.paths.settings, 'utf8'), /streng-geheim/);
  } finally {
    if (before === undefined) delete process.env.EDDIE_BROWSER_DATA;
    else process.env.EDDIE_BROWSER_DATA = before;
    db.close();
  }
});

test('Eddie liest Gmail und Stundenplan, und nur das', async () => {
  const runner = new FakeRunner();
  const { app } = await startApp({ runner });
  assert.match(await app.services.digest('stundenplan'), /Kein Stundenplan/);
  app.db.set('services.timetable', JSON.stringify({ at: Date.now(), rows: [['', 'Mo'], ['1', 'Physik']] }));
  assert.match(await app.services.digest('stundenplan'), /1 \| Physik/);
  app.services.mail = async () => [{ id: 'abc', from: 'Lena', subject: 'Ausflug', date: '2026-12-30 09:00', unread: true }];
  assert.equal(await app.services.digest('gmail'), '[abc] 2026-12-30 09:00 (ungelesen) Lena: Ausflug');
  app.services.mailRead = async () => ({ from: 'Lena', to: 'ich', subject: 'Ausflug', date: 'heute', text: 'Kommst du mit?', attachments: [] });
  assert.match(await app.services.digest('gmail', 'abc'), /Betreff: Ausflug\nDatum: heute\n\nKommst du mit\?/);
});
