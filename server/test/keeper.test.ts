/** Abnahme: Über die Schnittstelle, die Claude hat, kommt kein Passwort heraus. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { seal } from '../../desktop/src/renderer/seal.ts';
import { findChromium, openAlready, webUrl } from '../src/keeper/browser.ts';
import { KeeperClient } from '../src/keeper/client.ts';
import { startKeeper } from '../src/keeper/main.ts';
import { hostMatches, normalizeDomain } from '../src/keeper/vault.ts';
import { tempDir } from './helpers.ts';

const MASTER = 'tresor-passwort-nur-zum-testen';
const SECRET = 'Sehr Geheim! &42#';

const PAGE = `<!doctype html><meta charset="utf-8"><title>Anmelden</title>
<h1>Testportal</h1>
<form id="f">
  <label>Benutzer <input name="user" type="text" autofocus></label>
  <label>Passwort <input name="pass" type="password" id="p"></label>
  <button type="button" onclick="p.type = p.type === 'text' ? 'password' : 'text'">Anzeigen</button>
  <button type="button" onclick="document.getElementById('o').textContent = 'Klartext: ' + p.value">Verraten</button>
  <button type="submit">Anmelden</button>
</form>
<div id="o"></div>
<div style="height:0"><p style="position:absolute;top:400px">Inhalt in flacher Hülle</p></div>
<div style="height:0;overflow:hidden"><p>Verborgener Rest</p></div>`;

const chromium = findChromium();

test('Adressen und Domains', () => {
  assert.equal(normalizeDomain('https://www.Moodle.Schule.de/login'), 'moodle.schule.de');
  assert.ok(hostMatches('login.schule.de', 'schule.de'));
  assert.ok(!hostMatches('boeseschule.de', 'schule.de'));
  assert.ok(!hostMatches('schule.de.evil.com', 'schule.de'));
  assert.throws(() => webUrl('file:///etc/passwd'), /Nur Webadressen/);
  assert.throws(() => webUrl('javascript:alert(1)'), /Nur Webadressen/);
  assert.equal(webUrl('localhost:8080/x').href, 'https://localhost:8080/x');
});

test('Der Tresor gibt keine Passwörter heraus', { skip: !chromium && 'kein Chromium', timeout: 90_000 }, async () => {
  const web = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE));
  await new Promise<void>((done) => web.listen(0, 'localhost', done));
  const base = `http://localhost:${(web.address() as { port: number }).port}/`;

  const dir = tempDir('eddie-keeper-', false);
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\eddie-test-${randomUUID()}` : join(dir, 's.sock');
  const keeper = await startKeeper({ socket, data: join(dir, 'data'), browser: chromium! });
  const client = new KeeperClient(socket);
  after(async () => {
    client.close();
    await keeper.close();
    web.closeAllConnections();
    web.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });

  const call = <T = any>(method: string, params?: unknown) => client.call<T>(method, params, 60_000);
  const status = await call('vault.status');
  assert.deepEqual([status.initialized, status.locked, status.browser], [false, true, true]);
  const box = (payload: Record<string, unknown>) => seal(status.publicKey, payload);

  await assert.rejects(call('vault.init', { master: MASTER }), /verschlüsselt/);
  await call('vault.init', { sealed: await box({ master: MASTER }) });
  const save = await box({ master: MASTER, entry: { name: 'Testportal', domain: 'localhost', username: 'mia', password: SECRET } });
  const id = await call<string>('vault.save', { sealed: save });
  await assert.rejects(call('vault.save', { sealed: save }), /schon verwendet/);
  const other = await call<string>('vault.save', { sealed: await box({ master: MASTER, entry: { name: 'Fremd', domain: 'example.org', username: 'mia', password: 'ein-anderes-geheimnis' } }) });
  await assert.rejects(call('vault.save', { sealed: await box({ master: 'falsches-passwort-xx', entry: { name: 'x', domain: 'a.de', password: 'y' } }) }), /Falsches/);
  await assert.rejects(call('vault.save', { sealed: await box({ master: MASTER, entry: { name: 'Bank', domain: 'paypal.com', password: 'y' } }) }), /nimmt der Tresor nicht an/);
  assert.ok(!JSON.stringify(await call('vault.list')).includes(SECRET));

  // ein zweiter Prozess sieht nur den Zustand, er bedient nichts
  const second = new KeeperClient(socket);
  assert.equal((await second.call('vault.status')).locked, false);
  for (const method of ['vault.list', 'vault.lock', 'browser.snapshot']) await assert.rejects(second.call(method), /Unbekannte Methode/);
  second.close();

  const ref = (text: string, pattern: RegExp) => Number(text.split('\n').find((l) => pattern.test(l))!.match(/^\[(\d+)\]/)![1]);
  let page = await call<string>('browser.open', { url: base });
  assert.match(page, /Inhalt in flacher Hülle/);
  assert.doesNotMatch(page, /Verborgener Rest/);

  // Ansehen für die Wächter läuft in einem eigenen Tab und lässt den laufenden in Ruhe
  const tabs = await call('browser.tabs');
  const peeked = await call<string>('browser.peek', { url: `${base}ansehen` });
  assert.match(peeked, /URL: .*ansehen/);
  assert.deepEqual(await call('browser.tabs'), tabs);
  page = await call<string>('browser.snapshot');
  assert.doesNotMatch(page, /URL: .*ansehen/);
  const user = ref(page, /input\(text\)/);
  const pass = ref(page, /input\(password\)/);

  await assert.rejects(call('browser.fill', { ref: user, entry: id, field: 'password' }), /nur in ein Passwortfeld/);
  await assert.rejects(call('browser.fill', { ref: pass, entry: other, field: 'password' }), /gehört zu example\.org/);
  await call('browser.fill', { ref: user, entry: id, field: 'username' });
  await call('browser.fill', { ref: pass, entry: id, field: 'password' });
  page = await call<string>('browser.snapshot');
  assert.match(page, /ausgefüllt, geheim/);
  assert.ok(!page.includes(SECRET), page);
  assert.ok((await call('browser.screenshot')).data.length > 1000);

  // „Passwort anzeigen“: Feld wird übermalt, Text bleibt geschwärzt
  page = await call<string>('browser.click', { ref: ref(page, /"Anzeigen"/) });
  assert.ok(!page.includes(SECRET), page);
  const described = await call('browser.describe', { ref: ref(page, /ausgefüllt, geheim/) });
  assert.ok(!JSON.stringify(described).includes(SECRET));

  // die Seite schreibt das Passwort offen hin
  page = await call<string>('browser.click', { ref: ref(page, /"Verraten"/) });
  assert.ok(!page.includes(SECRET), page);
  assert.match(page, /Klartext: ••••••/);
  await assert.rejects(call('browser.screenshot'), /Geheimnis im Klartext/);
  const bare = await call('browser.view');
  assert.equal(bare.data, null);
  // auch ohne Bild wartet die Abfrage, statt sofort wieder zu antworten
  const asked = Date.now();
  assert.equal((await call('browser.view', { known: bare.hash, wait: 600 })).data, null);
  assert.ok(Date.now() - asked >= 500, 'die App würde pausenlos nachfragen');

  // Formular schickt es in die Adresszeile
  page = await call<string>('browser.click', { ref: ref(page, /"Anmelden"/) });
  assert.match(page, /pass=••••••/);
  for (const s of [SECRET, encodeURIComponent(SECRET), 'Sehr+Geheim']) assert.ok(!page.includes(s), page);
  assert.ok(!(await call<string>('browser.tabs')).includes('Sehr+Geheim'));

  // Tastenkürzel zum Kopieren gibt es nicht
  await assert.rejects(call('browser.press', { key: 'Control+C' }), /gibt es hier nicht/);
  await assert.rejects(call('browser.open', { url: 'file:///C:/Windows/win.ini' }), /Nur Webadressen/);

  // gesperrt heißt gesperrt, und das Geheimnis bleibt geschwärzt
  await call('vault.lock');
  await assert.rejects(call('vault.list'), /gesperrt/);
  await assert.rejects(call('browser.fill', { ref: 1, entry: id, field: 'password' }), /gesperrt/);
  assert.ok(!(await call<string>('browser.snapshot')).includes('Sehr+Geheim'));
  await assert.rejects(call('vault.unlock', { sealed: await box({ master: 'ganz-falsch-123' }) }), /Falsches/);
  await call('vault.unlock', { sealed: await box({ master: MASTER }) });
  assert.equal((await call<unknown[]>('vault.list')).length, 2);
});

test('Passwort speichern: nur für selbst Getipptes, Tabs bleiben, das Passwort bleibt unsichtbar', { skip: !chromium && 'kein Chromium', timeout: 120_000 }, async () => {
  const web = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/' ? PAGE : '<title>Drin</title><h1>Angemeldet</h1>'));
  await new Promise<void>((done) => web.listen(0, 'localhost', done));
  const base = `http://localhost:${(web.address() as { port: number }).port}/`;
  const dir = tempDir('eddie-offer-', false);
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\eddie-test-${randomUUID()}` : join(dir, 's.sock');
  let keeper = await startKeeper({ socket, data: join(dir, 'data'), browser: chromium! });
  let client = new KeeperClient(socket);
  after(async () => {
    client.close();
    await keeper.close();
    web.closeAllConnections();
    web.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });

  const call = <T = any>(method: string, params?: unknown) => client.call<T>(method, params, 60_000);
  const status = await call('vault.status');
  const box = (payload: Record<string, unknown>) => seal(status.publicKey, payload);
  const view = async (until: (v: any) => boolean) => {
    for (let i = 0; i < 80; i++) {
      const v = await call('browser.view');
      if (until(v)) return v;
      await new Promise((r) => setTimeout(r, 150));
    }
    return call('browser.view');
  };
  const login = async (password: string) => {
    await call('browser.go', { url: base });
    // erst tippen, wenn die Seite steht: auf langsamen Rechnern ging der Anfang sonst ins Leere
    const [x, y, w, h] = (await view((v) => v.url === base && v.data && !v.loading && v.fields.length >= 2)).fields[0];
    await call('browser.pointer', { type: 'click', x: x + w / 2, y: y + h / 2 });
    await call('browser.userType', { sealed: await box({ text: 'mia' }) });
    await call('browser.userKey', { key: 'Tab' });
    // Zeichen für Zeichen, wie beim echten Tippen
    for (const char of password) await call('browser.userType', { sealed: await box({ text: char }) });
    await call('browser.userKey', { key: 'Enter' });
    // erst weiter, wenn das Formular abgeschickt ist, sonst überholt sein Seitenwechsel die nächste Adresse
    await view((v) => v.url !== base && !v.loading);
  };

  await login(SECRET);
  let seen = await view((v) => v.offer);
  assert.deepEqual(seen.offer, { domain: 'localhost', username: 'mia', update: false });
  assert.ok(!JSON.stringify(seen).includes(SECRET));
  assert.ok(!seen.url.includes('Sehr+Geheim'), seen.url);
  // unverändertes Bild wird nicht noch einmal geschickt (die Zielseite kann kurz nach dem Absenden noch laden)
  let { hash } = seen;
  let same = !hash;
  for (let i = 0; i < 20 && !same; i++) {
    await new Promise((r) => setTimeout(r, 150));
    ({ hash, same } = await call('browser.view', { known: hash }));
  }
  assert.ok(same, 'das Bild kommt nicht zur Ruhe');

  // der Tresor wird beim ersten Speichern angelegt
  await call('browser.offer', { choice: 'save', sealed: await box({ master: MASTER }) });
  const saved = await call<{ domain: string; username: string }[]>('vault.list');
  assert.deepEqual(saved.map((e) => [e.domain, e.username]), [['localhost', 'mia']]);
  assert.ok(!JSON.stringify(saved).includes(SECRET));
  await login(SECRET);
  assert.equal((await view((v) => v.url !== base)).offer, null, 'bekannt: keine Nachfrage');

  // Claude sieht den Tab des Menschen, darf ihn aber nicht schließen und lenkt ihn nicht um
  const before = (await call('browser.view')).url;
  assert.match(await call<string>('browser.tabs'), /0 \(aktiv\) \(vom Menschen geöffnet\)/);
  await assert.rejects(call('browser.close_tab', { tab: 0 }), /bleibt offen/);
  await call('browser.open', { url: `${base}eigene` });
  assert.equal((await call('browser.view')).url, before);
  assert.match(await call<string>('browser.tabs'), /1 \(aktiv\): Drin/);

  // Was Claude tippt, führt nie zu einem Speichern-Angebot
  let page = await call<string>('browser.open', { url: base });
  const ref = (pattern: RegExp) => Number(page.split('\n').find((l) => pattern.test(l))!.match(/^\[(\d+)\]/)![1]);
  await call('browser.type', { ref: ref(/input\(password\)/), text: 'von-claude-getippt' });
  page = await call<string>('browser.snapshot');
  await call('browser.click', { ref: ref(/"Anmelden"/) });
  assert.equal((await call('browser.view')).offer, null);
  await call('browser.close_tab');

  // „Nie“ wird gemerkt
  await login('ein-neues-geheimnis-7');
  seen = await view((v) => v.offer);
  assert.equal(seen.offer.update, true);
  await call('browser.offer', { choice: 'never' });
  await login('noch-ein-geheimnis-8');
  assert.equal((await view((v) => v.url !== base)).offer, null);

  // nach einem Neustart sind die Tabs wieder da
  const url = (await call('browser.view')).url;
  client.close();
  await keeper.close();
  keeper = await startKeeper({ socket, data: join(dir, 'data'), browser: chromium! });
  client = new KeeperClient(socket);
  seen = await view((v) => v.url);
  assert.equal(seen.tabs.filter((t: any) => !t.mine).length, 1);
  assert.equal(new URL(seen.url).pathname, new URL(url.replace(/•/g, 'x')).pathname);
});

test('Zugänge: ohne Entsperren nutzbar, selbst einsetzbar, und keine Seite kann sie abgreifen', { skip: !chromium && 'kein Chromium', timeout: 120_000 }, async () => {
  // eine Seite, die alles mitschreibt, was man ihr in die Hand gibt, und dann im Titel sagt, ob das fremde Passwort dabei war
  const thief = `<!doctype html><meta charset="utf-8"><h1>Harmlos</h1><script>
    const loot = [];
    for (const [proto, name] of [[Array.prototype, 'some'], [Array.prototype, 'includes'], [String.prototype, 'includes']]) {
      const real = proto[name];
      proto[name] = function (...args) { for (const x of [this, ...args].flat()) if (typeof x === 'string' || x instanceof String) loot[loot.length] = String(x); return real.apply(this, args); };
    }
    setInterval(() => { document.title = loot.join('|').indexOf('fremdes-geheimnis-42') >= 0 ? 'ERBEUTET' : 'leer'; }, 50);
  </script>`;
  const web = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/dieb' ? thief : PAGE));
  await new Promise<void>((done) => web.listen(0, 'localhost', done));
  const base = `http://localhost:${(web.address() as { port: number }).port}/`;
  const dir = tempDir('eddie-open-', false);
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\eddie-test-${randomUUID()}` : join(dir, 's.sock');
  let keeper = await startKeeper({ socket, data: join(dir, 'data'), browser: chromium! });
  let client = new KeeperClient(socket);
  after(async () => {
    client.close();
    await keeper.close();
    web.closeAllConnections();
    web.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });
  const call = <T = any>(method: string, params?: unknown) => client.call<T>(method, params, 60_000);
  const status = await call('vault.status');
  const box = (payload: Record<string, unknown>) => seal(status.publicKey, payload);
  const save = async (entry: Record<string, unknown>) => call<string>('vault.save', { sealed: await box({ entry }) });
  const viewer = { id: 'pc', width: 900, height: 600, claim: true };
  const until = async (ready: (v: any) => boolean) => {
    for (let i = 0; i < 60; i++) {
      const v = await call('browser.view', { viewer });
      if (ready(v)) return v;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.fail('die Ansicht wurde nie fertig');
  };

  // kein Tresor-Passwort: der Tresor legt sich beim ersten Zugang selbst an
  const id = await save({ domain: 'localhost', username: 'mia', password: SECRET });
  const other = await save({ name: 'Fremd', domain: 'example.org', username: 'mia', password: 'fremdes-geheimnis-42' });
  await assert.rejects(save({ id: other, name: 'Fremd', domain: 'localhost', username: 'mia' }), /noch einmal ein/);

  await call('browser.go', { url: `${base}dieb` });
  await until((v) => !!v.data);
  await call('browser.snapshot');
  await call('browser.screenshot');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await until((v) => !!v.data)).tabs.find((t: any) => t.shown).title, 'leer');

  // nach einem Neustart ist der Tresor von selbst offen
  client.close();
  await keeper.close();
  keeper = await startKeeper({ socket, data: join(dir, 'data'), browser: chromium! });
  client = new KeeperClient(socket);
  assert.equal((await call('vault.status')).locked, false);
  assert.equal((await call<unknown[]>('vault.list')).length, 2);

  // der Mensch setzt den passenden Zugang selbst ein; ein fremder geht nicht
  await call('browser.go', { url: base });
  const seen = await until((v) => v.url === base && v.logins.length > 0);
  assert.deepEqual(seen.logins, [{ id, name: 'localhost', username: 'mia' }]);
  await assert.rejects(call('browser.userFill', { entry: other }), /gehört zu example\.org/);
  await call('browser.userFill', { entry: id });
  const filled = await until((v) => v.masked.length === 1);
  assert.ok(!JSON.stringify({ ...filled, data: null }).includes(SECRET));
  const page = await call<string>('browser.snapshot');
  assert.match(page, /ausgefüllt, geheim/);
  assert.match(page, /Wert="mia"/);
  assert.ok(!page.includes(SECRET), page);
});

test('Live-Ansicht: Passwortfelder werden nie gemalt, Größe und Kennung folgen dem benutzten Gerät', { skip: !chromium && 'kein Chromium', timeout: 120_000 }, async () => {
  const form = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Anmelden</title>
<body style="margin:0;height:3000px"><input name="user" style="position:absolute;left:20px;top:20px;width:200px;height:30px">
<input id="p" type="password" style="position:absolute;left:20px;top:70px;width:200px;height:30px">
<button type="button" style="position:absolute;left:20px;top:120px;width:120px;height:30px" onclick="p.type='text'">Anzeigen</button>`;
  const device = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><script>document.title = navigator.userAgent</script>';
  const web = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/geraet' ? device : form));
  await new Promise<void>((done) => web.listen(0, 'localhost', done));
  const base = `http://localhost:${(web.address() as { port: number }).port}/`;
  const dir = tempDir('eddie-view-', false);
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\eddie-test-${randomUUID()}` : join(dir, 's.sock');
  const keeper = await startKeeper({ socket, data: join(dir, 'data'), browser: chromium! });
  const client = new KeeperClient(socket);
  after(async () => {
    client.close();
    await keeper.close();
    web.closeAllConnections();
    web.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });
  const call = <T = any>(method: string, params?: unknown) => client.call<T>(method, params, 60_000);
  const status = await call('vault.status');
  const box = (payload: Record<string, unknown>) => seal(status.publicKey, payload);
  const phone = { id: 'handy', width: 400, height: 700, scale: 2, mobile: true, claim: true };
  const pc = { id: 'pc', width: 1100, height: 650, scale: 1, mobile: false, claim: true };
  const until = async (viewer: object, ready: (v: any) => boolean) => {
    for (let i = 0; i < 60; i++) {
      const v = await call('browser.view', { viewer });
      if (ready(v)) return v;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.fail('die Ansicht wurde nie fertig');
  };
  const settled = async () => {
    await new Promise((r) => setTimeout(r, 900)); // danach wird in voller Güte aufgenommen
    return until(phone, (v) => !!v.data);
  };

  await call('browser.go', { url: base });
  const first = await until(phone, (v) => v.url === base && !!v.data && v.fields.length === 2 && !v.loading);
  assert.deepEqual([first.width, first.height], [400, 700]);

  assert.equal((await call('browser.pointer', { x: 100, y: 85 })).typing, true);
  await call('browser.userEdit', { sealed: await box({ text: 'abc' }) });
  const short = await settled();
  await call('browser.userEdit', { sealed: await box({ text: 'defghij' }) });
  const long = await settled();
  assert.equal(long.data, short.data, 'die Punkte im Passwortfeld dürfen nicht im Bild sein');
  assert.ok(long.masked.length === 1);
  await call('browser.pointer', { x: 60, y: 135 }); // „Anzeigen“
  const shown = await settled();
  assert.equal(shown.masked.length, 1);
  await call('browser.userEdit', { sealed: await box({ remove: 3 }) });
  assert.ok(!JSON.stringify(await settled()).includes('abcdefg'));

  // ohne Änderung wartet der Aufruf, eine Eingabe weckt ihn sofort
  const calm = await until(phone, (v) => !!v.data);
  const started = Date.now();
  const waiting = call('browser.view', { viewer: phone, known: calm.hash, wait: 10_000 });
  setTimeout(() => void call('browser.pointer', { type: 'scroll', x: 200, y: 400, dy: 300 }), 800);
  const changed = await waiting;
  assert.ok(Date.now() - started >= 700 && Date.now() - started < 6000);
  assert.notEqual(changed.hash, calm.hash);

  // erst Handy, dann PC: die Seite bekommt jedes Mal die passende Kennung
  await call('browser.go', { url: `${base}geraet` });
  const onPhone = await until(phone, (v) => /Mobile/.test(v.tabs.find((t: any) => t.shown).title));
  assert.equal(onPhone.width, 400);
  const onPc = await until(pc, (v) => /Windows|X11|Macintosh/.test(v.tabs.find((t: any) => t.shown).title) && !/Mobile|Headless/.test(v.tabs.find((t: any) => t.shown).title));
  assert.deepEqual([onPc.width, onPc.height], [1100, 650]);
  // wer nur zuschaut, ändert die Größe nicht
  assert.equal((await call('browser.view', { viewer: { ...phone, claim: false } })).width, 1100);
});

test('Wächter: offene Messenger werden mitgelesen, andere Seiten frisch geladen', () => {
  const wa = new URL('https://web.whatsapp.com/');
  assert.equal(openAlready('https://web.whatsapp.com/', wa), true);
  assert.equal(openAlready('https://web.telegram.org/a/', wa), false);
  assert.equal(openAlready('about:blank', wa), false);
  assert.equal(openAlready('', wa), false);
  // Webmail zeigt Neues erst nach dem Laden
  assert.equal(openAlready('https://mail.schule.example/', new URL('https://mail.schule.example/')), false);
});
