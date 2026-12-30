import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { DEFAULT_AVATAR, EYE_IDS, SHAPE_IDS } from '../../shared/avatar.ts';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Uhrzeit als HH:MM');

const mcpServer = z.union([
  z.object({
    type: z.literal('stdio').default('stdio'),
    command: z.string(),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().optional(),
    /** Werkzeugnamen, die ohne Rückfrage laufen dürfen */
    allow: z.array(z.string()).default([]),
  }),
  z.object({
    type: z.literal('http'),
    url: z.string().url(),
    transport: z.enum(['http', 'sse']).optional(),
    /** Wie angemeldet wird; ohne Angabe: OAuth, sobald der Server danach fragt */
    auth: z.enum(['oauth', 'ondemand', 'key', 'none']).optional(),
    /** Wie Eddie sich beim Anmelde-Server vorstellt */
    client: z.enum(['cimd', 'dcr', 'own']).optional(),
    /** Von Hand eingetragen; über die Apps angelegte Werte liegen in secrets/ */
    headers: z.record(z.string(), z.string()).optional(),
    allow: z.array(z.string()).default([]),
  }),
]);

const watcher = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  enabled: z.boolean().default(true),
  /** Abstand zwischen zwei Läufen */
  everyMinutes: z.number().int().min(1).default(30),
  type: z.enum(['mcp', 'command', 'ics', 'imap', 'signal', 'browser']),
  /** Was Eddie bei dieser Quelle beachten soll (vom Menschen geschrieben) */
  instruction: z.string().default(''),
  server: z.string().optional(),
  tool: z.string().optional(),
  args: z.record(z.string(), z.unknown()).default({}),
  split: z.enum(['whole', 'lines', 'blocks', 'json']).default('blocks'),
  command: z.string().optional(),
  url: z.string().optional(),
  host: z.string().optional(),
  user: z.string().optional(),
  /** Name der Umgebungsvariable oder Datei mit dem App-Passwort, nie das Passwort selbst */
  passwordFile: z.string().optional(),
});

export const settingsSchema = z.object({
  port: z.number().int().min(1).max(65535).default(4517),
  host: z.string().default('127.0.0.1'),
  /** Unter dieser Adresse erreichen Geräte den Server von außen (z. B. Tailscale Funnel) */
  publicUrl: z.string().nullable().default(null),
  language: z.enum(['de', 'en']).default('de'),
  ownerName: z.string().default(''),
  /** So sieht Eddie aus, auf allen Geräten gleich */
  avatar: z
    .object({
      shape: z.enum(SHAPE_IDS).default(DEFAULT_AVATAR.shape),
      color: z.string().regex(/^#[0-9a-f]{6}$/i, 'Farbe als #rrggbb').default(DEFAULT_AVATAR.color),
      eyes: z.enum(EYE_IDS).default(DEFAULT_AVATAR.eyes),
    })
    .prefault({}),
  model: z
    .object({
      chat: z.string().default('claude-haiku-5-5'),
      background: z.string().default('claude-haiku-5-5'),
    })
    .prefault({}),
  quiet: z
    .object({
      nightFrom: clock.default('22:00'),
      nightTo: clock.default('07:00'),
      schoolDays: z.array(z.number().int().min(0).max(6)).default([1, 2, 3, 4, 5]),
      schoolFrom: clock.nullable().default('07:45'),
      schoolTo: clock.nullable().default('14:00'),
    })
    .prefault({}),
  briefing: z.object({ enabled: z.boolean().default(true), notBefore: clock.default('05:00') }).prefault({}),
  nightRun: clock.default('03:00'),
  backup: z.object({ dir: z.string().nullable().default(null), push: z.boolean().default(false), keep: z.number().int().min(1).default(7) }).prefault({}),
  /** ask = alles außer harmlosen Lesebefehlen fragt nach; free = nur Riskantes fragt nach */
  shell: z.enum(['ask', 'free']).default('ask'),
  allowTerminal: z.boolean().default(true),
  /** Wann Eddie nachfragt: nie, nur bei Riskantem, bei jedem Schritt. Gesperrtes bleibt in jeder Stufe gesperrt. */
  ask: z.enum(['never', 'risky', 'always']).default('risky'),
  /** Nachfragen, bevor Eddie ein gespeichertes Passwort einsetzt: nie, nur bei als wichtig markierten Zugängen, immer */
  vault: z.object({ ask: z.enum(['never', 'marked', 'always']).default('never') }).prefault({}),
  /** Linux: welcher X-Bildschirm ferngesteuert wird, z. B. :99 */
  screen: z.object({ display: z.string().regex(/^[\w.-]*:\d+(\.\d+)?$/).nullable().default(null) }).prefault({}),
  keeper: z.object({ socket: z.string().nullable().default(null), headless: z.boolean().default(true), executable: z.string().nullable().default(null) }).prefault({}),
  claudePath: z.string().nullable().default(null),
  /** Adresse der eigenen Dayloop-App; sie erscheint unter „Quellen“ als Seite in Eddie. Leer: noch keine. */
  dayloopUrl: z.string().max(300).regex(/^(https?:\/\/[^\s"'<>]+)?$/, 'Das ist keine Webadresse').default(''),
  /** Eddie auch in der Claude-App anbieten (Remote Control); braucht eine Anmeldung bei claude.ai */
  claudeApp: z.boolean().default(false),
  mcpServers: z.record(z.string(), mcpServer).default({}),
  watchers: z.array(watcher).default([]),
  /** Programme und Verbindungen, zu denen der Mensch Eddie gesagt hat, was er damit tun soll */
  toolNotes: z
    .array(z.object({ kind: z.enum(['cli', 'mcp']), name: z.string().min(1).max(80), task: z.string().min(1).max(600) }))
    .max(40)
    .default([]),
  /** „Zusammenfassen“: welche Dienste nicht dabei sind und was Eddie bei einem tun soll. Ohne Eintrag ist ein Dienst dabei. */
  summary: z
    .object({
      off: z.array(z.string().max(100)).default([]),
      tasks: z.record(z.string(), z.string().max(600)).default({}),
      /** eigene Anzeigenamen; die Quelle selbst behält ihren, daran wird der Weg erkannt */
      names: z.record(z.string(), z.string().max(60)).default({}),
      /** fest gewählter Weg; ohne Eintrag: die Verbindung, und wenn die nicht geht, der Browser */
      ways: z.record(z.string(), z.enum(['direct', 'browser'])).default({}),
    })
    .prefault({}),
  /** Vom Menschen mit „immer erlauben“ bestätigte Muster */
  allowRules: z.array(z.string()).default([]),
});

export type Settings = z.infer<typeof settingsSchema>;
export type McpServerSetting = Settings['mcpServers'][string];
export type WatcherSetting = Settings['watchers'][number];

export interface Paths {
  home: string;
  settings: string;
  db: string;
  brain: string;
  work: string;
  trash: string;
  secrets: string;
}

export function paths(home = process.env.EDDIE_HOME || join(homedir(), '.eddie')): Paths {
  return {
    home,
    settings: join(home, 'settings.json'),
    db: join(home, 'eddie.db'),
    brain: join(home, 'brain'),
    work: join(home, 'work'),
    trash: join(home, 'trash'),
    secrets: join(home, 'secrets'),
  };
}

export class Config {
  readonly paths: Paths;
  #settings: Settings;

  constructor(p: Paths = paths()) {
    this.paths = p;
    for (const dir of [p.home, p.brain, p.work, p.trash, p.secrets]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#settings = this.#read();
    if (!existsSync(p.settings)) this.save(this.#settings);
  }

  get value(): Settings {
    return this.#settings;
  }

  #read(): Settings {
    if (!existsSync(this.paths.settings)) return settingsSchema.parse({});
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.paths.settings, 'utf8').replace(/^﻿/, ''));
    } catch (error) {
      throw new Error(`${this.paths.settings} ist kein gültiges JSON: ${(error as Error).message}`);
    }
    return settingsSchema.parse(raw);
  }

  reload(): Settings {
    this.#settings = this.#read();
    return this.#settings;
  }

  /** Teilweise Änderung; ungültige Werte werden abgewiesen, bevor etwas geschrieben wird. */
  update(patch: Record<string, unknown>): Settings {
    const next = settingsSchema.parse(deepMerge(this.#settings, patch));
    this.save(next);
    return next;
  }

  save(settings: Settings): void {
    const tmp = `${this.paths.settings}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.paths.settings);
    try {
      chmodSync(this.paths.settings, 0o600);
    } catch {
      /* Windows kennt keine Unix-Rechte */
    }
    this.#settings = settings;
  }
}

function deepMerge(base: any, patch: any): any {
  if (Array.isArray(patch) || patch === null || typeof patch !== 'object') return patch;
  const out: any = { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    // ganze Listen nach Namen werden ersetzt, sonst ließe sich nichts daraus streichen
    out[key] = key === 'mcpServers' || key === 'tasks' || key === 'names' || key === 'ways' ? value : deepMerge(out[key], value);
  }
  return out;
}
