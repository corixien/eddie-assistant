/** Fenster, Taskleiste und Verknüpfungen tragen Eddie so, wie er gerade aussieht. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, shell, type BrowserWindow } from 'electron';
import type { Avatar } from '../../../shared/avatar.ts';
import { icoAvatar } from './icon.ts';

/** Ein Testlauf arbeitet mit eigenen Ordnern und meldet sich Windows nicht als das echte Eddie vor. */
export const TESTING = !!process.env.EDDIE_DESKTOP_DATA;
export const APP_ID = TESTING ? 'app.eddie.desktop.test' : 'app.eddie.desktop';
/** fest, damit Windows Meldungen auch nach einem Neustart dieser App zuordnet */
export const TOAST_CLSID = TESTING ? '{0C5B6C0E-6F43-4B8B-9C39-6B3A2F0B7D11}' : '{7E1F4A52-9C1B-4F0E-A2D4-58B1C6E3F9A4}';

/** Nur die installierte App darf Verknüpfungen auf sich zurückbiegen. */
const installed = () => app.isPackaged && !TESTING && !!process.env.LOCALAPPDATA && process.execPath.toLowerCase().startsWith(join(process.env.LOCALAPPDATA, 'Programs').toLowerCase());

/** Das aktuelle Aussehen als .ico; der Name wechselt mit dem Aussehen, damit Windows kein altes Bild behält. */
export function iconFile(avatar: Avatar): string {
  const dir = join(app.getPath('userData'), 'icons');
  const file = join(dir, `eddie-${avatar.shape}-${avatar.color.slice(1)}-${avatar.eyes}.ico`);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, icoAvatar(avatar));
  }
  return file;
}

/** Der Browser ist in der Taskleiste ein eigenes Programm: eigener Eintrag, angeheftet startet nur er. */
export const BROWSER_ID = `${APP_ID}.browser`;

export function brandWindow(window: BrowserWindow, file: string, browser = false): void {
  if (process.platform !== 'win32') return;
  window.setIcon(file);
  // die Taskleiste nimmt sonst das Symbol der Verknüpfung oder der EXE
  if (app.isPackaged)
    window.setAppDetails({ appId: browser ? BROWSER_ID : APP_ID, appIconPath: file, appIconIndex: 0, relaunchCommand: `"${process.execPath}"${browser ? ' --browser' : ''}`, relaunchDisplayName: browser ? 'Eddie Browser' : 'Eddie' });
}

/** Startmenü, Desktop und an die Taskleiste Angeheftetes, soweit sie zu dieser App gehören. */
export function brandShortcuts(file: string): void {
  if (process.platform !== 'win32' || !app.isPackaged || TESTING) return;
  const roaming = app.getPath('appData');
  // „Eddie Browser“ im Startmenü; die Deinstallation räumt es wieder weg (installer.nsh)
  const browser = join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Eddie Browser.lnk');
  if (installed()) {
    try {
      shell.writeShortcutLink(browser, existsSync(browser) ? 'replace' : 'create', { target: process.execPath, args: '--browser', cwd: dirname(process.execPath), icon: file, iconIndex: 0, appUserModelId: BROWSER_ID, description: 'Eddies Browser' });
    } catch (error) {
      console.error(`Verknüpfung nicht angelegt: ${(error as Error).message}`);
    }
  }
  const places = [
    join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Eddie.lnk'),
    join(app.getPath('desktop'), 'Eddie.lnk'),
    join(roaming, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar', 'Eddie.lnk'),
  ];
  for (const path of places) {
    if (!existsSync(path)) continue;
    try {
      const link = shell.readShortcutLink(path);
      const mine = link.target.toLowerCase() === process.execPath.toLowerCase();
      // ein Entwicklungsbau hat sie auf sich gebogen: zurück zur installierten App
      const stray = !mine && link.appUserModelId === APP_ID && installed();
      if ((!mine && !stray) || (mine && link.icon === file)) continue;
      shell.writeShortcutLink(path, 'update', { ...link, target: process.execPath, cwd: dirname(process.execPath), icon: file, iconIndex: 0 });
    } catch (error) {
      console.error(`Verknüpfung nicht geändert: ${path}: ${(error as Error).message}`);
    }
  }
}
