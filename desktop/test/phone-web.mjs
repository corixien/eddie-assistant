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
const phone = await device('phone', []);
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
  const state = { mode: 'remote', platform: 'phone', url: '', connection: 'online', deviceName: 'Testhandy', avatar: { shape: 'klecks', color: '#8b6cff', eyes: 'punkte' }, hosting: { running: false, error: null }, allowRemote: false };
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

  await tile('Quellen', '4-quellen');
  await page.getByRole('button', { name: /Kalender/ }).tap();
  await page.getByLabel('iCal-Adresse').fill('http://localhost:1/kalender.ics');
  await page.screenshot({ path: join(out, '4b-quelle.png') });
  await page.getByRole('button', { name: 'Hinzufügen' }).tap();
  await page.locator('.source', { hasText: 'Kalender' }).waitFor();

  const picture = (await page.screenshot({ type: 'jpeg', quality: 50 })).toString('base64');
  pc.peer.handle('pc.screen', () => ({ data: picture, same: false, hash: 'bild', width: 1920, height: 1080, cursor: { fx: 0.5, fy: 0.5 } }));
  pc.peer.handle('pc.input', (input) => (inputs.push(input), true));
  await go('remote');
  await page.getByAltText('Ferner Bildschirm').tap({ position: { x: 40, y: 20 } });
  await page.waitForTimeout(600);
  await shot('Remote Control', '5-bildschirm');
  assert.equal(inputs[0]?.a, 'click', JSON.stringify(inputs));
  await page.getByRole('tab', { name: 'Befehlszeile' }).tap();
  await page.getByLabel('Befehl').fill('echo vom-handy');
  await page.getByRole('button', { name: 'Ausführen' }).tap();
  await page.locator('pre.terminal', { hasText: /\nvom-handy/ }).waitFor({ timeout: 30_000 });
  await shot('Befehlszeile', '5b-befehlszeile');

  await tile('Protokoll', '6-protokoll');
  await tile('Einstellungen', '7-einstellungen');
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
