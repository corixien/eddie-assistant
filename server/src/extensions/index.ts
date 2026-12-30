/**
 * Alles, was man Eddie dazugeben kann: Verbindungen (MCP-Server), Skills und Plugins.
 * Nur Geräte des Menschen rufen das auf; das Modell selbst hat dafür kein Werkzeug.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CatalogEntry, ExtensionKind, Installed, LoginStart, McpInfo, McpProbe, McpState, PluginInfo, PluginPreview } from '../../../shared/extensions.ts';
import type { Config, McpServerSetting } from '../config.ts';
import { fillTemplate, RECOMMENDED, searchRegistry, type McpTemplate } from './catalog.ts';
import { GitHub, parseGitHubUrl, type Fetch } from './github.ts';
import { CLIENT_METADATA_URL, OAuthStore, type OAuthRecord } from './oauth.ts';
import { checkedUrl, fixedHeaders, probe, remoteTransport, transportFor } from './remote.ts';
import { BUILTIN_SKILLS } from './builtin-skills.ts';
import { frontmatter, Skills, slug } from './skills.ts';

const SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SKILLS_REPO = 'anthropics/skills';
const PLUGINS_REPO = 'anthropics/claude-plugins-official';

type HttpServer = Extract<McpServerSetting, { type: 'http' }>;

/** Bei diesen Arten meldet man sich an; mit Schlüssel oder ganz ohne gibt es keine Anmeldeseite. */
const signsIn = (server: McpServerSetting) => server.type === 'http' && server.auth !== 'key' && server.auth !== 'none';

export interface ExtensionsDeps {
  config: Config;
  /** Der Port, unter dem dieser Server gerade läuft (für die Rückkehr nach der Anmeldung) */
  port(): number;
  fetch?: Fetch;
}

interface PluginSource {
  repo: string;
  ref: string;
  path: string;
}

interface PluginPlan {
  preview: PluginPreview;
  skills: { name: string; files: { path: string; data: Buffer | string }[] }[];
  servers: Record<string, McpServerSetting>;
}

export class Extensions {
  readonly skills: Skills;
  #deps: ExtensionsDeps;
  #github: GitHub;
  #status = new Map<string, { state: McpState; detail: string; tools: number }>();
  #templates = new Map<string, McpTemplate>(RECOMMENDED.map((t) => [t.entry.id, t]));
  #refreshing = new Map<string, Promise<string | null>>();
  #marketplace: { at: number; plugins: any[] } | null = null;
  #skillList: { at: number; entries: { name: string; description: string }[] } | null = null;

  constructor(deps: ExtensionsDeps) {
    this.#deps = deps;
    this.#github = new GitHub(deps.fetch);
    this.skills = new Skills(join(deps.config.paths.brain, 'skills'));
    this.skills.adopt(join(deps.config.paths.home, 'skills'));
    this.skills.seed(BUILTIN_SKILLS);
  }

  get #servers(): Record<string, McpServerSetting> {
    return this.#deps.config.value.mcpServers;
  }

  installed(): Installed {
    return { servers: Object.keys(this.#servers).map((name) => this.#info(name)), skills: this.skills.list(), plugins: this.#plugins() };
  }

  #info(name: string): McpInfo {
    const server = this.#servers[name]!;
    const known = this.#status.get(name);
    const record: OAuthRecord = server.type === 'http' ? this.#oauth(name).read() : {};
    // unterwegs zur Anmeldung, oder „jetzt anmelden“ gewählt und noch nicht getan
    const waiting = signsIn(server) && !record.tokens && (!!record.state || (server.type === 'http' && server.auth === 'oauth'));
    return {
      name,
      type: server.type,
      target: server.type === 'http' ? server.url : [server.command, ...server.args].join(' '),
      state: waiting ? 'login' : (known?.state ?? 'unknown'),
      detail: known?.detail ?? '',
      tools: known?.tools ?? 0,
      auth: server.type === 'http' ? (server.auth ?? null) : null,
      signedIn: !!record.tokens,
    };
  }

  /* ---------- Katalog ---------- */

  async catalog(kind: ExtensionKind, query = ''): Promise<CatalogEntry[]> {
    const q = query.trim().toLowerCase();
    const matches = (...texts: string[]) => !q || texts.some((t) => t.toLowerCase().includes(q));
    if (kind === 'mcp') {
      const have = new Set(Object.values(this.#servers).map((s) => (s.type === 'http' ? s.url : [s.command, ...s.args].join(' '))));
      const found = RECOMMENDED.filter((t) => matches(t.entry.title, t.entry.description));
      if (q.length > 1) {
        const more = await searchRegistry(q, this.#deps.fetch);
        for (const t of more) this.#templates.set(t.entry.id, t);
        found.push(...more.filter((t) => !found.some((f) => f.entry.target === t.entry.target)));
      }
      return found.map((t) => ({ ...t.entry, installed: have.has(t.server.type === 'http' ? t.server.url : [t.server.command, ...t.server.args].join(' ')) }));
    }
    if (kind === 'skill') {
      return (await this.#anthropicSkills())
        .filter((s) => matches(s.name, s.description))
        .map((s) => ({ id: s.name, title: s.name, description: s.description, installed: this.skills.has(s.name) }));
    }
    const have = new Set(this.#plugins().map((p) => p.name));
    return (await this.#marketplacePlugins())
      .filter((p) => matches(String(p.name), String(p.description ?? ''), String(p.category ?? '')))
      .slice(0, 60)
      .map((p) => ({ id: String(p.name), title: String(p.name), description: String(p.description ?? '').slice(0, 240), installed: have.has(String(p.name)) }));
  }

  async #anthropicSkills(): Promise<{ name: string; description: string }[]> {
    if (this.#skillList && Date.now() - this.#skillList.at < 3_600_000) return this.#skillList.entries;
    const files = await this.#github.tree(SKILLS_REPO, 'main');
    const names = files.flatMap((f) => f.path.match(/^skills\/([a-z0-9-]+)\/SKILL\.md$/)?.[1] ?? []);
    const entries = await Promise.all(
      names.map(async (name) => ({ name, description: (frontmatter(await this.#github.text(SKILLS_REPO, 'main', `skills/${name}/SKILL.md`)).fields.description ?? '').slice(0, 240) })),
    );
    this.#skillList = { at: Date.now(), entries };
    return entries;
  }

  async #marketplacePlugins(): Promise<any[]> {
    if (this.#marketplace && Date.now() - this.#marketplace.at < 3_600_000) return this.#marketplace.plugins;
    const data = JSON.parse(await this.#github.text(PLUGINS_REPO, 'main', '.claude-plugin/marketplace.json'));
    this.#marketplace = { at: Date.now(), plugins: data.plugins ?? [] };
    return this.#marketplace.plugins;
  }

  /* ---------- Verbindungen ---------- */

  #freeName(wish: string): string {
    const base = slug(wish).slice(0, 36) || 'server';
    let name = base === 'eddie' ? 'eddie-2' : base;
    for (let i = 2; this.#servers[name]; i++) name = `${base}-${i}`;
    return name;
  }

  #put(name: string, server: McpServerSetting | null): void {
    const next = { ...this.#servers };
    if (server) next[name] = server;
    else delete next[name];
    this.#deps.config.update({ mcpServers: next });
  }

  /** Wie sich eine neue Adresse anmelden lässt; legt nichts an. */
  probe(url: unknown): Promise<McpProbe> {
    return probe(url, this.#redirect(), this.#deps.fetch);
  }

  /** Aus dem Katalog (`id` + `values`) oder selbst beschrieben (Adresse oder Befehl). */
  async add(input: Record<string, any>): Promise<McpInfo> {
    let name: string;
    let server: McpServerSetting;
    let secrets: Partial<OAuthRecord> = {};
    if (input.id) {
      const template = this.#templates.get(String(input.id));
      if (!template) throw new Error('Den Eintrag gibt es nicht mehr, bitte erneut suchen');
      name = this.#freeName(template.name);
      server = fillTemplate(template, input.values ?? {});
    } else {
      const wish = String(input.name ?? '').trim();
      if (!SERVER_NAME.test(slug(wish))) throw new Error('Gib der Verbindung einen Namen (Buchstaben, Ziffern, Bindestrich)');
      name = this.#freeName(wish);
      ({ server, secrets } = this.#custom(input));
    }
    this.#oauth(name).forget();
    this.#put(name, server);
    // Schlüssel und Kopfzeilen kommen in den geschützten Ordner, nicht in die Einstellungen
    if (Object.keys(secrets).length) this.#oauth(name).write(secrets);
    return this.test(name);
  }

  #custom(input: Record<string, any>): { server: McpServerSetting; secrets: Partial<OAuthRecord> } {
    const pairs = (value: unknown) => {
      const out: Record<string, string> = {};
      for (const [key, v] of Object.entries((value ?? {}) as Record<string, unknown>)) if (key.trim()) out[key.trim()] = String(v);
      return Object.keys(out).length ? out : undefined;
    };
    if (!input.url) {
      const command = String(input.command ?? '').trim();
      if (!command) throw new Error('Gib eine Adresse oder einen Befehl an');
      const args = Array.isArray(input.args) ? input.args.map(String) : [];
      return { server: { type: 'stdio', command, args, env: pairs(input.env), allow: [] }, secrets: {} };
    }

    const url = checkedUrl(input.url);
    const auth = (['oauth', 'ondemand', 'key', 'none'] as const).find((a) => a === input.auth);
    const oauth = auth === 'oauth' || auth === 'ondemand';
    const client = oauth ? (['cimd', 'dcr', 'own'] as const).find((c) => c === input.client) : undefined;
    const transport = input.transport === 'sse' || input.transport === 'http' ? input.transport : transportFor(url);
    if (auth === 'key' && !String(input.apiKey ?? '').trim()) throw new Error('Trag den API-Schlüssel ein');

    const secrets: Partial<OAuthRecord> = {};
    // „ohne Anmeldung“ nimmt weder Schlüssel noch Kopfzeilen mit
    if (auth !== 'none') {
      const headers = fixedHeaders({ apiKey: auth === 'key' ? input.apiKey : undefined, keyHeader: input.keyHeader, headers: input.headers }, oauth);
      if (Object.keys(headers).length) secrets.headers = headers;
    }
    if (client === 'own') {
      const id = String(input.clientId ?? '').trim();
      const secret = String(input.clientSecret ?? '').trim();
      if (!id) throw new Error('Trag die Client-ID deines OAuth-Clients ein');
      secrets.own = true;
      secrets.client = { client_id: id, ...(secret ? { client_secret: secret } : {}) };
    }
    return { server: { type: 'http', url: url.href, ...(transport === 'sse' ? { transport } : {}), auth, client, allow: [] }, secrets };
  }

  /** Die Anmeldung lösen; die Verbindung bleibt. */
  logout(name: string): McpInfo {
    const server = this.#servers[name];
    if (server?.type !== 'http') throw new Error('Hier gibt es keine Anmeldung');
    this.#drop(name);
    this.#oauth(name).write({ tokens: undefined, savedAt: undefined, state: undefined, verifier: undefined });
    this.#status.set(name, { state: 'login', detail: '', tools: 0 });
    return this.#info(name);
  }

  remove(name: string): boolean {
    if (!this.#servers[name]) return false;
    this.#drop(name);
    this.#put(name, null);
    this.#oauth(name).forget();
    this.#status.delete(name);
    return true;
  }

  /** Verbindet sich einmal und zählt die Werkzeuge; setzt den angezeigten Zustand. */
  async test(name: string): Promise<McpInfo> {
    const server = this.#servers[name];
    if (!server) throw new Error(`Die Verbindung „${name}“ gibt es nicht`);
    let result = await this.#check(name, server);
    // Oft fehlt nur „/mcp“ hinter der Adresse: die Anmeldung klappt trotzdem, erst die Leitung sagt „Not Found“
    if (result.missing && server.type === 'http' && server.transport !== 'sse' && new URL(server.url).pathname === '/') {
      const moved = { ...server, url: new URL('/mcp', server.url).href };
      const again = await this.#check(name, moved);
      if (again.state === 'ready') {
        this.#put(name, moved);
        result = again;
      }
    }
    this.#status.set(name, { state: result.state, detail: result.detail, tools: result.tools });
    return this.#info(name);
  }

  async #check(name: string, server: McpServerSetting): Promise<{ state: McpState; detail: string; tools: number; missing?: boolean }> {
    const client = new Client({ name: 'eddie', version: '0.1.0' });
    try {
      const token = await this.#bearer(name, server);
      await client.connect(this.#transport(name, server, token), { timeout: 120_000 });
      const { tools } = await client.listTools(undefined, { timeout: 60_000 });
      return { state: 'ready', detail: '', tools: tools.length };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const refused = server.type === 'http' && /\b401\b|unauthorized|invalid_token|missing authorization|authentication required/i.test(message);
      if (refused && signsIn(server)) return { state: 'login', detail: '', tools: 0 };
      const detail = refused
        ? server.type === 'http' && server.auth === 'key' ? 'Der Server lehnt den Schlüssel ab' : 'Der Server verlangt eine Anmeldung'
        : /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT/.test(message) ? 'Der Server ist nicht erreichbar' : message.replace(/\s+/g, ' ').slice(0, 200);
      // 404: unter dieser Adresse liegt kein MCP-Endpunkt
      return { state: 'error', detail, tools: 0, missing: (error as { code?: unknown }).code === 404 };
    } finally {
      await client.close().catch(() => {});
    }
  }

  /* ---------- Direkt aufrufen ---------- */

  /** Offene Verbindungen für die Seiten der Apps; nach fünf Minuten Ruhe wieder zu. */
  #open = new Map<string, { client: Client; key: string; timer: ReturnType<typeof setTimeout> }>();

  status(name: string): McpInfo | null {
    return this.#servers[name] ? this.#info(name) : null;
  }

  /**
   * Ein Werkzeug ohne das Modell aufrufen. Nur für Seiten, die der Mensch selbst bedient;
   * die Werkzeuge des Modells laufen weiter durch die Freigaben in policy.ts.
   */
  async call(name: string, tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const client = await this.#connected(name);
    let result;
    try {
      result = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 90_000 });
    } catch (error) {
      this.#drop(name);
      const message = error instanceof Error ? error.message : String(error);
      const server = this.#servers[name];
      if (server && signsIn(server) && /\b401\b|unauthorized|invalid_token/i.test(message)) this.#status.set(name, { state: 'login', detail: '', tools: 0 });
      throw new Error(message.replace(/\s+/g, ' ').slice(0, 300));
    }
    const text = ((result.content ?? []) as { type: string; text?: string }[]).map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join('\n').trim();
    if (result.isError) throw new Error(text.slice(0, 300) || 'Das hat nicht geklappt');
    const structured = result.structuredContent as Record<string, unknown> | undefined;
    // FastMCP packt Listen in { result: [...] }
    if (structured) return Object.keys(structured).length === 1 && 'result' in structured ? structured.result : structured;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  async #connected(name: string): Promise<Client> {
    const server = this.#servers[name];
    if (!server) throw new Error(`Die Verbindung „${name}“ gibt es nicht`);
    const token = await this.#bearer(name, server);
    const key = JSON.stringify([server, token, this.#headers(name, server)]);
    const known = this.#open.get(name);
    if (known?.key === key) {
      known.timer.refresh();
      return known.client;
    }
    this.#drop(name);
    const client = new Client({ name: 'eddie', version: '0.1.0' });
    try {
      await client.connect(this.#transport(name, server, token), { timeout: 120_000 });
    } catch (error) {
      await client.close().catch(() => {});
      await this.test(name);
      const now = this.#servers[name];
      if (server.type === 'http' && now?.type === 'http' && now.url !== server.url) return this.#connected(name);
      if (this.#status.get(name)?.state === 'login') throw new Error('Diese Verbindung braucht eine Anmeldung');
      throw new Error(this.#status.get(name)?.detail || (error instanceof Error ? error.message : 'Nicht erreichbar'));
    }
    const timer = setTimeout(() => this.#drop(name), 5 * 60_000);
    timer.unref?.();
    this.#open.set(name, { client, key, timer });
    this.#status.set(name, { state: 'ready', detail: '', tools: this.#status.get(name)?.tools ?? 0 });
    return client;
  }

  #drop(name: string): void {
    const entry = this.#open.get(name);
    if (!entry) return;
    this.#open.delete(name);
    clearTimeout(entry.timer);
    void entry.client.close().catch(() => {});
  }

  close(): void {
    for (const name of [...this.#open.keys()]) this.#drop(name);
  }

  /** Was bei jeder Anfrage an diese Verbindung mitgeht, außer der Anmeldung. */
  #headers(name: string, server: McpServerSetting): Record<string, string> {
    return server.type === 'http' ? { ...server.headers, ...this.#oauth(name).read().headers } : {};
  }

  #transport(name: string, server: McpServerSetting, token: string | null) {
    return server.type === 'http'
      ? remoteTransport(server.url, server.transport, { ...this.#headers(name, server), ...(token ? { Authorization: `Bearer ${token}` } : {}) })
      : new StdioClientTransport({ command: server.command, args: server.args, cwd: server.cwd, env: { ...spawnEnv(), ...server.env }, stderr: 'ignore' });
  }

  /* ---------- Anmeldung ---------- */

  #redirect(): string {
    return `http://localhost:${this.#deps.port()}/oauth/callback`;
  }

  #oauth(name: string): OAuthStore {
    const server = this.#servers[name];
    const client = server?.type === 'http' ? server.client : undefined;
    return new OAuthStore(join(this.#deps.config.paths.secrets, `mcp-${name}.json`), this.#redirect(), client === 'dcr' || client === 'own' ? undefined : CLIENT_METADATA_URL);
  }

  /** Feste Kopfzeilen (etwa für ein Gateway) gehen auch bei der Anmeldung an denselben Server mit. */
  #fetchFor(name: string, server: HttpServer): Fetch | undefined {
    const headers = this.#headers(name, server);
    if (!Object.keys(headers).length) return this.#deps.fetch;
    const base = this.#deps.fetch ?? fetch;
    const origin = new URL(server.url).origin;
    return ((input: string | URL, init?: RequestInit) => {
      if (new URL(String(input)).origin !== origin) return base(input, init);
      const merged = new Headers(init?.headers);
      for (const [key, value] of Object.entries(headers)) if (!merged.has(key)) merged.set(key, value);
      return base(input, { ...init, headers: merged });
    }) as Fetch;
  }

  async login(name: string): Promise<LoginStart> {
    const server = this.#servers[name];
    if (server?.type !== 'http') throw new Error('Anmelden gibt es nur bei Verbindungen über eine Web-Adresse');
    if (!signsIn(server)) throw new Error('Diese Verbindung ist ohne Anmeldung eingerichtet');
    const store = this.#oauth(name);
    store.write({ tokens: undefined, state: undefined });
    const result = await auth(store, { serverUrl: server.url, fetchFn: this.#fetchFor(name, server) });
    if (result === 'AUTHORIZED') {
      await this.test(name);
      return { done: true, url: '' };
    }
    const url = store.authorizeUrl;
    if (!url || (url.protocol !== 'https:' && url.hostname !== 'localhost')) throw new Error('Die Anmeldeseite dieser Verbindung ist nicht sicher erreichbar');
    this.#status.set(name, { state: 'login', detail: '', tools: 0 });
    // die App öffnet die Seite im Standardbrowser; Eddies Browser bleibt für seine Arbeit
    return { done: false, url: url.href };
  }

  /** Die Rückkehr von der Anmeldeseite; liefert den Namen der Verbindung. */
  async callback(params: URLSearchParams): Promise<string> {
    const state = params.get('state');
    const name = state ? Object.keys(this.#servers).find((n) => this.#oauth(n).read().state === state) : undefined;
    const server = name ? this.#servers[name] : undefined;
    if (!name || server?.type !== 'http') throw new Error('Diese Anmeldung gehört zu keiner offenen Anfrage');
    const store = this.#oauth(name);
    const code = params.get('code');
    if (!code) {
      store.write({ state: undefined });
      throw new Error(params.get('error_description') ?? params.get('error') ?? 'Die Anmeldung wurde abgebrochen');
    }
    await auth(store, { serverUrl: server.url, authorizationCode: code, fetchFn: this.#fetchFor(name, server) });
    store.write({ state: undefined, verifier: undefined });
    await this.test(name);
    return name;
  }

  /** Ein gültiger Zugangsschlüssel aus der Anmeldung, wenn nötig erneuert. */
  async #bearer(name: string, server: McpServerSetting): Promise<string | null> {
    if (server.type !== 'http' || !signsIn(server)) return null;
    const store = this.#oauth(name);
    const record = store.read();
    const tokens = record.tokens;
    if (!tokens) return null;
    const left = tokens.expires_in ? (record.savedAt ?? 0) + tokens.expires_in * 1000 - Date.now() : Infinity;
    if (left > 120_000) return tokens.access_token;
    if (!tokens.refresh_token) return left > 0 ? tokens.access_token : null;
    let running = this.#refreshing.get(name);
    if (!running) {
      running = auth(store, { serverUrl: server.url, fetchFn: this.#fetchFor(name, server) })
        .then((result) => (result === 'AUTHORIZED' ? (store.tokens()?.access_token ?? null) : null))
        .catch(() => null)
        .then((token) => {
          if (!token) this.#status.set(name, { state: 'login', detail: '', tools: 0 });
          return token;
        })
        .finally(() => this.#refreshing.delete(name));
      this.#refreshing.set(name, running);
    }
    return running;
  }

  /** Die Verbindungen mit frischen Zugangsschlüsseln; wer noch nicht angemeldet ist, bleibt draußen. */
  async servers(): Promise<Record<string, McpServerSetting>> {
    const out: Record<string, McpServerSetting> = {};
    for (const [name, server] of Object.entries(this.#servers)) {
      if (server.type !== 'http') {
        out[name] = server;
        continue;
      }
      const token = await this.#bearer(name, server);
      if (!token && (server.auth === 'oauth' || this.#status.get(name)?.state === 'login')) continue;
      const headers = { ...this.#headers(name, server), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
      out[name] = Object.keys(headers).length ? { ...server, headers } : server;
    }
    return out;
  }

  /* ---------- Skills ---------- */

  async addSkill(input: Record<string, any>): Promise<string> {
    if (input.id) {
      const name = String(input.id);
      if (!(await this.#anthropicSkills()).some((s) => s.name === name)) throw new Error('Diesen Skill gibt es nicht');
      const files = await this.#github.folder(SKILLS_REPO, 'main', `skills/${name}`);
      this.skills.write(name, files, `github.com/${SKILLS_REPO}`);
      return name;
    }
    if (input.url) {
      const { repo, ref, path } = parseGitHubUrl(String(input.url));
      const files = await this.#github.folder(repo, ref, path);
      const head = files.find((f) => f.path === 'SKILL.md');
      if (!head) throw new Error('Dort liegt keine SKILL.md. Verlinke den Ordner des Skills.');
      const name = this.skills.free(frontmatter(head.data.toString('utf8')).fields.name || path.split('/').pop() || repo.split('/')[1]!);
      this.skills.write(name, files, `github.com/${repo}`);
      return name;
    }
    return this.skills.create(String(input.name ?? ''), String(input.description ?? ''), String(input.instructions ?? ''));
  }

  /* ---------- Plugins ---------- */

  get #pluginFile(): string {
    return join(this.#deps.config.paths.home, 'plugins.json');
  }

  #plugins(): PluginInfo[] {
    if (!existsSync(this.#pluginFile)) return [];
    try {
      return JSON.parse(readFileSync(this.#pluginFile, 'utf8'));
    } catch {
      return [];
    }
  }

  async #source(name: string): Promise<{ source: PluginSource; description: string }> {
    const plugin = (await this.#marketplacePlugins()).find((p) => p.name === name);
    if (!plugin) throw new Error('Dieses Plugin gibt es nicht');
    const description = String(plugin.description ?? '').slice(0, 300);
    const from = plugin.source;
    if (typeof from === 'string') return { description, source: { repo: PLUGINS_REPO, ref: 'main', path: from.replace(/^\.\//, '') } };
    const repo = String(from?.url ?? from?.repo ?? '')
      .replace(/^https:\/\/github\.com\//, '')
      .replace(/\.git$/, '')
      .replace(/\/$/, '');
    if (!['url', 'git-subdir', 'github'].includes(from?.source) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Dieses Plugin lässt sich nicht automatisch holen');
    return { description, source: { repo, ref: String(from.sha ?? from.ref ?? 'HEAD'), path: String(from.path ?? '').replace(/^\.\//, '') } };
  }

  async #plan(name: string): Promise<PluginPlan> {
    const { source, description } = await this.#source(name);
    const { repo, ref } = source;
    const root = source.path ? `${source.path.replace(/\/+$/, '')}/` : '';
    const files = (await this.#github.tree(repo, ref)).filter((f) => f.path.startsWith(root)).map((f) => f.path.slice(root.length));
    if (!files.length) throw new Error('Dort liegt nichts (mehr)');

    const skills: PluginPlan['skills'] = [];
    for (const dir of files.flatMap((f) => f.match(/^(skills\/[^/]+)\/SKILL\.md$/)?.[1] ?? []).slice(0, 30)) {
      const content = await this.#github.folder(repo, ref, `${root}${dir}`);
      skills.push({ name: slug(dir.split('/')[1]!), files: content });
    }
    // Befehle eines Plugins sind für Eddie ebenfalls Anleitungen
    for (const file of files.filter((f) => /^commands\/[^/]+\.md$/.test(f)).slice(0, 30)) {
      const command = slug(file.slice('commands/'.length, -3));
      const { fields, body } = frontmatter(await this.#github.text(repo, ref, `${root}${file}`));
      const text = `---\nname: ${command}\ndescription: ${(fields.description ?? `Befehl ${command} aus ${name}`).replace(/\s+/g, ' ')}\n---\n\n${body}`;
      skills.push({ name: command, files: [{ path: 'SKILL.md', data: text }] });
    }

    const servers: Record<string, McpServerSetting> = {};
    const skipped: string[] = [];
    const declared: Record<string, any> = {};
    if (files.includes('.mcp.json')) Object.assign(declared, unwrap(await this.#github.text(repo, ref, `${root}.mcp.json`)));
    if (files.includes('.claude-plugin/plugin.json')) {
      const manifest = JSON.parse(await this.#github.text(repo, ref, `${root}.claude-plugin/plugin.json`));
      if (manifest.mcpServers && typeof manifest.mcpServers === 'object') Object.assign(declared, manifest.mcpServers);
    }
    for (const [key, raw] of Object.entries(declared).slice(0, 10)) {
      const server = pluginServer(raw);
      if (server) servers[slug(key).slice(0, 36) || 'server'] = server;
      else skipped.push(`Verbindung ${key} (braucht eigene Dateien oder Angaben)`);
    }

    const ignored = [...skipped];
    if (files.some((f) => f.startsWith('hooks/'))) ignored.push('Hooks (laufen nur in Claude Code)');
    if (files.some((f) => f.startsWith('agents/'))) ignored.push('Unteragenten');
    const preview: PluginPreview = {
      name,
      description,
      skills: skills.map((s) => s.name),
      servers: Object.entries(servers).map(([key, s]) => ({ name: key, target: s.type === 'http' ? s.url : [s.command, ...s.args].join(' '), local: s.type === 'stdio' })),
      ignored,
    };
    return { preview, skills, servers };
  }

  async previewPlugin(name: string): Promise<PluginPreview> {
    return (await this.#plan(name)).preview;
  }

  async addPlugin(name: string): Promise<PluginInfo> {
    const plan = await this.#plan(name);
    if (!plan.skills.length && !Object.keys(plan.servers).length) throw new Error('Dieses Plugin enthält nichts, was Eddie nutzen kann');
    this.removePlugin(name);
    const record: PluginInfo = { name, description: plan.preview.description, skills: [], servers: [] };
    for (const skill of plan.skills) {
      const free = this.skills.free(skill.name);
      this.skills.write(free, skill.files, `Plugin ${name}`);
      record.skills.push(free);
    }
    for (const [wish, server] of Object.entries(plan.servers)) {
      const free = this.#freeName(wish);
      this.#put(free, server);
      record.servers.push(free);
    }
    writeFileSync(this.#pluginFile, JSON.stringify([...this.#plugins(), record], null, 2));
    for (const server of record.servers) await this.test(server);
    return record;
  }

  removePlugin(name: string): boolean {
    const plugins = this.#plugins();
    const plugin = plugins.find((p) => p.name === name);
    if (!plugin) return false;
    for (const skill of plugin.skills) this.skills.remove(skill);
    for (const server of plugin.servers) this.remove(server);
    writeFileSync(this.#pluginFile, JSON.stringify(plugins.filter((p) => p !== plugin), null, 2));
    return true;
  }
}

/** .mcp.json gibt es mit und ohne die Hülle "mcpServers". */
function unwrap(text: string): Record<string, any> {
  const data = JSON.parse(text);
  return data.mcpServers ?? data;
}

/** Eine Verbindung aus einem Plugin, sofern sie ohne die Dateien des Plugins läuft. */
export function pluginServer(raw: any): McpServerSetting | null {
  if (!raw || typeof raw !== 'object' || JSON.stringify(raw).includes('${')) return null;
  if (typeof raw.url === 'string' && /^https:\/\//.test(raw.url) && (raw.type ?? 'http') !== 'sse') return { type: 'http', url: raw.url, allow: [] };
  if (typeof raw.command === 'string' && /^(npx|uvx)$/.test(raw.command) && Array.isArray(raw.args) && !raw.args.some((a: unknown) => /[&|<>^"%!\r\n]/.test(String(a)))) return { type: 'stdio', command: raw.command, args: raw.args.map(String), allow: [] };
  return null;
}

/** Fremde Programme bekommen Eddies Zugänge nicht über die Umgebung. */
export function spawnEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || /^(CLAUDE|ANTHROPIC|EDDIE)|TOKEN|SECRET|PASSWORD|API_?KEY|ELECTRON_RUN_AS_NODE/i.test(key)) continue;
    out[key] = value;
  }
  return out;
}
