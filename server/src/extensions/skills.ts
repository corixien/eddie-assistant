/**
 * Skills: Anleitungen, die im Chat mit /name aufgerufen werden. Sie liegen im Gehirn unter skills/<name>/SKILL.md,
 * Mensch und Eddie dürfen sie ändern. Eddie schreibt sie nur im Gespräch (brain_write, die alte Fassung landet im
 * Papierkorb), nie in einem Lauf, der für sich arbeitet.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { SkillInfo } from '../../../shared/extensions.ts';

export const SKILL_NAME = /^[a-z0-9äöüß][a-z0-9äöüß-]{0,62}$/;

export const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '');

/** Die Kopfzeilen zwischen den --- Strichen; gelesen werden nur einfache und mehrzeilige Werte. */
export function frontmatter(text: string): { fields: Record<string, string>; body: string } {
  const match = text.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { fields: {}, body: text };
  const fields: Record<string, string> = {};
  const lines = match[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (!line) continue;
    let value = line[2]!.trim();
    if (value === '' || /^[|>][+-]?$/.test(value)) {
      const more: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) more.push(lines[++i]!.trim());
      value = more.join(' ');
    } else if (/^".*"$/.test(value) || /^'.*'$/.test(value)) value = value.slice(1, -1);
    fields[line[1]!] = value;
  }
  return { fields, body: match[2]! };
}

const oneLine = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);

export class Skills {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }

  /** Skills aus dem früheren Ordner herüberholen; was es im Gehirn schon gibt, bleibt stehen. */
  adopt(old: string): void {
    if (!existsSync(old)) return;
    for (const name of readdirSync(old)) {
      if (SKILL_NAME.test(name) && !existsSync(join(this.dir, name))) renameSync(join(old, name), join(this.dir, name));
    }
    if (!readdirSync(old).length) rmSync(old, { recursive: true, force: true });
  }

  /** Die mitgelieferten Skills einmal anlegen. Was der Mensch gelöscht hat, kommt nicht wieder. */
  seed(builtins: { name: string; description: string; text: string }[]): void {
    const file = join(this.dir, '.seeded.json');
    let seeded: string[] = [];
    try {
      seeded = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      /* noch nie */
    }
    const fresh = builtins.filter((b) => !seeded.includes(b.name));
    if (!fresh.length) return;
    for (const b of fresh) {
      if (!this.has(b.name)) this.write(b.name, [{ path: 'SKILL.md', data: `---\nname: ${b.name}\ndescription: ${b.description}\n---\n\n${b.text}\n` }], 'mitgeliefert');
    }
    writeFileSync(file, JSON.stringify([...seeded, ...fresh.map((b) => b.name)]));
  }

  /** Die Anleitung ohne Kopfzeilen; leer, wenn es den Skill nicht gibt. */
  body(name: string): string {
    return this.has(name) ? frontmatter(readFileSync(join(this.dir, name, 'SKILL.md'), 'utf8')).body.trim().slice(0, 20_000) : '';
  }

  list(): SkillInfo[] {
    if (!existsSync(this.dir)) return [];
    const out: SkillInfo[] = [];
    for (const name of readdirSync(this.dir).sort()) {
      const file = join(this.dir, name, 'SKILL.md');
      if (!SKILL_NAME.test(name) || !existsSync(file)) continue;
      const { fields, body } = frontmatter(readFileSync(file, 'utf8'));
      const meta = join(this.dir, name, '.eddie.json');
      let origin = 'selbst angelegt';
      try {
        if (existsSync(meta)) origin = String(JSON.parse(readFileSync(meta, 'utf8')).origin ?? origin);
      } catch {
        /* ohne Herkunft */
      }
      out.push({ name, description: oneLine(fields.description || body.split('\n').find((l) => l.trim()) || '', 300), origin });
    }
    return out;
  }

  has(name: string): boolean {
    return SKILL_NAME.test(name) && existsSync(join(this.dir, name, 'SKILL.md'));
  }

  /** Ein freier Name: `wunsch`, sonst `wunsch-2` … */
  free(wish: string): string {
    const base = slug(wish) || 'skill';
    let name = base;
    for (let i = 2; this.has(name); i++) name = `${base.slice(0, 60)}-${i}`;
    return name;
  }

  write(name: string, files: { path: string; data: Buffer | string }[], origin: string): void {
    if (!SKILL_NAME.test(name)) throw new Error('Ungültiger Name');
    if (!files.some((f) => f.path === 'SKILL.md')) throw new Error('Dort liegt keine SKILL.md');
    const target = join(this.dir, name);
    const temp = join(this.dir, `.${name}.neu`);
    rmSync(temp, { recursive: true, force: true });
    for (const file of files) {
      const path = this.#inside(temp, file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.data);
    }
    writeFileSync(join(temp, '.eddie.json'), JSON.stringify({ origin }));
    rmSync(target, { recursive: true, force: true });
    renameSync(temp, target);
  }

  create(name: string, description: string, instructions: string): string {
    const free = this.free(name);
    if (!description.trim() || !instructions.trim()) throw new Error('Beschreibung und Anleitung dürfen nicht leer sein');
    const text = `---\nname: ${free}\ndescription: ${oneLine(description, 300)}\n---\n\n${instructions.trim().slice(0, 40_000)}\n`;
    this.write(free, [{ path: 'SKILL.md', data: text }], 'selbst angelegt');
    return free;
  }

  /** Die Anleitung oder eine Datei daneben, als Text. */
  read(name: string, file = 'SKILL.md'): string {
    if (!this.has(name)) throw new Error(`Den Skill „${name}“ gibt es nicht`);
    const root = join(this.dir, name);
    const path = this.#inside(root, file);
    if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`Die Datei ${file} gibt es in diesem Skill nicht`);
    const text = readFileSync(path, 'utf8').slice(0, 60_000);
    if (file !== 'SKILL.md') return text;
    const others = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.') && !(e.name === 'SKILL.md' && resolve(e.parentPath) === resolve(root)))
      .map((e) => relative(root, join(e.parentPath, e.name)).split(sep).join('/'));
    return others.length ? `${text}\n\n[Weitere Dateien in diesem Skill, mit skill_read und file lesen (Ordner: ${root}): ${others.slice(0, 80).join(', ')}]` : text;
  }

  remove(name: string): boolean {
    if (!this.has(name)) return false;
    rmSync(join(this.dir, name), { recursive: true, force: true });
    return true;
  }

  #inside(root: string, file: string): string {
    const path = resolve(root, file);
    const rel = relative(resolve(root), path);
    if (!rel || rel.startsWith('..') || resolve(rel) === rel) throw new Error('Ungültiger Dateiname');
    return path;
  }
}
