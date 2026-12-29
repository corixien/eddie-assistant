/** Was der Browser sich merkt: Verlauf, Lesezeichen, offene Tabs und Einstellungen. Ohne Electron, damit prüfbar. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface Visit {
  url: string;
  title: string;
  ts: number;
  count: number;
}
export interface Bookmark {
  url: string;
  title: string;
}
export interface Session {
  tabs: { url: string; title: string }[];
  active: number;
}
export interface WebSettings {
  search: 'google' | 'duckduckgo';
  /** was Eddie vom Browser sieht: nur, was du ihm freigibst, oder alles außer Bank- und Bezahlseiten */
  eddieSees: 'shared' | 'all';
  /** Antworten auf Rückfragen von Seiten (Kamera, Standort, Mitteilungen …), je Adresse */
  permissions: Record<string, Record<string, boolean>>;
}

export const SEARCH = {
  google: 'https://www.google.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
} as const;

/** Was wie eine Adresse aussieht, wird geöffnet, alles andere gesucht. */
export function toUrl(input: string, engine: WebSettings['search'] = 'google'): string {
  const text = String(input ?? '').trim();
  if (!text) return '';
  if (/^(https?|file):\/\//i.test(text) || /^about:blank$/i.test(text)) return text;
  // ein Pfad auf diesem PC, z. B. eine heruntergeladene Datei
  if (/^[a-z]:[\\/]/i.test(text)) return pathToFileURL(text).href;
  if (!/\s/.test(text)) {
    if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?([/?#]|$)/i.test(text)) return `http://${text}`;
    if (/^[^/?#@:]+\.[a-z\u00c0-\u024f]{2,}(:\d+)?([/?#]|$)/i.test(text)) return `https://${text}`;
  }
  return SEARCH[engine] + encodeURIComponent(text);
}

/** Die Adresse, mit der Windows die App als Standardbrowser aufruft. */
export function urlFromArgs(argv: string[]): string | null {
  const found = argv.slice(1).find((a) => /^(https?|file):\/\//i.test(a) || /^[a-z]:[\\/].*\.(x?html?|pdf|svg)$/i.test(a));
  return found ? toUrl(found) : null;
}

/** Vervollständigt beim Tippen aus dem Verlauf, wie in anderen Browsern. */
export function complete(typed: string, visits: Visit[]): string | null {
  const wanted = typed.toLowerCase();
  if (!wanted || /\s/.test(wanted)) return null;
  let best: { text: string; score: number } | null = null;
  for (const visit of visits) {
    const bare = visit.url.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
    for (const candidate of [bare, visit.url]) {
      if (!candidate.toLowerCase().startsWith(wanted)) continue;
      // zuerst nur bis zur Domain ergänzen, erst beim Weitertippen den Pfad
      const slash = candidate.indexOf('/', candidate.startsWith('http') ? candidate.indexOf('//') + 2 : 0);
      const text = slash > 0 && wanted.length <= slash ? candidate.slice(0, slash) : candidate;
      const score = visit.count * 10 + visit.ts / 1e12;
      if (!best || score > best.score) best = { text, score };
    }
  }
  return best && best.text.length > typed.length ? typed + best.text.slice(typed.length) : null;
}

export class JsonFile<T> {
  #path: string;
  #timer: NodeJS.Timeout | undefined;
  value: T;

  constructor(path: string, initial: T) {
    this.#path = path;
    this.value = initial;
    try {
      const read = JSON.parse(readFileSync(path, 'utf8'));
      this.value = Array.isArray(initial) ? (Array.isArray(read) ? (read as T) : initial) : { ...initial, ...read };
    } catch {
      /* noch keine Datei */
    }
  }

  /** Sammelt schnelle Änderungen, damit nicht bei jedem Seitenwechsel geschrieben wird. */
  save(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), 400);
    this.#timer.unref?.();
  }

  flush(): void {
    clearTimeout(this.#timer);
    try {
      mkdirSync(dirname(this.#path), { recursive: true });
      writeFileSync(`${this.#path}.tmp`, JSON.stringify(this.value), { mode: 0o600 });
      renameSync(`${this.#path}.tmp`, this.#path);
    } catch (error) {
      console.error(`Browser-Daten nicht gespeichert: ${(error as Error).message}`);
    }
  }
}

export class WebData {
  history: JsonFile<Visit[]>;
  bookmarks: JsonFile<Bookmark[]>;
  session: JsonFile<Session>;
  settings: JsonFile<WebSettings>;

  constructor(dir: string) {
    this.history = new JsonFile<Visit[]>(join(dir, 'browser-verlauf.json'), []);
    this.bookmarks = new JsonFile<Bookmark[]>(join(dir, 'browser-lesezeichen.json'), []);
    this.session = new JsonFile<Session>(join(dir, 'browser-tabs.json'), { tabs: [], active: 0 });
    this.settings = new JsonFile<WebSettings>(join(dir, 'browser.json'), { search: 'google', eddieSees: 'shared', permissions: {} });
  }

  visit(url: string, title: string, now = Date.now()): void {
    if (!/^https?:\/\//i.test(url)) return;
    const list = this.history.value;
    const at = list.findIndex((v) => v.url === url);
    const old = at >= 0 ? list.splice(at, 1)[0]! : null;
    list.unshift({ url, title: title || old?.title || '', ts: now, count: (old?.count ?? 0) + 1 });
    list.length = Math.min(list.length, 4000);
    this.history.save();
  }

  retitle(url: string, title: string): void {
    const visit = this.history.value.find((v) => v.url === url);
    if (!visit || !title) return;
    visit.title = title;
    this.history.save();
  }

  search(query: string, limit = 100): Visit[] {
    const wanted = query.trim().toLowerCase();
    const list = wanted ? this.history.value.filter((v) => `${v.title} ${v.url}`.toLowerCase().includes(wanted)) : this.history.value;
    return list.slice(0, limit);
  }

  /** Die meistbesuchten Seiten, eine je Adresse, für „Neuer Tab“. */
  top(limit = 8): { url: string; title: string }[] {
    const hosts = new Map<string, { url: string; title: string; count: number }>();
    for (const visit of this.history.value) {
      let origin: string;
      try {
        const url = new URL(visit.url);
        if (/(^|\.)(google|duckduckgo)\.[a-z.]+$/.test(url.hostname) && url.pathname.startsWith('/search')) continue;
        origin = url.origin;
      } catch {
        continue;
      }
      const old = hosts.get(origin);
      if (old) old.count += visit.count;
      else hosts.set(origin, { url: origin, title: new URL(origin).hostname.replace(/^www\./, ''), count: visit.count });
    }
    return [...hosts.values()].sort((a, b) => b.count - a.count).slice(0, limit).map(({ url, title }) => ({ url, title }));
  }

  bookmarked(url: string): boolean {
    return this.bookmarks.value.some((b) => b.url === url);
  }

  toggleBookmark(url: string, title: string): boolean {
    if (!/^(https?|file):\/\//i.test(url)) return false;
    const had = this.bookmarked(url);
    this.bookmarks.value = had ? this.bookmarks.value.filter((b) => b.url !== url) : [...this.bookmarks.value, { url, title: title || url }];
    this.bookmarks.save();
    return !had;
  }

  flush(): void {
    for (const file of [this.history, this.bookmarks, this.session, this.settings]) file.flush();
  }
}
