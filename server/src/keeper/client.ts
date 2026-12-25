/**
 * Verbindung zum Wächterprozess „keeper“, der Passwörter und den Browser hält.
 * Er läuft unter einem eigenen Benutzer; von hier aus gibt es nur diese schmale Schnittstelle.
 */
import { connect, type Socket } from 'node:net';
import { RpcPeer } from '../../../shared/rpc.ts';

export function lineSocket(socket: Socket, peer: RpcPeer, onClose?: () => void): void {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line) peer.receive(line);
    }
    if (buffer.length > 32 * 1024 * 1024) socket.destroy();
  });
  socket.on('error', () => {});
  socket.on('close', () => {
    peer.close('Verbindung zum Keeper ist weg');
    onClose?.();
  });
}

export class KeeperClient {
  #path: string;
  #peer: RpcPeer | null = null;
  #connecting: Promise<RpcPeer> | null = null;
  #socket: Socket | null = null;

  constructor(path: string) {
    this.#path = path;
  }

  /** Eine Verbindung wird gehalten; der Keeper lässt nur eine gleichzeitig zu. */
  async #open(): Promise<RpcPeer> {
    if (this.#peer && !this.#peer.closed) return this.#peer;
    if (this.#connecting) return this.#connecting;
    this.#connecting = new Promise<RpcPeer>((resolve, reject) => {
      const socket = connect(this.#path);
      const peer = new RpcPeer((text) => socket.write(`${text}\n`));
      socket.once('error', (error) => reject(new Error(`Keeper nicht erreichbar: ${error.message}`)));
      socket.once('connect', () => {
        lineSocket(socket, peer, () => {
          if (this.#peer === peer) this.#peer = null;
        });
        this.#socket = socket;
        this.#peer = peer;
        resolve(peer);
      });
    }).finally(() => (this.#connecting = null));
    return this.#connecting;
  }

  async call<T = any>(method: string, params?: unknown, timeoutMs = 90_000): Promise<T> {
    const peer = await this.#open();
    return peer.request<T>(method, params, timeoutMs);
  }

  close(): void {
    this.#socket?.destroy();
    this.#peer = null;
  }
}
