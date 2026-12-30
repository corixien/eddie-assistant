/**
 * Die eine Liste unter „Quellen“: jeder Dienst genau einmal, mit dem Weg, auf dem Eddie ihn liest. Gibt es eine
 * Verbindung oder ein Befehlsprogramm, nimmt er die, und die Webseite in seinem Browser, wenn die nicht geht. Der
 * Mensch kann den Weg je Dienst festlegen.
 */
import { TEMPLATES, type Service, type ServiceKind, type Way } from '../../shared/services.ts';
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
  | { by: 'sheet'; url: string }
  | { by: 'signal'; watcher: WatcherSetting }
  | { by: 'watcher'; watcher: WatcherSetting }
  | { by: 'browser'; url: string };

export interface Entry extends Service {
  route: Route;
  /** hierhin, wenn die Verbindung beim Lesen scheitert (nur bei „Automatisch“); sonst leer */
  fallback: string;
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

/** Worauf Eddie achtet, solange der Mensch nichts anderes hinschreibt. */
export function defaultTask(kind: ServiceKind, what: string): string {
  if (/moodle/i.test(what)) return 'Neue Aufgaben und Abgabefristen der nächsten 14 Tage, Noten und Nachrichten von Lehrkräften.';
  if (/vertretung/i.test(what)) return 'Ausfall, Vertretung und Raumwechsel für meine Klasse, heute und morgen.';
  if (/navigium/i.test(what)) return 'Offene Latein-Aufträge und bis wann sie fällig sind.';
  if (/docs\.google\.com|sheet|tabelle/i.test(what) && kind === 'page') return 'Was ist neu oder geändert? Nenne die Einträge mit Datum und ob ich etwas tun muss.';
  const tasks: Record<ServiceKind, string> = {
    whatsapp: 'Nachrichten, die eine Antwort von mir brauchen oder Termine nennen. Gruppen-Geplauder nur kurz.',
    signal: 'Nachrichten, die eine Antwort von mir brauchen oder Termine nennen.',
    telegram: 'Nachrichten, die eine Antwort von mir brauchen oder Termine nennen.',
    discord: 'Erwähnungen und Direktnachrichten; Server-Geplauder nur, wenn es mich betrifft.',
    gmail: 'Mails, die eine Antwort oder Frist haben, Rechnungen und Sicherheitswarnungen. Werbung nur zählen.',
    mail: 'Nachrichten von Lehrkräften und Schule: Fristen, Termine, Aufgaben, Ausfälle. Rundmails nur kurz.',
    school: 'Neue Aufgaben, Termine und Änderungen, die mich betreffen.',
    page: 'Was ist neu oder hat sich geändert, und muss ich etwas tun?',
    dayloop: 'Überfällige und heute fällige Aufgaben zuerst, dann die nächsten drei Tage.',
    calendar: 'Termine der nächsten sieben Tage; Überschneidungen und was Vorbereitung braucht.',
    timetable: 'Stunden von heute und morgen, erste und letzte Stunde, was ich mitbringen muss.',
    program: 'Was seit dem letzten Mal neu ist.',
    connection: 'Was seit dem letzten Mal neu ist.',
  };
  return tasks[kind];
}

interface Direct {
  route: Route;
  /** so heißt die Verbindung in der Oberfläche */
  label: string;
  uses?: Service['uses'];
}

interface Draft {
  id: string;
  name: string;
  kind: ServiceKind;
  open: Service['open'];
  own?: boolean;
  url?: string;
  task?: string;
  missing?: string;
  direct?: Direct;
  /** Adresse, unter der Eddie den Dienst im Browser lesen kann */
  web?: string;
}

export function listServices(config: Config, sheet: string): Entry[] {
  const { watchers, summary, dayloopUrl, toolNotes } = config.value;
  const website = websiteName(config);
  const entries: Entry[] = [];
  const add = ({ direct, web, ...d }: Draft) => {
    const chosen = summary.ways[d.id];
    const browser = !!web && (chosen === 'browser' || !direct);
    const ways: Way[] = [...(direct ? (['direct'] as const) : []), ...(web ? (['browser'] as const) : [])];
    entries.push({
      ...d,
      name: summary.names[d.id] ?? d.name,
      own: d.own ?? false,
      missing: d.missing ?? '',
      on: !summary.off.includes(d.id),
      task: summary.tasks[d.id] ?? (d.task || defaultTask(d.kind, `${d.name} ${d.url ?? web ?? ''}`)),
      way: chosen && ways.includes(chosen) ? chosen : 'auto',
      ways,
      connection: direct?.label ?? '',
      via: browser || !direct ? 'Browser' : direct.label,
      uses: browser ? null : (direct?.uses ?? null),
      route: browser ? { by: 'browser', url: web } : (direct?.route ?? { by: 'none' }),
      fallback: !browser && !chosen && web ? web : '',
    });
  };
  const gmail: Direct = { route: { by: 'gmail' }, label: 'Gmail-Konnektor' };
  const mcp = (what: WebsiteRoute, server: string): Direct => ({ route: { by: 'website', what, server }, label: server, uses: { kind: 'mcp', name: server } });

  for (const w of watchers) {
    const kind = kindOfWatcher(w);
    const base = { id: w.id, name: w.name, kind, own: true, task: w.instruction };
    if (w.type === 'signal') {
      add({ ...base, open: { how: 'app', url: '' }, direct: { route: { by: 'signal', watcher: w }, label: 'signal-cli', uses: { kind: 'cli', name: 'signal-cli' } } });
      continue;
    }
    if (w.type === 'browser') {
      const url = w.url ?? '';
      const open = url ? { how: 'browser' as const, url } : { how: 'none' as const, url: '' };
      const found = website ? WEBSITE_ROUTES.find(([, match]) => match.test(`${w.name} ${host(url)}`)) : undefined;
      if (host(url) === 'mail.google.com') add({ ...base, open: { how: 'app', url }, url, web: url, direct: gmail });
      else {
        const direct: Direct | undefined = found ? mcp(found[0], website!) : SHEET.test(url) ? { route: { by: 'sheet', url }, label: 'Google-Sheets-Konnektor' } : undefined;
        add({ ...base, open, url, web: url, direct, missing: url ? '' : 'Adresse fehlt' });
      }
      continue;
    }
    const program = w.type === 'command' ? (w.command ?? '').trim().split(/\s+/)[0]!.replace(/^["']|["']$/g, '').replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase() : '';
    add({
      ...base,
      open: { how: 'none', url: '' },
      url: w.type === 'ics' ? (w.url ?? '') : undefined,
      missing: w.type === 'imap' && !w.passwordFile ? 'App-Passwort fehlt' : '',
      direct: {
        route: { by: 'watcher', watcher: w },
        label: w.type === 'imap' ? 'Postfach (IMAP)' : w.type === 'ics' ? 'Kalender-Adresse' : w.type === 'command' ? 'Befehl' : (w.server ?? 'Verbindung'),
        uses: w.type === 'command' && program ? { kind: 'cli', name: program } : w.type === 'mcp' && w.server ? { kind: 'mcp', name: w.server } : null,
      },
    });
  }

  const has = (kind: ServiceKind) => entries.some((e) => e.kind === kind);
  const inbox = 'https://mail.google.com/mail/';
  if (!has('gmail')) add({ id: 'gmail', name: 'Gmail', kind: 'gmail', open: { how: 'app', url: inbox }, web: inbox, direct: gmail });
  if (!has('dayloop'))
    add({
      id: 'dayloop',
      name: 'Dayloop',
      kind: 'dayloop',
      open: dayloopUrl ? { how: 'browser', url: dayloopUrl } : { how: 'none', url: '' },
      url: dayloopUrl,
      web: dayloopUrl,
      direct: website ? mcp('dayloop', website) : undefined,
      missing: dayloopUrl || website ? '' : 'Adresse fehlt',
    });
  if (!entries.some((e) => e.id === 'calendar')) {
    const page = 'https://calendar.google.com/';
    add({ id: 'calendar', name: 'Kalender', kind: 'calendar', open: { how: 'app', url: page }, web: page, direct: { route: { by: 'calendar' }, label: 'Handy-Kalender' } });
  }
  if (!has('timetable'))
    add({
      id: 'timetable',
      name: 'Stundenplan',
      kind: 'timetable',
      open: sheet ? { how: 'app', url: sheet } : { how: 'none', url: '' },
      url: sheet,
      web: sheet,
      missing: sheet ? '' : 'Link zum Sheet fehlt',
      direct: sheet ? { route: { by: 'timetable' }, label: 'Google-Sheets-Konnektor' } : undefined,
    });

  // Programme und Verbindungen mit Auftrag, die noch zu keinem Dienst gehören
  for (const note of toolNotes) {
    if (entries.some((e) => e.uses?.kind === note.kind && e.uses.name === note.name)) continue;
    add({ id: `tool:${note.kind}:${note.name}`, name: note.name, kind: note.kind === 'mcp' ? 'connection' : 'program', open: { how: 'none', url: '' }, own: true, task: note.task });
    entries.at(-1)!.via = note.kind === 'mcp' ? 'Verbindung' : 'Programm';
  }

  return entries.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

/** Für den Systemprompt: wo der Mensch den Weg festgelegt hat. */
export function wayHints(config: Config, sheet: string): string {
  // ohne Abfrageteil: manche Adressen tragen darin einen Schlüssel
  const page = (address: string): string => {
    try {
      const url = new URL(address);
      return ` (${url.origin}${url.pathname})`;
    } catch {
      return '';
    }
  };
  return listServices(config, sheet)
    .filter((e) => e.way !== 'auto')
    .map((e) => (e.way === 'browser' ? `- ${e.name}: nimm den Browser-Tab${page(e.open.url || (e.route.by === 'browser' ? e.route.url : ''))}, nicht die Verbindung.` : `- ${e.name}: nimm die Verbindung ${e.connection}, nicht den Browser.`))
    .join('\n');
}

/** Ohne den Weg dahinter: so sehen es die Apps. */
export const publicService = ({ route: _route, fallback: _fallback, ...service }: Entry): Service => service;

export interface ServiceChange {
  id: string;
  on?: boolean;
  task?: string;
  name?: string;
  url?: string;
  way?: Way | 'auto';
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
  const watcher = config.value.watchers.find((w) => w.id === id);
  if (change.on !== undefined) summary.off = change.on ? summary.off.filter((x) => x !== id) : [...new Set([...summary.off, id])];
  if (change.task !== undefined) {
    const task = change.task.trim().slice(0, 600);
    if (id.startsWith('tool:')) saveToolNote(config, { kind: id.split(':')[1], name: entry.name, task });
    // wer nichts hinschreibt (oder den Vorschlag stehen lässt), bekommt den Vorschlag
    else if (task && task !== defaultTask(entry.kind, `${watcher?.name ?? entry.name} ${entry.url ?? ''}`)) summary.tasks[id] = task;
    else delete summary.tasks[id];
  }
  if (change.name !== undefined && !id.startsWith('tool:')) {
    const name = change.name.trim().slice(0, 60);
    const own = watcher?.name ?? TEMPLATES.find((t) => t.id === id)?.name;
    if (name && name !== own) summary.names[id] = name;
    else delete summary.names[id];
  }
  if (change.way !== undefined) {
    if (change.way === 'auto') delete summary.ways[id];
    else if (entry.ways.includes(change.way)) summary.ways[id] = change.way;
    else throw new Error(change.way === 'browser' ? 'Für diesen Dienst gibt es keine Adresse für den Browser.' : 'Für diesen Dienst gibt es keine Verbindung.');
  }
  const patch: Record<string, unknown> = { summary };
  // ein gestrichener Auftrag soll nicht aus der alten Quelle wiederkommen
  const forget = change.task !== undefined && !change.task.trim() && !!watcher?.instruction;
  if (watcher && (forget || change.url !== undefined)) {
    patch.watchers = config.value.watchers.map((w) =>
      w.id !== id ? w : { ...w, ...(forget ? { instruction: '' } : {}), ...(change.url !== undefined && (w.type === 'browser' || w.type === 'ics') ? { url: webAddress(change.url.trim()) } : {}) },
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
  delete summary.names[id];
  delete summary.ways[id];
  config.update({ summary, watchers: config.value.watchers.filter((w) => w.id !== id) });
}
