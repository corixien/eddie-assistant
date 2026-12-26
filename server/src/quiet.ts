import type { Settings } from './config.ts';

export const PHONE_MODES = ['normal', 'school', 'night', 'home'] as const;
export type PhoneMode = (typeof PHONE_MODES)[number];

export interface PhoneState {
  dnd?: boolean;
  /** Der Modus, den das Handy gerade meldet (Samsung Modi und Routinen oder von Hand) */
  mode?: PhoneMode | null;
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

/**
 * Warum gerade nicht angerufen wird; null = es darf klingeln.
 * Ein Modus am Handy geht der Uhr vor: Schule und Nacht heißen Ruhe, Zuhause heißt, Eddie darf immer.
 */
export function quietReason(quiet: Settings['quiet'], phone: PhoneState | null, now = new Date()): string | null {
  const fresh = !!phone && now.getTime() - phone.updated < 12 * 3_600_000;
  const mode = fresh ? phone!.mode : null;
  if (mode === 'school') return 'Schule';
  if (mode === 'night') return 'Nacht';
  if (mode === 'home') return null;
  if (fresh && phone!.dnd) return 'Nicht stören';
  if (within(now, quiet.nightFrom, quiet.nightTo)) return 'Nacht';
  // Sagt das Handy nichts zum Modus, gilt der Stundenplan aus den Einstellungen
  if (mode !== 'normal' && quiet.schoolFrom && quiet.schoolTo && quiet.schoolDays.includes(now.getDay()) && within(now, quiet.schoolFrom, quiet.schoolTo)) {
    return 'Schule';
  }
  return null;
}
