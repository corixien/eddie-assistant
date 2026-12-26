/** Führt Aufträge auf diesem PC aus: Bildschirmfoto, Maus, Tastatur, Programme. */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { desktopCapturer, screen, shell } from 'electron';
import { parseKeys, toScreen } from '../../../shared/keys.ts';
import type { Frame, ScreenInput } from '../../../shared/screen.ts';

export interface PcRequest {
  action: string;
  x?: number;
  y?: number;
  text?: string;
  amount?: number;
}

export interface PcResult {
  text?: string;
  image?: string;
  mimeType?: string;
}

export class PcControl {
  #script: string;
  #helper: ChildProcessWithoutNullStreams | null = null;
  #waiting: ((line: string) => void)[] = [];
  #shot = { scale: 1, offsetX: 0, offsetY: 0, width: 0, height: 0 };
  #chain: Promise<unknown> = Promise.resolve();

  constructor(script: string) {
    this.#script = script;
  }

  async #input(command: Record<string, unknown>): Promise<void> {
    if (process.platform !== 'win32') throw new Error('Maus und Tastatur gibt es nur unter Windows');
    if (!this.#helper || this.#helper.exitCode !== null) {
      const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.#script], { windowsHide: true });
      this.#helper = helper;
      createInterface({ input: helper.stdout }).on('line', (line) => this.#waiting.shift()?.(line));
      helper.on('exit', () => {
        for (const done of this.#waiting.splice(0)) done('{"ok":false,"error":"Eingabehilfe beendet"}');
      });
      await this.#next(30_000);
    }
    const answer = this.#next(20_000);
    this.#helper.stdin.write(`${JSON.stringify(command)}\n`);
    const result = JSON.parse(await answer);
    if (!result.ok) throw new Error(result.error);
  }

  #next(ms: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#helper?.kill();
        reject(new Error('Die Eingabehilfe antwortet nicht'));
      }, ms);
      this.#waiting.push((line) => (clearTimeout(timer), resolve(line)));
    });
  }

  async #capture(maxWidth: number) {
    const display = screen.getPrimaryDisplay();
    const physical = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
    const width = Math.min(maxWidth, physical.width);
    const height = Math.round((physical.height * width) / physical.width);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    if (!source) throw new Error('Kein Bildschirm gefunden');
    return { display, physical, image: source.thumbnail };
  }

  async screenshot(maxWidth = 1366): Promise<PcResult> {
    const { physical, image } = await this.#capture(maxWidth);
    const size = image.getSize();
    this.#shot = { scale: physical.width / size.width, offsetX: 0, offsetY: 0, width: size.width, height: size.height };
    return { image: image.toJPEG(70).toString('base64'), mimeType: 'image/jpeg', text: `Bildschirm ${size.width}×${size.height}` };
  }

  /** Ein Bild für die Fernsteuerung; lässt die Koordinaten von Eddies eigenem Bildschirmfoto unberührt. */
  async frame(known: string | undefined, maxWidth: number): Promise<Frame> {
    const { display, image } = await this.#capture(maxWidth);
    const jpeg = image.toJPEG(55);
    const hash = createHash('sha1').update(jpeg).digest('hex');
    const at = screen.getCursorScreenPoint();
    const same = hash === known;
    return {
      data: same ? null : jpeg.toString('base64'),
      same,
      hash,
      ...image.getSize(),
      cursor: { fx: (at.x - display.bounds.x) / display.bounds.width, fy: (at.y - display.bounds.y) / display.bounds.height },
    };
  }

  /** Eine Eingabe aus der Fernsteuerung, der Reihe nach mit den anderen Aufträgen. */
  remote(input: ScreenInput): Promise<true> {
    const result = this.#chain.then(async () => {
      if (input.a === 'drag') throw new Error('Ziehen geht unter Windows noch nicht.');
      const display = screen.getPrimaryDisplay();
      const at = input.fx === undefined ? {} : { x: Math.round(input.fx * (display.size.width * display.scaleFactor - 1)), y: Math.round(input.fy! * (display.size.height * display.scaleFactor - 1)) };
      if (input.a === 'type') await this.#input({ a: 'type', text: input.text });
      else if (input.a === 'key') await this.#input({ a: 'key', keys: parseKeys(input.key!) });
      else if (input.a === 'scroll') await this.#input({ a: 'scroll', amount: -input.amount! * 120, ...at });
      else await this.#input({ a: input.a, ...at });
      return true as const;
    });
    this.#chain = result.catch(() => {});
    return result;
  }

  /** Aufträge nacheinander, damit sich Eingaben nicht vermischen. */
  run(request: PcRequest): Promise<PcResult> {
    const result = this.#chain.then(() => this.#run(request));
    this.#chain = result.catch(() => {});
    return result;
  }

  async #point(request: PcRequest): Promise<{ x?: number; y?: number }> {
    if (request.x === undefined || request.y === undefined) return {};
    if (!this.#shot.width) await this.screenshot();
    return toScreen(request.x, request.y, this.#shot);
  }

  async #run(request: PcRequest): Promise<PcResult> {
    switch (request.action) {
      case 'info':
        return { text: `Windows-PC „${hostname()}“, Bildschirm ${screen.getPrimaryDisplay().size.width}×${screen.getPrimaryDisplay().size.height}` };
      case 'screenshot':
        return this.screenshot();
      case 'move':
      case 'click':
      case 'double_click':
      case 'right_click':
        await this.#input({ a: request.action, ...(await this.#point(request)) });
        return { text: 'ok' };
      case 'scroll':
        await this.#input({ a: 'scroll', amount: Math.round(-(request.amount ?? 3) * 120), ...(await this.#point(request)) });
        return { text: 'ok' };
      case 'type':
        await this.#input({ a: 'type', text: (request.text ?? '').slice(0, 5000) });
        return { text: 'ok' };
      case 'key':
        await this.#input({ a: 'key', keys: parseKeys(request.text ?? '') });
        return { text: 'ok' };
      case 'open': {
        const target = (request.text ?? '').trim();
        if (/^https?:\/\//i.test(target)) await shell.openExternal(target);
        else {
          const error = await shell.openPath(target);
          if (error) await this.#command(`Start-Process '${target.replaceAll("'", "''")}'`);
        }
        return { text: `Geöffnet: ${target}` };
      }
      case 'run':
        return { text: await this.#command(request.text ?? '') };
      default:
        throw new Error(`Unbekannte Aktion: ${request.action}`);
    }
  }

  #command(command: string): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 80_000, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
        const out = `${stdout}${stderr}`.trim().slice(0, 20_000);
        if (error && !out) reject(new Error(error.message));
        else resolve(out || 'ok');
      });
    });
  }

  stop(): void {
    this.#helper?.kill();
    this.#helper = null;
  }
}
