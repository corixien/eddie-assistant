// Prüft den Browser der PC-App: als Mensch bedienen, Eddie mitbenutzen lassen, Passwörter, Bankseiten.
// Aufruf: node build.mjs && node test/web.mjs <ordner-fuer-bilder>
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { _electron as electron } from 'playwright-core';

const out = resolve(process.argv[2] ?? 'web-bilder');
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), 'eddie-web-'));
const PASSWORD = 'beispiel-passwort-7';

const PAGE = (title, body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="icon" href="/icon.png"><body style="font-family:sans-serif;margin:32px;background:#fff;color:#111">${body}`;
const site = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path === '/icon.png') return response.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEhQGAd+1v0QAAAABJRU5ErkJggg==', 'base64'));
  if (path === '/datei') return response.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="zettel.txt"' }).end('Milch, Brot');
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (path === '/login')
    return response.end(PAGE('Testportal', '<h1>Testportal</h1><form method="post" action="/drin"><input id="u" name="username" autocomplete="username" placeholder="Benutzer"> <input id="p" name="p" type="password" placeholder="Passwort"> <button>Anmelden</button></form>'));
  if (path === '/wer') return response.end(PAGE('Wer', `<h1>${request.headers.cookie?.includes('konto=mensch') ? 'Angemeldet als Mensch' : 'Niemand angemeldet'}</h1>`));
  if (path === '/drin') return response.end(PAGE('Drin', '<h1>Angemeldet</h1><a href="/login">zurück</a>'));
  if (path === '/fenster') return response.end(PAGE('Kindfenster', '<h1>Kindfenster</h1><script>document.title = window.opener ? "Kind mit Öffner" : "Kind ohne Öffner"</script>'));
  if (path === '/zweite') return response.end(PAGE('Zweite Seite', '<h1>Zweite Seite</h1><p>Apfel Birne Apfel Kirsche Apfel</p>'));
  response.end(PAGE('Startseite', '<h1>Willkommen</h1><p><a id="weiter" href="/zweite">weiter</a></p><button id="auf" onclick="window.open(\'/fenster\')">Fenster öffnen</button> <a id="laden" href="/datei">Datei</a> <button id="frage" onclick="this.textContent = confirm(\'Sicher?\') ? \'ja\' : \'nein\'">fragen</button>'));
});
await new Promise((done) => site.listen(0, 'localhost', done));
const base = `http://localhost:${site.address().port}`;

const harness = join(root, 'harness.js');
await build({ entryPoints: [join(import.meta.dirname, 'web-harness.ts')], outfile: harness, bundle: true, platform: 'node', format: 'esm', target: 'node24', external: ['electron', 'playwright-core'], logLevel: 'warning', banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
writeFileSync(join(root, 'package.json'), '{"type":"module"}');

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_|ANTHROPIC_)/.test(k) && k !== 'ELECTRON_RUN_AS_NODE'));
Object.assign(env, {
  EDDIE_DESKTOP_DATA: join(root, 'desktop'),
  EDDIE_KEEPER_DATA: join(root, 'keeper'),
  EDDIE_KEEPER_SOCKET: process.platform === 'win32' ? `\\\\.\\pipe\\eddie-web-${randomUUID()}` : join(root, 'keeper.sock'),
  EDDIE_TEST_DIST: resolve(import.meta.dirname, '..', 'dist'),
});

const require = createRequire(import.meta.url);
let app = await electron.launch({ executablePath: require('electron'), args: [harness], env });
const step = (text) => console.log(`· ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** alles, was je an Eddie oder das Handy ging */
const seen = [];

async function until(what, check, ms = 20_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(120);
  }
  throw new Error(`Nicht eingetreten: ${what}${last ? ` (${last.message})` : ''}`);
}

const state = () => app.evaluate(() => globalThis.harness.host.state());
const action = (name, params = {}) => app.evaluate((_e, [n, p]) => globalThis.harness.host.action(n, p), [`web.${name}`, params]);
const eddie = async (method, params = {}) => {
  const result = await app.evaluate((_e, [m, p]) => globalThis.harness.call(m, p), [method, params]);
  seen.push(JSON.stringify(result ?? null));
  return result;
};
/** Code im angezeigten (oder genannten) Tab ausführen, wie es nur der Test darf. */
const inTab = (code, urlPart = '') =>
  app.evaluate(
    async ({ webContents }, [c, part]) => {
      const host = globalThis.harness.host;
      const wanted = part ? webContents.getAllWebContents().find((w) => w.getURL().includes(part)) : webContents.getAllWebContents().find((w) => w.getURL() === host.state().url);
      if (!wanted) throw new Error(`kein Tab mit ${part}`);
      return wanted.executeJavaScript(c, true);
    },
    [code, urlPart],
  );
/** Tippen wie ein Mensch: ins Feld klicken, Text eingeben. */
async function type(selector, text) {
  await inTab(`document.querySelector('${selector}').focus()`);
  await app.evaluate(({ webContents }, t) => webContents.getAllWebContents().find((w) => w.getURL() === globalThis.harness.host.state().url).insertText(t), text);
}
const press = (key) =>
  app.evaluate(({ webContents }, k) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL() === globalThis.harness.host.state().url);
    wc.sendInputEvent({ type: 'keyDown', keyCode: k });
    if (k === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: k });
  }, key);
/** Ist gerade eine Seite über der Oberfläche zu sehen? */
const pageVisible = () => app.evaluate(() => globalThis.harness.host.window.contentView.children.some((v) => v.getVisible() && v.getBounds().y > 0));
/** Das ganze Fenster samt Seite, aus der Fensteraufnahme von Windows. */
async function shot(name) {
  await sleep(500);
  const data = await app.evaluate(async ({ desktopCapturer }) => {
    const win = globalThis.harness.host.window;
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1400, height: 950 } });
    const mine = sources.find((s) => s.id === win.getMediaSourceId());
    return mine && !mine.thumbnail.isEmpty() ? mine.thumbnail.toPNG().toString('base64') : null;
  });
  if (data) writeFileSync(join(out, `${name}.png`), Buffer.from(data, 'base64'));
  else step(`(kein Bild für ${name})`);
}

const errors = [];
try {
  await until('Prüfstand bereit', () => app.evaluate(() => !!globalThis.harness));
  app.on('window', (page) => {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  });
  await app.evaluate(() => globalThis.harness.host.show());
  const ui = await until('Hauptfenster', () => app.windows().find((w) => w.url().includes('view=app')));
  ui.on('pageerror', (e) => errors.push(e.message));
  await ui.getByLabel('Im Netz suchen').waitFor({ timeout: 20_000 });
  await shot('01-neuer-tab');
  step('Hauptfenster offen, Browser mit neuem Tab');

  await ui.getByLabel('Im Netz suchen').fill(base);
  await ui.getByLabel('Im Netz suchen').press('Enter');
  await until('Startseite', async () => (await state()).tabs[0]?.title === 'Startseite');
  await until('Seite füllt den Platz', () => app.evaluate(() => {
    const view = globalThis.harness.host.window.contentView.children.find((v) => v.getVisible() && v.getBounds().y > 0);
    return view && view.getBounds().height > 400 && view.getBounds().width > 900;
  }));
  await until('Symbol der Seite', async () => (await state()).tabs[0].icon.startsWith('data:image/'));
  await shot('02-seite');
  step('Seite geladen, echt im Fenster, mit Titel und Symbol');

  await inTab("document.getElementById('weiter').click()");
  await until('zweite Seite', async () => (await state()).url.endsWith('/zweite'));
  assert.equal((await state()).canBack, true);
  await action('back');
  await until('zurück', async () => (await state()).url === `${base}/`);
  await action('forward');
  await until('vorwärts', async () => (await state()).url.endsWith('/zweite'));
  await ui.getByRole('button', { name: /^Menü/ }).waitFor();
  await action('find', { text: 'Apfel' });
  await action('findStop');
  await action('bookmark');
  assert.equal((await state()).bookmarked, true);
  assert.equal((await state()).bookmarks.length, 1);
  step('Zurück, vorwärts, Suchen, Lesezeichen');

  // Adresszeile: tippen und aus dem Verlauf ergänzen
  const address = ui.getByLabel('Adresse oder Suche');
  await address.click();
  await address.fill('');
  await address.pressSequentially('localh', { delay: 60 });
  await until('Ergänzung', async () => (await address.inputValue()).startsWith(`localhost:${site.address().port}`));
  await address.press('Enter');
  await until('über die Adresszeile', async () => (await state()).url === `${base}/`);
  step('Adresszeile ergänzt aus dem Verlauf');

  await inTab("document.getElementById('auf').click()");
  await until('Fenster als Tab', async () => (await state()).tabs.some((t) => t.title === 'Kind mit Öffner'));
  assert.equal((await state()).tabs.length, 2);
  await shot('03-zwei-tabs');
  await action('close', { id: (await state()).active });
  await until('wieder ein Tab', async () => (await state()).tabs.length === 1);
  step('window.open wird ein Tab, mit Verbindung zur öffnenden Seite');

  await inTab("document.getElementById('laden').click()");
  const download = await until('Download', async () => (await state()).downloads.find((d) => d.state === 'completed'));
  assert.equal(readFileSync(download.path, 'utf8'), 'Milch, Brot');
  step('Datei heruntergeladen');
  await shot('04-download');

  /* ---------- Andere Ansicht und zurück ---------- */
  await ui.getByRole('button', { name: 'Gehirn' }).click();
  await until('Seite ausgeblendet', async () => !(await pageVisible()));
  await ui.getByRole('button', { name: 'Quellen' }).click();
  await until('Seite wieder da', pageVisible);
  assert.equal((await state()).tabs.length, 1);
  await shot('05-zurueck-im-browser');
  step('Ansicht gewechselt und zurück: die Seite liegt nur im Browser, der Tab bleibt');

  /* ---------- Ein Profil: Eddie sieht jeden Tab ---------- */
  await inTab("document.title = 'Mein Tab'; history.replaceState(null, '', '/bleibt-hier')");
  await until('umbenannt', async () => (await state()).url.endsWith('/bleibt-hier'));
  await until('Eddie sieht den Tab', async () => /bleibt-hier/.test(await eddie('browser.tabs')));
  step('Eddie sieht den Tab des Menschen ohne Freigabe');

  /* ---------- Eddie in seinem eigenen Tab (nicht sichtbar, auf der Werkbank) ---------- */
  let page = await eddie('browser.open', { url: base });
  assert.match(page, /Willkommen/);
  const ref = (text) => Number(new RegExp(`\\[(\\d+)\\] [a-z()]+ "${text}"`).exec(page)?.[1]);
  page = await eddie('browser.click', { ref: ref('weiter') });
  assert.match(page, /Zweite Seite/);
  const picture = await eddie('browser.screenshot');
  writeFileSync(join(out, '05-eddie-foto.jpg'), Buffer.from(picture.data, 'base64'));
  assert.ok(picture.data.length > 2000, 'Foto ist leer');
  page = await eddie('browser.back');
  page = await eddie('browser.click', { ref: ref('fragen') });
  assert.match(page, /Meldung der Seite: Sicher\?/);
  assert.equal((await state()).url.endsWith('/bleibt-hier'), true, 'Eddie hat dem Menschen den Tab weggenommen');
  step('Eddie öffnet, klickt, fotografiert in seinem Tab, ohne dem Menschen dazwischenzugehen');

  // ein Profil: wo der Mensch angemeldet ist, ist es auch Eddie
  await inTab("document.cookie = 'konto=mensch; path=/; max-age=600'");
  assert.match(await eddie('browser.open', { url: `${base}/wer` }), /Angemeldet als Mensch/);
  step('Eddie hat dieselben Anmeldungen');

  /* ---------- Bankseiten sieht er nie ---------- */
  const bank = base.replace('//localhost', '//sparkasse.localhost');
  await action('activate', { id: (await state()).tabs[0].id });
  await action('navigate', { input: `${bank}/kontostand` });
  await until('Bankseite', async () => (await state()).url.endsWith('/kontostand') && !(await state()).loading);
  await until('unsichtbar für Eddie', async () => !/kontostand/.test(await eddie('browser.tabs')));
  const viewed = await eddie('browser.view', { viewer: { id: 'handy', width: 400, height: 800, mobile: true } });
  assert.ok(viewed.tabs.every((t) => !/kontostand|sparkasse/i.test(`${t.title} ${t.url}`)), 'Das Handy sieht die Bankseite');
  await shot('06-bankseite');
  await action('navigate', { input: base });
  await until('wieder da', async () => (await state()).url === `${base}/`);
  step('Bank- und Bezahlseiten sieht Eddie nie, auch nicht am Handy');

  /* ---------- Passwörter ---------- */
  await action('navigate', { input: `${base}/login` });
  await until('Anmeldeseite', async () => (await state()).tabs[0].title === 'Testportal');
  await app.evaluate(({ app: electronApp }) => (electronApp.focus({ steal: true }), globalThis.harness.host.window.focus()));
  await sleep(500);
  const focused = await app.evaluate(() => globalThis.harness.host.window.isFocused());
  assert.ok(focused, 'Das Testfenster bekam den Fokus nicht (andere Fenster davor?)');
  await type('#u', 'testkonto');
  await type('#p', PASSWORD);
  await press('Enter');
  await until('Frage zum Speichern', async () => (await state()).offer);
  await ui.getByText('Passwort speichern?').waitFor();
  await shot('07-speichern');
  await ui.getByRole('button', { name: 'Speichern' }).click();
  await ui.getByText('Passwort speichern?').waitFor({ state: 'detached' });
  step('Selbst angemeldet, Speichern angeboten und angenommen');

  await action('navigate', { input: `${base}/login` });
  await until('Zugang angeboten', async () => (await state()).logins.length === 1 && !(await state()).loading);
  await ui.locator('.web-fill').waitFor();
  await shot('08-anmelden-als');
  await ui.locator('.web-fill').click();
  await until('ausgefüllt', async () => (await inTab("document.getElementById('p').value")) === PASSWORD);
  assert.equal(await inTab("document.getElementById('u').value"), 'testkonto');
  assert.equal(await inTab("getComputedStyle(document.getElementById('p')).webkitTextSecurity"), 'disc');
  await shot('09-ausgefuellt');
  // Eddie sieht den Tab mit: das eingesetzte Passwort bleibt für ihn geheim
  const index = async (title) => Number(new RegExp(`^(\\d+)[^\\n]*${title}`, 'm').exec(await eddie('browser.tabs'))?.[1]);
  assert.match(await eddie('browser.tab', { tab: await index('Testportal') }), /ausgefüllt, geheim/);
  step('Zugang selbst eingesetzt, Eddie sieht den Tab, aber nicht das Passwort');

  // selbst getippt und mit „Passwort anzeigen“ aufgedeckt, noch nicht abgeschickt: auch das bleibt verdeckt
  await action('navigate', { input: `${base}/login?getippt` });
  await until('leeres Formular', async () => (await state()).url.endsWith('?getippt') && !(await state()).loading);
  await app.evaluate(({ app: electronApp }) => (electronApp.focus({ steal: true }), globalThis.harness.host.window.focus()));
  await sleep(500);
  await type('#p', 'noch-geheimer-42');
  await inTab("document.getElementById('p').type = 'text'");
  assert.doesNotMatch(await eddie('browser.snapshot'), /noch-geheimer-42/);
  assert.equal(await inTab("getComputedStyle(document.getElementById('p')).webkitTextSecurity"), 'disc');
  await inTab("document.getElementById('p').value = ''");
  // weg von der Anmeldeseite: die nächsten Schritte suchen Eddies Tab an seiner Adresse
  await action('navigate', { input: base });
  await until('wieder die Startseite', async () => (await state()).url === `${base}/` && !(await state()).loading);
  step('Auch ein aufgedecktes, selbst getipptes Passwort liest Eddie nicht');

  await ui.getByRole('button', { name: 'Gespeicherte Zugänge' }).click();
  await ui.locator('.login', { hasText: 'testkonto' }).waitFor();
  assert.ok(!(await ui.content()).includes(PASSWORD));
  await shot('10-zugaenge');
  await ui.getByRole('button', { name: 'Gespeicherte Zugänge' }).click();

  // Eddie setzt ihn selbst ein, in seinem eigenen Tab, ohne ihn je zu sehen
  page = await eddie('browser.open', { url: `${base}/login` });
  const entry = (await eddie('vault.list'))[0].id;
  const field = (kind) => Number(new RegExp(`\\[(\\d+)\\] input\\(${kind}\\)`).exec(page)?.[1]);
  await eddie('browser.fill', { ref: field('text'), entry, field: 'username' });
  await eddie('browser.fill', { ref: field('password'), entry, field: 'password' });
  page = await eddie('browser.snapshot');
  assert.match(page, /ausgefüllt, geheim/);
  const secret = await eddie('browser.screenshot');
  writeFileSync(join(out, '11-eddie-ausgefuellt.jpg'), Buffer.from(secret.data, 'base64'));
  page = await eddie('browser.press', { key: 'Enter' });
  assert.match(page, /Angemeldet/);
  await eddie('browser.view', { viewer: { id: 'handy', width: 400, height: 800, mobile: true, claim: true } });
  step('Eddie hat sich selbst angemeldet');

  // das Handy schaut zu und tippt mit: Bild in seiner Größe, und ein Antippen trifft
  const viewer = { id: 'handy', width: 400, height: 800, mobile: true, claim: true };
  await eddie('browser.newTab');
  await eddie('browser.go', { url: `${base}/?handy` });
  const picture1 = await until('Bild fürs Handy', async () => {
    const view = await eddie('browser.view', { viewer });
    return view.data && view.url.endsWith('?handy') && view.width === 400 && view;
  });
  writeFileSync(join(out, '11b-handy.jpg'), Buffer.from(picture1.data, 'base64'));
  const [x, y] = await inTab("(() => { const r = document.getElementById('weiter').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()", '?handy');
  await eddie('browser.pointer', { x, y, type: 'click' });
  await until('Antippen am Handy', async () => (await eddie('browser.view', { viewer })).url.endsWith('/zweite'));
  step('Handy sieht das Bild in seiner Größe und klickt den Link');

  // eine Seite, die das Feld „anzeigt“, bekommt nur Punkte zu sehen
  await eddie('browser.open', { url: `${base}/login` });
  page = await eddie('browser.snapshot');
  await eddie('browser.fill', { ref: field('password'), entry, field: 'password' });
  await inTab("document.getElementById('p').type = 'text'", '/login');
  assert.equal(await inTab("getComputedStyle(document.getElementById('p')).webkitTextSecurity", '/login'), 'disc');
  await inTab("document.body.append(document.getElementById('p').value)", '/login');
  await assert.rejects(eddie('browser.screenshot'), /Geheimnis/);
  assert.match(await eddie('browser.snapshot'), /••••••/);
  step('Aufgedeckte Passwörter bleiben Punkte, als Text werden sie geschwärzt');

  assert.ok(seen.every((text) => !text.includes(PASSWORD)), 'Das Passwort ging an Eddie oder das Handy');
  assert.ok(!(await app.evaluate(() => globalThis.harness.log.join(''))).includes(PASSWORD), 'Das Passwort steht im Protokoll');
  step('Das Passwort kam nirgends bei Eddie an');

  /* ---------- Fenster zu und wieder auf ---------- */
  await action('activate', { id: (await state()).tabs[0].id });
  const urls = (await state()).tabs.filter((t) => !t.eddie).map((t) => t.url);
  await app.evaluate(() => globalThis.harness.host.window.close());
  await until('Fenster zu', () => app.evaluate(() => !globalThis.harness.host.window));
  const hidden = await eddie('browser.open', { url: `${base}/zweite` });
  assert.match(hidden, /Zweite Seite/, 'Eddie arbeitet bei geschlossenem Fenster weiter');
  const hiddenShot = await eddie('browser.screenshot');
  assert.ok(hiddenShot.data.length > 2000);
  await app.evaluate(() => globalThis.harness.host.show());
  await until('Tabs wieder da', async () => {
    const tabs = (await state()).tabs;
    return urls.every((url) => tabs.some((t) => t.url === url)) && !(await state()).loading;
  });
  await shot('12-wieder-offen');
  step('Fenster zu: Eddie arbeitet weiter; wieder auf: die Tabs sind da');

  /* ---------- App neu gestartet ---------- */
  await action('activate', { id: (await state()).tabs.find((t) => !t.eddie).id });
  await action('navigate', { input: `${base}/zweite?gemerkt` });
  await until('Adresse gemerkt', async () => (await state()).url.endsWith('?gemerkt') && !(await state()).loading);
  await app.evaluate(({ app: electronApp }) => {
    globalThis.harness.host.dispose();
    globalThis.harness.keeper.stdin.end();
    setTimeout(() => electronApp.exit(0), 1500);
  });
  await app.close().catch(() => {});
  env.EDDIE_KEEPER_SOCKET = process.platform === 'win32' ? `\\\\.\\pipe\\eddie-web-${randomUUID()}` : join(root, 'keeper2.sock');
  app = await electron.launch({ executablePath: require('electron'), args: [harness], env });
  await until('Prüfstand wieder bereit', () => app.evaluate(() => !!globalThis.harness));
  await until('gemerkter Tab für Eddie', async () => /gemerkt/.test(await eddie('browser.tabs')), 40_000);
  assert.equal(await app.evaluate(() => !!globalThis.harness.host.window), false, 'ohne dass ein Fenster aufgeht');
  step('Nach dem Neustart sieht Eddie die gespeicherten Tabs, ohne dass jemand den Browser öffnet');

  assert.deepEqual(errors, []);
  console.log('OK');
} catch (error) {
  await shot('fehler').catch(() => {});
  console.error(await app.evaluate(() => globalThis.harness?.log.join('')).catch(() => ''));
  console.error(errors.join('\n'));
  throw error;
} finally {
  await app.evaluate(({ app: electronApp }) => {
    globalThis.harness?.host.dispose();
    globalThis.harness?.keeper.stdin.end();
    setTimeout(() => electronApp.exit(0), 1500);
  }).catch(() => {});
  await app.close().catch(() => {});
  site.closeAllConnections();
  site.close();
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  } catch {
    console.log(`Testordner blieb liegen: ${root}`);
  }
}
