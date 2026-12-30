/**
 * Verschlüsselte Sicherung von Gehirn, Archiv und Einstellungen.
 * Datei: "EDDIEBK1" | Salz 16 | IV 12 | Prüfsumme 16 | AES-256-GCM( gzip( Kopf + Dateien ) )
 */
import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Paths } from './config.ts';
import type { Db } from './db.ts';

const MAGIC = Buffer.from('EDDIEBK1');
const PART = 45 * 1024 * 1024;

export function passphrase(paths: Paths): string {
  const file = join(paths.secrets, 'backup.key');
  if (!existsSync(file)) writeFileSync(file, `${randomBytes(24).toString('base64url')}\n`, { mode: 0o600 });
  return readFileSync(file, 'utf8').trim();
}

const key = (secret: string, salt: Buffer) => scryptSync(secret, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });

export function seal(data: Buffer, secret: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(secret, salt), iv);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

export function open(file: Buffer, secret: string): Buffer {
  if (!file.subarray(0, 8).equals(MAGIC)) throw new Error('Das ist keine Eddie-Sicherung');
  const salt = file.subarray(8, 24);
  const decipher = createDecipheriv('aes-256-gcm', key(secret, salt), file.subarray(24, 36));
  decipher.setAuthTag(file.subarray(36, 52));
  try {
    return Buffer.concat([decipher.update(file.subarray(52)), decipher.final()]);
  } catch {
    throw new Error('Falscher Schlüssel oder beschädigte Sicherung');
  }
}

export function pack(files: { path: string; data: Buffer }[]): Buffer {
  const head = Buffer.from(JSON.stringify(files.map((f) => ({ path: f.path, size: f.data.length }))));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(head.length);
  return gzipSync(Buffer.concat([length, head, ...files.map((f) => f.data)]));
}

export function unpack(data: Buffer): { path: string; data: Buffer }[] {
  const raw = gunzipSync(data);
  const length = raw.readUInt32BE(0);
  const head: { path: string; size: number }[] = JSON.parse(raw.subarray(4, 4 + length).toString('utf8'));
  let at = 4 + length;
  return head.map((h) => {
    const file = { path: h.path, data: raw.subarray(at, at + h.size) };
    at += h.size;
    return file;
  });
}

function walk(dir: string, base: string): { path: string; data: Buffer }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return walk(full, base);
    return e.isFile() ? [{ path: relative(base, full).replaceAll('\\', '/'), data: readFileSync(full) }] : [];
  });
}

/** Adressteile, die wie ein Zugang wirken (Anmelde-Links, Sitzungen): sie kommen nicht mit in die Sicherung. */
const SECRET_PARAM = /^(access_?token|id_?token|refresh_?token|token|key|api_?key|auth|code|password|passwd|pwd|secret|session|sessionid|sid|sig|signature)$/i;

export function cleanUrl(input: string): string {
  try {
    const url = new URL(input);
    url.username = '';
    url.password = '';
    for (const name of [...url.searchParams.keys()]) if (SECRET_PARAM.test(name)) url.searchParams.delete(name);
    if (/token|key=|code=/i.test(url.hash)) url.hash = '';
    return url.href;
  } catch {
    return '';
  }
}

type Page = { url: string; title: string };
const pages = (list: unknown): Page[] =>
  (Array.isArray(list) ? list : []).flatMap((entry: any) => {
    const url = cleanUrl(String(entry?.url ?? ''));
    return /^(https?|file):/.test(url) ? [{ url, title: String(entry?.title ?? '').slice(0, 200) }] : [];
  });
const file = (path: string, value: unknown) => ({ path, data: Buffer.from(`${JSON.stringify(value, null, 2)}\n`) });

/** Offene Tabs und Lesezeichen der PC-App, ohne Anmeldungen: das Browserprofil selbst bleibt draußen. */
function browserFiles(dir: string | undefined): { path: string; data: Buffer }[] {
  if (!dir) return [];
  const read = (name: string): any => {
    try {
      return JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch {
      return null;
    }
  };
  return [file('browser/tabs.json', pages(read('browser-tabs.json')?.tabs)), file('browser/lesezeichen.json', pages(read('browser-lesezeichen.json')))];
}

/** Die Einstellungen ohne Schlüssel von Verbindungen: die trägt man nach dem Zurückholen neu ein. */
function settingsWithoutSecrets(text: string): Buffer {
  try {
    const settings = JSON.parse(text.replace(/^\uFEFF/, ''));
    for (const server of Object.values<any>(settings.mcpServers ?? {})) {
      delete server.env;
      delete server.headers;
      if (server.url) server.url = cleanUrl(server.url) || server.url;
    }
    return Buffer.from(`${JSON.stringify(settings, null, 2)}\n`);
  } catch {
    // unlesbar: dann lieber gar nicht als mit Schlüsseln
    return Buffer.from('{}\n');
  }
}

export function createArchive(paths: Paths, db: Db, tabs?: unknown): Buffer {
  const snapshot = join(paths.home, 'snapshot.db');
  rmSync(snapshot, { force: true });
  db.snapshot(snapshot);
  try {
    const files = [...walk(paths.brain, paths.home), { path: 'eddie.db', data: readFileSync(snapshot) }];
    if (existsSync(paths.settings)) files.push({ path: 'settings.json', data: settingsWithoutSecrets(readFileSync(paths.settings, 'utf8')) });
    const browser = browserFiles(process.env.EDDIE_BROWSER_DATA);
    // ohne PC-App: die Tabs, die Eddies Browser auf dem Server gerade offen hat
    files.push(...(browser.length || !tabs ? browser : [file('browser/tabs.json', pages(tabs))]));
    return seal(pack(files), passphrase(paths));
  } finally {
    rmSync(snapshot, { force: true });
  }
}

const day = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function git(cwd: string, args: string[]): Promise<void> {
  return new Promise((done, reject) => {
    execFile('git', args, { cwd, timeout: 300_000, windowsHide: true }, (error, _out, stderr) => (error ? reject(new Error(`git ${args[0]}: ${stderr.slice(0, 300)}`)) : done()));
  });
}

/** Schreibt die Sicherung in den Ordner, behält die letzten N Tage und schiebt sie auf Wunsch per git weg. */
export async function writeBackup(paths: Paths, db: Db, options: { dir: string; keep: number; push: boolean; tabs?: unknown }): Promise<string[]> {
  const dir = resolve(options.dir);
  mkdirSync(dir, { recursive: true });
  const archive = createArchive(paths, db, options.tabs);
  const name = `eddie-${day()}.bak`;
  for (const old of readdirSync(dir)) if (old === name || old.startsWith(`${name}.part`)) rmSync(join(dir, old));
  const written: string[] = [];
  if (archive.length <= PART) {
    writeFileSync(join(dir, name), archive);
    written.push(name);
  } else {
    for (let i = 0, n = 1; i < archive.length; i += PART, n++) {
      const part = `${name}.part${String(n).padStart(3, '0')}`;
      writeFileSync(join(dir, part), archive.subarray(i, i + PART));
      written.push(part);
    }
  }
  const days = [...new Set(readdirSync(dir).map((f) => f.match(/^(eddie-\d{4}-\d{2}-\d{2})\.bak/)?.[1]).filter(Boolean) as string[])].sort().reverse();
  for (const old of days.slice(options.keep)) for (const f of readdirSync(dir)) if (f.startsWith(`${old}.bak`)) rmSync(join(dir, f));
  if (options.push && existsSync(join(dir, '.git'))) {
    await git(dir, ['add', '-A']);
    await git(dir, ['-c', 'user.name=Eddie', '-c', 'user.email=eddie@localhost', 'commit', '-m', `Sicherung ${day()}`, '--allow-empty']);
    await git(dir, ['push']);
  }
  return written;
}

/** Stellt in einen leeren Ordner wieder her. */
export function restore(source: string, secret: string, target: string): number {
  let data: Buffer;
  if (existsSync(source)) data = readFileSync(source);
  else {
    const dir = dirname(source);
    const parts = readdirSync(dir).filter((f) => f.startsWith(`${source.slice(dir.length + 1)}.part`)).sort();
    if (!parts.length) throw new Error(`Nicht gefunden: ${source}`);
    data = Buffer.concat(parts.map((p) => readFileSync(join(dir, p))));
  }
  const root = resolve(target);
  if (existsSync(root) && statSync(root).isDirectory() && readdirSync(root).length) throw new Error(`Der Zielordner ist nicht leer: ${root}`);
  const files = unpack(open(data, secret));
  for (const f of files) {
    const full = resolve(root, f.path);
    if (!full.startsWith(root + sep)) throw new Error(`Unzulässiger Pfad in der Sicherung: ${f.path}`);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, f.data);
  }
  return files.length;
}
