/** Die Dienste unter „Quellen“, die Zusammenfassung über alle, und was die eigenen Ansichten brauchen. */

export type ServiceKind = 'whatsapp' | 'signal' | 'telegram' | 'discord' | 'gmail' | 'mail' | 'school' | 'page' | 'dayloop' | 'calendar' | 'timetable' | 'program' | 'connection';

export type Way = 'direct' | 'browser';

export interface Service {
  id: string;
  name: string;
  kind: ServiceKind;
  /** worüber Eddie ihn liest und bedient, z. B. „Browser“ oder „signal-cli“ */
  via: string;
  /** gewählter Weg und welche es hier gibt; `direct` ist eine Verbindung oder ein Befehlsprogramm */
  way: Way | 'auto';
  ways: Way[];
  /** wie die Verbindung heißt, auch wenn gerade der Browser gewählt ist */
  connection: string;
  /** was beim Antippen passiert: Tab im Browser, die Original-App, oder nur die Einstellungen */
  open: { how: 'browser' | 'app' | 'none'; url: string };
  /** in der Zusammenfassung */
  on: boolean;
  /** was Eddie hier tun oder beachten soll */
  task: string;
  /** was noch fehlt, z. B. „Adresse fehlt“ */
  missing: string;
  /** vom Menschen angelegt, lässt sich entfernen */
  own: boolean;
  /** das Befehlsprogramm oder die Verbindung, die der Dienst benutzt */
  uses: { kind: 'cli' | 'mcp'; name: string } | null;
  /** die Adresse zum Ändern; fehlt, wo es keine gibt */
  url?: string;
}

/** Die Kacheln hinter „+“. `add` legt eine Quelle an; ohne `add` ist der Dienst immer schon dabei. */
export const TEMPLATES: { id: string; name: string; kind: ServiceKind; match: RegExp; add?: { type: 'browser' | 'signal'; url: string } }[] = [
  { id: 'whatsapp', name: 'WhatsApp', kind: 'whatsapp', match: /whatsapp/i, add: { type: 'browser', url: 'https://web.whatsapp.com' } },
  { id: 'signal', name: 'Signal', kind: 'signal', match: /signal/i, add: { type: 'signal', url: '' } },
  { id: 'telegram', name: 'Telegram', kind: 'telegram', match: /telegram/i, add: { type: 'browser', url: 'https://web.telegram.org' } },
  { id: 'discord', name: 'Discord', kind: 'discord', match: /discord/i, add: { type: 'browser', url: 'https://discord.com/channels/@me' } },
  { id: 'gmail', name: 'Gmail', kind: 'gmail', match: /gmail|mail\.google/i },
  { id: 'schulmail', name: 'Schulmail', kind: 'mail', match: /schul.*mail|webmail/i, add: { type: 'browser', url: '' } },
  { id: 'moodle', name: 'Moodle', kind: 'school', match: /moodle/i, add: { type: 'browser', url: '' } },
  { id: 'vertretungsplan', name: 'Vertretungsplan', kind: 'school', match: /vertretung/i, add: { type: 'browser', url: '' } },
  { id: 'navigium', name: 'Navigium', kind: 'school', match: /navigium/i, add: { type: 'browser', url: '' } },
  { id: 'dayloop', name: 'Dayloop', kind: 'dayloop', match: /dayloop/i },
  { id: 'calendar', name: 'Kalender', kind: 'calendar', match: /kalender|calendar/i },
  { id: 'timetable', name: 'Stundenplan', kind: 'timetable', match: /stundenplan/i },
];

/** Kennung eines Browser-Tabs: ein Tab je Dienst, bei Google-Dokumenten je Dokument. */
export function serviceKey(url: string): string {
  if (!URL.canParse(url)) return '';
  const { hostname, pathname } = new URL(url);
  const host = hostname.replace(/^www\./, '');
  const document = host === 'docs.google.com' ? pathname.match(/^\/\w+\/d\/[\w-]+/)?.[0] : '';
  return `${host}${document ?? ''}`;
}

export interface Suggestion {
  id: string;
  /** auf dem Knopf, z. B. „Antworten: Lena“ */
  label: string;
  /** was beim Antippen als Auftrag an Eddie geht */
  order: string;
  done: boolean;
}

export interface SummaryPart {
  id: string;
  /** dort gab es nichts Neues */
  quiet?: boolean;
  name: string;
  text: string;
  failed: boolean;
  suggestions: Suggestion[];
}

export interface Summary {
  at: number;
  parts: SummaryPart[];
}

export interface SummaryState {
  running: boolean;
  summary: Summary | null;
}

export interface ServicesState {
  /** Der Website-MCP (Dayloop, Schulmail, Vertretungsplan, Moodle, Navigium) */
  website: { state: 'missing' | 'login' | 'ready' | 'error'; detail: string; name: string };
  phone: { online: boolean };
  /** Adresse des Stundenplan-Sheets; leer, solange keines eingetragen ist */
  sheet: string;
  /** Adresse der eigenen Dayloop-App; leer, solange keine eingetragen ist */
  dayloop: string;
}

export interface Appointment {
  /** JJJJ-MM-TT */
  day: string;
  /** HH:MM, null = ganztägig oder ohne Uhrzeit */
  time: string | null;
  end: string | null;
  title: string;
  /** Kalendername, bei Fristen „Dayloop“ */
  source: string;
  kind: 'event' | 'deadline';
  place?: string;
  overdue?: boolean;
}

export interface Agenda {
  items: Appointment[];
  /** Was fehlt oder alt ist, je ein Satz */
  notes: string[];
}

export interface Mail {
  id: string;
  from: string;
  subject: string;
  date: string;
  unread: boolean;
}

export interface MailBody {
  from: string;
  to: string;
  subject: string;
  date: string;
  text: string;
  attachments: string[];
}

export interface Timetable {
  rows: string[][];
  at: number;
}
