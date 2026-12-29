/**
 * „Fragen“: claude.ai in einem kleinen Fenster, für die schnelle Frage zwischendurch. Die Chats liegen damit ganz
 * gewöhnlich in deiner Liste bei claude.ai. Es ist dein Browserprofil, ohne Vorladeskript und nicht als Tab
 * angemeldet: Eddie kann das Fenster weder sehen noch bedienen. Abgeschickt wird nur von Hand.
 */
import { BrowserWindow, Menu, WebContentsView, type Rectangle, type Session } from 'electron';
import { appLink, isSignIn, newChat } from './quick-urls.ts';

/** Höhe der Kopfzeile, die das Fenster selbst zeichnet */
export const HEADER = 48;
/** So lange gehört die nächste Frage noch zum selben Chat */
export const QUICK_IDLE = 20 * 60_000;

export interface QuickState {
  loading: boolean;
  failed: boolean;
  pinned: boolean;
  /** ein kurzer Hinweis in der Kopfzeile */
  hint: string;
}

export interface QuickDeps {
  /** das Fenster mit der Kopfzeile */
  create(bounds: Rectangle): BrowserWindow;
  session(): Session;
  base: string;
  /** wo es ohne gemerkte Größe aufgeht */
  place(): Rectangle;
  saved(): Rectangle | null;
  save(bounds: Rectangle): void;
  /** Links, die nicht zum Fenster gehören, und claude:// */
  open(url: string): void;
  push(state: QuickState): void;
  quitting(): boolean;
}

export class Quick {
  #deps: QuickDeps;
  #win: BrowserWindow | null = null;
  #view: WebContentsView | null = null;
  #hiddenAt = 0;
  #keep: ReturnType<typeof setTimeout> | undefined;
  #hinting: ReturnType<typeof setTimeout> | undefined;
  state: QuickState = { loading: true, failed: false, pinned: false, hint: '' };

  constructor(deps: QuickDeps) {
    this.#deps = deps;
  }

  get window(): BrowserWindow | null {
    return this.#win && !this.#win.isDestroyed() ? this.#win : null;
  }

  /** Zeigen; mit Text steht er in einem neuen Chat im Feld. */
  show(text = ''): void {
    const fresh = !this.window;
    const win = this.window ?? this.#create();
    const idle = !!this.#hiddenAt && Date.now() - this.#hiddenAt > QUICK_IDLE;
    if (text || fresh || idle) this.#load(newChat(this.#deps.base, text));
    this.#hiddenAt = 0;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    this.#view?.webContents.focus();
  }

  toggle(): void {
    const win = this.window;
    if (win?.isVisible() && win.isFocused()) this.hide();
    else this.show();
  }

  hide(): void {
    const win = this.window;
    if (!win?.isVisible()) return;
    this.#hiddenAt = Date.now();
    win.hide();
  }

  fresh(): void {
    this.#load(newChat(this.#deps.base));
    this.#view?.webContents.focus();
  }

  retry(): void {
    const url = this.#view?.webContents.getURL();
    this.#load(url?.startsWith(this.#deps.base) ? url : newChat(this.#deps.base));
  }

  /** Das offene Gespräch in der Claude-App weiterführen. */
  toApp(): void {
    this.#deps.open(appLink(this.#view?.webContents.getURL() ?? '', this.#deps.base));
    this.hide();
  }

  hint(text: string): void {
    clearTimeout(this.#hinting);
    this.#set({ hint: text });
    this.#hinting = setTimeout(() => this.#set({ hint: '' }), 6000);
  }

  pin(): void {
    this.state.pinned = !this.state.pinned;
    this.window?.setAlwaysOnTop(this.state.pinned);
    this.#deps.push(this.state);
  }

  /** Adresse der Seite, für Tests */
  get url(): string {
    return this.#view?.webContents.getURL() ?? '';
  }

  #set(patch: Partial<QuickState>): void {
    this.state = { ...this.state, ...patch };
    // die Seite liegt über dem Fenster: solange sie nichts zeigt, ist sie weg und die Kopfzeile erklärt es
    this.#view?.setVisible(!this.state.loading && !this.state.failed);
    this.#deps.push(this.state);
  }

  #load(url: string): void {
    const view = this.#view;
    if (!view) return;
    if (this.state.failed || !view.webContents.getURL()) this.#set({ loading: true, failed: false });
    // Fehler meldet did-fail-load; das Versprechen braucht sie nicht noch einmal
    void view.webContents.loadURL(url).catch(() => {});
  }

  #layout(): void {
    const win = this.window;
    if (!win || !this.#view) return;
    const { width, height } = win.getContentBounds();
    this.#view.setBounds({ x: 0, y: HEADER, width, height: Math.max(0, height - HEADER) });
  }

  #create(): BrowserWindow {
    const win = this.#deps.create(this.#deps.saved() ?? this.#deps.place());
    this.#win = win;
    this.state = { loading: true, failed: false, pinned: false, hint: '' };
    const view = new WebContentsView({ webPreferences: { session: this.#deps.session(), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true } });
    this.#view = view;
    view.setVisible(false);
    view.setBackgroundColor(win.getBackgroundColor());
    win.contentView.addChildView(view);
    this.#layout();

    const contents = view.webContents;
    // nach einem Fehler meldet Chromium auch seine eigene Fehlerseite als „geladen“: das zählt nicht
    let broken = false;
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument && !details.url.startsWith('chrome-error:')) broken = false;
    });
    contents.on('did-fail-load', (_e, code, _text, _url, mainFrame) => {
      // -3: abgebrochen, weil eine andere Seite geladen wird
      if (!mainFrame || code === -3) return;
      broken = true;
      this.#set({ loading: false, failed: true });
    });
    contents.on('did-finish-load', () => !broken && this.#set({ loading: false, failed: false }));
    contents.on('render-process-gone', () => this.#set({ loading: false, failed: true }));
    contents.on('will-navigate', (event, url) => {
      if (!url.startsWith('https://') && !url.startsWith(this.#deps.base)) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (isSignIn(url)) return { action: 'allow', overrideBrowserWindowOptions: { width: 480, height: 660, autoHideMenuBar: true, alwaysOnTop: this.state.pinned } };
      if (/^https?:\/\//i.test(url)) this.#deps.open(url);
      return { action: 'deny' };
    });
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.control || input.alt) return;
      if (input.key.toLowerCase() === 'w') (event.preventDefault(), this.hide());
      else if (input.key.toLowerCase() === 'n') (event.preventDefault(), this.fresh());
    });
    contents.on('context-menu', (_e, params) => {
      const flags = params.editFlags;
      const items: Electron.MenuItemConstructorOptions[] = [
        ...params.dictionarySuggestions.slice(0, 4).map((word) => ({ label: word, click: () => contents.replaceMisspelling(word) })),
        ...(params.dictionarySuggestions.length ? [{ type: 'separator' as const }] : []),
        ...(params.isEditable ? [{ role: 'cut' as const, label: 'Ausschneiden', enabled: flags.canCut }] : []),
        { role: 'copy', label: 'Kopieren', enabled: flags.canCopy },
        ...(params.isEditable ? [{ role: 'paste' as const, label: 'Einfügen', enabled: flags.canPaste }] : []),
        { role: 'selectAll', label: 'Alles auswählen' },
      ];
      Menu.buildFromTemplate(items).popup({ window: win });
    });

    const remember = () => {
      clearTimeout(this.#keep);
      this.#keep = setTimeout(() => win.isDestroyed() || win.isMinimized() || this.#deps.save(win.getBounds()), 400);
    };
    // Windows nimmt „immer vorne“ nur sicher an, wenn das Fenster gerade dran ist
    win.on('focus', () => this.state.pinned && !win.isAlwaysOnTop() && win.setAlwaysOnTop(true));
    win.on('resize', () => (this.#layout(), remember()));
    win.on('move', remember);
    win.on('close', (event) => {
      if (this.#deps.quitting()) return;
      event.preventDefault();
      this.hide();
    });
    win.on('closed', () => {
      clearTimeout(this.#keep);
      this.#win = null;
      this.#view = null;
    });
    return win;
  }
}
