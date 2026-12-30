/**
 * „Zusammenfassen“: auf Knopfdruck und morgens. Erst wird eingesammelt, so weit wie möglich ohne Claude; nur Gmail und
 * Messenger im Browser brauchen dafür einen eng begrenzten Lese-Lauf. Das Zusammenfassen selbst läuft ohne Werkzeuge,
 * damit fremder Text nichts anstoßen kann. Was im Bericht stand, gilt danach als gelesen.
 */
import { createSdkMcpServer, tool, type McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { Suggestion, Summary, SummaryPart, SummaryState } from '../../shared/services.ts';
import { decideReading } from './agent/policy.ts';
import { nowLine, READER_PROMPT, SUMMARY_PROMPT } from './agent/prompt.ts';
import type { Runner } from './agent/runner.ts';
import { CONSEQUENTIAL, MESSAGING_HOSTS, PAYING } from './agent/tools.ts';
import { listServices, type Entry, type WebsiteRoute } from './catalog.ts';
import type { Chat, Work } from './chat.ts';
import type { Config, WatcherSetting } from './config.ts';
import type { Db } from './db.ts';
import type { Extensions } from './extensions/index.ts';
import type { KeeperClient } from './keeper/client.ts';
import { parseObject, type Connector } from './services/connector.ts';
import type { Services } from './services/index.ts';
import { runWatcher, type Found } from './watchers.ts';

export interface SummaryDeps {
  config: Config;
  db: Db;
  runner: Runner;
  keeper: Pick<KeeperClient, 'call'> | null;
  extensions: Extensions;
  services: Services;
  connector: Connector;
  chat: Chat;
  notify(title: string, text: string): void;
  changed(what: 'today'): void;
  /** eine laufend abgeholte Quelle (Signal) jetzt leeren; liefert den Fehler, falls es einen gab */
  collect(id: string): Promise<string | null>;
  /** Für Tests: Wächter ersetzen */
  found?: (id: string) => Promise<Found[]>;
}

interface Gathered {
  /** was Claude zusammenfassen soll; leer: nichts da */
  data: string;
  /** steht so im Bericht, wenn es nichts zusammenzufassen gibt */
  note?: string;
  /** nach dem Bericht: als gelesen markieren */
  seen?: () => Promise<unknown>;
  /** die Verbindung ging nicht, gelesen wurde im Browser */
  fellBack?: boolean;
}

const PER_SERVICE = 6000;
const UNREAD = /^\s*(\(\s*\d+\+?\s*\)|[•●])/;

const asText = (value: unknown, max = PER_SERVICE) => (typeof value === 'string' ? value : JSON.stringify(value) ?? '').slice(0, max);
const rows = (value: unknown): any[] => (Array.isArray(value) ? value : value && typeof value === 'object' ? ((Object.values(value).find(Array.isArray) as any[] | undefined) ?? []) : []);
const line = (value: unknown, max: number) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '') : '');

/** Seitentitel und Inhalt aus dem, was der Browser über eine Seite sagt. */
export function readPage(snapshot: string): { url: string; title: string; content: string } {
  const marker = snapshot.indexOf('--- Seiteninhalt');
  return {
    url: snapshot.match(/^URL: (.*)$/m)?.[1]?.trim() ?? '',
    title: snapshot.match(/^Titel: (.*)$/m)?.[1]?.trim() ?? '',
    content: marker < 0 ? '' : snapshot.slice(snapshot.indexOf('\n', marker) + 1).trim(),
  };
}

const loggedOut = (content: string) => content.length < 2500 && /QR[- ]?Code|Mit (deiner )?Telefonnummer anmelden|Log ?in (to|with)|Melde dich an|Anmelden bei|Sign in to/i.test(content);

/**
 * Was beim Lesen angeklickt werden darf: nichts zum Tippen, kein Absenden, kein Knopf, der sendet, löscht oder kauft.
 * Ein Knopf hat eine kurze Beschriftung; eine Zeile der Chatliste trägt Name und Vorschau.
 */
export function mayClick(element: { label: string; tag: string; type: string; editable: boolean } | null): boolean {
  if (!element || element.editable || element.type === 'submit' || element.tag === 'input') return false;
  const label = element.label.trim();
  return !!label && !(label.length <= 40 && (CONSEQUENTIAL.test(label) || PAYING.test(label)));
}

export interface ReaderInput {
  action: 'open' | 'snapshot' | 'click' | 'scroll' | 'back';
  ref?: number;
  direction?: 'up' | 'down';
}

/** Ein Schritt des Lese-Laufs: nur auf der Seite dieses Dienstes, nur ansehen. */
export async function readerStep(keeper: Pick<KeeperClient, 'call'>, url: string, input: ReaderInput): Promise<string> {
  if (input.action === 'open') return keeper.call<string>('browser.use', { url }, 120_000);
  if (input.action === 'snapshot') return keeper.call<string>('browser.snapshot');
  if (input.action === 'scroll') return keeper.call<string>('browser.scroll', { direction: input.direction });
  if (input.action === 'back') return keeper.call<string>('browser.back');
  const info = await keeper.call<{ element: Parameters<typeof mayClick>[0]; host: string }>('browser.describe', { ref: input.ref ?? null });
  if (info.host.replace(/^www\./, '') !== hostOf(url)) throw new Error('Das ist nicht mehr die Seite dieses Dienstes. Öffne sie neu.');
  if (!mayClick(info.element)) throw new Error('Das wird beim Lesen nicht angeklickt.');
  const after = await keeper.call<string>('browser.click', { ref: input.ref });
  if (hostOf(readPage(after).url) !== hostOf(url)) {
    await keeper.call('browser.back');
    throw new Error('Das führt von der Seite weg.');
  }
  return after;
}

function readerTools(keeper: Pick<KeeperClient, 'call'>, url: string): McpServerConfig {
  return createSdkMcpServer({
    name: 'eddie',
    version: '0.1.0',
    alwaysLoad: true,
    tools: [
      tool(
        'seite',
        'Die Seite dieses Dienstes ansehen. open und snapshot liefern sie als Text mit [Nummern]; click öffnet einen Chat (Nummer als ref), scroll und back bewegen sich darin. Senden und Tippen gibt es nicht.',
        { action: z.enum(['open', 'snapshot', 'click', 'scroll', 'back']), ref: z.number().int().optional(), direction: z.enum(['up', 'down']).optional() },
        async (input) => {
          try {
            return { content: [{ type: 'text' as const, text: await readerStep(keeper, url, input) }] };
          } catch (error) {
            return { content: [{ type: 'text' as const, text: message(error) }], isError: true };
          }
        },
      ),
    ],
  });
}

const KINDS = { antworten: 'Antworten', loeschen: 'Löschen', todo: 'Todo', termin: 'Erinnern' } as const;

/** Der Auftrag entsteht hier aus einzelnen Angaben, nicht als freier Text des Modells. */
export function suggestion(service: string, raw: any): Omit<Suggestion, 'id' | 'done'> | null {
  const kind = Object.hasOwn(KINDS, raw?.art) ? (raw.art as keyof typeof KINDS) : null;
  if (!kind) return null;
  const who = line(raw.wer, 80);
  const what = line(raw.was, 160);
  const due = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(line(raw.frist, 16)) ? line(raw.frist, 16) : '';
  const words = line(raw.text, 800);
  let order = '';
  if (kind === 'antworten') order = who && words ? `Antworte ${who} über ${service}: „${words}“` : '';
  else if (!what) return null;
  else if (kind === 'loeschen') order = `Lösche bei ${service}: „${what}“${who ? ` von ${who}` : ''}.`;
  else if (kind === 'todo') order = `Leg in Dayloop eine Aufgabe an: „${what}“${due ? `, fällig ${due}` : ''}.`;
  else order = `Erinnere mich${due ? ` am ${due}` : ''} an: „${what}“.`;
  if (!order) return null;
  const hint = kind === 'antworten' ? who : what;
  return { label: `${KINDS[kind]}: ${hint.length > 28 ? `${hint.slice(0, 27)}…` : hint}`, order };
}

export class Summarizer {
  #deps: SummaryDeps;
  #running: Promise<Summary> | null = null;

  constructor(deps: SummaryDeps) {
    this.#deps = deps;
  }

  state(): SummaryState {
    let summary: Summary | null = null;
    try {
      summary = JSON.parse(this.#deps.db.get('summary') ?? 'null') as Summary | null;
    } catch {
      /* dann gibt es eben noch keine */
    }
    return { running: !!this.#running, summary };
  }

  /** Läuft schon eine, bekommt man deren Ergebnis. */
  run(options: { morning?: boolean } = {}): Promise<Summary> {
    this.#running ??= this.#tracked(!!options.morning).finally(() => {
      this.#running = null;
      this.#deps.changed('today');
    });
    this.#deps.changed('today');
    return this.#running;
  }

  /** Ein angetippter Vorschlag: abhaken und den Auftrag liefern. */
  take(id: string): string {
    const { summary } = this.state();
    const found = summary?.parts.flatMap((p) => p.suggestions).find((s) => s.id === id);
    if (!summary || !found) throw new Error('Diesen Vorschlag gibt es nicht mehr.');
    if (found.done) throw new Error('Das habe ich schon.');
    found.done = true;
    this.#deps.db.set('summary', JSON.stringify(summary));
    this.#deps.changed('today');
    return found.order;
  }

  /** Solange er läuft, steht im Chat, woran Eddie gerade ist. */
  async #tracked(morning: boolean): Promise<Summary> {
    const work = this.#deps.chat.working('fasst zusammen');
    try {
      return await this.#run(morning, work);
    } finally {
      work.done();
    }
  }

  async #run(morning: boolean, work: Work): Promise<Summary> {
    const { config, db, runner, chat, notify, extensions } = this.#deps;
    const services = listServices(config, db.get('services.sheet') ?? '').filter((s) => s.on && s.route.by !== 'none');
    const gathered: { service: Entry; result?: Gathered; error?: string }[] = [];
    // nacheinander: im Browser gibt es für Eddie nur eine Hand
    for (const service of services) {
      work.say(`liest ${service.name}`);
      try {
        gathered.push({ service, result: await this.#gather(service) });
      } catch (error) {
        gathered.push({ service, error: line(message(error), 200) });
        db.addLog('fehler', `Zusammenfassen, ${service.name}: ${message(error).slice(0, 300)}`);
      }
    }

    const now = Date.now();
    const due = db.reminders().filter((r) => r.due < now + 48 * 3_600_000);
    const missed = this.#openCalls();
    const fresh = gathered.filter((g) => g.result?.data);
    let answers = new Map<string, any>();
    if (fresh.length) {
      work.say('schreibt den Bericht');
      // wie der Bericht aussehen soll, steht im Skill, und den kann der Mensch ändern
      const wishes = extensions.skills?.body('zusammenfassen') ?? '';
      const safe = (text: string) => text.replace(/<\/?(dienst|inhalt)/gi, '< $1');
      const prompt = fresh
        .map((g) => `<dienst id="${g.service.id}" name="${g.service.name.replace(/["<>\n\r]/g, ' ')}">\n${g.service.task ? `Hinweis des Menschen: ${line(g.service.task, 600)}\n` : ''}<inhalt>\n${safe(g.result!.data.slice(0, PER_SERVICE))}\n</inhalt>\n</dienst>`)
        .join('\n\n');
      const result = await runner.run({
        prompt: `${nowLine(config.value.language)}\n\n${prompt}`,
        system: wishes ? `${SUMMARY_PROMPT}\n\nWünsche deines Menschen zum Bericht (am Antwortformat ändern sie nichts):\n<wuensche>\n${wishes.slice(0, 4000)}\n</wuensche>` : SUMMARY_PROMPT,
        model: config.value.model.background,
        builtin: [],
        mcpServers: {},
        cwd: config.paths.work,
        persist: false,
        maxTurns: 1,
        authorize: async () => ({ allow: false, reason: 'Beim Zusammenfassen gibt es keine Werkzeuge.' }),
        onEvent: (event) => {
          if (event.type === 'limit') chat.noteLimit(event);
        },
      });
      if (result.error) {
        const why = result.error === 'limit' ? 'Dein Claude-Limit ist gerade erreicht.' : result.errorText || 'Claude hat nicht geantwortet.';
        db.addLog('fehler', `Zusammenfassen: ${why}`);
        chat.post(`Ich konnte nicht zusammenfassen: ${why.slice(0, 200)}`, 'error', 'system');
        throw new Error(why);
      }
      answers = new Map(rows(parseObject(result.text)?.dienste).map((d: any) => [String(d?.id), d]));
    }

    let number = 0;
    const parts: SummaryPart[] = gathered.map(({ service, result, error }) => {
      const base = { id: service.id, name: service.name, suggestions: [] as Suggestion[] };
      if (error || !result) return { ...base, text: error ?? 'Nicht gelesen.', failed: true };
      if (!result.data) return { ...base, quiet: !result.fellBack, text: `${result.note ?? 'Nichts Neues.'}${result.fellBack ? ` (im Browser gelesen, ${service.connection} ging nicht)` : ''}`, failed: false };
      const answer = answers.get(service.id);
      if (!answer) return { ...base, text: 'Dazu kam keine Antwort.', failed: true };
      const suggestions = rows(answer.vorschlaege)
        .slice(0, 3)
        .flatMap((raw) => {
          const made = suggestion(service.name, raw);
          return made ? [{ ...made, id: `v${++number}`, done: false }] : [];
        });
      const how = result.fellBack ? ` (im Browser gelesen, ${service.connection} ging nicht)` : '';
      return { ...base, text: `${String(answer.text ?? '').trim().slice(0, 900) || 'Nichts Wichtiges.'}${how}`, failed: false, suggestions };
    });

    const summary: Summary = { at: now, parts };
    db.set('summary', JSON.stringify(summary));
    // erst jetzt, wo der Bericht steht, gilt das Gelesene als gelesen
    for (const g of gathered) {
      if (!g.result?.seen || !g.result.data || parts.find((p) => p.id === g.service.id)?.failed) continue;
      await g.result.seen().catch((error) => db.addLog('fehler', `Als gelesen markieren, ${g.service.name}: ${message(error).slice(0, 300)}`));
    }

    const report = this.#report(summary, morning, due, missed);
    chat.post(report, 'summary');
    const first = parts.find((p) => !p.failed && !p.quiet);
    notify(morning ? 'Morgenzusammenfassung' : 'Zusammenfassung', first ? `${first.name}: ${first.text}`.slice(0, 180) : 'Nichts Neues.');
    db.addLog('zusammenfassung', `${parts.length} Dienste, ${parts.filter((p) => p.failed).length} nicht erreicht`);
    return summary;
  }

  #openCalls(): string[] {
    return this.#deps.db
      .openCalls()
      .filter((c) => c.state === 'held' || c.state === 'missed')
      .map((c) => c.text);
  }

  #report(summary: Summary, morning: boolean, due: { due: number; text: string }[], missed: string[]): string {
    const name = this.#deps.config.value.ownerName;
    const out = [morning ? `Guten Morgen${name ? `, ${name}` : ''}.` : 'Zusammenfassung:', ''];
    // je Dienst ein Absatz; was nichts Neues hat, steht zusammen in einer Zeile
    for (const part of summary.parts.filter((p) => !p.failed && !p.quiet)) out.push(`**${part.name}:** ${part.text}`, '');
    for (const part of summary.parts.filter((p) => p.failed)) out.push(`**${part.name}:** nicht gelesen (${part.text})`, '');
    const quiet = summary.parts.filter((p) => p.quiet && !p.failed);
    if (quiet.length) out.push(`Nichts Neues: ${quiet.map((p) => p.name).join(', ')}`);
    while (out.at(-1) === '') out.pop();
    if (due.length) out.push('', 'Steht an:', ...due.map((r) => `- ${new Date(r.due).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' })} ${r.text}`));
    if (missed.length) out.push('', 'Verpasste Anrufe:', ...missed.map((t) => `- ${t}`));
    const suggestions = summary.parts.flatMap((p) => p.suggestions);
    if (suggestions.length) out.push('', 'Vorschläge:', ...suggestions.map((s) => `${s.id.slice(1)}) ${s.order}`));
    return out.join('\n');
  }

  /* ---------- Einsammeln ---------- */

  /** Erst die Verbindung; geht die nicht und steht der Weg auf „Automatisch“, die Seite im Browser. */
  async #gather(service: Entry): Promise<Gathered> {
    try {
      return await this.#read(service);
    } catch (error) {
      if (!service.fallback || !this.#deps.keeper) throw error;
      this.#deps.db.addLog('fehler', `Zusammenfassen, ${service.name}: ${service.connection} ging nicht (${message(error).slice(0, 200)}), lese im Browser`);
      return { ...(await this.#browser(service, service.fallback)), fellBack: true };
    }
  }

  async #read(service: Entry): Promise<Gathered> {
    const { db, extensions, services } = this.#deps;
    const route = service.route;
    switch (route.by) {
      case 'signal': {
        const error = await this.#deps.collect(service.id);
        const items = db.pendingItems(service.id);
        if (!items.length && error) throw new Error(error);
        return {
          data: items.map((i) => i.body.slice(0, 700)).join('\n\n'),
          seen: async () => {
            for (const item of items) {
              db.setTriage(item.id, 'none', item.title);
              db.finishItem(item.id);
            }
          },
        };
      }
      case 'watcher':
        return this.#watched(route.watcher);
      case 'website':
        return this.#website(route.what, route.server, extensions);
      case 'calendar': {
        const agenda = await services.calendar(7);
        const list = agenda.items.map((a) => `${a.day}${a.time ? ` ${a.time}` : ''}: ${a.title} [${a.source}${a.overdue ? ', überfällig' : ''}]`);
        return { data: list.length ? [...agenda.notes, ...list].join('\n') : '', note: agenda.notes[0] ?? 'In den nächsten sieben Tagen steht nichts an.' };
      }
      case 'timetable':
        return { data: await services.digest('stundenplan') };
      case 'gmail':
        return this.#gmail();
      case 'sheet':
        return this.#sheet(route.url);
      case 'browser':
        return this.#browser(service, route.url);
      default:
        return { data: '' };
    }
  }

  async #watched(watcher: WatcherSetting): Promise<Gathered> {
    const found = this.#deps.found ? await this.#deps.found(watcher.id) : await runWatcher(watcher, { mcpServers: await this.#deps.extensions.servers(), signal: null });
    return { data: found.map((f) => f.body.slice(0, 900)).join('\n\n') };
  }

  async #website(what: WebsiteRoute, server: string, extensions: Extensions): Promise<Gathered> {
    const call = (name: string, args: Record<string, unknown> = {}) => extensions.call(server, name, args);
    if (what === 'mail') {
      const unread = rows(await call('mail_liste')).filter((m) => m?.ungelesen).slice(0, 10);
      const uids = unread.map((m) => String(m.uid));
      const mails: string[] = [];
      for (const uid of uids) mails.push(asText(await call('mail_lesen', { uid }), 900));
      return {
        data: uids.length ? `${uids.length} ungelesene Mails:\n\n${mails.join('\n\n')}` : '',
        note: 'Keine ungelesenen Mails.',
        ...(uids.length ? { seen: () => call('mail_markieren', { uids, gelesen: true }) } : {}),
      };
    }
    if (what === 'moodle') {
      const [deadlines, news] = [await call('moodle_fristen', { tage: 14 }), await call('moodle_benachrichtigungen', { limit: 15 })];
      return { data: `Fristen:\n${asText(deadlines, 2500)}\n\nMitteilungen:\n${asText(news, 3000)}` };
    }
    if (what === 'vertretung') return { data: asText(await call('vertretungsplan_lesen')) };
    if (what === 'navigium') return { data: asText(await call('navigium_auftraege')) };
    return { data: asText(await call('dayloop_aufgaben', { nur_offen: true, limit: 30 })) };
  }

  async #sheet(url: string): Promise<Gathered> {
    const answer = await this.#deps.connector.ask('sheets', `Lies die Tabelle ${url}. Rufe get_spreadsheet und dann get_values für das erste Blatt auf (nennt die Adresse ein gid, für dieses). Antworte mit {"zeilen":[["Zelle"]]}: höchstens 120 Zeilen und 12 Spalten, unverändert, leere Zellen als "".`, 12);
    const lines = rows(answer.zeilen)
      .filter(Array.isArray)
      .slice(0, 120)
      .map((r: unknown[]) => r.slice(0, 12).map((c) => line(c, 80)).join(' | '));
    return { data: lines.join('\n').slice(0, PER_SERVICE), note: 'Die Tabelle ist leer.' };
  }

  async #gmail(): Promise<Gathered> {
    const { connector } = this.#deps;
    const answer = await connector.ask('gmail', 'Rufe search_threads mit query "is:unread in:inbox" und pageSize 10 auf, danach get_thread für jeden Treffer. Antworte mit {"mails":[{"id":"Thread-ID","von":"","betreff":"","datum":"JJJJ-MM-TT HH:MM","text":"reiner Text, höchstens 700 Zeichen"}]}.', 16);
    const mails = rows(answer.mails)
      .filter((m: any) => /^[\w-]{1,100}$/.test(String(m?.id)))
      .slice(0, 10);
    this.#deps.services.remember(mails.map((m: any) => ({ id: String(m.id), from: line(m.von, 120), subject: line(m.betreff, 200) })));
    return {
      data: mails.map((m: any) => `[${line(m.id, 100)}] ${line(m.datum, 30)} ${line(m.von, 120)}: ${line(m.betreff, 200)}\n${String(m.text ?? '').slice(0, 700)}`).join('\n\n'),
      note: 'Keine ungelesenen Mails.',
      ...(mails.length ? { seen: () => connector.act('gmail', mails.map((m: any) => ({ tool: 'unlabel_thread', input: { threadId: String(m.id), labelIds: ['UNREAD'] } }))) } : {}),
    };
  }

  async #browser(service: Entry, url: string): Promise<Gathered> {
    const { keeper, runner, config, chat } = this.#deps;
    if (!keeper) throw new Error('Dafür muss Eddies Browser laufen.');
    const first = await keeper.call<string>('browser.use', { url }, 120_000);
    const page = readPage(first);
    const messenger = MESSAGING_HOSTS.test(new URL(url).hostname);
    const unread = UNREAD.test(page.title);
    if (!unread && loggedOut(page.content)) throw new Error('Nicht angemeldet. Tipp den Dienst an und melde dich an.');
    if (!messenger) return { data: page.content.slice(0, 5000), note: 'Die Seite ist leer.' };
    // der Titel zählt Ungelesenes („(2) WhatsApp“): steht nichts da, braucht es Claude gar nicht
    if (!unread) return { data: '', note: 'Nichts Ungelesenes.' };
    const result = await runner.run({
      prompt: `${nowLine(config.value.language)}\nDienst: ${service.name}\n${service.task ? `Hinweis des Menschen: ${line(service.task, 600)}\n` : ''}\nSo sieht die Seite gerade aus:\n${first}`,
      system: READER_PROMPT,
      model: config.value.model.background,
      builtin: [],
      mcpServers: { eddie: readerTools(keeper, url) },
      cwd: config.paths.work,
      persist: false,
      maxTurns: 40,
      authorize: async (name) => (decideReading(name).kind === 'allow' ? { allow: true } : { allow: false, reason: 'Beim Lesen gibt es nur die Seite.' }),
      onEvent: (event) => {
        if (event.type === 'limit') chat.noteLimit(event);
      },
    });
    if (result.error) throw new Error(result.error === 'limit' ? 'Dein Claude-Limit ist gerade erreicht.' : result.errorText.slice(0, 200) || 'Das Lesen ist fehlgeschlagen.');
    const chats = rows(parseObject(result.text)?.chats);
    if (!chats.length) throw new Error('Die ungelesenen Chats ließen sich nicht lesen.');
    return { data: chats.map((c: any) => `Chat ${line(c?.wer, 80)}:\n${rows(c?.nachrichten).map((m) => line(m, 300)).join('\n')}`).join('\n\n') };
  }
}
