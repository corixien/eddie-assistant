/** Der Browser ohne Electron: was die Adresszeile versteht, und was die Brücke dem Wächter erlaubt. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CdpBridge, type BridgeTab, type Debugger } from '../src/main/web/bridge.ts';
import { complete, toUrl, urlFromArgs } from '../src/main/web/data.ts';

test('Adresszeile: Adressen öffnen, alles andere suchen', () => {
  assert.equal(toUrl('example.org'), 'https://example.org');
  assert.equal(toUrl('http://example.org/a?b=1'), 'http://example.org/a?b=1');
  assert.equal(toUrl('localhost:4517/health'), 'http://localhost:4517/health');
  assert.equal(toUrl('192.168.0.1'), 'http://192.168.0.1');
  assert.match(toUrl('wetter heute'), /^https:\/\/www\.google\.com\/search\?q=wetter%20heute$/);
  assert.match(toUrl('javascript:alert(1)'), /^https:\/\/www\.google\.com\/search/);
  assert.match(toUrl('hallo', 'duckduckgo'), /^https:\/\/duckduckgo\.com/);
});

test('Als Standardbrowser: nur eine Adresse oder Seitendatei aus den Aufrufargumenten', () => {
  assert.equal(urlFromArgs(['Eddie.exe', '--hidden']), null);
  assert.equal(urlFromArgs(['Eddie.exe', '--', 'https://example.org/x']), 'https://example.org/x');
  assert.match(urlFromArgs(['Eddie.exe', 'C:\\Ordner\\seite.html'])!, /^file:\/\/\/C:\/Ordner\/seite\.html$/);
  assert.equal(urlFromArgs(['Eddie.exe', 'C:\\Ordner\\programm.exe']), null);
});

test('Adresszeile ergänzt aus dem Verlauf, zuerst nur bis zur Domain', () => {
  const visits = [{ url: 'https://www.example.org/lange/seite', title: '', ts: 1, count: 3 }];
  assert.equal(complete('exa', visits), 'example.org');
  assert.equal(complete('example.org/l', visits), 'example.org/lange/seite');
  assert.equal(complete('andere', visits), null);
});

function fake(id: number) {
  const sent: string[] = [];
  const listeners = new Map<string, (...args: any[]) => void>();
  let attached = false;
  const tool: Debugger = {
    isAttached: () => attached,
    attach: () => void (attached = true),
    detach: () => void (attached = false),
    sendCommand: async (method) => {
      sent.push(method);
      return method === 'Target.getTargetInfo' ? { targetInfo: { targetId: `ziel-${id}`, url: 'about:blank', title: '' } } : {};
    },
    on: (event, listener) => listeners.set(event, listener),
    off: (event) => listeners.delete(event),
  };
  return { tab: { id, debugger: tool } satisfies BridgeTab, sent, emit: (method: string, params: object = {}) => listeners.get('message')?.(null, method, params), attached: () => attached };
}

function setup() {
  const out: any[] = [];
  const state = { inUse: false, created: 0, acted: 0 };
  const bridge = new CdpBridge<BridgeTab>(
    {
      create: async () => (state.created++, fake(99).tab),
      close: () => {},
      inUse: () => state.inUse,
      acting: () => void state.acted++,
      version: () => ({ product: 'Chrome/1', userAgent: 'UA' }),
    },
    (message) => out.push(message),
  );
  let id = 0;
  const ask = async (method: string, params: object = {}, sessionId?: string) => {
    const mine = ++id;
    await bridge.receive({ id: mine, method, params, sessionId });
    return out.find((m) => m.id === mine);
  };
  return { bridge, out, state, ask };
}

test('Brücke: der Wächter sieht nur freigegebene Tabs und darf nur, was eine Seite bedient', async () => {
  const { bridge, out, state, ask } = setup();
  const mine = fake(1);
  const secret = fake(2);
  await ask('Target.setAutoAttach', { autoAttach: true });
  assert.equal(out.filter((m) => m.method === 'Target.attachedToTarget').length, 0, 'ohne Freigabe kein Tab');

  await bridge.share(mine.tab);
  const session = out.find((m) => m.method === 'Target.attachedToTarget').params.sessionId;
  assert.equal(secret.attached(), false, 'ein privater Tab wird nicht angefasst');
  assert.ok((await ask('Runtime.evaluate', { expression: '1' }, session)).result);
  for (const method of ['Network.getAllCookies', 'Storage.getCookies', 'Network.setCookie', 'Target.createBrowserContext', 'Target.getTargets', 'Autofill.enable']) {
    assert.ok((await ask(method, {}, session)).error, method);
  }
  assert.ok((await ask('Target.getTargetInfo', { targetId: 'ziel-2' }, session)).error, 'kein Blick auf fremde Tabs');
  assert.ok((await ask('Page.navigate', { url: 'file:///C:/Windows/win.ini' }, session)).error, 'keine Dateien dieses PCs');
  assert.ok((await ask('Page.navigate', { url: 'https://example.org' }, session)).result);
  assert.ok((await ask('Target.attachToTarget', { targetId: 'ziel-2', flatten: true })).error, 'kein Zugriff auf private Tabs');
  assert.ok((await ask('Target.getTargets')).error);

  // bedient der Mensch den Tab gerade selbst, wird nichts verstellt und kein Dialog weggeklickt
  state.inUse = true;
  mine.sent.length = 0;
  await ask('Emulation.setDeviceMetricsOverride', { width: 400 }, session);
  assert.deepEqual(mine.sent, []);
  const before = out.length;
  mine.emit('Page.javascriptDialogOpening', { message: 'x' });
  assert.equal(out.length, before);
  state.inUse = false;
  await ask('Input.dispatchMouseEvent', { type: 'mousePressed' }, session);
  assert.equal(state.acted, 1);

  bridge.unshare(mine.tab);
  assert.equal(out.at(-1).method, 'Target.detachedFromTarget');
  assert.equal(mine.attached(), false);
  assert.ok((await ask('Runtime.evaluate', { expression: '1' }, session)).error, 'nach dem Zurücknehmen ist Schluss');
});
