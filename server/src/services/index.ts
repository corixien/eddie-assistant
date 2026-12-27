/**
 * Die Seite „Dienste“: Kalender, Aufgaben, Post, Schule und Nachrichten.
 * Nur Geräte des Menschen rufen das auf. Was der Website-MCP kann, wird direkt aufgerufen (ohne Modell);
 * Kalender und Messenger liefert das Handy.
 */
import { CHAT_APPS, type Agenda, type Appointment, type ChatApp, type Mail, type MailAccount, type MailBody, type SchoolInfo, type ServicesState, type Task, type Thread, type Timetable } from '../../../shared/services.ts';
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
  changed(what: 'tasks' | 'messages'): void;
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
const DUE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/;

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
    return { website: { state, detail: info?.detail ?? '', name }, phone: { online: !!this.#deps.hub.find('phone', 'data') }, sheet: this.#deps.db.get('services.sheet') ?? '' };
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

  /* ---------- Aufgaben ---------- */

  async tasks(now = Date.now()): Promise<Task[]> {
    const result = await this.#tool<{ aufgaben: any[] }>('dayloop_aufgaben', { nur_offen: true, limit: 150 });
    return (result.aufgaben ?? [])
      .filter((t) => {
        // Termine zeigt Dayloop erst kurz vorher in der Liste; im Kalender stehen sie immer
        const lead = t.in_todo_ab_min_vorher;
        if (lead === undefined || lead === null || !t.deadline) return true;
        const due = new Date(String(t.deadline).replace(' ', 'T') + (String(t.deadline).length === 10 ? 'T23:59' : '')).getTime();
        return Number.isNaN(due) || now >= due - Number(lead) * 60_000;
      })
      .map((t) => ({
        id: String(t.id),
        title: text(t.titel),
        due: t.deadline ?? null,
        priority: t.prioritaet ?? null,
        note: t.notizen ? text(t.notizen, 1000) : null,
        points: (t.punkte ?? []).slice(0, 50).map((p: any, i: number) => ({ id: String(p.punkt_id ?? i + 1), title: text(p.titel), done: !!p.erledigt })),
        repeating: !!t.wiederholung,
      }));
  }

  async taskDone(id: string, done: boolean): Promise<void> {
    await this.#tool('dayloop_erledigen', { aufgabe_id: id, erledigt: done });
    this.#deps.changed('tasks');
  }

  async taskPoint(id: string, point: string, done: boolean): Promise<void> {
    await this.#tool('dayloop_punkt_abhaken', { aufgabe_id: id, punkt: point, erledigt: done });
    this.#deps.changed('tasks');
  }

  async taskAdd(title: string, due: string | null): Promise<void> {
    const titel = title.trim().slice(0, 300);
    if (!titel) throw new Error('Gib der Aufgabe einen Namen.');
    if (due && !DUE.test(due)) throw new Error('Das Datum passt nicht.');
    await this.#tool('dayloop_hinzufuegen', { titel, ...(due ? { deadline: due } : {}) });
    this.#deps.changed('tasks');
  }

  /* ---------- Post ---------- */

  async mail(account: MailAccount, refresh = false): Promise<Mail[]> {
    if (account === 'school') {
      const list = await this.#tool<any[]>('mail_liste');
      return (list ?? []).slice(0, 50).map((m) => ({ id: String(m.uid), from: text(m.von), subject: text(m.betreff), date: text(m.datum, 40), unread: !!m.ungelesen }));
    }
    if (!refresh && this.#gmail && Date.now() - this.#gmail.at < 5 * 60_000) return this.#gmail.mails;
    const answer = await this.#deps.connector.ask('gmail', 'Rufe search_threads mit query "in:inbox" und pageSize 20 auf. Antworte mit {"mails":[{"id":"Thread-ID","von":"Absender","betreff":"Betreff","datum":"JJJJ-MM-TT HH:MM","ungelesen":true}]}, neueste zuerst.');
    const mails = (Array.isArray(answer.mails) ? answer.mails : []).slice(0, 30).map((m: any) => ({ id: text(m.id, 100), from: text(m.von), subject: text(m.betreff), date: text(m.datum, 40), unread: !!m.ungelesen }));
    this.#gmail = { at: Date.now(), mails };
    return mails;
  }

  async mailRead(account: MailAccount, id: string): Promise<MailBody> {
    if (!/^[\w-]{1,100}$/.test(id)) throw new Error('Diese Mail gibt es nicht.');
    const m: any =
      account === 'school'
        ? await this.#tool('mail_lesen', { uid: id })
        : await this.#deps.connector.ask('gmail', `Rufe get_thread für den Thread ${id} auf. Antworte mit der neuesten Nachricht als {"von":"","an":"","betreff":"","datum":"JJJJ-MM-TT HH:MM","text":"reiner Text, höchstens 6000 Zeichen","anhaenge":["Dateiname"]}.`);
    return { from: text(m.von), to: text(m.an), subject: text(m.betreff), date: text(m.datum, 60), text: text(m.text, 8000), attachments: (Array.isArray(m.anhaenge) ? m.anhaenge : []).slice(0, 20).map((a: unknown) => text(a, 200)) };
  }

  /* ---------- Schule ---------- */

  async school(klasse = ''): Promise<SchoolInfo> {
    const notes: string[] = [];
    const part = <T>(label: string, run: Promise<T>): Promise<T | null> =>
      run.catch((error) => {
        const note = this.#website() ? `${label}: ${message(error)}` : message(error);
        if (!notes.includes(note)) notes.push(note);
        return null;
      });
    const wanted = klasse.trim().slice(0, 10);
    const [plan, deadlines, latin] = await Promise.all([
      part('Vertretungsplan', this.#tool('vertretungsplan_lesen', wanted ? { klasse: wanted } : {})),
      part('Moodle', this.#tool<any[]>('moodle_fristen', { tage: 21 })),
      part('Navigium', this.#tool('navigium_auftraege')),
    ]);
    return {
      substitution: plan && {
        updated: text((plan as any).stand, 40),
        days: ((plan as any).tage ?? []).map((t: any) => ({
          title: text(t.tag, 80),
          news: (t.nachrichten ?? []).slice(0, 10).map((n: unknown) => text(n)),
          entries: (t.eintraege ?? []).slice(0, 200).map(entryLine).filter(Boolean),
        })),
      },
      deadlines: deadlines && deadlines.slice(0, 40).map((d) => ({ name: text(d.name), due: text(d.faellig, 40), course: text(d.kurs, 120), url: /^https:\/\//.test(String(d.url)) ? String(d.url) : '' })),
      latin: latin && lines(latin).slice(0, 12),
      notes,
    };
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

  async digest(what: 'nachrichten' | 'kalender'): Promise<string> {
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

/** Eine Zeile des Vertretungsplans: die Klasse zuerst, alles andere mit Spaltenname. */
function entryLine(entry: Record<string, string>): string {
  return Object.entries(entry ?? {})
    .filter(([, v]) => v && v !== '---' && v.trim())
    .map(([k, v]) => (/klasse/i.test(k) ? v : `${k} ${v}`))
    .join(' · ')
    .slice(0, 300);
}

/** Verschachtelte Angaben als lesbare Zeilen. */
function lines(value: unknown, label = ''): string[] {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return [];
  if (Array.isArray(value)) return value.flatMap((v) => lines(v, label));
  if (typeof value === 'object') return Object.entries(value as object).flatMap(([k, v]) => (/^id$|Id$|_id$/.test(k) ? [] : lines(v, k.replace(/_/g, ' '))));
  return [label ? `${label}: ${text(value)}` : text(value)];
}
