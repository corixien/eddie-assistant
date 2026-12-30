import { DatabaseSync } from 'node:sqlite';
import type { Call, ChatMessage, Item, ItemLevel, Reminder } from '../../shared/protocol.ts';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, kind TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text); END;

CREATE TABLE IF NOT EXISTS items(
  id INTEGER PRIMARY KEY, source TEXT NOT NULL, key TEXT NOT NULL, ts INTEGER NOT NULL,
  title TEXT NOT NULL, body TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'list', summary TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0, triaged INTEGER NOT NULL DEFAULT 0, UNIQUE(source, key));
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(title, body, content='items', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS items_ai AFTER INSERT ON items BEGIN INSERT INTO items_fts(rowid, title, body) VALUES (new.id, new.title, new.body); END;

CREATE TABLE IF NOT EXISTS reminders(
  id INTEGER PRIMARY KEY, created INTEGER NOT NULL, due INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
  urgency TEXT NOT NULL DEFAULT 'normal', repeat TEXT, done INTEGER NOT NULL DEFAULT 0);

CREATE TABLE IF NOT EXISTS calls(
  id INTEGER PRIMARY KEY, created INTEGER NOT NULL, text TEXT NOT NULL, urgency TEXT NOT NULL,
  state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_try INTEGER, reply TEXT, reason TEXT);

CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pair_codes(code_hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

/** Aus freiem Text eine sichere FTS5-Anfrage machen: jedes Wort als Präfix, keine Operatoren. */
export function ftsQuery(input: string): string {
  const words = input.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.slice(0, 12).map((w) => `"${w}"*`).join(' ');
}

const toItem = (row: any): Item => ({
  id: row.id,
  source: row.source,
  ts: row.ts,
  title: row.title,
  body: row.body,
  level: row.level,
  summary: row.summary,
  done: !!row.done,
});

const toReminder = (row: any): Reminder => ({
  id: row.id,
  due: row.due,
  kind: row.kind,
  text: row.text,
  urgency: row.urgency,
  repeat: row.repeat ?? null,
});

const toCall = (row: any): Call & { nextTry: number | null } => ({
  id: row.id,
  created: row.created,
  text: row.text,
  urgency: row.urgency,
  state: row.state,
  attempts: row.attempts,
  reason: row.reason ?? null,
  reply: row.reply ?? null,
  nextTry: row.next_try ?? null,
});

export class Db {
  readonly sql: DatabaseSync;

  constructor(file: string) {
    this.sql = new DatabaseSync(file);
    this.sql.exec(SCHEMA);
  }

  close(): void {
    this.sql.close();
  }

  #all(query: string, ...params: any[]): any[] {
    return this.sql.prepare(query).all(...params) as any[];
  }
  #get(query: string, ...params: any[]): any {
    return this.sql.prepare(query).get(...params);
  }
  #run(query: string, ...params: any[]) {
    return this.sql.prepare(query).run(...params);
  }

  /* Nachrichten */
  addMessage(role: ChatMessage['role'], text: string, kind: string | null = null, ts = Date.now()): ChatMessage {
    const r = this.#run('INSERT INTO messages(ts, role, text, kind) VALUES (?, ?, ?, ?)', ts, role, text, kind);
    return { id: Number(r.lastInsertRowid), ts, role, text, kind };
  }
  history(limit = 50, before: number | null = null): ChatMessage[] {
    const rows = before
      ? this.#all('SELECT * FROM messages WHERE id < ? ORDER BY id DESC LIMIT ?', before, limit)
      : this.#all('SELECT * FROM messages ORDER BY id DESC LIMIT ?', limit);
    return rows.reverse().map((r) => ({ id: r.id, ts: r.ts, role: r.role, text: r.text, kind: r.kind }));
  }
  messagesSince(ts: number): ChatMessage[] {
    return this.#all('SELECT * FROM messages WHERE ts >= ? ORDER BY id', ts).map((r) => ({ id: r.id, ts: r.ts, role: r.role, text: r.text, kind: r.kind }));
  }

  /** Volltextsuche über Chat und alles, was die Wächter je gesehen haben. */
  searchArchive(input: string, limit = 20): { type: 'message' | 'item'; ts: number; title: string; text: string }[] {
    const q = ftsQuery(input);
    if (!q) return [];
    const messages = this.#all(
      `SELECT m.ts, m.role, snippet(messages_fts, 0, '', '', ' … ', 24) AS text FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid WHERE messages_fts MATCH ? ORDER BY rank LIMIT ?`,
      q,
      limit,
    ).map((r) => ({ type: 'message' as const, ts: r.ts, title: r.role, text: r.text }));
    const items = this.#all(
      `SELECT i.ts, i.source, i.title, snippet(items_fts, 1, '', '', ' … ', 24) AS text FROM items_fts JOIN items i ON i.id = items_fts.rowid WHERE items_fts MATCH ? ORDER BY rank LIMIT ?`,
      q,
      limit,
    ).map((r) => ({ type: 'item' as const, ts: r.ts, title: `${r.source}: ${r.title}`, text: r.text }));
    return [...messages, ...items].sort((a, b) => b.ts - a.ts).slice(0, limit);
  }

  /* Funde der Wächter */
  /** Legt einen Fund an; null, wenn er schon bekannt ist. */
  addItem(source: string, key: string, title: string, body: string, ts = Date.now()): Item | null {
    const r = this.#run('INSERT OR IGNORE INTO items(source, key, ts, title, body) VALUES (?, ?, ?, ?, ?)', source, key, ts, title, body);
    return r.changes ? this.item(Number(r.lastInsertRowid)) : null;
  }
  item(id: number): Item | null {
    const row = this.#get('SELECT * FROM items WHERE id = ?', id);
    return row ? toItem(row) : null;
  }
  countItems(source: string): number {
    return this.#get('SELECT COUNT(*) AS n FROM items WHERE source = ?', source).n;
  }
  setTriage(id: number, level: ItemLevel, summary: string): void {
    this.#run('UPDATE items SET level = ?, summary = ?, triaged = 1 WHERE id = ?', level, summary, id);
  }
  untriaged(limit = 40): Item[] {
    return this.#all('SELECT * FROM items WHERE triaged = 0 ORDER BY id LIMIT ?', limit).map(toItem);
  }
  /** Was eine Quelle eingesammelt hat und noch in keiner Zusammenfassung stand. */
  pendingItems(source: string, limit = 60): Item[] {
    return this.#all('SELECT * FROM items WHERE source = ? AND triaged = 0 ORDER BY id DESC LIMIT ?', source, limit).reverse().map(toItem);
  }
  openItems(limit = 50): Item[] {
    return this.#all(`SELECT * FROM items WHERE done = 0 AND triaged = 1 AND level != 'none' ORDER BY CASE level WHEN 'call' THEN 0 WHEN 'hint' THEN 1 ELSE 2 END, ts DESC LIMIT ?`, limit).map(toItem);
  }
  finishItem(id: number): boolean {
    return this.#run('UPDATE items SET done = 1 WHERE id = ?', id).changes > 0;
  }

  /* Erinnerungen */
  addReminder(r: Omit<Reminder, 'id'>): Reminder {
    const res = this.#run('INSERT INTO reminders(created, due, kind, text, urgency, repeat) VALUES (?, ?, ?, ?, ?, ?)', Date.now(), r.due, r.kind, r.text, r.urgency, r.repeat);
    return { id: Number(res.lastInsertRowid), ...r };
  }
  reminders(): Reminder[] {
    return this.#all('SELECT * FROM reminders WHERE done = 0 ORDER BY due').map(toReminder);
  }
  dueReminders(now: number): Reminder[] {
    return this.#all('SELECT * FROM reminders WHERE done = 0 AND due <= ? ORDER BY due', now).map(toReminder);
  }
  completeReminder(r: Reminder, now: number): void {
    if (!r.repeat) {
      this.#run('UPDATE reminders SET done = 1 WHERE id = ?', r.id);
      return;
    }
    // Sommerzeit: über den Kalender weiterzählen, nicht über Millisekunden
    const next = new Date(r.due);
    do {
      next.setDate(next.getDate() + (r.repeat === 'daily' ? 1 : 7));
    } while (next.getTime() <= now);
    this.#run('UPDATE reminders SET due = ? WHERE id = ?', next.getTime(), r.id);
  }
  cancelReminder(id: number): boolean {
    return this.#run('UPDATE reminders SET done = 1 WHERE id = ? AND done = 0', id).changes > 0;
  }

  /* Anrufe */
  addCall(text: string, urgency: Call['urgency'], state: Call['state'], reason: string | null = null) {
    const r = this.#run('INSERT INTO calls(created, text, urgency, state, reason) VALUES (?, ?, ?, ?, ?)', Date.now(), text, urgency, state, reason);
    return this.call(Number(r.lastInsertRowid))!;
  }
  call(id: number) {
    const row = this.#get('SELECT * FROM calls WHERE id = ?', id);
    return row ? toCall(row) : null;
  }
  openCalls() {
    return this.#all(`SELECT * FROM calls WHERE state IN ('held','ringing','waiting','accepted','missed') ORDER BY id DESC LIMIT 30`).map(toCall);
  }
  updateCall(id: number, patch: { state?: Call['state']; attempts?: number; nextTry?: number | null; reply?: string; reason?: string | null }) {
    const columns: Record<string, string> = { state: 'state', attempts: 'attempts', nextTry: 'next_try', reply: 'reply', reason: 'reason' };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      this.#run(`UPDATE calls SET ${columns[key]} = ? WHERE id = ?`, value, id);
    }
    return this.call(id);
  }

  /* Geräte und Koppeln */
  addDevice(id: string, name: string, kind: string, tokenHash: string): void {
    const now = Date.now();
    this.#run('INSERT INTO devices(id, name, kind, token_hash, created, last_seen) VALUES (?, ?, ?, ?, ?, ?)', id, name, kind, tokenHash, now, now);
  }
  deviceByTokenHash(tokenHash: string): { id: string; name: string; kind: 'pc' | 'phone' } | null {
    return (this.#get('SELECT id, name, kind FROM devices WHERE token_hash = ?', tokenHash) as any) ?? null;
  }
  devices(): { id: string; name: string; kind: 'pc' | 'phone'; lastSeen: number }[] {
    return this.#all('SELECT id, name, kind, last_seen AS lastSeen FROM devices ORDER BY created');
  }
  touchDevice(id: string): void {
    this.#run('UPDATE devices SET last_seen = ? WHERE id = ?', Date.now(), id);
  }
  removeDevice(id: string): boolean {
    return this.#run('DELETE FROM devices WHERE id = ?', id).changes > 0;
  }
  addPairCode(codeHash: string, expires: number): void {
    this.#run('DELETE FROM pair_codes WHERE expires < ?', Date.now());
    this.#run('INSERT INTO pair_codes(code_hash, expires) VALUES (?, ?)', codeHash, expires);
  }
  /** Ein Code gilt genau einmal. */
  takePairCode(codeHash: string): boolean {
    return this.#run('DELETE FROM pair_codes WHERE code_hash = ? AND expires >= ?', codeHash, Date.now()).changes > 0;
  }

  /* Protokoll und Merker */
  addLog(kind: string, text: string): void {
    this.#run('INSERT INTO log(ts, kind, text) VALUES (?, ?, ?)', Date.now(), kind, text.slice(0, 2000));
  }
  logs(limit = 100): { id: number; ts: number; kind: string; text: string }[] {
    return this.#all('SELECT * FROM log ORDER BY id DESC LIMIT ?', limit);
  }
  get(key: string): string | null {
    return this.#get('SELECT v FROM kv WHERE k = ?', key)?.v ?? null;
  }
  set(key: string, value: string | null): void {
    if (value === null) this.#run('DELETE FROM kv WHERE k = ?', key);
    else this.#run('INSERT INTO kv(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', key, value);
  }

  /** Aufräumen: alte Protokollzeilen weg, Nachrichten und Funde bleiben für immer. */
  prune(logDays = 90): void {
    this.#run('DELETE FROM log WHERE ts < ?', Date.now() - logDays * 86_400_000);
  }

  snapshot(target: string): void {
    this.#run('VACUUM INTO ?', target);
  }
}
