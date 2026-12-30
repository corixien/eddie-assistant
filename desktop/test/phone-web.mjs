// Die Handy-Ansichten in Handygröße durchklicken: echter Testserver, nachgestellte Brücke der App, Edge ohne Fenster.
// Aufruf: node build-phone.mjs && node test/phone-web.mjs <ordner-fuer-bilder>
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { WebSocket } from 'ws';
import { createApp } from '../../server/src/app.ts';
import { createPairCode } from '../../server/src/auth.ts';
import { RpcPeer } from '../../shared/rpc.ts';

const out = resolve(process.argv[2] ?? 'phone-bilder');
mkdirSync(out, { recursive: true });
const assets = resolve(import.meta.dirname, '../../android/app/src/eddie/assets/eddie-web');
const home = mkdtempSync(join(tmpdir(), 'eddie-phone-'));
const server = createApp({ home, runner: { run: async () => ({ text: 'ok', sessionId: '1', error: null, errorText: '' }) } });
server.config.update({ quiet: { nightFrom: '00:00', nightTo: '00:00', schoolFrom: null, schoolTo: null }, briefing: { enabled: false } });
server.db.set('night.last', new Date().toLocaleDateString('sv'));
const port = await server.start({ port: 0, host: '127.0.0.1' });

async function device(kind, capabilities) {
  const response = await fetch(`http://127.0.0.1:${port}/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: createPairCode(server.db), name: kind === 'pc' ? 'Testrechner' : 'Testhandy', kind }) });
  const { token } = await response.json();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const peer = new RpcPeer((text) => socket.send(text));
  socket.on('message', (data) => peer.receive(data.toString()));
  await new Promise((done, fail) => socket.once('open', done).once('error', fail));
  await peer.request('hello', { token, capabilities });
  return { peer, socket };
}

const browser = await chromium.launch({ channel: 'msedge' });
const phone = await device('phone', ['data']);
const pc = await device('pc', ['remote']);
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.route('https://eddie.invalid/**', (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const type = name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : 'text/javascript';
    return route.fulfill({ contentType: `${type}; charset=utf-8`, body: readFileSync(join(assets, name)) });
  });

  // die Brücke der App, wie in EddieWeb
  const state = { mode: 'remote', platform: 'phone', url: '', connection: 'online', deviceName: 'Testhandy', avatar: { shape: 'klecks', color: '#8b6cff', eyes: 'punkte' }, hosting: { running: false, error: null }, allowRemote: false, localAsk: 'risky' };
  const native = [];
  await page.exposeFunction('nativeSend', async (id, kind, method, json) => {
    let ok = true;
    let value = null;
    try {
      const params = JSON.parse(json);
      if (kind === 'app') {
        native.push([method, params]);
        value = method === 'state' ? state : method === 'approvals' ? [] : null;
      }
      else value = await phone.peer.request(method, params ?? {}, 30_000);
    } catch (e) {
      ok = false;
      value = e.message;
    }
    await page.evaluate(([i, o, v]) => window.__eddie.done(i, o, v), [id, ok, value]).catch(() => {});
  });
  await page.addInitScript(() => (window.EddieNative = { send: (...args) => window.nativeSend(...args), theme: () => 'dark' }));
  phone.peer.on('*', (event) => void page.evaluate(([n, d]) => window.__eddie?.event(n, d), [event.name, event.data]).catch(() => {}));

  const inputs = [];
  const patches = [];
  const pcSettings = { name: 'Testrechner', autostart: true, dockVisible: true, allowControl: false, allowRemote: true, hosting: false };
  pc.peer.handle('pc.settings', ({ patch }) => {
    if (patch) patches.push(patch);
    return Object.assign(pcSettings, patch);
  });

  await page.goto('https://eddie.invalid/index.html?start=today');
  await page.locator('.content').waitFor();
  assert.equal(await page.locator('.nav').isVisible(), false, 'die Leiste unten zeichnet die App selbst');

  // wie die App: über die Leiste unten zu einer Ansicht
  const go = (view) => page.evaluate((v) => window.__eddie.event('navigate', v), view);
  const shot = async (label, name) => {
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(out, `${name}.png`) });
    const wide = await page.evaluate(() => {
      const el = document.querySelector('.content');
      return el.scrollWidth - el.clientWidth;
    });
    assert.ok(wide <= 1, `${label}: seitlich ${wide}px zu breit`);
    console.log(`· ${label}`);
  };
  /** unter „Mehr“ auf die Kachel tippen */
  const tile = async (label, name) => {
    await go('more');
    await page.locator('.tile', { hasText: label }).tap();
    await shot(label, name);
  };
  await shot('Heute', '1-heute');
  await go('brain');
  await shot('Gehirn', '2-gehirn');
  await go('more');
  await shot('Mehr', '3-mehr');

  // Dienste: erst ohne Website-MCP, dann mit nachgestellten Antworten
  await go('services');
  await page.getByText('Website-MCP verbinden').waitFor();
  await shot('Dienste ohne Verbindung', '3a-dienste-leer');
  const today = new Date().toLocaleDateString('sv');
  server.config.update({ mcpServers: { website: { type: 'http', url: 'https://example.invalid/mcp', allow: [] } } });
  const ticked = [];
  server.extensions.call = async (_name, tool, args) => {
    if (tool === 'dayloop_kalender') return { heute: today, deadlines: { [today]: [{ id: '1', titel: 'Physik-Protokoll abgeben', uhrzeit: '18:00' }] } };
    if (tool === 'dayloop_aufgaben') return { aufgaben: [{ id: 'a', titel: 'Vokabeln lernen', deadline: `${today} 20:00`, prioritaet: 'hoch', punkte: [{ titel: 'Lektion 3', erledigt: true, punkt_id: 'x' }, { titel: 'Lektion 4', erledigt: false, punkt_id: 'y' }] }, { id: 'b', titel: 'Zimmer aufräumen', wiederholung: 'weekly alle 1' }] };
    if (tool === 'dayloop_erledigen' || tool === 'dayloop_punkt_abhaken') return ticked.push(args), {};
    if (tool === 'mail_liste') return [{ uid: 7, von: 'Sekretariat', betreff: 'Elternabend am Dienstag', datum: '27.12. 09:12', ungelesen: true }, { uid: 6, von: 'Herr Beispiel', betreff: 'Material zur Stunde', datum: '20.12. 14:00', ungelesen: false }];
    if (tool === 'mail_lesen') return { von: 'Sekretariat', an: 'Klasse 9', betreff: 'Elternabend', datum: '27.12.', text: 'Liebe Eltern,\nder Elternabend beginnt um 18 Uhr.', anhaenge: ['einladung.pdf'] };
    if (tool === 'vertretungsplan_lesen') return { stand: '27.12. 08:00', tage: [{ tag: '6.1. Montag', nachrichten: ['Unterrichtsbeginn nach den Ferien'], eintraege: [{ 'Klasse(n)': '9a', Stunde: '3', Fach: 'Ma', Raum: '12' }] }] };
    if (tool === 'moodle_fristen') return [{ name: 'Aufsatz hochladen', faellig: '30.12. 23:59', kurs: 'Deutsch 9', url: 'https://example.invalid/m' }];
    if (tool === 'navigium_auftraege') return { gruppe: '9a Latein', vorgabe: 'Lektion 12' };
    return {};
  };
  const replies = [];
  phone.peer.handle('phone.data', (p) => {
    if (p.what === 'reply') return replies.push(p), { ok: true };
    const at = new Date().setHours(16, 0, 0, 0);
    return { events: [{ title: 'Zahnarzt', start: at + 86_400_000, end: at + 90_000_000, allDay: false, calendar: 'Google', place: 'Praxis am Markt' }, { title: 'Ferien', start: Date.parse(`${today}T00:00:00Z`), end: Date.parse(`${today}T00:00:00Z`) + 3 * 86_400_000, allDay: true, calendar: 'Samsung' }] };
  });
  await phone.peer.request('messages.push', { app: 'whatsapp', who: 'Lena Beispiel', canReply: true, messages: [{ from: 'Lena', text: 'Kommst du morgen mit ins Kino?', at: Date.now() - 120_000, mine: false }] });
  await phone.peer.request('messages.push', { app: 'discord', who: 'Lerngruppe', canReply: false, messages: [{ from: 'Tom', text: 'Hat jemand die Mathe-Lösungen?', at: Date.now() - 600_000, mine: false }] });

  await page.getByRole('button', { name: 'Neu laden' }).tap();
  await page.getByText('Zahnarzt').waitFor();
  await page.getByText('Physik-Protokoll abgeben').waitFor();
  await shot('Dienste Kalender', '3b-dienste-kalender');
  await page.getByRole('tab', { name: 'Aufgaben' }).tap();
  await page.getByText('Vokabeln lernen').waitFor();
  await page.getByRole('checkbox', { name: 'Lektion 4' }).tap();
  await page.getByRole('checkbox', { name: 'Vokabeln lernen abhaken' }).tap();
  await page.waitForTimeout(300);
  assert.deepEqual(ticked, [{ aufgabe_id: 'a', punkt: 'y', erledigt: true }, { aufgabe_id: 'a', erledigt: true }]);
  await page.getByRole('button', { name: 'Termin' }).tap();
  await shot('Dienste Aufgaben', '3c-dienste-aufgaben');
  await page.getByRole('tab', { name: 'Post' }).tap();
  await page.getByRole('button', { name: /Elternabend/ }).tap();
  await page.getByText('der Elternabend beginnt').waitFor();
  await shot('Dienste Post', '3d-dienste-post');
  await page.getByRole('tab', { name: 'Schule' }).tap();
  await page.getByText('Aufsatz hochladen').waitFor();
  await shot('Dienste Schule', '3e-dienste-schule');
  await page.getByRole('tab', { name: 'Nachrichten' }).tap();
  await page.getByRole('button', { name: /Lena Beispiel/ }).tap();
  await page.getByPlaceholder('Antwort an Lena Beispiel').fill('Ja, gern');
  await page.getByRole('button', { name: 'Senden' }).tap();
  await page.locator('.bubble-row.mine', { hasText: 'Ja, gern' }).waitFor();
  assert.equal(replies[0].text, 'Ja, gern');
  await shot('Dienste Nachrichten', '3f-dienste-nachrichten');

  await tile('Quellen', '4-quellen');
  await page.getByRole('button', { name: 'Quelle hinzufügen' }).tap();
  await page.getByText('Was soll ich im Blick behalten?').waitFor();
  await page.screenshot({ path: join(out, '4a-quellen-chat.png') });
  await page.getByRole('button', { name: 'Von Hand' }).tap();
  await page.getByRole('button', { name: /Kalender/ }).tap();
  await page.getByLabel('iCal-Adresse').fill('http://localhost:1/kalender.ics');
  await page.screenshot({ path: join(out, '4b-quelle.png') });
  await page.getByRole('button', { name: 'Hinzufügen', exact: true }).tap();
  await page.locator('.source', { hasText: 'Kalender' }).waitFor();

  const picture = (await page.screenshot({ type: 'jpeg', quality: 50 })).toString('base64');
  pc.peer.handle('pc.screen', () => ({ data: picture, same: false, hash: 'bild', width: 1920, height: 1080, cursor: { fx: 0.5, fy: 0.5 } }));
  pc.peer.handle('pc.input', (input) => (inputs.push(input), { typing: input.a === 'click' }));
  await go('remote');
  await page.getByAltText('Ferner Bildschirm').waitFor();
  await page.waitForTimeout(400);

  // echte Finger: über die Entwicklerschnittstelle, damit Zeigerereignisse wie am Handy entstehen
  const touch = await page.context().newCDPSession(page);
  const fingers = (type, points) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const swipe = async (from, to, steps = 8, pause = 16) => {
    await fingers('touchStart', [from]);
    for (let i = 1; i <= steps; i++) {
      await page.waitForTimeout(pause);
      await fingers('touchMove', [[from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps]]);
    }
    await fingers('touchEnd', []);
  };
  const stage = await page.locator('.remote-stage').boundingBox();
  const mid = [stage.x + stage.width / 2, stage.y + stage.height / 2];
  const of = (a) => inputs.filter((i) => i.a === a);

  // wischen weit unter dem Bild: der Zeiger wandert, ein schneller Schubs gleitet nach
  await swipe([mid[0] - 30, stage.y + stage.height * 0.7], [mid[0] + 15, stage.y + stage.height * 0.7], 5, 8);
  await page.waitForTimeout(60);
  const atRelease = of('move').at(-1).fx;
  await page.waitForTimeout(900);
  assert.ok(atRelease > 0.55, `der Zeiger ist gewandert (${atRelease})`);
  assert.ok(of('move').at(-1).fx > atRelease + 0.02, `er gleitet nach (${atRelease} → ${of('move').at(-1).fx})`);
  assert.equal(of('click').length, 0);

  // tippen klickt dort, wo der Zeiger steht, nicht unter dem Finger; im Textfeld kommt die Tastatur
  const at = of('move').at(-1);
  await fingers('touchStart', [mid]);
  await fingers('touchEnd', []);
  await page.waitForTimeout(700);
  assert.equal(of('click').length, 1);
  assert.ok(Math.abs(of('click')[0].fx - at.fx) < 0.01, JSON.stringify(of('click')[0]));
  assert.ok(native.some(([m, p]) => m === 'native.keyboard' && p.show === true), 'die Tastatur öffnet sich von selbst');
  await page.keyboard.type('Hallo');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(600);
  assert.equal(of('type').map((i) => i.text).join(''), 'Hallo');
  assert.equal(of('key').filter((i) => i.key === 'backspace').length, 1);

  // zwei Finger: Rechtsklick; zweimal tippen: Doppelklick; tippen und ziehen: gedrückt ziehen
  await fingers('touchStart', [mid, [mid[0] + 60, mid[1]]]);
  await fingers('touchEnd', []);
  await page.waitForTimeout(300);
  assert.equal(of('right_click').length, 1);
  for (let i = 0; i < 2; i++) {
    await fingers('touchStart', [mid]);
    await fingers('touchEnd', []);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(500);
  assert.equal(of('double_click').length, 1);
  assert.equal(of('click').length, 1, 'kein dritter Klick');
  await fingers('touchStart', [mid]);
  await fingers('touchEnd', []);
  await page.waitForTimeout(60);
  await swipe(mid, [mid[0] + 40, mid[1] + 30], 4, 30);
  await page.waitForTimeout(600);
  assert.equal(of('down').length, 1);
  assert.equal(of('up').length, 1);

  // zwei Finger wischen: scrollen
  await fingers('touchStart', [mid, [mid[0] + 60, mid[1]]]);
  for (let i = 1; i <= 5; i++) {
    await page.waitForTimeout(20);
    await fingers('touchMove', [[mid[0], mid[1] - i * 20], [mid[0] + 60, mid[1] - i * 20]]);
  }
  await fingers('touchEnd', []);
  await page.waitForTimeout(900);
  assert.ok(of('scroll').reduce((sum, i) => sum + i.amount, 0) > 1, 'nach unten gescrollt');

  await shot('Remote Control', '5-bildschirm');
  await page.getByRole('button', { name: 'Vollbild' }).tap();
  await page.waitForTimeout(300);
  assert.ok(native.some(([m, p]) => m === 'native.fullscreen' && p.on && p.landscape), 'Vollbild, quer');
  await page.setViewportSize({ width: 844, height: 390 });
  await shot('Vollbild quer', '5a-vollbild');
  await page.getByRole('button', { name: 'Vollbild beenden' }).tap();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('tab', { name: 'Befehlszeile' }).tap();
  await page.getByLabel('Befehl').fill('echo vom-handy');
  await page.getByRole('button', { name: 'Ausführen' }).tap();
  await page.locator('pre.terminal', { hasText: /\nvom-handy/ }).waitFor({ timeout: 30_000 });
  await shot('Befehlszeile', '5b-befehlszeile');

  await tile('Protokoll', '6-protokoll');
  await tile('Einstellungen', '7-einstellungen');
  await page.getByRole('tab', { name: 'Allgemein' }).tap();
  await page.getByRole('button', { name: 'Rückfragen von Claude Code' }).tap();
  await page.getByRole('listbox', { name: 'Rückfragen von Claude Code' }).getByRole('option', { name: 'Bei allem' }).tap();
  await page.waitForTimeout(300);
  assert.ok(native.some(([m, p]) => m === 'set' && p.localAsk === 'always'), 'die Stufe für Claude Code geht an die Handy-App');
  await shot('Rückfragen', '7a-rueckfragen');
  await page.getByRole('tab', { name: 'Geräte' }).tap();
  await page.getByRole('heading', { name: 'Testrechner' }).waitFor();
  await shot('Geräte', '7b-geraete');
  assert.equal(await page.getByText('Dieser PC', { exact: true }).count(), 0, 'keine eigenen PC-Schalter am Handy');
  await page.getByText('Eddie darf diesen PC bedienen').tap();
  await page.waitForTimeout(1500);
  assert.deepEqual(patches, [{ allowControl: true }], 'der Schalter kommt beim PC an');
  await page.getByRole('tab', { name: 'Erweiterungen' }).tap();
  await page.getByText('Notion', { exact: true }).waitFor();
  await shot('Erweiterungen', '7c-erweiterungen');

  // Eigener Connector am Handy: dieselben Schritte wie am PC
  server.extensions.probe = async (url) => ({ url, name: 'beispiel', transport: 'http', reachable: true, detail: '', auth: 'oauth', client: 'cimd', detected: true, redirect: 'http://localhost:4517/oauth/callback' });
  await page.getByRole('button', { name: 'Eigenen Connector hinzufügen' }).tap();
  const connector = page.locator('dialog.connector');
  await connector.getByLabel('Adresse des MCP-Servers').fill('https://example.invalid/mcp');
  await connector.getByRole('button', { name: 'Weiter' }).tap();
  await connector.locator('.choice', { hasText: /^OAuth/ }).locator('.chip', { hasText: 'Erkannt' }).waitFor();
  await shot('Connector OAuth', '7d-connector-oauth');
  await connector.locator('.choice', { hasText: 'API-Schlüssel' }).tap();
  await connector.locator('input[type="password"]').first().fill('test-schluessel');
  await connector.getByRole('button', { name: 'Senden als' }).tap();
  await connector.getByRole('option', { name: 'x-api-key' }).tap();
  await connector.getByRole('button', { name: 'Header hinzufügen' }).tap();
  await connector.getByLabel('Eigener Name der Kopfzeile 1').fill('x-mandant');
  await connector.getByLabel('Wert der Kopfzeile 1').fill('nur-zum-testen');
  await connector.getByRole('button', { name: 'Hinzufügen', exact: true }).scrollIntoViewIfNeeded();
  await shot('Connector Schlüssel', '7e-connector-schluessel');
  const overflow = await connector.evaluate((el) => el.scrollWidth - el.clientWidth);
  assert.ok(overflow <= 1, `Dialog seitlich ${overflow}px zu breit`);
  await connector.getByRole('button', { name: 'Hinzufügen', exact: true }).tap();
  await page.locator('.row-item', { hasText: 'beispiel' }).waitFor();
  assert.equal(server.config.value.mcpServers.beispiel.auth, 'key');
  assert.equal(await page.locator('dialog.connector').count(), 0, 'Dialog ist zu');
  await page.locator('.row-item', { hasText: 'beispiel' }).scrollIntoViewIfNeeded();
  await shot('Connector in der Liste', '7f-connector-liste');
  await tile('Browser', '8-browser');
  assert.ok(native.some(([m, p]) => m === 'native.view' && p.view === 'browser'), 'die App erfährt die Ansicht');

  assert.deepEqual(errors, []);
  console.log('OK');
} finally {
  await browser.close();
  phone.socket.close();
  pc.socket.close();
  await server.stop().catch(() => {});
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
