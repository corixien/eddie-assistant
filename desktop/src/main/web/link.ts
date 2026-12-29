/**
 * Die private Leitung zum Wächter (Eltern-Kind-Kanal des Prozesses): darüber bedient er die Tabs der App. Weder
 * der Server noch ein Befehl von Claude kommt an diese Leitung.
 */
import type { ChildProcess } from 'node:child_process';

export class KeeperLink {
  #child: ChildProcess | null = null;
  #calls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  #next = 0;
  #cdp: (message: unknown) => void = () => {};
  #gone: () => void = () => {};

  listen(cdp: (message: unknown) => void, gone: () => void): void {
    this.#cdp = cdp;
    this.#gone = gone;
  }

  get connected(): boolean {
    return !!this.#child?.connected;
  }

  attach(child: ChildProcess): void {
    this.#drop();
    this.#child = child;
    child.on('message', (message: any) => {
      if (this.#child !== child) return;
      if (message?.t === 'cdp') return this.#cdp(message.m);
      if (message?.t !== 'result') return;
      const call = this.#calls.get(message.id);
      if (!call) return;
      this.#calls.delete(message.id);
      clearTimeout(call.timer);
      if (message.error) call.reject(new Error(String(message.error)));
      else call.resolve(message.result);
    });
    child.on('exit', () => this.#child === child && this.#drop());
    child.on('error', () => {});
  }

  #drop(): void {
    if (!this.#child) return;
    this.#child = null;
    for (const call of this.#calls.values()) {
      clearTimeout(call.timer);
      call.reject(new Error('Der Wächter ist gerade nicht da'));
    }
    this.#calls.clear();
    this.#gone();
  }

  cdp(message: object): void {
    if (this.#child?.connected) this.#child.send({ t: 'cdp', m: message }, () => {});
  }

  /** null, wenn dieser PC nicht der Server ist: dann gibt es hier keinen Wächter. */
  call<T = any>(method: string, params: unknown = {}, ms = 20_000): Promise<T> | null {
    const child = this.#child;
    if (!child?.connected) return null;
    return new Promise<T>((resolve, reject) => {
      const id = ++this.#next;
      const timer = setTimeout(() => (this.#calls.delete(id), reject(new Error('Der Wächter antwortet nicht'))), ms);
      this.#calls.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      child.send({ t: 'call', id, method, params }, (error) => error && (this.#calls.delete(id), clearTimeout(timer), reject(error)));
    });
  }
}
