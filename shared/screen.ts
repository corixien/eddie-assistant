/** Bildschirm ansehen und bedienen: das Bild und die Eingaben, die von außen kommen. */
import { parseKeys } from './keys.ts';

export interface Frame {
  /** JPEG in Base64; null, wenn sich seit dem letzten Bild nichts geändert hat */
  data: string | null;
  same: boolean;
  hash: string;
  width: number;
  height: number;
  /** Mauszeiger als Anteil des Bildschirms */
  cursor: { fx: number; fy: number } | null;
}

/** Stellen sind Anteile des Bildschirms (0 bis 1), damit die Größe des Bildes egal ist. */
export interface ScreenInput {
  a: 'move' | 'click' | 'double_click' | 'right_click' | 'drag' | 'scroll' | 'type' | 'key';
  fx?: number;
  fy?: number;
  tx?: number;
  ty?: number;
  amount?: number;
  text?: string;
  key?: string;
}

const ACTIONS = new Set(['move', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'type', 'key']);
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
  if (input.a === 'scroll') input.amount = Math.min(Math.max(Math.round(Number(raw.amount) || 0), -20), 20);
  if (input.a === 'type') input.text = String(raw.text ?? '').slice(0, 2000);
  if (input.a === 'key') {
    input.key = String(raw.key ?? '').slice(0, 40);
    parseKeys(input.key); // unbekannte Tasten gleich abweisen
  }
  return input;
}
