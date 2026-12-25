import { EventEmitter } from 'node:events';
import type { DeviceKind } from '../../shared/protocol.ts';
import type { RpcPeer } from '../../shared/rpc.ts';
import type { PhoneState } from './quiet.ts';

export interface Connection {
  deviceId: string;
  name: string;
  kind: DeviceKind;
  /** was das Gerät ausführen kann, z. B. 'control' */
  capabilities: string[];
  peer: RpcPeer;
  since: number;
  active: number;
}

/** Alle gerade verbundenen Geräte. Ereignisse: 'connected', 'disconnected' */
export class Hub extends EventEmitter {
  #connections = new Set<Connection>();
  phoneState: PhoneState | null = null;

  add(connection: Connection): () => void {
    this.#connections.add(connection);
    this.emit('connected', connection);
    return () => {
      if (this.#connections.delete(connection)) this.emit('disconnected', connection);
    };
  }

  all(): Connection[] {
    return [...this.#connections];
  }

  online(kind?: DeviceKind): boolean {
    return this.all().some((c) => !kind || c.kind === kind);
  }

  find(kind: DeviceKind, capability: string): Connection | null {
    return (
      this.all()
        .filter((c) => c.kind === kind && c.capabilities.includes(capability))
        .sort((a, b) => b.active - a.active)[0] ?? null
    );
  }

  broadcast(event: string, data?: unknown, kind?: DeviceKind): void {
    for (const c of this.#connections) if (!kind || c.kind === kind) c.peer.emit(event, data);
  }

  async request<T = any>(kind: DeviceKind, capability: string, method: string, params: unknown, timeoutMs = 60_000): Promise<T> {
    const device = this.find(kind, capability);
    if (!device) throw new Error(kind === 'pc' ? 'Kein PC verbunden, der das kann.' : 'Kein Handy verbunden, das das kann.');
    return device.peer.request<T>(method, params, timeoutMs);
  }
}
