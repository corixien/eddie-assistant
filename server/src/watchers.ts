/**
 * Wächter: prüfen Quellen ganz ohne Claude. Nur wirklich Neues geht danach zur günstigen Einordnung.
 */
import { exec } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { McpServerSetting, WatcherSetting } from './config.ts';
import type { SignalBridge } from './signal.ts';

export interface Found {
  key: string;
  title: string;
  body: string;
}

export interface WatchContext {
  mcpServers: Record<string, McpServerSetting>;
  signal: SignalBridge | null;
  fetch?: typeof fetch;
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24);
const firstLine = (text: string) => (text.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 140);
const item = (body: string, key?: string, title?: string): Found => ({
  key: key ?? hash(body),
  title: title ?? firstLine(body),
  body: body.slice(0, 4000),
});

export function split(text: string, how: WatcherSetting['split']): Found[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (how === 'whole') return [item(clean)];
  if (how === 'lines') return clean.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => item(l));
  if (how === 'json') {
    let data: any;
    try {
      data = JSON.parse(clean);
    } catch {
      return [item(clean)];
    }
    const list = Array.isArray(data) ? data : data && typeof data === 'object' ? (Object.values(data).find(Array.isArray) as any[] | undefined) ?? [data] : [data];
    return list.map((entry) => {
      const body = typeof entry === 'string' ? entry : JSON.stringify(entry);
      const id = entry && typeof entry === 'object' ? (entry.id ?? entry.uid) : undefined;
      // Änderungen an einem Eintrag sollen wieder auffallen, deshalb zählt auch der Inhalt
      const title = entry && typeof entry === 'object' ? String(entry.title ?? entry.titel ?? entry.subject ?? entry.betreff ?? entry.name ?? '') : '';
      return item(body, id !== undefined ? `${id}:${hash(body)}` : undefined, title || undefined);
    });
  }
  return clean.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).map((b) => item(b));
}

/** Termine aus einer iCal-Datei, nur die nächsten Tage. Wiederholungen werden nicht entfaltet. */
export function parseIcs(ics: string, now = Date.now(), days = 14): Found[] {
  const lines = ics.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const out: Found[] = [];
  let event: Record<string, string> | null = null;
  const unescape = (v: string) => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') event = {};
    else if (line === 'END:VEVENT' && event) {
      const start = event.DTSTART ?? '';
      const m = start.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/);
      if (m) {
        const [, y, mo, d, h, mi, , z] = m;
        const ts = z ? Date.UTC(+y!, +mo! - 1, +d!, +(h ?? 0), +(mi ?? 0)) : new Date(+y!, +mo! - 1, +d!, +(h ?? 0), +(mi ?? 0)).getTime();
        if (ts >= now - 86_400_000 && ts <= now + days * 86_400_000) {
          const date = new Date(ts).toLocaleString('de-DE', h ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });
          const title = `${unescape(event.SUMMARY ?? 'Termin')} – ${date}`;
          const body = [title, event.LOCATION && `Ort: ${unescape(event.LOCATION)}`, event.DESCRIPTION && unescape(event.DESCRIPTION).slice(0, 800)].filter(Boolean).join('\n');
          out.push({ key: `${event.UID ?? hash(title)}:${start}:${hash(body)}`, title, body });
        }
      }
      event = null;
    } else if (event) {
      const at = line.indexOf(':');
      if (at > 0) event[line.slice(0, at).split(';')[0]!.toUpperCase()] ??= line.slice(at + 1);
    }
  }
  return out;
}

async function callMcp(server: McpServerSetting, tool: string, args: Record<string, unknown>): Promise<string> {
  const client = new Client({ name: 'eddie-watcher', version: '0.1.0' });
  const transport =
    server.type === 'http'
      ? new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } })
      : new StdioClientTransport({ command: server.command, args: server.args, cwd: server.cwd, env: { ...(process.env as Record<string, string>), ...server.env }, stderr: 'ignore' });
  try {
    await client.connect(transport);
    const result: any = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000 });
    const text = (result.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
    if (result.isError) throw new Error(text.slice(0, 300) || `${tool} meldet einen Fehler`);
    return text;
  } finally {
    await client.close().catch(() => {});
  }
}

function runCommand(command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(command, { timeout: 90_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${error.message}\n${stderr}`.slice(0, 500)));
      else resolve(stdout);
    });
  });
}

async function readMail(w: WatcherSetting): Promise<Found[]> {
  if (!w.host || !w.user || !w.passwordFile) throw new Error('IMAP braucht host, user und passwordFile');
  const { ImapFlow } = await import('imapflow');
  const password = readFileSync(w.passwordFile, 'utf8').trim();
  const client = new ImapFlow({ host: w.host, port: 993, secure: true, auth: { user: w.user, pass: password }, logger: false, socketTimeout: 60_000 });
  const found: Found[] = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
      const uids = (await client.search({ seen: false }, { uid: true })) || [];
      for (const uid of uids.slice(-30)) {
        const message: any = await client.fetchOne(String(uid), { envelope: true, source: { start: 0, maxLength: 6000 } }, { uid: true });
        if (!message) continue;
        const from = message.envelope?.from?.[0];
        const subject = message.envelope?.subject ?? '(ohne Betreff)';
        const raw = message.source?.toString('utf8') ?? '';
        const text = raw.slice(raw.indexOf('\r\n\r\n') + 4).replace(/=\r?\n/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+\n/g, '\n').slice(0, 1500);
        found.push({
          key: message.envelope?.messageId ?? `uid:${uid}`,
          title: subject.slice(0, 140),
          body: `Von: ${from?.name ?? ''} <${from?.address ?? ''}>\nBetreff: ${subject}\n\n${text}`,
        });
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return found;
}

export async function runWatcher(w: WatcherSetting, ctx: WatchContext): Promise<Found[]> {
  switch (w.type) {
    case 'mcp': {
      const server = ctx.mcpServers[w.server ?? ''];
      if (!server) throw new Error(`MCP-Server „${w.server}“ ist nicht eingerichtet`);
      if (!w.tool) throw new Error('Es fehlt das Werkzeug (tool)');
      return split(await callMcp(server, w.tool, w.args), w.split);
    }
    case 'command':
      if (!w.command) throw new Error('Es fehlt der Befehl (command)');
      return split(await runCommand(w.command), w.split);
    case 'ics': {
      if (!w.url) throw new Error('Es fehlt die Adresse (url)');
      const response = await (ctx.fetch ?? fetch)(w.url.replace(/^webcal:/, 'https:'), { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`Kalender antwortet mit ${response.status}`);
      return parseIcs(await response.text());
    }
    case 'imap':
      return readMail(w);
    case 'signal':
      if (!ctx.signal) throw new Error('Signal ist nicht eingerichtet');
      return (await ctx.signal.receive()).map((m) => ({
        key: `${m.from}:${m.ts}`,
        title: `Signal von ${m.name || m.from}${m.group ? ` in ${m.group}` : ''}`,
        body: `Von: ${m.name} ${m.from}${m.group ? `\nGruppe: ${m.group}` : ''}\n\n${m.text}`,
      }));
  }
}
