/**
 * Was unter „Quellen“ als eigene Ansicht steht: Kalender, Nachrichten, Stundenplan und Gmail. Alles andere dort sind
 * echte Seiten. Nur Geräte des Menschen rufen das auf; Kalender und Messenger liefert das Handy.
 */
import { CHAT_APPS, type Agenda, type Appointment, type ChatApp, type Mail, type MailBody, type ServicesState, type Thread, type Timetable } from '../../../shared/services.ts';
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
  changed(what: 'messages'): void;
}

interface PhoneEvent {
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  place?: string;
  calendar?: string;
}

const KEEP_THREADS = 100;
const KEEP_MESSAGES = 30;
const KEEP_MS = 14 * 86_400_000;
const SHEET = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]{10,}(\/[\w\-./?=#&]*)?$/;

const day = (date: Date) => date.toLocaleDateString('sv');
const clock = (date: Date) => date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const text = (value: unknown, max = 300) => String(value ?? '').slice(0, max);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Services {
  #deps: ServicesDeps;
  #gmail: { at: number; mails: Mail[] } | null = null;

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
    return mails;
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

  /* ---------- Nachrichten ---------- */

  messages(now = Date.now()): Thread[] {
    return this.#read<Thread[]>('services.messages', [])
      .filter((t) => now - t.at < KEEP_MS)
      .sort((a, b) => b.at - a.at);
  }

  /** Vom Handy: eine Messenger-Benachrichtigung mit dem, was sie zeigt. */
  push(input: Record<string, any>, now = Date.now()): void {
    const app = String(input.app) as ChatApp;
    const who = text(input.who, 120).trim();
    if (!Object.hasOwn(CHAT_APPS, app) || !who) throw new Error('Unbekannte Nachricht');
    const incoming = (Array.isArray(input.messages) ? input.messages : [])
      .slice(-KEEP_MESSAGES)
      .map((m: any) => ({ from: text(m.from, 80), text: text(m.text, 2000), at: Number(m.at) > 0 ? Math.min(Number(m.at), now) : now, mine: m.mine === true }))
      .filter((m: Thread['messages'][number]) => m.text);
    if (!incoming.length) return;
    const threads = this.messages(now);
    const id = `${app}|${who}`;
    const thread = threads.find((t) => t.id === id) ?? { id, app, who, at: 0, canReply: false, messages: [] };
    let added = false;
    for (const m of incoming) {
      // dieselbe Benachrichtigung kommt oft mehrmals; die eigene Antwort meldet der Messenger mit neuer Zeit zurück
      const known = thread.messages.some((x) => x.text === m.text && x.mine === m.mine && (m.mine ? Math.abs(x.at - m.at) < 120_000 : x.at === m.at && x.from === m.from));
      if (!known) (thread.messages.push(m), (added = true));
    }
    const canReply = input.canReply === true;
    if (!added && canReply === thread.canReply) return;
    thread.canReply = canReply;
    thread.messages = thread.messages.sort((a, b) => a.at - b.at).slice(-KEEP_MESSAGES);
    thread.at = thread.messages.at(-1)!.at;
    this.#store([thread, ...threads.filter((t) => t.id !== id)]);
  }

  /** Antwort aus der App: geht über das Antwortfeld der Benachrichtigung am Handy. */
  async reply(id: string, body: string): Promise<void> {
    const words = body.trim().slice(0, 4000);
    if (!words) throw new Error('Leere Antwort');
    const thread = this.messages().find((t) => t.id === id);
    if (!thread) throw new Error('Dieses Gespräch gibt es nicht mehr.');
    if (!this.#deps.hub.find('phone', 'data')) throw new Error('Das Handy ist gerade nicht verbunden.');
    await this.#deps.hub.request('phone', 'data', 'phone.data', { what: 'reply', app: thread.app, who: thread.who, text: words }, 20_000);
    const threads = this.messages();
    const current = threads.find((t) => t.id === id);
    if (!current) return;
    current.messages = [...current.messages, { from: 'Du', text: words, at: Date.now(), mine: true }].slice(-KEEP_MESSAGES);
    current.at = current.messages.at(-1)!.at;
    this.#store([current, ...threads.filter((t) => t.id !== id)]);
  }

  forget(id: string): void {
    this.#store(this.messages().filter((t) => t.id !== id));
  }

  /* ---------- für Eddie selbst ---------- */

  async digest(what: 'nachrichten' | 'kalender' | 'gmail' | 'stundenplan', id?: string): Promise<string> {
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
      if (!plan) return 'Kein Stundenplan eingerichtet. Den Link zum Google-Sheet trägt der Mensch unter Quellen → Stundenplan ein.';
      return [`Stand: ${new Date(plan.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}`, ...plan.rows.map((row) => row.join(' | '))].join('\n');
    }
    if (what === 'kalender') {
      const agenda = await this.calendar(14);
      const rows = agenda.items.map((a) => `${a.day}${a.time ? ` ${a.time}${a.end ? `–${a.end}` : ''}` : ''}: ${a.title} [${a.source}${a.overdue ? ', überfällig' : ''}]`);
      return [...agenda.notes, ...(rows.length ? rows : ['Keine Einträge in den nächsten zwei Wochen.'])].join('\n');
    }
    const rows = this.messages()
      .slice(0, 30)
      .flatMap((t) => [`## ${CHAT_APPS[t.app]}: ${t.who}`, ...t.messages.slice(-8).map((m) => `[${new Date(m.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}] ${m.mine ? 'Du' : m.from || t.who}: ${m.text}`)]);
    return rows.length ? rows.join('\n') : 'Keine Nachrichten.';
  }

  /* ---------- intern ---------- */

  #read<T>(key: string, fallback: T): T {
    try {
      return JSON.parse(this.#deps.db.get(key) ?? '') as T;
    } catch {
      return fallback;
    }
  }

  #store(threads: Thread[]): void {
    this.#deps.db.set('services.messages', JSON.stringify(threads.sort((a, b) => b.at - a.at).slice(0, KEEP_THREADS)));
    this.#deps.changed('messages');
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

