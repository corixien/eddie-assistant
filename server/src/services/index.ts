/**
 * Daten für Kalender, Gmail und Stundenplan. Die Termine liefert das Handy, der Rest kommt über die Verbindungen des
 * Claude-Kontos.
 */
import type { Agenda, Appointment, Mail, MailBody, ServicesState, Timetable } from '../../../shared/services.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import type { Extensions } from '../extensions/index.ts';
import type { Hub } from '../hub.ts';
import type { Connector } from './connector.ts';

export interface ServicesDeps {
  db: Db;
  config: Config;
  hub: Hub;
  extensions: Extensions;
  connector: Connector;
}

interface PhoneEvent {
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  place?: string;
  calendar?: string;
}

const SHEET = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]{10,}(\/[\w\-./?=#&]*)?$/;

const day = (date: Date) => date.toLocaleDateString('sv');
const clock = (date: Date) => date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const text = (value: unknown, max = 300) => String(value ?? '').slice(0, max);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Services {
  #deps: ServicesDeps;
  #gmail: { at: number; mails: Mail[] } | null = null;
  #names = new Map<string, string>();

  constructor(deps: ServicesDeps) {
    this.#deps = deps;
  }

  /* ---------- Stand ---------- */

  #website(): string | null {
    return Object.keys(this.#deps.config.value.mcpServers).find((n) => /^(website|dayloop)/i.test(n)) ?? null;
  }

  async #tool<T = any>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
    const name = this.#website();
    if (!name) throw new Error('Der Website-MCP ist noch nicht verbunden.');
    return (await this.#deps.extensions.call(name, tool, args)) as T;
  }

  state(): ServicesState {
    const name = this.#website() ?? 'website';
    const info = this.#deps.extensions.status(name);
    const state = !info ? 'missing' : info.state === 'login' || info.state === 'error' ? info.state : 'ready';
    return { website: { state, detail: info?.detail ?? '', name }, phone: { online: !!this.#deps.hub.find('phone', 'data') }, sheet: this.#deps.db.get('services.sheet') ?? '', dayloop: this.#deps.config.value.dayloopUrl };
  }

  /* ---------- Kalender ---------- */

  async calendar(days = 14, now = new Date()): Promise<Agenda> {
    const span = Math.max(1, Math.min(62, Math.round(days) || 14));
    const notes: string[] = [];
    const [deadlines, events] = await Promise.all([
      // ohne Website-MCP sagt das schon die Karte zum Verbinden
      this.#website() ? this.#deadlines(span).catch((error) => (notes.push(`Dayloop: ${message(error)}`), [] as Appointment[])) : [],
      this.#phoneEvents(span, notes),
    ]);
    const from = day(now);
    const until = day(new Date(now.getFullYear(), now.getMonth(), now.getDate() + span - 1));
    const items = [...deadlines, ...events]
      .filter((a) => a.day >= from && a.day <= until)
      .sort((a, b) => a.day.localeCompare(b.day) || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title));
    return { items, notes };
  }

  async #deadlines(days: number): Promise<Appointment[]> {
    const result = await this.#tool<{ heute: string; deadlines: Record<string, any[]> }>('dayloop_kalender', { tage_voraus: days - 1, tage_zurueck: 1 });
    return Object.entries(result.deadlines ?? {}).flatMap(([key, entries]) =>
      entries.map((e): Appointment => ({
        // Überfälliges steht bei heute
        day: key === 'ueberfaellig' ? result.heute : key,
        time: e.uhrzeit ?? null,
        end: null,
        title: text(e.titel),
        source: 'Dayloop',
        kind: 'deadline',
        ...(key === 'ueberfaellig' ? { overdue: true } : {}),
      })),
    );
  }

  async #phoneEvents(days: number, notes: string[]): Promise<Appointment[]> {
    let events: PhoneEvent[] | null = null;
    let reason = 'Das Handy ist nicht verbunden';
    if (this.#deps.hub.find('phone', 'data')) {
      try {
        const answer = await this.#deps.hub.request<{ events?: PhoneEvent[]; missing?: boolean }>('phone', 'data', 'phone.data', { what: 'calendar', days }, 20_000);
        if (answer.missing) {
          notes.push('Am Handy fehlt das Recht für den Kalender: Eddie-App → Mehr → Dieses Handy → „Kalender anzeigen“.');
          return [];
        }
        events = (answer.events ?? []).slice(0, 500);
        this.#deps.db.set('services.calendar', JSON.stringify({ at: Date.now(), events }));
      } catch (error) {
        reason = `Das Handy hat nicht geantwortet (${message(error)})`;
      }
    }
    if (!events) {
      const stored = this.#read<{ at: number; events: PhoneEvent[] } | null>('services.calendar', null);
      if (stored) notes.push(`${reason}: Google- und Samsung-Kalender vom ${new Date(stored.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}.`);
      else notes.push(`${reason}, deshalb fehlen Google- und Samsung-Kalender.`);
      events = stored?.events ?? [];
    }
    return events.flatMap(appointments);
  }

  /* ---------- Gmail ---------- */

  /** Die Schulmail und die Portale öffnet man als echte Seiten; Gmail geht nur so, weil Google dort keine Anmeldung zulässt. */
  async mail(refresh = false): Promise<Mail[]> {
    if (!refresh && this.#gmail && Date.now() - this.#gmail.at < 5 * 60_000) return this.#gmail.mails;
    const answer = await this.#deps.connector.ask('gmail', 'Rufe search_threads mit query "in:inbox" und pageSize 20 auf. Antworte mit {"mails":[{"id":"Thread-ID","von":"Absender","betreff":"Betreff","datum":"JJJJ-MM-TT HH:MM","ungelesen":true}]}, neueste zuerst.');
    const mails = (Array.isArray(answer.mails) ? answer.mails : []).slice(0, 30).map((m: any) => ({ id: text(m.id, 100), from: text(m.von), subject: text(m.betreff), date: text(m.datum, 40), unread: !!m.ungelesen }));
    this.#gmail = { at: Date.now(), mails };
    this.remember(mails.map((m) => ({ id: m.id, from: m.from, subject: m.subject })));
    return mails;
  }

  /** Absender und Betreff zu IDs, damit eine Rückfrage beim Löschen sagen kann, was verschwindet. */
  remember(mails: { id: string; from: string; subject: string }[]): void {
    for (const m of mails) this.#names.set(m.id, `${m.from}: ${m.subject}`);
    while (this.#names.size > 300) this.#names.delete(this.#names.keys().next().value!);
  }

  knownMail(id: string): string | null {
    return this.#names.get(id) ?? null;
  }

  async mailRead(id: string): Promise<MailBody> {
    if (!/^[\w-]{1,100}$/.test(id)) throw new Error('Diese Mail gibt es nicht.');
    const m: any = await this.#deps.connector.ask('gmail', `Rufe get_thread für den Thread ${id} auf. Antworte mit der neuesten Nachricht als {"von":"","an":"","betreff":"","datum":"JJJJ-MM-TT HH:MM","text":"reiner Text, höchstens 6000 Zeichen","anhaenge":["Dateiname"]}.`);
    return { from: text(m.von), to: text(m.an), subject: text(m.betreff), date: text(m.datum, 60), text: text(m.text, 8000), attachments: (Array.isArray(m.anhaenge) ? m.anhaenge : []).slice(0, 20).map((a: unknown) => text(a, 200)) };
  }

  /* ---------- Stundenplan ---------- */

  async timetable(refresh = false, sheet?: string): Promise<Timetable | null> {
    const { db } = this.#deps;
    if (sheet !== undefined) {
      const url = sheet.trim();
      if (url && !SHEET.test(url)) throw new Error('Das ist kein Link zu einem Google-Sheet.');
      db.set('services.sheet', url || null);
      db.set('services.timetable', null);
      refresh = !!url;
    }
    const stored = this.#read<Timetable | null>('services.timetable', null);
    if (!refresh) return stored;
    const url = db.get('services.sheet');
    if (!url || !SHEET.test(url)) throw new Error('Trage zuerst den Link zu deinem Stundenplan-Sheet ein.');
    const answer = await this.#deps.connector.ask('sheets', `Lies den Stundenplan in der Tabelle ${url}. Rufe get_spreadsheet und dann get_values für das Blatt mit dem Stundenplan auf. Antworte mit {"zeilen":[["Zelle"]]}: alle Zeilen unverändert, leere Zellen als "".`);
    const rows = (Array.isArray(answer.zeilen) ? answer.zeilen : []).filter(Array.isArray).slice(0, 60).map((r: unknown[]) => r.slice(0, 12).map((c) => text(c, 80)));
    if (!rows.length) throw new Error('Das Sheet ist leer.');
    const next = { rows, at: Date.now() };
    db.set('services.timetable', JSON.stringify(next));
    return next;
  }

  /* ---------- für Eddie selbst ---------- */

  async digest(what: 'kalender' | 'gmail' | 'stundenplan', id?: string): Promise<string> {
    if (what === 'gmail') {
      if (id) {
        const m = await this.mailRead(id);
        return [`Von: ${m.from}`, `An: ${m.to}`, `Betreff: ${m.subject}`, `Datum: ${m.date}`, m.attachments.length ? `Anhänge: ${m.attachments.join(', ')}` : '', '', m.text].filter((line, i) => line || i === 5).join('\n');
      }
      const mails = await this.mail();
      return mails.length ? mails.map((m) => `[${m.id}] ${m.date}${m.unread ? ' (ungelesen)' : ''} ${m.from}: ${m.subject}`).join('\n') : 'Der Posteingang ist leer.';
    }
    if (what === 'stundenplan') {
      let plan = await this.timetable(false);
      // ein Tag alt oder noch nie geholt: neu aus dem Sheet, sonst reicht der gemerkte Stand
      if (this.#deps.db.get('services.sheet') && (!plan || Date.now() - plan.at > 86_400_000)) plan = await this.timetable(true).catch((error) => plan ?? Promise.reject(error));
      if (!plan) return 'Kein Stundenplan eingerichtet. Den Link zum Google-Sheet trägt der Mensch unter Quellen beim Zahnrad neben „Stundenplan“ ein.';
      return [`Stand: ${new Date(plan.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}`, ...plan.rows.map((row) => row.join(' | '))].join('\n');
    }
    const agenda = await this.calendar(14);
    const rows = agenda.items.map((a) => `${a.day}${a.time ? ` ${a.time}${a.end ? `–${a.end}` : ''}` : ''}: ${a.title} [${a.source}${a.overdue ? ', überfällig' : ''}]`);
    return [...agenda.notes, ...(rows.length ? rows : ['Keine Einträge in den nächsten zwei Wochen.'])].join('\n');
  }

  /* ---------- intern ---------- */

  #read<T>(key: string, fallback: T): T {
    try {
      return JSON.parse(this.#deps.db.get(key) ?? '') as T;
    } catch {
      return fallback;
    }
  }

}

/** Ein Handy-Termin je Tag, den er berührt. */
export function appointments(e: PhoneEvent): Appointment[] {
  const start = new Date(Number(e.start));
  const end = new Date(Math.max(Number(e.end) || 0, Number(e.start)));
  if (Number.isNaN(start.getTime())) return [];
  const base = { title: text(e.title) || '(ohne Titel)', source: text(e.calendar, 60) || 'Handy', kind: 'event' as const, ...(e.place ? { place: text(e.place, 200) } : {}) };
  const out: Appointment[] = [];
  if (e.allDay) {
    // ganztägige Termine liegen in UTC, das Ende ist ausgeschlossen
    for (let t = start.getTime(); t < Math.max(end.getTime(), start.getTime() + 1) && out.length < 31; t += 86_400_000) {
      out.push({ ...base, day: new Date(t).toISOString().slice(0, 10), time: null, end: null });
    }
    return out;
  }
  const last = day(new Date(Math.max(start.getTime(), end.getTime() - 1)));
  for (let date = new Date(start); out.length < 31; date = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)) {
    const current = day(date);
    if (current > last) break;
    const first = current === day(start);
    out.push({ ...base, day: current, time: first ? clock(start) : null, end: current === last && end > start ? clock(end) : null });
  }
  return out;
}

