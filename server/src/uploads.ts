/**
 * Anhänge aus den Apps: Ton, Video und Dateien kommen in Stücken an und liegen dann im Arbeitsordner, wo Eddie sie
 * lesen kann. Nach 30 Tagen räumt der Nachtlauf sie weg.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_UPLOAD = 200 * 1024 * 1024;
const CHUNK = 2 * 1024 * 1024;

export type AttachmentKind = 'audio' | 'video' | 'datei';

export interface Attachment {
  id: string;
  name: string;
  path: string;
  kind: AttachmentKind;
  size: number;
}

/** Nur der Name, ohne Pfad und ohne Zeichen, die irgendwo etwas anderes bedeuten. */
export function safeName(raw: unknown): string {
  const base = String(raw ?? '').split(/[\\/]/).pop()!.replace(/[^\p{L}\p{N} ._()-]+/gu, '_').replace(/^[. ]+/, '').trim();
  const dot = base.lastIndexOf('.');
  const ending = dot > 0 && base.length - dot <= 10 ? base.slice(dot) : '';
  return (base.slice(0, base.length - ending.length).slice(0, 80) || 'datei') + ending;
}

const kindOf = (mime: string): AttachmentKind => (mime.startsWith('audio/') ? 'audio' : mime.startsWith('video/') ? 'video' : 'datei');
const day = (d = new Date()) => d.toLocaleDateString('sv');

export class Uploads {
  #root: string;
  #open = new Map<string, Attachment & { received: number }>();
  #ready = new Map<string, Attachment>();

  constructor(work: string) {
    this.#root = join(work, 'anhaenge');
  }

  start(input: { name?: unknown; size?: unknown; mime?: unknown }): { id: string } {
    const size = Number(input.size);
    if (!Number.isInteger(size) || size <= 0) throw new Error('Die Datei ist leer.');
    if (size > MAX_UPLOAD) throw new Error('Die Datei ist zu groß (höchstens 200 MB).');
    if (this.#open.size >= 30) throw new Error('Zu viele Uploads auf einmal.');
    const id = randomUUID().slice(0, 8);
    const name = safeName(input.name);
    const dir = join(this.#root, day());
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `${id}-${name}`);
    writeFileSync(`${path}.teil`, '', { mode: 0o600 });
    this.#open.set(id, { id, name, path, kind: kindOf(String(input.mime ?? '')), size, received: 0 });
    return { id };
  }

  chunk(id: unknown, data: unknown): { received: number } {
    const upload = this.#open.get(String(id));
    if (!upload) throw new Error('Dieser Upload ist nicht offen.');
    const bytes = Buffer.from(String(data ?? ''), 'base64');
    if (!bytes.length || bytes.length > CHUNK || upload.received + bytes.length > upload.size) {
      this.#drop(upload);
      throw new Error('Der Upload passt nicht zur angekündigten Größe.');
    }
    appendFileSync(`${upload.path}.teil`, bytes);
    upload.received += bytes.length;
    return { received: upload.received };
  }

  finish(id: unknown): { id: string; name: string; size: number } {
    const upload = this.#open.get(String(id));
    if (!upload) throw new Error('Dieser Upload ist nicht offen.');
    if (upload.received !== upload.size) {
      this.#drop(upload);
      throw new Error('Die Datei kam nicht vollständig an.');
    }
    renameSync(`${upload.path}.teil`, upload.path);
    this.#open.delete(upload.id);
    const { received: _, ...done } = upload;
    this.#ready.set(done.id, done);
    return { id: done.id, name: done.name, size: done.size };
  }

  get(id: unknown): Attachment {
    const found = this.#ready.get(String(id));
    if (!found || !existsSync(found.path)) throw new Error('Der Anhang ist nicht mehr da. Häng ihn nochmal an.');
    return found;
  }

  #drop(upload: Attachment): void {
    this.#open.delete(upload.id);
    rmSync(`${upload.path}.teil`, { force: true });
  }

  sweep(days = 30, now = Date.now()): void {
    if (!existsSync(this.#root)) return;
    const limit = day(new Date(now - days * 86_400_000));
    for (const folder of readdirSync(this.#root)) {
      if (/^\d{4}-\d\d-\d\d$/.test(folder) && folder < limit) rmSync(join(this.#root, folder), { recursive: true, force: true });
    }
  }
}
