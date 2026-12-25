import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Approval } from '../../shared/protocol.ts';

export interface ApprovalRequest {
  tool: string;
  title: string;
  detail: string;
  remember?: string | null;
}

/** Wartende Rückfragen an den Menschen. Ohne Antwort gilt Nein. */
export class Approvals extends EventEmitter {
  #pending = new Map<string, { approval: Approval; remember: string | null; resolve: (ok: boolean) => void }>();
  #timeout: number;
  #remember: (rule: string) => void;

  constructor(remember: (rule: string) => void, timeoutMs = 10 * 60_000) {
    super();
    this.#remember = remember;
    this.#timeout = timeoutMs;
  }

  list(): Approval[] {
    return [...this.#pending.values()].map((p) => p.approval);
  }

  ask(request: ApprovalRequest, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    const approval: Approval = {
      id: randomUUID(),
      created: Date.now(),
      title: request.title,
      detail: request.detail,
      tool: request.tool,
      canRemember: !!request.remember,
    };
    return new Promise<boolean>((resolve) => {
      const finish = (ok: boolean) => {
        if (!this.#pending.delete(approval.id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.emit('resolved', { id: approval.id, allowed: ok });
        resolve(ok);
      };
      const abort = () => finish(false);
      const timer = setTimeout(() => finish(false), this.#timeout);
      timer.unref?.();
      signal?.addEventListener('abort', abort, { once: true });
      this.#pending.set(approval.id, { approval, remember: request.remember ?? null, resolve: finish });
      this.emit('new', approval);
    });
  }

  answer(id: string, allow: boolean, remember = false): boolean {
    const entry = this.#pending.get(id);
    if (!entry) return false;
    if (allow && remember && entry.remember) this.#remember(entry.remember);
    entry.resolve(allow);
    return true;
  }

  cancelAll(): void {
    for (const entry of [...this.#pending.values()]) entry.resolve(false);
  }
}
