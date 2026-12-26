/**
 * Quellen, die Eddie auf Wunsch selbst einrichtet. Er schlägt vor, der Mensch bestätigt; Passwörter gehen nie
 * durch das Modell (das Postfach-Passwort trägt der Mensch in der App ein, Seiten-Logins füllt der Tresor).
 */
import { decide } from './agent/policy.ts';
import { policyContext } from './chat.ts';
import type { Config, WatcherSetting } from './config.ts';
import { slug } from './extensions/skills.ts';

export interface SourceInput {
  id?: string;
  name: string;
  type: WatcherSetting['type'];
  url?: string;
  command?: string;
  server?: string;
  tool?: string;
  args?: Record<string, unknown>;
  split?: WatcherSetting['split'];
  host?: string;
  user?: string;
  everyMinutes?: number;
  instruction?: string;
  enabled?: boolean;
}

export interface SourceStatus {
  id: string;
  lastRun: number | null;
  error: string | null;
}

const EVERY: Record<WatcherSetting['type'], number> = { imap: 15, ics: 60, browser: 60, command: 60, mcp: 60, signal: 5 };
const KIND: Record<WatcherSetting['type'], string> = { imap: 'Postfach', ics: 'Kalender', browser: 'Seite im Browser', command: 'Befehl', mcp: 'MCP-Werkzeug', signal: 'Signal' };

export class SourceBook {
  #config: Config;
  #watch: (id: string) => Promise<number>;
  #status: () => SourceStatus[];
  #changed: () => void;

  constructor(deps: { config: Config; watch(id: string): Promise<number>; status(): SourceStatus[]; changed(): void }) {
    this.#config = deps.config;
    this.#watch = deps.watch;
    this.#status = deps.status;
    this.#changed = deps.changed;
  }

  get #list(): WatcherSetting[] {
    return this.#config.value.watchers;
  }

  describe(): string {
    if (!this.#list.length) return 'Noch keine Quellen.';
    const status = new Map(this.#status().map((s) => [s.id, s]));
    return this.#list
      .map((w) => {
        const s = status.get(w.id);
        const state = !w.enabled ? 'aus' : s?.error ? `Fehler: ${s.error}` : s?.lastRun ? 'läuft' : 'noch nicht gelaufen';
        const password = w.type === 'imap' && !w.passwordFile ? ', App-Passwort fehlt' : '';
        return `${w.id}: ${w.name} (${KIND[w.type]}, alle ${w.everyMinutes} min, ${state}${password}) ${w.url ?? w.command ?? (w.type === 'mcp' ? `${w.server}.${w.tool}` : (w.user ?? ''))}${w.instruction ? ` | Beachten: ${w.instruction}` : ''}`;
      })
      .join('\n');
  }

  /** Prüft die Vorschläge und baut die neue Liste; noch wird nichts gespeichert. */
  plan(inputs: SourceInput[]): { next: WatcherSetting[]; ids: string[]; summary: string } {
    const next = structuredClone(this.#list);
    const ids: string[] = [];
    const lines: string[] = [];
    for (const input of inputs) {
      const at = input.id ? next.findIndex((w) => w.id === input.id) : -1;
      if (input.id && at < 0) throw new Error(`Die Quelle ${input.id} gibt es nicht`);
      const before = at >= 0 ? next[at]! : null;
      let id = before?.id;
      if (!id) {
        const base = slug(input.name).slice(0, 50) || 'quelle';
        id = base;
        for (let i = 2; next.some((w) => w.id === id); i++) id = `${base}-${i}`;
      }
      const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== ''));
      const type = input.type ?? before?.type;
      const merged: WatcherSetting = {
        enabled: true,
        everyMinutes: EVERY[type],
        instruction: '',
        args: {},
        split: 'blocks',
        ...(before && before.type === type ? before : {}),
        ...given,
        id,
        name: String(input.name ?? before?.name).slice(0, 60),
        type,
      } as WatcherSetting;
      // ein neues Ziel braucht ein neues Passwort, sonst ginge das alte an einen fremden Server
      if (before && (before.host !== merged.host || before.user !== merged.user)) delete merged.passwordFile;
      this.#check(merged);
      if (merged.type === 'imap' && !merged.passwordFile) merged.enabled = false;
      if (at >= 0) next[at] = merged;
      else next.push(merged);
      ids.push(id);
      const target = merged.url ?? merged.command ?? (merged.type === 'mcp' ? `${merged.server}: ${merged.tool} ${JSON.stringify(merged.args)}` : merged.type === 'imap' ? `${merged.user} auf ${merged.host}` : '');
      lines.push(`${before ? 'Ändern' : 'Neu'}: ${merged.name} (${KIND[merged.type]}, alle ${merged.everyMinutes} min)${target ? `\n${target}` : ''}${merged.instruction ? `\nBeachten: ${merged.instruction}` : ''}${merged.enabled ? '' : '\n(noch aus)'}`);
    }
    return { next, ids, summary: lines.join('\n\n') };
  }

  #check(w: WatcherSetting): void {
    if (w.type === 'browser' || w.type === 'ics') {
      const url = new URL(String(w.url ?? '').replace(/^webcal:/, 'https:'));
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`${w.name}: nur Webadressen`);
      if (url.username || url.password) throw new Error(`${w.name}: keine Zugangsdaten in der Adresse`);
      w.url = url.href;
    } else if (w.type === 'imap') {
      if (!w.host || !w.user) throw new Error(`${w.name}: Postfach-Server (host) und Adresse (user) fehlen`);
    } else if (w.type === 'command') {
      if (!w.command) throw new Error(`${w.name}: der Befehl fehlt`);
      const decision = decide('Bash', { command: w.command }, policyContext(this.#config));
      if (decision.kind === 'deny') throw new Error(`${w.name}: ${decision.reason}`);
    } else if (w.type === 'mcp') {
      if (!w.server || !this.#config.value.mcpServers[w.server]) throw new Error(`${w.name}: die Verbindung „${w.server ?? ''}“ gibt es nicht (Einstellungen → Erweiterungen)`);
      if (!w.tool) throw new Error(`${w.name}: das Werkzeug (tool) fehlt`);
    }
  }

  save(next: WatcherSetting[]): void {
    this.#config.update({ watchers: next });
    this.#changed();
  }

  find(id: string): WatcherSetting | undefined {
    return this.#list.find((w) => w.id === id);
  }

  remove(id: string): void {
    this.save(this.#list.filter((w) => w.id !== id));
  }

  /** Einmal jetzt prüfen und sagen, was dabei herauskam. */
  async run(id: string): Promise<string> {
    const source = this.find(id);
    if (!source) throw new Error(`Die Quelle ${id} gibt es nicht`);
    if (source.type === 'imap' && !source.passwordFile) return `${source.name}: Es fehlt das App-Passwort. Der Mensch trägt es unter Quellen → ${source.name} ein.`;
    const added = await this.#watch(id);
    const error = this.#status().find((s) => s.id === id)?.error;
    this.#changed();
    return error ? `${source.name}: ${error}` : `${source.name} lief ohne Fehler, ${added} neue Einträge.`;
  }
}
