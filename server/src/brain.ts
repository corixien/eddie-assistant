import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { BrainEntry } from '../../shared/protocol.ts';

export const FOLDERS = ['personen', 'schule', 'projekte', 'vorlieben', 'routinen', 'tagebuch'];
export const STICKY = 'haftzettel.md';
const MAX_FILE = 256 * 1024;
const MAX_STICKY = 4000;

const SEED: Record<string, string> = {
  [STICKY]: '# Haftzettel\n\nDas Wichtigste, das Eddie bei jedem Gespräch vor Augen hat.\n',
  'ueber-mich.md': '# Über mich\n\n(Wird beim Kennenlernen gefüllt.)\n',
};

/** Eddies Gehirn: ein Ordner mit Markdown-Dateien, die auch der Mensch lesen und ändern kann. */
export class Brain {
  readonly root: string;
  readonly trash: string;

  constructor(root: string, trash: string) {
    this.root = resolve(root);
    this.trash = resolve(trash);
    mkdirSync(this.root, { recursive: true });
    mkdirSync(this.trash, { recursive: true });
    for (const folder of FOLDERS) mkdirSync(join(this.root, folder), { recursive: true });
    for (const [name, content] of Object.entries(SEED)) {
      const file = join(this.root, name);
      if (!existsSync(file)) writeFileSync(file, content);
    }
  }

  /** Nur Markdown-Dateien innerhalb des Gehirns; alles andere wird abgewiesen. */
  resolve(path: string): string {
    const clean = String(path ?? '').replaceAll('\\', '/').replace(/^\/+/, '');
    if (!clean || clean.split('/').some((part) => part === '..' || part === '.' || part === '' || /[<>:"|?*\x00-\x1f]/.test(part))) {
      throw new Error(`Ungültiger Pfad: ${path}`);
    }
    if (!clean.toLowerCase().endsWith('.md')) throw new Error('Im Gehirn liegen nur .md-Dateien');
    const file = resolve(this.root, clean);
    // eine Verknüpfung im Gehirn darf nicht nach draußen führen
    let probe = file;
    while (!existsSync(probe)) probe = dirname(probe);
    const real = realpathSync(probe);
    const rootReal = realpathSync(this.root);
    if (real !== rootReal && !real.startsWith(rootReal + sep)) throw new Error(`Pfad führt aus dem Gehirn hinaus: ${path}`);
    return file;
  }

  #rel(file: string): string {
    return relative(this.root, file).replaceAll('\\', '/');
  }

  list(): BrainEntry[] {
    const out: BrainEntry[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.name.startsWith('.')) continue;
        if (entry.isDirectory()) {
          out.push({ path: this.#rel(full), dir: true, size: 0, modified: statSync(full).mtimeMs });
          walk(full);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          const info = statSync(full);
          out.push({ path: this.#rel(full), dir: false, size: info.size, modified: info.mtimeMs });
        }
      }
    };
    walk(this.root);
    return out.sort((a, b) => a.path.localeCompare(b.path, 'de'));
  }

  exists(path: string): boolean {
    return existsSync(this.resolve(path));
  }

  read(path: string): string {
    const file = this.resolve(path);
    if (!existsSync(file)) throw new Error(`Gibt es nicht: ${path}`);
    return readFileSync(file, 'utf8');
  }

  write(path: string, content: string): string {
    const file = this.resolve(path);
    if (Buffer.byteLength(content) > MAX_FILE) throw new Error('Datei wäre größer als 256 KB; bitte aufteilen');
    if (this.#rel(file) === STICKY && content.length > MAX_STICKY) {
      throw new Error(`Der Haftzettel darf höchstens ${MAX_STICKY} Zeichen haben; verschiebe Details in den Aktenschrank`);
    }
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file) && readFileSync(file, 'utf8') !== content) this.#keep(file, 'geaendert');
    writeFileSync(file, content);
    return this.#rel(file);
  }

  append(path: string, text: string): string {
    const current = this.exists(path) ? this.read(path) : `# ${basename(path, '.md')}\n`;
    return this.write(path, `${current.replace(/\n*$/, '\n')}${text.replace(/\n*$/, '\n')}`);
  }

  remove(path: string): void {
    const file = this.resolve(path);
    if (!existsSync(file)) throw new Error(`Gibt es nicht: ${path}`);
    if (this.#rel(file) === STICKY) throw new Error('Der Haftzettel kann nicht gelöscht werden');
    this.#keep(file, 'geloescht');
    rmSync(file);
  }

  #keep(file: string, why: 'geloescht' | 'geaendert'): void {
    const id = `${Date.now()}-${why}-${Math.random().toString(36).slice(2, 6)}`;
    const dir = join(this.trash, id);
    mkdirSync(dir, { recursive: true });
    copyFileSync(file, join(dir, 'datei.md'));
    writeFileSync(join(dir, 'info.json'), JSON.stringify({ path: this.#rel(file), why, ts: Date.now() }));
  }

  trashList(limit = 100): { id: string; path: string; why: string; ts: number }[] {
    return readdirSync(this.trash)
      .sort()
      .reverse()
      .slice(0, limit)
      .flatMap((id) => {
        try {
          return [{ id, ...JSON.parse(readFileSync(join(this.trash, id, 'info.json'), 'utf8')) }];
        } catch {
          return [];
        }
      });
  }

  restore(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new Error('Unbekannter Eintrag im Papierkorb');
    const dir = join(this.trash, id);
    const info = JSON.parse(readFileSync(join(dir, 'info.json'), 'utf8'));
    const content = readFileSync(join(dir, 'datei.md'), 'utf8');
    this.write(info.path, content);
    rmSync(dir, { recursive: true, force: true });
    return info.path;
  }

  purgeTrash(days = 30): number {
    let removed = 0;
    for (const entry of this.trashList(10_000)) {
      if (entry.ts < Date.now() - days * 86_400_000) {
        rmSync(join(this.trash, entry.id), { recursive: true, force: true });
        removed++;
      }
    }
    return removed;
  }

  /** Einfache Volltextsuche; alle Wörter müssen in der Datei vorkommen. */
  search(query: string, limit = 30): { path: string; line: number; text: string }[] {
    const words = query.toLocaleLowerCase('de').split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const hits: { path: string; line: number; text: string; score: number }[] = [];
    for (const entry of this.list()) {
      if (entry.dir) continue;
      const content = readFileSync(join(this.root, entry.path), 'utf8');
      const hay = `${entry.path}\n${content}`.toLocaleLowerCase('de');
      if (!words.every((w) => hay.includes(w))) continue;
      const lines = content.split('\n');
      let found = 0;
      lines.forEach((text, i) => {
        const low = text.toLocaleLowerCase('de');
        const score = words.filter((w) => low.includes(w)).length;
        if (score && found < 5) {
          hits.push({ path: entry.path, line: i + 1, text: text.trim().slice(0, 300), score });
          found++;
        }
      });
      if (!found) hits.push({ path: entry.path, line: 1, text: (lines[0] ?? '').slice(0, 300), score: 0 });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit).map(({ score: _, ...hit }) => hit);
  }

  sticky(): string {
    return readFileSync(join(this.root, STICKY), 'utf8').slice(0, MAX_STICKY);
  }

  pin(text: string): void {
    this.append(STICKY, `- ${text.trim().replace(/\s+/g, ' ')}`);
  }

  unpin(part: string): number {
    const needle = part.trim().toLocaleLowerCase('de');
    if (needle.length < 3) throw new Error('Bitte mindestens drei Zeichen der Zeile angeben');
    const lines = this.sticky().split('\n');
    const kept = lines.filter((l) => !(l.startsWith('- ') && l.toLocaleLowerCase('de').includes(needle)));
    const removed = lines.length - kept.length;
    if (removed) this.write(STICKY, kept.join('\n'));
    return removed;
  }

  /** Überblick für den Systemprompt: welche Akten es gibt, ohne deren Inhalt. */
  index(max = 80): string {
    // Skills stehen im Systemprompt schon mit Namen und Zweck
    const files = this.list().filter((e) => !e.dir && e.path !== STICKY && !e.path.startsWith('skills/'));
    const shown = files.filter((e) => !e.path.startsWith('tagebuch/')).slice(0, max);
    const diary = files.filter((e) => e.path.startsWith('tagebuch/')).length;
    return [...shown.map((e) => e.path), diary ? `tagebuch/ (${diary} Tage)` : ''].filter(Boolean).join('\n');
  }

  moveTo(path: string, target: string): string {
    const from = this.resolve(path);
    const to = this.resolve(target);
    if (!existsSync(from)) throw new Error(`Gibt es nicht: ${path}`);
    if (existsSync(to)) throw new Error(`Gibt es schon: ${target}`);
    mkdirSync(dirname(to), { recursive: true });
    renameSync(from, to);
    return this.#rel(to);
  }
}
