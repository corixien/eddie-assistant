/**
 * Tresor: Zugänge, verschlüsselt auf der Platte. Er öffnet sich selbst: der Schlüssel liegt daneben, unter Windows
 * an das Konto gebunden (DPAPI), sonst nur für den eigenen Benutzer des Wächters lesbar.
 * Passwörter verlassen diese Datei nur in Richtung Browserfeld.
 */
import { execFileSync } from 'node:child_process';
import { constants, createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, generateKeyPairSync, privateDecrypt, randomBytes, randomUUID, scryptSync, timingSafeEqual, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Entry {
  id: string;
  name: string;
  domain: string;
  username: string;
  password: string;
  /** vor dem Einsetzen durch Eddie nachfragen (bei „nur bei markierten“) */
  ask?: boolean;
}

export interface Sealed {
  k: string;
  iv: string;
  data: string;
}

const FRESH_MS = 5 * 60_000;
const SCRYPT = { N: 2 ** 16, r: 8, p: 1, maxmem: 200 * 1024 * 1024 };
/** Geld bleibt draußen: diese Adressen nimmt der Tresor nicht an. */
export const MONEY = /(^|\.)(paypal|klarna|revolut|wise|n26|dkb|comdirect|postbank|commerzbank|deutsche-bank|hypovereinsbank|targobank|consorsbank|sparkasse[\w-]*|[\w-]*volksbank[\w-]*|raiffeisen[\w-]*|ing|binance|coinbase|kraken|bitpanda|traderepublic|scalable|flatex|etoro)\.[a-z.]+$/;

export function normalizeDomain(input: string): string {
  let text = input.trim().toLowerCase();
  if (!text) throw new Error('Domain fehlt');
  if (!/^[a-z]+:\/\//.test(text)) text = `https://${text}`;
  const host = new URL(text).hostname.replace(/^www\./, '').replace(/\.$/, '');
  if (!host.includes('.') && host !== 'localhost') throw new Error('Das ist keine Domain, z. B. moodle.schule.de');
  return host;
}

export const hostMatches = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

function encrypt(key: Buffer, text: string): { iv: string; tag: string; data: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function decrypt(key: Buffer, box: { iv: string; tag: string; data: string }): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]).toString('utf8');
}

/** Den Tresorschlüssel an dieses Windows-Konto binden; anderswo schützen die Dateirechte. */
function guardKey(mode: 'Protect' | 'Unprotect', data: Buffer): Buffer {
  if (process.platform !== 'win32') return data;
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${mode}([Convert]::FromBase64String([Console]::In.ReadLine()), $null, 'CurrentUser'))`;
  // mit vollem Pfad: sonst könnte eine gleichnamige Datei im Arbeitsordner den Schlüssel abfangen
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const out = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { input: `${data.toString('base64')}\n`, windowsHide: true, timeout: 30_000, stdio: ['pipe', 'pipe', 'ignore'] });
  return Buffer.from(out.toString().trim(), 'base64');
}

export class Vault {
  #file: string;
  #keyFile: string;
  #private: KeyObject;
  readonly publicKey: string;
  #key: Buffer | null = null;
  #salt: Buffer | null = null;
  #entries: Entry[] = [];
  #seen = new Map<string, number>();
  #failures: number[] = [];

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#file = join(dir, 'vault.json');
    this.#keyFile = join(dir, 'vault.key');
    const keyFile = join(dir, 'transport.pem');
    if (!existsSync(keyFile)) {
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
      writeFileSync(keyFile, privateKey, { mode: 0o600 });
    }
    this.#private = createPrivateKey(readFileSync(keyFile));
    this.publicKey = createPublicKey(this.#private).export({ type: 'spki', format: 'der' }).toString('base64');
    this.#reopen();
  }

  #reopen(): void {
    if (!existsSync(this.#file) || !existsSync(this.#keyFile)) return;
    try {
      const key = guardKey('Unprotect', readFileSync(this.#keyFile));
      const box = JSON.parse(readFileSync(this.#file, 'utf8'));
      this.#entries = JSON.parse(decrypt(key, box));
      this.#salt = Buffer.from(box.salt, 'base64');
      this.#key = key;
    } catch {
      /* Schlüssel passt nicht (anderes Konto): dann einmal mit dem Tresor-Passwort öffnen */
    }
  }

  #remember(): void {
    writeFileSync(this.#keyFile, guardKey('Protect', this.#key!), { mode: 0o600 });
  }

  /** Gibt es noch keinen Tresor, wird einer mit Zufallsschlüssel angelegt: kein Passwort zum Merken. */
  ensure(): void {
    if (this.initialized) return this.#requireOpen();
    this.#salt = randomBytes(16);
    this.#key = randomBytes(32);
    this.#entries = [];
    this.#remember(); // zuerst: ohne gemerkten Schlüssel wäre alles nach dem Neustart verloren
    this.#store();
  }

  /** Ab dem nächsten Start von selbst offen; klappt das nicht, bleibt es beim Entsperren von Hand. */
  #tryRemember(): void {
    try {
      this.#remember();
    } catch {
      /* ohne gemerkten Schlüssel */
    }
  }

  get initialized(): boolean {
    return existsSync(this.#file);
  }

  get locked(): boolean {
    return !this.#key;
  }

  /** Öffnet eine Sendung der App: nur frisch und nur einmal gültig. */
  open<T = Record<string, unknown>>(sealed: Sealed, now = Date.now()): T {
    let payload: any;
    try {
      const aes = privateDecrypt({ key: this.#private, oaepHash: 'sha256', padding: constants.RSA_PKCS1_OAEP_PADDING }, Buffer.from(sealed.k, 'base64'));
      const data = Buffer.from(sealed.data, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', aes, Buffer.from(sealed.iv, 'base64'));
      decipher.setAuthTag(data.subarray(-16));
      payload = JSON.parse(Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]).toString('utf8'));
    } catch {
      throw new Error('Die verschlüsselte Sendung ist ungültig');
    }
    if (typeof payload?.ts !== 'number' || Math.abs(now - payload.ts) > FRESH_MS) throw new Error('Die Sendung ist veraltet. Stimmt die Uhrzeit auf beiden Geräten?');
    const id = sealed.data.slice(-32);
    for (const [key, until] of this.#seen) if (until < now) this.#seen.delete(key);
    if (this.#seen.has(id)) throw new Error('Diese Sendung wurde schon verwendet');
    this.#seen.set(id, now + 2 * FRESH_MS);
    return payload as T;
  }

  #derive(master: string, salt: Buffer): Buffer {
    return scryptSync(master.normalize('NFC'), salt, 32, SCRYPT);
  }

  #store(): void {
    const box = { v: 1, salt: this.#salt!.toString('base64'), ...encrypt(this.#key!, JSON.stringify(this.#entries)) };
    writeFileSync(`${this.#file}.tmp`, JSON.stringify(box), { mode: 0o600 });
    renameSync(`${this.#file}.tmp`, this.#file);
  }

  init(master: string): void {
    if (this.initialized) throw new Error('Den Tresor gibt es schon');
    if (typeof master !== 'string' || master.length < 10) throw new Error('Das Tresor-Passwort braucht mindestens 10 Zeichen');
    this.#salt = randomBytes(16);
    this.#key = this.#derive(master, this.#salt);
    this.#entries = [];
    this.#store();
    this.#tryRemember();
  }

  #throttle(now = Date.now()): void {
    this.#failures = this.#failures.filter((t) => now - t < 60_000);
    if (this.#failures.length >= 5) throw new Error('Zu viele Fehlversuche. Warte eine Minute.');
  }

  unlock(master: string): void {
    this.#throttle();
    if (!this.initialized) throw new Error('Es gibt noch keinen Tresor');
    const box = JSON.parse(readFileSync(this.#file, 'utf8'));
    const salt = Buffer.from(box.salt, 'base64');
    const key = this.#derive(String(master), salt);
    let entries: Entry[];
    try {
      entries = JSON.parse(decrypt(key, box));
    } catch {
      this.#failures.push(Date.now());
      throw new Error('Falsches Tresor-Passwort');
    }
    this.#salt = salt;
    this.#key = key;
    this.#entries = entries;
    this.#tryRemember();
  }

  lock(): void {
    this.#key?.fill(0);
    this.#key = null;
    this.#entries = [];
  }

  /** Wer ein Tresor-Passwort mitschickt, muss das richtige haben. */
  #confirm(master: string): void {
    this.#requireOpen();
    this.#throttle();
    if (!timingSafeEqual(this.#derive(String(master), this.#salt!), this.#key!)) {
      this.#failures.push(Date.now());
      throw new Error('Falsches Tresor-Passwort');
    }
  }

  #requireOpen(): void {
    if (!this.#key) throw new Error(this.initialized ? 'Der Tresor ist gesperrt. Der Mensch muss ihn in der App entsperren.' : 'Es gibt noch keinen Tresor. Der Mensch legt ihn in der App an.');
  }

  list(): Omit<Entry, 'password'>[] {
    if (!this.initialized) return [];
    this.#requireOpen();
    return this.#entries.map(({ password, ...rest }) => rest);
  }

  get(id: string): Entry {
    this.#requireOpen();
    const entry = this.#entries.find((e) => e.id === id);
    if (!entry) throw new Error('Diesen Zugang gibt es nicht');
    return entry;
  }

  save(master: string | undefined, input: { id?: string; name?: string; domain?: string; username?: string; password?: string; ask?: boolean }): string {
    if (master === undefined) this.ensure();
    else this.#confirm(master);
    const old = input.id ? this.#entries.find((e) => e.id === input.id) : undefined;
    if (input.id && !old) throw new Error('Diesen Zugang gibt es nicht');
    const domain = normalizeDomain(String(input.domain ?? ''));
    if (MONEY.test(domain)) throw new Error('Bank-, Bezahl- und Handelskonten nimmt der Tresor nicht an');
    // Die Domain entscheidet, wohin das Passwort darf: wer sie ändert, muss es kennen
    if (old && old.domain !== domain && !input.password) throw new Error('Für eine andere Domain gib das Passwort noch einmal ein');
    const name = String(input.name ?? '').trim().slice(0, 100) || domain;
    const password = input.password ? String(input.password) : old?.password;
    if (!password) throw new Error('Das Passwort fehlt');
    const entry: Entry = { id: old?.id ?? randomUUID().slice(0, 8), name, domain, username: String(input.username ?? '').slice(0, 200), password: password.slice(0, 1000), ask: input.ask ?? old?.ask ?? false };
    this.#entries = old ? this.#entries.map((e) => (e.id === old.id ? entry : e)) : [...this.#entries, entry];
    this.#store();
    return entry.id;
  }

  find(domain: string, username: string): Entry | undefined {
    return this.#entries.find((e) => e.domain === domain && e.username === username);
  }

  /**
   * Speichert, was der Mensch gerade selbst auf dieser Domain eingetippt hat (vom Wächter beobachtet).
   * Weder Domain noch Inhalt kommen von außen.
   */
  keep(domain: string, username: string, password: string): void {
    this.ensure();
    const old = this.find(domain, username);
    const entry: Entry = { id: old?.id ?? randomUUID().slice(0, 8), name: old?.name ?? domain, domain, username, password: password.slice(0, 1000), ask: old?.ask ?? false };
    this.#entries = old ? this.#entries.map((e) => (e.id === old.id ? entry : e)) : [...this.#entries, entry];
    this.#store();
  }

  remove(master: string | undefined, id: string): void {
    if (master === undefined) this.#requireOpen();
    else this.#confirm(master);
    this.#entries = this.#entries.filter((e) => e.id !== id);
    this.#store();
  }

  /** Alles, was nie in einer Ausgabe stehen darf. */
  secrets(): string[] {
    return this.#entries.map((e) => e.password);
  }
}
