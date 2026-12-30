/**
 * Schnittstelle für die Apps: POST /pair und ein WebSocket unter /ws.
 * Anfragen aus Browser-Seiten (mit Origin-Kopf) werden abgewiesen.
 */
import { writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import QRCode from 'qrcode';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ToolsState } from '../../shared/extensions.ts';
import type { DeviceKind, Status, Today } from '../../shared/protocol.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { RpcPeer } from '../../shared/rpc.ts';
import { addService, listServices, publicService, removeService, saveService } from './catalog.ts';
import { authenticate, createPairCode, Limiter, PAIR_MINUTES, pairLink, redeem, serverUrl } from './auth.ts';
import { createArchive } from './backup.ts';
import type { App } from './app.ts';
import { parseWhen } from './agent/tools.ts';
import type { Connection } from './hub.ts';
import { scanPrograms } from './programs.ts';
import { PHONE_MODES } from './quiet.ts';
import { saveToolNote } from './tool-notes.ts';
import { maxWidth, screenInput, waitTime } from '../../shared/screen.ts';

const AUTH_TIMEOUT = 8000;
const MAX_FRAME = 24 * 1024 * 1024;
// Der Server kann öffentlich erreichbar sein: ohne Anmeldung gibt es nur wenig Platz und wenige Plätze.
const HELLO_FRAME = 8 * 1024;
const MAX_WAITING = 20;
const SETTABLE = ['avatar', 'language', 'ownerName', 'model', 'quiet', 'briefing', 'nightRun', 'shell', 'watchers', 'mcpServers', 'allowRules', 'publicUrl', 'backup', 'claudePath', 'allowTerminal', 'vault', 'claudeApp', 'ask', 'dayloopUrl'];
const KEEPER_METHODS = ['vault.status', 'vault.init', 'vault.unlock', 'vault.lock', 'vault.list', 'vault.save', 'vault.remove', 'browser.view', 'browser.pointer', 'browser.userType', 'browser.userEdit', 'browser.site', 'browser.userKey', 'browser.go', 'browser.nav', 'browser.newTab', 'browser.show', 'browser.service', 'browser.dismiss', 'browser.offer', 'browser.userFill'];

const hidden = '••••';

/** Einstellungen für die Apps: Werte in env/headers sind Geheimnisse und bleiben hier. */
export function publicSettings(settings: any) {
  const copy = structuredClone(settings);
  for (const server of Object.values<any>(copy.mcpServers ?? {})) {
    for (const key of ['env', 'headers']) if (server[key]) server[key] = Object.fromEntries(Object.keys(server[key]).map((k) => [k, hidden]));
  }
  return copy;
}

/** Zurückgeschickte Platzhalter durch die gespeicherten Werte ersetzen. */
export function restoreSecrets(incoming: any, current: any) {
  for (const [name, server] of Object.entries<any>(incoming ?? {})) {
    for (const key of ['env', 'headers']) {
      for (const [k, v] of Object.entries<any>(server[key] ?? {})) {
        if (v === hidden) server[key][k] = current?.[name]?.[key]?.[k] ?? '';
      }
    }
  }
  return incoming;
}

function body(request: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let text = '';
    request.on('data', (chunk) => {
      text += chunk;
      if (text.length > 4096) {
        reject(new Error('zu groß'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(text || '{}'));
      } catch {
        reject(new Error('kein JSON'));
      }
    });
    request.on('error', reject);
  });
}

function reply(response: ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  response.end(JSON.stringify(data));
}

function page(response: ServerResponse, status: number, title: string, text: string): void {
  const esc = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  response.end(`<!doctype html><html lang="de"><meta charset="utf-8"><title>${esc(title)}</title><body style="background:#0a0a0b;color:#ededee;font:15px system-ui;display:grid;place-items:center;height:90vh;text-align:center"><div><h1 style="font-size:22px">${esc(title)}</h1><p>${esc(text.slice(0, 300))}</p></div></body></html>`);
}

export class Api {
  readonly http: Server;
  #wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
  #app: App;
  #pairing = new Limiter(10, 10 * 60_000);
  #waiting = 0;

  constructor(app: App) {
    this.#app = app;
    this.http = createServer((request, response) => void this.#route(request, response));
    this.http.on('upgrade', (request, socket, head) => {
      if (request.url?.split('?')[0] !== '/ws' || request.headers.origin) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      if (this.#waiting >= MAX_WAITING) {
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        return;
      }
      this.#wss.handleUpgrade(request, socket, head, (ws) => this.#accept(ws));
    });
  }

  listen(port: number, host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(port, host, () => {
        this.http.off('error', reject);
        const address = this.http.address();
        resolve(typeof address === 'object' && address ? address.port : port);
      });
    });
  }

  async close(): Promise<void> {
    // erst alle Verbindungen sauber abmelden, sonst läuft ihr Aufräumen nach dem Schließen der Datenbank
    await Promise.all([...this.#wss.clients].map((ws) => new Promise<void>((done) => (ws.once('close', () => done()), ws.terminate()))));
    this.http.closeAllConnections();
    await new Promise<void>((done) => this.http.close(() => done()));
  }

  async #route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = request.url?.split('?')[0];
    if (request.method === 'GET' && url === '/health') return reply(response, 200, { ok: true, name: 'eddie', protocol: PROTOCOL_VERSION });
    if (request.method === 'POST' && url === '/pair') {
      if (request.headers.origin || !request.headers['content-type']?.startsWith('application/json')) return reply(response, 403, { error: 'Nicht erlaubt' });
      if (!this.#pairing.allow()) return reply(response, 429, { error: 'Zu viele Versuche, bitte später' });
      try {
        const data = await body(request);
        const kind: DeviceKind = data.kind === 'phone' ? 'phone' : 'pc';
        const result = redeem(this.#app.db, String(data.code ?? ''), String(data.name ?? ''), kind);
        this.#app.db.addLog('gerät', `${result.name} gekoppelt`);
        return reply(response, 200, result);
      } catch (error) {
        return reply(response, 400, { error: (error as Error).message });
      }
    }
    // hierher leitet die Anmeldeseite einer Verbindung zurück; gültig ist nur der zuvor ausgegebene state
    if (request.method === 'GET' && url === '/oauth/callback') {
      try {
        const name = await this.#app.extensions.callback(new URL(request.url!, 'http://localhost').searchParams);
        this.#app.db.addLog('einstellung', `Bei der Verbindung ${name} angemeldet`);
        this.#app.hub.broadcast('changed', { what: 'settings' });
        return page(response, 200, 'Verbunden', `${name} ist jetzt angemeldet. Du kannst diesen Tab schließen.`);
      } catch (error) {
        return page(response, 400, 'Anmeldung fehlgeschlagen', (error as Error).message);
      }
    }
    reply(response, 404, { error: 'Nicht gefunden' });
  }

  #accept(ws: WebSocket): void {
    const peer = new RpcPeer((text) => {
      if (ws.readyState === ws.OPEN) ws.send(text);
    });
    let connection: Connection | null = null;
    let leave: (() => void) | null = null;
    let alive = true;
    // ws kennt die Grenze nur je Server; bis zur Anmeldung gilt für diese Verbindung die kleine
    const receiver = (ws as unknown as { _receiver: { _maxPayload: number } })._receiver;
    receiver._maxPayload = HELLO_FRAME;
    let waiting = true;
    const arrived = () => {
      if (waiting) this.#waiting--;
      waiting = false;
    };
    this.#waiting++;
    const timeout = setTimeout(() => {
      if (!connection) ws.close(4001, 'nicht angemeldet');
    }, AUTH_TIMEOUT);
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 30_000);

    peer.handle('hello', (p: { token?: string; capabilities?: string[] }) => {
      if (connection) throw new Error('Schon angemeldet');
      const device = authenticate(this.#app.db, p.token);
      if (!device) {
        setTimeout(() => ws.close(4003, 'unbekanntes Gerät'), 100);
        throw new Error('Dieses Gerät ist nicht gekoppelt');
      }
      clearTimeout(timeout);
      arrived();
      receiver._maxPayload = MAX_FRAME;
      connection = {
        deviceId: device.id,
        name: device.name,
        kind: device.kind,
        capabilities: Array.isArray(p.capabilities) ? p.capabilities.map(String).slice(0, 10) : [],
        peer,
        since: Date.now(),
        active: Date.now(),
      };
      this.#app.db.touchDevice(device.id);
      this.#register(peer, connection);
      leave = this.#app.hub.add(connection);
      const { avatar, publicUrl } = this.#app.config.value;
      // home: die feste Adresse; Geräte, die noch über das Heimnetz verbunden sind, ziehen dorthin um
      return { deviceId: device.id, name: device.name, kind: device.kind, protocol: PROTOCOL_VERSION, avatar, home: publicUrl?.replace(/\/+$/, '') || null };
    });

    ws.on('pong', () => (alive = true));
    ws.on('message', (data) => {
      alive = true;
      if (connection) {
        // Gerät abgemeldet, während es verbunden war
        connection.active = Date.now();
      }
      peer.receive(data.toString());
    });
    ws.on('close', () => {
      arrived();
      clearTimeout(timeout);
      clearInterval(ping);
      if (connection) this.#app.db.touchDevice(connection.deviceId);
      leave?.();
      peer.close();
    });
    ws.on('error', () => ws.terminate());
  }

  #register(peer: RpcPeer, connection: Connection): void {
    const app = this.#app;
    const { db, brain, chat, calls, approvals, config, jobs, hub } = app;
    const changed = (what: string) => hub.broadcast('changed', { what });
    // der Scan liest viele Ordner: eine Minute lang reicht der letzte Stand
    let scanned: { at: number; list: ReturnType<typeof scanPrograms> } | null = null;
    const programs = () => (scanned && Date.now() - scanned.at < 60_000 ? scanned : (scanned = { at: Date.now(), list: scanPrograms() })).list;
    const watched = new Set<string>();
    const watch = (target: string) => {
      if (!config.value.allowTerminal) throw new Error('Fernsteuerung ist abgeschaltet');
      if (watched.has(target)) return;
      watched.add(target);
      db.addLog('fernsteuerung', `${connection.name} steuert ${target === 'server' ? 'den Server' : 'einen PC'} fern`);
    };
    const screenPc = (target: unknown) => {
      const device = hub.all().find((c) => c.deviceId === target && c.kind === 'pc' && c.capabilities.includes('remote'));
      if (!device) throw new Error('Dieser PC ist gerade nicht erreichbar.');
      return device;
    };
    // das App-Passwort einer Quelle: nur als Datei im geschützten Ordner, nie in Einstellungen oder Protokoll
    const storePassword = (id: string, password: string): string => {
      if (!/^[a-z0-9-]{1,60}$/.test(id) || !password || password.length > 200) throw new Error('Ungültige Angaben');
      const file = join(config.paths.secrets, id);
      writeFileSync(file, password, { mode: 0o600 });
      db.addLog('einstellung', `${connection.name} hinterlegte ein Passwort für die Quelle ${id}`);
      return file;
    };
    const phoneOnly = () => {
      if (connection.kind !== 'phone') throw new Error('Nur vom Handy aus');
    };

    peer.handleAll({
      'status.get': () => app.status(),
      'chat.send': (p) => {
        const images = Array.isArray(p.images) ? p.images.slice(0, 12).map((i: any) => ({ data: String(i.data), mediaType: String(i.mediaType) })) : undefined;
        const via = ['voice', 'share', 'screen'].includes(p.via) ? p.via : 'text';
        const files = Array.isArray(p.files)
          ? p.files.slice(0, 20).map((f: any) => {
              const stored = app.uploads.get(f?.id);
              return { name: stored.name, path: stored.path, kind: stored.kind, transcript: typeof f.transcript === 'string' ? f.transcript.slice(0, 30_000) : undefined };
            })
          : undefined;
        return chat.send({ text: String(p.text ?? ''), via, images, files, from: connection.kind });
      },
      'upload.start': (p) => app.uploads.start(p ?? {}),
      'upload.chunk': (p) => app.uploads.chunk(p.id, p.data),
      'upload.done': (p) => app.uploads.finish(p.id),
      'chat.history': (p) => db.history(Math.min(Number(p.limit) || 60, 200), Number(p.before) || null),
      'chat.stop': () => chat.stop(),
      'chat.state': () => chat.state(),
      'commands.list': () => app.extensions.skills.list().map(({ name, description }) => ({ name, description })),
      'today.get': (): Today => ({ calls: calls.list(), reminders: db.reminders(), items: db.openItems(60), approvals: approvals.list() }),
      'approvals.answer': (p) => approvals.answer(String(p.id), p.allow === true, p.remember === true),
      'calls.accept': (p) => calls.accept(Number(p.id)),
      'calls.decline': (p) => calls.decline(Number(p.id)),
      'calls.reply': (p) => {
        const text = String(p.text ?? '').trim();
        if (!text) throw new Error('Leere Antwort');
        const call = calls.reply(Number(p.id), text);
        chat.post(call.text, 'call');
        return chat.send({ text: `Antwort auf deinen Anruf „${call.text}“: ${text}`, via: p.via === 'voice' ? 'voice' : 'text', from: connection.kind });
      },
      'items.done': (p) => {
        const ok = db.finishItem(Number(p.id));
        changed('today');
        return ok;
      },
      'reminders.add': (p) => {
        const r = db.addReminder({ due: parseWhen(String(p.at)), kind: 'remind', text: String(p.text).slice(0, 1000), urgency: p.urgency === 'high' ? 'high' : 'normal', repeat: null });
        changed('today');
        return r;
      },
      'reminders.cancel': (p) => {
        const ok = db.cancelReminder(Number(p.id));
        changed('today');
        return ok;
      },
      'brain.list': () => brain.list(),
      'brain.read': (p) => brain.read(String(p.path)),
      'brain.write': (p) => {
        const path = brain.write(String(p.path), String(p.content ?? ''));
        changed('brain');
        return path;
      },
      'brain.delete': (p) => {
        brain.remove(String(p.path));
        changed('brain');
      },
      'brain.search': (p) => brain.search(String(p.q ?? '')),
      'brain.trash': () => brain.trashList(),
      'brain.restore': (p) => {
        const path = brain.restore(String(p.id));
        changed('brain');
        return path;
      },
      'archive.search': (p) => db.searchArchive(String(p.q ?? ''), 40),
      'log.list': () => db.logs(200),
      'settings.get': () => publicSettings(config.value),
      'settings.set': (p) => {
        const patch = Object.fromEntries(Object.entries(p.patch ?? {}).filter(([k]) => SETTABLE.includes(k)));
        if (patch.mcpServers) patch.mcpServers = restoreSecrets(patch.mcpServers, config.value.mcpServers);
        const next = config.update(patch);
        db.addLog('einstellung', `${connection.name} änderte: ${Object.keys(patch).join(', ')}`);
        if (patch.avatar) hub.broadcast('avatar', next.avatar);
        if ('claudeApp' in patch) void app.claudeApp.apply(next.claudeApp);
        changed('settings');
        return publicSettings(next);
      },
      'claudeApp.status': () => app.claudeApp.status(),
      'claudeApp.retry': async () => {
        await app.claudeApp.apply(config.value.claudeApp);
        return app.claudeApp.status();
      },
      'tools.list': (): ToolsState => {
        // was ein Dienst schon benutzt, soll niemand ein zweites Mal überwachen lassen
        const used: ToolsState['used'] = {};
        for (const s of listServices(config, db.get('services.sheet') ?? '')) if (s.uses) (used[`${s.uses.kind}:${s.uses.name}`] ??= []).push(s.name);
        return { programs: programs(), notes: config.value.toolNotes, used };
      },
      // die Liste unter „Quellen“: jeder Dienst einmal
      'services.list': () => listServices(config, db.get('services.sheet') ?? '').map(publicService),
      'services.add': (p) => {
        const id = addService(config, db.get('services.sheet') ?? '', { template: typeof p.template === 'string' ? p.template : undefined, name: typeof p.name === 'string' ? p.name : undefined, url: typeof p.url === 'string' ? p.url : undefined });
        db.addLog('einstellung', `${connection.name} fügte den Dienst ${id} hinzu`);
        changed('settings');
        return id;
      },
      'services.save': (p) => {
        const change = { id: String(p.id), ...(typeof p.on === 'boolean' ? { on: p.on } : {}), ...(typeof p.task === 'string' ? { task: p.task } : {}), ...(typeof p.name === 'string' ? { name: p.name } : {}), ...(typeof p.url === 'string' ? { url: p.url } : {}), ...(['auto', 'direct', 'browser'].includes(p.way) ? { way: p.way } : {}) };
        saveService(config, db.get('services.sheet') ?? '', change, (url) => {
          db.set('services.sheet', url || null);
          db.set('services.timetable', null);
        });
        const password = String(p.password ?? '').replace(/\s+/g, '');
        if (password && config.value.watchers.some((w) => w.id === change.id && w.type === 'imap')) {
          const file = storePassword(change.id, password);
          config.update({ watchers: config.value.watchers.map((w) => (w.id === change.id ? { ...w, passwordFile: file, enabled: true } : w)) });
        }
        db.addLog('einstellung', `${connection.name} änderte den Dienst ${change.id.slice(0, 80)}`);
        changed('settings');
      },
      'services.remove': (p) => {
        removeService(config, db.get('services.sheet') ?? '', String(p.id));
        db.addLog('einstellung', `${connection.name} entfernte den Dienst ${String(p.id).slice(0, 80)}`);
        changed('settings');
      },
      // „Zusammenfassen“: läuft im Hintergrund, die Apps erfahren über „changed“, wann er fertig ist
      'summary.get': () => app.summary.state(),
      'summary.run': () => {
        void app.summary.run().catch((error) => db.addLog('fehler', `Zusammenfassen: ${(error as Error).message.slice(0, 300)}`));
        return app.summary.state();
      },
      'summary.take': (p) => chat.send({ text: app.summary.take(String(p.id)), from: connection.kind }),
      'tools.task': (p) => {
        const notes = saveToolNote(config, { kind: p.kind, name: p.name, task: p.task });
        db.addLog('einstellung', `${connection.name} änderte den Auftrag zu ${String(p.name).slice(0, 80)}`);
        changed('settings');
        return notes;
      },
      'watchers.run': async (p) => {
        await jobs.watch(String(p.id));
        jobs.tick();
        return jobs.watcherStatus();
      },
      // Die eigenen Ansichten unter „Quellen“
      'services.state': () => app.services.state(),
      'services.calendar': (p) => app.services.calendar(Number(p.days) || 14),
      'services.mail': (p) => app.services.mail(p.refresh === true),
      'services.mail.read': (p) => app.services.mailRead(String(p.id)),
      'services.timetable': (p) => app.services.timetable(p.refresh === true, typeof p.sheet === 'string' ? p.sheet : undefined),
      // Erweiterungen: Verbindungen (MCP), Skills, Plugins
      'ext.installed': () => app.extensions.installed(),
      'ext.catalog': (p) => app.extensions.catalog(p.kind, String(p.query ?? '')),
      'mcp.probe': (p) => app.extensions.probe(p.url),
      'mcp.add': async (p) => {
        const info = await app.extensions.add(p);
        // nie mit Abfrageteil ins Protokoll: manche Dienste stecken den Schlüssel in die Adresse
        db.addLog('einstellung', `${connection.name} fügte die Verbindung ${info.name} hinzu (${info.target.replace(/\?.*$/, '').slice(0, 200)})`);
        changed('settings');
        return info;
      },
      'mcp.test': (p) => app.extensions.test(String(p.name)),
      'mcp.login': (p) => app.extensions.login(String(p.name)),
      // die Rückkehr von der Anmeldeseite, wenn sie auf dem Gerät mit dem Browser ankam statt beim Server
      'mcp.callback': async (p) => {
        const name = await app.extensions.callback(new URLSearchParams(String(p.query ?? '')));
        db.addLog('einstellung', `Bei der Verbindung ${name} angemeldet`);
        changed('settings');
        return name;
      },
      'mcp.logout': (p) => {
        const info = app.extensions.logout(String(p.name));
        db.addLog('einstellung', `${connection.name} meldete die Verbindung ${info.name} ab`);
        changed('settings');
        return info;
      },
      'mcp.remove': (p) => {
        const ok = app.extensions.remove(String(p.name));
        if (ok) db.addLog('einstellung', `${connection.name} entfernte die Verbindung ${p.name}`);
        changed('settings');
        return ok;
      },
      'skills.add': async (p) => {
        const name = await app.extensions.addSkill(p);
        db.addLog('einstellung', `${connection.name} fügte den Skill ${name} hinzu`);
        return name;
      },
      'skills.read': (p) => app.extensions.skills.read(String(p.name)),
      'skills.remove': (p) => {
        const ok = app.extensions.skills.remove(String(p.name));
        if (ok) db.addLog('einstellung', `${connection.name} entfernte den Skill ${p.name}`);
        return ok;
      },
      'plugins.preview': (p) => app.extensions.previewPlugin(String(p.name)),
      'plugins.add': async (p) => {
        const info = await app.extensions.addPlugin(String(p.name));
        db.addLog('einstellung', `${connection.name} fügte das Plugin ${info.name} hinzu`);
        changed('settings');
        return info;
      },
      'plugins.remove': (p) => {
        const ok = app.extensions.removePlugin(String(p.name));
        if (ok) db.addLog('einstellung', `${connection.name} entfernte das Plugin ${p.name}`);
        changed('settings');
        return ok;
      },
      'devices.list': () => app.status().devices,
      'devices.remove': (p) => {
        const id = String(p.id);
        const ok = db.removeDevice(id);
        for (const c of hub.all()) if (c.deviceId === id) c.peer.close('entfernt');
        app.dropDevice(id);
        changed('devices');
        return ok;
      },
      'pair.create': async () => {
        const code = createPairCode(db);
        const url = serverUrl(config, app.port);
        const link = pairLink(url, code);
        return { code, url, link, minutes: PAIR_MINUTES, qr: await QRCode.toDataURL(link, { margin: 1, width: 320 }) };
      },
      'phone.state': (p) => {
        phoneOnly();
        hub.phoneState = { dnd: !!p.dnd, mode: PHONE_MODES.find((m) => m === p.mode) ?? null, updated: Date.now() };
        calls.tick();
        return { quiet: app.status().quiet };
      },
      presence: () => jobs.presence(),
      'backup.now': () => jobs.backup(),
      'backup.fetch': (p) => {
        const archive = createArchive(config.paths, db);
        const offset = Math.max(0, Number(p.offset) || 0);
        const size = 4 * 1024 * 1024;
        return { total: archive.length, offset, data: archive.subarray(offset, offset + size).toString('base64') };
      },
      // Bildschirm ansehen und bedienen: der Linux-Server selbst oder ein verbundener PC, der die Fernsteuerung erlaubt
      // die Schalter eines PCs von einem anderen Gerät aus; der PC entscheidet selbst, was er annimmt
      'pc.settings': (p) => {
        const device = hub.all().find((c) => c.deviceId === p.id && c.kind === 'pc');
        if (!device) throw new Error('Dieser PC ist gerade nicht erreichbar.');
        const patch = p.patch && typeof p.patch === 'object' ? p.patch : null;
        if (patch) db.addLog('einstellung', `${connection.name} ändert ${device.name}: ${JSON.stringify(patch).slice(0, 200)}`);
        return device.peer.request('pc.settings', { patch }, 10_000);
      },
      'screen.targets': () => [
        ...(app.screen.available ? [{ id: 'server', name: 'Server' }] : []),
        ...hub.all().filter((c) => c.kind === 'pc' && c.deviceId !== connection.deviceId && c.capabilities.includes('remote')).map((c) => ({ id: c.deviceId, name: c.name })),
      ],
      'screen.frame': (p) => {
        const known = typeof p.known === 'string' ? p.known : undefined;
        const max = maxWidth(p.max);
        const wait = waitTime(p.wait);
        watch(String(p.target));
        return p.target === 'server' ? app.screen.frame(known, max, wait) : screenPc(p.target).peer.request('pc.screen', { known, max, wait, by: connection.name }, 25_000);
      },
      'screen.input': (p) => {
        const input = screenInput(p);
        watch(String(p.target));
        return p.target === 'server' ? app.screen.input(input) : screenPc(p.target).peer.request('pc.input', { ...input, by: connection.name }, 20_000);
      },
      'terminal.run': (p) => {
        if (!config.value.allowTerminal) throw new Error('Das Terminal ist abgeschaltet');
        db.addLog('terminal', `${connection.name}: ${String(p.command).slice(0, 300)}`);
        return app.terminals.run(String(p.command ?? ''), String(p.cwd ?? homedir()), (data) => peer.emit('terminal.data', data));
      },
      'terminal.kill': (p) => app.terminals.kill(Number(p.id)),
    });

    for (const method of KEEPER_METHODS) {
      peer.handle(method, async (params) => {
        if (!app.keeper) throw new Error('Tresor und Browser sind nicht eingerichtet');
        return app.keeper.call(method, params);
      });
    }
  }
}

export type { Status };
