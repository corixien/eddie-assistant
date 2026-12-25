import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import type { DeviceKind } from '../../shared/protocol.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIR_MINUTES = 10;

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function createPairCode(db: Db): string {
  // 8 Zeichen aus 32 = 40 Bit; gültig 10 Minuten, einmal
  const bytes = randomBytes(8);
  const code = [...bytes].map((b) => ALPHABET[b % 32]).join('');
  db.addPairCode(sha256(code), Date.now() + PAIR_MINUTES * 60_000);
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function redeem(db: Db, code: string, name: string, kind: DeviceKind): { token: string; deviceId: string; name: string; kind: DeviceKind } {
  if (!db.takePairCode(sha256(normalizeCode(code)))) throw new Error('Der Code ist falsch oder abgelaufen');
  return addDevice(db, name, kind);
}

export function addDevice(db: Db, name: string, kind: DeviceKind) {
  const token = randomBytes(32).toString('base64url');
  const deviceId = randomUUID();
  const clean = name.trim().replace(/[\x00-\x1f]/g, '').slice(0, 60) || (kind === 'phone' ? 'Handy' : 'PC');
  db.addDevice(deviceId, clean, kind, sha256(token));
  return { token, deviceId, name: clean, kind };
}

export function authenticate(db: Db, token: unknown) {
  return typeof token === 'string' && token.length > 20 ? db.deviceByTokenHash(sha256(token)) : null;
}

export function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(a.address)) return a.address;
    }
  }
  return null;
}

export function serverUrl(config: Config, port = config.value.port): string {
  const { publicUrl, host } = config.value;
  if (publicUrl) return publicUrl.replace(/\/+$/, '');
  if (host === '0.0.0.0' || host === '::') return `http://${lanAddress() ?? '127.0.0.1'}:${port}`;
  return `http://${host}:${port}`;
}

export const pairLink = (url: string, code: string) => `eddie://pair?url=${encodeURIComponent(url)}&code=${encodeURIComponent(code)}`;

/** Bremse gegen Durchprobieren: höchstens n Versuche je Zeitfenster. */
export class Limiter {
  #hits: number[] = [];
  #max: number;
  #window: number;
  constructor(max = 10, windowMs = 10 * 60_000) {
    this.#max = max;
    this.#window = windowMs;
  }
  allow(now = Date.now()): boolean {
    this.#hits = this.#hits.filter((t) => now - t < this.#window);
    if (this.#hits.length >= this.#max) return false;
    this.#hits.push(now);
    return true;
  }
}
