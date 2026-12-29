/**
 * Die private Leitung zur PC-App, die den Wächter gestartet hat (Eltern-Kind-Kanal, kein Netzwerk). Darüber bedient
 * Playwright die Tabs der App, und die App meldet, was der Mensch dort tut. Ein Passwort geht darüber nur als
 * Eingabe in eine Seite, nie als Antwort.
 */
import { chromium, type BrowserContext, type ConnectOverCDPTransport } from 'playwright-core';
import type { Browser } from './browser.ts';

/** Der Teil von `process`, den die Leitung braucht. */
export interface Channel {
  send?(message: unknown): unknown;
  on(event: 'message', listener: (message: any) => void): unknown;
}

export interface AppChannel {
  connect(): Promise<BrowserContext>;
  serve(browser: Browser, describe: (error: Error) => string): void;
}

export function appChannel(channel: Channel): AppChannel {
  let transport: ConnectOverCDPTransport | null = null;
  return {
    async connect() {
      transport?.onclose?.();
      const next: ConnectOverCDPTransport = {
        send: (message) => void channel.send?.({ t: 'cdp', m: message }),
        close: () => {},
      };
      transport = next;
      // noDefaults: an den Tabs des Menschen wird nichts verstellt (Downloads, Farben, Schriften)
      const connected = await chromium.connectOverCDP(next, { noDefaults: true, timeout: 20_000 });
      const context = connected.contexts()[0];
      if (!context) throw new Error('Der Browser der App antwortet nicht');
      return context;
    },
    serve(browser, describe) {
      const methods: Record<string, (p: any) => unknown> = {
        'browser.host.logins': (p) => browser.logins(String(p.url)),
        'browser.host.offer': (p) => browser.notice(String(p.url), String(p.username ?? ''), String(p.password ?? '')),
        'browser.host.lend': (p) => browser.lend(String(p.target), p.on === true),
        'browser.host.fill': (p) => browser.userFill(String(p.entry), String(p.target)),
        'browser.host.release': () => browser.release(),
      };
      channel.on('message', (message: any) => {
        if (message?.t === 'cdp') return void transport?.onmessage?.(message.m);
        if (message?.t !== 'call') return;
        const answer = (rest: object) => channel.send?.({ t: 'result', id: message.id, ...rest });
        const run = methods[String(message.method)];
        if (!run) return void answer({ error: 'Unbekannt' });
        void Promise.resolve()
          .then(() => run(message.params ?? {}))
          .then(
            (result) => answer({ result }),
            (error: Error) => answer({ error: describe(error) }),
          );
      });
    },
  };
}
