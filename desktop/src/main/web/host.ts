/**
 * Der Browser der PC-App: echte Chromium-Tabs in der Ansicht „Browser“ des Hauptfensters, für den Menschen ein
 * gewöhnlicher Browser. Die Oberfläche zeichnet die Leiste, die Seiten liegen als eigene Ansichten darüber. Eddie sieht davon nur seine eigenen und die freigegebenen Tabs. Tabs, die er gerade nicht zeigt, aber braucht,
 * liegen auf einer „Werkbank“ außerhalb des Bildschirms: dort bleiben sie bedienbar, ohne zu stören.
 */
import { existsSync } from 'node:fs';
import { join, parse } from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, session, shell, WebContentsView, type MenuItemConstructorOptions, type NativeImage, type Session, type WebContents } from 'electron';
import { MONEY } from '../../../../server/src/keeper/vault.ts';
import { CdpBridge, type BridgeHost } from './bridge.ts';
import { complete, SEARCH, toUrl, WebData, type WebSettings } from './data.ts';
import { DEFAULT_APPS, registerBrowser } from './default-browser.ts';
import { KeeperLink } from './link.ts';

/** Zwei getrennte Profile: deine Anmeldungen bekommt Eddie nur über einen Tab, den du ihm freigibst. */
export const PARTITION = 'persist:browser';
export const EDDIE_PARTITION = 'persist:eddie';
const partitionOf = (owner: 'user' | 'eddie') => (owner === 'eddie' ? EDDIE_PARTITION : PARTITION);
const STAGE = { x: 0, y: 0, width: 1280, height: 800 };
/** Dateien, die beim Öffnen den PC verändern können: vor dem Speichern wird gefragt. */
const RISKY = /\.(exe|msi|msix|appx|bat|cmd|com|scr|ps1|vbs|vbe|js|jse|wsf|hta|jar|reg|lnk|iso|img|dll|cpl|pif)$/i;
/** Was Seiten ohne Rückfrage dürfen */
const FREE = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write', 'window-management', 'storage-access', 'top-level-storage-access']);
const PERMISSIONS: Record<string, string> = { media: 'Kamera oder Mikrofon benutzen', geolocation: 'deinen Standort sehen', notifications: 'dir Mitteilungen schicken', 'clipboard-read': 'die Zwischenablage lesen', midi: 'MIDI-Geräte benutzen' };

export interface BrowserDeps {
  dir: string;
  pagePreload: string;
  /** das Hauptfenster, falls es gerade eines gibt */
  window(): BrowserWindow | null;
  /** Hauptfenster nach vorn holen, mit der Ansicht „Browser“ */
  open(): void;
  notify(title: string, body: string): void;
  link: KeeperLink;
  testing: boolean;
}

class Tab {
  id: number;
  view: WebContentsView | null = null;
  parent: BrowserWindow | null = null;
  url = '';
  title = '';
  icon = '';
  owner: 'user' | 'eddie';
  /** vom Menschen für diesen Tab entschieden; null: nach Einstellung */
  choice: boolean | null = null;
  loading = false;
  error = '';
  /** bis dahin arbeitet Eddie gerade in diesem Tab */
  busy = 0;
  fullscreen = false;
  /** gehört zu einer Seite unter „Quellen“ und steht nicht in der Tableiste des Browsers */
  source = '';

  constructor(id: number, owner: 'user' | 'eddie') {
    this.id = id;
    this.owner = owner;
  }

  get contents(): WebContents | null {
    const wc = this.view?.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  get debugger() {
    return this.view!.webContents.debugger;
  }
}

interface Download {
  id: number;
  name: string;
  path: string;
  received: number;
  total: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
}

type Login = { id: string; name: string; username: string };

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** „mail.schule.de“ und „schule.de“ sind dieselbe Website; Adressen aus Zahlen bleiben, wie sie sind. */
const siteOf = (url: string) => {
  const host = hostOf(url);
  return /^[\d.]+$|^\[|^localhost$/.test(host) ? host : host.split('.').slice(-2).join('.');
};

const shownTitle = (tab: Tab) => tab.title || hostOf(tab.url).replace(/^www\./, '') || (tab.url && tab.url !== 'about:blank' ? tab.url : 'Neuer Tab');

function failure(code: number, description: string): string {
  if (code === -105 || code === -137) return 'Diese Adresse wurde nicht gefunden.';
  if (code === -106) return 'Keine Verbindung zum Internet.';
  if (code === -102) return 'Der Server lehnt die Verbindung ab.';
  if (code === -118 || code === -7) return 'Der Server antwortet nicht.';
  if (code <= -200 && code > -300) return 'Die Verbindung ist nicht sicher: Das Zertifikat der Seite stimmt nicht.';
  return description || `Fehler ${code}`;
}

export class BrowserHost implements BridgeHost<Tab> {
  /** zeigt das Hauptfenster gerade den Browser? */
  #shown = false;
  readonly data: WebData;
  readonly bridge: CdpBridge<Tab>;
  #deps: BrowserDeps;
  #stage: BrowserWindow | null = null;
  #tabs: Tab[] = [];
  #active = 0;
  /** welche Seite unter „Quellen“ offen ist; leer: der Browser selbst */
  #sourceKey = '';
  #homes = new Map<string, string>();
  #next = 0;
  /** wo im Fenster die Seite liegt; die Oberfläche misst es aus */
  #area = { x: 0, y: 84, width: 1280, height: 700, visible: true };
  #closed: { url: string; title: string }[] = [];
  #downloads: Download[] = [];
  #items = new Map<number, Electron.DownloadItem>();
  #offer: { domain: string; username: string; update: boolean } | null = null;
  #logins: { url: string; list: Login[] } = { url: '', list: [] };
  #favicons = new Map<string, string>();
  #sessions = new Map<string, Session>();
  #agent = '';
  #pushing: NodeJS.Timeout | undefined;
  #restored = false;
  quitting = false;

  constructor(deps: BrowserDeps) {
    this.#deps = deps;
    this.data = new WebData(deps.dir);
    this.bridge = new CdpBridge<Tab>(this, (message) => deps.link.cdp(message));
    deps.link.listen(
      (message) => void this.bridge.receive(message),
      () => {
        this.bridge.reset();
        this.#layout();
      },
    );
    ipcMain.on('eddie:login', (event, data) => void this.#login(event.sender, event.senderFrame?.url ?? '', data));
  }

  /* ---------- Sitzung: Kennung, Rechte, Downloads ---------- */

  /** Dein Browserprofil, auch für „Fragen“: angemeldet bleibt angemeldet. */
  profile(): Session {
    return this.#profile('user');
  }

  #profile(owner: 'user' | 'eddie' = 'user'): Session {
    const partition = partitionOf(owner);
    const known = this.#sessions.get(partition);
    if (known) return known;
    const ses = session.fromPartition(partition);
    this.#sessions.set(partition, ses);
    // wie ein gewöhnliches Chrome: manche Anmeldungen (z. B. Google) weisen „Electron“ ab
    this.#agent = app.userAgentFallback.replace(/(like Gecko\)) .*?(?=Chrome\/)/, '$1 ').replace(/ Electron\/\S+/, '');
    ses.setUserAgent(this.#agent, 'de-DE,de,en-US,en');
    ses.setPermissionRequestHandler((wc, permission, callback, details) => void this.#permission(wc, permission, details, callback));
    ses.setPermissionCheckHandler((_wc, permission, origin) => FREE.has(permission) || this.data.settings.value.permissions[origin.replace(/\/$/, '')]?.[permission] === true);
    ses.on('will-download', (event, item, wc) => this.#download(event, item, wc));
    return ses;
  }

  async #permission(wc: WebContents, permission: string, details: { requestingUrl?: string; mediaTypes?: string[] }, callback: (ok: boolean) => void): Promise<void> {
    if (FREE.has(permission)) return callback(true);
    const what = PERMISSIONS[permission];
    let origin = '';
    try {
      origin = new URL(details.requestingUrl ?? '').origin;
    } catch {
      /* keine Adresse */
    }
    if (!what || !origin || origin === 'null') return callback(false);
    const saved = this.data.settings.value.permissions[origin]?.[permission];
    if (saved !== undefined) return callback(saved);
    const tab = this.#tabs.find((t) => t.contents === wc);
    // fragen kann nur, wer gerade davorsitzt
    if (!tab || !this.inUse(tab) || !this.window) return callback(false);
    const { response } = await dialog.showMessageBox(this.window, { type: 'question', buttons: ['Blockieren', 'Erlauben'], defaultId: 0, cancelId: 0, title: 'Eddie', message: `${new URL(origin).hostname} möchte ${what}.` });
    (this.data.settings.value.permissions[origin] ??= {})[permission] = response === 1;
    this.data.settings.save();
    callback(response === 1);
  }

  #confirm(message: string, detail: string, yes: string): boolean {
    if (this.#deps.testing) return false;
    const options: Electron.MessageBoxSyncOptions = { type: 'warning', buttons: ['Abbrechen', yes], defaultId: 0, cancelId: 0, title: 'Eddie', message, detail };
    return (this.window?.isVisible() ? dialog.showMessageBoxSync(this.window, options) : dialog.showMessageBoxSync(options)) === 1;
  }

  #download(event: Electron.Event, item: Electron.DownloadItem, wc: WebContents): void {
    const tab = this.#tabs.find((t) => t.contents === wc);
    const name = item.getFilename().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'Datei';
    // Eddie allein lädt nichts auf den PC
    const byEddie = !!tab && !this.inUse(tab) && (tab.owner === 'eddie' || tab.busy > Date.now());
    if ((byEddie && !this.#confirm('Eddie will eine Datei herunterladen.', `${name}\nvon ${hostOf(item.getURL())}`, 'Speichern')) || (!byEddie && RISKY.test(name) && !this.#confirm('Diese Datei kann deinen PC verändern.', `${name}\nvon ${hostOf(item.getURL())}\nSpeichere sie nur, wenn du der Seite vertraust.`, 'Trotzdem speichern'))) {
      event.preventDefault();
      return;
    }
    const folder = app.getPath(this.#deps.testing ? 'userData' : 'downloads');
    const { name: stem, ext } = parse(name);
    let path = join(folder, name);
    for (let i = 1; existsSync(path); i++) path = join(folder, `${stem} (${i})${ext}`);
    item.setSavePath(path);
    const download: Download = { id: ++this.#next, name: parse(path).base, path, received: 0, total: item.getTotalBytes(), state: 'progressing' };
    this.#downloads = [download, ...this.#downloads].slice(0, 30);
    this.#items.set(download.id, item);
    item.on('updated', (_e, state) => {
      download.received = item.getReceivedBytes();
      download.total = item.getTotalBytes();
      download.state = state;
      this.#push();
    });
    item.once('done', (_e, state) => {
      download.state = state;
      download.received = item.getReceivedBytes();
      this.#items.delete(download.id);
      if (state === 'completed' && !(this.#shown && !this.#sourceKey && this.window?.isFocused())) this.#deps.notify('Heruntergeladen', download.name);
      this.#push();
    });
    this.#command('downloaded');
    this.#push();
  }

  /* ---------- Fenster ---------- */

  get window(): BrowserWindow | null {
    const win = this.#deps.window();
    return win && !win.isDestroyed() ? win : null;
  }

  /** Sieht der Mensch den Browser gerade (oder hat ihn offen und nur das Fenster kurz weg)? */
  get shown(): boolean {
    return this.#shown;
  }

  /** Einmal für jedes neue Hauptfenster: es trägt die Seiten, und seine Tasten gelten im Browser auch für sie. */
  attach(win: BrowserWindow): void {
    const saved = this.data.session.value as { size?: [number, number]; maximized?: boolean };
    if (saved.size) {
      win.setSize(...saved.size);
      win.center();
    }
    if (saved.maximized) win.once('ready-to-show', () => win.maximize());
    // sonst lädt Strg+R die Oberfläche neu und Strg+W schließt das Fenster
    win.removeMenu();
    win.webContents.on('before-input-event', (event, input) => this.#shown && this.#key(event, input));
    const moved = () => this.#layout();
    for (const name of ['resize', 'show', 'hide', 'minimize', 'restore', 'maximize', 'unmaximize'] as const) win.on(name as 'resize', moved);
    win.on('focus', () => {
      const tab = this.#shown ? this.#current() : undefined;
      if (tab) void this.#takeBack(tab);
    });
    win.on('app-command', (_e, command) => {
      if (!this.#shown) return;
      if (command === 'browser-backward') this.#go('back');
      if (command === 'browser-forward') this.#go('forward');
    });
    win.on('leave-full-screen', () => {
      const tab = this.#current();
      if (tab?.fullscreen) void tab.contents?.executeJavaScript('document.exitFullscreen()').catch(() => {});
      this.#push();
    });
    win.on('enter-full-screen', () => this.#push());
    win.on('close', () => this.#detach(win));
  }

  /** Öffnet den Browser, auf Wunsch mit einer neuen Adresse. */
  show(url?: string | null): void {
    this.#sourceKey = '';
    this.#profile();
    this.#restore();
    this.#deps.open();
    if (url) {
      const blank = this.#current();
      if (blank && !blank.url && blank.owner === 'user') this.#load(blank, url);
      else this.#newTab(url);
    } else if (!this.#own().length) this.#newTab();
    else if (!this.#current()) this.#activate(this.#own()[0]!.id);
    if (this.#shown) this.#activate(this.#active);
  }

  /** Die Oberfläche zeigt den Browser jetzt. */
  #enter(): void {
    this.#shown = true;
    this.#profile();
    this.#restore();
    if (!this.#own().length) this.#newTab();
    else this.#activate(this.#current()?.id ?? this.#own()[0]!.id);
    if (!this.#current()?.url) this.#command('address');
  }

  /** Eine andere Ansicht ist dran: die Tabs bleiben, wie sie sind, nur unsichtbar. */
  #leave(): void {
    if (!this.#shown) return;
    const tab = this.#current();
    if (tab?.fullscreen) this.window?.setFullScreen(false);
    tab?.contents?.stopFindInPage('clearSelection');
    this.#shown = false;
    this.#sourceKey = '';
    this.#offer = null;
    this.#layout();
    this.#save();
    this.window?.setTitle('Eddie');
  }

  /** Beim ersten Öffnen die Tabs vom letzten Mal, geladen erst beim Ansehen. */
  #restore(): void {
    if (this.#restored) return;
    this.#restored = true;
    const { tabs, active } = this.data.session.value;
    let chosen = 0;
    for (const [i, saved] of tabs.slice(0, 40).entries()) {
      const tab = new Tab(++this.#next, 'user');
      tab.url = saved.url;
      tab.title = saved.title;
      this.#tabs.push(tab);
      if (i === active) chosen = tab.id;
    }
    if (chosen) this.#active = chosen;
  }

  #save(): void {
    const own = this.#own().filter((t) => t.owner === 'user' && /^(https?|file):/.test(t.url));
    const session = this.data.session.value as { tabs: { url: string; title: string }[]; active: number; size?: [number, number]; maximized?: boolean };
    // ohne je geöffnet gewesen zu sein, bliebe sonst die Liste vom letzten Mal nicht erhalten
    if (this.#restored) {
      session.tabs = own.map((t) => ({ url: t.url, title: t.title }));
      session.active = Math.max(0, own.findIndex((t) => t.id === this.#active));
    }
    const win = this.window;
    if (win) {
      const bounds = win.getNormalBounds();
      session.maximized = win.isMaximized();
      session.size = [bounds.width, bounds.height];
    }
    this.data.session.save();
  }

  /** Fenster zu: die Tabs sind gemerkt und kosten bis zum nächsten Mal nichts; Eddies laufen weiter. */
  #detach(win: BrowserWindow): void {
    if (this.quitting) return;
    this.#save();
    this.#shown = false;
    this.#sourceKey = '';
    for (const tab of this.#tabs) {
      tab.fullscreen = false;
      if (tab.view && !this.bridge.isShared(tab)) this.#dropView(tab);
    }
    this.#layout();
    // keine Ansicht darf am Fenster hängen bleiben, das gleich verschwindet
    for (const tab of this.#tabs) if (tab.parent === win) tab.parent = null;
  }

  dispose(): void {
    this.#save();
    this.quitting = true;
    this.data.flush();
    for (const tab of this.#tabs) this.#dropView(tab);
    this.#stage?.destroy();
  }

  /* ---------- Tabs ---------- */

  /** Der Tab, der gerade vorn ist: der der offenen Quelle, sonst der im Browser gewählte. */
  #current(): Tab | undefined {
    return this.#sourceKey ? this.#sourceTab(this.#sourceKey) : this.#tabs.find((t) => t.id === this.#active);
  }

  /** Die Tabs des Browsers, ohne die der Quellen. */
  #own(): Tab[] {
    return this.#tabs.filter((t) => !t.source);
  }

  /** Der oberste Tab einer Quelle: ein Anmeldefenster liegt über der Seite, die es geöffnet hat. */
  #sourceTab(key: string): Tab | undefined {
    return this.#tabs.findLast((t) => t.source === key);
  }

  #tab(id: unknown): Tab | undefined {
    return this.#tabs.find((t) => t.id === Number(id));
  }

  #createView(tab: Tab, adopt?: WebContents): WebContents {
    this.#profile(tab.owner);
    const view = new WebContentsView({
      ...(adopt ? { webContents: adopt } : {}),
      webPreferences: this.#preferences(tab.owner),
    });
    view.setBackgroundColor('#ffffff');
    tab.view = view;
    this.#wire(tab, view.webContents);
    return view.webContents;
  }

  #preferences(owner: 'user' | 'eddie'): Electron.WebPreferences {
    return { partition: partitionOf(owner), preload: this.#deps.pagePreload, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true, plugins: true, spellcheck: true };
  }

  #dropView(tab: Tab): void {
    const view = tab.view;
    if (!view) return;
    this.bridge.unshare(tab);
    if (tab.parent && !tab.parent.isDestroyed()) tab.parent.contentView.removeChildView(view);
    tab.parent = null;
    tab.view = null;
    tab.loading = false;
    tab.busy = 0;
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  #newTab(url?: string, options: { background?: boolean; after?: Tab; owner?: 'user' | 'eddie' } = {}): Tab {
    // ein Link aus Eddies Tab bleibt in seinem Profil
    const tab = new Tab(++this.#next, options.owner ?? options.after?.owner ?? 'user');
    const at = options.after ? this.#tabs.indexOf(options.after) + 1 : 0;
    if (at > 0) this.#tabs.splice(at, 0, tab);
    else this.#tabs.push(tab);
    if (url) this.#load(tab, url);
    if (!options.background) {
      // aus einer Quelle heraus: der neue Tab gehört in den Browser, also dorthin wechseln
      if (this.#sourceKey) {
        this.#sourceKey = '';
        this.#deps.open();
      }
      this.#activate(tab.id);
      if (!url) this.#command('address');
    } else this.#push();
    return tab;
  }

  #load(tab: Tab, input: string): void {
    const url = toUrl(input, this.data.settings.value.search);
    if (!url) return;
    const wc = tab.contents ?? this.#createView(tab);
    tab.url = url;
    tab.error = '';
    void wc.loadURL(url).catch(() => {});
    this.#layout();
    if (tab.id === this.#active && this.#shown && this.window?.isFocused()) wc.focus();
    this.#push();
  }

  #activate(id: number): void {
    const tab = this.#tab(id);
    if (!tab) return;
    if (this.#active !== tab.id) {
      const old = this.#current();
      if (old?.fullscreen) this.window?.setFullScreen(false);
      old?.contents?.stopFindInPage('clearSelection');
      this.#offer = null;
    }
    this.#active = tab.id;
    if (!tab.view && tab.url && this.#shown) this.#load(tab, tab.url);
    this.#layout();
    if (this.#shown && this.window?.isFocused()) {
      tab.contents?.focus();
      void this.#takeBack(tab);
    }
    void this.#refreshLogins();
    this.#save();
    this.#push();
  }

  /** Der Mensch macht in diesem Tab weiter: eine Handy-Ansicht wird zurückgenommen. */
  async #takeBack(tab: Tab): Promise<void> {
    if (await this.bridge.restore(tab)) await this.#deps.link.call('browser.host.release')?.catch(() => {});
  }

  #closeTab(tab: Tab): void {
    const at = this.#tabs.indexOf(tab);
    if (at < 0) return;
    if (tab.owner === 'user' && !tab.source && /^https?:/.test(tab.url)) this.#closed = [...this.#closed, { url: tab.url, title: tab.title }].slice(-20);
    if (tab.fullscreen) this.window?.setFullScreen(false);
    this.#tabs.splice(at, 1);
    this.#dropView(tab);
    if (this.#active === tab.id) {
      const next = this.#tabs.slice(at).find((t) => !t.source) ?? this.#tabs.slice(0, at).findLast((t) => !t.source);
      this.#active = 0;
      if (next && !this.#sourceKey) this.#activate(next.id);
      else if (next) this.#active = next.id;
      else if (this.#shown && !this.#sourceKey) this.#newTab();
    }
    // das Anmeldefenster ist zu: die Seite darunter wieder nach vorn
    if (tab.source && tab.source === this.#sourceKey) this.#current()?.contents?.focus();
    this.#layout();
    this.#save();
    this.#push();
  }

  #wire(tab: Tab, wc: WebContents): void {
    wc.on('page-title-updated', (_e, title) => {
      tab.title = title;
      this.data.retitle(tab.url, title);
      this.#save();
      this.#push();
    });
    wc.on('page-favicon-updated', (_e, urls) => void this.#favicon(tab, urls[0]));
    wc.on('did-start-loading', () => ((tab.loading = true), this.#push()));
    wc.on('did-stop-loading', () => ((tab.loading = false), this.#push()));
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (hostOf(details.url) !== hostOf(tab.url)) tab.icon = '';
      if (tab.error) {
        tab.error = '';
        this.#layout();
      }
    });
    const arrived = (url: string) => {
      tab.url = url === 'about:blank' ? '' : url;
      // der Verlauf ist deiner; was Eddie ansieht, gehört nicht hinein
      if (tab.owner === 'user' && !tab.source) this.data.visit(url, wc.getTitle());
      this.#save();
      void this.#sync(tab);
      if (tab === this.#current()) void this.#refreshLogins();
      this.#push();
    };
    wc.on('did-navigate', (_e, url) => arrived(url));
    wc.on('did-navigate-in-page', (_e, url, main) => main && arrived(url));
    wc.on('did-fail-load', (_e, code, description, url, main) => {
      // -3: abgebrochen, z. B. weil gleich die nächste Seite kommt
      if (!main || code === -3) return;
      tab.url = url;
      tab.error = failure(code, description);
      this.#layout();
      this.#push();
    });
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      tab.error = 'Die Seite ist abgestürzt.';
      this.#layout();
      this.#push();
    });
    wc.on('will-prevent-unload', (event) => {
      if (!this.inUse(tab) || this.#confirm('Seite verlassen?', 'Deine Eingaben gehen verloren.', 'Verlassen')) event.preventDefault();
    });
    wc.on('will-navigate', (event) => {
      if (/^(https?|file|about|data|blob):/i.test(event.url)) return;
      event.preventDefault();
      this.#external(tab, event.url);
    });
    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (url && !/^(https?|about|blob|data):/i.test(url)) {
        this.#external(tab, url);
        return { action: 'deny' };
      }
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences: this.#preferences(tab.owner) },
        // als Tab statt als eigenes Fenster; die Verbindung zur öffnenden Seite bleibt (Anmelde-Fenster)
        createWindow: (options) => {
          const child = new Tab(++this.#next, tab.owner);
          child.choice = tab.choice;
          child.source = tab.source;
          this.#tabs.splice(this.#tabs.indexOf(tab) + 1, 0, child);
          const contents = this.#createView(child, (options as { webContents?: WebContents }).webContents);
          // in einer Quelle liegt das neue Fenster obenauf; Zurück schließt es wieder
          const front = !child.source && disposition !== 'background-tab' && this.#active === tab.id;
          if (front) setImmediate(() => this.#activate(child.id));
          else setImmediate(() => (this.#layout(), this.#push()));
          return contents;
        },
      };
    });
    wc.on('context-menu', (_e, params) => this.#context(tab, params));
    // nur aus dem Tab, den der Mensch vor sich hat: Eddies Tastendrücke in seinem Tab bedienen nicht deinen Browser
    wc.on('before-input-event', (event, input) => this.#shown && tab === this.#current() && this.#key(event, input));
    wc.on('zoom-changed', (_e, direction) => this.#zoom(tab, direction === 'in' ? 0.5 : -0.5));
    wc.on('enter-html-full-screen', () => {
      tab.fullscreen = true;
      if (this.#current() === tab) this.window?.setFullScreen(true);
      this.#layout();
      this.#push();
    });
    wc.on('leave-html-full-screen', () => {
      tab.fullscreen = false;
      if (this.#current() === tab) this.window?.setFullScreen(false);
      this.#layout();
      this.#push();
    });
    wc.on('found-in-page', (_e, result) => this.window?.webContents.send('eddie:event', 'web.found', { active: result.activeMatchOrdinal, total: result.matches }));
    wc.on('audio-state-changed', () => this.#push());
    // die Seite hat sich selbst geschlossen (window.close)
    wc.on('destroyed', () => tab.view?.webContents === wc && this.#closeTab(tab));
  }

  #external(tab: Tab, url: string): void {
    if (/^(javascript|file|vbscript|ms-msdt|search-ms|ms-officecmd):/i.test(url) || !this.inUse(tab)) return;
    const scheme = url.slice(0, url.indexOf(':'));
    if (this.#confirm(`${hostOf(tab.url) || 'Die Seite'} will ein anderes Programm öffnen.`, `${scheme}: ${url.slice(0, 200)}`, 'Öffnen')) void shell.openExternal(url);
  }

  async #favicon(tab: Tab, url: string | undefined): Promise<void> {
    if (!url) return;
    let data = url.startsWith('data:image/') && url.length < 60_000 ? url : this.#favicons.get(url);
    if (!data && /^https?:/.test(url)) {
      try {
        const response = await (this.#tabs.find((t) => t === tab)?.contents?.session ?? this.#profile(tab.owner)).fetch(url);
        const type = response.headers.get('content-type')?.split(';')[0] ?? '';
        const bytes = Buffer.from(await response.arrayBuffer());
        if (response.ok && type.startsWith('image/') && bytes.length < 200_000) data = `data:${type};base64,${bytes.toString('base64')}`;
      } catch {
        return;
      }
      if (data) this.#favicons.set(url, data);
    }
    if (data) {
      tab.icon = data;
      this.#push();
    }
  }

  /* ---------- Anzeigen ---------- */

  #attach(tab: Tab, parent: BrowserWindow | null): void {
    const view = tab.view!;
    if (tab.parent && tab.parent !== parent && !tab.parent.isDestroyed()) tab.parent.contentView.removeChildView(view);
    // erneutes Hinzufügen holt die Ansicht nach vorn
    parent?.contentView.addChildView(view);
    tab.parent = parent;
  }

  #stageWindow(): BrowserWindow {
    if (!this.#stage || this.#stage.isDestroyed()) {
      this.#stage = new BrowserWindow({ show: false, x: -32_000, y: -32_000, width: STAGE.width, height: STAGE.height, frame: false, skipTaskbar: true, focusable: false, hasShadow: false, title: 'Eddie Werkbank', webPreferences: { sandbox: true } });
      this.#stage.on('closed', () => (this.#stage = null));
    }
    return this.#stage;
  }

  #layout(): void {
    if (this.quitting) return;
    const win = this.#shown && this.window?.isVisible() ? this.window : null;
    let parked = 0;
    const current = this.#current();
    for (const tab of this.#tabs) {
      if (!tab.view) continue;
      const front = !!win && tab === current && !tab.error && (this.#area.visible || tab.fullscreen);
      if (front) {
        this.#attach(tab, win);
        const [width, height] = win.getContentSize();
        tab.view.setBounds(tab.fullscreen ? { x: 0, y: 0, width: width!, height: height! } : { x: this.#area.x, y: this.#area.y, width: this.#area.width, height: this.#area.height });
        // im Browser reicht die Seite bis an den Rand, in einer Quelle ist sie eine Fläche mit runden Ecken
        tab.view.setBorderRadius(tab.source && !tab.fullscreen ? 12 : 0);
        tab.view.setVisible(true);
      } else if (this.bridge.isShared(tab)) {
        const stage = this.#stageWindow();
        if (tab.parent !== stage) {
          this.#attach(tab, stage);
          tab.view.setBounds(STAGE);
        }
        tab.view.setVisible(true);
        parked++;
      } else {
        if (tab.parent && tab.parent === this.#stage) this.#attach(tab, this.window);
        tab.view.setVisible(false);
      }
    }
    const stage = this.#stage;
    if (!stage || stage.isDestroyed()) return;
    if (parked && !stage.isVisible()) stage.showInactive();
    else if (!parked && stage.isVisible()) stage.hide();
  }

  /* ---------- Eddie ---------- */

  #wanted(tab: Tab): boolean {
    const url = tab.contents?.getURL();
    if (url === undefined || !this.#deps.link.connected) return false;
    if (url && url !== 'about:blank' && !/^https?:/i.test(url)) return false;
    // Bank- und Bezahlseiten sieht Eddie nie
    if (MONEY.test(hostOf(url))) return false;
    return tab.choice ?? (tab.owner === 'eddie' || this.data.settings.value.eddieSees === 'all');
  }

  async #sync(tab: Tab): Promise<void> {
    const want = this.#wanted(tab);
    if (want && !this.bridge.isShared(tab)) await this.bridge.share(tab).catch((error: Error) => console.error(`Tab nicht freigegeben: ${error.message}`));
    else if (!want && this.bridge.isShared(tab)) this.bridge.unshare(tab);
    this.#layout();
    this.#push();
  }

  /** Der Wächter ist (neu) da: was freigegeben sein soll, wird es. */
  connected(): void {
    for (const tab of this.#tabs) if (tab.view) void this.#sync(tab);
  }

  async create(): Promise<Tab> {
    const tab = new Tab(++this.#next, 'eddie');
    this.#tabs.push(tab);
    const wc = this.#createView(tab);
    this.#layout();
    await wc.loadURL('about:blank');
    // gleich auf die Werkbank, damit er schon bedienbar ist
    const stage = this.#stageWindow();
    if (!tab.parent) {
      this.#attach(tab, stage);
      tab.view!.setBounds(STAGE);
      if (!stage.isVisible()) stage.showInactive();
    }
    setImmediate(() => (this.#layout(), this.#push()));
    return tab;
  }

  close(tab: Tab): void {
    this.#closeTab(tab);
  }

  inUse(tab: Tab): boolean {
    const win = this.window;
    return tab === this.#current() && this.#shown && !!win && win.isVisible() && win.isFocused();
  }

  acting(tab: Tab): void {
    const fresh = tab.busy < Date.now();
    tab.busy = Date.now() + 4000;
    if (!fresh) return;
    this.#push();
    const calm = () => (tab.busy > Date.now() ? setTimeout(calm, tab.busy - Date.now() + 50) : this.#push());
    setTimeout(calm, 4050);
  }

  version(): { product: string; userAgent: string } {
    this.#profile();
    return { product: `Chrome/${process.versions.chrome}`, userAgent: this.#agent };
  }

  /* ---------- Passwörter ---------- */

  async #login(sender: WebContents, url: string, data: any): Promise<void> {
    const tab = this.#tabs.find((t) => t.contents === sender);
    // nur, was der Mensch selbst gerade abschickt
    if (!tab || !this.inUse(tab) || tab.busy > Date.now() || typeof data?.password !== 'string') return;
    const offer = await this.#deps.link.call('browser.host.offer', { url, username: String(data.username ?? ''), password: data.password })?.catch(() => null);
    if (offer === undefined) return;
    this.#offer = offer;
    this.#push();
  }

  async #refreshLogins(): Promise<void> {
    const url = this.#current()?.url ?? '';
    const list = /^https?:/.test(url) ? await this.#deps.link.call<Login[]>('browser.host.logins', { url })?.catch(() => []) : [];
    if ((this.#current()?.url ?? '') !== url) return;
    this.#logins = { url, list: list ?? [] };
    this.#push();
  }

  /**
   * Der Mensch setzt einen gespeicherten Zugang ein. Das tut der Wächter selbst: die App leiht ihm den Tab dafür
   * kurz aus und bekommt das Passwort nie in die Hand.
   */
  async #fill(entry: string): Promise<void> {
    const tab = this.#current();
    const wc = tab?.contents;
    const link = this.#deps.link;
    if (!tab || !wc || !link.connected) throw new Error('Zugänge gibt es nur auf dem PC, auf dem Eddie läuft');
    if (MONEY.test(hostOf(wc.getURL()))) throw new Error('Bei Bank- und Bezahlseiten hält Eddie sich heraus');
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    const { targetInfo } = (await wc.debugger.sendCommand('Target.getTargetInfo')) as { targetInfo: { targetId: string } };
    const borrowed = !this.bridge.isShared(tab);
    try {
      if (borrowed) {
        await link.call('browser.host.lend', { target: targetInfo.targetId, on: true });
        await this.bridge.share(tab);
      }
      await link.call('browser.host.fill', { entry, target: targetInfo.targetId }, 30_000);
    } finally {
      if (borrowed) {
        this.bridge.unshare(tab);
        await link.call('browser.host.lend', { target: targetInfo.targetId, on: false })?.catch(() => {});
      }
    }
  }

  /* ---------- Bedienung ---------- */

  #go(direction: 'back' | 'forward' | 'reload' | 'hard' | 'stop'): void {
    const tab = this.#current();
    if (!tab) return;
    const wc = tab.contents;
    if (!wc) return void (tab.url && this.#load(tab, tab.url));
    if (tab.error && (direction === 'reload' || direction === 'hard')) return this.#load(tab, tab.url);
    if (direction === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (direction === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (direction === 'reload') wc.reload();
    else if (direction === 'hard') wc.reloadIgnoringCache();
    else if (direction === 'stop') wc.stop();
  }

  #zoom(tab: Tab, step: number): void {
    const wc = tab.contents;
    if (!wc) return;
    wc.setZoomLevel(step ? Math.max(-4, Math.min(6, wc.getZoomLevel() + step)) : 0);
    this.#push();
  }

  #command(what: string): void {
    const win = this.window;
    if (!win || !this.#shown) return;
    if (what === 'address' || what === 'find') win.webContents.focus();
    win.webContents.send('eddie:event', 'web.command', { what });
  }

  #cycle(step: number): void {
    const at = this.#tabs.findIndex((t) => t.id === this.#active);
    const next = this.#tabs[(at + step + this.#tabs.length) % this.#tabs.length];
    if (next) this.#activate(next.id);
  }

  #reopen(): void {
    const last = this.#closed.pop();
    if (last) this.#newTab(last.url);
  }

  /** Die gewohnten Tasten, egal ob die Seite oder die Leiste den Fokus hat. */
  #key(event: Electron.Event, input: Electron.Input): void {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    const key = input.key.toLowerCase();
    const tab = this.#current();
    let job: (() => void) | null = null;
    // in einer Quelle gibt es weder Tabs noch Adresszeile
    if (this.#sourceKey && ctrl && !['r', '+', '=', '-', '0', 'p'].includes(key)) return;
    if (this.#sourceKey && ['f3', 'f6'].includes(key)) return;
    if (ctrl && !input.alt) {
      if (key === 't') job = input.shift ? () => this.#reopen() : () => void this.#newTab();
      else if (key === 'n') job = () => void this.#newTab();
      else if (key === 'w' || key === 'f4') job = () => tab && this.#closeTab(tab);
      else if (key === 'tab' || key === 'pagedown' || key === 'pageup') job = () => this.#cycle(key === 'pageup' || input.shift ? -1 : 1);
      else if (/^[1-9]$/.test(key)) job = () => {
        const chosen = key === '9' ? this.#tabs.at(-1) : this.#tabs[Number(key) - 1];
        if (chosen) this.#activate(chosen.id);
      };
      else if (key === 'l' || key === 'k') job = () => this.#command('address');
      else if (key === 'r') job = () => this.#go(input.shift ? 'hard' : 'reload');
      else if (key === 'f') job = () => this.#command('find');
      else if (key === 'g') job = () => this.#command(input.shift ? 'find-previous' : 'find-next');
      else if (key === '+' || key === '=') job = () => tab && this.#zoom(tab, 0.5);
      else if (key === '-') job = () => tab && this.#zoom(tab, -0.5);
      else if (key === '0') job = () => tab && this.#zoom(tab, 0);
      else if (key === 'd') job = () => this.#bookmark();
      else if (key === 'h') job = () => this.#command('history');
      else if (key === 'j') job = () => this.#command('downloads');
      else if (key === 'p') job = () => tab?.contents?.print();
      else if (key === 'i' && input.shift) job = () => tab?.contents?.openDevTools({ mode: 'detach' });
    } else if (input.alt && !ctrl) {
      if (key === 'arrowleft') job = () => this.#go('back');
      else if (key === 'arrowright') job = () => this.#go('forward');
      else if (key === 'd') job = () => this.#command('address');
    } else if (key === 'f5') job = () => this.#go('reload');
    else if (key === 'f6') job = () => this.#command('address');
    else if (key === 'f3') job = () => this.#command(input.shift ? 'find-previous' : 'find-next');
    else if (key === 'f11') job = () => this.window?.setFullScreen(!this.window.isFullScreen());
    else if (key === 'f12') job = () => tab?.contents?.openDevTools({ mode: 'detach' });
    else if (key === 'escape' && tab?.loading) job = () => this.#go('stop');
    if (!job) return;
    event.preventDefault();
    job();
  }

  #bookmark(): void {
    const tab = this.#current();
    if (!tab?.url) return;
    this.data.toggleBookmark(tab.url, tab.title);
    this.#push();
  }

  #share(tab: Tab, on: boolean): void {
    if (on && MONEY.test(hostOf(tab.url))) throw new Error('Bank- und Bezahlseiten gibt Eddie nie frei');
    tab.choice = on;
    if (!tab.view && on && tab.url) this.#load(tab, tab.url);
    void this.#sync(tab);
  }

  #context(tab: Tab, params: Electron.ContextMenuParams): void {
    const wc = tab.contents;
    if (!wc || !this.window) return;
    const items: MenuItemConstructorOptions[] = [];
    const gap = () => items.length && items.at(-1)!.type !== 'separator' && items.push({ type: 'separator' });
    const web = (url: string) => /^https?:/i.test(url);
    if (params.linkURL) {
      if (web(params.linkURL)) items.push({ label: 'Link in neuem Tab öffnen', click: () => void this.#newTab(params.linkURL, { background: true, after: tab }) });
      items.push({ label: 'Linkadresse kopieren', click: () => clipboard.writeText(params.linkURL) });
      gap();
    }
    if (params.mediaType === 'image' && params.srcURL) {
      if (web(params.srcURL)) items.push({ label: 'Bild in neuem Tab öffnen', click: () => void this.#newTab(params.srcURL, { after: tab }) });
      items.push({ label: 'Bild speichern', click: () => wc.downloadURL(params.srcURL) }, { label: 'Bild kopieren', click: () => wc.copyImageAt(params.x, params.y) });
      gap();
    }
    if (params.misspelledWord) {
      for (const word of params.dictionarySuggestions.slice(0, 5)) items.push({ label: word, click: () => wc.replaceMisspelling(word) });
      items.push({ label: 'Zum Wörterbuch hinzufügen', click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
      gap();
    }
    if (params.isEditable) {
      items.push({ role: 'undo', label: 'Rückgängig' }, { role: 'redo', label: 'Wiederholen' }, { type: 'separator' }, { role: 'cut', label: 'Ausschneiden' }, { role: 'copy', label: 'Kopieren' }, { role: 'paste', label: 'Einfügen' }, { role: 'pasteAndMatchStyle', label: 'Ohne Formatierung einfügen' }, { role: 'selectAll', label: 'Alles auswählen' });
      gap();
    } else if (params.selectionText.trim()) {
      const text = params.selectionText.trim();
      items.push({ role: 'copy', label: 'Kopieren' }, { label: `Nach „${text.length > 30 ? `${text.slice(0, 30)}…` : text}“ suchen`, click: () => void this.#newTab(SEARCH[this.data.settings.value.search] + encodeURIComponent(text.slice(0, 500)), { after: tab }) });
      gap();
    }
    items.push(
      { label: 'Zurück', enabled: wc.navigationHistory.canGoBack(), click: () => this.#go('back') },
      { label: 'Vorwärts', enabled: wc.navigationHistory.canGoForward(), click: () => this.#go('forward') },
      { label: 'Neu laden', click: () => this.#go('reload') },
      { type: 'separator' },
      { label: 'Untersuchen', click: () => wc.inspectElement(params.x, params.y) },
    );
    Menu.buildFromTemplate(items).popup({ window: this.window });
  }

  #tabMenu(tab: Tab): void {
    if (!this.window) return;
    const muted = !!tab.contents?.isAudioMuted();
    Menu.buildFromTemplate([
      { label: 'Neu laden', enabled: !!tab.contents, click: () => tab.contents?.reload() },
      { label: 'Duplizieren', enabled: !!tab.url, click: () => void this.#newTab(tab.url, { after: tab }) },
      { label: muted ? 'Ton einschalten' : 'Stummschalten', enabled: !!tab.contents, click: () => (tab.contents?.setAudioMuted(!muted), this.#push()) },
      { label: 'Für Eddie freigeben', type: 'checkbox', checked: this.bridge.isShared(tab), enabled: this.#deps.link.connected, click: (item) => this.#share(tab, item.checked) },
      { type: 'separator' },
      { label: 'Tab schließen', click: () => this.#closeTab(tab) },
      { label: 'Andere Tabs schließen', enabled: this.#tabs.length > 1, click: () => [...this.#tabs].filter((t) => t !== tab).forEach((t) => this.#closeTab(t)) },
    ]).popup({ window: this.window });
  }

  #menu(at?: { x: number; y: number }): void {
    if (!this.window) return;
    const tab = this.#current();
    const settings = this.data.settings.value;
    const set = (patch: Partial<WebSettings>) => {
      Object.assign(settings, patch);
      this.data.settings.save();
      for (const t of this.#tabs) if (t.view) void this.#sync(t);
      this.#push();
    };
    Menu.buildFromTemplate([
      { label: 'Neuer Tab', accelerator: 'Ctrl+T', registerAccelerator: false, click: () => void this.#newTab() },
      { label: 'Neuer Tab für Eddie (seine Anmeldungen)', enabled: this.#deps.link.connected, click: () => void this.#newTab(undefined, { owner: 'eddie' }) },
      { label: 'Geschlossenen Tab öffnen', accelerator: 'Ctrl+Shift+T', registerAccelerator: false, enabled: !!this.#closed.length, click: () => this.#reopen() },
      { type: 'separator' },
      { label: 'Verlauf', accelerator: 'Ctrl+H', registerAccelerator: false, click: () => this.#command('history') },
      { label: 'Lesezeichen', click: () => this.#command('bookmarks') },
      { label: 'Downloads', accelerator: 'Ctrl+J', registerAccelerator: false, click: () => this.#command('downloads') },
      { type: 'separator' },
      { label: 'Auf der Seite suchen', accelerator: 'Ctrl+F', registerAccelerator: false, enabled: !!tab?.contents, click: () => this.#command('find') },
      { label: 'Drucken …', accelerator: 'Ctrl+P', registerAccelerator: false, enabled: !!tab?.contents, click: () => tab?.contents?.print() },
      {
        label: `Zoom (${Math.round((tab?.contents?.getZoomFactor() ?? 1) * 100)} %)`,
        submenu: [
          { label: 'Vergrößern', accelerator: 'Ctrl+Plus', registerAccelerator: false, click: () => tab && this.#zoom(tab, 0.5) },
          { label: 'Verkleinern', accelerator: 'Ctrl+-', registerAccelerator: false, click: () => tab && this.#zoom(tab, -0.5) },
          { label: 'Zurücksetzen', accelerator: 'Ctrl+0', registerAccelerator: false, click: () => tab && this.#zoom(tab, 0) },
        ],
      },
      { type: 'separator' },
      {
        label: 'Suchmaschine',
        submenu: [
          { label: 'Google', type: 'radio', checked: settings.search === 'google', click: () => set({ search: 'google' }) },
          { label: 'DuckDuckGo', type: 'radio', checked: settings.search === 'duckduckgo', click: () => set({ search: 'duckduckgo' }) },
        ],
      },
      {
        label: 'Eddie sieht',
        enabled: this.#deps.link.connected,
        submenu: [
          { label: 'Nur seine und freigegebene Tabs', type: 'radio', checked: settings.eddieSees === 'shared', click: () => set({ eddieSees: 'shared' }) },
          { label: 'Alle Tabs, außer Bank- und Bezahlseiten', type: 'radio', checked: settings.eddieSees === 'all', click: () => set({ eddieSees: 'all' }) },
        ],
      },
      { type: 'separator' },
      { label: 'Als Standardbrowser festlegen …', enabled: process.platform === 'win32' && app.isPackaged && !this.#deps.testing, click: () => void this.makeDefault() },
      { label: 'Browserdaten löschen …', click: () => void this.#clear() },
      { label: 'Entwicklerwerkzeuge', accelerator: 'F12', registerAccelerator: false, enabled: !!tab?.contents, click: () => tab?.contents?.openDevTools({ mode: 'detach' }) },
    ]).popup({ window: this.window, ...(at ?? {}) });
  }

  async makeDefault(): Promise<void> {
    await registerBrowser(process.execPath);
    await shell.openExternal(DEFAULT_APPS);
  }

  async #clear(): Promise<void> {
    if (!this.#confirm('Browserdaten löschen?', 'Verlauf, Cookies und Zwischenspeicher werden gelöscht. Du bist danach überall abgemeldet. Lesezeichen und gespeicherte Passwörter bleiben.', 'Löschen')) return;
    for (const owner of ['user', 'eddie'] as const) {
      const ses = this.#profile(owner);
      await ses.clearStorageData();
      await ses.clearCache();
    }
    this.data.history.value = [];
    this.data.history.save();
    this.#closed = [];
    this.#go('reload');
    this.#push();
  }

  /* ---------- Oberfläche ---------- */

  /** Was die Leiste einer Quelle zeigt. */
  sourceState() {
    const key = this.#sourceKey;
    const tab = this.#current();
    const wc = tab?.contents;
    return {
      key,
      url: tab?.url ?? '',
      title: tab ? shownTitle(tab) : '',
      error: tab?.error ?? '',
      loading: !!tab?.loading,
      canBack: !!wc?.navigationHistory.canGoBack() || this.#tabs.filter((t) => t.source === key).length > 1,
      offer: this.#offer,
      logins: this.#logins.url === (tab?.url ?? '') ? this.#logins.list : [],
      shared: !!tab && this.bridge.isShared(tab),
    };
  }

  state() {
    const tab = this.#current();
    const wc = tab?.contents;
    return {
      tabs: this.#own().map((t) => ({
        id: t.id,
        title: shownTitle(t),
        url: t.url,
        icon: t.icon,
        loading: t.loading,
        eddie: t.owner === 'eddie',
        shared: this.bridge.isShared(t),
        busy: t.busy > Date.now(),
        audible: !!t.contents?.isCurrentlyAudible(),
        muted: !!t.contents?.isAudioMuted(),
      })),
      active: this.#active,
      url: tab?.url ?? '',
      error: tab?.error ?? '',
      loading: !!tab?.loading,
      canBack: !!wc?.navigationHistory.canGoBack(),
      canForward: !!wc?.navigationHistory.canGoForward(),
      bookmarked: !!tab && this.data.bookmarked(tab.url),
      zoom: Math.round((wc?.getZoomFactor() ?? 1) * 100),
      full: !!this.window?.isFullScreen(),
      pageFull: !!tab?.fullscreen,
      downloads: this.#downloads,
      offer: this.#offer,
      logins: this.#logins.url === (tab?.url ?? '') ? this.#logins.list : [],
      eddie: this.#deps.link.connected,
      bookmarks: this.data.bookmarks.value,
      top: this.data.top(),
    };
  }

  #push(): void {
    this.#pushing ??= setTimeout(() => {
      this.#pushing = undefined;
      const win = this.window;
      if (!win || !this.#shown) return;
      if (this.#sourceKey) {
        const source = this.sourceState();
        win.setTitle(`${source.title || 'Quelle'} – Eddie`);
        return void win.webContents.send('eddie:event', 'web.source.state', source);
      }
      const state = this.state();
      win.setTitle(`${state.tabs.find((t) => t.id === state.active)?.title ?? 'Neuer Tab'} – Eddie`);
      win.webContents.send('eddie:event', 'web.state', state);
    }, 30);
  }

  #measured(p: any) {
    const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
    return { x: n(p.x), y: n(p.y), width: n(p.width), height: n(p.height), visible: p.visible !== false };
  }

  /**
   * Die Seite einer Quelle. Sie bleibt, wie man sie verlassen hat; steht der Tab inzwischen auf einer anderen Website
   * (weil Eddie darin gearbeitet hat), geht er zurück auf die Seite der Quelle.
   */
  #openSource(key: string, url: string, eddie: boolean): void {
    if (!/^[\w-]{1,80}$/.test(key) || !/^https?:\/\//i.test(url)) throw new Error('Diese Seite kann ich nicht öffnen.');
    this.#profile();
    let tab = this.#sourceTab(key);
    if (!tab) {
      tab = new Tab(++this.#next, eddie ? 'eddie' : 'user');
      tab.source = key;
      this.#tabs.push(tab);
    }
    const changed = this.#homes.get(key) !== undefined && this.#homes.get(key) !== url;
    this.#homes.set(key, url);
    if (changed || !tab.url || siteOf(tab.url) !== siteOf(url)) this.#load(tab, url);
    else if (!tab.view) this.#load(tab, tab.url);
  }

  /** Befehle aus der Leiste des Browsers. */
  async action(name: string, p: any): Promise<unknown> {
    const tab = this.#tab(p.id) ?? this.#current();
    switch (name) {
      case 'web.state':
        void this.#refreshLogins();
        return this.state();
      case 'web.bounds': {
        const wasSource = !!this.#sourceKey;
        this.#sourceKey = '';
        this.#area = this.#measured(p);
        return this.#shown && !wasSource ? this.#layout() : this.#enter();
      }
      case 'web.leave':
        // die Ansicht einer Quelle meldet sich selbst ab; der Browser darf sie nicht mitnehmen
        return this.#sourceKey ? undefined : this.#leave();
      case 'web.source.open':
        return this.#openSource(String(p.key ?? ''), String(p.url ?? ''), p.eddie === true);
      case 'web.source.bounds': {
        const key = String(p.key ?? '');
        if (!this.#sourceTab(key)) return;
        const fresh = this.#sourceKey !== key || !this.#shown;
        this.#sourceKey = key;
        this.#shown = true;
        this.#area = this.#measured(p);
        this.#layout();
        if (!fresh) return;
        if (this.window?.isFocused()) this.#current()?.contents?.focus();
        void this.#refreshLogins();
        return this.#push();
      }
      case 'web.source.leave':
        return this.#sourceKey === String(p.key ?? '') ? this.#leave() : undefined;
      case 'web.source.state':
        return this.sourceState();
      case 'web.source.back': {
        const front = this.#current();
        if (!this.#sourceKey || !front) return;
        const history = front.contents?.navigationHistory;
        if (history?.canGoBack()) return history.goBack();
        if (this.#tabs.filter((t) => t.source === this.#sourceKey).length > 1) this.#closeTab(front);
        return;
      }
      case 'web.source.reload':
        return this.#sourceKey ? this.#go('reload') : undefined;
      case 'web.source.home': {
        const front = this.#current();
        const home = this.#homes.get(this.#sourceKey);
        if (front && home) this.#load(front, home);
        return front?.contents?.focus();
      }
      case 'web.source.close': {
        const key = String(p.key ?? '');
        if (this.#sourceKey === key) this.#leave();
        for (const gone of this.#tabs.filter((t) => t.source === key)) this.#closeTab(gone);
        this.#homes.delete(key);
        return;
      }
      case 'web.new':
        return void this.#newTab(p.url ? String(p.url) : undefined, p.eddie === true ? { owner: 'eddie' } : {});
      case 'web.activate':
        return this.#activate(Number(p.id));
      case 'web.close':
        return tab && this.#closeTab(tab);
      case 'web.navigate':
        if (tab) this.#load(tab, String(p.input ?? ''));
        return tab?.contents?.focus();
      case 'web.back':
      case 'web.forward':
      case 'web.reload':
      case 'web.stop':
        return this.#go(name.slice(4) as 'back');
      case 'web.complete':
        return complete(String(p.typed ?? ''), this.data.history.value);
      case 'web.share':
        return tab && this.#share(tab, p.on === true);
      case 'web.find':
        if (p.text) tab?.contents?.findInPage(String(p.text), { forward: p.forward !== false, findNext: p.next !== true });
        else tab?.contents?.stopFindInPage('clearSelection');
        return;
      case 'web.findStop':
        tab?.contents?.stopFindInPage('keepSelection');
        return tab?.contents?.focus();
      case 'web.bookmark':
        return this.#bookmark();
      case 'web.bookmark.remove':
        if (this.data.bookmarked(String(p.url))) this.data.toggleBookmark(String(p.url), '');
        return this.#push();
      case 'web.menu':
        return this.#menu(Number.isFinite(p.x) ? { x: Math.round(p.x), y: Math.round(p.y) } : undefined);
      case 'web.tabmenu':
        return tab && this.#tabMenu(tab);
      case 'web.reorder': {
        const from = this.#tabs.findIndex((t) => t.id === Number(p.id));
        if (from < 0) return;
        const [moved] = this.#tabs.splice(from, 1);
        this.#tabs.splice(Math.max(0, Math.min(this.#tabs.length, Number(p.to) || 0)), 0, moved!);
        this.#save();
        return this.#push();
      }
      case 'web.mute':
        tab?.contents?.setAudioMuted(!tab.contents.isAudioMuted());
        return this.#push();
      case 'web.zoomReset':
        return tab && this.#zoom(tab, 0);
      case 'web.history':
        return this.data.search(String(p.query ?? ''), 200);
      case 'web.history.clear':
        this.data.history.value = [];
        this.data.history.save();
        return this.#push();
      case 'web.download': {
        const download = this.#downloads.find((d) => d.id === Number(p.id));
        if (!download) return;
        if (p.what === 'cancel') return this.#items.get(download.id)?.cancel();
        // Ausführbares wird nur im Ordner gezeigt, nie direkt von hier gestartet
        if (p.what === 'open' && download.state === 'completed' && !RISKY.test(download.name)) return void shell.openPath(download.path);
        return shell.showItemInFolder(download.path);
      }
      // beantwortet wird die Frage über den Server (dort mit verschlüsseltem Tresor-Passwort, falls nötig)
      case 'web.offerDone':
        this.#offer = null;
        this.#push();
        return this.#refreshLogins();
      case 'web.fill':
        return this.#fill(String(p.entry));
      case 'web.vaultChanged':
        return this.#refreshLogins();
      default:
        throw new Error(`Unbekannt: ${name}`);
    }
  }
}
