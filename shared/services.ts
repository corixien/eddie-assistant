/** Die eigenen Ansichten unter „Quellen“: Kalender, Nachrichten, Stundenplan und Gmail. */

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
