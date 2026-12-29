// Startet die echte PC-App mit eigenen Testordnern und klickt sie durch.
// Aufruf: node test/e2e.mjs <ordner-fuer-bilder> [--live] [--exe <Eddie.exe>]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { _electron as electron } from 'playwright-core';
import { WebSocket } from 'ws';
import { RpcPeer } from '../../shared/rpc.ts';

const out = resolve(process.argv[2] ?? 'e2e-bilder');
const live = process.argv.includes('--live');
const exe = process.argv.includes('--exe') ? process.argv[process.argv.indexOf('--exe') + 1] : null;
mkdirSync(out, { recursive: true });

const root = mkdtempSync(join(tmpdir(), 'eddie-e2e-'));
mkdirSync(join(root, 'home'));
writeFileSync(join(root, 'home', 'settings.json'), JSON.stringify({ port: 4599, quiet: { nightFrom: '00:00', nightTo: '00:00', schoolFrom: null, schoolTo: null }, briefing: { enabled: false } }));

// Ein nachgestelltes Voiceo, damit nie das echte (und damit das Mikrofon) angesprochen wird.
// Es antwortet erst nach 6 Sekunden, länger als alle kurzen Aufrufe der App.
const heard = [];
const voiceo = createServer((request, response) => {
  if (request.url === '/v1/status') return response.end(JSON.stringify({ features: ['insert', 'transcribe'] }));
  let size = 0;
  request.on('data', (chunk) => (size += chunk.length));
  request.on('end', () => {
    if (request.url === '/v1/transcribe') heard.push(size);
    setTimeout(() => response.end(JSON.stringify({ ok: true, text: 'Hallo aus dem Diktat' })), 6000);
  });
});
await new Promise((done) => voiceo.listen(0, '127.0.0.1', done));

// Eine Anmeldeseite zum Ausprobieren des Browsers
const site = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (request.url === '/login')
    return response.end('<title>Testportal</title><body style="font-family:sans-serif"><h1>Testportal</h1><form method="post" action="/drin"><input name="u" autofocus placeholder="Benutzer"><input name="p" type="password" placeholder="Passwort"><button>Anmelden</button></form>');
  response.end('<title>Drin</title><body style="font-family:sans-serif"><h1>Angemeldet</h1>');
});
await new Promise((done) => site.listen(0, 'localhost', done));

// Ein MCP-Server, der nur mit seinem Schlüssel antwortet, für „Eigenen Connector hinzufügen“
const keyed = createServer(async (request, response) => {
  if (request.url !== '/mcp') return void response.writeHead(404).end();
  if (request.headers['x-api-key'] !== 'test-schluessel') return void response.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid_token"}');
  if (request.method !== 'POST') return void response.writeHead(405).end();
  let body = '';
  for await (const chunk of request) body += chunk;
  const mcp = new McpServer({ name: 'Probedienst', version: '1' });
  mcp.registerTool('list_things', { description: 'Dinge auflisten' }, async () => ({ content: [{ type: 'text', text: 'nichts' }] }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await mcp.connect(transport);
  await transport.handleRequest(request, response, JSON.parse(body));
});
await new Promise((done) => keyed.listen(0, '127.0.0.1', done));

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_|ANTHROPIC_)/.test(k) && k !== 'ELECTRON_RUN_AS_NODE'));
Object.assign(env, {
  EDDIE_DESKTOP_DATA: join(root, 'desktop'),
  EDDIE_HOME: join(root, 'home'),
  EDDIE_VOICEO_URL: `http://127.0.0.1:${voiceo.address().port}`,
  EDDIE_KEEPER_DATA: join(root, 'keeper'),
  // ohne --live ist Claude hier nie angemeldet: so startet der Test nie etwas auf dem echten Konto
  ...(live ? {} : { CLAUDE_CONFIG_DIR: join(root, 'claude-config') }),
  EDDIE_KEEPER_SOCKET: process.platform === 'win32' ? `\\\\.\\pipe\\eddie-e2e-${randomUUID()}` : join(root, 'keeper.sock'),
});

const require = createRequire(import.meta.url);
// ein künstliches Mikrofon (Pfeifton), nie das echte
const fakeMic = '--use-fake-device-for-media-stream';
const app = await electron.launch(exe ? { executablePath: exe, args: [fakeMic], env } : { executablePath: require('electron'), args: [resolve(import.meta.dirname, '..'), fakeMic], env });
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
  await main.getByRole('button', { name: 'Tag' }).click();
  await main.getByRole('option', { name: 'Morgen' }).click();
  await main.screenshot({ path: join(out, '02a-auswahl.png') });
  await main.getByRole('button', { name: 'Anlegen' }).click();
  await main.getByText('Vokabeln lernen').waitFor();
  await main.screenshot({ path: join(out, '02-heute.png') });
  step('Erinnerung angelegt');

  const nav = (label) => main.locator('.nav-item', { hasText: label }).click();

  await nav('Chat');
  await main.getByRole('tab', { name: 'Lokal Claude' }).click();
  await main.getByText('Kurze Frage?').waitFor();
  await main.getByLabel('Schnelle Frage').fill('Was heißt Kiebitz auf Latein?');
  await main.getByRole('button', { name: 'In Claude fragen' }).waitFor();
  await main.screenshot({ path: join(out, '02b-lokal.png') });
  // im Testlauf wird nichts geöffnet; das Feld ist danach frei
  await main.getByLabel('Schnelle Frage').press('Control+Enter');
  await main.getByRole('button', { name: 'In Claude fragen' }).waitFor({ state: 'detached' });
  await main.getByRole('tab', { name: 'Eddie' }).click();
  step('Chat in der App auf Lokal Claude umschaltbar');

  await nav('Dienste');
  await main.getByText('Website-MCP verbinden').waitFor();
  await main.screenshot({ path: join(out, '02c-dienste.png') });
  await main.getByRole('tab', { name: 'Nachrichten' }).click();
  await main.getByText('Noch keine Nachrichten').waitFor();
  step('Dienste: ohne Verbindung steht da, was fehlt');

  await nav('Gehirn');
  await main.getByPlaceholder('Suchen oder neue Akte').fill('Testakte');
  await main.getByRole('button', { name: 'Neue Akte mit diesem Namen' }).click();
  const editor = main.getByLabel('Inhalt von projekte/testakte.md');
  await editor.fill('# Testakte\n\n- funktioniert\n');
  await main.getByRole('button', { name: 'Speichern' }).click();
  await main.getByRole('button', { name: 'Speichern' }).and(main.locator(':disabled')).waitFor();
  await main.screenshot({ path: join(out, '03-gehirn.png') });
  step('Akte angelegt und gespeichert');

  // „Browser“ zeigt den echten Browser im Hauptfenster; der Wächter hängt über seine private Leitung daran
  await nav('Browser');
  const web = main;
  const login = `http://localhost:${site.address().port}/login`;
  const inTab = (code) => app.evaluate(({ webContents }, c) => webContents.getAllWebContents().find((w) => w.getURL().startsWith('http://localhost:'))?.executeJavaScript(c, true), code);
  const onTab = (what, value) =>
    app.evaluate(
      ({ webContents }, [w, v]) => {
        const wc = webContents.getAllWebContents().find((c) => c.getURL().startsWith('http://localhost:'));
        if (w === 'text') return wc.insertText(v);
        wc.sendInputEvent({ type: 'keyDown', keyCode: v });
        if (v === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: v });
      },
      [what, value],
    );
  await web.getByLabel('Im Netz suchen').fill(login);
  await web.getByLabel('Im Netz suchen').press('Enter');
  await web.getByRole('button', { name: 'Privat', exact: true }).waitFor({ timeout: 45_000 });
  await web.getByRole('tab', { name: 'Testportal' }).waitFor();
  await app.evaluate(({ app: electronApp, BrowserWindow }) => (electronApp.focus({ steal: true }), BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('view=app'))?.focus()));
  await web.waitForTimeout(500);
  // tippen darf nur, wer das Fenster wirklich vor sich hat: sonst gäbe es keine Frage zum Speichern
  assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('view=app') && w.isFocused())), 'Hauptfenster ohne Fokus (andere Fenster davor?)');
  await inTab("document.querySelector('[name=u]').focus()");
  await onTab('text', 'testkonto');
  await inTab("document.querySelector('[name=p]').focus()");
  await onTab('text', 'beispiel-passwort-7');
  await onTab('key', 'Enter');
  await web.getByText('Passwort speichern?').waitFor({ timeout: 30_000 });
  await web.screenshot({ path: join(out, '04b-speichern.png') });
  await web.getByRole('button', { name: 'Speichern' }).click();
  await web.getByText('Passwort speichern?').waitFor({ state: 'detached' });
  await web.getByRole('button', { name: 'Gespeicherte Zugänge' }).click();
  await web.locator('.login', { hasText: 'testkonto' }).waitFor({ timeout: 15_000 });
  assert.ok(!(await web.content()).includes('beispiel-passwort'));
  await web.screenshot({ path: join(out, '04-browser.png') });
  await web.getByRole('button', { name: 'Gespeicherte Zugänge' }).click();
  await web.getByLabel('Adresse oder Suche').fill(login);
  await web.getByLabel('Adresse oder Suche').press('Enter');
  await web.locator('.web-fill').waitFor({ timeout: 30_000 });
  await web.waitForTimeout(500);
  await web.locator('.web-fill').click();
  for (let i = 0; i < 100 && (await inTab("document.querySelector('[name=p]').value")) !== 'beispiel-passwort-7'; i++) await web.waitForTimeout(100);
  assert.equal(await inTab("document.querySelector('[name=p]').value"), 'beispiel-passwort-7');
  step('Echter Browser: angemeldet, Passwort gespeichert und selbst wieder eingesetzt, in der Leiste nirgends lesbar');

  // als Standardbrowser: Windows startet die App ein zweites Mal mit der Adresse, sie landet als Tab im Fenster
  const outside = `http://localhost:${site.address().port}/von-aussen`;
  const second = spawn(exe ?? require('electron'), [...(exe ? [] : [resolve(import.meta.dirname, '..')]), '--', outside], { env, stdio: 'ignore' });
  await new Promise((done) => second.once('exit', done));
  await web.waitForFunction((url) => document.querySelector('.tab[aria-selected="true"] .tab-name')?.title.includes(url), outside, { timeout: 20_000 });
  step('Ein Link von außen öffnet sich als neuer Tab');

  await nav('Einstellungen');
  await main.getByRole('tab', { name: 'Allgemein' }).click();
  await main.getByText('Modell im Chat').waitFor();
  await main.getByRole('radio', { name: 'Kiesel' }).click();
  await main.getByRole('radio', { name: 'Blau' }).click();
  await main.waitForFunction(() => document.documentElement.style.getPropertyValue('--ob-accent') === '#3d8bff');
  await main.screenshot({ path: join(out, '06a-aussehen.png') });
  step('Form und Farbe gewählt, Akzent folgt');
  await main.getByLabel('Dein Name').fill('Testperson');
  await main.getByLabel('Dein Name').press('Enter');
  const settingsText = () => readFileSync(join(root, 'home', 'settings.json'), 'utf8');
  for (let i = 0; i < 50 && !settingsText().includes('Testperson'); i++) await main.waitForTimeout(100);
  assert.ok(settingsText().includes('Testperson'), 'Einstellung gleich gespeichert');
  await main.getByRole('button', { name: 'Modell im Chat' }).click();
  await main.getByRole('option', { name: /Sonnet/ }).click();
  await main.screenshot({ path: join(out, '06-einstellungen.png') });
  step('Einstellungen gelten sofort, Auswahlfelder im eigenen Stil');

  if (!live) {
    const claudeApp = main.getByLabel('Eddie in der Claude-App');
    await claudeApp.scrollIntoViewIfNeeded();
    await claudeApp.check();
    await main.getByText('Einmal einrichten').waitFor({ timeout: 45_000 });
    await main.locator('pre.command', { hasText: 'remote-control --name Eddie' }).waitFor();
    await main.getByRole('button', { name: 'Terminal öffnen' }).waitFor();
    await main.screenshot({ path: join(out, '06b-claude-app.png') });
    await claudeApp.uncheck();
    await main.locator('pre.command').waitFor({ state: 'detached', timeout: 15_000 });
    step('Eddie in der Claude-App: ohne Anmeldung steht da, was zu tun ist');
  }

  await main.getByRole('tab', { name: 'Geräte' }).click();
  await main.getByRole('button', { name: 'Gerät koppeln' }).click();
  await main.getByAltText('QR-Code zum Koppeln').waitFor();
  await main.screenshot({ path: join(out, '05-geraete.png') });
  step('Geräte und Kopplung in den Einstellungen');

  await main.getByRole('tab', { name: 'Erweiterungen' }).click();
  await main.getByText('Notion', { exact: true }).waitFor();
  await main.screenshot({ path: join(out, '05b-verbindungen.png') });

  await main.getByRole('button', { name: 'Eigenen Connector hinzufügen' }).click();
  const connector = main.locator('dialog.connector');
  await connector.getByLabel('Name', { exact: true }).fill('Probedienst');
  await connector.getByLabel('Adresse des MCP-Servers').fill(`http://127.0.0.1:${keyed.address().port}/mcp`);
  await main.screenshot({ path: join(out, '05d-connector-adresse.png') });
  await connector.getByRole('button', { name: 'Weiter' }).click();
  await connector.locator('.choice', { hasText: 'API-Schlüssel' }).locator('.chip', { hasText: 'Erkannt' }).waitFor();
  await connector.locator('.choice', { hasText: /^OAuth/ }).click();
  await connector.locator('.choice', { hasText: 'Eigener OAuth-Client' }).click();
  await connector.getByText('/oauth/callback').waitFor();
  await main.screenshot({ path: join(out, '05e-connector-oauth.png') });
  await connector.locator('.choice', { hasText: 'API-Schlüssel' }).click();
  await connector.locator('input[type="password"]').first().fill('test-schluessel');
  // das Auswahlfeld muss auch im Dialog aufgehen
  await connector.getByRole('button', { name: 'Senden als' }).click();
  await connector.getByRole('listbox', { name: 'Senden als' }).getByRole('option', { name: 'x-api-key' }).click();
  await connector.getByRole('button', { name: 'Header hinzufügen' }).click();
  await connector.getByLabel('Wert der Kopfzeile 1').fill('nur-zum-testen');
  await connector.getByRole('button', { name: 'Name der Kopfzeile 1' }).click();
  await connector.getByRole('listbox', { name: /Name der Kopfzeile/ }).getByRole('option', { name: 'x-auth-token' }).click();
  await connector.getByRole('button', { name: 'Hinzufügen', exact: true }).scrollIntoViewIfNeeded();
  await main.screenshot({ path: join(out, '05f-connector-schluessel.png') });
  await connector.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await main.locator('.row-item', { hasText: 'probedienst' }).getByText('bereit · 1 Werkzeuge').waitFor();
  const saved = readFileSync(join(root, 'home', 'settings.json'), 'utf8');
  assert.doesNotMatch(saved, /test-schluessel|nur-zum-testen/, 'Schlüssel nicht in den Einstellungen');
  await main.locator('.row-item', { hasText: 'probedienst' }).scrollIntoViewIfNeeded();
  await main.screenshot({ path: join(out, '05g-connector-verbunden.png') });
  step('Eigener Connector mit API-Schlüssel verbunden');
  await main.getByRole('tab', { name: 'Skills' }).click();
  await main.getByPlaceholder('Name, z. B. vokabeln-abfragen').fill('Testskill');
  await main.getByPlaceholder('Wann soll Eddie das nutzen?').fill('Nur zum Testen');
  await main.getByLabel('Anleitung').fill('Antworte mit Ja.');
  await main.getByRole('button', { name: 'Anlegen' }).click();
  await main.locator('.row-item', { hasText: 'testskill' }).waitFor();
  await main.screenshot({ path: join(out, '05c-skills.png') });
  step('Verbindungen aufgelistet, Skill angelegt');

  await nav('Protokoll');
  await main.getByText('Was Eddie getan hat').waitFor();
  await main.screenshot({ path: join(out, '07-protokoll.png') });

  await nav('Remote Control');
  await main.getByRole('tab', { name: 'Befehlszeile' }).click();
  await main.getByLabel('Befehl').fill('echo Terminal-funktioniert');
  await main.getByRole('button', { name: 'Ausführen' }).click();
  await main.locator('pre.terminal', { hasText: /\nTerminal-funktioniert/ }).waitFor({ timeout: 30_000 });
  await main.screenshot({ path: join(out, '05d-befehlszeile.png') });
  await main.getByRole('tab', { name: 'Bildschirm' }).click();
  step('Befehlszeile unter Remote Control');

  // Ein zweiter, nachgestellter PC: liefert ein Bild und merkt sich die Eingaben
  const { token, deviceId } = JSON.parse(execFileSync(process.execPath, [resolve(import.meta.dirname, '../../server/src/main.ts'), 'local-token', 'Testrechner'], { env, encoding: 'utf8' }));
  const socket = new WebSocket('ws://127.0.0.1:4599/ws');
  const other = new RpcPeer((text) => socket.send(text));
  socket.on('message', (data) => other.receive(data.toString()));
  await new Promise((done, fail) => socket.once('open', done).once('error', fail));
  await other.request('hello', { token, capabilities: ['remote'] });
  const picture = (await main.screenshot({ type: 'jpeg', quality: 60 })).toString('base64');
  const inputs = [];
  other.handle('pc.screen', () => ({ data: picture, same: false, hash: 'bild', width: 1100, height: 720, cursor: { fx: 0.5, fy: 0.5 } }));
  other.handle('pc.input', (input) => (inputs.push(input), true));

  // Server → Wächter → App: das Handy sieht nur, was freigegeben ist, und kann selbst einen Tab öffnen
  const viewer = { id: 'testhandy', width: 400, height: 800, mobile: true, claim: true };
  const seenByPhone = await other.request('browser.view', { viewer }, 30_000);
  assert.ok(seenByPhone.tabs.every((t) => !t.url.includes('/login')), `Der private Tab ist für das Handy sichtbar: ${JSON.stringify(seenByPhone.tabs)}`);
  await other.request('browser.newTab', {}, 30_000);
  await other.request('browser.go', { url: `http://localhost:${site.address().port}/vom-handy` }, 30_000);
  const after = await other.request('browser.view', { viewer }, 30_000);
  assert.ok(after.tabs.some((t) => t.url.endsWith('/vom-handy')), JSON.stringify(after.tabs));
  await nav('Browser');
  await main.locator('.tab.eddie-tab').first().waitFor({ timeout: 15_000 });
  await nav('Remote Control');
  await main.getByRole('tab', { name: 'Bildschirm' }).click();
  step('Vom Handy aus einen Tab geöffnet, der eigene private bleibt verborgen');

  // die echte Aufnahme dieses PCs: nur die Maße ansehen, das Bild nirgends speichern
  const targets = await other.request('screen.targets', {});
  const self = targets.find((t) => t.id !== deviceId && t.id !== 'server');
  assert.ok(self, 'die PC-App ist als Ziel da');
  const real = await other.request('screen.frame', { target: self.id, max: 640 }, 30_000);
  assert.equal(real.width, 640);
  assert.equal(Buffer.from(real.data, 'base64').subarray(0, 2).toString('hex'), 'ffd8');
  step(`Dieser PC liefert sein Bild (${real.width}×${real.height})`);

  await main.getByRole('radio', { name: 'Testrechner' }).waitFor({ timeout: 20_000 });
  const remote = main.getByAltText('Ferner Bildschirm');
  await remote.waitFor({ timeout: 20_000 });
  const box = await remote.boundingBox();
  await main.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.75);
  await main.keyboard.type('hi');
  await main.getByRole('button', { name: 'Alt+Tab' }).click();
  await main.waitForTimeout(800);
  await main.screenshot({ path: join(out, '07b-bildschirm.png') });
  const click = inputs.find((i) => i.a === 'click');
  assert.ok(click && Math.abs(click.fx - 0.25) < 0.02 && Math.abs(click.fy - 0.75) < 0.02, JSON.stringify(inputs));
  assert.equal(inputs.filter((i) => i.a === 'type').map((i) => i.text).join(''), 'hi');
  assert.equal(inputs.at(-1).key, 'alt+tab');
  socket.close();
  step('Fernen Bildschirm gesehen, geklickt und getippt');

  await nav('Quellen');
  const manual = async (kind) => {
    await main.getByRole('button', { name: 'Quelle hinzufügen' }).click();
    await main.getByRole('button', { name: 'Von Hand' }).click();
    await main.getByRole('button', { name: kind }).click();
  };
  // „+“ öffnet den Chat mit Eddie (hier ohne zu senden: das fragt Claude)
  await main.getByRole('button', { name: 'Quelle hinzufügen' }).click();
  await main.getByRole('dialog', { name: 'Quelle mit Eddie hinzufügen' }).waitFor();
  await main.getByText('Was soll ich im Blick behalten?').waitFor();
  await main.screenshot({ path: join(out, '07c-quellen-chat.png') });
  await main.getByRole('button', { name: 'Schließen' }).last().click();
  await manual(/Kalender/);
  await main.getByLabel('iCal-Adresse').fill(`http://localhost:${site.address().port}/kalender.ics`);
  await main.getByRole('radio', { name: '3 h' }).click();
  await main.screenshot({ path: join(out, '07c-quelle.png') });
  await main.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await main.locator('.source', { hasText: 'Kalender' }).waitFor();
  await manual(/E-Mail/);
  await main.getByLabel('E-Mail-Adresse').fill('test@example.org');
  await main.getByLabel('App-Passwort').fill('nur fuer den test');
  await main.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await main.locator('.source', { hasText: 'Mail' }).waitFor();
  assert.ok(!readFileSync(join(root, 'home', 'settings.json'), 'utf8').includes('nurfuerdentest'), 'Passwort nicht in den Einstellungen');
  await main.waitForTimeout(2500);
  await main.screenshot({ path: join(out, '07d-quellen.png') });
  step('Quellen: Liste, „+“ öffnet den Chat; von Hand angelegt, Passwort nur im geschützten Ordner');

  const chat = await view('dock');
  await chat.screenshot({ path: join(out, '08-figur.png'), omitBackground: true });
  // Versetzen: am Reiter abziehen, als freier Tropfen auf die andere Seite, dort saugt er sich an
  const bounds = () => app.evaluate(({ BrowserWindow, screen }) => ({ ...BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Eddie' && w.isAlwaysOnTop()).getBounds(), area: screen.getPrimaryDisplay().workArea }));
  const before = await bounds();
  // Ziel in Koordinaten des dann bildschirmfüllenden Fensters (innerhalb: außerhalb meldet der Testtreiber nichts)
  const pull = async (to, name) => {
    const tab = await chat.locator('.liquid-figure button').boundingBox();
    const x = tab.x + tab.width / 2, y = tab.y + tab.height / 2;
    await chat.mouse.move(x, y);
    await chat.mouse.down();
    await chat.mouse.move(x - 12, y);
    await chat.waitForFunction((w) => window.innerWidth === w, before.area.width);
    await chat.waitForTimeout(250);
    await chat.mouse.move(to, 300, { steps: 8 });
    await chat.waitForTimeout(250);
    if (name) await chat.screenshot({ path: join(out, name), omitBackground: true });
    await chat.mouse.up();
    await chat.waitForFunction((w) => window.innerWidth === w, before.width, { timeout: 8000 });
    await chat.waitForTimeout(300);
    return bounds();
  };
  const there = await pull(before.area.width * 0.2, '08a-unterwegs.png');
  assert.equal(there.x, there.area.x, 'Der Dock hängt jetzt links');
  await chat.screenshot({ path: join(out, '08a-links.png'), omitBackground: true });
  const back = await pull(before.area.width * 0.8);
  assert.equal(back.x + back.width, back.area.x + back.area.width, 'und wieder rechts');
  step('Dock am Reiter auf die andere Seite und zurück versetzt');
  await chat.getByRole('button', { name: 'Eddie öffnen' }).click();
  await chat.getByText('Was steht an?').waitFor();
  await chat.waitForTimeout(60);
  await chat.screenshot({ path: join(out, '08b-oeffnet.png'), omitBackground: true });
  await chat.waitForTimeout(1300);
  await chat.screenshot({ path: join(out, '09-chat.png'), omitBackground: true });
  step('Dock öffnet den Chat an der Kante');

  await chat.getByRole('button', { name: 'Diktieren' }).click();
  await chat.getByRole('button', { name: 'Diktat beenden' }).waitFor({ timeout: 8000 });
  await chat.waitForTimeout(1500);
  await chat.screenshot({ path: join(out, '09b-diktat.png'), omitBackground: true });
  await chat.getByRole('button', { name: 'Diktat beenden' }).click();
  await chat.getByText('wird geschrieben').waitFor();
  await chat.waitForFunction(() => document.querySelector('textarea').value === 'Hallo aus dem Diktat', null, { timeout: 20_000 });
  await chat.getByRole('button', { name: 'Diktieren' }).waitFor();
  assert.ok(heard[0] > 10_000, `Die Aufnahme ging nicht an Voiceo: ${heard}`);
  await chat.getByLabel('Nachricht an Eddie').fill('');
  step('Diktat mit eigener Anzeige, Text erscheint im Feld');

  // Bildschirmfoto: Rahmen ziehen, nur anhängen (ohne Claude); vom echten Bildschirm wird nichts gespeichert
  const pictured = app.waitForEvent('window', { timeout: 15_000 });
  await chat.getByRole('button', { name: 'Anhängen' }).click();
  await chat.screenshot({ path: join(out, '09c-plus.png'), omitBackground: true });
  await chat.getByRole('menuitem', { name: 'Ausschnitt' }).click();
  const snip = await pictured;
  await snip.locator('.snip-picture').waitFor({ timeout: 15_000 });
  await snip.mouse.move(200, 180);
  await snip.mouse.down();
  await snip.mouse.move(520, 420, { steps: 4 });
  await snip.mouse.up();
  await snip.getByText('320 × 240').waitFor();
  await snip.mouse.move(520, 420);
  await snip.mouse.down();
  await snip.mouse.move(600, 470, { steps: 4 });
  await snip.mouse.up();
  await snip.getByText('400 × 290').waitFor();
  await snip.getByLabel('Nachricht zum Bildschirmfoto').fill('Was ist das?');
  await snip.getByRole('button', { name: 'An den Chat' }).click();
  await chat.getByAltText('Ausschnitt').waitFor({ timeout: 15_000 });
  const size = await chat.getByAltText('Ausschnitt').evaluate((img) => [img.naturalWidth, img.naturalHeight]);
  assert.ok(Math.abs(size[0] / size[1] - 400 / 290) < 0.02, `Ausschnitt ${size}`);
  await chat.getByRole('button', { name: 'Ausschnitt entfernen' }).click();
  await chat.getByAltText('Ausschnitt').waitFor({ state: 'detached' });
  step('Ausschnitt gezogen, an der Ecke angepasst und an den Chat gehängt');

  // Mehrere Dateien auf einmal: Ton wird abgeschrieben und hochgeladen, das Bild nur verkleinert
  const tone = Buffer.alloc(44 + 32_000);
  tone.write('RIFF', 0);
  tone.writeUInt32LE(36 + 32_000, 4);
  tone.write('WAVEfmt ', 8);
  [16, 1 | (1 << 16), 16_000, 32_000, 2 | (16 << 16)].forEach((v, i) => tone.writeUInt32LE(v, 16 + i * 4));
  tone.write('data', 36);
  tone.writeUInt32LE(32_000, 40);
  for (let i = 0; i < 16_000; i++) tone.writeInt16LE(Math.round(Math.sin(i / 6) * 3000), 44 + i * 2);
  const png = await main.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 120, height: 80 } });
  await chat.locator('input[type=file]').setInputFiles([
    { name: 'memo.wav', mimeType: 'audio/wav', buffer: tone },
    { name: 'zettel.txt', mimeType: 'text/plain', buffer: Buffer.from('Milch, Brot') },
    { name: 'foto.png', mimeType: 'image/png', buffer: png },
  ]);
  await chat.getByText('abgeschrieben', { exact: true }).waitFor({ timeout: 20_000 });
  await chat.getByText('bereit').waitFor({ timeout: 20_000 });
  await chat.getByAltText('foto.png').waitFor();
  await chat.screenshot({ path: join(out, '09d-anhaenge.png'), omitBackground: true });
  const stored = readdirSync(join(root, 'home', 'work', 'anhaenge'), { recursive: true }).map(String);
  assert.ok(stored.some((f) => f.endsWith('memo.wav')) && stored.some((f) => f.endsWith('zettel.txt')), stored.join(', '));
  for (const name of ['memo.wav', 'zettel.txt', 'foto.png']) await chat.getByRole('button', { name: `${name} entfernen` }).click();
  step('Drei Dateien angehängt: Ton abgeschrieben, Datei hochgeladen, Bild verkleinert');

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
  await chat.getByText('Kurze Frage?').waitFor();
  await chat.screenshot({ path: join(out, '11-lokal.png'), omitBackground: true });
  await chat.getByRole('button', { name: 'Schließen', exact: true }).click();
  await chat.waitForTimeout(60);
  await chat.screenshot({ path: join(out, '12-schliesst.png'), omitBackground: true });
  await chat.waitForTimeout(700);
  await chat.screenshot({ path: join(out, '13-zu.png'), omitBackground: true });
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
  keyed.closeAllConnections();
  keyed.close();
  site.closeAllConnections();
  site.close();
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  } catch {
    console.log(`Testordner blieb liegen: ${root}`);
  }
}
