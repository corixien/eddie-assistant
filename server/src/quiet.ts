import type { Settings } from './config.ts';

export interface PhoneState {
  dnd?: boolean;
  /** 'school' = Schulmodus am Handy */
  mode?: 'normal' | 'school' | null;
  updated: number;
}

export function minutes(clock: string): number {
  const [h, m] = clock.split(':').map(Number);
  return h! * 60 + m!;
}

/** Liegt die Uhrzeit im Fenster? Das Fenster darf über Mitternacht gehen. */
export function within(now: Date, from: string, to: string): boolean {
  const t = now.getHours() * 60 + now.getMinutes();
  const a = minutes(from);
  const b = minutes(to);
  if (a === b) return false;
  return a < b ? t >= a && t < b : t >= a || t < b;
}

/** Warum gerade nicht angerufen wird; null = es darf klingeln. */
export function quietReason(quiet: Settings['quiet'], phone: PhoneState | null, now = new Date()): string | null {
  const fresh = !!phone && now.getTime() - phone.updated < 12 * 3_600_000;
  if (fresh && phone!.dnd) return 'Nicht stören';
  if (within(now, quiet.nightFrom, quiet.nightTo)) return 'Nacht';
  if (fresh && phone!.mode === 'school') return 'Schule';
  // Sagt das Handy nichts zum Modus, gilt der Stundenplan aus den Einstellungen
  if (!(fresh && phone!.mode === 'normal') && quiet.schoolFrom && quiet.schoolTo && quiet.schoolDays.includes(now.getDay()) && within(now, quiet.schoolFrom, quiet.schoolTo)) {
    return 'Schule';
  }
  return null;
}
