/**
 * Die eine Liste unter „Quellen“: jeder Dienst genau einmal, mit dem Weg, auf dem Eddie ihn liest. Gibt es eine
 * Verbindung oder ein Befehlsprogramm, nimmt er die; sonst die Webseite in seinem Browser.
 */
import { TEMPLATES, type Service, type ServiceKind } from '../../shared/services.ts';
import type { Config, WatcherSetting } from './config.ts';
import { saveToolNote } from './tool-notes.ts';

/** Was der Website-MCP direkt kann: zuverlässiger als die Seite zu lesen, und er kann dort auch schreiben. */
const WEBSITE_ROUTES = [
  ['mail', /schul.*mail|webmail/i],
  ['moodle', /moodle/i],
  ['vertretung', /vertretung/i],
  ['navigium', /navigium/i],
  ['dayloop', /dayloop/i],
] as const;
export type WebsiteRoute = (typeof WEBSITE_ROUTES)[number][0];

/** Wie eingesammelt wird */
export type Route =
  | { by: 'gmail' | 'calendar' | 'timetable' | 'none' }
  | { by: 'website'; what: WebsiteRoute; server: string }
  | { by: 'signal'; watcher: WatcherSetting }
  | { by: 'watcher'; watcher: WatcherSetting }
  | { by: 'browser'; url: string };

export interface Entry extends Service {
  route: Route;
}

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

export const websiteName = (config: Config): string | null => Object.keys(config.value.mcpServers).find((n) => /^(website|dayloop)/i.test(n)) ?? null;

const SHEET = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]{10,}(\/[\w\-./?=#&]*)?$/;
const ORDER: ServiceKind[] = ['whatsapp', 'signal', 'telegram', 'discord', 'gmail', 'mail', 'school', 'page', 'dayloop', 'calendar', 'timetable', 'connection', 'program'];

function kindOfWatcher(w: WatcherSetting): ServiceKind {
  const where = host(w.url ?? '');
  const text = `${w.name} ${where}`;
  if (w.type === 'signal') return 'signal';
  if (w.type === 'imap') return 'mail';
  if (w.type === 'ics') return 'calendar';
  if (w.type === 'command') return 'program';
  if (w.type === 'mcp') return 'connection';
  const known = TEMPLATES.find((t) => t.match.test(text));
  if (known) return known.kind;
  return /^(web)?mail\./.test(where) ? 'mail' : 'page';
}

export function listServices(config: Config, sheet: string): Entry[] {
  const { watchers, summary, dayloopUrl, toolNotes } = config.value;
  const website = websiteName(config);
  const entries: Entry[] = [];
  const add = (e: Omit<Entry, 'on' | 'task' | 'missing' | 'uses' | 'own'> & Partial<Pick<Entry, 'task' | 'missing' | 'uses' | 'own'>>) =>
    entries.push({ missing: '', uses: null, own: false, ...e, on: !summary.off.includes(e.id), task: summary.tasks[e.id] ?? e.task ?? '' });

  for (const w of watchers) {
    const kind = kindOfWatcher(w);
    const base = { id: w.id, name: w.name, kind, own: true, task: w.instruction };
    if (w.type === 'signal') {
      add({ ...base, via: 'signal-cli', open: { how: 'app', url: '' }, uses: { kind: 'cli', name: 'signal-cli' }, route: { by: 'signal', watcher: w } });
      continue;
    }
    if (w.type === 'browser') {
      const url = w.url ?? '';
      const open = url ? { how: 'browser' as const, url } : { how: 'none' as const, url: '' };
      const text = `${w.name} ${host(url)}`;
      const direct = website ? WEBSITE_ROUTES.find(([, match]) => match.test(text)) : undefined;
      if (host(url) === 'mail.google.com') add({ ...base, via: 'Claude-Konnektor', open: { how: 'app', url }, url, route: { by: 'gmail' } });
      else if (direct) add({ ...base, via: website!, open, url, uses: { kind: 'mcp', name: website! }, route: { by: 'website', what: direct[0], server: website! } });
      else add({ ...base, via: 'Browser', open, url, missing: url ? '' : 'Adresse fehlt', route: url ? { by: 'browser', url } : { by: 'none' } });
      continue;
    }
    const program = w.type === 'command' ? (w.command ?? '').trim().split(/\s+/)[0]!.replace(/^["']|["']$/g, '').replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase() : '';
    add({
      ...base,
      via: w.type === 'imap' ? 'Postfach (IMAP)' : w.type === 'ics' ? 'Kalender-Adresse' : w.type === 'command' ? 'Befehl' : (w.server ?? 'Verbindung'),
      open: { how: 'none', url: '' },
      url: w.type === 'ics' ? (w.url ?? '') : undefined,
      missing: w.type === 'imap' && !w.passwordFile ? 'App-Passwort fehlt' : '',
      uses: w.type === 'command' && program ? { kind: 'cli', name: program } : w.type === 'mcp' && w.server ? { kind: 'mcp', name: w.server } : null,
      route: { by: 'watcher', watcher: w },
    });
  }

  const has = (kind: ServiceKind) => entries.some((e) => e.kind === kind);
  if (!has('gmail')) add({ id: 'gmail', name: 'Gmail', kind: 'gmail', via: 'Claude-Konnektor', open: { how: 'app', url: 'https://mail.google.com/mail/' }, route: { by: 'gmail' } });
  if (!has('dayloop'))
    add({
      id: 'dayloop',
      name: 'Dayloop',
      kind: 'dayloop',
      via: website ?? 'Browser',
      open: dayloopUrl ? { how: 'browser', url: dayloopUrl } : { how: 'none', url: '' },
      url: dayloopUrl,
      missing: dayloopUrl || website ? '' : 'Adresse fehlt',
      uses: website ? { kind: 'mcp', name: website } : null,
      route: website ? { by: 'website', what: 'dayloop', server: website } : dayloopUrl ? { by: 'browser', url: dayloopUrl } : { by: 'none' },
    });
  if (!entries.some((e) => e.id === 'calendar'))
    add({ id: 'calendar', name: 'Kalender', kind: 'calendar', via: 'Handy', open: { how: 'app', url: 'https://calendar.google.com/' }, route: { by: 'calendar' } });
  if (!has('timetable'))
    add({
      id: 'timetable',
      name: 'Stundenplan',
      kind: 'timetable',
      via: 'Claude-Konnektor',
      open: sheet ? { how: 'app', url: sheet } : { how: 'none', url: '' },
      url: sheet,
      missing: sheet ? '' : 'Link zum Sheet fehlt',
      route: sheet ? { by: 'timetable' } : { by: 'none' },
    });

  // Programme und Verbindungen mit Auftrag, die noch zu keinem Dienst gehören
  for (const note of toolNotes) {
    if (entries.some((e) => e.uses?.kind === note.kind && e.uses.name === note.name)) continue;
    add({ id: `tool:${note.kind}:${note.name}`, name: note.name, kind: note.kind === 'mcp' ? 'connection' : 'program', via: note.kind === 'mcp' ? 'Verbindung' : 'Programm', open: { how: 'none', url: '' }, own: true, task: note.task, route: { by: 'none' } });
  }

  return entries.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

/** Ohne den Weg dahinter: so sehen es die Apps. */
export const publicService = ({ route: _route, ...service }: Entry): Service => service;

export interface ServiceChange {
  id: string;
  on?: boolean;
  task?: string;
  name?: string;
  url?: string;
}

const webAddress = (value: string): string => {
  if (!value) return '';
  const url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) throw new Error('Das ist keine Webadresse.');
  return url.href;
};

/** Was der Mensch im Zahnrad-Blatt geändert hat. `setSheet` merkt sich den Link zum Stundenplan. */
export function saveService(config: Config, sheet: string, change: ServiceChange, setSheet: (url: string) => void): void {
  const entry = listServices(config, sheet).find((e) => e.id === change.id);
  if (!entry) throw new Error('Diesen Dienst gibt es nicht.');
  const { id } = entry;
  const summary = structuredClone(config.value.summary);
  if (change.on !== undefined) summary.off = change.on ? summary.off.filter((x) => x !== id) : [...new Set([...summary.off, id])];
  if (change.task !== undefined) {
    const task = change.task.trim().slice(0, 600);
    if (id.startsWith('tool:')) saveToolNote(config, { kind: id.split(':')[1], name: entry.name, task });
    else if (task) summary.tasks[id] = task;
    else delete summary.tasks[id];
  }
  const patch: Record<string, unknown> = { summary };
  const watcher = config.value.watchers.find((w) => w.id === id);
  // ein gestrichener Auftrag soll nicht aus der alten Quelle wiederkommen
  const forget = change.task !== undefined && !change.task.trim() && !!watcher?.instruction;
  const name = change.name?.trim().slice(0, 60);
  if (watcher && (forget || name || change.url !== undefined)) {
    patch.watchers = config.value.watchers.map((w) =>
      w.id !== id ? w : { ...w, ...(forget ? { instruction: '' } : {}), ...(name ? { name } : {}), ...(change.url !== undefined && (w.type === 'browser' || w.type === 'ics') ? { url: webAddress(change.url.trim()) } : {}) },
    );
  } else if (change.url !== undefined && id === 'dayloop') patch.dayloopUrl = webAddress(change.url.trim());
  else if (change.url !== undefined && id === 'timetable') {
    const url = change.url.trim();
    if (url && !SHEET.test(url)) throw new Error('Das ist kein Link zu einem Google-Sheet.');
    if (url !== sheet) setSheet(url);
  }
  config.update(patch);
}

/** Eine Kachel aus „+“: legt die Quelle an und sagt, unter welcher Kennung sie jetzt steht. */
export function addService(config: Config, sheet: string, input: { template?: string; name?: string; url?: string }): string {
  const template = TEMPLATES.find((t) => t.id === input.template);
  if (input.template && !template?.add) {
    if (template) return listServices(config, sheet).find((e) => e.kind === template.kind)?.id ?? template.id;
    throw new Error('Diese Kachel gibt es nicht.');
  }
  const name = (input.name?.trim() || template?.name || '').slice(0, 60);
  if (!name) throw new Error('Gib dem Dienst einen Namen.');
  const type = template?.add?.type ?? 'browser';
  const url = type === 'browser' ? webAddress(input.url?.trim() || template?.add?.url || '') : '';
  if (type === 'browser' && !url) throw new Error('Trag die Adresse der Seite ein.');
  const taken = new Set(config.value.watchers.map((w) => w.id));
  const base = (template?.id ?? name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')) || 'dienst';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  config.update({ watchers: [...config.value.watchers, { id, name, type, ...(url ? { url } : {}), everyMinutes: type === 'signal' ? 5 : 60, enabled: true }] });
  return id;
}

export function removeService(config: Config, sheet: string, id: string): void {
  const entry = listServices(config, sheet).find((e) => e.id === id);
  if (!entry?.own) throw new Error('Diesen Dienst kannst du nur abschalten, nicht entfernen.');
  if (id.startsWith('tool:')) return void saveToolNote(config, { kind: id.split(':')[1], name: entry.name, task: '' });
  const summary = structuredClone(config.value.summary);
  summary.off = summary.off.filter((x) => x !== id);
  delete summary.tasks[id];
  config.update({ summary, watchers: config.value.watchers.filter((w) => w.id !== id) });
}
