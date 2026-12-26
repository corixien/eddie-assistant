import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, safeStorage, screen, session, shell, Tray, type IpcMainInvokeEvent } from 'electron';
import { normalizeAvatar } from '../../../shared/avatar.ts';
import { Connection, normalizeUrl, pairDevice, parsePairLink, type ConnectionState } from './connection.ts';
import { bitmapAvatar } from './icon.ts';
import { PcControl, type PcRequest } from './pc-control.ts';
import { maxWidth, screenInput, type ScreenInput } from '../../../shared/screen.ts';
import { claudeExecutable, home, ServerHost, serverSettings } from './server-host.ts';
import { Store, type DesktopSettings } from './store.ts';
import { createVoiceo } from './voiceo.ts';

const dist = dirname(fileURLToPath(import.meta.url));
const assets = join(dist, '..', 'assets');
const page = pathToFileURL(join(dist, 'renderer', 'index.html')).href;

/** Für Tests: anderer Ordner, damit nichts Echtes angefasst wird */
if (process.env.EDDIE_DESKTOP_DATA) app.setPath('userData', process.env.EDDIE_DESKTOP_DATA);
app.setAppUserModelId('app.eddie.desktop');
if (!app.requestSingleInstanceLock()) app.quit();

let store: Store;
let connection: Connection | null = null;
let pc: PcControl;
let host: ServerHost;
let tray: Tray | null = null;
let dock: BrowserWindow | null = null;
let main: BrowserWindow | null = null;
let approve: BrowserWindow | null = null;
let state: ConnectionState = 'offline';
let dragTimer: ReturnType<typeof setInterval> | null = null;
let dictating = false;
let quitting = false;
let local: import('./local-claude.ts').LocalClaude | null = null;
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
    backupCopy: s.backupCopy,
    lastBackup: s.lastBackup,
    localModel: s.localModel,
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
let chatOpen = false;

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), b);

/** Ein Fenster fester Größe an der Kante; `tab` ist die Höhe des Reiters darin. */
function dockLayout() {
  const area = screen.getPrimaryDisplay().workArea;
  const { edge, y } = store.value.dock;
  const width = Math.min(DOCK_WIDTH, area.width);
  const height = Math.min(DOCK_HEIGHT, area.height);
  const center = clamp(y ?? area.y + Math.round(area.height * 0.45), area.y + 80, area.y + area.height - 80);
  const top = clamp(Math.round(center - height / 2), area.y, area.y + area.height - height);
  return { edge, tab: center - top, bounds: { x: edge === 'left' ? area.x : area.x + area.width - width, y: top, width, height } };
}

function placeDock(): void {
  if (!dock || dock.isDestroyed()) return;
  const layout = dockLayout();
  dock.setBounds(layout.bounds);
  dock.webContents.send('eddie:event', 'dock', { edge: layout.edge, tab: layout.tab });
}

function createDock(): void {
  dock = createWindow('dock', { ...dockLayout().bounds, frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, maximizable: false, minimizable: false, fullscreenable: false, title: 'Eddie' });
  dock.setAlwaysOnTop(true, 'screen-saver');
  // alles außerhalb der Form lässt Klicks durch; das Fenster meldet trotzdem die Mausbewegung
  dock.setIgnoreMouseEvents(true, { forward: true });
  dock.on('blur', () => {
    // Beim Diktieren oder angeheftet bleibt der Chat offen
    if (chatOpen && !store.value.pinned && !dictating) toggleChat(false);
  });
  dock.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      toggleChat(false);
    }
  });
  dock.once('ready-to-show', () => store.value.dock.visible && dock?.showInactive());
}

function toggleChat(open = !chatOpen): void {
  if (!dock || dock.isDestroyed()) return;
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

/** Farben der Fensterknöpfe passend zum hellen oder dunklen Windows */
const overlay = () => (nativeTheme.shouldUseDarkColors ? { color: '#040405', symbolColor: '#d2d2d5', height: 36 } : { color: '#ececee', symbolColor: '#2a2a2e', height: 36 });

function openMain(view?: string): void {
  toggleChat(false);
  if (!main || main.isDestroyed()) {
    main = createWindow('app', { width: 1120, height: 740, minWidth: 760, minHeight: 520, title: 'Eddie', titleBarStyle: 'hidden', titleBarOverlay: overlay() });
    main.once('ready-to-show', () => {
      main?.show();
      if (view) main?.webContents.send('eddie:event', 'navigate', view);
    });
    main.on('closed', () => (main = null));
    return;
  }
  main.show();
  main.focus();
  if (view) main.webContents.send('eddie:event', 'navigate', view);
}

function showApprovals(): void {
  if (!pendingApprovals().length) {
    approve?.hide();
    return;
  }
  // wer gerade im Chat oder in der App ist, sieht die Rückfrage dort
  if (chatOpen || main?.isFocused()) return;
  if (!approve || approve.isDestroyed()) {
    const area = screen.getPrimaryDisplay().workArea;
    approve = createWindow('approve', { width: 400, height: 300, x: area.x + area.width - 416, y: area.y + area.height - 316, frame: false, resizable: false, skipTaskbar: true, alwaysOnTop: true, title: 'Eddie fragt' });
    approve.once('ready-to-show', () => approve?.showInactive());
    approve.on('closed', () => (approve = null));
  } else approve.showInactive();
}

function notify(title: string, body: string, onClick: () => void = () => toggleChat(true)): void {
  if (!Notification.isSupported()) return;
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

let remoteSeen = 0;
/** Sagt am PC Bescheid, wenn jemand von außen zuschaut, und prüft den Schalter „PC bedienen“. */
function remoteBy(name = 'Ein Gerät'): void {
  if (!store.value.allowControl) throw new Error('Die PC-Bedienung ist auf diesem PC abgeschaltet');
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
    capabilities: () => (store.value.allowControl ? ['control'] : []),
    handlers: {
      'pc.do': async (request: PcRequest) => {
        if (!store.value.allowControl) throw new Error('Die PC-Bedienung ist auf diesem PC abgeschaltet');
        send('working', request.action);
        return pc.run(request);
      },
      // Fernsteuerung durch den Menschen (Handy oder anderer PC)
      'pc.screen': (p: { known?: string; max?: number; by?: string }) => {
        remoteBy(p.by);
        return pc.frame(p.known, maxWidth(p.max));
      },
      'pc.input': (p: ScreenInput & { by?: string }) => {
        remoteBy(p.by);
        return pc.remote(screenInput(p));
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
    for (const w of windows()) w.setIcon(figure(64));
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

/* ---------- Lokal Claude ---------- */

function askLocal(title: string, detail: string): Promise<boolean> {
  return new Promise((resolve) => {
    const id = randomUUID();
    const done = (ok: boolean) => {
      if (!localApprovals.delete(id)) return;
      clearTimeout(timer);
      send('approvals', pendingApprovals());
      showApprovals();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), 5 * 60_000);
    localApprovals.set(id, { title, detail, resolve: done });
    send('approvals', pendingApprovals());
    showApprovals();
  });
}

/* ---------- Diktat über Voiceo ---------- */

const voiceo = createVoiceo(process.env.EDDIE_VOICEO_URL);
let dictationOver: ReturnType<typeof setTimeout> | undefined;

/* ---------- Befehle aus den Fenstern ---------- */

type Action = (params: any, event: IpcMainInvokeEvent) => unknown;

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
    const patch: Partial<DesktopSettings> = {};
    for (const key of ['autostart', 'allowControl', 'backupCopy', 'pinned'] as const) if (typeof p[key] === 'boolean') patch[key] = p[key];
    if (typeof p.localModel === 'string') patch.localModel = p.localModel;
    if (typeof p.dockVisible === 'boolean') {
      patch.dock = { ...store.value.dock, visible: p.dockVisible };
      if (p.dockVisible) dock?.showInactive();
      else if (!chatOpen) dock?.hide();
    }
    store.save(patch);
    if ('autostart' in patch && app.isPackaged) app.setLoginItemSettings({ openAtLogin: patch.autostart!, args: ['--hidden'] });
    if ('allowControl' in patch) connect();
    pushState();
  },
  'chat.toggle': () => toggleChat(),
  'chat.close': () => toggleChat(false),
  'app.open': (p) => openMain(p?.view),
  'approve.close': () => approve?.hide(),
  'dock.layout': () => {
    const { edge, tab } = dockLayout();
    return { edge, tab };
  },
  'dock.ignore': (p) => dock?.setIgnoreMouseEvents(p.ignore === true, { forward: true }),
  'dock.dragStart': () => {
    if (!dock) return;
    const start = screen.getCursorScreenPoint();
    const from = dock.getBounds();
    if (dragTimer) clearInterval(dragTimer);
    dragTimer = setInterval(() => {
      const now = screen.getCursorScreenPoint();
      dock?.setBounds({ ...from, x: from.x + now.x - start.x, y: from.y + now.y - start.y });
    }, 16);
  },
  'dock.drop': () => {
    if (!dragTimer || !dock) return;
    clearInterval(dragTimer);
    dragTimer = null;
    const cursor = screen.getCursorScreenPoint();
    const area = screen.getPrimaryDisplay().workArea;
    store.save({ dock: { ...store.value.dock, edge: cursor.x < area.x + area.width / 2 ? 'left' : 'right', y: cursor.y } });
    placeDock();
  },
  // während des Diktats bleibt der kleine Chat offen, auch kurz danach (Voiceo kann den Fokus nehmen)
  dictating: (p) => {
    clearTimeout(dictationOver);
    if (p.on) dictating = true;
    else dictationOver = setTimeout(() => (dictating = false), 1500);
  },
  'dictate.engine': () => voiceo.engine(),
  transcribe: (p) => {
    if (!(p.wav instanceof Uint8Array) || p.wav.length > 10 * 1024 * 1024) throw new Error('Die Aufnahme ist zu lang.');
    return voiceo.transcribe(p.wav);
  },
  // nur für ältere Voiceo-Versionen: sie nehmen selbst auf; kommt erst zurück, wenn das Diktat endet
  dictate: (_p, event) => {
    BrowserWindow.fromWebContents(event.sender)?.focus();
    return voiceo.dictate();
  },
  'dictate.stop': () => voiceo.stop(),
  'dictate.cancel': () => voiceo.cancel(),
  'local.send': async (p) => {
    const { LocalClaude } = await import('./local-claude.ts');
    local ??= new LocalClaude();
    send('local.busy', true);
    try {
      await local.send(String(p.text).slice(0, 10_000), {
        pc: (r) => pc.run(r),
        approve: askLocal,
        model: store.value.localModel,
        executable: claudeExecutable(),
        onText: (text) => send('local.text', text),
        onActivity: (label) => send('local.activity', label),
      });
    } finally {
      send('local.busy', false);
    }
  },
  'local.stop': () => local?.stop(),
  'local.reset': () => local?.reset(),
  'backup.open': () => {
    const dir = join(app.getPath('documents'), 'Eddie-Sicherung');
    mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  },
  openExternal: (p) => (/^https?:\/\//i.test(String(p.url)) ? shell.openExternal(String(p.url)) : undefined),
  quit: () => app.quit(),
};

const SLOW: Record<string, number> = { 'briefing.now': 180_000, 'watchers.run': 180_000, 'backup.now': 300_000, 'browser.open': 90_000, 'vault.init': 60_000 };

const ours = (event: IpcMainInvokeEvent) => !!event.senderFrame?.url.startsWith(page);

ipcMain.handle('eddie:call', (event, method: string, params: unknown) => {
  if (!ours(event)) throw new Error('nicht erlaubt');
  if (!connection) throw new Error('Noch nicht mit einem Server verbunden');
  return connection.call(method, params, SLOW[method] ?? 60_000);
});
ipcMain.handle('eddie:app', (event, action: string, params: unknown) => {
  if (!ours(event)) throw new Error('nicht erlaubt');
  const fn = actions[action];
  if (!fn) throw new Error(`Unbekannt: ${action}`);
  return fn(params ?? {}, event);
});

/* ---------- Start ---------- */

app.on('second-instance', () => openMain());
app.on('window-all-closed', () => {
  /* Eddie bleibt im Infobereich */
});
app.on('before-quit', (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  globalShortcut.unregisterAll();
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
  host = new ServerHost(dist);
  pc = new PcControl(join(dist, 'input.ps1'));

  tray = new Tray(figure(32));
  tray.setToolTip('Eddie');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Chat öffnen', click: () => toggleChat(true) },
      { label: 'Eddie öffnen', click: () => openMain() },
      { label: 'Figur zeigen', click: () => actions.set!({ dockVisible: true }, null as never) },
      { type: 'separator' },
      { label: 'Beenden', click: () => app.quit() },
    ]),
  );
  tray.on('click', () => openMain());

  createDock();
  nativeTheme.on('updated', () => main?.setTitleBarOverlay(overlay()));
  screen.on('display-metrics-changed', placeDock);
  powerMonitor.on('unlock-screen', () => void connection?.call('presence').catch(() => {}));
  globalShortcut.register('Control+Alt+E', () => toggleChat());

  if (store.value.mode === 'local') {
    try {
      await host.start();
    } catch (error) {
      host.error = (error as Error).message;
    }
  }
  connect();
  if (store.value.mode === 'unset' || !process.argv.includes('--hidden')) openMain();
});
