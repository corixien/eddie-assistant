/**
 * Der Bildschirm eines Linux-Servers (X11): ImageMagick fürs Bild, xdotool für Maus und Tastatur.
 * Nur für gekoppelte Geräte, nie für das Modell. Windows-Rechner steuert die Eddie-App dort selbst.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { frameHash, sameImage, type Frame, type InputResult, type ScreenInput } from '../../shared/screen.ts';

/** Tastennamen in der Schreibweise von xdotool. */
export function xdoKey(combo: string): string {
  const names: Record<string, string> = {
    ctrl: 'ctrl', control: 'ctrl', strg: 'ctrl', shift: 'shift', alt: 'alt', win: 'super', cmd: 'super', meta: 'super',
    enter: 'Return', return: 'Return', tab: 'Tab', esc: 'Escape', escape: 'Escape', space: 'space', backspace: 'BackSpace',
    delete: 'Delete', del: 'Delete', entf: 'Delete', insert: 'Insert', home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next',
    up: 'Up', down: 'Down', left: 'Left', right: 'Right', printscreen: 'Print',
  };
  return combo.trim().toLowerCase().split(/\s*\+\s*/).map((p) => names[p] ?? (/^f\d+$/.test(p) ? p.toUpperCase() : p)).join('+');
}

export class RemoteScreen {
  #display: () => string;
  #chain: Promise<unknown> = Promise.resolve();
  /** angesammelte Bruchteile beim Scrollen: xdotool kennt nur ganze Rastungen */
  #rest = { y: 0, x: 0 };

  constructor(display: () => string | null) {
    this.#display = () => display() ?? process.env.DISPLAY ?? ':0';
  }

  get available(): boolean {
    return process.platform === 'linux';
  }

  /** Eines nach dem anderen: eine Hand, ein Bildschirm. */
  #queue<T>(task: () => Promise<T>): Promise<T> {
    if (!this.available) return Promise.reject(new Error('Den Bildschirm dieses Servers steuert die Eddie-App darauf.'));
    const result = this.#chain.then(task);
    this.#chain = result.catch(() => {});
    return result;
  }

  /** Mit `wait` erst antworten, wenn sich etwas geändert hat. Das Aufnehmen hält keine Eingabe auf. */
  async frame(known: string | undefined, maxWidth: number, wait = 0): Promise<Frame> {
    if (!this.available) throw new Error('Den Bildschirm dieses Servers steuert die Eddie-App darauf.');
    const deadline = Date.now() + wait;
    for (;;) {
      const [w, h] = await this.#size();
      const width = Math.min(maxWidth, w);
      const image = await this.#run('import', ['-silent', '-window', 'root', '-resize', `${width}x`, '-quality', '55', 'jpg:-']);
      const sum = createHash('sha1').update(image).digest('hex');
      const same = sameImage(known, sum);
      const at = String(await this.#run('xdotool', ['getmouselocation', '--shell']));
      const x = Number(/X=(\d+)/.exec(at)?.[1]);
      const y = Number(/Y=(\d+)/.exec(at)?.[1]);
      const cursor = Number.isFinite(x) && Number.isFinite(y) ? { fx: x / w, fy: y / h } : null;
      const hash = frameHash(sum, cursor);
      if (hash !== known || Date.now() >= deadline) return { data: same ? null : image.toString('base64'), same, hash, width, height: Math.round((h * width) / w), cursor };
      await new Promise((done) => setTimeout(done, 100));
    }
  }

  /** Ganze Rastungen, der Rest zählt beim nächsten Mal. */
  #wheel(axis: 'y' | 'x', amount: number, minus: string, plus: string): string[] {
    this.#rest[axis] += amount;
    const whole = Math.trunc(this.#rest[axis]);
    this.#rest[axis] -= whole;
    return whole ? ['click', '--repeat', String(Math.abs(whole)), whole > 0 ? plus : minus] : [];
  }

  input(input: ScreenInput): Promise<InputResult> {
    return this.#queue(async () => {
      const [w, h] = await this.#size();
      const at = (fx: number, fy: number) => ['mousemove', String(Math.round(fx * (w - 1))), String(Math.round(fy * (h - 1)))];
      const move = input.fx !== undefined ? at(input.fx, input.fy!) : [];
      const args: string[] =
        input.a === 'type' ? ['type', '--delay', '5', '--', input.text!]
        : input.a === 'key' ? ['key', '--', xdoKey(input.key!)]
        : input.a === 'move' ? move
        : input.a === 'down' ? [...move, 'mousedown', '1']
        : input.a === 'up' ? [...move, 'mouseup', '1']
        : input.a === 'click' ? [...move, 'click', '1']
        : input.a === 'double_click' ? [...move, 'click', '--repeat', '2', '1']
        : input.a === 'right_click' ? [...move, 'click', '3']
        : input.a === 'drag' ? [...move, 'mousedown', '1', ...at(input.tx!, input.ty!), 'mouseup', '1']
        : [...move, ...this.#wheel('y', input.amount ?? 0, '4', '5'), ...this.#wheel('x', input.across ?? 0, '6', '7')];
      if (args.length) await this.#run('xdotool', args);
      return { typing: false }; // unter X11 lässt sich das nicht zuverlässig sagen
    });
  }

  #run(command: string, args: string[]): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      execFile(command, args, { env: { ...process.env, DISPLAY: this.#display() }, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 15_000 }, (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new Error(missing ? `Auf dem Server fehlt „${command}“ (apt install imagemagick xdotool).` : `Kein Bildschirm erreichbar (${this.#display()}): ${String(stderr).trim().slice(0, 200)}`));
      });
    });
  }

  async #size(): Promise<[number, number]> {
    const [w, h] = String(await this.#run('xdotool', ['getdisplaygeometry'])).trim().split(/\s+/).map(Number);
    return [w!, h!];
  }
}
