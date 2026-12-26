/** Bildschirm ansehen und bedienen: das Bild und die Eingaben, die von außen kommen. */
import { parseKeys } from './keys.ts';

export interface Frame {
  /** JPEG in Base64; null, wenn sich seit dem letzten Bild nichts geändert hat */
  data: string | null;
  same: boolean;
  /** Prüfsumme von Bild und Zeigerstelle, für den nächsten Aufruf */
  hash: string;
  width: number;
  height: number;
  /** Mauszeiger als Anteil des Bildschirms */
  cursor: { fx: number; fy: number } | null;
}

/** Stellen sind Anteile des Bildschirms (0 bis 1), damit die Größe des Bildes egal ist. */
export interface ScreenInput {
  a: 'move' | 'down' | 'up' | 'click' | 'double_click' | 'right_click' | 'drag' | 'scroll' | 'type' | 'key';
  fx?: number;
  fy?: number;
  tx?: number;
  ty?: number;
  /** Scrollen in Rastungen des Mausrads, auch Bruchteile; positiv: nach unten bzw. nach rechts */
  amount?: number;
  across?: number;
  text?: string;
  key?: string;
}

export interface InputResult {
  /** nach einem Klick: der Cursor steht in etwas, in das man tippen kann */
  typing: boolean;
}

/** Bild und Zeigerstelle zusammen: beides ist eine Änderung. */
export function frameHash(image: string, cursor: Frame['cursor']): string {
  return `${image}.${cursor ? `${Math.round(cursor.fx * 2000)}.${Math.round(cursor.fy * 2000)}` : ''}`;
}
export const sameImage = (known: string | undefined, image: string) => known?.split('.')[0] === image;

const ACTIONS = new Set(['move', 'down', 'up', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'type', 'key']);
const notches = (v: unknown) => Math.round(Math.min(Math.max(Number(v) || 0, -20), 20) * 100) / 100;
export const waitTime = (v: unknown) => Math.min(Math.max(Math.round(Number(v) || 0), 0), 10_000);
const share = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : undefined);

export const maxWidth = (v: unknown) => Math.round(Math.min(Math.max(Number(v) || 1600, 480), 2560));

/** Prüft, was von außen kommt, bevor es an Maus oder Tastatur geht. */
export function screenInput(raw: any): ScreenInput {
  if (!ACTIONS.has(raw?.a)) throw new Error('Unbekannte Eingabe');
  const input: ScreenInput = { a: raw.a };
  const [fx, fy, tx, ty] = [share(raw.fx), share(raw.fy), share(raw.tx), share(raw.ty)];
  if (fx !== undefined && fy !== undefined) Object.assign(input, { fx, fy });
  if (tx !== undefined && ty !== undefined) Object.assign(input, { tx, ty });
  if (input.a !== 'type' && input.a !== 'key' && input.a !== 'scroll' && input.fx === undefined) throw new Error('Es fehlt die Stelle');
  if (input.a === 'drag' && input.tx === undefined) throw new Error('Es fehlt das Ziel');
  if (input.a === 'scroll') {
    input.amount = notches(raw.amount);
    if (notches(raw.across)) input.across = notches(raw.across);
  }
  if (input.a === 'type') input.text = String(raw.text ?? '').slice(0, 2000);
  if (input.a === 'key') {
    input.key = String(raw.key ?? '').slice(0, 40);
    parseKeys(input.key); // unbekannte Tasten gleich abweisen
  }
  return input;
}
