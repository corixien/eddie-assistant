/**
 * Eddie in der Claude-App: `claude remote-control` läuft im Hintergrund, und wer in der Claude-App (Reiter „Code“)
 * diesen Rechner wählt, schreibt mit Eddie, mit seinem Gedächtnis und seinen Werkzeugen. Die Werkzeuge und die
 * Prüfung jedes Aufrufs (policy.ts) liegen hinter einer privaten Leitung nur auf diesem Rechner. Dateien und Befehle
 * sind in diesen Gesprächen ganz gesperrt.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { cleanEnv, type RunRequest } from './agent/runner.ts';

export type ClaudeAppState = 'off' | 'starting' | 'running' | 'setup' | 'error';

export interface ClaudeAppStatus {
  state: ClaudeAppState;
  detail: string;
  /** hier einmal von Hand starten: Anmeldung und Zustimmung kann nur der Mensch geben */
  command: string;
}

export type Launch = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

export interface ClaudeAppDeps {
  home: string;
  /** Eddies Werkzeuge, je Anfrage frisch */
  tools(signal: AbortSignal): { instance: { connect(transport: any): Promise<void>; close(): Promise<void> } };
  authorize: RunRequest['authorize'];
  /** Persönlichkeit, Regeln und Haftzettel für die CLAUDE.md */
  instructions(): string;
  /** die Uhrzeit zu jeder Nachricht */
  now(): string;
  executable(): string | null;
  log(text: string): void;
  launch?: Launch;
}

/** Eingebautes von Claude Code, das es in diesen Gesprächen nicht gibt. */
const DENIED = ['Bash', 'PowerShell', 'Read', 'Edit', 'Write', 'NotebookEdit', 'Glob', 'Grep', 'Agent', 'Task', 'Skill', 'Monitor', 'Workflow', 'CronCreate', 'ScheduleWakeup', 'RemoteTrigger', 'SendMessage', 'EnterWorktree'];
const TOKEN = 'EDDIE_CLAUDEAPP_TOKEN';
const URL_VAR = 'EDDIE_CLAUDEAPP_URL';
const RETRY = [30_000, 120_000, 600_000];

const plain = (text: string) => text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b[[(][0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b./g, '');

function bundled(): string | null {
  try {
    const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
    return createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/${name}`);
  } catch {
    return null;
  }
}

/** Woran ein gescheiterter Start lag, in den Worten der App. */
export function diagnose(output: string): { state: 'setup' | 'error'; detail: string } {
  if (/not trusted|Enable Remote Control/i.test(output)) return { state: 'setup', detail: 'Einmal im Terminal bestätigen.' };
  if (/log ?in|logged|auth|subscription|OAuth/i.test(output)) return { state: 'setup', detail: 'Claude ist auf diesem Rechner nicht angemeldet.' };
  const last = output.split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
  return { state: 'error', detail: last?.slice(0, 240) || 'Claude hat sich ohne Meldung beendet.' };
}

export class ClaudeApp {
  #deps: ClaudeAppDeps;
  #folder: string;
  #server: Server | null = null;
  #child: ChildProcess | null = null;
  #token = '';
  #state: ClaudeAppState = 'off';
  #detail = '';
  #wanted = false;
  #failures = 0;
  #retry: NodeJS.Timeout | undefined;
  #rewrite: NodeJS.Timeout | undefined;
  #working: Promise<void> = Promise.resolve();

  constructor(deps: ClaudeAppDeps) {
    this.#deps = deps;
    this.#folder = join(deps.home, 'claude-app');
  }

  status(): ClaudeAppStatus {
    return { state: this.#state, detail: this.#detail, command: this.#command() };
  }

  #executable(): string {
    return this.#deps.executable() ?? bundled() ?? 'claude';
  }

  #command(): string {
    const exe = this.#executable();
    if (process.platform === 'win32') return `cd "${this.#folder}"; & "${exe}" auth login; & "${exe}" remote-control --name Eddie`;
    const line = `cd '${this.#folder}' && '${exe}' auth login && '${exe}' remote-control --name Eddie`;
    // auf dem Server läuft Eddie als eigener Benutzer; die Anmeldung muss seine sein
    return userInfo().username === 'eddie' ? `sudo -u eddie -H bash -c "${line}"` : line;
  }

  /** Ein- oder ausschalten; nacheinander, damit sich zwei Klicks nicht überholen. */
  apply(on: boolean): Promise<void> {
    this.#working = this.#working.then(async () => {
      await this.#halt();
      this.#wanted = on;
      this.#failures = 0;
      if (on) await this.#start();
    }).catch((error: Error) => {
      this.#state = 'error';
      this.#detail = error.message;
    });
    return this.#working;
  }

  stop(): Promise<void> {
    return this.apply(false);
  }

  /** Gehirn oder Haftzettel haben sich geändert: neue Gespräche sollen es wissen. */
  refresh(): void {
    if (!this.#wanted) return;
    clearTimeout(this.#rewrite);
    this.#rewrite = setTimeout(() => this.#writeInstructions(), 1500);
    this.#rewrite.unref();
  }

  #writeInstructions(): void {
    try {
      writeFileSync(join(this.#folder, 'CLAUDE.md'), this.#deps.instructions(), { mode: 0o600 });
    } catch (error) {
      this.#deps.log(`Claude-App: ${(error as Error).message}`);
    }
  }

  async #start(): Promise<void> {
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    this.#state = 'starting';
    this.#detail = '';
    this.#token = randomBytes(32).toString('base64url');
    const server = createServer((request, response) => void this.#handle(request, response));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    this.#server = server;
    const address = server.address();
    const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    const hook = (timeout: number) => ({ type: 'http', url: `${url}/hook`, headers: { Authorization: `Bearer $${TOKEN}` }, allowedEnvVars: [TOKEN], timeout });
    const settings = {
      permissions: { allow: ['mcp__eddie', 'WebSearch', 'ToolSearch'], deny: DENIED },
      enabledMcpjsonServers: ['eddie'],
      autoMemoryEnabled: false,
      hooks: { PreToolUse: [{ matcher: '*', hooks: [hook(900)] }], UserPromptSubmit: [{ hooks: [hook(10)] }] },
    };
    // Vorgaben, damit die Datei auch beim Einrichten von Hand gültig ist; der Schlüssel steht nie darin
    const mcp = { mcpServers: { eddie: { type: 'http', url: `\${${URL_VAR}:-http://127.0.0.1:9}/mcp`, headers: { Authorization: `Bearer \${${TOKEN}:-keiner}` } } } };
    writeFileSync(join(this.#folder, 'einstellungen.json'), JSON.stringify(settings, null, 2), { mode: 0o600 });
    writeFileSync(join(this.#folder, '.mcp.json'), JSON.stringify(mcp, null, 2), { mode: 0o600 });
    this.#writeInstructions();
    this.#spawn(url);
  }

  #spawn(url: string): void {
    const env = cleanEnv();
    // Remote Control geht nur mit der Anmeldung bei claude.ai, nicht mit Schlüsseln
    for (const key of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']) delete env[key];
    Object.assign(env, { [URL_VAR]: url, [TOKEN]: this.#token });
    const args = ['remote-control', '--name', 'Eddie', '--permission-mode', 'dontAsk', '--settings', join(this.#folder, 'einstellungen.json'), '--spawn', 'same-dir'];
    const child = (this.#deps.launch ?? spawn)(this.#executable(), args, { cwd: this.#folder, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.#child = child;
    let output = '';
    const up = setTimeout(() => {
      if (this.#child !== child) return;
      this.#state = 'running';
      this.#detail = '';
      this.#failures = 0;
    }, 8000);
    up.unref();
    const read = (chunk: Buffer) => {
      output = `${output}${plain(String(chunk))}`.slice(-4000);
      if (this.#child === child && this.#state === 'starting' && /claude\.ai\/code/.test(output)) {
        this.#state = 'running';
        this.#failures = 0;
      }
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    let over = false;
    const ended = (message?: string) => {
      if (over) return;
      over = true;
      clearTimeout(up);
      if (this.#child !== child) return;
      this.#child = null;
      const reason = diagnose(message ? `${output}\n${message}` : output);
      this.#state = reason.state;
      this.#detail = reason.detail;
      this.#deps.log(`Claude-App: ${reason.detail}`);
      // was der Mensch tun muss, erledigt sich nicht durch schnelles Wiederholen
      const wait = reason.state === 'setup' ? RETRY.at(-1)! : (RETRY[this.#failures] ?? RETRY.at(-1)!);
      this.#failures++;
      this.#retry = setTimeout(() => this.#wanted && this.#spawn(url), wait);
      this.#retry.unref();
    };
    child.on('error', (error) => ended(error.message));
    child.on('close', () => ended());
  }

  async #halt(): Promise<void> {
    clearTimeout(this.#retry);
    clearTimeout(this.#rewrite);
    const child = this.#child;
    this.#child = null;
    if (child && child.exitCode === null) {
      const gone = new Promise<void>((done) => {
        child.once('close', () => done());
        setTimeout(done, 5000).unref();
      });
      // unter Windows bleiben sonst die Gesprächs-Prozesse darunter stehen
      if (process.platform === 'win32' && child.pid && !this.#deps.launch) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
      else child.kill();
      await gone;
    }
    const server = this.#server;
    this.#server = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
    this.#state = 'off';
    this.#detail = '';
  }

  /* ---------- die private Leitung ---------- */

  #allowed(request: IncomingMessage): boolean {
    // nie über einen Browser oder einen Weiterleiter
    if (request.headers.origin || request.headers['x-forwarded-for'] || !this.#token) return false;
    const given = Buffer.from(String(request.headers.authorization ?? ''));
    const wanted = Buffer.from(`Bearer ${this.#token}`);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, data: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(data));
    };
    try {
      if (!this.#allowed(request)) return send(401, { error: 'Nicht erlaubt' });
      const path = request.url?.split('?')[0];
      if (request.method !== 'POST' || (path !== '/mcp' && path !== '/hook')) return send(405, { error: 'Nicht erlaubt' });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += (chunk as Buffer).length;
        if (size > 8_000_000) return send(413, { error: 'Zu groß' });
        chunks.push(chunk as Buffer);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const abort = new AbortController();
      response.on('close', () => abort.abort());
      if (path === '/hook') return send(200, await this.#hook(body, abort.signal));
      const { instance } = this.#deps.tools(abort.signal);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      response.on('close', () => void instance.close().catch(() => {}));
      await instance.connect(transport);
      await transport.handleRequest(request, response, body);
    } catch (error) {
      this.#deps.log(`Claude-App: ${(error as Error).message}`);
      if (!response.headersSent) send(500, { error: 'Fehler' });
      else response.end();
    }
  }

  async #hook(input: any, signal: AbortSignal): Promise<object> {
    if (input?.hook_event_name === 'UserPromptSubmit') return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: this.#deps.now() } };
    if (input?.hook_event_name !== 'PreToolUse') return {};
    const decision = await this.#deps.authorize(String(input.tool_name ?? ''), input.tool_input ?? {}, signal);
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision.allow ? 'allow' : 'deny', ...(decision.allow ? {} : { permissionDecisionReason: decision.reason }) } };
  }
}
