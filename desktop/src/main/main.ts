import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, safeStorage, screen, session, shell, Tray, type IpcMainInvokeEvent } from 'electron';
import { Connection, normalizeUrl, pairDevice, parsePairLink, type ConnectionState } from './connection.ts';
import { PcControl, type PcRequest } from './pc-control.ts';
import { claudeExecutable, home, ServerHost, serverSettings } from './server-host.ts';
import { Store, type DesktopSettings } from './store.ts';

const dist = dirname(fileURLToPath(import.meta.url));
const assets = join(dist, '..', 'assets');
const page = pathToFileURL(join(dist, 'renderer', 'index.html')).href;
const DOCK = 76;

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
let chat: BrowserWindow | null = null;
let main: BrowserWindow | null = null;
let approve: BrowserWindow | null = null;
let state: ConnectionState = 'offline';
let dragTimer: ReturnType<typeof setInterval> | null = null;
let dictating = false;
let quitting = false;
let local: import('./local-claude.ts').LocalClaude | null = null;
const localApprovals = new Map<string, { title: string; detail: string; resolve: (ok: boolean) => void }>();
let serverApprovals: { id: string; title: string; detail: string; canRemember: boolean }[] = [];

const windows = () => [dock, chat, main, approve].filter((w): w is BrowserWindow => !!w && !w.isDestroyed());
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

function createWindow(view: string, options: Electron.BrowserWindowConstructorOptions): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    backgroundColor: options.transparent ? '#00000000' : nativeTheme.shouldUseDarkColors ? '#0a0a0b' : '#f5f5f6',
    icon: join(assets, 'icon.png'),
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

/* ---------- Figur am Rand ---------- */

function dockBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  const { edge, y } = store.value.dock;
  const top = Math.min(Math.max(y ?? area.y + Math.round(area.height * 0.42), area.y), area.y + area.height - DOCK);
  return { x: edge === 'left' ? area.x : area.x + area.width - DOCK, y: top, width: DOCK, height: DOCK };
}

function createDock(): void {
  dock = createWindow('dock', { ...dockBounds(), frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true, alwaysOnTop: true, focusable: false, hasShadow: false, maximizable: false, fullscreenable: false, title: 'Eddie' });
  dock.setAlwaysOnTop(true, 'screen-saver');
  dock.once('ready-to-show', () => store.value.dock.visible && dock?.showInactive());
}

function placeChat(): void {
  if (!chat) return;
  const area = screen.getPrimaryDisplay().workArea;
  const d = dockBounds();
  const [width, height] = [384, Math.min(600, area.height - 16)];
  const x = store.value.dock.edge === 'left' ? d.x + DOCK + 4 : d.x - width - 4;
  const y = Math.min(Math.max(d.y + DOCK / 2 - height / 2, area.y + 8), area.y + area.height - height - 8);
  chat.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
}

function toggleChat(open?: boolean): void {
  if (!chat || chat.isDestroyed()) {
    chat = createWindow('chat', { width: 384, height: 600, frame: false, resizable: false, skipTaskbar: true, alwaysOnTop: true, title: 'Eddie Chat', roundedCorners: true });
    chat.on('blur', () => {
      // Beim Diktieren oder angeheftet bleibt der Chat offen
      if (!store.value.pinned && !dictating) chat?.hide();
    });
    chat.on('close', (event) => {
      if (!quitting) {
        event.preventDefault();
        chat?.hide();
      }
    });
    chat.once('ready-to-show', () => {
      placeChat();
      if (open !== false) chat?.show();
    });
    return;
  }
  const show = open ?? !chat.isVisible();
  if (show) {
    placeChat();
    chat.show();
    chat.focus();
  } else chat.hide();
}

/** Farben der Fensterknöpfe passend zum hellen oder dunklen Windows */
const overlay = () => (nativeTheme.shouldUseDarkColors ? { color: '#040405', symbolColor: '#d2d2d5', height: 36 } : { color: '#ececee', symbolColor: '#2a2a2e', height: 36 });

function openMain(view?: string): void {
  chat?.hide();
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
  if (chat?.isFocused() || main?.isFocused()) return;
  if (!approve || approve.isDestroyed()) {
    const area = screen.getPrimaryDisplay().workArea;
    approve = createWindow('approve', { width: 400, height: 300, x: area.x + area.width - 416, y: area.y + area.height - 316, frame: false, resizable: false, skipTaskbar: true, alwaysOnTop: true, title: 'Eddie fragt' });
    approve.once('ready-to-show', () => approve?.showInactive());
    approve.on('closed', () => (approve = null));
  } else approve.showInactive();
}

function notify(title: string, body: string, onClick: () => void = () => toggleChat(true)): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body: body.slice(0, 240), icon: join(assets, 'icon.png') });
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
  send(name, data);
  if (name === 'notify') notify(data.title, data.text);
  else if (name === 'chat.message' && data.role !== 'user' && !chat?.isVisible() && !main?.isFocused()) notify('Eddie', data.text);
  else if (name === 'approval.new') {
    serverApprovals = [...serverApprovals.filter((a) => a.id !== data.id), data];
    send('approvals', pendingApprovals());
    showApprovals();
    if (!chat?.isFocused() && !main?.isFocused()) notify('Eddie fragt', data.title, () => showApprovals());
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

const VOICEO = 'http://127.0.0.1:17431';

async function voiceo(path: string): Promise<any> {
  try {
    const response = await fetch(`${VOICEO}${path}`, { method: path === '/v1/status' ? 'GET' : 'POST', signal: AbortSignal.timeout(5000) });
    return await response.json().catch(() => ({}));
  } catch {
    throw new Error('Voiceo läuft nicht. Starte Voiceo und versuche es noch einmal.');
  }
}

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
      else dock?.hide();
    }
    store.save(patch);
    if ('autostart' in patch && app.isPackaged) app.setLoginItemSettings({ openAtLogin: patch.autostart!, args: ['--hidden'] });
    if ('allowControl' in patch) connect();
    pushState();
  },
  'chat.toggle': () => toggleChat(),
  'chat.close': () => chat?.hide(),
  'app.open': (p) => openMain(p?.view),
  'approve.close': () => approve?.hide(),
  'dock.dragStart': () => {
    if (!dock) return;
    const start = screen.getCursorScreenPoint();
    const [x, y] = dock.getPosition();
    if (dragTimer) clearInterval(dragTimer);
    dragTimer = setInterval(() => {
      const now = screen.getCursorScreenPoint();
      dock?.setBounds({ x: x! + now.x - start.x, y: y! + now.y - start.y, width: DOCK, height: DOCK });
    }, 16);
  },
  'dock.drop': () => {
    if (!dragTimer || !dock) return;
    clearInterval(dragTimer);
    dragTimer = null;
    const bounds = dock.getBounds();
    const area = screen.getPrimaryDisplay().workArea;
    const edge = bounds.x + DOCK / 2 < area.x + area.width / 2 ? 'left' : 'right';
    store.save({ dock: { ...store.value.dock, edge, y: bounds.y } });
    dock.setBounds(dockBounds());
    send('dock', edge);
  },
  'dock.edge': () => store.value.dock.edge,
  dictate: async (_p, event) => {
    dictating = true;
    BrowserWindow.fromWebContents(event.sender)?.focus();
    const result = await voiceo('/v1/dictate');
    setTimeout(() => (dictating = false), 90_000);
    return result;
  },
  'dictate.stop': async () => {
    const result = await voiceo('/v1/stop');
    setTimeout(() => (dictating = false), 4000);
    return result;
  },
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
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  store = new Store(join(app.getPath('userData'), 'desktop.json'), {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (data) => safeStorage.decryptString(Buffer.from(data, 'base64')),
  });
  host = new ServerHost(dist);
  pc = new PcControl(join(dist, 'input.ps1'));

  tray = new Tray(nativeImage.createFromPath(join(assets, 'tray.png')));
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
  screen.on('display-metrics-changed', () => dock?.setBounds(dockBounds()));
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
