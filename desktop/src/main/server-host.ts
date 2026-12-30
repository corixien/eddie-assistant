/** „Diesen PC als Server verwenden“: startet Server und Keeper als eigene Prozesse mit Electrons Node. */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { cleanEnv } from '../../../server/src/agent/runner.ts';

export function claudeExecutable(): string | null {
  try {
    const require = createRequire(import.meta.url);
    const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const path = require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/${name}`);
    return existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

export const home = () => process.env.EDDIE_HOME || join(homedir(), '.eddie');

export function serverSettings(): { port: number; host: string } {
  try {
    const s = JSON.parse(readFileSync(join(home(), 'settings.json'), 'utf8'));
    return { port: s.port ?? 4517, host: s.host ?? '127.0.0.1' };
  } catch {
    return { port: 4517, host: '127.0.0.1' };
  }
}

export class ServerHost {
  #dist: string;
  /** dort liegen Tabs und Lesezeichen; der Server nimmt sie in seine Sicherung auf */
  #browserData: string;
  #server: ChildProcess | null = null;
  #keeper: ChildProcess | null = null;
  #stopping = false;
  log: string[] = [];
  error: string | null = null;
  /** bekommt den Wächter, sobald er läuft: mit ihm teilt die App ihre Browser-Tabs */
  onKeeper: (child: ChildProcess) => void = () => {};

  constructor(dist: string, browserData: string) {
    this.#dist = dist;
    this.#browserData = browserData;
  }

  get running(): boolean {
    return !!this.#server && this.#server.exitCode === null;
  }

  #env(): Record<string, string> {
    const socket = process.env.EDDIE_KEEPER_SOCKET ?? (process.platform === 'win32' ? `\\\\.\\pipe\\eddie-keeper-${userInfo().username}` : join(home(), 'keeper.sock'));
    const claude = claudeExecutable();
    return {
      ...cleanEnv(),
      ELECTRON_RUN_AS_NODE: '1',
      EDDIE_HOME: home(),
      EDDIE_BROWSER_DATA: this.#browserData,
      EDDIE_PARENT_PIPE: '1',
      EDDIE_KEEPER_SOCKET: socket,
      ...(claude ? { EDDIE_CLAUDE_PATH: claude } : {}),
    };
  }

  #launch(script: string, args: string[], env: Record<string, string>, channel = false): ChildProcess {
    const child = spawn(process.execPath, [join(this.#dist, script), ...args], { env, stdio: channel ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const note = (chunk: Buffer) => {
      this.log.push(...chunk.toString().split('\n').filter(Boolean));
      this.log.splice(0, Math.max(0, this.log.length - 200));
    };
    child.stdout?.on('data', note);
    child.stderr?.on('data', note);
    return child;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.#stopping = false;
    this.error = null;
    const env = this.#env();
    // nur der Wächter bekommt den Kanal zum Browser der App, der Server (und damit Claude) nicht
    this.#keeper = this.#launch('keeper.mjs', ['--socket', env.EDDIE_KEEPER_SOCKET!, '--data', process.env.EDDIE_KEEPER_DATA ?? join(homedir(), '.eddie-keeper')], { ...env, EDDIE_NATIVE_BROWSER: '1' }, true);
    this.onKeeper(this.#keeper);
    this.#server = this.#launch('server.mjs', ['start'], env);
    this.#server.on('exit', (code) => {
      if (!this.#stopping) this.error = this.log.slice(-3).join(' ') || `Server beendet (${code})`;
    });
    const { port } = serverSettings();
    for (let i = 0; i < 100; i++) {
      if (!this.running) throw new Error(this.error ?? 'Der Server ließ sich nicht starten');
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
        if (response.ok) return;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    throw new Error('Der Server antwortet nicht');
  }

  /** Legt für diese App ein Gerät direkt in der Datenbank an (nur wer die Dateien hat, kann das). */
  localToken(): Promise<{ token: string; deviceId: string }> {
    return new Promise((resolve, reject) => {
      execFile(process.execPath, [join(this.#dist, 'server.mjs'), 'local-token', hostname()], { env: this.#env(), timeout: 30_000, windowsHide: true }, (error, stdout, stderr) => {
        if (error) return reject(new Error(stderr.slice(0, 300) || error.message));
        try {
          resolve(JSON.parse(stdout.trim().split('\n').pop()!));
        } catch {
          reject(new Error('Unerwartete Antwort vom Server'));
        }
      });
    });
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    const children = [this.#server, this.#keeper].filter((c): c is ChildProcess => !!c && c.exitCode === null);
    this.#server = this.#keeper = null;
    await Promise.all(
      children.map(
        (child) =>
          new Promise<void>((done) => {
            const timer = setTimeout(() => (child.kill(), done()), 8000);
            child.once('exit', () => (clearTimeout(timer), done()));
            // die Prozesse beenden sich, wenn ihre Eingabe endet
            child.stdin?.end();
          }),
      ),
    );
  }
}
