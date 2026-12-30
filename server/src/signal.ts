/**
 * Signal über signal-cli (nicht offiziell unterstützt; der Mensch kennt das Sperr-Risiko).
 *
 * Läuft schon ein signal-cli-Dienst auf diesem Rechner (etwa der von OpenBot), hält er das Konto offen. Dann liest
 * Eddie bei ihm mit: Der Dienst verteilt jedes Ereignis an alle, niemandem geht etwas verloren. Ohne Dienst ruft Eddie
 * das Programm selbst auf.
 */
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export interface SignalMessage {
  from: string;
  name: string;
  ts: number;
  text: string;
  group: string | null;
}

/** Ein Weg zu signal-cli */
export interface SignalLink {
  receive(): Promise<SignalMessage[]>;
  send(to: string, text: string): Promise<void>;
}

export function parseReceive(output: string): SignalMessage[] {
  const out: SignalMessage[] = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    let envelope: any;
    try {
      envelope = JSON.parse(line).envelope;
    } catch {
      continue;
    }
    const data = envelope?.dataMessage;
    if (!data?.message) continue;
    out.push({
      from: envelope.sourceNumber ?? envelope.source ?? '',
      name: envelope.sourceName ?? '',
      ts: data.timestamp ?? envelope.timestamp ?? Date.now(),
      text: String(data.message).slice(0, 4000),
      group: data.groupInfo?.groupId ?? null,
    });
  }
  return out;
}

/* ---------- Dienst (signal-cli daemon --http) ---------- */

/** Der Dienst hat keine Anmeldung; deshalb nur Adressen auf diesem Rechner. */
export function localDaemonUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}

/** 7583 nutzt OpenBot, 8080 ist die Vorgabe von signal-cli */
const DAEMON_PORTS = [7583, 8080];

async function rpc(base: string, method: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<any> {
  const response = await fetch(`${base}/api/v1/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const reply = (await response.json()) as { result?: any; error?: { message?: string } };
  if (reply.error) throw new Error(`signal-cli: ${String(reply.error.message).slice(0, 300)}`);
  return reply.result;
}

/** Antwortet unter dieser Adresse wirklich signal-cli? */
async function isDaemon(base: string): Promise<boolean> {
  try {
    const check = await fetch(`${base}/api/v1/check`, { signal: AbortSignal.timeout(2000) });
    await check.body?.cancel();
    return check.ok && typeof (await rpc(base, 'version', {}, 3000))?.version === 'string';
  } catch {
    return false;
  }
}

/** Die Ereignisse, die der Dienst noch aufgehoben hat: lesen, bis nichts mehr nachkommt. */
async function keptEvents(base: string, quietMs: number): Promise<string> {
  const abort = new AbortController();
  const stop = () => abort.abort();
  let quiet = setTimeout(stop, quietMs);
  const limit = setTimeout(stop, 20_000);
  let text = '';
  try {
    // Eine unbekannte Kennung liefert alles Aufgehobene; doppelte sortiert die Datenbank aus
    const response = await fetch(`${base}/api/v1/events`, { headers: { 'last-event-id': '0' }, signal: abort.signal });
    if (!response.ok || !response.body) throw new Error(`signal-cli: der Dienst antwortet mit ${response.status}`);
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      text += decoder.decode(chunk, { stream: true });
      clearTimeout(quiet);
      quiet = setTimeout(stop, quietMs);
      if (text.length > 4 * 1024 * 1024) stop();
    }
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  } finally {
    clearTimeout(quiet);
    clearTimeout(limit);
  }
  return text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5))
    .join('\n');
}

export function daemonLink(base: string, quietMs = 2000): SignalLink {
  return {
    receive: async () => parseReceive(await keptEvents(base, quietMs)),
    async send(to, text) {
      // Ein Dienst für mehrere Konten braucht das Konto dazu; einer für ein Konto kennt listAccounts nicht
      const accounts: { number?: string }[] = await rpc(base, 'listAccounts').catch(() => []);
      const account = accounts.find((a) => a.number)?.number;
      const target = to.startsWith('+') ? { recipient: [to] } : { groupId: to };
      await rpc(base, 'send', { ...target, message: text, ...(account ? { account } : {}) });
    },
  };
}

/* ---------- Programm ---------- */

export interface SignalProgram {
  file: string;
  /** vor den eigentlichen Argumenten */
  args: string[];
}

function folders(dir: string, pattern: RegExp): string[] {
  try {
    return readdirSync(dir).filter((name) => pattern.test(name)).sort().reverse().map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/**
 * Sucht signal-cli: PATH, übliche Ordner, die Kopie von OpenBot. Unter Windows wird Java direkt gestartet: Eine
 * .bat-Datei bräuchte die Eingabeaufforderung, und die würde Text aus Nachrichten als Befehl lesen.
 */
export function findProgram(options: { home?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}): SignalProgram | null {
  const { home = homedir(), env = process.env, platform = process.platform } = options;
  const installs = [
    ...folders(home, /^signal-cli/),
    ...folders(join(home, 'tools'), /^signal-cli/),
    ...folders(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), /^signal-cli/),
    ...folders('/opt', /^signal-cli/),
    ...folders(join(home, 'OpenBot', 'Agents'), /./).flatMap((agent) => folders(join(agent, 'signal-cli'), /^signal-cli/)),
  ];
  const bins = [...(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean), ...installs.map((dir) => join(dir, 'bin'))];
  if (platform !== 'win32') {
    const file = bins.map((dir) => join(dir, 'signal-cli')).find((path) => existsSync(path));
    return file ? { file, args: [] } : null;
  }
  for (const bin of bins) {
    if (!existsSync(join(bin, 'signal-cli.bat'))) continue;
    const lib = join(bin, '..', 'lib');
    if (!existsSync(lib)) continue;
    const java = env.JAVA_HOME && existsSync(join(env.JAVA_HOME, 'bin', 'java.exe')) ? join(env.JAVA_HOME, 'bin', 'java.exe') : 'java';
    return { file: java, args: ['-cp', join(lib, '*'), 'org.asamk.signal.Main'] };
  }
  return null;
}

function run(program: SignalProgram, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(program.file, [...program.args, ...args], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      if (/in use by another instance/.test(stderr)) return reject(new Error('signal-cli: Das Konto benutzt gerade ein anderes Programm'));
      reject(new Error(`signal-cli: ${stderr.slice(-300) || error.message}`));
    });
  });
}

async function programLink(program: SignalProgram): Promise<SignalLink | null> {
  const account = (await run(program, ['listAccounts'], 30_000).catch(() => '')).match(/\+\d{5,}/)?.[0];
  if (!account) return null;
  const call = (args: string[], timeoutMs: number) => run(program, ['-a', account, '--output=json', ...args], timeoutMs);
  return {
    receive: async () => parseReceive(await call(['receive', '--timeout', '5'], 90_000)),
    send: async (to, text) => void (await call(['send', `--message=${text}`, ...(to.startsWith('+') ? [to] : ['-g', to])], 60_000)),
  };
}

/* ---------- Brücke ---------- */

export interface SignalOptions {
  /** Ist eine Signal-Quelle angelegt und an? url: ein eigener Dienst auf diesem Rechner */
  source: () => { url?: string } | null | undefined;
  /** nur für Tests */
  connect?: (url: string | null) => Promise<SignalLink | null>;
}

async function connect(url: string | null): Promise<SignalLink | null> {
  const candidates = [url, localDaemonUrl(process.env.EDDIE_SIGNAL_URL), ...DAEMON_PORTS.map((port) => `http://127.0.0.1:${port}`)];
  for (const base of candidates) if (base && (await isDaemon(base))) return daemonLink(base);
  const program = findProgram();
  return program ? programLink(program) : null;
}

export class SignalBridge {
  #options: SignalOptions;

  constructor(options: SignalOptions) {
    this.#options = options;
  }

  /** Gibt es eine Signal-Quelle? Dann darf Eddie auch senden (mit Rückfrage). */
  get wanted(): boolean {
    return !!this.#options.source();
  }

  /** Bei jedem Aufruf neu gesucht: der Dienst kann später starten oder wieder verschwinden */
  async #link(): Promise<SignalLink> {
    const link = await (this.#options.connect ?? connect)(localDaemonUrl(this.#options.source()?.url));
    if (!link) throw new Error('Signal ist nicht eingerichtet: weder ein signal-cli-Dienst noch signal-cli mit verknüpftem Konto gefunden');
    return link;
  }

  async receive(): Promise<SignalMessage[]> {
    return (await this.#link()).receive();
  }

  async send(to: string, text: string): Promise<void> {
    if (to.startsWith('-')) throw new Error('Ungültiger Empfänger');
    await (await this.#link()).send(to, text);
  }
}
