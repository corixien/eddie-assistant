/**
 * Wächterprozess: hält Tresor und Browser getrennt von Claude.
 * Auf dem Server läuft er als eigener Benutzer. Er gibt nie ein Passwort heraus.
 */
import { chmodSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { RpcPeer } from '../../../shared/rpc.ts';
import { Browser, findChromium } from './browser.ts';
import { appChannel, type AppChannel } from './native.ts';
import { lineSocket } from './client.ts';
import { Vault, type Sealed } from './vault.ts';

export function keeperMethods(vault: Vault, browser: Browser): Record<string, (p: any) => unknown> {
  const sealed = <T>(p: { sealed?: Sealed }) => {
    if (!p.sealed) throw new Error('Das geht nur verschlüsselt aus der App');
    return vault.open<T>(p.sealed);
  };
  const methods: Record<string, (p: any) => unknown> = {
    'vault.status': () => ({ initialized: vault.initialized, locked: vault.locked, publicKey: vault.publicKey, browser: browser.available }),
    'vault.init': (p) => (vault.init(sealed<{ master: string }>(p).master), true),
    'vault.unlock': (p) => (vault.unlock(sealed<{ master: string }>(p).master), true),
    'vault.lock': () => (vault.lock(), true),
    'vault.list': () => vault.list(),
    'vault.save': (p) => {
      const { master, entry } = sealed<{ master: string; entry: Parameters<Vault['save']>[1] }>(p);
      return vault.save(master, entry);
    },
    'vault.remove': (p) => {
      const { master, id } = sealed<{ master: string; id: string }>(p);
      vault.remove(master, id);
      return true;
    },
    'browser.open': (p) => browser.open(p.url, p.newTab === true),
    'browser.snapshot': () => browser.snapshot(),
    'browser.peek': (p) => browser.peek(p.url),
    'browser.describe': (p) => browser.describe(Number.isInteger(p.ref) ? p.ref : null),
    'browser.click': (p) => browser.click(p.ref),
    'browser.type': (p) => browser.type(p.ref, p.text, p.submit === true),
    'browser.press': (p) => browser.press(p.key),
    'browser.select': (p) => browser.select(p.ref, p.text),
    'browser.scroll': (p) => browser.scroll(p.direction),
    'browser.back': () => browser.back(),
    'browser.tabs': () => browser.tabs(),
    'browser.list': () => browser.tabList(),
    'browser.tab': (p) => browser.tab(Number(p.tab)),
    'browser.close_tab': (p) => browser.closeTab(Number.isInteger(p.tab) ? p.tab : undefined),
    'browser.fill': (p) => browser.fill(p.ref, p.entry, p.field),
    'browser.screenshot': () => browser.screenshot(),
    // ab hier die Bedienung durch den Menschen (nur die Apps, nie Claudes Werkzeug)
    'browser.view': (p) => browser.view(p.known, p.wait, p.viewer),
    'browser.pointer': (p) => browser.pointer(p),
    'browser.userType': (p) => browser.userType(String(sealed<{ text: string }>(p).text ?? '')),
    'browser.userEdit': (p) => browser.userEdit(sealed<{ remove?: number; text?: string; pasted?: boolean }>(p)),
    'browser.site': (p) => browser.site(p.desktop === true),
    'browser.userKey': (p) => browser.userKey(String(p.key)),
    'browser.userFill': (p) => browser.userFill(String(p.entry)),
    'browser.go': (p) => browser.go(p.url),
    'browser.nav': (p) => browser.nav(String(p.direction)),
    'browser.newTab': () => browser.newTab(),
    'browser.show': (p) => browser.show(Number(p.tab)),
    'browser.service': (p) => browser.service(String(p.url)),
    'browser.use': (p) => browser.use(String(p.url)),
    'browser.dismiss': (p) => browser.dismiss(Number(p.tab)),
    'browser.offer': (p) => {
      // beim ersten Mal wird der Tresor dabei angelegt oder entsperrt
      if (p.sealed && vault.locked) {
        const { master } = sealed<{ master: string }>(p);
        if (vault.initialized) vault.unlock(master);
        else vault.init(master);
      }
      return browser.answerOffer(String(p.choice));
    },
  };
  // Je Hand eine Reihe: was Claude tut und was die Wächter ansehen, hält die Bedienung durch den Menschen nicht auf.
  // Das Zuschauen wartet auf Änderungen und steht in keiner Reihe. Fehlermeldungen ohne Geheimnisse.
  const agent = new Set(['use', 'open', 'snapshot', 'describe', 'click', 'type', 'press', 'select', 'scroll', 'back', 'tabs', 'tab', 'close_tab', 'fill', 'screenshot'].map((n) => `browser.${n}`));
  const lanes: Record<string, Promise<unknown>> = {};
  const lane = (name: string) => (name === 'browser.view' ? null : name === 'browser.peek' ? 'watch' : agent.has(name) ? 'agent' : 'human');
  return Object.fromEntries(
    Object.entries(methods).map(([name, fn]) => [
      name,
      (params: unknown) => {
        const run = async () => {
          try {
            return await fn(params ?? {});
          } catch (error) {
            throw new Error(browser.redact((error as Error).message));
          }
        };
        const own = lane(name);
        if (!own) return run();
        const result = (lanes[own] ?? Promise.resolve()).then(run);
        lanes[own] = result.catch(() => {});
        return result;
      },
    ]),
  );
}

export async function startKeeper(options: { socket: string; data: string; browser?: string; headless?: boolean; app?: AppChannel | null }): Promise<{ close(): Promise<void>; server: Server }> {
  const vault = new Vault(options.data);
  const app = options.app ?? null;
  const browser = new Browser({ dir: options.data, vault, executable: findChromium(options.browser), headless: options.headless, native: app?.connect });
  // was nur die App darf, kommt über ihre eigene Leitung und steht nie am Anschluss für den Server
  app?.serve(browser, (error) => browser.redact(error.message));
  const methods = keeperMethods(vault, browser);
  let client: Socket | null = null;
  const open = new Set<Socket>();
  const server = createServer((socket) => {
    // Bedienen darf nur eine Verbindung: die des Servers. Jede weitere sieht nur den Zustand (für „eddie doctor“).
    const primary = !client || client.destroyed;
    if (primary) client = socket;
    open.add(socket);
    const peer = new RpcPeer((text) => socket.write(`${text}\n`));
    peer.handleAll(primary ? methods : { 'vault.status': methods['vault.status']! });
    lineSocket(socket, peer, () => {
      open.delete(socket);
      if (client === socket) client = null;
    });
  });
  const pipe = options.socket.startsWith('\\\\');
  if (!pipe) rmSync(options.socket, { force: true });
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(options.socket, () => done());
  });
  if (!pipe) chmodSync(options.socket, 0o660);
  return {
    server,
    async close() {
      for (const socket of open) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
      vault.lock();
      await browser.close();
    },
  };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { socket: { type: 'string' }, data: { type: 'string' }, browser: { type: 'string' }, headed: { type: 'boolean' } } });
  const socket = values.socket ?? process.env.EDDIE_KEEPER_SOCKET;
  if (!socket) throw new Error('--socket fehlt');
  // startet die PC-App den Wächter, bedient er ihre Tabs statt eines eigenen Browsers
  const app = process.env.EDDIE_NATIVE_BROWSER === '1' && process.send ? appChannel(process) : null;
  const keeper = await startKeeper({ socket, data: resolve(values.data ?? join(homedir(), '.eddie-keeper')), browser: values.browser, headless: !values.headed, app });
  const stop = () => void keeper.close().finally(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (process.env.EDDIE_PARENT_PIPE) {
    process.stdin.resume();
    process.stdin.on('end', stop);
    process.stdin.on('error', stop);
  }
  console.log('Keeper bereit');
}

if (process.argv[1] && /keeper[\\/]main\.ts$|keeper\.mjs$/.test(process.argv[1])) {
  main().catch((error) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
