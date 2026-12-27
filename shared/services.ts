/** Was die Seite „Dienste“ zeigt: Kalender, Aufgaben, Post, Schule und Nachrichten. */

export interface ServicesState {
  /** Der Website-MCP (Dayloop, Schulmail, Vertretungsplan, Moodle, Navigium) */
  website: { state: 'missing' | 'login' | 'ready' | 'error'; detail: string; name: string };
  phone: { online: boolean };
  /** Adresse des Stundenplan-Sheets; leer, solange keines eingetragen ist */
  sheet: string;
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

export interface Task {
  id: string;
  title: string;
  /** JJJJ-MM-TT, evtl. mit Uhrzeit */
  due: string | null;
  priority: string | null;
  note: string | null;
  points: { id: string; title: string; done: boolean }[];
  repeating: boolean;
}

export type MailAccount = 'school' | 'gmail';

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

export interface SchoolInfo {
  substitution: { updated: string; days: { title: string; news: string[]; entries: string[] }[] } | null;
  deadlines: { name: string; due: string; course: string; url: string }[] | null;
  latin: string[] | null;
  notes: string[];
}

export interface Timetable {
  rows: string[][];
  at: number;
}

export const CHAT_APPS = { whatsapp: 'WhatsApp', signal: 'Signal', telegram: 'Telegram', discord: 'Discord', teams: 'Teams' } as const;
export type ChatApp = keyof typeof CHAT_APPS;

export interface Thread {
  /** app + Gesprächsname */
  id: string;
  app: ChatApp;
  who: string;
  at: number;
  /** Die Benachrichtigung hatte ein Antwortfeld */
  canReply: boolean;
  messages: { from: string; text: string; at: number; mine: boolean }[];
}
