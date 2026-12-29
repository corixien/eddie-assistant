/**
 * Prüfstand für den Browser der PC-App: der echte Browser und der echte Wächter, nur ohne Server und Claude. Dieser
 * Prozess spielt den Server (er hält die Verbindung zum Wächter), damit der Test auch Eddies Seite bedienen kann.
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, nativeImage } from 'electron';
import { KeeperClient } from '../../server/src/keeper/client.ts';
import { BrowserHost } from '../src/main/web/host.ts';
import { KeeperLink } from '../src/main/web/link.ts';

const dist = process.env.EDDIE_TEST_DIST!;
app.setPath('userData', process.env.EDDIE_DESKTOP_DATA!);
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.on('window-all-closed', () => {});

void app.whenReady().then(async () => {
  const link = new KeeperLink();
  const host = new BrowserHost({
    dir: app.getPath('userData'),
    page: pathToFileURL(join(dist, 'renderer', 'index.html')).href,
    preload: join(dist, 'preload.cjs'),
    pagePreload: join(dist, 'page-preload.cjs'),
    icon: () => nativeImage.createEmpty(),
    brand: () => {},
    notify: () => {},
    link,
    testing: true,
  });
  const socket = process.env.EDDIE_KEEPER_SOCKET!;
  const keeper = spawn(process.execPath, [join(dist, 'keeper.mjs'), '--socket', socket, '--data', process.env.EDDIE_KEEPER_DATA!], {
    env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: '1', EDDIE_PARENT_PIPE: '1', EDDIE_NATIVE_BROWSER: '1' },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  const log: string[] = [];
  keeper.stdout!.on('data', (chunk) => log.push(String(chunk)));
  keeper.stderr!.on('data', (chunk) => log.push(String(chunk)));
  link.attach(keeper);
  await new Promise<void>((done) => keeper.stdout!.once('data', () => done()));
  const client = new KeeperClient(socket);
  const call = (method: string, params?: unknown) => client.call(method, params ?? {}, 40_000);

  ipcMain.handle('eddie:app', (_event, action: string, params: unknown) => {
    if (action === 'state') return { avatar: undefined };
    if (action.startsWith('web.')) return host.action(action, params ?? {});
  });
  ipcMain.handle('eddie:call', (_event, method: string, params: unknown) => (method === 'settings.get' ? { vault: { ask: 'never' } } : call(method, params)));

  Object.assign(globalThis, { harness: { host, call, log, BrowserWindow, keeper } });
});
