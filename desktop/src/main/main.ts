import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, clipboard, ClipboardItem, desktopCapturer, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, safeStorage, screen, session, shell, Tray, type IpcMainInvokeEvent } from 'electron';
import { normalizeAvatar } from '../../../shared/avatar.ts';
import { Connection, normalizeUrl, pairDevice, parsePairLink, type ConnectionState } from './connection.ts';
import { bitmapAvatar } from './icon.ts';
import { APP_ID, brandShortcuts, brandWindow, iconFile, TESTING, TOAST_CLSID } from './brand.ts';
import { PcControl, type PcRequest } from './pc-control.ts';
import { maxWidth, screenInput, waitTime, type ScreenInput } from '../../../shared/screen.ts';
import { claudeExecutable, home, ServerHost, serverSettings } from './server-host.ts';
import { Store, type DesktopSettings } from './store.ts';
import { createVoiceo } from './voiceo.ts';
import { Quick } from './quick.ts';
import { appLink, CLAUDE, newChat } from './quick-urls.ts';
import { catchReturn } from './signin.ts';
import { urlFromArgs } from './web/data.ts';
import { BrowserHost } from './web/host.ts';
import { KeeperLink } from './web/link.ts';

const dist = dirname(fileURLToPath(import.meta.url));
const assets = join(dist, '..', 'assets');
const page = pathToFileURL(join(dist, 'renderer', 'index.html')).href;

/** Für Tests: anderer Ordner, damit nichts Echtes angefasst wird */
if (process.env.EDDIE_DESKTOP_DATA) app.setPath('userData', process.env.EDDIE_DESKTOP_DATA);
app.setAppUserModelId(APP_ID);
if (process.platform === 'win32') app.setToastActivatorCLSID(TOAST_CLSID);
if (!app.requestSingleInstanceLock()) app.quit();
// Eddies Tabs auf der Werkbank außerhalb des Bildschirms müssen weiterzeichnen, sonst kann er sie nicht bedienen
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

let store: Store;
let connection: Connection | null = null;
let pc: PcControl;
let host: ServerHost;
let tray: Tray | null = null;
let dock: BrowserWindow | null = null;
let main: BrowserWindow | null = null;
let approve: BrowserWindow | null = null;
let state: ConnectionState = 'offline';
/** Er wird gerade versetzt: Das Fenster füllt so lange den Bildschirm. */
let floating = false;
let landing: ReturnType<typeof setTimeout> | undefined;
let dictating = false;
let quitting = false;
let local: import('./local-claude.ts').LocalClaude | null = null;
let web: BrowserHost;
/** „Fragen“ sitzt in der Randleiste und in der großen App, je mit eigener Seite und derselben Anmeldung */
let quicks: { dock: Quick; main: Quick };
const localApprovals = new Map<string, { title: string; detail: string; resolve: (ok: boolean) => void }>();
let serverApprovals: { id: string; title: string; detail: string; canRemember: boolean }[] = [];

const windows = () => [dock, main, approve].filter((w): w is BrowserWindow => !!w && !w.isDestroyed());
const send = (name: string, data?: unknown) => {
  for (const w of windows()) w.webContents.send('eddie:event', name, data);
};

function publicState() {
  const s = store.value;
  return {
    mode: s.mode,
    url: s.url,
    connection: state,
    deviceName: s.deviceName || hostname(),
    pinned: s.pinned,
    autostart: s.autostart,
    allowControl: s.allowControl,
    allowRemote: s.allowRemote,
    backupCopy: s.backupCopy,
    lastBackup: s.lastBackup,
    localModel: s.localModel,
    localAsk: s.localAsk,
    quickInApp: s.quickInApp,
    avatar: s.avatar,
    dockVisible: s.dock.visible,
    hosting: { running: host.running, error: host.error },
    lan: serverSettings().host === '0.0.0.0',
    version: app.getVersion(),
  };
}
const pushState = () => send('state', publicState());

const pendingApprovals = () => [
  ...serverApprovals.map((a) => ({ ...a, local: false })),
  ...[...localApprovals].map(([id, a]) => ({ id, title: a.title, detail: a.detail, canRemember: false, local: true })),
];

/** Eddies Figur als Symbol für Infobereich, Fenster und Meldungen. */
function figure(size: number) {
  return nativeImage.createFromBitmap(bitmapAvatar(store.value.avatar, size), { width: size, height: size });
}

function createWindow(view: string, options: Electron.BrowserWindowConstructorOptions): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    backgroundColor: options.transparent ? '#00000000' : nativeTheme.shouldUseDarkColors ? '#0a0a0b' : '#f5f5f6',
    icon: figure(64),
    ...options,
    webPreferences: { preload: join(dist, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  brandWindow(win, iconFile(store.value.avatar));
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  void win.loadURL(`${page}?view=${view}`);
  return win;
}

/* ---------- Dock an der Kante ---------- */

const DOCK_WIDTH = 440;
const DOCK_HEIGHT = 690;
/** So weit ist die Mitte des Reiters von der Kante; so viel Platz braucht er nach oben und unten. */
const DOCK_DROP = 29;
const DOCK_MARGIN = 104;
let chatOpen = false;

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), b);

/** Ein Fenster fester Größe an der Kante; `tab` ist die Höhe des Reiters darin. */
function dockLayout() {
  const area = screen.getPrimaryDisplay().workArea;
  const { edge, y } = store.value.dock;
  const width = Math.min(DOCK_WIDTH, area.width);
  const height = Math.min(DOCK_HEIGHT, area.height);
  const center = clamp(y ?? area.y + Math.round(area.height * 0.45), area.y + DOCK_MARGIN, area.y + area.height - DOCK_MARGIN);
  const top = clamp(Math.round(center - height / 2), area.y, area.y + area.height - height);
  return { edge, tab: center - top, bounds: { x: edge === 'left' ? area.x : area.x + area.width - width, y: top, width, height } };
}

/** Zurück auf die feste Größe an der Kante. */
function land(): void {
  clearTimeout(landing);
  floating = false;
  dock?.setOpacity(0);
  placeDock();
}

function placeDock(): void {
  if (!dock || dock.isDestroyed() || floating) return;
  const layout = dockLayout();
  dock.setBounds(layout.bounds);
  dock.webContents.send('eddie:event', 'dock', { edge: layout.edge, tab: layout.tab });
}

function createDock(): void {
  dock = createWindow('dock', { ...dockLayout().bounds, frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, maximizable: false, minimizable: false, fullscreenable: false, title: 'Eddie' });
  dock.setAlwaysOnTop(true, 'screen-saver');
  // alles außerhalb der Form lässt Klicks durch; wo der Zeiger ist, sagt ihm watchPointer
  passThrough(true);
  dock.on('blur', () =>
    // kurz warten: ein Dateidialog sperrt das Fenster, eine Anmeldung nimmt ihm nur den Fokus
    setTimeout(() => {
      if (!dock || dock.isDestroyed() || dock.isFocused() || !dock.isEnabled() || quicks?.dock.signingIn) return;
      // Beim Diktieren oder angeheftet bleibt der Chat offen
      if (chatOpen && !store.value.pinned && !dictating) toggleChat(false);
    }, 120),
  );
  dock.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      toggleChat(false);
    }
  });
  dock.once('ready-to-show', () => store.value.dock.visible && dock?.showInactive());
}

function toggleChat(open = !chatOpen): void {
  if (!dock || dock.isDestroyed() || floating) return;
  const was = chatOpen;
  chatOpen = open;
  dock.webContents.send('eddie:event', 'dock.open', { open });
  if (open) {
    dock.show();
    dock.focus();
    dock.webContents.send('eddie:event', 'focus-input');
  } else if (was) {
    // Fokus zurück an das Programm davor, danach die ausgeblendete Figur verstecken
    dock.blur();
    if (!store.value.dock.visible) setTimeout(() => !chatOpen && dock?.hide(), 450);
  }
}

/* ---------- Bildschirmfoto mit Ausschnitt ---------- */

let snip: BrowserWindow | null = null;
let snipShot = '';
/** Wohin das Bild soll, und was dafür gerade ausgeblendet ist. */
let snipToMain = false;
/** aus „Fragen“ heraus gestartet: dann geht das Bild nur dorthin */
let snipFromQuick = false;
let snipHidden: BrowserWindow[] = [];
let attachments: string[] = [];

async function startSnip(fromQuick = false): Promise<void> {
  if (snip) return snip.focus();
  snipToMain = !!main && !main.isDestroyed() && main.isFocused();
  snipFromQuick = fromQuick;
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  // Eddie selbst soll nicht im Bild stehen
  snipHidden = windows().filter((w) => w.isVisible());
  for (const w of snipHidden) w.hide();
  const restore = () => {
    for (const w of snipHidden) if (!w.isDestroyed()) w.showInactive();
    snipHidden = [];
  };
  try {
    await new Promise((r) => setTimeout(r, 280));
    const thumbnailSize = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) throw new Error('Kein Bild vom Bildschirm');
    snipShot = source.thumbnail.toDataURL();
    snip = createWindow('snip', { ...display.bounds, frame: false, resizable: false, movable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, fullscreenable: false, title: 'Bildschirmfoto' });
    snip.setAlwaysOnTop(true, 'screen-saver');
    snip.setBounds(display.bounds);
    snip.once('ready-to-show', () => {
      snip?.show();
      snip?.focus();
    });
    snip.on('closed', () => {
      snip = null;
      snipShot = '';
      restore();
    });
  } catch (error) {
    restore();
    notify('Bildschirmfoto', (error as Error).message);
  }
}

/** Gleich an Eddie senden oder an die Eingabe hängen; dann zeigt sich der Chat. */
function finishSnip(p: Record<string, unknown>): void {
  const data = typeof p.data === 'string' ? p.data : '';
  const text = typeof p.text === 'string' ? p.text.slice(0, 4000) : '';
  snip?.close();
  if (!data) return;
  if (p.quick) return void snipToQuick(data, snipToMain).catch((error: Error) => notify('Bildschirmfoto', error.message));
  if (p.send) {
    if (!connection) return notify('Bildschirmfoto', 'Eddie ist nicht verbunden.');
    // nicht auf die Antwort warten: der Chat soll sie beim Entstehen zeigen
    connection.call('chat.send', { text: text || 'Was siehst du hier?', via: 'screen', images: [{ data, mediaType: 'image/jpeg' }] }, SLOW['chat.send'] ?? 600_000).catch((error: Error) => {
      notify('Bildschirmfoto', error.message);
      attachments = [...attachments, data].slice(-4);
      (snipToMain ? main : dock)?.webContents.send('eddie:event', 'attach', { text });
    });
  } else {
    attachments = [...attachments, data].slice(-4);
  }
  if (snipToMain) openMain('chat');
  else toggleChat(true);
  const target = snipToMain ? main : dock;
  if (attachments.length) {
    target?.webContents.send('eddie:event', 'attach', { text });
  }
}

/* ---------- Klicks durchlassen, wo nichts von Eddie ist ---------- */

// Ohne `forward`: Electron hängt dafür unter Windows einen systemweiten Maus-Hook ein, und der Zeiger wartet dann bei
// jeder Bewegung auf Eddie. Stattdessen fragt Eddie selbst, wo der Zeiger ist, und sagt es dem Randfenster.
let passing = true;
let pointed = '';
let hovering = false;

function passThrough(on: boolean): void {
  passing = on;
  pointed = '';
  dock?.setIgnoreMouseEvents(on);
}

function watchPointer(): void {
  let wait = 150;
  if (dock && !dock.isDestroyed() && dock.isVisible() && !floating) {
    const at = screen.getCursorScreenPoint();
    const bounds = dock.getBounds();
    const x = at.x - bounds.x;
    const y = at.y - bounds.y;
    const inside = x >= 0 && y >= 0 && x < bounds.width && y < bounds.height;
    // in der Nähe öfter, weit weg selten
    if (x > -160 && y > -160 && x < bounds.width + 160 && y < bounds.height + 160) wait = 30;
    // nimmt das Fenster selbst Klicks an, hat es echte Mausereignisse; nur das Verlassen wird ihm nachgereicht
    if (inside && passing && `${x},${y}` !== pointed) {
      pointed = `${x},${y}`;
      dock.webContents.send('eddie:event', 'pointer', { x, y });
    } else if (!inside && hovering) dock.webContents.send('eddie:event', 'pointer', null);
    hovering = inside;
  }
  setTimeout(watchPointer, wait);
}

/** Farben der Fensterknöpfe passend zum hellen oder dunklen Windows */
const overlay = () => (nativeTheme.shouldUseDarkColors ? { color: '#040405', symbolColor: '#d2d2d5', height: 36 } : { color: '#ececee', symbolColor: '#2a2a2e', height: 36 });

function openMain(view?: string): void {
  toggleChat(false);
  if (!main || main.isDestroyed()) {
    main = createWindow(view ? `app&start=${view}` : 'app', { width: 1120, height: 740, minWidth: 760, minHeight: 520, title: 'Eddie', titleBarStyle: 'hidden', titleBarOverlay: overlay() });
    web.attach(main);
    main.once('ready-to-show', () => main?.show());
    main.on('closed', () => {
      main = null;
      quicks.main.dispose();
    });
    return;
  }
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
  if (view) main.webContents.send('eddie:event', 'navigate', view);
}

function showApprovals(): void {
  if (!pendingApprovals().length) {
    approve?.hide();
    return;
  }
  // wer gerade im Chat oder in der App ist, sieht die Rückfrage dort; im Browser dagegen nicht
  if (chatOpen || (main?.isFocused() && !web.shown)) return;
  if (!approve || approve.isDestroyed()) {
    const area = screen.getPrimaryDisplay().workArea;
    approve = createWindow('approve', { width: 400, height: 300, x: area.x + area.width - 416, y: area.y + area.height - 316, frame: false, resizable: false, skipTaskbar: true, alwaysOnTop: true, title: 'Eddie fragt' });
    approve.once('ready-to-show', () => approve?.showInactive());
    approve.on('closed', () => (approve = null));
  } else approve.showInactive();
}

function notify(title: string, body: string, onClick: () => void = () => toggleChat(true)): void {
  // Testläufe melden nichts: Windows würde dafür eine Verknüpfung im Startmenü anlegen
  if (TESTING || !Notification.isSupported()) return;
  const n = new Notification({ title, body: body.slice(0, 240), icon: figure(128) });
  n.on('click', onClick);
  n.show();
}

/* ---------- Verbindung ---------- */

function disconnect(): void {
  connection?.removeAllListeners();
  connection?.stop();
  connection = null;
  state = 'offline';
  serverApprovals = [];
}

/** Schalter der App ändern, hier oder aus der Ferne. */
function applySettings(p: Record<string, unknown>): void {
  const patch: Partial<DesktopSettings> = {};
  for (const key of ['autostart', 'allowControl', 'allowRemote', 'backupCopy', 'pinned', 'quickInApp'] as const) if (typeof p[key] === 'boolean') patch[key] = p[key] as boolean;
  if (typeof p.localModel === 'string') patch.localModel = p.localModel;
  if (typeof p.dockVisible === 'boolean') {
    patch.dock = { ...store.value.dock, visible: p.dockVisible };
    if (p.dockVisible) dock?.showInactive();
    else if (!chatOpen) dock?.hide();
  }
  store.save(patch);
  if ('autostart' in patch && app.isPackaged && !TESTING) app.setLoginItemSettings({ openAtLogin: patch.autostart!, args: ['--hidden'] });
  // die Fähigkeiten werden beim Anmelden genannt; erst die Antwort abschicken, dann neu verbinden
  if ('allowControl' in patch || 'allowRemote' in patch) setTimeout(connect, 300);
  pushState();
}

let remoteSeen = 0;
/** Sagt am PC Bescheid, wenn jemand von außen zuschaut, und prüft den Schalter „Fernsteuerung“. */
function remoteBy(name = 'Ein Gerät'): void {
  if (!store.value.allowRemote) throw new Error('Die Fernsteuerung ist auf diesem PC abgeschaltet');
  if (Date.now() - remoteSeen > 5 * 60_000) notify('Fernsteuerung', `${name} sieht gerade deinen Bildschirm.`, () => openMain());
  remoteSeen = Date.now();
}

function connect(): void {
  disconnect();
  const s = store.value;
  if (s.mode === 'unset' || !s.token) return pushState();
  const url = s.mode === 'local' ? `http://127.0.0.1:${serverSettings().port}` : s.url;
  connection = new Connection({
    url,
    token: s.token,
    capabilities: () => [...(store.value.allowControl ? ['control'] : []), ...(store.value.allowRemote ? ['remote'] : [])],
    handlers: {
      'pc.do': async (request: PcRequest) => {
        if (!store.value.allowControl) throw new Error('Die PC-Bedienung ist auf diesem PC abgeschaltet');
        send('working', request.action);
        return pc.run(request);
      },
      // Fernsteuerung durch den Menschen (Handy oder anderer PC)
      'pc.screen': (p: { known?: string; max?: number; wait?: number; by?: string }) => {
        remoteBy(p.by);
        return pc.frame(p.known, maxWidth(p.max), waitTime(p.wait));
      },
      'pc.input': (p: ScreenInput & { by?: string }) => {
        remoteBy(p.by);
        return pc.remote(screenInput(p));
      },
      // die Schalter dieses PCs, vom Handy oder einem anderen Gerät aus
      'pc.settings': (p: { patch?: Record<string, unknown> | null }) => {
        const patch = p.patch;
        // Freigeben geht aus der Ferne nur beim PC, auf dem der Server selbst läuft: wer gekoppelt ist, steuert ihn ohnehin
        if (patch && store.value.mode !== 'local' && (patch.allowRemote === true || patch.allowControl === true)) throw new Error('Das lässt sich nur direkt an diesem PC einschalten.');
        if (patch) applySettings(patch);
        const s = store.value;
        return { name: s.deviceName, autostart: s.autostart, dockVisible: s.dock.visible, allowControl: s.allowControl, allowRemote: s.allowRemote, hosting: s.mode === 'local' };
      },
    },
  });
  connection.on('state', (next: ConnectionState) => {
    state = next;
    pushState();
    if (next === 'online') void onOnline();
  });
  connection.on('event', (name: string, data: any) => onEvent(name, data));
  connection.start();
}

async function onOnline(): Promise<void> {
  try {
    const today = await connection!.call<{ approvals: typeof serverApprovals }>('today.get');
    serverApprovals = today.approvals;
    send('approvals', pendingApprovals());
    showApprovals();
    await connection!.call('presence');
    await copyBackup();
  } catch {
    /* beim nächsten Mal */
  }
}

async function copyBackup(): Promise<void> {
  if (!store.value.backupCopy || store.value.mode !== 'remote' || Date.now() - store.value.lastBackup < 22 * 3_600_000) return;
  const parts: Buffer[] = [];
  let offset = 0;
  let total = 1;
  while (offset < total) {
    const chunk = await connection!.call<{ total: number; data: string }>('backup.fetch', { offset }, 120_000);
    const data = Buffer.from(chunk.data, 'base64');
    if (!data.length) break;
    parts.push(data);
    offset += data.length;
    total = chunk.total;
  }
  const dir = join(app.getPath('documents'), 'Eddie-Sicherung');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `eddie-${new Date().toLocaleDateString('sv')}.bak`), Buffer.concat(parts));
  for (const old of readdirSync(dir).filter((f) => /^eddie-\d{4}-\d{2}-\d{2}\.bak$/.test(f)).sort().reverse().slice(7)) rmSync(join(dir, old));
  store.save({ lastBackup: Date.now() });
  pushState();
}

function onEvent(name: string, data: any): void {
  if (name === 'avatar') {
    store.save({ avatar: normalizeAvatar(data) });
    tray?.setImage(figure(32));
    const icon = iconFile(store.value.avatar);
    for (const w of windows()) brandWindow(w, icon);
    brandShortcuts(icon);
    return pushState();
  }
  send(name, data);
  if (name === 'notify') notify(data.title, data.text);
  else if (name === 'chat.message' && data.role !== 'user' && !chatOpen && !main?.isFocused()) notify('Eddie', data.text);
  else if (name === 'approval.new') {
    serverApprovals = [...serverApprovals.filter((a) => a.id !== data.id), data];
    send('approvals', pendingApprovals());
    showApprovals();
    if (!chatOpen && !main?.isFocused()) notify('Eddie fragt', data.title, () => showApprovals());
  } else if (name === 'approval.resolved') {
    serverApprovals = serverApprovals.filter((a) => a.id !== data.id);
    send('approvals', pendingApprovals());
    showApprovals();
  }
}

/* ---------- Claude Code auf diesem PC ---------- */

async function localClaude(): Promise<import('./local-claude.ts').LocalClaude> {
  const { LocalClaude } = await import('./local-claude.ts');
  const data = app.getPath('userData');
  // eigener, leerer Arbeitsordner: nur darin darf ohne Rückfrage geschrieben werden
  const folder = TESTING ? `${data}-arbeit` : join(homedir(), 'Eddie-Claude-Code');
  const before = TESTING ? folder : join(homedir(), 'Eddie-Schnellfragen');
  local ??= new LocalClaude(join(data, 'lokale-chats.json'), folder, () => send('local.view', local!.view()), undefined, before);
  return local;
}

/** Was Claude Code nie lesen oder ändern soll: Eddies Daten und Schlüssel, Browserprofile, fremde Zugänge. */
function secretPlaces(): string[] {
  const roaming = app.getPath('appData');
  const localData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  return [
    app.getPath('userData'),
    home(),
    join(roaming, 'dev.voiceo.app'),
    join(roaming, 'Claude'),
    join(roaming, 'Mozilla'),
    join(roaming, 'Opera Software'),
    join(localData, 'Claude-Data'),
    join(localData, 'BraveSoftware'),
    join(localData, 'Google', 'Chrome', 'User Data'),
    join(localData, 'Microsoft', 'Edge', 'User Data'),
    join(homedir(), '.eddie-signing'),
  ];
}

function askLocal(title: string, detail: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const id = randomUUID();
    const done = (ok: boolean) => {
      if (!localApprovals.delete(id)) return;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      send('approvals', pendingApprovals());
      showApprovals();
      resolve(ok);
    };
    // wird das Gespräch abgebrochen, ist auch die Frage erledigt
    const cancel = () => done(false);
    signal.addEventListener('abort', cancel);
    const timer = setTimeout(cancel, 5 * 60_000);
    localApprovals.set(id, { title, detail, resolve: done });
    send('approvals', pendingApprovals());
    showApprovals();
  });
}

/* ---------- Fragen: claude.ai in einem kleinen Fenster ---------- */

/** Testläufe laden nie die echte Seite */
const quickBase = TESTING ? (process.env.EDDIE_QUICK_URL ?? 'http://127.0.0.1:9') : CLAUDE;
const opened: string[] = [];
if (TESTING) (globalThis as { eddieOpened?: string[] }).eddieOpened = opened;

/** Nach draußen: Browser oder Claude-App. */
function openOutside(url: string): void {
  if (TESTING) return void opened.push(url);
  const app_ = url.startsWith('claude://');
  void shell.openExternal(app_ && !app.getApplicationNameForProtocol('claude://') ? url.replace('claude://', 'https://') : url);
}

/** „Fragen“ öffnen: in der Randleiste, auf Wunsch in der Claude-App. Mit Text steht er dort schon im Feld. */
function showQuick(text = '', toggle = false): void {
  if (store.value.quickInApp) return openOutside(appLink(newChat(CLAUDE, text)));
  if (text) quicks.dock.ask(text);
  openWay('quick', toggle);
}

async function snipToQuick(data: string, toMain: boolean): Promise<void> {
  const png = nativeImage.createFromBuffer(Buffer.from(data, 'base64')).toPNG();
  // Testläufe lassen die Zwischenablage in Ruhe
  if (TESTING) opened.push(`zwischenablage:${png.length}`);
  else await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]);
  const how = 'Bild kopiert: mit Strg+V einfügen';
  if (store.value.quickInApp) return (showQuick(), notify('Fragen', how, () => {}));
  if (toMain) {
    openMain('chat');
    main?.webContents.send('eddie:event', 'way', { who: 'quick' });
    quicks.main.hint(how);
  } else {
    showQuick();
    quicks.dock.hint(how);
  }
}

/** Kurzbefehl oder Menü: der Chat im Dock, gleich mit dem richtigen Gegenüber. */
function openWay(who: 'eddie' | 'local' | 'quick', toggle = false): void {
  dock?.webContents.send('eddie:event', 'way', { who, toggle });
}

/* ---------- Diktat über Voiceo ---------- */

const voiceo = createVoiceo(process.env.EDDIE_VOICEO_URL);
let dictationOver: ReturnType<typeof setTimeout> | undefined;

/* ---------- Befehle aus den Fenstern ---------- */

type Action = (params: any, event: IpcMainInvokeEvent) => unknown;

const quickFor = (event: IpcMainInvokeEvent) => (main && event.sender === main.webContents ? quicks.main : quicks.dock);

const actions: Record<string, Action> = {
  state: () => publicState(),
  approvals: () => pendingApprovals(),
  'approval.answer': (p) => {
    const mine = localApprovals.get(String(p.id));
    if (mine) return mine.resolve(p.allow === true);
    return connection?.call('approvals.answer', { id: p.id, allow: p.allow === true, remember: p.remember === true });
  },
  pair: async (p) => {
    const link = parsePairLink(String(p.link ?? ''));
    const url = normalizeUrl(link?.url ?? String(p.url ?? ''));
    const code = link?.code ?? String(p.code ?? '');
    const name = String(p.name || hostname());
    const result = await pairDevice(url, code, name);
    await host.stop();
    store.save({ mode: 'remote', url, token: result.token, deviceName: name });
    connect();
  },
  'host.start': async () => {
    await host.start();
    const { token } = store.value.mode === 'local' && store.value.token ? { token: store.value.token } : await host.localToken();
    store.save({ mode: 'local', token, url: '', deviceName: hostname() });
    connect();
  },
  'host.lan': async (p) => {
    if (store.value.mode !== 'local') throw new Error('Nur wenn dieser PC der Server ist');
    const file = join(home(), 'settings.json');
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    settings.host = p.on ? '0.0.0.0' : '127.0.0.1';
    writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
    disconnect();
    await host.stop();
    await host.start();
    connect();
  },
  unpair: async () => {
    disconnect();
    await host.stop();
    store.save({ mode: 'unset', token: '', url: '' });
    pushState();
  },
  set: (p) => {
    // die Stufe der Rückfragen geht nur von hier: was aus der Ferne kommt, läuft an applySettings vorbei
    if (p.localAsk === 'never' || p.localAsk === 'risky' || p.localAsk === 'always') store.save({ localAsk: p.localAsk });
    applySettings(p);
  },
  'chat.toggle': () => toggleChat(),
  'chat.open': () => toggleChat(true),
  'quick.show': (p) => showQuick(String(p.text ?? '').slice(0, 6000)),
  // die Fenster halten die Fläche frei und sagen, wo sie ist
  'quick.place': (p, event) => quickFor(event).place({ x: Number(p.x) || 0, y: Number(p.y) || 0, width: Number(p.width) || 0, height: Number(p.height) || 0, visible: p.visible === true }),
  'quick.leave': (_p, event) => quickFor(event).hide(),
  'quick.state': (_p, event) => quickFor(event).state,
  'quick.new': (_p, event) => quickFor(event).fresh(),
  'quick.retry': (_p, event) => quickFor(event).retry(),
  'quick.app': (_p, event) => quickFor(event).toApp(),
  'snip.start': (p) => void startSnip(p.quick === true),
  'snip.image': () => snipShot,
  'snip.target': () => (snipFromQuick ? 'quick' : 'chat'),
  'snip.close': () => snip?.close(),
  'snip.done': (p) => finishSnip(p),
  'attach.take': () => {
    const list = attachments;
    attachments = [];
    return list;
  },
  'chat.close': () => toggleChat(false),
  'app.open': (p, event) => {
    // vom Rand in die große App: das offene Gespräch von „Fragen“ kommt mit
    const talk = p?.view === 'chat' && event.sender === dock?.webContents ? quicks.dock.talk : '';
    openMain(p?.view);
    quicks.main.take(talk);
  },
  'approve.close': () => approve?.hide(),
  'dock.layout': () => {
    const { edge, tab } = dockLayout();
    return { edge, tab };
  },
  'dock.ignore': (p) => passThrough(p.ignore === true),
  // Versetzen: Solange er unterwegs ist, füllt das Fenster den Bildschirm; die Bewegung zeichnet es selbst.
  // Beim Umschalten ist es kurz durchsichtig, damit nichts springt.
  'dock.dragStart': () => {
    if (!dock || chatOpen || floating) return null;
    const area = screen.getPrimaryDisplay().workArea;
    const { edge, tab, bounds } = dockLayout();
    floating = true;
    dock.setOpacity(0);
    dock.setBounds(area);
    return { x: bounds.x - area.x + (edge === 'right' ? bounds.width - DOCK_DROP : DOCK_DROP), y: bounds.y - area.y + tab, width: area.width };
  },
  'dock.shown': () => dock?.setOpacity(1),
  'dock.drop': (p) => {
    if (!floating) return null;
    const area = screen.getPrimaryDisplay().workArea;
    const edge = Number(p.x) < area.width / 2 ? 'left' : 'right';
    const y = clamp(area.y + (Math.round(Number(p.y)) || 0), area.y + DOCK_MARGIN, area.y + area.height - DOCK_MARGIN);
    store.save({ dock: { ...store.value.dock, edge, y } });
    // falls die Seite sich nicht meldet, kommt er trotzdem an
    clearTimeout(landing);
    landing = setTimeout(() => floating && (land(), dock?.setOpacity(1)), 4000);
    return { edge, x: edge === 'left' ? DOCK_DROP : area.width - DOCK_DROP, y: y - area.y };
  },
  'dock.landed': () => {
    land();
    const { edge, tab } = dockLayout();
    return { edge, tab };
  },
  // während des Diktats bleibt der kleine Chat offen, auch kurz danach
  dictating: (p) => {
    clearTimeout(dictationOver);
    if (p.on) dictating = true;
    else dictationOver = setTimeout(() => (dictating = false), 1500);
  },
  'dictate.check': () => voiceo.check(),
  transcribe: (p) => {
    if (!(p.wav instanceof Uint8Array) || p.wav.length > 10 * 1024 * 1024) throw new Error('Die Aufnahme ist zu lang.');
    return voiceo.transcribe(p.wav);
  },
  'local.state': async () => (await localClaude()).view(),
  'local.send': async (p) => {
    const text = String(p.text ?? '').trim().slice(0, 10_000);
    if (!text) return;
    await (await localClaude()).send(text, { pc: (r) => pc.run(r), approve: askLocal, ask: store.value.localAsk, model: store.value.localModel, executable: claudeExecutable(), eddieHome: home(), secrets: secretPlaces() });
  },
  'local.stop': () => local?.stop(),
  'local.new': () => local?.fresh(),
  'local.open': (p) => local?.show(String(p.id)),
  'local.remove': (p) => local?.remove(String(p.id)),
  'local.pc': async (p) => (await localClaude()).setPc(p.on === true),
  // Anmeldung und Zustimmung für „Eddie in der Claude-App“ kann nur der Mensch geben: in einem eigenen Fenster
  'claudeApp.setup': () => {
    const exe = claudeExecutable();
    if (!exe || process.platform !== 'win32') throw new Error('Bitte den Befehl selbst in einem Terminal ausführen');
    const folder = join(home(), 'claude-app');
    mkdirSync(folder, { recursive: true });
    const quoted = (text: string) => `'${text.replace(/'/g, "''")}'`;
    const line = `Set-Location ${quoted(folder)}; & ${quoted(exe)} auth login; & ${quoted(exe)} remote-control --name Eddie`;
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_|ANTHROPIC_)/.test(k) && k !== 'ELECTRON_RUN_AS_NODE'));
    spawn('powershell.exe', ['-NoExit', '-NoProfile', '-Command', line], { detached: true, stdio: 'ignore', env }).unref();
  },
  // „In Claude fragen“: der Text steht in „Fragen“ im Feld, abschicken muss der Mensch
  'claude.ask': (p, event) => {
    const text = String(p.text ?? '').trim().slice(0, 6000);
    if (!text) return;
    if (store.value.quickInApp || event.sender !== main?.webContents) return showQuick(text);
    quicks.main.ask(text);
    main.webContents.send('eddie:event', 'way', { who: 'quick' });
  },
  'local.claude': async () => {
    const chats = await localClaude();
    const text = chats.transcript();
    const exe = claudeExecutable();
    if (exe && (await chats.handOver(exe))) return true;
    // Ersatzweg: ein neuer Chat bei Claude, vorausgefüllt und noch nicht abgeschickt
    if (text) openOutside(appLink(newChat(CLAUDE, text)));
    return false;
  },
  'backup.open': () => {
    const dir = join(app.getPath('documents'), 'Eddie-Sicherung');
    mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  },
  openExternal: (p) => (/^https?:\/\//i.test(String(p.url)) ? shell.openExternal(String(p.url)) : undefined),
  // „Gmail öffnen“: in Chrome, denn ist Eddie selbst der Standardbrowser, landete man wieder hier, wo Google nicht anmeldet
  openOutside: (p) => {
    const url = String(p.url);
    if (!/^https:\/\//i.test(url)) return undefined;
    if (TESTING) return void opened.push(url);
    const chrome = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
      .map((root) => (root ? join(root, 'Google', 'Chrome', 'Application', 'chrome.exe') : ''))
      .find((path) => path && existsSync(path));
    if (!chrome) return shell.openExternal(url);
    spawn(chrome, [url], { detached: true, stdio: 'ignore' }).unref();
  },
  // Signal Desktop, wenn es da ist; sonst öffnet die Oberfläche das Zahnrad-Blatt
  openSignal: () => {
    if (TESTING) return void opened.push('sgnl://');
    if (!app.getApplicationNameForProtocol('sgnl://')) throw new Error('Signal ist auf diesem PC nicht installiert.');
    return shell.openExternal('sgnl://');
  },
  signIn: async (p) => {
    const url = String(p.url);
    if (!/^https?:\/\//i.test(url)) return;
    await catchReturn(url, (query) => connection!.call('mcp.callback', { query }, 60_000));
    await shell.openExternal(url);
  },
  quit: () => app.quit(),
};

const SLOW: Record<string, number> = { 'watchers.run': 180_000, 'backup.now': 300_000, 'browser.open': 90_000, 'vault.init': 60_000, 'ext.catalog': 90_000, 'mcp.add': 180_000, 'mcp.probe': 90_000, 'mcp.test': 180_000, 'mcp.login': 90_000, 'skills.add': 180_000, 'plugins.preview': 180_000, 'plugins.add': 300_000, 'services.mail': 180_000, 'services.mail.read': 180_000, 'services.timetable': 180_000, 'services.calendar': 150_000 };

const ours = (event: IpcMainInvokeEvent) => !!event.senderFrame?.url.startsWith(page);

ipcMain.handle('eddie:call', (event, method: string, params: unknown) => {
  if (!ours(event)) throw new Error('nicht erlaubt');
  if (!connection) throw new Error('Noch nicht mit einem Server verbunden');
  return connection.call(method, params, SLOW[method] ?? 60_000);
});
ipcMain.handle('eddie:app', (event, action: string, params: unknown) => {
  if (!ours(event)) throw new Error('nicht erlaubt');
  // den Browser steuert nur das Hauptfenster
  if (action.startsWith('web.')) {
    if (event.sender !== main?.webContents) throw new Error('nicht erlaubt');
    return web.action(action, params ?? {});
  }
  const fn = actions[action];
  if (!fn) throw new Error(`Unbekannt: ${action}`);
  return fn(params ?? {}, event);
});

/* ---------- Start ---------- */

/** Mit einer Adresse (als Standardbrowser) oder über den Browser-Eintrag gestartet: dann nur der Browser. */
function openFrom(argv: string[]): boolean {
  const url = urlFromArgs(argv);
  if (!url && !argv.includes('--browser')) return false;
  web.show(url);
  return true;
}

app.on('second-instance', (_event, argv) => void app.whenReady().then(() => openFrom(argv) || openMain()));
app.on('window-all-closed', () => {
  /* Eddie bleibt im Infobereich */
});
app.on('before-quit', (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  globalShortcut.unregisterAll();
  web?.dispose();
  disconnect();
  pc?.stop();
  void host.stop().finally(() => app.quit());
});

void app.whenReady().then(async () => {
  // nur das Mikrofon, und nur für Eddies eigene Fenster (Diktat)
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const types = (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? [];
    callback(permission === 'media' && types.length === 1 && types[0] === 'audio' && details.requestingUrl.startsWith(page));
  });
  store = new Store(join(app.getPath('userData'), 'desktop.json'), {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (data) => safeStorage.decryptString(Buffer.from(data, 'base64')),
  });
  host = new ServerHost(dist, app.getPath('userData'));
  pc = new PcControl(join(dist, 'input.ps1'));
  const link = new KeeperLink();
  web = new BrowserHost({
    dir: app.getPath('userData'),
    pagePreload: join(dist, 'page-preload.cjs'),
    window: () => main,
    // auf einem gekoppelten PC zeigt „Browser“ den Server; der eigene Browser dieses PCs heißt dort „web“
    open: () => openMain(store.value.mode === 'local' ? 'browser' : 'web'),
    notify: (title, body) => notify(title, body, () => web.show()),
    link,
    testing: TESTING,
  });
  const embedded = (window: () => BrowserWindow | null, close: () => void) =>
    new Quick({
      host: window,
      session: () => web.profile(),
      base: quickBase,
      open: openOutside,
      push: (state) => window()?.webContents.send('eddie:event', 'quick.state', state),
      close,
    });
  quicks = { dock: embedded(() => dock, () => toggleChat(false)), main: embedded(() => main, () => {}) };
  if (TESTING) Object.assign(globalThis, { eddieQuicks: quicks });
  host.onKeeper = (child) => {
    link.attach(child);
    setImmediate(() => web.connected());
  };

  brandShortcuts(iconFile(store.value.avatar));
  tray = new Tray(figure(32));
  tray.setToolTip('Eddie');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Eddie-Chat', accelerator: 'Control+Alt+A', click: () => openWay('eddie') },
      { label: 'Claude Code', accelerator: 'Control+Alt+C', click: () => openWay('local') },
      { label: 'Fragen', accelerator: 'Control+Alt+F', click: () => showQuick() },
      { type: 'separator' },
      { label: 'Bildschirmfoto an Eddie', accelerator: 'Alt+Shift+E', click: () => void startSnip() },
      { label: 'Eddie öffnen', click: () => openMain() },
      { label: 'Browser öffnen', click: () => web.show() },
      { label: 'Figur zeigen', click: () => actions.set!({ dockVisible: true }, null as never) },
      { type: 'separator' },
      { label: 'Beenden', click: () => app.quit() },
    ]),
  );
  tray.on('click', () => openMain());

  createDock();
  watchPointer();
  nativeTheme.on('updated', () => main?.setTitleBarOverlay(overlay()));
  screen.on('display-metrics-changed', placeDock);
  powerMonitor.on('unlock-screen', () => void connection?.call('presence').catch(() => {}));
  // Strg+Alt ist auf deutschen Tastaturen AltGr: nur Buchstaben ohne eigenes Zeichen darauf
  globalShortcut.register('Control+Alt+A', () => openWay('eddie', true));
  globalShortcut.register('Control+Alt+C', () => openWay('local', true));
  globalShortcut.register('Control+Alt+F', () => showQuick('', true));
  globalShortcut.register('Alt+Shift+E', () => void startSnip());

  if (store.value.mode === 'local') {
    try {
      await host.start();
    } catch (error) {
      host.error = (error as Error).message;
    }
  }
  connect();
  if (store.value.mode === 'unset') openMain();
  else if (!openFrom(process.argv) && !process.argv.includes('--hidden')) openMain();
});
