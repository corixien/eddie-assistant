import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { WebSocket } from 'ws';
import { RpcPeer } from '../../shared/rpc.ts';
import type { RunRequest, Runner, RunResult } from '../src/agent/runner.ts';
import { createApp, type App, type AppOptions } from '../src/app.ts';
import { createPairCode } from '../src/auth.ts';

const remove = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

/** `cleanup: false`, wenn der Aufrufer selbst aufräumt (nach dem Schließen offener Dateien). */
export function tempDir(prefix = 'eddie-test-', cleanup = true): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  if (cleanup) after(() => remove(dir));
  return dir;
}

export type Script = (request: RunRequest) => Promise<Partial<RunResult> | string> | Partial<RunResult> | string;

export class FakeRunner implements Runner {
  calls: RunRequest[] = [];
  script: Script;
  constructor(script: Script = () => 'ok') {
    this.script = script;
  }
  async run(request: RunRequest): Promise<RunResult> {
    this.calls.push(request);
    const out = await this.script(request);
    const partial = typeof out === 'string' ? { text: out } : out;
    return { text: '', sessionId: 'sitzung-1', error: null, errorText: '', ...partial };
  }
}

export async function startApp(options: Omit<AppOptions, 'home'> = {}, settings: Record<string, unknown> = {}) {
  const home = tempDir('eddie-test-', false);
  const app = createApp({ home, ...options });
  // Tests dürfen nicht davon abhängen, wann sie laufen
  app.config.update({ quiet: { nightFrom: '00:00', nightTo: '00:00', schoolFrom: null, schoolTo: null }, briefing: { enabled: false }, nightRun: '00:00', ...settings });
  app.db.set('night.last', new Date().toLocaleDateString('sv'));
  const port = await app.start({ port: 0, host: '127.0.0.1' });
  after(async () => {
    await app.stop().catch(() => {});
    remove(home);
  });
  return { app, port, home };
}

export interface Client {
  peer: RpcPeer;
  ws: WebSocket;
  events: { name: string; data: any }[];
  wait(name: string, match?: (data: any) => boolean, ms?: number): Promise<any>;
  close(): void;
}

export function open(port: number, headers: Record<string, string> = {}): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const peer = new RpcPeer((text) => ws.send(text));
    const events: Client['events'] = [];
    const waiters: { name: string; match: (d: any) => boolean; done: (d: any) => void }[] = [];
    peer.on('*', (event) => {
      events.push(event);
      for (const w of [...waiters]) {
        if (w.name === event.name && w.match(event.data)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.done(event.data);
        }
      }
    });
    ws.on('message', (data) => peer.receive(data.toString()));
    ws.on('close', () => peer.close());
    ws.on('error', reject);
    ws.on('open', () =>
      resolve({
        peer,
        ws,
        events,
        wait(name, match = () => true, ms = 5000) {
          const seen = events.find((e) => e.name === name && match(e.data));
          if (seen) return Promise.resolve(seen.data);
          return new Promise((done, fail) => {
            const timer = setTimeout(() => fail(new Error(`Ereignis ${name} kam nicht`)), ms);
            waiters.push({ name, match, done: (d) => (clearTimeout(timer), done(d)) });
          });
        },
        close: () => ws.close(),
      }),
    );
  });
}

export async function pair(app: App, port: number, kind: 'pc' | 'phone' = 'pc', capabilities: string[] = []): Promise<Client & { token: string; deviceId: string }> {
  const code = createPairCode(app.db);
  const response = await fetch(`http://127.0.0.1:${port}/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name: `Test-${kind}`, kind }),
  });
  if (!response.ok) throw new Error(`Koppeln: ${response.status} ${await response.text()}`);
  const { token, deviceId } = (await response.json()) as { token: string; deviceId: string };
  const client = await open(port);
  await client.peer.request('hello', { token, capabilities });
  after(() => client.close());
  return Object.assign(client, { token, deviceId });
}
