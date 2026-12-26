/** Verbindung zum Eddie-Server (ohne Electron, damit sie testbar bleibt). */
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { RpcPeer, type Handler } from '../../../shared/rpc.ts';

export type ConnectionState = 'connecting' | 'online' | 'offline' | 'rejected';

export function normalizeUrl(input: string): string {
  let text = input.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(text)) {
    // im eigenen Netz ohne Verschlüsselung, sonst immer https
    const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(text);
    text = `${local ? 'http' : 'https'}://${text}`;
  }
  const url = new URL(text);
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

export const wsUrl = (url: string) => `${normalizeUrl(url).replace(/^http/i, 'ws')}/ws`;

export function parsePairLink(text: string): { url: string; code: string } | null {
  const match = text.trim().match(/^eddie:\/\/pair\?(.+)$/i);
  if (!match) return null;
  const params = new URLSearchParams(match[1]);
  const url = params.get('url');
  const code = params.get('code');
  return url && code ? { url, code } : null;
}

export async function pairDevice(url: string, code: string, name: string): Promise<{ token: string; deviceId: string }> {
  let response: Response;
  try {
    response = await fetch(`${normalizeUrl(url)}/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, name, kind: 'pc' }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error('Der Server ist unter dieser Adresse nicht erreichbar');
  }
  const data = (await response.json().catch(() => ({}))) as { token?: string; deviceId?: string; error?: string };
  if (!response.ok || !data.token) throw new Error(data.error ?? `Koppeln fehlgeschlagen (${response.status})`);
  return { token: data.token, deviceId: data.deviceId! };
}

export interface ConnectionOptions {
  url: string;
  token: string;
  capabilities: () => string[];
  /** Anfragen des Servers an dieses Gerät, z. B. PC bedienen */
  handlers: Record<string, Handler>;
}

/** Hält die Verbindung und baut sie mit wachsendem Abstand neu auf. Ereignisse: 'state', 'event' (name, data) */
export class Connection extends EventEmitter {
  state: ConnectionState = 'offline';
  #options: ConnectionOptions;
  #ws: WebSocket | null = null;
  #peer: RpcPeer | null = null;
  #retry: ReturnType<typeof setTimeout> | null = null;
  #alive: ReturnType<typeof setInterval> | null = null;
  #delay = 1000;
  #stopped = true;

  constructor(options: ConnectionOptions) {
    super();
    this.#options = options;
  }

  start(): void {
    this.#stopped = false;
    this.#connect();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#retry) clearTimeout(this.#retry);
    if (this.#alive) clearInterval(this.#alive);
    this.#ws?.close();
    this.#ws = null;
    this.#peer?.close();
    this.#set('offline');
  }

  call<T = any>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.state !== 'online' || !this.#peer) return Promise.reject(new Error('Keine Verbindung zum Server'));
    return this.#peer.request<T>(method, params, timeoutMs);
  }

  #set(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', state);
  }

  #connect(): void {
    if (this.#stopped) return;
    this.#set('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl(this.#options.url), { maxPayload: 24 * 1024 * 1024, handshakeTimeout: 15_000 });
    } catch {
      this.#again();
      return;
    }
    this.#ws = ws;
    const peer = new RpcPeer((text) => ws.readyState === WebSocket.OPEN && ws.send(text));
    this.#peer = peer;
    peer.handleAll(this.#options.handlers);
    peer.on('*', ({ name, data }) => this.emit('event', name, data));
    let heard = Date.now();

    ws.on('open', async () => {
      try {
        const hello = await peer.request<{ avatar?: unknown }>('hello', { token: this.#options.token, capabilities: this.#options.capabilities() }, 15_000);
        this.#delay = 1000;
        this.#set('online');
        if (hello.avatar) this.emit('event', 'avatar', hello.avatar);
        this.#alive = setInterval(() => {
          if (Date.now() - heard > 75_000) ws.terminate();
        }, 15_000);
      } catch (error) {
        if (/nicht gekoppelt/.test((error as Error).message)) {
          this.#stopped = true;
          this.#set('rejected');
        }
        ws.close();
      }
    });
    ws.on('message', (data) => {
      heard = Date.now();
      peer.receive(data.toString());
    });
    ws.on('ping', () => (heard = Date.now()));
    ws.on('error', () => {});
    ws.on('close', (code) => {
      if (this.#alive) clearInterval(this.#alive);
      peer.close();
      if (this.#ws !== ws) return;
      this.#ws = null;
      if (code === 4003) {
        this.#stopped = true;
        this.#set('rejected');
        return;
      }
      if (!this.#stopped) this.#again();
    });
  }

  #again(): void {
    this.#set('offline');
    if (this.#retry) clearTimeout(this.#retry);
    this.#retry = setTimeout(() => this.#connect(), this.#delay);
    this.#delay = Math.min(this.#delay * 2, 30_000);
  }
}
