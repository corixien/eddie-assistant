/**
 * „Fragen“: claude.ai, eingebettet in die Randleiste oder in die große App. Die Chats liegen damit ganz gewöhnlich in
 * deiner Liste bei claude.ai. Es ist dein Browserprofil, ohne Vorladeskript und nicht als Tab angemeldet: Eddies
 * Browserwerkzeuge sehen und bedienen die Seite nicht. Abgeschickt wird nur von Hand.
 */
import { Menu, WebContentsView, nativeTheme, type BrowserWindow, type Session } from 'electron';
import { appLink, isSignIn, newChat } from './quick-urls.ts';

/** So lange gehört die nächste Frage noch zum selben Chat */
export const QUICK_IDLE = 20 * 60_000;

export interface QuickState {
  loading: boolean;
  failed: boolean;
  /** ein kurzer Hinweis über der Seite */
  hint: string;
}

/** Die Fläche, die das Fenster für die Seite frei hält. */
export interface QuickArea {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export interface QuickDeps {
  /** das Fenster, in dem die Seite sitzt */
  host(): BrowserWindow | null;
  session(): Session;
  base: string;
  /** Links, die nicht zur Seite gehören, und claude:// */
  open(url: string): void;
  push(state: QuickState): void;
  /** Strg+W in der Seite */
  close(): void;
}

export class Quick {
  #deps: QuickDeps;
  #view: WebContentsView | null = null;
  #host: BrowserWindow | null = null;
  #visible = false;
  #wanted = false;
  #hiddenAt = 0;
  #hinting: ReturnType<typeof setTimeout> | undefined;
  #popups = new Set<BrowserWindow>();
  state: QuickState = { loading: true, failed: false, hint: '' };

  constructor(deps: QuickDeps) {
    this.#deps = deps;
  }

  /** Läuft gerade eine Anmeldung in einem eigenen Fensterchen? Dann darf nichts zuklappen. */
  get signingIn(): boolean {
    return this.#popups.size > 0;
  }

  /** die eingebettete Seite, für Tests */
  get view(): WebContentsView | null {
    return this.#view;
  }

  /** ihre Adresse */
  get url(): string {
    return this.#view?.webContents.getURL() ?? '';
  }

  /** Ein neuer Chat, in dem der Text schon im Feld steht. */
  ask(text: string): void {
    if (this.#ensure()) this.#load(newChat(this.#deps.base, text));
  }

  /** Das Gespräch, das gerade offen ist; ein leerer neuer Chat zählt nicht. */
  get talk(): string {
    const url = this.url;
    return this.#wanted && url.startsWith(`${this.#deps.base}/`) && !url.startsWith(`${this.#deps.base}/new`) ? url : '';
  }

  /** Ein Gespräch aus dem anderen Fenster hier weiterführen. */
  take(url: string): void {
    if (url && this.#ensure()) this.#load(url);
  }

  /** Das Fenster sagt, wo die Seite hingehört und ob sie zu sehen sein soll. */
  place(area: QuickArea): void {
    // erst anlegen, wenn sie wirklich gebraucht wird
    if (!area.visible && !this.#view) return;
    const view = this.#ensure();
    if (!view) return;
    this.#wanted = area.visible;
    if (area.width > 0 && area.height > 0) view.setBounds({ x: Math.round(area.x), y: Math.round(area.y), width: Math.round(area.width), height: Math.round(area.height) });
    // nach einer Pause beginnt eine neue Frage
    if (area.visible && !this.#visible && this.#hiddenAt && Date.now() - this.#hiddenAt > QUICK_IDLE) this.#load(newChat(this.#deps.base));
    if (area.visible) this.#hiddenAt = 0;
    this.#show();
  }

  hide(): void {
    this.#wanted = false;
    this.#show();
  }

  fresh(): void {
    if (!this.#view) return;
    this.#load(newChat(this.#deps.base));
    this.focus();
  }

  retry(): void {
    const url = this.url;
    this.#load(url.startsWith(this.#deps.base) ? url : newChat(this.#deps.base));
  }

  /** Das offene Gespräch in der Claude-App weiterführen. */
  toApp(): void {
    this.#deps.open(appLink(this.url, this.#deps.base));
  }

  focus(): void {
    if (this.#visible && this.#host?.isFocused()) this.#view?.webContents.focus();
  }

  hint(text: string): void {
    clearTimeout(this.#hinting);
    this.#set({ hint: text });
    this.#hinting = setTimeout(() => this.#set({ hint: '' }), 6000);
  }

  /** Das Fenster ist weg: Die Seite geht mit. */
  dispose(): void {
    clearTimeout(this.#hinting);
    const view = this.#view;
    this.#view = null;
    this.#host = null;
    this.#visible = false;
    this.#wanted = false;
    this.#hiddenAt = 0;
    this.#popups.clear();
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  }

  #set(patch: Partial<QuickState>): void {
    this.state = { ...this.state, ...patch };
    this.#show();
    this.#deps.push(this.state);
  }

  /** Die Seite liegt über dem Fenster: Solange sie nichts zeigt, ist sie weg und das Fenster erklärt, warum. */
  #show(): void {
    const view = this.#view;
    if (!view) return;
    const visible = this.#wanted && !this.state.loading && !this.state.failed;
    if (visible === this.#visible) return;
    this.#visible = visible;
    if (!visible) {
      // sonst tippt man in die unsichtbare Seite hinein
      if (view.webContents.isFocused()) this.#host?.webContents.focus();
      if (!this.#wanted) this.#hiddenAt = Date.now();
    }
    view.setVisible(visible);
    if (visible) this.focus();
  }

  #load(url: string): void {
    const view = this.#view;
    if (!view) return;
    if (this.state.failed || !view.webContents.getURL()) this.#set({ loading: true, failed: false });
    // Fehler meldet did-fail-load; das Versprechen braucht sie nicht noch einmal
    void view.webContents.loadURL(url).catch(() => {});
  }

  #ensure(): WebContentsView | null {
    if (this.#view) return this.#view;
    const host = this.#deps.host();
    if (!host || host.isDestroyed()) return null;
    const view = new WebContentsView({ webPreferences: { session: this.#deps.session(), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true } });
    this.#view = view;
    this.#host = host;
    this.#visible = false;
    this.state = { loading: true, failed: false, hint: '' };
    view.setVisible(false);
    view.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#0a0a0b' : '#ffffff');
    view.setBorderRadius(17);
    host.contentView.addChildView(view);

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
      if (isSignIn(url)) return { action: 'allow', overrideBrowserWindowOptions: { parent: host, width: 480, height: 660, autoHideMenuBar: true, alwaysOnTop: true } };
      if (/^https?:\/\//i.test(url)) this.#deps.open(url);
      return { action: 'deny' };
    });
    contents.on('did-create-window', (popup) => {
      this.#popups.add(popup);
      popup.on('closed', () => this.#popups.delete(popup));
    });
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.control || input.alt) return;
      if (input.key.toLowerCase() === 'w') (event.preventDefault(), this.#deps.close());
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
      Menu.buildFromTemplate(items).popup({ window: host });
    });
    this.#load(newChat(this.#deps.base));
    return view;
  }
}
