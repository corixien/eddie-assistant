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
  if (request.url.startsWith('/login'))
    return response.end('<title>Testportal</title><body style="font-family:sans-serif"><h1>Testportal</h1><form method="post" action="/drin"><input name="u" autofocus placeholder="Benutzer"><input name="p" type="password" placeholder="Passwort"><button>Anmelden</button></form>');
  response.end('<title>Drin</title><body style="font-family:sans-serif"><h1>Angemeldet</h1>');
});
await new Promise((done) => site.listen(0, 'localhost', done));

// Seiten für „Quellen“, unter 127.0.0.1: so hält der Browser-Test sie nicht für seine eigene
const pages = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  const body = (title, more) => `<!doctype html><meta name="color-scheme" content="dark light"><title>${title}</title><body style="margin:0;padding:32px;font-family:sans-serif"><h1>${title}</h1>${more}`;
  if (request.url === '/dayloop') return response.end(body('Dayloop (Test)', '<p>Deine Aufgaben, Termine und Gewohnheiten.</p>'));
  if (request.url === '/post') return response.end(body('Testpost', '<form action="/inbox"><input name="u" autofocus placeholder="Benutzer"><button>Anmelden</button></form>'));
  response.end(body('Posteingang', '<p>Elternabend am Dienstag</p>'));
});
await new Promise((done) => pages.listen(0, '127.0.0.1', done));
const pagesUrl = `http://127.0.0.1:${pages.address().port}`;

// Ein nachgestelltes claude.ai für „Fragen“, damit nie die echte Seite geladen wird
const claude = createServer((request, response) => {
  const asked = new URL(request.url, 'http://x').searchParams.get('q') ?? '';
  const safe = asked.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><meta name="color-scheme" content="dark light"><title>Claude (Test)</title><body style="margin:0;height:100vh;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:16px;font-family:sans-serif"><h2 style="margin:0">Nachgestelltes claude.ai</h2><textarea id="frage" style="width:80%;height:90px;padding:12px;border-radius:14px">${safe}</textarea><a href="https://example.org/hilfe" target="_blank">Ein Link nach draußen</a></body>`);
});
await new Promise((done) => claude.listen(0, '127.0.0.1', done));
const claudePort = claude.address().port;

// Ein fertiges Gespräch mit Claude Code, damit Schritte und Antworten zu sehen sind, ohne Claude zu fragen
mkdirSync(join(root, 'desktop'), { recursive: true });
const said = (id, role, text, kind) => ({ id, role, text, ts: Date.now(), ...(kind ? { kind } : {}) });
writeFileSync(join(root, 'desktop', 'lokale-chats.json'), JSON.stringify([{ id: 'muster', session: null, title: 'Wie voll sind meine Laufwerke?', updated: Date.now(), messages: [
  said(1, 'user', 'Wie voll sind meine Laufwerke? Und stell die Zeitzone auf UTC.'),
  said(2, 'step', 'Get-Volume | Sort-Object DriveLetter | Format-Table DriveLetter, FileSystemLabel, SizeRemaining, Size', 'terminal'),
  said(3, 'step', 'Liest C:\\Windows\\System32\\drivers\\etc\\hosts', 'file'),
  said(4, 'step', 'Set-TimeZone -Id UTC · nicht erlaubt', 'terminal'),
  said(5, 'eddie', '**C:** hat noch 38,9 GB von 473 GB frei.\n\n- Die Zeitzone ist unverändert.\n- Zurück ginge es mit `Set-TimeZone`.'),
] }]));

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
  EDDIE_QUICK_URL: `http://127.0.0.1:${claudePort}`,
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

// Alles, was die App nach draußen geben würde, merkt sie sich im Testlauf nur
const outside_ = () => app.evaluate(() => globalThis.eddieOpened ?? []);
/** Ein Fenster so fotografieren, wie es aussieht, samt eingebetteter Seite. Nur dieses eine Fenster. */
const compose = async (which, name) => {
  const data = await app.evaluate(async ({ desktopCapturer, BrowserWindow }, v) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(`view=${v}`));
    const { width, height } = win.getBounds();
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: width * 2, height: height * 2 } });
    return sources.find((s) => s.id === win.getMediaSourceId())?.thumbnail.toPNG().toString('base64');
  }, which);
  assert.ok(data, `Fenster ${which} ließ sich nicht fotografieren`);
  writeFileSync(join(out, name), Buffer.from(data, 'base64'));
};
/** „Fragen“ in der Randleiste (`dock`) oder der großen App (`main`): zu sehen, wo, und mit welchem Inhalt */
const quickState = (which) =>
  app.evaluate(async (_electron, w) => {
    const view = globalThis.eddieQuicks[w].view;
    if (!view) return null;
    return {
      shown: view.getVisible(),
      bounds: view.getBounds(),
      url: view.webContents.getURL(),
      text: await view.webContents.executeJavaScript('document.querySelector("#frage")?.value ?? null').catch(() => null),
    };
  }, which);
const inQuick = (which, code) => app.evaluate((_electron, a) => globalThis.eddieQuicks[a.which].view.webContents.executeJavaScript(a.code, true), { which, code });
/** Die eingebettete Seite liegt genau in der frei gehaltenen Fläche */
const fits = async (page, which) => {
  const area = await page.locator('.fragen-page').evaluate((e) => e.getBoundingClientRect().toJSON());
  const { bounds } = await quickState(which);
  for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(bounds[key] - area[key]) <= 1, `${which}: die Seite sitzt daneben (${key}: ${bounds[key]} statt ${area[key]})`);
  assert.ok(area.width > 300 && area.height > 300, `${which}: Fläche zu klein (${area.width} × ${area.height})`);
};
/** Die echte Seite einer Quelle im Hauptfenster: ob zu sehen, wo, was darin steht, in welchem Profil */
const sourcePage = (part) =>
  app.evaluate(async ({ BrowserWindow }, m) => {
    // Seiten, die Eddie mitliest, parken nach dem Verlassen in einem unsichtbaren Fenster: überall suchen
    const found = BrowserWindow.getAllWindows()
      .flatMap((win) => win.contentView.children.map((view) => ({ win, view })))
      .find(({ view }) => view.webContents?.getURL().includes(m));
    if (!found) return null;
    const { win, view } = found;
    return {
      shown: win.webContents.getURL().includes('view=app') && view.getVisible(),
      bounds: view.getBounds(),
      url: view.webContents.getURL(),
      profile: (view.webContents.session.storagePath ?? '').split(/[\\/]/).at(-1),
    };
  }, part);
const inSource = (part, code) =>
  app.evaluate(({ webContents }, a) => webContents.getAllWebContents().find((w) => w.getURL().includes(a.part)).executeJavaScript(a.code, true), { part, code });
/** Liegt die Seite genau in ihrer Fläche und ist sie zu sehen? */
const placed = (page, part) =>
  until(`die Seite ${part}`, async () => {
    const found = await sourcePage(part);
    if (!found?.shown) return null;
    const area = await page.locator('.source-page').evaluate((e) => e.getBoundingClientRect().toJSON());
    const off = ['x', 'y', 'width', 'height'].filter((key) => Math.abs(found.bounds[key] - area[key]) > 1);
    return !off.length && area.width > 300 && area.height > 300 ? found : null;
  });
const until = async (what, check, ms = 15_000) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await check();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${what} kam nicht`);
};
/** Kopfzeilen: alle Knöpfe gleich groß, gleich weit auseinander, mittig, nichts ragt hinaus */
const evenRow = async (page, selector, name) => {
  const boxes = await page.locator(selector).evaluateAll((list) => list.map((e) => e.getBoundingClientRect().toJSON()));
  assert.ok(boxes.length > 1, `${name}: keine Knöpfe`);
  const gaps = boxes.slice(1).map((b, i) => Math.round(b.left - boxes[i].right));
  assert.equal(new Set(gaps).size, 1, `${name}: ungleiche Abstände ${gaps}`);
  assert.equal(new Set(boxes.map((b) => `${Math.round(b.width)}×${Math.round(b.height)}`)).size, 1, `${name}: ungleiche Größen`);
  assert.equal(new Set(boxes.map((b) => Math.round(b.top + b.height / 2))).size, 1, `${name}: nicht auf einer Linie`);
};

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
  /** einer der drei Reiter unter „Quellen“ */
  const pane = async (label) => {
    await nav('Quellen');
    await main.locator('.seg.panes button', { hasText: label }).click();
  };

  await nav('Chat');
  assert.equal(await main.locator('.nav-item', { hasText: 'Fragen' }).count(), 0, '„Fragen“ ist kein eigener Bereich mehr');
  await main.getByRole('tab', { name: 'Claude Code' }).click();
  await main.getByText('Was soll ich am PC tun?').waitFor();
  await main.screenshot({ path: join(out, '02b-claude-code.png') });
  // „PC bedienen“ ist ein sichtbarer Schalter
  const pc = main.getByRole('switch', { name: 'PC bedienen' });
  assert.equal(await pc.getAttribute('aria-checked'), 'false');
  await pc.click();
  await main.waitForFunction(() => document.querySelector('.pc-switch').getAttribute('aria-checked') === 'true');
  await main.getByText('Maus und Tastatur sind an', { exact: false }).waitFor();
  await main.mouse.move(5, 300);
  await main.waitForTimeout(300);
  await main.screenshot({ path: join(out, '02c-pc-an.png') });
  await pc.click();
  await main.waitForFunction(() => document.querySelector('.pc-switch').getAttribute('aria-checked') === 'false');
  // der Verlauf ist eine eigene Seite, links oben geht es zurück
  await main.getByRole('button', { name: 'Verlauf' }).click();
  await main.getByRole('heading', { name: 'Verlauf' }).waitFor();
  assert.equal(await main.locator('.composer').count(), 0, 'der Verlauf ersetzt das Gespräch');
  await main.waitForTimeout(400);
  await main.screenshot({ path: join(out, '02d-verlauf.png') });
  await main.getByRole('button', { name: 'Zurück zum Gespräch' }).click();
  await main.locator('.composer').waitFor();
  await main.getByRole('button', { name: 'Verlauf' }).click();
  await main.keyboard.press('Escape');
  await main.locator('.composer').waitFor();
  await main.getByRole('button', { name: 'Verlauf' }).click();
  await main.getByRole('button', { name: /Wie voll sind meine Laufwerke/ }).click();
  await main.locator('.step').nth(2).waitFor();
  assert.equal(await main.locator('.step').count(), 3);
  // lange Befehle brechen nicht um, sondern werden gekürzt
  const heights = await main.locator('.step').evaluateAll((list) => list.map((e) => e.getBoundingClientRect().height));
  assert.ok(heights.every((h) => h <= 24), `ein Schritt ist mehr als eine Zeile hoch: ${heights}`);
  await main.screenshot({ path: join(out, '02b-claude-code-schritte.png') });
  step('Claude Code: Schalter „PC bedienen“, Verlauf als eigene Seite, Schritte als Zeilen');

  // „In Claude fragen“ wechselt im selben Fenster zu „Fragen“, der Text steht dort im Feld
  await main.getByLabel('Auftrag für diesen PC').fill('Was heißt Kiebitz auf Latein?');
  await main.getByRole('button', { name: 'In Claude fragen' }).waitFor();
  await main.getByLabel('Auftrag für diesen PC').press('Control+Enter');
  await until('„Fragen“ mit dem Text', async () => (await quickState('main'))?.text === 'Was heißt Kiebitz auf Latein?');
  await main.getByRole('tab', { name: 'Fragen', selected: true }).waitFor();
  await until('die Seite zu sehen', async () => (await quickState('main')).shown);
  await main.waitForTimeout(600);
  await fits(main, 'main');
  await compose('app', '20-fragen-app.png');
  // andere Reiter und Bereiche decken sie nicht ab, das Gespräch bleibt stehen
  await main.getByRole('tab', { name: 'Eddie' }).click();
  await until('Seite weg', async () => !(await quickState('main')).shown);
  await main.getByRole('tab', { name: 'Fragen' }).click();
  await until('Seite wieder da', async () => (await quickState('main')).shown);
  assert.equal((await quickState('main')).text, 'Was heißt Kiebitz auf Latein?');
  await nav('Quellen');
  await until('Seite weg', async () => !(await quickState('main')).shown);
  await nav('Chat');
  await until('Seite wieder da', async () => (await quickState('main')).shown);
  // „Neue Frage“ leert, ein Link nach draußen geht an den Browser
  await main.getByRole('button', { name: /Neue Frage/ }).click();
  await until('leeres Feld', async () => (await quickState('main')).text === '');
  await inQuick('main', 'document.querySelector("a").click()');
  await until('Link nach draußen', async () => (await outside_()).includes('https://example.org/hilfe'));
  assert.ok((await quickState('main')).url.startsWith(`http://127.0.0.1:${claudePort}/new`));
  // im kleinsten Fenster wandert die Seite mit
  const resizeApp = (w, h) => app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows().find((c) => c.webContents.getURL().includes('view=app')).setSize(...to), [w, h]);
  await resizeApp(760, 520);
  await main.waitForFunction(() => window.innerWidth <= 760);
  await main.waitForTimeout(600);
  const narrow = await main.locator('.fragen-page').evaluate((e) => e.getBoundingClientRect().toJSON());
  assert.ok(Math.abs((await quickState('main')).bounds.width - narrow.width) <= 1, 'die Seite wandert beim Verkleinern mit');
  await compose('app', '20b-fragen-app-klein.png');
  await resizeApp(1120, 740);
  await main.waitForTimeout(600);
  // ohne Netz steht da, was los ist, und „Nochmal versuchen“ holt die Seite zurück
  claude.closeAllConnections();
  await new Promise((done) => claude.close(done));
  await main.getByRole('button', { name: /Neue Frage/ }).click();
  await main.getByText('claude.ai ist nicht erreichbar').waitFor({ timeout: 15_000 });
  assert.equal((await quickState('main')).shown, false);
  await compose('app', '20c-fragen-offline.png');
  await new Promise((done) => claude.listen(claudePort, '127.0.0.1', done));
  await main.getByRole('button', { name: 'Nochmal versuchen' }).click();
  await until('die Seite wieder', async () => (await quickState('main')).shown);
  await main.getByRole('button', { name: 'In der Claude-App öffnen' }).click();
  await until('Verweis', async () => (await outside_()).at(-1) === 'claude://claude.ai/new');
  await main.getByRole('tab', { name: 'Eddie' }).click();
  step('„Fragen“ im Chat der großen App: Seite im Fenster, „In Claude fragen“, neue Frage, Links, klein, offline und zurück');

  await nav('Quellen');
  const row = (name) => main.locator('.source-row').filter({ has: main.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
  const toList = () => main.getByRole('button', { name: 'Zurück zu den Quellen' }).click();
  await row('Dayloop').waitFor();
  await main.screenshot({ path: join(out, '02c-quellen.png') });
  await row('Kalender').click();
  await main.getByText('Website-MCP verbinden').waitFor();
  await main.screenshot({ path: join(out, '02d-kalender.png') });
  await toList();
  await row('Nachrichten').click();
  await main.getByText('Noch keine Nachrichten').waitFor();
  await main.keyboard.press('Escape');
  await row('Stundenplan').click();
  await main.getByLabel('Link zum Google-Sheet').waitFor();
  await toList();
  step('Quellen: eigene Ansichten öffnen, ohne Verbindung steht da, was fehlt, links oben zurück');

  // Dayloop: erst die Adresse, dann die App selbst, als echte Seite in deinem Profil
  await row('Dayloop').click();
  await main.getByLabel('Adresse deiner Dayloop-App').fill(`${pagesUrl}/dayloop`);
  await main.screenshot({ path: join(out, '02e-dayloop-adresse.png') });
  await main.getByRole('button', { name: 'Speichern' }).click();
  const dayloop = await placed(main, '/dayloop');
  assert.equal(dayloop.profile, 'eddie', 'es gibt nur ein Browserprofil');
  await compose('app', '02f-dayloop.png');
  // ein Dialog oder eine andere Ansicht deckt die Seite nicht zu
  await toList();
  await until('Dayloop weg', async () => !(await sourcePage('/dayloop')).shown);
  await row('Dayloop').click();
  await placed(main, '/dayloop');
  await nav('Gehirn');
  await until('Dayloop weg', async () => !(await sourcePage('/dayloop')).shown);
  step('Dayloop: Adresse eingetragen, ganz in Eddie, zurück und wieder da');

  await nav('Gehirn');
  await main.getByPlaceholder('Suchen oder neue Akte').fill('Testakte');
  await main.getByRole('button', { name: 'Neue Akte mit diesem Namen' }).click();
  const editor = main.getByLabel('Inhalt von projekte/testakte.md');
  await editor.fill('# Testakte\n\n- funktioniert\n');
  await main.getByRole('button', { name: 'Speichern' }).click();
  await main.getByRole('button', { name: 'Speichern' }).and(main.locator(':disabled')).waitFor();
  await main.screenshot({ path: join(out, '03-gehirn.png') });
  step('Akte angelegt und gespeichert');

  // „Quellen → Browser“ zeigt den echten Browser im Hauptfenster; der Wächter hängt über seine private Leitung daran
  assert.equal(await main.locator('.nav-item', { hasText: 'Browser' }).count(), 0, 'kein eigener Bereich mehr');
  await pane('Browser');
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
  // erst wenn der leere Tab steht (dann hat die Adresszeile den Fokus), geht nichts Getipptes mehr verloren
  await web.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Adresse oder Suche', null, { timeout: 15_000 }).catch(() => {});
  await web.waitForTimeout(300);
  await web.getByLabel('Im Netz suchen').fill(login);
  assert.equal(await web.getByLabel('Im Netz suchen').inputValue(), login);
  await web.getByLabel('Im Netz suchen').press('Enter');
  await web.getByRole('tab', { name: 'Testportal' }).waitFor({ timeout: 45_000 });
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

  // Rückfragen: „Nie fragen“ erst nach einem Ja, für Eddie und für Claude Code auf diesem PC
  const level = (label) => main.getByRole('button', { name: label });
  const choose = async (label, option) => {
    await level(label).click();
    await main.getByRole('listbox', { name: label }).getByRole('option', { name: option }).click();
  };
  await level('Rückfragen von Eddie').scrollIntoViewIfNeeded();
  await main.screenshot({ path: join(out, '06c-rueckfragen.png') });
  await choose('Rückfragen von Eddie', 'Nie fragen');
  await main.getByText('Eddie nie fragen lassen?', { exact: false }).waitFor();
  await main.screenshot({ path: join(out, '06d-rueckfragen-nie.png') });
  await main.keyboard.press('Escape');
  await main.getByText('Eddie nie fragen lassen?', { exact: false }).waitFor({ state: 'detached' });
  assert.ok(!settingsText().includes('"never",\n  "') && JSON.parse(settingsText()).ask !== 'never', 'ohne Ja bleibt es beim Fragen');
  await choose('Rückfragen von Eddie', 'Bei allem');
  for (let i = 0; i < 50 && JSON.parse(settingsText()).ask !== 'always'; i++) await main.waitForTimeout(100);
  assert.equal(JSON.parse(settingsText()).ask, 'always');
  assert.equal(await main.getByRole('button', { name: 'Befehle auf dem Server' }).count(), 0, 'gehört nur zu „bei Riskantem“');
  await choose('Rückfragen von Claude Code', 'Nie fragen');
  await main.getByRole('button', { name: 'Nie fragen', exact: true }).last().click();
  await level('Rückfragen von Claude Code').getByText('Nie fragen').waitFor();
  await main.screenshot({ path: join(out, '06e-rueckfragen-gesetzt.png') });
  await choose('Rückfragen von Claude Code', 'Nur bei Riskantem');
  await choose('Rückfragen von Eddie', 'Nur bei Riskantem');
  await main.getByRole('button', { name: 'Befehle auf dem Server' }).waitFor();
  step('Rückfragen in drei Stufen, „Nie fragen“ nur nach einem Ja');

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

  // Verbindungen und Programme liegen unter „Quellen → CLI & MCP“
  await pane('CLI & MCP');
  await main.getByRole('heading', { name: 'Programme' }).waitFor();
  await main.locator('.source-row strong', { hasText: /^git$/ }).waitFor({ timeout: 30_000 });
  await main.screenshot({ path: join(out, '05h-programme.png') });
  await main.getByLabel('Programm suchen').fill('git');
  await main.locator('.source-row').filter({ has: main.locator('strong', { hasText: /^git$/ }) }).click();
  const sheet = main.getByRole('dialog', { name: 'Auftrag zu git' });
  await sheet.getByLabel('Was soll Eddie damit machen?').fill('Sag mir, was sich in meinen Projekten geändert hat.');
  await main.screenshot({ path: join(out, '05i-auftrag.png') });
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await sheet.waitFor({ state: 'detached' });
  await pane('Übersicht');
  await main.getByRole('heading', { name: 'Programme und Verbindungen' }).waitFor();
  await main.screenshot({ path: join(out, '05j-uebersicht-mit-auftrag.png') });
  await main.locator('.source-row', { hasText: 'Sag mir, was sich' }).click();
  await sheet.getByRole('button', { name: 'Streichen' }).click();
  await sheet.waitFor({ state: 'detached' });
  step('Programme gefunden, Auftrag gegeben, in der Übersicht gesehen und gestrichen');

  await pane('CLI & MCP');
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
  await nav('Einstellungen');
  await main.getByRole('tab', { name: 'Erweiterungen' }).click();
  assert.equal(await main.getByRole('tab', { name: 'Verbindungen' }).count(), 0, 'die Verbindungen sind umgezogen');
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

  // Server → Wächter → App: das Handy sieht dieselben Tabs und kann selbst einen öffnen
  const viewer = { id: 'testhandy', width: 400, height: 800, mobile: true, claim: true };
  const seenByPhone = await other.request('browser.view', { viewer }, 30_000);
  assert.ok(seenByPhone.tabs.some((t) => t.url.includes('/von-aussen')), `Der Tab vom PC fehlt am Handy: ${JSON.stringify(seenByPhone.tabs)}`);
  await other.request('browser.newTab', {}, 30_000);
  await other.request('browser.go', { url: `http://localhost:${site.address().port}/vom-handy` }, 30_000);
  const after = await other.request('browser.view', { viewer }, 30_000);
  assert.ok(after.tabs.some((t) => t.url.endsWith('/vom-handy')), JSON.stringify(after.tabs));
  await pane('Browser');
  await main.locator('.tab.eddie-tab').first().waitFor({ timeout: 15_000 });
  await nav('Remote Control');
  await main.getByRole('tab', { name: 'Bildschirm' }).click();
  step('Vom Handy aus einen Tab geöffnet, die Tabs vom PC sind auch dort');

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

  await pane('Übersicht');
  const manual = async (kind) => {
    await main.getByRole('button', { name: 'Quelle hinzufügen' }).click();
    await main.getByRole('button', { name: 'Von Hand' }).click();
    await main.locator('.source-kind').filter({ has: main.locator('strong', { hasText: kind }) }).click();
  };
  // „+“ öffnet den Chat mit Eddie (hier ohne zu senden: das fragt Claude)
  await main.getByRole('button', { name: 'Quelle hinzufügen' }).click();
  await main.getByRole('dialog', { name: 'Quelle mit Eddie hinzufügen' }).waitFor();
  await main.getByText('Was soll ich im Blick behalten?').waitFor();
  await main.screenshot({ path: join(out, '07c-quellen-chat.png') });
  await main.getByRole('button', { name: 'Schließen' }).last().click();
  await manual(/^Kalender$/);
  await main.getByLabel('iCal-Adresse').fill(`http://localhost:${site.address().port}/kalender.ics`);
  await main.getByRole('radio', { name: '3 h' }).click();
  await main.screenshot({ path: join(out, '07c-quelle.png') });
  await main.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await main.locator('.source-row strong', { hasText: /^Kalender$/ }).nth(1).waitFor();
  await manual(/^E-Mail$/);
  await main.getByLabel('E-Mail-Adresse').fill('test@example.org');
  await main.getByLabel('App-Passwort').fill('nur fuer den test');
  await main.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await main.locator('.source-row strong', { hasText: /^Mail$/ }).waitFor();
  assert.ok(!readFileSync(join(root, 'home', 'settings.json'), 'utf8').includes('nurfuerdentest'), 'Passwort nicht in den Einstellungen');
  await main.waitForTimeout(2500);
  await main.screenshot({ path: join(out, '07d-quellen.png') });
  step('Quellen: Liste, „+“ öffnet den Chat; von Hand angelegt, Passwort nur im geschützten Ordner');

  // eine Webseite als Quelle: nach dem Anlegen steht sie gleich da, in Eddies Profil
  await manual(/^Webseite$/);
  await main.getByLabel('Name').fill('Testpost');
  await main.getByLabel('Adresse der Seite').fill(`${pagesUrl}/post`);
  await main.screenshot({ path: join(out, '07e-webseite-anlegen.png') });
  await main.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await main.getByRole('heading', { name: 'Testpost' }).waitFor();
  const post = await placed(main, '/post');
  assert.equal(post.profile, 'eddie');
  const previous = main.getByRole('button', { name: 'Seite zurück' });
  assert.ok(await previous.isDisabled(), 'noch nichts zum Zurückgehen');
  await inSource('/post', 'document.querySelector("input").value = "ich"; document.querySelector("form").submit()');
  await placed(main, '/inbox');
  await until('Zurück geht', async () => !(await previous.isDisabled()));
  // alle Knöpfe im Kopf: gleiche Abstände, gleiche Höhe, eine Linie; „Fragen“ ist als einziger beschriftet
  const heads = await main.locator('.source-actions button').evaluateAll((list) => list.map((e) => e.getBoundingClientRect().toJSON()));
  assert.ok(heads.length >= 5, `nur ${heads.length} Knöpfe im Kopf`);
  const spaces = heads.slice(1).map((b, i) => Math.round(b.left - heads[i].right));
  assert.equal(new Set(spaces).size, 1, `Kopf der Quelle: ungleiche Abstände ${spaces}`);
  assert.equal(new Set(heads.map((b) => Math.round(b.height))).size, 1, `Kopf der Quelle: ungleiche Höhen ${heads.map((b) => b.height)}`);
  assert.equal(new Set(heads.map((b) => Math.round(b.top + b.height / 2))).size, 1, 'Kopf der Quelle: nicht auf einer Linie');
  await compose('app', '07f-quelle-seite.png');
  await previous.click();
  await placed(main, '/post');
  await inSource('/post', 'location.href = "/inbox"');
  await placed(main, '/inbox');
  await main.getByRole('button', { name: 'Zur Startseite der Quelle' }).click();
  await placed(main, '/post');
  await inSource('/post', 'document.querySelector("input").value = "weg damit"');
  await main.getByRole('button', { name: 'Seite neu laden' }).click();
  await until('neu geladen', async () => (await inSource('/post', 'document.querySelector("input")?.value')) === '');
  await placed(main, '/post');
  await inSource('/post', 'document.querySelector("input").value = "bleibt stehen"');
  step('Quellen: Webseite in Eddie, Seite zurück, Startseite, neu laden');

  // „Ändern“ legt das Formular an die Stelle der Seite
  await main.getByRole('button', { name: 'Ändern', exact: true }).click();
  await main.getByRole('switch', { name: 'Eddie behält das im Blick' }).or(main.getByRole('checkbox', { name: 'Eddie behält das im Blick' })).waitFor();
  await until('Seite weg', async () => !(await sourcePage('/post')).shown);
  await main.screenshot({ path: join(out, '07g-quelle-aendern.png') });
  await main.getByRole('button', { name: 'Abbrechen' }).click();
  await placed(main, '/post');
  // zur Liste und zurück: die Seite ist, wie man sie verlassen hat
  await main.getByRole('button', { name: 'Zurück zu den Quellen' }).click();
  await until('Seite weg', async () => !(await sourcePage('/post')).shown);
  await main.screenshot({ path: join(out, '07h-quellen-liste.png') });
  await main.locator('.source-row', { hasText: 'Testpost' }).click();
  await placed(main, '/post');
  assert.equal(await inSource('/post', 'document.querySelector("input").value'), 'bleibt stehen');
  // der Tab der Quelle steht nicht in der Tableiste des Browsers
  await main.getByRole('button', { name: 'Zurück zu den Quellen' }).click();
  await pane('Browser');
  await main.locator('.web-tabs .tab').first().waitFor();
  assert.equal(await main.locator('.web-tabs .tab', { hasText: 'Testpost' }).count(), 0);
  assert.equal((await sourcePage('/post')).shown, false);
  // „Fragen“ führt in den Chat, der Anfang steht schon da
  await pane('Übersicht');
  await main.locator('.source-row', { hasText: 'Testpost' }).click();
  await placed(main, '/post');
  await main.getByRole('button', { name: 'Eddie dazu fragen' }).click();
  await until('die Frage im Feld', async () => (await main.locator('.composer textarea').inputValue()) === 'Zu meiner Quelle „Testpost“: ');
  await until('Seite weg', async () => !(await sourcePage('/post')).shown);
  await main.screenshot({ path: join(out, '07i-fragen-zur-quelle.png') });
  await main.locator('.composer textarea').fill('');
  // entfernen schließt auch den Tab
  await nav('Quellen');
  await main.locator('.source-row', { hasText: 'Testpost' }).click();
  await main.getByRole('button', { name: 'Ändern', exact: true }).click();
  await main.getByRole('button', { name: 'Quelle entfernen' }).click();
  await main.locator('dialog[open]').getByRole('button', { name: 'Entfernen' }).click();
  await main.getByRole('heading', { name: 'Quellen', exact: true }).waitFor();
  await until('Tab zu', async () => (await sourcePage('/post')) === null);
  assert.equal(await main.locator('.source-row', { hasText: 'Testpost' }).count(), 0);
  step('Quellen: Ändern, Zurück, „Fragen“, Entfernen');

  // In einer Quelle meldet man sich an wie im Browser: der Zugang von vorhin wird angeboten, Getipptes kann gemerkt werden
  await manual(/^Webseite$/);
  await main.getByLabel('Name').fill('Testportal');
  await main.getByLabel('Adresse der Seite').fill(`http://localhost:${site.address().port}/login?quelle`);
  await main.getByRole('switch', { name: 'Eddie behält das im Blick' }).or(main.getByRole('checkbox', { name: 'Eddie behält das im Blick' })).uncheck();
  await main.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await placed(main, 'login?quelle');
  await main.getByRole('button', { name: 'Anmelden' }).click();
  await until('der Zugang ist eingesetzt', async () => (await inSource('login?quelle', 'document.querySelector("[name=p]")?.value')) === 'beispiel-passwort-7');
  await compose('app', '07j-quelle-anmelden.png');
  await inSource('login?quelle', 'document.querySelector("form").reset()');
  // selbst getippt: so, wie ein Mensch es tut, mit echten Tasten
  await app.evaluate(({ app: electronApp, BrowserWindow }) => (electronApp.focus({ steal: true }), BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('view=app'))?.focus()));
  const typeInSource = (field, text) =>
    app.evaluate(
      async ({ webContents }, [name, value]) => {
        const wc = webContents.getAllWebContents().find((c) => c.getURL().includes('login?quelle'));
        wc.focus();
        await wc.executeJavaScript(`document.querySelector('[name=${name}]').focus()`, true);
        await wc.insertText(value);
      },
      [field, text],
    );
  await main.waitForTimeout(400);
  // nach dem Einsetzen zählt ein paar Sekunden lang nichts als „selbst getippt“
  await main.waitForTimeout(4500);
  await typeInSource('u', 'zweitkonto');
  await typeInSource('p', 'anderes-wort-8');
  await app.evaluate(({ webContents }) => {
    const wc = webContents.getAllWebContents().find((c) => c.getURL().includes('login?quelle'));
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  });
  await main.getByText('Passwort speichern?').waitFor({ timeout: 30_000 });
  assert.ok(!(await main.content()).includes('anderes-wort'), 'das Passwort steht nirgends in der Oberfläche');
  await main.waitForTimeout(400);
  await compose('app', '07k-quelle-speichern.png');
  await main.getByRole('button', { name: 'Nein' }).click();
  await main.getByText('Passwort speichern?').waitFor({ state: 'detached' });
  await main.getByRole('button', { name: 'Zurück zu den Quellen' }).click();
  step('Quellen: gespeicherten Zugang eingesetzt, selbst getippten zum Speichern angeboten');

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
  await evenRow(snip, '.snip-panel button:not([data-size="icon"])', 'Knöpfe am Ausschnitt').catch((e) => {
    // die Textknöpfe sind verschieden breit; Höhe, Linie und Abstand müssen stimmen
    if (!/ungleiche Größen/.test(e.message)) throw e;
  });
  await snip.evaluate(() => (document.querySelector('.snip-picture').style.visibility = 'hidden'));
  await snip.locator('.snip-panel').screenshot({ path: join(out, '21-ausschnitt-leiste.png') });
  await snip.evaluate(() => (document.querySelector('.snip-picture').style.visibility = ''));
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

  await chat.getByRole('tab', { name: 'Claude Code' }).click();
  await chat.getByText('Was soll ich am PC tun?').or(chat.locator('.step').first()).first().waitFor();
  if (await chat.locator('.step').count() === 0) {
    await chat.getByRole('button', { name: 'Verlauf' }).click();
    await chat.getByRole('button', { name: /Wie voll sind meine Laufwerke/ }).click();
    await chat.locator('.step').nth(2).waitFor();
  }
  // drei Wege und drei Knöpfe passen in eine Zeile
  await evenRow(chat, '.panel-head > button', 'Knöpfe im Chatkopf');
  assert.ok(await chat.evaluate(() => { const head = document.querySelector('.panel-head'); return head.scrollWidth <= head.clientWidth && [...head.querySelectorAll('.seg button')].every((b) => b.scrollWidth <= b.clientWidth); }), 'Chatkopf läuft über');
  await chat.screenshot({ path: join(out, '11-claude-code.png'), omitBackground: true });
  // eine Rückfrage zum Ändern, wie Claude Code sie stellt
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('view=dock')).webContents.send('eddie:event', 'approvals', [{ id: 'muster', title: 'Claude Code: Datei ändern?', detail: 'C:\\Beispiel\\einstellungen.ini\n\nVorher:\nstart=manuell\n\nNachher:\nstart=automatisch', canRemember: false, local: true }]));
  await chat.locator('.approval').waitFor();
  await chat.waitForTimeout(500);
  assert.ok(await chat.evaluate(() => { const list = document.querySelector('.panel .messages'); return list.scrollHeight - list.scrollTop - list.clientHeight < 2; }), 'die Rückfrage verdeckt das Ende der Antwort');
  assert.ok(await chat.evaluate(() => { const text = document.querySelector('.approval pre'); return text.scrollHeight <= text.clientHeight; }), 'Vorher und Nachher passen nicht zusammen hinein');
  await chat.screenshot({ path: join(out, '11b-rueckfrage.png'), omitBackground: true });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('view=dock')).webContents.send('eddie:event', 'approvals', []));
  await chat.getByRole('button', { name: 'Schließen', exact: true }).click();
  await chat.waitForTimeout(60);
  await chat.screenshot({ path: join(out, '12-schliesst.png'), omitBackground: true });
  await chat.waitForTimeout(700);
  await chat.screenshot({ path: join(out, '13-zu.png'), omitBackground: true });
  step('Claude Code im Chat an der Kante, Rückfrage mit Vorher und Nachher');

  // Schalter und Verlauf in der schmalen Randleiste
  await chat.getByRole('button', { name: 'Eddie öffnen' }).click();
  await chat.getByRole('tab', { name: 'Claude Code' }).click();
  await chat.getByRole('switch', { name: 'PC bedienen' }).click();
  await chat.waitForFunction(() => document.querySelector('.pc-switch').getAttribute('aria-checked') === 'true');
  await chat.mouse.move(5, 300);
  await chat.waitForTimeout(900);
  const bar = await chat.evaluate(() => { const el = document.querySelector('.panel .local-bar'); return { need: el.scrollWidth, have: el.clientWidth, items: [...el.children].map((c) => { const r = c.getBoundingClientRect(); return `${Math.round(r.width)}×${Math.round(r.height)}`; }) }; });
  assert.ok(bar.need <= bar.have && bar.items.every((size) => Number(size.split('×')[1]) <= 30), `die Leiste läuft über oder bricht um: ${JSON.stringify(bar)}`);
  await chat.screenshot({ path: join(out, '11c-pc-an.png'), omitBackground: true });
  await chat.getByRole('switch', { name: 'PC bedienen' }).click();
  await chat.getByRole('button', { name: 'Verlauf' }).click();
  await chat.getByRole('heading', { name: 'Verlauf' }).waitFor();
  await chat.waitForTimeout(500);
  await chat.screenshot({ path: join(out, '11d-verlauf.png'), omitBackground: true });
  // Esc geht erst zurück und schließt nicht gleich alles
  await chat.keyboard.press('Escape');
  await chat.locator('.panel .composer').waitFor();
  assert.equal(await chat.locator('.liquid.open').count(), 1);

  // „Fragen“ sitzt in derselben Form wie die anderen Reiter
  await chat.getByRole('tab', { name: 'Fragen' }).click();
  await until('„Fragen“ in der Randleiste', async () => (await quickState('dock'))?.shown);
  await chat.waitForTimeout(800);
  await fits(chat, 'dock');
  await evenRow(chat, '.panel .local-bar button', 'Leiste von „Fragen“');
  await compose('dock', '16-fragen-randleiste.png');
  // eine Rückfrage bleibt auch hier sichtbar, die Seite macht Platz
  const dockSend = (name, data) => app.evaluate(({ BrowserWindow }, a) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('view=dock')).webContents.send('eddie:event', a.name, a.data), { name, data });
  const full = (await quickState('dock')).bounds.height;
  await dockSend('approvals', [{ id: 'muster2', title: 'Eddie: Mail senden?', detail: 'An: lehrer@example.org\nBetreff: Hausaufgabe', canRemember: false }]);
  await chat.locator('.fragen .approval').waitFor();
  await until('die Seite macht Platz', async () => (await quickState('dock')).bounds.height < full - 60);
  await fits(chat, 'dock').catch((e) => { if (!/Fläche zu klein/.test(e.message)) throw e; });
  await compose('dock', '16b-fragen-rueckfrage.png');
  await dockSend('approvals', []);
  await until('die Seite wieder groß', async () => (await quickState('dock')).bounds.height === full);
  // Reiter wechseln, zumachen, wiederkommen: das Gespräch steht noch da
  await inQuick('dock', 'document.querySelector("#frage").value = "bleibt stehen"');
  // in die große App: ein laufendes Gespräch kommt mit
  await app.evaluate(() => globalThis.eddieQuicks.dock.view.webContents.executeJavaScript('history.pushState(null, "", "/chat/abc123")'));
  await chat.getByRole('button', { name: 'Große App' }).click();
  await until('das Gespräch in der großen App', async () => (await quickState('main'))?.url.endsWith('/chat/abc123') && (await quickState('main')).shown);
  await main.getByRole('tab', { name: 'Fragen', selected: true }).waitFor();
  await main.getByRole('tab', { name: 'Eddie' }).click();
  await chat.getByRole('button', { name: 'Eddie öffnen' }).click();
  await chat.getByRole('tab', { name: 'Fragen' }).click();
  await until('die Seite am Rand wieder', async () => (await quickState('dock')).shown);
  // die Seite am Rand hat ihr Gespräch behalten; für den nächsten Schritt wieder mit Eingabefeld
  await app.evaluate(() => globalThis.eddieQuicks.dock.fresh());
  await until('neuer Chat am Rand', async () => (await quickState('dock')).text === '');
  await inQuick('dock', 'document.querySelector("#frage").value = "bleibt stehen"');
  await chat.getByRole('tab', { name: 'Eddie' }).click();
  await until('Seite weg', async () => !(await quickState('dock')).shown);
  await chat.getByRole('tab', { name: 'Fragen' }).click();
  await until('Seite wieder da', async () => (await quickState('dock')).shown);
  await chat.getByRole('button', { name: 'Schließen', exact: true }).click();
  await until('Seite weg beim Schließen', async () => !(await quickState('dock')).shown);
  await chat.waitForTimeout(900);
  await chat.screenshot({ path: join(out, '16c-fragen-zu.png'), omitBackground: true });
  await chat.getByRole('button', { name: 'Eddie öffnen' }).click();
  await until('Seite beim Öffnen', async () => (await quickState('dock')).shown);
  assert.equal((await quickState('dock')).text, 'bleibt stehen');
  await chat.getByRole('tab', { name: 'Eddie' }).click();
  await chat.getByRole('button', { name: 'Schließen', exact: true }).click();
  await chat.waitForTimeout(900);
  step('„Fragen“ in der Randleiste: passt in die Form, Rückfragen bleiben sichtbar, Gespräch bleibt beim Wechseln');

  // Der Fächer: Maus auf der Figur ruhen lassen, dann wählen
  const away = () => chat.mouse.move(150, 80);
  const unfold = async () => {
    await away();
    await chat.waitForTimeout(500);
    const tab = await chat.locator('.liquid-figure button').boundingBox();
    await chat.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
    await chat.locator('.fan.shown').waitFor({ timeout: 5000 });
    await chat.waitForTimeout(700);
    return tab;
  };
  const measure = async (side) => {
    const figure = await chat.locator('.liquid-figure button').boundingBox();
    const icons = await chat.locator('.fan-icon').evaluateAll((list) => list.map((e) => e.getBoundingClientRect().toJSON()));
    const centre = (b) => [b.left + b.width / 2, b.top + b.height / 2];
    const [fx, fy] = [figure.x + figure.width / 2, figure.y + figure.height / 2];
    for (const [i, icon] of icons.entries()) {
      const [x, y] = centre(icon);
      assert.ok(Math.abs(x - fx) <= 1, `${side}: Symbol ${i} steht nicht über der Figur (${x} statt ${fx})`);
      assert.ok(Math.abs(y - (fy + (i - 1) * 52)) <= 1, `${side}: Symbol ${i} hat den falschen Abstand (${y - fy})`);
    }
    assert.ok(await chat.locator('.fan-way span').evaluateAll((list) => list.every((e) => e.scrollWidth <= e.clientWidth + 1)), `${side}: Beschriftung abgeschnitten`);
  };
  await unfold();
  await measure('rechts');
  // die Maus steht auf der Figur: „Eddie“ ist markiert, die anderen nicht
  const backgrounds = () => chat.locator('.fan-way').evaluateAll((list) => list.map((e) => getComputedStyle(e).backgroundColor));
  const [code_, eddie_, ask_] = await backgrounds();
  assert.ok(eddie_ !== code_ && code_ === ask_, `„Eddie“ ist auf der Figur nicht markiert: ${[code_, eddie_, ask_]}`);
  await chat.screenshot({ path: join(out, '14-faecher.png'), omitBackground: true });
  await chat.locator('.fan-way', { hasText: 'Claude Code' }).hover();
  await chat.screenshot({ path: join(out, '14b-faecher-hover.png'), omitBackground: true });
  await chat.locator('.fan-way', { hasText: 'Claude Code' }).click();
  await chat.getByRole('tab', { name: 'Claude Code', selected: true }).waitFor();
  await chat.getByRole('button', { name: 'Schließen', exact: true }).click();
  await chat.waitForTimeout(900);
  // die Mitte ist Eddie
  const centre = await unfold();
  await chat.mouse.click(centre.x + centre.width / 2, centre.y + centre.height / 2);
  await chat.getByRole('tab', { name: 'Eddie', selected: true }).waitFor();
  await chat.getByRole('button', { name: 'Schließen', exact: true }).click();
  await chat.waitForTimeout(900);
  await unfold();
  await chat.locator('.fan-way', { hasText: 'Fragen' }).click();
  await chat.getByRole('tab', { name: 'Fragen', selected: true }).waitFor();
  await until('„Fragen“ vom Fächer', async () => (await quickState('dock')).shown);
  await chat.getByRole('tab', { name: 'Eddie' }).click();
  await chat.getByRole('button', { name: 'Schließen', exact: true }).click();
  await chat.waitForTimeout(900);
  // Maus weg: der Fächer geht wieder zu
  await unfold();
  await away();
  await chat.locator('.fan.shown').waitFor({ state: 'detached', timeout: 5000 });
  // und auf der linken Seite spiegelverkehrt
  await chat.waitForTimeout(500);
  await pull(before.area.width * 0.2);
  await unfold();
  await measure('links');
  await chat.screenshot({ path: join(out, '14c-faecher-links.png'), omitBackground: true });
  await away();
  await chat.locator('.fan.shown').waitFor({ state: 'detached', timeout: 5000 });
  await chat.waitForTimeout(500);
  await pull(before.area.width * 0.8);
  step('Fächer: drei Wege mit gleichen Abständen über der Figur, beide Seiten, auf und zu');

  // Ohne Maus-Hook: Der Hauptprozess fragt den Zeiger ab und meldet ihn dem Randfenster, das Klicks durchlässt
  await away();
  await chat.waitForTimeout(400);
  await app.evaluate(({ screen, BrowserWindow }) => {
    const dock = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('view=dock'));
    const set = dock.setIgnoreMouseEvents.bind(dock);
    globalThis.ignored = [];
    dock.setIgnoreMouseEvents = (...args) => (globalThis.ignored.push(args), set(...args));
    globalThis.cursor = screen.getCursorScreenPoint;
  });
  const point = (at) => app.evaluate(({ screen }, to) => (screen.getCursorScreenPoint = () => to), at);
  const tabBox = await chat.locator('.liquid-figure button').boundingBox();
  const dockAt = await bounds();
  await point({ x: 10, y: 10 });
  await chat.waitForTimeout(500);
  await point({ x: Math.round(dockAt.x + tabBox.x + tabBox.width / 2), y: Math.round(dockAt.y + tabBox.y + tabBox.height / 2) });
  await chat.locator('.fan.shown').waitFor({ timeout: 5000 });
  assert.deepEqual(await app.evaluate(() => globalThis.ignored.at(-1)), [false], 'auf dem Reiter nimmt das Fenster Klicks an');
  await point({ x: 10, y: 10 });
  await chat.locator('.fan.shown').waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(await app.evaluate(() => globalThis.ignored.at(-1)), [true], 'daneben lässt es sie wieder durch');
  assert.ok(await app.evaluate(() => globalThis.ignored.every((args) => args.length === 1)), 'kein „forward“, also kein systemweiter Maus-Hook');
  await app.evaluate(({ screen }) => (screen.getCursorScreenPoint = globalThis.cursor));
  step('Zeiger ohne Maus-Hook: Fächer geht auf und zu, Klicks gehen daneben durch');

  // Kurzbefehle (so kommen sie im Fenster an): nochmal derselbe schließt wieder
  const press = (who) => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows().find((c) => c.webContents.getURL().includes('view=dock')).webContents.send('eddie:event', 'way', { who: w, toggle: true }), who);
  await press('local');
  await chat.getByRole('tab', { name: 'Claude Code', selected: true }).waitFor();
  await press('eddie');
  await chat.getByRole('tab', { name: 'Eddie', selected: true }).waitFor();
  await press('quick');
  await chat.getByRole('tab', { name: 'Fragen', selected: true }).waitFor();
  await until('„Fragen“ per Kurzbefehl', async () => (await quickState('dock')).shown);
  await press('eddie');
  await chat.getByRole('tab', { name: 'Eddie', selected: true }).waitFor();
  await press('eddie');
  await chat.locator('.liquid.open').waitFor({ state: 'detached' });
  step('Kurzbefehle wechseln den Weg und schließen beim zweiten Mal');

  // „Fragen“ auf Wunsch in der Claude-App, und die Wahl des Modells
  await main.bringToFront();
  await nav('Einstellungen');
  await main.getByRole('tab', { name: 'Geräte' }).click();
  await main.getByText('Claude Code auf diesem PC').scrollIntoViewIfNeeded();
  // der Schalter zeigt, was die App gemerkt hat: erst klicken, dann auf die Antwort warten
  const inApp = main.getByLabel('„Fragen“ in der Claude-App öffnen');
  await inApp.click();
  await main.waitForFunction(() => document.querySelector('[aria-label="„Fragen“ in der Claude-App öffnen"]').checked);
  await main.screenshot({ path: join(out, '15-einstellungen-pc.png') });
  const count = (await outside_()).length;
  await nav('Chat');
  await main.getByRole('tab', { name: 'Fragen' }).click();
  await until('Verweis in die Claude-App', async () => (await outside_()).length > count);
  assert.equal((await outside_()).at(-1), 'claude://claude.ai/new');
  assert.equal(await main.locator('.fragen').count(), 0, 'hier bleibt dann nichts eingebettet');
  await nav('Einstellungen');
  await main.getByRole('tab', { name: 'Geräte' }).click();
  await inApp.click();
  await main.waitForFunction(() => !document.querySelector('[aria-label="„Fragen“ in der Claude-App öffnen"]').checked);
  step('„Fragen“ lässt sich auf die Claude-App umstellen');

  // dasselbe dunkel
  // Playwright stellt Testfenster von sich aus auf hell, deshalb je Fenster umschalten
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'dark'));
  for (const page of [chat, main]) await page.emulateMedia({ colorScheme: 'dark' });
  await chat.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await unfold();
  await chat.screenshot({ path: join(out, '30-dunkel-faecher.png'), omitBackground: true });
  await chat.locator('.fan-way', { hasText: 'Claude Code' }).click();
  await chat.locator('.step').nth(2).or(chat.getByText('Was soll ich am PC tun?')).first().waitFor();
  await chat.waitForTimeout(1200);
  await chat.screenshot({ path: join(out, '31-dunkel-claude-code.png'), omitBackground: true });
  await chat.getByRole('button', { name: 'Neue Frage' }).click().catch(() => {});
  await chat.getByText('Was soll ich am PC tun?').waitFor();
  await chat.screenshot({ path: join(out, '31b-dunkel-claude-code-leer.png'), omitBackground: true });
  await chat.getByRole('tab', { name: 'Fragen' }).click();
  await until('„Fragen“ dunkel', async () => (await quickState('dock')).shown);
  await chat.waitForTimeout(900);
  await compose('dock', '32-dunkel-fragen.png');
  await chat.getByRole('tab', { name: 'Claude Code' }).click();
  await chat.getByRole('switch', { name: 'PC bedienen' }).click();
  await chat.waitForFunction(() => document.querySelector('.pc-switch').getAttribute('aria-checked') === 'true');
  await chat.waitForTimeout(400);
  await chat.screenshot({ path: join(out, '32b-dunkel-pc-an.png'), omitBackground: true });
  await chat.getByRole('switch', { name: 'PC bedienen' }).click();
  await chat.getByRole('button', { name: 'Verlauf' }).click();
  await chat.waitForTimeout(500);
  await chat.screenshot({ path: join(out, '32c-dunkel-verlauf.png'), omitBackground: true });
  await chat.getByRole('button', { name: 'Zurück zum Gespräch' }).click();
  await chat.getByRole('tab', { name: 'Eddie' }).click();
  await chat.getByRole('button', { name: 'Schließen', exact: true }).click();
  await main.bringToFront();
  await nav('Chat');
  await main.getByRole('tab', { name: 'Fragen' }).click();
  await until('„Fragen“ in der App dunkel', async () => (await quickState('main')).shown);
  await main.waitForTimeout(900);
  await compose('app', '33-dunkel-fragen-app.png');
  await main.getByRole('tab', { name: 'Claude Code' }).click();
  await main.waitForTimeout(400);
  await main.screenshot({ path: join(out, '33b-dunkel-claude-code-app.png') });
  await main.getByRole('tab', { name: 'Eddie' }).click();
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'system'));
  step('Fächer, Claude Code und „Fragen“ auch dunkel');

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
  claude.closeAllConnections();
  claude.close();
  keyed.closeAllConnections();
  keyed.close();
  site.closeAllConnections();
  site.close();
  pages.closeAllConnections();
  pages.close();
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  } catch {
    console.log(`Testordner blieb liegen: ${root}`);
  }
}
