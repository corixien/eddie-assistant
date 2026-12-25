import { EventEmitter } from 'node:events';
import type { Call, Urgency } from '../../shared/protocol.ts';
import type { Db } from './db.ts';

export const RING_MS = 40_000;
const RETRY: Record<Urgency, { everyMs: number; attempts: number }> = {
  high: { everyMs: 2 * 60_000, attempts: 5 },
  normal: { everyMs: 10 * 60_000, attempts: 3 },
};

export interface CallEnv {
  quiet(now: Date): string | null;
  phoneOnline(): boolean;
}

/**
 * Anrufe: klingeln, bei Ablehnen oder Verpassen später erneut, in Ruhezeiten warten.
 * Ereignisse: 'ring' (Call), 'stop' (id), 'changed', 'gaveUp' (Call)
 */
export class Calls extends EventEmitter {
  #db: Db;
  #env: CallEnv;
  #ringing = new Map<number, number>();

  constructor(db: Db, env: CallEnv) {
    super();
    this.#db = db;
    this.#env = env;
    // Nach einem Neustart klingelt nichts mehr von selbst weiter
    for (const call of db.openCalls()) {
      if (call.state === 'ringing') db.updateCall(call.id, { state: 'waiting', nextTry: Date.now() });
    }
  }

  create(text: string, urgency: Urgency, now = Date.now()): Call {
    const clean = text.trim().slice(0, 2000);
    if (!clean) throw new Error('Ein Anruf braucht eine Nachricht');
    const same = this.#db.openCalls().find((c) => c.text === clean && c.state !== 'missed');
    if (same) return same;
    const call = this.#db.addCall(clean, urgency, 'held');
    this.#tryRing(call.id, now);
    return this.#db.call(call.id)!;
  }

  list(): Call[] {
    return this.#db.openCalls().map(({ nextTry: _, ...call }) => call);
  }

  #tryRing(id: number, now: number): void {
    const call = this.#db.call(id);
    if (!call) return;
    const reason = this.#env.quiet(new Date(now)) ?? (this.#env.phoneOnline() ? null : 'Handy nicht erreichbar');
    if (reason) {
      if (call.state !== 'held' || call.reason !== reason) {
        this.#db.updateCall(id, { state: 'held', reason, nextTry: null });
        this.emit('changed');
      }
      return;
    }
    this.#ringing.set(id, now);
    const next = this.#db.updateCall(id, { state: 'ringing', reason: null, attempts: call.attempts + 1, nextTry: null })!;
    this.emit('ring', next);
    this.emit('changed');
  }

  #later(id: number, now: number, how: 'declined' | 'missed'): void {
    const call = this.#db.call(id);
    if (!call) return;
    this.#ringing.delete(id);
    this.emit('stop', id);
    const plan = RETRY[call.urgency];
    if (call.attempts >= plan.attempts) {
      const done = this.#db.updateCall(id, { state: 'missed', nextTry: null, reason: how === 'declined' ? 'abgelehnt' : 'nicht angenommen' })!;
      this.emit('gaveUp', done);
    } else {
      this.#db.updateCall(id, { state: 'waiting', nextTry: now + plan.everyMs, reason: how === 'declined' ? 'abgelehnt' : 'nicht angenommen' });
    }
    this.emit('changed');
  }

  accept(id: number): Call {
    const call = this.#db.call(id);
    if (!call || call.state === 'answered') throw new Error('Diesen Anruf gibt es nicht mehr');
    this.#ringing.delete(id);
    this.emit('stop', id);
    const next = this.#db.updateCall(id, { state: 'accepted', nextTry: null, reason: null })!;
    this.emit('changed');
    return next;
  }

  decline(id: number, now = Date.now()): void {
    const call = this.#db.call(id);
    if (call?.state !== 'ringing') return;
    this.#later(id, now, 'declined');
  }

  reply(id: number, text: string): Call {
    const call = this.#db.call(id);
    if (!call) throw new Error('Diesen Anruf gibt es nicht');
    this.#ringing.delete(id);
    this.emit('stop', id);
    const next = this.#db.updateCall(id, { state: 'answered', reply: text.slice(0, 4000), nextTry: null })!;
    this.emit('changed');
    return next;
  }

  /** Vom Zeitgeber aufgerufen. */
  tick(now = Date.now()): void {
    for (const call of this.#db.openCalls().reverse()) {
      if (call.state === 'ringing') {
        const since = this.#ringing.get(call.id) ?? 0;
        if (now - since >= RING_MS) this.#later(call.id, now, 'missed');
      } else if (call.state === 'held' || (call.state === 'waiting' && (call.nextTry ?? 0) <= now)) {
        // immer nur ein Anruf auf einmal
        if (this.#ringing.size === 0) this.#tryRing(call.id, now);
      }
    }
  }
}
