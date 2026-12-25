// Startet die echte PC-App mit eigenen Testordnern und klickt sie durch.
// Aufruf: node test/e2e.mjs <ordner-fuer-bilder> [--live] [--exe <Eddie.exe>]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';

const out = resolve(process.argv[2] ?? 'e2e-bilder');
const live = process.argv.includes('--live');
const exe = process.argv.includes('--exe') ? process.argv[process.argv.indexOf('--exe') + 1] : null;
mkdirSync(out, { recursive: true });

const root = mkdtempSync(join(tmpdir(), 'eddie-e2e-'));
mkdirSync(join(root, 'home'));
writeFileSync(join(root, 'home', 'settings.json'), JSON.stringify({ port: 4599, quiet: { nightFrom: '00:00', nightTo: '00:00', schoolFrom: null, schoolTo: null }, briefing: { enabled: false } }));

// Ein nachgestelltes Voiceo, damit nie das echte (und damit das Mikrofon) angesprochen wird.
// Es antwortet erst nach 6 Sekunden, länger als alle kurzen Aufrufe der App.
const voiceo = createServer((request, response) => {
  if (request.url === '/v1/status') return response.end(JSON.stringify({ features: ['insert'] }));
  setTimeout(() => response.end(JSON.stringify({ ok: true, text: 'Hallo aus dem Diktat' })), 6000);
});
await new Promise((done) => voiceo.listen(0, '127.0.0.1', done));

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_|ANTHROPIC_)/.test(k) && k !== 'ELECTRON_RUN_AS_NODE'));
Object.assign(env, {
  EDDIE_DESKTOP_DATA: join(root, 'desktop'),
  EDDIE_HOME: join(root, 'home'),
  EDDIE_VOICEO_URL: `http://127.0.0.1:${voiceo.address().port}`,
  EDDIE_KEEPER_DATA: join(root, 'keeper'),
  EDDIE_KEEPER_SOCKET: process.platform === 'win32' ? `\\\\.\\pipe\\eddie-e2e-${randomUUID()}` : join(root, 'keeper.sock'),
});

const require = createRequire(import.meta.url);
const app = await electron.launch(exe ? { executablePath: exe, env } : { executablePath: require('electron'), args: [resolve(import.meta.dirname, '..')], env });
const errors = [];
const watch = (page) => {
  page.on('pageerror', (e) => errors.push(`${page.url().split('?')[1]}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${page.url().split('?')[1]}: ${m.text()}`));
  page.on('dialog', (d) => d.accept());
};
app.on('window', watch);
app.windows().forEach(watch);

const view = async (name, ms = 15_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const page = app.windows().find((w) => w.url().includes(`view=${name}`));
    if (page) return page;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Fenster ${name} kam nicht`);
};
const step = (text) => console.log(`· ${text}`);

try {
  const main = await view('app');
  await main.getByRole('heading', { name: 'Hallo, ich bin Eddie' }).waitFor();
  await main.screenshot({ path: join(out, '01-einrichtung.png') });
  step('Einrichtung sichtbar');

  await main.getByRole('button', { name: 'Diesen PC verwenden' }).click();
  await main.locator('.nav').waitFor({ timeout: 60_000 });
  await main.getByText('Verbunden', { exact: true }).waitFor({ timeout: 30_000 });
  step('Server auf diesem PC gestartet und verbunden');

  await main.getByPlaceholder('Woran soll ich erinnern?').fill('Vokabeln lernen');
  await main.getByLabel('Zeitpunkt').fill('2027-01-02T16:00');
  await main.getByRole('button', { name: 'Anlegen' }).click();
  await main.getByText('Vokabeln lernen').waitFor();
  await main.screenshot({ path: join(out, '02-heute.png') });
  step('Erinnerung angelegt');

  const nav = (label) => main.locator('.nav-item', { hasText: label }).click();

  await nav('Gehirn');
  await main.getByPlaceholder('Suchen oder neue Akte').fill('Testakte');
  await main.getByRole('button', { name: 'Neue Akte mit diesem Namen' }).click();
  const editor = main.getByLabel('Inhalt von projekte/testakte.md');
  await editor.fill('# Testakte\n\n- funktioniert\n');
  await main.getByRole('button', { name: 'Speichern' }).click();
  await main.getByRole('button', { name: 'Speichern' }).and(main.locator(':disabled')).waitFor();
  await main.screenshot({ path: join(out, '03-gehirn.png') });
  step('Akte angelegt und gespeichert');

  await nav('Browser & Tresor');
  await main.getByPlaceholder('Tresor-Passwort (mindestens 10 Zeichen)').fill('nur-fuer-den-test-1');
  await main.getByPlaceholder('Noch einmal').fill('nur-fuer-den-test-1');
  await main.getByRole('button', { name: 'Anlegen' }).click();
  await main.getByRole('button', { name: 'Zugang' }).click();
  await main.getByPlaceholder('Name, z. B. Schulportal').fill('Testportal');
  await main.getByPlaceholder('Domain, z. B. moodle.schule.de').fill('moodle.example.org');
  await main.getByPlaceholder('Benutzername').fill('testkonto');
  await main.getByPlaceholder('Passwort', { exact: true }).fill('beispiel-passwort');
  await main.getByPlaceholder('Tresor-Passwort zur Bestätigung').fill('nur-fuer-den-test-1');
  await main.getByRole('button', { name: 'Speichern' }).click();
  await main.getByText('moodle.example.org · testkonto').waitFor({ timeout: 15_000 });
  assert.ok(!(await main.content()).includes('beispiel-passwort'));
  step('Tresor angelegt, Zugang gespeichert');
  await main.getByRole('button', { name: 'Ansehen und steuern' }).click();
  await main.getByPlaceholder('Adresse, z. B. web.whatsapp.com').fill('example.org');
  await main.getByRole('button', { name: 'Öffnen' }).click();
  await main.locator('img.remote[alt*="example.org"]').waitFor({ timeout: 45_000 });
  await main.screenshot({ path: join(out, '04-tresor.png') });
  step('Fernansicht von Eddies Browser');

  await nav('Server');
  await main.getByLabel('Befehl').fill('echo Terminal-funktioniert');
  await main.getByRole('button', { name: 'Ausführen' }).click();
  await main.locator('pre.terminal', { hasText: /\nTerminal-funktioniert/ }).waitFor({ timeout: 30_000 });
  await main.getByRole('button', { name: 'Gerät koppeln' }).click();
  await main.getByAltText('QR-Code zum Koppeln').waitFor();
  await main.screenshot({ path: join(out, '05-server.png') });
  step('Terminal und Kopplung');

  await nav('Einstellungen');
  await main.getByText('Modell im Chat').waitFor();
  await main.getByRole('button', { name: 'Speichern' }).click();
  await main.getByText('Gespeichert.').waitFor();
  await main.screenshot({ path: join(out, '06-einstellungen.png') });
  step('Einstellungen gespeichert');

  await nav('Protokoll');
  await main.getByText('Was Eddie getan hat').waitFor();
  await main.screenshot({ path: join(out, '07-protokoll.png') });

  const dock = await view('dock');
  await dock.screenshot({ path: join(out, '08-figur.png'), omitBackground: true });
  await dock.locator('.dock-button').click();
  const chat = await view('chat');
  await chat.getByText('Was steht an?').waitFor();
  await chat.screenshot({ path: join(out, '09-chat.png') });
  step('Figur und Chatfenster');

  await chat.getByRole('button', { name: 'Diktieren' }).click();
  await chat.getByRole('button', { name: 'Diktat beenden' }).waitFor({ timeout: 2000 });
  await chat.waitForFunction(() => document.querySelector('textarea').value === 'Hallo aus dem Diktat', null, { timeout: 20_000 });
  await chat.getByRole('button', { name: 'Diktieren' }).waitFor();
  await chat.getByLabel('Nachricht an Eddie').fill('');
  step('Diktat erscheint nach 6 Sekunden im Feld');

  if (live) {
    await chat.getByLabel('Nachricht an Eddie').fill('Merk dir: Mein Testwort ist Kiebitz. Antworte in einem kurzen Satz.');
    await chat.getByLabel('Nachricht an Eddie').press('Enter');
    await chat.locator('.msg.from-eddie .meta, .msg.from-system .meta').first().waitFor({ state: 'attached', timeout: 120_000 });
    await chat.locator('.activity').waitFor({ state: 'detached', timeout: 120_000 });
    await chat.screenshot({ path: join(out, '10-chat-antwort.png') });
    const answers = await chat.locator('.msg.from-eddie, .msg.from-system').allInnerTexts();
    const bubble = await chat.locator('.msg.from-eddie .bubble').first().boundingBox();
    assert.ok(bubble.width > 150, `Antwortblase zu schmal: ${bubble.width}`);
    step(`Echte Antwort: ${answers.join(' | ').replace(/\s+/g, ' ').slice(0, 200)}`);
  }

  await chat.getByRole('tab', { name: 'Lokal Claude' }).click();
  await chat.getByText('Was soll ich am PC tun?').waitFor();
  await chat.screenshot({ path: join(out, '11-lokal.png') });
  step('Lokal Claude umschaltbar');

  assert.deepEqual(errors, []);
  step('Keine Fehler in den Fenstern');
  console.log('OK');
} catch (error) {
  for (const w of app.windows()) await w.screenshot({ path: join(out, `fehler-${w.url().split('=')[1]}.png`) }).catch(() => {});
  console.error(errors.join('\n'));
  throw error;
} finally {
  await app.close().catch(() => {});
  voiceo.close();
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  } catch {
    console.log(`Testordner blieb liegen: ${root}`);
  }
}
