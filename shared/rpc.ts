/**
 * Kleines, symmetrisches RPC über eine Textverbindung (WebSocket oder Zeilen-Socket).
 * Beide Seiten können Anfragen stellen und Ereignisse senden.
 */
export type Frame =
  | { t: 'req'; id: number; m: string; p?: unknown }
  | { t: 'res'; id: number; ok: true; r?: unknown }
  | { t: 'res'; id: number; ok: false; e: string }
  | { t: 'evt'; n: string; d?: unknown };

export type Handler = (params: any) => unknown | Promise<unknown>;

export class RpcError extends Error {}

export class RpcPeer {
  #send: (text: string) => void;
  #handlers = new Map<string, Handler>();
  #events = new Map<string, Set<(data: any) => void>>();
  #pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> | null }>();
  #next = 1;
  #closed = false;

  constructor(send: (text: string) => void) {
    this.#send = send;
  }

  get closed(): boolean {
    return this.#closed;
  }

  handle(method: string, fn: Handler): this {
    this.#handlers.set(method, fn);
    return this;
  }

  handleAll(handlers: Record<string, Handler>): this {
    for (const [name, fn] of Object.entries(handlers)) this.handle(name, fn);
    return this;
  }

  on(event: string, fn: (data: any) => void): () => void {
    let set = this.#events.get(event);
    if (!set) this.#events.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  emit(event: string, data?: unknown): void {
    this.#write({ t: 'evt', n: event, d: data });
  }

  request<T = any>(method: string, params?: unknown, timeoutMs = 60_000): Promise<T> {
    if (this.#closed) return Promise.reject(new RpcError('Verbindung ist geschlossen'));
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.#pending.delete(id);
              reject(new RpcError(`Zeitüberschreitung bei ${method}`));
            }, timeoutMs)
          : null;
      this.#pending.set(id, { resolve, reject, timer });
      this.#write({ t: 'req', id, m: method, p: params });
    });
  }

  receive(text: string): void {
    let frame: Frame;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    if (frame.t === 'req') void this.#serve(frame);
    else if (frame.t === 'res') this.#settle(frame);
    else if (frame.t === 'evt') {
      for (const fn of this.#events.get(frame.n) ?? []) fn(frame.d);
      for (const fn of this.#events.get('*') ?? []) fn({ name: frame.n, data: frame.d });
    }
  }

  close(reason = 'Verbindung ist geschlossen'): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const p of this.#pending.values()) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new RpcError(reason));
    }
    this.#pending.clear();
  }

  async #serve(frame: Extract<Frame, { t: 'req' }>): Promise<void> {
    const fn = this.#handlers.get(frame.m);
    if (!fn) {
      this.#write({ t: 'res', id: frame.id, ok: false, e: `Unbekannte Methode: ${frame.m}` });
      return;
    }
    try {
      const result = await fn(frame.p ?? {});
      this.#write({ t: 'res', id: frame.id, ok: true, r: result });
    } catch (error) {
      this.#write({ t: 'res', id: frame.id, ok: false, e: error instanceof Error ? error.message : String(error) });
    }
  }

  #settle(frame: Extract<Frame, { t: 'res' }>): void {
    const p = this.#pending.get(frame.id);
    if (!p) return;
    this.#pending.delete(frame.id);
    if (p.timer) clearTimeout(p.timer);
    if (frame.ok) p.resolve(frame.r);
    else p.reject(new RpcError(frame.e));
  }

  #write(frame: Frame): void {
    if (this.#closed) return;
    this.#send(JSON.stringify(frame));
  }
}
